"use strict";

const { loadEnv } = require("../src/env-loader");
const { validateEnv } = require("../src/env-validation");

const loaded = loadEnv({ log: false });
const strictFlag = process.argv.includes("--strict");
const result = validateEnv({
  env: process.env,
  strict: strictFlag ? true : undefined
});

const statusLabel = (ok) => (ok ? "OK" : "MISSING/INVALID");
console.log(`SK Graphics env check (mode=${result.mode}, strict=${result.strict})`);
console.log(
  loaded.loadedFiles.length
    ? `Loaded ${loaded.loadedKeys.length} key(s) from: ${loaded.loadedFiles.join(", ")}`
    : "No local .env file loaded (using process environment)."
);
console.log("");

for (const [name, ok] of Object.entries(result.checks)) {
  console.log(`  ${name.padEnd(24)} ${statusLabel(ok)}`);
}

if (result.warnings.length) {
  console.log("\nWarnings:");
  for (const w of result.warnings) console.log(`  - ${w}`);
}

if (result.errors.length) {
  console.log("\nErrors:");
  for (const e of result.errors) console.log(`  - ${e}`);
  console.log("\nGenerate strong secrets (run locally, never commit real values):");
  console.log('  ADMIN_API_TOKEN:     node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"');
  console.log('  ADMIN_VIEWER_TOKEN:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"');
  console.log('  PII_ENCRYPTION_KEY:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  process.exit(1);
}

console.log("\nOK: environment validation passed with zero errors.");
