const crypto = require("crypto");

const V1_PREFIX = "enc:v1:";
const V2_PREFIX = "enc:v2:";

/** True when a valid 32-byte PII_ENCRYPTION_KEY is configured. */
function piiEncryptionEnabled() {
  return Boolean(process.env.PII_ENCRYPTION_KEY);
}

/** True in live Razorpay mode or Vercel Production, where plaintext PII storage is forbidden. */
function isPiiEncryptionRequired() {
  const mode = String(process.env.RAZORPAY_MODE || "").trim().toLowerCase();
  return mode === "live" || process.env.VERCEL_ENV === "production";
}

function parseKeyMaterial(raw, label = "PII_ENCRYPTION_KEY") {
  if (!raw || typeof raw !== "string") {
    throw new Error(`${label} is not set, so encrypted customer data cannot be read.`);
  }
  const trimmed = raw.trim();
  const key = /^[a-f0-9]{64}$/i.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : Buffer.from(trimmed, "base64");
  if (key.length !== 32) {
    throw new Error(`${label} must encode exactly 32 bytes as base64 or 64 hex characters.`);
  }
  return key;
}

let warnedInvalidKeyId = false;

function getActiveKeyId() {
  let configured = String(process.env.PII_ENCRYPTION_KEY_ID || "").trim();
  if (
    configured.length >= 2 &&
    ((configured.startsWith('"') && configured.endsWith('"')) ||
      (configured.startsWith("'") && configured.endsWith("'")))
  ) {
    configured = configured.slice(1, -1).trim();
  }
  if (!configured) return null;
  if (!/^[A-Za-z0-9._-]{1,32}$/.test(configured)) {
    if (!warnedInvalidKeyId) {
      warnedInvalidKeyId = true;
      console.warn(
        "PII_ENCRYPTION_KEY_ID is invalid (expected a 1-32 char label matching [A-Za-z0-9._-], e.g. 'k1'); ignoring key-id label and encrypting with AES-256-GCM (v1 format)."
      );
    }
    return null;
  }
  return configured;
}

/**
 * Build keyring for zero-downtime rotation:
 * - Active key: PII_ENCRYPTION_KEY (with optional PII_ENCRYPTION_KEY_ID, defaults to "k1" for v2 lookups)
 * - Previous keys: PII_ENCRYPTION_KEYS_PREVIOUS="k1:<hex/b64>,k0:<hex/b64>" (or comma-separated raw keys)
 */
function getKeyRing() {
  const keys = [];
  const byId = new Map();
  if (process.env.PII_ENCRYPTION_KEY) {
    const active = parseKeyMaterial(process.env.PII_ENCRYPTION_KEY, "PII_ENCRYPTION_KEY");
    const activeId = getActiveKeyId();
    keys.push({ id: activeId || "v1", key: active });
    if (activeId) byId.set(activeId, active);
  }
  const previousRaw = String(process.env.PII_ENCRYPTION_KEYS_PREVIOUS || "").trim();
  if (previousRaw) {
    for (const [index, entry] of previousRaw.split(",").map((s) => s.trim()).filter(Boolean).entries()) {
      const sep = entry.indexOf(":");
      const id = sep > 0 ? entry.slice(0, sep).trim() : `prev-${index}`;
      const raw = sep > 0 ? entry.slice(sep + 1).trim() : entry;
      const key = parseKeyMaterial(raw, `PII_ENCRYPTION_KEYS_PREVIOUS[${id}]`);
      keys.push({ id, key });
      if (!byId.has(id)) byId.set(id, key);
    }
  }
  return { keys, byId };
}

function deriveKeyFrom(keyMaterial, context) {
  return Buffer.from(crypto.hkdfSync("sha256", keyMaterial, Buffer.alloc(0), `sk-graphics:${context}:v1`, 32));
}

function deriveKey(context) {
  return deriveKeyFrom(parseKeyMaterial(process.env.PII_ENCRYPTION_KEY, "PII_ENCRYPTION_KEY"), context);
}

function isEncryptedValue(value) {
  if (typeof value !== "string") return false;
  return value.startsWith(V1_PREFIX) || value.startsWith(V2_PREFIX);
}

function encryptPII(value, context) {
  if (value === undefined || value === null || value === "") return value;
  const plaintext = String(value);
  if (isEncryptedValue(plaintext)) return plaintext;
  if (!piiEncryptionEnabled()) {
    if (isPiiEncryptionRequired()) {
      throw new Error("PII_ENCRYPTION_KEY is required in live mode before storing customer data.");
    }
    return plaintext;
  }

  const keyId = getActiveKeyId();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey("encryption"), iv);
  if (keyId) {
    cipher.setAAD(Buffer.from(`sk-graphics:${context}:v2:${keyId}`));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${V2_PREFIX}${keyId}:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
  }

  cipher.setAAD(Buffer.from(`sk-graphics:${context}:v1`));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${V1_PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

function tryDecryptWithKey(keyMaterial, aad, ivText, tagText, ciphertextText) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKeyFrom(keyMaterial, "encryption"), Buffer.from(ivText, "base64url"));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64url")), decipher.final()]).toString("utf8");
}

