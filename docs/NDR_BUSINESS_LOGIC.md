# NDR Business Rules Engine

The `NdrBusinessEngine` is **100% deterministic** and acts as the authority over state transitions, eligibility, and TMS write-backs. The AI agent cannot bypass it.

## 1. Recovery Case State Machine
`NEW` → `OUTREACH_QUEUED` → `AWAITING_CUSTOMER` → (`REMINDER_SENT` → `VOICE_QUEUED` → `VOICE_ATTEMPTED`) → `AWAITING_CONFIRMATION` → `WRITEBACK_PENDING` → `RESCUED` | `CONFIRMED_RTO` | `OPTED_OUT` | `ESCALATED_TO_HUMAN`

## 2. Deterministic Validation Rules
1. **Re-attempt Date & Slot (`validateReattempt`)**:
   - **Sources**: [client_brief.md](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/client_brief.md) (*"Re-attempts: today to 3 days ahead, no Sundays, slots morning, afternoon, evening."*) and Dellivery TMS Sandbox API docs (`GET https://d2fx6o52qv8n2b.cloudfront.net/`: *"Re-attempt dates: today to 3 days ahead (IST), not Sunday."*).
   - Convert current time to **IST (`Asia/Kolkata`)**.
   - `date` must be `>= today_ist` and `<= today_ist + 3 days`.
   - `dayOfWeek(date)` must **NOT** be Sunday (`0`). If customer requests Sunday, reject and suggest Monday or Saturday.
   - `slot` must be one of `morning`, `afternoon`, `evening`.
2. **Address Update (`validateAddressUpdate`)**:
   - `line1` must be non-empty and contain house/flat/building identifier (not just a city name).
   - `landmark` must be non-empty.
   - `pincode` must match `/^[1-9][0-9]{5}$/` (6 digits, not starting with 0) AND pass `GET /v1/pincodes/{pincode}` serviceability check.
3. **One-Reminder Cap (`canSendReminder`)**:
   - `reminders_sent < 1` AND `opt_out == false` AND `human_takeover == false`.
4. **STOP Opt-Out (`handleOptOut`)**:
   - Triggered by keyword (`STOP`, `unsubscribe`, `mat bhejo`, `बंद करो`, `நிறுத்து`) OR AI `opt_out` intent.
   - Immediately sets `customers.opted_out = true`, calls `POST /v1/shipments/{awb}/opt-out`, sends 1 final confirmation, and blocks all future outreach.
5. **No-Promise Guardrail**:
   - Any AI draft mentioning refund, discount, cashback, or free delivery is blocked by a deterministic regex/policy filter before delivery.

## 3. Decision Table by Failure Reason

| `reason_code` | Primary Recovery Path | Secondary Path | Escalation / RTO Trigger |
|---|---|---|---|
| `CUSTOMER_NOT_REACHABLE` | Confirm availability & schedule `reattempt` (date + slot) | Update address if customer moved; `prepaid` if requested | 1 reminder → Voice call → Ops escalation |
| `ADDRESS_ISSUE` | Collect `line1` + `landmark` + serviceable `pincode` → `address` update | Schedule `reattempt` slot alongside address fix | Unserviceable pincode after 2 tries → Ops |
| `FUTURE_DELIVERY_REQUESTED` | Confirm exact date (0–3 days, non-Sunday) + `slot` → `reattempt` | If >3 days requested, explain 3-day window & escalate to ops | Customer refuses → `rto` |
| `CUSTOMER_REFUSED` | Clarify order (brand + item); offer `reattempt` if mistaken | If "never ordered" or firm refusal → confirm & write `rto` | Abusive → `close_politely` + Ops (no write-back) |
| `COD_NOT_READY` | Offer `prepaid` switch (`payment-mode`) | Offer `reattempt` when cash will be ready | Firm refusal → `rto` |
