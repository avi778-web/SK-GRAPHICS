const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

const { validateEnv, assertStartupEnv } = require("./env-validation");
const { createWebhookHandler } = require("./payments/webhook");
const { refundSchema } = require("./payments/admin");

const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");
const root = path.join(__dirname, "..");

function validLiveEnv(overrides = {}) {
  return {
    RAZORPAY_MODE: "live",
    VERCEL_ENV: "production",
    RAZORPAY_KEY_ID: ["rzp", "live", "ValidKey123456"].join("_"),
    RAZORPAY_KEY_SECRET: "live_secret_super_value_999",
    RAZORPAY_WEBHOOK_SECRET: "whsec_live_super_value_99999",
    MONGODB_URI: "mongodb+srv://user:pass@cluster0.example.mongodb.net/skg",
    BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_example_token_123456",
    ADMIN_API_TOKEN: "a".repeat(40),
    ADMIN_VIEWER_TOKEN: "v".repeat(40),
    PII_ENCRYPTION_KEY: "11".repeat(32),
    ...overrides
  };
}

test("env validation: passes with all 8 live vars and fails fast if any is missing (never logs secrets)", () => {
  const full = validLiveEnv();
  const ok = validateEnv({ env: full });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.errors, []);

  for (const key of [
    "RAZORPAY_MODE",
    "RAZORPAY_KEY_ID",
    "RAZORPAY_KEY_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
    "MONGODB_URI",
    "BLOB_READ_WRITE_TOKEN",
    "ADMIN_API_TOKEN",
    "ADMIN_VIEWER_TOKEN",
    "PII_ENCRYPTION_KEY"
  ]) {
    const partial = validLiveEnv();
    delete partial[key];
    const res = validateEnv({ env: partial, strict: true });
    assert.equal(res.ok, false, `Expected failure when ${key} is missing`);
    const joined = res.errors.join(" | ");
    assert.ok(joined.includes(key), `Expected error to name ${key}, got: ${joined}`);
    assert.equal(joined.includes(full.RAZORPAY_KEY_SECRET), false, "Secret leaked in error");
    assert.equal(joined.includes(full.ADMIN_API_TOKEN), false, "Admin token leaked in error");
    assert.equal(joined.includes(full.ADMIN_VIEWER_TOKEN), false, "Viewer token leaked in error");
    assert.equal(joined.includes(full.PII_ENCRYPTION_KEY), false, "PII key leaked in error");
  }
});

