# ResQShip

> **Every failed delivery deserves another chance.**
> AI-powered Non-Delivery Report (NDR) rescue and delivery recovery platform built for the **Dellivery FDE Round 2 Challenge**.

## Live Application
- **Operations Console (Frontend — Vercel)**: https://resqship.vercel.app/
- **Backend API (Render)**: https://resqship.onrender.com (`GET /health`)
- **Architecture**: [ARCHITECTURE.md](ARCHITECTURE.md)
- **Discovery Summary**: [discovery.md](discovery.md)

## Login Credentials
- **Email**: `umarfarooqshaik665@gmail.com`
- **Password**: `&Y"vCa';JzY9u"4`

### Evaluator Login Instructions
1. Open https://resqship.vercel.app/ (or `http://localhost:5173/` when running locally).
2. Enter the **Email** and **Password** above on the **ResQShip Ops Console** sign-in screen and click **Sign in** (authenticates via Supabase Auth and resolves the `admin` role from `public.user_accounts`).
3. Navigate across **Dashboard** (live KPIs & distributions), **NDR Cases** (filters, masked phones, `Effective Lang`, `Synthetic test` badges), **Shipment Detail** (chronological timeline, simulated WhatsApp chat, manual recovery confirmation gate, human takeover), **Voice Calls** (`SIMULATED`), and **Audit Logs** (`admin`-only).

---

## 1. Overview & Problem Solved
Dellivery handles last-mile COD deliveries across D2C brands, where ~18% of first attempts fail (NDR). Manual spreadsheet calling by a 40-person ops desk reaches only ~35% of customers, often after couriers have initiated Return-to-Origin (RTO, costing ₹150–₹200 per shipment).

ResQShip automates post-NDR customer outreach within a **30-minute SLA**, converses in **English (`en`), Hindi Devanagari (`hi`), Hinglish (`hinglish`), and Tamil (`ta`)**, enforces deterministic logistics rules before any TMS write-back, and equips the operations desk with a live console for human takeover, audit trails, and RTO savings/AI cost tracking.

---

## 2. Technology Stack
- **Frontend**: React 19, Vite 6, Tailwind CSS v4, React Router v7, TanStack Query v5, Recharts, Lucide React
- **Backend**: Node.js, Express 4, Zod, `express-rate-limit`, Helmet, CORS
- **Database & Auth**: Supabase (PostgreSQL with Row-Level Security + Supabase Auth JWT)
- **AI / LLM**: Google Gemini (`@google/genai`, `gemini-3.5-flash-lite`) with structured JSON output
- **Testing**: Vitest, Supertest
- **Deployment (₹0 Budget)**: Vercel (frontend), Render (backend), Supabase Free tier (database & auth)

---

## 3. Feature Status (Real vs. Simulated)

| Area | Status | Details |
|---|---|---|
| **Dellivery TMS Integration** | **LIVE (TMS Sandbox)** | Paginated `GET /v1/ndr`, `GET /v1/shipments/{awb}`, `GET /v1/pincodes/{pincode}`, and verified idempotent write-backs (`reattempt`, `address`, `payment-mode`, `rto`, `opt-out`) via a 28 RPM rate limiter + lost-write reconciliation. |
| **Multilingual AI Agent** | **LIVE (Gemini)** | Structured JSON NLU & native-script replies (`en`, `hi`, `hinglish`, `ta`) with dynamic `preferred_language: null` detection, per-brand tone/actions (`brandConfig.js`), PII redaction, and deterministic `STOP` / no-promise / Sunday / pincode guards. |
| **Operations Console & Auth** | **LIVE (Supabase + React)** | Supabase Auth + backend JWT/RBAC (`admin`, `ops_agent`, `viewer`), Dashboard KPIs (`totalCases`, `contacted`, `resolved`, `rescued`, `recoveryRatePct`, `rtoPreventionRatePct`, `medianTimeToResolveMin`, `costPerRescueInr`), NDR Cases, Shipment Timeline, Audit Logs, Human Takeover. |
| **WhatsApp Messaging** | **SIMULATED** | `SimulatedMessagingProvider` (`channel: whatsapp_sim`) backed by Supabase PostgreSQL and an interactive simulator UI; clearly badged `SIMULATED` (not live Meta WhatsApp Business API). |
| **Outbound Voice Calls (B1)** | **SIMULATED** | `SimulatedVoiceProvider` adapter for non-responders after the 1-reminder cap; clearly badged `SIMULATED` (not live PSTN telephony). |
| **Automated Evaluation API** | **IMPLEMENTED (Flag-gated)** | `POST /api/eval/conversations` and `POST /api/eval/conversations/:id/messages` mounted when `ENABLE_EVAL_API=true`. |

