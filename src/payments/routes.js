"use strict";
const express = require("express");
const mongoose = require("mongoose");
const OrderModel = require("../models/order.model");
const PaymentAttempt = require("../models/payment-attempt.model");
const { createWebhookHandler } = require("./webhook");
const { createAdminRouter } = require("./admin");
const { toPaise } = require("./config");

const PUBLIC_STATES = new Set(["CREATED", "PENDING", "VERIFICATION_PENDING", "PAID", "FAILED", "DUPLICATE_PAYMENT_REVIEW", "PAYMENT_REVIEW", "PARTIALLY_REFUNDED", "REFUNDED"]);

function registerPaymentRoutes(app, { ensureDatabase, rateLimit }) {
  app.post("/api/payments/webhooks/razorpay", createWebhookHandler({ ensureDatabase }));

  // Customer: the checkout modal opened (or re-opened after a failure) -> new attempt. Requires BOTH ids from create-order.
  app.post("/api/payments/checkout-opened", rateLimit, async (req, res) => {
    const { orderRecordId, razorpayOrderId } = req.body || {};
    if (!mongoose.isValidObjectId(orderRecordId) || !/^order_[A-Za-z0-9]{6,40}$/.test(String(razorpayOrderId || ""))) return res.status(400).json({ ok: false });
    if (!(await ensureDatabase())) return res.status(503).json({ ok: false });
    const order = await OrderModel.findOneAndUpdate(
      { _id: orderRecordId, razorpayOrderId, paymentStatus: "pending", paymentState: { $in: ["CREATED", "FAILED", "PENDING"] } },
      { $set: { paymentState: "PENDING" } },
      { new: true }
    ).select("_id total").lean();
    if (!order) return res.json({ ok: true, changed: false });
    const open = await PaymentAttempt.exists({ order: order._id, razorpayOrderId, status: "CREATED", razorpayPaymentId: { $exists: false } });
    if (!open) await PaymentAttempt.create({ order: order._id, razorpayOrderId, amountPaise: toPaise(order.total), status: "CREATED", source: "checkout_opened" });
    return res.json({ ok: true, changed: true });
  });

  // Customer: payment status / receipt for refresh-safety and payment history.
  app.get("/api/payments/status", rateLimit, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { orderRecordId, razorpayOrderId } = req.query;
    if (!mongoose.isValidObjectId(orderRecordId) || !/^order_[A-Za-z0-9]{6,40}$/.test(String(razorpayOrderId || ""))) return res.status(400).json({ ok: false, message: "Invalid receipt link." });
    if (!(await ensureDatabase())) return res.status(503).json({ ok: false, message: "Status is temporarily unavailable." });
    const order = await OrderModel.findOne({ _id: orderRecordId, razorpayOrderId }).select("_id total paymentStatus paymentState transactionId paidAt createdAt refundedAmountPaise paymentError").lean();
    if (!order) return res.status(404).json({ ok: false, message: "No payment found for this link." });
    const attempts = await PaymentAttempt.find({ order: order._id, razorpayPaymentId: { $type: "string" } }).sort({ createdAt: 1 }).select("status method createdAt errorDescription razorpayPaymentId isDuplicate").lean();
    const paid = order.paymentStatus === "paid";
    const state = PUBLIC_STATES.has(order.paymentState) ? order.paymentState : (paid ? "PAID" : "CREATED");
    const shortId = String(order._id).slice(-6).toUpperCase();
    res.json({
      ok: true,
      state,
      amountPaise: toPaise(order.total),
      refundedPaise: order.refundedAmountPaise || 0,
      currency: "INR",
      receipt: paid ? { orderId: shortId, trackingId: `SK-${shortId}`, paymentId: order.transactionId, paidAt: order.paidAt || null } : null,
      lastError: state === "FAILED" ? (order.paymentError?.description || "Payment failed") : null,
      attempts: attempts.map(a => ({ status: a.isDuplicate ? "DUPLICATE_PAYMENT_REVIEW" : a.status, method: a.method || null, at: a.createdAt, error: a.status === "FAILED" ? a.errorDescription || null : null }))
    });
  });

  app.use("/api/admin", createAdminRouter({ ensureDatabase }));

  // Pages (static shells; all data comes through token-protected / id-protected APIs).
  app.get("/payments/receipt", (req, res) => { res.set("Cache-Control", "no-store"); res.render("payment-status"); });
  app.get("/admin/payments", (req, res) => {
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
    res.render("admin-payments");
  });
}

module.exports = { registerPaymentRoutes };
