const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { verifyCheckoutSignature, verifyWebhookSignature } = require("./signature");
const { computeCartHash } = require("./cart-hash");
const { computeOrderPaymentState, classifyExistingEvent } = require("./state");
const { createWebhookHandler } = require("./webhook");
const config = require("./config");
const { refundSchema } = require("./admin");

const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");

test("checkout signature: valid, tampered, wrong length, non-hex", () => {
  const secret = "key_secret_value";
  const good = hmac(secret, "order_A|pay_B");
  assert.equal(verifyCheckoutSignature({ orderId: "order_A", paymentId: "pay_B", signature: good, secret }), true);
  assert.equal(verifyCheckoutSignature({ orderId: "order_A", paymentId: "pay_X", signature: good, secret }), false);
  assert.equal(verifyCheckoutSignature({ orderId: "order_A", paymentId: "pay_B", signature: good.slice(2), secret }), false);
  assert.equal(verifyCheckoutSignature({ orderId: "order_A", paymentId: "pay_B", signature: "z".repeat(64), secret }), false);
  assert.equal(verifyCheckoutSignature({ orderId: "order_A", paymentId: "pay_B", signature: good, secret: "" }), false);
});

test("webhook signature is computed over raw bytes", () => {
  const body = Buffer.from('{"event":"payment.captured"}');
  const sig = hmac("whsec_test_1234", body);
  assert.equal(verifyWebhookSignature(body, sig, "whsec_test_1234"), true);
  assert.equal(verifyWebhookSignature(Buffer.from('{"event": "payment.captured"}'), sig, "whsec_test_1234"), false);
  assert.equal(verifyWebhookSignature(body, sig, "other"), false);
  assert.equal(verifyWebhookSignature("not a buffer", sig, "whsec_test_1234"), false);
});

test("cart hash ignores key order and client formatting, changes with content", () => {
  const a = computeCartHash({ items: [{ name: "Cards", qty: 1, price: 399, customization: { options: { b: 1, a: 2 } } }], total: 399, phone: "+91 98765 43210" });
  const b = computeCartHash({ items: [{ name: " Cards ", qty: "1", price: "399.00", customization: { options: { a: 2, b: 1 } } }], total: 399, phone: "9876543210" });
  const c = computeCartHash({ items: [{ name: "Cards", qty: 2, price: 399, customization: { options: { a: 2, b: 1 } } }], total: 798, phone: "9876543210" });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("order payment state after refunds", () => {
  assert.equal(computeOrderPaymentState({ totalPaise: 10000, primaryRefundedPaise: 10000, unresolvedDuplicates: 1, paid: true }), "REFUNDED");
  assert.equal(computeOrderPaymentState({ totalPaise: 10000, primaryRefundedPaise: 0, unresolvedDuplicates: 1, paid: true }), "DUPLICATE_PAYMENT_REVIEW");
  assert.equal(computeOrderPaymentState({ totalPaise: 10000, primaryRefundedPaise: 0, unresolvedDuplicates: 0, paid: true }), "PAID");
  assert.equal(computeOrderPaymentState({ totalPaise: 10000, primaryRefundedPaise: 2500, unresolvedDuplicates: 0, paid: true }), "PARTIALLY_REFUNDED");
  assert.equal(computeOrderPaymentState({ totalPaise: 10000, primaryRefundedPaise: 0, unresolvedDuplicates: 0, paid: false }), null);
});

test("existing webhook event classification", () => {
  const now = 1_000_000;
  assert.equal(classifyExistingEvent(null, now), "new");
  assert.equal(classifyExistingEvent({ status: "processed" }, now), "duplicate");
  assert.equal(classifyExistingEvent({ status: "ignored" }, now), "duplicate");
  assert.equal(classifyExistingEvent({ status: "failed" }, now), "reclaim");
  assert.equal(classifyExistingEvent({ status: "processing", lockedAt: now - 1000 }, now), "in_flight");
  assert.equal(classifyExistingEvent({ status: "processing", lockedAt: now - 500_000 }, now), "reclaim");
});

test("refund request schema demands reason, confirmation and a long idempotency key", () => {
  const base = { orderId: "64b7f0f2a3c4d5e6f7a8b9c0", reason: "duplicate_payment", idempotencyKey: "rf_0123456789abcdef", confirm: true };
  assert.equal(refundSchema.safeParse(base).success, true);
  assert.equal(refundSchema.safeParse({ ...base, reason: "because" }).success, false);
  assert.equal(refundSchema.safeParse({ ...base, confirm: false }).success, false);
  assert.equal(refundSchema.safeParse({ ...base, idempotencyKey: "short" }).success, false);
  assert.equal(refundSchema.safeParse({ ...base, idempotencyKey: undefined }).success, false);
});

function fakeWebhookEvents() {
  const rows = new Map();
  return {
    rows,
    async create(doc) { if (rows.has(doc.eventId)) { const e = new Error("dup"); e.code = 11000; throw e; } rows.set(doc.eventId, { ...doc }); },
    findOne(q) { return { lean: async () => (rows.get(q.eventId) ? { ...rows.get(q.eventId) } : null) }; },
    async findOneAndUpdate(q, update) {
      const row = rows.get(q.eventId);
      const stale = row && row.status === "processing" && new Date(row.lockedAt) < q.$or[1].lockedAt.$lt;
      if (!row || !(row.status === "failed" || stale)) return null;
      Object.assign(row, update.$set); row.attempts += update.$inc.attempts; return row;
    },
    async updateOne(q, update) { const row = rows.get(q.eventId); Object.assign(row, update.$set || {}); for (const k of Object.keys(update.$unset || {})) delete row[k]; }
  };
}

function call(handler, { body, secret = "whsec_test_1234", eventId = "evt_1", sign = true }) {
  const raw = Buffer.from(JSON.stringify(body));
  const headers = { "x-razorpay-signature": sign ? hmac(secret, raw) : "0".repeat(64), "x-razorpay-event-id": eventId };
  const req = { rawBody: raw, get: (name) => headers[name.toLowerCase()] };
  return new Promise(resolve => {
    const res = { code: 200, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); return this; } };
    handler(req, res);
  });
}