---

## 4. Engineering Decisions & Rationale
- **React + Vite Frontend & Node.js + Express Backend**: Separates a fast, static SPA bundle (zero-cost Vercel hosting) from a stateful API/scheduler service (Render) that safely holds `SUPABASE_SERVICE_ROLE_KEY`, `TMS_API_KEY`, and `GEMINI_API_KEY` server-side.
- **Supabase PostgreSQL, Auth & RLS**: Provides relational integrity across 14 tables (`ndr_events`, `recovery_cases`, `tms_write_logs`, etc.) plus managed JWT authentication. RLS is enabled on all 14 tables with default-deny on 13 domain tables so only the authenticated Express backend accesses them via `service_role`.
- **Gemini Integration & Custom Tool-Calling Orchestration**: Uses Gemini structured JSON (`AGENT_RESPONSE_SCHEMA`) strictly for NLU, parameter extraction, and multilingual phrasing, while deterministic code in `NdrRescueAgentOrchestrator` and `rules.js` owns all state transitions, date/pincode validation, and TMS writes.
- **TMS API Client (Rate Limiting, Retries, Exponential Backoff, Pagination)**: A global singleton `TmsRateLimiter` caps throughput at **28 req/min** (under the 30 req/min TMS limit) with `HIGH > MEDIUM > LOW` priority lanes, `429 Retry-After` global pauses, `5xx`/timeout exponential backoff with jitter, and strict `next_page` pagination.
- **Idempotent Write-Backs & Lost-Successful-Write Reconciliation**: Every write sends a deterministic `Idempotency-Key` (`resq_<caseId>_<actionType>_<hash>`) stored in `tms_write_logs`. On `5xx`/timeout—or when a `200` POST body omits updated fields—`TmsWriteBackService` verifies `GET /v1/shipments/{awb}` before marking success or reconciling.
- **State-Machine Recovery & Customer Confirmation Gate**: `stateMachine.js` enforces valid transitions (`NEW` → `AWAITING_CUSTOMER` → `AWAITING_CONFIRMATION` → `WRITEBACK_PENDING` → `RESCUED` / `CONFIRMED_RTO`). No TMS write executes until deterministic `isConfirmationMessage` matches an explicit affirmative reply (with Unicode NFC normalization and negative-confirmation reset).
- **Multilingual Handling & PII Masking**: Supports `en`, `hi` (Devanagari), `hinglish`, and `ta` (Tamil script), preserving conversation language across short numeric/date/slot replies. `PiiRedactor` strips customer phones, names, and street addresses before LLM calls and log storage; phones are AES-256-GCM encrypted, SHA-256 hashed, and masked (`+91******1234`) in the UI.
- **Background Recovery Scheduler**: `RecoveryScheduler` polls `recovery_cases.next_action_at` every 30s with atomic conditional claims (`REMINDER_SENT` max 1 reminder; `VOICE_QUEUED` with rollback if `initiateCall` throws) so missed ticks recover cleanly after server restarts.
- **Human Takeover & RBAC**: All `/api/v1/*` routes verify Supabase JWTs and enforce `viewer` / `ops_agent` / `admin` roles. `human_takeover` pauses automated reminders and escalates cases to the ops desk.
- **Evaluation Harness & Testing Strategy**: Combines Vitest + Supertest unit/integration suites (mocked Gemini/TMS/DB doubles) with a 300-conversation gold dataset harness (`runEval.js`) and an isolated, flag-gated `/api/eval/*` API using caller-supplied `tms_api_key` in memory.
- **Deployment Architecture & Key Trade-Offs**: ₹0-budget deployment on Vercel + Render + Supabase Free tier. WhatsApp and voice are DB-backed simulations behind swappable provider interfaces; Render free-tier restarts clear in-memory eval/simulator caches while durable state stays in Supabase and TMS.

