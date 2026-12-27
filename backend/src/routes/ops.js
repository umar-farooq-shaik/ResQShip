import { Router } from 'express';
import { z } from 'zod';
import { validateReattempt, validateAddressUpdate } from '../engine/rules.js';
import { requireRole } from '../middleware/auth.js';
import { redactForLog } from '../agent/redactor.js';

const takeoverSchema = z.object({
  active: z.boolean(),
});

const opsMessageSchema = z.object({
  body: z.string().min(1).max(2000),
});

const manualActionSchema = z.object({
  action_type: z.enum(['reattempt', 'address', 'prepaid', 'rto', 'opt_out']),
  payload: z.record(z.any()).optional().default({}),
  confirmed: z.boolean().default(false),
});

async function writeAudit(db, req, action, resourceType, resourceId, details = {}) {
  if (!db) return;
  await db.from('audit_logs').insert({
    user_id: req.user?.id || null,
    action,
    resource_type: resourceType,
    resource_id: String(resourceId),
    details,
    ip_address: req.ip || null,
  });
}

export function createOpsRouter({
  db,
  writeBackService = null,
  pincodeService = null,
  messagingProvider = null,
  voiceProvider = null,
  syncService = null,
  rateLimiter = null,
} = {}) {
  const router = Router();
  const canRead = requireRole('viewer', 'ops_agent', 'admin');
  const canOperate = requireRole('ops_agent', 'admin');
  const canAdmin = requireRole('admin');

  router.get('/auth/me', canRead, (req, res) => {
    res.json({ ok: true, user: req.user });
  });

  // Live metrics & analytics computed strictly from actual Supabase rows (zero hardcoded data)
  router.get('/dashboard/summary', canRead, async (_req, res, next) => {
    try {
      const PAGE_SIZE = 1000;
      const rows = [];
      let from = 0;
      while (true) {
        const { data: batch, error: caseErr } = await db
          .from('recovery_cases')
          .select(
            'state, outcome, human_takeover, estimated_ai_cost_inr, sla_due_at, resolved_at, created_at, ndr_events(reason_code), shipments(customers(preferred_language)), conversations(detected_language)'
          )
          .range(from, from + PAGE_SIZE - 1);
        if (caseErr) throw caseErr;
        if (!batch || batch.length === 0) break;
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
        from += PAGE_SIZE;
      }

      const totalCases = rows.length;
      let rescued = 0;
      let rto = 0;
      let optedOut = 0;
      let escalated = 0;
      let humanTakeover = 0;
      let pending = 0;
      let totalAiCostInr = 0;
      let slaBreached = 0;
      let contacted = 0;
      const resolveDurationsMin = [];
      const nowMs = Date.now();

      const reasonDistribution = {};
      const languageDistribution = {};
      const stateDistribution = {};

      for (const r of rows) {
        stateDistribution[r.state] = (stateDistribution[r.state] || 0) + 1;
        if (r.state !== 'NEW') contacted++;
        if (r.state === 'RESCUED') rescued++;
        else if (r.state === 'CONFIRMED_RTO') rto++;
        else if (r.state === 'OPTED_OUT') optedOut++;
        else if (r.state === 'ESCALATED_TO_HUMAN') escalated++;
        else pending++;

        if (r.resolved_at && r.created_at) {
          const mins = (new Date(r.resolved_at).getTime() - new Date(r.created_at).getTime()) / 60_000;
          if (Number.isFinite(mins) && mins >= 0) resolveDurationsMin.push(mins);
        }

        if (r.human_takeover) humanTakeover++;
        totalAiCostInr += Number(r.estimated_ai_cost_inr || 0);

        if (!['RESCUED', 'CONFIRMED_RTO', 'OPTED_OUT'].includes(r.state) && r.sla_due_at) {
          if (new Date(r.sla_due_at).getTime() < nowMs) slaBreached++;
        }

        const reason = r.ndr_events?.reason_code || 'UNKNOWN';
        reasonDistribution[reason] = (reasonDistribution[reason] || 0) + 1;

        const convLang = Array.isArray(r.conversations)
          ? r.conversations[0]?.detected_language
          : r.conversations?.detected_language;
        const lang = convLang || r.shipments?.customers?.preferred_language || 'unspecified';
        languageDistribution[lang] = (languageDistribution[lang] || 0) + 1;
      }

      const closedCount = rescued + rto + optedOut;
      const resolved = closedCount;
      const recoveryRatePct = closedCount > 0 ? Number(((rescued / closedCount) * 100).toFixed(1)) : 0;
      const rtoPreventionRatePct =
        totalCases > 0 ? Number(((rescued / totalCases) * 100).toFixed(1)) : 0;
      const estimatedRtoSavingsInr = rescued * 175; // midpoint of INR 150-200 from client_brief.md
      const costPerRescueInr =
        rescued > 0 ? Number((totalAiCostInr / rescued).toFixed(4)) : Number(totalAiCostInr.toFixed(4));

      resolveDurationsMin.sort((a, b) => a - b);
      const avgTimeToResolveMin =
        resolveDurationsMin.length > 0
          ? Number(
              (resolveDurationsMin.reduce((sum, v) => sum + v, 0) / resolveDurationsMin.length).toFixed(1)
            )
          : 0;
      const medianTimeToResolveMin =
        resolveDurationsMin.length > 0
          ? Number(resolveDurationsMin[Math.floor(resolveDurationsMin.length / 2)].toFixed(1))
          : 0;

      const { count: voiceCallsCount } = await db
        .from('voice_call_records')
        .select('*', { count: 'exact', head: true });

      res.json({
        ok: true,
        metrics: {
          totalCases,
          contacted,
          resolved,
          rescued,
          rto,
          optedOut,
          escalated,
          pending,
          humanTakeover,
          slaBreached,
          recoveryRatePct,
          rtoPreventionRatePct,
          estimatedRtoSavingsInr,
          totalAiCostInr: Number(totalAiCostInr.toFixed(4)),
          costPerRescueInr,
          medianTimeToResolveMin,
          avgTimeToResolveMin,
          voiceCallsCount: voiceCallsCount || 0,
        },
        reasonDistribution,
        languageDistribution,
        stateDistribution,
        rateLimiter: rateLimiter ? rateLimiter.getMetrics() : null,
      });
    } catch (err) {
      next(err);
    }
  });

  // Paginated & filterable NDR cases (strictly masked phone only)
  router.get('/cases', canRead, async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page || 1));
      const perPage = Math.min(100, Math.max(1, Number(req.query.per_page || 25)));
      const from = (page - 1) * perPage;
      const to = from + perPage - 1;

      let query = db
        .from('recovery_cases')
        .select(
          'id, state, outcome, reminders_sent, human_takeover, estimated_ai_cost_inr, sla_due_at, resolved_at, created_at, updated_at, conversations(detected_language), ndr_events!inner(ndr_id, reason_code, attempt_no, attempted_at, courier_remark), shipments!inner(id, awb, brand, payment_mode, cod_amount, tms_status, current_address, customers!inner(name, phone_masked, preferred_language, opted_out))',
          { count: 'exact' }
        )
        .order('created_at', { ascending: false })
        .range(from, to);

      if (req.query.state) query = query.eq('state', String(req.query.state));
      if (req.query.human_takeover === 'true') query = query.eq('human_takeover', true);
      if (req.query.human_takeover === 'false') query = query.eq('human_takeover', false);
      if (req.query.reason_code) query = query.eq('ndr_events.reason_code', String(req.query.reason_code));
      if (req.query.brand) query = query.eq('shipments.brand', String(req.query.brand));
      if (req.query.search) {
        const term = String(req.query.search).trim();
        query = query.ilike('shipments.awb', `%${term}%`);
      }

      const { data, count, error } = await query;
      if (error) throw error;

      const items = (data || []).map((row) => {
        const detectedLanguage = Array.isArray(row.conversations)
          ? row.conversations[0]?.detected_language || null
          : row.conversations?.detected_language || null;
        const preferredLanguage = row.shipments?.customers?.preferred_language || null;
        const effectiveLanguage = detectedLanguage || preferredLanguage;

        return {
          id: row.id,
          state: row.state,
          outcome: row.outcome,
          reminders_sent: row.reminders_sent,
          human_takeover: row.human_takeover,
          estimated_ai_cost_inr: row.estimated_ai_cost_inr,
          sla_due_at: row.sla_due_at,
          resolved_at: row.resolved_at,
          ndr_id: row.ndr_events?.ndr_id,
          reason_code: row.ndr_events?.reason_code,
          attempt_no: row.ndr_events?.attempt_no,
          attempted_at: row.ndr_events?.attempted_at,
          courier_remark: row.ndr_events?.courier_remark,
          awb: row.shipments?.awb,
          brand: row.shipments?.brand,
          payment_mode: row.shipments?.payment_mode,
          cod_amount: row.shipments?.cod_amount,
          city: row.shipments?.current_address?.city || '',
          pincode: row.shipments?.current_address?.pincode || '',
          customer_name: row.shipments?.customers?.name || '',
          phone_masked: row.shipments?.customers?.phone_masked || '****',
          preferred_language: preferredLanguage,
          detected_language: detectedLanguage,
          effective_language: effectiveLanguage,
          opted_out: Boolean(row.shipments?.customers?.opted_out),
        };
      });

      res.json({
        ok: true,
        items,
        page,
        perPage,
        total: count || 0,
      });
    } catch (err) {
      next(err);
    }
  });

  // Shipment details, timeline, conversations, agent actions, voice calls & write logs
  router.get('/shipments/:awb', canRead, async (req, res, next) => {
    try {
      const { awb } = req.params;
      const { data: shipment, error } = await db
        .from('shipments')
        .select('id, awb, brand, payment_mode, cod_amount, current_address, items, tms_status, last_synced_at, customers(id, name, phone_masked, preferred_language, opted_out, opted_out_at)')
        .eq('awb', awb)
        .maybeSingle();

      if (error) throw error;
      if (!shipment) {
        return res.status(404).json({ error: { code: 'SHIPMENT_NOT_FOUND', message: 'Shipment not found.' } });
      }

      const [ndrRes, caseRes, timelineRes, writeLogsRes] = await Promise.all([
        db.from('ndr_events').select('*').eq('shipment_id', shipment.id).order('attempted_at', { ascending: false }),
        db.from('recovery_cases').select('*').eq('shipment_id', shipment.id).order('created_at', { ascending: false }),
        db.from('shipment_timeline_events').select('*').eq('shipment_id', shipment.id).order('occurred_at', { ascending: true }),
        db.from('tms_write_logs').select('*').eq('awb', awb).order('created_at', { ascending: false }),
      ]);

      const primaryCase = caseRes.data?.[0] || null;
      let messages = [];
      let agentActions = [];
      let voiceCalls = [];
      let conversation = null;

      if (primaryCase) {
        const [convRes, actRes, vcRes] = await Promise.all([
          db.from('conversations').select('*').eq('case_id', primaryCase.id).order('created_at', { ascending: true }).limit(1).maybeSingle(),
          db.from('agent_actions').select('*').eq('case_id', primaryCase.id).order('created_at', { ascending: false }),
          db.from('voice_call_records').select('*').eq('case_id', primaryCase.id).order('created_at', { ascending: false }),
        ]);
        conversation = convRes.data || null;
        agentActions = actRes.data || [];
        voiceCalls = vcRes.data || [];

        if (conversation) {
          const msgRes = await db
            .from('messages')
            .select('id, sender_type, body, body_redacted, language, is_simulated, created_at')
            .eq('conversation_id', conversation.id)
            .order('created_at', { ascending: true });
          messages = msgRes.data || [];
        }
      }

      res.json({
        ok: true,
        shipment,
        ndrEvents: ndrRes.data || [],
        recoveryCase: primaryCase,
        conversation,
        messages,
        agentActions,
        voiceCalls,
        tmsWriteLogs: writeLogsRes.data || [],
        timeline: timelineRes.data || [],
        messagingChannelLabel: 'SIMULATED',
        voiceProviderLabel: 'SIMULATED',
      });
    } catch (err) {
      next(err);
    }
  });

  // Human takeover toggle / agent resume (ops_agent, admin only)
  router.post('/cases/:id/takeover', canOperate, async (req, res, next) => {
    try {
      const parsed = takeoverSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'active boolean is required.' } });
      }
      const caseId = req.params.id;
      const active = parsed.data.active;

      const { data: caseRow, error: getErr } = await db
        .from('recovery_cases')
        .select('id, shipment_id, state')
        .eq('id', caseId)
        .maybeSingle();
      if (getErr) throw getErr;
      if (!caseRow) return res.status(404).json({ error: { code: 'CASE_NOT_FOUND', message: 'Case not found.' } });

      const nextState = active
        ? 'ESCALATED_TO_HUMAN'
        : caseRow.state === 'ESCALATED_TO_HUMAN'
          ? 'AWAITING_CUSTOMER'
          : caseRow.state;

      const { data: updated, error: updErr } = await db
        .from('recovery_cases')
        .update({
          human_takeover: active,
          assigned_user_id: active ? req.user.id : null,
          state: nextState,
          updated_at: new Date().toISOString(),
        })
        .eq('id', caseId)
        .select('*')
        .single();
      if (updErr) throw updErr;

      await db.from('shipment_timeline_events').insert({
        shipment_id: caseRow.shipment_id,
        case_id: caseId,
        event_type: active ? 'HUMAN_TAKEOVER_ENABLED' : 'AI_AGENT_RESUMED',
        actor: req.user.email,
        summary: active ? 'Operations agent took over conversation.' : 'AI agent resumed conversation.',
      });

      await writeAudit(db, req, active ? 'HUMAN_TAKEOVER' : 'AGENT_RESUME', 'recovery_case', caseId, {
        nextState,
      });

      res.json({ ok: true, recoveryCase: updated });
    } catch (err) {
      next(err);
    }
  });

  // Send ops reply in simulated WhatsApp conversation (ops_agent, admin only)
  router.post('/cases/:id/messages', canOperate, async (req, res, next) => {
    try {
      const parsed = opsMessageSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Non-empty body required.' } });
      }
      const caseId = req.params.id;
      const { data: caseRow } = await db
        .from('recovery_cases')
        .select('id, shipment_id, shipments!inner(current_address, customers!inner(name, opted_out, preferred_language))')
        .eq('id', caseId)
        .maybeSingle();
      if (!caseRow) return res.status(404).json({ error: { code: 'CASE_NOT_FOUND', message: 'Case not found.' } });

      const customer = caseRow.shipments.customers;
      if (customer.opted_out) {
        return res.status(403).json({ error: { code: 'OPTED_OUT', message: 'Customer has opted out.' } });
      }

      let { data: conv } = await db
        .from('conversations')
        .select('id, detected_language')
        .eq('case_id', caseId)
        .limit(1)
        .maybeSingle();
      if (!conv) {
        const { data: created } = await db
          .from('conversations')
          .insert({
            case_id: caseId,
            channel: 'whatsapp_sim',
            detected_language: customer.preferred_language || 'en',
            status: 'human_takeover',
          })
          .select('id, detected_language')
          .single();
        conv = created;
      }

      const sent = await messagingProvider.sendMessage({
        conversationId: conv.id,
        caseId,
        shipmentId: caseRow.shipment_id,
        senderType: 'ops',
        body: parsed.data.body,
        language: conv.detected_language || 'en',
        optedOut: false,
        customerName: customer.name || '',
        storedAddress: caseRow.shipments.current_address || null,
      });

      await writeAudit(db, req, 'OPS_MESSAGE_SENT', 'recovery_case', caseId, {
        body_redacted: redactForLog(parsed.data.body, { customerName: customer.name || '' }),
        is_simulated: true,
      });

      res.status(200).json({ ok: true, message: sent });
    } catch (err) {
      next(err);
    }
  });

  // Manual TMS recovery action with confirmation + Phase 3 validation (ops_agent, admin only)
  router.post('/cases/:id/manual-action', canOperate, async (req, res, next) => {
    try {
      const parsed = manualActionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Invalid manual action payload.' } });
      }
      const { action_type, payload, confirmed } = parsed.data;
      if (action_type !== 'opt_out' && !confirmed) {
        return res.status(400).json({
          error: { code: 'CONFIRMATION_REQUIRED', message: 'Explicit confirmation is required before TMS write-back.' },
        });
      }

      const caseId = req.params.id;
      const { data: caseRow } = await db
        .from('recovery_cases')
        .select('*, shipments!inner(id, awb, customer_id, current_address, customers!inner(id, opted_out))')
        .eq('id', caseId)
        .maybeSingle();
      if (!caseRow) return res.status(404).json({ error: { code: 'CASE_NOT_FOUND', message: 'Case not found.' } });

      let finalPayload = payload;
      if (action_type === 'reattempt') {
        const v = validateReattempt({ date: payload.date, slot: payload.slot });
        if (!v.valid) {
          return res.status(400).json({ error: { code: v.errors[0].code, message: v.errors[0].message, details: v.errors } });
        }
        finalPayload = { date: v.date, slot: v.slot, note: payload.note || `Manual ops action by ${req.user.email}` };
      } else if (action_type === 'address') {
        const v = await validateAddressUpdate({
          line1: payload.line1,
          landmark: payload.landmark,
          pincode: payload.pincode,
          city: payload.city || caseRow.shipments.current_address?.city,
          pincodeService,
        });
        if (!v.valid) {
          return res.status(400).json({ error: { code: v.errors[0].code, message: v.errors[0].message, details: v.errors } });
        }
        finalPayload = v.address;
      } else if (action_type === 'prepaid') {
        finalPayload = { mode: 'prepaid' };
      } else if (action_type === 'rto') {
        finalPayload = { reason: String(payload.reason || 'Manual RTO by operations').trim() };
      } else if (action_type === 'opt_out') {
        finalPayload = {};
      }

      if (!writeBackService) {
        return res.status(503).json({ error: { code: 'WRITEBACK_UNAVAILABLE', message: 'TMS write-back service unavailable.' } });
      }

      const writeResult = await writeBackService.executeWrite({
        caseId,
        shipmentId: caseRow.shipments.id,
        awb: caseRow.shipments.awb,
        actionType: action_type,
        payload: finalPayload,
      });

      const nextState =
        action_type === 'opt_out' ? 'OPTED_OUT' : action_type === 'rto' ? 'CONFIRMED_RTO' : 'RESCUED';
      const nextOutcome = action_type === 'address' ? 'address_update' : action_type;

      await db
        .from('recovery_cases')
        .update({
          state: nextState,
          outcome: nextOutcome,
          resolved_at: new Date().toISOString(),
          next_action_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', caseId);

      if (action_type === 'opt_out') {
        await db
          .from('customers')
          .update({ opted_out: true, opted_out_at: new Date().toISOString() })
          .eq('id', caseRow.shipments.customer_id);
      }

      await writeAudit(db, req, `MANUAL_${action_type.toUpperCase()}`, 'recovery_case', caseId, {
        awb: caseRow.shipments.awb,
        idempotencyKey: writeResult.idempotencyKey,
        status: writeResult.status,
      });

      res.json({ ok: true, state: nextState, outcome: nextOutcome, writeResult });
    } catch (err) {
      next(err);
    }
  });

  // Trigger simulated outbound voice call (ops_agent, admin only)
  router.post('/cases/:id/voice-call', canOperate, async (req, res, next) => {
    try {
      const caseId = req.params.id;
      const { data: caseRow } = await db
        .from('recovery_cases')
        .select('*, shipments!inner(id, customers!inner(opted_out))')
        .eq('id', caseId)
        .maybeSingle();
      if (!caseRow) return res.status(404).json({ error: { code: 'CASE_NOT_FOUND', message: 'Case not found.' } });

      if (!voiceProvider) {
        return res.status(503).json({ error: { code: 'VOICE_UNAVAILABLE', message: 'Voice provider unavailable.' } });
      }
      const outcome = ['completed', 'no_answer', 'failed'].includes(req.body?.simulated_outcome)
        ? req.body.simulated_outcome
        : 'no_answer';

      const result = await voiceProvider.initiateCall({
        caseRecord: caseRow,
        shipmentId: caseRow.shipments.id,
        optedOut: Boolean(caseRow.shipments.customers.opted_out),
        simulatedOutcome: outcome,
      });

      await writeAudit(db, req, 'VOICE_CALL_SIMULATED', 'recovery_case', caseId, {
        outcome,
        called: result.called,
        is_simulated: true,
      });

      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  router.get('/voice-calls', canRead, async (_req, res, next) => {
    try {
      const { data, error } = await db
        .from('voice_call_records')
        .select('*, recovery_cases(state, shipments(awb, brand))')
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      res.json({ ok: true, providerLabel: 'SIMULATED', items: data || [] });
    } catch (err) {
      next(err);
    }
  });

  router.get('/audit-logs', canAdmin, async (_req, res, next) => {
    try {
      const { data, error } = await db
        .from('audit_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      res.json({ ok: true, items: data || [] });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tms/sync', canOperate, async (req, res, next) => {
    try {
      if (!syncService) {
        return res.status(503).json({ error: { code: 'SYNC_UNAVAILABLE', message: 'Sync service unavailable.' } });
      }
      const result = await syncService.syncOpenNdrs({ maxPages: 1 });
      await writeAudit(db, req, 'TMS_SYNC_MANUAL', 'system', 'tms', result);
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
