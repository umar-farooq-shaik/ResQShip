# ResQShip — System Architecture

## 1. High-Level Architecture Diagram

```mermaid
flowchart LR
    Ops["Ops Desk User (Browser)"] --> FE["Frontend: React + Vite (Vercel)"]
    Eval["Automated Evaluator"] -->|"POST /api/eval/*"| EvalAPI["Eval Router (ENABLE_EVAL_API=true)"]

    FE -->|"Supabase Auth (JWT)"| SupaAuth["Supabase Auth"]
    FE -->|"REST + Bearer JWT (/api/v1/*)"| AuthMW["JWT + RBAC Middleware"]

    AuthMW --> OpsAPI["Ops & Simulator APIs"]
    Sched["RecoveryScheduler (30s tick)"] --> Engine
    OpsAPI --> Orch["NdrRescueAgentOrchestrator"]
    EvalAPI --> Orch

    Orch --> Redactor["PII Redactor"]
    Orch --> Brand["Brand Config (G2)"]
    Orch --> Engine["Deterministic Rules & State Machine"]
    Orch --> Gemini["Google Gemini API"]

    Orch --> WriteBack["TmsWriteBackService"]
    Orch --> Pincodes["PincodeService"]
    WriteBack --> Limiter["Global TmsRateLimiter (28 RPM)"]
    Pincodes --> Limiter
    Sync["TmsSyncService"] --> Limiter
    Limiter --> TMS["Dellivery TMS Sandbox"]

    OpsAPI -->|"service_role"| DB["Supabase PostgreSQL (14 tables + RLS)"]
    Sched -->|"service_role"| DB
    Sync -->|"service_role"| DB
```

---

## 2. Frontend, Backend, Agent, Database & TMS Flow
1. **Authentication & Operations Console (`frontend/` → `backend/`)**:
   - Users sign in via Supabase Auth (`frontend/src/lib/supabase.js`). Every `/api/v1/*` request carries `Authorization: Bearer <jwt>`.
   - `backend/src/middleware/auth.js` verifies the JWT via `authClient.auth.getUser(token)` and loads the user's authoritative role (`admin`, `ops_agent`, `viewer`) from `public.user_accounts` before allowing `service_role` DB access.
2. **NDR Ingestion (`TmsSyncService` & `POST /api/v1/webhooks/tms`)**:
   - Polls `GET /v1/ndr?status=open` through `TmsClient` and upserts `customers`, `shipments`, `delivery_attempts`, `ndr_events` (`ON CONFLICT (ndr_id) DO NOTHING`), `recovery_cases` (`NEW`, 30-min `sla_due_at`), and `shipment_timeline_events` (`NDR_CREATED`).
   - Preserves existing non-null `customers.preferred_language` across unrelated shipment syncs sharing a `phone_hash`.
3. **Conversation & Agent Loop (`ConversationService` / `EvalRouter` → `NdrRescueAgentOrchestrator`)**:
   - Incoming customer text passes deterministic `STOP` opt-out detection first (bypassing Gemini).
   - If a validated `pendingAction` is in `AWAITING_CONFIRMATION` and the customer confirms (`isConfirmationMessage`), `TmsWriteBackService` executes the TMS write immediately.
   - Otherwise, `PiiRedactor` strips phone numbers/names/addresses, `LanguageDetector` resolves script/language (`en`, `hi`, `hinglish`, `ta`), and Gemini returns structured JSON (`AGENT_RESPONSE_SCHEMA`).
   - Deterministic Phase 3 validators (`validateReattempt`, `validateAddressUpdate`, `filterNoPromise`) verify dates (today to +3d IST, no Sundays), slots, address completeness + TMS pincode serviceability, and block unauthorized refund/discount promises.
4. **Scheduled Follow-Up (`RecoveryScheduler`)**:
   - Runs every 30s against `recovery_cases.next_action_at`, atomically claiming `AWAITING_CUSTOMER` → `REMINDER_SENT` (max 1 reminder) and `REMINDER_SENT` → `VOICE_QUEUED` (with rollback to `REMINDER_SENT` if `initiateCall` throws).
   - Skips `opted_out`, `human_takeover`, and terminal cases (`RESCUED`, `CONFIRMED_RTO`, `OPTED_OUT`).

---

## 3. Data Model & Relationships (`supabase/migrations/001_init.sql`)
14 PostgreSQL tables with Row-Level Security (RLS) enabled on all 14:
- **Core Entities**:
  - `customers` (`phone_hash` unique, `phone_encrypted`, `phone_masked`, `preferred_language`, `opted_out`)
  - `shipments` (`awb` unique, `customer_id → customers`, `brand`, `payment_mode`, `cod_amount`, `current_address`, `items`)
  - `delivery_attempts` (`(shipment_id, attempt_no)` unique)
  - `ndr_events` (`ndr_id` unique, `shipment_id → shipments`, `reason_code`)
  - `recovery_cases` (`ndr_event_id` unique 1:1, `shipment_id → shipments`, `state`, `outcome`, `reminders_sent <= 1`, `human_takeover`, `estimated_ai_cost_inr`, `sla_due_at`, `next_action_at`, `resolved_at`)
