(() => {
  const phone = "918447459316";

  const MAX_MESSAGE_CHARS = 1800;

  function getUrl(message) {
    const raw = String(message || "");
    const safe = raw.length > MAX_MESSAGE_CHARS ? `${raw.slice(0, MAX_MESSAGE_CHARS - 48)}\n...(details shortened; check Order ID in admin)` : raw;
    return `https://wa.me/${phone}?text=${encodeURIComponent(safe)}`;
  }

  function openDraftWindow() {
    const draftWindow = window.open("about:blank", "_blank");
    if (draftWindow) {
      try {
        draftWindow.opener = null;
        draftWindow.document.title = "Preparing WhatsApp order";
      } catch (_) {}
    }
    return draftWindow;
  }

  function open(message, draftWindow) {
    const url = getUrl(message);
    if (draftWindow && !draftWindow.closed) {
      draftWindow.location.replace(url);
      return true;
    }
    return Boolean(window.open(url, "_blank", "noopener,noreferrer"));
  }

  function isCloudinaryUrl(value) {
    if (typeof value !== "string" || !value.trim()) return false;
    try {
      const url = new URL(value, window.location.origin);
      return url.protocol === "https:" && url.hostname === "res.cloudinary.com";
    } catch (_) {
      return false;
    }
  }

  window.SKGraphicsWhatsApp = Object.freeze({ getUrl, openDraftWindow, open, isCloudinaryUrl });
})();
