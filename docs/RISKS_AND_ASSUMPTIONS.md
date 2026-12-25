# Risks & Assumptions Register

## 1. Key Assumptions
1. **TMS Sandbox Availability**: `https://d2fx6o52qv8n2b.cloudfront.net` remains online through **27 Dec 2026, 11:59 PM IST**.
2. **Zero-Budget AI**: Google Gemini free tier (`gemini-2.5-flash`) provides sufficient RPM/TPM for live demo and 300-conversation eval harness runs.
3. **Simulated Channels for ₹0 Demo**: Meta WhatsApp Business API approval and Indian DLT/telephony (Exotel/Twilio) require paid credits/business verification; therefore, the live demo uses our WhatsApp-style simulator & simulated voice adapter while keeping production adapters pluggable.
4. **RTO Cost Midpoint**: Source brief states ₹150–₹200 per RTO; analytics will use ₹175 (or configurable ₹150/₹175/₹200) and state the exact assumption in the UI tooltip.

## 2. Risk Register & Mitigations

| Risk | Impact | Likelihood | Mitigation |
|---|---|---|---|
| **TMS 30 req/min rate limit exhausted during 2,000-NDR initial sync** | Sync stalls / `429` errors | High | Token bucket capped at 28 req/min; priority queue gives writes precedence over background polling; cache `GET /v1/pincodes/{pincode}` for 24h. |
| **TMS random 5xx / lost write response** | Double-booked courier or lost state | High | Mandatory `Idempotency-Key` on all writes + `GET /v1/shipments/{awb}` reconciliation. |
| **LLM hallucinates Sunday date or discount promise** | Brand/ops policy violation | Medium | Deterministic `NdrBusinessEngine` validates all dates (IST, 0–3d, non-Sunday) and blocks discount/refund phrases before sending. |
| **Gemini free-tier rate limit during 300-conv eval** | Eval script fails midway | Medium | Throttle eval runner (e.g., 10–12 RPM) with checkpointing/resume to JSONL. |
| **Render/free backend cold start / sleep** | Delayed webhook/poller | Medium | DB-backed `next_action_at` scheduler recovers missed ticks immediately on wake; keep-alive health ping. |
| **Tight 5-day deadline (27 Dec 2026 11:59 PM IST)** | Incomplete bonus features | Medium | Critical-path prioritization in `IMPLEMENTATION_PLAN.md`; ship core M2–M6 + B1–B3 cleanly before UI polish. |
