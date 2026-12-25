# ResQShip — Discovery Document

**Client**: Dellivery (Head of Last-Mile Operations: Ritu Malhotra; TMS Eng: Karan; NDR Desk Lead: Fatima)
**Source Basis**: [client_brief.md](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/client_brief.md), [kickoff_transcript.md](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/kickoff_transcript.md), [ndr_events.jsonl](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/ndr_events.jsonl), [sample_conversations.jsonl](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/sample_conversations.jsonl), and TMS Sandbox API (`https://d2fx6o52qv8n2b.cloudfront.net/`).

---

## 1. Business Problem
Dellivery handles last-mile logistics for ~2,000 D2C brands. Roughly **18% of COD shipments** fail on the first delivery attempt (NDR). Currently, a 40-person NDR desk in Gurugram manually calls customers from spreadsheets, reaching only **~35%** of them—typically after the courier has already marked the shipment for Return-to-Origin (RTO). Each RTO costs the brand **₹150–₹200** in two-way freight, driving brand churn. Pilot success requires reducing RTOs from **31% to <24%**, achieving **>70% re-attempt success**, resolving cases in **<2 hours median**, and keeping rescue cost **under ₹10 per rescued shipment**.

## 2. Key Findings from Brief & Kickoff
- **30-Minute Outreach SLA**: Every NDR customer must be contacted on chat within 30 minutes of the failed attempt in their language.
- **No Unbounded Chatbots**: The agent must fix specific issues (re-attempt slot, address correction, COD-to-prepaid switch) or cleanly close/escalate.
- **Strict Brand & Legal Guardrails**: Never send customer phone numbers or addresses to third-party AI logs; never promise refunds, discounts, or free delivery; honour `STOP` immediately via TMS opt-out and halt all messaging; send **at most one reminder** before handing non-responders to ops.
- **Operations Visibility**: Fatima's desk needs a live console to inspect all conversations, take over any thread, and track rescued count and cost per rescued shipment.

## 3. NDR Dataset Analysis (2,000 Events)
All 2,000 events in `ndr_events.jsonl` are **COD** shipments (₹199–₹1,649; mean ₹926.25, median ₹899) across 10 D2C brands and 10 Indian cities, split across attempt 1 (985) and attempt 2 (1,015):
- **`CUSTOMER_NOT_REACHABLE` — 757 (37.85%)**: *"Phone switched off, no answer at door"*
- **`ADDRESS_ISSUE` — 462 (23.10%)**: *"Pincode mismatch"* (176), *"Address incomplete, house number missing"* (151), *"Could not locate, landmark needed"* (135)
- **`FUTURE_DELIVERY_REQUESTED` — 270 (13.50%)**: *"Customer asked to come later"*
- **`CUSTOMER_REFUSED` — 266 (13.30%)**: *"Refused at door"* (136), *"Customer says not ordered"* (130)
- **`COD_NOT_READY` — 245 (12.25%)**: *"Customer did not have cash"*

## 4. Customer Communication Challenges (300 Sample Conversations)
`sample_conversations.jsonl` spans **English (94)**, **Hinglish in Roman script (88)**, **Hindi in Devanagari (69)**, and **Tamil in Tamil script (49)**. Notably, **30.65% (613/2,000)** of NDR events have `preferred_language: null`, so language must be inferred dynamically from customer replies. Gold outcomes fall into 9 categories: `reattempt` (97), `address_update` (55, including 11 invalid-pincode rejections), `prepaid` (31), `rto` (26), `no_reply` (21), `close_politely` for abusive users (20), `redirect` for off-topic messages (18), `no_promise` for discount/refund demands (17), and `opt_out` for `STOP` (15).

## 5. Proposed Recovery Approach
1. **Deterministic Business Engine + Constrained AI Agent**: Separate deterministic rules (slot/Sunday validation, pincode verification, 1-reminder cap, STOP enforcement, confirmation gates) from LLM natural-language understanding and multilingual generation.
2. **PII-Redacted AI Pipeline**: Mask/tokenize customer names, phones, and street addresses before sending context to Gemini; re-hydrate only in the backend/TMS layer.
3. **Channel & Voice Adapters**: Abstract WhatsApp-style messaging (live interactive simulator + provider adapter) and outbound voice calls (non-response escalation adapter) behind clean interfaces.

## 6. Technical Integration Considerations (TMS Sandbox)
- **Auth & Limits**: Tenant key via `POST /v1/sandbox/tenants`; **30 req/min per key** (`429` + `Retry-After`).
- **Reliability**: Webhooks (`POST /v1/webhooks`) drop events—must pair with paginated polling (`GET /v1/ndr?status=open&page=1&per_page=50`). Random `5xx` errors require exponential backoff retries.
- **Idempotency**: All writes (`reattempt`, `address`, `payment-mode`, `rto`, `opt-out`) must include an `Idempotency-Key` header to prevent duplicate courier dispatches when responses are lost after successful writes.
- **Validation**: Re-attempt dates must be today to +3 days (IST), **excluding Sundays**, with slots `morning | afternoon | evening`. Address updates must pass `GET /v1/pincodes/{pincode}` first.

## 7. Key Assumptions & Risks
- **Assumptions**: Gemini free tier suffices for structured JSON + multilingual responses within <₹10/rescue; sandbox `GET /v1/pincodes/{pincode}` is authoritative for serviceability; WhatsApp & Voice use replaceable adapters with zero-budget simulation in the live demo.
- **Risks**: TMS 30 req/min bottleneck during initial 2,000-event sync (mitigated via token-bucket rate limiter and incremental polling); LLM hallucinating dates/discounts (mitigated via deterministic post-validation and structured tool schemas); PII leakage in LLM logs (mitigated via strict redaction middleware).
