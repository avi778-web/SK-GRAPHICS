"use strict";

const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");

let loadedOnce = false;

function getCandidateEnvPaths({ rootDir = path.resolve(__dirname, ".."), cwd = process.cwd(), nodeEnv } = {}) {
  const mode = String(nodeEnv ?? process.env.NODE_ENV ?? "development").trim().toLowerCase();
  const names = [
    mode ? `.env.${mode}.local` : "",
    ".env.local",
    mode && mode !== "test" ? `.env.${mode}` : "",
    ".env"
  ].filter(Boolean);

  const dirs = [...new Set([rootDir, cwd, path.resolve(rootDir, "..")])];
  const paths = [];
  for (const dir of dirs) {
    for (const name of names) {
      paths.push(path.resolve(dir, name));
    }
  }
  return [...new Set(paths)];
}

/**
 * Load .env files in deterministic priority order without overriding existing process.env vars.
 * Never logs secret values — only relative file names and loaded key count/names.
 */
function loadEnv({ rootDir = path.resolve(__dirname, ".."), cwd = process.cwd(), env = process.env, force = false, log = true } = {}) {
  if (loadedOnce && env === process.env && !force) {
    return { loadedFiles: [], loadedKeys: [] };
  }

  const candidates = getCandidateEnvPaths({ rootDir, cwd, nodeEnv: env.NODE_ENV });
  const loadedFiles = [];
  const loadedKeys = new Set();

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    let parsed;
    try {
      const content = fs.readFileSync(filePath);
      parsed = dotenv.parse(content);
    } catch (_) {
      continue;
    }

    let fileInjectedCount = 0;
    for (const [key, rawValue] of Object.entries(parsed)) {
      if (Object.prototype.hasOwnProperty.call(env, key) && env[key] !== undefined && String(env[key]).trim() !== "") continue;
      env[key] = rawValue;
      loadedKeys.add(key);
      fileInjectedCount += 1;
    }
    if (fileInjectedCount > 0) {
      loadedFiles.push(path.relative(rootDir, filePath) || path.basename(filePath));
    }
  }

  if (env === process.env) loadedOnce = true;

  if (log && loadedKeys.size > 0) {
    console.log(`ENV LOADED: ${loadedKeys.size} key(s) from ${loadedFiles.join(", ")}`);
  }

  return { loadedFiles, loadedKeys: [...loadedKeys] };
}

module.exports = { loadEnv, getCandidateEnvPaths };
