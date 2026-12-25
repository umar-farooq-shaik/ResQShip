-- ResQShip Phase 2 Migration: 001_init.sql
-- Creates all 14 core tables, constraints, indexes, and Row Level Security (RLS).

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. user_accounts (mirrors Supabase auth.users for RBAC)
CREATE TABLE IF NOT EXISTS user_accounts (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'ops_agent' CHECK (role IN ('admin', 'ops_agent', 'viewer')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. customers (PII protected; opted_out enforced globally)
CREATE TABLE IF NOT EXISTS customers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_hash TEXT NOT NULL UNIQUE,
    phone_encrypted TEXT NOT NULL,
    phone_masked TEXT NOT NULL,
    name TEXT NOT NULL,
    preferred_language TEXT CHECK (preferred_language IN ('en', 'hi', 'hinglish', 'ta')),
    opted_out BOOLEAN NOT NULL DEFAULT FALSE,
    opted_out_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_customers_opted_out ON customers (opted_out);

-- 3. shipments (1 row per unique AWB)
CREATE TABLE IF NOT EXISTS shipments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    awb TEXT NOT NULL UNIQUE,
    customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
    brand TEXT NOT NULL,
    payment_mode TEXT NOT NULL DEFAULT 'COD' CHECK (payment_mode IN ('COD', 'PREPAID')),
    cod_amount INTEGER NOT NULL DEFAULT 0 CHECK (cod_amount >= 0),
    current_address JSONB NOT NULL,
    items JSONB NOT NULL DEFAULT '[]'::jsonb,
    tms_status TEXT NOT NULL DEFAULT 'NDR',
    last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_shipments_customer_id ON shipments (customer_id);
CREATE INDEX IF NOT EXISTS idx_shipments_brand ON shipments (brand);

-- 4. delivery_attempts (multiple attempts per shipment)
CREATE TABLE IF NOT EXISTS delivery_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shipment_id UUID NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
    status TEXT NOT NULL DEFAULT 'FAILED',
    courier_remark TEXT,
    attempted_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (shipment_id, attempt_no)
);

-- 5. ndr_events (individual event uniqueness by ndr_id; allows multiple NDRs per shipment)
CREATE TABLE IF NOT EXISTS ndr_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ndr_id TEXT NOT NULL UNIQUE,
    shipment_id UUID NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    reason_code TEXT NOT NULL CHECK (reason_code IN (
        'CUSTOMER_NOT_REACHABLE',
        'ADDRESS_ISSUE',
        'FUTURE_DELIVERY_REQUESTED',
        'CUSTOMER_REFUSED',
        'COD_NOT_READY'
    )),
    courier_remark TEXT,
    attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
    attempted_at TIMESTAMPTZ NOT NULL,
    tms_status TEXT NOT NULL DEFAULT 'open',
    raw_payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ndr_events_shipment_id ON ndr_events (shipment_id);
CREATE INDEX IF NOT EXISTS idx_ndr_events_reason_code ON ndr_events (reason_code);

-- 6. recovery_cases (1-to-1 with ndr_events via UNIQUE ndr_event_id)
CREATE TABLE IF NOT EXISTS recovery_cases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ndr_event_id UUID NOT NULL UNIQUE REFERENCES ndr_events(id) ON DELETE CASCADE,
    shipment_id UUID NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    state TEXT NOT NULL DEFAULT 'NEW' CHECK (state IN (
        'NEW', 'OUTREACH_QUEUED', 'AWAITING_CUSTOMER', 'REMINDER_SENT',
        'VOICE_QUEUED', 'VOICE_ATTEMPTED', 'AWAITING_CONFIRMATION',
        'WRITEBACK_PENDING', 'RESCUED', 'CONFIRMED_RTO', 'OPTED_OUT', 'ESCALATED_TO_HUMAN'
    )),
    outcome TEXT CHECK (outcome IN (
        'reattempt', 'address_update', 'prepaid', 'rto', 'opt_out',
        'close_politely', 'escalated', 'no_reply'
    )),
    reminders_sent INTEGER NOT NULL DEFAULT 0 CHECK (reminders_sent >= 0 AND reminders_sent <= 1),
    human_takeover BOOLEAN NOT NULL DEFAULT FALSE,
    assigned_user_id UUID REFERENCES user_accounts(id) ON DELETE SET NULL,
    estimated_ai_cost_inr NUMERIC(10, 4) NOT NULL DEFAULT 0,
    sla_due_at TIMESTAMPTZ NOT NULL,
    next_action_at TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_recovery_cases_state ON recovery_cases (state);
CREATE INDEX IF NOT EXISTS idx_recovery_cases_sla_due_at ON recovery_cases (sla_due_at);
CREATE INDEX IF NOT EXISTS idx_recovery_cases_next_action_at ON recovery_cases (next_action_at);

-- 7. conversations
CREATE TABLE IF NOT EXISTS conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id UUID NOT NULL REFERENCES recovery_cases(id) ON DELETE CASCADE,
    channel TEXT NOT NULL DEFAULT 'whatsapp_sim' CHECK (channel IN ('whatsapp_sim', 'whatsapp_live')),
    detected_language TEXT NOT NULL DEFAULT 'en' CHECK (detected_language IN ('en', 'hi', 'hinglish', 'ta')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'opted_out', 'human_takeover')),
    last_message_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_conversations_case_id ON conversations (case_id);

