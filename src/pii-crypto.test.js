const test = require("node:test");
const assert = require("node:assert/strict");

function fresh() { delete require.cache[require.resolve("./pii-crypto")]; return require("./pii-crypto"); }

test("without PII_ENCRYPTION_KEY orders are still storable (plain text, working phone lookup)", () => {
  delete process.env.PII_ENCRYPTION_KEY;
  const pii = fresh();
  assert.equal(pii.piiEncryptionEnabled(), false);
  assert.equal(pii.encryptPII("Rahul Sharma", "customerName"), "Rahul Sharma");
  assert.match(pii.phoneLookupHash("+91 98765 43210"), /^[a-f0-9]{64}$/);
  assert.equal(pii.phoneLookupHash("98765 43210"), pii.phoneLookupHash("+919876543210"));
  assert.deepEqual(pii.phoneLookupHashes("9876543210"), [pii.phoneLookupHash("9876543210")]);
});

test("with a key: encrypts, round-trips, and old plain-text orders stay findable", () => {
  delete process.env.PII_ENCRYPTION_KEY;
  const plainHash = fresh().phoneLookupHash("9876543210");
  process.env.PII_ENCRYPTION_KEY = "ab".repeat(32);
  const pii = fresh();
  assert.equal(pii.piiEncryptionEnabled(), true);
  const cipher = pii.encryptPII("Rahul Sharma", "customerName");
  assert.match(cipher, /^enc:v1:/);
  assert.equal(pii.decryptPII(cipher, "customerName"), "Rahul Sharma");
  assert.throws(() => pii.decryptPII(cipher, "address"), /could not be decrypted/);
  const hashes = pii.phoneLookupHashes("9876543210");
  assert.equal(hashes.length, 2);
  assert.ok(hashes.includes(plainHash), "orders saved before the key was set must still match");
  delete process.env.PII_ENCRYPTION_KEY;
  assert.throws(() => fresh().decryptPII(cipher, "customerName"), /could not be decrypted|not set/);
});

test("webhook log keeps the full payment record but no personal data", () => {
  const { sanitizeWebhookPayload } = require("./payments/state");
  const clean = sanitizeWebhookPayload({ event: "payment.captured", account_id: "acc_1", payload: { payment: { entity: { id: "pay_1", order_id: "order_1", amount: 39900, currency: "INR", status: "captured", method: "upi", contact: "+919876543210", email: "a@b.co", vpa: "a@upi", notes: { x: "y" }, card: { last4: "1111" }, bank: "HDFC", error_code: null } } } });
  assert.deepEqual(clean.payment, { id: "pay_1", order_id: "order_1", amount: 39900, currency: "INR", status: "captured", method: "upi" });
  assert.doesNotMatch(JSON.stringify(clean), /9876543210|a@b\.co|a@upi|1111|HDFC/);
});

test("malformed or quoted PII_ENCRYPTION_KEY_ID never breaks order encryption or decryption", () => {
  const savedKey = process.env.PII_ENCRYPTION_KEY;
  const savedId = process.env.PII_ENCRYPTION_KEY_ID;
  try {
    process.env.PII_ENCRYPTION_KEY = "cd".repeat(32);

    // Wrapped quotes are stripped cleanly
    process.env.PII_ENCRYPTION_KEY_ID = '"k1"';
    let pii = fresh();
    assert.equal(pii.getActiveKeyId(), "k1");
    const quotedCipher = pii.encryptPII("Priya Verma", "customerName");
    assert.match(quotedCipher, /^enc:v2:k1:/);
    assert.equal(pii.decryptPII(quotedCipher, "customerName"), "Priya Verma");

    // Malformed ID (e.g. a 64-char hex key pasted by mistake) still encrypts with AES-256-GCM v1
    process.env.PII_ENCRYPTION_KEY_ID = "ef".repeat(32);
    pii = fresh();
    assert.equal(pii.getActiveKeyId(), null);
    const fallbackCipher = pii.encryptPII("Amit Kumar", "customerName");
    assert.match(fallbackCipher, /^enc:v1:/);
    assert.notEqual(fallbackCipher, "Amit Kumar");
    assert.equal(pii.decryptPII(fallbackCipher, "customerName"), "Amit Kumar");

    // Still decrypts cleanly after fixing PII_ENCRYPTION_KEY_ID to a valid label
    process.env.PII_ENCRYPTION_KEY_ID = "k2";
    pii = fresh();
    assert.equal(pii.decryptPII(fallbackCipher, "customerName"), "Amit Kumar");
    assert.equal(pii.decryptPII(quotedCipher, "customerName"), "Priya Verma");
  } finally {
    if (savedKey === undefined) delete process.env.PII_ENCRYPTION_KEY;
    else process.env.PII_ENCRYPTION_KEY = savedKey;
    if (savedId === undefined) delete process.env.PII_ENCRYPTION_KEY_ID;
    else process.env.PII_ENCRYPTION_KEY_ID = savedId;
  }
});