test("webhook: rejects bad signature, dedupes event ids, retries after failure", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test_1234";
  delete process.env.RAZORPAY_MODE;
  const store = fakeWebhookEvents();
  const calls = [];
  let failNext = false;
  const service = {
    recordCapturedPayment: async (payment) => { calls.push(payment.id); if (failNext) { failNext = false; throw new Error("db down"); } return { outcome: "paid" }; },
    markPaymentFailed: async () => ({ outcome: "failed" }), markAuthorized: async () => ({ outcome: "authorized" }), syncRefund: async () => ({ outcome: "refund_processed" })
  };
  const handler = createWebhookHandler({ ensureDatabase: async () => true, WebhookEvent: store, service });
  const captured = { event: "payment.captured", payload: { payment: { entity: { id: "pay_1", order_id: "order_1", amount: 100, currency: "INR" } } } };

  assert.equal((await call(handler, { body: captured, sign: false })).code, 400);
  assert.equal(calls.length, 0);

  assert.equal((await call(handler, { body: captured })).code, 200);
  const dup = await call(handler, { body: captured });
  assert.equal(dup.code, 200); assert.equal(dup.body.duplicate, true);
  assert.deepEqual(calls, ["pay_1"]);

  failNext = true;
  const second = { ...captured, payload: { payment: { entity: { id: "pay_2", order_id: "order_1", amount: 100, currency: "INR" } } } };
  assert.equal((await call(handler, { body: second, eventId: "evt_2" })).code, 500);
  assert.equal(store.rows.get("evt_2").status, "failed");
  assert.equal((await call(handler, { body: second, eventId: "evt_2" })).code, 200);
  assert.equal(store.rows.get("evt_2").status, "processed");
  assert.equal(store.rows.get("evt_2").attempts, 2);

  const unknown = await call(handler, { body: { event: "subscription.charged", payload: {} }, eventId: "evt_3" });
  assert.equal(unknown.code, 200); assert.equal(store.rows.get("evt_3").status, "ignored");
});

test("secrets never reach the browser: client files contain no secret env names", () => {
  const fs = require("node:fs"); const path = require("node:path");
  const root = path.join(__dirname, "..", "..");
  for (const file of ["views/index.ejs", "views/payment-status.ejs", "views/admin-payments.ejs"]) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    assert.equal(/RAZORPAY_(TEST_)?(KEY_)?SECRET|WEBHOOK_SECRET|ADMIN_API_TOKEN|ADMIN_VIEWER_TOKEN/.test(text), false, file);
  }
});

