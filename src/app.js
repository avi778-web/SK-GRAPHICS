const path = require("path");
const { loadEnv } = require("./env-loader");
loadEnv();

const express = require("express");
const fs = require("fs");
const crypto = require("crypto");
const mongoose = require("mongoose");
const Razorpay = require("razorpay");
const QRCode = require("qrcode");
const { del, get, head, put, handleUpload } = require("./vercel-blob-mock");
const { z } = require("zod");
const { cloudinaryConfigured, uploadToCloudinary } = require("./cloudinary");
const productPricing = require("../assets/product-pricing");
const printFinishPricing = require("../assets/print-finish-pricing");
const { calculateOrderPricing } = require("./payment-pricing");
const { matchesVerifiedOrder, normalizeOrderId } = require("./order-lookup-security");
const { phoneLookupHash, phoneLookupHashes, piiEncryptionEnabled, inspectPiiKeyConfig } = require("./pii-crypto");

function checkPiiReadiness() {
  const info = inspectPiiKeyConfig(process.env);
  if (info.errorCode) {
    return {
      status: 503,
      body: {
        ok: false,
        errorCode: info.errorCode,
        message: info.message,
        missingEnv: info.errorCode === "PII_ENCRYPTION_KEY_MISSING" ? ["PII_ENCRYPTION_KEY"] : []
      }
    };
  }
  return null;
}
const compression = require("compression");
const { POLICY_VERSION, POLICY_LAST_UPDATED, privacy: privacyPolicy, terms: termsPolicy, policyConsentRecord, requirePolicyConsent } = require("./policy");
const paymentConfig = require("./payments/config");
const paymentService = require("./payments/service");
const { verifyCheckoutSignature } = require("./payments/signature");
const { computeCartHash } = require("./payments/cart-hash");
const { registerPaymentRoutes } = require("./payments/routes");
const { generateSupportReply } = require("./support-assistant");
const { identify: identifyAdmin } = require("./payments/admin");
const { validateEnv } = require("./env-validation");
const PaymentAttemptModel = require("./models/payment-attempt.model");
const DUPLICATE_CHECKOUT_WINDOW_MS = Math.max(1, Number(process.env.PAYMENT_DUPLICATE_WINDOW_MINUTES) || 15) * 60_000;

let privateBlobCheckCache = { expiresAt: 0, result: null };
async function checkPrivateBlobStore() {
  if (privateBlobCheckCache.expiresAt > Date.now() && privateBlobCheckCache.result) return privateBlobCheckCache.result;
  let probePathname = "";
  let result;
  try {
    const probe = await put(`sk-graphics-health-check/${crypto.randomUUID()}.txt`, Buffer.from("ok"), {
      access: "private",
      contentType: "text/plain",
      addRandomSuffix: false,
      abortSignal: AbortSignal.timeout(5000)
    });
    probePathname = probe.pathname;
    await del(probePathname, { abortSignal: AbortSignal.timeout(5000) });
    result = { ok: true };
  } catch (error) {
    if (probePathname) await del(probePathname, { abortSignal: AbortSignal.timeout(3000) }).catch(() => {});
    const message = String(error.message || "");
    if (/private access on a public store|public store.*private/i.test(message)) {
      result = {
        ok: false,
        errorCode: "BLOB_ACCESS_MODE_MISMATCH",
        message: "The connected Blob store is public, but artwork uploads require a private store. Connect a private Blob store to continue."
      };
    } else {
      result = {
        ok: false,
        errorCode: "BLOB_STORAGE_UNAVAILABLE",
        message: "Artwork storage could not be verified. Please retry in a moment."
      };
    }
  }
  privateBlobCheckCache = { expiresAt: Date.now() + (result.ok ? 300000 : 15000), result };
  return result;
}

const newsletterSchema = z.object({ email: z.string().trim().email().max(254) });
const itemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  price: z.coerce.number().finite().nonnegative(),
  qty: z.coerce.number().int().min(1).max(999),
  customization: z.object({
    hasDesign: z.boolean().optional(),
    addExtraAsset: z.boolean().optional(),
    fontStyle: z.string().trim().max(80).optional(),
    printText: z.string().trim().max(2000).optional(),
    designFile: z.string().trim().max(2500).optional(),
    imageUrl: z.string().trim().max(2500).optional(),
    imageLink: z.string().trim().max(2500).optional(),
    extraAsset: z.string().trim().max(2500).optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    tierDiscount: z.coerce.number().nonnegative().optional()
  }).passthrough().optional()
}).passthrough();
const orderSchema = z.object({
  customer: z.object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().min(10).max(30),
    address: z.string().trim().min(1).max(500),
    location: z.object({ latitude: z.coerce.number().finite(), longitude: z.coerce.number().finite() }).nullable().optional()
  }).passthrough(),
  items: z.array(itemSchema).min(1).max(50),
  total: z.coerce.number().finite().nonnegative(),
  deliveryFee: z.coerce.number().finite().nonnegative().optional(),
  couponCode: z.string().trim().max(80).optional(),
  couponCodes: z.array(z.string().trim().max(40)).max(2).optional(),
  couponApplied: z.object({ codes: z.array(z.string().trim().max(40)).max(2).optional(), code: z.string().trim().max(80).optional(), discountAmount: z.coerce.number().nonnegative() }).nullable().optional(),
  paymentMethod: z.enum(["COD", "UPI", "Netbanking", "PhonePe", "Razorpay", "GPay", "Paytm", "UPI QR Code"]).optional(),
  paymentStatus: z.enum(["pending", "paid", "cod", "failed"]).optional()
}).passthrough();
const COUPON_DATABASE = [
  { code: 'SK@150#VIP!', discount: 150 }, { code: 'SURAJ?150#MAX', discount: 150 }, { code: 'AVI$150,SUPER', discount: 150 }, { code: 'LABZECK!150?PRO', discount: 150 }, { code: 'SK_GRAPHICS#150?', discount: 150 },
  { code: 'SK@100#MEGA!', discount: 100 }, { code: 'SURAJ$100?DEAL', discount: 100 }, { code: 'AVI#100!BONUS', discount: 100 }, { code: 'LABZECK,100@GOLD', discount: 100 }, { code: 'PRINT?100#SAVE$', discount: 100 },
  { code: 'SK@30#SAVE!', discount: 30 }, { code: 'SURAJ?30$OFF', discount: 30 }, { code: 'AVI!30,PRINT#', discount: 30 }, { code: 'LABZECK#30?DEAL', discount: 30 }, { code: 'SK$30@CARD!', discount: 30 }, { code: 'SURAJ,30#FLYER?', discount: 30 }, { code: 'AVI?30!BANNER$', discount: 30 }, { code: 'LABZECK@30#MUG,', discount: 30 }, { code: 'SK!30?TSHIRT#', discount: 30 }, { code: 'SURAJ#30$ORDER!', discount: 30 }, { code: 'AVI,30@CUT?', discount: 30 }, { code: 'LABZECK?30!PRO#', discount: 30 }, { code: 'SK#30$GIFT,', discount: 30 }, { code: 'SURAJ!30@BEST?', discount: 30 }, { code: 'AVI@30#NOW!', discount: 30 }, { code: 'LABZECK$30?WIN,', discount: 30 }, { code: 'SK?30,FAST#', discount: 30 }, { code: 'SURAJ!30#LOOT$', discount: 30 }, { code: 'AVI#30?EXTRA!', discount: 30 }, { code: 'LABZECK,30@TOP$', discount: 30 }, { code: 'SK@30!DISCOUNT?', discount: 30 }, { code: 'SURAJ$30#CART,', discount: 30 }, { code: 'AVI?30,PRESS!', discount: 30 }, { code: 'LABZECK!30#SHOP$', discount: 30 }, { code: 'SK#30?EXPRESS,', discount: 30 }, { code: 'SURAJ,30@PLUS!', discount: 30 }, { code: 'AVI!30#SMART?', discount: 30 }, { code: 'LABZECK$30,QUICK!', discount: 30 }, { code: 'SK?30#SUPER$', discount: 30 }, { code: 'SURAJ@30!DEAL?', discount: 30 },
  { code: 'SK@20#MINI!', discount: 20 }, { code: 'SURAJ?20$SAVER', discount: 20 }, { code: 'AVI!20,CASH#', discount: 20 }, { code: 'LABZECK#20?LITE', discount: 20 }, { code: 'SK$20@OFFER!', discount: 20 }, { code: 'SURAJ,20#PACK?', discount: 20 }, { code: 'AVI?20!FLEX$', discount: 20 }, { code: 'LABZECK@20#TINY,', discount: 20 }, { code: 'SK!20?DROP#', discount: 20 }, { code: 'SURAJ#20$FLASH!', discount: 20 }, { code: 'AVI,20@LESS?', discount: 20 }, { code: 'LABZECK?20!EASY#', discount: 20 }, { code: 'SK#20$COIN,', discount: 20 }, { code: 'SURAJ!20@CHIP?', discount: 20 }, { code: 'AVI@20#PASS!', discount: 20 }, { code: 'LABZECK$20?LINK,', discount: 20 }, { code: 'SK?20,ITEM#', discount: 20 }, { code: 'SURAJ!20#TICK$', discount: 20 }, { code: 'AVI#20?SNAP!', discount: 20 }, { code: 'LABZECK,20@SPOT$', discount: 20 }, { code: 'SK@20!FAST?', discount: 20 }, { code: 'SURAJ$20#SAFE,', discount: 20 }, { code: 'AVI?20,COOL!', discount: 20 }, { code: 'LABZECK!20#NICE$', discount: 20 }, { code: 'SK#20?GOOD,', discount: 20 }, { code: 'SURAJ,20@BEST!', discount: 20 }, { code: 'AVI!20#FINE?', discount: 20 }, { code: 'LABZECK$20,SURE!', discount: 20 }, { code: 'SK?20#REAL$', discount: 20 }, { code: 'SURAJ@20!TRUE?', discount: 20 },
  { code: 'SK@10#TOKEN!', discount: 10 }, { code: 'SURAJ?10$TINY', discount: 10 }, { code: 'AVI!10,DISC#', discount: 10 }, { code: 'LABZECK#10?PERK', discount: 10 }, { code: 'SK$10@STAR!', discount: 10 }, { code: 'SURAJ,10#NOTE?', discount: 10 }, { code: 'AVI?10!DOT$', discount: 10 }, { code: 'LABZECK@10#POINT,', discount: 10 }, { code: 'SK!10?MARK#', discount: 10 }, { code: 'SURAJ#10$BIT!', discount: 10 }, { code: 'AVI,10@BYTE?', discount: 10 }, { code: 'LABZECK?10!MICRO#', discount: 10 }, { code: 'SK#10$CENT,', discount: 10 }, { code: 'SURAJ!10@MINI?', discount: 10 }, { code: 'AVI@10#SMALL!', discount: 10 }, { code: 'LABZECK$10?LITTLE,', discount: 10 }, { code: 'SK?10,ONE#', discount: 10 }, { code: 'SURAJ!10#ZERO$', discount: 10 }, { code: 'AVI#10?FIRST!', discount: 10 }, { code: 'LABZECK,10@BASE$', discount: 10 }, { code: 'SK@10!LOW?', discount: 10 }, { code: 'SURAJ$10#SLIM,', discount: 10 }, { code: 'AVI?10,LIGHT!', discount: 10 }, { code: 'LABZECK!10#SOFT$', discount: 10 }, { code: 'SK#10?EASY,', discount: 10 }, { code: 'SURAJ,10@PURE!', discount: 10 }, { code: 'AVI!10#SIMPLE?', discount: 10 }, { code: 'LABZECK$10,PLAIN!', discount: 10 }, { code: 'SK?10#FLAT$', discount: 10 }, { code: 'SURAJ@10!BASIC?', discount: 10 }
];
const couponRegistry = new Map(COUPON_DATABASE.map(({ code, discount }) => [code, discount]));
const normalizeCoupon = (value) => String(value || '').trim().toUpperCase();
const normalizePhoneDigits = (value) => String(value || "").replace(/\D/g, "");
const couponPhoneKey = (value) => phoneLookupHash(value);
const couponPhoneCandidates = (value) => [...new Set([couponPhoneKey(value), normalizePhoneDigits(value).slice(-10)].filter(Boolean))];
const calculateCouponDiscount = (code, subtotal) => Math.min(Math.max(0, subtotal), couponRegistry.get(code) || 0);
const paymentOrderSchema = z.object({
  amount: z.coerce.number().int().min(100).max(100000000),
  items: z.array(itemSchema).min(1).max(50),
  idempotencyKey: z.string().trim().max(100).optional(),
  customer: orderSchema.shape.customer,
  couponCodes: z.array(z.string().trim().max(40)).max(2).optional(),
  bulkDiscount: z.coerce.number().nonnegative().optional(),
  notes: z.string().trim().max(1000).optional(),
  paymentMethod: z.string().trim().max(40).optional()
}).passthrough();
const paymentVerificationSchema = z.object({
  razorpay_order_id: z.string().trim().min(1).max(120),
  razorpay_payment_id: z.string().trim().min(1).max(120),
  razorpay_signature: z.string().trim().regex(/^[a-f0-9]{64}$/i)
});
const idCardOrderSchema = z.object({
  idempotencyKey: z.string().trim().uuid(),
  quantity: z.coerce.number().int().min(10).max(5000),
  finish: z.enum(["standard", "uv-spot", "gold-foil", "silver-foil", "glossy-foil", "custom"]).optional().default("standard"),
  name: z.string().trim().min(1).max(120),
  organizationName: z.string().trim().min(1).max(160),
  cardHolderText: z.string().trim().min(1).max(120),
  designation: z.string().trim().max(80).optional().default(""),
  phone: z.string().trim().min(10).max(30),
  address: z.string().trim().min(5).max(500),
  lanyardText: z.string().trim().max(160).optional().default(""),
  instructions: z.string().trim().min(1).max(1000),
  uploads: z.object({
    cardDesign: z.object({ pathname: z.string().trim().min(1).max(300), signature: z.string().trim().regex(/^[a-f0-9]{64}$/i) }),
    lanyardLogo: z.object({ pathname: z.string().trim().min(1).max(300), signature: z.string().trim().regex(/^[a-f0-9]{64}$/i) }),
    studentFiles: z.array(z.object({
      pathname: z.string().trim().min(1).max(300),
      signature: z.string().trim().regex(/^[a-f0-9]{64}$/i),
      name: z.string().trim().min(1).max(120),
      size: z.coerce.number().int().min(1).max(250 * 1024 * 1024)
    })).max(10).optional().default([])
  })
});
const idCardPaymentVerificationSchema = paymentVerificationSchema.extend({ orderRecordId: z.string().trim().regex(/^[a-f0-9]{24}$/i) });
const standardPaymentVerificationSchema = paymentVerificationSchema.extend({ orderRecordId: z.string().trim().regex(/^[a-f0-9]{24}$/i) });
const supportChatSchema = z.object({
  message: z.string().trim().min(1).max(600),
  history: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    text: z.string().trim().min(1).max(600)
  })).max(6).optional()
});
const getRazorpayCredentials = paymentConfig.getRazorpayCredentials;
const getRazorpay = paymentConfig.getRazorpay;

