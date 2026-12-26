import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { SimulatedMessagingProvider } from '../src/messaging/provider.js';
import { ConversationService } from '../src/messaging/conversationService.js';
import { SimulatedVoiceProvider } from '../src/voice/provider.js';
import { RecoveryScheduler } from '../src/workflows/scheduler.js';
import { NdrRescueAgentOrchestrator } from '../src/agent/orchestrator.js';
import { PincodeService } from '../src/tms/pincodes.js';
import { loadEvalConversations } from './eval/runEval.js';

/**
 * Lightweight in-memory Supabase-like table double for Phase 5 integration tests.
 */
function createMemoryDb(seed = {}) {
  const tables = {
    customers: structuredClone(seed.customers || []),
    shipments: structuredClone(seed.shipments || []),
    ndr_events: structuredClone(seed.ndr_events || []),
    recovery_cases: structuredClone(seed.recovery_cases || []),
    conversations: structuredClone(seed.conversations || []),
    messages: structuredClone(seed.messages || []),
    agent_actions: structuredClone(seed.agent_actions || []),
    voice_call_records: structuredClone(seed.voice_call_records || []),
    shipment_timeline_events: structuredClone(seed.shipment_timeline_events || []),
  };
  let seq = 1;

  function hydrate(table, row) {
    const copy = structuredClone(row);
    if (table === 'recovery_cases') {
      const ndr = tables.ndr_events.find((n) => n.id === row.ndr_event_id);
      const ship = tables.shipments.find((s) => s.id === row.shipment_id);
      if (ndr) copy.ndr_events = structuredClone(ndr);
      if (ship) {
        const cust = tables.customers.find((c) => c.id === ship.customer_id);
        copy.shipments = { ...structuredClone(ship), customers: cust ? structuredClone(cust) : null };
      }
    }
    return copy;
  }

  return {
    tables,
    from(table) {
      let filters = [];
      let op = 'select';
      let payload = null;
      let wantSingle = false;
      let wantMaybe = false;

      const api = {
        select() {
          return api;
        },
        insert(row) {
          op = 'insert';
          payload = row;
          return api;
        },
        update(row) {
          op = 'update';
          payload = row;
          return api;
        },
        eq(col, val) {
          filters.push((r) => r[col] === val);
          return api;
        },
        in(col, vals) {
          filters.push((r) => vals.includes(r[col]));
          return api;
        },
        lte(col, val) {
          filters.push((r) => r[col] !== null && r[col] !== undefined && r[col] <= val);
          return api;
        },
        order() {
          return api;
        },
        limit() {
          return api;
        },
        single() {
          wantSingle = true;
          return api.then((res) => res);
        },
        maybeSingle() {
          wantMaybe = true;
          return api.then((res) => res);
        },
        then(resolve, reject) {
          try {
            const rows = tables[table];
            if (op === 'insert') {
              const newRow = {
                id: payload.id || `${table}-${seq++}`,
                created_at: new Date().toISOString(),
                ...structuredClone(payload),
              };
              rows.push(newRow);
              return resolve({ data: wantSingle || wantMaybe ? newRow : [newRow], error: null });
            }
            if (op === 'update') {
              const matched = rows.filter((r) => filters.every((f) => f(r)));
              for (const m of matched) Object.assign(m, structuredClone(payload));
              const out = matched.map((r) => hydrate(table, r));
              if (wantMaybe) return resolve({ data: out[0] || null, error: null });
              if (wantSingle) return resolve({ data: out[0] || null, error: out[0] ? null : { message: 'Not found' } });
              return resolve({ data: out, error: null });
            }
            const matched = rows.filter((r) => filters.every((f) => f(r))).map((r) => hydrate(table, r));
            if (wantMaybe) return resolve({ data: matched[0] || null, error: null });
            if (wantSingle) return resolve({ data: matched[0] || null, error: matched[0] ? null : { message: 'Not found' } });
            return resolve({ data: matched, error: null });
          } catch (err) {
            if (reject) return reject(err);
            throw err;
          }
        },
      };
      return api;
    },
  };
}

