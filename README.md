# ResQShip

> **Every failed delivery deserves another chance.**
> AI-powered Non-Delivery Report (NDR) rescue and delivery recovery platform built for the **Dellivery FDE Round 2 Challenge**.

- **Live Frontend (Vercel)**: https://resqship.vercel.app/
- **Live Backend (Render)**: https://resqship.onrender.com (Health: `GET /health`)
- **Architecture**: [ARCHITECTURE.md](file:///c:/Users/hp/Documents/ResQShip/ARCHITECTURE.md)
- **Discovery Summary**: [discovery.md](file:///c:/Users/hp/Documents/ResQShip/discovery.md)

---

## 1. Overview & Problem Solved
Dellivery handles last-mile COD deliveries across D2C brands, where ~18% of first attempts fail (NDR). Manual spreadsheet calling reaches only ~35% of customers after couriers have already initiated Return-to-Origin (RTO, costing ₹150–₹200/shipment).

ResQShip automates post-NDR customer outreach within a **30-minute SLA**, converses in **English (`en`), Hindi Devanagari (`hi`), Hinglish (`hinglish`), and Tamil (`ta`)**, enforces deterministic logistics rules before any TMS write-back, and gives the Gurugram operations desk a live console with human takeover, audit logging, and RTO savings/AI cost tracking.

---

## 2. Feature Status (Real vs. Simulated)

| Area | Status | Details |
|---|---|---|
| **Dellivery TMS Integration** | **LIVE (TMS Sandbox)** | Paginated `GET /v1/ndr`, `GET /v1/shipments/{awb}`, `GET /v1/pincodes/{pincode}`, and idempotent write-backs (`reattempt`, `address`, `payment-mode`, `rto`, `opt-out`) via a global 28 RPM rate limiter + lost-write reconciliation. |
| **Multilingual AI Agent** | **LIVE (Gemini)** | Structured JSON NLU & native-script replies (`en`, `hi`, `hinglish`, `ta`) with `preferred_language: null` detection, per-brand tone/actions (`brandConfig.js`), PII redaction, and deterministic `STOP` / no-promise / Sunday / pincode guards. |
| **Operations Console & Auth** | **LIVE (Supabase + React)** | Supabase Auth + backend JWT/RBAC (`admin`, `ops_agent`, `viewer`), Dashboard KPIs (`totalCases`, `contacted`, `resolved`, `rescued`, `recoveryRatePct`, `rtoPreventionRatePct`, `medianTimeToResolveMin`, `costPerRescueInr`), NDR Cases filter/search, Shipment Timeline, Audit Logs, Human Takeover. |
| **WhatsApp Messaging** | **SIMULATED** | `SimulatedMessagingProvider` (`channel: whatsapp_sim`) backed by Supabase PostgreSQL and an interactive simulator UI; clearly badged `SIMULATED` (not live Meta WhatsApp Business API). |
| **Outbound Voice Calls (B1)** | **SIMULATED** | `SimulatedVoiceProvider` adapter for non-responders after the 1-reminder cap; clearly badged `SIMULATED` (not live PSTN telephony). |
| **Automated Evaluation API** | **IMPLEMENTED (Flag-gated)** | `POST /api/eval/conversations` and `POST /api/eval/conversations/:id/messages` enabled when `ENABLE_EVAL_API=true` on the backend. |

---

## 3. Setup Instructions

### Prerequisites
- Node.js 20+
- A Supabase project initialized with [supabase/migrations/001_init.sql](file:///c:/Users/hp/Documents/ResQShip/supabase/migrations/001_init.sql)
- Dellivery TMS Sandbox API key and Google Gemini API key

### Environment Configuration
Copy [`.env.example`](file:///c:/Users/hp/Documents/ResQShip/.env.example) to `.env` in the repository root and populate your own values (never commit `.env`):
- **Backend-only**: `PORT`, `NODE_ENV`, `FRONTEND_ORIGIN`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `TMS_BASE_URL`, `TMS_API_KEY`, `TMS_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `ENABLE_EVAL_API`, `PII_ENCRYPTION_KEY`
- **Frontend public (loaded via Vite `envDir: '..'`)**: `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`

### Local Development
```powershell
# 1. Install dependencies
cd backend; npm install
cd ../frontend; npm install

# 2. Run backend (port 4000) and frontend (port 5173)
cd ../backend; npm start
cd ../frontend; npm run dev
```

---

## 4. Demo / Evaluator Login Instructions
1. Open https://resqship.vercel.app/ (or `http://localhost:5173/` locally).
2. Sign in on the **ResQShip Ops Console** login screen using a provisioned Supabase Auth account that has a matching row in `public.user_accounts` (`role`: `admin`, `ops_agent`, or `viewer`).
   - *Credentials are never stored in the repository; evaluators/admins sign in directly via Supabase Auth.*
3. Explore **Dashboard**, **NDR Cases** (with masked phones and `Effective Lang`), **Shipment Detail** (timeline, simulated WhatsApp panel, manual recovery confirmation gate, simulated voice call), **Voice Calls**, and **Audit Logs** (`admin` only).

---

## 5. Automated Evaluation Endpoints
When `ENABLE_EVAL_API=true` is set on the backend, `/api/eval/*` is mounted independently of `/api/v1/*` user RBAC and rate-limited per IP (`60 req/min`):

### `POST /api/eval/conversations`
Reads the shipment's open NDR from Dellivery TMS using the caller-supplied `tms_api_key` (held strictly in memory for that session; never logged, persisted, or returned) and starts the conversation.

**Request:**
```json
{
  "awb": "DLV123456",
  "tms_api_key": "<your-tms-api-key>"
}
```
**Response (`200 OK`):**
```json
{
  "conversation_id": "550e8400-e29b-41d4-a716-446655440000",
  "messages": [
    {
      "text": "Hi! We couldn't complete delivery of your Wakefit order (DLV123456, ₹799 COD)..."
    }
  ]
}
```

### `POST /api/eval/conversations/{id}/messages`
Processes a customer message through the orchestrator, enforces all business/safety rules, awaits any confirmed TMS write-back (`reattempt`, `address`, `payment-mode`, `rto`, `opt-out`) before responding, and supports `Idempotency-Key` replay deduplication.

**Request:**
```json
{
  "text": "Yes, correct"
}
```
**Response (`200 OK`):**
```json
{
  "messages": [
    {
      "text": "Thank you! Your request has been confirmed and updated."
    }
  ]
}
```

---

## 6. Test Commands & Latest Verified Results

```powershell
# Full backend unit & integration suite
cd backend; npm test

# 300-conversation gold dataset validation (dry-run, no live Gemini calls)
cd backend; node tests/eval/runEval.js --dry-run

# Frontend production build
cd frontend; npm run build
```

- **Backend Suite (`vitest run`)**: **72 / 72 passed** across **8 test files**:
  - `tests/tms.test.js` (11), `tests/engine.test.js` (19), `tests/agent.test.js` (14), `tests/phase5.test.js` (8), `tests/phase6.test.js` (6), `tests/scheduler.test.js` (7), `tests/webhook.test.js` (4), `tests/evalApi.test.js` (3).
- **300-Conversation Dataset Dry-Run**: **300 / 300** gold conversations loaded and validated across all 9 actions and 4 languages (`en`: 94, `hinglish`: 88, `hi`: 69, `ta`: 49; `mustRejectPincodes`: 11). *(Note: dry-run validates dataset structure without making 300 live Gemini calls.)*
- **Frontend Production Build (`vite build`)**: **Passed** (`2127 modules transformed`).

---

## 7. AI Tools & Usage Disclosure
- **Runtime AI**: Google Gemini (`gemini-3.5-flash-lite` via `@google/genai`) is used for structured intent classification, parameter extraction, and multilingual reply generation (`en`, `hi`, `hinglish`, `ta`). Deterministic rules (`backend/src/engine/rules.js`), PII redaction (`backend/src/agent/redactor.js`), and confirmation gates run outside the LLM.
- **Development Assistance**: AI coding assistants were used during architecture, implementation, test authoring, and debugging; all logic and test suites were verified directly.

---

## 8. Known Limitations
- **Simulated Channels**: WhatsApp (`whatsapp_sim`) and outbound voice (`SimulatedVoiceProvider`) are DB-backed simulations for ₹0-budget demonstration and do not send real WhatsApp messages or PSTN calls.
- **Render Free-Tier Sleep**: The backend sleeps after 15 minutes of inactivity on Render's free tier; `RecoveryScheduler` recovers overdue `next_action_at` cases on wake, while in-memory eval/simulator caches reset across container restarts.
- **TMS Webhook Secret**: Dellivery TMS Sandbox docs (`POST /v1/webhooks`) do not specify a built-in HMAC signature header; `/api/v1/webhooks/tms` requires `x-webhook-secret` / `Bearer` matching `TMS_WEBHOOK_SECRET`, with `GET /v1/ndr` polling as the primary reliable fallback.
- **300-Conversation Live Eval**: The 300-conversation harness was verified in `--dry-run` mode plus targeted live multilingual UI conversations; a full 300-conversation live Gemini run was not executed due to free-tier rate/quota limits.
