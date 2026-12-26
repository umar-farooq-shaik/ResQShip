import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';

const webhookEventSchema = z.object({
  ndr_id: z.string().min(1),
  awb: z.string().min(1),
  brand: z.string().optional().default('Unknown'),
  reason_code: z.enum([
    'CUSTOMER_NOT_REACHABLE',
    'ADDRESS_ISSUE',
    'FUTURE_DELIVERY_REQUESTED',
    'CUSTOMER_REFUSED',
    'COD_NOT_READY',
  ]),
  courier_remark: z.string().nullable().optional(),
  attempt_no: z.coerce.number().int().min(1).default(1),
  attempted_at: z.string().min(1),
  payment_mode: z.string().optional().default('COD'),
  cod_amount: z.coerce.number().int().min(0).optional().default(0),
  customer: z.object({
    name: z.string().optional().default('Customer'),
    phone: z.string().min(4),
    preferred_language: z.enum(['en', 'hi', 'hinglish', 'ta']).nullable().optional(),
  }),
  address: z
    .object({
      line1: z.string().optional().default(''),
      city: z.string().optional().default(''),
      pincode: z.string().optional().default(''),
    })
    .optional()
    .default({}),
  items: z.array(z.any()).optional().default([]),
});

/**
 * Verifies shared webhook secret using constant-time comparison.
 * NOTE: The Dellivery TMS Sandbox docs only specify POST /v1/webhooks {"url"}
 * and do NOT define a built-in HMAC signature header. We therefore do NOT
 * invent a TMS HMAC scheme; we validate our configured shared secret via
 * x-webhook-secret when TMS_WEBHOOK_SECRET is set.
 */
export function verifyWebhookSecret(req, expectedSecret) {
  if (!expectedSecret) {
    return { ok: false, reason: 'WEBHOOK_SECRET_NOT_CONFIGURED' };
  }
  const provided =
    req.headers['x-webhook-secret'] ||
    (String(req.headers.authorization || '').startsWith('Bearer ')
      ? String(req.headers.authorization).slice(7).trim()
      : '');

  if (!provided) return { ok: false, reason: 'MISSING_WEBHOOK_SECRET' };

  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expectedSecret), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'INVALID_WEBHOOK_SECRET' };
  }
  return { ok: true, reason: null };
}

export function createWebhookRouter({ syncService, webhookSecret = '' } = {}) {
  const router = Router();

  router.post('/tms', async (req, res, next) => {
    try {
      const auth = verifyWebhookSecret(req, webhookSecret);
      if (!auth.ok) {
        const status = auth.reason === 'WEBHOOK_SECRET_NOT_CONFIGURED' ? 503 : 401;
        return res.status(status).json({ error: { code: auth.reason, message: 'Webhook verification failed.' } });
      }

      const payload = req.body?.data && typeof req.body.data === 'object' ? req.body.data : req.body;
      const parsed = webhookEventSchema.safeParse(payload);
      if (!parsed.success) {
        return res.status(400).json({
          error: {
            code: 'INVALID_WEBHOOK_PAYLOAD',
            message: 'Webhook payload validation failed.',
            details: parsed.error.issues,
          },
        });
      }

      if (!syncService) {
        return res.status(503).json({
          error: { code: 'SYNC_SERVICE_UNAVAILABLE', message: 'Sync service is not configured.' },
        });
      }

      // Deduplicates by ndr_id (ON CONFLICT DO NOTHING) and never overwrites terminal cases
      const result = await syncService.persistNdrEvent(parsed.data);
      return res.status(200).json({
        ok: true,
        ndr_id: result.ndr_id,
        inserted: result.inserted,
        deduplicated: !result.inserted,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
