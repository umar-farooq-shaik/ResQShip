import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { TmsError } from '../src/tms/client.js';

function makeFakeTmsClient(apiKey, { validKey = 'eval-tms-key-123', shipments = {} } = {}) {
  const writes = [];
  return {
    writes,
    fetchNdrPage: vi.fn(async ({ awb }) => {
      if (apiKey !== validKey) {
        throw new TmsError('Unauthorized', { status: 401, code: 'TMS_CLIENT_ERROR' });
      }
      const s = shipments[awb];
      if (!s) return { data: [], next_page: null };
      return { data: [s.ndr], next_page: null };
    }),
    getShipment: vi.fn(async (awb) => {
      if (apiKey !== validKey) {
        throw new TmsError('Unauthorized', { status: 401, code: 'TMS_CLIENT_ERROR' });
      }
      const s = shipments[awb];
      if (!s) throw new TmsError('Not found', { status: 404, code: 'TMS_CLIENT_ERROR' });
      return s.shipment;
    }),
    checkPincode: vi.fn(async (pin) => ({ pincode: pin, valid: true, serviceable: true })),
    postReattempt: vi.fn(async (awb, payload, idemKey) => {
      writes.push({ type: 'reattempt', awb, payload, idemKey });
      return { awb, status: 'REATTEMPT_SCHEDULED', next_attempt: payload };
    }),
    postPaymentMode: vi.fn(async (awb, payload, idemKey) => {
      writes.push({ type: 'prepaid', awb, payload, idemKey });
      return { awb, payment_mode: 'PREPAID_PENDING' };
    }),
    postOptOut: vi.fn(async (awb, idemKey) => {
      writes.push({ type: 'opt_out', awb, idemKey });
      return { awb, opted_out: true };
    }),
  };
}

