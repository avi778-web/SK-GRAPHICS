const { loadEnv } = require("./src/env-loader");
loadEnv();

const { assertStartupEnv } = require("./src/env-validation");
const app = require("./src/app");
const connectDB = require("./src/db/db");

function resolvePort(env = process.env) {
  const defaultPort = Number(env.DEFAULT_APP_PORT) || 3000;
  const envPort = Number(env.PORT);
  const nginxPort = env.NGINX_PORT ? Number(env.NGINX_PORT) : null;
  if (Number.isInteger(envPort) && envPort > 0 && envPort !== nginxPort) {
    return envPort;
  }
  return defaultPort;
}

const PORT = resolvePort();

async function startServer() {
  try {
    assertStartupEnv();
  } catch (error) {
    const strictExit =
      String(process.env.ENFORCE_ENV_VALIDATION || "").toLowerCase() === "true" ||
      (process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production");
    const details = Array.isArray(error.validation?.errors) && error.validation.errors.length
      ? error.validation.errors.join(" | ")
      : String(error.message || "").replace(/\s+/g, " ").trim();
    if (strictExit) {
      console.error("FATAL ENV VALIDATION ERROR:", details);
      process.exit(1);
      return;
    }
    console.warn("ENV VALIDATION WARNING (continuing with fallback QR; admin/uploads stay fail-closed):", details);
  }

  let server;
  try {
    server = app.listen(PORT, "0.0.0.0", () => {
      console.log(`Server running on http://0.0.0.0:${PORT}`);
    });
    server.on("error", (error) => {
      console.error("SERVER LISTEN ERROR:", error);
      process.exit(1);
    });
  } catch (error) {
    console.error("SERVER START ERROR:", error);
    process.exitCode = 1;
    return;
  }

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);

  try {
    await connectDB();
    console.log("MONGO STATUS: CONNECTED");
  } catch (error) {
    console.error("MongoDB unavailable; the website will remain available:", error.message);
  }
}

process.on("unhandledRejection", (error) => {
  console.error("UNHANDLED PROMISE REJECTION:", error);
});

process.on("uncaughtException", (error) => {
  console.error("UNCAUGHT EXCEPTION:", error);
  process.exitCode = 1;
});

if (require.main === module) {
  startServer().catch((error) => {
    console.error("FATAL STARTUP ERROR:", error);
    process.exitCode = 1;
  });
} else {
  module.exports = app;
}
