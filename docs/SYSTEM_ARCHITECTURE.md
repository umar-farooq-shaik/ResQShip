# System Architecture

ResQShip is designed as a **Modular Monolith** with strict separation between external integrations (TMS, LLM, Messaging, Voice), deterministic business rules, and the operations UI.

```mermaid
flowchart TB
    subgraph External["External Systems"]
        TMS["Dellivery TMS Sandbox<br/>(30 req/min, flaky 5xx)"]
        GEMINI["Google Gemini API<br/>(PII-Redacted Context)"]
        WA["WhatsApp / Simulator UI"]
        VOICE["Voice Provider Adapter<br/>(Simulated / PSTN)"]
    end

    subgraph Backend["ResQShip Backend (Node.js + Express Modular Monolith)"]
        direction TB
        INGEST["TMS Sync & Webhook Receiver<br/>(Poll + Dedup + Rate Limiter)"]
        ENGINE["NDR Business Rules Engine<br/>(Deterministic Validation & State Machine)"]
        AGENT["AI Rescue Agent Orchestrator<br/>(PII Redactor + Language + Tools)"]
        WF["Workflow & SLA Scheduler<br/>(30m SLA, 1-Reminder, Voice Escalation)"]
        WRITEBACK["TMS Write-Back Service<br/>(Idempotency-Key + Retry + Reconcile)"]
        API["Internal REST API<br/>(Auth, Cases, Chat, Analytics, Audit)"]
    end

    subgraph Data["Supabase (PostgreSQL + Auth + RLS)"]
        DB[("PostgreSQL<br/>Shipments, NDRs, Cases,<br/>Conversations, Timelines, Audit")]
    end

    subgraph Frontend["Operations Console (React + Vite + Tailwind + shadcn/ui)"]
        OPS["13-Screen Ops Console +<br/>WhatsApp Customer Simulator"]
    end

    TMS <-->|"GET /ndr, /shipments, /pincodes<br/>POST /reattempt, /address, /prepaid, /rto, /opt-out"| INGEST
    WRITEBACK --> TMS
    INGEST --> ENGINE
    WA <-->|"Inbound/Outbound Messages"| API
    API --> ENGINE
    ENGINE <--> AGENT
    AGENT <-->|"Redacted Prompts + Structured JSON"| GEMINI
    ENGINE --> WRITEBACK
    WF --> ENGINE
    WF --> VOICE
    API <--> DB
    OPS <-->|"HTTPS + JWT"| API
```

## Key Architectural Boundaries
1. **TMS Isolation**: Only `backend/src/tms/` communicates with `https://d2fx6o52qv8n2b.cloudfront.net`. All other modules interact with internal domain services.
2. **Deterministic Gatekeeper**: The AI Agent never writes to PostgreSQL or TMS directly; it proposes a structured action that `NDR Business Engine` validates before execution.
3. **PII Firewall**: `PiiRedactor` strips customer phone numbers, full names, and street addresses before any LLM call and restores/resolves tokens only inside the backend.
4. **Provider Adapters**: `MessagingProvider` and `VoiceProvider` are interface-driven so simulated demo channels and production providers share identical workflow state transitions.
