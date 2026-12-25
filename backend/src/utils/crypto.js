import crypto from 'crypto';
import { env } from '../config/env.js';

/**
 * Deterministic SHA-256 hash for phone_hash uniqueness without storing plaintext in indexes.
 */
export function hashPhone(phone) {
  const normalized = String(phone).replace(/\D/g, '').slice(-10);
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

/**
 * Masks an Indian phone number for UI display (e.g., +91****1521).
 */
export function maskPhone(phone) {
  const digits = String(phone).replace(/\D/g, '').slice(-10);
  if (digits.length < 4) return '****';
  return `+91******${digits.slice(-4)}`;
}

/**
 * AES-256-GCM encryption for storing customer phone numbers at rest.
 */
export function encryptPhone(phone) {
  const key = Buffer.from(env.PII_ENCRYPTION_KEY, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(phone), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptPhone(payload) {
  const [ivHex, tagHex, dataHex] = String(payload).split(':');
  const key = Buffer.from(env.PII_ENCRYPTION_KEY, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}
