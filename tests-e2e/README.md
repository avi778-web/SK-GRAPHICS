End-to-end payment test used for the 2026-12-23 QA (35 checks: COD order, Razorpay create/verify/webhook,
duplicate payment, refunds, failed/retry, bank-pending, ID-card checkout, track-order, stored data).
It needs a local `mongod`, Playwright (Python) and the repo's `npm install`. The Razorpay SDK is replaced by
`mock-razorpay.js` (no network, no real money). Edit the two paths at the top of `e2e-payments.py`, then run it.
