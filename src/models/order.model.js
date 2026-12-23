const mongoose = require("mongoose");
const { decryptOrderPII, encryptOrderPII } = require("../pii-crypto");

const orderItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 220 },
    productName: { type: String, trim: true, maxlength: 160 },
    size: { type: String, trim: true, maxlength: 120 },
    dimensions: { type: String, trim: true, maxlength: 120 },
    finishType: { type: String, trim: true, maxlength: 120 },
    fontStyle: { type: String, trim: true, maxlength: 80 },
    printText: { type: String, trim: true, maxlength: 2000 },
    quantity: { type: Number, required: true, min: 1, max: 9999 },
    unitPrice: { type: Number, required: true, min: 0 },
    price: { type: Number, required: true, min: 0 },
    customization: {
      hasDesign: Boolean,
      addExtraAsset: Boolean,
      fontStyle: String,
      printText: String,
      designFile: String,
      imageUrl: String,
      imageLink: String,
      extraAsset: String,
      options: { type: mongoose.Schema.Types.Mixed },
      optionsCiphertext: { type: String }
    }
  },
  { _id: false }
);

const uploadedImageSchema = new mongoose.Schema(
  {
    url: { type: String, required: true, trim: true, maxlength: 2500 },
    name: { type: String, trim: true, maxlength: 160 },
    kind: { type: String, trim: true, maxlength: 40 }
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    customerName: { type: String, required: true, trim: true, maxlength: 320 },
    phone: { type: String, required: true, trim: true, maxlength: 160 },
    phoneLookupHash: { type: String, trim: true, maxlength: 64, index: true },
    address: { type: String, required: true, trim: true, maxlength: 1100 },
    customer: {
      name: { type: String, required: true, trim: true, maxlength: 320 },
      phone: { type: String, required: true, trim: true, maxlength: 160 },
      address: { type: String, required: true, trim: true, maxlength: 1100 },
      email: { type: String, trim: true, lowercase: true, maxlength: 650 },
      organizationName: { type: String, trim: true, maxlength: 400 },
      location: {
        latitude: { type: Number, min: -90, max: 90 },
        longitude: { type: Number, min: -180, max: 180 }
      },
      locationCiphertext: { type: String }
    },
    items: { type: [orderItemSchema], required: true, validate: { validator: items => items.length > 0, message: "At least one order item is required" } },
    pricing: {
      itemTotal: { type: Number, required: true, min: 0 },
      bulkDiscount: { type: Number, required: true, min: 0, default: 0 },
      couponDiscount: { type: Number, required: true, min: 0, default: 0 },
      taxAmount: { type: Number, min: 0, default: 0 },
      deliveryCharge: { type: Number, required: true, min: 0, default: 0 },
      finalTotal: { type: Number, required: true, min: 0 }
    },
    subtotal: { type: Number, required: true, min: 0 },
    bulkDiscount: { type: Number, min: 0, default: 0 },
    total: { type: Number, required: true, min: 0 },
    couponApplied: { code: { type: String, trim: true, maxlength: 80 }, codes: { type: [String], default: undefined }, discountAmount: { type: Number, min: 0 } },
    appliedCoupons: { type: [String], default: [] },
    isPrepaid: { type: Boolean, default: false },
    uploadedImages: { type: [uploadedImageSchema], default: [] },
    artworkLinks: { type: [String], default: [] },
    uploadedDesignUrl: { type: String, trim: true, maxlength: 2500 },
    uploadedPhotoUrl: { type: String, trim: true, maxlength: 2500 },
    notes: { type: String, trim: true, maxlength: 2200 },
    customerNotes: { type: String, trim: true, maxlength: 2200 },
    paymentMethod: { type: String, enum: ["COD", "Online", "UPI", "Netbanking", "PhonePe", "Razorpay", "GPay", "Paytm", "UPI QR Code"], default: "COD" },
    paymentProvider: { type: String, trim: true, maxlength: 40 },
    paymentStatus: { type: String, enum: ["pending", "paid", "cod", "failed"], default: "pending" },
    transactionId: { type: String, trim: true, maxlength: 120 },
    razorpayOrderId: { type: String, trim: true, maxlength: 120, index: true },
    razorpayPaymentId: { type: String, trim: true, maxlength: 120 },
    paymentState: { type: String, enum: ["CREATED", "PENDING", "VERIFICATION_PENDING", "PAID", "FAILED", "DUPLICATE_PAYMENT_REVIEW", "PAYMENT_REVIEW", "PARTIALLY_REFUNDED", "REFUNDED"], index: true },
    policyAccepted: { type: Boolean },
    policyAcceptedAt: { type: Date },
    policyVersion: { type: String, trim: true, maxlength: 20 },
    cartHash: { type: String, trim: true, maxlength: 64, index: true },
    paidAt: Date,
    refundedAmountPaise: { type: Number, min: 0, default: 0 },
    confirmationSentAt: Date,
    paymentError: { code: { type: String, maxlength: 120 }, description: { type: String, maxlength: 500 }, at: Date },
    paymentAudit: { type: [{ _id: false, at: { type: Date, default: Date.now }, action: { type: String, maxlength: 60 }, actor: { type: String, maxlength: 80 }, detail: { type: String, maxlength: 400 } }], default: undefined },
    deliveryFee: { type: Number, min: 0, default: 0 },
    idempotencyKey: { type: String, trim: true, maxlength: 100, unique: true, sparse: true },
    couponReservationId: { type: String, trim: true, maxlength: 100 },
    orderType: { type: String, enum: ["standard", "id_card_lanyard"], default: "standard" },
    status: { type: String, enum: ["received", "processing", "printing", "dispatched", "delivered", "completed"], default: "received" }
  },
  { timestamps: true }
);

// A Razorpay payment id may belong to at most one order.
orderSchema.index({ razorpayPaymentId: 1 }, { unique: true, partialFilterExpression: { razorpayPaymentId: { $type: "string" } } });

orderSchema.pre("save", function encryptCustomerFields() {
  encryptOrderPII(this);
});

orderSchema.post("init", function decryptCustomerFields(document) {
  decryptOrderPII(document);
});

module.exports = mongoose.models.Order || mongoose.model("Order", orderSchema, "orders");
