"use strict";
const mongoose = require("mongoose");
const OrderModel = require("../models/order.model");
const PaymentAttempt = require("../models/payment-attempt.model");
const RefundLog = require("../models/refund-log.model");
const hooks = require("./hooks");
const { toPaise } = require("./config");
const { computeOrderPaymentState, ATTEMPT_RANK } = require("./state");

const audit = (action, actor, detail) => ({ $each: [{ at: new Date(), action, actor, detail: String(detail || "").slice(0, 400) }], $slice: -60 });
const ORDER_FIELDS = "_id total paymentStatus paymentState transactionId razorpayOrderId razorpayPaymentId orderType";

async function findOrderForPayment(payment) {
  let order = payment.order_id ? await OrderModel.findOne({ razorpayOrderId: payment.order_id }).select(ORDER_FIELDS).lean() : null;
  const noted = payment.notes?.internalOrderId || payment.notes?.orderRecordId;
  if (!order && noted && mongoose.isValidObjectId(noted)) order = await OrderModel.findById(noted).select(ORDER_FIELDS).lean();
  return order;
}

/** Idempotent create/advance of the attempt row for a payment id. Never moves a status backwards. */
async function upsertAttempt({ order, payment, status, source, extra = {} }) {
  const base = {
    order: order._id,
    razorpayOrderId: payment.order_id,
    amountPaise: Number(payment.amount) || 0,
    currency: payment.currency || "INR",
    method: payment.method,
    source,
    ...extra
  };
  if (status === "FAILED") Object.assign(base, { errorCode: payment.error_code, errorDescription: payment.error_description, errorSource: payment.error_source, errorReason: payment.error_reason, failedAt: new Date() });
  if (status === "PAID" || status === "DUPLICATE") base.capturedAt = new Date();

  for (let i = 0; i < 4; i += 1) {
    const doc = await PaymentAttempt.findOne({ razorpayPaymentId: payment.id });
    if (!doc) {
      try {
        const claimed = await PaymentAttempt.findOneAndUpdate(
          { order: order._id, razorpayOrderId: payment.order_id, status: "CREATED", razorpayPaymentId: { $exists: false } },
          { $set: { ...base, razorpayPaymentId: payment.id, status } },
          { new: true }
        );
        if (claimed) return claimed;
        return await PaymentAttempt.create({ ...base, razorpayPaymentId: payment.id, status });
      } catch (error) {
        if (error.code === 11000) continue;
        throw error;
      }
    }
    if ((ATTEMPT_RANK[status] ?? 0) < (ATTEMPT_RANK[doc.status] ?? 0)) return doc;
    const updated = await PaymentAttempt.findOneAndUpdate({ _id: doc._id, status: doc.status }, { $set: { ...base, status } }, { new: true });
    if (updated) return updated;
  }
  throw new Error("attempt_upsert_conflict");
}

/**
 * The single place where an order becomes PAID. Used by BOTH the browser verify route and the webhook,
 * so the two can race safely: whoever arrives second sees already_applied.
 */
