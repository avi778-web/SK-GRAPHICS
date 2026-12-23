# Razorpay payments: setup & operations checklist

## 1. Environment
Copy `.env.example` values into `.env` (local) / Vercel Project Settings → Environment Variables.
Keys live only on the server. The browser receives just the public key id from `/api/create-order`.

## 2. Razorpay Dashboard
1. Settings → API Keys → generate the key pair for the mode you run → `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET`, and set `RAZORPAY_MODE` to `live` or `test` to match.
2. Settings → Webhooks → **Add new webhook**
   - URL: `https://<your-domain>/api/payments/webhooks/razorpay`
   - Secret: any long random string → also set as `RAZORPAY_WEBHOOK_SECRET`
   - Active events: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed` (optional: `refund.created`)
3. Settings → Payment Capture: keep **automatic capture** on (the app treats `captured` as paid).
4. Use "Send test webhook" from the dashboard; the response must be HTTP 200. Check `webhook_events` for the row.
5. Test card/UPI flows: success, failed payment, closing the modal, refreshing after paying, paying twice.

## 3. Go live
Test and live have **separate** keys and **separate** webhooks. For live, set in Vercel **Production** only: `RAZORPAY_MODE=live`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`.
The app refuses live keys outside Vercel's Production environment, refuses a key whose prefix does not match `RAZORPAY_MODE`, and never falls back to another mode.

## 4. Secret rotation
- API key: generate a new key pair in the dashboard → update env → redeploy → delete the old key. (In-flight checkouts using the old key fail verification; do it at a quiet hour.)
- Webhook secret: edit the webhook in the dashboard and update `RAZORPAY_WEBHOOK_SECRET` at the same time; deliveries in the gap fail with 400 and Razorpay retries them.
- Admin tokens: replace `ADMIN_API_TOKEN` / `ADMIN_VIEWER_TOKEN` and redeploy. Rotate immediately if any key was ever pasted into a chat, ticket or repo.

## 5. How states move
`CREATED` → `PENDING` (checkout opened) → `VERIFICATION_PENDING` (signature ok, bank not confirmed) → `PAID`
`FAILED` keeps the same Razorpay order payable (retry = new attempt). A second captured payment on a paid order → `DUPLICATE_PAYMENT_REVIEW` (never auto-refunded). Refunds → `PARTIALLY_REFUNDED` / `REFUNDED`. Amount mismatch / unpayable order → `PAYMENT_REVIEW`.

## 6. Refund policy (also shown in the admin UI)
A failed debit is usually reversed automatically by the bank/gateway; timing varies. Review duplicates in the Razorpay Dashboard before refunding. Refunds need: admin token, reason, explicit confirmation, and an idempotency key. If a refund call times out, press the button again: the same key reconciles instead of double-refunding.

## 7. Monitoring
- `webhook_events` rows with `status: "failed"` = deliveries that need attention (Razorpay retries automatically for ~24h).
- Server log lines `DUPLICATE PAYMENT FLAGGED` and `REFUND AMBIGUOUS FAILURE`.
- `GET /api/payments/health` shows the active mode and DB readiness.

## 8. Both checkouts share one payment engine
The standard cart checkout and the ID-card checkout use the same verify helper, webhook, duplicate-payment guard (`cartHash`, 15-minute window, `PAYMENT_DUPLICATE_WINDOW_MINUTES`), `PaymentAttempt` records and refund tooling. A bank still confirming returns HTTP 202 (the page polls); a failed payment returns a retryable 409.

## 9. Policies
`/privacy-policy` and `/terms-and-conditions` are bilingual (EN/HI) and live in `src/policy.js`. Checkout requires the consent tick (enforced on the server) and each order stores the policy version accepted (now `2026-12-22`). Have a lawyer review the legal wording before relying on it.
