(function attachPrintFinishPricing(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PrintFinishPricing = api;
})(typeof globalThis === "undefined" ? this : globalThis, function createPrintFinishPricing() {
  const idCard = {
    basePrice: 70,
    minimumQuantity: 10,
    maximumQuantity: 5000,
    finishes: {
      standard: { label: "Standard", surchargePerSet: 0, description: "Classic print finish." },
      "uv-spot": { label: "UV Spot", surchargePerSet: 4, description: "Gloss highlights on selected areas." },
      "gold-foil": { label: "Gold Foil", surchargePerSet: 7, description: "Metallic gold foil accents." },
      "silver-foil": { label: "Silver Foil", surchargePerSet: 7, description: "Metallic silver foil accents." },
      "glossy-foil": { label: "Glossy Foil", surchargePerSet: 8, description: "High-gloss foil accents." },
      custom: { label: "Other custom finish", surchargePerSet: null, description: "Ask our team to confirm availability and price." }
    }
  };

  const businessCardSurchargesPerHundred = Object.freeze({
    standard: 0,
    "uv-spot": 450,
    "gold-foil": 700,
    "silver-foil": 700,
    "glossy-foil": 800,
    "holographic-foil": 900
  });

  const businessCardPackages = Object.freeze({
    "single:50": 399,
    "single:100": 599,
    "single:200": 999,
    "double:100": 799,
    "double:200": 1399
  });

  function calculateIdCard(quantity, finishKey) {
    const count = Number(quantity);
    const finish = idCard.finishes[finishKey];
    if (!Number.isInteger(count) || count < idCard.minimumQuantity || count > idCard.maximumQuantity || !finish || finish.surchargePerSet === null) return null;
    const unitPrice = idCard.basePrice + finish.surchargePerSet;
    return { quantity: count, unitPrice, basePrice: idCard.basePrice, surchargePerSet: finish.surchargePerSet, total: count * unitPrice, finish: finishKey };
  }

  function calculateBusinessCardPackage(bundle, finishKey = "standard") {
    const value = String(bundle || "").toLowerCase();
    const match = value.match(/\b(50|100|200)\b/);
    if (!match) return null;
    const quantity = Number(match[1]);
    const sides = /double/.test(value) ? "double" : "single";
    const basePrice = businessCardPackages[`${sides}:${quantity}`];
    const surchargePerHundred = businessCardSurchargesPerHundred[finishKey];
    if (!basePrice || surchargePerHundred === undefined) return null;
    return basePrice + Math.round(surchargePerHundred * quantity / 100);
  }

  return { idCard, businessCardSurchargesPerHundred, businessCardPackages, calculateIdCard, calculateBusinessCardPackage };
});
