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

## 2. Component Responsibilities & Data Flow

1. **Operations Console (`frontend/src/`)**:
   - React 19 + Vite SPA authenticating via Supabase Auth (`frontend/src/lib/supabase.js`).
   - Attaches the user's Supabase JWT to all `/api/v1/*` requests (`frontend/src/lib/api.js`) across `Dashboard`, `Cases`, `ShipmentDetail`, `VoiceCalls`, and `AuditLogs`.
2. **NDR Ingestion (`TmsSyncService` & `POST /api/v1/webhooks/tms`)**:
   - `TmsSyncService` polls `GET /v1/ndr?status=open` via `TmsClient` and upserts `customers`, `shipments`, `delivery_attempts`, `ndr_events` (`ON CONFLICT (ndr_id) DO NOTHING`), `recovery_cases` (`NEW`, 30-min `sla_due_at`), and `shipment_timeline_events` (`NDR_CREATED`).
   - Preserves existing non-null `customers.preferred_language` across unrelated shipment syncs sharing a `phone_hash` unless explicitly overridden server-side (`authoritativeLanguage: true`).
3. **Customer Interaction & Agent Orchestration (`ConversationService` / `EvalRouter` → `NdrRescueAgentOrchestrator`)**:
   - **Pre-LLM Guardrails**: Evaluates `STOP` opt-out (`evaluateOptOut`) before calling Gemini; handles explicit affirmative confirmations (`isConfirmationMessage` with Unicode NFC normalization) and negative confirmations (`isNegativeConfirmationMessage`) deterministically when `caseRecord.state === 'AWAITING_CONFIRMATION'`.
   - **LLM + Deterministic Validation**: `PiiRedactor` strips phone numbers, names, and street addresses; `LanguageDetector` preserves conversation language across short numeric/date/slot replies; `getBrandConfig` injects brand tone/actions; Gemini returns structured JSON (`AGENT_RESPONSE_SCHEMA`).
   - **Post-LLM Rules**: `validateReattempt` (today to +3d IST, no Sundays, `morning|afternoon|evening`), `validateAddressUpdate` (house/flat + landmark + 6-digit pincode + TMS serviceability), and `filterNoPromise` (blocks unauthorized refund/discount promises) validate every proposed action before entering `AWAITING_CONFIRMATION`.
4. **TMS Write-Back & Timeline Persistence (`TmsWriteBackService`)**:
   - Executes only after explicit confirmation (or `STOP` opt-out). Verifies the write against `isWriteReflectedInShipment` (via POST response or `GET /v1/shipments/{awb}`), records `tms_write_logs`, and appends `TMS_WRITE_*` to `shipment_timeline_events`.
5. **Scheduled Follow-Up (`RecoveryScheduler`)**:
   - Runs every 30s against `recovery_cases.next_action_at`, atomically claiming `AWAITING_CUSTOMER` → `REMINDER_SENT` (max 1 reminder) and `REMINDER_SENT` → `VOICE_QUEUED` (rolling back to `REMINDER_SENT` if `voiceProvider.initiateCall` throws).
   - Skips `opted_out`, `human_takeover = true`, and terminal cases (`RESCUED`, `CONFIRMED_RTO`, `OPTED_OUT`).

---

## 3. Database Design & Entities (`supabase/migrations/001_init.sql`)
14 PostgreSQL tables with Row-Level Security (RLS) enabled on all 14:
- **Core Entities**:
  - `customers`: `id`, `phone_hash` (unique), `phone_encrypted`, `phone_masked`, `name`, `preferred_language`, `opted_out`
  - `shipments`: `id`, `awb` (unique), `customer_id → customers`, `brand`, `payment_mode`, `cod_amount`, `current_address`, `items`
  - `delivery_attempts`: `id`, `(shipment_id, attempt_no)` (unique), `courier_remark`, `attempted_at`
  - `ndr_events`: `id`, `ndr_id` (unique), `shipment_id → shipments`, `reason_code`, `attempt_no`, `attempted_at`
  - `recovery_cases`: `id`, `ndr_event_id` (unique 1:1), `shipment_id → shipments`, `state`, `outcome`, `reminders_sent <= 1`, `human_takeover`, `assigned_user_id`, `estimated_ai_cost_inr`, `sla_due_at`, `next_action_at`, `resolved_at`