const connectDB = require("./db/db");
const Gmailmodel = require("./models/email.model");
const OrderModel = require("./models/order.model");
const CouponClaimModel = require("./models/coupon-claim.model");

const app = express();
app.disable("x-powered-by");
// Trust the immediate reverse proxy (Vercel / nginx) so req.ip rate limits reflect real clients.
app.set("trust proxy", 1);
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Strict-Transport-Security", "max-age=63072000");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  next();
});
let databaseConnectionPromise = null;
async function ensureDatabase() {
  if (mongoose.connection.readyState === 1) return true;
  if (!databaseConnectionPromise) databaseConnectionPromise = connectDB().then(() => true).catch(() => false).finally(() => { databaseConnectionPromise = null; });
  return databaseConnectionPromise;
}
const rateLimitState = new Map();
function sensitiveRouteRateLimit(req, res, next) {
  const key = `${req.ip}:${req.path}`;
  const now = Date.now();
  if (rateLimitState.size > 5000) for (const [entryKey, entry] of rateLimitState) if (now - entry.startedAt >= 60_000) rateLimitState.delete(entryKey);
  const current = rateLimitState.get(key);
  if (!current || now - current.startedAt >= 60_000) {
    rateLimitState.set(key, { startedAt: now, count: 1 });
    return next();
  }
  if (current.count >= 30) return res.status(429).json({ ok: false, message: "Too many requests. Please try again shortly." });
  current.count += 1;
  return next();
}
function reserveSupportOrderLookup(req, res) {
  res.set("Cache-Control", "no-store");
  const key = `support-order-lookup:${req.ip}`;
  const now = Date.now();
  const current = rateLimitState.get(key);
  if (!current || now - current.startedAt >= 10 * 60_000) {
    rateLimitState.set(key, { startedAt: now, count: 1 });
    return true;
  }
  if (current.count >= 8) return false;
  current.count += 1;
  return true;
}
function supportOrderLookupRateLimit(req, res, next) {
  if (!reserveSupportOrderLookup(req, res)) return res.status(429).json({ ok: false, message: "For your privacy, order lookups are limited. Please try again later or call our team." });
  return next();
}
function indiaDayNumber(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return Math.floor(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)) / 86_400_000);
}
function indiaHourNumber(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).formatToParts(date).find(part => part.type === "hour")?.value;
  return hour === undefined ? null : Number(hour);
}
function getDeliveryEstimate(order) {
  if (order?.status === "completed") return null;
  const quantity = (order?.items || []).reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  if (quantity >= 100) return "Pan-India bulk orders typically take 12–15 days; artwork approval and dispatch can affect timing.";
  if (quantity > 0 && quantity <= 10) return "Small orders typically take about 4–5 days; artwork approval and dispatch can affect timing.";
  return "Standard delivery typically takes 3–4 days; artwork approval and dispatch can affect timing.";
}
async function findSupportOrdersByPhone(phone, name, orderId) {
  const phoneDigits = String(phone || "").replace(/\D/g, "");
  const normalizedOrderId = normalizeOrderId(orderId);
  if (phoneDigits.length < 10 || phoneDigits.length > 15 || !String(name || "").trim() || !normalizedOrderId) throw new Error("Invalid Order ID");
  if (!(await ensureDatabase())) throw new Error("Order status is temporarily unavailable. Please call our team.");
  const lastTenDigits = phoneDigits.slice(-10);
  const phonePattern = new RegExp(lastTenDigits.split("").join("\\D*"));
  const candidates = await OrderModel.find({
    $or: [
      { phoneLookupHash: { $in: phoneLookupHashes(lastTenDigits) } },
      { "customer.phone": { $regex: phonePattern } }
    ],
    paymentStatus: { $in: ["paid", "cod"] }
  })
    .sort({ createdAt: -1 })
    .limit(100)
    .select({ _id: 1, customerName: 1, phone: 1, "customer.name": 1, "customer.phone": 1, status: 1, createdAt: 1, total: 1, "items.name": 1, "items.quantity": 1 });
  const order = candidates.find(candidate => matchesVerifiedOrder(candidate, { phone: phoneDigits, name, orderId: normalizedOrderId }));
  if (!order) throw new Error("Invalid Order ID");
  return [{
    id: String(order._id).slice(-6).toUpperCase(),
    status: order.status || "received",
    createdAt: order.createdAt || null,
    total: Number(order.total) || 0,
    deliveryEstimate: getDeliveryEstimate(order),
    items: (order.items || []).slice(0, 5).map(item => ({ name: String(item.name || "Printed item").slice(0, 100), quantity: Math.max(1, Math.min(999, Number(item.quantity) || 1)) }))
  }];
}
function getTestRazorpayCredentials() {
  return getRazorpayCredentials();
}

/** One verify outcome map for every checkout (standard + ID card): captured / auto-capture authorized / failed / bank-still-confirming. */
async function respondForFetchedPayment(res, payment, order, success, razorpay = null) {
  let effectivePayment = payment;
  const expectedPaise = paymentConfig.toPaise(order.total);
  if (
    effectivePayment.status === "authorized" &&
    razorpay &&
    effectivePayment.currency === "INR" &&
    Number(effectivePayment.amount) === expectedPaise
  ) {
    try {
      effectivePayment = await razorpay.payments.capture(effectivePayment.id, expectedPaise, "INR");
    } catch (captureError) {
      const desc = String(captureError?.error?.description || captureError?.message || "");
      if (/already been captured/i.test(desc)) {
        try { effectivePayment = await razorpay.payments.fetch(effectivePayment.id); } catch (_) {}
      } else {
        console.warn("RAZORPAY AUTO-CAPTURE WARNING:", captureError?.error?.code || captureError?.name || "CAPTURE_ERROR", desc.slice(0, 160));
      }
    }
  }
  if (effectivePayment.status === "captured") {
    const result = await paymentService.recordCapturedPayment(effectivePayment, { source: "verify" });
    if (result.outcome === "paid" || result.outcome === "already_applied") return success(effectivePayment);
    if (result.outcome === "duplicate") return res.status(409).json({ ok: false, code: "DUPLICATE_PAYMENT_REVIEW", message: "This order was already paid. This second payment has been flagged for review; the team will check it before any refund. Contact support with your payment ID." });
    return res.status(409).json({ ok: false, message: "Payment is captured but needs a manual check. Contact support with your payment ID; do not pay again." });
  }
  if (effectivePayment.status === "failed") {
    await paymentService.markPaymentFailed(effectivePayment, { source: "verify" });
    return res.status(409).json({ ok: false, retryable: true, message: effectivePayment.error_description || "The payment failed. You can retry safely." });
  }
  await paymentService.markAuthorized(effectivePayment, { source: "verify" });
  await OrderModel.updateOne({ _id: order._id, paymentStatus: "pending" }, { $set: { paymentState: "VERIFICATION_PENDING" } });
  return res.status(202).json({ ok: true, confirmed: false, pending: true, message: "Payment received; waiting for the bank to confirm. Do not pay again." });
}
function artworkUploadRateLimit(req, res, next) {
  const key = `id-card-artwork-upload:${req.ip}`;
  const now = Date.now();
  const current = rateLimitState.get(key);
  if (!current || now - current.startedAt >= 10 * 60_000) {
    rateLimitState.set(key, { startedAt: now, count: 1 });
    return next();
  }
  if (current.count >= 60) return res.status(429).json({ ok: false, message: "Too many artwork uploads. Please try again later." });
  current.count += 1;
  return next();
}
function createIdCardUploadSignature(pathname) {
  const secret = getArtworkSigningSecret();
  if (!secret) return null;
  return crypto.createHmac("sha256", secret).update(pathname).digest("hex");
}
const MAX_ARTWORK_BYTES = 250 * 1024 * 1024;
const uploadContentTypes = { pdf: "application/pdf", ai: "application/postscript", psd: "image/vnd.adobe.photoshop", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", zip: "application/zip", rar: "application/vnd.rar" };
function getMainArtworkUploadInfo(pathname) {
  const match = String(pathname || "").match(/^sk-graphics-artwork\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.([a-z0-9]+)$/i);
  if (!match) return null;
  const extension = match[1].toLowerCase();
  return Object.hasOwn(uploadContentTypes, extension) ? { extension, contentType: uploadContentTypes[extension] } : null;
}
function getIdCardUploadInfo(pathname) {
  const match = String(pathname || "").match(/^id-card-lanyard\/(card-design|lanyard-logo|student-data)\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.([a-z0-9]+)$/i);
  if (!match) return null;
  const category = match[1].toLowerCase();
  const extension = match[2].toLowerCase();
  const allowedExtensions = category === "student-data"
    ? ["zip", "rar", "png", "jpg", "jpeg", "webp"]
    : ["pdf", "ai", "psd", "png", "jpg", "jpeg", "webp"];
  return allowedExtensions.includes(extension) ? { category, extension } : null;
}
const ARCHIVE_EXTENSIONS = new Set(["zip", "rar"]);
const ARCHIVE_ALT_CONTENT_TYPES = { zip: ["application/x-zip-compressed"], rar: ["application/x-rar-compressed", "application/x-rar", "application/octet-stream"] };
const archiveTypeAccepted = (extension, contentType) => ARCHIVE_EXTENSIONS.has(extension) && (ARCHIVE_ALT_CONTENT_TYPES[extension] || []).includes(contentType);
function maximumArtworkSize(info) {
  return info.category === "student-data" && ARCHIVE_EXTENSIONS.has(info.extension) ? 250 * 1024 * 1024 : 10 * 1024 * 1024;
}
function isValidIdCardUpload(pathname, signature, category) {
  const info = getIdCardUploadInfo(pathname);
  if (!info || info.category !== category || !/^[a-f0-9]{64}$/i.test(String(signature || ""))) return false;
  const expected = createIdCardUploadSignature(pathname);
  if (!expected) return false;
  const expectedBuffer = Buffer.from(expected, "hex");
  const receivedBuffer = Buffer.from(String(signature), "hex");
  return expectedBuffer.length === receivedBuffer.length && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}
function getArtworkSigningSecret() {
  return process.env.ARTWORK_SIGNING_SECRET || process.env.BLOB_READ_WRITE_TOKEN || "";
}
function getArtworkUrlTtlSeconds() {
  const raw = Number(process.env.ARTWORK_URL_TTL_SECONDS);
  if (!Number.isFinite(raw)) return 900; // 15 minutes default
  return Math.min(86400, Math.max(60, Math.floor(raw)));
}
function isArchivePathname(pathname) {
  return /\.(zip|rar)$/i.test(String(pathname || ""));
}
function createArtworkSignature(pathname) {
  const secret = getArtworkSigningSecret();
  return secret ? crypto.createHmac("sha256", secret).update(pathname).digest("hex") : null;
}
function createExpiringArtworkSignature(pathname, expSeconds) {
  const secret = getArtworkSigningSecret();
  if (!secret || !Number.isInteger(expSeconds) || expSeconds <= 0) return null;
  return crypto.createHmac("sha256", secret).update(`${pathname}:${expSeconds}`).digest("hex");
}
function isValidExpiringArtworkSignature(pathname, expRaw, signature) {
  const exp = Number(expRaw);
  if (!Number.isInteger(exp) || exp <= 0 || !/^[a-f0-9]{64}$/i.test(String(signature || ""))) {
    return { valid: false, reason: "invalid" };
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (exp < nowSeconds) return { valid: false, reason: "expired" };
  const expected = createExpiringArtworkSignature(pathname, exp);
  if (!expected) return { valid: false, reason: "invalid" };
  const expectedBuffer = Buffer.from(expected, "hex");
  const receivedBuffer = Buffer.from(String(signature), "hex");
  const match = expectedBuffer.length === receivedBuffer.length && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
  return { valid: match, reason: match ? "ok" : "invalid" };
}
function isValidArtworkSignature(pathname, signature) {
  if (!/^sk-graphics-artwork\/[a-f0-9-]+\.[a-z0-9]{1,8}$/i.test(String(pathname || "")) || !/^[a-f0-9]{64}$/i.test(String(signature || ""))) return false;
  const expected = createArtworkSignature(pathname);
  if (!expected) return false;
  const expectedBuffer = Buffer.from(expected, "hex");
  const receivedBuffer = Buffer.from(String(signature), "hex");
  return expectedBuffer.length === receivedBuffer.length && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}
async function verifyOrderOwnershipForArtwork(req, pathname) {
  const orderId = normalizeOrderId(req.query?.orderId);
  const phoneDigits = String(req.query?.phone || "").replace(/\D/g, "");
  if (!orderId || phoneDigits.length < 10 || phoneDigits.length > 15) return false;
  if (!(await ensureDatabase())) return false;
  const tenDigits = phoneDigits.slice(-10);
  const candidates = await OrderModel.find({
    phoneLookupHash: { $in: phoneLookupHashes(tenDigits) }
  }).sort({ createdAt: -1 }).limit(50);
  const order = candidates.find(candidate =>
    String(candidate._id).slice(-6).toUpperCase() === orderId &&
    String(candidate.customer?.phone || candidate.phone || "").replace(/\D/g, "").slice(-10) === tenDigits
  );
  if (!order) return false;
  if (order.uploadedDesignUrl === pathname || order.uploadedPhotoUrl === pathname) return true;
  for (const item of order.items || []) {
    const c = item?.customization;
    if (!c) continue;
    if ([c.designFile, c.imageUrl, c.imageLink, c.extraAsset].some(val => typeof val === "string" && val.includes(pathname))) return true;
    const studentFiles = c.options?.studentFiles;
    if (Array.isArray(studentFiles) && studentFiles.some(file => file?.pathname === pathname)) return true;
  }
  return false;
}
async function checkPrivateArtworkAccess(req, pathname, signature, expRaw, { isIdCard = false, category = "" } = {}) {
  const pathValid = isIdCard
    ? Boolean(category && getIdCardUploadInfo(pathname)?.category === category)
    : Boolean(getMainArtworkUploadInfo(pathname));
  if (!pathValid) return { ok: false, status: 404, message: "Artwork not found." };

  // 1) Admin Bearer token (timing-safe check) always grants private fulfillment access.
  if (identifyAdmin(req)) return { ok: true, mode: "admin" };

  // 2) Short-lived expiring HMAC URL (?exp=<unix>&signature=<hmac>).
  if (expRaw !== undefined && expRaw !== "") {
    const check = isValidExpiringArtworkSignature(pathname, expRaw, signature);
    if (check.valid) return { ok: true, mode: "signed_expiring" };
    return check.reason === "expired"
      ? { ok: false, status: 403, message: "This download link has expired. Request a fresh link or sign in as admin." }
      : { ok: false, status: 404, message: "Artwork not found." };
  }

  // 3) Verified order ownership (?orderId=...&phone=...).
  if (req.query?.orderId && req.query?.phone) {
    const owned = await verifyOrderOwnershipForArtwork(req, pathname);
    if (owned) return { ok: true, mode: "order_owner" };
    return { ok: false, status: 403, message: "Access denied for this artwork file." };
  }

  // 4) Private ZIP/RAR archives are NEVER exposed via non-expiring public links.
  if (isArchivePathname(pathname)) {
    return { ok: false, status: 403, message: "Private archive downloads require a short-lived signed link, order verification, or admin authentication." };
  }

  // 5) Legacy non-archive signed links remain backward-compatible for existing orders.
  const legacyValid = isIdCard
    ? isValidIdCardUpload(pathname, signature, category)
    : isValidArtworkSignature(pathname, signature);
  if (legacyValid) return { ok: true, mode: "legacy_signed" };
  return { ok: false, status: 404, message: "Artwork not found." };
}
function getPublicBaseUrl(req) {
  const configuredHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  if (configuredHost && /^[a-z0-9.-]+(?::\d+)?$/i.test(configuredHost)) return `https://${configuredHost}`;
  const host = String(req.get("host") || "");
  if (!/^(?:localhost(?::\d+)?|[a-z0-9.-]+(?::\d+)?)$/i.test(host)) return "";
  return `${host.startsWith("localhost") ? "http" : "https"}://${host}`;
}
function absoluteRequestUrl(req, relativeUrl) {
  const base = getPublicBaseUrl(req);
  return base ? new URL(relativeUrl, base).toString() : relativeUrl;
}
function getIdCardArtworkUrl(req, pathname, signature) {
  return absoluteRequestUrl(req, `/api/id-card/artwork?pathname=${encodeURIComponent(pathname)}&signature=${encodeURIComponent(signature)}`);
}
function resolveOrderArtworkUrl(req, value) {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 2500 || /^data:/i.test(raw)) return null;
  try {
    const url = new URL(raw, getPublicBaseUrl(req) || "http://localhost");
    if (url.hostname === "res.cloudinary.com" && url.protocol === "https:") return url.toString();
    if (url.pathname === "/api/artwork") {
      const p = url.searchParams.get("pathname");
      const s = url.searchParams.get("signature");
      const e = url.searchParams.get("exp");
      if (e ? isValidExpiringArtworkSignature(p, e, s).valid : isValidArtworkSignature(p, s)) return absoluteRequestUrl(req, `${url.pathname}${url.search}`);
    }
    if (url.pathname === "/api/id-card/artwork") {
      const pathname = url.searchParams.get("pathname") || "";
      const info = getIdCardUploadInfo(pathname);
      const s = url.searchParams.get("signature");
      const e = url.searchParams.get("exp");
      if (info && (e ? isValidExpiringArtworkSignature(pathname, e, s).valid : isValidIdCardUpload(pathname, s, info.category))) return absoluteRequestUrl(req, `${url.pathname}${url.search}`);
    }
    if (!process.env.VERCEL && url.pathname.startsWith("/uploads/") && !url.pathname.includes("..")) return absoluteRequestUrl(req, `${url.pathname}${url.search}`);
  } catch (_) {}
  return null;
}
function collectOrderArtwork(req, items) {
  const seen = new Set();
  const links = [];
  for (const item of items || []) {
    const customization = item?.customization || {};
    for (const [kind, value] of [["design", customization.designFile], ["logo", customization.extraAsset], ["photo", customization.imageUrl], ["artwork", customization.imageLink]]) {
      const url = resolveOrderArtworkUrl(req, value);
      if (url && !seen.has(url)) {
        seen.add(url);
        links.push({ url, kind });
      }
    }
  }
  return links;
}
app.use(["/api/newsletter", "/api/uploads", "/api/uploads/sign", "/api/artwork", "/api/id-card/upload-token", "/api/id-card/sign-upload", "/api/id-card/delete-upload", "/api/id-card/orders", "/api/id-card/verify", "/api/id-card/artwork", "/api/support/chat", "/api/orders", "/api/orders/lookup", "/api/create-order", "/api/payments/order", "/api/payments/qr", "/api/payments/verify", "/api/payments/health", "/api/verify-payment", "/api/razorpay/create-order", "/api/razorpay/verify-payment", "/api/razorpay/qr", "/api/payment/create-order", "/api/payment/verify"], sensitiveRouteRateLimit);

app.use((req, res, next) => {
  // Canonical/OG URLs come from the live request host, so a new domain or re-upload needs no edits.
  const proto = String(req.get("x-forwarded-proto") || req.protocol || "https").split(",")[0].trim();
  const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim();
  const valid = /^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) && /^https?$/.test(proto);
  res.locals.siteOrigin = valid ? `${proto}://${host}` : "";
  res.locals.canonicalUrl = valid ? `${proto}://${host}${req.path}` : "";
  next();
});
// Capture exact untouched raw bytes for Razorpay webhook HMAC verification before JSON parsing.
app.use("/api/payments/webhooks/razorpay", express.raw({ type: () => true, limit: "2mb" }), (req, res, next) => {
  if (Buffer.isBuffer(req.body)) req.rawBody = req.body;
  next();
});
app.use(express.json({
  limit: "24mb",
  verify: (req, res, buf) => { if (req.originalUrl && req.originalUrl.startsWith("/api/payments/webhooks/")) req.rawBody = Buffer.from(buf); }
}));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));
app.use(compression());
app.use("/assets", express.static(path.join(__dirname, "..", "assets"), { maxAge: "7d", etag: true }));
const uploadsDirectory = process.env.VERCEL
  ? path.join("/tmp", "sk-graphics-uploads")
  : path.join(__dirname, "..", "assets", "uploads");
