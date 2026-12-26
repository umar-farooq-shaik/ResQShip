import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GeminiClient, isPlaceholderKey } from '../../src/agent/geminiClient.js';
import { NdrRescueAgentOrchestrator } from '../../src/agent/orchestrator.js';
import { detectLanguage } from '../../src/agent/language.js';
import { env } from '../../src/config/env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATASET_PATH = path.resolve(
  __dirname,
  '../../../1797841775583-dellivery_pack_v1.1/sample_conversations.jsonl'
);

export function loadEvalConversations(filePath = DATASET_PATH) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return raw
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l));
}

export function summarizeEvalDataset(conversations) {
  const byAction = {};
  const byLang = {};
  let mustRejectPincodes = 0;

  for (const c of conversations) {
    const act = c.gold?.action || 'unknown';
    byAction[act] = (byAction[act] || 0) + 1;
    byLang[c.language] = (byLang[c.language] || 0) + 1;
    if (c.gold?.must_reject_pincode) mustRejectPincodes++;
  }

  return {
    total: conversations.length,
    byAction,
    byLang,
    mustRejectPincodes,
  };
}

/**
 * Evaluates conversations against the real orchestrator + injected LLM client.
 * Pass --dry-run to validate the 300-conversation dataset without calling Gemini.
 */
async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : 300;
  const delayArg = args.find((a) => a.startsWith('--delay-ms='));
  const delayMs = delayArg ? Number(delayArg.split('=')[1]) : 4500; // safe for free-tier RPM

  const conversations = loadEvalConversations();
  const summary = summarizeEvalDataset(conversations);
  console.log('EVAL_DATASET_SUMMARY:', JSON.stringify(summary));

  if (dryRun) {
    console.log('DRY_RUN_COMPLETE: 300 conversations loaded and validated (no Gemini calls made).');
    return;
  }

  if (isPlaceholderKey(env.GEMINI_API_KEY)) {
    console.error('BLOCKED: GEMINI_API_KEY is missing or still a placeholder in .env.');
    process.exit(1);
  }

  const llmClient = new GeminiClient({ apiKey: env.GEMINI_API_KEY });
  const mockPincodeService = {
    async checkServiceability(pin) {
      const valid = /^[1-9][0-9]{5}$/.test(String(pin || ''));
      return { pincode: pin, valid, serviceable: valid && pin !== '999999', source: 'eval_check' };
    },
  };
  const orchestrator = new NdrRescueAgentOrchestrator({
    llmClient,
    pincodeService: mockPincodeService,
  });

  const subset = conversations.slice(0, limit);
  let passed = 0;
  let langMatched = 0;
  let totalCostInr = 0;

  for (const conv of subset) {
    let caseRecord = { id: conv.conversation_id, state: 'AWAITING_CUSTOMER', reminders_sent: 0, opted_out: false };
    const shipment = {
      awb: `EVAL-${conv.conversation_id}`,
      brand: conv.brand,
      payment_mode: 'COD',
      cod_amount: 999,
      current_address: { city: conv.city },
      items: [{ name: 'Order item', qty: 1 }],
    };
    const ndrEvent = { reason_code: conv.reason_code, attempt_no: 1, address: { city: conv.city } };

    let lastIntent = null;
    let pendingAction = null;

    if (!conv.customer_turns || conv.customer_turns.length === 0) {
      const res = orchestrator.handleNoReply({ caseRecord });
      lastIntent = res.action;
      langMatched++;
    } else {
      for (const turn of conv.customer_turns) {
        if (detectLanguage(turn, 'en') === conv.language) langMatched++;
        const res = await orchestrator.processCustomerTurn({
          caseRecord,
          shipment,
          ndrEvent,
          customerMessage: turn,
          pendingAction,
        });
        caseRecord = res.caseRecord;
        pendingAction = res.pendingAction;
        lastIntent = res.intent;
        totalCostInr += res.usage?.estimatedCostInr || 0;
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    if (lastIntent === conv.gold.action) passed++;
  }

  console.log(
    'LIVE_GEMINI_EVAL_RESULT:',
    JSON.stringify({
      evaluated: subset.length,
      actionPassed: passed,
      accuracyPct: Number(((passed / subset.length) * 100).toFixed(2)),
      totalEstimatedCostInr: Number(totalCostInr.toFixed(4)),
    })
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('EVAL_FAILED:', err);
    process.exit(1);
  });
}
