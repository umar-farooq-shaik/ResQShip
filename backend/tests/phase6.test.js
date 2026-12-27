import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

function makeMockDb({ accounts = [], cases = [], voiceCalls = [], auditLogs = [] } = {}) {
  const store = {
    user_accounts: [...accounts],
    recovery_cases: [...cases],
    voice_call_records: [...voiceCalls],
    audit_logs: [...auditLogs],
    shipment_timeline_events: [],
    customers: [],
    shipments: [],
  };

  return {
    store,
    from(table) {
      let filters = [];
      let op = 'select';
      let payload = null;
      let wantCount = false;

      const q = {
        select(_cols, opts) {
          if (opts?.count) wantCount = true;
          return q;
        },
        insert(row) {
          op = 'insert';
          payload = row;
          return q;
        },
        update(row) {
          op = 'update';
          payload = row;
          return q;
        },
        eq(col, val) {
          filters.push((r) => r[col] === val);
          return q;
        },
        ilike() {
          return q;
        },
        order() {
          return q;
        },
        range() {
          return q;
        },
        limit() {
          return q;
        },
        maybeSingle() {
          return q.then((r) => ({ ...r, data: Array.isArray(r.data) ? r.data[0] || null : r.data }));
        },
        single() {
          return q.then((r) => ({ ...r, data: Array.isArray(r.data) ? r.data[0] || null : r.data }));
        },
        then(resolve) {
          const rows = store[table] || [];
          if (op === 'insert') {
            const added = { id: `id-${rows.length + 1}`, ...payload };
            rows.push(added);
            return resolve({ data: added, error: null });
          }
          const matched = rows.filter((r) => filters.every((f) => f(r)));
          if (op === 'update') {
            for (const m of matched) Object.assign(m, payload);
            return resolve({ data: matched, error: null });
          }
          return resolve({
            data: matched,
            count: wantCount ? matched.length : undefined,
            error: null,
          });
        },
      };
      return q;
    },
  };
}

function makeAuthClient(tokens = {}) {
  return {
    auth: {
      getUser: vi.fn(async (token) => {
        const user = tokens[token];
        if (!user) return { data: { user: null }, error: { message: 'Invalid token' } };
        return { data: { user }, error: null };
      }),
    },
  };
}

