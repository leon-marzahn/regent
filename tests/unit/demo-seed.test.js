import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { getAdapter } from "@/lib/db/driver.js";
import { getMetaSync, setMetaSync } from "@/lib/db/helpers/metaStore.js";
import { startBackgroundTokenRefresh } from "@/sse/services/backgroundTokenRefresh.js";
import { isDemoMode } from "@/lib/demo/mode.js";
import {
  DEMO_API_KEYS,
  DEMO_META_SEEDED_KEY,
  DEMO_SEED_VERSION,
  DemoRefusedError,
  ensureDemoDatabase,
} from "@/lib/demo/seed.js";

function wipeAllTables(db) {
  const tables = db
    .all(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .map((row) => row.name);
  for (const table of tables) {
    if (table === "_meta") {
      db.run(`DELETE FROM _meta WHERE key = ?`, [DEMO_META_SEEDED_KEY]);
    } else {
      db.run(`DELETE FROM "${table}"`);
    }
  }
}

describe("isDemoMode", () => {
  it("recognizes 1 and true and rejects other values", () => {
    expect(isDemoMode({ REGENT_DEMO: "1" })).toBe(true);
    expect(isDemoMode({ REGENT_DEMO: "true" })).toBe(true);
    expect(isDemoMode({ REGENT_DEMO: " TRUE " })).toBe(true);
    expect(isDemoMode({ REGENT_DEMO: "0" })).toBe(false);
    expect(isDemoMode({ REGENT_DEMO: "false" })).toBe(false);
    expect(isDemoMode({ REGENT_DEMO: "" })).toBe(false);
    expect(isDemoMode({})).toBe(false);
  });
});

describe("ensureDemoDatabase", () => {
  let db;

  beforeEach(async () => {
    db = await getAdapter();
    wipeAllTables(db);
  });

  it("seeds an empty database with fake providers, keys, combos, and usage", async () => {
    const result = await ensureDemoDatabase(db, { now: Date.UTC(2026, 5, 1, 12, 0, 0) });

    expect(result.seeded).toBe(true);
    expect(result.verified).toBe(true);
    expect(getMetaSync(db, DEMO_META_SEEDED_KEY)).toBe(DEMO_SEED_VERSION);

    const connections = db.all(`SELECT id, provider, name FROM providerConnections`);
    expect(connections.length).toBeGreaterThanOrEqual(15);
    expect(connections.every((c) => c.id.startsWith("demo-conn-"))).toBe(true);

    const keys = db.all(`SELECT id, key, name FROM apiKeys ORDER BY id`);
    expect(keys.length).toBe(DEMO_API_KEYS.length);
    expect(keys.every((k) => k.key.startsWith("sk-regent-demo-"))).toBe(true);

    const combos = db.all(`SELECT name FROM combos`);
    expect(combos.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        "demo-fast",
        "demo-smart",
        "coding",
        "cheap-bulk",
        "subscriptions",
        "search-combo",
      ]),
    );

    const usageCount = db.get(`SELECT COUNT(*) AS c FROM usageHistory`).c;
    expect(usageCount).toBeGreaterThan(100);
  });

  it("verifies and skips re-seeding on a second boot against the same seeded database", async () => {
    const first = await ensureDemoDatabase(db, { now: Date.UTC(2026, 5, 1, 12, 0, 0) });
    const second = await ensureDemoDatabase(db, { now: Date.UTC(2026, 5, 2, 12, 0, 0) });

    expect(first.seeded).toBe(true);
    expect(second.seeded).toBe(false);
    expect(second.verified).toBe(true);
  });

  it("refuses to start when the database already holds a real provider connection", async () => {
    db.run(
      `INSERT INTO providerConnections(id, provider, authType, name, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?, ?)`,
      [
        "real-conn-1",
        "openai",
        "apikey",
        "Production OpenAI",
        "{}",
        "2026-01-01T00:00:00Z",
        "2026-01-01T00:00:00Z",
      ],
    );

    await expect(ensureDemoDatabase(db)).rejects.toThrow(DemoRefusedError);
    await expect(ensureDemoDatabase(db)).rejects.toThrow(/providerConnections/);
    expect(getMetaSync(db, DEMO_META_SEEDED_KEY, null)).toBeNull();
  });

  it("refuses to start when the database already holds an API key or settings row", async () => {
    db.run(
      `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      ["real-key-1", "sk-real-secret-key", "Prod", "m1", 1, "2026-01-01T00:00:00Z", 0, "[]"],
    );

    await expect(ensureDemoDatabase(db)).rejects.toThrow(DemoRefusedError);
    await expect(ensureDemoDatabase(db)).rejects.toThrow(/apiKeys/);
  });

  it("refuses to start if a seeded demo database is later modified with non-seeded data", async () => {
    await ensureDemoDatabase(db, { now: Date.UTC(2026, 5, 1, 12, 0, 0) });

    db.run(
      `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      ["injected-key", "sk-real-injected", "Injected", "m1", 1, "2026-01-01T00:00:00Z", 0, "[]"],
    );

    await expect(ensureDemoDatabase(db)).rejects.toThrow(DemoRefusedError);
    await expect(ensureDemoDatabase(db)).rejects.toThrow(/non-seeded data/);
  });

  it("refuses to start if _meta demoSeeded marker is forged on a non-seeded database", async () => {
    setMetaSync(db, DEMO_META_SEEDED_KEY, DEMO_SEED_VERSION);
    db.run(`INSERT INTO settings(id, data) VALUES(1, ?)`, [JSON.stringify({ password: "hash" })]);

    await expect(ensureDemoDatabase(db)).rejects.toThrow(DemoRefusedError);
  });
});

describe("backgroundTokenRefresh in demo mode", () => {
  const prevDemo = process.env.REGENT_DEMO;

  afterEach(() => {
    if (prevDemo === undefined) delete process.env.REGENT_DEMO;
    else process.env.REGENT_DEMO = prevDemo;
  });

  it("does not start background token refresh when REGENT_DEMO=1", () => {
    process.env.REGENT_DEMO = "1";
    expect(startBackgroundTokenRefresh()).toBe(false);
  });
});

describe("instrumentation register() in demo mode", () => {
  const prevDemo = process.env.REGENT_DEMO;
  const prevRuntime = process.env.NEXT_RUNTIME;

  afterEach(() => {
    if (prevDemo === undefined) delete process.env.REGENT_DEMO;
    else process.env.REGENT_DEMO = prevDemo;
    if (prevRuntime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = prevRuntime;
  });

  it("refuses boot via register() when the database already holds non-seeded data", async () => {
    const db = await getAdapter();
    wipeAllTables(db);
    db.run(
      `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      ["boot-real-key", "sk-real-boot-secret", "Prod", "m1", 1, "2026-01-01T00:00:00Z", 0, "[]"],
    );
    process.env.REGENT_DEMO = "1";
    process.env.NEXT_RUNTIME = "nodejs";

    const { register } = await import("@/instrumentation.js");
    await expect(register()).rejects.toThrow(DemoRefusedError);
  });
});
