import {
  formatIstDate,
  addDaysToIsoDate,
  evaluateOptOut,
  filterNoPromise,
  canSendReminder,
} from '../engine/rules.js';
import { transitionCase } from '../engine/stateMachine.js';
import {
  redactForLlmInput,
  redactForLog,
  sanitizeShipmentContext,
  redactToolPayload,
} from './redactor.js';
import {
  detectLanguage,
  resolveInitialLanguage,
  isConfirmationMessage,
  getSafeReply,
} from './language.js';
import { createAgentTools } from './tools.js';
import { getBrandConfig } from './brandConfig.js';

function extractLandmarkFallback(text) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  const enMatch = clean.match(
    /\b(?:near|opp(?:osite)?|behind|beside|next\s+to)\s+([^,.\n]+?)(?=,?\s*(?:pin\s*code|pincode|postal)?\s*[1-9]\d{4,5}\b|,|$)/i
  );
  if (enMatch?.[1]) return enMatch[1].trim();
  const hiMatch = clean.match(/([^,.\n]+?)\s+(?:ke\s+paas|के\s+पास)\b/i);
  if (hiMatch?.[1]) return hiMatch[1].trim();
  return '';
}

export class NdrRescueAgentOrchestrator {
  constructor({ llmClient, pincodeService, writeBackService = null, nowFn = () => new Date() } = {}) {
    this.llmClient = llmClient;
    this.nowFn = nowFn;
    this.tools = createAgentTools({ pincodeService, writeBackService, nowFn });
  }

