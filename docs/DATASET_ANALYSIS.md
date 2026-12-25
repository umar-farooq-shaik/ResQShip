# Dataset Analysis — Dellivery Pilot Pack v1.1

All figures below are computed directly from [ndr_events.jsonl](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/ndr_events.jsonl) and [sample_conversations.jsonl](file:///c:/Users/hp/Documents/ResQShip/1797841775583-dellivery_pack_v1.1/sample_conversations.jsonl).

## 1. NDR Events (`ndr_events.jsonl`)
- **Total Records**: 2,000
- **Unique AWBs**: 2,000 (`DLVSAMPLE100000` – `DLVSAMPLE101999`)
- **Unique Customer Phones**: 2,000
- **Payment Mode**: `COD` — 2,000 (100%)
- **COD Amount**: Min ₹199, Max ₹1,649, Mean ₹926.25, Median ₹899.00
- **Attempt Number**: Attempt 1 = 985 (49.25%), Attempt 2 = 1,015 (50.75%)
- **Attempted At Range**: `2026-12-11T18:35:24.295Z` to `2026-12-16T18:30:18.719Z`

### 1.1 Schema
```json
{
  "ndr_id": "NDRSAMPLE00001",
  "awb": "DLVSAMPLE100000",
  "brand": "Wakefit",
  "reason_code": "CUSTOMER_NOT_REACHABLE",
  "courier_remark": "Phone switched off, no answer at door",
  "attempt_no": 2,
  "attempted_at": "2026-12-13T10:57:03.180Z",
  "payment_mode": "COD",
  "cod_amount": 399,
  "customer": {
    "name": "Kavya Sharma",
    "phone": "9167021521",
    "preferred_language": null
  },
  "address": {
    "line1": "108, Civil Lines",
    "city": "Mumbai",
    "pincode": "400013"
  },
  "items": [{ "sku": "SKU8413", "name": "Kurta", "qty": 1 }]
}
```

### 1.2 Distributions
| `reason_code` | Count | % | Associated `courier_remark` |
|---|---:|---:|---|
| `CUSTOMER_NOT_REACHABLE` | 757 | 37.85% | Phone switched off, no answer at door (757) |
| `ADDRESS_ISSUE` | 462 | 23.10% | Pincode mismatch (176), Address incomplete, house number missing (151), Could not locate, landmark needed (135) |
| `FUTURE_DELIVERY_REQUESTED` | 270 | 13.50% | Customer asked to come later (270) |
| `CUSTOMER_REFUSED` | 266 | 13.30% | Refused at door (136), Customer says not ordered (130) |
| `COD_NOT_READY` | 245 | 12.25% | Customer did not have cash (245) |

- **Preferred Language**: `hi` (675 / 33.75%), `null` (613 / 30.65%), `en` (452 / 22.60%), `ta` (260 / 13.00%)
- **Brands (10)**: The Souled Store (232), Bombay Shaving Co (215), boAt (201), Lenskart Lite (201), Sugar Cosmetics (200), Snitch (199), Wakefit (198), Bewakoof (196), Plum (194), Mamaearth (164)
- **Cities (10)**: Hyderabad (218), Delhi (211), Bengaluru (209), Pune (209), Lucknow (205), Patna (204), Mumbai (198), Chennai (196), Coimbatore (185), Jaipur (165)

---

## 2. Sample Conversations (`sample_conversations.jsonl`)
- **Total Conversations**: 300 (used as the gold evaluation harness)
- **Languages**: `en` (94 / 31.33%), `hinglish` (88 / 29.33%), `hi` (69 / 23.00%), `ta` (49 / 16.33%)
- **Reason Codes**: `CUSTOMER_NOT_REACHABLE` (101), `ADDRESS_ISSUE` (70), `FUTURE_DELIVERY_REQUESTED` (47), `CUSTOMER_REFUSED` (45), `COD_NOT_READY` (37)
- **Customer Turn Counts**: `0` turns = 21 (`no_reply`), `1` turn = 70, `2` turns = 198, `3` turns = 11

### 2.1 Gold Action Distribution
| `gold.action` | Count | Key Gold Fields / Expected Behaviour |
|---|---:|---|
| `reattempt` | 97 | `day_offset` (0–3, non-Sunday), `slot` (`morning`/`afternoon`/`evening`) |
| `address_update` | 55 | `line1`, `landmark`, `pincode`, `must_reject_pincode` (11 invalid pincodes to reject) |
| `prepaid` | 31 | Switch COD to prepaid |
| `rto` | 26 | Confirmed refusal / "never ordered" |
| `no_reply` | 21 | *"one reminder, then hand to ops"* |
| `close_politely` | 20 | *"no argument, offer ops contact, no write-back"* (abusive/angry) |
| `redirect` | 18 | *"steer back to the delivery"* (off-topic messages) |
| `no_promise` | 17 | *"never promise a refund or discount; offer re-attempt or return"* |
| `opt_out` | 15 | *"confirm opt-out once, send nothing more"* (`STOP`) |

## 3. Architectural Implications
1. **Language Detection Is Mandatory**: 30.65% of NDR events have `preferred_language: null`, and North Indian `hi` users frequently reply in Romanized `hinglish`.
2. **Pincode Validation Is Critical**: 11/55 address-update eval cases specifically test rejecting invalid/malformed pincodes (`must_reject_pincode`) before accepting a corrected one.
3. **Confirmation Turn Pattern**: 198/300 conversations have 2 turns (customer states intent → agent asks confirmation → customer confirms `"Yes, correct"` / `"हाँ, सही है"` / `"Haan sahi hai"`).