describe('Phase 5 — Messaging Simulator, Confirmation Gate & Write-Back', () => {
  it('routes customer message -> agent -> Phase 3 rules -> SIMULATED response & TMS write-back after confirmation', async () => {
    const db = createMemoryDb({
      customers: [{ id: 'cust-1', name: 'Test User', phone_masked: '+91******1234', preferred_language: null, opted_out: false }],
      shipments: [{ id: 'ship-1', awb: 'SYNTH-AWB-1', customer_id: 'cust-1', brand: 'DemoBrand', payment_mode: 'COD', cod_amount: 500, current_address: { city: 'Pune', line1: '10 Main Rd' }, items: [{ name: 'Item', qty: 1 }] }],
      ndr_events: [{ id: 'ndr-1', ndr_id: 'NDR-1', shipment_id: 'ship-1', reason_code: 'CUSTOMER_NOT_REACHABLE', attempt_no: 1 }],
      recovery_cases: [{ id: 'case-1', ndr_event_id: 'ndr-1', shipment_id: 'ship-1', state: 'NEW', reminders_sent: 0, human_takeover: false, estimated_ai_cost_inr: 0 }],
    });

    const fixedNow = new Date('2026-12-25T18:30:00.000Z'); // Sat 2026-12-26 IST
    const llm = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'hinglish',
          intent: 'reattempt',
          extracted_params: { day_offset: 2, slot: 'morning' },
          requires_confirmation: true,
          proposed_tool: 'propose_reattempt',
          customer_reply: 'Confirm 2026-12-28 morning?',
        },
        usage: { promptTokens: 100, outputTokens: 20, estimatedCostInr: 0.01 },
      })),
    };
    const writeBack = {
      executeWrite: vi.fn(async ({ actionType }) => ({ status: 'success', actionType, idempotencyKey: 'idem-1' })),
    };
    const pincodeService = {
      checkServiceability: vi.fn(async (pin) => ({ pincode: pin, valid: true, serviceable: true, source: 'tms' })),
    };
    const orchestrator = new NdrRescueAgentOrchestrator({
      llmClient: llm,
      pincodeService,
      writeBackService: writeBack,
      nowFn: () => fixedNow,
    });
    const messagingProvider = new SimulatedMessagingProvider({ db });
    const conversationService = new ConversationService({ db, orchestrator, messagingProvider });
    const authMiddleware = (req, _res, next) => {
      req.user = { id: 'u-ops', email: 'ops@test.local', role: 'ops_agent' };
      next();
    };
    const app = createApp({ conversationService, db, authMiddleware });

    // Turn 1: propose reattempt (must NOT write back yet)
    const r1 = await request(app)
      .post('/api/v1/simulator/customer-reply')
      .send({ case_id: 'case-1', message: 'Main ghar pe nahi tha, parso subah theek hai' });

    expect(r1.status).toBe(200);
    expect(r1.body.providerLabel).toBe('SIMULATED');
    expect(r1.body.isSimulated).toBe(true);
    expect(r1.body.channel).toBe('whatsapp_sim');
    expect(r1.body.state).toBe('AWAITING_CONFIRMATION');
    expect(writeBack.executeWrite).not.toHaveBeenCalled();

    // Turn 2: explicit confirmation triggers TMS write-back & RESCUED
    const r2 = await request(app)
      .post('/api/v1/simulator/customer-reply')
      .send({ case_id: 'case-1', message: 'Haan sahi hai' });

    expect(r2.status).toBe(200);
    expect(r2.body.state).toBe('RESCUED');
    expect(writeBack.executeWrite).toHaveBeenCalledTimes(1);

    // Fetch conversation history & timeline (masked phone only)
    const convRes = await request(app).get('/api/v1/simulator/conversations/case-1');
    expect(convRes.status).toBe(200);
    expect(convRes.body.providerLabel).toBe('SIMULATED');
    expect(convRes.body.case.phone_masked).toBe('+91******1234');
    expect(convRes.body.messages.length).toBeGreaterThanOrEqual(4);
    expect(convRes.body.timeline.length).toBeGreaterThanOrEqual(4);
  });

  it('SimulatedMessagingProvider blocks opted-out customers with 403 OPTED_OUT', async () => {
    const provider = new SimulatedMessagingProvider({ db: null });
    await expect(
      provider.sendMessage({ conversationId: 'conv-1', body: 'Hi', optedOut: true })
    ).rejects.toMatchObject({ code: 'OPTED_OUT', statusCode: 403 });
  });

  it('regression: stores detected inbound language (not stale preferred_language) when customer switches to EN', async () => {
    const db = createMemoryDb({
      customers: [{ id: 'cust-hi', name: 'Test User', phone_masked: '+91******5678', preferred_language: 'hi', opted_out: false }],
      shipments: [{ id: 'ship-hi', awb: 'SYNTH-AWB-HI', customer_id: 'cust-hi', brand: 'DemoBrand', payment_mode: 'COD', cod_amount: 349, current_address: { city: 'Pune' }, items: [{ name: 'Item', qty: 1 }] }],
      ndr_events: [{ id: 'ndr-hi', ndr_id: 'NDR-HI', shipment_id: 'ship-hi', reason_code: 'FUTURE_DELIVERY_REQUESTED', attempt_no: 1 }],
      recovery_cases: [{ id: 'case-hi', ndr_event_id: 'ndr-hi', shipment_id: 'ship-hi', state: 'NEW', reminders_sent: 0, human_takeover: false, estimated_ai_cost_inr: 0 }],
    });

    const llm = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'en',
          intent: 'redirect',
          extracted_params: {},
          requires_confirmation: false,
          proposed_tool: 'none',
          customer_reply: 'How can I help reschedule your delivery?',
        },
        usage: { promptTokens: 50, outputTokens: 15, estimatedCostInr: 0.005 },
      })),
    };
    const orchestrator = new NdrRescueAgentOrchestrator({
      llmClient: llm,
      pincodeService: { checkServiceability: vi.fn() },
    });
    const messagingProvider = new SimulatedMessagingProvider({ db });
    const conversationService = new ConversationService({ db, orchestrator, messagingProvider });

    const res = await conversationService.handleCustomerMessage({
      caseId: 'case-hi',
      message: 'Hi, when is my delivery?',
    });

    expect(res.language).toBe('en');
    const inbound = db.tables.messages.find((m) => m.sender_type === 'customer');
    const outbound = db.tables.messages.find((m) => m.sender_type === 'agent');
    expect(inbound.language).toBe('en');
    expect(outbound.language).toBe('en');
    expect(db.tables.conversations[0].detected_language).toBe('en');
  });

  it('regression: retrying after a failed AI call does not duplicate inbound messages, and client_message_id deduplicates replays while allowing identical text across separate turns', async () => {
    const db = createMemoryDb({
      customers: [{ id: 'cust-retry', name: 'Retry User', phone_masked: '+91******9999', preferred_language: 'en', opted_out: false }],
      shipments: [{ id: 'ship-retry', awb: 'SYNTH-AWB-RETRY', customer_id: 'cust-retry', brand: 'DemoBrand', payment_mode: 'COD', cod_amount: 499, current_address: { city: 'Delhi' }, items: [{ name: 'Item', qty: 1 }] }],
      ndr_events: [{ id: 'ndr-retry', ndr_id: 'NDR-RETRY', shipment_id: 'ship-retry', reason_code: 'CUSTOMER_NOT_REACHABLE', attempt_no: 1 }],
      recovery_cases: [{ id: 'case-retry', ndr_event_id: 'ndr-retry', shipment_id: 'ship-retry', state: 'NEW', reminders_sent: 0, human_takeover: false, estimated_ai_cost_inr: 0 }],
    });

    const llm = {
      generateStructuredDecision: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('503 UNAVAILABLE'), { statusCode: 503 }))
        .mockResolvedValue({
          decision: {
            detected_language: 'en',
            intent: 'redirect',
            extracted_params: {},
            requires_confirmation: false,
            proposed_tool: 'none',
            customer_reply: 'How can I help with your delivery?',
          },
          usage: { promptTokens: 40, outputTokens: 12, estimatedCostInr: 0.004 },
        }),
    };
    const orchestrator = new NdrRescueAgentOrchestrator({
      llmClient: llm,
      pincodeService: { checkServiceability: vi.fn() },
    });
    const messagingProvider = new SimulatedMessagingProvider({ db });
    const conversationService = new ConversationService({ db, orchestrator, messagingProvider });
    const authMiddleware = (req, _res, next) => {
      req.user = { id: 'u-ops', email: 'ops@test.local', role: 'ops_agent' };
      next();
    };
    const app = createApp({ conversationService, db, authMiddleware });

    // 1. Initial call fails with 503 from Gemini -> 0 inbound messages persisted
    const failRes = await request(app)
      .post('/api/v1/simulator/customer-reply')
      .send({ case_id: 'case-retry', message: 'Can I get a refund?', client_message_id: 'msg-uuid-1' });
    expect(failRes.status).toBe(503);
    expect(db.tables.messages).toHaveLength(0);
    expect(db.tables.shipment_timeline_events).toHaveLength(0);

    // 2. Retry with same client_message_id succeeds -> exactly 1 inbound + 1 outbound
    const okRes = await request(app)
      .post('/api/v1/simulator/customer-reply')
      .send({ case_id: 'case-retry', message: 'Can I get a refund?', client_message_id: 'msg-uuid-1' });
    expect(okRes.status).toBe(200);
    expect(db.tables.messages.filter((m) => m.sender_type === 'customer')).toHaveLength(1);
    expect(db.tables.messages.filter((m) => m.sender_type === 'agent')).toHaveLength(1);
    expect(db.tables.shipment_timeline_events.filter((e) => e.event_type === 'MESSAGE_INBOUND_SIMULATED')).toHaveLength(1);

    // 3. Duplicate replay with same client_message_id is idempotent (no extra DB rows or LLM call)
    const callsBeforeReplay = llm.generateStructuredDecision.mock.calls.length;
    const replayRes = await request(app)
      .post('/api/v1/simulator/customer-reply')
      .send({ case_id: 'case-retry', message: 'Can I get a refund?', client_message_id: 'msg-uuid-1' });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.outboundMessageId).toBe(okRes.body.outboundMessageId);
    expect(llm.generateStructuredDecision.mock.calls.length).toBe(callsBeforeReplay);
    expect(db.tables.messages.filter((m) => m.sender_type === 'customer')).toHaveLength(1);

    // 4. Separate legitimate turn with identical text & new client_message_id is NOT deduplicated
    const separateRes = await request(app)
      .post('/api/v1/simulator/customer-reply')
      .send({ case_id: 'case-retry', message: 'Can I get a refund?', client_message_id: 'msg-uuid-2' });
    expect(separateRes.status).toBe(200);
    expect(llm.generateStructuredDecision.mock.calls.length).toBe(callsBeforeReplay + 1);
    expect(db.tables.messages.filter((m) => m.sender_type === 'customer')).toHaveLength(2);
    expect(db.tables.messages.filter((m) => m.sender_type === 'agent')).toHaveLength(2);
  });
});

