import { createApp } from './app.js';
import { env } from './config/env.js';
import { getSupabaseAdmin } from './db/supabase.js';
import { TmsClient } from './tms/client.js';
import { globalTmsRateLimiter } from './tms/rateLimiter.js';
import { TmsSyncService } from './tms/sync.js';
import { TmsWriteBackService } from './tms/writeBack.js';
import { PincodeService } from './tms/pincodes.js';
import { GeminiClient } from './agent/geminiClient.js';
import { NdrRescueAgentOrchestrator } from './agent/orchestrator.js';
import { SimulatedMessagingProvider } from './messaging/provider.js';
import { ConversationService } from './messaging/conversationService.js';
import { SimulatedVoiceProvider } from './voice/provider.js';
import { RecoveryScheduler } from './workflows/scheduler.js';

const db = getSupabaseAdmin();
const tmsClient = new TmsClient({ apiKey: env.TMS_API_KEY, rateLimiter: globalTmsRateLimiter });
const syncService = db ? new TmsSyncService({ tmsClient, db }) : null;
const writeBackService = new TmsWriteBackService({ tmsClient, db });
const pincodeService = new PincodeService({ tmsClient, db });
const llmClient = new GeminiClient({ apiKey: env.GEMINI_API_KEY });
const orchestrator = new NdrRescueAgentOrchestrator({
  llmClient,
  pincodeService,
  writeBackService,
});
const messagingProvider = new SimulatedMessagingProvider({ db });
const conversationService = db
  ? new ConversationService({ db, orchestrator, messagingProvider })
  : null;
const voiceProvider = new SimulatedVoiceProvider({ db });

const app = createApp({
  db,
  authClient: db,
  syncService,
  conversationService,
  writeBackService,
  pincodeService,
  messagingProvider,
  voiceProvider,
  rateLimiter: globalTmsRateLimiter,
});

if (db && env.NODE_ENV !== 'test') {
  const scheduler = new RecoveryScheduler({
    db,
    orchestrator,
    messagingProvider,
    voiceProvider,
  });
  scheduler.start(30_000);
}

app.listen(env.PORT, () => {
  console.log(`ResQShip backend listening on port ${env.PORT}`);
});
