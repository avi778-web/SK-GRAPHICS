"use strict";

// In-memory stub replacing @vercel/blob for AI Studio (data is ephemeral and reset on restart).
const blobStore = new Map();

async function put(pathname, body, options = {}) {
  const key = String(pathname || "").replace(/^\/+/, "");
  let buffer;
  if (Buffer.isBuffer(body)) {
    buffer = body;
  } else if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
    buffer = Buffer.from(body);
  } else if (typeof body === "string") {
    buffer = Buffer.from(body);
  } else {
    buffer = Buffer.alloc(0);
  }
  const contentType = options.contentType || "application/octet-stream";
  const record = {
    pathname: key,
    url: `memory://blob/${encodeURIComponent(key)}`,
    downloadUrl: `memory://blob/${encodeURIComponent(key)}`,
    contentType,
    size: buffer.length,
    buffer,
    uploadedAt: new Date()
  };
  blobStore.set(key, record);
  return {
    url: record.url,
    downloadUrl: record.downloadUrl,
    pathname: record.pathname,
    contentType: record.contentType,
    contentDisposition: `attachment; filename="${key.split("/").pop() || "file"}"`
  };
}

async function head(pathname) {
  const key = String(pathname || "").replace(/^\/+/, "");
  const record = blobStore.get(key);
  if (!record) {
    const err = new Error("Blob not found");
    err.statusCode = 404;
    err.code = "BLOB_NOT_FOUND";
    throw err;
  }
  return {
    url: record.url,
    downloadUrl: record.downloadUrl,
    pathname: record.pathname,
    size: record.size,
    contentType: record.contentType,
    uploadedAt: record.uploadedAt
  };
}

async function get(pathname) {
  const key = String(pathname || "").replace(/^\/+/, "");
  const record = blobStore.get(key);
  if (!record) return null;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(record.buffer));
      controller.close();
    }
  });
  return {
    statusCode: 200,
    blob: {
      url: record.url,
      downloadUrl: record.downloadUrl,
      pathname: record.pathname,
      contentType: record.contentType,
      size: record.size
    },
    stream
  };
}

async function del(pathname) {
  const paths = Array.isArray(pathname) ? pathname : [pathname];
  for (const p of paths) {
    blobStore.delete(String(p || "").replace(/^\/+/, ""));
  }
}

async function handleUpload({ body, onBeforeGenerateToken }) {
  const payload = body?.payload || {};
  if (body?.type === "blob.generate-client-token" && typeof onBeforeGenerateToken === "function") {
    await onBeforeGenerateToken(payload.pathname, payload.clientPayload);
    return { type: "blob.generate-client-token", clientToken: "vercel_blob_client_mock" };
  }
  return { response: "ok" };
}

module.exports = { put, head, get, del, handleUpload };