async function recordCapturedPayment(payment, { source }) {
  const order = await findOrderForPayment(payment);
  if (!order) return { outcome: "order_not_found", ignored: true };

  if (payment.currency !== "INR" || Number(payment.amount) !== toPaise(order.total)) {
    await upsertAttempt({ order, payment, status: "PENDING", source, extra: { errorCode: "AMOUNT_MISMATCH", errorDescription: `Captured ${payment.amount} ${payment.currency}, expected ${toPaise(order.total)} INR` } });
    await OrderModel.updateOne({ _id: order._id, paymentStatus: { $ne: "paid" } }, { $set: { paymentState: "PAYMENT_REVIEW" }, $push: { paymentAudit: audit("amount_mismatch", source, payment.id) } });
    return { outcome: "amount_mismatch", order };
  }

  let paidOrder = null;
  try {
    paidOrder = await OrderModel.findOneAndUpdate(
      { _id: order._id, paymentStatus: "pending" },
      {
        $set: { paymentStatus: "paid", paymentState: "PAID", isPrepaid: true, paymentProvider: "Razorpay", transactionId: payment.id, razorpayPaymentId: payment.id, paidAt: new Date() },
        $unset: { paymentError: "" },
        $push: { paymentAudit: audit("payment_captured", source, payment.id) }
      },
      { new: true }
    );
  } catch (error) {
    if (error.code === 11000) return { outcome: "payment_id_conflict", order };
    throw error;
  }

  if (paidOrder) {
    await upsertAttempt({ order, payment, status: "PAID", source });
    await hooks.onOrderPaid(order._id);
    return { outcome: "paid", order: paidOrder };
  }

  const current = await OrderModel.findById(order._id).select(ORDER_FIELDS).lean();
  if (current?.transactionId === payment.id) {
    await upsertAttempt({ order, payment, status: "PAID", source });
    // Back-fill orders paid by older code paths (e.g. the ID-card verify route) so refunds & lookups work.
    await OrderModel.updateOne({ _id: order._id, transactionId: payment.id, razorpayPaymentId: { $exists: false } }, { $set: { razorpayPaymentId: payment.id, paymentState: "PAID" } }).catch(() => {});
    await hooks.onOrderPaid(order._id);
    return { outcome: "already_applied", order: current };
  }

  if (current?.paymentStatus === "paid") {
    // A DIFFERENT payment was captured for an order that is already paid: flag for human review. Never auto-refund.
    await upsertAttempt({ order, payment, status: "DUPLICATE", source, extra: { isDuplicate: true } });
    await OrderModel.updateOne(
      { _id: order._id, paymentState: { $ne: "REFUNDED" } },
      { $set: { paymentState: "DUPLICATE_PAYMENT_REVIEW" }, $push: { paymentAudit: audit("duplicate_payment_flagged", source, `${payment.id} (original ${current.transactionId})`) } }
    );
    console.error(`DUPLICATE PAYMENT FLAGGED order=${order._id} payment=${payment.id}`);
    return { outcome: "duplicate", order: current };
  }

  await upsertAttempt({ order, payment, status: "PENDING", source, extra: { errorCode: "ORDER_NOT_PAYABLE" } });
  await OrderModel.updateOne({ _id: order._id }, { $set: { paymentState: "PAYMENT_REVIEW" }, $push: { paymentAudit: audit("captured_on_unpayable_order", source, payment.id) } });
  return { outcome: "order_not_payable", order: current };
}

async function markPaymentFailed(payment, { source }) {
  const order = await findOrderForPayment(payment);
  if (!order) return { outcome: "order_not_found", ignored: true };
  await upsertAttempt({ order, payment, status: "FAILED", source });
  // Only an unpaid order moves to FAILED; paymentStatus stays "pending" so the customer can retry on the same Razorpay order.
  await OrderModel.updateOne(
    { _id: order._id, paymentStatus: "pending" },
    { $set: { paymentState: "FAILED", paymentError: { code: String(payment.error_code || "").slice(0, 120), description: String(payment.error_description || "Payment failed").slice(0, 500), at: new Date() } }, $push: { paymentAudit: audit("payment_failed", source, `${payment.id} ${payment.error_code || ""}`) } }
  );
  return { outcome: "failed", order };
}

async function markAuthorized(payment, { source }) {
  const order = await findOrderForPayment(payment);
  if (!order) return { outcome: "order_not_found", ignored: true };
  await upsertAttempt({ order, payment, status: "PENDING", source });
  await OrderModel.updateOne({ _id: order._id, paymentStatus: "pending", paymentState: { $in: ["CREATED", "FAILED", "PENDING"] } }, { $set: { paymentState: "PENDING" } });
  return { outcome: "authorized", order };
}

