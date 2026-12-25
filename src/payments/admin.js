"use strict";
const crypto = require("crypto");
const express = require("express");
const mongoose = require("mongoose");
const { z } = require("zod");
const OrderModel = require("../models/order.model");
const PaymentAttempt = require("../models/payment-attempt.model");
const RefundLog = require("../models/refund-log.model");
const WebhookEvent = require("../models/webhook-event.model");
const { issueRefund } = require("./refunds");
const { cleanEnv, getRazorpayCredentials } = require("./config");

const digest = (value) => crypto.createHash("sha256").update(String(value)).digest();
const failedAuth = new Map();

/** Bearer-token auth with two roles. ADMIN_API_TOKEN => admin (can refund). ADMIN_VIEWER_TOKEN => read-only. Tokens must be >= 32 chars. */
function identify(req) {
  const match = (req.get("authorization") || "").match(/^Bearer\s+(\S{32,200})$/);
  if (!match) return null;
  const given = digest(match[1]);
  const adminToken = cleanEnv(process.env.ADMIN_API_TOKEN);
  const viewerToken = cleanEnv(process.env.ADMIN_VIEWER_TOKEN);
  const candidates = [["admin", adminToken], ["viewer", viewerToken && viewerToken !== adminToken ? viewerToken : ""]];
  for (const [role, token] of candidates) {
    if (token && token.length >= 32 && crypto.timingSafeEqual(given, digest(token))) return { name: role, role };
  }
  return null;
}

function requireRole(...roles) {
  return (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const now = Date.now();
    if (failedAuth.size > 5000) {
      for (const [ip, entry] of failedAuth) {
        if (now - entry.startedAt >= 15 * 60_000) failedAuth.delete(ip);
      }
    }
    const bucket = failedAuth.get(req.ip);
    if (bucket && now - bucket.startedAt < 15 * 60_000 && bucket.count >= 10) {
      console.warn(`ADMIN AUTH RATE_LIMITED ip=${req.ip} path=${req.path}`);
      return res.status(429).json({ ok: false, message: "Too many failed attempts. Try again later." });
    }
    const actor = identify(req);
    if (!actor) {
      const current = !bucket || now - bucket.startedAt >= 15 * 60_000 ? { startedAt: now, count: 0 } : bucket;
      current.count += 1;
      failedAuth.set(req.ip, current);
      console.warn(`ADMIN AUTH DENIED ip=${req.ip} path=${req.path} attempts=${current.count}`);
      return res.status(401).json({ ok: false, message: "Admin authentication required." });
    }
    if (!roles.includes(actor.role)) {
      console.warn(`ADMIN AUTH FORBIDDEN actor=${actor.name} role=${actor.role} ip=${req.ip} path=${req.path}`);
      return res.status(403).json({ ok: false, message: "Your role cannot perform this action." });
    }
    req.admin = actor;
    return next();
  };
}

const refundSchema = z.object({
  orderId: z.string().refine(value => mongoose.isValidObjectId(value), "invalid order id"),
  paymentId: z.string().trim().regex(/^pay_[A-Za-z0-9]{8,40}$/).optional(),
  amount: z.coerce.number().min(1, "minimum refund is ₹1").max(1_000_000).optional(), // rupees; omitted = full refundable balance
  reason: z.enum(["duplicate_payment", "customer_request", "order_cancelled"]),
  note: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  confirm: z.literal(true)
});

const LIST_FIELDS = "_id total orderType paymentStatus paymentState razorpayOrderId transactionId refundedAmountPaise createdAt paidAt paymentError";

function createAdminRouter({ ensureDatabase }) {
  const router = express.Router();
  // Authenticate FIRST, then check the database, so unauthenticated callers learn nothing about system state.
  const dbReady = async (req, res, next) => (await ensureDatabase()) ? next() : res.status(503).json({ ok: false, message: "Database unavailable." });

  router.get("/me", requireRole("admin", "viewer"), (req, res) => res.json({ ok: true, role: req.admin.role }));

  router.get("/payments", requireRole("admin", "viewer"), dbReady, async (req, res) => {
    const filter = { paymentState: { $exists: true } };
    const state = String(req.query.state || "").toUpperCase();
    if (state && /^[A-Z_]+$/.test(state)) filter.paymentState = state;
    const q = String(req.query.q || "").trim();
    if (q) {
      if (/^[a-f0-9]{24}$/i.test(q)) filter._id = q;
      else if (/^(order|pay)_[A-Za-z0-9]+$/.test(q)) filter.$or = [{ razorpayOrderId: q }, { transactionId: q }, { razorpayPaymentId: q }];
      else return res.json({ ok: true, orders: [], note: "Search by internal order id (24 hex), order_… or pay_… id." });
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const orders = await OrderModel.find(filter).sort({ createdAt: -1 }).limit(limit).select(LIST_FIELDS).lean();
    const counts = await OrderModel.aggregate([{ $match: { paymentState: { $exists: true } } }, { $group: { _id: "$paymentState", n: { $sum: 1 } } }]);
    res.json({ ok: true, mode: getRazorpayCredentials()?.mode || "unconfigured", counts: Object.fromEntries(counts.map(c => [c._id, c.n])), orders });
  });

  router.get("/payments/:orderId", requireRole("admin", "viewer"), dbReady, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.orderId)) return res.status(400).json({ ok: false, message: "Invalid order id." });
    const order = await OrderModel.findById(req.params.orderId).select(`${LIST_FIELDS} paymentAudit couponApplied`).lean();
    if (!order) return res.status(404).json({ ok: false, message: "Order not found." });
    const [attempts, refunds, events] = await Promise.all([
      PaymentAttempt.find({ order: order._id }).sort({ createdAt: 1 }).lean(),
      RefundLog.find({ order: order._id }).sort({ createdAt: 1 }).lean(),
      WebhookEvent.find({ $or: [{ "refs.razorpayOrderId": order.razorpayOrderId }, { "refs.razorpayPaymentId": { $in: [order.transactionId].filter(Boolean) } }] }).sort({ createdAt: 1 }).limit(50).select("eventId event status outcome attempts error createdAt").lean()
    ]);
    res.json({ ok: true, order, attempts, refunds, webhookEvents: events });
  });

  router.post("/payments/refund", requireRole("admin"), dbReady, async (req, res) => {
    const parsed = refundSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, message: "Invalid refund request. Reason, confirmation and an idempotency key (16-64 chars) are required.", issues: parsed.error.issues.map(i => i.path.join(".")) });
    const body = parsed.data;
    try {
      const amountPaise = body.amount !== undefined ? Math.round(body.amount * 100) : undefined;
      const result = await issueRefund({
        orderId: body.orderId,
        paymentId: body.paymentId,
        amountPaise,
        reason: body.reason,
        note: body.note,
        idempotencyKey: body.idempotencyKey,
        actor: req.admin.name,
        actorIp: req.ip
      });
      console.log(`ADMIN REFUND order=${body.orderId} payment=${body.paymentId || "primary"} amountPaise=${amountPaise ?? "full"} reason=${body.reason} key=${body.idempotencyKey} actor=${req.admin.name} ip=${req.ip} status=${result.status}`);
      return res.status(result.status).json(result.body);
    } catch (error) {
      console.error("ADMIN REFUND ERROR:", error.message);
      return res.status(500).json({ ok: false, message: "Refund failed unexpectedly. Check the refund log before retrying with the SAME key." });
    }
  });

  return router;
}

module.exports = { createAdminRouter, identify, requireRole, refundSchema };
