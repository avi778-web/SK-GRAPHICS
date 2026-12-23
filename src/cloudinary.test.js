const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const https = require("node:https");
const { EventEmitter } = require("node:events");

function stubCloudinary(statusCode, payload) {
  const seen = {};
  const original = https.request;
  https.request = (options, callback) => {
    const request = new EventEmitter();
    let body = "";
    request.write = chunk => { body += chunk; };
    request.setTimeout = () => request;
    request.destroy = () => {};
    request.end = chunk => {
      if (chunk) body += chunk;
      seen.options = options; seen.form = new URLSearchParams(body);
      const response = new EventEmitter(); response.statusCode = statusCode; response.setEncoding = () => {};
      callback(response); response.emit("data", JSON.stringify(payload)); response.emit("end");
    };
    seen.request = request;
    return request;
  };
  return { seen, restore: () => { https.request = original; } };
}

test("cloudinary upload: signed request to the right host, returns the secure URL", async () => {
  process.env.CLOUDINARY_CLOUD_NAME = "demo-cloud"; process.env.CLOUDINARY_API_KEY = "key123"; process.env.CLOUDINARY_API_SECRET = "secret456";
  delete require.cache[require.resolve("./cloudinary")];
  const { uploadToCloudinary, cloudinaryConfigured } = require("./cloudinary");
  assert.equal(cloudinaryConfigured(), true);
  const stub = stubCloudinary(200, { secure_url: "https://res.cloudinary.com/demo-cloud/image/upload/v1/sk-graphics/artwork/a.png", public_id: "sk-graphics/artwork/a" });
  try {
    const result = await uploadToCloudinary("data:image/png;base64,iVBORw0KGgo=", { folder: "sk-graphics/artwork" });
    assert.equal(stub.seen.options.hostname, "api.cloudinary.com");
    assert.equal(stub.seen.options.path, "/v1_1/demo-cloud/auto/upload");
    const form = stub.seen.form;
    const expected = crypto.createHash("sha1").update(`folder=sk-graphics/artwork&timestamp=${form.get("timestamp")}secret456`).digest("hex");
    assert.equal(form.get("signature"), expected, "signature must be sha1(sorted params + secret)");
    assert.equal(form.get("api_key"), "key123");
    assert.equal(form.has("api_secret"), false, "the API secret is never sent");
    assert.match(result.secureUrl, /^https:\/\/res\.cloudinary\.com\//);
    assert.equal(result.publicId, "sk-graphics/artwork/a");
  } finally { stub.restore(); }
});

test("cloudinary upload: provider errors reject with a clear message; unconfigured fails fast", async () => {
  process.env.CLOUDINARY_CLOUD_NAME = "demo-cloud"; process.env.CLOUDINARY_API_KEY = "key123"; process.env.CLOUDINARY_API_SECRET = "secret456";
  delete require.cache[require.resolve("./cloudinary")];
  let { uploadToCloudinary } = require("./cloudinary");
  const stub = stubCloudinary(400, { error: { message: "Invalid image file" } });
  try { await assert.rejects(() => uploadToCloudinary("data:image/png;base64,AAAA"), /Invalid image file|Cloudinary/i); } finally { stub.restore(); }
  delete process.env.CLOUDINARY_API_SECRET; delete require.cache[require.resolve("./cloudinary")];
  ({ uploadToCloudinary } = require("./cloudinary"));
  assert.throws(() => uploadToCloudinary("data:image/png;base64,AAAA"), /not configured/i);
});