- **Conversation, Audit & Integration Tables**:
  - `conversations` (`case_id → recovery_cases`, `channel`, `detected_language`, `status`)
  - `messages` (`conversation_id → conversations`, `sender_type`, `body`, `body_redacted`, `language`, `is_simulated`)
  - `agent_actions` (`case_id → recovery_cases`, `intent`, `tool_name`, `tool_input`, `tool_output`, `token_cost_inr`)
  - `tms_write_logs` (`idempotency_key` unique, `case_id`, `awb`, `endpoint`, `status`, `response_status`)
  - `voice_call_records` (`case_id → recovery_cases`, `provider`, `is_simulated`, `call_status`, `outcome`)
  - `pincode_serviceability` (`pincode` PK, 24h DB cache)
  - `shipment_timeline_events` (`shipment_id → shipments`, `case_id`, `event_type`, `actor`, `occurred_at`)
  - `user_accounts` (`id → auth.users`, `email`, `role`: `admin | ops_agent | viewer`)
  - `audit_logs` (`user_id`, `action`, `resource_type`, `resource_id`, `details`)

---

## 4. API Routes, Authentication & RBAC

| Route Group | Auth / Gate | Purpose |
|---|---|---|
| `GET /health` | Public | Liveness check (`{ ok: true, service: 'resqship-backend' }`). |
| `POST /api/v1/webhooks/tms` | `x-webhook-secret` / `Bearer` (`TMS_WEBHOOK_SECRET`) | Ingests & deduplicates `ndr.created` events by `ndr_id`. |
| `GET /api/v1/auth/me`, `/dashboard/summary`, `/cases`, `/shipments/:awb`, `/voice-calls` | Supabase JWT + `viewer \| ops_agent \| admin` | Read-only ops console endpoints (phones masked; `effective_language = detected_language \|\| preferred_language`). |
| `POST /api/v1/cases/:id/takeover`, `/messages`, `/manual-action`, `/voice-call`, `POST /api/v1/tms/sync` | Supabase JWT + `ops_agent \| admin` | Mutating ops actions, human takeover, confirmed manual TMS write-back, simulated voice call, manual sync. |
| `POST /api/v1/simulator/customer-reply`, `GET /api/v1/simulator/conversations/:caseId` | Supabase JWT (`POST`: `ops_agent \| admin`; `GET`: `viewer+`) | Simulated WhatsApp customer turn & conversation history. |
| `GET /api/v1/audit-logs` | Supabase JWT + `admin` only | Security & operations audit trail. |
| `POST /api/eval/conversations`, `POST /api/eval/conversations/:id/messages` | `ENABLE_EVAL_API=true` + IP rate limit (`60/min`) | Isolated automated evaluation API using caller-supplied `tms_api_key` in memory only. |

---

## 5. Retries, Idempotency, Failure Handling & Security
- **TMS Rate Limiter (`backend/src/tms/rateLimiter.js`)**: Global singleton capped at **28 req/min** with `HIGH > MEDIUM > LOW` priority lanes and global `429 Retry-After` pause.
- **Retries (`backend/src/tms/client.js`)**: Exponential backoff with jitter (up to 3 retries) on `5xx`, `429`, and `10s` `AbortController` timeouts.
- **Idempotency & Reconciliation (`backend/src/tms/writeBack.js`)**: Deterministic `Idempotency-Key` (`resq_<caseId>_<actionType>_<sha256_12>`) prevents duplicate TMS writes. On `5xx`/timeout, `getShipment` reconciles writes that succeeded upstream; on `200` responses missing expected fields, `getShipment` verifies state before returning success or throwing `WRITE_NOT_REFLECTED` (`502`).
- **Write-Failure Safety**: On any write failure, `NdrRescueAgentOrchestrator` keeps `caseRecord` in `AWAITING_CONFIRMATION` with `pendingAction` intact and returns a truthful localized error (`getWriteFailedReply`), never `RESCUED`.
- **RLS & PII**: 13 domain tables have RLS enabled with 0 `anon`/`authenticated` policies (default-deny); only `user_accounts` has `auth.uid() = id`. Backend secrets never enter the frontend bundle.

---

## 6. Deployment & Engineering Trade-Offs
- **Deployment (₹0 Budget)**: Vercel (`frontend/`), Render (`backend/`), Supabase Free tier.
- **Simulated Adapters**: `SimulatedMessagingProvider` (`whatsapp_sim`) and `SimulatedVoiceProvider` are DB-backed simulations behind clean interfaces so live Meta WhatsApp / PSTN adapters can replace them without changing core orchestration.
- **In-Memory Session Caches**: `eval.js` (`sessions`, capped at 1,000) and `ConversationService` (`pendingActions`, `processedClientMessages`) are stored in memory on the single backend instance; Render free-tier restarts clear in-memory maps while durable case/write/timeline state remains in Supabase and TMS.
