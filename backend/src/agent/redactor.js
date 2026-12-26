const INDIAN_PHONE_REGEX = /(?:\+91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}/g;
const GENERIC_PHONE_REGEX = /\b\d{10,12}\b/g;

// Matches street/house/flat lines for log redaction (preserving non-address text around it)
const ADDRESS_LINE_REGEX =
  /\b(?:flat|house|h\.?\s?no|plot|apt|apartment|villa|floor|bldg|building|tower)\s*#?\s*[\w/.-]+(?:,\s*[^.\n,]{2,40}){0,3}/gi;

/**
 * Strips phone numbers from text while leaving address-correction text intact
 * for transient NLU extraction inside Gemini.
 */
export function redactForLlmInput(text) {
  return String(text || '')
    .replace(INDIAN_PHONE_REGEX, '[PHONE_REDACTED]')
    .replace(GENERIC_PHONE_REGEX, (match) => (match.length >= 10 ? '[PHONE_REDACTED]' : match));
}

/**
 * Redacts phone numbers, known customer names, stored address lines, and
 * street/house expressions before persisting AI/eval logs.
 */
export function redactForLog(text, { customerName = '', storedAddress = null } = {}) {
  let out = redactForLlmInput(text);

  if (customerName && customerName.trim().length >= 2) {
    const escaped = customerName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), '[NAME_REDACTED]');
  }

  if (storedAddress && typeof storedAddress === 'object') {
    for (const field of ['line1', 'landmark']) {
      const val = String(storedAddress[field] || '').trim();
      if (val.length >= 4) {
        const escaped = val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out = out.replace(new RegExp(escaped, 'gi'), '[ADDR_REDACTED]');
      }
    }
  }

  out = out.replace(ADDRESS_LINE_REGEX, '[ADDR_REDACTED]');
  return out;
}

/**
 * Returns strictly non-PII shipment context safe to include in Gemini prompts.
 * Never includes customer.phone, customer.name, or stored address.line1.
 */
export function sanitizeShipmentContext(shipment = {}, ndrEvent = {}) {
  const items = Array.isArray(shipment.items) ? shipment.items : [];
  const itemSummary =
    items.length > 0
      ? items.map((it) => `${it.name || 'Item'} x${it.qty || 1}`).join(', ')
      : 'Order item';

  return {
    awb: shipment.awb || ndrEvent.awb || 'UNKNOWN',
    brand: shipment.brand || ndrEvent.brand || 'Brand',
    item_summary: itemSummary,
    cod_amount: shipment.cod_amount ?? ndrEvent.cod_amount ?? 0,
    payment_mode: shipment.payment_mode || ndrEvent.payment_mode || 'COD',
    reason_code: ndrEvent.reason_code || 'CUSTOMER_NOT_REACHABLE',
    courier_remark: ndrEvent.courier_remark || null,
    attempt_no: ndrEvent.attempt_no ?? 1,
    city: shipment.current_address?.city || ndrEvent.address?.city || null,
  };
}

const SENSITIVE_KEYS = new Set(['phone', 'line1', 'landmark', 'address', 'customer_name', 'name']);

/**
 * Recursively masks PII fields inside tool inputs/outputs before saving to agent_actions.
 */
export function redactToolPayload(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactForLog(value);
  if (Array.isArray(value)) return value.map(redactToolPayload);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase()) && v !== null && v !== undefined && v !== '') {
        out[k] = k.toLowerCase().includes('phone')
          ? '[PHONE_REDACTED]'
          : k.toLowerCase().includes('name')
            ? '[NAME_REDACTED]'
            : '[ADDR_REDACTED]';
      } else {
        out[k] = redactToolPayload(v);
      }
    }
    return out;
  }
  return value;
}
