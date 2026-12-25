# ResQShip — Project Handoff Document

**Generated**: 2026-12-26 00:10 IST
**Challenge Deadline**: Sunday, 27 December 2026, 11:59 PM IST
**Current Phase**: Phase 2 Complete (`P2.1`–`P2.3` verified). **Phase 3 has NOT been started.**
**TMS Sandbox Tenant**: `t340d1c79` (key stored in root `.env` as `TMS_API_KEY` — **do not provision another tenant**).

---

## 1. Project Overview
- **Product**: **ResQShip** (*"Every failed delivery deserves another chance."*) — AI-powered Non-Delivery Report (NDR) rescue and delivery recovery platform for **Dellivery** (Dellivery FDE Round 2 Challenge, solo developer, ₹0 budget).
- **Target Users**: Dellivery's Gurugram NDR operations desk (40-person ops team led by Fatima, Ops Head Ritu Malhotra, TMS Eng Karan).
- **Core Workflow**: Ingest NDRs (`GET /v1/ndr` + webhook) → classify failure (`5` reason codes) → reach customer on chat within **30 min SLA** in their language → collect missing info & confirm → validate deterministically → write back idempotently to Dellivery TMS → update shipment timeline → escalate non-responders (1 reminder → outbound voice adapter → human takeover).
- **Mandatory Requirements (M1–M6)**:
  - **M1**: 2-page `discovery.md` grounded in Pilot Pack v1.1 & TMS Sandbox.
  - **M2**: Reliable TMS integration (≤30 req/min, pagination, 5xx/429 retries, `Idempotency-Key`, lost-write reconciliation).
  - **M3**: Reason-specific multilingual AI agent (`en`, `hi`, `hinglish`, `ta`) with structured outcomes, confirmation gates, 1-reminder cap, refusal/abuse/off-topic/no-promise/`STOP` handling.
  - **M4**: Idempotent TMS write-back + chronological per-shipment timeline.
  - **M5**: Live Operations Console (filtered cases, conversations, agent activity, human takeover, real metrics & <₹10/rescue cost).
  - **M6**: Privacy & safety (PII masking, zero customer phones/addresses in AI logs, `STOP` opt-out, RBAC, audit logs).
- **Bonus Requirements (Treated as Mandatory — B1–B3)**:
  - **B1**: Outbound voice calls for non-responders (replaceable `VoiceProvider` adapter; simulated demo clearly badged vs live PSTN).
  - **B2**: Pincode serviceability checking (`^[1-9][0-9]{5}$` + `GET /v1/pincodes/{pincode}` before address write).
  - **B3**: Native-script Hindi (Devanagari) and Tamil (Tamil script) responses + `preferred_language: null` dynamic detection (613/2,000 NDRs).

---

## 2. Completed Work

### Phase 1 — Discovery & Architecture (Complete)
- Inspected all 5 Pilot Pack v1.1 files (`client_brief.md`, `kickoff_transcript.md`, `README.md`, `ndr_events.jsonl` [2,000 COD events], `sample_conversations.jsonl` [300 gold conversations across 9 actions]).
- Inspected live TMS Sandbox docs (`https://d2fx6o52qv8n2b.cloudfront.net/`) and verified actual response schemas.
- Created `CHALLENGE.md`, `discovery.md` (≤2 pages), `PROGRESS.md`, `README.md`, and 16 `docs/*.md` architecture & planning specifications.

### Phase 2 — Foundation, TMS Reliability & Sandbox Sync (Complete)
- **P2.1 Foundation**: `.gitignore`, `.env.example`, `supabase/migrations/001_init.sql` (14 tables, constraints, indexes, RLS), `backend/` Express scaffold, `frontend/` Vite + React + Tailwind scaffold.
- **P2.2 TMS Reliability**:
  - `backend/src/tms/rateLimiter.js`: Global singleton `TmsRateLimiter` (28 req/min cap, `HIGH`/`MEDIUM`/`LOW` priority lanes, global `429` pause).
  - `backend/src/tms/client.js`: `TmsClient` with `5xx` exponential backoff, `429 Retry-After` parsing, strict `next_page` pagination (throws on failed pages; never silently skips).
  - `backend/src/tms/writeBack.js`: `TmsWriteBackService` with deterministic `Idempotency-Key` + `GET /v1/shipments/{awb}` lost-successful-write reconciliation.
  - `backend/src/tms/pincodes.js`: `PincodeService` (format check + TMS lookup + 24h DB cache).
  - `backend/src/tms/sync.js`: `TmsSyncService` (batch-10 per page upserts; `ON CONFLICT (ndr_id) DO NOTHING`; throws on any failure).
- **P2.3 Sandbox Sync**: Reused tenant `t340d1c79` and synced all 2,000 NDR events into Supabase.