- **Conversation, Audit & Integration Tables**:
  - `conversations` (`case_id → recovery_cases`, `channel`, `detected_language`, `status`)
  - `messages` (`conversation_id → conversations`, `sender_type`, `body`, `body_redacted`, `language`, `is_simulated`)
  - `agent_actions` (`case_id → recovery_cases`, `intent`, `tool_name`, `tool_input`, `tool_output`, `token_cost_inr`)
  - `tms_write_logs` (`idempotency_key` unique, `case_id`, `endpoint`, `status`)
  - `voice_call_records` (`case_id → recovery_cases`, `provider`, `is_simulated`, `call_status`, `outcome`)
  - `pincode_serviceability` (`pincode` PK, 24h cache)
  - `shipment_timeline_events` (`shipment_id → shipments`, `case_id`, `event_type`, `actor`, `occurred_at`)
  - `user_accounts` (`id → auth.users`, `role`: `admin | ops_agent | viewer`)
  - `audit_logs` (`user_id`, `action`, `resource_type`, `resource_id`, `details`)

---

## 4. Agent Orchestration & Brand Configuration
- **`backend/src/agent/orchestrator.js`**: Enforces deterministic pre/post-checks around Gemini structured output so the LLM never directly writes to TMS or commits unconfirmed actions.
- **`backend/src/agent/brandConfig.js` (G2)**: Maps D2C brands (e.g., `Wakefit`, `boAt`, `Bewakoof`, `The Souled Store`, `Bombay Shaving Co`, with a safe default) to brand tone, allowed actions, and supported languages injected into the system instruction.

---

## 5. TMS Reliability: Rate Limiting, Retries, Idempotency & Reconciliation
- **Global Rate Limiter (`backend/src/tms/rateLimiter.js`)**: Singleton `TmsRateLimiter` capped at **28 req/min** (safety margin under TMS's 30 req/min limit) with `HIGH > MEDIUM > LOW` priority lanes and global `429` pause (`Retry-After` seconds or HTTP-date).
- **Retries (`backend/src/tms/client.js`)**: Exponential backoff with jitter (up to 3 retries) on `5xx`, `429`, and network/timeout errors (`10s` `AbortController` timeout). Strict `next_page` pagination never silently skips failed pages.
- **Idempotency & Lost-Write Reconciliation (`backend/src/tms/writeBack.js`)**:
  - Deterministic `Idempotency-Key` (`resq_<caseId>_<actionType>_<sha256_12>`) persisted in `tms_write_logs` and sent in `Idempotency-Key` headers.
  - On `5xx`/timeout during a write, calls `GET /v1/shipments/{awb}` (`isWriteReflectedInShipment`) to reconcile writes that succeeded upstream before the response was lost.

---

## 6. Automated Evaluation API Design & Gating (`backend/src/routes/eval.js`)
- Mounted at `/api/eval` **only** when `ENABLE_EVAL_API=true` (returns `404` otherwise), and protected by `express-rate-limit` (`60 req/min` per IP).
- Isolated from `/api/v1/*` and Supabase user sessions: uses the caller-supplied `tms_api_key` strictly in memory to instantiate per-conversation `TmsClient`, `PincodeService`, and `TmsWriteBackService` instances (`db: null`).
- `POST /api/eval/conversations/:id/messages` awaits `orchestrator.processCustomerTurn(...)` (including any TMS write-back) before returning `{ messages: [{ text }] }`, and supports `Idempotency-Key` caching per session (capped at 1,000 active sessions).

---

## 7. Security, PII Handling, Deployment & Trade-Offs
- **RLS & Secrets**: 13 domain tables have RLS enabled with 0 `anon`/`authenticated` policies (default-deny); only `user_accounts` has a self-read policy (`auth.uid() = id`). `SUPABASE_SERVICE_ROLE_KEY`, `TMS_API_KEY`, `GEMINI_API_KEY`, and `PII_ENCRYPTION_KEY` never enter the frontend bundle.
- **PII Protection**: Phones are AES-256-GCM encrypted (`phone_encrypted`), SHA-256 hashed (`phone_hash`), and masked (`+91******1234`) for UI display. `PiiRedactor` strips phones, names, and addresses from LLM prompts/logs.
- **Deployment (₹0 Budget)**:
  - **Frontend**: Vercel (`frontend/`, Vite static build).
  - **Backend**: Render (`backend/`, Express + 30s `RecoveryScheduler`).
  - **Database & Auth**: Supabase Free tier.
- **Trade-Offs**:
  - WhatsApp (`whatsapp_sim`) and Outbound Voice (`SimulatedVoiceProvider`) are DB-backed simulations behind clean provider interfaces so live Meta/PSTN adapters can be swapped in without changing orchestrator or scheduler logic.
  - Eval sessions and simulator `pendingActions` / `processedClientMessages` maps live in memory on the single backend instance; Render free-tier restarts clear in-memory caches while durable state remains in Supabase and TMS.
