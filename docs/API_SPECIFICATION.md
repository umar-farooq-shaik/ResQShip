# Internal REST API Specification

All internal endpoints live under `/api/v1/*` and are strictly separated from external Dellivery TMS endpoints. Protected routes require a valid **Supabase JWT** (`Authorization: Bearer <jwt>`).

## 1. Endpoints Overview

| Domain | Method & Path | Purpose | Auth / Role |
|---|---|---|---|
| **Auth** | `GET /api/v1/auth/me` | Return current ops user profile & role | Authenticated |
| **Dashboard** | `GET /api/v1/dashboard/summary` | Live KPIs (total NDRs, rescued, RTO prevented, savings ₹, cost/rescue, SLA compliance) | Authenticated |
| **Shipments** | `GET /api/v1/shipments` | Paginated shipments with search (`awb`, `brand`, `city`) | Authenticated |
| **Shipments** | `GET /api/v1/shipments/:awb` | Full shipment, NDRs, recovery case, and chronological timeline | Authenticated |
| **NDR Cases** | `GET /api/v1/cases` | Filterable NDR cases (`state`, `reason_code`, `brand`, `language`, `human_takeover`) | Authenticated |
| **NDR Cases** | `POST /api/v1/cases/:id/takeover` | Toggle human takeover (`{ "active": true/false }`) | `ops_agent`, `admin` |
| **NDR Cases** | `POST /api/v1/cases/:id/manual-action` | Ops manual override (`reattempt` / `address` / `prepaid` / `rto` / `opt-out`) | `ops_agent`, `admin` |
| **Conversations** | `GET /api/v1/cases/:id/messages` | Fetch conversation messages (PII masked for `viewer` role) | Authenticated |
| **Conversations** | `POST /api/v1/cases/:id/messages` | Send ops message (when in human takeover) | `ops_agent`, `admin` |
| **Simulator** | `POST /api/v1/simulator/customer-reply` | Submit simulated customer WhatsApp reply & trigger AI Agent | `ops_agent`, `admin` |
| **AI Agent** | `GET /api/v1/agent/actions` | Recent AI agent decisions, tool calls, and token costs | Authenticated |
| **TMS Sync** | `POST /api/v1/tms/sync` | Trigger manual incremental poll of `GET /v1/ndr` | `admin`, `ops_agent` |
| **TMS Sync** | `POST /api/v1/tms/sandbox-ndr` | Create fresh test NDR via `POST /v1/sandbox/ndr` | `admin`, `ops_agent` |
| **TMS Webhook** | `POST /api/v1/webhooks/tms` | Receive `ndr.created` webhook from Dellivery TMS | Webhook secret |
| **Voice (B1)** | `POST /api/v1/cases/:id/voice-call` | Trigger outbound voice call adapter & log outcome | `ops_agent`, `admin` |
| **Pincode (B2)** | `GET /api/v1/pincodes/:pincode` | Validate & check serviceability (cached + TMS) | Authenticated |
| **Workflows** | `GET /api/v1/workflows/status` | Active poller, SLA queue, and retry job statuses | Authenticated |
| **Analytics** | `GET /api/v1/analytics/overview` | Reason distribution, language split, recovery & voice rates | Authenticated |
| **Audit Logs** | `GET /api/v1/audit-logs` | Paginated security & operational audit trail | `admin` |

## 2. Standard Error Envelope
```json
{
  "error": {
    "code": "INVALID_PINCODE",
    "message": "Pincode 41102 is invalid or unserviceable.",
    "details": { "pincode": "41102" }
  }
}
```
- `400` Validation Error (Zod) | `401` Unauthorized | `403` Forbidden (RBAC / Opted-out) | `409` Duplicate / Idempotency Conflict | `429` Rate Limit | `502` Upstream TMS Failure.
