import { Router } from 'express';
import { z } from 'zod';
import { maskPhone } from '../utils/crypto.js';

const customerReplySchema = z.object({
  case_id: z.string().min(1),
  message: z.string().min(1).max(2000),
  client_message_id: z.string().min(1).max(128).optional(),
});

export function createSimulatorRouter({ conversationService, db = null } = {}) {
  const router = Router();

  router.post('/customer-reply', async (req, res, next) => {
    try {
      const parsed = customerReplySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: {
            code: 'INVALID_REQUEST',
            message: 'case_id and non-empty message are required.',
            details: parsed.error.issues,
          },
        });
      }
      if (!conversationService) {
        return res.status(503).json({
          error: { code: 'SIMULATOR_UNAVAILABLE', message: 'Conversation service not configured.' },
        });
      }
      const clientMessageId =
        parsed.data.client_message_id || req.get('idempotency-key') || null;
      const result = await conversationService.handleCustomerMessage({
        caseId: parsed.data.case_id,
        message: parsed.data.message,
        clientMessageId,
      });
      return res.status(200).json({
        ok: true,
        ...result,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/conversations/:caseId', async (req, res, next) => {
    try {
      if (!db) {
        return res.status(503).json({
          error: { code: 'DB_UNAVAILABLE', message: 'Database client not configured.' },
        });
      }
      const { caseId } = req.params;
      const { data: conv } = await db
        .from('conversations')
        .select('*')
        .eq('case_id', caseId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      const { data: caseRow } = await db
        .from('recovery_cases')
        .select('id, state, outcome, reminders_sent, shipment_id, shipments(awb, brand, customers(phone_masked, opted_out))')
        .eq('id', caseId)
        .maybeSingle();

      if (!caseRow) {
        return res.status(404).json({
          error: { code: 'CASE_NOT_FOUND', message: 'Recovery case not found.' },
        });
      }

      const messages = conv
        ? (
            await db
              .from('messages')
              .select('id, sender_type, body, body_redacted, language, is_simulated, created_at')
              .eq('conversation_id', conv.id)
              .order('created_at', { ascending: true })
          ).data || []
        : [];

      const timeline = (
        await db
          .from('shipment_timeline_events')
          .select('id, event_type, actor, summary, metadata, occurred_at')
          .eq('shipment_id', caseRow.shipment_id)
          .order('occurred_at', { ascending: true })
      ).data || [];

      return res.status(200).json({
        ok: true,
        channel: conv?.channel || 'whatsapp_sim',
        isSimulated: true,
        providerLabel: 'SIMULATED',
        case: {
          id: caseRow.id,
          state: caseRow.state,
          outcome: caseRow.outcome,
          reminders_sent: caseRow.reminders_sent,
          awb: caseRow.shipments?.awb,
          brand: caseRow.shipments?.brand,
          phone_masked: caseRow.shipments?.customers?.phone_masked || maskPhone(''),
          opted_out: Boolean(caseRow.shipments?.customers?.opted_out),
        },
        conversation: conv || null,
        messages,
        timeline,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