try {
  fs.mkdirSync(uploadsDirectory, { recursive: true });
} catch (error) {
  console.error("UPLOAD DIRECTORY ERROR:", error.message);
}
if (!process.env.VERCEL && !paymentConfig.isLiveMode()) {
  app.use("/uploads", express.static(uploadsDirectory));
}

app.get("/api/uploads/config", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const cloudinaryReady = cloudinaryConfigured();
  const blobReady = Boolean(process.env.BLOB_READ_WRITE_TOKEN && getArtworkSigningSecret());
  if (process.env.VERCEL && !cloudinaryReady && !process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).json({ ok: false, message: "Artwork storage is not configured. Please contact SK Graphics.", errorCode: "BLOB_STORAGE_NOT_CONFIGURED" });
  }
  if (process.env.VERCEL && !cloudinaryReady && !getArtworkSigningSecret()) {
    return res.status(503).json({ ok: false, message: "Secure artwork links are not configured. Please contact SK Graphics.", errorCode: "ARTWORK_SIGNING_NOT_CONFIGURED" });
  }
  if (blobReady && !cloudinaryReady) {
    const blobStatus = await checkPrivateBlobStore();
    if (!blobStatus.ok) return res.status(503).json(blobStatus);
  }
  return res.json({
    ok: true,
    storage: cloudinaryReady ? "cloudinary" : blobReady ? "vercel-blob-private" : process.env.VERCEL ? "unavailable" : "local-development",
    // Direct browser-to-storage upload is preferred whenever Blob is configured, so large files never pass through a serverless function body.
    directUpload: blobReady,
    localFallback: !process.env.VERCEL || cloudinaryReady,
    maxFileSizeBytes: MAX_ARTWORK_BYTES,
    allowedExtensions: ["pdf", "ai", "psd", "png", "jpg", "jpeg", "webp", "zip", "rar"]
  });
});

app.post("/api/uploads", artworkUploadRateLimit, async (req, res) => {
  try {
    if (String(req.body?.type || "").startsWith("blob.")) {
      if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(503).json({ ok: false, message: "Vercel Blob storage is not configured.", errorCode: "BLOB_STORAGE_NOT_CONFIGURED" });
      if (!getArtworkSigningSecret()) return res.status(503).json({ ok: false, message: "Secure artwork links are not configured.", errorCode: "ARTWORK_SIGNING_NOT_CONFIGURED" });
      const result = await handleUpload({
        request: req,
        body: req.body,
        onBeforeGenerateToken: async pathname => {
          const info = getMainArtworkUploadInfo(pathname);
          if (!info) throw new Error("Choose a supported artwork file and try again.");
          const blobStatus = await checkPrivateBlobStore();
          if (!blobStatus.ok) throw new Error(blobStatus.message);
          return {
            allowedContentTypes: [info.contentType],
            maximumSizeInBytes: MAX_ARTWORK_BYTES,
            addRandomSuffix: false
          };
        }
      });
      return res.json(result);
    }

    const { data, mimeType } = req.body || {};
    const dataUrlMatch = typeof data === "string" && data.match(/^data:([^;,]+);base64,/i);
    const detectedType = dataUrlMatch?.[1]?.toLowerCase();
    const allowedTypes = new Set(Object.values(uploadContentTypes).filter(type => type !== "application/zip" && type !== "application/vnd.rar"));
    if (!dataUrlMatch || !allowedTypes.has(detectedType) || (mimeType && String(mimeType).toLowerCase() !== detectedType)) {
      return res.status(400).json({ ok: false, message: "Choose a PNG, JPG, WebP, PDF, AI, or PSD file.", errorCode: "UNSUPPORTED_ARTWORK_TYPE" });
    }
    const raw = data.slice(dataUrlMatch[0].length);
    const buffer = Buffer.from(raw, "base64");
    if (!buffer.length || buffer.length > 15 * 1024 * 1024) return res.status(413).json({ ok: false, message: "Artwork must be 15 MB or smaller.", errorCode: "ARTWORK_TOO_LARGE" });
    if (cloudinaryConfigured()) {
      const upload = await uploadToCloudinary(data, { folder: "sk-graphics/artwork" });
      return res.status(201).json({ ok: true, url: upload.secureUrl, imageUrl: upload.secureUrl, publicId: upload.publicId, storage: "cloudinary" });
    }
    const extensionByType = { "application/pdf": "pdf", "application/postscript": "ai", "application/illustrator": "ai", "image/vnd.adobe.photoshop": "psd", "application/x-photoshop": "psd", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
    const extension = extensionByType[detectedType];
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const pathname = `sk-graphics-artwork/${crypto.randomUUID()}.${extension}`;
      const blob = await put(pathname, buffer, { access: "private", contentType: detectedType, addRandomSuffix: false });
      const signature = createArtworkSignature(blob.pathname);
      if (!signature) throw new Error("Artwork link signing is not configured.");
      const exp = Math.floor(Date.now() / 1000) + getArtworkUrlTtlSeconds();
      const downloadSignature = createExpiringArtworkSignature(blob.pathname, exp);
      const url = absoluteRequestUrl(req, `/api/artwork?pathname=${encodeURIComponent(blob.pathname)}&exp=${exp}&signature=${encodeURIComponent(downloadSignature)}`);
      return res.status(201).json({ ok: true, url, imageUrl: url, pathname: blob.pathname, signature, exp, storage: "vercel-blob-private" });
    }
    const filename = `${crypto.randomUUID()}.${extension}`;
    fs.writeFileSync(path.join(uploadsDirectory, filename), buffer, { flag: "wx" });
    const url = `/uploads/${filename}`;
    return res.status(201).json({ ok: true, url, imageUrl: url, storage: "local-development" });
  } catch (error) {
    console.error("ARTWORK UPLOAD ERROR:", error.name || "UploadError", error.statusCode || error.status || "no-status");
    const status = Number(error.statusCode || error.status);
    const accessModeMismatch = /private access on a public store|public store.*private/i.test(String(error.message || ""));
    const safeStatus = accessModeMismatch ? 503 : status >= 400 && status < 600 ? status : 503;
    const message = accessModeMismatch
      ? "The connected Blob store is public, but artwork uploads require a private store. Connect a private Blob store to continue."
      : safeStatus === 413
        ? "Artwork must be 15 MB or smaller."
        : safeStatus === 400
          ? "The artwork upload could not be validated. Check the file type and try again."
          : "Artwork storage is temporarily unavailable. Please retry in a moment.";
    return res.status(safeStatus).json({ ok: false, message, errorCode: accessModeMismatch ? "BLOB_ACCESS_MODE_MISMATCH" : String(error.code || error.name || "ARTWORK_UPLOAD_FAILED").slice(0, 80) });
  }
});

app.post("/api/uploads/sign", artworkUploadRateLimit, async (req, res) => {
  const pathname = String(req.body?.pathname || "");
  const info = getMainArtworkUploadInfo(pathname);
  if (!info) return res.status(400).json({ ok: false, message: "The uploaded artwork could not be verified. Upload it again.", errorCode: "INVALID_ARTWORK_PATH" });
  if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(503).json({ ok: false, message: "Vercel Blob storage is not configured.", errorCode: "BLOB_STORAGE_NOT_CONFIGURED" });
  try {
    const metadata = await head(pathname, { access: "private" });
    if (metadata.size < 1 || metadata.size > MAX_ARTWORK_BYTES) return res.status(413).json({ ok: false, message: "Files must be 250 MB or smaller.", errorCode: "ARTWORK_TOO_LARGE" });
    if (metadata.contentType !== info.contentType) return res.status(400).json({ ok: false, message: "The file contents do not match the selected file type.", errorCode: "ARTWORK_TYPE_MISMATCH" });
    const signature = createArtworkSignature(metadata.pathname);
    if (!signature) return res.status(503).json({ ok: false, message: "Secure artwork links are not configured.", errorCode: "ARTWORK_SIGNING_NOT_CONFIGURED" });
    const exp = Math.floor(Date.now() / 1000) + getArtworkUrlTtlSeconds();
    const downloadSignature = createExpiringArtworkSignature(metadata.pathname, exp);
    const url = absoluteRequestUrl(req, `/api/artwork?pathname=${encodeURIComponent(metadata.pathname)}&exp=${exp}&signature=${encodeURIComponent(downloadSignature)}`);
    return res.status(200).json({ ok: true, pathname: metadata.pathname, signature, exp, url, imageUrl: url, size: metadata.size, contentType: metadata.contentType, storage: "vercel-blob-private" });
  } catch (error) {
    console.error("ARTWORK SIGN ERROR:", error.name || "BlobError", error.statusCode || error.status || "no-status");
    return res.status(503).json({ ok: false, message: "The uploaded artwork could not be verified. Upload it again.", errorCode: String(error.code || error.name || "ARTWORK_SIGN_FAILED").slice(0, 80) });
  }
});

