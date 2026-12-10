import crypto from "node:crypto";
import { loadOrCreateSecretFile } from "@/lib/secretFile";

const KEY_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const KEY_ID_LENGTH = 24;
const SECRET_FILE_NAME = "api-key-secret";
let cachedFileSecret = null;

function getApiKeySecret() {
  const configured = process.env.API_KEY_SECRET;
  if (configured && configured.trim()) return configured;
  if (!cachedFileSecret) {
    cachedFileSecret = loadOrCreateSecretFile(SECRET_FILE_NAME);
  }
  return cachedFileSecret;
}

function generateKeyId() {
  let result = "";
  for (let i = 0; i < KEY_ID_LENGTH; i++) {
    result += KEY_ID_ALPHABET[crypto.randomInt(KEY_ID_ALPHABET.length)];
  }
  return result;
}

function generateCrc(machineId, keyId) {
  return crypto
    .createHmac("sha256", getApiKeySecret())
    .update(machineId + keyId)
    .digest("hex")
    .slice(0, 8);
}

function crcMatches(actual, expected) {
  const actualBuf = Buffer.from(actual);
  const expectedBuf = Buffer.from(expected);
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Generate API key with machineId embedded
 * Format: sk-{machineId}-{keyId}-{crc8}
 * @param {string} machineId - 16-char machine ID
 * @returns {{ key: string, keyId: string }}
 */
export function generateApiKeyWithMachine(machineId) {
  const keyId = generateKeyId();
  const crc = generateCrc(machineId, keyId);
  const key = `sk-${machineId}-${keyId}-${crc}`;
  return { key, keyId };
}

/**
 * Parse API key and extract machineId + keyId
 * Supports both formats:
 * - New: sk-{machineId}-{keyId}-{crc8}
 * - Old: sk-{random8}
 * @param {string} apiKey
 * @returns {{ machineId: string, keyId: string, isNewFormat: boolean } | null}
 */
export function parseApiKey(apiKey) {
  if (!apiKey || !apiKey.startsWith("sk-")) return null;

  const parts = apiKey.split("-");
  
  if (parts.length === 4) {
    const [, machineId, keyId, crc] = parts;
    if (!machineId || !keyId || !crc) return null;

    const expectedCrc = generateCrc(machineId, keyId);
    if (!crcMatches(crc, expectedCrc)) return null;

    return { machineId, keyId, isNewFormat: true };
  }
  
  // Old format: sk-{random8} = 2 parts
  if (parts.length === 2) {
    return { machineId: null, keyId: parts[1], isNewFormat: false };
  }
  
  return null;
}

/**
 * Verify API key CRC (only for new format)
 * @param {string} apiKey
 * @returns {boolean}
 */
export function verifyApiKeyCrc(apiKey) {
  return parseApiKey(apiKey) !== null;
}

/**
 * Check if API key is new format (contains machineId)
 * @param {string} apiKey
 * @returns {boolean}
 */
export function isNewFormatKey(apiKey) {
  const parsed = parseApiKey(apiKey);
  return parsed?.isNewFormat === true;
}

