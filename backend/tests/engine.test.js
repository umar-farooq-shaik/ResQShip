import { describe, it, expect, vi } from 'vitest';
import {
  formatIstDate,
  getAllowedReattemptDates,
  validateReattempt,
  validateAddressCompleteness,
  validateAddressUpdate,
  canSendReminder,
  isOptOutMessage,
  evaluateOptOut,
  filterNoPromise,
  getRecoveryPolicy,
  REASON_CODES,
} from '../src/engine/rules.js';
import {
  CASE_STATES,
  canTransition,
  transitionCase,
  RuleViolationError,
} from '../src/engine/stateMachine.js';

describe('Phase 3 — IST Re-attempt Date & Slot Validation', () => {
  // Friday, 2026-12-25 18:30:00 UTC === Saturday, 2026-12-26 00:00:00 IST
  const satMorningIst = new Date('2026-12-25T18:30:00.000Z');

  it('converts UTC timestamp to correct IST date across midnight boundary', () => {
    expect(formatIstDate(satMorningIst)).toBe('2026-12-26');
    const lateUtc = new Date('2026-12-25T18:29:59.000Z'); // 23:59:59 IST on Dec 25
    expect(formatIstDate(lateUtc)).toBe('2026-12-25');
  });

  it('computes 0–3 day allowed dates excluding Sunday', () => {
    // Dec 26 (Sat), Dec 27 (Sun - excluded), Dec 28 (Mon), Dec 29 (Tue)
    expect(getAllowedReattemptDates(satMorningIst)).toEqual([
      '2026-12-26',
      '2026-12-28',
      '2026-12-29',
    ]);
  });

  it('accepts valid slots (morning, afternoon, evening) on allowed IST dates', () => {
    for (const slot of ['morning', 'afternoon', 'evening']) {
      const res = validateReattempt({ date: '2026-12-28', slot, now: satMorningIst });
      expect(res.valid).toBe(true);
      expect(res.errors).toHaveLength(0);
    }
  });

  it('rejects Sunday with a valid suggested alternative date', () => {
    const res = validateReattempt({ date: '2026-12-27', slot: 'morning', now: satMorningIst });
    expect(res.valid).toBe(false);
    expect(res.errors[0].code).toBe('SUNDAY_NOT_ALLOWED');
    expect(res.errors[0].suggestion).toBe('2026-12-28');
  });

  it('rejects past dates and dates beyond +3 days IST', () => {
    const past = validateReattempt({ date: '2026-12-25', slot: 'morning', now: satMorningIst });
    expect(past.valid).toBe(false);
    expect(past.errors[0].code).toBe('DATE_OUT_OF_RANGE');

    const tooFar = validateReattempt({ date: '2026-12-30', slot: 'evening', now: satMorningIst });
    expect(tooFar.valid).toBe(false);
    expect(tooFar.errors[0].code).toBe('DATE_OUT_OF_RANGE');
  });

  it('rejects malformed dates, impossible calendar dates, and invalid slots', () => {
    const badCal = validateReattempt({ date: '2026-02-30', slot: 'morning', now: satMorningIst });
    expect(badCal.valid).toBe(false);
    expect(badCal.errors[0].code).toBe('INVALID_DATE_FORMAT');

    const badSlot = validateReattempt({ date: '2026-12-26', slot: 'midnight', now: satMorningIst });
    expect(badSlot.valid).toBe(false);
    expect(badSlot.errors[0].code).toBe('INVALID_SLOT');
  });
});