app.post("/api/uploads/delete", artworkUploadRateLimit, async (req, res) => {
  const pathname = String(req.body?.pathname || "");
  const signature = String(req.body?.signature || "");
  if (!isValidArtworkSignature(pathname, signature)) return res.status(404).json({ ok: false, message: "Artwork not found.", errorCode: "ARTWORK_NOT_FOUND" });
  try {
    await del(pathname);
    return res.json({ ok: true });
  } catch (error) {
    console.error("ARTWORK DELETE ERROR:", error.name || "BlobError");
    return res.status(503).json({ ok: false, message: "Unused artwork could not be removed right now.", errorCode: String(error.code || error.name || "ARTWORK_DELETE_FAILED").slice(0, 80) });
  }
});

app.get("/api/artwork", async (req, res) => {
  res.set({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" });
  if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(503).json({ ok: false, message: "Private artwork storage is not configured.", errorCode: "BLOB_STORAGE_NOT_CONFIGURED" });
  const pathname = String(req.query?.pathname || "");
  const signature = String(req.query?.signature || "");
  const exp = req.query?.exp !== undefined ? String(req.query.exp) : undefined;
  const access = await checkPrivateArtworkAccess(req, pathname, signature, exp, { isIdCard: false });
  if (!access.ok) return res.status(access.status).json({ ok: false, message: access.message });
  try {
    const result = await get(pathname, { access: "private" });
    if (!result || result.statusCode !== 200) return res.status(404).json({ ok: false, message: "Artwork not found." });
    res.set({ "Content-Type": result.blob.contentType, "Content-Disposition": "attachment", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" });
    return require("stream").Readable.fromWeb(result.stream).pipe(res);
  } catch (error) {
    console.error("ARTWORK DOWNLOAD ERROR:", error.name || "BlobError");
    return res.status(503).json({ ok: false, message: "Artwork is temporarily unavailable." });
  }
});

/* =========================
   EJS SETUP
========================= */

app.set("view engine", "ejs");
const viewsDirectory = path.resolve(__dirname, "..", "views");
app.set("views", viewsDirectory);

/* =========================
   HOME PAGE
========================= */

app.get('/configurator', (req, res) => res.render('configurator', { firstOrderDeliveryFee: productPricing.FIRST_ORDER_DELIVERY_FEE }));
app.get('/products/id-card-with-lanyard', (req, res) => res.render('id-card-lanyard', { firstOrderDeliveryFee: productPricing.FIRST_ORDER_DELIVERY_FEE }));

app.get("/", (req, res, next) => {
  try {
    return res.render("index", { firstOrderDeliveryFee: productPricing.FIRST_ORDER_DELIVERY_FEE });
  } catch (error) {
    console.error("HOME PAGE ERROR:", error);
    return next(error);
  }
});

/* =========================
   NEWSLETTER API
   ONLY EMAIL SAVE HOGA
========================= */

app.post("/api/newsletter", async (req, res) => {
  try {
    const parsed = newsletterSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, message: "Enter a valid email address" });
    const email = parsed.data.email.toLowerCase();

    /* EMAIL VALIDATION */

    if (!email) {
      return res.status(400).json({
        ok: false,
        message: "Email is required"
      });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!emailRegex.test(email)) {
      return res.status(400).json({
        ok: false,
        message: "Invalid email address"
      });
    }

    /* DUPLICATE CHECK */

    if (!(await ensureDatabase())) {
      return res.status(503).json({ ok: false, message: "We are reconnecting the order service. Please try again in a few seconds." });
    }

    if (!Gmailmodel || typeof Gmailmodel.findOne !== "function") {
      throw new Error("Newsletter model is not initialized");
    }

    const existingEmail = await Gmailmodel.findOne({
      email: email
    });

    if (existingEmail) {
      return res.status(200).json({
        ok: true,
        message: "Email already subscribed"
      });
    }

    /* SAVE EMAIL */

    const newEmail = new Gmailmodel({
      email: email
    });

    await newEmail.save();

    console.log("Newsletter subscription saved");

    return res.status(201).json({
      ok: true,
      message: "Email saved successfully"
    });

  } catch (error) {

    console.error("❌ NEWSLETTER ERROR:", error);

    return res.status(500).json({
      ok: false,
      message: "We could not save your email. Please try again."
    });
  }
});

/* =========================
   STANDARD ORDERS
========================= */

app.post('/api/coupons/validate', sensitiveRouteRateLimit, async (req, res) => {
  const subtotal = Number(req.body?.subtotal);
  const reservationId = String(req.body?.reservationId || '').trim().slice(0, 100);
  const phoneDigits = normalizePhoneDigits(req.body?.phone);
  const codes = [...new Set((Array.isArray(req.body?.codes) ? req.body.codes : [req.body?.code]).map(normalizeCoupon).filter(Boolean))].slice(0, 2);
  if (!codes.length || !reservationId || !Number.isFinite(subtotal) || subtotal < 0 || phoneDigits.length < 10 || phoneDigits.length > 15) {
    return res.status(400).json({ ok: false, message: 'Enter your valid mobile number and a valid coupon code.' });
  }
  if (codes.some(code => !couponRegistry.has(code))) return res.status(400).json({ ok: false, message: 'Invalid coupon code.' });
  try {
    if (!(await ensureDatabase())) return res.status(503).json({ ok: false, message: 'Coupon service is temporarily unavailable.' });
    const piiGuard = checkPiiReadiness();
    if (piiGuard) return res.status(piiGuard.status).json(piiGuard.body);
    const phoneKey = couponPhoneKey(phoneDigits);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 60 * 1000);
    for (const code of codes) {
      const usedClaim = await CouponClaimModel.findOne({ code, phoneDigits: { $in: couponPhoneCandidates(phoneDigits) }, state: 'redeemed' }).select('_id').lean();
      if (usedClaim) return res.status(409).json({ ok: false, message: 'You have already used this coupon code.' });
      let claim = await CouponClaimModel.findOne({ code, phoneDigits: { $in: couponPhoneCandidates(phoneDigits) } }).lean();
      if (claim?.state === 'reserved' && claim.reservationId === reservationId && claim.expiresAt > now) continue;
      if (claim?.state === 'reserved' && claim.expiresAt <= now) {
        const refreshed = await CouponClaimModel.updateOne(
          { _id: claim._id, state: 'reserved', expiresAt: { $lte: now } },
          { $set: { reservationId, expiresAt, updatedAt: now } }
        );
        if (refreshed.modifiedCount === 1) continue;
        claim = await CouponClaimModel.findOne({ code, phoneDigits: { $in: couponPhoneCandidates(phoneDigits) } }).lean();
      }
      if (claim) return res.status(409).json({ ok: false, message: 'This coupon is currently being used in another checkout. Please try again shortly.' });
      try {
        await CouponClaimModel.create({ code, phoneDigits: phoneKey, reservationId, expiresAt, state: 'reserved' });
      } catch (claimError) {
        if (claimError.code !== 11000) throw claimError;
        const racedClaim = await CouponClaimModel.findOne({ code, phoneDigits: { $in: couponPhoneCandidates(phoneDigits) } }).lean();
        if (racedClaim?.state === 'redeemed') return res.status(409).json({ ok: false, message: 'You have already used this coupon code.' });
        if (racedClaim?.reservationId !== reservationId || racedClaim?.expiresAt <= now) return res.status(409).json({ ok: false, message: 'This coupon is currently being used in another checkout. Please try again shortly.' });
      }
    }
    let remaining = subtotal;
    const coupons = codes.map(code => { const discountAmount = calculateCouponDiscount(code, remaining); remaining -= discountAmount; return { code, discountAmount }; });
    return res.json({ ok: true, coupons, discountAmount: coupons.reduce((sum, coupon) => sum + coupon.discountAmount, 0), deliveryFee: 0 });
  } catch (error) {
    if (error?.code === "PII_ENCRYPTION_KEY_MISSING" || error?.code === "PII_ENCRYPTION_KEY_INVALID") {
      return res.status(503).json({ ok: false, errorCode: error.code, message: error.message, missingEnv: error.code === "PII_ENCRYPTION_KEY_MISSING" ? ["PII_ENCRYPTION_KEY"] : [] });
    }
    console.error('COUPON VALIDATION ERROR:', error.stack || error);
    return res.status(503).json({ ok: false, message: 'Coupon service is temporarily unavailable.' });
  }
});

async function handleOrderLookup(req, res, body = {}) {
  try {
    const orders = await findSupportOrdersByPhone(body.phone, body.name, body.orderId);
    return res.json({ ok: true, orders });
  } catch (error) {
    if (error.message === "Invalid Order ID") return res.status(404).json({ ok: false, message: "Invalid Order ID" });
    if (error?.code === "PII_ENCRYPTION_KEY_MISSING" || error?.code === "PII_ENCRYPTION_KEY_INVALID") {
      return res.status(503).json({ ok: false, errorCode: error.code, message: "Order status requires a valid PII_ENCRYPTION_KEY in server settings." });
    }
    console.error("SUPPORT ORDER LOOKUP ERROR:", error.message);
    return res.status(503).json({ ok: false, message: "Order status is temporarily unavailable. Please call our team." });
  }
}
app.post("/api/support/orders", supportOrderLookupRateLimit, (req, res) => handleOrderLookup(req, res, req.body));
// Browser lookups use POST so identity details stay out of CDN request URLs.
app.post("/api/orders/lookup", supportOrderLookupRateLimit, (req, res) => handleOrderLookup(req, res, req.body));
app.get("/api/orders/lookup/:phone", supportOrderLookupRateLimit, (req, res) => res.status(405).json({ ok: false, message: "Use POST /api/orders/lookup with Order ID, name, and phone number in the request body." }));

app.post("/api/id-card/upload-token", artworkUploadRateLimit, async (req, res) => {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(503).json({ ok: false, message: "Artwork storage is not configured. Please contact SK Graphics.", errorCode: "BLOB_STORAGE_NOT_CONFIGURED" });
  if (!getArtworkSigningSecret()) return res.status(503).json({ ok: false, message: "Secure artwork links are not configured. Please contact SK Graphics.", errorCode: "ARTWORK_SIGNING_NOT_CONFIGURED" });
  try {
    const result = await handleUpload({
      request: req,
      body: req.body,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        let payload;
        try { payload = JSON.parse(clientPayload || "{}"); } catch (_) { throw new Error("Invalid artwork upload request"); }
        const info = getIdCardUploadInfo(pathname);
        if (!info || info.category !== payload.category) throw new Error("Invalid artwork path");
        const blobStatus = await checkPrivateBlobStore();
        if (!blobStatus.ok) throw new Error(blobStatus.message);
        return { allowedContentTypes: [uploadContentTypes[info.extension]], maximumSizeInBytes: maximumArtworkSize(info), addRandomSuffix: false, tokenPayload: JSON.stringify({ category: info.category }) };
      }
    });
    return res.json(result);
  } catch (error) {
    console.error("ID CARD BLOB TOKEN ERROR:", error.name || "BlobError", error.statusCode || error.status || "no-status");
    const status = Number(error.statusCode || error.status);
    const accessModeMismatch = /private access on a public store|public store.*private/i.test(String(error.message || ""));
    const safeStatus = accessModeMismatch ? 503 : status >= 400 && status < 600 ? status : 503;
    const message = accessModeMismatch
      ? "The connected Blob store is public, but artwork uploads require a private store. Connect a private Blob store to continue."
      : safeStatus === 413
        ? "This file is larger than the upload limit for this file type."
      : safeStatus === 400
        ? "Choose a supported artwork file and try again."
        : "Private artwork storage is temporarily unavailable. Please retry in a moment.";
    return res.status(safeStatus).json({ ok: false, message, errorCode: String(error.code || error.name || "BLOB_TOKEN_FAILED").slice(0, 80) });
  }
});

app.post("/api/id-card/sign-upload", artworkUploadRateLimit, async (req, res) => {
  const pathname = String(req.body?.pathname || "");
  const category = String(req.body?.category || "");
  const info = getIdCardUploadInfo(pathname);
  if (!info || info.category !== category) return res.status(400).json({ ok: false, message: "Artwork upload could not be verified. Please upload the file again.", errorCode: "INVALID_ARTWORK_PATH" });
  if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(503).json({ ok: false, message: "Private artwork storage is not configured.", errorCode: "BLOB_STORAGE_NOT_CONFIGURED" });
  try {
    const metadata = await head(pathname, { access: "private" });
    if (metadata.size > maximumArtworkSize(info)) return res.status(413).json({ ok: false, message: "This file is too large for the selected upload type." });
    const acceptedContentType = metadata.contentType === uploadContentTypes[info.extension] || archiveTypeAccepted(info.extension, metadata.contentType);
    if (!acceptedContentType) return res.status(400).json({ ok: false, message: "The uploaded file type does not match its file extension." });
    const signature = createIdCardUploadSignature(metadata.pathname);
    if (!signature) return res.status(503).json({ ok: false, message: "Live checkout is not configured yet. Please contact SK Graphics." });
    const exp = Math.floor(Date.now() / 1000) + getArtworkUrlTtlSeconds();
    const downloadSignature = createExpiringArtworkSignature(metadata.pathname, exp);
    const downloadUrl = absoluteRequestUrl(req, `/api/id-card/artwork?pathname=${encodeURIComponent(metadata.pathname)}&exp=${exp}&signature=${encodeURIComponent(downloadSignature)}`);
    return res.json({ ok: true, pathname: metadata.pathname, signature, exp, downloadUrl, size: metadata.size, contentType: metadata.contentType });
  } catch (error) {
    console.error("ID CARD BLOB SIGN ERROR:", error.name || "BlobError", error.statusCode || error.status || "no-status");
    const status = Number(error.statusCode || error.status);
    const safeStatus = status >= 400 && status < 600 ? status : 503;
    const message = safeStatus === 404
      ? "This artwork upload has expired. Upload the file again."
      : safeStatus === 413
        ? "This file is larger than the upload limit for this file type."
        : safeStatus === 400
          ? "The uploaded file type could not be verified. Choose a supported file and try again."
          : "Private artwork storage is temporarily unavailable. Please retry in a moment.";
    return res.status(safeStatus).json({ ok: false, message, errorCode: String(error.code || error.name || "BLOB_SIGN_FAILED").slice(0, 80) });
  }
});