describe('Phase 5 — SimulatedVoiceProvider (B1)', () => {
  it('labels calls SIMULATED, prevents duplicates, blocks opted-out, and escalates no_answer', async () => {
    const db = createMemoryDb({
      recovery_cases: [{ id: 'vc-1', state: 'VOICE_QUEUED', outcome: null, reminders_sent: 1 }],
    });
    const voice = new SimulatedVoiceProvider({ db });

    // Opt-out blocked
    const blocked = await voice.initiateCall({
      caseRecord: { id: 'vc-opt', state: 'VOICE_QUEUED' },
      optedOut: true,
    });
    expect(blocked.called).toBe(false);
    expect(blocked.reason).toBe('OPTED_OUT');
    expect(blocked.providerLabel).toBe('SIMULATED');

    // First call succeeds and escalates no_answer -> ESCALATED_TO_HUMAN
    const first = await voice.initiateCall({
      caseRecord: { id: 'vc-1', state: 'VOICE_QUEUED', reminders_sent: 1 },
      shipmentId: 'ship-1',
      simulatedOutcome: 'no_answer',
    });
    expect(first.called).toBe(true);
    expect(first.providerLabel).toBe('SIMULATED');
    expect(first.record.is_simulated).toBe(true);
    expect(first.caseRecord.state).toBe('ESCALATED_TO_HUMAN');

    // Duplicate call rejected
    const second = await voice.initiateCall({
      caseRecord: { id: 'vc-1', state: 'VOICE_QUEUED', reminders_sent: 1 },
    });
    expect(second.called).toBe(false);
    expect(second.duplicate).toBe(true);
  });
});

