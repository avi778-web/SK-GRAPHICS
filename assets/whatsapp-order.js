(() => {
  const phone = "918447459316";

  function getUrl(message) {
    return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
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
