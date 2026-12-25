# ResQShip — Requirements Specification

This document distinguishes **Original Source Requirements** (from `client_brief.md`, `kickoff_transcript.md`, `README.md`, TMS Sandbox docs, and challenge brief M1–M6 / B1–B3) from **Engineering Recommendations**.

## 1. Mandatory Requirements (M1–M6)

| ID | Name | Source Requirement |
|---|---|---|
| **M1** | Discovery Document | Produce `discovery.md` (max 2 pages) grounded in original brief, kickoff transcript, 2,000 NDR events, 300 sample conversations, and TMS sandbox docs. |
| **M2** | Reliable TMS Integration | Integrate with `https://d2fx6o52qv8n2b.cloudfront.net` using `POST /v1/sandbox/tenants` Bearer auth, paginated polling (`GET /v1/ndr`), `GET /v1/shipments/{awb}`, 30 req/min rate limiting (`429` + `Retry-After`), exponential backoff on `5xx`, `Idempotency-Key` on all writes, and recovery from lost-successful-write responses. |
| **M3** | Reason-Specific Multilingual AI Agent | Handle all 5 NDR reason codes in English, Hindi (Devanagari), Hinglish (Roman), and Tamil (Tamil script). Collect missing info, ask confirmation before writes, send max 1 reminder, handle polite refusal, abusive messages (`close_politely`), off-topic (`redirect`), discount/refund requests (`no_promise`), `STOP` (`opt_out`), and ops escalation. |
| **M4** | TMS Write-Back & Shipment Timeline | Write valid outcomes (`reattempt`, `address`, `payment-mode`, `rto`, `opt-out`) back to TMS with idempotency. Persist per-shipment timeline of delivery attempts, customer interactions, agent actions, and write-back successes/failures. |
| **M5** | Live Operations Console | Real-time dashboard with filtered NDR cases, shipment & customer details, conversation viewer, AI agent activity, recovery status, human takeover, manual intervention, and real operational metrics (including rescued count & cost per rescued shipment < ₹10). |
| **M6** | Privacy & Communication Safety | Mask PII in UI where required; **never send customer phone numbers or addresses to third-party AI logs**; never promise refunds/discounts/free delivery; enforce `STOP` opt-out immediately (`POST /v1/shipments/{awb}/opt-out`); maintain audit logs; restrict sensitive actions via auth/RBAC. |

## 2. Bonus Requirements (Treated as Mandatory — B1–B3)

| ID | Name | Source Requirement |
|---|---|---|
| **B1** | Outbound Voice Calls | Initiate outbound voice calls for non-responders after the 1-reminder threshold. Track call status, outcome, and fallback to ops escalation. Use a replaceable voice provider adapter; clearly distinguish simulated/demo calls from live telephony when zero-budget restricts paid PSTN. |
| **B2** | Pincode Serviceability Checking | Validate pincodes (6-digit format) and query `GET /v1/pincodes/{pincode}` on the TMS sandbox before writing any address update. Reject unserviceable/invalid pincodes and prompt customer for a valid one. |
| **B3** | Hindi & Tamil Native-Script Responses | Detect and respond naturally in English, Hindi (Devanagari), Hinglish (Roman), and Tamil (Tamil script), preserving script and context across multi-turn conversations. |

## 3. Additional Requirements Discovered in Source Materials

| ID | Source | Requirement |
|---|---|---|
| **S1** | `client_brief.md` | **30-Minute Outreach SLA**: Reach every NDR customer within 30 minutes of the failed attempt. |
| **S2** | `client_brief.md` / TMS docs | **Re-attempt Window**: Dates must be today to +3 days ahead (IST), **no Sundays**, slots `morning | afternoon | evening`. |
| **S3** | `kickoff_transcript.md` | **Webhook + Poll Hybrid**: `POST /v1/webhooks` drops events sometimes; must poll `GET /v1/ndr` as the reliable source of truth. |
| **S4** | `kickoff_transcript.md` | **Address Completeness**: Address updates require house number/line1, landmark, and serviceable pincode. |
| **S5** | `kickoff_transcript.md` | **Cost Tracking**: Track AI/messaging cost per rescued shipment against the ₹10/rescue target. |
| **S6** | `README.md` | **Eval Harness**: Evaluate agent accuracy against the 300 `sample_conversations.jsonl` gold outcomes. |
| **S7** | Challenge Rules | **Submission**: Live deployed app link, public GitHub repo, ~20-min AI walkthrough by **27 Dec 2026, 11:59 PM IST**. |
