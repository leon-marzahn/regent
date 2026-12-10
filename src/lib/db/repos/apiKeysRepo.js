import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { keyAccessFromColumns, keyAccessToColumns } from "@/shared/utils/keyAccess.js";
import { KEY_ACCESS_UNRESTRICTED } from "@/shared/constants/keyAccess.js";

function rowToKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    machineId: row.machineId,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
    access: keyAccessFromColumns(row.accessRestricted, row.accessAllow),
  };
}

export async function getApiKeys() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM apiKeys ORDER BY createdAt ASC`);
  return rows.map(rowToKey);
}

export async function getApiKeyById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
  return rowToKey(row);
}

// Used by the /v1 handlers to read the presented key's access settings.
export async function getApiKeyByKey(key) {
  if (!key) return null;
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE key = ?`, [key]);
  return rowToKey(row);
}

export async function createApiKey(name, machineId) {
  if (!machineId) throw new Error("machineId is required");
  const db = await getAdapter();
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  const result = generateApiKeyWithMachine(machineId);
  const apiKey = {
    id: uuidv4(),
    name,
    key: result.key,
    machineId,
    isActive: true,
    createdAt: new Date().toISOString(),
    access: { restricted: false, allow: [] },
  };
  const cols = keyAccessToColumns(KEY_ACCESS_UNRESTRICTED);
  db.run(
    `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    [apiKey.id, apiKey.key, apiKey.name, apiKey.machineId, 1, apiKey.createdAt, cols.accessRestricted, cols.accessAllow]
  );
  return apiKey;
}

export async function updateApiKey(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToKey(row), ...data };
    const cols = keyAccessToColumns(merged.access);
    db.run(
      `UPDATE apiKeys SET key = ?, name = ?, machineId = ?, isActive = ?, accessRestricted = ?, accessAllow = ? WHERE id = ?`,
      [merged.key, merged.name, merged.machineId, merged.isActive ? 1 : 0, cols.accessRestricted, cols.accessAllow, id]
    );
    result = rowToKey(db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]));
  });
  return result;
}

export async function deleteApiKey(id) {
  const db = await getAdapter();
  const { retireKeyRef } = await import("../helpers/usageKeyRef.js");
  let res;
  db.transaction(() => {
    // Usage "id:" refs must always name an existing key: move this key's to its hash first.
    const row = db.get(`SELECT key FROM apiKeys WHERE id = ?`, [id]);
    if (row) retireKeyRef(db, id, row.key);
    res = db.run(`DELETE FROM apiKeys WHERE id = ?`, [id]);
    db.run(`DELETE FROM budgets WHERE scope = ?`, [`key:${id}`]);
    db.run(`DELETE FROM apiKeyPlans WHERE keyId = ?`, [id]);
  });
  return (res?.changes ?? 0) > 0;
}

export async function validateApiKey(key) {
  const db = await getAdapter();
  const row = db.get(`SELECT isActive FROM apiKeys WHERE key = ?`, [key]);
  if (!row) return false;
  return row.isActive === 1 || row.isActive === true;
}

export async function rotateApiKey(id, currentKey, machineId) {
  if (!id || !currentKey) return null;
  const db = await getAdapter();
  const targetMachineId =
    machineId || (await (await import("@/shared/utils/machineId")).getConsistentMachineId());
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  let result = null;
  db.transaction(() => {
    let nextKey = null;
    for (let i = 0; i < 5; i++) {
      const candidate = generateApiKeyWithMachine(targetMachineId).key;
      if (!db.get(`SELECT 1 AS x FROM apiKeys WHERE key = ?`, [candidate])) {
        nextKey = candidate;
        break;
      }
    }
    if (!nextKey) throw new Error("Failed to generate a unique API key");
    const res = db.run(`UPDATE apiKeys SET key = ? WHERE id = ? AND key = ? AND isActive = 1`, [
      nextKey,
      id,
      currentKey,
    ]);
    if ((res?.changes ?? 0) === 1) {
      result = rowToKey(db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]));
    }
  });
  return result;
}
