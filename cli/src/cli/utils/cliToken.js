const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { machineIdSync } = require("node-machine-id");
const { defaultDataDir } = require("./appDir");

const CLI_TOKEN_HEADER = "x-9r-cli-token";
const CLI_TOKEN_SALT = "9r-cli-auth";

function resolveDataDir() {
  return process.env.DATA_DIR || defaultDataDir();
}

function readTrimmedFile(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8").trim();
  } catch {
    return "";
  }
}

function ensureMachineId(dataDir) {
  const filePath = path.join(dataDir, "machine-id");
  const existing = readTrimmedFile(filePath);
  if (existing) return existing;
  let id = "";
  try {
    id = machineIdSync();
  } catch {
    id = crypto.randomUUID();
  }
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(filePath, id, { mode: 0o600 });
  return id;
}

function ensureCliSecret(dataDir) {
  const authDir = path.join(dataDir, "auth");
  const filePath = path.join(authDir, "cli-secret");
  const existing = readTrimmedFile(filePath);
  if (existing) return existing;
  const secret = crypto.randomBytes(32).toString("hex");
  fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, secret, { mode: 0o600 });
  return secret;
}

function ensureCliToken(dataDir = resolveDataDir()) {
  const machineId = ensureMachineId(dataDir);
  const cliSecret = ensureCliSecret(dataDir);
  return crypto
    .createHash("sha256")
    .update(machineId + CLI_TOKEN_SALT + cliSecret)
    .digest("hex")
    .substring(0, 16);
}

module.exports = {
  CLI_TOKEN_HEADER,
  resolveDataDir,
  ensureCliToken,
};
