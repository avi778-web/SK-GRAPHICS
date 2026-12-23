"use strict";
const crypto = require("crypto");

function safeEqualHex(received, expected) {
  if (typeof received !== "string" || typeof expected !== "string") return false;
  if (!/^[a-f0-9]+$/i.test(received) || received.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(expected, "hex"));
}

/** Checkout handler signature: HMAC_SHA256(order_id + "|" + payment_id, KEY_SECRET) */
function verifyCheckoutSignature({ orderId, paymentId, signature, secret }) {
  if (!orderId || !paymentId || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  return safeEqualHex(String(signature || ""), expected);
}

/** Webhook signature: HMAC_SHA256(RAW request body, WEBHOOK_SECRET). Must use the raw bytes, not re-serialised JSON. */
function verifyWebhookSignature(rawBody, signature, secret) {
  if (!Buffer.isBuffer(rawBody) || !rawBody.length || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeEqualHex(String(signature || ""), expected);
}

module.exports = { verifyCheckoutSignature, verifyWebhookSignature };
