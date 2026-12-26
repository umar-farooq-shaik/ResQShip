import { describe, it, expect, vi } from 'vitest';
import { RecoveryScheduler } from '../src/workflows/scheduler.js';
import { SimulatedMessagingProvider } from '../src/messaging/provider.js';
import { SimulatedVoiceProvider } from '../src/voice/provider.js';
import { ConversationService } from '../src/messaging/conversationService.js';
import { NdrRescueAgentOrchestrator } from '../src/agent/orchestrator.js';

/**
 * Controlled in-memory Supabase-like DB double supporting all scheduler,
 * messaging, conversation, voice, and timeline queries.
 */
function createControlledDb(seed = {}) {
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

describe('RecoveryScheduler — End-to-End Controlled Verification', () => {
  const t0 = new Date('2026-12-26T10:00:00.000Z');
  const duePast = '2026-12-26T09:55:00.000Z';
  const dueFuture = '2026-12-26T10:25:00.000Z';

  function buildHarness(seed, now = t0) {
    const db = createControlledDb(seed);
    const llm = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'en',
          intent: 'reattempt',
          extracted_params: { day_offset: 2, slot: 'morning' },
          requires_confirmation: true,
          proposed_tool: 'propose_reattempt',
          customer_reply: 'Confirm Monday morning?',
        },
        usage: { promptTokens: 40, outputTokens: 15, estimatedCostInr: 0.005 },
      })),
    };
    const orchestrator = new NdrRescueAgentOrchestrator({
      llmClient: llm,
      pincodeService: { checkServiceability: vi.fn() },
      nowFn: () => now,
    });
    const messagingProvider = new SimulatedMessagingProvider({ db });
    const voiceProvider = new SimulatedVoiceProvider({ db });
    const conversationService = new ConversationService({ db, orchestrator, messagingProvider });
    const scheduler = new RecoveryScheduler({
      db,
      orchestrator,
      messagingProvider,
      voiceProvider,
      voiceDelayMs: 30 * 60_000,
      nowFn: () => now,
    });
    return { db, orchestrator, messagingProvider, voiceProvider, conversationService, scheduler };
  }

  it('1 & 2: due case receives its scheduled reminder and never more than one reminder', async () => {
    const { db, scheduler } = buildHarness({
      customers: [
        { id: 'c-due', opted_out: false, preferred_language: 'en', name: 'Due User' },
        { id: 'c-future', opted_out: false, preferred_language: 'en', name: 'Future User' },
      ],
      shipments: [
        { id: 's-due', customer_id: 'c-due' },
        { id: 's-future', customer_id: 'c-future' },
      ],
      recovery_cases: [
        { id: 'rc-due', shipment_id: 's-due', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: false, next_action_at: duePast },
        { id: 'rc-future', shipment_id: 's-future', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: false, next_action_at: dueFuture },
      ],
      conversations: [
        { id: 'conv-due', case_id: 'rc-due' },
        { id: 'conv-future', case_id: 'rc-future' },
      ],
    });

    const tick1 = await scheduler.runTick();
    expect(tick1.remindersSent).toBe(1);
    expect(tick1.voiceTriggered).toBe(0);

    const rcDue = db.tables.recovery_cases.find((r) => r.id === 'rc-due');
    expect(rcDue.state).toBe('REMINDER_SENT');
    expect(rcDue.reminders_sent).toBe(1);
    expect(db.tables.messages.filter((m) => m.conversation_id === 'conv-due')).toHaveLength(1);
    expect(db.tables.messages.find((m) => m.conversation_id === 'conv-due').is_simulated).toBe(true);

    // Future case untouched
    expect(db.tables.recovery_cases.find((r) => r.id === 'rc-future').reminders_sent).toBe(0);

    // Re-running before voiceDelayMs sends 0 additional reminders
    const tick2 = await scheduler.runTick();
    expect(tick2.remindersSent).toBe(0);
    expect(db.tables.messages.filter((m) => m.conversation_id === 'conv-due')).toHaveLength(1);
  });

  it('3: customer who replies does not receive an unnecessary reminder', async () => {
    const { db, conversationService, scheduler } = buildHarness({
      customers: [{ id: 'c-rep', opted_out: false, preferred_language: 'en', name: 'Reply User' }],
      shipments: [{ id: 's-rep', awb: 'SYNTH-REP', customer_id: 'c-rep', brand: 'Demo', payment_mode: 'COD', cod_amount: 300, current_address: { city: 'Pune' }, items: [] }],
      ndr_events: [{ id: 'n-rep', ndr_id: 'NDR-REP', shipment_id: 's-rep', reason_code: 'CUSTOMER_NOT_REACHABLE', attempt_no: 1 }],
      recovery_cases: [{ id: 'rc-rep', ndr_event_id: 'n-rep', shipment_id: 's-rep', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: false, next_action_at: duePast }],
      conversations: [{ id: 'conv-rep', case_id: 'rc-rep', detected_language: 'en' }],
    });

    await conversationService.handleCustomerMessage({
      caseId: 'rc-rep',
      message: 'Please deliver on Monday morning',
    });

    const tick = await scheduler.runTick();
    expect(tick.remindersSent).toBe(0);
    expect(tick.voiceTriggered).toBe(0);
    expect(db.tables.recovery_cases[0].reminders_sent).toBe(0);
    expect(db.tables.recovery_cases[0].next_action_at).toBeNull();
  });

  it('4, 5 & 6: skips STOP/opt-out, human takeover, and terminal cases', async () => {
    const { db, scheduler } = buildHarness({
      customers: [
        { id: 'c-opt', opted_out: true, preferred_language: 'en', name: 'OptOut' },
        { id: 'c-ok', opted_out: false, preferred_language: 'en', name: 'Normal' },
      ],
      shipments: [
        { id: 's-opt', customer_id: 'c-opt' },
        { id: 's-ok', customer_id: 'c-ok' },
      ],
      recovery_cases: [
        { id: 'rc-opt', shipment_id: 's-opt', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: false, next_action_at: duePast },
        { id: 'rc-hum', shipment_id: 's-ok', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: true, next_action_at: duePast },
        { id: 'rc-res', shipment_id: 's-ok', state: 'RESCUED', reminders_sent: 0, human_takeover: false, next_action_at: duePast },
        { id: 'rc-rto', shipment_id: 's-ok', state: 'CONFIRMED_RTO', reminders_sent: 0, human_takeover: false, next_action_at: duePast },
        { id: 'rc-oo', shipment_id: 's-ok', state: 'OPTED_OUT', reminders_sent: 0, human_takeover: false, next_action_at: duePast },
      ],
      conversations: [
        { id: 'conv-opt', case_id: 'rc-opt' },
        { id: 'conv-hum', case_id: 'rc-hum' },
      ],
    });

    const tick = await scheduler.runTick();
    expect(tick.remindersSent).toBe(0);
    expect(tick.voiceTriggered).toBe(0);
    expect(db.tables.messages).toHaveLength(0);
    expect(db.tables.voice_call_records).toHaveLength(0);
    expect(db.tables.recovery_cases.find((r) => r.id === 'rc-opt').state).toBe('OPTED_OUT');
    expect(db.tables.recovery_cases.find((r) => r.id === 'rc-hum').reminders_sent).toBe(0);
  });

  it('7: restarting the backend recovers without creating duplicate reminders', async () => {
    const seed = {
      customers: [{ id: 'c-rst', opted_out: false, preferred_language: 'en', name: 'Restart' }],
      shipments: [{ id: 's-rst', customer_id: 'c-rst' }],
      recovery_cases: [{ id: 'rc-rst', shipment_id: 's-rst', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: false, next_action_at: duePast }],
      conversations: [{ id: 'conv-rst', case_id: 'rc-rst' }],
    };
    const h1 = buildHarness(seed, t0);
    const t1 = await h1.scheduler.runTick();
    expect(t1.remindersSent).toBe(1);

    // Simulate backend restart: brand-new RecoveryScheduler instance backed by the same DB
    const restartedScheduler = new RecoveryScheduler({
      db: h1.db,
      orchestrator: h1.orchestrator,
      messagingProvider: h1.messagingProvider,
      voiceProvider: h1.voiceProvider,
      voiceDelayMs: 30 * 60_000,
      nowFn: () => new Date(t0.getTime() + 5 * 60_000),
    });

    const t2 = await restartedScheduler.runTick();
    expect(t2.remindersSent).toBe(0);
    expect(t2.voiceTriggered).toBe(0);
    expect(h1.db.tables.messages.filter((m) => m.conversation_id === 'conv-rst')).toHaveLength(1);
  });

  it('8 & 9: non-responder triggers SIMULATED voice call and persists outcome + timeline event', async () => {
    let clock = new Date(t0);
    const { db, scheduler } = buildHarness({
      customers: [{ id: 'c-nr', opted_out: false, preferred_language: 'en', name: 'Silent' }],
      shipments: [{ id: 's-nr', customer_id: 'c-nr' }],
      recovery_cases: [{ id: 'rc-nr', shipment_id: 's-nr', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: false, next_action_at: duePast }],
      conversations: [{ id: 'conv-nr', case_id: 'rc-nr' }],
    });
    scheduler.nowFn = () => clock;

    const tick1 = await scheduler.runTick();
    expect(tick1.remindersSent).toBe(1);

    // Advance controlled clock past voiceDelayMs (30m)
    clock = new Date(t0.getTime() + 31 * 60_000);
    const tick2 = await scheduler.runTick();
    expect(tick2.voiceTriggered).toBe(1);

    const vc = db.tables.voice_call_records.find((v) => v.case_id === 'rc-nr');
    expect(vc).toBeDefined();
    expect(vc.is_simulated).toBe(true);
    expect(vc.provider).toBe('simulated');
    expect(vc.call_status).toBe('no_answer');
    expect(vc.outcome).toBe('no_answer');
    expect(vc.transcript_summary).toContain('[SIMULATED]');

    const tl = db.tables.shipment_timeline_events.find((e) => e.event_type === 'VOICE_CALL_SIMULATED');
    expect(tl).toBeDefined();
    expect(tl.summary).toContain('[SIMULATED]');
    expect(tl.metadata.is_simulated).toBe(true);

    expect(db.tables.recovery_cases.find((r) => r.id === 'rc-nr').state).toBe('ESCALATED_TO_HUMAN');
  });

  it('10: duplicate/concurrent scheduler execution does not create duplicate reminders or voice calls', async () => {
    const h = buildHarness({
      customers: [{ id: 'c-dup', opted_out: false, preferred_language: 'en', name: 'Dup' }],
      shipments: [{ id: 's-dup', customer_id: 'c-dup' }],
      recovery_cases: [
        { id: 'rc-dup-rem', shipment_id: 's-dup', state: 'AWAITING_CUSTOMER', reminders_sent: 0, human_takeover: false, next_action_at: duePast },
        { id: 'rc-dup-vc', shipment_id: 's-dup', state: 'REMINDER_SENT', reminders_sent: 1, human_takeover: false, next_action_at: duePast },
      ],
      conversations: [{ id: 'conv-dup-rem', case_id: 'rc-dup-rem' }],
    });

    // Same scheduler instance concurrent runTick() -> second call skipped by guard
    const [r1, r2] = await Promise.all([h.scheduler.runTick(), h.scheduler.runTick()]);
    expect(r1.skipped || r2.skipped).toBe(true);
    expect(r1.remindersSent + r2.remindersSent).toBe(1);
    expect(r1.voiceTriggered + r2.voiceTriggered).toBe(1);
    expect(h.db.tables.voice_call_records).toHaveLength(1);
    expect(h.db.tables.messages).toHaveLength(1);

    // Second independent scheduler instance running again -> 0 duplicate actions
    const worker2 = new RecoveryScheduler({
      db: h.db,
      orchestrator: h.orchestrator,
      messagingProvider: h.messagingProvider,
      voiceProvider: h.voiceProvider,
      nowFn: () => t0,
    });
    const r3 = await worker2.runTick();
    expect(r3.remindersSent).toBe(0);
    expect(r3.voiceTriggered).toBe(0);
    expect(h.db.tables.voice_call_records).toHaveLength(1);
    expect(h.db.tables.messages).toHaveLength(1);
  });

  it('11: rolls back VOICE_QUEUED claim if initiateCall throws and retries safely without duplicate voice calls', async () => {
    const h = buildHarness({
      customers: [{ id: 'c-vfail', opted_out: false, preferred_language: 'en', name: 'VoiceFail' }],
      shipments: [{ id: 's-vfail', customer_id: 'c-vfail' }],
      recovery_cases: [
        { id: 'rc-vfail', shipment_id: 's-vfail', state: 'REMINDER_SENT', reminders_sent: 1, human_takeover: false, next_action_at: duePast },
      ],
    });

    const realInitiate = h.voiceProvider.initiateCall.bind(h.voiceProvider);
    const spyInitiate = vi
      .spyOn(h.voiceProvider, 'initiateCall')
      .mockRejectedValueOnce(new Error('Transient voice provider failure'))
      .mockImplementation(realInitiate);

    // Tick 1: claim succeeds, initiateCall throws -> error recorded, case rolled back to REMINDER_SENT (not stuck in VOICE_QUEUED)
    const tick1 = await h.scheduler.runTick();
    expect(tick1.voiceTriggered).toBe(0);
    expect(tick1.errors).toHaveLength(1);
    expect(tick1.errors[0].caseId).toBe('rc-vfail');
    expect(h.db.tables.recovery_cases[0].state).toBe('REMINDER_SENT');
    expect(h.db.tables.recovery_cases[0].next_action_at).toBe(t0.toISOString());
    expect(h.db.tables.voice_call_records).toHaveLength(0);

    // Tick 2: safe retry succeeds and creates exactly 1 simulated voice call + 1 timeline event
    const tick2 = await h.scheduler.runTick();
    expect(tick2.voiceTriggered).toBe(1);
    expect(tick2.errors).toHaveLength(0);
    expect(spyInitiate).toHaveBeenCalledTimes(2);
    expect(h.db.tables.voice_call_records).toHaveLength(1);
    expect(h.db.tables.voice_call_records[0].is_simulated).toBe(true);
    expect(h.db.tables.shipment_timeline_events.filter((e) => e.event_type === 'VOICE_CALL_SIMULATED')).toHaveLength(1);
    expect(h.db.tables.recovery_cases[0].state).toBe('ESCALATED_TO_HUMAN');
  });
});
