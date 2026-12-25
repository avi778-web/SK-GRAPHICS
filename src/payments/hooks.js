"use strict";
const crypto = require("crypto");
const OrderModel = require("../models/order.model");
const CouponClaimModel = require("../models/coupon-claim.model");

const shortId = (order) => String(order._id).slice(-6).toUpperCase();

/**
 * Order-confirmation hook. Plug email / WhatsApp here. Set ORDER_CONFIRMATION_WEBHOOK_URL to forward a signed JSON
 * payload to Make / Zapier / n8n / your own mailer. Called at most once per order (claimed atomically).
 */
function isSafeWebhookUrl(rawUrl) {
  let parsed;
  try { parsed = new URL(rawUrl); } catch (_) { return false; }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === "localhost" || host === "metadata.google.internal" || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === "::1" || host === "[::1]") return false;
  return true;
}

async function notifyOrderConfirmed(order) {
  console.log(`ORDER CONFIRMED SK-${shortId(order)} total=${order.total}`);
  const url = process.env.ORDER_CONFIRMATION_WEBHOOK_URL;
  if (!url || !isSafeWebhookUrl(url)) return;
  const body = JSON.stringify({
    event: "order.confirmed",
    orderId: shortId(order),
    trackingId: `SK-${shortId(order)}`,
    total: order.total,
    paymentId: order.transactionId,
    customer: { name: order.customer?.name || order.customerName, phone: order.customer?.phone || order.phone, email: order.customer?.email },
    items: (order.items || []).map(item => ({ name: item.name, quantity: item.quantity }))
  });
  const headers = { "Content-Type": "application/json" };
  if (process.env.ORDER_CONFIRMATION_WEBHOOK_SECRET) headers["x-sk-signature"] = crypto.createHmac("sha256", process.env.ORDER_CONFIRMATION_WEBHOOK_SECRET).update(body).digest("hex");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try { await fetch(url, { method: "POST", headers, body, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

/** Idempotent: safe to call from verify, webhook and webhook retries. */
async function onOrderPaid(orderId) {
  const order = await OrderModel.findById(orderId);
  if (!order) return;
  if (order.appliedCoupons?.length) {
    try {
      await CouponClaimModel.updateMany(
        { code: { $in: order.appliedCoupons }, reservationId: order.couponReservationId || order.idempotencyKey, state: "reserved" },
        { $set: { state: "redeemed", orderId: order._id } }
      );
    } catch (error) { console.error("PAID ORDER COUPON RECONCILIATION ERROR:", error.name || "DatabaseError"); }
  }
  const claimed = await OrderModel.findOneAndUpdate({ _id: order._id, confirmationSentAt: { $exists: false } }, { $set: { confirmationSentAt: new Date() } });
  if (!claimed) return;
  try { await notifyOrderConfirmed(order); }
  catch (error) { console.error("ORDER CONFIRMATION HOOK ERROR:", error.name || "HookError"); }
}

module.exports = { onOrderPaid, notifyOrderConfirmed };