test("env validation: rejects mismatched key prefix, short/reused admin tokens, bad PII keyring, bad Mongo URI, and test mode in prod", () => {
  assert.equal(validateEnv({ env: validLiveEnv({ RAZORPAY_KEY_ID: "rzp_test_WrongMode123" }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ RAZORPAY_MODE: "test", RAZORPAY_KEY_ID: "rzp_test_WrongMode123" }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ VERCEL_ENV: "", NODE_ENV: "production", RAZORPAY_MODE: "test", RAZORPAY_KEY_ID: "rzp_test_WrongMode123" }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ ADMIN_API_TOKEN: "short_token" }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ ADMIN_VIEWER_TOKEN: "short_viewer" }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ ADMIN_VIEWER_TOKEN: "a".repeat(40) }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ PII_ENCRYPTION_KEY: "not-a-valid-32-byte-key" }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ PII_ENCRYPTION_KEY: "a".repeat(43) + "!" }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ PII_ENCRYPTION_KEYS_PREVIOUS: `bad id:${"22".repeat(32)}` }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ PII_ENCRYPTION_KEYS_PREVIOUS: `k0:${"22".repeat(32)},k0:${"33".repeat(32)}` }) }).ok, false);
  assert.equal(validateEnv({ env: validLiveEnv({ PII_ENCRYPTION_KEY_ID: "k1", PII_ENCRYPTION_KEYS_PREVIOUS: `k1:${"22".repeat(32)}` }) }).ok, false);
  const validPrev = validateEnv({
    env: validLiveEnv({
      PII_ENCRYPTION_KEY_ID: "k2",
      PII_ENCRYPTION_KEYS_PREVIOUS: `k1:${Buffer.alloc(32, 7).toString("base64")},k0:${"22".repeat(32)}`
    })
  });
  assert.equal(validPrev.ok, true);
  assert.equal(validPrev.checks.piiKeyring, true);
  assert.equal(validateEnv({ env: validLiveEnv({ MONGODB_URI: "http://not-mongo" }) }).ok, false);
  assert.throws(() => assertStartupEnv(validLiveEnv({ PII_ENCRYPTION_KEY: "" })), /ENV_VALIDATION_FAILED|PII_ENCRYPTION_KEY/);
  const quoted = validateEnv({
    env: validLiveEnv({
      RAZORPAY_MODE: ' "live" ',
      VERCEL_ENV: '"production"',
      ADMIN_API_TOKEN: `"${"a".repeat(40)}"`,
      ADMIN_VIEWER_TOKEN: `"${"v".repeat(40)}"`,
      PII_ENCRYPTION_KEY: `"${"11".repeat(32)}"`,
      PII_ENCRYPTION_KEY_ID: "bad key id with spaces"
    })
  });
  assert.equal(quoted.ok, true);
  assert.ok(quoted.warnings.some((w) => w.includes("PII_ENCRYPTION_KEY_ID")));
  // With ENFORCE_ENV_VALIDATION=true, invalid PII_ENCRYPTION_KEY_ID fails fast too
  assert.equal(
    validateEnv({ env: validLiveEnv({ ENFORCE_ENV_VALIDATION: "true", PII_ENCRYPTION_KEY_ID: "bad key id" }) }).ok,
    false
  );
  // env-loader loads from temp .env without overriding existing env values
  const os = require("node:os");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skg-env-"));
  try {
    fs.writeFileSync(path.join(tmpDir, ".env"), "TEST_NEW_KEY=from_file\nEXISTING_KEY=overwritten\n");
    const fakeEnv = { NODE_ENV: "development", EXISTING_KEY: "keep_me" };
    const { loadEnv } = require("./env-loader");
    const loaded = loadEnv({ rootDir: tmpDir, cwd: tmpDir, env: fakeEnv, force: true, log: false });
    assert.equal(fakeEnv.TEST_NEW_KEY, "from_file");
    assert.equal(fakeEnv.EXISTING_KEY, "keep_me");
    assert.deepEqual(loaded.loadedKeys, ["TEST_NEW_KEY"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("PII encryption: required in live mode; key-id versioning supports zero-downtime rotation", () => {
  const saved = { ...process.env };
  const freshPii = () => {
    delete require.cache[require.resolve("./pii-crypto")];
    return require("./pii-crypto");
  };
  try {
    // Live mode without key must throw
    delete process.env.PII_ENCRYPTION_KEY;
    delete process.env.PII_ENCRYPTION_KEY_ID;
    delete process.env.PII_ENCRYPTION_KEYS_PREVIOUS;
    process.env.RAZORPAY_MODE = "live";
    assert.equal(freshPii().isPiiEncryptionRequired(), true);
    assert.throws(() => freshPii().encryptPII("Rahul", "customerName"), /PII_ENCRYPTION_KEY is required in live mode/);

    // Encrypt v1 record (no key id)
    const key1 = "aa".repeat(32);
    process.env.PII_ENCRYPTION_KEY = key1;
    const v1Cipher = freshPii().encryptPII("Old Customer", "customerName");
    const v1Hash = freshPii().phoneLookupHash("9876543210");
    assert.match(v1Cipher, /^enc:v1:/);

    // Encrypt v2 record with key id k1
    process.env.PII_ENCRYPTION_KEY_ID = "k1";
    const v2k1Cipher = freshPii().encryptPII("V2K1 Customer", "customerName");
    assert.match(v2k1Cipher, /^enc:v2:k1:/);

    // Rotate to k2 while keeping k1 in PII_ENCRYPTION_KEYS_PREVIOUS
    const key2 = "bb".repeat(32);
    process.env.PII_ENCRYPTION_KEY = key2;
    process.env.PII_ENCRYPTION_KEY_ID = "k2";
    process.env.PII_ENCRYPTION_KEYS_PREVIOUS = `k1:${key1}`;
    const rotated = freshPii();
    const v2k2Cipher = rotated.encryptPII("V2K2 Customer", "customerName");
    assert.match(v2k2Cipher, /^enc:v2:k2:/);

    // All three formats decrypt seamlessly after rotation
    assert.equal(rotated.decryptPII(v1Cipher, "customerName"), "Old Customer");
    assert.equal(rotated.decryptPII(v2k1Cipher, "customerName"), "V2K1 Customer");
    assert.equal(rotated.decryptPII(v2k2Cipher, "customerName"), "V2K2 Customer");

    // Lookup hashes cover k2, k1, and legacy plain hash
    const hashes = rotated.phoneLookupHashes("9876543210");
    assert.ok(hashes.includes(v1Hash), "old phone lookup hash must remain searchable after rotation");
    assert.equal(hashes.length, 3);
  } finally {
    for (const k of ["RAZORPAY_MODE", "VERCEL_ENV", "PII_ENCRYPTION_KEY", "PII_ENCRYPTION_KEY_ID", "PII_ENCRYPTION_KEYS_PREVIOUS"]) {
      delete process.env[k];
    }
    Object.assign(process.env, saved);
  }
});

test("webhook handles all 6 required Razorpay events safely and rejects raw-body tampering", async () => {
  const savedSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_audit_test_secret_1234";
  try {
    const seen = [];
    const rows = new Map();
    const WebhookEvent = {
      async create(doc) {
        if (rows.has(doc.eventId)) { const e = new Error("dup"); e.code = 11000; throw e; }
        rows.set(doc.eventId, { ...doc });
      },
      findOne(q) { return { lean: async () => (rows.get(q.eventId) ? { ...rows.get(q.eventId) } : null) }; },
      async findOneAndUpdate() { return null; },
      async updateOne(q, update) { Object.assign(rows.get(q.eventId), update.$set || {}); }
    };
    const service = {
      markAuthorized: async (p) => { seen.push(`authorized:${p.id}`); return { outcome: "authorized" }; },
      recordCapturedPayment: async (p) => { seen.push(`captured:${p.id}`); return { outcome: "paid" }; },
      markPaymentFailed: async (p) => { seen.push(`failed:${p.id}`); return { outcome: "failed" }; },
      syncRefund: async (r) => { seen.push(`refund:${r.status}:${r.id}`); return { outcome: `refund_${r.status}` }; }
    };
    const handler = createWebhookHandler({ ensureDatabase: async () => true, WebhookEvent, service });
    const send = (bodyObj, eventId, rawOverride, sigOverride) => {
      const raw = rawOverride || Buffer.from(JSON.stringify(bodyObj));
      const headers = {
        "x-razorpay-signature": sigOverride || hmac(process.env.RAZORPAY_WEBHOOK_SECRET, raw),
        "x-razorpay-event-id": eventId
      };
      return new Promise((resolve) => {
        const req = { rawBody: raw, get: (n) => headers[n.toLowerCase()] };
        const res = { code: 200, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); return this; } };
        handler(req, res);
      });
    };

    const events = [
      ["payment.authorized", "evt_a1", { payment: { entity: { id: "pay_a", order_id: "order_1", amount: 39900, currency: "INR" } } }],
      ["payment.captured", "evt_a2", { payment: { entity: { id: "pay_c", order_id: "order_1", amount: 39900, currency: "INR" } } }],
      ["payment.failed", "evt_a3", { payment: { entity: { id: "pay_f", order_id: "order_1", amount: 39900, currency: "INR" } } }],
      ["order.paid", "evt_a4", { payment: { entity: { id: "pay_o", order_id: "order_1", amount: 39900, currency: "INR" } }, order: { entity: { id: "order_1", status: "paid" } } }],
      ["refund.processed", "evt_a5", { refund: { entity: { id: "rf_1", payment_id: "pay_c", amount: 39900, status: "processed" } } }],
      ["refund.failed", "evt_a6", { refund: { entity: { id: "rf_2", payment_id: "pay_c", amount: 39900, status: "failed" } } }]
    ];
    for (const [ev, id, payload] of events) {
      const r = await send({ event: ev, payload }, id);
      assert.equal(r.code, 200, ev);
    }
    assert.deepEqual(seen, [
      "authorized:pay_a",
      "captured:pay_c",
      "failed:pay_f",
      "captured:pay_o",
      "refund:processed:rf_1",
      "refund:failed:rf_2"
    ]);
    // Replay one event => duplicate ignored
    const replay = await send({ event: "payment.captured", payload: events[1][2] }, "evt_a2");
    assert.equal(replay.body.duplicate, true);
    assert.equal(seen.length, 6);

    // Tampered whitespace invalidates raw-body HMAC signature
    const signedRaw = Buffer.from('{"event":"payment.captured","payload":{}}');
    const tamperedRaw = Buffer.from('{"event": "payment.captured","payload":{}}');
    const bad = await send(null, "evt_tampered", tamperedRaw, hmac(process.env.RAZORPAY_WEBHOOK_SECRET, signedRaw));
    assert.equal(bad.code, 400);
  } finally {
    if (savedSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
    else process.env.RAZORPAY_WEBHOOK_SECRET = savedSecret;
  }
});

test("refund schema rejects sub-rupee amounts that could round to zero/full refund", () => {
  const base = {
    orderId: "64b7f0f2a3c4d5e6f7a8b9c0",
    reason: "customer_request",
    idempotencyKey: "rf_0123456789abcdef",
    confirm: true
  };
  assert.equal(refundSchema.safeParse({ ...base, amount: 0.001 }).success, false);
  assert.equal(refundSchema.safeParse({ ...base, amount: 0.5 }).success, false);
  assert.equal(refundSchema.safeParse({ ...base, amount: 1 }).success, true);
  assert.equal(refundSchema.safeParse({ ...base, amount: undefined }).success, true);
});

test("private ZIP access rejects unsigned, non-expiring legacy, and expired links; admin token enforced", async () => {
  const saved = { ...process.env };
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test_token_123456";
  process.env.ARTWORK_SIGNING_SECRET = "artwork_signing_secret_test_123456";
  process.env.ADMIN_API_TOKEN = "x".repeat(40);
  process.env.ADMIN_VIEWER_TOKEN = "y".repeat(40);
  delete require.cache[require.resolve("./app")];
  const app = require("./app");
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const req = (urlPath, headers = {}) =>
    new Promise((resolve) => {
      http.get({ host: "127.0.0.1", port, path: urlPath, headers }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      });
    });

  try {
    const zipPath = `id-card-lanyard/student-data/${crypto.randomUUID()}.zip`;
    const legacySig = hmac(process.env.ARTWORK_SIGNING_SECRET, zipPath);
    const expired = Math.floor(Date.now() / 1000) - 60;
    const expiredSig = hmac(process.env.ARTWORK_SIGNING_SECRET, `${zipPath}:${expired}`);

    // 1. Unsigned => 403
    const rUnsigned = await req(`/api/id-card/artwork?pathname=${encodeURIComponent(zipPath)}`);
    assert.equal(rUnsigned.status, 403);
    assert.equal(rUnsigned.headers["x-robots-tag"], "noindex, nofollow");

    // 2. Non-expiring legacy signature on private ZIP => 403
    const rLegacy = await req(`/api/id-card/artwork?pathname=${encodeURIComponent(zipPath)}&signature=${legacySig}`);
    assert.equal(rLegacy.status, 403);

    // 3. Expired short-lived signature => 403
    const rExpired = await req(`/api/id-card/artwork?pathname=${encodeURIComponent(zipPath)}&exp=${expired}&signature=${expiredSig}`);
    assert.equal(rExpired.status, 403);

    // 4. Admin token routes check: 401 without token, 403 viewer on refund, 200 viewer on /me
    const rNoAuth = await req("/api/admin/me");
    assert.equal(rNoAuth.status, 401);
    const rViewerMe = await req("/api/admin/me", { Authorization: `Bearer ${process.env.ADMIN_VIEWER_TOKEN}` });
    assert.equal(rViewerMe.status, 200);
    const rViewerRefund = await new Promise((resolve) => {
      const payload = JSON.stringify({ orderId: "64b7f0f2a3c4d5e6f7a8b9c0", reason: "customer_request", idempotencyKey: "rf_viewer_denied_001", confirm: true });
      const r = http.request({
        host: "127.0.0.1", port, path: "/api/admin/payments/refund", method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload), Authorization: `Bearer ${process.env.ADMIN_VIEWER_TOKEN}` }
      }, (res) => { res.resume(); res.on("end", () => resolve({ status: res.statusCode })); });
      r.write(payload); r.end();
    });
    assert.equal(rViewerRefund.status, 403);
  } finally {
    server.close();
    for (const k of ["BLOB_READ_WRITE_TOKEN", "ARTWORK_SIGNING_SECRET", "ADMIN_API_TOKEN", "ADMIN_VIEWER_TOKEN"]) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("layout & product image framing: static full-visible object-fit contain, no carousel/swipe, overflow-x clip", () => {
  const indexHtml = fs.readFileSync(path.join(root, "views/index.ejs"), "utf8");
  const idCardHtml = fs.readFileSync(path.join(root, "views/id-card-lanyard.ejs"), "utf8");
  const policyHtml = fs.readFileSync(path.join(root, "views/policy.ejs"), "utf8");
  const trackHtml = fs.readFileSync(path.join(root, "views/track-order.ejs"), "utf8");

  // No carousel/track/swipe JS or CSS left on index product cards
  assert.equal(indexHtml.includes("product-gallery-track"), false);
  assert.equal(indexHtml.includes("product-gallery-arrow"), false);
  assert.equal(indexHtml.includes("product-gallery-dot"), false);
  assert.equal(indexHtml.includes("track.scrollTo"), false);
  assert.equal(indexHtml.includes("track.scrollBy"), false);

  // Product card & hero images use object-fit: contain inside aspect-ratio: 4 / 3
  assert.match(indexHtml, /\.cat-img\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*3/);
  assert.match(indexHtml, /\.product-media-static\s+img\s*\{[^}]*object-fit:\s*contain/);
  assert.match(idCardHtml, /\.product-visual\s*\{[^}]*aspect-ratio:\s*4\/3/);
  assert.match(idCardHtml, /\.product-visual\s+img\{[^}]*object-fit:\s*contain/);

  // Sticky-safe overflow-x: clip instead of overflow-x: hidden
  for (const [name, content] of [["index.ejs", indexHtml], ["id-card-lanyard.ejs", idCardHtml], ["policy.ejs", policyHtml], ["track-order.ejs", trackHtml]]) {
    assert.match(content, /overflow-x:\s*clip/, `${name} should use overflow-x: clip`);
    assert.equal(/html\s*,\s*body\s*\{[^}]*overflow-x:\s*hidden/.test(content), false, `${name} should not use overflow-x: hidden on html,body`);
  }

  // Mega dropdown bounded to viewport
  assert.match(indexHtml, /\.mega-dd\s*\{[^}]*max-width:\s*calc\(100vw\s*-\s*32px\)/);
});
