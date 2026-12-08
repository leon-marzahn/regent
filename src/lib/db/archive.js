import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { inspectSecrets } from "@/lib/credentials/fields.js";
import {
  KEY_FILE,
  PREVIOUS_KEY_FILE,
  keyIdOf,
  parseKey,
  readKeyring,
  resetKeyringCache,
} from "@/lib/credentials/keyring.js";
import {
  atomicWriteOwnerOnly,
  backupFile,
  chmodOwnerOnly,
  currentSchemaVersion,
  lockDownBackup,
  makeBackupDir,
  snapshotAndVerifyDb,
} from "./backup.js";
import { getAdapter, resetAdapter } from "./driver.js";
import { CREDENTIAL_TABLES, KEY_ID_META } from "./helpers/credentialsSeal.js";
import { parseJson } from "./helpers/jsonCol.js";
import { latestVersion } from "./migrations/index.js";
import { DATA_FILE } from "./paths.js";
import { packTar, unpackTar } from "./tar.js";
import { getAppVersion } from "./version.js";

const ARCHIVE_FORMAT = "regent-backup";
const ARCHIVE_VERSION = 1;
const MANIFEST_NAME = "manifest.json";
const DB_ENTRY_NAME = "data.sqlite";
const KEY_ENTRY_NAME = "credentials.key";
const PREVIOUS_KEY_ENTRY_NAME = "credentials.key.previous";
const ALLOWED_ENTRIES = new Set([
  MANIFEST_NAME,
  DB_ENTRY_NAME,
  KEY_ENTRY_NAME,
  PREVIOUS_KEY_ENTRY_NAME,
]);
const REQUIRED_TABLES = ["_meta", "settings", "providerConnections", "apiKeys", "combos"];
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "ascii");
export const MAX_COMPRESSED_BYTES = 128 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;