app.post("/api/id-card/delete-upload", artworkUploadRateLimit, async (req, res) => {
  const pathname = String(req.body?.pathname || "");
  const signature = String(req.body?.signature || "");
  const category = String(req.body?.category || "");
  if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(503).json({ ok: false, message: "Private artwork storage is not configured.", errorCode: "BLOB_STORAGE_NOT_CONFIGURED" });
  if (!isValidIdCardUpload(pathname, signature, category)) return res.status(404).json({ ok: false, message: "Artwork upload not found.", errorCode: "ARTWORK_NOT_FOUND" });
  try {
    await del(pathname);
    return res.json({ ok: true });
  } catch (error) {
    console.error("ID CARD PRIVATE UPLOAD DELETE ERROR:", error.name || "BlobError");
    return res.status(503).json({ ok: false, message: "Unused artwork could not be removed right now.", errorCode: String(error.code || error.name || "BLOB_DELETE_FAILED").slice(0, 80) });
  }
});

app.get("/api/id-card/artwork", async (req, res) => {
  res.set({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" });
  if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(503).json({ ok: false, message: "Private artwork storage is not configured.", errorCode: "BLOB_STORAGE_NOT_CONFIGURED" });
  const pathname = String(req.query?.pathname || "");
  const signature = String(req.query?.signature || "");
  const exp = req.query?.exp !== undefined ? String(req.query.exp) : undefined;
  const info = getIdCardUploadInfo(pathname);
  const category = info?.category || "";
  const access = await checkPrivateArtworkAccess(req, pathname, signature, exp, { isIdCard: true, category });
  if (!access.ok) return res.status(access.status).json({ ok: false, message: access.message });
  try {
    const result = await get(pathname, { access: "private" });
    if (!result || result.statusCode !== 200) return res.status(404).json({ ok: false, message: "Artwork not found." });
    res.set({ "Content-Type": result.blob.contentType, "Content-Disposition": "attachment", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" });
    return require("stream").Readable.fromWeb(result.stream).pipe(res);
  } catch (error) {
    console.error("ID CARD PRIVATE DOWNLOAD ERROR:", error.name || "BlobError");
    return res.status(503).json({ ok: false, message: "Artwork is temporarily unavailable." });
  }
});

app.post("/api/id-card/orders", requirePolicyConsent, async (req, res) => {
  try {
    const parsed = idCardOrderSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, message: "Check the order details and artwork uploads, then try again." });
    const body = parsed.data;
    const phoneDigits = body.phone.replace(/\D/g, "");
    if (phoneDigits.length < 10 || phoneDigits.length > 15) return res.status(400).json({ ok: false, message: "Enter a valid mobile number with 10 to 15 digits." });
    const credentials = getTestRazorpayCredentials();
    if (!credentials) return res.status(503).json({ ok: false, message: "Online payment is not configured right now. Please contact SK Graphics." });
    if (!isValidIdCardUpload(body.uploads.cardDesign.pathname, body.uploads.cardDesign.signature, "card-design") || !isValidIdCardUpload(body.uploads.lanyardLogo.pathname, body.uploads.lanyardLogo.signature, "lanyard-logo")) return res.status(400).json({ ok: false, message: "Artwork upload expired or could not be verified. Please upload both files again." });
    const studentFileRefs = body.uploads.studentFiles || [];
    const zipFileCount = studentFileRefs.filter(file => ARCHIVE_EXTENSIONS.has(getIdCardUploadInfo(file.pathname)?.extension)).length;
    if (zipFileCount > 0 && studentFileRefs.length !== 1) return res.status(400).json({ ok: false, message: "Upload one ZIP file or multiple staff photos, not both." });
    if (studentFileRefs.some(file => !isValidIdCardUpload(file.pathname, file.signature, "student-data"))) return res.status(400).json({ ok: false, message: "A staff photo or ZIP upload could not be verified. Please upload it again." });
    let verifiedStudentFiles = [];
    if (studentFileRefs.length) {
      try {
        const metadata = await Promise.all(studentFileRefs.map(file => head(file.pathname, { access: "private" })));
        const totalSize = metadata.reduce((sum, file) => sum + Number(file.size || 0), 0);
        const invalidFile = metadata.some((file, index) => {
          const info = getIdCardUploadInfo(studentFileRefs[index].pathname);
          const expectedType = uploadContentTypes[info.extension];
          const acceptedType = file.contentType === expectedType || archiveTypeAccepted(info.extension, file.contentType);
          return !info || !acceptedType || Number(file.size) !== Number(studentFileRefs[index].size) || Number(file.size) > maximumArtworkSize(info);
        });
        if (invalidFile || totalSize > 250 * 1024 * 1024) return res.status(413).json({ ok: false, message: "Staff files must match their upload types and stay within the 250 MB total limit." });
        verifiedStudentFiles = metadata.map((file, index) => ({
          pathname: file.pathname,
          signature: studentFileRefs[index].signature,
          name: String(studentFileRefs[index].name).replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim().slice(0, 120) || `staff-file-${index + 1}`,
          size: file.size,
          contentType: file.contentType
        }));
      } catch (error) {
        console.error("ID CARD BULK FILE VERIFY ERROR:", error.name || "BlobError");
        return res.status(400).json({ ok: false, message: "A staff photo or ZIP upload could not be verified. Please upload it again." });
      }
    }
    if (!(await ensureDatabase())) return res.status(503).json({ ok: false, message: "The order service is reconnecting. Please try again shortly." });
    const piiGuard = checkPiiReadiness();
    if (piiGuard) return res.status(piiGuard.status).json(piiGuard.body);
    const pricing = printFinishPricing.calculateIdCard(body.quantity, body.finish);
    if (!pricing) return res.status(400).json({ ok: false, message: "That finish requires a team-confirmed quote. Choose a listed finish or request a quote." });
    const total = pricing.total;
    const cartHash = computeCartHash({ items: [{ name: "Custom ID Card with Branded Lanyard", qty: body.quantity, price: pricing.unitPrice, customization: { options: { finish: body.finish, design: body.uploads.cardDesign.pathname } } }], total, phone: phoneDigits });
    const sameKeyOrder = await OrderModel.exists({ idempotencyKey: body.idempotencyKey });
    if (!sameKeyOrder) {
      const windowStart = new Date(Date.now() - DUPLICATE_CHECKOUT_WINDOW_MS);
      const recentlyPaid = await OrderModel.findOne({ cartHash, orderType: "id_card_lanyard", paymentStatus: "paid", paidAt: { $gte: windowStart } }).sort({ paidAt: -1 }).select("_id razorpayOrderId").lean();
      if (recentlyPaid) return res.status(409).json({ ok: false, code: "ALREADY_PAID", message: "This exact ID card order was already paid a moment ago. Open your receipt instead of paying again.", receipt: { orderRecordId: String(recentlyPaid._id), razorpayOrderId: recentlyPaid.razorpayOrderId } });
      const openOrder = await OrderModel.findOne({ cartHash, orderType: "id_card_lanyard", paymentStatus: "pending", razorpayOrderId: { $exists: true, $ne: "" }, createdAt: { $gte: windowStart } }).sort({ createdAt: -1 }).lean();
      if (openOrder) return res.status(200).json({ ok: true, reused: true, orderRecordId: String(openOrder._id), razorpayOrderId: openOrder.razorpayOrderId, amount: paymentConfig.toPaise(openOrder.total), currency: "INR", keyId: credentials.keyId });
    }
    const existing = await OrderModel.findOne({ idempotencyKey: body.idempotencyKey });
    if (existing) {
      if (existing.orderType !== "id_card_lanyard" || Number(existing.total) !== total || existing.customer?.phone !== body.phone || !existing.razorpayOrderId) return res.status(409).json({ ok: false, message: "This checkout session is no longer valid. Refresh the page and try again." });
      return res.status(200).json({ ok: true, orderRecordId: String(existing._id), razorpayOrderId: existing.razorpayOrderId, amount: total * 100, currency: "INR", keyId: credentials.keyId });
    }
    const razorpay = getRazorpay();
    if (!razorpay) return res.status(503).json({ ok: false, message: "Online payment is temporarily unavailable. Please retry in a moment." });
    const receipt = `idc${body.idempotencyKey.replace(/-/g, "").slice(0, 30)}`;
    const razorpayOrder = await razorpay.orders.create({ amount: Math.round(total * 100), currency: "INR", payment_capture: 1, receipt, notes: { product: "Custom ID Card with Branded Lanyard", quantity: String(body.quantity), source: "SK Graphics ID card checkout" } });
    const order = await OrderModel.create({
        ...policyConsentRecord(),
      customerName: body.name,
      phone: body.phone,
      address: body.address,
      customer: { name: body.name, phone: body.phone, address: body.address, organizationName: body.organizationName },
      items: [{ name: "Custom ID Card with Branded Lanyard", unitPrice: pricing.unitPrice, price: total, quantity: body.quantity, customization: {
        hasDesign: true,
        addExtraAsset: true,
        printText: body.instructions,
        designFile: body.uploads.cardDesign.pathname,
        extraAsset: body.uploads.lanyardLogo.pathname,
        options: {
          cardHolderText: body.cardHolderText,
          cardFinish: body.finish,
          organizationName: body.organizationName,
          studentFiles: verifiedStudentFiles,
          designation: body.designation,
          lanyardText: body.lanyardText,
          cardDesignPath: body.uploads.cardDesign.pathname,
          cardDesignSignature: body.uploads.cardDesign.signature,
          lanyardLogoPath: body.uploads.lanyardLogo.pathname,
          lanyardLogoSignature: body.uploads.lanyardLogo.signature,
          storage: "vercel-blob-private"
        }
      } }],
      subtotal: total,
      total,
      pricing: { itemTotal: total, bulkDiscount: 0, couponDiscount: 0, deliveryCharge: 0, finalTotal: total },
      isPrepaid: false,
      uploadedDesignUrl: body.uploads.cardDesign.pathname,
      uploadedPhotoUrl: body.uploads.lanyardLogo.pathname,
      notes: [body.lanyardText ? `Lanyard text: ${body.lanyardText}` : "", `Printing instructions: ${body.instructions}`].filter(Boolean).join("\n").slice(0, 1000),
      paymentMethod: "Razorpay",
      paymentStatus: "pending",
      razorpayOrderId: razorpayOrder.id,
      deliveryFee: 0,
      idempotencyKey: body.idempotencyKey,
      cartHash,
      paymentState: "CREATED",
      orderType: "id_card_lanyard",
      status: "received"
    });
    await PaymentAttemptModel.create({ order: order._id, razorpayOrderId: razorpayOrder.id, amountPaise: Number(razorpayOrder.amount), status: "CREATED", source: "create_order" }).catch(error => console.error("ATTEMPT PLACEHOLDER ERROR:", error.name));
    return res.status(201).json({ ok: true, orderRecordId: String(order._id), razorpayOrderId: razorpayOrder.id, amount: razorpayOrder.amount, currency: razorpayOrder.currency, keyId: credentials.keyId });
  } catch (error) {
    if (error?.code === "PII_ENCRYPTION_KEY_MISSING" || error?.code === "PII_ENCRYPTION_KEY_INVALID") {
      return res.status(503).json({
        ok: false,
        errorCode: error.code,
        message: error.message,
        missingEnv: error.code === "PII_ENCRYPTION_KEY_MISSING" ? ["PII_ENCRYPTION_KEY"] : []
      });
    }
    if (error.code === 11000) {
      try {
        const duplicate = await OrderModel.findOne({ idempotencyKey: req.body?.idempotencyKey }).lean();
        const duplicatePricing = printFinishPricing.calculateIdCard(Number(req.body?.quantity), String(req.body?.finish || "standard"));
        if (duplicate?.orderType === "id_card_lanyard" && duplicate.razorpayOrderId && duplicatePricing && Number(duplicate.total) === duplicatePricing.total) {
          const credentials = getTestRazorpayCredentials();
          return res.status(200).json({ ok: true, orderRecordId: String(duplicate._id), razorpayOrderId: duplicate.razorpayOrderId, amount: Number(duplicate.total) * 100, currency: "INR", keyId: credentials?.keyId });
        }
      } catch (_) {}
    }
    console.error("ID CARD ORDER CREATE ERROR:", error.message);
    return res.status(502).json({ ok: false, message: "Secure checkout could not be prepared. Retry before paying; no payment was taken.", errorCode: String(error.code || error.name || "ID_CARD_CHECKOUT_FAILED").slice(0, 80) });
  }
});

app.post("/api/id-card/verify", async (req, res) => {
  try {
    const parsed = idCardPaymentVerificationSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, message: "Incomplete or invalid payment response." });
    const credentials = getTestRazorpayCredentials();
    if (!credentials) return res.status(503).json({ ok: false, message: "Payment verification is not configured for this deployment." });
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderRecordId } = parsed.data;
    if (!verifyCheckoutSignature({ orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature, secret: credentials.keySecret })) return res.status(400).json({ ok: false, message: "Payment signature could not be verified." });
    if (!(await ensureDatabase())) return res.status(503).json({ ok: false, message: "Payment received; order confirmation is still connecting. Please contact support with your Razorpay receipt." });
    const order = await OrderModel.findOne({ _id: orderRecordId, razorpayOrderId: razorpay_order_id, orderType: "id_card_lanyard" });
    if (!order) return res.status(404).json({ ok: false, message: "Order record not found. Please contact support with your Razorpay receipt." });
    if (order.paymentStatus === "paid" && order.transactionId === razorpay_payment_id) {
      return res.json({ ok: true, confirmed: true, paymentId: razorpay_payment_id, amount: Math.round(Number(order.total) * 100), orderId: String(order._id).slice(-6).toUpperCase(), trackingId: `SK-${String(order._id).slice(-6).toUpperCase()}`, deliveryMessage: getDeliveryEstimate(order) });
    }
    if (order.paymentStatus === "paid") return res.status(409).json({ ok: false, message: "This order is already paid. Contact support if you see another charge." });
    const razorpay = getRazorpay();
    if (!razorpay) return res.status(503).json({ ok: false, message: "Payment verification is temporarily unavailable. Retry; do not pay again." });
    const payment = await razorpay.payments.fetch(razorpay_payment_id);
    if (payment.order_id !== razorpay_order_id) return res.status(409).json({ ok: false, message: "This payment does not belong to this order. Contact support with your Razorpay receipt." });
    return respondForFetchedPayment(res, payment, order, paid => {
      return res.json({ ok: true, confirmed: true, paymentId: paid.id, amount: paid.amount, currency: paid.currency, orderRecordId: String(order._id), orderId: String(order._id).slice(-6).toUpperCase(), trackingId: `SK-${String(order._id).slice(-6).toUpperCase()}`, deliveryMessage: getDeliveryEstimate(order) });
    }, razorpay);
  } catch (error) {
    console.error("ID CARD PAYMENT VERIFY ERROR:", error.message);
    return res.status(502).json({ ok: false, message: "Payment confirmation is delayed. Please contact support with your Razorpay receipt." });
  }
});

