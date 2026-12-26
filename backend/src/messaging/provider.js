import { redactForLog } from '../agent/redactor.js';

export class MessagingProvider {
  constructor({ channel = 'whatsapp_sim', isSimulated = true } = {}) {
    this.channel = channel;
    this.isSimulated = isSimulated;
    this.providerLabel = isSimulated ? 'SIMULATED' : 'LIVE';
  }

  async sendMessage() {
    throw new Error('sendMessage must be implemented by subclass');
  }
}

/**
 * Simulated WhatsApp-style messaging provider backed by Supabase PostgreSQL.
 * Clearly marks all outbound messages as SIMULATED.
 */
export class SimulatedMessagingProvider extends MessagingProvider {
  constructor({ db = null } = {}) {
    super({ channel: 'whatsapp_sim', isSimulated: true });
    this.db = db;
  }

  async sendMessage({
    conversationId,
    caseId,
    shipmentId = null,
    senderType = 'agent',
    body,
    language = 'en',
    optedOut = false,
    customerName = '',
    storedAddress = null,
  }) {
    if (optedOut) {
      const err = new Error('Cannot send message to an opted-out customer.');
      err.code = 'OPTED_OUT';
      err.statusCode = 403;
      throw err;
    }

    const bodyRedacted = redactForLog(body, { customerName, storedAddress });
    const nowIso = new Date().toISOString();
    let saved = {
      id: `sim-msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      conversation_id: conversationId,
      sender_type: senderType,
      body,
      body_redacted: bodyRedacted,
      language,
      is_simulated: true,
      created_at: nowIso,
    };

    if (this.db && conversationId) {
      const { data, error } = await this.db
        .from('messages')
        .insert({
          conversation_id: conversationId,
          sender_type: senderType,
          body,
          body_redacted: bodyRedacted,
          language,
          is_simulated: true,
        })
        .select('*')
        .single();
      if (error) throw new Error(`Failed to persist outbound message: ${error.message}`);
      saved = data;

      await this.db
        .from('conversations')
        .update({ last_message_at: nowIso, detected_language: language })
        .eq('id', conversationId);

      if (shipmentId) {
        await this.db.from('shipment_timeline_events').insert({
          shipment_id: shipmentId,
          case_id: caseId || null,
          event_type: 'MESSAGE_OUTBOUND_SIMULATED',
          actor: senderType,
          summary: `[SIMULATED] Outbound ${senderType} message (${language})`,
          metadata: { channel: this.channel, is_simulated: true, message_id: saved.id },
        });
      }
    }

    return {
      ...saved,
      channel: this.channel,
      isSimulated: true,
      providerLabel: this.providerLabel,
    };
  }
}
