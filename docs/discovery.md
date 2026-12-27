# ResQShip — Discovery Document

**Client**: Dellivery (Head of Last-Mile Operations: Ritu Malhotra; TMS Eng: Karan; NDR Desk Lead: Fatima)
**Target Users**: Gurugram 40-person NDR operations desk (ops agents, team lead, and operations leadership)
**Source Basis**: [client_brief.md](1797841775583-dellivery_pack_v1.1/client_brief.md), [kickoff_transcript.md](1797841775583-dellivery_pack_v1.1/kickoff_transcript.md), [ndr_events.jsonl](1797841775583-dellivery_pack_v1.1/ndr_events.jsonl), [sample_conversations.jsonl](1797841775583-dellivery_pack_v1.1/sample_conversations.jsonl), and TMS Sandbox API (`https://d2fx6o52qv8n2b.cloudfront.net/`).

---

## 1. Business Problem & Pain Points
Dellivery handles last-mile logistics for ~2,000 D2C brands. Roughly **18% of COD shipments** fail on the first delivery attempt (NDR). Currently, a 40-person NDR desk in Gurugram manually calls customers from spreadsheets, reaching only **~35%** of them—typically after the courier has already marked the shipment for Return-to-Origin (RTO). Each RTO costs the brand **₹150–₹200** in two-way freight, driving brand churn.

## 2. Success Metrics (4-Week Pilot Targets)
- Reduce RTO rate on pilot brands from **31% to <24%**.
- Achieve **>70% re-attempt success**.
- Achieve **<2 hours median time to resolve**.
- Keep rescue cost **under ₹10 per rescued shipment**.

## 3. Key Findings from Brief & Kickoff
- **30-Minute Outreach SLA**: Every NDR customer must be contacted on chat within 30 minutes of the failed attempt in their language.
- **No Unbounded Chatbots**: The agent must fix specific issues (re-attempt slot, address correction, COD-to-prepaid switch) or cleanly close/escalate.
- **Strict Brand & Legal Guardrails**: Never send customer phone numbers or addresses to third-party AI logs; never promise refunds, discounts, or free delivery; honour `STOP` immediately via TMS opt-out and halt all messaging; send **at most one reminder** before handing non-responders to ops.
- **Operations Visibility**: Fatima's desk needs a live console to inspect all conversations, take over any thread, and track rescued count and cost per rescued shipment.

## 4. NDR Dataset & Communication Analysis (2,000 Events / 300 Conversations)
All 2,000 events in `ndr_events.jsonl` are **COD** shipments (₹199–₹1,649; mean ₹926.25, median ₹899) across 10 D2C brands and 10 Indian cities, split across attempt 1 (985) and attempt 2 (1,015):
- **`CUSTOMER_NOT_REACHABLE` — 757 (37.85%)** | **`ADDRESS_ISSUE` — 462 (23.10%)** | **`FUTURE_DELIVERY_REQUESTED` — 270 (13.50%)** | **`CUSTOMER_REFUSED` — 266 (13.30%)** | **`COD_NOT_READY` — 245 (12.25%)**

`sample_conversations.jsonl` spans **English (94)**, **Hinglish in Roman script (88)**, **Hindi in Devanagari (69)**, and **Tamil in Tamil script (49)**. Notably, **30.65% (613/2,000)** of NDR events have `preferred_language: null`, so language must be inferred dynamically. Gold outcomes cover 9 actions: `reattempt` (97), `address_update` (55, incl. 11 invalid-pincode rejections), `prepaid` (31), `rto` (26), `no_reply` (21), `close_politely` (20), `redirect` (18), `no_promise` (17), and `opt_out` (15).

## 5. Scope & Non-Scope
- **In Scope**: Automated NDR ingestion (`GET /v1/ndr` + webhook); multilingual AI recovery across `en`, `hi`, `hinglish`, `ta`; deterministic business rules (today to +3d IST, no Sundays, `morning|afternoon|evening`, pincode serviceability check); confirmation-gated idempotent TMS write-backs + timeline; live Ops Console with RBAC, human takeover, audit logs, and simulated WhatsApp/voice adapters.
- **Out of Scope (Non-Scope)**: Paid live Meta WhatsApp Business API or live PSTN telephony (₹0 budget; simulated adapters used instead); autonomous refund/discount approvals; modifying courier/warehouse routing outside the documented TMS endpoints.

## 6. Technical Integration, Assumptions & Risks
- **TMS Sandbox**: `30 req/min` limit (`429` + `Retry-After`), random `5xx` (exponential backoff), dropped webhooks (supplemented by paginated `GET /v1/ndr`), `Idempotency-Key` + `GET /v1/shipments/{awb}` reconciliation.
- **Risks & Mitigations**: TMS 30 req/min bottleneck (mitigated via 28 RPM priority rate limiter); LLM hallucinating dates/discounts (mitigated via deterministic post-validation and confirmation gates); PII leakage in LLM logs (mitigated via `PiiRedactor` and masked UI fields).
