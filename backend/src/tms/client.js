import { env } from '../config/env.js';
import { globalTmsRateLimiter, PRIORITY } from './rateLimiter.js';

export class TmsError extends Error {
  constructor(message, { status = 502, code = 'TMS_ERROR', details = null } = {}) {
    super(message);
    this.name = 'TmsError';
    this.statusCode = status;
    this.code = code;
    this.details = details;
  }
}

export function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 2000;
  const seconds = Number(headerVal);
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    return Math.max(500, dateMs - Date.now());
  }
  return 2000;
}

export class TmsClient {
  constructor({
    baseUrl = env.TMS_BASE_URL,
    apiKey = env.TMS_API_KEY,
    rateLimiter = globalTmsRateLimiter,
    fetchImpl = fetch,
    maxRetries = 3,
    baseBackoffMs = 400,
    timeoutMs = 10_000,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.rateLimiter = rateLimiter;
    this.fetchImpl = fetchImpl;
    this.maxRetries = maxRetries;
    this.baseBackoffMs = baseBackoffMs;
    this.timeoutMs = timeoutMs;
  }

  async request(
    path,
    { method = 'GET', body = null, headers = {}, priority = PRIORITY.MEDIUM, skipAuth = false } = {}
  ) {
    let lastError = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.rateLimiter.schedule(async () => {
          const reqHeaders = {
            Accept: 'application/json',
            ...headers,
          };
          if (!skipAuth) {
            if (!this.apiKey) {
              throw new TmsError('TMS_API_KEY is not configured', {
                status: 500,
                code: 'TMS_KEY_MISSING',
              });
            }
            reqHeaders.Authorization = `Bearer ${this.apiKey}`;
          }
          if (body !== null) {
            reqHeaders['Content-Type'] = 'application/json';
          }

          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), this.timeoutMs);
          try {
            return await this.fetchImpl(`${this.baseUrl}${path}`, {
              method,
              headers: reqHeaders,
              body: body !== null ? JSON.stringify(body) : undefined,
              signal: controller.signal,
            });
          } finally {
            clearTimeout(timer);
          }
        }, priority);

        if (res.status === 429) {
          const waitMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
          this.rateLimiter.pauseFor(waitMs);
          if (attempt < this.maxRetries) {
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          throw new TmsError('TMS rate limit exceeded (429)', {
            status: 429,
            code: 'TMS_RATE_LIMITED',
          });
        }

        const rawText = await res.text();
        let parsed = null;
        try {
          parsed = rawText ? JSON.parse(rawText) : {};
        } catch {
          parsed = { raw: rawText };
        }

        if (res.status >= 500) {
          lastError = new TmsError(`TMS server error (${res.status}) on ${method} ${path}`, {
            status: res.status,
            code: 'TMS_UPSTREAM_5XX',
            details: parsed,
          });
          if (attempt < this.maxRetries) {
            const jitter = Math.floor(Math.random() * 150);
            const delay = this.baseBackoffMs * Math.pow(2, attempt) + jitter;
            await new Promise((r) => setTimeout(r, delay));
            continue;
          }
          throw lastError;
        }

        if (!res.ok) {
          throw new TmsError(`TMS client error (${res.status}) on ${method} ${path}`, {
            status: res.status,
            code: 'TMS_CLIENT_ERROR',
            details: parsed,
          });
        }

        return parsed;
      } catch (err) {
        if (err instanceof TmsError && err.statusCode < 500 && err.statusCode !== 429) {
          throw err;
        }
        lastError =
          err instanceof TmsError
            ? err
            : new TmsError(`TMS network/timeout error on ${method} ${path}: ${err.message}`, {
                status: 504,
                code: 'TMS_NETWORK_ERROR',
              });
        if (attempt < this.maxRetries) {
          const jitter = Math.floor(Math.random() * 150);
          const delay = this.baseBackoffMs * Math.pow(2, attempt) + jitter;
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        throw lastError;
      }
    }

    throw lastError;
  }

  createSandboxTenant(name) {
    return this.request('/v1/sandbox/tenants', {
      method: 'POST',
      body: { name },
      priority: PRIORITY.HIGH,
      skipAuth: true,
    });
  }

  fetchNdrPage({ status = 'open', page = 1, perPage = 50, awb = null } = {}) {
    const params = new URLSearchParams({ status, page: String(page), per_page: String(perPage) });
    if (awb) params.set('awb', awb);
    return this.request(`/v1/ndr?${params.toString()}`, { priority: PRIORITY.LOW });
  }

  /**
   * Paginates through all NDR pages. Never silently skips failed pages.
   */
  async fetchAllNdrs({ status = 'open', perPage = 50, onPage = null } = {}) {
    let page = 1;
    const all = [];
    while (page !== null) {
      const resp = await this.fetchNdrPage({ status, page, perPage });
      const rows = Array.isArray(resp.data) ? resp.data : [];
      if (onPage) {
        await onPage(rows, resp);
      }
      all.push(...rows);
      page = resp.next_page ?? null;
    }
    return all;
  }

  getShipment(awb) {
    return this.request(`/v1/shipments/${encodeURIComponent(awb)}`, { priority: PRIORITY.MEDIUM });
  }

  checkPincode(pincode) {
    return this.request(`/v1/pincodes/${encodeURIComponent(pincode)}`, {
      priority: PRIORITY.HIGH,
    });
  }

  postReattempt(awb, payload, idempotencyKey) {
    return this.request(`/v1/shipments/${encodeURIComponent(awb)}/reattempt`, {
      method: 'POST',
      body: payload,
      headers: { 'Idempotency-Key': idempotencyKey },
      priority: PRIORITY.HIGH,
    });
  }

  postAddress(awb, payload, idempotencyKey) {
    return this.request(`/v1/shipments/${encodeURIComponent(awb)}/address`, {
      method: 'POST',
      body: payload,
      headers: { 'Idempotency-Key': idempotencyKey },
      priority: PRIORITY.HIGH,
    });
  }

  postPaymentMode(awb, payload, idempotencyKey) {
    return this.request(`/v1/shipments/${encodeURIComponent(awb)}/payment-mode`, {
      method: 'POST',
      body: payload,
      headers: { 'Idempotency-Key': idempotencyKey },
      priority: PRIORITY.HIGH,
    });
  }

  postRto(awb, payload, idempotencyKey) {
    return this.request(`/v1/shipments/${encodeURIComponent(awb)}/rto`, {
      method: 'POST',
      body: payload,
      headers: { 'Idempotency-Key': idempotencyKey },
      priority: PRIORITY.HIGH,
    });
  }

  postOptOut(awb, idempotencyKey) {
    return this.request(`/v1/shipments/${encodeURIComponent(awb)}/opt-out`, {
      method: 'POST',
      body: {},
      headers: { 'Idempotency-Key': idempotencyKey },
      priority: PRIORITY.HIGH,
    });
  }

  createSandboxNdr(payload) {
    return this.request('/v1/sandbox/ndr', {
      method: 'POST',
      body: payload,
      priority: PRIORITY.HIGH,
    });
  }
}
