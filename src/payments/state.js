"use strict";

/** Pure: decide the order-level payment state after refunds change. Priority: full refund > open duplicate review > partial refund > paid. */
function computeOrderPaymentState({ totalPaise, primaryRefundedPaise, unresolvedDuplicates, paid }) {
  if (totalPaise > 0 && primaryRefundedPaise >= totalPaise) return "REFUNDED";
  if (unresolvedDuplicates > 0) return "DUPLICATE_PAYMENT_REVIEW";
  if (primaryRefundedPaise > 0) return "PARTIALLY_REFUNDED";
  return paid ? "PAID" : null;
}

/** Pure: classify a webhook event that already exists in the store. */
function classifyExistingEvent(existing, now = Date.now(), leaseMs = 120000) {
  if (!existing) return "new";
  if (existing.status === "processed" || existing.status === "ignored") return "duplicate";
  if (existing.status === "failed") return "reclaim";
  const lockedAt = existing.lockedAt ? new Date(existing.lockedAt).getTime() : 0;
  return now - lockedAt > leaseMs ? "reclaim" : "in_flight";
}

const ATTEMPT_RANK = { CREATED: 0, PENDING: 1, FAILED: 2, PAID: 3, DUPLICATE: 3, PARTIALLY_REFUNDED: 4, REFUNDED: 5 };

const pick = (source, keys) => {
  const out = {};
  for (const key of keys) if (source && source[key] !== undefined && source[key] !== null && typeof source[key] !== "object") out[key] = source[key];
  return out;
};

/**
 * Full payment record for the webhook log WITHOUT personal data: no contact, email, UPI id, card or bank fields, no notes.
 * Everything needed to audit or dispute a payment (ids, amounts, status, method, fees, error codes) is kept.
 */
function sanitizeWebhookPayload(payload) {
  const entities = payload?.payload || {};
  const out = { event: payload?.event, account_id: payload?.account_id, created_at: payload?.created_at };
  if (entities.payment?.entity) out.payment = pick(entities.payment.entity, ["id", "order_id", "amount", "currency", "status", "method", "captured", "international", "amount_refunded", "refund_status", "fee", "tax", "error_code", "error_description", "error_source", "error_step", "error_reason", "created_at"]);
  if (entities.order?.entity) out.order = pick(entities.order.entity, ["id", "amount", "amount_paid", "amount_due", "currency", "receipt", "status", "attempts", "created_at"]);
  if (entities.refund?.entity) out.refund = pick(entities.refund.entity, ["id", "payment_id", "amount", "currency", "status", "speed_requested", "speed_processed", "created_at"]);
  return out;
}

module.exports = { sanitizeWebhookPayload, computeOrderPaymentState, classifyExistingEvent, ATTEMPT_RANK };