function decryptPII(value, context) {
  if (value === undefined || value === null || value === "" || !isEncryptedValue(String(value))) return value;
  const parts = String(value).split(":");
  const [prefix, version] = parts;

  const { keys, byId } = getKeyRing();
  if (!keys.length) {
    throw new Error("PII_ENCRYPTION_KEY is not set, so encrypted customer data cannot be read.");
  }

  if (prefix === "enc" && version === "v2") {
    const [, , keyId, ivText, tagText, ciphertextText] = parts;
    if (!keyId || !ivText || !tagText || ciphertextText === undefined) {
      throw new Error("Encrypted PII has an invalid format.");
    }
    const aad = `sk-graphics:${context}:v2:${keyId}`;
    const candidateKeys = [];
    if (byId.has(keyId)) candidateKeys.push(byId.get(keyId));
    for (const entry of keys) {
      if (!candidateKeys.includes(entry.key)) candidateKeys.push(entry.key);
    }
    for (const keyMaterial of candidateKeys) {
      try {
        return tryDecryptWithKey(keyMaterial, aad, ivText, tagText, ciphertextText);
      } catch (_) {}
    }
    throw new Error(`Customer PII could not be decrypted for key id "${keyId}". Check PII_ENCRYPTION_KEY / PII_ENCRYPTION_KEYS_PREVIOUS.`);
  }

  if (prefix === "enc" && version === "v1") {
    const [, , ivText, tagText, ciphertextText] = parts;
    if (!ivText || !tagText || ciphertextText === undefined) {
      throw new Error("Encrypted PII has an invalid format.");
    }
    const aad = `sk-graphics:${context}:v1`;
    for (const entry of keys) {
      try {
        return tryDecryptWithKey(entry.key, aad, ivText, tagText, ciphertextText);
      } catch (_) {}
    }
    throw new Error("Customer PII could not be decrypted. Check the configured PII_ENCRYPTION_KEY before accessing order data.");
  }

  throw new Error("Encrypted PII has an invalid format.");
}

function lastTenDigits(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? digits : "";
}

/** Keyed hash when encryption is on; a plain (unkeyed) hash when it is off in dev/test, so phone lookups work either way. */
function phoneLookupHash(value) {
  const digits = lastTenDigits(value);
  if (!digits) return "";
  if (!piiEncryptionEnabled()) {
    if (isPiiEncryptionRequired()) {
      throw new Error("PII_ENCRYPTION_KEY is required in live mode before indexing customer phone data.");
    }
    return crypto.createHash("sha256").update(`sk-graphics:phone-index:plain:v1:${digits}`).digest("hex");
  }
  return crypto.createHmac("sha256", deriveKey("phone-index")).update(digits).digest("hex");
}

/** Every hash an order for this phone could have been stored with (covers turning encryption on AND rotating keys). */
function phoneLookupHashes(value) {
  const digits = lastTenDigits(value);
  if (!digits) return [];
  const hashes = new Set();
  const { keys } = getKeyRing();
  for (const entry of keys) {
    hashes.add(crypto.createHmac("sha256", deriveKeyFrom(entry.key, "phone-index")).update(digits).digest("hex"));
  }
  hashes.add(crypto.createHash("sha256").update(`sk-graphics:phone-index:plain:v1:${digits}`).digest("hex"));
  return [...hashes];
}

function encryptOrderPII(order) {
  const hash = phoneLookupHash(order.get("customer.phone") || order.get("phone"));
  const scalarPaths = [
    "customerName", "phone", "address", "customer.name", "customer.phone", "customer.address",
    "customer.email", "customer.organizationName", "notes", "customerNotes"
  ];
  for (const field of scalarPaths) {
    const value = order.get(field);
    if (value !== undefined && value !== null && value !== "") order.set(field, encryptPII(value, field));
  }

  if (piiEncryptionEnabled() && order.customer?.location && !order.customer.locationCiphertext) {
    order.customer.locationCiphertext = encryptPII(JSON.stringify(order.customer.location), "customer.location");
    order.customer.location = undefined;
  }

  for (const [index, item] of (order.items || []).entries()) {
    const customization = item.customization;
    if (!customization) continue;
    if (customization.printText) customization.printText = encryptPII(customization.printText, `items.${index}.customization.printText`);
    if (piiEncryptionEnabled() && customization.options !== undefined && customization.options !== null && !customization.optionsCiphertext) {
      customization.optionsCiphertext = encryptPII(JSON.stringify(customization.options), `items.${index}.customization.options`);
      customization.options = undefined;
    }
  }

  if (hash) order.set("phoneLookupHash", hash);
}

function decryptOrderPII(order) {
  const scalarPaths = [
    "customerName", "phone", "address", "customer.name", "customer.phone", "customer.address",
    "customer.email", "customer.organizationName", "notes", "customerNotes"
  ];
  for (const field of scalarPaths) {
    const value = order.get(field);
    if (isEncryptedValue(value)) order.set(field, decryptPII(value, field));
  }

  if (order.customer?.locationCiphertext) {
    order.customer.location = JSON.parse(decryptPII(order.customer.locationCiphertext, "customer.location"));
    order.customer.locationCiphertext = undefined;
  }

  for (const [index, item] of (order.items || []).entries()) {
    const customization = item.customization;
    if (!customization) continue;
    if (isEncryptedValue(customization.printText)) {
      customization.printText = decryptPII(customization.printText, `items.${index}.customization.printText`);
    }
    if (customization.optionsCiphertext) {
      customization.options = JSON.parse(decryptPII(customization.optionsCiphertext, `items.${index}.customization.options`));
      customization.optionsCiphertext = undefined;
    }
  }
}

module.exports = {
  decryptOrderPII,
  decryptPII,
  encryptOrderPII,
  encryptPII,
  phoneLookupHash,
  phoneLookupHashes,
  piiEncryptionEnabled,
  isPiiEncryptionRequired,
  isEncryptedValue,
  getActiveKeyId
};