### Supabase Schema (`supabase/migrations/001_init.sql`)
- **14 Tables**: `user_accounts`, `customers`, `shipments`, `delivery_attempts`, `ndr_events`, `recovery_cases`, `conversations`, `messages`, `agent_actions`, `tms_write_logs`, `voice_call_records`, `pincode_serviceability`, `shipment_timeline_events`, `audit_logs`.
- **RLS Configuration**: Enabled on all 14 tables. **13 domain tables have 0 policies** (intentional default-deny for `anon` and `authenticated` PostgREST clients; backend uses `SUPABASE_SERVICE_ROLE_KEY` server-side only). `user_accounts` has 1 policy: `FOR SELECT TO authenticated USING (auth.uid() = id)` (prevents self-role escalation).

---

## 3. Verified Results

### Independently Verified in Current Handoff Inspection
- **Live Supabase Row Counts** (queried directly via `getSupabaseAdmin()`):
  - `customers`: **2,000**
  - `shipments`: **2,000**
  - `delivery_attempts`: **2,000**
  - `ndr_events`: **2,000** (matches TMS `total: 2000`)
  - `recovery_cases`: **2,000**
  - `shipment_timeline_events`: **2,000**
- **FK Integrity**: `ORPHAN_CASES = 0` (`recovery_cases` with null `ndr_event_id` or `shipment_id`).
- **Backend Tests (`cd backend; npm test`)**: Exit `0` — `Test Files 1 passed (1)`, `Tests 10 passed (10)` in `backend/tests/tms.test.js` (`6.74s`).
- **Frontend Build (`cd frontend; npm run build`)**: Exit `0` — `vite build` transformed 29 modules into `dist/` (`8.33s`).
- **Git Status**: `fatal: not a git repository` (Git is **not initialized yet** in `c:\Users\hp\Documents\ResQShip`).

### Previously Reported in This Session (Not Re-Executed During Handoff Check)
- **Pass 1 & Pass 2 Sync Execution (`task-264`)**:
  - Pass 1: `pagesProcessed: 40`, `inserted: 2000`, `deduplicated: 0`, 0 failed/skipped.
  - Pass 2 (Idempotency): `pagesProcessed: 40`, `inserted: 0`, `deduplicated: 2000`, all 6 table counts remained `2000`.
- **Earlier FK Join Sample**: `recovery_cases → ndr_events → shipments → customers` join verified (`NDR340D00001` / `DLV340D100000` / `+91******1521`).

---

## 4. Current Implementation Status
- **Works Now**: TMS rate limiter, retry/backoff, pagination, pincode check, write-back reconciliation logic (unit-tested with mocks), live TMS sandbox auth (`t340d1c79`), Supabase schema + RLS, and 2,000-record DB sync.
- **Scaffolded Only (Not Implemented)**: `backend/src/app.js` (only `/health` route exists; no `/api/v1/*` routes, no JWT/RBAC middleware), `frontend/src/App.jsx` (placeholder card only; none of the 13 console screens exist).
- **Not Started**: Phase 3 (NDR Business Engine), Phase 4 (Gemini AI Agent, PII Redactor, Language Detector, 300-conv Eval Harness), Phase 5 (Messaging/Simulator APIs), Phase 6 (Ops Console UI + Auth), Phase 7 (Scheduler + Voice Adapter), Phase 8 (Analytics + Cost Tracking), Phase 9 (E2E Playwright), Phase 10 (Deploy).
- **Simulated by Design (₹0 Budget)**: WhatsApp delivery (`whatsapp_sim`) and Outbound Voice (`SimulatedVoiceProvider`) will use database-backed adapters clearly badged `SIMULATED` in UI.
- **Current Blocker for Phase 4**: `GEMINI_API_KEY` in `.env` is still a placeholder (`len=19`).
- **Git**: Not initialized (`git init` + initial commit needed before Phase 10 public GitHub push).

---

