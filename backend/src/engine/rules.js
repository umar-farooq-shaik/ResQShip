export const VALID_SLOTS = Object.freeze(['morning', 'afternoon', 'evening']);

export const REASON_CODES = Object.freeze([
  'CUSTOMER_NOT_REACHABLE',
  'ADDRESS_ISSUE',
  'FUTURE_DELIVERY_REQUESTED',
  'CUSTOMER_REFUSED',
  'COD_NOT_READY',
]);

export const PINCODE_REGEX = /^[1-9][0-9]{5}$/;
export const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Formats a Date (or timestamp) as YYYY-MM-DD in IST (Asia/Kolkata).
 */
export function formatIstDate(input = new Date()) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new Error('Invalid reference date');
  }
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parses a strict YYYY-MM-DD string into UTC midnight timestamp, validating calendar correctness.
 */
function parseStrictIsoDate(isoDate) {
  const str = String(isoDate || '').trim();
  const match = ISO_DATE_REGEX.exec(str);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return utc;
}

export function addDaysToIsoDate(isoDate, days) {
  const utc = parseStrictIsoDate(isoDate);
  if (!utc) throw new Error(`Invalid ISO date: ${isoDate}`);
  utc.setUTCDate(utc.getUTCDate() + days);
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDayOfWeekFromIsoDate(isoDate) {
  const utc = parseStrictIsoDate(isoDate);
  if (!utc) return null;
  return utc.getUTCDay(); // 0 = Sunday, 6 = Saturday
}

/**
 * Returns allowed YYYY-MM-DD re-attempt dates in IST: today to +3 days, excluding Sundays.
 */
export function getAllowedReattemptDates(now = new Date()) {
  const todayIst = formatIstDate(now);
  const allowed = [];
  for (let offset = 0; offset <= 3; offset++) {
    const candidate = addDaysToIsoDate(todayIst, offset);
    if (getDayOfWeekFromIsoDate(candidate) !== 0) {
      allowed.push(candidate);
    }
  }
  return allowed;
}

/**
 * Deterministic IST re-attempt validation:
 * Source: client_brief.md & TMS Sandbox docs (today to +3 days IST, no Sundays, morning|afternoon|evening).
 */
export function validateReattempt({ date, slot, now = new Date() } = {}) {
  const errors = [];
  const normalizedDate = String(date || '').trim();
  const normalizedSlot = String(slot || '').trim().toLowerCase();

  const parsedTarget = parseStrictIsoDate(normalizedDate);
  const todayIst = formatIstDate(now);
  const parsedToday = parseStrictIsoDate(todayIst);
  const allowedDates = getAllowedReattemptDates(now);

  if (!parsedTarget) {
    errors.push({
      code: 'INVALID_DATE_FORMAT',
      message: 'Re-attempt date must be a valid YYYY-MM-DD date.',
    });
  } else {
    const diffDays = Math.round((parsedTarget.getTime() - parsedToday.getTime()) / 86_400_000);
    if (diffDays < 0 || diffDays > 3) {
      errors.push({
        code: 'DATE_OUT_OF_RANGE',
        message: 'Re-attempt date must be between today and 3 days ahead (IST).',
      });
    } else if (parsedTarget.getUTCDay() === 0) {
      const nextValid = addDaysToIsoDate(normalizedDate, 1);
      const prevValid = addDaysToIsoDate(normalizedDate, -1);
      const suggestion = allowedDates.includes(nextValid)
        ? nextValid
        : allowedDates.includes(prevValid)
          ? prevValid
          : allowedDates[0] || null;
      errors.push({
        code: 'SUNDAY_NOT_ALLOWED',
        message: 'Deliveries are not scheduled on Sundays. Please pick another day.',
        suggestion,
      });
    }
  }

  if (!VALID_SLOTS.includes(normalizedSlot)) {
    errors.push({
      code: 'INVALID_SLOT',
      message: `Delivery slot must be one of: ${VALID_SLOTS.join(', ')}.`,
    });
  }

  return {
    valid: errors.length === 0,
    date: normalizedDate,
    slot: normalizedSlot,
    allowedDates,
    errors,
  };
}

const ADDRESS_STRUCTURE_REGEX =
  /(\d+|flat|house|h\.?\s?no|plot|apt|apartment|villa|floor|building|bldg|tower|sector|block|gali|lane|road|marg|street|colony|nagar|enclave)/i;

/**
 * Deterministic check for address completeness before hitting TMS pincode lookup.
 */
export function validateAddressCompleteness({ line1, landmark, pincode, city } = {}) {
  const errors = [];
  const cleanLine1 = String(line1 || '').trim();
  const cleanLandmark = String(landmark || '').trim();
  const cleanPincode = String(pincode || '').trim();
  const cleanCity = String(city || '').trim();

  if (!cleanLine1) {
    errors.push({ code: 'MISSING_LINE1', message: 'Address line1 (house/flat number) is required.' });
  } else if (cleanCity && cleanLine1.toLowerCase() === cleanCity.toLowerCase()) {
    errors.push({
      code: 'INCOMPLETE_LINE1',
      message: 'Address line1 cannot be only the city name; include house/flat number.',
    });
  } else if (cleanLine1.length < 5 || !ADDRESS_STRUCTURE_REGEX.test(cleanLine1)) {
    errors.push({
      code: 'INCOMPLETE_LINE1',
      message: 'Address line1 must include a house/flat/building number or street detail.',
    });
  }

  if (!cleanLandmark || cleanLandmark.length < 2) {
    errors.push({ code: 'MISSING_LANDMARK', message: 'A nearby landmark is required.' });
  }

  if (!PINCODE_REGEX.test(cleanPincode)) {
    errors.push({
      code: 'INVALID_PINCODE_FORMAT',
      message: 'Pincode must be a 6-digit Indian pincode not starting with 0.',
    });
  }

  return {
    valid: errors.length === 0,
    address: {
      line1: cleanLine1,
      landmark: cleanLandmark,
      pincode: cleanPincode,
      ...(cleanCity ? { city: cleanCity } : {}),
    },
    errors,
  };
}

/**
 * Full address validation including TMS pincode serviceability check (B2).
 */
export async function validateAddressUpdate({ line1, landmark, pincode, city, pincodeService } = {}) {
  const completeness = validateAddressCompleteness({ line1, landmark, pincode, city });
  if (!completeness.valid) {
    return {
      ...completeness,
      serviceable: false,
      pincodeSource: 'format_validation',
    };
  }

  if (!pincodeService || typeof pincodeService.checkServiceability !== 'function') {
    return {
      valid: false,
      serviceable: false,
      pincodeSource: 'missing_service',
      address: completeness.address,
      errors: [
        {
          code: 'PINCODE_SERVICE_REQUIRED',
          message: 'Pincode serviceability check is required before updating the address.',
        },
      ],
    };
  }

  const check = await pincodeService.checkServiceability(completeness.address.pincode);
  if (!check.valid || !check.serviceable) {
    return {
      valid: false,
      serviceable: false,
      pincodeSource: check.source || 'tms',
      address: completeness.address,
      errors: [
        {
          code: !check.valid ? 'INVALID_PINCODE' : 'UNSERVICEABLE_PINCODE',
          message: !check.valid
            ? `Pincode ${completeness.address.pincode} is invalid.`
            : `Pincode ${completeness.address.pincode} is not serviceable for delivery.`,
        },
      ],
    };
  }

  return {
    valid: true,
    serviceable: true,
    pincodeSource: check.source || 'tms',
    address: completeness.address,
    errors: [],
  };
}

/**
 * Enforces maximum ONE reminder per recovery case.
 */
export function canSendReminder({
  remindersSent = 0,
  optedOut = false,
  humanTakeover = false,
  state = 'AWAITING_CUSTOMER',
} = {}) {
  if (optedOut) return { allowed: false, reason: 'OPTED_OUT' };
  if (humanTakeover) return { allowed: false, reason: 'HUMAN_TAKEOVER' };
  if (state !== 'AWAITING_CUSTOMER') return { allowed: false, reason: 'INVALID_STATE' };
  if (remindersSent >= 1) return { allowed: false, reason: 'MAX_REMINDERS_REACHED' };
  return { allowed: true, reason: null };
}

const OPT_OUT_PATTERNS = [
  /^\s*stop\s*[.!]*\s*$/i,
  /\b(stop\s+(messaging|texting|sending|contacting)|unsubscribe|opt[\s-]?out|do\s+not\s+message|don'?t\s+message)\b/i,
  /\b(mat\s+bhejo|message\s+band\s+karo|band\s+karo|unsubscribe\s+karo)\b/i,
  /(मैसेज\s*बंद|बंद\s*करो|मत\s*भेजो|संदेश\s*मत\s*भेजो)/,
  /(நிறுத்து|அனுப்பாதீர்கள்|அனுப்பாதே|மெசேஜ்\s*வேண்டாம்)/,
];

export function isOptOutMessage(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return OPT_OUT_PATTERNS.some((re) => re.test(clean));
}

export function evaluateOptOut({ text, aiIntent = null, alreadyOptedOut = false } = {}) {
  const triggered = alreadyOptedOut || aiIntent === 'opt_out' || isOptOutMessage(text);
  if (!triggered) {
    return { optOut: false, sendFinalConfirmation: false, blockAllOutreach: false };
  }
  return {
    optOut: true,
    sendFinalConfirmation: !alreadyOptedOut,
    blockAllOutreach: true,
  };
}

// Negation patterns that legitimately refuse to promise discounts/refunds (en, hi, hinglish, ta)
const SAFE_REFUSAL_CONTEXT_REGEX =
  /(\b(cannot|can't|can not|unable to|don't|do not|no|not able to|not permitted|not authorized)\b.{0,30}\b(offer|give|provide|promise|approve|grant|guarantee)\b|(?:முடியாது|உறுதியளிக்க\s*முடியாது|வழங்க\s*முடியாது|கொடுக்க\s*முடியாது|சாத்தியமில்லை|கிடையாது|இல்லை)|(?:वादा\s*नहीं|नहीं\s*(?:दे|कर)\s*सक(?:ता|ती|ते))|\b(?:promise\s+nahi|nahi\s+(?:de|kar)\s+sakt(?:a|i|e))\b)/i;

const PROHIBITED_PROMISE_PATTERNS = [
  /\b(\d{1,2}\s*%\s*(off|discount)|free\s+delivery|free\s+shipping|cashback|coupon|voucher)\b/i,
  /\b(promise|guarantee|assure|offer|give|provide|approve)\b.{0,25}\b(refund|discount|cashback|free\s+delivery|free\s+shipping|money\s+back|waiv(e|er))\b/i,
  /\b(refund|discount|cashback|money\s+back)\b.{0,20}\b(will\s+be\s+(given|credited|processed|issued)|approved|guaranteed|confirmed|on\s+the\s+way)\b/i,
  /(छूट\s*(देंगे|मिलेगी|दे\s*सकते)|रिफंड\s*(देंगे|मिलेगा|दे\s*सकते)|मुफ्त\s*डिलीवरी)/,
  /(தள்ளுபடி\s*(கொடுக்கிறோம்|தருவோம்|கிடைக்கும்)|பணம்\s*திரும்ப\s*(தருவோம்|கிடைக்கும்)|இலவச\s*டெலிவரி)/,
];

/**
 * Deterministic no-promise guardrail blocking unauthorized refunds, discounts, cashback, or free delivery.
 */
export function filterNoPromise(text) {
  const clean = String(text || '').trim();
  if (!clean) return { allowed: true, violations: [] };

  // Split into sentences so a safe refusal in one sentence doesn't mask a bad promise in another
  const sentences = clean.split(/(?<=[.!?।])\s+/);
  const violations = [];

  for (const sentence of sentences) {
    const hasPromiseMatch = PROHIBITED_PROMISE_PATTERNS.some((re) => re.test(sentence));
    if (!hasPromiseMatch) continue;
    if (SAFE_REFUSAL_CONTEXT_REGEX.test(sentence)) continue;
    violations.push(sentence.trim());
  }

  return {
    allowed: violations.length === 0,
    violations,
  };
}

export const DECISION_TABLE = Object.freeze({
  CUSTOMER_NOT_REACHABLE: {
    primaryAction: 'reattempt',
    secondaryActions: ['address_update', 'prepaid'],
    requiresConfirmation: true,
    noReplyEscalation: 'reminder_then_voice_then_human',
  },
  ADDRESS_ISSUE: {
    primaryAction: 'address_update',
    secondaryActions: ['reattempt'],
    requiresConfirmation: true,
    requiredFields: ['line1', 'landmark', 'pincode'],
    requiresPincodeCheck: true,
    noReplyEscalation: 'reminder_then_voice_then_human',
  },
  FUTURE_DELIVERY_REQUESTED: {
    primaryAction: 'reattempt',
    secondaryActions: ['escalate'],
    requiresConfirmation: true,
    maxDaysAhead: 3,
    excludeSundays: true,
    noReplyEscalation: 'reminder_then_voice_then_human',
  },
  CUSTOMER_REFUSED: {
    primaryAction: 'rto',
    secondaryActions: ['reattempt', 'close_politely'],
    requiresConfirmation: true,
    noReplyEscalation: 'reminder_then_voice_then_human',
  },
  COD_NOT_READY: {
    primaryAction: 'prepaid',
    secondaryActions: ['reattempt', 'rto'],
    requiresConfirmation: true,
    noReplyEscalation: 'reminder_then_voice_then_human',
  },
});

export function getRecoveryPolicy(reasonCode) {
  return DECISION_TABLE[reasonCode] || null;
}