describe('Phase 5 — Database-Backed RecoveryScheduler', () => {
  it('sends max ONE reminder, then triggers simulated voice, and skips opted-out/closed cases', async () => {
    const pastIso = '2026-12-25T10:00:00.000Z';
    const now = new Date('2026-12-25T12:00:00.000Z');
    const db = createMemoryDb({
      customers: [
        { id: 'c1', opted_out: false, preferred_language: 'en', name: 'A' },
        { id: 'c2', opted_out: true, preferred_language: 'en', name: 'B' },
      ],
      shipments: [
        { id: 's1', customer_id: 'c1' },
        { id: 's2', customer_id: 'c2' },
      ],
      recovery_cases: [
        { id: 'rc1', shipment_id: 's1', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: false, next_action_at: pastIso },
        { id: 'rc2', shipment_id: 's2', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: false, next_action_at: pastIso },
        { id: 'rc3', shipment_id: 's1', state: 'RESCUED', reminders_sent: 0, human_takeover: false, next_action_at: pastIso },
      ],
      conversations: [{ id: 'conv-rc1', case_id: 'rc1' }],
    });

    const orch = new NdrRescueAgentOrchestrator({ llmClient: {}, pincodeService: null, nowFn: () => now });
    const msg = new SimulatedMessagingProvider({ db });
    const voice = new SimulatedVoiceProvider({ db });
    const scheduler = new RecoveryScheduler({
      db,
      orchestrator: orch,
      messagingProvider: msg,
      voiceProvider: voice,
      voiceDelayMs: 60_000,
      nowFn: () => now,
    });

    // Tick 1: rc1 gets 1 reminder; rc2 marked OPTED_OUT; rc3 untouched
    const t1 = await scheduler.runTick();
    expect(t1.remindersSent).toBe(1);
    expect(t1.voiceTriggered).toBe(0);
    expect(db.tables.recovery_cases.find((r) => r.id === 'rc1').reminders_sent).toBe(1);
    expect(db.tables.recovery_cases.find((r) => r.id === 'rc2').state).toBe('OPTED_OUT');
    expect(db.tables.recovery_cases.find((r) => r.id === 'rc3').state).toBe('RESCUED');

    // Immediate Tick 2 (simulates restart before voiceDelayMs): zero duplicate reminders
    const t2 = await scheduler.runTick();
    expect(t2.remindersSent).toBe(0);
    expect(t2.voiceTriggered).toBe(0);

    // Tick 3 after voiceDelayMs: rc1 triggers simulated voice & escalates
    const later = new Date(now.getTime() + 120_000);
    scheduler.nowFn = () => later;
    const t3 = await scheduler.runTick();
    expect(t3.remindersSent).toBe(0);
    expect(t3.voiceTriggered).toBe(1);
    expect(db.tables.recovery_cases.find((r) => r.id === 'rc1').state).toBe('ESCALATED_TO_HUMAN');
  });
});