describe('Phase 3 — Address Completeness & TMS Pincode Serviceability', () => {
  it('accepts complete address with house/flat, landmark, and 6-digit pincode', () => {
    const res = validateAddressCompleteness({
      line1: 'Flat 302, Shanti Apartments, Sector 21',
      landmark: 'SBI ATM',
      pincode: '560038',
      city: 'Bengaluru',
    });
    expect(res.valid).toBe(true);
    expect(res.errors).toHaveLength(0);
  });

  it('rejects bare city name, missing landmark, and invalid pincodes', () => {
    const bareCity = validateAddressCompleteness({
      line1: 'Pune',
      landmark: '',
      pincode: '41102',
      city: 'Pune',
    });
    expect(bareCity.valid).toBe(false);
    const codes = bareCity.errors.map((e) => e.code);
    expect(codes).toContain('INCOMPLETE_LINE1');
    expect(codes).toContain('MISSING_LANDMARK');
    expect(codes).toContain('INVALID_PINCODE_FORMAT');
  });

  it('rejects unserviceable pincode via pincodeService and skips TMS on bad format', async () => {
    const pincodeService = {
      checkServiceability: vi.fn(async (pin) => ({
        pincode: pin,
        valid: true,
        serviceable: pin === '411021',
        source: 'tms',
      })),
    };

    const badFmt = await validateAddressUpdate({
      line1: 'Flat 12, Rose Residency',
      landmark: 'Metro Station',
      pincode: '012345',
      pincodeService,
    });
    expect(badFmt.valid).toBe(false);
    expect(pincodeService.checkServiceability).not.toHaveBeenCalled();

    const unserviceable = await validateAddressUpdate({
      line1: 'Flat 12, Rose Residency',
      landmark: 'Metro Station',
      pincode: '999999',
      pincodeService,
    });
    expect(unserviceable.valid).toBe(false);
    expect(unserviceable.errors[0].code).toBe('UNSERVICEABLE_PINCODE');

    const ok = await validateAddressUpdate({
      line1: 'Flat 12, Rose Residency',
      landmark: 'Metro Station',
      pincode: '411021',
      pincodeService,
    });
    expect(ok.valid).toBe(true);
    expect(ok.serviceable).toBe(true);
  });

  it('fails closed if pincodeService is omitted', async () => {
    const res = await validateAddressUpdate({
      line1: 'Flat 12, Rose Residency',
      landmark: 'Metro Station',
      pincode: '411021',
    });
    expect(res.valid).toBe(false);
    expect(res.errors[0].code).toBe('PINCODE_SERVICE_REQUIRED');
  });
});

describe('Phase 3 — One-Reminder Cap, STOP Opt-Out & No-Promise Guardrail', () => {
  it('enforces max 1 reminder and blocks opted-out or takeover cases', () => {
    expect(canSendReminder({ remindersSent: 0, state: 'AWAITING_CUSTOMER' })).toEqual({
      allowed: true,
      reason: null,
    });
    expect(canSendReminder({ remindersSent: 1, state: 'AWAITING_CUSTOMER' })).toEqual({
      allowed: false,
      reason: 'MAX_REMINDERS_REACHED',
    });
    expect(canSendReminder({ remindersSent: 0, optedOut: true })).toEqual({
      allowed: false,
      reason: 'OPTED_OUT',
    });
    expect(canSendReminder({ remindersSent: 0, humanTakeover: true })).toEqual({
      allowed: false,
      reason: 'HUMAN_TAKEOVER',
    });
    expect(canSendReminder({ remindersSent: 0, state: 'RESCUED' })).toEqual({
      allowed: false,
      reason: 'INVALID_STATE',
    });
  });

  it('detects STOP opt-out across English, Hinglish, Hindi, and Tamil', () => {
    expect(isOptOutMessage('STOP')).toBe(true);
    expect(isOptOutMessage('Please stop messaging me')).toBe(true);
    expect(isOptOutMessage('Message mat bhejo')).toBe(true);
    expect(isOptOutMessage('मैसेज बंद करो')).toBe(true);
    expect(isOptOutMessage('நிறுத்து')).toBe(true);
    expect(isOptOutMessage('Please deliver tomorrow morning')).toBe(false);

    expect(evaluateOptOut({ text: 'STOP', alreadyOptedOut: false })).toEqual({
      optOut: true,
      sendFinalConfirmation: true,
      blockAllOutreach: true,
    });
    expect(evaluateOptOut({ text: 'STOP', alreadyOptedOut: true })).toEqual({
      optOut: true,
      sendFinalConfirmation: false,
      blockAllOutreach: true,
    });
  });

  it('blocks unauthorized discount/refund/free-delivery promises while allowing policy refusals', () => {
    expect(filterNoPromise('We will give you 10% off if you accept today.').allowed).toBe(false);
    expect(filterNoPromise('I guarantee a refund once delivered.').allowed).toBe(false);
    expect(filterNoPromise('Enjoy free delivery on this order.').allowed).toBe(false);
    expect(filterNoPromise('हम आपको छूट देंगे।').allowed).toBe(false);
    expect(filterNoPromise('தள்ளுபடி தருவோம்.').allowed).toBe(false);

    expect(
      filterNoPromise(
        'I cannot offer a refund or discount. We can reschedule your delivery or arrange a return.'
      ).allowed
    ).toBe(true);
    // Regression: Tamil & Hindi safe policy refusals must not be falsely blocked
    expect(
      filterNoPromise(
        'தள்ளுபடி, பணம் திரும்பப் பெறுதல் அல்லது இலவச டெலிவரியை என்னால் உறுதியளிக்க முடியாது.'
      ).allowed
    ).toBe(true);
    expect(
      filterNoPromise('मैं रिफंड, छूट या मुफ्त डिलीवरी का वादा नहीं कर सकता।').allowed
    ).toBe(true);
    // Still blocks actual Tamil promises without negation
    expect(filterNoPromise('இலவச டெலிவரி கிடைக்கும்.').allowed).toBe(false);
  });

  it('defines a recovery policy for all 5 NDR reason codes', () => {
    for (const reason of REASON_CODES) {
      const policy = getRecoveryPolicy(reason);
      expect(policy).toBeTruthy();
      expect(policy.requiresConfirmation).toBe(true);
    }
  });
});

