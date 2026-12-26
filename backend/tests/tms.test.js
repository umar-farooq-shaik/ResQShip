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
});
