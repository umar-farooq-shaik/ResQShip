# ResQShip — Project Handoff Document

**Updated**: 2026-12-26 13:06 IST
**Challenge Deadline**: Sunday, 27 December 2026, 11:59 PM IST
**Current Phase**: Phases 1–6 Implemented & **Browser Smoke Test PASSED** (backend tests **53/53 passed**, frontend production build **passed**, Supabase **2,000 NDR cases + admin account verified**, all Phase 6 localhost browser workflows verified). **Phase 7 deployment NOT started.**
**TMS Sandbox Tenant**: `t340d1c79` (key stored in root `.env` as `TMS_API_KEY` — **do not provision another tenant**).
**GitHub Repository**: `https://github.com/umar-farooq-shaik/ResQShip.git` (`main` at commit `4dc585b` — Phase 3–6 work currently **uncommitted / unpushed**).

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

## 2. Implementation Status (Phases 1–7)

| Phase | Scope | Status | Key Artifacts |
|---|---|---|---|
| **Phase 1** | Discovery & Architecture | **Complete** | Inspected Pilot Pack v1.1 (2,000 COD NDRs, 300 gold convs across 9 actions) & live TMS docs. Created `CHALLENGE.md`, `discovery.md`, `PROGRESS.md`, `README.md`, and 16 `docs/*.md` specs. |
| **Phase 2** | Foundation, TMS Reliability & Sandbox Sync | **Complete** | `.gitignore`, `.env.example`, `supabase/migrations/001_init.sql` (14 tables + RLS), `backend/src/tms/{rateLimiter,client,writeBack,pincodes,sync,provisionAndSync}.js`. Tenant `t340d1c79` synced idempotently (**2,000** NDR cases). |
| **Phase 3** | NDR Business Rules Engine | **Implemented** | `backend/src/engine/{rules,stateMachine}.js`, `backend/tests/engine.test.js`. Deterministic IST date/slot rules, address validation, 1-reminder cap, `STOP` opt-out, state machine. |
| **Phase 4** | AI Rescue Agent & Safety | **Implemented** | `backend/src/agent/{geminiClient,language,orchestrator,redactor,tools}.js`, `backend/tests/agent.test.js`, `backend/tests/eval/runEval.js`. PII redaction, language detection, Gemini tool loop. |
| **Phase 5** | Messaging, Write-Back, Voice & Scheduler | **Implemented** | `backend/src/messaging/{conversationService,provider}.js`, `backend/src/voice/provider.js`, `backend/src/workflows/scheduler.js`, `backend/src/routes/{simulator,webhooks}.js`, `backend/tests/phase5.test.js`. |
| **Phase 6** | Ops Console UI, Auth, JWT & RBAC | **Complete (Browser Smoke Test Passed)** | `backend/src/middleware/auth.js`, `backend/src/routes/ops.js`, `backend/tests/phase6.test.js`; `frontend/src/components/{Layout,StatusBadge}.jsx`, `frontend/src/lib/{api,supabase}.js`, `frontend/src/pages/{Login,Dashboard,Cases,ShipmentDetail,VoiceCalls,AuditLogs}.jsx`. |
| **Phase 7** | Deployment & Live Verification | **Not Started** | Frontend (Vercel) + Backend (Render/Railway) deployment, live URL verification, and walkthrough prep pending. |

### Latest Phase 6 Smoke-Test Fixes (Currently Uncommitted)
- `frontend/vite.config.js`: Added `envDir: '..'` so Vite loads `VITE_*` variables from the repository root `.env`.
- `backend/src/config/env.js`: Configured `dotenv.config` with absolute path resolution to root `.env`, and added a `z.preprocess` fallback so an empty `PII_ENCRYPTION_KEY` cleanly falls back to the dev default instead of failing Zod validation.
- `frontend/index.html`: Updated page `<title>` to `ResQShip - NDR Rescue Operations Console`.
- Other modified tracked files from Phases 3–6: `backend/src/app.js`, `backend/src/server.js`, `backend/tests/tms.test.js`, `frontend/src/App.jsx` (plus untracked Phase 3–6 modules and tests listed in Section 6).

---

## 3. Verified Results vs Pending Verification

### Verified
- **Backend Test Suite**: **53/53 passed** across `tms.test.js`, `engine.test.js`, `agent.test.js`, `phase5.test.js`, and `phase6.test.js`.
- **Frontend Production Build**: **Passed** (`vite build`).
- **Supabase Database & Auth**:
  - **2,000 NDR cases** verified in Supabase (synced from TMS tenant `t340d1c79`, idempotent across re-sync, 0 orphan cases across `customers`, `shipments`, `delivery_attempts`, `ndr_events`, `recovery_cases`, `shipment_timeline_events`).
  - **Admin account** verified in Supabase.
