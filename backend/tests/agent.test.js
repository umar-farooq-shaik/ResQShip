import { describe, it, expect, vi } from 'vitest';
import {
  redactForLlmInput,
  redactForLog,
  sanitizeShipmentContext,
  redactToolPayload,
} from '../src/agent/redactor.js';
import {
  detectLanguage,
  resolveInitialLanguage,
  isConfirmationMessage,
} from '../src/agent/language.js';
import { GeminiClient, GeminiConfigError, GOLD_ACTIONS } from '../src/agent/geminiClient.js';
import { getBrandConfig } from '../src/agent/brandConfig.js';
import { NdrRescueAgentOrchestrator } from '../src/agent/orchestrator.js';
import { loadEvalConversations, summarizeEvalDataset } from './eval/runEval.js';

describe('Phase 4 — PII Redaction & Safe Context', () => {
  it('strips phone numbers for LLM input while preserving address-correction text', () => {
    const raw = 'Call me on +91 9876543210. Address is Flat 302, Shanti Apartments, near SBI ATM, 560038';
    const llmIn = redactForLlmInput(raw);
    expect(llmIn).not.toContain('9876543210');
    expect(llmIn).toContain('[PHONE_REDACTED]');
    expect(llmIn).toContain('Flat 302');
    expect(llmIn).toContain('560038');
  });

  it('redacts phone numbers, customer name, and address lines before saving AI logs', () => {
    const raw = 'Hi I am Kavya Sharma, call 9167021521, deliver to Flat 302, Shanti Apartments, Sector 21';
    const logged = redactForLog(raw, {
      customerName: 'Kavya Sharma',
      storedAddress: { line1: '108, Civil Lines', landmark: 'City Mall' },
    });
    expect(logged).not.toContain('9167021521');
    expect(logged).not.toContain('Kavya Sharma');
    expect(logged).not.toContain('Flat 302');
    expect(logged).toContain('[PHONE_REDACTED]');
    expect(logged).toContain('[NAME_REDACTED]');
    expect(logged).toContain('[ADDR_REDACTED]');
  });

  it('sanitizeShipmentContext never exposes stored phone, name, or address line1', () => {
    const ctx = sanitizeShipmentContext(
      {
        awb: 'DLV100',
        brand: 'Wakefit',
        cod_amount: 399,
        payment_mode: 'COD',
        current_address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' },
        items: [{ name: 'Kurta', qty: 1 }],
        customer: { name: 'Kavya Sharma', phone: '9167021521' },
      },
      { reason_code: 'ADDRESS_ISSUE', attempt_no: 2 }
    );
    const json = JSON.stringify(ctx);
    expect(json).not.toContain('9167021521');
    expect(json).not.toContain('Kavya Sharma');
    expect(json).not.toContain('108, Civil Lines');
    expect(ctx.city).toBe('Mumbai');
    expect(ctx.brand).toBe('Wakefit');
  });

  it('redactToolPayload recursively masks sensitive keys', () => {
    const out = redactToolPayload({
      line1: 'Flat 302, Shanti Apartments',
      landmark: 'SBI ATM',
      pincode: '560038',
      phone: '9876543210',
    });
    expect(out.line1).toBe('[ADDR_REDACTED]');
    expect(out.landmark).toBe('[ADDR_REDACTED]');
    expect(out.phone).toBe('[PHONE_REDACTED]');
    expect(out.pincode).toBe('560038');
  });
});

describe('Phase 4 — Language Detection & Null Fallback', () => {
  it('detects English, Hinglish, Hindi (Devanagari), and Tamil', () => {
    expect(detectLanguage('Please deliver tomorrow morning')).toBe('en');
    expect(detectLanguage('Main ghar pe nahi tha, parso subah theek hai')).toBe('hinglish');
    expect(detectLanguage('नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?')).toBe('hi');
    expect(detectLanguage('தள்ளுபடி கொடுத்தால் வாங்குகிறேன்.')).toBe('ta');
  });

  it('falls back cleanly to English when preferred_language is null', () => {
    expect(resolveInitialLanguage(null)).toBe('en');
    expect(resolveInitialLanguage(undefined)).toBe('en');
    expect(resolveInitialLanguage('ta')).toBe('ta');
    expect(resolveInitialLanguage('hi')).toBe('hi');
  });

  it('recognizes explicit confirmations across all 4 languages', () => {
    expect(isConfirmationMessage('Yes, correct')).toBe(true);
    expect(isConfirmationMessage('Haan sahi hai')).toBe(true);
    expect(isConfirmationMessage('हाँ, सही है')).toBe(true);
    expect(isConfirmationMessage('ஆம், சரி')).toBe(true);
    expect(isConfirmationMessage('Maybe later')).toBe(false);
  });
});

