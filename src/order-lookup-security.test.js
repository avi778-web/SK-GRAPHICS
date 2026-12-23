const test = require("node:test");
const assert = require("node:assert/strict");
const { matchesVerifiedOrder, normalizeOrderId } = require("./order-lookup-security");

const order = {
  _id: "507f1f77bcf86cd799abc123",
  customerName: "Asha Sharma",
  phone: "+91 98765 43210",
  customer: { name: "Asha Sharma", phone: "+91 98765 43210" }
};

test("order lookup accepts matching checkout name, phone, and verified ID", () => {
  assert.equal(matchesVerifiedOrder(order, { name: "  asha   sharma ", phone: "9876543210", orderId: "SK-ABC123" }), true);
  assert.equal(matchesVerifiedOrder(order, { name: "Asha Sharma", phone: "9876543210", orderId: "507f1f77bcf86cd799abc123" }), true);
});

test("order lookup rejects a mismatched or missing identity factor", () => {
  assert.equal(matchesVerifiedOrder(order, { name: "Asha Sharma", phone: "9876543210", orderId: "SK-ABC124" }), false);
  assert.equal(matchesVerifiedOrder(order, { name: "Someone Else", phone: "9876543210", orderId: "SK-ABC123" }), false);
  assert.equal(matchesVerifiedOrder(order, { name: "Asha Sharma", phone: "9876543211", orderId: "SK-ABC123" }), false);
  assert.equal(matchesVerifiedOrder(order, { name: "Asha Sharma", phone: "9876543210", orderId: "" }), false);
  assert.equal(normalizeOrderId("not-an-order"), "");
});
