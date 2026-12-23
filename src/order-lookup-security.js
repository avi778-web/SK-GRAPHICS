function normalizeOrderId(value) {
  let normalized = String(value || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (normalized.startsWith("SK")) normalized = normalized.slice(2);
  if (normalized.length === 24 && /^[A-F0-9]{24}$/.test(normalized)) normalized = normalized.slice(-6);
  return normalized.length === 6 ? normalized : "";
}

function normalizePhone(value) {
  return String(value || "").replace(/\D/g, "").slice(-10);
}

function normalizeName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");
}

function matchesVerifiedOrder(order, { phone, name, orderId }) {
  const expectedPhone = normalizePhone(phone);
  const expectedName = normalizeName(name);
  const expectedOrderId = normalizeOrderId(orderId);
  const savedPhone = normalizePhone(order?.customer?.phone || order?.phone);
  const savedName = normalizeName(order?.customer?.name || order?.customerName);
  const savedOrderId = String(order?._id || "").slice(-6).toUpperCase();
  return expectedPhone.length === 10 && expectedName.length > 0 && expectedOrderId.length === 6
    && savedPhone === expectedPhone && savedName === expectedName && savedOrderId === expectedOrderId;
}

module.exports = { normalizeOrderId, matchesVerifiedOrder };