app.post("/api/support/chat", async (req, res) => {
  const parsed = supportChatSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, message: "Enter a question up to 600 characters." });
  const message = parsed.data.message;
  const messageInHindi = /[\u0900-\u097F]/u.test(message);
  const phoneMatch = message.match(/(?:\+?\d[\d\s().-]{8,}\d)/);
  const phoneDigits = phoneMatch ? phoneMatch[0].replace(/\D/g, "") : "";
  if (phoneDigits.length >= 10 && phoneDigits.length <= 15) {
    if (!reserveSupportOrderLookup(req, res)) return res.status(429).json({ ok: false, message: "For your privacy, order lookups are limited. Please try again later or call our team." });
    const reply = messageInHindi
      ? "आपकी गोपनीयता के लिए चैट में ऑर्डर नहीं खोले जाते। कृपया Track Order पेज (/track-order) खोलें और Order ID तथा रजिस्टर्ड फ़ोन नंबर दोनों भरें।"
      : "For privacy, orders aren't looked up in chat. Please open the Track Order page (/track-order) and enter BOTH your Order ID and registered phone number.";
    return res.json({ ok: true, reply, engine: "privacy_guard" });
  }
  try {
    const result = await generateSupportReply({
      message,
      history: parsed.data.history || [],
      secretCodes: couponRegistry.keys()
    });
    return res.json(result);
  } catch (error) {
    console.error("SUPPORT CHAT ERROR:", error.name || "ChatError");
    return res.status(500).json({
      ok: false,
      message: messageInHindi
        ? "हमारा असिस्टेंट अभी उपलब्ध नहीं है। कृपया +91 84474 59316 या shubhprinters88@gmail.com पर संपर्क करें।"
        : "Our support assistant is temporarily unavailable. Please reach us at +91 84474 59316 or shubhprinters88@gmail.com."
    });
  }
});

app.post("/api/orders", sensitiveRouteRateLimit, requirePolicyConsent, async (req, res) => {
  try {
    const parsed = orderSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, message: "Order data is invalid", issues: parsed.error.issues.map((issue) => issue.path.join(".")).slice(0, 10) });
    const body = parsed.data;
    const customer = body.customer && typeof body.customer === "object" ? body.customer : {};
    const items = Array.isArray(body.items) ? body.items : [];
    const name = String(customer.name || "").trim();
    const phone = String(customer.phone || "").trim();
    const address = String(customer.address || "").trim();
    const notes = String(body.notes || "").trim();
    const paymentMethod = String(body.paymentMethod || "COD");
    if (paymentMethod !== "COD") return res.status(409).json({ ok: false, message: "Online orders must use the verified Razorpay checkout." });
    const paymentStatus = "cod";
    const transactionId = "";
    const razorpayOrderId = "";
    const deliveryFee = 0;
    const total = Number(body.total);
    const submittedCouponCodes = [...new Set((Array.isArray(body.couponCodes) ? body.couponCodes : [body.couponCode || body.couponApplied?.code]).map(normalizeCoupon).filter(Boolean))].slice(0, 2);
    const invalidCoupon = submittedCouponCodes.find(code => !couponRegistry.has(code));
    const catalogPricing = calculateOrderPricing(items, submittedCouponCodes, calculateCouponDiscount);
    const subtotal = catalogPricing?.itemTotal ?? 0;
    const bulkDiscount = catalogPricing?.bulkDiscount ?? 0;
    const couponDiscount = catalogPricing?.couponDiscount ?? 0;
    // Configurator prices already include GST (₹0 separate tax line), matching product-pricing.js.
    const taxAmount = 0;
    const expectedTotal = catalogPricing ? catalogPricing.total + taxAmount : Number.NaN;
    const idempotencyKey = String(body.idempotencyKey || '').trim().slice(0, 100);
    const claimToken = String(body.claimToken || idempotencyKey).trim().slice(0, 100);
    const latitude = Number(customer.location && customer.location.latitude);
    const longitude = Number(customer.location && customer.location.longitude);

    const validItems = items.length <= 50 && items.every((item) => item && typeof item === "object" && String(item.name || "").trim().length <= 160 && Number.isFinite(Number(item.price)) && Number(item.price) >= 0 && Number.isInteger(Number(item.qty)) && Number(item.qty) >= 1 && Number(item.qty) <= 999);
    if (!name || name.length > 120 || !phone || phone.length > 30 || !address || address.length > 500 || !validItems || !catalogPricing || !Number.isFinite(total) || total < 0 || !Number.isFinite(bulkDiscount) || bulkDiscount > subtotal || Math.abs(total - expectedTotal) > 0.01 || invalidCoupon || submittedCouponCodes.length > 2 || !["COD", "UPI", "Netbanking", "PhonePe", "Razorpay", "GPay", "Paytm", "UPI QR Code"].includes(paymentMethod) || !Number.isFinite(deliveryFee) || deliveryFee < 0) {
      return res.status(400).json({ ok: false, message: "Order total or cart items are invalid. Please refresh your cart and try again." });
    }
    if (phone.replace(/\D/g, "").length < 10) {
      return res.status(400).json({ ok: false, message: "Enter a valid phone number" });
    }
    if (!(await ensureDatabase())) {
      return res.status(503).json({ ok: false, message: "We are reconnecting the order service. Please try again in a few seconds." });
    }
    const piiGuard = checkPiiReadiness();
    if (piiGuard) {
      return res.status(piiGuard.status).json(piiGuard.body);
    }
    if (idempotencyKey) {
      const existingOrder = await OrderModel.findOne({ idempotencyKey }).lean();
      if (existingOrder) return res.status(200).json({ ok: true, orderId: existingOrder._id, duplicate: true, message: "Order already recorded" });
    }
    if (submittedCouponCodes.length) {
      const priorCouponOrder = await OrderModel.findOne({ phoneLookupHash: { $in: phoneLookupHashes(phone) }, paymentStatus: { $in: ["paid", "cod"] }, $or: [{ 'couponApplied.codes': { $in: submittedCouponCodes } }, { 'couponApplied.code': { $in: submittedCouponCodes } }] }).select('_id').lean();
      const reservations = await CouponClaimModel.find({ code: { $in: submittedCouponCodes }, phoneDigits: { $in: couponPhoneCandidates(phone) }, reservationId: claimToken, state: 'reserved' }).select('code').lean();
      if (priorCouponOrder || reservations.length !== submittedCouponCodes.length) return res.status(409).json({ ok: false, message: 'This coupon is invalid or has already been used.' });
    }

    let order;
    try {
      order = await OrderModel.create({
        ...policyConsentRecord(),
      customerName: name,
      phone,
      address,
      customer: {
        name,
        phone,
        address,
      },
      items: catalogPricing.items.map((item) => ({
        name: String(item.name || "").trim().slice(0, 160),
        unitPrice: item.price,
        price: item.price * item.qty,
        quantity: item.qty,
        customization: item.customization && {
          hasDesign: Boolean(item.customization.hasDesign),
          addExtraAsset: Boolean(item.customization.addExtraAsset),
          fontStyle: String(item.customization.fontStyle || '').slice(0, 80),
          printText: String(item.customization.printText || '').slice(0, 2000),
          designFile: String(item.customization.designFile || '').slice(0, 2500),
          imageUrl: String(item.customization.imageUrl || item.customization.designFile || '').slice(0, 2500),
          imageLink: String(item.customization.imageLink || item.customization.designFile || '').slice(0, 2500),
          extraAsset: String(item.customization.extraAsset || '').slice(0, 2500),
          options: item.customization.options && typeof item.customization.options === 'object' ? item.customization.options : undefined
        }
      })),
      subtotal,
      bulkDiscount,
      total: expectedTotal,
      pricing: { itemTotal: subtotal, bulkDiscount, couponDiscount, taxAmount, deliveryCharge: deliveryFee, finalTotal: expectedTotal },
      couponApplied: submittedCouponCodes.length ? { code: submittedCouponCodes[0], codes: submittedCouponCodes, discountAmount: couponDiscount } : undefined,
      isPrepaid: false,
      uploadedDesignUrl: String(body.uploadedDesignUrl || '').trim().slice(0, 2000) || undefined,
      uploadedPhotoUrl: String(body.uploadedPhotoUrl || '').trim().slice(0, 2000) || undefined,
      notes,
      paymentMethod,
      paymentStatus,
      transactionId: undefined,
      razorpayOrderId: undefined,
      deliveryFee,
      idempotencyKey: idempotencyKey || undefined,
      couponReservationId: claimToken || undefined,
      orderType: "standard"
      });
      if (submittedCouponCodes.length) await CouponClaimModel.updateMany({ code: { $in: submittedCouponCodes }, reservationId: claimToken, state: 'reserved' }, { $set: { state: 'redeemed', orderId: order._id } });
    } catch (saveError) {
      console.error("ORDER SAVE ERROR:", saveError.stack || saveError);
      if (saveError.code === "PII_ENCRYPTION_KEY_MISSING" || saveError.code === "PII_ENCRYPTION_KEY_INVALID") {
        return res.status(503).json({
          ok: false,
          errorCode: saveError.code,
          message: saveError.message,
          missingEnv: saveError.code === "PII_ENCRYPTION_KEY_MISSING" ? ["PII_ENCRYPTION_KEY"] : []
        });
      }
      if (saveError.name === "ValidationError" || saveError.name === "CastError") {
        return res.status(400).json({ ok: false, message: "Order data is invalid" });
      }
      if (saveError.code === 11000 && idempotencyKey) {
        const duplicate = await OrderModel.findOne({ idempotencyKey }).lean();
        if (duplicate) return res.status(200).json({ ok: true, orderId: duplicate._id, duplicate: true, message: "Order already recorded" });
      }
      return res.status(500).json({ ok: false, message: "Order could not be saved", errorCode: saveError.code || saveError.name || "DATABASE_WRITE_ERROR" });
    }

    return res.status(201).json({ ok: true, orderId: order._id, message: "Order saved successfully" });
  } catch (error) {
    console.error("STANDARD ORDER ERROR:", error.stack || error);
    if (error.code === "PII_ENCRYPTION_KEY_MISSING" || error.code === "PII_ENCRYPTION_KEY_INVALID") {
      return res.status(503).json({
        ok: false,
        errorCode: error.code,
        message: error.message,
        missingEnv: error.code === "PII_ENCRYPTION_KEY_MISSING" ? ["PII_ENCRYPTION_KEY"] : []
      });
    }
    return res.status(500).json({ ok: false, message: "Order request failed", errorCode: error.code || error.name || "ORDER_REQUEST_ERROR" });
  }
});

/* =========================
   RAZORPAY PAYMENTS
========================= */

app.get("/api/payments/health", async (req, res) => {
  const credentials = getRazorpayCredentials();
  const deploymentCredentials = getTestRazorpayCredentials();
  const databaseReady = await ensureDatabase();
  const envStatus = validateEnv({ env: process.env });
  const rzpInfo = paymentConfig.inspectRazorpayConfig(process.env);
  const piiInfo = inspectPiiKeyConfig(process.env);
  const keyMode = credentials?.mode || "unconfigured";
  const missingEnv = [];
  if (!String(process.env.MONGODB_URI || process.env.MONGODB_CONNECTION_STRING_3 || process.env.MONGODB_CONNECTION_STRING || process.env.MONGO_URI || "").trim()) {
    missingEnv.push("MONGODB_URI");
  }
  if (piiInfo.required && !piiInfo.configured) {
    missingEnv.push("PII_ENCRYPTION_KEY");
  }
  for (const name of rzpInfo.missingEnv) {
    if (!missingEnv.includes(name)) missingEnv.push(name);
  }
  res.set("Cache-Control", "no-store");
  const checks = {
    database: databaseReady,
    razorpayKeys: Boolean(credentials),
    razorpayMode: rzpInfo.razorpayMode,
    keyPrefixMatch: rzpInfo.keyPrefixMatch,
    webhookSecret: rzpInfo.webhookSecretConfigured,
    customerDataEncryption: piiInfo.valid,
    fileStorage: envStatus.checks.blobReadWriteToken,
    adminPanel: envStatus.checks.adminApiToken,
    adminViewerPanel: envStatus.checks.adminViewerToken,
    piiKeyring: envStatus.checks.piiKeyring
  };
  const piiKeyStatus = {
    configured: piiInfo.configured,
    valid: piiInfo.valid,
    format: piiInfo.format,
    isHex64: piiInfo.isHex64,
    required: piiInfo.required,
    errorCode: piiInfo.errorCode,
    keyIdValid: piiInfo.keyIdValid,
    previousKeysErrorCount: piiInfo.previousKeysErrors.length
  };
  const problems = [...envStatus.errors, ...envStatus.warnings];
  if (!databaseReady && !problems.some(p => p.includes("MONGODB_URI"))) problems.unshift("MONGODB_URI is missing or the database is unreachable: orders cannot be saved.");
  if (!credentials && !problems.some(p => p.includes("RAZORPAY_KEY_ID"))) problems.push("Razorpay is off: set RAZORPAY_MODE=live (Production) or RAZORPAY_MODE=test (dev/staging) plus matching RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.");
  const checkoutReady = Boolean(deploymentCredentials && databaseReady && rzpInfo.keyPrefixMatch && !piiInfo.errorCode);
  return res.json({
    ok: Boolean(envStatus.ok && rzpInfo.keyPrefixMatch && databaseReady && rzpInfo.webhookSecretConfigured && !piiInfo.errorCode),
    environment: process.env.VERCEL_ENV || "development",
    keyMode,
    databaseReady,
    blobStorageReady: envStatus.checks.blobReadWriteToken,
    checkoutReady,
    razorpayMode: rzpInfo.razorpayMode,
    keyPrefixMatch: rzpInfo.keyPrefixMatch,
    webhookSecretConfigured: rzpInfo.webhookSecretConfigured,
    piiKeyConfigured: piiInfo.valid,
    piiKeyStatus,
    missingEnv,
    checks,
    problems
  });
});

