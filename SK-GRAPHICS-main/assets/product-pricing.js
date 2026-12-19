(function attachProductPricing(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ProductPricing = api;
})(typeof globalThis === "undefined" ? this : globalThis, function createProductPricing() {
  const FIRST_ORDER_DELIVERY_FEE = 50;
  const products = {
    "Brochures": { base: 455, qty: [25, 50, 100, 250, 500, 1000, 1500, 2000, 2500, 5000, 10000], maxQuantity: 100000 },
    "Posters & Banners": { base: 35, qty: [1, 2, 5, 10, 50], dimensions: { unit: "ft", referenceArea: 6 } },
    "Custom Mugs": { base: 199, qty: [1, 10, 50, 100, 500] },
    "Stickers & Labels": { base: 1.49, qty: [100, 500, 1000, 5000], dimensions: { unit: "in", referenceArea: 4 } },
    "Custom T-Shirts": { base: 399, qty: [1, 5, 10, 25, 50, 100, 500] },
    "Roll-Up Banners": { base: 1299, qty: [1, 2, 5, 10], dimensions: { unit: "ft", referenceArea: 12 } },
    "Diaries & Notebooks": { base: 299, qty: [25, 50, 100, 500] },
    "Presentation Folders": { base: 349, qty: [100, 250, 500, 1000] },
    "Canvas Printing": { base: 799, qty: [1, 2, 5, 10], dimensions: { unit: "in", referenceArea: 216 } },
    "Fancy Boxes & Packaging": { base: 499, qty: [100, 500, 1000, 5000] },
    "Custom Heat Shrink Sleeve Labels": { base: 2.5, qty: [300, 500, 1000, 5000], tierPrices: { 300: 2.5, 500: 1.8, 1000: 1.2, 5000: 0.75 }, setupFee: 50 },
    "Custom Stand-Up Zip Lock Pouches": { base: 8.5, qty: [300, 500, 1000], tierPrices: { 300: 8.5, 500: 6.8, 1000: 5.2 } },
    "Custom Branded Packaging Tape": { base: 180, qty: [24, 48, 96], tierPrices: { 24: 180, 48: 150, 96: 115 } }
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
    const delivery = String(values.delivery || "");
    if (!Number.isInteger(quantity) || quantity < 25 || quantity > 100000 || !brochureSizeIndex[size] || !brochurePaperFactor[paper] || !brochureFoldFactor[fold] || delivery !== "Standard") return null;
    const baseTierPrice = Math.round(brochureTierPrice(size, quantity));
    const variantTotal = Math.round(baseTierPrice * brochurePaperFactor[paper] * brochureFoldFactor[fold]);
    const margin = 100;
    const designFee = values.design === "designer" ? 199 : 0;
    const deliveryCharge = 0;
    const total = variantTotal + margin + designFee + deliveryCharge;
    return { total, quantity, unitPrice: total / quantity, baseTierPrice, variantAdjustment: variantTotal - baseTierPrice, margin, designFee, deliveryCharge, bulkDiscount: 0 };
  }

  function getArea(productName, values, dimensions) {
    if (!dimensions) return 1;
    const customSize = /custom/i.test(String(values.size || ""));
    let width = Number(values.customWidth);
    let height = Number(values.customHeight);
    if (!customSize) {
      const match = String(values.size || "").match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/i);
      if (match) {
        width = Number(match[1]);
        height = Number(match[2]);
      }
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width > 1000 || height > 1000) {
      return customSize ? null : 1;
    }
    return Math.max(1, (width * height) / dimensions.referenceArea);
  }

  function calculate(productName, values = {}) {
    const config = products[productName];
    if (!config) return null;
    if (productName === "Brochures") return calculateBrochure(values);
    const quantity = Math.max(1, Math.min(9999, Math.floor(Number(values.quantity) || config.qty[0] || 1)));
    const areaMultiplier = getArea(productName, values, config.dimensions);
    if (areaMultiplier === null) return null;

    const selectedText = Object.entries(values)
      .filter(([key]) => !["quantity", "customWidth", "customHeight", "sizeBreakdown", "pricingKey"].includes(key))
      .map(([, value]) => String(value))
      .join(" ")
      .toLowerCase();
    let optionMultiplier = 1;
    if (/250 gsm|museum|luxury|metallic|gift box|premium|oversized|hoodie|embroidery|foil|velvet|gallery|magnetic|wooden|custom die|travel/.test(selectedText)) optionMultiplier += 0.35;
    if (/double|both|full wrap/.test(selectedText)) optionMultiplier += 0.25;
    const designFee = values.design === "designer" ? 199 : 0;
    const tierQuantity = [...config.qty].reverse().find((value) => quantity >= value) || config.qty[0];
    const unitPrice = config.tierPrices?.[tierQuantity] || config.base;
    const total = Math.max(1, Math.round(unitPrice * quantity * optionMultiplier * areaMultiplier + (config.setupFee || 0) + designFee));
    const referenceTotal = Math.max(1, Math.round(config.base * quantity * optionMultiplier * areaMultiplier + (config.setupFee || 0) + designFee));
    return { total, quantity, areaMultiplier, unitPrice, bulkDiscount: Math.max(0, referenceTotal - total) };
  }

  return { products, calculate, FIRST_ORDER_DELIVERY_FEE };
});
