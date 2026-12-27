import { SUPPORTED_LANGUAGES } from './language.js';

const DEFAULT_ACTIONS = Object.freeze(['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out']);

export const BRAND_CONFIGS = Object.freeze({
  Wakefit: {
    tone: 'warm, reassuring, and helpful for home-delivery scheduling',
    allowedActions: DEFAULT_ACTIONS,
    supportedLanguages: SUPPORTED_LANGUAGES,
  },
  boAt: {
    tone: 'friendly, concise, and upbeat',
    allowedActions: DEFAULT_ACTIONS,
    supportedLanguages: SUPPORTED_LANGUAGES,
  },
  Bewakoof: {
    tone: 'casual, crisp, and polite',
    allowedActions: DEFAULT_ACTIONS,
    supportedLanguages: SUPPORTED_LANGUAGES,
  },
  'The Souled Store': {
    tone: 'friendly, clear, and solution-focused',
    allowedActions: DEFAULT_ACTIONS,
    supportedLanguages: SUPPORTED_LANGUAGES,
  },
  'Bombay Shaving Co': {
    tone: 'courteous, crisp, and respectful',
    allowedActions: DEFAULT_ACTIONS,
    supportedLanguages: SUPPORTED_LANGUAGES,
  },
});

/**
 * Returns per-brand tone, allowed actions, and supported languages (G2).
 */
export function getBrandConfig(brand) {
  const name = String(brand || '').trim();
  const cfg = BRAND_CONFIGS[name];
  return {
    brand: name || 'Dellivery',
    tone: cfg?.tone || 'polite, concise, and solution-focused',
    allowedActions: cfg?.allowedActions || DEFAULT_ACTIONS,
    supportedLanguages: cfg?.supportedLanguages || SUPPORTED_LANGUAGES,
  };
}
