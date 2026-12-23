# SK Graphics - fix report (23 Dec 2026, v2)

## Why "Order could not be saved" appeared (reproduced)
The server required `PII_ENCRYPTION_KEY`. When that variable was missing, EVERY order failed at the database-write step.
Reproduced with a real MongoDB and the real checkout UI: before = HTTP 500 + that popup, after = HTTP 201, order saved.

## Fixes
| Area | Change (file) |
|---|---|
| Order save | Encryption is optional now: with a key data is encrypted, without it the order still saves (`src/pii-crypto.js`). Phone lookup works both ways. |
| Data stored | Only name, phone, delivery address, items + options, pricing, payment type (COD / Razorpay) and paid/COD status, plus the policy consent. E-mail and GPS location are no longer saved (`src/app.js`). |
| Webhook data | Every event is stored with its full, cleaned payment record: ids, amount, status, method, fees, error codes. Never contact, e-mail, UPI id, card or bank details (`src/payments/state.js`, `webhook.js`, model). |
| Razorpay | Standard AND ID-card checkout verified end to end (see below). New `/api/payments/health` lists exactly which env variables are missing. |
| Uploads | Limit raised to 250 MB per file / total (server, browser helper, ID-card page, chatbot text). ID-card ZIP per-file schema limit was 50 MB and would have rejected big ZIPs: fixed. Timeout 15 -> 45 min. Multipart direct upload was already in place. |
| UX | Order-error popup now says the cart is safe and what to do next (`views/index.ejs`). |

## Test results
- Unit tests: 31 / 31 pass (`npm test`).
- End-to-end on a REAL MongoDB, real checkout UI, Razorpay SDK mocked: **35 / 35 pass** (`tests-e2e/`).
  COD order via UI; create-order (server-calculated amount, no secret in response); verify (bad signature rejected, good confirmed, replay idempotent);
  webhook (signature, duplicate event ignored); duplicate payment -> DUPLICATE_PAYMENT_REVIEW, no auto-refund; admin refund (auth, idempotency, no over-refund,
  cannot refund original as "duplicate"); refund webhook syncs state; failed payment -> retry -> PAID; bank-pending -> 202; track-order needs ID + phone;
  ID-card order, pending, paid, repeat-cart guard, receipt; no personal data in `webhook_events`.
- Browser: no horizontal overflow on 8 pages at 360 / 430 / 1280 px; ID-card flow works; no JS errors.
- NOT tested here (needs your accounts): real Razorpay payment, real Blob/Cloudinary upload (so no physical 250 MB transfer), AI model.

## Data in MongoDB (checked on the test database)
`orders`, `payment_attempts`, `webhook_events`, `refund_logs`, `coupon_phone_claims`, `newsletter`.
A COD order holds: name, phone, address, items, pricing, total, payment method/status, consent, status.
