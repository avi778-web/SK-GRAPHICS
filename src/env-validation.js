"use strict";

const { cleanEnv, cleanMode } = require("./payments/config");
const { decodeKeyMaterial, parsePreviousKeys, KEY_ID_PATTERN } = require("./pii-crypto");

const KEY_PREFIX = /^rzp_(test|live)_/;
const MONGO_URI_PREFIX = /^mongodb(\+srv)?:\/\//;

function decodePiiKey(value) {
  return decodeKeyMaterial(value);
}

function getMongoUri(env = process.env) {
  return cleanEnv(
    env.MONGODB_CONNECTION_STRING_3 ||
    env.MONGODB_URI ||
    env.MONGODB_CONNECTION_STRING ||
    env.MONGO_URI ||
    ""
  );
}

function isLiveEnvironment(env = process.env) {
  const mode = cleanMode(env.RAZORPAY_MODE);
  const vercelEnv = cleanEnv(env.VERCEL_ENV, { stripComment: true }).toLowerCase();
  const nodeEnv = cleanEnv(env.NODE_ENV, { stripComment: true }).toLowerCase();
  return mode === "live" || vercelEnv === "production" || nodeEnv === "production";
}

/**
 * Validate required runtime environment variables.
 * NEVER returns or logs secret values — only variable names and concise error reasons.
 */
function validateEnv({ env = process.env, strict } = {}) {
  const enforceFlag = cleanEnv(env.ENFORCE_ENV_VALIDATION).toLowerCase() === "true";
  const isStrict = strict !== undefined
    ? Boolean(strict)
    : isLiveEnvironment(env) || enforceFlag;

  const mode = cleanMode(env.RAZORPAY_MODE);
  const keyId = cleanEnv(env.RAZORPAY_KEY_ID || env.NEXT_PUBLIC_RAZORPAY_KEY_ID, { stripComment: true });
  const keySecret = cleanEnv(env.RAZORPAY_KEY_SECRET, { stripComment: true });
  const webhookSecret = cleanEnv(env.RAZORPAY_WEBHOOK_SECRET, { stripComment: true });
  const mongoUri = getMongoUri(env);
  const blobToken = cleanEnv(env.BLOB_READ_WRITE_TOKEN);
  const adminToken = cleanEnv(env.ADMIN_API_TOKEN);
  const viewerToken = cleanEnv(env.ADMIN_VIEWER_TOKEN);
  const piiKey = cleanEnv(env.PII_ENCRYPTION_KEY, { stripComment: true });
  const piiKeyId = cleanEnv(env.PII_ENCRYPTION_KEY_ID, { stripComment: true });
  const piiPrevious = cleanEnv(env.PII_ENCRYPTION_KEYS_PREVIOUS, { stripComment: true });
  const vercelEnv = cleanEnv(env.VERCEL_ENV, { stripComment: true }).toLowerCase();
  const nodeEnv = cleanEnv(env.NODE_ENV, { stripComment: true }).toLowerCase();
  const isProdEnv = vercelEnv === "production" || nodeEnv === "production";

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
    adminViewerToken: false,
    piiEncryptionKey: false,
    piiKeyring: false
  };

  // 1. RAZORPAY_MODE (explicit production vs non-production guard)
  if (isProdEnv && mode !== "live") {
    errors.push("RAZORPAY_MODE must be set to 'live' when NODE_ENV or VERCEL_ENV is 'production'.");
  } else if (vercelEnv === "preview" && mode === "live") {
    errors.push("RAZORPAY_MODE cannot be 'live' in Vercel preview.");
  } else if (mode === "live" || mode === "test") {
    checks.razorpayMode = true;
  } else if (isStrict) {
    errors.push("RAZORPAY_MODE is missing or invalid (expected 'live' in production or 'test' in development).");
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
    errors.push(`RAZORPAY_KEY_ID prefix ('rzp_${prefixMatch[1]}_') does not match RAZORPAY_MODE='${mode}'.`);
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
  } else if (/^https?:\/\//i.test(webhookSecret)) {
    errors.push("RAZORPAY_WEBHOOK_SECRET must be the Razorpay webhook signing secret, not a URL.");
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

  // 7. ADMIN_API_TOKEN & ADMIN_VIEWER_TOKEN (separate >= 32 char secrets)
  if (!adminToken) {
    (isStrict ? errors : warnings).push("ADMIN_API_TOKEN is missing.");
  } else if (adminToken.length < 32) {
    errors.push("ADMIN_API_TOKEN must be at least 32 characters.");
  } else {
    checks.adminApiToken = true;
  }

  if (!viewerToken) {
    (isStrict ? errors : warnings).push("ADMIN_VIEWER_TOKEN is missing (required >= 32 chars for read-only admin access).");
  } else if (viewerToken.length < 32) {
    errors.push("ADMIN_VIEWER_TOKEN must be at least 32 characters.");
  } else if (adminToken && viewerToken === adminToken) {
    errors.push("ADMIN_VIEWER_TOKEN must be distinct from ADMIN_API_TOKEN.");
  } else {
    checks.adminViewerToken = true;
  }

  // 8. PII_ENCRYPTION_KEY (+ key-id & rotation keyring validation)
  const piiKeyHint = "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"";
  if (!piiKey) {
    (isStrict ? errors : warnings).push(`PII_ENCRYPTION_KEY is missing (required in live mode before accepting orders). ${piiKeyHint}`);
  } else if (!decodePiiKey(piiKey)) {
    errors.push(`PII_ENCRYPTION_KEY must encode exactly 32 bytes as 64 hex chars (or canonical base64). ${piiKeyHint}`);
  } else {
    checks.piiEncryptionKey = true;
  }

  let keyringOk = checks.piiEncryptionKey;
  if (piiKeyId && !KEY_ID_PATTERN.test(piiKeyId)) {
    const msg = "PII_ENCRYPTION_KEY_ID is invalid (expected 1-32 chars matching [A-Za-z0-9._-]); ignoring label and using AES-256-GCM v1 format.";
    (enforceFlag ? errors : warnings).push(msg);
  }
  if (piiPrevious) {
    const parsedPrev = parsePreviousKeys(piiPrevious);
    if (parsedPrev.errors.length) {
      errors.push(...parsedPrev.errors);
      keyringOk = false;
    } else if (piiKeyId && parsedPrev.entries.some((entry) => entry.id === piiKeyId)) {
      errors.push(`PII_ENCRYPTION_KEYS_PREVIOUS must not reuse active PII_ENCRYPTION_KEY_ID '${piiKeyId}'.`);
      keyringOk = false;
    }
  }
  checks.piiKeyring = keyringOk;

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