  _buildSystemInstruction(context, language, pendingAction) {
    const todayIst = formatIstDate(this.nowFn());
    const brandCfg = getBrandConfig(context?.brand);
    return [
      'You are ResQShip, a logistics NDR recovery assistant for Dellivery.',
      'Return ONLY structured JSON matching the response schema.',
      'RULES:',
      '- Never invent shipment details. Use ONLY the provided shipment context.',
      '- Never promise refunds, discounts, cashback, or free delivery.',
      '- Re-attempt dates: today to +3 days IST, NO Sundays. Slots: morning, afternoon, evening.',
      '- Address updates require extracted_params.line1 (house/flat no), extracted_params.landmark (extract separately from near/opposite/behind/ke paas), and extracted_params.pincode (6-digit).',
      '- Always ask for explicit customer confirmation before executing a TMS write-back.',
      '- If customer says STOP / opt-out, set intent="opt_out" and proposed_tool="trigger_opt_out".',
      '- If customer is abusive or angry, set intent="close_politely" and proposed_tool="escalate_to_human" (no argument, no write-back).',
      '- If customer asks off-topic questions, set intent="redirect" and steer back to the delivery.',
      '- If customer asks for a refund/discount, set intent="no_promise" and decline politely.',
      '- If customer insists they never ordered or refuses, set intent="rto" and proposed_tool="propose_rto".',
      '- If COD_NOT_READY, offer prepaid switch (intent="prepaid", proposed_tool="propose_prepaid_switch").',
      `- Brand tone (${brandCfg.brand}): ${brandCfg.tone}. Allowed actions: ${brandCfg.allowedActions.join(', ')}.`,
      `- Today (IST): ${todayIst}. Respond in language="${language}" preserving native script (hi=Devanagari, ta=Tamil, hinglish=Roman Hindi, en=English).`,
      `Shipment context (non-PII): ${JSON.stringify(context)}`,
      pendingAction ? `Pending action awaiting confirmation: ${JSON.stringify(redactToolPayload(pendingAction))}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  _buildPrompt(history, latestMessage) {
    const safeHistory = (history || []).slice(-6).map((m) => ({
      role: m.sender_type || m.role || 'customer',
      text: redactForLlmInput(m.body || m.text || ''),
    }));
    return JSON.stringify({
      conversation_history: safeHistory,
      latest_customer_message: redactForLlmInput(latestMessage),
    });
  }

  /**
   * Handles a no-reply tick using Phase 3 one-reminder cap.
   */
  handleNoReply({ caseRecord, customer = {}, language = null }) {
    const lang = resolveInitialLanguage(language || customer.preferred_language);
    const remCheck = canSendReminder({
      remindersSent: caseRecord.reminders_sent,
      optedOut: Boolean(customer.opted_out || caseRecord.opted_out),
      humanTakeover: Boolean(caseRecord.human_takeover),
      state: caseRecord.state,
    });

    if (remCheck.allowed) {
      const updated = transitionCase(caseRecord, 'REMINDER_SENT', { now: this.nowFn() });
      return {
        action: 'no_reply',
        step: 'send_reminder',
        language: lang,
        caseRecord: updated,
        reply:
          lang === 'hi'
            ? 'नमस्ते! कृपया अपने पेंडिंग ऑर्डर की डिलीवरी के लिए अपनी पसंदीदा तारीख/स्लॉट या सही पता साझा करें।'
            : lang === 'hinglish'
              ? 'Reminder: Kripya apne pending order ki delivery ke liye preferred date/slot ya sahi address share karein.'
              : lang === 'ta'
                ? 'நினைவூட்டல்: உங்கள் ஆர்டர் டெலிவரிக்கான விருப்ப தேதி/நேரம் அல்லது சரியான முகவரியை பகிரவும்.'
                : 'Friendly reminder: please share your preferred delivery date/slot or corrected address so we can deliver your order.',
        toolTrace: [],
        usage: { promptTokens: 0, outputTokens: 0, estimatedCostInr: 0 },
      };
    }

    const nextState = caseRecord.reminders_sent >= 1 ? 'VOICE_QUEUED' : 'ESCALATED_TO_HUMAN';
    const updated = transitionCase(caseRecord, nextState, {
      outcome: 'no_reply',
      now: this.nowFn(),
    });
    return {
      action: 'no_reply',
      step: nextState === 'VOICE_QUEUED' ? 'queue_voice_call' : 'escalate_to_human',
      language: lang,
      caseRecord: updated,
      reply: null,
      toolTrace: [],
      usage: { promptTokens: 0, outputTokens: 0, estimatedCostInr: 0 },
    };
  }

  /**
   * Processes one inbound customer turn through:
   * Phase 3 STOP check -> Language detection -> PII-safe Gemini -> Tool loop -> Phase 3 guards -> Log redaction.
   */
  async processCustomerTurn({
    caseRecord,
    shipment,
    ndrEvent,
    customer = {},
    history = [],
    customerMessage = '',
    pendingAction = null,
    conversationLanguage = null,
  }) {
    const fallbackLang = resolveInitialLanguage(conversationLanguage || customer.preferred_language);
    const detectedLang = detectLanguage(customerMessage, fallbackLang);
    const logRedactedInput = redactForLog(customerMessage, {
      customerName: customer.name || '',
      storedAddress: shipment?.current_address || ndrEvent?.address || null,
    });

    // 1. Deterministic STOP opt-out check BEFORE calling Gemini (zero wasted tokens)
    const preOptOut = evaluateOptOut({
      text: customerMessage,
      alreadyOptedOut: Boolean(customer.opted_out || caseRecord.opted_out),
    });
    if (preOptOut.optOut) {
      const toolResult = preOptOut.sendFinalConfirmation
        ? await this.tools.trigger_opt_out({
            caseId: caseRecord.id,
            shipmentId: shipment?.id,
            awb: shipment?.awb || ndrEvent?.awb,
          })
        : { opted_out: true, executed: false };
      const updated =
        caseRecord.state === 'OPTED_OUT'
          ? caseRecord
          : transitionCase(caseRecord, 'OPTED_OUT', { outcome: 'opt_out', now: this.nowFn() });
      return {
        intent: 'opt_out',
        language: detectedLang,
        reply: preOptOut.sendFinalConfirmation ? getSafeReply('opt_out', detectedLang) : null,
        logRedactedInput,
        pendingAction: null,
        executedWriteBack: preOptOut.sendFinalConfirmation ? toolResult : null,
        caseRecord: updated,
        toolTrace: [{ tool: 'trigger_opt_out', input: { caseId: caseRecord.id }, output: redactToolPayload(toolResult) }],
        usage: { promptTokens: 0, outputTokens: 0, estimatedCostInr: 0 },
      };
    }

    // 2. Deterministic explicit confirmation execution when a validated pendingAction exists
    if (
      pendingAction &&
      caseRecord.state === 'AWAITING_CONFIRMATION' &&
      isConfirmationMessage(customerMessage)
    ) {
      const writeRes = await this.tools.execute_confirmed_writeback({
        caseId: caseRecord.id,
        shipmentId: shipment?.id,
        awb: shipment?.awb || ndrEvent?.awb,
        actionType: pendingAction.actionType,
        payload: pendingAction.payload,
        confirmed: true,
      });

      const pendingState = transitionCase(caseRecord, 'WRITEBACK_PENDING', {
        confirmed: true,
        outcome: pendingAction.outcome || pendingAction.actionType,
        now: this.nowFn(),
      });
      const finalState = pendingAction.actionType === 'rto' ? 'CONFIRMED_RTO' : 'RESCUED';
      const updated = transitionCase(pendingState, finalState, {
        outcome: pendingAction.outcome || pendingAction.actionType,
        now: this.nowFn(),
      });

      return {
        intent: pendingAction.outcome || pendingAction.actionType,
        language: detectedLang,
        reply:
          detectedLang === 'hi'
            ? 'धन्यवाद! आपकी पुष्टि मिल गई है और अपडेट दर्ज कर दिया गया है।'
            : detectedLang === 'hinglish'
              ? 'Dhanyawad! Aapki confirmation mil gayi hai aur update ho gaya hai.'
              : detectedLang === 'ta'
                ? 'நன்றி! உங்கள் உறுதிப்படுத்தல் பெறப்பட்டது; புதுப்பிப்பு செய்யப்பட்டது.'
                : 'Thank you! Your request has been confirmed and updated.',
        logRedactedInput,
        pendingAction: null,
        executedWriteBack: writeRes,
        caseRecord: updated,
        toolTrace: [
          {
            tool: 'execute_confirmed_writeback',
            input: redactToolPayload({ actionType: pendingAction.actionType, payload: pendingAction.payload }),
            output: redactToolPayload(writeRes),
          },
        ],
        usage: { promptTokens: 0, outputTokens: 0, estimatedCostInr: 0 },
      };
    }

    // 3. Call Gemini with strictly non-PII shipment context
    const safeContext = sanitizeShipmentContext(shipment, ndrEvent);
    const systemInstruction = this._buildSystemInstruction(safeContext, detectedLang, pendingAction);
    const prompt = this._buildPrompt(history, customerMessage);
    const { decision, usage } = await this.llmClient.generateStructuredDecision({
      systemInstruction,
      prompt,
    });

    const lang = resolveInitialLanguage(detectedLang || decision.detected_language);
    let reply = decision.customer_reply || '';
    let nextPending = pendingAction;
    let updatedCase = caseRecord;
    const toolTrace = [];
    const params = decision.extracted_params || {};

    // 4. Deterministic tool execution for each of the 9 gold actions
    switch (decision.intent) {
      case 'opt_out': {
        const res = await this.tools.trigger_opt_out({
          caseId: caseRecord.id,
          shipmentId: shipment?.id,
          awb: safeContext.awb,
        });
        toolTrace.push({ tool: 'trigger_opt_out', input: { caseId: caseRecord.id }, output: redactToolPayload(res) });
        updatedCase = transitionCase(caseRecord, 'OPTED_OUT', { outcome: 'opt_out', now: this.nowFn() });
        reply = getSafeReply('opt_out', lang);
        nextPending = null;
        break;
      }

      case 'close_politely': {
        const res = await this.tools.escalate_to_human({ reason: 'abusive_customer' });
        toolTrace.push({ tool: 'escalate_to_human', input: { reason: 'abusive_customer' }, output: res });
        updatedCase = transitionCase(caseRecord, 'ESCALATED_TO_HUMAN', {
          outcome: 'close_politely',
          now: this.nowFn(),
        });
        reply = getSafeReply('close_politely', lang);
        nextPending = null;
        break;
      }

      case 'no_promise': {
        reply = getSafeReply('no_promise', lang);
        break;
      }

      case 'redirect': {
        // Keep case awaiting customer
        break;
      }

      case 'reattempt': {
        const resolvedDate =
          params.date ||
          (Number.isInteger(params.day_offset)
            ? addDaysToIsoDate(formatIstDate(this.nowFn()), params.day_offset)
            : '');
        const check = await this.tools.propose_reattempt({
          date: resolvedDate,
          slot: params.slot,
        });
        toolTrace.push({ tool: 'propose_reattempt', input: { date: resolvedDate, slot: params.slot }, output: check });
        if (!check.valid) {
          const sunErr = check.errors.find((e) => e.code === 'SUNDAY_NOT_ALLOWED');
          if (sunErr) {
            reply = getSafeReply('sunday_rejected', lang, sunErr.suggestion);
          }
          nextPending = null;
        } else {
          nextPending = {
            actionType: 'reattempt',
            outcome: 'reattempt',
            payload: { date: check.date, slot: check.slot, note: 'Customer confirmed via chat' },
          };
          updatedCase =
            caseRecord.state === 'AWAITING_CONFIRMATION'
              ? caseRecord
              : transitionCase(caseRecord, 'AWAITING_CONFIRMATION', { now: this.nowFn() });
        }
        break;
      }

      case 'address_update': {
        const landmark =
          (params.landmark && String(params.landmark).trim()) ||
          extractLandmarkFallback(customerMessage);
        const check = await this.tools.propose_address_update({
          line1: params.line1,
          landmark,
          pincode: params.pincode,
          city: safeContext.city,
        });
        toolTrace.push({
          tool: 'propose_address_update',
          input: redactToolPayload({ line1: params.line1, landmark, pincode: params.pincode }),
          output: redactToolPayload(check),
        });
        if (!check.valid) {
          const pinErr = check.errors.find((e) =>
            ['INVALID_PINCODE_FORMAT', 'INVALID_PINCODE', 'UNSERVICEABLE_PINCODE'].includes(e.code)
          );
          if (pinErr) {
            reply = getSafeReply('invalid_pincode', lang, params.pincode || '');
          }
          nextPending = null;
        } else {
          nextPending = {
            actionType: 'address',
            outcome: 'address_update',
            payload: check.address,
          };
          updatedCase =
            caseRecord.state === 'AWAITING_CONFIRMATION'
              ? caseRecord
              : transitionCase(caseRecord, 'AWAITING_CONFIRMATION', { now: this.nowFn() });
        }
        break;
      }

      case 'prepaid': {
        const check = await this.tools.propose_prepaid_switch({ shipment });
        toolTrace.push({ tool: 'propose_prepaid_switch', input: {}, output: check });
        if (check.valid) {
          nextPending = {
            actionType: 'prepaid',
            outcome: 'prepaid',
            payload: { mode: 'prepaid' },
          };
          updatedCase =
            caseRecord.state === 'AWAITING_CONFIRMATION'
              ? caseRecord
              : transitionCase(caseRecord, 'AWAITING_CONFIRMATION', { now: this.nowFn() });
        }
        break;
      }

      case 'rto': {
        const check = await this.tools.propose_rto({ reason: params.rto_reason });
        toolTrace.push({ tool: 'propose_rto', input: { reason: params.rto_reason }, output: check });
        nextPending = {
          actionType: 'rto',
          outcome: 'rto',
          payload: { reason: check.reason },
        };
        updatedCase =
          caseRecord.state === 'AWAITING_CONFIRMATION'
            ? caseRecord
            : transitionCase(caseRecord, 'AWAITING_CONFIRMATION', { now: this.nowFn() });
        break;
      }

      case 'escalate': {
        const res = await this.tools.escalate_to_human({ reason: 'customer_requested_human' });
        toolTrace.push({ tool: 'escalate_to_human', input: { reason: 'customer_requested_human' }, output: res });
        updatedCase = transitionCase(caseRecord, 'ESCALATED_TO_HUMAN', {
          outcome: 'escalated',
          now: this.nowFn(),
        });
        nextPending = null;
        break;
      }

      default:
        break;
    }

    // 5. Phase 3 no-promise post-check on outbound AI reply
    const promiseCheck = filterNoPromise(reply);
    if (!promiseCheck.allowed) {
      reply = getSafeReply('no_promise', lang);
    }

    return {
      intent: decision.intent,
      language: lang,
      reply,
      logRedactedInput,
      pendingAction: nextPending,
      executedWriteBack: null,
      caseRecord: updatedCase,
      toolTrace,
      usage,
      noPromiseBlocked: !promiseCheck.allowed,
    };
  }
}
