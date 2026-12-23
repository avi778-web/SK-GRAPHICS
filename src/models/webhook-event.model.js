const mongoose = require("mongoose");

/** Every webhook delivery, keyed by Razorpay's x-razorpay-event-id header. Unique index => duplicate deliveries are ignored. */
const webhookEventSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true, trim: true, maxlength: 140 },
    event: { type: String, trim: true, maxlength: 80, index: true },
    payloadHash: { type: String, trim: true, maxlength: 64 },
    status: { type: String, enum: ["processing", "processed", "ignored", "failed"], default: "processing", index: true },
    outcome: { type: String, trim: true, maxlength: 80 },
    attempts: { type: Number, default: 1 },
    lockedAt: Date,
    processedAt: Date,
    error: { type: String, trim: true, maxlength: 400 },
    payload: { type: mongoose.Schema.Types.Mixed },
    refs: {
      razorpayOrderId: { type: String, trim: true, maxlength: 120, index: true },
      razorpayPaymentId: { type: String, trim: true, maxlength: 120, index: true },
      razorpayRefundId: { type: String, trim: true, maxlength: 120 }
    }
  },
  { timestamps: true }
);

webhookEventSchema.index({ eventId: 1 }, { unique: true });
// Keep ~6 months of delivery history, then let MongoDB prune it.
webhookEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 180 });

module.exports = mongoose.models.WebhookEvent || mongoose.model("WebhookEvent", webhookEventSchema, "webhook_events");
