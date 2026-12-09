import { rotateApiKey } from "@/lib/db/repos/apiKeysRepo.js";
import { resolveCustomerKey } from "./index.js";

export const ROTATE_LIMIT = 5;
export const ROTATE_WINDOW_MS = 60 * 60 * 1000;

const rotationTimestamps = new Map();

function activeRotationTimestamps(keyId, now) {
  const cutoff = now - ROTATE_WINDOW_MS;
  const list = rotationTimestamps.get(keyId);
  if (!list) return [];
  const active = list.filter((ts) => ts > cutoff);
  if (active.length === 0) {
    rotationTimestamps.delete(keyId);
  } else if (active.length !== list.length) {
    rotationTimestamps.set(keyId, active);
  }
  return active;
}

export function checkRotationLimit(keyId, now = Date.now()) {
  const active = activeRotationTimestamps(keyId, now);
  if (active.length < ROTATE_LIMIT) return { limited: false };
  const retryAfter = Math.max(1, Math.ceil((active[0] + ROTATE_WINDOW_MS - now) / 1000));
  return { limited: true, retryAfter };
}

export function recordRotation(keyId, now = Date.now()) {
  const active = activeRotationTimestamps(keyId, now);
  active.push(now);
  rotationTimestamps.set(keyId, active);
}

export function resetRotationLimiter() {
  rotationTimestamps.clear();
}

export async function rotateCustomerKey(presented, { now = Date.now() } = {}) {
  const rec = await resolveCustomerKey(presented);
  if (!rec) return { status: "unauthorized" };
  const limit = checkRotationLimit(rec.id, now);
  if (limit.limited) return { status: "rate_limited", retryAfter: limit.retryAfter };
  const rotated = await rotateApiKey(rec.id, rec.key, rec.machineId);
  if (!rotated) return { status: "conflict" };
  recordRotation(rec.id, now);
  return { status: "ok", key: rotated.key };
}
