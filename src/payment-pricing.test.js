const test = require("node:test");
const assert = require("node:assert/strict");
const printFinishPricing = require("../assets/print-finish-pricing");
const productPricing = require("../assets/product-pricing");
const { calculateOrderPricing, getCanonicalPackagePrice } = require("./payment-pricing");

test("first-order delivery reference fee is centralized without changing free delivery totals", () => {
  assert.equal(productPricing.FIRST_ORDER_DELIVERY_FEE, 0);
  const result = productPricing.calculate("Brochures", { quantity: 25, size: "A6", paper: "90 GSM Uncoated", fold: "Bi-fold", delivery: "Standard" });
  assert.equal(result.deliveryCharge, 0);
  assert.equal(result.total, result.baseTierPrice + result.margin + result.charmAdjustment);
});

test("ID card finish prices use the configured quantity and finish surcharge", () => {
  assert.deepEqual(printFinishPricing.calculateIdCard(10, "standard"), {
    quantity: 10, unitPrice: 95, basePrice: 95, surchargePerSet: 0, total: 950, finish: "standard"
  });
  assert.equal(printFinishPricing.calculateIdCard(10, "uv-spot").total, 990);
  assert.equal(printFinishPricing.calculateIdCard(5001, "standard"), null);
  assert.equal(printFinishPricing.calculateIdCard(100, "custom"), null);
});

test("business card finish fees scale by printed quantity", () => {
  assert.equal(printFinishPricing.calculateBusinessCardPackage("PVC Single Card", "standard"), 349);
  assert.equal(printFinishPricing.calculateBusinessCardPackage("Normal Card (100 pcs)", "uv-spot"), 1299);
  assert.equal(printFinishPricing.calculateBusinessCardPackage("PVC Single Card", "custom"), null);
});

test("ID card pricing recalculates for arbitrary valid quantities", () => {
  for (const quantity of [10, 11, 15, 20]) {
    assert.equal(printFinishPricing.calculateIdCard(quantity, "gold-foil").total, quantity * 102);
  }
});

test("custom T-shirt base price is ₹499 and stays consistent with the catalog", () => {
  assert.equal(getCanonicalPackagePrice({ name: "Custom T-Shirts — 1 units", price: 499, qty: 1, customization: { options: { quantity: 1 } } }), 499);
  assert.equal(getCanonicalPackagePrice({ name: "Custom T-Shirts — 1 units", price: 299, qty: 1, customization: { options: { quantity: 1 } } }), 499);
});

test("brochure tier pricing includes the margin and server rejects client price changes", () => {
  const options = { quantity: 25, size: "A6", paper: "90 GSM Uncoated", fold: "Bi-fold", delivery: "Standard" };
  const item = { name: "Brochures — 25 brochures · A6 · 90 GSM Uncoated · Bi-fold", price: 559, qty: 1, customization: { options } };
  assert.equal(getCanonicalPackagePrice(item), 559);
  assert.equal(calculateOrderPricing([item]).total, 559);
  assert.equal(calculateOrderPricing([{ ...item, price: 1 }]), null);
});

test("brochure variants preserve the margin and optional design add-on", () => {
  const result = productPricing.calculate("Brochures", { quantity: 25, size: "A6", paper: "120 GSM Uncoated", fold: "Tri-fold", delivery: "Standard", design: "designer" });
  assert.equal(result.baseTierPrice, 455);
  assert.equal(result.designFee, 199);
  assert.equal(result.margin, 99);
  assert.equal(result.deliveryCharge, 0);
  assert.equal(result.total, 839);
});

test("brochure custom quantities interpolate and unavailable choices fail closed", () => {
  const base = { size: "A6", paper: "90 GSM Uncoated", fold: "Bi-fold", delivery: "Standard" };
  assert.equal(getCanonicalPackagePrice({ name: "Brochures", price: 1149, qty: 1, customization: { options: { ...base, quantity: 75 } } }), 1149);
  assert.equal(getCanonicalPackagePrice({ name: "Brochures", price: 1, qty: 1, customization: { options: { ...base, quantity: 25, paper: "148gsm Glossy Paper" } } }), null);
  assert.equal(getCanonicalPackagePrice({ name: "Brochures", price: 1, qty: 1, customization: { options: { ...base, quantity: 25, delivery: "Same Day Delivery - Mumbai" } } }), null);
  assert.equal(getCanonicalPackagePrice({ name: "Brochures", price: 101599, qty: 1, customization: { options: { ...base, quantity: 10000 } } }), 101599);
  assert.equal(getCanonicalPackagePrice({ name: "Brochures", price: 1, qty: 1, customization: { options: { ...base, quantity: 24 } } }), null);
  assert.equal(getCanonicalPackagePrice({ name: "Brochures", price: 1, qty: 1, customization: { options: { ...base, quantity: 100001 } } }), null);
});

test("configured sizes use the same server-authoritative area pricing", () => {
  const item = { name: "Posters & Banners — 1 units", price: 756, qty: 1, customization: { options: { quantity: 1, size: "3x6 ft" } } };
  assert.equal(getCanonicalPackagePrice(item), 756);
  assert.equal(calculateOrderPricing([item]).total, 756);
  assert.equal(getCanonicalPackagePrice({ ...item, name: "Posters & Banners — Custom size", price: 1, customization: { options: { quantity: 1, size: "Custom size", customWidth: 1001, customHeight: 2 } } }), null);
});

test("published SKU rates and decimal per-piece totals stay consistent", () => {
  assert.equal(productPricing.calculate("Custom Mugs", { quantity: 1 }).total, 399);
  assert.equal(productPricing.calculate("Stickers & Labels", { quantity: 100 }).total, 499);
  assert.equal(productPricing.calculate("Custom T-Shirts", { quantity: 1, style: "Small / Logo Print" }).total, 499);
  assert.equal(productPricing.calculate("Custom T-Shirts", { quantity: 1, style: "Multi-Color Full Print" }).total, 649);
  assert.equal(productPricing.calculate("Diaries & Notebooks", { quantity: 1, format: "Diary" }).total, 399);
  assert.equal(productPricing.calculate("Presentation Folders", { quantity: 3 }).total, 177);
  assert.equal(productPricing.calculate("Fancy Boxes & Packaging", { quantity: 2 }).total, 98);
  assert.equal(productPricing.calculate("Custom Heat Shrink Sleeve Labels", { quantity: 2, container: "Jar" }).total, 32.6);
  assert.equal(productPricing.calculate("Custom Stand-Up Zip Lock Pouches", { quantity: 3 }).total, 29.97);
  assert.equal(productPricing.calculate("Custom Branded Packaging Tape", { quantity: 1, width: "3 inch (72mm)" }).total, 42);
});

test("server pricing applies only validated, bounded coupon reductions", () => {
  const item = { name: "Brochures — 25 brochures", price: 559, qty: 1, customization: { options: { quantity: 25, size: "A6", paper: "90 GSM Uncoated", fold: "Bi-fold", delivery: "Standard" } } };
  const result = calculateOrderPricing([item], ["SAVE"], code => code === "SAVE" ? 50 : 0);
  assert.equal(result.itemTotal, 559);
  assert.equal(result.couponDiscount, 50);
  assert.equal(result.total, 509);
});
