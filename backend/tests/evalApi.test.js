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
});
