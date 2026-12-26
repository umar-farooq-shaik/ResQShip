import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { TmsSyncService } from '../src/tms/sync.js';

function createSyncDb() {
  const tables = {
    customers: [],
    shipments: [],
    delivery_attempts: [],
    ndr_events: [],
    recovery_cases: [],
    shipment_timeline_events: [],
    audit_logs: [],
  };
  let seq = 1;

  function conflictKey(table, row, onConflict) {
    const cols = String(onConflict || 'id')
      .split(',')
      .map((c) => c.trim());
    return (existing) => cols.every((c) => existing[c] === row[c]);
  }

  return {
    tables,
    from(table) {
      let filters = [];
      let op = 'select';
      let payload = null;
      let upsertOpts = {};
      let wantSingle = false;
      let wantMaybe = false;

      const q = {
        select() {
          return q;
        },
        eq(col, val) {
          filters.push((r) => r[col] === val);
          return q;
        },
        insert(row) {
          op = 'insert';
          payload = row;
          return q;
        },
        upsert(row, opts = {}) {
          op = 'upsert';
          payload = row;
          upsertOpts = opts;
          return q;
        },
        single() {
          wantSingle = true;
          return q.then((r) => r);
        },
        maybeSingle() {
          wantMaybe = true;
          return q.then((r) => r);
        },
        then(resolve, reject) {
          try {
            const rows = tables[table];
            if (op === 'insert') {
              const added = { id: `${table}-${seq++}`, ...structuredClone(payload) };
              rows.push(added);
              return resolve({ data: wantSingle || wantMaybe ? added : [added], error: null });
            }
            if (op === 'upsert') {
              const matcher = conflictKey(table, payload, upsertOpts.onConflict);
              const idx = rows.findIndex(matcher);
              if (idx >= 0) {
                if (upsertOpts.ignoreDuplicates) {
                  return resolve({ data: null, error: null });
                }
                rows[idx] = { ...rows[idx], ...structuredClone(payload) };
                return resolve({ data: wantSingle || wantMaybe ? rows[idx] : [rows[idx]], error: null });
              }
              const added = { id: `${table}-${seq++}`, ...structuredClone(payload) };
              rows.push(added);
              return resolve({ data: wantSingle || wantMaybe ? added : [added], error: null });
            }
            const matched = rows.filter((r) => filters.every((f) => f(r)));
            return resolve({ data: wantMaybe ? matched[0] || null : matched, error: null });
          } catch (err) {
            if (reject) return reject(err);
            throw err;
          }
        },
      };
      return q;
    },
  };
}