test("razorpay config: no mode = not configured; modes need matching key prefixes; live is production-only on Vercel", () => {
  const saved = { ...process.env };
  const reset = () => { for (const k of ["RAZORPAY_MODE", "RAZORPAY_KEY_ID", "NEXT_PUBLIC_RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "VERCEL_ENV"]) delete process.env[k]; };
  try {
    reset();
    const fakeKey = (kind) => ["rzp", kind, "ExampleKey1234"].join("_");
    process.env.RAZORPAY_KEY_ID = fakeKey("live"); process.env.RAZORPAY_KEY_SECRET = "secret_value_1";
    assert.equal(config.getRazorpayCredentials(), null, "no RAZORPAY_MODE => never configured");
    process.env.RAZORPAY_MODE = "live";
    assert.equal(config.getRazorpayCredentials().mode, "live");
    process.env.VERCEL_ENV = "preview";
    assert.equal(config.getRazorpayCredentials(), null, "live keys refused on Vercel preview");
    process.env.VERCEL_ENV = "production";
    assert.equal(config.getRazorpayCredentials().mode, "live");
    process.env.RAZORPAY_MODE = "test";
    assert.equal(config.getRazorpayCredentials(), null, "test mode with a live key is refused");
    process.env.RAZORPAY_KEY_ID = fakeKey("test");
    assert.equal(config.getRazorpayCredentials(), null, "test mode is refused on Vercel Production (no fallback to test)");
    process.env.VERCEL_ENV = "preview";
    assert.equal(config.getRazorpayCredentials().mode, "test");
    delete process.env.RAZORPAY_KEY_ID; process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = fakeKey("test");
    assert.equal(config.getRazorpayCredentials().keyId, fakeKey("test"));
    // Quoted values from .env files are normalized cleanly
    delete process.env.VERCEL_ENV;
    process.env.RAZORPAY_MODE = ' "live" ';
    process.env.RAZORPAY_KEY_ID = `'${fakeKey("live")}'`;
    process.env.RAZORPAY_KEY_SECRET = '"my_secret_value"';
    const quoted = config.getRazorpayCredentials();
    assert.equal(quoted.mode, "live");
    assert.equal(quoted.keyId, fakeKey("live"));
    assert.equal(quoted.keySecret, "my_secret_value");
    assert.deepEqual(config.diagnoseRazorpayConfig(), []);
    // NODE_ENV=production also blocks test mode even when VERCEL_ENV is unset
    process.env.RAZORPAY_MODE = "test";
    process.env.RAZORPAY_KEY_ID = fakeKey("test");
    process.env.NODE_ENV = "production";
    assert.equal(config.getRazorpayCredentials(), null, "test mode refused when NODE_ENV=production");
    delete process.env.NODE_ENV;
    // Diagnostics name missing/mismatched vars without ever echoing secret values
    delete process.env.RAZORPAY_MODE;
    const issues = config.diagnoseRazorpayConfig();
    assert.ok(issues.some(i => i.includes("RAZORPAY_MODE")));
    assert.ok(!issues.join(" ").includes("my_secret_value"));
  } finally { reset(); Object.assign(process.env, saved); }
});

test("policy: consent middleware blocks until accepted; record uses server time and version", () => {
  const { requirePolicyConsent, policyConsentRecord, POLICY_VERSION } = require("../policy");
  const run = (body) => { let out = { next: false }; requirePolicyConsent({ body }, { status(c) { out.code = c; return this; }, json(b) { out.body = b; } }, () => { out.next = true; }); return out; };
  assert.equal(run({}).next, false); assert.equal(run({ policyAccepted: "true" }).next, false); assert.equal(run({ policyAccepted: false }).code, 400);
  assert.equal(run({ policyAccepted: true }).next, true);
  const record = policyConsentRecord(new Date("2026-12-20T10:00:00Z"));
  assert.deepEqual(record, { policyAccepted: true, policyAcceptedAt: new Date("2026-12-20T10:00:00Z"), policyVersion: POLICY_VERSION });
});

test("policy text: no hardcoded domains, both languages present, 24-hour rule in both", () => {
  const { privacy, terms } = require("../policy");
  const all = JSON.stringify([privacy, terms]);
  assert.equal(/https?:\/\/|www\.|\.vercel\.app|\.com\b/i.test(all), false);
  for (const doc of [privacy, terms]) for (const s of doc.sections) { assert.ok(s.body.en.length > 20 && s.body.hi.length > 20); }
  assert.match(terms.sections[0].body.en, /24 hours/); assert.match(terms.sections[0].body.hi, /24 घंटे/);
});
