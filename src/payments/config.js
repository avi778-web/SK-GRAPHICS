"use strict";
const crypto = require("crypto");
const Razorpay = require("razorpay");

/**
 * Credentials are read ONLY from environment variables and never leave the server. There are NO built-in or
 * fallback keys: without RAZORPAY_MODE the payment features report "not configured" instead of guessing a mode.
 *   RAZORPAY_MODE=live  -> requires live-prefixed keys, and on Vercel only the Production environment.
 *   RAZORPAY_MODE=test  -> requires test-prefixed keys (local development / staging only).
 */
const KEY_PREFIX = /^rzp_(test|live)_/;

function cleanEnv(value, { stripComment = false } = {}) {
  let text = String(value || "").replace(/^\uFEFF/, "").trim();
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'")))
  ) {
    text = text.slice(1, -1).trim();
  }
  if (stripComment) {
    text = text.replace(/\s+#.*$/, "").trim();
    if (
      text.length >= 2 &&
      ((text.startsWith('"') && text.endsWith('"')) ||
        (text.startsWith("'") && text.endsWith("'")))
    ) {
      text = text.slice(1, -1).trim();
    }
  }
  return text;
}

function cleanMode(value) {
  let text = cleanEnv(value, { stripComment: true }).replace(/^RAZORPAY_MODE\s*=\s*/i, "");
  text = cleanEnv(text, { stripComment: true }).replace(/#.*$/, "").trim().toLowerCase();
  return text;
}

function getMode() {
  const mode = cleanMode(process.env.RAZORPAY_MODE);
  return mode === "live" || mode === "test" ? mode : null;
}
const isLiveMode = () => getMode() === "live";

function diagnoseRazorpayConfig() {
  const rawMode = cleanMode(process.env.RAZORPAY_MODE);
  const keyId = cleanEnv(process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID, { stripComment: true });
  const keySecret = cleanEnv(process.env.RAZORPAY_KEY_SECRET, { stripComment: true });
  const vercelEnv = cleanEnv(process.env.VERCEL_ENV, { stripComment: true }).toLowerCase();
  const nodeEnv = cleanEnv(process.env.NODE_ENV, { stripComment: true }).toLowerCase();
  const issues = [];
  if (!rawMode) issues.push("RAZORPAY_MODE is missing (set RAZORPAY_MODE=live in production or test in dev/staging)");
  else if (rawMode !== "live" && rawMode !== "test") issues.push("RAZORPAY_MODE must be 'live' or 'test' (remove extra text, quotes, or # comments from the secret value)");
  const found = KEY_PREFIX.exec(keyId);
  if (!keyId) issues.push("RAZORPAY_KEY_ID is missing");
  else if (!found) issues.push("RAZORPAY_KEY_ID must start with 'rzp_live_' or 'rzp_test_'");
  else if ((rawMode === "live" || rawMode === "test") && found[1] !== rawMode) {
    issues.push(`RAZORPAY_KEY_ID prefix ('rzp_${found[1]}_') does not match RAZORPAY_MODE='${rawMode}'`);
  }
  if (!keySecret) issues.push("RAZORPAY_KEY_SECRET is missing");
  if (vercelEnv && (rawMode === "live" || rawMode === "test") && (vercelEnv === "production") !== (rawMode === "live")) {
    issues.push(`RAZORPAY_MODE='${rawMode}' is not allowed when VERCEL_ENV='${vercelEnv}'`);
  }
  if (nodeEnv === "production" && rawMode === "test") {
    issues.push("RAZORPAY_MODE='test' is not allowed when NODE_ENV='production'");
  }
  return issues;
}

function getRazorpayCredentials() {
  const mode = getMode();
  if (!mode) return null;
  const keyId = cleanEnv(process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID, { stripComment: true });
  const keySecret = cleanEnv(process.env.RAZORPAY_KEY_SECRET, { stripComment: true });
  const vercelEnv = cleanEnv(process.env.VERCEL_ENV, { stripComment: true }).toLowerCase();
  const nodeEnv = cleanEnv(process.env.NODE_ENV, { stripComment: true }).toLowerCase();
  const found = KEY_PREFIX.exec(keyId);
  if (!found || found[1] !== mode || !keySecret) return null;
  // Live keys only in Vercel Production; sandbox keys never in Vercel Production or NODE_ENV=production.
  if (vercelEnv && (vercelEnv === "production") !== (mode === "live")) return null;
  if (nodeEnv === "production" && mode === "test") return null;
  return { keyId, keySecret, mode };
}

/** One webhook secret, set in the Razorpay Dashboard for the mode you are running. */
function getWebhookSecret() {
  const secret = cleanEnv(process.env.RAZORPAY_WEBHOOK_SECRET, { stripComment: true });
  if (!secret || secret.length < 8 || /^https?:\/\//i.test(secret)) return null;
  return secret;
}

let client = null;
let clientFingerprint = null;
function getRazorpay() {
  const credentials = getRazorpayCredentials();
  if (!credentials) return null;
  const fingerprint = `${credentials.keyId}:${crypto.createHash("sha256").update(credentials.keySecret).digest("hex")}`;
  if (!client || clientFingerprint !== fingerprint) {
    client = new Razorpay({ key_id: credentials.keyId, key_secret: credentials.keySecret });
    clientFingerprint = fingerprint;
  }
  return client;
}

function inspectRazorpayConfig(env = process.env) {
  const rawMode = cleanMode(env.RAZORPAY_MODE);
  const keyId = cleanEnv(env.RAZORPAY_KEY_ID || env.NEXT_PUBLIC_RAZORPAY_KEY_ID, { stripComment: true });
  const keySecret = cleanEnv(env.RAZORPAY_KEY_SECRET, { stripComment: true });
  const webhookSecret = cleanEnv(env.RAZORPAY_WEBHOOK_SECRET, { stripComment: true });
  const vercelEnv = cleanEnv(env.VERCEL_ENV, { stripComment: true }).toLowerCase();
  const nodeEnv = cleanEnv(env.NODE_ENV, { stripComment: true }).toLowerCase();
  const found = KEY_PREFIX.exec(keyId);
  const validMode = rawMode === "live" || rawMode === "test";
  const keyPrefix = found ? `rzp_${found[1]}_` : null;
  const keyPrefixMatch = Boolean(validMode && found && found[1] === rawMode);
  const webhookLooksLikeUrl = /^https?:\/\//i.test(webhookSecret);
  const webhookSecretConfigured = Boolean(webhookSecret && webhookSecret.length >= 8 && !webhookLooksLikeUrl);
  const missingEnv = [];
  if (!rawMode) missingEnv.push("RAZORPAY_MODE");
  if (!keyId) missingEnv.push("RAZORPAY_KEY_ID");
  if (!keySecret) missingEnv.push("RAZORPAY_KEY_SECRET");
  if (!webhookSecret) missingEnv.push("RAZORPAY_WEBHOOK_SECRET");
  const issues = [];
  if (!rawMode) issues.push("RAZORPAY_MODE is missing (set RAZORPAY_MODE=live in production or test in dev/staging)");
  else if (!validMode) issues.push("RAZORPAY_MODE must be 'live' or 'test' (remove extra text, quotes, or # comments from the secret value)");
  if (!keyId) issues.push("RAZORPAY_KEY_ID is missing");
  else if (!found) issues.push("RAZORPAY_KEY_ID must start with 'rzp_live_' or 'rzp_test_'");
  else if (validMode && found[1] !== rawMode) {
    issues.push(`RAZORPAY_KEY_ID prefix ('rzp_${found[1]}_') does not match RAZORPAY_MODE='${rawMode}'`);
  }
  if (!keySecret) issues.push("RAZORPAY_KEY_SECRET is missing");
  if (webhookLooksLikeUrl) issues.push("RAZORPAY_WEBHOOK_SECRET must be the Razorpay webhook signing secret, not a URL");
  else if (!webhookSecret) issues.push("RAZORPAY_WEBHOOK_SECRET is missing");
  else if (webhookSecret.length < 8) issues.push("RAZORPAY_WEBHOOK_SECRET must be at least 8 characters");
  if (vercelEnv && validMode && (vercelEnv === "production") !== (rawMode === "live")) {
    issues.push(`RAZORPAY_MODE='${rawMode}' is not allowed when VERCEL_ENV='${vercelEnv}'`);
  }
  if (nodeEnv === "production" && rawMode === "test") {
    issues.push("RAZORPAY_MODE='test' is not allowed when NODE_ENV='production'");
  }
  return {
    razorpayMode: validMode ? rawMode : (rawMode ? "invalid" : "unset"),
    keyPrefixMatch,
    keyPrefix,
    webhookSecretConfigured,
    missingEnv,
    issues
  };
}

const toPaise = (rupees) => Math.round(Number(rupees) * 100);

module.exports = { cleanEnv, cleanMode, getRazorpayCredentials, getWebhookSecret, getRazorpay, isLiveMode, toPaise, diagnoseRazorpayConfig, inspectRazorpayConfig };