export class BackupArchiveError extends Error {
  constructor(message) {
    super(message);
    this.name = "BackupArchiveError";
  }
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function parseEnvPreviousKeys() {
  return String(process.env.CREDENTIALS_KEY_PREVIOUS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => parseKey(s, "CREDENTIALS_KEY_PREVIOUS"));
}

function parseKeyLines(buf, source) {
  return buf
    .toString("utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((line) => parseKey(line, source));
}

function parseArchiveKeyLines(buf) {
  try {
    return parseKeyLines(buf, KEY_ENTRY_NAME);
  } catch {
    throw new BackupArchiveError("Backup archive contains an invalid credentials key");
  }
}

function readArchiveKeyMaterials() {
  let keyBytes = null;
  if (process.env.CREDENTIALS_KEY) {
    const current = parseKey(process.env.CREDENTIALS_KEY, "CREDENTIALS_KEY");
    keyBytes = Buffer.from(`${current.toString("base64")}\n`, "utf8");
  } else if (fs.existsSync(KEY_FILE)) {
    keyBytes = fs.readFileSync(KEY_FILE);
  }

  const prevById = new Map();
  for (const key of parseEnvPreviousKeys()) {
    prevById.set(keyIdOf(key), key);
  }
  if (fs.existsSync(PREVIOUS_KEY_FILE)) {
    for (const key of parseKeyLines(fs.readFileSync(PREVIOUS_KEY_FILE), PREVIOUS_KEY_FILE)) {
      prevById.set(keyIdOf(key), key);
    }
  }
  const previousKeyBytes =
    prevById.size > 0
      ? Buffer.from(
          `${[...prevById.values()].map((k) => k.toString("base64")).join("\n")}\n`,
          "utf8",
        )
      : null;

  return { keyBytes, previousKeyBytes };
}

function extractAndVerifyArchive(input) {
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof Uint8Array
      ? Buffer.from(input)
      : null;
  if (!buf || buf.length === 0) {
    throw new BackupArchiveError("Backup archive is empty");
  }
  if (buf.length > MAX_COMPRESSED_BYTES) {
    throw new BackupArchiveError("Backup archive exceeds maximum size");
  }
  let tarBuf;
  try {
    tarBuf = zlib.gunzipSync(buf, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
  } catch {
    throw new BackupArchiveError("Invalid or corrupt backup archive");
  }
  let entries;
  try {
    entries = unpackTar(tarBuf, { allowedEntries: ALLOWED_ENTRIES });
  } catch (error) {
    throw new BackupArchiveError(error?.message || "Invalid or corrupt backup archive");
  }
  const manifestRaw = entries.get(MANIFEST_NAME);
  if (!manifestRaw) {
    throw new BackupArchiveError("Unrecognized backup archive format");
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestRaw.toString("utf8"));
  } catch {
    throw new BackupArchiveError("Invalid or corrupt backup archive");
  }
  if (
    !manifest ||
    typeof manifest !== "object" ||
    manifest.format !== ARCHIVE_FORMAT ||
    manifest.version !== ARCHIVE_VERSION ||
    !manifest.files ||
    typeof manifest.files !== "object" ||
    Array.isArray(manifest.files) ||
    !manifest.files[DB_ENTRY_NAME]
  ) {
    throw new BackupArchiveError("Unrecognized backup archive format");
  }
  if (!Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 0) {
    throw new BackupArchiveError("Invalid backup archive schema version");
  }
  if (manifest.schemaVersion > latestVersion()) {
    throw new BackupArchiveError("Backup archive requires a newer version of Regent");
  }
  const fileNames = Object.keys(manifest.files);
  const entryNames = [...entries.keys()].filter((name) => name !== MANIFEST_NAME);
  if (fileNames.length !== entryNames.length || fileNames.some((name) => !entries.has(name))) {
    throw new BackupArchiveError("Backup archive manifest does not match archive contents");
  }
  for (const name of fileNames) {
    const meta = manifest.files[name];
    const data = entries.get(name);
    if (
      !meta ||
      typeof meta !== "object" ||
      meta.size !== data.length ||
      meta.sha256 !== sha256Hex(data)
    ) {
      throw new BackupArchiveError("Backup archive checksum mismatch");
    }
  }
  const dbBytes = entries.get(DB_ENTRY_NAME);
  if (
    dbBytes.length < SQLITE_HEADER.length ||
    !dbBytes.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)
  ) {
    throw new BackupArchiveError("Invalid or corrupt database in backup archive");
  }
  const keyBytes = entries.get(KEY_ENTRY_NAME) ?? null;
  const previousKeyBytes = entries.get(PREVIOUS_KEY_ENTRY_NAME) ?? null;
  const currentKeys = [];
  const previousKeys = [];
  if (keyBytes) {
    const parsed = parseArchiveKeyLines(keyBytes);
    if (parsed.length === 0) {
      throw new BackupArchiveError("Backup archive contains an invalid credentials key");
    }
    currentKeys.push(...parsed);
  }
  if (previousKeyBytes) {
    previousKeys.push(...parseArchiveKeyLines(previousKeyBytes));
  }
  return { dbBytes, keyBytes, previousKeyBytes, currentKeys, previousKeys };
}

function collectStagedCredentialKeyIds(queryAll, queryGet, schemaPrefix) {
  const keyIds = new Set();
  for (const { table, column, pk } of CREDENTIAL_TABLES) {
    let rows;
    try {
      rows = queryAll(`SELECT ${pk} AS id, ${column} AS data FROM ${schemaPrefix}${table}`);
    } catch {
      continue;
    }
    for (const row of rows) {
      const scan = inspectSecrets(parseJson(row.data, {}));
      for (const id of scan.keyIds) keyIds.add(id);
    }
  }
  try {
    const meta = queryGet(`SELECT value FROM ${schemaPrefix}_meta WHERE key = ?`, [KEY_ID_META]);
    if (meta?.value) keyIds.add(meta.value);
  } catch {}
  return keyIds;
}

function inspectStagedSqlJs(adapter, dbBytes) {
  let staged;
  try {
    staged = new adapter.raw.constructor(dbBytes);
  } catch {
    throw new BackupArchiveError("Invalid or corrupt database in backup archive");
  }
  try {
    const integrity = staged.exec("PRAGMA integrity_check")[0]?.values?.[0]?.[0];
    if (integrity !== "ok") {
      throw new BackupArchiveError("Invalid or corrupt database in backup archive");
    }
    const tableNames = new Set(
      (
        staged.exec(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )[0]?.values ?? []
      ).map((row) => row[0]),
    );
    if (REQUIRED_TABLES.some((t) => !tableNames.has(t))) {
      throw new BackupArchiveError("Database in backup archive is not a Regent database");
    }
    const queryAll = (sql) => {
      const st = staged.prepare(sql);
      try {
        const out = [];
        while (st.step()) out.push(st.getAsObject());
        return out;
      } finally {
        st.free();
      }
    };
    const queryGet = (sql, params) => {
      const st = staged.prepare(sql);
      try {
        if (params?.length) st.bind(params);
        return st.step() ? st.getAsObject() : undefined;
      } finally {
        st.free();
      }
    };
    return collectStagedCredentialKeyIds(queryAll, queryGet, "");
  } finally {
    staged.close();
  }
}

function inspectStagedNative(adapter, stagedPath) {
  const escaped = stagedPath.replace(/'/g, "''");
  try {
    adapter.exec(`ATTACH DATABASE '${escaped}' AS restore_stage`);
  } catch {
    throw new BackupArchiveError("Invalid or corrupt database in backup archive");
  }
  try {
    const integrityRow = adapter.get("PRAGMA restore_stage.integrity_check");
    const integrity = integrityRow ? Object.values(integrityRow)[0] : null;
    if (integrity !== "ok") {
      throw new BackupArchiveError("Invalid or corrupt database in backup archive");
    }
    const tableNames = new Set(
      adapter
        .all(
          "SELECT name FROM restore_stage.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .map((r) => r.name),
    );
    if (REQUIRED_TABLES.some((t) => !tableNames.has(t))) {
      throw new BackupArchiveError("Database in backup archive is not a Regent database");
    }
    return collectStagedCredentialKeyIds(
      (sql) => adapter.all(sql),
      (sql, params) => adapter.get(sql, params),
      "restore_stage.",
    );
  } finally {
    try {
      adapter.exec("DETACH DATABASE restore_stage");
    } catch {}
  }
}

function planRestoredKeyring({ keyBytes, previousKeyBytes, currentKeys, previousKeys }) {
  if (process.env.CREDENTIALS_KEY) {
    const ring = readKeyring();
    return {
      keyIds: new Set(ring.keys.keys()),
      writeKeyFiles: false,
      keyBytes: null,
      previousKeyBytes: null,
    };
  }
  const keyIds = new Set();
  for (const key of currentKeys) keyIds.add(keyIdOf(key));
  for (const key of previousKeys) keyIds.add(keyIdOf(key));
  for (const key of parseEnvPreviousKeys()) keyIds.add(keyIdOf(key));
  return {
    keyIds,
    writeKeyFiles: true,
    keyBytes,
    previousKeyBytes,
  };
}

function validateStagedCredentials(requiredKeyIds, keyringPlan) {
  if (requiredKeyIds.size === 0) return;
  for (const id of requiredKeyIds) {
    if (!keyringPlan.keyIds.has(id)) {
      throw new BackupArchiveError(
        "Backup credentials key does not match the database in the archive",
      );
    }
  }
}

function snapshotCurrentInstance(adapter) {
  const snapshotDir = makeBackupDir("pre-restore");
  snapshotAndVerifyDb(adapter, snapshotDir, { mode: "full" });
  backupFile(KEY_FILE, snapshotDir, KEY_ENTRY_NAME);
  backupFile(PREVIOUS_KEY_FILE, snapshotDir, PREVIOUS_KEY_ENTRY_NAME);
  lockDownBackup(snapshotDir);
  return snapshotDir;
}

function removeWalFiles() {
  for (const suffix of ["-wal", "-shm"]) {
    try {
      fs.rmSync(`${DATA_FILE}${suffix}`, { force: true });
    } catch {}
  }
}

function rollbackFromSnapshot(snapshotDir) {
  resetAdapter();
  removeWalFiles();
  const snapDb = path.join(snapshotDir, DB_ENTRY_NAME);
  if (fs.existsSync(snapDb)) {
    atomicWriteOwnerOnly(DATA_FILE, fs.readFileSync(snapDb));
  }
  if (!process.env.CREDENTIALS_KEY) {
    const snapKey = path.join(snapshotDir, KEY_ENTRY_NAME);
    if (fs.existsSync(snapKey)) {
      atomicWriteOwnerOnly(KEY_FILE, fs.readFileSync(snapKey));
    }
    const snapPrevKey = path.join(snapshotDir, PREVIOUS_KEY_ENTRY_NAME);
    if (fs.existsSync(snapPrevKey)) {
      atomicWriteOwnerOnly(PREVIOUS_KEY_FILE, fs.readFileSync(snapPrevKey));
    } else {
      try {
        fs.rmSync(PREVIOUS_KEY_FILE, { force: true });
      } catch {}
    }
  }
  resetKeyringCache();
}

export async function createBackupArchive(outPath) {
  const adapter = await getAdapter();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-backup-"));
  chmodOwnerOnly(tmpDir, 0o700);
  try {
    const dbPath = snapshotAndVerifyDb(adapter, tmpDir);
    const dbBytes = fs.readFileSync(dbPath);
    const { keyBytes, previousKeyBytes } = readArchiveKeyMaterials();

    const files = {
      [DB_ENTRY_NAME]: { size: dbBytes.length, sha256: sha256Hex(dbBytes) },
    };
    const entries = [{ name: DB_ENTRY_NAME, data: dbBytes }];
    if (keyBytes) {
      files[KEY_ENTRY_NAME] = { size: keyBytes.length, sha256: sha256Hex(keyBytes) };
      entries.push({ name: KEY_ENTRY_NAME, data: keyBytes });
    }
    if (previousKeyBytes) {
      files[PREVIOUS_KEY_ENTRY_NAME] = {
        size: previousKeyBytes.length,
        sha256: sha256Hex(previousKeyBytes),
      };
      entries.push({ name: PREVIOUS_KEY_ENTRY_NAME, data: previousKeyBytes });
    }

    const manifest = {
      format: ARCHIVE_FORMAT,
      version: ARCHIVE_VERSION,
      appVersion: getAppVersion(),
      schemaVersion: currentSchemaVersion(adapter),
      createdAt: new Date().toISOString(),
      files,
    };
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const tarBuf = packTar([{ name: MANIFEST_NAME, data: manifestBytes }, ...entries]);
    if (tarBuf.length > MAX_UNCOMPRESSED_BYTES) {
      throw new BackupArchiveError("Backup archive exceeds maximum size");
    }
    const archiveBuf = zlib.gzipSync(tarBuf);
    if (archiveBuf.length > MAX_COMPRESSED_BYTES) {
      throw new BackupArchiveError("Backup archive exceeds maximum size");
    }

    if (typeof outPath === "string" && outPath.length > 0) {
      atomicWriteOwnerOnly(outPath, archiveBuf);
    }
    return archiveBuf;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

export async function restoreBackupArchive(buf) {
  const extracted = extractAndVerifyArchive(buf);
  const keyringPlan = planRestoredKeyring(extracted);
  const adapter = await getAdapter();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-restore-"));
  chmodOwnerOnly(tmpDir, 0o700);
  try {
    const stagedPath = path.join(tmpDir, DB_ENTRY_NAME);
    fs.writeFileSync(stagedPath, extracted.dbBytes, { mode: 0o600 });
    chmodOwnerOnly(stagedPath, 0o600);

    const requiredKeyIds =
      adapter.driver === "sql.js"
        ? inspectStagedSqlJs(adapter, extracted.dbBytes)
        : inspectStagedNative(adapter, stagedPath);
    validateStagedCredentials(requiredKeyIds, keyringPlan);

    const snapshotDir = snapshotCurrentInstance(adapter);
    resetAdapter();
    try {
      removeWalFiles();
      atomicWriteOwnerOnly(DATA_FILE, extracted.dbBytes);
      if (keyringPlan.writeKeyFiles) {
        if (keyringPlan.keyBytes) {
          atomicWriteOwnerOnly(KEY_FILE, keyringPlan.keyBytes);
        }
        if (keyringPlan.previousKeyBytes) {
          atomicWriteOwnerOnly(PREVIOUS_KEY_FILE, keyringPlan.previousKeyBytes);
        } else {
          try {
            fs.rmSync(PREVIOUS_KEY_FILE, { force: true });
          } catch {}
        }
      }
      resetKeyringCache();
      await getAdapter();
    } catch (error) {
      try {
        rollbackFromSnapshot(snapshotDir);
        await getAdapter();
      } catch {
        console.error(
          `[DB][archive] Restore rollback failed; pre-restore snapshot preserved at ${snapshotDir}`,
        );
        throw new BackupArchiveError("Failed to restore backup archive and rollback failed");
      }
      if (error instanceof BackupArchiveError) throw error;
      throw new BackupArchiveError("Failed to restore backup archive");
    }
    return { restored: true };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}
