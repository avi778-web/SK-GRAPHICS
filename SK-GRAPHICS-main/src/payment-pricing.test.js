const test = require("node:test");
const assert = require("node:assert/strict");
const printFinishPricing = require("../assets/print-finish-pricing");
const { calculateOrderPricing, getCanonicalPackagePrice } = require("./payment-pricing");

test("ID card finish prices use the configured quantity and finish surcharge", () => {
  assert.deepEqual(printFinishPricing.calculateIdCard(10, "standard"), {
    quantity: 10, unitPrice: 70, basePrice: 70, surchargePerSet: 0, total: 700, finish: "standard"
  });
  assert.equal(printFinishPricing.calculateIdCard(10, "uv-spot").total, 740);
  assert.equal(printFinishPricing.calculateIdCard(5001, "standard"), null);
  assert.equal(printFinishPricing.calculateIdCard(100, "custom"), null);
});

test("business card finish fees scale by printed quantity", () => {
  assert.equal(printFinishPricing.calculateBusinessCardPackage("100 single-sided cards", "uv-spot"), 1049);
  assert.equal(printFinishPricing.calculateBusinessCardPackage("200 double-sided cards", "gold-foil"), 2799);
  assert.equal(printFinishPricing.calculateBusinessCardPackage("50 single-sided cards", "custom"), null);
});

test("ID card pricing recalculates for arbitrary valid quantities", () => {
  for (const quantity of [10, 11, 15, 20]) {
    assert.equal(printFinishPricing.calculateIdCard(quantity, "gold-foil").total, quantity * 77);
  }
});

test("custom T-shirt base price is ₹399 and stays consistent with the catalog", () => {
  assert.equal(getCanonicalPackagePrice({ name: "Custom T-Shirts — 1 units", price: 399, qty: 1, customization: { options: { quantity: 1 } } }), 399);
  assert.equal(getCanonicalPackagePrice({ name: "Custom T-Shirts — 1 units", price: 299, qty: 1, customization: { options: { quantity: 1 } } }), 399);
});

test("server totals reject client prices that differ from the catalog", () => {
  const item = { name: "Brochures — 100 units", price: 400, qty: 1, customization: { options: { quantity: 100 } } };
  assert.equal(getCanonicalPackagePrice(item), 400);
  assert.equal(calculateOrderPricing([item]).total, 400);
  assert.equal(calculateOrderPricing([{ ...item, price: 1 }]), null);
});

test("configured sizes use the same server-authoritative area pricing", () => {
  const item = { name: "Posters & Banners — 1 units", price: 105, qty: 1, customization: { options: { quantity: 1, size: "3x6 ft" } } };
  assert.equal(getCanonicalPackagePrice(item), 105);
  assert.equal(calculateOrderPricing([item]).total, 105);
  assert.equal(getCanonicalPackagePrice({ ...item, name: "Posters & Banners — Custom size", price: 1, customization: { options: { quantity: 1, size: "Custom size", customWidth: 1001, customHeight: 2 } } }), null);
});

test("server pricing applies only validated, bounded coupon reductions", () => {
  const item = { name: "Brochures — 100 units", price: 400, qty: 1, customization: { options: { quantity: 100 } } };
  const result = calculateOrderPricing([item], ["SAVE"], code => code === "SAVE" ? 50 : 0);
  assert.equal(result.itemTotal, 400);
  assert.equal(result.couponDiscount, 50);
  assert.equal(result.total, 350);
});