- **Supabase Schema (`supabase/migrations/001_init.sql`)**:
  - **14 Tables**: `user_accounts`, `customers`, `shipments`, `delivery_attempts`, `ndr_events`, `recovery_cases`, `conversations`, `messages`, `agent_actions`, `tms_write_logs`, `voice_call_records`, `pincode_serviceability`, `shipment_timeline_events`, `audit_logs`.
  - **RLS**: Enabled on all 14 tables. **13 domain tables have 0 policies** (intentional default-deny for `anon`/`authenticated`; backend uses `SUPABASE_SERVICE_ROLE_KEY` server-side only). `user_accounts` has 1 policy: `FOR SELECT TO authenticated USING (auth.uid() = id)`.

### Verified Phase 6 Browser Smoke Test Results (2026-12-26)
- **Admin login and dashboard loading**: **PASS**.
- **Dashboard displays 2,000 NDR cases**: **PASS** (KPI cards and charts rendered cleanly; `CHAT & VOICE SIMULATED` and `TMS Limiter: 0/28 RPM` badges visible).
- **NDR listing, `ADDRESS ISSUE` filter (`462` results), and pagination**: **PASS** (phones masked `+91******XXXX`; clearing filter restored `2,000`; `Page 2 of 100` loaded cleanly).
- **Shipment details and event timeline**: **PASS** (tested on sandbox case `DLV340D101973`; masked PII only, chronological timeline rendered).
- **Simulated conversation (customer reply & agent response)**: **PASS** (sent safe message, received simulated agent reply, state moved `NEW` → `AWAITING CUSTOMER`, inbound/outbound timeline events appended).
- **Human takeover and resume AI**: **PASS** (`ESCALATED TO HUMAN` → restored to `AWAITING CUSTOMER`, timeline events appended).
- **Manual recovery confirmation checkbox**: **PASS** (checkbox enables/disables `Execute Action` correctly; **actual TMS write-back was NOT executed**).
- **Voice Calls page visibly labelled `SIMULATED`**: **PASS** (clean empty state, `SimulatedVoiceProvider` notice displayed).
- **Audit Logs page**: **PASS** (displayed `HUMAN_TAKEOVER` and `AGENT_RESUME` entries from the smoke test).
- **Network, Console & Backend Logs**: **PASS** (**71 captured network requests**, **zero failed API requests**, **zero JavaScript runtime errors**, **zero backend errors**).
- **Sandbox side-effect note**: Only sandbox case `DLV340D101973` was used for the conversation and takeover/resume test (restored to AI active, `AWAITING CUSTOMER`). **No TMS write-back was executed.**

### Remaining Observations & Unverified Items
- **Dashboard KPI review**: Dashboard shows `2,000` pending and `2,000` SLA-breached cases; KPI correctness needs review.
- **Language-selection review**: Customer language indicator showed `HI` while the agent replied in `EN`; language-selection behaviour needs review.
- **Non-critical UI/a11y items**: Favicon `404` (`/favicon.ico`), brief pagination loading flash (`Showing 0 of 0` / `Page 2 of 1` transiently before resolving), and minor accessibility warnings (password input `autocomplete` suggestion; form fields missing `id`/`name`).
- **Actual manual recovery TMS write-back**: Remains **unverified** (only the confirmation checkbox gate was tested).
- **Phase 7 deployment**: **Not started**.

---

## 4. GitHub Repository & Commit/Push Status
- **Remote (`origin`)**: `https://github.com/umar-farooq-shaik/ResQShip.git`
- **Branch**: `main` tracking `origin/main`
- **Latest Commit (Pushed)**: `4dc585b` — `Initial ResQShip project setup`
- **Working Tree Status**: **Dirty (uncommitted & unpushed)**:
  - Modified: `backend/src/app.js`, `backend/src/config/env.js`, `backend/src/server.js`, `backend/tests/tms.test.js`, `frontend/index.html`, `frontend/src/App.jsx`, `frontend/vite.config.js`
  - Untracked: `backend/src/agent/`, `backend/src/engine/`, `backend/src/messaging/`, `backend/src/middleware/`, `backend/src/routes/`, `backend/src/voice/`, `backend/src/workflows/`, `backend/tests/agent.test.js`, `backend/tests/engine.test.js`, `backend/tests/eval/`, `backend/tests/phase5.test.js`, `backend/tests/phase6.test.js`, `frontend/src/components/`, `frontend/src/lib/`, `frontend/src/pages/`
