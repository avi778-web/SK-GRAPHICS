const productPricing = require("../assets/product-pricing");
const printFinishPricing = require("../assets/print-finish-pricing");

function getProductBaseName(name) {
  return String(name || "").split(" — ")[0].trim();
}

function inferBusinessCardFinish(item, options) {
  const explicitFinish = String(options.finishKind || "").trim();
  if (explicitFinish) return explicitFinish;
  const itemName = String(item.name || "").toLowerCase();
  if (itemName.includes("holographic foil")) return "holographic-foil";
  if (itemName.includes("gold foil")) return "gold-foil";
  if (itemName.includes("silver foil")) return "silver-foil";
  if (itemName.includes("glossy foil")) return "glossy-foil";
  if (itemName.includes("uv spot")) return "uv-spot";
  return "standard";
}

function getCanonicalPackagePrice(item) {
  const productName = getProductBaseName(item?.name);
  const options = item?.customization?.options && typeof item.customization.options === "object"
    ? item.customization.options
    : {};
  const maximumQuantity = productName === "Brochures" ? 100000 : 9999;
  if (options.quantity !== undefined && (!Number.isInteger(Number(options.quantity)) || Number(options.quantity) < 1 || Number(options.quantity) > maximumQuantity)) return null;

  if (productName === "Business Cards") {
    const bundle = options.businessCardBundle || item.name.split(" — ").slice(1).join(" — ");
    return printFinishPricing.calculateBusinessCardPackage(bundle, inferBusinessCardFinish(item, options));
  }

  if (productName === "Color Pamphlets" || productName === "Flyers & Leaflets") {
    const bundle = String(options.bundle || item.name).toLowerCase();
    return /100\s+pamphlets/.test(bundle) ? 600 : null;
  }

  if (!productPricing.products[productName]) return null;
  const result = productPricing.calculate(productName, options);
  return result?.total ?? null;
}

function calculateOrderPricing(items, couponCodes = [], couponDiscountForCode = () => 0) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) return null;
  const canonicalItems = [];
  let itemTotal = 0;

  for (const item of items) {
    const packagePrice = getCanonicalPackagePrice(item);
    const quantity = Number(item?.qty);
    const clientPrice = Number(item?.price);
    if (!Number.isFinite(packagePrice) || packagePrice < 1 || !Number.isInteger(quantity) || quantity < 1 || quantity > 999 || !Number.isFinite(clientPrice) || Math.round(clientPrice) !== packagePrice) return null;
    const lineTotal = packagePrice * quantity;
    itemTotal += lineTotal;
    canonicalItems.push({ ...item, price: packagePrice, qty: quantity, lineTotal });
  }

  const uniqueCoupons = [...new Set(couponCodes.map(code => String(code || "").trim().toUpperCase()).filter(Boolean))].slice(0, 2);
  let remaining = itemTotal;
  let couponDiscount = 0;
  for (const code of uniqueCoupons) {
    const discount = Math.min(remaining, Math.max(0, Number(couponDiscountForCode(code, remaining)) || 0));
    couponDiscount += discount;
    remaining -= discount;
  }

  return {
    items: canonicalItems,
    itemTotal,
    bulkDiscount: 0,
    couponDiscount,
    total: remaining,
    couponCodes: uniqueCoupons
  };
}

module.exports = { getCanonicalPackagePrice, calculateOrderPricing };
