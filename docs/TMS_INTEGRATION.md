# Dellivery TMS Integration Architecture

**Base URL**: `https://d2fx6o52qv8n2b.cloudfront.net`
**Source**: Inspected directly from `GET /` on `https://d2fx6o52qv8n2b.cloudfront.net/`.

## 1. Authentication & Tenant Setup
- **Endpoint**: `POST /v1/sandbox/tenants` with `{"name": "<tenant_name>"}`
- **Auth Header**: `Authorization: Bearer <api_key>`
- **Key Storage**: Stored strictly in environment variable `TMS_API_KEY` (never committed to Git or logged).
- **Seeding Behaviour**: Each tenant key receives its own isolated copy of the 2,000 NDR events with its own AWB/NDR ID prefix and fresh attempt timestamps.

## 2. Documented Endpoints

| Method | Path | Purpose | Notes |
|---|---|---|---|
| `POST` | `/v1/sandbox/tenants` | Create sandbox tenant & API key | One-time setup |
| `GET` | `/v1/ndr?status=open\|closed&page=1&per_page=50` | Paginated NDR feed (`next_page` is `null` at end); supports `?awb=` | Primary sync source |
| `GET` | `/v1/shipments/{awb}` | Fetch shipment details, status, and timeline | Used for enrichment & write reconciliation |
| `POST` | `/v1/shipments/{awb}/reattempt` | Schedule re-attempt: `{"date":"YYYY-MM-DD","slot":"morning\|afternoon\|evening","note"}` | Today to +3 days (IST), no Sundays |
| `POST` | `/v1/shipments/{awb}/address` | Update address: `{"line1","landmark","city","pincode"}` | Must check pincode serviceability first |
| `POST` | `/v1/shipments/{awb}/payment-mode` | Switch COD to prepaid: `{"mode":"prepaid"}` | Triggers TMS payment link |
| `POST` | `/v1/shipments/{awb}/rto` | Confirm RTO: `{"reason"}` | For confirmed refusal / never ordered |
| `POST` | `/v1/shipments/{awb}/opt-out` | Record customer opt-out: `{}` | Mandatory on `STOP` |
| `GET` | `/v1/pincodes/{pincode}` | Check pincode serviceability | Required before address write |
| `POST` | `/v1/webhooks` | Register webhook `{"url"}` for `ndr.created` | Drops events sometimes; supplement with polling |
| `POST` | `/v1/sandbox/ndr` | Create fresh NDR `{"reason_code","language","customer_name"}` | For live demo & testing |

## 3. Reliability, Global Rate Limiting & Idempotency Design
1. **Global Singleton Rate Limiter (`TmsRateLimiter`)**:
   - **All** outbound TMS HTTP calls across the entire backend (background NDR polling, shipment detail fetches, pincode lookups, all 5 write-back endpoints, and sandbox NDR creation) **must** pass through a single shared `TmsRateLimiter` instance in `backend/src/tms/client.js`. No module may call the TMS URL directly.
   - Hard cap of **28 requests/minute** globally (safety margin under the 30 req/min per-key limit), with priority lanes: **High** (interactive writes & pincode checks) > **Medium** (shipment detail fetches) > **Low** (background NDR polling).
   - On `HTTP 429`, pause the global queue for the `Retry-After` duration before releasing subsequent requests.
2. **Retry & Backoff (`retryWithBackoff`)**:
   - Retry on `5xx` and network timeouts: 3 attempts with exponential backoff + jitter (`500ms`, `1500ms`, `4000ms`).
3. **Idempotency & Lost-Successful-Write Recovery**:
   - Every `POST /v1/shipments/{awb}/*` request generates a deterministic `Idempotency-Key` stored in `tms_write_logs` (e.g., `resq_<case_id>_<action>_<attempt_hash>`).
   - If a write times out or returns `5xx` after potentially succeeding on the TMS server:
     1. Retry with the **exact same `Idempotency-Key`**.
     2. If still ambiguous, call `GET /v1/shipments/{awb}` to inspect the TMS timeline and reconcile whether the update was already applied before marking `FAILED`.

## 4. Unresolved Questions (From Docs Inspection)
- Exact JSON response schema of `GET /v1/pincodes/{pincode}` (e.g., `serviceable: boolean`, `city`, `state`) and `GET /v1/shipments/{awb}` will be verified on first sandbox read in Phase 2.
- Exact `429 Retry-After` unit (seconds vs HTTP-date) will be handled defensively for both formats.
