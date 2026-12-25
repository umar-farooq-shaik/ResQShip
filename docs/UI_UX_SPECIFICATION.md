# UI/UX Specification

**Visual Direction**: Clean, restrained logistics operations SaaS (light neutral slate surfaces, crisp `1px` borders, high-contrast typography, semantic status badges: Indigo for Active/AI, Emerald for Rescued, Amber for Pending/Reminder, Rose for Escalated/RTO). Zero decorative gradients, zero fake metrics.

## 1. Navigation & 13 Planned Screens

| # | Screen | Route | Layout, Components & Key Actions |
|---|---|---|---|
| 1 | **Login** | `/login` | Centered card, Supabase email/password login, clear validation & error states. |
| 2 | **Operations Dashboard** | `/` | 4–6 real KPI cards (Active NDRs, Rescued %, RTO Savings ₹, Cost/Rescue ₹, Median Resolution, SLA <30m %), Reason breakdown chart (Recharts), Urgent Escalations list. |
| 3 | **Shipments** | `/shipments` | Searchable/filterable data table (`AWB`, Brand, COD ₹, Attempts, TMS Status) with pagination. |
| 4 | **NDR Case Management** | `/cases` | Filter bar (`state`, `reason_code`, `language`, `brand`), SLA countdown badges, quick "Take Over" & "Open Chat" actions. |
| 5 | **Shipment Details & Timeline** | `/shipments/:awb` | Split view: Shipment/Customer summary (masked PII toggle for authorized roles) + chronological vertical timeline of attempts, chats, AI tools, voice calls, and TMS writes. |
| 6 | **Customer Conversations** | `/conversations` | 2-pane WhatsApp-style inbox: left thread list, right chat pane with **explicit `SIMULATED WHATSAPP` vs `LIVE PROVIDER` badge**, language tag (`en`/`hi`/`hinglish`/`ta`), and customer-reply simulator input for live demo. |
| 7 | **AI Agent Activity** | `/agent-activity` | Live feed of structured AI decisions, detected language, tool calls, validation pass/fail, and per-call cost in ₹. |
| 8 | **Human Takeover** | `/takeover` | Focused queue of `ESCALATED_TO_HUMAN` and `HUMAN_TAKEOVER` cases with direct chat composer and manual TMS override buttons (`Re-attempt`, `Address`, `Prepaid`, `RTO`). |
| 9 | **Voice Call Tracking (B1)** | `/voice-calls` | Table of outbound voice attempts (`SIMULATED` badge when using demo adapter), call status, duration, and outcome. |
| 10 | **Workflow Monitoring** | `/workflows` | TMS Poller health, 30 req/min rate-limiter gauge, pending 1-reminder timers, and TMS write-back retry queue. |
| 11 | **Analytics** | `/analytics` | Recharts visualizations: Recovery rate by reason, Language distribution (`en`/`hi`/`hinglish`/`ta`), RTO cost saved vs. ₹10/rescue budget. |
| 12 | **Audit Logs** | `/audit-logs` | Immutable table of ops takeovers, manual TMS writes, `STOP` opt-outs, and PII unmask events. |
| 13 | **Settings** | `/settings` | TMS Sandbox connection status, Sync trigger, "Create Fresh Test NDR" button, and Provider mode indicators. |

## 2. Standard UI States (Every Screen)
- **Loading**: Skeleton rows/cards matching exact layout dimensions.
- **Empty**: Clear contextual message + primary CTA (e.g., *"No NDR cases match filters — Reset Filters"* or *"Sync TMS"*).
- **Error**: Non-blocking inline alert banner with Retry button and exact backend error code.
