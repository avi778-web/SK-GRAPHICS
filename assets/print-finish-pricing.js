(function attachPrintFinishPricing(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PrintFinishPricing = api;
})(typeof globalThis === "undefined" ? this : globalThis, function createPrintFinishPricing() {
  const idCard = {
    basePrice: 95,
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
  const businessCardPackages = Object.freeze({ pvcSingle: 349, normalHundred: 849 });

  function calculateIdCard(quantity, finishKey) {
    const count = Number(quantity);
    const finish = idCard.finishes[finishKey];
    if (!Number.isInteger(count) || count < idCard.minimumQuantity || count > idCard.maximumQuantity || !finish || finish.surchargePerSet === null) return null;
    const unitPrice = idCard.basePrice + finish.surchargePerSet;
    return { quantity: count, unitPrice, basePrice: idCard.basePrice, surchargePerSet: finish.surchargePerSet, total: count * unitPrice, finish: finishKey };
  }

  function calculateBusinessCardPackage(bundle, finishKey = "standard") {
    const value = String(bundle || "").toLowerCase();
    const surchargePerHundred = businessCardSurchargesPerHundred[finishKey];
    if (surchargePerHundred === undefined) return null;
    const quantity = /normal|100\s*pcs|100\s*cards/.test(value) ? 100 : /pvc|single card/.test(value) ? 1 : 0;
    if (!quantity) return null;
    const basePrice = quantity === 1 ? businessCardPackages.pvcSingle : businessCardPackages.normalHundred;
    return basePrice + Math.round(surchargePerHundred * quantity / 100);
  }

  return { idCard, businessCardSurchargesPerHundred, businessCardPackages, calculateIdCard, calculateBusinessCardPackage };
});
