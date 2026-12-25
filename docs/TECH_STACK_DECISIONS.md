# Technology Stack Decisions

All choices adhere to the **₹0 budget**, **solo developer**, and **5-day deadline** constraints.

| Layer | Choice | Rationale & Free-Tier Verification |
|---|---|---|
| **Frontend** | **React + Vite (JavaScript), Tailwind CSS, shadcn/ui, React Router, TanStack Query, Recharts, Lucide React** | Matches preferred stack. Vite provides instant HMR and fast static builds; no SSR needed so Next.js is avoided. |
| **Backend** | **Node.js + Express.js (JavaScript), Modular Monolith** | Single deployable service minimizes ops overhead for 1 developer, shares validation/types cleanly, and supports background intervals for TMS polling & reminders. |
| **Database & Auth** | **Supabase (PostgreSQL + Supabase Auth + RLS)** | Free tier provides 500 MB Postgres, built-in JWT auth for ops users, and Row Level Security. |
| **AI / LLM** | **Google Gemini API (`gemini-2.5-flash` via `@google/genai`)** behind a `LlmProvider` interface | Free tier available via Google AI Studio; supports native structured JSON (`responseSchema`), fast latency, strong Hindi/Tamil/Hinglish capability, and keeps cost well under ₹10/rescue. |
| **Agent Orchestration** | **Custom Lightweight State Machine + Tool Loop** | **LangChain / LangGraph / CrewAI rejected**: unnecessary abstraction overhead for a 5-day solo build; custom orchestration gives 100% deterministic control over PII redaction, confirmation gates, and eval harness testing. |
| **Messaging** | **`MessagingProvider` Adapter** (Interactive WhatsApp Simulator + Webhook-ready Meta Cloud API adapter) | Live demo uses an authentic WhatsApp-style simulator backed by real DB persistence (`conversations` + `messages`), clearly labeled as simulated vs. live provider, while keeping Meta/Twilio pluggable. |
| **Voice (B1)** | **`VoiceProvider` Adapter** (`SimulatedVoiceProvider` default + pluggable `TelephonyVoiceProvider` for Twilio/Exotel) | **Distinction**: Real PSTN outbound calling in India requires paid telephony credits and DLT/caller-ID registration (impossible at ₹0). To satisfy **B1** without faking a phone call, the backend runs the real non-response trigger, call state machine (`queued` → `ringing` → `completed`/`no_answer`/`failed`), outcome processing, and ops-escalation fallback via `SimulatedVoiceProvider`, clearly badged `SIMULATED` in DB and UI. Connecting a real provider requires only implementing `TelephonyVoiceProvider` and supplying provider credentials. |
| **Testing** | **Vitest + Supertest + Playwright** | Fast unit/API tests + end-to-end UI verification + 300-conversation eval harness runner. |
| **Hosting** | **Vercel (Frontend) + Render / Railway / Fly.io free tier (Backend) + Supabase (DB)** | All have ₹0 tiers. Note: Render free tier sleeps after 15 min inactivity—mitigated by health-check/keep-alive or Railway/Fly free allowance. |