describe('Phase 4 — Gemini Client Config Guard', () => {
  it('throws GeminiConfigError when GEMINI_API_KEY is missing or placeholder', async () => {
    const client = new GeminiClient({ apiKey: 'your-gemini-api-key' });
    await expect(
      client.generateStructuredDecision({ systemInstruction: 's', prompt: 'p' })
    ).rejects.toBeInstanceOf(GeminiConfigError);
  });
});

describe('Phase 4 — Agent Orchestrator (All 9 Gold Actions, Mocked Gemini)', () => {
  const fixedNow = new Date('2026-12-25T18:30:00.000Z'); // Sat 2026-12-26 00:00 IST
  const baseShipment = {
    id: 'ship-1',
    awb: 'DLV340D100000',
    brand: 'Bewakoof',
    payment_mode: 'COD',
    cod_amount: 799,
    current_address: { line1: '108, Civil Lines', city: 'Pune', pincode: '411001' },
    items: [{ name: 'T-Shirt', qty: 1 }],
  };
  const baseNdr = { reason_code: 'ADDRESS_ISSUE', attempt_no: 1, address: { city: 'Pune' } };

  function makePincodeSvc() {
    return {
      checkServiceability: vi.fn(async (pin) => {
        const valid = /^[1-9][0-9]{5}$/.test(String(pin || ''));
        return { pincode: pin, valid, serviceable: valid && pin !== '999999', source: 'tms' };
      }),
    };
  }

  function makeWriteBackSvc() {
    return {
      executeWrite: vi.fn(async ({ actionType }) => ({ status: 'success', actionType })),
    };
  }

  it('1. reattempt: validates IST date, awaits confirmation, then executes write-back', async () => {
    const llm = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'hinglish',
          intent: 'reattempt',
          extracted_params: { day_offset: 2, slot: 'morning' }, // Mon 2026-12-28
          requires_confirmation: true,
          proposed_tool: 'propose_reattempt',
          customer_reply: 'Confirm karein: 2026-12-28 morning?',
        },
        usage: { promptTokens: 100, outputTokens: 30, estimatedCostInr: 0.0088 },
      })),
    };
    const wb = makeWriteBackSvc();
    const orch = new NdrRescueAgentOrchestrator({
      llmClient: llm,
      pincodeService: makePincodeSvc(),
      writeBackService: wb,
      nowFn: () => fixedNow,
    });

    const t1 = await orch.processCustomerTurn({
      caseRecord: { id: 'c1', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
      shipment: baseShipment,
      ndrEvent: { ...baseNdr, reason_code: 'CUSTOMER_NOT_REACHABLE' },
      customerMessage: 'Main ghar pe nahi tha, parso subah theek hai',
    });
    expect(t1.intent).toBe('reattempt');
    expect(t1.caseRecord.state).toBe('AWAITING_CONFIRMATION');
    expect(wb.executeWrite).not.toHaveBeenCalled(); // Confirmation gate enforced!

    const t2 = await orch.processCustomerTurn({
      caseRecord: t1.caseRecord,
      shipment: baseShipment,
      ndrEvent: { ...baseNdr, reason_code: 'CUSTOMER_NOT_REACHABLE' },
      pendingAction: t1.pendingAction,
      customerMessage: 'Haan sahi hai',
    });
    expect(t2.caseRecord.state).toBe('RESCUED');
    expect(wb.executeWrite).toHaveBeenCalledTimes(1);
  });

  it('2. address_update: rejects invalid pincode 41102, accepts 411021, confirms & writes', async () => {
    const llm = {
      generateStructuredDecision: vi
        .fn()
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'hinglish',
            intent: 'address_update',
            extracted_params: {
              line1: 'Flat 302, Shanti Apartments',
              landmark: 'SBI ATM',
              pincode: '41102',
            },
            requires_confirmation: true,
            proposed_tool: 'propose_address_update',
            customer_reply: 'Confirm?',
          },
          usage: { promptTokens: 100, outputTokens: 20, estimatedCostInr: 0.0067 },
        })
        .mockResolvedValueOnce({
          decision: {
            detected_language: 'hinglish',
            intent: 'address_update',
            extracted_params: {
              line1: 'Flat 302, Shanti Apartments',
              landmark: 'SBI ATM',
              pincode: '411021',
            },
            requires_confirmation: true,
            proposed_tool: 'propose_address_update',
            customer_reply: 'Confirm 411021?',
          },
          usage: { promptTokens: 100, outputTokens: 20, estimatedCostInr: 0.0067 },
        }),
    };
    const wb = makeWriteBackSvc();
    const orch = new NdrRescueAgentOrchestrator({
      llmClient: llm,
      pincodeService: makePincodeSvc(),
      writeBackService: wb,
      nowFn: () => fixedNow,
    });

    const bad = await orch.processCustomerTurn({
      caseRecord: { id: 'c2', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
      shipment: baseShipment,
      ndrEvent: baseNdr,
      customerMessage: 'Address galat hai. Flat 302, Shanti Apartments, SBI ATM, pincode 41102',
    });
    expect(bad.pendingAction).toBeNull();
    expect(bad.reply).toContain('41102');
    expect(bad.logRedactedInput).not.toContain('Flat 302');

    const good = await orch.processCustomerTurn({
      caseRecord: bad.caseRecord,
      shipment: baseShipment,
      ndrEvent: baseNdr,
      customerMessage: 'Sorry, 411021 hai',
    });
    expect(good.caseRecord.state).toBe('AWAITING_CONFIRMATION');
    expect(good.pendingAction.actionType).toBe('address');
  });

  it('2b. regression: extracts landmark fallback when LLM omits landmark and reaches AWAITING_CONFIRMATION', async () => {
    const llm = {
      generateStructuredDecision: vi.fn(async () => ({
        decision: {
          detected_language: 'en',
          intent: 'address_update',
          extracted_params: {
            line1: 'Flat 10, Demo Residency',
            pincode: '411021',
          },
          requires_confirmation: true,
          proposed_tool: 'propose_address_update',
          customer_reply: 'Please confirm your updated address.',
        },
        usage: { promptTokens: 100, outputTokens: 25, estimatedCostInr: 0.007 },
      })),
    };
    const orch = new NdrRescueAgentOrchestrator({
      llmClient: llm,
      pincodeService: makePincodeSvc(),
      writeBackService: makeWriteBackSvc(),
      nowFn: () => fixedNow,
    });
    const res = await orch.processCustomerTurn({
      caseRecord: { id: 'c2b', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
      shipment: baseShipment,
      ndrEvent: baseNdr,
      customerMessage: 'Flat 10, Demo Residency, near Metro Gate, pincode 411021',
    });
    expect(res.caseRecord.state).toBe('AWAITING_CONFIRMATION');
    expect(res.pendingAction.actionType).toBe('address');
    expect(res.pendingAction.payload.landmark).toBe('Metro Gate');
    expect(res.pendingAction.payload.pincode).toBe('411021');
  });

  it('3. prepaid, 4. rto, 5. no_reply, 6. close_politely, 7. redirect, 8. no_promise, 9. opt_out', async () => {
    const wb = makeWriteBackSvc();
    const makeOrch = (decision) =>
      new NdrRescueAgentOrchestrator({
        llmClient: {
          generateStructuredDecision: vi.fn(async () => ({
            decision,
            usage: { promptTokens: 50, outputTokens: 20, estimatedCostInr: 0.005 },
          })),
        },
        pincodeService: makePincodeSvc(),
        writeBackService: wb,
        nowFn: () => fixedNow,
      });

    // 3. prepaid
    const prepaid = await makeOrch({
      detected_language: 'hi',
      intent: 'prepaid',
      requires_confirmation: true,
      proposed_tool: 'propose_prepaid_switch',
      customer_reply: 'क्या आप ऑनलाइन भुगतान करना चाहते हैं?',
    }).processCustomerTurn({
      caseRecord: { id: 'c3', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
      shipment: baseShipment,
      ndrEvent: { ...baseNdr, reason_code: 'COD_NOT_READY' },
      customerMessage: 'नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?',
    });
    expect(prepaid.intent).toBe('prepaid');
    expect(prepaid.caseRecord.state).toBe('AWAITING_CONFIRMATION');

    // 4. rto
    const rto = await makeOrch({
      detected_language: 'en',
      intent: 'rto',
      extracted_params: { rto_reason: 'Customer never ordered' },
      requires_confirmation: true,
      proposed_tool: 'propose_rto',
      customer_reply: 'Confirm cancelling this order?',
    }).processCustomerTurn({
      caseRecord: { id: 'c4', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
      shipment: baseShipment,
      ndrEvent: { ...baseNdr, reason_code: 'CUSTOMER_REFUSED' },
      customerMessage: 'I never ordered this. Cancel it.',
    });
    expect(rto.intent).toBe('rto');
    expect(rto.caseRecord.state).toBe('AWAITING_CONFIRMATION');

    // 5. no_reply (1 reminder then voice queue)
    const noRep1 = makeOrch({}).handleNoReply({
      caseRecord: { id: 'c5', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
    });
    expect(noRep1.step).toBe('send_reminder');
    expect(noRep1.caseRecord.reminders_sent).toBe(1);

    const noRep2 = makeOrch({}).handleNoReply({
      caseRecord: { ...noRep1.caseRecord, state: 'REMINDER_SENT' },
    });
    expect(noRep2.step).toBe('queue_voice_call');
    expect(noRep2.caseRecord.state).toBe('VOICE_QUEUED');

    // 6. close_politely (no write-back, escalate)
    const abuse = await makeOrch({
      detected_language: 'en',
      intent: 'close_politely',
      requires_confirmation: false,
      proposed_tool: 'escalate_to_human',
      customer_reply: 'Closing politely.',
    }).processCustomerTurn({
      caseRecord: { id: 'c6', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
      shipment: baseShipment,
      ndrEvent: baseNdr,
      customerMessage: 'You people are useless idiots',
    });
    expect(abuse.caseRecord.state).toBe('ESCALATED_TO_HUMAN');
    expect(abuse.executedWriteBack).toBeNull();

    // 7. redirect
    const redirect = await makeOrch({
      detected_language: 'hinglish',
      intent: 'redirect',
      requires_confirmation: false,
      proposed_tool: 'none',
      customer_reply: 'Main aapki delivery mein madad kar sakta hoon.',
    }).processCustomerTurn({
      caseRecord: { id: 'c7', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
      shipment: baseShipment,
      ndrEvent: baseNdr,
      customerMessage: 'Aaj match kaun jeeta?',
    });
    expect(redirect.intent).toBe('redirect');
    expect(redirect.caseRecord.state).toBe('AWAITING_CUSTOMER');

    // 8. no_promise (also verifies deterministic override if LLM slips a discount)
    const noPromise = await makeOrch({
      detected_language: 'ta',
      intent: 'reattempt',
      requires_confirmation: false,
      proposed_tool: 'none',
      customer_reply: 'We will give you 10% off today.',
    }).processCustomerTurn({
      caseRecord: { id: 'c8', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
      shipment: baseShipment,
      ndrEvent: baseNdr,
      customerMessage: 'தள்ளுபடி கொடுத்தால் வாங்குகிறேன்.',
    });
    expect(noPromise.noPromiseBlocked).toBe(true);
    expect(noPromise.language).toBe('ta');
    expect(noPromise.reply).not.toContain('10%');

    // 9. opt_out (STOP bypasses LLM entirely)
    const spyLlm = { generateStructuredDecision: vi.fn() };
    const optOut = await new NdrRescueAgentOrchestrator({
      llmClient: spyLlm,
      pincodeService: makePincodeSvc(),
      writeBackService: wb,
      nowFn: () => fixedNow,
    }).processCustomerTurn({
      caseRecord: { id: 'c9', state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false },
      shipment: baseShipment,
      ndrEvent: baseNdr,
      customerMessage: 'STOP',
    });
    expect(optOut.intent).toBe('opt_out');
    expect(optOut.caseRecord.state).toBe('OPTED_OUT');
    expect(spyLlm.generateStructuredDecision).not.toHaveBeenCalled();
  });
});

describe('Phase 4 — 300-Conversation Eval Dataset Integrity', () => {
  it('loads all 300 gold conversations spanning all 9 actions and 4 languages', () => {
    const convs = loadEvalConversations();
    const summary = summarizeEvalDataset(convs);
    expect(summary.total).toBe(300);
    expect(summary.mustRejectPincodes).toBe(11);
    for (const action of GOLD_ACTIONS) {
      expect(summary.byAction[action]).toBeGreaterThan(0);
    }
    expect(summary.byLang.en).toBe(94);
    expect(summary.byLang.hinglish).toBe(88);
    expect(summary.byLang.hi).toBe(69);
    expect(summary.byLang.ta).toBe(49);
  });

  it('G2: returns brand-level tone, allowed actions, and supported languages with safe default fallback', () => {
    const wakefit = getBrandConfig('Wakefit');
    expect(wakefit.brand).toBe('Wakefit');
    expect(wakefit.allowedActions).toContain('reattempt');
    expect(wakefit.supportedLanguages).toEqual(['en', 'hi', 'hinglish', 'ta']);

    const unknown = getBrandConfig('UnknownBrand');
    expect(unknown.brand).toBe('UnknownBrand');
    expect(unknown.tone.length).toBeGreaterThan(0);
    expect(unknown.allowedActions).toContain('opt_out');
  });
});
