"use strict";

const KEY_PREFIX = /^rzp_(test|live)_/;
const MONGO_URI_PREFIX = /^mongodb(\+srv)?:\/\//;

function decodePiiKey(value) {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  const key = /^[a-f0-9]{64}$/i.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : Buffer.from(trimmed, "base64");
  return key.length === 32 ? key : null;
}

function getMongoUri(env = process.env) {
  return (
    env.MONGODB_CONNECTION_STRING_3 ||
    env.MONGODB_URI ||
    env.MONGODB_CONNECTION_STRING ||
    env.MONGO_URI ||
    ""
  ).trim();
}

function isLiveEnvironment(env = process.env) {
  const mode = String(env.RAZORPAY_MODE || "").trim().toLowerCase();
  return mode === "live" || env.VERCEL_ENV === "production";
}

/**
 * Validate required runtime environment variables.
 * NEVER returns or logs secret values — only variable names and concise error reasons.
 */
function validateEnv({ env = process.env, strict } = {}) {
  const isStrict = strict !== undefined
    ? Boolean(strict)
    : isLiveEnvironment(env) || String(env.ENFORCE_ENV_VALIDATION || "").toLowerCase() === "true";

  const mode = String(env.RAZORPAY_MODE || "").trim().toLowerCase();
  const keyId = String(env.RAZORPAY_KEY_ID || env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || "").trim();
  const webhookSecret = String(env.RAZORPAY_WEBHOOK_SECRET || "").trim();
  const mongoUri = getMongoUri(env);
  const blobToken = String(env.BLOB_READ_WRITE_TOKEN || "").trim();
  const adminToken = String(env.ADMIN_API_TOKEN || "").trim();
  const viewerToken = String(env.ADMIN_VIEWER_TOKEN || "").trim();
  const piiKey = String(env.PII_ENCRYPTION_KEY || "").trim();
  let piiKeyId = String(env.PII_ENCRYPTION_KEY_ID || "").trim();
  if (
    piiKeyId.length >= 2 &&
    ((piiKeyId.startsWith('"') && piiKeyId.endsWith('"')) ||
      (piiKeyId.startsWith("'") && piiKeyId.endsWith("'")))
  ) {
    piiKeyId = piiKeyId.slice(1, -1).trim();
  }
  const piiPrevious = String(env.PII_ENCRYPTION_KEYS_PREVIOUS || "").trim();

  const errors = [];
  const warnings = [];
  const checks = {
    razorpayMode: false,
    razorpayKeyId: false,
    razorpayKeySecret: false,
    razorpayWebhookSecret: false,
    mongodbUri: false,
    blobReadWriteToken: false,
    adminApiToken: false,
    piiEncryptionKey: false
  };

  // 1. RAZORPAY_MODE
  if (env.VERCEL_ENV === "production" && mode !== "live") {
    errors.push("RAZORPAY_MODE must be set to 'live' in Vercel Production.");
  } else if (mode === "live" || mode === "test") {
    checks.razorpayMode = true;
  } else if (isStrict) {
    errors.push("RAZORPAY_MODE is missing or invalid (expected 'live').");
  } else {
    warnings.push("RAZORPAY_MODE is not set (expected 'live' in production or 'test' locally).");
  }

  // 2. RAZORPAY_KEY_ID
  const prefixMatch = KEY_PREFIX.exec(keyId);
  if (!keyId) {
    (isStrict ? errors : warnings).push("RAZORPAY_KEY_ID is missing.");
  } else if (!prefixMatch) {
    errors.push("RAZORPAY_KEY_ID must start with 'rzp_live_' or 'rzp_test_'.");
  } else if ((mode === "live" || mode === "test") && prefixMatch[1] !== mode) {
    errors.push(`RAZORPAY_KEY_ID prefix does not match RAZORPAY_MODE='${mode}'.`);
  } else {
    checks.razorpayKeyId = true;
  }

  // 3. RAZORPAY_KEY_SECRET
  if (!keySecret) {
    (isStrict ? errors : warnings).push("RAZORPAY_KEY_SECRET is missing.");
  } else {
    checks.razorpayKeySecret = true;
  }

  // 4. RAZORPAY_WEBHOOK_SECRET
  if (!webhookSecret) {
    (isStrict ? errors : warnings).push("RAZORPAY_WEBHOOK_SECRET is missing.");
  } else if (webhookSecret.length < 8) {
    errors.push("RAZORPAY_WEBHOOK_SECRET must be at least 8 characters.");
  } else {
    checks.razorpayWebhookSecret = true;
    if (isStrict && webhookSecret.length < 16) {
      warnings.push("RAZORPAY_WEBHOOK_SECRET is shorter than 16 characters; use a stronger secret.");
    }
  }

  // 5. MONGODB_URI
  if (!mongoUri) {
    (isStrict ? errors : warnings).push("MONGODB_URI is missing.");
  } else if (!MONGO_URI_PREFIX.test(mongoUri)) {
    errors.push("MONGODB_URI must start with 'mongodb://' or 'mongodb+srv://'.");
  } else {
    checks.mongodbUri = true;
  }

  // 6. BLOB_READ_WRITE_TOKEN
  if (!blobToken) {
    (isStrict ? errors : warnings).push("BLOB_READ_WRITE_TOKEN is missing.");
  } else {
    checks.blobReadWriteToken = true;
  }

  // 7. ADMIN_API_TOKEN (+ optional ADMIN_VIEWER_TOKEN)
  if (!adminToken) {
    (isStrict ? errors : warnings).push("ADMIN_API_TOKEN is missing.");
  } else if (adminToken.length < 32) {
    errors.push("ADMIN_API_TOKEN must be at least 32 characters.");
  } else {
    checks.adminApiToken = true;
  }
  if (viewerToken && viewerToken.length < 32) {
    errors.push("ADMIN_VIEWER_TOKEN must be at least 32 characters when configured.");
  }

  // 8. PII_ENCRYPTION_KEY (+ optional key-id rotation vars)
  if (!piiKey) {
    (isStrict ? errors : warnings).push("PII_ENCRYPTION_KEY is missing (required in live mode before accepting orders).");
  } else if (!decodePiiKey(piiKey)) {
    errors.push("PII_ENCRYPTION_KEY must encode exactly 32 bytes as 64 hex chars or base64.");
  } else {
    checks.piiEncryptionKey = true;
  }
  if (piiKeyId && !/^[A-Za-z0-9._-]{1,32}$/.test(piiKeyId)) {
    errors.push("PII_ENCRYPTION_KEY_ID must be 1-32 characters matching [A-Za-z0-9._-].");
  }
  if (piiPrevious) {
    const entries = piiPrevious.split(",").map((part) => part.trim()).filter(Boolean);
    for (const entry of entries) {
      const sep = entry.indexOf(":");
      const kid = sep > 0 ? entry.slice(0, sep).trim() : "";
      const rawKey = sep > 0 ? entry.slice(sep + 1).trim() : entry;
      if ((sep > 0 && !/^[A-Za-z0-9._-]{1,32}$/.test(kid)) || !decodePiiKey(rawKey)) {
        errors.push("PII_ENCRYPTION_KEYS_PREVIOUS contains an invalid entry (expected 'kid:key' with a 32-byte key).");
        break;
      }
    }
  }

  return {
    ok: errors.length === 0,
    strict: isStrict,
    mode: mode || "unset",
    checks,
    errors,
    warnings
  };
}

function assertStartupEnv(env = process.env) {
  const result = validateEnv({ env });
  if (result.warnings.length) {
    for (const warning of result.warnings) {
      console.warn(`ENV WARNING: ${warning}`);
    }
  }
  if (!result.ok) {
    const error = new Error(
      `Environment validation failed:\n${result.errors.map((e) => `  - ${e}`).join("\n")}`
    );
    error.code = "ENV_VALIDATION_FAILED";
    error.validation = result;
    throw error;
  }
  return result;
}

module.exports = {
  validateEnv,
  assertStartupEnv,
  isLiveEnvironment,
  decodePiiKey,
  getMongoUri
};
