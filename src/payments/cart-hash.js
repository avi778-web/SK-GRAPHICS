"use strict";
const crypto = require("crypto");

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value === undefined ? null : value);
}

/** Hash of the server-priced cart + buyer phone, used to spot an accidental second checkout of the same cart. */
function computeCartHash({ items, total, phone }) {
  const lines = (items || []).map(item => ({
    name: String(item.name || "").trim(),
    qty: Number(item.qty),
    price: Math.round(Number(item.price) * 100),
    options: item.customization?.options && typeof item.customization.options === "object" ? item.customization.options : null
  }));
  const phoneTail = String(phone || "").replace(/\D/g, "").slice(-10);
  return crypto.createHash("sha256").update(stable({ lines, total: Math.round(Number(total) * 100), phoneTail })).digest("hex");
}

module.exports = { computeCartHash };
