import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vite-plus/test";

let tempDir;
let db;

const usage = (apiKey, model, prompt, completion, extra = {}) =>
  db.saveRequestUsage({
    provider: "openai",
    model,
    connectionId: "c1",
    apiKey,
    tokens: { prompt_tokens: prompt, completion_tokens: completion, ...extra },
    endpoint: "/v1/chat",
    status: "ok",
  });

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-breakdown-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  await usage("sk-alpha-aaaaaaaaaaaa", "gpt-4", 10, 5);
  await usage("sk-alpha-aaaaaaaaaaaa", "gpt-mini", 20, 10, { credits: 2 });
  await usage("sk-bravo-bbbbbbbbbbbb", "gpt-4", 40, 20);
  await usage(null, "gpt-mini", 1, 1);
});

afterAll(() => {
  delete process.env.DATA_DIR;
});

describe("getUsageBreakdown on rollups without per-key buckets", () => {
  async function rewriteToday(mutate) {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const adapter = await getAdapter();
    const row = adapter.get(`SELECT dateKey, data FROM usageDaily ORDER BY dateKey DESC LIMIT 1`);
    const original = row.data;
    const day = JSON.parse(original);
    mutate(day);
    adapter.run(`UPDATE usageDaily SET data = ? WHERE dateKey = ?`, [JSON.stringify(day), row.dateKey]);
    return () => adapter.run(`UPDATE usageDaily SET data = ? WHERE dateKey = ?`, [original, row.dateKey]);
  }

  it("counts per-model buckets under an unattributed key", async () => {
    const restore = await rewriteToday((day) => delete day.byApiKey);
    try {
      const b = await db.getUsageBreakdown("7d");
      expect(b.totals).toMatchObject({ requests: 4, promptTokens: 71 });
      expect(b.keys).toEqual([
        expect.objectContaining({ key: "unattributed", name: "Unattributed (older data)", requests: 4 }),
      ]);
      expect(b.models.map((m) => m.model).sort()).toEqual(["gpt-4", "gpt-mini"]);
    } finally {
      restore();
    }
  });

  it("falls back to the day totals when there are no buckets at all", async () => {
    const restore = await rewriteToday((day) => {
      delete day.byApiKey;
      delete day.byModel;
    });
    try {
      const b = await db.getUsageBreakdown("7d");
      expect(b.totals).toMatchObject({ requests: 4, promptTokens: 71 });
      expect(b.models).toEqual([expect.objectContaining({ model: "unknown", requests: 4 })]);
    } finally {
      restore();
    }
  });
});

describe.each(["today", "7d"])("getUsageBreakdown (%s)", (period) => {
  it("totals everything without a filter, and lists every model and key", async () => {
    const b = await db.getUsageBreakdown(period);
    expect(b.totals).toMatchObject({ requests: 4, promptTokens: 71, completionTokens: 36, credits: 2 });
    expect(b.chart.reduce((n, p) => n + p.requests, 0)).toBe(4);
    expect(b.chart.every((p) => typeof p.label === "string" && !p.label.includes("undefined"))).toBe(
      true,
    );
    expect(b.models.map((m) => [m.model, m.requests])).toEqual([
      ["gpt-4", 2],
      ["gpt-mini", 2],
    ]);
    expect(b.keys).toHaveLength(3);
    expect(b.keys.find((k) => k.key === "local-no-key")?.name).toBe("Local (no key)");
  });

  it("narrows totals and chart to a model, and lists only that model's keys", async () => {
    const b = await db.getUsageBreakdown(period, { model: "gpt-4" });
    expect(b.totals).toMatchObject({ requests: 2, promptTokens: 50, completionTokens: 25 });
    expect(b.chart.reduce((n, p) => n + p.promptTokens, 0)).toBe(50);
    expect(b.keys.map((k) => k.requests)).toEqual([1, 1]);
    expect(b.models).toHaveLength(2);
  });

  it("drills from a key into its models", async () => {
    const all = await db.getUsageBreakdown(period);
    const alpha = all.keys.find((k) => k.requests === 2);
    const b = await db.getUsageBreakdown(period, { key: alpha.key });
    expect(b.totals).toMatchObject({ requests: 2, promptTokens: 30, credits: 2 });
    expect(b.models.map((m) => m.model).sort()).toEqual(["gpt-4", "gpt-mini"]);

    const both = await db.getUsageBreakdown(period, { key: alpha.key, model: "gpt-mini" });
    expect(both.totals).toMatchObject({ requests: 1, promptTokens: 20, credits: 2 });
  });
});
