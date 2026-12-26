"use strict";
const crypto = require("crypto");
const { getWebhookSecret } = require("./config");
const { verifyWebhookSignature } = require("./signature");
const { classifyExistingEvent, sanitizeWebhookPayload } = require("./state");

const MAX_BODY_BYTES = 1024 * 1024;

function createWebhookHandler({ ensureDatabase, WebhookEvent = require("../models/webhook-event.model"), service = require("./service") }) {
  const entityOf = (payload, key) => payload?.payload?.[key]?.entity;

  async function dispatch(payload) {
    switch (payload.event) {
      case "payment.captured":
      case "order.paid": {
        const payment = entityOf(payload, "payment");
        return payment ? service.recordCapturedPayment(payment, { source: "webhook" }) : { outcome: "no_payment_entity", ignored: true };
      }
      case "qr_code.credited": {
        const payment = entityOf(payload, "payment");
        const qr = entityOf(payload, "qr_code");
        if (!payment) return { outcome: "no_payment_entity", ignored: true };
        const merged = { ...payment, notes: { ...(qr?.notes || {}), ...(payment.notes || {}) } };
        return service.recordCapturedPayment(merged, { source: "webhook_qr" });
      }
      case "payment.authorized": {
        const payment = entityOf(payload, "payment");
        return payment ? service.markAuthorized(payment, { source: "webhook" }) : { outcome: "no_payment_entity", ignored: true };
      }
      case "payment.failed": {
        const payment = entityOf(payload, "payment");
        return payment ? service.markPaymentFailed(payment, { source: "webhook" }) : { outcome: "no_payment_entity", ignored: true };
      }
      case "refund.processed":
      case "refund.failed":
      case "refund.created":
        return service.syncRefund(entityOf(payload, "refund"), { source: "webhook" });
      default:
        return { outcome: "unsubscribed_event", ignored: true };
    }
  }

  async function claim(eventId, payload, payloadHash) {
    const refs = {
      razorpayOrderId: entityOf(payload, "payment")?.order_id || entityOf(payload, "order")?.id,
      razorpayPaymentId: entityOf(payload, "payment")?.id,
      razorpayRefundId: entityOf(payload, "refund")?.id
    };
    try {
      await WebhookEvent.create({ eventId, event: payload.event, payloadHash, status: "processing", attempts: 1, lockedAt: new Date(), refs, payload: sanitizeWebhookPayload(payload) });
      return "claimed";
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
    const existing = await WebhookEvent.findOne({ eventId }).lean();
    const verdict = classifyExistingEvent(existing);
    if (verdict === "duplicate" || verdict === "in_flight") return verdict;
    const reclaimed = await WebhookEvent.findOneAndUpdate(
      { eventId, $or: [{ status: "failed" }, { status: "processing", lockedAt: { $lt: new Date(Date.now() - 120000) } }] },
      { $set: { status: "processing", lockedAt: new Date() }, $inc: { attempts: 1 } },
      { new: true }
    );
    return reclaimed ? "claimed" : "in_flight";
  }

  return async function razorpayWebhook(req, res) {
    res.set("Cache-Control", "no-store");
    const secret = getWebhookSecret();
    if (!secret) {
      console.error("RAZORPAY WEBHOOK: RAZORPAY_WEBHOOK_SECRET is not configured");
      return res.status(503).json({ ok: false });
    }
    const raw = req.rawBody;
    if (!Buffer.isBuffer(raw) || !raw.length || raw.length > MAX_BODY_BYTES) {
      console.error("RAZORPAY WEBHOOK: raw body unavailable or too large");
      return res.status(400).json({ ok: false });
    }
    if (!verifyWebhookSignature(raw, req.get("x-razorpay-signature"), secret)) {
      console.error("RAZORPAY WEBHOOK: invalid signature");
      return res.status(400).json({ ok: false });
    }
    let payload;
    try { payload = JSON.parse(raw.toString("utf8")); } catch (_) { return res.status(400).json({ ok: false }); }
    if (!payload || typeof payload.event !== "string") return res.status(400).json({ ok: false });

    const payloadHash = crypto.createHash("sha256").update(raw).digest("hex");
    const eventId = String(req.get("x-razorpay-event-id") || "").trim().slice(0, 140) || `sha256:${payloadHash}`;

    if (!(await ensureDatabase())) return res.status(503).set("Retry-After", "30").json({ ok: false, message: "database unavailable" });

    try {
      const verdict = await claim(eventId, payload, payloadHash);
      if (verdict === "duplicate") return res.json({ ok: true, duplicate: true });
      if (verdict === "in_flight") return res.status(503).set("Retry-After", "30").json({ ok: false, message: "event is being processed" });

      const result = await dispatch(payload);
      await WebhookEvent.updateOne({ eventId }, { $set: { status: result.ignored ? "ignored" : "processed", outcome: String(result.outcome || "").slice(0, 80), processedAt: new Date() }, $unset: { error: "", lockedAt: "" } });
      return res.json({ ok: true, outcome: result.outcome });
    } catch (error) {
      if (error?.code === "PII_ENCRYPTION_KEY_MISSING" || error?.code === "PII_ENCRYPTION_KEY_INVALID") {
        console.error("RAZORPAY WEBHOOK PII KEY ERROR:", payload.event, error.code);
        await WebhookEvent.updateOne({ eventId }, { $set: { status: "failed", error: error.code }, $unset: { lockedAt: "" } }).catch(() => {});
        return res.status(503).set("Retry-After", "60").json({
          ok: false,
          errorCode: error.code,
          message: error.message,
          missingEnv: error.code === "PII_ENCRYPTION_KEY_MISSING" ? ["PII_ENCRYPTION_KEY"] : []
        });
      }
      console.error("RAZORPAY WEBHOOK PROCESSING ERROR:", payload.event, error.message);
      await WebhookEvent.updateOne({ eventId }, { $set: { status: "failed", error: String(error.message || "error").slice(0, 400) }, $unset: { lockedAt: "" } }).catch(() => {});
      // Non-2xx => Razorpay retries the delivery with backoff.
      return res.status(500).json({ ok: false });
    }
  };
}

module.exports = { createWebhookHandler };