---

## 5. Setup Instructions

### Prerequisites
- Node.js 20+
- Supabase project initialized with [supabase/migrations/001_init.sql](supabase/migrations/001_init.sql)
- Dellivery TMS Sandbox API key and Google Gemini API key

### Environment Variables (`.env.example`)
Copy [`.env.example`](.env.example) to `.env` in the repository root (never commit `.env`):
- **Backend-only**: `PORT`, `NODE_ENV`, `FRONTEND_ORIGIN`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `TMS_BASE_URL`, `TMS_API_KEY`, `TMS_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `ENABLE_EVAL_API`, `PII_ENCRYPTION_KEY`
- **Frontend public (loaded via Vite `envDir: '..'`)**: `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`

### Local Development
```powershell
# Install dependencies
cd backend; npm install
cd ../frontend; npm install

# Start backend (port 4000) and frontend (port 5173)
cd ../backend; npm start
cd ../frontend; npm run dev
```

---

## 6. Automated Evaluation Endpoints
Enabled when `ENABLE_EVAL_API=true` on the backend (rate-limited at `60 req/min` per IP):

### `POST /api/eval/conversations`
```json
// Request
{ "awb": "DLV123456", "tms_api_key": "<your-tms-api-key>" }

// Response (200 OK)
{
  "conversation_id": "550e8400-e29b-41d4-a716-446655440000",
  "messages": [{ "text": "Hi! We couldn't complete delivery of your Wakefit order (DLV123456, ₹799 COD)..." }]
}
```

### `POST /api/eval/conversations/{id}/messages`
```json
// Request
{ "text": "Yes, correct" }

// Response (200 OK — returned only after verified TMS write-back completes)
{ "messages": [{ "text": "Thank you! Your request has been confirmed and updated." }] }
```

---

## 7. Test Commands & Verified Results
```powershell
cd backend; npm test                          # Full backend unit & integration suite
cd backend; node tests/eval/runEval.js --dry-run  # 300-conversation dataset validation
cd frontend; npm run build                    # Frontend production build
```

- **Backend Suite (`vitest run`)**: **84 / 84 passed** across **8 test files** (`evalApi.test.js`: 15, `engine.test.js`: 19, `agent.test.js`: 14, `tms.test.js`: 11, `phase5.test.js`: 8, `scheduler.test.js`: 7, `phase6.test.js`: 6, `webhook.test.js`: 4).
- **300-Conversation Dataset Dry-Run**: **300 / 300** gold conversations validated across 9 actions and 4 languages (`en`: 94, `hinglish`: 88, `hi`: 69, `ta`: 49; `mustRejectPincodes`: 11). *(Dry-run validates dataset structure without 300 live Gemini calls.)*
- **Frontend Production Build (`vite build`)**: **Passed** (`2127 modules transformed`).

---

## 8. AI Tools & Usage Disclosure
- **Runtime AI**: Google Gemini (`gemini-3.5-flash-lite` via `@google/genai`) handles structured intent classification, parameter extraction, and multilingual phrasing. All business rules, PII redaction, confirmation gates, and TMS writes execute deterministically outside the LLM.
- **Development Assistance**: AI coding assistants were used for scaffolding, test authoring, and debugging; all code and tests were verified directly.
