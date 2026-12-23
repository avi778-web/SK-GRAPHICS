const mongoose = require("mongoose");

/** Audit trail for every refund request (admin-issued or synced from Razorpay). idempotencyKey is UNIQUE. */
const refundLogSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true, index: true },
    razorpayPaymentId: { type: String, required: true, trim: true, maxlength: 120, index: true },
    razorpayRefundId: { type: String, trim: true, maxlength: 120 },
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 100 },
    requestHash: { type: String, trim: true, maxlength: 64 },
    amountPaise: { type: Number, required: true, min: 1 },
    reason: { type: String, enum: ["duplicate_payment", "customer_request", "order_cancelled", "external"], required: true },
    note: { type: String, trim: true, maxlength: 500 },
    status: { type: String, enum: ["initiated", "pending", "processed", "failed", "rejected"], default: "initiated", index: true },
    failureReason: { type: String, trim: true, maxlength: 400 },
    actor: { type: String, trim: true, maxlength: 80 },
    actorIp: { type: String, trim: true, maxlength: 64 }
  },
  { timestamps: true }
);

refundLogSchema.index({ idempotencyKey: 1 }, { unique: true });
refundLogSchema.index({ razorpayRefundId: 1 }, { unique: true, partialFilterExpression: { razorpayRefundId: { $type: "string" } } });

module.exports = mongoose.models.RefundLog || mongoose.model("RefundLog", refundLogSchema, "refund_logs");
