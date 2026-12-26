import { transitionCase } from '../engine/stateMachine.js';

export class VoiceProvider {
  constructor({ provider = 'simulated', isSimulated = true } = {}) {
    this.provider = provider;
    this.isSimulated = isSimulated;
    this.providerLabel = isSimulated ? 'SIMULATED' : 'LIVE';
  }

  async initiateCall() {
    throw new Error('initiateCall must be implemented by subclass');
  }
}

/**
 * Simulated outbound voice provider for non-responders (B1).
 * Clearly labels every call as SIMULATED; never claims real PSTN telephony.
 */
export class SimulatedVoiceProvider extends VoiceProvider {
  constructor({ db = null } = {}) {
    super({ provider: 'simulated', isSimulated: true });
    this.db = db;
    this.inMemoryCalls = new Map();
  }

  async initiateCall({
    caseRecord,
    shipmentId = null,
    optedOut = false,
    simulatedOutcome = 'no_answer',
    now = new Date(),
  }) {
    if (!caseRecord?.id) throw new Error('caseRecord.id is required');

    if (optedOut || caseRecord.opted_out) {
      return {
        called: false,
        blocked: true,
        reason: 'OPTED_OUT',
        provider: this.provider,
        isSimulated: true,
        providerLabel: this.providerLabel,
      };
    }

    // Prevent duplicate voice calls for the same recovery case
    if (this.db) {
      const { data: existing } = await this.db
        .from('voice_call_records')
        .select('id, call_status, outcome')
        .eq('case_id', caseRecord.id)
        .limit(1)
        .maybeSingle();

      if (existing) {
        return {
          called: false,
          duplicate: true,
          record: existing,
          provider: this.provider,
          isSimulated: true,
          providerLabel: this.providerLabel,
        };
      }
    } else if (this.inMemoryCalls.has(caseRecord.id)) {
      return {
        called: false,
        duplicate: true,
        record: this.inMemoryCalls.get(caseRecord.id),
        provider: this.provider,
        isSimulated: true,
        providerLabel: this.providerLabel,
      };
    }

    const callStatus =
      simulatedOutcome === 'completed'
        ? 'completed'
        : simulatedOutcome === 'failed'
          ? 'failed'
          : 'no_answer';
    const durationSec = callStatus === 'completed' ? 45 : 0;
    const transcriptSummary =
      callStatus === 'completed'
        ? '[SIMULATED] Customer answered automated reminder call.'
        : `[SIMULATED] Outbound call ended with status: ${callStatus}.`;

    let record = {
      id: `sim-call-${Date.now()}`,
      case_id: caseRecord.id,
      provider: this.provider,
      is_simulated: true,
      call_status: callStatus,
      outcome: simulatedOutcome,
      duration_sec: durationSec,
      transcript_summary: transcriptSummary,
      created_at: now.toISOString(),
    };

    if (this.db) {
      const { data, error } = await this.db
        .from('voice_call_records')
        .insert({
          case_id: caseRecord.id,
          provider: this.provider,
          is_simulated: true,
          call_status: callStatus,
          outcome: simulatedOutcome,
          duration_sec: durationSec,
          transcript_summary: transcriptSummary,
        })
        .select('*')
        .single();
      if (error) throw new Error(`Failed to persist simulated voice call: ${error.message}`);
      record = data;
    } else {
      this.inMemoryCalls.set(caseRecord.id, record);
    }

    // Advance case state safely through Phase 3 state machine
    let updatedCase = caseRecord;
    if (updatedCase.state === 'VOICE_QUEUED') {
      updatedCase = transitionCase(updatedCase, 'VOICE_ATTEMPTED', { now });
    }
    if (callStatus !== 'completed' && updatedCase.state === 'VOICE_ATTEMPTED') {
      updatedCase = transitionCase(updatedCase, 'ESCALATED_TO_HUMAN', {
        outcome: 'no_reply',
        now,
      });
    }

    if (this.db) {
      await this.db
        .from('recovery_cases')
        .update({
          state: updatedCase.state,
          outcome: updatedCase.outcome,
          next_action_at: null,
          updated_at: now.toISOString(),
        })
        .eq('id', caseRecord.id);

      if (shipmentId) {
        await this.db.from('shipment_timeline_events').insert({
          shipment_id: shipmentId,
          case_id: caseRecord.id,
          event_type: 'VOICE_CALL_SIMULATED',
          actor: 'voice_adapter',
          summary: `[SIMULATED] Outbound voice call ${callStatus}`,
          metadata: { is_simulated: true, provider: this.provider, call_id: record.id },
        });
      }
    }

    return {
      called: true,
      record,
      caseRecord: updatedCase,
      provider: this.provider,
      isSimulated: true,
      providerLabel: this.providerLabel,
    };
  }
}