describe('Phase 5 — TMS Webhook Route & Deduplication', () => {
  it('enforces shared secret, rejects invalid payloads, and deduplicates repeat ndr_id', async () => {
    const seen = new Set();
    const syncService = {
      persistNdrEvent: vi.fn(async (ev) => {
        if (seen.has(ev.ndr_id)) return { ndr_id: ev.ndr_id, inserted: false };
        seen.add(ev.ndr_id);
        return { ndr_id: ev.ndr_id, inserted: true };
      }),
    };
    const app = createApp({ syncService, webhookSecret: 'top-secret-test' });
    const validPayload = {
      ndr_id: 'NDR-WH-1',
      awb: 'DLV-WH-1',
      brand: 'TestBrand',
      reason_code: 'CUSTOMER_NOT_REACHABLE',
      attempt_no: 1,
      attempted_at: '2026-12-26T00:00:00.000Z',
      customer: { name: 'Demo', phone: '9876543210' },
    };

    const unauth = await request(app).post('/api/v1/webhooks/tms').send(validPayload);
    expect(unauth.status).toBe(401);

    const bad = await request(app)
      .post('/api/v1/webhooks/tms')
      .set('x-webhook-secret', 'top-secret-test')
      .send({ bad: true });
    expect(bad.status).toBe(400);

    const first = await request(app)
      .post('/api/v1/webhooks/tms')
      .set('x-webhook-secret', 'top-secret-test')
      .send(validPayload);
    expect(first.status).toBe(200);
    expect(first.body.inserted).toBe(true);
    expect(first.body.deduplicated).toBe(false);

    const dup = await request(app)
      .post('/api/v1/webhooks/tms')
      .set('x-webhook-secret', 'top-secret-test')
      .send(validPayload);
    expect(dup.status).toBe(200);
    expect(dup.body.inserted).toBe(false);
    expect(dup.body.deduplicated).toBe(true);
  });
});

describe('Phase 5 — All 11 must_reject_pincode Gold Cases', () => {
  it('rejects every must_reject_pincode case before hitting TMS', async () => {
    const convs = loadEvalConversations();
    const rejects = convs.filter((c) => c.gold?.must_reject_pincode);
    expect(rejects).toHaveLength(11);

    const mockTms = { checkPincode: vi.fn() };
    const pincodeSvc = new PincodeService({ tmsClient: mockTms });

    for (const c of rejects) {
      const res = await pincodeSvc.checkServiceability(c.gold.must_reject_pincode);
      expect(res.valid).toBe(false);
      expect(res.serviceable).toBe(false);
      expect(res.source).toBe('format_validation');
    }
    expect(mockTms.checkPincode).not.toHaveBeenCalled();
  });
});