describe('Phase 6 — Backend JWT Verification & RBAC Enforcement', () => {
  const db = makeMockDb({
    accounts: [
      { id: 'u-admin', email: 'admin@resq.test', full_name: 'Admin', role: 'admin' },
      { id: 'u-ops', email: 'ops@resq.test', full_name: 'Ops', role: 'ops_agent' },
      { id: 'u-view', email: 'view@resq.test', full_name: 'Viewer', role: 'viewer' },
    ],
    cases: [
      {
        id: 'rc-1',
        shipment_id: 's-1',
        state: 'RESCUED',
        outcome: 'reattempt',
        human_takeover: false,
        estimated_ai_cost_inr: 0.05,
        ndr_events: { reason_code: 'CUSTOMER_NOT_REACHABLE' },
        shipments: { customers: { preferred_language: 'en' } },
      },
      {
        id: 'rc-2',
        shipment_id: 's-2',
        state: 'CONFIRMED_RTO',
        outcome: 'rto',
        human_takeover: true,
        estimated_ai_cost_inr: 0.03,
        ndr_events: { reason_code: 'CUSTOMER_REFUSED' },
        shipments: { customers: { preferred_language: 'hi' } },
      },
    ],
  });

  const authClient = makeAuthClient({
    'tok-admin': { id: 'u-admin' },
    'tok-ops': { id: 'u-ops' },
    'tok-view': { id: 'u-view' },
    'tok-orphan': { id: 'u-no-row' },
  });

  const app = createApp({ db, authClient });

  it('blocks unauthenticated and invalid JWT requests with 401', async () => {
    const r1 = await request(app).get('/api/v1/dashboard/summary');
    expect(r1.status).toBe(401);
    expect(r1.body.error.code).toBe('UNAUTHENTICATED');

    const r2 = await request(app)
      .get('/api/v1/dashboard/summary')
      .set('Authorization', 'Bearer bad-token');
    expect(r2.status).toBe(401);
    expect(r2.body.error.code).toBe('INVALID_TOKEN');
  });

  it('blocks authenticated user with no user_accounts row with 403', async () => {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer tok-orphan');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('USER_ACCOUNT_NOT_AUTHORIZED');
  });

  it('allows viewer to read dashboard metrics computed from real rows, blocks mutations', async () => {
    const summary = await request(app)
      .get('/api/v1/dashboard/summary')
      .set('Authorization', 'Bearer tok-view');
    expect(summary.status).toBe(200);
    expect(summary.body.metrics.totalCases).toBe(2);
    expect(summary.body.metrics.rescued).toBe(1);
    expect(summary.body.metrics.rto).toBe(1);
    expect(summary.body.metrics.recoveryRatePct).toBe(50);
    expect(summary.body.metrics.estimatedRtoSavingsInr).toBe(175);
    expect(summary.body.metrics.costPerRescueInr).toBe(0.08);

    const take = await request(app)
      .post('/api/v1/cases/rc-1/takeover')
      .set('Authorization', 'Bearer tok-view')
      .send({ active: true });
    expect(take.status).toBe(403);

    const manual = await request(app)
      .post('/api/v1/cases/rc-1/manual-action')
      .set('Authorization', 'Bearer tok-view')
      .send({ action_type: 'prepaid', confirmed: true });
    expect(manual.status).toBe(403);

    const audit = await request(app)
      .get('/api/v1/audit-logs')
      .set('Authorization', 'Bearer tok-view');
    expect(audit.status).toBe(403);
  });

  it('allows ops_agent to toggle takeover & requires confirmation on manual actions, blocks audit logs', async () => {
    const take = await request(app)
      .post('/api/v1/cases/rc-1/takeover')
      .set('Authorization', 'Bearer tok-ops')
      .send({ active: true });
    expect(take.status).toBe(200);
    expect(take.body.recoveryCase.human_takeover).toBe(true);

    const unconfirmed = await request(app)
      .post('/api/v1/cases/rc-1/manual-action')
      .set('Authorization', 'Bearer tok-ops')
      .send({ action_type: 'prepaid', confirmed: false });
    expect(unconfirmed.status).toBe(400);
    expect(unconfirmed.body.error.code).toBe('CONFIRMATION_REQUIRED');

    const audit = await request(app)
      .get('/api/v1/audit-logs')
      .set('Authorization', 'Bearer tok-ops');
    expect(audit.status).toBe(403);
  });

  it('allows admin to read audit logs', async () => {
    const audit = await request(app)
      .get('/api/v1/audit-logs')
      .set('Authorization', 'Bearer tok-admin');
    expect(audit.status).toBe(200);
    expect(audit.body.ok).toBe(true);
    expect(Array.isArray(audit.body.items)).toBe(true);
  });

  it('returns effective_language (conversation.detected_language || customer.preferred_language), closed/all recovery rates, and preserves synthetic cases in totals', async () => {
    const langDb = makeMockDb({
      accounts: [{ id: 'u-view', email: 'view@resq.test', full_name: 'Viewer', role: 'viewer' }],
      cases: [
        {
          id: 'rc-hi',
          state: 'RESCUED',
          outcome: 'prepaid',
          human_takeover: false,
          estimated_ai_cost_inr: 0.06,
          conversations: [{ detected_language: 'hi' }],
          ndr_events: { ndr_id: 'NDRS1', reason_code: 'COD_NOT_READY', attempt_no: 1 },
          shipments: {
            awb: 'DLVSD9495833',
            brand: 'Wakefit',
            payment_mode: 'COD',
            cod_amount: 399,
            current_address: { city: 'Pune', pincode: '411001' },
            customers: { name: 'Synth', phone_masked: '+91******0000', preferred_language: 'hinglish', opted_out: false },
          },
        },
        {
          id: 'rc-fallback',
          state: 'NEW',
          outcome: null,
          human_takeover: false,
          estimated_ai_cost_inr: 0,
          conversations: [],
          ndr_events: { ndr_id: 'NDR340D1', reason_code: 'ADDRESS_ISSUE', attempt_no: 1 },
          shipments: {
            awb: 'DLV340D100001',
            brand: 'Bewakoof',
            payment_mode: 'COD',
            cod_amount: 500,
            current_address: { city: 'Mumbai', pincode: '400001' },
            customers: { name: 'Seeded', phone_masked: '+91******1111', preferred_language: 'ta', opted_out: false },
          },
        },
      ],
    });
    const langApp = createApp({ db: langDb, authClient });

    const casesRes = await request(langApp)
      .get('/api/v1/cases')
      .set('Authorization', 'Bearer tok-view');
    expect(casesRes.status).toBe(200);
    expect(casesRes.body.total).toBe(2);
    const synthItem = casesRes.body.items.find((i) => i.awb === 'DLVSD9495833');
    const seededItem = casesRes.body.items.find((i) => i.awb === 'DLV340D100001');
    expect(synthItem.detected_language).toBe('hi');
    expect(synthItem.effective_language).toBe('hi');
    expect(seededItem.detected_language).toBeNull();
    expect(seededItem.effective_language).toBe('ta');

    const summaryRes = await request(langApp)
      .get('/api/v1/dashboard/summary')
      .set('Authorization', 'Bearer tok-view');
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.metrics.totalCases).toBe(2);
    expect(summaryRes.body.metrics.contacted).toBe(1);
    expect(summaryRes.body.metrics.resolved).toBe(1);
    expect(summaryRes.body.metrics.recoveryRatePct).toBe(100);
    expect(summaryRes.body.metrics.rtoPreventionRatePct).toBe(50);
    expect(summaryRes.body.metrics.medianTimeToResolveMin).toBe(0);
    expect(summaryRes.body.languageDistribution).toEqual({ hi: 1, ta: 1 });
  });
});
