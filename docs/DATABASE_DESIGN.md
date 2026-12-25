# Database Design (PostgreSQL / Supabase)

Designed to avoid redundancy while supporting multiple delivery attempts, multiple NDR events, duplicate event prevention, PII masking, STOP opt-outs, voice calls, pincode caching, shipment timelines, and full auditability.

## 1. Entity-Relationship Diagram

```mermaid
erDiagram
    customers ||--o{ shipments : places
    shipments ||--o{ delivery_attempts : has
    shipments ||--o{ ndr_events : generates
    ndr_events ||--|| recovery_cases : opens
    recovery_cases ||--o{ conversations : has
    conversations ||--o{ messages : contains
    recovery_cases ||--o{ agent_actions : executes
    recovery_cases ||--o{ voice_call_records : triggers
    recovery_cases ||--o{ tms_write_logs : writes
    shipments ||--o{ shipment_timeline_events : logs
    user_accounts ||--o{ audit_logs : performs

    customers {
        uuid id PK
        text phone_hash UK
        text phone_encrypted
        text phone_masked
        text name
        text preferred_language
        boolean opted_out
        timestamptz opted_out_at
    }
    shipments {
        uuid id PK
        text awb UK
        uuid customer_id FK
        text brand
        text payment_mode
        integer cod_amount
        jsonb current_address
        jsonb items
        text tms_status
    }
    ndr_events {
        uuid id PK
        text ndr_id UK
        uuid shipment_id FK
        text reason_code
        text courier_remark
        integer attempt_no
        timestamptz attempted_at
        text tms_status
    }
    recovery_cases {
        uuid id PK
        uuid ndr_event_id FK
        uuid shipment_id FK
        text state
        text outcome
        integer reminders_sent
        boolean human_takeover
        uuid assigned_user_id FK
        numeric estimated_ai_cost_inr
        timestamptz sla_due_at
        timestamptz resolved_at
    }
```

## 2. Core Tables & Constraints

