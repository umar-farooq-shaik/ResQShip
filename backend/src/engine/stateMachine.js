export const CASE_STATES = Object.freeze([
  'NEW',
  'OUTREACH_QUEUED',
  'AWAITING_CUSTOMER',
  'REMINDER_SENT',
  'VOICE_QUEUED',
  'VOICE_ATTEMPTED',
  'AWAITING_CONFIRMATION',
  'WRITEBACK_PENDING',
  'RESCUED',
  'CONFIRMED_RTO',
  'OPTED_OUT',
  'ESCALATED_TO_HUMAN',
]);

export const TERMINAL_STATES = Object.freeze(['RESCUED', 'CONFIRMED_RTO', 'OPTED_OUT']);

export const ALLOWED_TRANSITIONS = Object.freeze({
  NEW: ['OUTREACH_QUEUED', 'OPTED_OUT', 'ESCALATED_TO_HUMAN'],
  OUTREACH_QUEUED: ['AWAITING_CUSTOMER', 'OPTED_OUT', 'ESCALATED_TO_HUMAN'],
  AWAITING_CUSTOMER: [
    'REMINDER_SENT',
    'AWAITING_CONFIRMATION',
    'VOICE_QUEUED',
    'OPTED_OUT',
    'ESCALATED_TO_HUMAN',
  ],
  REMINDER_SENT: [
    'AWAITING_CUSTOMER',
    'AWAITING_CONFIRMATION',
    'VOICE_QUEUED',
    'OPTED_OUT',
    'ESCALATED_TO_HUMAN',
  ],
  VOICE_QUEUED: ['VOICE_ATTEMPTED', 'OPTED_OUT', 'ESCALATED_TO_HUMAN'],
  VOICE_ATTEMPTED: [
    'AWAITING_CONFIRMATION',
    'WRITEBACK_PENDING',
    'OPTED_OUT',
    'ESCALATED_TO_HUMAN',
  ],
  AWAITING_CONFIRMATION: [
    'WRITEBACK_PENDING',
    'AWAITING_CUSTOMER',
    'OPTED_OUT',
    'ESCALATED_TO_HUMAN',
  ],
  WRITEBACK_PENDING: ['RESCUED', 'CONFIRMED_RTO', 'OPTED_OUT', 'ESCALATED_TO_HUMAN'],
  ESCALATED_TO_HUMAN: [
    'AWAITING_CUSTOMER',
    'AWAITING_CONFIRMATION',
    'WRITEBACK_PENDING',
    'RESCUED',
    'CONFIRMED_RTO',
    'OPTED_OUT',
  ],
  RESCUED: [],
  CONFIRMED_RTO: [],
  OPTED_OUT: [],
});

export class RuleViolationError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'RuleViolationError';
    this.code = code;
    this.statusCode = 400;
    this.details = details;
  }
}

export function canTransition(fromState, toState) {
  const allowed = ALLOWED_TRANSITIONS[fromState];
  if (!allowed) return false;
  return allowed.includes(toState);
}

/**
 * Validates and applies a deterministic recovery case state transition.
 */
export function transitionCase(caseRecord, toState, context = {}) {
  const fromState = caseRecord?.state;
  const { confirmed = false, optedOut = false, outcome = null, now = new Date() } = context;

  if (!CASE_STATES.includes(fromState)) {
    throw new RuleViolationError('INVALID_CURRENT_STATE', `Unknown current state: ${fromState}`);
  }
  if (!CASE_STATES.includes(toState)) {
    throw new RuleViolationError('INVALID_TARGET_STATE', `Unknown target state: ${toState}`);
  }
  if (!canTransition(fromState, toState)) {
    throw new RuleViolationError(
      'INVALID_STATE_TRANSITION',
      `Transition from ${fromState} to ${toState} is not allowed.`
    );
  }

  // Opted-out customers may never receive further outreach, reminders, or voice calls
  const isOptedOut = optedOut || Boolean(caseRecord.opted_out);
  if (
    isOptedOut &&
    ['OUTREACH_QUEUED', 'AWAITING_CUSTOMER', 'REMINDER_SENT', 'VOICE_QUEUED'].includes(toState)
  ) {
    throw new RuleViolationError(
      'OPTED_OUT_BLOCKED',
      'Cannot perform outreach or reminder transitions for an opted-out customer.'
    );
  }

  // Maximum 1 reminder invariant
  let nextReminders = Number(caseRecord.reminders_sent || 0);
  if (toState === 'REMINDER_SENT') {
    if (caseRecord.human_takeover) {
      throw new RuleViolationError(
        'HUMAN_TAKEOVER_ACTIVE',
        'Cannot send automated reminder while human takeover is active.'
      );
    }
    if (nextReminders >= 1) {
      throw new RuleViolationError(
        'MAX_REMINDERS_REACHED',
        'A maximum of one reminder is allowed per recovery case.'
      );
    }
    nextReminders = 1;
  }

  // Explicit customer confirmation gate before TMS write-back (opt_out is exempt)
  if (toState === 'WRITEBACK_PENDING' && outcome !== 'opt_out' && !confirmed) {
    throw new RuleViolationError(
      'CONFIRMATION_REQUIRED',
      'Customer confirmation is required before entering WRITEBACK_PENDING.'
    );
  }

  const nextOutcome =
    outcome ?? (toState === 'OPTED_OUT' ? 'opt_out' : caseRecord.outcome ?? null);
  const resolvedAt = TERMINAL_STATES.includes(toState)
    ? now instanceof Date
      ? now.toISOString()
      : now
    : caseRecord.resolved_at ?? null;

  return {
    ...caseRecord,
    state: toState,
    outcome: nextOutcome,
    reminders_sent: nextReminders,
    opted_out: toState === 'OPTED_OUT' ? true : isOptedOut,
    resolved_at: resolvedAt,
    updated_at: now instanceof Date ? now.toISOString() : now,
  };
}
