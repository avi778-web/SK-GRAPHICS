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

function getMode() {
  const mode = String(process.env.RAZORPAY_MODE || "").trim().toLowerCase();
  return mode === "live" || mode === "test" ? mode : null;
}
const isLiveMode = () => getMode() === "live";

function getRazorpayCredentials() {
  const mode = getMode();
  if (!mode) return null;
  const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const found = KEY_PREFIX.exec(keyId || "");
  if (!found || found[1] !== mode || !keySecret) return null;
  // Live keys only in Vercel Production; sandbox keys never in Vercel Production (no silent fallback to test mode there).
  if (process.env.VERCEL_ENV && (process.env.VERCEL_ENV === "production") !== (mode === "live")) return null;
  return { keyId, keySecret, mode };
}

/** One webhook secret, set in the Razorpay Dashboard for the mode you are running. */
function getWebhookSecret() {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  return secret && secret.length >= 8 ? secret : null;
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

const toPaise = (rupees) => Math.round(Number(rupees) * 100);

module.exports = { getRazorpayCredentials, getWebhookSecret, getRazorpay, isLiveMode, toPaise };