/** Recompute order + attempt refund state from processed RefundLogs (source of truth). */
async function reconcileOrderRefundState(orderId, actor = "system") {
  const order = await OrderModel.findById(orderId).select("total paymentStatus paymentState transactionId").lean();
  if (!order) return null;
  const processed = await RefundLog.find({ order: orderId, status: "processed" }).select("razorpayPaymentId amountPaise").lean();
  const refundedByPayment = new Map();
  for (const log of processed) refundedByPayment.set(log.razorpayPaymentId, (refundedByPayment.get(log.razorpayPaymentId) || 0) + log.amountPaise);

  const attempts = await PaymentAttempt.find({ order: orderId, razorpayPaymentId: { $type: "string" }, status: { $in: ["PAID", "DUPLICATE", "PARTIALLY_REFUNDED", "REFUNDED"] } });
  let unresolvedDuplicates = 0;
  for (const attempt of attempts) {
    const refunded = refundedByPayment.get(attempt.razorpayPaymentId) || 0;
    const next = refunded >= attempt.amountPaise && attempt.amountPaise > 0 ? "REFUNDED" : refunded > 0 ? "PARTIALLY_REFUNDED" : (attempt.isDuplicate ? "DUPLICATE" : "PAID");
    if (next !== attempt.status) await PaymentAttempt.updateOne({ _id: attempt._id }, { $set: { status: next } });
    if (attempt.isDuplicate && next !== "REFUNDED") unresolvedDuplicates += 1;
  }

  const primaryRefundedPaise = refundedByPayment.get(order.transactionId) || 0;
  const nextState = computeOrderPaymentState({ totalPaise: toPaise(order.total), primaryRefundedPaise, unresolvedDuplicates, paid: order.paymentStatus === "paid" });
  const set = { refundedAmountPaise: primaryRefundedPaise };
  const update = { $set: set };
  if (nextState && nextState !== order.paymentState) {
    set.paymentState = nextState;
    update.$push = { paymentAudit: audit("state_reconciled", actor, `${order.paymentState || "-"} -> ${nextState}`) };
  }
  await OrderModel.updateOne({ _id: orderId }, update);
  return nextState || order.paymentState;
}

/** refund.processed / refund.failed (and dashboard-initiated refunds). Idempotent. */
async function syncRefund(refund, { source }) {
  if (!refund?.id || !refund.payment_id) return { outcome: "no_refund_entity", ignored: true };
  const attempt = await PaymentAttempt.findOne({ razorpayPaymentId: refund.payment_id }).select("order").lean();
  const orderDoc = attempt ? { _id: attempt.order } : await OrderModel.findOne({ razorpayPaymentId: refund.payment_id }).select("_id").lean();
  if (!orderDoc) return { outcome: "order_not_found", ignored: true };

  const status = refund.status === "processed" ? "processed" : refund.status === "failed" ? "failed" : "pending";
  const key = refund.notes?.idempotencyKey ? String(refund.notes.idempotencyKey) : null;
  const fields = { razorpayRefundId: refund.id, status, amountPaise: Number(refund.amount) || 0, ...(status === "failed" ? { failureReason: "Razorpay reported the refund as failed" } : {}) };

  let log = await RefundLog.findOne({ razorpayRefundId: refund.id });
  if (!log && key) log = await RefundLog.findOne({ idempotencyKey: key, order: orderDoc._id });
  if (log) {
    if (log.status !== "processed" || status === "processed") await RefundLog.updateOne({ _id: log._id }, { $set: fields });
  } else {
    try {
      await RefundLog.create({ order: orderDoc._id, razorpayPaymentId: refund.payment_id, idempotencyKey: key || `ext_${refund.id}`, reason: "external", actor: "razorpay", note: "Refund created outside this app (e.g. Razorpay Dashboard)", ...fields });
    } catch (error) {
      if (error.code !== 11000) throw error;
      await RefundLog.updateOne({ razorpayRefundId: refund.id }, { $set: fields });
    }
  }
  const state = await reconcileOrderRefundState(orderDoc._id, source);
  return { outcome: `refund_${status}`, state };
}

module.exports = { findOrderForPayment, upsertAttempt, recordCapturedPayment, markPaymentFailed, markAuthorized, syncRefund, reconcileOrderRefundState, audit };
