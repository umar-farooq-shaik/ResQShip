import { GoogleGenAI, Type } from '@google/genai';
import { env } from '../config/env.js';

export const GOLD_ACTIONS = Object.freeze([
  'reattempt',
  'address_update',
  'prepaid',
  'rto',
  'no_reply',
  'close_politely',
  'redirect',
  'no_promise',
  'opt_out',
]);

// Estimated Gemini 2.5 Flash cost in INR (approx ₹0.025/1k input, ₹0.21/1k output)
const INR_PER_1K_INPUT_TOKENS = 0.025;
const INR_PER_1K_OUTPUT_TOKENS = 0.21;

export class GeminiConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GeminiConfigError';
    this.code = 'GEMINI_NOT_CONFIGURED';
    this.statusCode = 500;
  }
}

export const AGENT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    detected_language: {
      type: Type.STRING,
      enum: ['en', 'hi', 'hinglish', 'ta'],
    },
    intent: {
      type: Type.STRING,
      enum: [
        'reattempt',
        'address_update',
        'prepaid',
        'rto',
        'no_reply',
        'close_politely',
        'redirect',
        'no_promise',
        'opt_out',
        'confirm',
        'provide_info',
        'escalate',
      ],
    },
    extracted_params: {
      type: Type.OBJECT,
      properties: {
        date: { type: Type.STRING },
        day_offset: { type: Type.INTEGER },
        slot: { type: Type.STRING, enum: ['morning', 'afternoon', 'evening'] },
        line1: { type: Type.STRING },
        landmark: { type: Type.STRING },
        pincode: { type: Type.STRING },
        rto_reason: { type: Type.STRING },
      },
    },
    requires_confirmation: { type: Type.BOOLEAN },
    proposed_tool: {
      type: Type.STRING,
      enum: [
        'none',
        'check_pincode_serviceability',
        'propose_reattempt',
        'propose_address_update',
        'propose_prepaid_switch',
        'propose_rto',
        'trigger_opt_out',
        'escalate_to_human',
      ],
    },
    customer_reply: { type: Type.STRING },
  },
  required: [
    'detected_language',
    'intent',
    'requires_confirmation',
    'proposed_tool',
    'customer_reply',
  ],
};

export function isPlaceholderKey(key) {
  const clean = String(key || '').trim();
  return !clean || clean.toLowerCase().startsWith('your-') || clean.length < 20;
}

export class GeminiClient {
  constructor({ apiKey = env.GEMINI_API_KEY, model = 'gemini-3.5-flash-lite' } = {}) {
    this.apiKey = apiKey;
    this.model = model;
    this.ai = null;
  }

  _ensureClient() {
    if (isPlaceholderKey(this.apiKey)) {
      throw new GeminiConfigError(
        'GEMINI_API_KEY is missing or still a placeholder in .env'
      );
    }
    if (!this.ai) {
      this.ai = new GoogleGenAI({ apiKey: this.apiKey });
    }
    return this.ai;
  }

  async generateStructuredDecision({ systemInstruction, prompt }) {
    const ai = this._ensureClient();
    const response = await ai.models.generateContent({
      model: this.model,
      contents: prompt,
      config: {
        systemInstruction,
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: AGENT_RESPONSE_SCHEMA,
      },
    });

    const text = typeof response.text === 'string' ? response.text : response.text?.() || '{}';
    const decision = JSON.parse(text);

    const usage = response.usageMetadata || {};
    const promptTokens = usage.promptTokenCount || 0;
    const outputTokens = usage.candidatesTokenCount || 0;
    const costInr =
      (promptTokens / 1000) * INR_PER_1K_INPUT_TOKENS +
      (outputTokens / 1000) * INR_PER_1K_OUTPUT_TOKENS;

    return {
      decision,
      usage: {
        promptTokens,
        outputTokens,
        estimatedCostInr: Number(costInr.toFixed(4)),
      },
    };
  }
}
