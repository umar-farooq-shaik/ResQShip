# Dellivery NDR Rescue Challenge — Source Rules & Scope

> **Source**: [client_brief.md](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/client_brief.md), [kickoff_transcript.md](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/kickoff_transcript.md), [README.md](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/README.md), and user-provided challenge rules.

## 1. Challenge Identity
- **Challenge Name**: Dellivery NDR rescue: pilot pack (v1.1) (India AI Open, Round 2, FDE Build)
- **Role**: Forward Deployed Engineer (solo developer, 5-day placement)
- **Deadline**: Sunday, 27 December 2026, 11:59 PM IST
- **Budget**: ₹0 (free-tier services and provided TMS sandbox only)

## 2. Original Business Context (From Source Material)
- Dellivery serves ~2,000 D2C brands.
- ~18% of Cash-on-Delivery (COD) shipments fail on the first delivery attempt (Non-Delivery Report / NDR).
- A 40-person NDR desk in Gurugram currently calls customers from a spreadsheet, reaching ~35% of customers—often after the courier has already marked the shipment for Return-to-Origin (RTO).
- Each RTO costs the brand **INR 150 to 200** in two-way freight.
- **4-Week Pilot Targets**:
  - Reduce RTO rate on pilot brands from **31% to below 24%**.
  - Achieve **re-attempt success above 70%**.
  - Achieve **median time to resolve under 2 hours**.
  - Cost per rescued shipment **under ₹10** (Ritu: *"If it's more than ten rupees I need a story for finance"*).

## 3. Original Pilot Goals & Constraints
1. **Speed & Channel**: Reach every NDR customer within **30 minutes** of the failed attempt, on chat, in their language (**English, Hindi, Hinglish, Tamil**).
2. **Actionable Recovery**: Fix what can be fixed — a new delivery slot, a corrected address (house number, landmark, serviceable pincode), or paying online instead of cash (prepaid switch).
3. **TMS Write-Back**: Write outcomes into the Dellivery TMS so the courier app reflects them on the next run.
4. **Ops Console**: Let the NDR desk see every conversation, take over any conversation, and monitor rescued shipments and cost per rescued shipment.
5. **Re-attempt Rules**: Today to 3 days ahead (IST), **no Sundays**, slots: `morning`, `afternoon`, `evening`.
6. **TMS Reliability**: Sandbox is slow, rate-limited to **30 requests/min per key**, returns random **HTTP 500s**, and webhooks drop events (must poll `GET /v1/ndr`). Must send `Idempotency-Key` on writes to prevent double-booking couriers.
7. **Pincode Check**: Must validate pincode via `GET /v1/pincodes/{pincode}` before writing an address update.
8. **Legal & Brand Safety**:
   - **No customer phone numbers or addresses in third-party AI logs** (e.g., LLM prompts/logs).
   - **STOP opt-out**: Call `POST /v1/shipments/{awb}/opt-out` and never message the customer again.
   - **No unauthorized promises**: Never promise refunds, discounts, or free delivery.
   - **One reminder rule**: At most **one reminder** on no-reply, then hand over to the ops team.
   - **Abusive customers**: End politely without arguing, offer ops contact, no TMS write-back.
   - **"Never ordered this"**: If customer insists, mark RTO (`POST /v1/shipments/{awb}/rto`); do not argue.

## 4. Evaluation & Submission Rules
- **Solo submission** within the 5-day challenge window.
- **Any suitable technology stack and AI coding tools permitted**.
- **Live application link** is evaluated.
- **AI walkthrough**: Approximately **20 minutes**.
- **Public GitHub repository**: Must follow the challenge's repository creation/unlock rules (keep repo clean, no exposed API keys or credentials).
- **Eval Harness**: Pilot Pack includes `sample_conversations.jsonl` (300 gold-labeled conversations) to benchmark agent accuracy.

> **Note on Source Gaps**: The Pilot Pack v1.1 (`1797841775583-dellivery_pack_v1.1/`) contains all 5 expected files (`README.md`, `client_brief.md`, `kickoff_transcript.md`, `ndr_events.jsonl`, `sample_conversations.jsonl`), and the TMS sandbox (`https://d2fx6o52qv8n2b.cloudfront.net/`) is live and documented. Exact GitHub repository unlock instructions are external to the Pilot Pack and should be confirmed on the challenge portal before submission.
