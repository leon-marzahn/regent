// DB safety backups — taken ONLY before a schema change (see migrate.js).
//
// ⚠️ AGENT/DEV NOTES:
// - Backups are a best-effort safety net before schema migrations. There is NO
//   automated restore path; recovery is manual (copy a backup file back).
// - Backups intentionally EXCLUDE the `requestDetails` table (observability log,
//   auto-pruned, non-critical) so a multi-hundred-MB DB backs up as a few MB.
// - Only the newest KEEP_BACKUPS are kept; older ones are pruned automatically,
//   except pinned ones (pinnedBackups.js), stored in db/pinned-backups, never pruned.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BACKUPS_DIR, PINNED_BACKUPS_DIR, ensureDirs } from "./paths.js";
import { timestampSlug, getAppVersion } from "./version.js";
import { BACKUP_META_FILE, backupMeta, backupName, isPinnedName, joinLabels } from "./pinnedBackups.js";

const KEEP_BACKUPS = 3;

// Backups that must survive pruning: the last copy of data before a one-way migration.
// They live in PINNED_BACKUPS_DIR (db/pinned-backups), outside db/backups, because older
// releases prune every folder in db/backups and a downgrade would delete them.
// pre-encrypt-credentials holds the provider credentials in PLAINTEXT: the last copy before
// migration 006 (or a heal after a downgrade) encrypted them. Treat it like the credentials
// themselves and delete it once the encrypted install is known good. Naming, backup.json
// and the release each one restores to: pinnedBackups.js.
export { PRE_USAGE_KEY_REFS, PRE_ENCRYPT_CREDENTIALS } from "./pinnedBackups.js";

// Tables excluded from safety backups (large, non-critical, reproducible).
const BACKUP_EXCLUDE_TABLES = ["requestDetails"];

/**
 * Creates a backup directory. With `schemaVersion` it is named after the DB's schema (the
 * release it restores to) and may cover several labels; without, after the app version.
 */
