import { redactForLog, redactToolPayload } from '../agent/redactor.js';
import { resolveInitialLanguage, detectLanguage } from '../agent/language.js';

/**
 * Coordinates simulated WhatsApp-style customer conversations with:
 * - Phase 4 NdrRescueAgentOrchestrator
 * - Phase 3 rules & state machine (inside orchestrator)
 * - Phase 2 TmsWriteBackService & PincodeService (inside orchestrator)
 */
export class ConversationService {
  constructor({ db = null, orchestrator, messagingProvider }) {
    this.db = db;
    this.orchestrator = orchestrator;
    this.messagingProvider = messagingProvider;
    // In-memory pending confirmation cache keyed by caseId (DB also stores agent_actions)
    this.pendingActions = new Map();
    // In-memory idempotency cache for completed inbound turns keyed by `${caseId}:${clientMessageId}`
    this.processedClientMessages = new Map();
  }

  async _getOrCreateConversation(caseId, fallbackLang = 'en') {
    const { data: existing } = await this.db
      .from('conversations')
      .select('*')
      .eq('case_id', caseId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (existing) return existing;

    const { data: created, error } = await this.db
      .from('conversations')
      .insert({
        case_id: caseId,
        channel: this.messagingProvider.channel,
        detected_language: resolveInitialLanguage(fallbackLang),
        status: 'active',
      })
      .select('*')
      .single();
    if (error) throw new Error(`Failed to create conversation: ${error.message}`);
    return created;
  }

  async handleCustomerMessage({ caseId, message, clientMessageId = null }) {
    if (!this.db) throw new Error('Database client is required for ConversationService');

    const dedupeKey = clientMessageId ? `${caseId}:${clientMessageId}` : null;
    if (dedupeKey && this.processedClientMessages.has(dedupeKey)) {
      return this.processedClientMessages.get(dedupeKey);
    }

    const { data: caseRow, error: caseErr } = await this.db
      .from('recovery_cases')
      .select(
        '*, ndr_events!inner(*), shipments!inner(*, customers!inner(*))'
      )
      .eq('id', caseId)
      .single();
    if (caseErr || !caseRow) {
      const err = new Error(`Recovery case not found: ${caseId}`);
      err.statusCode = 404;
      err.code = 'CASE_NOT_FOUND';
      throw err;
    }

    const ndrEvent = caseRow.ndr_events;
    const shipment = caseRow.shipments;
    const customer = shipment.customers;
    const conv = await this._getOrCreateConversation(caseId, customer.preferred_language);

    const { data: historyRows } = await this.db
      .from('messages')
      .select('sender_type, body, language, is_simulated, created_at')
      .eq('conversation_id', conv.id)
      .order('created_at', { ascending: true });

    const customerBodyRedacted = redactForLog(message, {
      customerName: customer.name || '',
      storedAddress: shipment.current_address || null,
    });

    const inboundLanguage = detectLanguage(message, conv.detected_language);

    // Ensure case is in an active state before calling orchestrator
    const activeCase = {
      ...caseRow,
      opted_out: Boolean(customer.opted_out),
      state: caseRow.state === 'NEW' ? 'AWAITING_CUSTOMER' : caseRow.state,
    };

    const pendingAction = this.pendingActions.get(caseId) || null;
    const turn = await this.orchestrator.processCustomerTurn({
      caseRecord: activeCase,
      shipment,
      ndrEvent,
      customer,
      history: historyRows || [],
      customerMessage: message,
      pendingAction,
      conversationLanguage: conv.detected_language,
    });

    // Persist inbound customer message only after AI/orchestrator processing succeeds
    // so retrying a failed AI response never creates duplicate inbound messages.
    await this.db.from('messages').insert({
      conversation_id: conv.id,
      sender_type: 'customer',
      body: message,
      body_redacted: customerBodyRedacted,
      language: inboundLanguage,
      is_simulated: true,
    });

    await this.db.from('shipment_timeline_events').insert({
      shipment_id: shipment.id,
      case_id: caseId,
      event_type: 'MESSAGE_INBOUND_SIMULATED',
      actor: 'customer',
      summary: '[SIMULATED] Inbound customer message received',
      metadata: {
        channel: this.messagingProvider.channel,
        is_simulated: true,
        ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
      },
    });

    if (turn.pendingAction) {
      this.pendingActions.set(caseId, turn.pendingAction);
    } else {
      this.pendingActions.delete(caseId);
    }

    // Persist agent action trace (strictly redacted)
    await this.db.from('agent_actions').insert({
      case_id: caseId,
      intent: turn.intent,
      tool_name: turn.toolTrace[0]?.tool || null,
      tool_input: redactToolPayload(turn.toolTrace[0]?.input || {}),
      tool_output: redactToolPayload(turn.toolTrace[0]?.output || {}),
      validation_passed: true,
      token_cost_inr: turn.usage?.estimatedCostInr || 0,
    });

    // Persist customer opt-out globally
    if (turn.intent === 'opt_out' || turn.caseRecord.state === 'OPTED_OUT') {
      await this.db
        .from('customers')
        .update({ opted_out: true, opted_out_at: new Date().toISOString() })
        .eq('id', customer.id);
      await this.db
        .from('conversations')
        .update({ status: 'opted_out', detected_language: turn.language })
        .eq('id', conv.id);
    } else {
      await this.db
        .from('conversations')
        .update({
          detected_language: turn.language,
          status: ['RESCUED', 'CONFIRMED_RTO'].includes(turn.caseRecord.state) ? 'closed' : 'active',
        })
        .eq('id', conv.id);
    }

    // Update recovery case state & cost
    const totalCost =
      Number(caseRow.estimated_ai_cost_inr || 0) + Number(turn.usage?.estimatedCostInr || 0);
    await this.db
      .from('recovery_cases')
      .update({
        state: turn.caseRecord.state,
        outcome: turn.caseRecord.outcome,
        estimated_ai_cost_inr: Number(totalCost.toFixed(4)),
        resolved_at: turn.caseRecord.resolved_at,
        next_action_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', caseId);

    // Send outbound reply (unless customer was already opted out)
    let outbound = null;
    if (turn.reply) {
      outbound = await this.messagingProvider.sendMessage({
        conversationId: conv.id,
        caseId,
        shipmentId: shipment.id,
        senderType: 'agent',
        body: turn.reply,
        language: turn.language,
        optedOut: Boolean(customer.opted_out) && turn.intent !== 'opt_out',
        customerName: customer.name || '',
        storedAddress: shipment.current_address || null,
      });
    }

    const result = {
      caseId,
      conversationId: conv.id,
      channel: this.messagingProvider.channel,
      isSimulated: true,
      providerLabel: 'SIMULATED',
      intent: turn.intent,
      language: turn.language,
      state: turn.caseRecord.state,
      outcome: turn.caseRecord.outcome,
      reply: turn.reply,
      outboundMessageId: outbound?.id || null,
      pendingAction: turn.pendingAction,
      executedWriteBack: turn.executedWriteBack,
      toolTrace: turn.toolTrace,
      estimatedCostInr: turn.usage?.estimatedCostInr || 0,
    };

    if (dedupeKey) {
      this.processedClientMessages.set(dedupeKey, result);
    }

    return result;
  }
}