## 5. Remaining Implementation Plan
Follow [`docs/IMPLEMENTATION_PLAN.md`](file:///c:/Users/hp/Documents/ResQShip/docs/IMPLEMENTATION_PLAN.md) & [`docs/API_SPECIFICATION.md`](file:///c:/Users/hp/Documents/ResQShip/docs/API_SPECIFICATION.md):
1. **Phase 3 — NDR Business Rules Engine**: Deterministic IST date validator (0–3 days, non-Sunday, `morning|afternoon|evening`), address completeness (`line1`, `landmark`, 6-digit + TMS pincode), 1-reminder cap, `STOP` opt-out enforcement, no-promise regex filter, and case state machine.
2. **Phase 4 — AI Rescue Agent & Safety**: `PiiRedactor` (never send stored phone/address/name to Gemini; mask phones/addresses in `messages.body_redacted` & `agent_actions`), `LanguageDetector` (`en`, `hi` Devanagari, `hinglish`, `ta` Tamil + `null` fallback), Gemini structured JSON + tool loop for all **9 gold actions** (`reattempt`, `address_update`, `prepaid`, `rto`, `no_reply`, `close_politely`, `redirect`, `no_promise`, `opt_out`), plus eval harness on all 300 `sample_conversations.jsonl`.
3. **Phase 5 — Messaging, Write-Back & Voice/Pincode Wiring**: `MessagingProvider` + `/api/v1/simulator/customer-reply`, live TMS write-back integration (`TmsWriteBackService`), DB-backed 30s scheduler (30m SLA, 1 reminder, `SimulatedVoiceProvider` B1), and `/api/v1/webhooks/tms`.
4. **Phase 6 — Ops Console, Auth, JWT & RBAC**: Supabase JWT verification middleware + `user_accounts.role` RBAC (`admin`, `ops_agent`, `viewer`) on all `/api/v1/*` routes, plus the 13 React + Vite + Tailwind + shadcn/ui screens (Login, Dashboard, Shipments, Cases, Shipment Timeline, Conversations Simulator, Agent Activity, Human Takeover, Voice Calls, Workflows, Analytics, Audit Logs, Settings).
5. **Testing, Deployment & Walkthrough**: Vitest + Supertest API tests, Playwright E2E, 300-conv eval report, Vercel (frontend) + Render/Railway (backend) deploy, and 20-min AI walkthrough prep.

---

## 6. Technical Setup

### Folder Structure
```text
ResQShip/
├── .env / .env.example / .gitignore
├── CHALLENGE.md / discovery.md / PROGRESS.md / README.md / HANDOFF.md
├── 1797841775583-dellivery_pack_v1.1/   # Original brief, transcript, 2k NDRs, 300 convs
├── docs/                                # 16 Phase 1 architecture & spec docs
├── supabase/migrations/001_init.sql     # 14 tables + RLS
├── backend/
│   ├── package.json
│   ├── src/
│   │   ├── app.js, server.js
│   │   ├── config/env.js
│   │   ├── db/supabase.js
│   │   ├── tms/{client,pincodes,provisionAndSync,rateLimiter,sync,writeBack}.js
│   │   └── utils/crypto.js
│   └── tests/tms.test.js
└── frontend/
    ├── package.json, vite.config.js, index.html
    └── src/{App.jsx,index.css,main.jsx}
```

### Commands
- **Install**: `cd backend; npm install` and `cd frontend; npm install`
- **Backend Dev / Test**: `cd backend; npm run dev` | `cd backend; npm test`
- **Frontend Dev / Build**: `cd frontend; npm run dev` | `cd frontend; npm run build`

### Required `.env` Variable Names (Values Never Printed)
`PORT`, `NODE_ENV`, `FRONTEND_ORIGIN`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `TMS_BASE_URL`, `TMS_API_KEY`, `TMS_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `PII_ENCRYPTION_KEY`, `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`

### Known Issues & Notes
- `GEMINI_API_KEY` and `PII_ENCRYPTION_KEY` in `.env` are still placeholders.
- TMS Sandbox enforces **30 req/min** and returns random `5xx`; always route calls through `TmsClient` + `globalTmsRateLimiter`.
- Render free tier sleeps after 15 min inactivity; DB-backed `next_action_at` scheduler recovers missed ticks on wake.

---

## 7. Critical Warnings
1. **Do NOT provision another TMS tenant** — reuse `t340d1c79` already saved in `.env`.
2. **Never commit `.env` or print secrets** — `SUPABASE_SERVICE_ROLE_KEY`, `TMS_API_KEY`, and `GEMINI_API_KEY` are backend-only.
3. **Preserve Supabase RLS default-deny** — do not add blanket `USING (true)` policies to the 13 domain tables.
4. **Mandatory Security Gate**: Implement Supabase JWT verification and RBAC (`admin` / `ops_agent` / `viewer`) before exposing any `/api/v1/*` business route.
5. **Honest Simulation Labelling**: `SimulatedVoiceProvider` (B1) and `whatsapp_sim` must always be clearly badged `SIMULATED` in DB/UI and never represented as live PSTN/WhatsApp delivery.

---

## 8. Prioritized Next Actions (Deadline: 27 Dec 2026, 11:59 PM IST)
1. **Initialize Git** (`git init` + initial commit with `.gitignore` protecting `.env`) and set real `GEMINI_API_KEY` + 64-hex `PII_ENCRYPTION_KEY` in `.env`.
2. **Build Phase 3 (`backend/src/engine/`)**: Deterministic rules + unit tests (IST 0–3d non-Sunday, address completeness, 1-reminder cap, `STOP`, no-promise).
3. **Build Phase 4 (`backend/src/agent/`)**: `PiiRedactor`, `LanguageDetector`, Gemini structured JSON + 9-action tool loop, and run the **300-conversation eval harness** (**highest-risk requirement** for accuracy & Hindi/Tamil native scripts).
4. **Build Phase 5 & 6 Backend APIs**: JWT + RBAC middleware first, then `/api/v1/*` routes (cases, messages, simulator, takeover, manual TMS write-back, voice call adapter, analytics, audit logs) + 30s scheduler.
5. **Build Phase 6–8 Frontend**: Login + core Ops Console screens (Dashboard, Cases, Shipment Timeline, WhatsApp Simulator Conversations, Human Takeover, Voice Calls, Analytics, Audit Logs).
6. **Phase 9–10**: Supertest + Playwright E2E, deploy Frontend (Vercel) + Backend (Render/Railway), verify live link, and prepare 20-min walkthrough.
