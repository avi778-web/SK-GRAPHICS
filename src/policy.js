"use strict";
/**
 * Single source of truth for policy text and the consent record stored with every order.
 * No website URL/domain appears here on purpose: pages link with relative routes only.
 */
const POLICY_VERSION = "2026-12-22";
const POLICY_LAST_UPDATED = { en: "December 22, 2026", hi: "22 दिसंबर 2026" };

const privacy = {
  slug: "privacy-policy",
  title: { en: "Privacy Policy", hi: "गोपनीयता नीति" },
  subtitle: { en: "SK Graphics — Custom Printing & Branding Store", hi: "SK Graphics — कस्टम प्रिंटिंग एवं ब्रांडिंग स्टोर" },
  intro: {
    en: "SK Graphics respects your privacy and is committed to protecting the personal data and custom printing files you share with us.",
    hi: "SK Graphics आपकी गोपनीयता का सम्मान करता है और आपके द्वारा साझा किए गए व्यक्तिगत डेटा तथा कस्टम प्रिंटिंग फ़ाइलों की सुरक्षा के लिए प्रतिबद्ध है।"
  },
  sections: [
    { title: { en: "Information We Collect", hi: "हम कौन-सी जानकारी लेते हैं" },
      body: {
        en: "We collect your name, phone number, WhatsApp number, email address (optional), delivery address, and the custom files you upload for printing (photos, logos, text, and ID card details). Payment reference IDs and order statuses are recorded; we never store card numbers, CVVs, UPI PINs, or bank passwords (all payments are processed securely by Razorpay).",
        hi: "हम आपका नाम, फ़ोन नंबर, WhatsApp नंबर, ईमेल (वैकल्पिक), डिलीवरी पता और प्रिंटिंग के लिए अपलोड की गई फ़ाइलें (फ़ोटो, लोगो, टेक्स्ट, ID कार्ड विवरण) लेते हैं। पेमेंट रेफरेंस ID और ऑर्डर स्टेटस दर्ज किए जाते हैं; हम कभी भी कार्ड नंबर, CVV, UPI PIN या बैंक पासवर्ड स्टोर नहीं करते — सभी पेमेंट Razorpay के माध्यम से सुरक्षित रूप से प्रोसेस होते हैं।"
      } },
    { title: { en: "How We Use Your Information", hi: "जानकारी का उपयोग" },
      body: {
        en: "Your information is used strictly for order processing, custom printing, proofing, dispatch, delivery updates, order tracking (via Order ID and registered Phone Number), customer support, fraud/duplicate-payment prevention, and billing/tax compliance.",
        hi: "आपकी जानकारी का उपयोग केवल ऑर्डर प्रोसेसिंग, कस्टम प्रिंटिंग, प्रूफिंग, डिस्पैच, डिलीवरी अपडेट, ऑर्डर ट्रैकिंग (Order ID और रजिस्टर्ड फ़ोन नंबर द्वारा), ग्राहक सहायता, धोखाधड़ी/डुप्लिकेट पेमेंट की रोकथाम और बिलिंग/टैक्स अनुपालन के लिए किया जाता है।"
      } },
    { title: { en: "Data Sharing & Third Parties", hi: "डेटा शेयरिंग" },
      body: {
        en: "We never sell or rent your personal data or printing designs to third parties. Data is shared strictly with essential service providers required to fulfill your order, such as our payment gateway (Razorpay), delivery/courier partners, and secure database/cloud infrastructure.",
        hi: "हम आपका व्यक्तिगत डेटा या प्रिंटिंग डिज़ाइन किसी तीसरे पक्ष को कभी बेचते या किराये पर नहीं देते। डेटा केवल आपका ऑर्डर पूरा करने के लिए आवश्यक सेवा प्रदाताओं — जैसे पेमेंट गेटवे (Razorpay), डिलीवरी/कूरियर पार्टनर और सुरक्षित डेटाबेस/क्लाउड इन्फ्रास्ट्रक्चर — के साथ ही साझा किया जाता है।"
      } },
    { title: { en: "Data Retention & Security", hi: "सुरक्षा और डेटा अवधि" },
      body: {
        en: "Raw printing files and uploaded photos may be periodically deleted after successful order completion. Essential invoice, payment reference, and policy consent records (policyAccepted, its timestamp and the policy version) are retained securely in MongoDB for legal, audit, and dispute-resolution purposes.",
        hi: "ऑर्डर सफलतापूर्वक पूरा होने के बाद कच्ची प्रिंटिंग फ़ाइलें और अपलोड की गई फ़ोटो समय-समय पर हटाई जा सकती हैं। आवश्यक इनवॉइस, पेमेंट रेफरेंस और पॉलिसी सहमति रिकॉर्ड (policyAccepted, उसका टाइमस्टैम्प और पॉलिसी वर्ज़न) कानूनी, ऑडिट और विवाद-समाधान के उद्देश्यों से MongoDB में सुरक्षित रखे जाते हैं।"
      } },
    { title: { en: "Order Tracking Privacy", hi: "ऑर्डर ट्रैकिंग गोपनीयता" },
      body: {
        en: "To prevent unauthorized access to your order status, tracking requires both your valid Order ID and registered Phone Number.",
        hi: "आपके ऑर्डर की स्थिति को अनधिकृत पहुँच से बचाने के लिए ट्रैकिंग में आपका वैध Order ID और रजिस्टर्ड फ़ोन नंबर दोनों आवश्यक हैं।"
      } },
    { title: { en: "Payments & Card Data", hi: "भुगतान और कार्ड डेटा" },
      body: {
        en: "Online payments are processed by Razorpay on its own secure checkout. Your card, UPI and bank details are entered with Razorpay and are never stored on SK Graphics servers. We keep only the order ID, payment ID, amount, payment/refund status and related audit records needed to confirm your order, prevent duplicate charges and process refunds.",
        hi: "ऑनलाइन भुगतान Razorpay के अपने सुरक्षित चेकआउट पर प्रोसेस होते हैं। आपके कार्ड, UPI और बैंक की जानकारी Razorpay के पास ही दर्ज होती है और SK Graphics के सर्वर पर कभी सेव नहीं की जाती। हम केवल ऑर्डर ID, पेमेंट ID, राशि, भुगतान/रिफंड की स्थिति और ऑडिट रिकॉर्ड रखते हैं, ताकि आपका ऑर्डर कन्फर्म हो सके, डबल चार्ज रोका जा सके और रिफंड प्रोसेस हो सके।"
      } },
    { title: { en: "Browser Storage", hi: "ब्राउज़र स्टोरेज" },
      body: {
        en: "To stop you from paying twice after a page refresh, your browser keeps your last checkout reference (an order ID and a payment order ID, no name or phone number) in local storage for up to 24 hours. It is used only to show your payment status or receipt and you can clear it any time from your browser settings.",
        hi: "पेज रिफ्रेश के बाद दोबारा भुगतान से बचाने के लिए आपका ब्राउज़र आपका अंतिम चेकआउट रेफरेंस (ऑर्डर ID और पेमेंट ऑर्डर ID, नाम या फ़ोन नंबर नहीं) 24 घंटे तक लोकल स्टोरेज में रखता है। इसका उपयोग केवल आपका भुगतान स्टेटस या रसीद दिखाने के लिए होता है और आप इसे ब्राउज़र सेटिंग्स से कभी भी हटा सकते हैं।"
      } },
    { title: { en: "Your Rights & Grievances", hi: "आपके अधिकार और शिकायत" },
      body: {
        en: "You may ask us to access, correct or delete the personal data we hold about you, or withdraw consent for future use, by contacting SK Graphics through the official support email or WhatsApp number listed on our official website, quoting your Order ID. We keep records that the law or an open payment dispute requires us to keep. For unresolved concerns you may also approach the authorities available to you under Indian law.",
        hi: "आप अपने Order ID के साथ हमारी आधिकारिक वेबसाइट पर दिए गए सपोर्ट ईमेल या WhatsApp नंबर पर संपर्क करके अपने व्यक्तिगत डेटा को देखने, सुधारने या हटाने का अनुरोध कर सकते हैं, या आगे के उपयोग के लिए सहमति वापस ले सकते हैं। जो रिकॉर्ड कानून या किसी खुले पेमेंट विवाद के कारण रखना आवश्यक है, वह हम रखेंगे। समाधान न होने पर आप भारतीय कानून के अंतर्गत उपलब्ध प्राधिकरणों से भी संपर्क कर सकते हैं।"
      } }
  ],
  footerNote: {
    title: { en: "Customer Support & Privacy Inquiries", hi: "संपर्क" },
    en: "For any privacy questions or data removal requests, please contact SK Graphics through the official support email or WhatsApp number listed on our official website.",
    hi: "गोपनीयता संबंधी प्रश्नों या डेटा हटाने के अनुरोध के लिए कृपया हमारी आधिकारिक वेबसाइट पर दिए गए सपोर्ट ईमेल या WhatsApp नंबर पर SK Graphics से संपर्क करें।"
  }
};

