const test = require("node:test");
const assert = require("node:assert/strict");
const OrderModel = require("./models/order.model");

function makeOrder(unitPrice = 399) {
  return new OrderModel({
    customerName: "QA Order",
    phone: "+91 98765 43210",
    address: "1 Test Road, New Delhi 110001",
    customer: {
      name: "QA Order",
      phone: "+91 98765 43210",
      address: "1 Test Road, New Delhi 110001",
      email: "  QA@example.com  "
    },
    items: [{
      name: "Custom T-Shirts — 1 unit",
      unitPrice,
      price: 399,
      quantity: 1,
      customization: { options: { quantity: 1, fabric: "180 GSM Combed Cotton" } }
    }],
    subtotal: 399,
    total: 471,
    pricing: {
      itemTotal: 399,
      bulkDiscount: 0,
      couponDiscount: 0,
      taxAmount: 72,
      deliveryCharge: 0,
      finalTotal: 471
    },
    paymentMethod: "COD",
    paymentStatus: "cod",
    status: "received"
  });
}

test("order schema persists customer email, item unit price, and tax breakdown", async () => {
  const order = makeOrder();
  await order.validate();
  assert.equal(order.customer.email, "qa@example.com");
  assert.equal(order.items[0].unitPrice, 399);
  assert.equal(order.items[0].price, 399);
  assert.equal(order.pricing.taxAmount, 72);
  assert.equal(order.pricing.finalTotal, order.total);
});

test("order schema rejects items that omit the required unit price", async () => {
  const order = makeOrder();
  order.items[0].unitPrice = undefined;
  await assert.rejects(order.validate(), error => {
    assert.equal(error.name, "ValidationError");
    assert.ok(error.errors["items.0.unitPrice"]);
    return true;
  });
});
