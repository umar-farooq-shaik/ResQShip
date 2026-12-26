import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApp } from '../src/app.js';
import { TmsRateLimiter, PRIORITY } from '../src/tms/rateLimiter.js';
import { TmsClient, TmsError } from '../src/tms/client.js';
import { TmsWriteBackService, buildIdempotencyKey } from '../src/tms/writeBack.js';
import { PincodeService } from '../src/tms/pincodes.js';
import { TmsSyncService } from '../src/tms/sync.js';
import { hashPhone, maskPhone, encryptPhone, decryptPhone } from '../src/utils/crypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('P2.1 Foundation & Security Constraints', () => {
  it('GET /health returns ok', async () => {
    const app = createApp();
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('encrypts, decrypts, hashes, and masks customer phone numbers', () => {
    const phone = '9167021521';
    const enc = encryptPhone(phone);
    expect(enc).not.toContain(phone);
    expect(decryptPhone(enc)).toBe(phone);
    expect(maskPhone(phone)).toBe('+91******1521');
    expect(hashPhone(phone)).toHaveLength(64);
  });

  it('001_init.sql defines all 14 tables, uniqueness constraints, and RLS', () => {
    const sqlPath = path.resolve(__dirname, '../../supabase/migrations/001_init.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const tables = [
      'user_accounts', 'customers', 'shipments', 'delivery_attempts',
      'ndr_events', 'recovery_cases', 'conversations', 'messages',
      'agent_actions', 'tms_write_logs', 'voice_call_records',
      'pincode_serviceability', 'shipment_timeline_events', 'audit_logs',
    ];
    for (const t of tables) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${t}`);
      expect(sql).toContain(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
    }
    expect(sql).toContain('ndr_id TEXT NOT NULL UNIQUE');
    expect(sql).toContain('ndr_event_id UUID NOT NULL UNIQUE');
    expect(sql).toContain('idempotency_key TEXT NOT NULL UNIQUE');
  });

  it('frontend contains zero references to SUPABASE_SERVICE_ROLE_KEY or TMS_API_KEY', () => {
    const feDir = path.resolve(__dirname, '../../frontend/src');
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
      });
    for (const file of walk(feDir)) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
      expect(content).not.toContain('TMS_API_KEY');
    }
  });
});

describe('P2.2 Global TMS Rate Limiter, Retries, Pagination & Idempotency', () => {
  it('enforces priority order HIGH > MEDIUM > LOW and caps window', async () => {
    let fakeNow = 1_000_000;
    const limiter = new TmsRateLimiter({ maxRequests: 2, windowMs: 60_000, nowFn: () => fakeNow });
    const order = [];

    // Fill window with 2 immediate calls
    await Promise.all([
      limiter.schedule(() => order.push('init1'), PRIORITY.MEDIUM),
      limiter.schedule(() => order.push('init2'), PRIORITY.MEDIUM),
    ]);

    // Queue LOW then HIGH while window is full
    const pLow = limiter.schedule(() => order.push('low'), PRIORITY.LOW);
    const pHigh = limiter.schedule(() => order.push('high'), PRIORITY.HIGH);

    // Advance time past window and trigger drain
    fakeNow += 61_000;
    limiter._drain();
    await Promise.all([pLow, pHigh]);

    expect(order).toEqual(['init1', 'init2', 'high', 'low']);
  });

  it('retries 5xx responses with backoff and succeeds on 3rd attempt', async () => {
    let calls = 0;
    const mockFetch = vi.fn(async () => {
      calls++;
      if (calls < 3) {
        return new Response(JSON.stringify({ error: 'flaky' }), { status: 500 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const limiter = new TmsRateLimiter({ maxRequests: 100 });
    const client = new TmsClient({
      apiKey: 'test-key',
      rateLimiter: limiter,
      fetchImpl: mockFetch,
      baseBackoffMs: 10,
      maxRetries: 3,
    });

    const res = await client.getShipment('DLV123');
    expect(res).toEqual({ ok: true });
    expect(calls).toBe(3);
  });

  it('handles 429 Retry-After and retries', async () => {
    let calls = 0;
    const mockFetch = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'Retry-After': '0.02' } });
      }
      return new Response(JSON.stringify({ pincode: '400013', valid: true, serviceable: true }), { status: 200 });
    });

    const limiter = new TmsRateLimiter({ maxRequests: 100 });
    const client = new TmsClient({
      apiKey: 'test-key',
      rateLimiter: limiter,
      fetchImpl: mockFetch,
      baseBackoffMs: 10,
      maxRetries: 2,
    });

    const res = await client.checkPincode('400013');
    expect(res.serviceable).toBe(true);
    expect(calls).toBe(2);
  });

  it('paginates until next_page is null and throws on failed page without silent skip', async () => {
    const mockFetch = vi.fn(async (url) => {
      if (url.includes('page=1')) {
        return new Response(JSON.stringify({ data: [{ ndr_id: 'N1' }], next_page: 2 }), { status: 200 });
      }
      return new Response('server error', { status: 500 });
    });

    const limiter = new TmsRateLimiter({ maxRequests: 100 });
    const client = new TmsClient({
      apiKey: 'test-key',
      rateLimiter: limiter,
      fetchImpl: mockFetch,
      baseBackoffMs: 5,
      maxRetries: 1,
    });

    await expect(client.fetchAllNdrs()).rejects.toBeInstanceOf(TmsError);
  });

  it('reconciles lost-successful-write via GET /v1/shipments/{awb}', async () => {
    const mockFetch = vi.fn(async (url, opts) => {
      if (opts.method === 'POST') {
        expect(opts.headers['Idempotency-Key']).toBeTruthy();
        return new Response('gateway timeout', { status: 504 });
      }
      // GET /v1/shipments/{awb} shows the reattempt was actually applied!
      return new Response(
        JSON.stringify({
          awb: 'DLV999',
          next_attempt: { date: '2026-12-26', slot: 'morning' },
        }),
        { status: 200 }
      );
    });

    const limiter = new TmsRateLimiter({ maxRequests: 100 });
    const client = new TmsClient({
      apiKey: 'test-key',
      rateLimiter: limiter,
      fetchImpl: mockFetch,
      baseBackoffMs: 5,
      maxRetries: 0,
    });

    const writeBack = new TmsWriteBackService({ tmsClient: client, db: null });
    const res = await writeBack.executeWrite({
      caseId: 'case-1',
      shipmentId: 'ship-1',
      awb: 'DLV999',
      actionType: 'reattempt',
      payload: { date: '2026-12-26', slot: 'morning', note: 'test' },
    });

    expect(res.status).toBe('reconciled');
    expect(res.idempotencyKey).toBe(
      buildIdempotencyKey('case-1', 'reattempt', { date: '2026-12-26', slot: 'morning', note: 'test' })
    );
  });

  it('rejects malformed pincode before hitting TMS and queries TMS for valid format', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify({ pincode: '411021', valid: true, serviceable: true }), { status: 200 })
    );
    const limiter = new TmsRateLimiter({ maxRequests: 100 });
    const client = new TmsClient({ apiKey: 'test-key', rateLimiter: limiter, fetchImpl: mockFetch });
    const pincodeSvc = new PincodeService({ tmsClient: client });

    const bad = await pincodeSvc.checkServiceability('41102');
    expect(bad.valid).toBe(false);
    expect(bad.source).toBe('format_validation');
    expect(mockFetch).not.toHaveBeenCalled();

    const good = await pincodeSvc.checkServiceability('411021');
    expect(good.valid).toBe(true);
    expect(good.serviceable).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('preserves existing non-null customer preferred_language when an unrelated shipment sync arrives with the same phone_hash', async () => {
    const tables = {
      customers: [],
      shipments: [],
      delivery_attempts: [],
      ndr_events: [],
      recovery_cases: [],
      shipment_timeline_events: [],
    };
    let seq = 1;
    const db = {
      tables,
      from(table) {
        let filters = [];
        let op = 'select';
        let payload = null;
        let opts = {};
        let wantSingle = false;
        let wantMaybe = false;
        const q = {
          select() { return q; },
          eq(col, val) { filters.push((r) => r[col] === val); return q; },
          insert(row) { op = 'insert'; payload = row; return q; },
          upsert(row, o = {}) { op = 'upsert'; payload = row; opts = o; return q; },
          single() { wantSingle = true; return q.then((r) => r); },
          maybeSingle() { wantMaybe = true; return q.then((r) => r); },
          then(resolve) {
            const rows = tables[table];
            if (op === 'insert') {
              const added = { id: `${table}-${seq++}`, ...structuredClone(payload) };
              rows.push(added);
              return resolve({ data: wantSingle || wantMaybe ? added : [added], error: null });
            }
            if (op === 'upsert') {
              const cols = String(opts.onConflict || 'id').split(',').map((c) => c.trim());
              const idx = rows.findIndex((r) => cols.every((c) => r[c] === payload[c]));
              if (idx >= 0) {
                if (opts.ignoreDuplicates) return resolve({ data: null, error: null });
                rows[idx] = { ...rows[idx], ...structuredClone(payload) };
                return resolve({ data: wantSingle || wantMaybe ? rows[idx] : [rows[idx]], error: null });
              }
              const added = { id: `${table}-${seq++}`, ...structuredClone(payload) };
              rows.push(added);
              return resolve({ data: wantSingle || wantMaybe ? added : [added], error: null });
            }
            const matched = rows.filter((r) => filters.every((f) => f(r)));
            return resolve({ data: wantMaybe ? matched[0] || null : matched, error: null });
          },
        };
        return q;
      },
    };

    const sync = new TmsSyncService({ tmsClient: {}, db });
    await sync.persistNdrEvent({
      ndr_id: 'NDRS-1',
      awb: 'DLVS-1',
      brand: 'BrandA',
      reason_code: 'COD_NOT_READY',
      attempt_no: 1,
      attempted_at: '2026-12-26T10:00:00.000Z',
      customer: { name: 'Shared Phone', phone: '9876543210', preferred_language: 'hi' },
    });
    await sync.persistNdrEvent({
      ndr_id: 'NDRS-2',
      awb: 'DLVS-2',
      brand: 'BrandB',
      reason_code: 'CUSTOMER_NOT_REACHABLE',
      attempt_no: 1,
      attempted_at: '2026-12-26T10:05:00.000Z',
      customer: {
        name: 'Shared Phone',
        phone: '9876543210',
        preferred_language: 'hinglish',
        preferred_language_authoritative: true,
      },
    });

    expect(tables.customers).toHaveLength(1);
    expect(tables.customers[0].preferred_language).toBe('hi');

    await sync.persistNdrEvent(
      {
        ndr_id: 'NDRS-3',
        awb: 'DLVS-3',
        brand: 'BrandC',
        reason_code: 'CUSTOMER_NOT_REACHABLE',
        attempt_no: 1,
        attempted_at: '2026-12-26T10:10:00.000Z',
        customer: { name: 'Shared Phone', phone: '9876543210', preferred_language: 'ta' },
      },
      { authoritativeLanguage: true }
    );
    expect(tables.customers[0].preferred_language).toBe('ta');
  });
});
