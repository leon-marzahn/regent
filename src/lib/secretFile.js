import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "@/lib/dataDir";

const WINNER_RETRY_ATTEMPTS = 20;
const WINNER_RETRY_DELAY_MS = 25;

function readSecretFile(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8").trim();
  } catch (err) {
    if (err?.code === "ENOENT") return "";
    throw err;
  }
}

function readWinnerSecret(filePath, retryDelayMs) {
  for (let attempt = 0; attempt <= WINNER_RETRY_ATTEMPTS; attempt++) {
    const value = readSecretFile(filePath);
    if (value) return value;
    if (attempt < WINNER_RETRY_ATTEMPTS) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelayMs);
    }
  }
  throw new Error(`Secret file ${filePath} exists but is empty`);
}

export function loadOrCreateSecretFile(name, options = {}) {
  const dir = options.dir ?? getDataDir();
  const retryDelayMs = options.retryDelayMs ?? WINNER_RETRY_DELAY_MS;
  const filePath = path.join(dir, name);
  const existing = readSecretFile(filePath);
  if (existing) return existing;

  fs.mkdirSync(dir, { recursive: true });
  const generated = crypto.randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(filePath, generated, { flag: "wx", mode: 0o600 });
    return generated;
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
    return readWinnerSecret(filePath, retryDelayMs);
  }
}