-- 8. messages
CREATE TABLE IF NOT EXISTS messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_type TEXT NOT NULL CHECK (sender_type IN ('customer', 'agent', 'ops', 'system')),
    body TEXT NOT NULL,
    body_redacted TEXT NOT NULL,
    language TEXT CHECK (language IN ('en', 'hi', 'hinglish', 'ta')),
    is_simulated BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages (conversation_id, created_at);

-- 9. agent_actions
CREATE TABLE IF NOT EXISTS agent_actions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id UUID NOT NULL REFERENCES recovery_cases(id) ON DELETE CASCADE,
    intent TEXT NOT NULL,
    tool_name TEXT,
    tool_input JSONB,
    tool_output JSONB,
    validation_passed BOOLEAN NOT NULL DEFAULT TRUE,
    token_cost_inr NUMERIC(10, 4) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_agent_actions_case_id ON agent_actions (case_id);

-- 10. tms_write_logs (idempotent write-back tracking)
CREATE TABLE IF NOT EXISTS tms_write_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id UUID REFERENCES recovery_cases(id) ON DELETE SET NULL,
    awb TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    request_payload JSONB NOT NULL,
    response_status INTEGER,
    response_body JSONB,
    attempt_count INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'success', 'failed', 'reconciled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tms_write_logs_case_id ON tms_write_logs (case_id);

-- 11. voice_call_records (B1)
CREATE TABLE IF NOT EXISTS voice_call_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id UUID NOT NULL REFERENCES recovery_cases(id) ON DELETE CASCADE,
    provider TEXT NOT NULL DEFAULT 'simulated',
    is_simulated BOOLEAN NOT NULL DEFAULT TRUE,
    call_status TEXT NOT NULL DEFAULT 'queued' CHECK (call_status IN (
        'queued', 'ringing', 'in_progress', 'completed', 'no_answer', 'failed'
    )),
    outcome TEXT,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    transcript_summary TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_voice_call_records_case_id ON voice_call_records (case_id);

-- 12. pincode_serviceability (B2 cache)
CREATE TABLE IF NOT EXISTS pincode_serviceability (
    pincode TEXT PRIMARY KEY CHECK (pincode ~ '^[1-9][0-9]{5}$'),
    valid BOOLEAN NOT NULL,
    serviceable BOOLEAN NOT NULL,
    tms_response JSONB NOT NULL,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. shipment_timeline_events (M4)
CREATE TABLE IF NOT EXISTS shipment_timeline_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shipment_id UUID NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    case_id UUID REFERENCES recovery_cases(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL,
    actor TEXT NOT NULL,
    summary TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_timeline_shipment_occurred ON shipment_timeline_events (shipment_id, occurred_at);

-- 14. audit_logs (M6)
CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES user_accounts(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC);

-- ==============================================================================
-- Row Level Security (RLS)
-- Backend uses SUPABASE_SERVICE_ROLE_KEY (bypasses RLS) after JWT + RBAC checks.
-- Public/anon role has ZERO access to all tables.
-- ==============================================================================
ALTER TABLE user_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ndr_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tms_write_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE voice_call_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE pincode_serviceability ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_timeline_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users to read their own user_accounts row only
CREATE POLICY "Users can read own account" ON user_accounts
    FOR SELECT TO authenticated
    USING (auth.uid() = id);
