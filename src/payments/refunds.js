"use strict";
const crypto = require("crypto");
const OrderModel = require("../models/order.model");
const PaymentAttempt = require("../models/payment-attempt.model");
const RefundLog = require("../models/refund-log.model");
const { getRazorpay } = require("./config");
const service = require("./service");

const RESERVING = ["initiated", "pending", "processed"];
const REFUNDABLE_ATTEMPTS = ["PAID", "DUPLICATE", "PARTIALLY_REFUNDED"];
const fail = (status, message, extra = {}) => ({ status, body: { ok: false, message, ...extra } });

/** Find (or, for payments made before this module existed, safely import) the captured attempt for a payment. */
async function resolveRefundableAttempt(order, paymentId, razorpay) {
  let attempt = await PaymentAttempt.findOne({ order: order._id, razorpayPaymentId: paymentId });
  if (attempt) return attempt;
  if (paymentId !== order.transactionId) return null;
  const payment = await razorpay.payments.fetch(paymentId);
  if (payment.order_id !== order.razorpayOrderId || !["captured", "refunded"].includes(payment.status)) return null;
  attempt = await service.upsertAttempt({ order, payment, status: "PAID", source: "verify" });
  return attempt;
}

async function findProviderRefundByKey(razorpay, paymentId, key) {
  const list = await razorpay.payments.fetchMultipleRefund(paymentId, { count: 100 });
  return (list?.items || []).find(item => item.notes?.idempotencyKey === key) || null;
}

async function applyProviderRefund(log, refund) {
  const status = refund.status === "processed" ? "processed" : refund.status === "failed" ? "failed" : "pending";
  await RefundLog.updateOne({ _id: log._id }, { $set: { razorpayRefundId: refund.id, status } });
  await service.reconcileOrderRefundState(log.order, log.actor);
  return RefundLog.findById(log._id).lean();
}

/**
 * Admin refund. Idempotent on idempotencyKey; reserves the amount BEFORE calling Razorpay so concurrent requests
 * cannot over-refund; reconciles ambiguous network failures instead of blindly re-sending.
 */
async function issueRefund({ orderId, paymentId, amountPaise, reason, note, idempotencyKey, actor, actorIp }) {
  const razorpay = getRazorpay();
  if (!razorpay) return fail(503, "Razorpay is not configured on the server.");

  const order = await OrderModel.findById(orderId).select("_id total paymentStatus paymentState transactionId razorpayOrderId").lean();
  if (!order) return fail(404, "Order not found.");
  const targetPaymentId = paymentId || order.transactionId;
  if (!targetPaymentId) return fail(409, "This order has no captured payment to refund.");

  const requestHash = crypto.createHash("sha256").update(`${order._id}|${targetPaymentId}|${amountPaise || "full"}|${reason}`).digest("hex");

  // Replay of the same key => return/reconcile the existing result instead of creating anything new.
  const prior = await RefundLog.findOne({ idempotencyKey });
  let log = prior;
  if (prior) {
    if (prior.requestHash !== requestHash) return fail(409, "This idempotency key was already used for a different refund request.");
    if (prior.razorpayRefundId) return { status: 200, body: { ok: true, replayed: true, refund: prior } };
    if (["failed", "rejected"].includes(prior.status)) return fail(409, `This key already ended as "${prior.status}". Review the log and use a new key to try again.`, { refund: prior });
  }

  const attempt = await resolveRefundableAttempt(order, targetPaymentId, razorpay);
  if (!attempt || !REFUNDABLE_ATTEMPTS.includes(attempt.status)) return fail(409, "That payment is not a captured, refundable payment for this order.");
  if (reason === "duplicate_payment" && !attempt.isDuplicate) return fail(409, 'Reason "duplicate_payment" can only be used on a payment flagged as a duplicate. The original payment of an order cannot be refunded as a duplicate.');

  const refundedSoFar = await RefundLog.aggregate([{ $match: { razorpayPaymentId: targetPaymentId, status: { $in: RESERVING }, ...(prior ? { _id: { $ne: prior._id } } : {}) } }, { $group: { _id: null, sum: { $sum: "$amountPaise" } } }]);
  const alreadyReserved = refundedSoFar[0]?.sum || 0;
  const refundable = Math.max(0, (attempt.amountPaise || 0) - alreadyReserved);
  const amount = prior ? prior.amountPaise : (amountPaise || refundable);
  if (amount < 100) return fail(409, "Nothing left to refund on this payment (minimum refund is ₹1).");
  if (amount > refundable) return fail(409, `Requested ₹${(amount / 100).toFixed(2)} exceeds the refundable balance of ₹${(refundable / 100).toFixed(2)}.`);

  if (!log) {
    try {
      log = await RefundLog.create({ order: order._id, razorpayPaymentId: targetPaymentId, idempotencyKey, requestHash, amountPaise: amount, reason, note, actor, actorIp, status: "initiated" });
    } catch (error) {
      if (error.code === 11000) return fail(409, "A request with this idempotency key is already in progress. Retry in a few seconds.");
      throw error;
    }
    // Re-check after reserving: if a concurrent request also reserved, the loser is rejected (safe, conservative).
    const totals = await RefundLog.aggregate([{ $match: { razorpayPaymentId: targetPaymentId, status: { $in: RESERVING } } }, { $group: { _id: null, sum: { $sum: "$amountPaise" } } }]);
    if ((totals[0]?.sum || 0) > (attempt.amountPaise || 0)) {
      await RefundLog.updateOne({ _id: log._id }, { $set: { status: "rejected", failureReason: "Exceeded refundable balance (concurrent request)" } });
      return fail(409, "Another refund for this payment was submitted at the same time. Check the refund log and retry.");
    }
  } else {
    // Replay of an "initiated" log whose outcome was unknown: see if Razorpay already created it.
    try {
      const existing = await findProviderRefundByKey(razorpay, targetPaymentId, idempotencyKey);
      if (existing) return { status: 200, body: { ok: true, reconciled: true, refund: await applyProviderRefund(log, existing) } };
    } catch (_) { /* fall through and retry the create */ }
  }

  try {
    const refund = await razorpay.payments.refund(targetPaymentId, {
      amount,
      speed: "normal",
      receipt: idempotencyKey.slice(0, 40),
      notes: { idempotencyKey, reason, internalOrderId: String(order._id), actor: String(actor || "").slice(0, 60) }
    });
    await OrderModel.updateOne({ _id: order._id }, { $push: { paymentAudit: service.audit("refund_requested", actor, `${refund.id} ${amount} ${reason}`) } });
    return { status: 201, body: { ok: true, refund: await applyProviderRefund(log, refund) } };
  } catch (error) {
    const code = Number(error?.statusCode);
    const description = String(error?.error?.description || error?.message || "Refund request failed").slice(0, 300);
    if (code >= 400 && code < 500) {
      await RefundLog.updateOne({ _id: log._id }, { $set: { status: "failed", failureReason: description } });
      return fail(422, `Razorpay rejected the refund: ${description}`);
    }
    console.error("REFUND AMBIGUOUS FAILURE:", idempotencyKey, description);
    return fail(502, "Razorpay did not confirm the refund. Do NOT start a new refund: retry with the SAME idempotency key and the system will reconcile.", { idempotencyKey });
  }
}

module.exports = { issueRefund };