export function makeBackupDir(label, { schemaVersion } = {}) {
  ensureDirs();
  const slug =
    schemaVersion == null
      ? `${label}-${getAppVersion()}-${timestampSlug()}`
      : backupName(label, schemaVersion, timestampSlug());
  const dir = path.join(isPinnedName(slug) ? PINNED_BACKUPS_DIR : BACKUPS_DIR, slug);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function backupFile(srcPath, destDir, destName = null) {
  if (!fs.existsSync(srcPath)) return null;
  const name = destName || path.basename(srcPath);
  const dest = path.join(destDir, name);
  fs.copyFileSync(srcPath, dest);
  return dest;
}

// Lightweight DB backup via ATTACH: create an empty sqlite file, copy every
// table EXCEPT the excluded ones into it. Avoids duplicating the huge
// observability log, so the backup stays small regardless of DB size.
function copyTables(adapter, dest, excluded) {
  try { fs.rmSync(dest, { force: true }); } catch {}
  const escaped = dest.replace(/'/g, "''");

  adapter.exec(`ATTACH DATABASE '${escaped}' AS bak`);
  try {
    const tables = adapter
      .all(`SELECT name, sql FROM main.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
      .filter((t) => !excluded.has(t.name));

    adapter.transaction(() => {
      for (const t of tables) {
        // Recreate table structure in backup DB, then copy rows.
        const createSql = t.sql.replace(/CREATE TABLE\s+/i, "CREATE TABLE bak.");
        adapter.exec(createSql);
        adapter.exec(`INSERT INTO bak.${t.name} SELECT * FROM main.${t.name}`);
      }
    });
  } finally {
    try { adapter.exec("DETACH DATABASE bak"); } catch {}
  }
  return dest;
}

export function backupDbLite(adapter, destDir, destName = "data.sqlite") {
  return copyTables(adapter, path.join(destDir, destName), new Set(BACKUP_EXCLUDE_TABLES));
}

export function pruneOldBackups() {
  if (!fs.existsSync(BACKUPS_DIR)) return;
  const entries = fs.readdirSync(BACKUPS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !isPinnedName(e.name))
    .map((e) => ({ name: e.name, full: path.join(BACKUPS_DIR, e.name), mtime: fs.statSync(path.join(BACKUPS_DIR, e.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);

  for (const old of entries.slice(KEEP_BACKUPS)) {
    try { fs.rmSync(old.full, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Backup directories (full paths). `pinned`: true = db/pinned-backups only (the restore
 * points for older versions, which stay as taken: plaintext), false = db/backups only,
 * undefined = both.
 */
export function listBackupDirs({ pinned } = {}) {
  const roots = pinned === undefined ? [BACKUPS_DIR, PINNED_BACKUPS_DIR] : [pinned ? PINNED_BACKUPS_DIR : BACKUPS_DIR];
  const out = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory()) out.push(path.join(root, e.name));
    }
  }
  return out;
}

export function chmodOwnerOnly(filePath, mode = 0o600) {
  if (process.platform === "win32") return;
  try {
    fs.chmodSync(filePath, mode);
  } catch {}
}

export function atomicWriteOwnerOnly(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    fs.writeFileSync(tmpPath, data, { mode: 0o600 });
    chmodOwnerOnly(tmpPath, 0o600);
    fs.renameSync(tmpPath, targetPath);
    chmodOwnerOnly(targetPath, 0o600);
  } catch (error) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    throw error;
  }
}

/** Owner-only permissions on a backup: the directory 0700, every file 0600 (they hold credentials). */
export function lockDownBackup(dir) {
  if (process.platform === "win32") return;
  try {
    fs.chmodSync(dir, 0o700);
    for (const f of fs.readdirSync(dir)) fs.chmodSync(path.join(dir, f), 0o600);
  } catch {}
}

/**
 * Checks a backup against the live DB, table by table: the copy passes integrity_check,
 * has the same columns and row count, and the usage tables match on an aggregate
 * (SUM(cost) and distinct key refs; total JSON length). Throws on any mismatch.
 * `copyScalar(sql)` runs `sql` on the copy and returns its first value; `ref(t)` names
 * table `t` in that SQL; `columnsSql(t)` lists its columns.
 */
function checkCopy(adapter, tables, { copyScalar, ref, columnsSql }) {
  const integrity = copyScalar("integrity");
  if (integrity !== "ok") throw new Error(`backup integrity_check: ${integrity}`);
  const live = (sql) => {
    const row = adapter.get(sql);
    return row ? Object.values(row)[0] : undefined;
  };
  const probes = (t) => [
    ["columns", (r) => columnsSql(t, r)],
    ["rows", (r) => `SELECT COUNT(*) FROM ${r}`],
    ...(USAGE_AGGREGATES[t] || []).map(([name, expr]) => [name, (r) => `SELECT ${expr} FROM ${r}`]),
  ];
  for (const t of tables) {
    for (const [name, sql] of probes(t)) {
      const want = live(sql(`main.${t}`));
      const got = copyScalar(sql(ref(t)));
      if (String(want) !== String(got)) throw new Error(`backup ${t} ${name}: ${got}, live DB has ${want}`);
    }
  }
}

const USAGE_AGGREGATES = {
  usageHistory: [
    ["cost", "printf('%.6f', COALESCE(SUM(cost), 0))"],
    ["keys", "COUNT(DISTINCT apiKey)"],
  ],
  usageDaily: [["data", "COALESCE(SUM(length(data)), 0)"]],
};

const columnsOf = (schema) => (t) =>
  `SELECT group_concat(name || ':' || type, ',') FROM (SELECT name, type FROM pragma_table_info('${t}'${schema ? `, '${schema}'` : ""}) ORDER BY cid)`;

const backedUpTables = (adapter, excluded) =>
  adapter
    .all(`SELECT name FROM main.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
    .map((t) => t.name)
    .filter((n) => !excluded.has(n));

function verifyTables(adapter, dest, excluded) {
  if (!fs.existsSync(dest) || fs.statSync(dest).size === 0) throw new Error(`backup file missing: ${dest}`);
  const escaped = dest.replace(/'/g, "''");
  adapter.exec(`ATTACH DATABASE '${escaped}' AS chk`);
  try {
    const liveCols = columnsOf("main");
    const chkCols = columnsOf("chk");
    checkCopy(adapter, backedUpTables(adapter, excluded), {
      ref: (t) => `chk.${t}`,
      columnsSql: (t, r) => (r.startsWith("chk.") ? chkCols(t) : liveCols(t)),
      copyScalar: (sql) => {
        const row = adapter.get(sql === "integrity" ? "PRAGMA chk.integrity_check" : sql);
        return row ? Object.values(row)[0] : undefined;
      },
    });
  } finally {
    try { adapter.exec("DETACH DATABASE chk"); } catch {}
  }
}

export function verifyBackup(adapter, dest) {
  return verifyTables(adapter, dest, new Set(BACKUP_EXCLUDE_TABLES));
}

function verifySqlJsBackup(adapter, dest) {
  const copy = new adapter.raw.constructor(fs.readFileSync(dest));
  try {
    const cols = columnsOf(null);
    checkCopy(adapter, backedUpTables(adapter, new Set()), {
      ref: (t) => t,
      columnsSql: (t) => cols(t),
      copyScalar: (sql) =>
        copy.exec(sql === "integrity" ? "PRAGMA integrity_check" : sql)[0]?.values?.[0]?.[0],
    });
  } finally {
    copy.close();
  }
}

export function currentSchemaVersion(adapter) {
  try {
    const row = adapter.get("SELECT value FROM _meta WHERE key = 'schemaVersion'");
    return parseInt(row?.value ?? "0", 10) || 0;
  } catch {
    return 0; // no _meta yet
  }
}

export function snapshotAndVerifyDb(
  adapter,
  destDir,
  { mode = "lite", destName = "data.sqlite" } = {},
) {
  const dest = path.join(destDir, destName);
  if (adapter.driver === "sql.js") {
    // In-memory engine: ATTACH can't reach the disk. Write the whole DB, reopen it to verify.
    fs.writeFileSync(dest, Buffer.from(adapter.raw.export()), { mode: 0o600 });
    verifySqlJsBackup(adapter, dest);
  } else {
    const excluded = new Set(mode === "full" ? [] : BACKUP_EXCLUDE_TABLES);
    verifyTables(adapter, copyTables(adapter, dest, excluded), excluded);
  }
  chmodOwnerOnly(dest, 0o600);
  return dest;
}

/**
 * A backup that must exist before a one-way change: taken, then verified. Throws on any
 * failure so the caller can refuse to go on. Returns the backup directory. `labels` is one
 * label or every one-way step this copy precedes (one backup for all of them); the
 * directory is named after the DB's schemaVersion and gets a backup.json (backupMeta).
 */
export function requiredBackup(adapter, labels, { heal = false } = {}) {
  const label = joinLabels(labels);
  let dir;
  try {
    const schemaVersion = currentSchemaVersion(adapter);
    dir = makeBackupDir(labels, { schemaVersion });
    const meta = backupMeta({ labels, schemaVersion, appVersion: getAppVersion(), heal });
    fs.writeFileSync(path.join(dir, BACKUP_META_FILE), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
    snapshotAndVerifyDb(adapter, dir);
    lockDownBackup(dir);
    return dir;
  } catch (e) {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
    throw new Error(`backup "${label}" failed: ${e.message}`);
  }
}
