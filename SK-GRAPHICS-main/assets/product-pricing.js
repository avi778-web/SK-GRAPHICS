(function attachProductPricing(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ProductPricing = api;
})(typeof globalThis === "undefined" ? this : globalThis, function createProductPricing() {
  const FIRST_ORDER_DELIVERY_FEE = 0;
  const products = {
    "Brochures": { base: 455, qty: [25, 50, 100, 250, 500, 1000, 1500, 2000, 2500, 5000, 10000], maxQuantity: 100000 },
    "Posters & Banners": { base: 42, qty: [1], dimensions: { unit: "ft", referenceArea: 1 } },
    "Custom Mugs": { base: 399, qty: [1] },
    "Stickers & Labels": { base: 4.99, qty: [100, 500, 1000, 5000], unitLabel: "pieces" },
    "Custom T-Shirts": { base: 499, qty: [1, 5, 10, 25, 50, 100, 500] },
    "Roll-Up Banners": { base: 1799, qty: [1, 2, 5, 10], dimensions: { unit: "ft", referenceArea: 18 } },
    "Diaries & Notebooks": { base: 349, qty: [1, 5, 10, 25, 50, 100, 500] },
    "Presentation Folders": { base: 59, qty: [1, 10, 25, 50, 100, 250, 500, 1000] },
    "Canvas Printing": { base: 999, qty: [1, 2, 5, 10], dimensions: { unit: "in", referenceArea: 216 } },
    "Fancy Boxes & Packaging": { base: 49, qty: [1, 10, 25, 50, 100, 500, 1000, 5000] },
    "Custom Heat Shrink Sleeve Labels": { base: 9.99, qty: [1, 10, 100, 300, 500, 1000, 5000] },
    "Custom Stand-Up Zip Lock Pouches": { base: 9.99, qty: [1, 10, 100, 300, 500, 1000] },
    "Custom Branded Packaging Tape": { base: 48, qty: [1, 10, 24, 48, 96] },
    "Business Cards": { base: 349, qty: [1, 100] },
    "Color Pamphlets": { base: 9.49, qty: [100] },
    "Custom ID Card + Lanyard": { base: 95, qty: [10, 20, 50, 100, 500, 1000, 5000], maxQuantity: 5000 }
  };

  const brochureTierRates = [
    [25, 455, 430, 440], [50, 735, 660, 675], [100, 1350, 1180, 1195],
    [250, 3250, 2830, 2870], [500, 6225, 5055, 5175], [1000, 10500, 9685, 10150],
    [1500, 15750, 14525, 15225], [2000, 21000, 19365, 20300],
    [2500, 26250, 24206, 25375], [5000, 52500, 48412, 50750],
    [10000, 101500, 101500, 101500]
  ];
  const brochureSizeIndex = { A6: 1, A5: 2, DL: 3 };
  const brochurePaperFactor = { "90 GSM Uncoated": 1, "120 GSM Uncoated": 1.08, "170 GSM Glossy Paper": 1.18 };
  const brochureFoldFactor = { "Bi-fold": 1, "Tri-fold": 1.1, "Z-fold": 1.12 };

  function brochureTierPrice(size, quantity) {
    const index = brochureSizeIndex[size];
    if (quantity > 10000) return 101500 * quantity / 10000;
    const upperIndex = brochureTierRates.findIndex(([tier]) => tier >= quantity);
    if (upperIndex <= 0) return brochureTierRates[0][index];
    const [upperQty, upperPrice] = [brochureTierRates[upperIndex][0], brochureTierRates[upperIndex][index]];
    const [lowerQty, lowerPrice] = [brochureTierRates[upperIndex - 1][0], brochureTierRates[upperIndex - 1][index]];
    return lowerPrice + (upperPrice - lowerPrice) * (quantity - lowerQty) / (upperQty - lowerQty);
  }

  function calculateBrochure(values) {
    const quantity = Number(values.quantity);
    const size = String(values.size || "");
    const paper = String(values.paper || "");
    const fold = String(values.fold || "");
    if (!Number.isInteger(quantity) || quantity < 25 || quantity > 100000 || !brochureSizeIndex[size] || !brochurePaperFactor[paper] || !brochureFoldFactor[fold] || String(values.delivery || "Standard") !== "Standard") return null;
    const baseTierPrice = Math.round(brochureTierPrice(size, quantity));
    const variantTotal = Math.round(baseTierPrice * brochurePaperFactor[paper] * brochureFoldFactor[fold]);
    const margin = 99;
    const designFee = values.design === "designer" ? 199 : 0;
    const deliveryCharge = 0;
    const total = Math.ceil((variantTotal + margin + designFee) / 10) * 10 - 1;
    return { total, quantity, unitPrice: total / quantity, baseTierPrice, variantAdjustment: variantTotal - baseTierPrice, margin, charmAdjustment: total - (variantTotal + margin + designFee), designFee, deliveryCharge, bulkDiscount: 0 };
  }

  function getArea(values, dimensions) {
    if (!dimensions) return 1;
    const customSize = /custom/i.test(String(values.size || ""));
    let width = Number(values.customWidth);
    let height = Number(values.customHeight);
    if (!customSize) {
      const match = String(values.size || "").match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/i);
      if (match) { width = Number(match[1]); height = Number(match[2]); }
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width > 1000 || height > 1000) return customSize ? null : 1;
    return Math.max(1, width * height / dimensions.referenceArea);
  }

  function calculate(productName, values = {}) {
    const config = products[productName];
    if (!config) return null;
    if (productName === "Brochures") return calculateBrochure(values);
    const quantity = Number(values.quantity ?? config.qty[0] ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > (config.maxQuantity || 9999)) return null;
    if (productName === "Custom ID Card + Lanyard" && quantity < 10) return null;
    const areaMultiplier = getArea(values, config.dimensions);
    if (areaMultiplier === null) return null;
    const selectedText = Object.entries(values).filter(([key]) => !["quantity", "customWidth", "customHeight", "sizeBreakdown", "pricingKey"].includes(key)).map(([, value]) => String(value)).join(" ").toLowerCase();
    let unitPrice = config.base;
    if (productName === "Custom T-Shirts" && /multi.?color|full print/.test(selectedText)) unitPrice = 649;
    if (productName === "Diaries & Notebooks" && /diary/.test(selectedText)) unitPrice = 399;
    if (productName === "Custom Heat Shrink Sleeve Labels" && /jar/.test(selectedText)) unitPrice = 16.3;
    if (productName === "Custom Branded Packaging Tape" && /3\s*inch|72\s*mm/.test(selectedText)) unitPrice = 42;
    if (productName === "Custom Branded Packaging Tape" && /2\s*inch|48\s*mm/.test(selectedText)) unitPrice = 48;
    const designFee = values.design === "designer" ? 199 : 0;
    const total = Math.round((unitPrice * quantity * areaMultiplier + designFee) * 100) / 100;
    return { total, quantity, areaMultiplier, unitPrice, bulkDiscount: 0, designFee };
  }

  return { products, calculate, FIRST_ORDER_DELIVERY_FEE };
});
