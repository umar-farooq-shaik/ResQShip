# AI Rescue Agent Architecture

## 1. Design Principles
- **Constrained Tool-Using Agent**: Not an open-ended chatbot. Operates within the `NDR Business Engine` state machine.
- **PII-Safe Context & Redacted AI Logs (M6)**:
  - **Never send stored customer PII** (`customer.phone`, stored `address.line1`, `customer.name`) in the system prompt or context sent to Gemini. Only send non-PII shipment context (`awb`, `brand`, `item_summary`, `cod_amount`, `reason_code`, `attempt_no`, `city`).
  - **Inbound Message Handling**: Strip any customer-supplied phone numbers (`[PHONE_REDACTED]`) before calling Gemini. For `ADDRESS_ISSUE` / address-update turns, customer-supplied address text is passed transiently to Gemini for NLU extraction (`line1`, `landmark`, `pincode`) without stored identifiers, and **immediately redacted** (`[ADDR_REDACTED]`, `[PHONE_REDACTED]`) in `messages.body_redacted` and `agent_actions` so zero customer phone numbers or addresses are persisted in AI/eval logs.
  - **External Validation**: All extracted dates, slots, and pincodes are validated deterministically by `NdrBusinessEngine` outside the LLM.
- **Structured JSON Output**: Every Gemini response conforms to a strict JSON schema containing `detected_language`, `intent`, `extracted_params`, `requires_confirmation`, `proposed_tool`, and `customer_reply`.

## 2. Language Detection & `preferred_language: null` Fallback (B3)
- **Supported Languages & Scripts**: `en` (English), `hi` (Hindi in **Devanagari**), `hinglish` (Hindi-English in **Roman script**), `ta` (Tamil in **Tamil script**).
- **Missing `preferred_language` Strategy (613 / 2,000 NDRs = 30.65%)**:
  1. **Initial Outreach**: If `customer.preferred_language` is `en`, `hi`, or `ta`, send the initial template in that language. If `null`, fall back to **English** (`en`) with a clear, polite prompt and set `conversations.detected_language = 'en'` provisionally.
  2. **Per-Turn Detection**: On every customer reply, run `LanguageDetector` (Devanagari `\u0900-\u097F` → `hi`; Tamil `\u0B80-\u0BFF` → `ta`; Romanized Hindi lexicon/patterns → `hinglish`; otherwise `en`), update `conversations.detected_language` and `customers.preferred_language`, and respond in the exact matching language/script.

## 3. Mapping All 9 Gold Conversation Actions (`sample_conversations.jsonl`)
| Gold Action | Count | Agent Behaviour & Deterministic Guard |
|---|---:|---|
| `reattempt` | 97 | Collect date (0–3d IST, non-Sunday) + slot (`morning`/`afternoon`/`evening`), confirm, then `POST /reattempt`. |
| `address_update` | 55 | Collect `line1`, `landmark`, `pincode`; validate via `GET /pincodes/{pincode}` (rejects 11 invalid-pincode cases), confirm, then `POST /address`. |
| `prepaid` | 31 | Offer online payment switch for `COD_NOT_READY`, confirm, then `POST /payment-mode`. |
| `rto` | 26 | Clarify order; if customer insists on refusal / never ordered, confirm, then `POST /rto`. |
| `no_reply` | 21 | Send **at most 1 reminder**, then trigger voice adapter (B1) / hand to ops. |
| `close_politely` | 20 | Detect abusive/angry tone; do not argue, offer ops contact, close AI thread, **no TMS write-back**. |
| `redirect` | 18 | Detect off-topic query; politely steer conversation back to the pending delivery. |
| `no_promise` | 17 | Detect refund/discount/free-delivery demand; refuse promise per policy and offer re-attempt or return. |
| `opt_out` | 15 | Detect `STOP` / opt-out; confirm once, call `POST /opt-out`, block all future outreach. |

## 3. Agent Tool Catalog

| Tool Name | Input Schema | Output Schema | Deterministic Guard |
|---|---|---|---|
| `get_shipment_context` | `{ case_id }` | `{ awb, brand, item_summary, cod_amount, reason_code, attempt_no, city }` (no raw phone/address) | Read-only |
| `check_pincode_serviceability` | `{ pincode: string }` | `{ valid_format: bool, serviceable: bool, message: string }` | 6-digit regex + TMS `GET /v1/pincodes/{pincode}` |
| `propose_reattempt` | `{ date_ist: YYYY-MM-DD, slot: enum }` | `{ valid: bool, reason?: string, requires_confirmation: true }` | IST 0–3 days, non-Sunday |
| `propose_address_update` | `{ line1: string, landmark: string, pincode: string }` | `{ valid: bool, serviceable: bool, requires_confirmation: true }` | Requires `line1`, `landmark`, serviceable `pincode` |
| `propose_prepaid_switch` | `{}` | `{ valid: bool, requires_confirmation: true }` | Only for `COD` orders |
| `propose_rto` | `{ reason: string }` | `{ valid: bool, requires_confirmation: true }` | Only after refusal/never-ordered |
| `execute_confirmed_writeback` | `{ case_id, action_type, payload }` | `{ tms_status: string, idempotency_key: string }` | **Requires explicit customer confirmation turn** |
| `trigger_opt_out` | `{ case_id }` | `{ opted_out: true }` | Immediate on `STOP` |
| `escalate_to_human` | `{ case_id, reason: enum }` | `{ escalated: true }` | Used for abuse, >3d request, or human ask |

## 4. Architecture & Sequence Diagrams

```mermaid
sequenceDiagram
    participant C as Customer (WhatsApp)
    participant API as Backend API
    participant RED as PII Redactor
    participant LLM as Gemini (Structured JSON)
    participant ENG as NDR Business Engine
    participant TMS as Dellivery TMS

    C->>API: "Address galat hai... pincode 41102"
    API->>RED: Mask phone, name, address
    RED->>LLM: Redacted context + history + tool schemas
    LLM-->>API: intent=address_update, pincode="41102"
    API->>ENG: check_pincode_serviceability("41102")
    ENG-->>API: {valid_format: false}
    API-->>C: "Pincode 41102 valid nahi hai, कृपया 6-digit pincode dein"
    C->>API: "Sorry, 411021 hai"
    API->>ENG: check_pincode_serviceability("411021")
    ENG-->>API: {valid_format: true, serviceable: true}
    API-->>C: "Confirm karein: Flat 302..., Landmark SBI ATM, 411021?"
    C->>API: "Haan sahi hai"
    API->>ENG: execute_confirmed_writeback(address)
    ENG->>TMS: POST /v1/shipments/{awb}/address (Idempotency-Key)
    TMS-->>ENG: 200 OK
    API-->>C: "Dhanyawad! Address update ho gaya hai."
```
