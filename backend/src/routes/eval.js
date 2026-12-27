import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { TmsClient } from '../tms/client.js';
import { globalTmsRateLimiter } from '../tms/rateLimiter.js';
import { PincodeService } from '../tms/pincodes.js';
import { TmsWriteBackService } from '../tms/writeBack.js';
import { GeminiClient } from '../agent/geminiClient.js';
import { NdrRescueAgentOrchestrator } from '../agent/orchestrator.js';
import { getInitialOutreachTemplate, resolveInitialLanguage } from '../agent/language.js';

const startEvalSchema = z.object({
  awb: z.string().trim().min(1),
  tms_api_key: z.string().trim().min(1),
});

const evalMessageSchema = z.object({
  text: z.string().trim().min(1).max(2000),
});

/**
 * Isolated automated evaluation router:
 * - POST /api/eval/conversations
 * - POST /api/eval/conversations/:id/messages
 *
 * Uses the caller-supplied tms_api_key strictly in memory for that evaluation
 * conversation's TMS calls; never persists, logs, or exposes it.
 */
export function createEvalRouter({
  llmClient = null,
  tmsClientFactory = null,
  rateLimiter = globalTmsRateLimiter,
  nowFn = () => new Date(),
} = {}) {
  const router = Router();
  const sessions = new Map();

  router.post('/conversations', async (req, res, next) => {
    try {
      const parsed = startEvalSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: {
            code: 'INVALID_REQUEST',
            message: 'awb and tms_api_key are required.',
          },
        });
      }

      const { awb, tms_api_key: tmsApiKey } = parsed.data;
      const tmsClient = tmsClientFactory
        ? tmsClientFactory(tmsApiKey)
        : new TmsClient({ apiKey: tmsApiKey, rateLimiter });

      let ndrResp;
      let shipmentResp = null;
      try {
        ndrResp = await tmsClient.fetchNdrPage({ status: 'open', page: 1, perPage: 10, awb });
      } catch (err) {
        if (err.statusCode === 401 || err.statusCode === 403) {
          return res.status(401).json({
            error: { code: 'INVALID_TMS_API_KEY', message: 'Invalid or unauthorized TMS API key.' },
          });
        }
        if (err.statusCode === 404) {
          return res.status(404).json({
            error: { code: 'NDR_NOT_FOUND', message: `No NDR found for AWB ${awb}.` },
          });
        }
        throw err;
      }

      const ndrRows = Array.isArray(ndrResp?.data) ? ndrResp.data : [];
      const ndrEvent = ndrRows.find((r) => r.awb === awb) || ndrRows[0] || null;

      try {
        shipmentResp = await tmsClient.getShipment(awb);
      } catch (err) {
        if (err.statusCode === 401 || err.statusCode === 403) {
          return res.status(401).json({
            error: { code: 'INVALID_TMS_API_KEY', message: 'Invalid or unauthorized TMS API key.' },
          });
        }
        if (err.statusCode === 404 && !ndrEvent) {
          return res.status(404).json({
            error: { code: 'SHIPMENT_NOT_FOUND', message: `Shipment ${awb} not found in TMS.` },
          });
        }
        if (!ndrEvent) throw err;
      }

      if (!ndrEvent) {
        return res.status(404).json({
          error: { code: 'NDR_NOT_FOUND', message: `No open NDR event found for AWB ${awb}.` },
        });
      }

      const shipment = {
        id: shipmentResp?.awb || ndrEvent.awb,
        awb: ndrEvent.awb,
        brand: ndrEvent.brand || shipmentResp?.brand || 'Dellivery',
        payment_mode: ndrEvent.payment_mode || shipmentResp?.payment_mode || 'COD',
        cod_amount: ndrEvent.cod_amount ?? shipmentResp?.cod_amount ?? 0,
        current_address: ndrEvent.address || shipmentResp?.address || {},
        items: ndrEvent.items || shipmentResp?.items || [],
      };
      const customer = {
        name: ndrEvent.customer?.name || 'Customer',
        preferred_language: ndrEvent.customer?.preferred_language || null,
        opted_out: Boolean(shipmentResp?.opted_out),
      };

      const initialLang = resolveInitialLanguage(customer.preferred_language);
      const initialText = getInitialOutreachTemplate({
        language: initialLang,
        brand: shipment.brand,
        awb: shipment.awb,
        codAmount: shipment.cod_amount,
      });

      const conversationId = crypto.randomUUID();
      const pincodeService = new PincodeService({ tmsClient, db: null });
      const writeBackService = new TmsWriteBackService({ tmsClient, db: null });
      const activeLlm = llmClient || new GeminiClient();
      const orchestrator = new NdrRescueAgentOrchestrator({
        llmClient: activeLlm,
        pincodeService,
        writeBackService,
        nowFn,
      });

      if (sessions.size >= 1000) {
        const oldestKey = sessions.keys().next().value;
        if (oldestKey) sessions.delete(oldestKey);
      }

      sessions.set(conversationId, {
        id: conversationId,
        awb: shipment.awb,
        shipment,
        ndrEvent,
        customer,
        language: initialLang,
        caseRecord: {
          id: conversationId,
          state: 'AWAITING_CUSTOMER',
          reminders_sent: 0,
          opted_out: customer.opted_out,
          outcome: null,
        },
        pendingAction: null,
        history: [{ sender_type: 'agent', body: initialText }],
        orchestrator,
        processedMessages: new Map(),
      });

      return res.status(200).json({
        conversation_id: conversationId,
        messages: [{ text: initialText }],
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/conversations/:id/messages', async (req, res, next) => {
    try {
      const parsed = evalMessageSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: { code: 'INVALID_REQUEST', message: 'Non-empty text is required.' },
        });
      }

      const session = sessions.get(req.params.id);
      if (!session) {
        return res.status(404).json({
          error: { code: 'CONVERSATION_NOT_FOUND', message: 'Evaluation conversation not found.' },
        });
      }

      const idempotencyKey = req.get('idempotency-key') || null;
      if (idempotencyKey && session.processedMessages.has(idempotencyKey)) {
        return res.status(200).json(session.processedMessages.get(idempotencyKey));
      }

      const customerText = parsed.data.text;

      if (session.customer.opted_out) {
        const emptyRes = { messages: [] };
        if (idempotencyKey) session.processedMessages.set(idempotencyKey, emptyRes);
        return res.status(200).json(emptyRes);
      }

      const turn = await session.orchestrator.processCustomerTurn({
        caseRecord: session.caseRecord,
        shipment: session.shipment,
        ndrEvent: session.ndrEvent,
        customer: session.customer,
        history: session.history,
        customerMessage: customerText,
        pendingAction: session.pendingAction,
        conversationLanguage: session.language,
      });

      session.caseRecord = turn.caseRecord;
      session.pendingAction = turn.pendingAction;
      session.language = turn.language;
      if (turn.intent === 'opt_out' || turn.caseRecord.state === 'OPTED_OUT') {
        session.customer.opted_out = true;
      }

      session.history.push({ sender_type: 'customer', body: turn.logRedactedInput });
      if (turn.reply) {
        session.history.push({ sender_type: 'agent', body: turn.reply });
      }

      const responseBody = {
        messages: turn.reply ? [{ text: turn.reply }] : [],
      };
      if (idempotencyKey) {
        session.processedMessages.set(idempotencyKey, responseBody);
      }

      return res.status(200).json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
