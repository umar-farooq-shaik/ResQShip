# Workflow Automation Design

Designed to run reliably inside the Node.js modular monolith on free-tier hosting, with full crash recovery via PostgreSQL state.

## 1. Automated Recovery Lifecycle

```mermaid
flowchart LR
    NDR["NDR Created<br/>(Poll / Webhook)"] --> DEDUP{"Duplicate<br/>ndr_id?"}
    DEDUP -->|Yes| SKIP["Ignore"]
    DEDUP -->|No| ELIG{"Opted Out?"}
    ELIG -->|Yes| CLOSE["Skip Outreach"]
    ELIG -->|No| OUT["Send Initial Chat<br/>(Target < 30m SLA)"]
    OUT --> WAIT["Wait for Reply"]
    WAIT -->|Reply Received| AI["AI Agent + Engine"]
    WAIT -->|Timeout & reminders_sent == 0| REM["Send 1 Reminder"]
    REM --> WAIT2["Wait for Reply"]
    WAIT2 -->|Timeout & reminders_sent == 1| VOICE["Outbound Voice Adapter (B1)"]
    VOICE -->|Answered & Resolved| WB["TMS Write-Back"]
    VOICE -->|Failed / Unanswered| ESC["Escalate to Human Ops"]
```

## 2. Key Reliability Mechanisms
1. **DB-Backed Scheduler (Restart-Safe)**:
   - Instead of in-memory `setTimeout`s that vanish on free-tier restarts, `recovery_cases` stores `next_action_at` and `sla_due_at`.
   - A lightweight worker ticks every **30 seconds**, querying `WHERE next_action_at <= NOW()` and processing due reminders or voice escalations idempotently.
2. **TMS Poller + Webhook Hybrid**:
   - Poller runs every **60 seconds** (`GET /v1/ndr?status=open`), respecting the 28 req/min token bucket.
   - `POST /api/v1/webhooks/tms` processes real-time `ndr.created` events immediately; `UNIQUE(ndr_id)` guarantees zero duplicate cases.
3. **One-Reminder & STOP Enforcement**:
   - Atomic SQL update `SET reminders_sent = 1 WHERE id = $1 AND reminders_sent = 0` prevents double reminders even under concurrent ticks.
   - `customers.opted_out = true` is checked before **every** outbound chat or voice call.