async function prepareStandardRazorpayOrder(req) {
  const parsed = paymentOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    return { status: 400, body: { ok: false, message: "Checkout details are incomplete. Refresh the cart and try again.", issues: parsed.error.issues.map((issue) => issue.path.join(".")).slice(0, 10) } };
  }
  const body = parsed.data;
  const requestedAmount = body.amount;
  const token = String(body.idempotencyKey || "").trim().slice(0, 100);
  const claimToken = String(body.claimToken || token).trim().slice(0, 100);
  const paymentCouponCodes = [...new Set((Array.isArray(body.couponCodes) ? body.couponCodes : []).map(normalizeCoupon).filter(Boolean))].slice(0, 2);
  const invalidCoupon = paymentCouponCodes.find(code => !couponRegistry.has(code));
  if (!token) return { status: 400, body: { ok: false, message: "Refresh your checkout session and try again." } };
  if (invalidCoupon) return { status: 400, body: { ok: false, message: "That coupon is not valid. Refresh the cart and try again." } };
  const pricing = calculateOrderPricing(body.items, paymentCouponCodes, calculateCouponDiscount);
  if (!pricing || Math.round(pricing.total * 100) !== requestedAmount || requestedAmount < 100 || requestedAmount > 100000000) {
    return { status: 400, body: { ok: false, message: "The cart price changed or an item is unavailable. Refresh your cart and try again." } };
  }
  const phoneDigits = String(body.customer.phone || "").replace(/\D/g, "");
  if (phoneDigits.length < 10 || phoneDigits.length > 15) return { status: 400, body: { ok: false, message: "Enter a valid mobile number with 10 to 15 digits." } };
  if (!(await ensureDatabase())) {
    const hasMongoUri = Boolean(String(process.env.MONGODB_URI || "").trim());
    const missingEnv = [];
    if (!hasMongoUri) missingEnv.push("MONGODB_URI");
    const rzpIssues = paymentConfig.diagnoseRazorpayConfig();
    if (!paymentConfig.getRazorpayCredentials()) {
      for (const key of ["RAZORPAY_MODE", "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"]) {
        if (!String(process.env[key] || "").trim() && !(key === "RAZORPAY_KEY_ID" && String(process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "").trim())) {
          missingEnv.push(key);
        }
      }
    }
    return {
      status: 503,
      body: {
        ok: false,
        errorCode: hasMongoUri ? "MONGODB_CONNECTION_FAILED" : "MONGODB_NOT_CONFIGURED",
        message: hasMongoUri
          ? "Database connection failed. Check MONGODB_URI and Atlas network access in server environment settings."
          : "MONGODB_URI is not configured in server environment settings.",
        missingEnv,
        ...(rzpIssues.length ? { razorpayIssues: rzpIssues } : {})
      }
    };
  }

  const piiGuard = checkPiiReadiness();
  if (piiGuard) {
    return piiGuard;
  }

  if (paymentCouponCodes.length) {
    const priorOrder = await OrderModel.findOne({ phoneLookupHash: { $in: phoneLookupHashes(body.customer.phone) }, paymentStatus: { $in: ["paid", "cod"] }, idempotencyKey: { $ne: token }, $or: [{ "couponApplied.codes": { $in: paymentCouponCodes } }, { "couponApplied.code": { $in: paymentCouponCodes } }] }).select("_id").lean();
    const reservations = await CouponClaimModel.find({ code: { $in: paymentCouponCodes }, phoneDigits: { $in: couponPhoneCandidates(body.customer.phone) }, reservationId: claimToken, state: "reserved" }).select("code").lean();
    if (priorOrder || reservations.length !== paymentCouponCodes.length) return { status: 409, body: { ok: false, errorCode: "INVALID_COUPON", message: "Invalid or already-used coupon. Remove it and refresh your cart." } };
  }

  const credentials = getTestRazorpayCredentials();
  const razorpay = getRazorpay();
  if (!credentials || !razorpay) {
    const rzpInfo = paymentConfig.inspectRazorpayConfig(process.env);
    const hasMismatch = Boolean(rzpInfo.keyPrefix && (rzpInfo.razorpayMode === "live" || rzpInfo.razorpayMode === "test") && !rzpInfo.keyPrefixMatch);
    return {
      status: 503,
      body: {
        ok: false,
        errorCode: hasMismatch ? "RAZORPAY_MODE_MISMATCH" : "RAZORPAY_NOT_CONFIGURED",
        razorpayMode: rzpInfo.razorpayMode,
        keyPrefixMatch: rzpInfo.keyPrefixMatch,
        message: hasMismatch
          ? `Mode mismatch: RAZORPAY_MODE='${rzpInfo.razorpayMode}' cannot be paired with '${rzpInfo.keyPrefix}' keys.`
          : `Razorpay is not configured (${rzpInfo.issues.join("; ")}).`,
        issues: rzpInfo.issues,
        missingEnv: rzpInfo.missingEnv
      }
    };
  }

  const cartHash = computeCartHash({ items: pricing.items, total: pricing.total, phone: phoneDigits });
  const sameTokenOrder = await OrderModel.exists({ idempotencyKey: token });
  if (!sameTokenOrder) {
    // Accidental double checkout guard: same server-priced cart + phone inside a short window.
    const windowStart = new Date(Date.now() - DUPLICATE_CHECKOUT_WINDOW_MS);
    const recentlyPaid = await OrderModel.findOne({ cartHash, orderType: "standard", paymentStatus: "paid", paidAt: { $gte: windowStart } }).sort({ paidAt: -1 }).select("_id razorpayOrderId").lean();
    if (recentlyPaid) return { status: 409, body: { ok: false, code: "ALREADY_PAID", message: "This exact cart was already paid a moment ago. Open your receipt instead of paying again.", receipt: { orderRecordId: String(recentlyPaid._id), razorpayOrderId: recentlyPaid.razorpayOrderId } } };
    const openOrder = await OrderModel.findOne({ cartHash, orderType: "standard", paymentStatus: "pending", razorpayOrderId: { $exists: true, $ne: "" }, createdAt: { $gte: windowStart } }).sort({ createdAt: -1 }).lean();
    if (openOrder) return { status: 200, body: { ok: true, reused: true, orderRecordId: String(openOrder._id), orderId: openOrder.razorpayOrderId, amount: paymentConfig.toPaise(openOrder.total), currency: "INR", keyId: credentials.keyId }, razorpay };
  }

  let savedOrder = null;
  const existing = await OrderModel.findOne({ idempotencyKey: token });
  if (existing) {
    const sameItems = existing.items?.length === pricing.items.length && existing.items.every((item, index) => item.name === pricing.items[index].name && Number(item.unitPrice ?? item.price) === pricing.items[index].price && Number(item.quantity) === pricing.items[index].qty);
    if (existing.orderType !== "standard" || existing.paymentStatus === "paid" || Number(existing.total) !== pricing.total || existing.customer?.phone !== body.customer.phone || !sameItems) {
      return { status: 409, body: { ok: false, message: existing.paymentStatus === "paid" ? "This order is already paid. Check order tracking before trying again." : "This checkout session changed. Refresh your cart and try again." } };
    }
    if (existing.razorpayOrderId) return { status: 200, body: { ok: true, orderRecordId: String(existing._id), orderId: existing.razorpayOrderId, amount: paymentConfig.toPaise(existing.total), currency: "INR", keyId: credentials.keyId }, razorpay };
    savedOrder = existing;
  } else {
    const name = body.customer.name.trim();
    const phone = body.customer.phone.trim();
    const address = body.customer.address.trim();
    const couponCodes = pricing.couponCodes;
    savedOrder = await OrderModel.create({
      ...policyConsentRecord(),
      customerName: name,
      phone,
      address,
      customer: { name, phone, address },
      items: pricing.items.map(item => ({
        name: String(item.name).trim().slice(0, 160),
        unitPrice: item.price,
        price: item.price * item.qty,
        quantity: item.qty,
        customization: item.customization ? {
          hasDesign: Boolean(item.customization.hasDesign),
          addExtraAsset: Boolean(item.customization.addExtraAsset),
          fontStyle: String(item.customization.fontStyle || "").slice(0, 80),
          printText: String(item.customization.printText || "").slice(0, 2000),
          designFile: String(item.customization.designFile || "").slice(0, 2500),
          imageUrl: String(item.customization.imageUrl || "").slice(0, 2500),
          imageLink: String(item.customization.imageLink || "").slice(0, 2500),
          extraAsset: String(item.customization.extraAsset || "").slice(0, 2500),
          options: item.customization.options && typeof item.customization.options === "object" ? item.customization.options : undefined
        } : undefined
      })),
      subtotal: pricing.itemTotal,
      bulkDiscount: 0,
      total: pricing.total,
      pricing: { itemTotal: pricing.itemTotal, bulkDiscount: 0, couponDiscount: pricing.couponDiscount, deliveryCharge: 0, finalTotal: pricing.total },
      couponApplied: couponCodes.length ? { code: couponCodes[0], codes: couponCodes, discountAmount: pricing.couponDiscount } : undefined,
      appliedCoupons: couponCodes,
      isPrepaid: false,
      notes: String(body.notes || "").trim().slice(0, 1000),
      paymentMethod: "Razorpay",
      paymentProvider: "Razorpay",
      paymentStatus: "pending",
      deliveryFee: 0,
      idempotencyKey: token,
      cartHash,
      paymentState: "CREATED",
      couponReservationId: claimToken,
      orderType: "standard",
      status: "received"
    });
  }

  const razorpayOrder = await razorpay.orders.create({
    amount: requestedAmount,
    currency: "INR",
    payment_capture: 1,
    receipt: `sk${token}`.replace(/[^a-zA-Z0-9]/g, "").slice(0, 40),
    notes: { source: "SK Graphics checkout", internalOrderId: String(savedOrder._id), orderRecordId: String(savedOrder._id) }
  });
  const linked = await OrderModel.updateOne({ _id: savedOrder._id, paymentStatus: "pending", razorpayOrderId: { $in: [null, ""] } }, { $set: { razorpayOrderId: razorpayOrder.id, paymentState: "CREATED" } });
  if (linked.modifiedCount === 1) await PaymentAttemptModel.create({ order: savedOrder._id, razorpayOrderId: razorpayOrder.id, amountPaise: requestedAmount, status: "CREATED", source: "create_order" }).catch(error => console.error("ATTEMPT PLACEHOLDER ERROR:", error.name));
  const currentOrder = await OrderModel.findById(savedOrder._id).select("razorpayOrderId").lean();
  if (!currentOrder?.razorpayOrderId) return { status: 503, body: { ok: false, message: "Checkout is being prepared. Retry in a moment; no payment was taken." } };
  return { status: 201, body: { ok: true, orderRecordId: String(savedOrder._id), orderId: currentOrder.razorpayOrderId, amount: requestedAmount, currency: "INR", keyId: credentials.keyId }, razorpay };
}

function handleRazorpayOrderError(req, res, error) {
  if (error?.code === "PII_ENCRYPTION_KEY_MISSING" || error?.code === "PII_ENCRYPTION_KEY_INVALID") {
    return res.status(503).json({
      ok: false,
      errorCode: error.code,
      message: error.message,
      missingEnv: error.code === "PII_ENCRYPTION_KEY_MISSING" ? ["PII_ENCRYPTION_KEY"] : []
    });
  }
  if (error.code === 11000) {
    return (async () => {
      try {
        const token = String(req.body?.idempotencyKey || "").trim().slice(0, 100);
        const duplicate = token ? await OrderModel.findOne({ idempotencyKey: token }).lean() : null;
        if (duplicate?.orderType === "standard" && duplicate.razorpayOrderId && duplicate.paymentStatus === "pending") {
          const credentials = getRazorpayCredentials();
          return res.json({ ok: true, orderRecordId: String(duplicate._id), orderId: duplicate.razorpayOrderId, amount: paymentConfig.toPaise(duplicate.total), currency: "INR", keyId: credentials?.keyId });
        }
      } catch (_) {}
      const providerCode = error?.error?.code || error?.code || error?.name || "PAYMENT_ORDER_ERROR";
      return res.status(502).json({ ok: false, message: "Checkout could not be prepared. Please retry; no payment was taken.", errorCode: String(providerCode).slice(0, 80) });
    })();
  }
  const providerCode = error?.error?.code || error?.code || error?.name || "PAYMENT_ORDER_ERROR";
  const providerDescription = String(error?.error?.description || error?.response?.description || error?.message || "").slice(0, 240);
  console.error("RAZORPAY ORDER ERROR:", providerCode, providerDescription);
  const message = /authentication failed/i.test(providerDescription)
    ? "Razorpay rejected the server credentials. Check RAZORPAY_MODE, RAZORPAY_KEY_ID, and RAZORPAY_KEY_SECRET in server settings."
    : (providerDescription || "Checkout could not be prepared. Please retry; no payment was taken.");
  return res.status(502).json({ ok: false, errorCode: String(providerCode).slice(0, 80), reason: providerDescription, message });
}

app.post(["/api/payments/order", "/api/create-order", "/api/razorpay/create-order", "/api/payment/create-order"], requirePolicyConsent, async (req, res) => {
  try {
    const result = await prepareStandardRazorpayOrder(req);
    if (result.body?.ok && result.body.orderId) {
      return res.status(result.status).json({
        ...result.body,
        order_id: result.body.orderId,
        key_id: result.body.keyId || "",
        currency: result.body.currency || "INR",
        upiIntentEnabled: true
      });
    }
    return res.status(result.status).json(result.body);
  } catch (error) {
    return handleRazorpayOrderError(req, res, error);
  }
});

