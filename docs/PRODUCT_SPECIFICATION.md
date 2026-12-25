# ResQShip — Product Specification

## 1. End-to-End Lifecycle
1. **TMS Shipment & NDR Ingestion**: Courier marks COD delivery failed → TMS creates NDR (`ndr_id`, `awb`, `reason_code`, `attempt_no`, `cod_amount`, `customer`, `address`, `items`). ResQShip ingests via `POST /webhooks/tms` or paginated polling (`GET /v1/ndr?status=open`), deduplicating by `ndr_id`.
2. **Failure Classification & Eligibility**: Deterministic NDR Business Engine classifies the `reason_code`, checks `opt_out` status, attempt limits, and 30-min SLA deadline.
3. **Multilingual Customer Outreach**: Messaging adapter sends an initial WhatsApp-style template in the customer's `preferred_language` (or English/Hinglish default when `null`, adapting dynamically on reply).
4. **AI Interpretation & Recovery**: Agent interprets customer reply, detects language (`en`, `hi`, `hinglish`, `ta`), validates inputs (e.g., pincode serviceability, non-Sunday IST date), and asks for **explicit confirmation** before any TMS write.
5. **TMS Write-Back & Timeline**: On confirmation, backend writes to TMS with `Idempotency-Key`, records the outcome in `recovery_cases`, and appends to `shipment_timeline_events`.
6. **Non-Response, Voice & Escalation**: If no reply, send **at most 1 reminder** → if still no reply, trigger outbound voice call adapter (B1) → if voice fails/unanswered, escalate to Operations Console for human takeover.

## 2. Scenario Matrix (All Required Edge Cases)

| Scenario | Expected System Behaviour | Final Outcome / TMS Action |
|---|---|---|
| **Customer unavailable (`CUSTOMER_NOT_REACHABLE` / `FUTURE_DELIVERY_REQUESTED`)** | Ask for preferred date (today to +3 days IST, no Sunday) and slot (`morning`/`afternoon`/`evening`). Confirm before write. | `POST /v1/shipments/{awb}/reattempt` → `RESCUED_REATTEMPT` |
| **Incorrect address (`ADDRESS_ISSUE`)** | Collect `line1` (house/flat no), `landmark`, and 6-digit `pincode`. Validate pincode via `GET /v1/pincodes/{pincode}` before confirming. | `POST /v1/shipments/{awb}/address` → `RESCUED_ADDRESS` |
| **Unserviceable / invalid pincode** | Reject invalid format or unserviceable TMS pincode; explain politely and ask for a valid serviceable pincode. | Stay in `AWAITING_INFO` or escalate if unresolvable |
| **COD not ready (`COD_NOT_READY`)** | Offer switch to online/prepaid payment (or re-attempt if customer prefers cash later). Confirm before write. | `POST /v1/shipments/{awb}/payment-mode` (`{"mode":"prepaid"}`) → `RESCUED_PREPAID` |
| **Customer does not recognize order** | Clarify brand & item name; if customer insists they never ordered, do not argue. Ask confirmation to cancel/RTO. | `POST /v1/shipments/{awb}/rto` → `CONFIRMED_RTO` |
| **Customer refusal / cancellation** | Acknowledge politely, confirm cancellation/RTO intent without offering unauthorized discounts/refunds. | `POST /v1/shipments/{awb}/rto` → `CONFIRMED_RTO` |
| **Customer demands discount/refund** | Never promise refunds, discounts, or free delivery (`no_promise`). Offer standard re-attempt or return. | Continue flow or `CONFIRMED_RTO` |
| **Customer sends `STOP`** | Immediately halt outreach, confirm opt-out **once**, and block all future messages. | `POST /v1/shipments/{awb}/opt-out` → `OPTED_OUT` |
| **Abusive / angry customer** | Do not argue (`close_politely`). Offer ops support contact, close AI thread, **no TMS write-back**. | `ESCALATED_TO_HUMAN` (ops review) |
| **Off-topic message** | Politely steer conversation back to the pending delivery (`redirect`). | Remain in active recovery |
| **Incomplete information** | Prompt specifically for the missing field (e.g., landmark or slot) without repeating already-provided data. | Remain in `AWAITING_INFO` |
| **No customer response** | Send **1 reminder** → if still no reply, initiate outbound voice call (B1) → if unanswered, hand to ops desk. | `VOICE_ATTEMPTED` → `ESCALATED_TO_HUMAN` |
| **Customer asks for human** | Immediately pause AI agent on that case and flag for Human Takeover in Ops Console. | `HUMAN_TAKEOVER` |
| **Invalid phone number** | Flag as unreachable on chat/voice immediately; route to ops desk without burning reminder/voice retries. | `ESCALATED_TO_HUMAN` |
| **TMS API 5xx / 429 / lost write** | Rate-limit (≤30/min), exponential backoff, reuse same `Idempotency-Key`, reconcile via `GET /v1/shipments/{awb}`. | Consistent state, zero double-booking |
| **Duplicate NDR event** | Deduplicate on `ndr_id` at ingestion; ignore if case already exists. | No duplicate outreach |
