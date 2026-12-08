import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { packTar } from "@/lib/db/tar.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

let tempRoots = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function closeActiveDb() {
  try {
    global._dbAdapter?.instance?.close?.();
  } catch {}
  delete global._dbAdapter;
  delete global._credentialsKeyring;
}

async function bootIn(dataDir, env = {}) {
  closeActiveDb();
  process.env.DATA_DIR = dataDir;
  if (env.CREDENTIALS_KEY === undefined) delete process.env.CREDENTIALS_KEY;
  else process.env.CREDENTIALS_KEY = env.CREDENTIALS_KEY;
  delete process.env.CREDENTIALS_KEY_PREVIOUS;
  vi.resetModules();
  const driver = await import("@/lib/db/driver.js");
  const db = await import("@/lib/db/index.js");
  const archive = await import("@/lib/db/archive.js");
  const adapter = await driver.getAdapter();
  return { adapter, db, archive };
}

function buildTarGz(entries) {
  return zlib.gzipSync(packTar(entries));
}

function buildSignedArchive(filesMap, manifestOverrides = {}) {
  const files = {};
  const entries = [];
  for (const [name, data] of Object.entries(filesMap)) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    files[name] = {
      size: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    };
    entries.push({ name, data: buf });
  }
  const manifest = {
    format: "regent-backup",
    version: 1,
    appVersion: "102.9.0",
    schemaVersion: 6,
    createdAt: new Date().toISOString(),
    files,
    ...manifestOverrides,
  };
  return buildTarGz([
    { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
    ...entries,
  ]);
}