describe('TMS Webhook Integration & Persistence', () => {
  const SECRET = 'test-shared-webhook-secret';
  const syntheticEvent = {
    ndr_id: 'NDR-SYNTH-WH-100',
    awb: 'DLV-SYNTH-WH-100',
    brand: 'SynthBrand',
    reason_code: 'CUSTOMER_NOT_REACHABLE',
    courier_remark: 'Phone switched off',
    attempt_no: 1,
    attempted_at: '2026-12-26T10:00:00.000Z',
    payment_mode: 'COD',
    cod_amount: 499,
    customer: {
      name: 'Synth Webhook User',
      phone: '9876500001',
      preferred_language: 'en',
    },
    address: {
      line1: '10 Test Lane',
      city: 'Pune',
      pincode: '411001',
    },
    items: [{ name: 'Test Item', qty: 1 }],
  };

  function setup(webhookSecret = SECRET) {
    const db = createSyncDb();
    const tmsClient = {
      fetchNdrPage: vi.fn(async () => ({ data: [syntheticEvent], next_page: null })),
    };
    const syncService = new TmsSyncService({ tmsClient, db });
    const authMiddleware = (req, _res, next) => {
      req.user = { id: 'u-ops', email: 'ops@test.local', role: 'ops_agent' };
      next();
    };
    const app = createApp({ db, syncService, webhookSecret, authMiddleware });
    return { db, tmsClient, syncService, app };
  }

  it('rejects missing, invalid, and unconfigured webhook secrets without modifying DB', async () => {
    const { db, app } = setup(SECRET);

    const missing = await request(app).post('/api/v1/webhooks/tms').send(syntheticEvent);
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('MISSING_WEBHOOK_SECRET');

    const invalid = await request(app)
      .post('/api/v1/webhooks/tms')
      .set('x-webhook-secret', 'wrong-secret')
      .send(syntheticEvent);
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.code).toBe('INVALID_WEBHOOK_SECRET');

    const unconfigured = setup('');
    const unconfRes = await request(unconfigured.app)
      .post('/api/v1/webhooks/tms')
      .set('x-webhook-secret', SECRET)
      .send(syntheticEvent);
    expect(unconfRes.status).toBe(503);
    expect(unconfRes.body.error.code).toBe('WEBHOOK_SECRET_NOT_CONFIGURED');

    expect(db.tables.ndr_events).toHaveLength(0);
    expect(db.tables.recovery_cases).toHaveLength(0);
    expect(db.tables.shipment_timeline_events).toHaveLength(0);
  });

  it('rejects malformed payload with 400 and causes zero DB state changes', async () => {
    const { db, app } = setup(SECRET);

    const res = await request(app)
      .post('/api/v1/webhooks/tms')
      .set('x-webhook-secret', SECRET)
      .send({ awb: 'MISSING-FIELDS' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_WEBHOOK_PAYLOAD');
    expect(db.tables.ndr_events).toHaveLength(0);
    expect(db.tables.recovery_cases).toHaveLength(0);
    expect(db.tables.shipment_timeline_events).toHaveLength(0);
  });

  it('persists valid authenticated event and deduplicates repeat delivery without duplicate DB/timeline rows', async () => {
    const { db, app } = setup(SECRET);

    const first = await request(app)
      .post('/api/v1/webhooks/tms')
      .set('x-webhook-secret', SECRET)
      .send({ data: syntheticEvent });

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      ok: true,
      ndr_id: syntheticEvent.ndr_id,
      inserted: true,
      deduplicated: false,
    });
    expect(db.tables.customers).toHaveLength(1);
    expect(db.tables.shipments).toHaveLength(1);
    expect(db.tables.delivery_attempts).toHaveLength(1);
    expect(db.tables.ndr_events).toHaveLength(1);
    expect(db.tables.recovery_cases).toHaveLength(1);
    expect(db.tables.recovery_cases[0].state).toBe('NEW');
    expect(db.tables.shipment_timeline_events).toHaveLength(1);
    expect(db.tables.shipment_timeline_events[0].event_type).toBe('NDR_CREATED');

    // Duplicate delivery (also tests Bearer secret form)
    const dup = await request(app)
      .post('/api/v1/webhooks/tms')
      .set('Authorization', `Bearer ${SECRET}`)
      .send(syntheticEvent);

    expect(dup.status).toBe(200);
    expect(dup.body).toMatchObject({
      ok: true,
      ndr_id: syntheticEvent.ndr_id,
      inserted: false,
      deduplicated: true,
    });
    expect(db.tables.ndr_events).toHaveLength(1);
    expect(db.tables.recovery_cases).toHaveLength(1);
    expect(db.tables.shipment_timeline_events).toHaveLength(1);
  });

  it('polling/sync fallback (POST /api/v1/tms/sync) ingests and deduplicates idempotently', async () => {
    const { db, tmsClient, app } = setup(SECRET);

    const r1 = await request(app).post('/api/v1/tms/sync').send({});
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ ok: true, pagesProcessed: 1, inserted: 1, deduplicated: 0 });
    expect(tmsClient.fetchNdrPage).toHaveBeenCalledTimes(1);

    const r2 = await request(app).post('/api/v1/tms/sync').send({});
    expect(r2.status).toBe(200);
    expect(r2.body).toMatchObject({ ok: true, pagesProcessed: 1, inserted: 0, deduplicated: 1 });
    expect(db.tables.recovery_cases).toHaveLength(1);
    expect(db.tables.shipment_timeline_events).toHaveLength(1);
  });
});
