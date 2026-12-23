// Test-only stand-in for the Razorpay SDK: state lives in a JSON file so the test can script "what Razorpay says".
const Module = require("module"); const fs = require("fs"); const F = process.env.RZP_STATE_FILE || "/tmp/rzp-state.json";
const load = () => { try { return JSON.parse(fs.readFileSync(F, "utf8")); } catch (_) { return { orders: {}, payments: {}, refunds: [] }; } };
const save = (s) => fs.writeFileSync(F, JSON.stringify(s));
class Razorpay {
  constructor() {
    this.orders = { create: async (p) => { const s = load(); const id = "order_MOCKORDER" + String(Object.keys(s.orders).length + 1).padStart(4, "0"); s.orders[id] = { id, ...p, status: "created" }; save(s); return s.orders[id]; } };
    this.payments = {
      fetch: async (id) => { const p = load().payments[id]; if (!p) { const e = new Error("not found"); e.statusCode = 400; e.error = { description: "The id provided does not exist" }; throw e; } return p; },
      refund: async (id, params) => { const s = load(); const r = { id: "rfnd_MOCK" + (s.refunds.length + 1), payment_id: id, amount: params.amount, currency: "INR", status: "processed", notes: params.notes || {} }; s.refunds.push(r); save(s); return r; },
      fetchMultipleRefund: async (id) => ({ items: load().refunds.filter(r => r.payment_id === id) })
    };
  }
}
const original = Module._load;
Module._load = function (request, parent, isMain) { return request === "razorpay" ? Razorpay : original.apply(this, arguments); };