app.post(["/api/payments/qr", "/api/razorpay/qr"], requirePolicyConsent, async (req, res) => {
  try {
    const prepared = await prepareStandardRazorpayOrder(req);
    if (!prepared.body?.ok || !prepared.razorpay) {
      return res.status(prepared.status).json(prepared.body);
    }
    const order = prepared.body;
    // Always read the authoritative server-calculated order total from MongoDB (never trust client totals).
    const dbOrder = await OrderModel.findById(order.orderRecordId).select("_id total razorpayOrderId paymentStatus").lean();
    if (!dbOrder || dbOrder.paymentStatus === "paid") {
      return res.status(dbOrder ? 409 : 404).json({
        ok: false,
        errorCode: dbOrder ? "ALREADY_PAID" : "ORDER_NOT_FOUND",
        message: dbOrder ? "This order is already paid." : "Order record not found."
      });
    }
    const exactAmountInPaise = paymentConfig.toPaise(dbOrder.total);
    if (!Number.isInteger(exactAmountInPaise) || exactAmountInPaise < 100 || exactAmountInPaise > 100000000) {
      return res.status(400).json({ ok: false, errorCode: "INVALID_ORDER_AMOUNT", message: "Order amount is invalid for UPI QR generation." });
    }
    const shortId = String(dbOrder._id).slice(-6).toUpperCase();
    const receipt = String(dbOrder.razorpayOrderId || `SK-${shortId}`);
    const closeBy = Math.floor(Date.now() / 1000) + 15 * 60;
    try {
      const qr = await prepared.razorpay.qrCode.create({
        type: "upi_qr",
        name: "SK Graphics",
        usage: "single_use",
        fixed_amount: true,
        payment_amount: exactAmountInPaise,
        description: `Order SK-${shortId}`,
        close_by: closeBy,
        notes: {
          source: "SK Graphics UPI QR",
          receipt,
          internalOrderId: String(dbOrder._id),
          orderRecordId: String(dbOrder._id),
          razorpayOrderId: String(dbOrder.razorpayOrderId || order.orderId)
        }
      });
      const qrImageUrl = String(qr?.image_url || "");
      if (!/^https:\/\//i.test(qrImageUrl)) {
        return res.status(502).json({
          ok: false,
          errorCode: "QR_IMAGE_URL_MISSING",
          message: "Razorpay did not return a valid QR image_url for this order.",
          reason: "Missing https image_url in Razorpay QR Code API response."
        });
      }
      return res.status(201).json({
        ...order,
        order_id: String(dbOrder.razorpayOrderId || order.orderId),
        amount: exactAmountInPaise,
        currency: "INR",
        mode: "razorpay_qr",
        qrId: String(qr.id || ""),
        qrImageUrl,
        expiresAt: closeBy * 1000
      });
    } catch (qrError) {
      const qrCode = String(qrError?.error?.code || qrError?.code || qrError?.name || "RAZORPAY_QR_ERROR").slice(0, 80);
      const qrDesc = String(qrError?.error?.description || qrError?.message || "Razorpay QR Code API request failed.").slice(0, 240);
      const httpStatus = Number(qrError?.statusCode) >= 400 && Number(qrError?.statusCode) < 600 ? Number(qrError.statusCode) : 502;
      console.error("RAZORPAY QR ERROR:", qrCode, qrDesc);
      return res.status(httpStatus).json({
        ok: false,
        errorCode: qrCode,
        reason: qrDesc,
        message: qrDesc
      });
    }
  } catch (error) {
    return handleRazorpayOrderError(req, res, error);
  }
});

app.post("/api/payments/qr/check", sensitiveRouteRateLimit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const orderRecordId = String(req.body?.orderRecordId || "").trim();
    const razorpayOrderId = String(req.body?.razorpayOrderId || "").trim();
    const qrId = String(req.body?.qrId || "").trim();
    if (!mongoose.isValidObjectId(orderRecordId) || !/^order_[A-Za-z0-9]{6,40}$/.test(razorpayOrderId)) {
      return res.status(400).json({ ok: false, message: "Invalid payment reference." });
    }
    if (!(await ensureDatabase())) return res.status(503).json({ ok: false, message: "Order status is temporarily unavailable." });
    const order = await OrderModel.findOne({ _id: orderRecordId, razorpayOrderId }).select("_id total paymentStatus paymentState transactionId paidAt").lean();
    if (!order) return res.status(404).json({ ok: false, message: "Order not found." });
    const shortId = String(order._id).slice(-6).toUpperCase();
    if (order.paymentStatus === "paid") {
      return res.json({ ok: true, paid: true, state: order.paymentState || "PAID", orderId: shortId, trackingId: `SK-${shortId}`, paymentId: order.transactionId || "" });
    }
    const razorpay = getRazorpay();
    if (razorpay && /^qr_[A-Za-z0-9]{6,40}$/.test(qrId)) {
      try {
        const fetched = await razorpay.qrCode.fetchAllPayments(qrId, { count: 10 });
        const payments = Array.isArray(fetched?.items) ? fetched.items : [];
        let captured = payments.find(p => p && p.status === "captured");
        if (!captured) {
          const expectedPaise = paymentConfig.toPaise(order.total);
          const authorized = payments.find(p => p && p.status === "authorized" && p.currency === "INR" && Number(p.amount) === expectedPaise);
          if (authorized) {
            try { captured = await razorpay.payments.capture(authorized.id, expectedPaise, "INR"); }
            catch (capErr) {
              if (/already been captured/i.test(String(capErr?.error?.description || capErr?.message || ""))) {
                captured = await razorpay.payments.fetch(authorized.id).catch(() => null);
              }
            }
          }
        }
        if (captured && captured.status === "captured") {
          const merged = { ...captured, notes: { ...(captured.notes || {}), internalOrderId: orderRecordId, orderRecordId, razorpayOrderId } };
          const recorded = await paymentService.recordCapturedPayment(merged, { source: "qr_poll" });
          if (recorded.outcome === "paid" || recorded.outcome === "already_applied") {
            return res.json({ ok: true, paid: true, state: "PAID", orderId: shortId, trackingId: `SK-${shortId}`, paymentId: String(captured.id || "") });
          }
          if (recorded.outcome === "amount_mismatch") {
            return res.status(409).json({ ok: false, paid: false, state: "PAYMENT_REVIEW", message: "Payment amount mismatch. Contact support with your payment ID." });
          }
        }
      } catch (pollErr) {
        console.warn("RAZORPAY QR POLL WARNING:", pollErr?.error?.code || pollErr?.name || "QR_POLL_ERROR");
      }
    }
    return res.json({ ok: true, paid: false, state: order.paymentState || "PENDING" });
  } catch (error) {
    console.error("QR CHECK ERROR:", error?.name || "QRCheckError");
    return res.status(503).json({ ok: false, message: "Could not check payment status right now." });
  }
});

app.post(["/api/payments/verify", "/api/verify-payment", "/api/razorpay/verify-payment", "/api/payment/verify"], async (req, res) => {
  try {
    const parsed = standardPaymentVerificationSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, message: "Incomplete payment response. Please retry payment verification." });
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderRecordId } = parsed.data;
    const credentials = getRazorpayCredentials();
    if (!credentials?.keySecret) return res.status(503).json({ ok: false, message: "Payment verification is not configured for this deployment environment." });
    // 1) HMAC-SHA256(order_id|payment_id) with the KEY SECRET (server only)
    if (!verifyCheckoutSignature({ orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature, secret: credentials.keySecret })) return res.status(400).json({ ok: false, message: "Payment signature could not be verified." });
    if (!(await ensureDatabase())) return res.status(503).json({ ok: false, message: "Payment received; order confirmation is connecting. Retry verification before paying again." });

    const order = await OrderModel.findOne({ _id: orderRecordId, razorpayOrderId: razorpay_order_id, orderType: "standard" }).select("_id total paymentStatus transactionId paymentMethod").lean();
    if (!order) return res.status(404).json({ ok: false, message: "Checkout order not found. Contact support with your Razorpay payment ID." });
    const success = (paymentId, amount, method) => res.json({ ok: true, confirmed: true, paymentId, method: method || null, orderRecordId: String(order._id), orderId: String(order._id).slice(-6).toUpperCase(), trackingId: `SK-${String(order._id).slice(-6).toUpperCase()}`, amount, currency: "INR" });
    if (order.paymentStatus === "paid" && order.transactionId === razorpay_payment_id) return success(order.transactionId, paymentConfig.toPaise(order.total), order.paymentMethod);

    // 2) Trust Razorpay's own record of the payment, not the browser.
    const razorpay = getRazorpay();
    if (!razorpay) return res.status(503).json({ ok: false, message: "Razorpay is not configured on the server." });
    const payment = await razorpay.payments.fetch(razorpay_payment_id);
    if (payment.order_id !== razorpay_order_id) return res.status(409).json({ ok: false, message: "This payment does not belong to this order. Contact support with your payment ID." });

    return respondForFetchedPayment(res, payment, order, paid => success(paid.id, paid.amount, paid.method), razorpay);
  } catch (error) {
    console.error("RAZORPAY VERIFY ERROR:", error?.error?.code || error?.name || "PaymentError");
    return res.status(502).json({ ok: false, message: "Payment confirmation is pending. Retry verification; do not pay again." });
  }
});

/* ---------- Policy pages (relative links only; no hardcoded domain) ---------- */
function renderPolicy(doc, other) {
  return (req, res) => res.render("policy", { doc, updated: POLICY_LAST_UPDATED, version: POLICY_VERSION, otherSlug: other.slug, otherTitle: other.title });
}
app.get("/privacy-policy", renderPolicy(privacyPolicy, termsPolicy));
app.get("/terms-and-conditions", renderPolicy(termsPolicy, privacyPolicy));
app.get("/track-order", (req, res) => { res.set("Cache-Control", "no-store"); res.render("track-order"); });

/* ---------- Secure tracking: BOTH Order ID and registered phone must match ---------- */
function trackingStage(order) {
  if (order.paymentStatus === "pending") return "CREATED";
  if (["delivered", "completed"].includes(order.status)) return "DELIVERED";
  if (order.status === "dispatched") return "DISPATCHED";
  if (["printing", "processing"].includes(order.status)) return "PRINTING";
  return "PAID";
}
app.post("/api/orders/track", supportOrderLookupRateLimit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const notFound = () => res.status(404).json({ ok: false, message: "No matching order found." });
  try {
    const orderId = normalizeOrderId(req.body?.orderId);
    const phoneDigits = String(req.body?.phone || "").replace(/\D/g, "");
    if (!orderId || phoneDigits.length < 10 || phoneDigits.length > 15) return res.status(400).json({ ok: false, message: "Enter both your Order ID and your 10-digit registered phone number." });
    if (!(await ensureDatabase())) return res.status(503).json({ ok: false, message: "Order tracking is temporarily unavailable. Please try again shortly." });
    const tenDigits = phoneDigits.slice(-10);
    const legacyPattern = new RegExp(tenDigits.split("").join("\\D*"));
    const candidates = await OrderModel.find({ $or: [{ phoneLookupHash: { $in: phoneLookupHashes(tenDigits) } }, { "customer.phone": { $regex: legacyPattern } }] }).sort({ createdAt: -1 }).limit(200);
    const order = candidates.find(candidate => String(candidate._id).slice(-6).toUpperCase() === orderId && String(candidate.customer?.phone || candidate.phone || "").replace(/\D/g, "").slice(-10) === tenDigits);
    if (!order) return notFound();
    return res.json({ ok: true, order: {
      displayId: `SK-${orderId}`,
      stage: trackingStage(order),
      cod: order.paymentStatus === "cod",
      createdAt: order.createdAt || null,
      total: Number(order.total) || 0,
      deliveryEstimate: getDeliveryEstimate(order),
      items: (order.items || []).slice(0, 10).map(item => ({ name: String(item.name || "Printed item").slice(0, 100), quantity: Math.max(1, Math.min(9999, Number(item.quantity) || 1)) }))
    } });
  } catch (error) {
    if (error?.code === "PII_ENCRYPTION_KEY_MISSING" || error?.code === "PII_ENCRYPTION_KEY_INVALID") {
      return res.status(503).json({
        ok: false,
        errorCode: error.code,
        message: "Order tracking requires a valid PII_ENCRYPTION_KEY in server settings."
      });
    }
    console.error("ORDER TRACK ERROR:", error.name || "TrackError");
    return res.status(503).json({ ok: false, message: "Order tracking is temporarily unavailable. Please try again shortly." });
  }
});

registerPaymentRoutes(app, { ensureDatabase, rateLimit: sensitiveRouteRateLimit });

/* =========================
   TEST API
========================= */

app.get("/api/test", (req, res) => {
  res.json({
    ok: true,
    message: "SK GRAPHICS backend is working"
  });
});

app.use((req, res) => {
  if (!req.path.startsWith("/api/") && req.method === "GET" && req.accepts("html")) {
    return res.status(404).type("html").send('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found | SK Graphics</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f6f8fb;color:#172033;padding:24px;text-align:center}.card{max-width:440px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:28px}a{display:inline-block;margin-top:16px;padding:10px 18px;border-radius:8px;background:#2b76a6;color:#fff;text-decoration:none;font-weight:700}</style></head><body><main class="card"><h1>Page not found</h1><p>The page you opened does not exist or has moved.</p><a href="/">Back to SK Graphics</a></main></body></html>');
  }
  return res.status(404).json({ ok: false, message: "Route not found" });
});

app.use((error, req, res, next) => {
  const err = error instanceof Error ? error : new Error(String(error));
  if (err.name === "MongooseError" || err.name === "MongoNetworkError" || /buffering timed out/i.test(err.message)) {
    console.warn("[AI Studio] Database offline — returning 503 response");
    if (res.headersSent) return next(err);
    return res.status(503).json({
      ok: false,
      message: "Service temporarily unavailable. Please try again shortly.",
      error: "Service temporarily unavailable (database offline)",
      errorCode: "DATABASE_UNAVAILABLE"
    });
  }
  console.error("UNHANDLED REQUEST ERROR:");
  console.error(err.stack);
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const tooLarge = status === 413 || err.type === "entity.too.large";
  const safeMessage = tooLarge
    ? "Request is too large. Large files upload directly from the file picker; try selecting the file again."
    : status < 500
      ? err.message
      : "An unexpected server error occurred. Please try again.";
  return res.status(status).json({
    ok: false,
    message: safeMessage,
    error: safeMessage,
    errorCode: tooLarge ? "REQUEST_TOO_LARGE" : err.code || err.name || "INTERNAL_REQUEST_ERROR"
  });
});

module.exports = app;