describe('Automated Evaluation Endpoints (/api/eval/conversations)', () => {
  const shipments = {
    'EVAL-AWB-HI': {
      ndr: {
        ndr_id: 'NDR-EVAL-1',
        awb: 'EVAL-AWB-HI',
        brand: 'Wakefit',
        reason_code: 'COD_NOT_READY',
        attempt_no: 1,
        attempted_at: '2026-12-26T10:00:00.000Z',
        payment_mode: 'COD',
        cod_amount: 799,
        customer: { name: 'Eval Customer', phone: '9876543210', preferred_language: 'hi' },
        address: { line1: '10 Main Rd', city: 'Pune', pincode: '411001' },
        items: [{ name: 'Pillow', qty: 1 }],
      },
      shipment: {
        awb: 'EVAL-AWB-HI',
        brand: 'Wakefit',
        payment_mode: 'COD',
        cod_amount: 799,
        opted_out: false,
      },
    },
    'EVAL-AWB-EN': {
      ndr: {
        ndr_id: 'NDR-EVAL-2',
        awb: 'EVAL-AWB-EN',
        brand: 'boAt',
        reason_code: 'CUSTOMER_NOT_REACHABLE',
        attempt_no: 1,
        attempted_at: '2026-12-26T10:00:00.000Z',
        payment_mode: 'COD',
        cod_amount: 999,
        customer: { name: 'Eval User', phone: '9876543211', preferred_language: null },
        address: { line1: '20 Park St', city: 'Delhi', pincode: '110001' },
        items: [{ name: 'Earbuds', qty: 1 }],
      },
      shipment: {
        awb: 'EVAL-AWB-EN',
        brand: 'boAt',
        payment_mode: 'COD',
        cod_amount: 999,
        opted_out: false,
      },
    },
  };

  it('is disabled by default (404) when ENABLE_EVAL_API is false, and keeps /api/v1 RBAC isolated', async () => {
    const appDisabled = createApp({ enableEvalApi: false });
    const res = await request(appDisabled)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
    expect(res.status).toBe(404);
  });

  it('starts a Hindi conversation, completes prepaid switch + TMS write-back before returning, and handles idempotency', async () => {
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'hi',
          intent: 'prepaid',
          extracted_params: {},
          requires_confirmation: true,
          proposed_tool: 'propose_prepaid_switch',
          customer_reply: 'क्या आप ऑनलाइन भुगतान की पुष्टि करते हैं?',
        },
        usage: { promptTokens: 50, outputTokens: 20, estimatedCostInr: 0.005 },
      })),
    };
    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
    });

    // Normal ops routes still enforce JWT
    const opsCheck = await request(app).get('/api/v1/dashboard/summary');
    expect(opsCheck.status).toBe(401);

    // 1. Start conversation
    const startRes = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });

    expect(startRes.status).toBe(200);
    expect(typeof startRes.body.conversation_id).toBe('string');
    expect(startRes.body.messages).toHaveLength(1);
    expect(startRes.body.messages[0].text).toContain('EVAL-AWB-HI');
    expect(JSON.stringify(startRes.body)).not.toContain('eval-tms-key-123');

    const convId = startRes.body.conversation_id;

    // 2. Customer requests prepaid switch -> confirmation requested, no TMS write yet
    const t1 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?' });
    expect(t1.status).toBe(200);
    expect(t1.body.messages).toHaveLength(1);
    expect(clients[0].postPaymentMode).not.toHaveBeenCalled();

    // 3. Customer confirms -> TMS write-back completes BEFORE response returns
    const t2 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .set('Idempotency-Key', 'eval-idem-1')
      .send({ text: 'हाँ, सही है' });
    expect(t2.status).toBe(200);
    expect(t2.body.messages).toHaveLength(1);
    expect(clients[0].postPaymentMode).toHaveBeenCalledTimes(1);
    expect(clients[0].writes[0]).toMatchObject({ type: 'prepaid', awb: 'EVAL-AWB-HI' });

    // 4. Duplicate replay with same Idempotency-Key returns cached response without extra TMS write
    const dup = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .set('Idempotency-Key', 'eval-idem-1')
      .send({ text: 'हाँ, सही है' });
    expect(dup.status).toBe(200);
    expect(dup.body).toEqual(t2.body);
    expect(clients[0].postPaymentMode).toHaveBeenCalledTimes(1);
  });

  it('validates input, rejects invalid AWB/key, and enforces STOP opt-out with TMS write-back', async () => {
    const clients = [];
    const app = createApp({
      enableEvalApi: true,
      evalLlmClient: { generateStructuredDecision: vi.fn() },
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
    });

    const badReq = await request(app).post('/api/eval/conversations').send({ awb: '' });
    expect(badReq.status).toBe(400);

    const badKey = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-EN', tms_api_key: 'wrong-key' });
    expect(badKey.status).toBe(401);
    expect(JSON.stringify(badKey.body)).not.toContain('wrong-key');

    const badAwb = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'NON-EXISTENT-AWB', tms_api_key: 'eval-tms-key-123' });
    expect(badAwb.status).toBe(404);

    const badConv = await request(app)
      .post('/api/eval/conversations/missing-id/messages')
      .send({ text: 'Hello' });
    expect(badConv.status).toBe(404);

    // Start EN conversation and send STOP -> calls postOptOut and blocks further replies
    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-EN', tms_api_key: 'eval-tms-key-123' });
    expect(start.status).toBe(200);

    const stopRes = await request(app)
      .post(`/api/eval/conversations/${start.body.conversation_id}/messages`)
      .send({ text: 'STOP' });
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.messages).toHaveLength(1);
    expect(clients.at(-1).postOptOut).toHaveBeenCalledTimes(1);

    const afterStop = await request(app)
      .post(`/api/eval/conversations/${start.body.conversation_id}/messages`)
      .send({ text: 'Hello?' });
    expect(afterStop.status).toBe(200);
    expect(afterStop.body.messages).toEqual([]);
  });

  it('Hindi reattempt: resolves tomorrow morning even when LLM returns generic provide_info, confirms exact date/slot, and blocks duplicate confirmation write', async () => {
    const sundayNow = new Date('2026-12-27T06:30:00.000Z'); // Sun 2026-12-27 12:00 IST -> tomorrow is 2026-12-28
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'hi',
          intent: 'provide_info',
          extracted_params: {},
          requires_confirmation: false,
          proposed_tool: 'none',
          customer_reply: 'कृपया अपनी जानकारी साझा करें।',
        },
        usage: { promptTokens: 40, outputTokens: 15, estimatedCostInr: 0.004 },
      })),
    };
    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
    const convId = start.body.conversation_id;

    // 1. Customer asks for tomorrow morning in Hindi -> must repeat 2026-12-28 & morning (सुबह), NO write yet
    const r1 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'कल सुबह डिलीवरी कर दें' });
    expect(r1.status).toBe(200);
    expect(r1.body.messages[0].text).toContain('2026-12-28');
    expect(r1.body.messages[0].text).toContain('सुबह');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 2. Customer confirms -> executes exactly 1 TMS reattempt write
    const r2 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'हाँ, सही है' });
    expect(r2.status).toBe(200);
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);
    expect(clients[0].writes[0]).toMatchObject({
      type: 'reattempt',
      awb: 'EVAL-AWB-HI',
      payload: { date: '2026-12-28', slot: 'morning' },
    });

    // 3. Duplicate confirmation WITHOUT Idempotency-Key -> still 0 extra TMS writes
    const r3 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'हाँ, सही है' });
    expect(r3.status).toBe(200);
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);
  });

  it('English & Hinglish: handles Sunday rejection, incomplete/ambiguous replies, negative confirmation, and slot correction safely', async () => {
    const sundayNow = new Date('2026-12-27T06:30:00.000Z'); // Sun 2026-12-27 IST
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi.fn(async ({ prompt }) => {
        const parsed = JSON.parse(prompt);
        const msg = parsed.latest_customer_message || '';
        if (/maybe/i.test(msg)) {
          return {
            decision: {
              detected_language: 'hinglish',
              intent: 'redirect',
              extracted_params: {},
              requires_confirmation: false,
              proposed_tool: 'none',
              customer_reply: 'Kripya batayein.',
            },
            usage: { promptTokens: 30, outputTokens: 10, estimatedCostInr: 0.003 },
          };
        }
        return {
          decision: {
            detected_language: 'en',
            intent: 'reattempt',
            extracted_params: {},
            requires_confirmation: true,
            proposed_tool: 'propose_reattempt',
            customer_reply: 'Okay, noted.',
          },
          usage: { promptTokens: 30, outputTokens: 10, estimatedCostInr: 0.003 },
        };
      }),
    };
    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    // English flow: Sunday rejected -> incomplete ("tomorrow") rejected -> "tomorrow morning" confirms -> "Yes, correct" writes
    const sEn = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-EN', tms_api_key: 'eval-tms-key-123' });
    const enId = sEn.body.conversation_id;

    const sunRes = await request(app)
      .post(`/api/eval/conversations/${enId}/messages`)
      .send({ text: 'Deliver today morning' });
    expect(sunRes.status).toBe(200);
    expect(sunRes.body.messages[0].text).toContain('2026-12-28');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    const incompleteRes = await request(app)
      .post(`/api/eval/conversations/${enId}/messages`)
      .send({ text: 'Deliver tomorrow' });
    expect(incompleteRes.status).toBe(200);
    expect(incompleteRes.body.messages[0].text.toLowerCase()).toContain('slot');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    const validEn = await request(app)
      .post(`/api/eval/conversations/${enId}/messages`)
      .send({ text: 'Tomorrow morning please' });
    expect(validEn.status).toBe(200);
    expect(validEn.body.messages[0].text).toContain('2026-12-28');
    expect(validEn.body.messages[0].text).toContain('morning');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    const confirmEn = await request(app)
      .post(`/api/eval/conversations/${enId}/messages`)
      .send({ text: 'Yes, correct' });
    expect(confirmEn.status).toBe(200);
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);

    // Hinglish flow: propose -> ambiguous ("maybe") -> negative ("Nahi") -> correction ("kal shaam") -> confirm ("Haan sahi hai")
    const sHg = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-EN', tms_api_key: 'eval-tms-key-123' });
    const hgId = sHg.body.conversation_id;
    const hgClient = clients.at(-1);

    const hg1 = await request(app)
      .post(`/api/eval/conversations/${hgId}/messages`)
      .send({ text: 'Kal subah bhej do' });
    expect(hg1.body.messages[0].text).toContain('2026-12-28');

    const hgAmb = await request(app)
      .post(`/api/eval/conversations/${hgId}/messages`)
      .send({ text: 'maybe' });
    expect(hgAmb.body.messages[0].text).toContain('2026-12-28');
    expect(hgClient.postReattempt).not.toHaveBeenCalled();

    const hgNeg = await request(app)
      .post(`/api/eval/conversations/${hgId}/messages`)
      .send({ text: 'Nahi' });
    expect(hgNeg.status).toBe(200);
    expect(hgClient.postReattempt).not.toHaveBeenCalled();

    const hgCorr = await request(app)
      .post(`/api/eval/conversations/${hgId}/messages`)
      .send({ text: 'Kal shaam bhej do' });
    expect(hgCorr.body.messages[0].text).toContain('2026-12-28');
    expect(hgCorr.body.messages[0].text).toContain('evening');
    expect(hgClient.postReattempt).not.toHaveBeenCalled();

    const hgConf = await request(app)
      .post(`/api/eval/conversations/${hgId}/messages`)
      .send({ text: 'Haan sahi hai' });
    expect(hgConf.status).toBe(200);
    expect(hgClient.postReattempt).toHaveBeenCalledTimes(1);
    expect(hgClient.writes[0].payload).toMatchObject({ date: '2026-12-28', slot: 'evening' });
  });

  it('does not turn unrelated provide_info messages mentioning "today" into reattempt requests', async () => {
    const evalLlmClient = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'en',
          intent: 'provide_info',
          extracted_params: {},
          requires_confirmation: false,
          proposed_tool: 'none',
          customer_reply: 'Your order is currently pending NDR resolution.',
        },
        usage: { promptTokens: 20, outputTokens: 10, estimatedCostInr: 0.002 },
      })),
    };
    const clients = [];
    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
    });

    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-EN', tms_api_key: 'eval-tms-key-123' });

    const res = await request(app)
      .post(`/api/eval/conversations/${start.body.conversation_id}/messages`)
      .send({ text: 'What is my order status today?' });

    expect(res.status).toBe(200);
    expect(res.body.messages[0].text).toBe('Your order is currently pending NDR resolution.');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();
  });

  it('Hindi confirmation: overrides English LLM reply with Hindi Devanagari and accepts हाँ/हां/जी हाँ/हाँ, सही है। variants', async () => {
    const sundayNow = new Date('2026-12-27T06:30:00.000Z');
    const hindiVariants = ['हाँ', 'हां', 'जी हाँ', 'हां, सही है।', 'हाँ, सही है।'];

    for (const confirmText of hindiVariants) {
      const clients = [];
      const evalLlmClient = {
        generateStructuredDecision: vi.fn(async () => ({
          decision: {
            detected_language: 'hi',
            intent: 'reattempt',
            extracted_params: { day_offset: 1, slot: 'morning' },
            requires_confirmation: true,
            proposed_tool: 'propose_reattempt',
            // Simulate LLM replying in English even though customer wrote in Hindi
            customer_reply: 'Please confirm reattempt for 2026-12-28 morning.',
          },
          usage: { promptTokens: 40, outputTokens: 15, estimatedCostInr: 0.004 },
        })),
      };
      const app = createApp({
        enableEvalApi: true,
        evalLlmClient,
        evalTmsClientFactory: (key) => {
          const c = makeFakeTmsClient(key, { shipments });
          clients.push(c);
          return c;
        },
        nowFn: () => sundayNow,
      });

      const start = await request(app)
        .post('/api/eval/conversations')
        .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
      const convId = start.body.conversation_id;

      // Turn 1: Hindi request -> must respond in Hindi Devanagari with 2026-12-28 and NO TMS write
      const r1 = await request(app)
        .post(`/api/eval/conversations/${convId}/messages`)
        .send({ text: 'कल सुबह डिलीवरी दोबारा कर दें।' });
      expect(r1.status).toBe(200);
      expect(r1.body.messages[0].text).toMatch(/[\u0900-\u097F]/);
      expect(r1.body.messages[0].text).toContain('2026-12-28');
      expect(clients[0].postReattempt).not.toHaveBeenCalled();

      // Turn 2: Hindi affirmative variant -> executes exactly 1 TMS reattempt write
      const r2 = await request(app)
        .post(`/api/eval/conversations/${convId}/messages`)
        .send({ text: confirmText });
      expect(r2.status).toBe(200);
      expect(r2.body.messages[0].text).toMatch(/[\u0900-\u097F]/);
      expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);
      expect(clients[0].writes[0]).toMatchObject({
        type: 'reattempt',
        awb: 'EVAL-AWB-HI',
        payload: { date: '2026-12-28', slot: 'morning' },
      });
    }
  });

  it('Hindi multi-turn clarification: fallback parses "28 दिसंबर सुबह", rejects wrong month "28 जनवरी सुबह", and writes only after "हाँ, सही है।"', async () => {
    const sundayNow = new Date('2026-12-27T06:30:00.000Z');
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi
        .fn()
        // Turn 1: agent asks for clarification in Hindi
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'hi',
            intent: 'redirect',
            extracted_params: {},
            requires_confirmation: false,
            proposed_tool: 'none',
            customer_reply: 'कृपया डिलीवरी के लिए तारीख और स्लॉट स्पष्ट करें।',
          },
          usage: { promptTokens: 40, outputTokens: 15, estimatedCostInr: 0.004 },
        })
        // Turn 2 (wrong month "28 जनवरी सुबह"): LLM returns empty extracted_params -> must NOT pick 2026-12-28
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'hi',
            intent: 'reattempt',
            extracted_params: {},
            requires_confirmation: true,
            proposed_tool: 'propose_reattempt',
            customer_reply: 'कृपया तारीख बताएं।',
          },
          usage: { promptTokens: 40, outputTokens: 15, estimatedCostInr: 0.004 },
        })
        // Turn 3 ("28 दिसंबर सुबह"): LLM returns incomplete extracted_params & English reply -> fallback extracts 2026-12-28 + morning, replies in Hindi
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'en',
            intent: 'provide_info',
            extracted_params: {},
            requires_confirmation: false,
            proposed_tool: 'none',
            customer_reply: 'Please confirm reattempt on 2026-12-28 morning.',
          },
          usage: { promptTokens: 40, outputTokens: 15, estimatedCostInr: 0.004 },
        }),
    };
    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
    const convId = start.body.conversation_id;

    // 1. Clarification turn in Hindi (no date/slot provided yet)
    const t1 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'डिलीवरी दोबारा कर दें।' });
    expect(t1.status).toBe(200);
    expect(t1.body.messages[0].text).toMatch(/[\u0900-\u097F]/);
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 2. Wrong month ("28 जनवरी सुबह") -> must NOT enter confirmation for 2026-12-28 or write to TMS
    const tWrongMonth = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: '28 जनवरी सुबह' });
    expect(tWrongMonth.status).toBe(200);
    expect(tWrongMonth.body.messages[0].text).toMatch(/[\u0900-\u097F]/);
    expect(tWrongMonth.body.messages[0].text).toContain('उपलब्ध तारीखें');
    expect(tWrongMonth.body.messages[0].text).not.toContain('पुष्टि');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 3. Valid date/slot ("28 दिसंबर सुबह") with empty LLM params -> fallback extracts 2026-12-28 + morning, replies in Hindi, no write yet
    const t2 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: '28 दिसंबर सुबह' });
    expect(t2.status).toBe(200);
    expect(t2.body.messages[0].text).toMatch(/[\u0900-\u097F]/);
    expect(t2.body.messages[0].text).toContain('2026-12-28');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 4. Affirmative confirmation -> executes exactly 1 TMS reattempt write
    const t3 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'हाँ, सही है।' });
    expect(t3.status).toBe(200);
    expect(t3.body.messages[0].text).toMatch(/[\u0900-\u097F]/);
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);
    expect(clients[0].writes[0].payload).toMatchObject({ date: '2026-12-28', slot: 'morning' });
  });

  it('failed TMS write or unverified shipment state never returns a success message, and LLM confirm without pendingAction cannot fake success', async () => {
    const sundayNow = new Date('2026-12-27T06:30:00.000Z');
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi.fn(async ({ prompt }) => {
        const msg = JSON.parse(prompt).latest_customer_message || '';
        if (msg === 'हाँ') {
          return {
            decision: {
              detected_language: 'hi',
              intent: 'confirm',
              extracted_params: {},
              requires_confirmation: false,
              proposed_tool: 'none',
              customer_reply: 'आपकी डिलीवरी 2026-12-28 morning के लिए शेड्यूल कर दी गई है।',
            },
            usage: { promptTokens: 30, outputTokens: 10, estimatedCostInr: 0.003 },
          };
        }
        return {
          decision: {
            detected_language: 'hi',
            intent: 'reattempt',
            extracted_params: { day_offset: 1, slot: 'morning' },
            requires_confirmation: true,
            proposed_tool: 'propose_reattempt',
            customer_reply: 'क्या आप 2026-12-28 morning की पुष्टि करते हैं?',
          },
          usage: { promptTokens: 30, outputTokens: 10, estimatedCostInr: 0.003 },
        };
      }),
    };

    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        // Simulate TMS write failing (500) and GET still returning NDR / next_attempt: null
        c.postReattempt = vi.fn(async () => {
          throw new TmsError('TMS write failed', { status: 500, code: 'TMS_UPSTREAM_5XX' });
        });
        c.getShipment = vi.fn(async (awb) => ({
          awb,
          status: 'NDR',
          next_attempt: null,
        }));
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    // 1. If LLM returns intent="confirm" when no pendingAction exists, never return hallucinated scheduling success
    const sNoPending = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
    const fakeConfirm = await request(app)
      .post(`/api/eval/conversations/${sNoPending.body.conversation_id}/messages`)
      .send({ text: 'हाँ' });
    expect(fakeConfirm.status).toBe(200);
    expect(fakeConfirm.body.messages[0].text).not.toContain('शेड्यूल कर दी गई है');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 2. When pendingAction exists and TMS write fails, return truthful Hindi failure (never claim success)
    const sFail = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
    const failConvId = sFail.body.conversation_id;

    await request(app)
      .post(`/api/eval/conversations/${failConvId}/messages`)
      .send({ text: 'कल सुबह डिलीवरी कर दें' });

    const confirmFail = await request(app)
      .post(`/api/eval/conversations/${failConvId}/messages`)
      .send({ text: 'हाँ' });
    expect(confirmFail.status).toBe(200);
    expect(confirmFail.body.messages[0].text).toMatch(/[\u0900-\u097F]/);
    expect(confirmFail.body.messages[0].text).toContain('दर्ज नहीं हो सका');
    expect(confirmFail.body.messages[0].text).not.toContain('दर्ज कर दिया गया है');
  });

  it('unverified 200 TMS response (getShipment still NDR/next_attempt null) is rejected and never claims success', async () => {
    const sundayNow = new Date('2026-12-27T06:30:00.000Z');
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'hi',
          intent: 'reattempt',
          extracted_params: { day_offset: 1, slot: 'morning' },
          requires_confirmation: true,
          proposed_tool: 'propose_reattempt',
          customer_reply: 'क्या आप 2026-12-28 morning की पुष्टि करते हैं?',
        },
        usage: { promptTokens: 30, outputTokens: 10, estimatedCostInr: 0.003 },
      })),
    };

    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        // POST returns 200 without updated next_attempt, and GET confirms TMS is still NDR
        c.postReattempt = vi.fn(async () => ({ ok: true }));
        c.getShipment = vi.fn(async (awb) => ({ awb, status: 'NDR', next_attempt: null }));
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
    const convId = start.body.conversation_id;

    await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'कल सुबह डिलीवरी कर दें' });

    const confirmRes = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'हाँ' });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.messages[0].text).toContain('दर्ज नहीं हो सका');
    expect(clients[0].getShipment).toHaveBeenCalledTimes(2); // 1 on start, 1 on post-write verification
  });

  it('reproduces live Hindi flow ("28 दिसंबर सुबह" -> "हाँ" with invisible/quoted normalization & duplicate idempotency)', async () => {
    const sundayNow = new Date('2026-12-27T06:30:00.000Z');
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'hi',
          intent: 'reattempt',
          extracted_params: { date: '2026-12-28', slot: 'morning' },
          requires_confirmation: true,
          proposed_tool: 'propose_reattempt',
          customer_reply:
            'क्या आप 2026-12-28 को morning (सुबह) स्लॉट में पुनः डिलीवरी की पुष्टि करते हैं? कृपया "हाँ" या "नहीं" में बताएं।',
        },
        usage: { promptTokens: 35, outputTokens: 15, estimatedCostInr: 0.004 },
      })),
    };

    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
    const convId = start.body.conversation_id;

    const t1 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: '28 दिसंबर सुबह' });
    expect(t1.status).toBe(200);
    expect(t1.body.messages[0].text).toContain('2026-12-28');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // Send "हाँ" with zero-width space to verify normalization executes write-back once
    const t2 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: '\u200Bहाँ' });
    expect(t2.status).toBe(200);
    expect(t2.body.messages[0].text).toContain('पुष्टि मिल गई है');
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);
    expect(clients[0].writes[0].payload).toMatchObject({ date: '2026-12-28', slot: 'morning' });

    // Duplicate affirmative "हाँ" does not trigger another TMS write
    const t3 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'हाँ' });
    expect(t3.status).toBe(200);
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);
  });

  it('safety: LLM intent="confirm" on unrelated or ambiguous message during AWAITING_CONFIRMATION never triggers TMS write; valid "हाँ" writes once', async () => {
    const sundayNow = new Date('2026-12-27T06:30:00.000Z');
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi
        .fn()
        // Turn 1: propose reattempt
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'hi',
            intent: 'reattempt',
            extracted_params: { date: '2026-12-28', slot: 'morning' },
            requires_confirmation: true,
            proposed_tool: 'propose_reattempt',
            customer_reply:
              'क्या आप 2026-12-28 को morning (सुबह) स्लॉट में पुनः डिलीवरी की पुष्टि करते हैं?',
          },
          usage: { promptTokens: 30, outputTokens: 15, estimatedCostInr: 0.003 },
        })
        // Turn 2: unrelated message ("Thanks" / "What is my order status?") misclassified by LLM as confirm
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'hi',
            intent: 'confirm',
            extracted_params: {},
            requires_confirmation: false,
            proposed_tool: 'none',
            customer_reply: 'आपकी डिलीवरी तय हो गई है।',
          },
          usage: { promptTokens: 30, outputTokens: 15, estimatedCostInr: 0.003 },
        })
        // Turn 3: ambiguous message ("maybe") misclassified by LLM as confirm
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'hi',
            intent: 'confirm',
            extracted_params: {},
            requires_confirmation: false,
            proposed_tool: 'none',
            customer_reply: 'आपकी डिलीवरी तय हो गई है।',
          },
          usage: { promptTokens: 30, outputTokens: 15, estimatedCostInr: 0.003 },
        }),
    };

    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
    const convId = start.body.conversation_id;

    // 1. Propose reattempt -> AWAITING_CONFIRMATION, 0 writes
    await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: '28 दिसंबर सुबह' });
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 2. Unrelated message classified by Gemini as confirm -> 0 writes, re-prompts confirmation
    const unrelated = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'What is my order status?' });
    expect(unrelated.status).toBe(200);
    expect(unrelated.body.messages[0].text).toContain('2026-12-28');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 3. Ambiguous message classified by Gemini as confirm -> 0 writes, re-prompts confirmation
    const ambiguous = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'maybe' });
    expect(ambiguous.status).toBe(200);
    expect(ambiguous.body.messages[0].text).toContain('2026-12-28');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 4. Explicit Hindi "हाँ" -> executes exactly 1 write
    const ok = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'हाँ' });
    expect(ok.status).toBe(200);
    expect(ok.body.messages[0].text).toContain('पुष्टि मिल गई है');
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);

    // 5. Duplicate "हाँ" -> 0 additional writes
    const dup = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'हाँ' });
    expect(dup.status).toBe(200);
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);
  });

  it('reproduces production redirect bug: "28 दिसंबर सुबह" classified by Gemini as redirect still sets pendingAction so "हाँ" executes 1 TMS write', async () => {
    const sundayNow = new Date('2026-12-27T11:11:00.000Z'); // Sun 2026-12-27 16:41 IST
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi
        .fn()
        // Turn 1: Gemini returns intent="redirect" even though it asks to confirm 2026-12-28 morning
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'hi',
            intent: 'redirect',
            extracted_params: {},
            requires_confirmation: true,
            proposed_tool: 'none',
            customer_reply:
              "कृपया अपने ऑर्डर की पुनः डिलीवरी के लिए 2026-12-28 को सुबह (morning) स्लॉट की पुष्टि करने के लिए 'हाँ' कहें।",
          },
          usage: { promptTokens: 40, outputTokens: 20, estimatedCostInr: 0.004 },
        })
        // Turn 2: If Section 2 were skipped, Gemini would return a generic greeting
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'hi',
            intent: 'redirect',
            extracted_params: {},
            requires_confirmation: false,
            proposed_tool: 'none',
            customer_reply: 'नमस्ते! क्या आप डिलीवरी सुबह या शाम को चाहते हैं?',
          },
          usage: { promptTokens: 30, outputTokens: 15, estimatedCostInr: 0.003 },
        }),
    };

    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    // Separate HTTP request 1: start conversation
    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-HI', tms_api_key: 'eval-tms-key-123' });
    expect(start.status).toBe(200);
    const convId = start.body.conversation_id;

    // Separate HTTP request 2: customer sends "28 दिसंबर सुबह" -> 0 writes, sets pendingAction
    const t1 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: '28 दिसंबर सुबह' });
    expect(t1.status).toBe(200);
    expect(t1.body.messages[0].text).toContain('2026-12-28');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // Separate HTTP request 3: customer sends "हाँ" -> executes exactly 1 TMS reattempt write
    const t2 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'हाँ' });
    expect(t2.status).toBe(200);
    expect(t2.body.messages[0].text).toContain('पुष्टि मिल गई है');
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);
    expect(clients[0].writes[0].payload).toMatchObject({ date: '2026-12-28', slot: 'morning' });

    // Separate HTTP request 4: duplicate "हाँ" -> 0 additional writes
    const t3 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'हाँ' });
    expect(t3.status).toBe(200);
    expect(clients[0].postReattempt).toHaveBeenCalledTimes(1);
  });

  it('address redirect safety: address message classified as redirect with address params is not promoted to reattempt', async () => {
    const sundayNow = new Date('2026-12-27T11:11:00.000Z');
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'en',
          intent: 'redirect',
          extracted_params: {
            line1: 'Flat 302, Shanti Apartments',
            landmark: 'SBI ATM',
            pincode: '411021',
          },
          requires_confirmation: false,
          proposed_tool: 'none',
          customer_reply: 'Please confirm if you want to update your delivery address.',
        },
        usage: { promptTokens: 30, outputTokens: 15, estimatedCostInr: 0.003 },
      })),
    };

    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-EN', tms_api_key: 'eval-tms-key-123' });

    const res = await request(app)
      .post(`/api/eval/conversations/${start.body.conversation_id}/messages`)
      .send({ text: 'Please deliver tomorrow morning to Flat 302, Shanti Apartments, 411021' });

    expect(res.status).toBe(200);
    expect(res.body.messages[0].text).toBe('Please confirm if you want to update your delivery address.');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();
  });

  it('invalid explicit date safety: during AWAITING_CONFIRMATION, an explicit out-of-range date clears pending date and does not write', async () => {
    const sundayNow = new Date('2026-12-27T11:11:00.000Z');
    const clients = [];
    const evalLlmClient = {
      generateStructuredDecision: vi
        .fn()
        // Turn 1: propose valid reattempt 2026-12-28 morning
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'en',
            intent: 'reattempt',
            extracted_params: { date: '2026-12-28', slot: 'morning' },
            requires_confirmation: true,
            proposed_tool: 'propose_reattempt',
            customer_reply: 'Please confirm 2026-12-28 morning.',
          },
          usage: { promptTokens: 30, outputTokens: 15, estimatedCostInr: 0.003 },
        })
        // Turn 2: customer provides explicitly invalid date (2026-12-31 morning); LLM omits params
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'en',
            intent: 'reattempt',
            extracted_params: {},
            requires_confirmation: true,
            proposed_tool: 'propose_reattempt',
            customer_reply: 'Let me check that date.',
          },
          usage: { promptTokens: 30, outputTokens: 15, estimatedCostInr: 0.003 },
        })
        // Turn 3: customer sends "Yes" after invalid date cleared pendingAction
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'en',
            intent: 'confirm',
            extracted_params: {},
            requires_confirmation: false,
            proposed_tool: 'none',
            customer_reply: 'Confirmed.',
          },
          usage: { promptTokens: 20, outputTokens: 10, estimatedCostInr: 0.002 },
        }),
    };

    const app = createApp({
      enableEvalApi: true,
      evalLlmClient,
      evalTmsClientFactory: (key) => {
        const c = makeFakeTmsClient(key, { shipments });
        clients.push(c);
        return c;
      },
      nowFn: () => sundayNow,
    });

    const start = await request(app)
      .post('/api/eval/conversations')
      .send({ awb: 'EVAL-AWB-EN', tms_api_key: 'eval-tms-key-123' });
    const convId = start.body.conversation_id;

    // 1. Valid proposal -> AWAITING_CONFIRMATION
    const t1 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'Tomorrow morning please' });
    expect(t1.status).toBe(200);
    expect(t1.body.messages[0].text).toContain('2026-12-28');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 2. Explicit out-of-range date -> must NOT reuse 2026-12-28 or write
    const t2 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'Actually 2026-12-31 morning' });
    expect(t2.status).toBe(200);
    expect(t2.body.messages[0].text).toContain('within today to +3 days');
    expect(clients[0].postReattempt).not.toHaveBeenCalled();

    // 3. Sending "Yes" after invalid date must NOT execute old 2026-12-28 pending action
    const t3 = await request(app)
      .post(`/api/eval/conversations/${convId}/messages`)
      .send({ text: 'Yes' });
    expect(t3.status).toBe(200);
    expect(clients[0].postReattempt).not.toHaveBeenCalled();
  });
});