| Table | Purpose & Key Columns | Indexes & Constraints |
|---|---|---|
| `customers` | `id (PK)`, `phone_hash (UK)`, `phone_encrypted`, `phone_masked` (`+91****1521`), `name`, `preferred_language`, `opted_out (bool)`, `opted_out_at` | `UNIQUE(phone_hash)`, `INDEX(opted_out)` |
| `shipments` | `id (PK)`, `awb (UK)`, `customer_id (FK)`, `brand`, `payment_mode`, `cod_amount`, `current_address (jsonb)`, `items (jsonb)`, `tms_status`, `last_synced_at` | `UNIQUE(awb)`, `INDEX(customer_id)`, `INDEX(brand)` |
| `delivery_attempts` | `id (PK)`, `shipment_id (FK)`, `attempt_no`, `status`, `courier_remark`, `attempted_at` | `UNIQUE(shipment_id, attempt_no)` |
| `ndr_events` | `id (PK)`, `ndr_id (UK)`, `shipment_id (FK)`, `reason_code`, `courier_remark`, `attempt_no`, `attempted_at`, `raw_payload (jsonb)` | `UNIQUE(ndr_id)` prevents duplicate ingestion |
| `recovery_cases` | `id (PK)`, `ndr_event_id (FK, UK)`, `shipment_id (FK)`, `state`, `outcome`, `reminders_sent (int, <=1)`, `human_takeover (bool)`, `assigned_user_id (FK)`, `estimated_ai_cost_inr`, `sla_due_at`, `resolved_at` | `UNIQUE(ndr_event_id)`, `INDEX(state)`, `INDEX(sla_due_at)` |
| `conversations` | `id (PK)`, `case_id (FK)`, `channel` (`whatsapp_sim`\|`whatsapp_live`), `detected_language`, `status`, `last_message_at` | `INDEX(case_id)` |
| `messages` | `id (PK)`, `conversation_id (FK)`, `sender_type` (`customer`\|`agent`\|`ops`\|`system`), `body`, `body_redacted`, `language`, `is_simulated (bool)`, `created_at` | `INDEX(conversation_id, created_at)` |
| `agent_actions` | `id (PK)`, `case_id (FK)`, `intent`, `tool_name`, `tool_input (jsonb)`, `tool_output (jsonb)`, `validation_passed (bool)`, `token_cost_inr`, `created_at` | `INDEX(case_id)` |
| `tms_write_logs` | `id (PK)`, `case_id (FK)`, `awb`, `endpoint`, `idempotency_key (UK)`, `request_payload (jsonb)`, `response_status`, `response_body (jsonb)`, `attempt_count`, `status` (`pending`\|`success`\|`failed`\|`reconciled`) | `UNIQUE(idempotency_key)`, `INDEX(case_id)` |
| `voice_call_records` | `id (PK)`, `case_id (FK)`, `provider`, `is_simulated (bool)`, `call_status`, `outcome`, `duration_sec`, `transcript_summary`, `created_at` | `INDEX(case_id)` |
| `pincode_serviceability` | `pincode (PK)`, `serviceable (bool)`, `tms_response (jsonb)`, `checked_at` | TTL cache (e.g., 24h) to save TMS rate limit |
| `shipment_timeline_events` | `id (PK)`, `shipment_id (FK)`, `case_id (FK)`, `event_type`, `actor`, `summary`, `metadata (jsonb)`, `occurred_at` | `INDEX(shipment_id, occurred_at)` |
| `user_accounts` | `id (PK, matches Supabase auth.users)`, `email`, `full_name`, `role` (`admin`\|`ops_agent`\|`viewer`) | `UNIQUE(email)` |
| `audit_logs` | `id (PK)`, `user_id (FK)`, `action`, `resource_type`, `resource_id`, `details (jsonb)`, `ip_address`, `created_at` | `INDEX(created_at DESC)`, `INDEX(user_id)` |

## 3. Four-Layer Idempotency & Deduplication Model
1. **Individual NDR Event Uniqueness (`ndr_events.ndr_id`)**: A single shipment (`shipments.awb`) can legitimately generate multiple NDR events across different delivery attempts (e.g., `attempt_no = 1` and `attempt_no = 2`). `ndr_events` allows multiple rows per `shipment_id` while enforcing `UNIQUE(ndr_id)` so each distinct NDR event is stored once.
2. **NDR Case Uniqueness (`recovery_cases.ndr_event_id`)**: Exactly one recovery workflow (`UNIQUE(ndr_event_id)`) is created per NDR event.
3. **Webhook & Poller Deduplication**: Both `POST /api/v1/webhooks/tms` and the `GET /v1/ndr` poller upsert `ndr_events` with `ON CONFLICT (ndr_id) DO NOTHING`, preventing duplicate processing of the same event without discarding new legitimate NDR events for the same AWB.
4. **TMS Write Idempotency (`tms_write_logs.idempotency_key`)**: Every outbound TMS mutation generates a deterministic `idempotency_key` (`UNIQUE`), ensuring retries on `5xx`/timeouts reuse the exact same `Idempotency-Key` header and never double-book couriers.

## 4. Supabase Credential Boundary & RLS Policy Design
- **`SUPABASE_SERVICE_ROLE_KEY` is strictly backend-only** (Express server `.env` only; never exposed to `frontend/` or `VITE_*` variables).
- **Frontend Auth**: Ops users sign in via Supabase Auth (`VITE_SUPABASE_ANON_KEY`) and send their JWT (`Authorization: Bearer <jwt>`) to the Express API.
- **RLS Policies**: Row Level Security is enabled on all 14 tables. The `anon` role has **zero** access. All mutations and PII-sensitive reads go through the Express backend after JWT verification and RBAC role checks (`admin`, `ops_agent`, `viewer`).
