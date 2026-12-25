# Security & Reliability Architecture

## 1. Security Controls (M6)
1. **Authentication & RBAC**: Supabase Auth JWT verified on all `/api/v1/*` routes. Roles: `admin`, `ops_agent`, `viewer`. Only `admin` and `ops_agent` can trigger human takeover, manual TMS writes, or unmask PII.
2. **Credential Boundary & Row Level Security (RLS)**:
   - `SUPABASE_SERVICE_ROLE_KEY` is **backend-only** (never bundled in `frontend/`).
   - RLS is enabled on all 14 PostgreSQL tables: `anon` has **zero** access; `authenticated` direct client access is denied/restricted, routing all application data access through the Express RBAC layer.
3. **PII Redaction Firewall (M6)**:
   - Stored `customer.phone`, `customer.name`, and stored `address.line1` are **never** sent in LLM prompts/context.
   - Customer-supplied phone numbers are stripped (`[PHONE_REDACTED]`) before calling Gemini.
   - Customer-supplied address corrections (`ADDRESS_ISSUE` turns) are parsed transiently by Gemini without stored identifiers, then persisted in `messages.body_redacted` and `agent_actions` with street/house-line addresses and phone numbers masked (`[ADDR_REDACTED]`, `[PHONE_REDACTED]`) so **zero customer phone numbers or addresses appear in AI/eval logs**.
   - UI displays `phone_masked` (`+91****1521`) by default; unmasking requires `ops_agent`/`admin` role and writes an `audit_logs` entry.
4. **STOP Opt-Out Enforcement**: Checked at database + messaging + voice layers. Once `opted_out = true`, all outbound sends return `403 OPTED_OUT` and TMS `/opt-out` is called.
5. **No-Promise Policy Filter**: Deterministic post-check on AI responses blocks words/patterns promising refunds, discounts, cashback, or free shipping.
6. **Secret Management**: `TMS_API_KEY`, `GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY` stored in `.env` (gitignored), never in frontend bundle or docs.
7. **API Validation & Rate Limiting**: Zod schemas on all request bodies; `express-rate-limit` on public/webhook/simulator endpoints.

## 2. Reliability & Analytics Integrity
- **Idempotent TMS Writes**: Deterministic `Idempotency-Key` + `GET /v1/shipments/{awb}` reconciliation on ambiguous `5xx`/timeouts.
- **Real Metrics Only**:
  - `Recovery Rate` = `RESCUED / (Total Closed Cases)`
  - `RTO Prevention Rate` = `RESCUED / Total NDR Cases`
  - `Estimated RTO Cost Savings` = `RESCUED × ₹175` (midpoint of ₹150–₹200 source range; displayed with exact formula)
  - `Cost per Rescued Shipment` = `SUM(agent_actions.token_cost_inr + messaging_cost + voice_cost) / RESCUED`
  - `Median Resolution Time` = `PERCENTILE_CONT(0.5)` of `(resolved_at - ndr_events.attempted_at)`