- **Reminder**: Verify `.env` remains gitignored before staging/committing Phase 3–6 changes and pushing to `origin/main`.

---

## 5. Exact Next Step
**Review the two smoke-test observations (KPI counts & language-selection display), verify gitignore / commit & push Phases 3–6 to `origin/main`, then begin Phase 7 (Deployment).**
- Confirm KPI computation for pending / SLA-breached counts on the Dashboard and check customer vs. agent language badge behaviour.
- Optionally verify an actual manual recovery TMS write-back on a dedicated sandbox test case if required before submission.
- Verify `.env` remains gitignored, commit and push all Phase 3–6 changes to `origin/main`, and proceed to **Phase 7 (Deployment)**.
- *(Local dev note: `backend` was started with `npm start` during smoke testing because `node --watch` repeatedly restarted on Windows `node_modules` events.)*

---

## 6. Technical Reference

### Folder Structure
```text
ResQShip/
├── .env / .env.example / .gitignore
├── CHALLENGE.md / discovery.md / PROGRESS.md / README.md / HANDOFF.md
├── 1797841775583-dellivery_pack_v1.1/   # Pilot Pack v1.1 source data
├── docs/                                # 16 architecture & spec docs
├── supabase/migrations/001_init.sql     # 14 tables + RLS
├── backend/
│   ├── package.json
│   ├── src/
│   │   ├── app.js, server.js
│   │   ├── agent/{geminiClient,language,orchestrator,redactor,tools}.js
│   │   ├── config/env.js
│   │   ├── db/supabase.js
│   │   ├── engine/{rules,stateMachine}.js
│   │   ├── messaging/{conversationService,provider}.js
│   │   ├── middleware/auth.js
│   │   ├── routes/{ops,simulator,webhooks}.js
│   │   ├── tms/{client,pincodes,provisionAndSync,rateLimiter,sync,writeBack}.js
│   │   ├── utils/crypto.js
│   │   ├── voice/provider.js
│   │   └── workflows/scheduler.js
│   └── tests/
│       ├── {agent,engine,phase5,phase6,tms}.test.js
│       └── eval/runEval.js
└── frontend/
    ├── package.json, vite.config.js, index.html
    └── src/
        ├── App.jsx, index.css, main.jsx
        ├── components/{Layout,StatusBadge}.jsx
        ├── lib/{api,supabase}.js
        └── pages/{AuditLogs,Cases,Dashboard,Login,ShipmentDetail,VoiceCalls}.jsx
```

### Commands
- **Install**: `cd backend; npm install` and `cd frontend; npm install`
- **Backend Dev / Test**: `cd backend; npm run dev` | `cd backend; npm test`
- **Frontend Dev / Build**: `cd frontend; npm run dev` | `cd frontend; npm run build`

### Required Environment Variable Names (Values Never Printed)
- Backend / Root `.env`: `PORT`, `NODE_ENV`, `FRONTEND_ORIGIN`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `TMS_BASE_URL`, `TMS_API_KEY`, `TMS_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `PII_ENCRYPTION_KEY`
- Frontend (loaded from root `.env` via `envDir: '..'`): `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`

---

## 7. Known Blockers & Critical Warnings
1. **Do NOT provision another TMS tenant** — reuse `t340d1c79` stored in root `.env` (`TMS_API_KEY`).
2. **Never commit `.env`, print secrets, or log customer PII** — `SUPABASE_SERVICE_ROLE_KEY`, `TMS_API_KEY`, `GEMINI_API_KEY`, and `PII_ENCRYPTION_KEY` are backend-only.
3. **Key configuration blockers**:
   - Confirm real `GEMINI_API_KEY` is set in `.env` before live Gemini agent / 300-conversation eval runs (previously a placeholder).
   - Set a production 64-hex `PII_ENCRYPTION_KEY` before deployment (dev fallback is built into `backend/src/config/env.js` when empty).
4. **TMS Sandbox constraints**: Enforces **30 req/min** (capped at 28 req/min by `TmsRateLimiter`) and returns random `5xx` errors; always route calls through `TmsClient`.
5. **Preserve Supabase RLS default-deny**: Do not add blanket `USING (true)` policies to the 13 domain tables; keep all `/api/v1/*` business routes behind JWT + RBAC (`admin` / `ops_agent` / `viewer`).
6. **Honest simulation labelling**: `whatsapp_sim` and `SimulatedVoiceProvider` (B1) must remain clearly badged `SIMULATED` in DB/UI and never represented as live WhatsApp/PSTN delivery.
7. **Deployment note (Phase 7)**: Render free tier sleeps after 15 min inactivity; the DB-backed `next_action_at` scheduler recovers missed ticks on wake.