function fileMode(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

beforeEach(() => {
  tempRoots = [];
});

afterEach(() => {
  closeActiveDb();
  delete process.env.CREDENTIALS_KEY;
  delete process.env.CREDENTIALS_KEY_PREVIOUS;
  for (const dir of tempRoots) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("backup archive create and restore", () => {
  it("restores providers, keys, combos, budgets, settings and usage into an empty instance with 0600 permissions", async () => {
    const sourceDir = makeTempDir("regent-bak-src-");
    const targetDir = makeTempDir("regent-bak-dst-");
    const outDir = makeTempDir("regent-bak-out-");
    const archivePath = path.join(outDir, "backup.tar.gz");

    const src = await bootIn(sourceDir);
    await src.db.updateSettings({
      requireLogin: true,
      notifySmtpPassword: "FAKE-smtp-secret-value-01",
    });
    const conn1 = await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "OpenAI Primary",
      apiKey: "sk-live-FAKE-backup-key-01",
    });
    const conn2 = await src.db.createProviderConnection({
      provider: "claude",
      authType: "oauth",
      name: "Claude OAuth",
      accessToken: "FAKE-access-token-01",
      refreshToken: "FAKE-refresh-token-01",
    });
    const key1 = await src.db.createApiKey("Team Key", "machine-1");
    const combo1 = await src.db.createCombo({
      name: "fast-route",
      models: ["openai/gpt-4o-mini", "claude/claude-sonnet-4-5"],
    });
    const now = new Date().toISOString();
    src.adapter.run("INSERT OR REPLACE INTO budgets(scope, data, updatedAt) VALUES(?, ?, ?)", [
      "global",
      JSON.stringify({ enabled: true, dailyLimit: 25, hardStop: true }),
      now,
    ]);
    src.adapter.run("INSERT OR REPLACE INTO budgets(scope, data, updatedAt) VALUES(?, ?, ?)", [
      `key:${key1.id}`,
      JSON.stringify({ enabled: true, dailyLimit: 5, hardStop: false }),
      now,
    ]);
    await src.db.saveRequestUsage({
      provider: "openai",
      model: "gpt-4o-mini",
      connectionId: conn1.id,
      apiKey: key1.key,
      tokens: { prompt_tokens: 120, completion_tokens: 45 },
      cost: 0.0042,
      status: "ok",
    });

    const sourceExport = await src.db.exportDb();
    const sourceUsage = src.adapter.all(
      "SELECT provider, model, connectionId, promptTokens, completionTokens, cost, status FROM usageHistory ORDER BY id",
    );
    const sourceDaily = src.adapter.all("SELECT dateKey, data FROM usageDaily ORDER BY dateKey");
    const sourceBudgets = src.adapter.all("SELECT scope, data FROM budgets ORDER BY scope");

    const archiveBuf = await src.archive.createBackupArchive(archivePath);
    expect(Buffer.isBuffer(archiveBuf)).toBe(true);
    expect(fs.readFileSync(archivePath).equals(archiveBuf)).toBe(true);
    if (process.platform !== "win32") {
      expect(fileMode(archivePath)).toBe(0o600);
    }

    const dst = await bootIn(targetDir);
    const res = await dst.archive.restoreBackupArchive(archiveBuf);
    expect(res).toEqual({ restored: true });

    const reopened = await bootIn(targetDir);
    const restoredExport = await reopened.db.exportDb();
    const restoredUsage = reopened.adapter.all(
      "SELECT provider, model, connectionId, promptTokens, completionTokens, cost, status FROM usageHistory ORDER BY id",
    );
    const restoredDaily = reopened.adapter.all(
      "SELECT dateKey, data FROM usageDaily ORDER BY dateKey",
    );
    const restoredBudgets = reopened.adapter.all("SELECT scope, data FROM budgets ORDER BY scope");

    expect(restoredExport.providerConnections).toEqual(sourceExport.providerConnections);
    expect(restoredExport.providerConnections.find((c) => c.id === conn1.id).apiKey).toBe(
      "sk-live-FAKE-backup-key-01",
    );
    expect(restoredExport.providerConnections.find((c) => c.id === conn2.id).refreshToken).toBe(
      "FAKE-refresh-token-01",
    );
    expect(restoredExport.apiKeys).toEqual(sourceExport.apiKeys);
    expect(restoredExport.combos.map((c) => c.id)).toEqual([combo1.id]);
    expect(restoredExport.combos).toEqual(sourceExport.combos);
    const restoredSettings = await reopened.db.getSettings();
    expect(restoredSettings.notifySmtpPassword).toBe("FAKE-smtp-secret-value-01");
    expect(restoredBudgets).toEqual(sourceBudgets);
    expect(restoredUsage).toEqual(sourceUsage);
    expect(restoredDaily).toEqual(sourceDaily);

    if (process.platform !== "win32") {
      expect(fileMode(path.join(targetDir, "db", "data.sqlite"))).toBe(0o600);
      expect(fileMode(path.join(targetDir, "credentials.key"))).toBe(0o600);
    }
  });

  it("snapshots the current instance before overwriting it on restore", async () => {
    const sourceDir = makeTempDir("regent-bak-snap-src-");
    const targetDir = makeTempDir("regent-bak-snap-dst-");

    const src = await bootIn(sourceDir);
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "From Backup",
      apiKey: "sk-live-FAKE-from-backup-01",
    });
    const archiveBuf = await src.archive.createBackupArchive();

    const dst = await bootIn(targetDir);
    await dst.db.createProviderConnection({
      provider: "anthropic",
      authType: "apikey",
      name: "Existing Before Restore",
      apiKey: "sk-ant-FAKE-existing-01",
    });
    dst.adapter.run(
      "INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?)",
      ["rd-1", new Date().toISOString(), "anthropic", "claude", "c1", "ok", "{}"],
    );

    await dst.archive.restoreBackupArchive(archiveBuf);

    const conns = await dst.db.getProviderConnections();
    expect(conns.map((c) => c.name)).toEqual(["From Backup"]);

    const backupsDir = path.join(targetDir, "db", "backups");
    const preRestoreDirs = fs
      .readdirSync(backupsDir)
      .filter((name) => name.startsWith("pre-restore-"));
    expect(preRestoreDirs.length).toBe(1);

    const snapDir = path.join(backupsDir, preRestoreDirs[0]);
    const snapDbPath = path.join(snapDir, "data.sqlite");
    const snapKeyPath = path.join(snapDir, "credentials.key");
    expect(fs.existsSync(snapDbPath)).toBe(true);
    expect(fs.existsSync(snapKeyPath)).toBe(true);

    const reopened = await bootIn(targetDir);
    reopened.adapter.exec(`ATTACH DATABASE '${snapDbPath.replace(/'/g, "''")}' AS snap`);
    const snapDetails = reopened.adapter.all("SELECT id FROM snap.requestDetails");
    reopened.adapter.exec("DETACH DATABASE snap");
    expect(snapDetails.map((r) => r.id)).toEqual(["rd-1"]);

    if (process.platform !== "win32") {
      expect(fileMode(snapDir)).toBe(0o700);
      expect(fileMode(snapDbPath)).toBe(0o600);
      expect(fileMode(snapKeyPath)).toBe(0o600);
    }
  });

  it("refuses corrupt, tampered, foreign, and wrong-key archives while leaving the instance untouched", async () => {
    const sourceDir = makeTempDir("regent-bak-bad-src-");
    const liveDir = makeTempDir("regent-bak-bad-live-");

    const src = await bootIn(sourceDir);
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Source Conn",
      apiKey: "sk-live-FAKE-source-conn-01",
    });
    const validArchive = await src.archive.createBackupArchive();
    const srcDbBytes = fs.readFileSync(path.join(sourceDir, "db", "data.sqlite"));

    const live = await bootIn(liveDir);
    await live.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Live Untouched",
      apiKey: "sk-live-FAKE-untouched-01",
    });

    const foreignTar = buildTarGz([
      { name: "hello.txt", data: Buffer.from("not a regent backup") },
    ]);
    const traversalTar = buildTarGz([{ name: "../credentials.key", data: Buffer.from("evil") }]);
    const wrongFormat = buildSignedArchive({ "data.sqlite": srcDbBytes }, { format: "other-app" });
    const tamperedChecksum = buildTarGz([
      {
        name: "manifest.json",
        data: Buffer.from(
          JSON.stringify({
            format: "regent-backup",
            version: 1,
            files: {
              "data.sqlite": { size: srcDbBytes.length, sha256: "0".repeat(64) },
            },
          }),
        ),
      },
      { name: "data.sqlite", data: srcDbBytes },
    ]);
    const nonSqliteDb = buildSignedArchive({
      "data.sqlite": Buffer.from("definitely not a sqlite file"),
    });
    const wrongKey = crypto.randomBytes(32).toString("base64");
    const mismatchedKeyArchive = buildSignedArchive({
      "data.sqlite": srcDbBytes,
      "credentials.key": `${wrongKey}\n`,
    });
    const corruptKeyArchive = buildSignedArchive({
      "data.sqlite": srcDbBytes,
      "credentials.key": "not-a-valid-key\n",
    });

    const foreignDbPath = path.join(makeTempDir("regent-bak-foreign-db-"), "foreign.sqlite");
    live.adapter.exec(`ATTACH DATABASE '${foreignDbPath.replace(/'/g, "''")}' AS foreign_db`);
    live.adapter.exec("CREATE TABLE foreign_db.other_app(id INTEGER PRIMARY KEY)");
    live.adapter.exec("DETACH DATABASE foreign_db");
    const foreignSqliteArchive = buildSignedArchive({
      "data.sqlite": fs.readFileSync(foreignDbPath),
    });

    const badTarChecksum = Buffer.from(zlib.gunzipSync(validArchive));
    badTarChecksum[10] ^= 0xff;
    const corruptChecksumTar = zlib.gzipSync(badTarChecksum);

    const manifestMissingEntry = buildTarGz([
      {
        name: "manifest.json",
        data: Buffer.from(
          JSON.stringify({
            format: "regent-backup",
            version: 1,
            files: {
              "data.sqlite": { size: srcDbBytes.length, sha256: "0".repeat(64) },
              "credentials.key": { size: 1, sha256: "0".repeat(64) },
            },
          }),
        ),
      },
      { name: "data.sqlite", data: srcDbBytes },
    ]);

    const newerSchemaArchive = buildSignedArchive(
      { "data.sqlite": srcDbBytes },
      { schemaVersion: 999 },
    );

    const badCases = [
      Buffer.alloc(0),
      Buffer.from("plain text garbage"),
      zlib.gzipSync(Buffer.from("not a tar archive")),
      corruptChecksumTar,
      foreignTar,
      traversalTar,
      wrongFormat,
      newerSchemaArchive,
      manifestMissingEntry,
      tamperedChecksum,
      nonSqliteDb,
      foreignSqliteArchive,
      mismatchedKeyArchive,
      corruptKeyArchive,
    ];

    await expect(live.archive.restoreBackupArchive(corruptChecksumTar)).rejects.toThrow(
      "Invalid tar header checksum",
    );
    await expect(live.archive.restoreBackupArchive(traversalTar)).rejects.toThrow(
      "Unrecognized tar entry",
    );

    for (const bad of badCases) {
      await expect(live.archive.restoreBackupArchive(bad)).rejects.toThrow(
        live.archive.BackupArchiveError,
      );
    }

    const conns = await live.db.getProviderConnections();
    expect(conns.map((c) => c.name)).toEqual(["Live Untouched"]);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-untouched-01");

    const backupsDir = path.join(liveDir, "db", "backups");
    const preRestoreDirs = fs.existsSync(backupsDir)
      ? fs.readdirSync(backupsDir).filter((name) => name.startsWith("pre-restore-"))
      : [];
    expect(preRestoreDirs).toEqual([]);

    expect(validArchive.length).toBeGreaterThan(0);
  });

  it("backs up an env-keyed instance and restores it into an empty file-keyed instance", async () => {
    const sourceDir = makeTempDir("regent-bak-env-src-");
    const targetDir = makeTempDir("regent-bak-env-dst-");
    const envKey = crypto.randomBytes(32).toString("base64");

    const src = await bootIn(sourceDir, { CREDENTIALS_KEY: envKey });
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Env Keyed",
      apiKey: "sk-live-FAKE-env-keyed-01",
    });
    expect(fs.existsSync(path.join(sourceDir, "credentials.key"))).toBe(false);

    const archiveBuf = await src.archive.createBackupArchive();

    const dst = await bootIn(targetDir);
    await dst.archive.restoreBackupArchive(archiveBuf);
    const conns = await dst.db.getProviderConnections();
    expect(conns).toHaveLength(1);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-env-keyed-01");
  });

  it("preserves credentials.key.previous and refuses env-key mismatch on restore", async () => {
    const sourceDir = makeTempDir("regent-bak-prev-src-");
    const targetDir = makeTempDir("regent-bak-prev-dst-");
    const prevKey = crypto.randomBytes(32).toString("base64");

    const src = await bootIn(sourceDir);
    fs.writeFileSync(path.join(sourceDir, "credentials.key.previous"), `${prevKey}\n`, {
      mode: 0o600,
    });
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Rotated",
      apiKey: "sk-live-FAKE-rotated-01",
    });
    const archiveBuf = await src.archive.createBackupArchive();

    const wrongEnvTarget = makeTempDir("regent-bak-wrong-env-");
    const envBoot = await bootIn(wrongEnvTarget, {
      CREDENTIALS_KEY: crypto.randomBytes(32).toString("base64"),
    });
    await expect(envBoot.archive.restoreBackupArchive(archiveBuf)).rejects.toThrow(
      envBoot.archive.BackupArchiveError,
    );

    const dst = await bootIn(targetDir);
    await dst.archive.restoreBackupArchive(archiveBuf);
    expect(fs.readFileSync(path.join(targetDir, "credentials.key.previous"), "utf8")).toBe(
      `${prevKey}\n`,
    );
  });

  it("prefers CREDENTIALS_KEY over a stale credentials.key file and archives CREDENTIALS_KEY_PREVIOUS", async () => {
    const sourceDir = makeTempDir("regent-bak-env-prec-src-");
    const targetDir = makeTempDir("regent-bak-env-prec-dst-");
    const staleFileKey = crypto.randomBytes(32).toString("base64");
    const envKey = crypto.randomBytes(32).toString("base64");
    const envPrevKey = crypto.randomBytes(32).toString("base64");

    fs.writeFileSync(path.join(sourceDir, "credentials.key"), `${staleFileKey}\n`, { mode: 0o600 });
    const src = await bootIn(sourceDir, { CREDENTIALS_KEY: envKey });
    process.env.CREDENTIALS_KEY_PREVIOUS = envPrevKey;
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Env Wins",
      apiKey: "sk-live-FAKE-env-wins-01",
    });

    const archiveBuf = await src.archive.createBackupArchive();

    const dst = await bootIn(targetDir);
    await dst.archive.restoreBackupArchive(archiveBuf);
    const conns = await dst.db.getProviderConnections();
    expect(conns).toHaveLength(1);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-env-wins-01");
    expect(fs.readFileSync(path.join(targetDir, "credentials.key.previous"), "utf8")).toContain(
      envPrevKey,
    );
  });

  it("does not write credentials.key or credentials.key.previous to disk when restoring into a CREDENTIALS_KEY env instance", async () => {
    const sourceDir = makeTempDir("regent-bak-nofile-src-");
    const targetDir = makeTempDir("regent-bak-nofile-dst-");
    const envKey = crypto.randomBytes(32).toString("base64");
    const prevKey = crypto.randomBytes(32).toString("base64");

    const src = await bootIn(sourceDir, { CREDENTIALS_KEY: envKey });
    process.env.CREDENTIALS_KEY_PREVIOUS = prevKey;
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Env Target",
      apiKey: "sk-live-FAKE-env-target-01",
    });
    const archiveBuf = await src.archive.createBackupArchive();

    const dst = await bootIn(targetDir, { CREDENTIALS_KEY: envKey });
    await dst.archive.restoreBackupArchive(archiveBuf);
    expect(fs.existsSync(path.join(targetDir, "credentials.key"))).toBe(false);
    expect(fs.existsSync(path.join(targetDir, "credentials.key.previous"))).toBe(false);
    const conns = await dst.db.getProviderConnections();
    expect(conns).toHaveLength(1);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-env-target-01");
  });

  it("validates against the restored keyring rather than a live credentials.key.previous that restore deletes", async () => {
    const sourceDir = makeTempDir("regent-bak-liveprev-src-");
    const targetDir = makeTempDir("regent-bak-liveprev-dst-");
    const keyA = crypto.randomBytes(32).toString("base64");
    const keyB = crypto.randomBytes(32).toString("base64");

    const src = await bootIn(sourceDir, { CREDENTIALS_KEY: keyA });
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Needs A",
      apiKey: "sk-live-FAKE-needs-a-01",
    });
    const srcDbBytes = fs.readFileSync(path.join(sourceDir, "db", "data.sqlite"));
    const archiveWithoutPrev = buildSignedArchive({
      "data.sqlite": srcDbBytes,
      "credentials.key": `${keyB}\n`,
    });

    const dst = await bootIn(targetDir);
    fs.writeFileSync(path.join(targetDir, "credentials.key.previous"), `${keyA}\n`, {
      mode: 0o600,
    });
    await expect(dst.archive.restoreBackupArchive(archiveWithoutPrev)).rejects.toThrow(
      dst.archive.BackupArchiveError,
    );
  });

  it("creates and restores a backup archive using the sql.js adapter", async () => {
    const sourceDir = makeTempDir("regent-bak-sqljs-src-");
    const targetDir = makeTempDir("regent-bak-sqljs-dst-");

    async function bootSqlJs(dir) {
      closeActiveDb();
      process.env.DATA_DIR = dir;
      delete process.env.CREDENTIALS_KEY;
      delete process.env.CREDENTIALS_KEY_PREVIOUS;
      vi.resetModules();
      const { createSqlJsAdapter } = await import("@/lib/db/adapters/sqljsAdapter.js");
      const { ensureDirs, DATA_FILE } = await import("@/lib/db/paths.js");
      const { runMigrationOnce } = await import("@/lib/db/migrate.js");
      ensureDirs();
      const adapter = await createSqlJsAdapter(DATA_FILE);
      await runMigrationOnce(adapter);
      if (global._dbAdapter) {
        global._dbAdapter.instance = adapter;
        global._dbAdapter.initPromise = Promise.resolve(adapter);
        global._dbAdapter.logged = true;
      } else {
        global._dbAdapter = {
          instance: adapter,
          initPromise: Promise.resolve(adapter),
          logged: true,
        };
      }
      const db = await import("@/lib/db/index.js");
      const archive = await import("@/lib/db/archive.js");
      return { adapter, db, archive };
    }

    const src = await bootSqlJs(sourceDir);
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "SqlJs Conn",
      apiKey: "sk-live-FAKE-sqljs-01",
    });
    const archiveBuf = await src.archive.createBackupArchive();

    const dst = await bootSqlJs(targetDir);
    const res = await dst.archive.restoreBackupArchive(archiveBuf);
    expect(res).toEqual({ restored: true });

    const reopened = await bootIn(targetDir);
    const conns = await reopened.db.getProviderConnections();
    expect(conns).toHaveLength(1);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-sqljs-01");
  });
});