const terms = {
  slug: "terms-and-conditions",
  title: { en: "Terms & Conditions", hi: "नियम एवं शर्तें" },
  subtitle: { en: "SK Graphics — Custom Printing & Order Policy", hi: "SK Graphics — कस्टम प्रिंटिंग एवं ऑर्डर नीति" },
  intro: null,
  sections: [
    { highlight: true, title: { en: "Strict 24-Hour No-Refund & No-Advance-Return Rule", hi: "सख्त 24-घंटे नो-रिफंड एवं नो-एडवांस-रिटर्न नियम" },
      body: {
        en: "Once payment and order confirmation exceed 24 hours, the order cannot be cancelled, no refund will be issued, and no advance amount will be returned. The completed product will be delivered to the customer regardless of subsequent use.",
        hi: "ऑर्डर और पेमेंट कन्फर्म होने के 24 घंटे बीत जाने के बाद ऑर्डर कैंसिल नहीं किया जा सकेगा, कोई रिफंड नहीं दिया जाएगा और कोई एडवांस राशि वापस नहीं की जाएगी। तैयार प्रोडक्ट ग्राहक को डिलीवर कर दिया जाएगा, चाहे बाद में उसका उपयोग हो या न हो।"
      } },
    { title: { en: "Custom Printing & Proofing Responsibility", hi: "कस्टम प्रिंटिंग और प्रूफ की जिम्मेदारी" },
      body: {
        en: "All custom items (ID cards, visiting cards, banners, flex, mugs, t-shirts, wedding cards, etc.) are printed strictly from the text, logos, and images provided by the customer. Customers are responsible for spelling accuracy and image resolution. Minor color variations between digital screens and final printed finishes are normal.",
        hi: "ID कार्ड, विज़िटिंग कार्ड, बैनर, फ्लेक्स, मग, टी-शर्ट, वेडिंग कार्ड आदि सभी कस्टम प्रोडक्ट ग्राहक द्वारा दिए गए टेक्स्ट, लोगो और इमेज के अनुसार ही प्रिंट होते हैं। स्पेलिंग की शुद्धता और इमेज की रेज़ोल्यूशन/क्वालिटी की जिम्मेदारी ग्राहक की होगी। डिजिटल स्क्रीन और असली प्रिंट के रंग में हल्का अंतर सामान्य है।"
      } },
    { title: { en: "Failed & Duplicate Payments", hi: "फेल और डुप्लिकेट पेमेंट" },
      body: {
        en: "If a payment fails and money is debited, it is typically auto-reverted by the bank or payment gateway (Razorpay) according to banking timelines. If a duplicate payment is genuinely captured for the same order, only the extra verified amount will be reviewed for adjustment or refund.",
        hi: "यदि पेमेंट फेल हो जाए और राशि कट जाए, तो वह सामान्यतः बैंक/पेमेंट गेटवे (Razorpay) की समय-सीमा के अनुसार अपने-आप वापस आ जाती है। यदि एक ही ऑर्डर पर सचमुच दो बार पेमेंट कैप्चर हो जाए, तो वेरिफिकेशन के बाद केवल अतिरिक्त राशि का समायोजन या रिफंड किया जाएगा।"
      } },
    { title: { en: "Copyright & Content Rights", hi: "कॉपीराइट और कंटेंट अधिकार" },
      body: {
        en: "By uploading logos, photos, or text, customers confirm they hold the legal rights or permission to use that content. SK Graphics reserves the right to reject illegal, offensive, or copyright-infringing print orders.",
        hi: "लोगो, फ़ोटो या टेक्स्ट अपलोड करके ग्राहक पुष्टि करते हैं कि उन्हें उस कंटेंट के उपयोग का कानूनी अधिकार या अनुमति प्राप्त है। अवैध, आपत्तिजनक या कॉपीराइट का उल्लंघन करने वाले प्रिंट ऑर्डर को अस्वीकार करने का अधिकार SK Graphics के पास सुरक्षित है।"
      } },
    { title: { en: "Order Tracking & Delivery", hi: "ऑर्डर ट्रैकिंग और डिलीवरी" },
      body: {
        en: "Order tracking requires both the valid Order ID and registered Phone Number. If delivery fails or is delayed due to an incorrect address or phone number provided by the customer, any re-delivery charges will be borne by the customer.",
        hi: "ऑर्डर ट्रैक करने के लिए वैध Order ID और रजिस्टर्ड फ़ोन नंबर दोनों आवश्यक हैं। ग्राहक द्वारा दिए गए गलत पते या फ़ोन नंबर के कारण डिलीवरी फेल या लेट होने पर दोबारा डिलीवरी का शुल्क ग्राहक को देना होगा।"
      } },
    { title: { en: "Pricing & Payment", hi: "कीमत और भुगतान" },
      body: {
        en: "All prices are in Indian Rupees (INR). The payable amount is calculated by our server at checkout and is not taken from your browser. An online order is confirmed only after Razorpay confirms the payment to us; if your bank is still confirming, please wait and do not pay again. If the same cart is paid twice, the extra payment is held for manual review and is not refunded automatically.",
        hi: "सभी कीमतें भारतीय रुपये (INR) में हैं। देय राशि चेकआउट पर हमारे सर्वर द्वारा तय की जाती है, आपके ब्राउज़र से नहीं ली जाती। ऑनलाइन ऑर्डर तभी कन्फर्म होता है जब Razorpay हमें भुगतान की पुष्टि कर दे; यदि आपका बैंक अभी पुष्टि कर रहा है तो कृपया प्रतीक्षा करें और दोबारा भुगतान न करें। यदि एक ही कार्ट का दो बार भुगतान हो जाए तो अतिरिक्त भुगतान मैन्युअल समीक्षा के लिए रोका जाता है और अपने-आप रिफंड नहीं होता।"
      } },
    { title: { en: "How Approved Refunds Are Paid", hi: "स्वीकृत रिफंड कैसे मिलता है" },
      body: {
        en: "Any refund we approve (for example a confirmed duplicate charge) is sent back to the original payment method through Razorpay. The time it takes to show in your account depends on your bank and is commonly 5 to 7 working days. This does not change the 24-hour rule above.",
        hi: "हमारे द्वारा स्वीकृत कोई भी रिफंड (जैसे पुष्टि किया हुआ डबल चार्ज) Razorpay के माध्यम से मूल भुगतान माध्यम में वापस भेजा जाता है। आपके खाते में दिखने का समय बैंक पर निर्भर करता है और आम तौर पर 5 से 7 कार्य दिवस होता है। इससे ऊपर का 24-घंटे का नियम नहीं बदलता।"
      } },
    { title: { en: "Governing Law & Changes", hi: "लागू कानून और बदलाव" },
      body: {
        en: "These terms are governed by the laws of India and any dispute is subject to the courts at Delhi. We may update these terms; the version you accepted is recorded with each order and the current version applies to new orders.",
        hi: "ये शर्तें भारत के कानूनों के अधीन हैं और किसी भी विवाद पर दिल्ली की अदालतों का क्षेत्राधिकार होगा। हम इन शर्तों को अपडेट कर सकते हैं; आपके द्वारा स्वीकार किया गया संस्करण हर ऑर्डर के साथ दर्ज होता है और नए ऑर्डर पर वर्तमान संस्करण लागू होगा।"
      } }
  ],
  footerNote: {
    title: { en: "Mandatory Checkout Consent", hi: "चेकआउट सहमति" },
    en: "I agree to the Terms & Conditions and Privacy Policy, and confirm that after 24 hours of placing an order, no refund or advance return will be issued.",
    hi: "मैं नियम एवं शर्तें और गोपनीयता नीति से सहमत हूँ, और पुष्टि करता/करती हूँ कि ऑर्डर देने के 24 घंटे बाद कोई रिफंड या एडवांस वापसी नहीं की जाएगी।"
  }
};

/** Consent fields stored with every order. The timestamp is generated by the SERVER, never taken from the browser. */
function policyConsentRecord(now = new Date()) {
  return { policyAccepted: true, policyAcceptedAt: now, policyVersion: POLICY_VERSION };
}

/** Express middleware: refuse to create an order unless the customer ticked the consent box. */
function requirePolicyConsent(req, res, next) {
  if (req.body && req.body.policyAccepted === true) return next();
  return res.status(400).json({
    ok: false,
    code: "POLICY_NOT_ACCEPTED",
    message: "Please tick the Privacy Policy and Terms & Conditions checkbox before paying."
  });
}

module.exports = { POLICY_VERSION, POLICY_LAST_UPDATED, privacy, terms, policyConsentRecord, requirePolicyConsent };
