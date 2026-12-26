import { canSendReminder } from '../engine/rules.js';
import { transitionCase } from '../engine/stateMachine.js';

/**
 * Restart-safe, DB-backed recovery scheduler.
 * - Uses recovery_cases.next_action_at so missed ticks recover immediately after restarts.
 * - Enforces atomic reminders_sent = 0 conditional update to prevent duplicate reminders.
 * - Respects 30-minute SLA, STOP opt-out, human takeover, and terminal states.
 */
export class RecoveryScheduler {
  constructor({
    db,
    orchestrator,
    messagingProvider,
    voiceProvider,
    reminderDelayMs = 30 * 60_000,
    voiceDelayMs = 30 * 60_000,
    nowFn = () => new Date(),
  }) {
    this.db = db;
    this.orchestrator = orchestrator;
    this.messagingProvider = messagingProvider;
    this.voiceProvider = voiceProvider;
    this.reminderDelayMs = reminderDelayMs;
    this.voiceDelayMs = voiceDelayMs;
    this.nowFn = nowFn;
    this.timer = null;
    this.running = false;
  }

  async runTick({ batchSize = 20 } = {}) {
    if (this.running) return { skipped: true, remindersSent: 0, voiceTriggered: 0, errors: [] };
    this.running = true;

    const now = this.nowFn();
    const nowIso = now.toISOString();
    let remindersSent = 0;
    let voiceTriggered = 0;
    const errors = [];

    try {
      const { data: dueCases, error } = await this.db
        .from('recovery_cases')
        .select('*, shipments!inner(id, customer_id, customers!inner(opted_out, preferred_language, name))')
        .in('state', ['AWAITING_CUSTOMER', 'REMINDER_SENT'])
        .eq('human_takeover', false)
        .lte('next_action_at', nowIso)
        .limit(batchSize);

      if (error) throw new Error(`Scheduler query failed: ${error.message}`);

      for (const c of dueCases || []) {
        try {
          const customer = c.shipments?.customers || {};
          if (customer.opted_out) {
            await this.db
              .from('recovery_cases')
              .update({ state: 'OPTED_OUT', outcome: 'opt_out', next_action_at: null })
              .eq('id', c.id);
            continue;
          }

          if (c.state === 'AWAITING_CUSTOMER') {
            const check = canSendReminder({
              remindersSent: c.reminders_sent,
              optedOut: Boolean(customer.opted_out),
              humanTakeover: Boolean(c.human_takeover),
              state: c.state,
            });
            if (!check.allowed) continue;

            // Atomic claim to prevent duplicate reminders across concurrent workers/ticks
            const nextAt = new Date(now.getTime() + this.voiceDelayMs).toISOString();
            const { data: claimed } = await this.db
              .from('recovery_cases')
              .update({
                state: 'REMINDER_SENT',
                reminders_sent: 1,
                next_action_at: nextAt,
                updated_at: nowIso,
              })
              .eq('id', c.id)
              .eq('state', 'AWAITING_CUSTOMER')
              .eq('reminders_sent', 0)
              .select('id')
              .maybeSingle();

            if (!claimed) continue;

            const noReplyRes = this.orchestrator.handleNoReply({
              caseRecord: c,
              customer,
            });

            if (noReplyRes.reply && this.messagingProvider) {
              const { data: conv } = await this.db
                .from('conversations')
                .select('id')
                .eq('case_id', c.id)
                .limit(1)
                .maybeSingle();
              if (conv) {
                await this.messagingProvider.sendMessage({
                  conversationId: conv.id,
                  caseId: c.id,
                  shipmentId: c.shipments?.id,
                  senderType: 'agent',
                  body: noReplyRes.reply,
                  language: noReplyRes.language,
                  optedOut: false,
                });
              }
            }
            remindersSent++;
          } else if (c.state === 'REMINDER_SENT' && c.reminders_sent >= 1) {
            const queuedCase = transitionCase(c, 'VOICE_QUEUED', { now });
            const { data: claimedVoice } = await this.db
              .from('recovery_cases')
              .update({ state: queuedCase.state, next_action_at: null, updated_at: nowIso })
              .eq('id', c.id)
              .eq('state', 'REMINDER_SENT')
              .select('id')
              .maybeSingle();

            if (!claimedVoice) continue;

            if (this.voiceProvider) {
              try {
                await this.voiceProvider.initiateCall({
                  caseRecord: queuedCase,
                  shipmentId: c.shipments?.id,
                  optedOut: Boolean(customer.opted_out),
                  now,
                });
              } catch (voiceErr) {
                // Roll back claim only if still in VOICE_QUEUED so the case is never stranded
                await this.db
                  .from('recovery_cases')
                  .update({
                    state: 'REMINDER_SENT',
                    next_action_at: nowIso,
                    updated_at: nowIso,
                  })
                  .eq('id', c.id)
                  .eq('state', 'VOICE_QUEUED');
                throw voiceErr;
              }
            }
            voiceTriggered++;
          }
        } catch (caseErr) {
          errors.push({ caseId: c.id, message: caseErr.message });
        }
      }

      return { skipped: false, remindersSent, voiceTriggered, errors };
    } finally {
      this.running = false;
    }
  }

  start(intervalMs = 30_000) {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.runTick().catch((err) => {
        console.error('Scheduler tick error:', err.message);
      });
    }, intervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
