const crypto = require("crypto");

const V1_PREFIX = "enc:v1:";
const V2_PREFIX = "enc:v2:";

const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const HEX_32_PATTERN = /^[a-f0-9]{64}$/i;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function cleanEnv(value) {
  let text = String(value || "").trim();
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'")))
  ) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

/** Strict 32-byte key decoder: accepts 64 hex chars OR canonical base64 decoding to exactly 32 bytes. */
function decodeKeyMaterial(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = cleanEnv(raw);
  if (!trimmed) return null;
  if (HEX_32_PATTERN.test(trimmed)) {
    const key = Buffer.from(trimmed, "hex");
    return key.length === 32 ? key : null;
  }
  if (BASE64_PATTERN.test(trimmed) && trimmed.length === 44) {
    const key = Buffer.from(trimmed, "base64");
    if (key.length === 32 && key.toString("base64") === trimmed) return key;
  }
  return null;
}

/** True when a valid 32-byte PII_ENCRYPTION_KEY is configured. */
function piiEncryptionEnabled() {
  return Boolean(cleanEnv(process.env.PII_ENCRYPTION_KEY));
}

/** True in live Razorpay mode, Vercel Production, or NODE_ENV=production, where plaintext PII storage is forbidden. */
function isPiiEncryptionRequired() {
  const mode = cleanEnv(process.env.RAZORPAY_MODE).toLowerCase();
  const vercelEnv = cleanEnv(process.env.VERCEL_ENV).toLowerCase();
  const nodeEnv = cleanEnv(process.env.NODE_ENV).toLowerCase();
  return mode === "live" || vercelEnv === "production" || nodeEnv === "production";
}

function parseKeyMaterial(raw, label = "PII_ENCRYPTION_KEY") {
  if (!raw || typeof raw !== "string" || !cleanEnv(raw)) {
    throw new Error(`${label} is not set, so encrypted customer data cannot be read.`);
  }
  const key = decodeKeyMaterial(raw);
  if (!key) {
    throw new Error(`${label} must encode exactly 32 bytes as 64 hex characters or canonical base64.`);
  }
  return key;
}

let warnedInvalidKeyId = false;

function getActiveKeyId() {
  const configured = cleanEnv(process.env.PII_ENCRYPTION_KEY_ID);
  if (!configured) return null;
  if (!KEY_ID_PATTERN.test(configured)) {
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
 * Parse and validate PII_ENCRYPTION_KEYS_PREVIOUS="k1:<hex/b64>,k0:<hex/b64>".
 * Returns { entries: [{ id, key }], errors: string[] } without ever echoing key values.
 */
function parsePreviousKeys(rawInput) {
  const cleaned = cleanEnv(rawInput);
  if (!cleaned) return { entries: [], errors: [] };
  const entries = [];
  const errors = [];
  const seenIds = new Set();

  for (const [index, part] of cleaned.split(",").map((s) => s.trim()).filter(Boolean).entries()) {
    const sep = part.indexOf(":");
    const hasId = sep >= 0;
    const id = hasId ? cleanEnv(part.slice(0, sep)) : `prev-${index}`;
    const rawKey = hasId ? cleanEnv(part.slice(sep + 1)) : cleanEnv(part);

    if (hasId && !KEY_ID_PATTERN.test(id)) {
      errors.push(`PII_ENCRYPTION_KEYS_PREVIOUS entry #${index + 1} has an invalid key id (expected 1-32 chars matching [A-Za-z0-9._-]).`);
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`PII_ENCRYPTION_KEYS_PREVIOUS contains duplicate key id '${id}'.`);
      continue;
    }
    const key = decodeKeyMaterial(rawKey);
    if (!key) {
      errors.push(`PII_ENCRYPTION_KEYS_PREVIOUS[${id}] must encode exactly 32 bytes as 64 hex characters or canonical base64.`);
      continue;
    }
    seenIds.add(id);
    entries.push({ id, key });
  }
  return { entries, errors };
}

/**
 * Build keyring for zero-downtime rotation:
 * - Active key: PII_ENCRYPTION_KEY (with optional PII_ENCRYPTION_KEY_ID)
 * - Previous keys: PII_ENCRYPTION_KEYS_PREVIOUS="k1:<hex/b64>,k0:<hex/b64>"
 */
function getKeyRing() {
  const keys = [];
  const byId = new Map();
  const activeRaw = cleanEnv(process.env.PII_ENCRYPTION_KEY);
  if (activeRaw) {
    const active = parseKeyMaterial(activeRaw, "PII_ENCRYPTION_KEY");
    const activeId = getActiveKeyId();
    keys.push({ id: activeId || "v1", key: active });
    if (activeId) byId.set(activeId, active);
  }
  const previousRaw = cleanEnv(process.env.PII_ENCRYPTION_KEYS_PREVIOUS);
  if (previousRaw) {
    const { entries, errors } = parsePreviousKeys(previousRaw);
    if (errors.length) {
      throw new Error(errors[0]);
    }
    for (const entry of entries) {
      keys.push(entry);
      if (!byId.has(entry.id)) byId.set(entry.id, entry.key);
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
  getActiveKeyId,
  decodeKeyMaterial,
  parsePreviousKeys,
  KEY_ID_PATTERN
};
