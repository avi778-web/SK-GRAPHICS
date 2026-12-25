(() => {
  const mimeByExtension = Object.freeze({
    pdf: "application/pdf",
    ai: "application/postscript",
    psd: "image/vnd.adobe.photoshop",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    zip: "application/zip",
    rar: "application/vnd.rar"
  });
  const alternateMimeTypes = Object.freeze({
    ai: ["application/illustrator"],
    psd: ["application/x-photoshop"],
    zip: ["application/x-zip-compressed"],
    rar: ["application/x-rar-compressed", "application/x-rar"]
  });
  const maximumSize = 250 * 1024 * 1024;

  function createId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, character => {
      const value = Math.random() * 16 | 0;
      return (character === "x" ? value : (value & 3 | 8)).toString(16);
    });
  }

  async function readJson(response) {
    try { return await response.json(); }
    catch (_) { return { message: `The server returned ${response.status}.` }; }
  }

  async function upload(file, onProgress) {
    if (!(file instanceof File)) throw new Error("Choose an artwork file to upload.");
    const extension = file.name.toLowerCase().split(".").pop();
    const contentType = mimeByExtension[extension];
    const acceptedTypes = [contentType, "application/octet-stream", ...(alternateMimeTypes[extension] || [])];
    if (!contentType || (file.type && !acceptedTypes.includes(file.type))) {
      throw new Error("Choose a PDF, AI, PSD, PNG, JPG, WebP, ZIP or RAR file.");
    }
    if (!file.size || file.size > maximumSize) throw new Error("Files must be 250 MB or smaller.");

    const configResponse = await fetch("/api/uploads/config", { cache: "no-store" });
    const config = await readJson(configResponse);
    if (!configResponse.ok || !config.ok) throw new Error(config.message || "Artwork storage status could not be checked.");

    if (config.directUpload) {
      const { upload: uploadToBlob } = await import("/assets/blob-client.js");
      const pathname = `sk-graphics-artwork/${createId()}.${extension}`;
      let blob;
      try {
        blob = await uploadToBlob(pathname, file, {
          access: "private",
          handleUploadUrl: "/api/uploads",
          contentType,
          multipart: file.size > 5 * 1024 * 1024,
          abortSignal: AbortSignal.timeout(45 * 60 * 1000),
          onUploadProgress: progress => onProgress?.(progress)
        });
      } catch (error) {
        const message = String(error?.message || "");
        if (/private access on a public store|public store.*private/i.test(message)) {
          throw new Error("This Blob store is public, but artwork uploads require private storage. Connect a private Blob store to continue.");
        }
        if (error?.name === "AbortError" || error?.name === "TimeoutError") {
          throw new Error("Artwork upload timed out. Check your connection and try again.");
        }
        throw new Error(message || "Artwork upload failed. Please retry.");
      }
      const signResponse = await fetch("/api/uploads/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pathname: blob.pathname })
      });
      const signed = await readJson(signResponse);
      if (!signResponse.ok || !signed.ok || !signed.url) throw new Error(signed.message || "Uploaded artwork could not be verified.");
      return { ...signed, name: file.name, size: file.size, storage: "vercel-blob-private" };
    }

    if (!config.localFallback) throw new Error("Artwork storage is not configured. Please contact SK Graphics.");
    if (file.size > 15 * 1024 * 1024) throw new Error("Direct large-file upload is not active yet. Upload a file 15 MB or smaller, or contact SK Graphics.");
    onProgress?.({ percentage: 0 });
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("The artwork file could not be read."));
      reader.readAsDataURL(file);
    });
    const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    const response = await fetch("/api/uploads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: `data:${contentType};base64,${base64}`, mimeType: contentType })
    });
    const result = await readJson(response);
    if (!response.ok || !result.ok || !result.url) throw new Error(result.message || "Artwork upload failed.");
    onProgress?.({ percentage: 100 });
    return { ...result, name: file.name, size: file.size };
  }

  async function remove(reference) {
    if (reference?.storage !== "vercel-blob-private" || !reference.pathname || !reference.signature) return;
    try {
      await fetch("/api/uploads/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pathname: reference.pathname, signature: reference.signature })
      });
    } catch (_) {}
  }

  window.SKGraphicsArtwork = Object.freeze({ upload, remove, maximumSize });
})();