describe('Phase 3 — Recovery Case State Machine', () => {
  it('supports happy path NEW -> OUTREACH_QUEUED -> AWAITING_CUSTOMER -> AWAITING_CONFIRMATION -> WRITEBACK_PENDING -> RESCUED', () => {
    let c = { id: 'c1', state: 'NEW', reminders_sent: 0, opted_out: false };
    c = transitionCase(c, 'OUTREACH_QUEUED');
    c = transitionCase(c, 'AWAITING_CUSTOMER');
    c = transitionCase(c, 'AWAITING_CONFIRMATION');
    c = transitionCase(c, 'WRITEBACK_PENDING', { confirmed: true, outcome: 'reattempt' });
    c = transitionCase(c, 'RESCUED', { outcome: 'reattempt' });
    expect(c.state).toBe('RESCUED');
    expect(c.outcome).toBe('reattempt');
    expect(c.resolved_at).toBeTruthy();
    expect(canTransition('RESCUED', 'AWAITING_CUSTOMER')).toBe(false);
  });

  it('enforces max 1 reminder inside state transitions', () => {
    const c0 = { id: 'c2', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false };
    const c1 = transitionCase(c0, 'REMINDER_SENT');
    expect(c1.reminders_sent).toBe(1);

    const back = transitionCase(c1, 'AWAITING_CUSTOMER');
    expect(() => transitionCase(back, 'REMINDER_SENT')).toThrow(RuleViolationError);
  });

  it('requires customer confirmation before WRITEBACK_PENDING (except opt_out)', () => {
    const c = { id: 'c3', state: 'AWAITING_CONFIRMATION', reminders_sent: 0, opted_out: false };
    expect(() => transitionCase(c, 'WRITEBACK_PENDING', { outcome: 'reattempt' })).toThrow(
      /confirmation/i
    );
    const optOut = transitionCase(c, 'WRITEBACK_PENDING', { outcome: 'opt_out' });
    expect(optOut.state).toBe('WRITEBACK_PENDING');
  });

  it('locks OPTED_OUT as terminal and blocks outreach after opt-out', () => {
    const c = { id: 'c4', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false };
    const out = transitionCase(c, 'OPTED_OUT');
    expect(out.state).toBe('OPTED_OUT');
    expect(out.opted_out).toBe(true);
    expect(out.outcome).toBe('opt_out');
    expect(() => transitionCase(out, 'REMINDER_SENT')).toThrow(RuleViolationError);

    const flagged = { id: 'c5', state: 'NEW', reminders_sent: 0, opted_out: true };
    expect(() => transitionCase(flagged, 'OUTREACH_QUEUED')).toThrow(/opted-out/i);
  });

  it('allows non-response escalation: AWAITING_CUSTOMER -> REMINDER_SENT -> VOICE_QUEUED -> VOICE_ATTEMPTED -> ESCALATED_TO_HUMAN', () => {
    let c = { id: 'c6', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false };
    c = transitionCase(c, 'REMINDER_SENT');
    c = transitionCase(c, 'VOICE_QUEUED');
    c = transitionCase(c, 'VOICE_ATTEMPTED');
    c = transitionCase(c, 'ESCALATED_TO_HUMAN', { outcome: 'no_reply' });
    expect(c.state).toBe('ESCALATED_TO_HUMAN');
    expect(CASE_STATES).toContain(c.state);
  });
});
