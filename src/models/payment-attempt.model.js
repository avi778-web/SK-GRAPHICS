const mongoose = require("mongoose");

/**
 * One row per payment try on a Razorpay order. A "CREATED" placeholder (no payment id) is written when
 * checkout is prepared; it is claimed by the first payment event for that order. razorpayPaymentId is UNIQUE.
 */
const paymentAttemptSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true, index: true },
    razorpayOrderId: { type: String, required: true, trim: true, maxlength: 120, index: true },
    razorpayPaymentId: { type: String, trim: true, maxlength: 120 },
    status: { type: String, enum: ["CREATED", "PENDING", "PAID", "FAILED", "DUPLICATE", "PARTIALLY_REFUNDED", "REFUNDED"], default: "CREATED", index: true },
    isDuplicate: { type: Boolean, default: false },
    amountPaise: { type: Number, min: 0 },
    currency: { type: String, default: "INR" },
    method: { type: String, trim: true, maxlength: 40 },
    source: { type: String, enum: ["create_order", "checkout_opened", "verify", "webhook"], default: "create_order" },
    errorCode: { type: String, trim: true, maxlength: 120 },
    errorDescription: { type: String, trim: true, maxlength: 500 },
    errorSource: { type: String, trim: true, maxlength: 80 },
    errorReason: { type: String, trim: true, maxlength: 120 },
    failedAt: Date,
    capturedAt: Date
  },
  { timestamps: true }
);

// Hard guarantee: the same Razorpay payment can never be stored twice.
paymentAttemptSchema.index({ razorpayPaymentId: 1 }, { unique: true, partialFilterExpression: { razorpayPaymentId: { $type: "string" } } });

module.exports = mongoose.models.PaymentAttempt || mongoose.model("PaymentAttempt", paymentAttemptSchema, "payment_attempts");
