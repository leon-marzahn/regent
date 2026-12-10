import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { usageKeyRef } from "@/lib/db/helpers/usageKeyRef.js";

let tempDir;
const originalDataDir = process.env.DATA_DIR;
const originalAllowedHosts = process.env.ALLOWED_HOSTS;
let db;
let adapter;
let budgetsRepo;
let budgets;
let pricePlansRepo;
let apiKeysRepo;
let rotateLib;
let usageRoute;
let rotateRoute;
let guard;
let keyA;
let keyB;
let ipSeq = 0;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-rotate-"));
  process.env.DATA_DIR = tempDir;
  process.env.ALLOWED_HOSTS = "regent.example.com";
  delete global._dbAdapter;
  delete global._regentBudgetState;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  budgetsRepo = await import("@/lib/db/repos/budgetsRepo.js");
  budgets = await import("@/lib/budgets/index.js");
  pricePlansRepo = await import("@/lib/db/repos/pricePlansRepo.js");
  apiKeysRepo = await import("@/lib/db/repos/apiKeysRepo.js");
  rotateLib = await import("@/lib/customerView/rotate.js");
  usageRoute = await import("@/app/api/customer/usage/route.js");
  rotateRoute = await import("@/app/api/customer/rotate/route.js");
  guard = await import("@/dashboardGuard.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
});

afterAll(() => {
  try {
    global._dbAdapter?.instance?.close?.();
  } catch {}
  delete global._dbAdapter;
  delete global._regentBudgetState;
  fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  if (originalAllowedHosts === undefined) delete process.env.ALLOWED_HOSTS;
  else process.env.ALLOWED_HOSTS = originalAllowedHosts;
});

beforeEach(async () => {
  adapter.run("DELETE FROM usageHistory");
  adapter.run("DELETE FROM budgets");
  adapter.run("DELETE FROM apiKeyPlans");
  adapter.run("DELETE FROM pricePlans");
  adapter.run("DELETE FROM apiKeys");
  budgets.invalidateBudgetCache({ counters: true });
  rotateLib.resetRotationLimiter();
  await db.updateSettings({ customerViewEnabled: true, customerViewBlockedKeys: [] });
  keyA = await db.createApiKey("acme", "machine-fixture");
  keyB = await db.createApiKey("globex", "machine-fixture");
});

function seedUsage(apiKey, { cost = 2, model = "gpt-x" } = {}) {
  adapter.run(
    "INSERT INTO usageHistory(timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, charge, status, meta) VALUES(?, 'secret-provider', 'resolved-secret-model', 'conn-secret', ?, '/v1/chat/completions', 100, 10, ?, ?, 'ok', ?)",
    [
      new Date().toISOString(),
      usageKeyRef(adapter, apiKey),
      cost,
      cost,
      JSON.stringify({ traceId: "trace-secret", requestedModel: model }),
    ],
  );
}

function makeHeaders(key, { ip = `10.1.0.${++ipSeq}`, header, extra = {} } = {}) {
  process.env.NINEROUTER_PEER_TOKEN = "peer-token-fixture";
  const headers = new Headers({
    "x-9r-peer-token": "peer-token-fixture",
    "x-9r-real-ip": ip,
    host: "regent.example.com",
    ...extra,
  });
  if (header) headers.set("authorization", header);
  else if (key) headers.set("authorization", `Bearer ${key}`);
  return headers;
}

function postRotate(key, opts = {}) {
  const extra = opts.extra !== undefined ? opts.extra : { origin: "https://regent.example.com" };
  return rotateRoute.POST(
    new Request("https://regent.example.com/api/customer/rotate", {
      method: "POST",
      headers: makeHeaders(key, { ...opts, extra }),
    }),
  );
}

function getUsage(key, opts = {}) {
  return usageRoute.GET(
    new Request("https://regent.example.com/api/customer/usage", {
      headers: makeHeaders(key, opts),
    }),
  );
}

function v1ProxyRequest(key) {
  return {
    nextUrl: { pathname: "/v1/chat/completions", searchParams: new URLSearchParams() },
    headers: new Headers({
      host: "regent.example.com",
      authorization: `Bearer ${key}`,
    }),
    cookies: { get: () => undefined },
    url: "https://regent.example.com/v1/chat/completions",
  };
}

describe("POST /api/customer/rotate", () => {
  it("rotates the key in place, invalidates the old key on /v1 and usage, and keeps usage, budget, access, and plan", async () => {
    await db.updateApiKey(keyA.id, { access: { restricted: true, allow: ["gpt-x"] } });
    await budgetsRepo.setBudget(budgetsRepo.keyScope(keyA.id), {
      ...budgets.validateBudget({ spendLimit: 25, hardStop: true, period: "month" }).value,
    });
    await pricePlansRepo.setPricePlan("plan-pro", {
      name: "Pro",
      defaultMultiplier: 1.5,
      models: {},
    });
    await pricePlansRepo.setKeyPlanId(keyA.id, "plan-pro");
    budgets.invalidateBudgetCache({ counters: true });
    seedUsage(keyA.key, { cost: 6, model: "gpt-x" });

    const oldKey = keyA.key;
    const res = await postRotate(oldKey, { extra: { origin: "https://regent.example.com" } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["key"]);
    expect(typeof body.key).toBe("string");
    expect(body.key).not.toBe(oldKey);

    expect(await db.validateApiKey(oldKey)).toBe(false);
    expect(await db.validateApiKey(body.key)).toBe(true);
    expect((await guard.proxy(v1ProxyRequest(oldKey))).status).toBe(401);
    expect((await guard.proxy(v1ProxyRequest(body.key))).status).toBe(200);

    expect((await getUsage(oldKey)).status).toBe(401);
    const usageRes = await getUsage(body.key);
    expect(usageRes.status).toBe(200);
    const usageBody = await usageRes.json();
    expect(usageBody.key.name).toBe("acme");
    expect(usageBody.period.spend).toBe(6);
    expect(usageBody.period.requests).toBe(1);
    expect(usageBody.budget).toMatchObject({ spendLimit: 25, hardStop: true });

    const stored = await db.getApiKeyById(keyA.id);
    expect(stored.key).toBe(body.key);
    expect(stored.name).toBe("acme");
    expect(stored.access).toEqual({ restricted: true, allow: ["gpt-x"] });
    expect((await pricePlansRepo.getKeyPlanIds())[keyA.id]).toBe("plan-pro");
  });

  it("answers the identical 401 as usage for invalid, missing, inactive, excluded, or feature-off keys", async () => {
    const usage401 = await (await getUsage("sk-not-a-key")).text();
    const bodies = [];
    const check = async (res) => {
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe("Bearer");
      bodies.push(await res.text());
    };

    await check(await postRotate("sk-not-a-key"));
    await check(await postRotate(null));
    await check(await postRotate(null, { header: `Basic ${keyA.key}` }));

    await db.updateApiKey(keyA.id, { isActive: false });
    await check(await postRotate(keyA.key));
    await db.updateApiKey(keyA.id, { isActive: true });

    await db.updateSettings({ customerViewBlockedKeys: [keyA.id] });
    await check(await postRotate(keyA.key));

    await db.updateSettings({ customerViewEnabled: false, customerViewBlockedKeys: [] });
    await check(await postRotate(keyA.key));

    expect(new Set(bodies)).toEqual(new Set([usage401]));
    expect((await db.getApiKeyById(keyA.id)).key).toBe(keyA.key);
  });

  it("rotating key A never touches key B", async () => {
    seedUsage(keyB.key, { cost: 42, model: "model-b" });
    const res = await postRotate(keyA.key);
    expect(res.status).toBe(200);

    const storedB = await db.getApiKeyById(keyB.id);
    expect(storedB.key).toBe(keyB.key);
    expect(storedB.name).toBe("globex");
    expect(await db.validateApiKey(keyB.key)).toBe(true);
    const usageB = await (await getUsage(keyB.key)).json();
    expect(usageB.period.spend).toBe(42);
  });

  it("returns only the new key with no-store, no CORS, and never logs old or new keys", async () => {
    const logSpies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
    try {
      const oldKey = keyA.key;
      const res = await postRotate(oldKey);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("vary")).toBe("Authorization");
      expect(res.headers.get("access-control-allow-origin")).toBeNull();

      const text = await res.text();
      const body = JSON.parse(text);
      expect(Object.keys(body)).toEqual(["key"]);
      for (const secret of [oldKey, keyA.id, keyA.name, keyB.key, keyB.id]) {
        expect(text).not.toContain(secret);
      }

      const logged = logSpies.flatMap((s) => s.mock.calls.flat()).join(" ");
      expect(logged).not.toContain(oldKey);
      expect(logged).not.toContain(body.key);
    } finally {
      for (const s of logSpies) s.mockRestore();
    }
  });

  it("shares the customer IP failure bucket with usage", async () => {
    const ip = "203.0.113.41";
    for (let i = 0; i < 4; i++) expect((await getUsage("bad", { ip })).status).toBe(401);
    expect((await postRotate("bad", { ip })).status).toBe(401);

    const lockedRotate = await postRotate(keyA.key, { ip });
    expect(lockedRotate.status).toBe(429);
    expect(Number(lockedRotate.headers.get("retry-after"))).toBeGreaterThan(0);

    const lockedUsage = await getUsage(keyA.key, { ip });
    expect(lockedUsage.status).toBe(429);
    expect((await db.getApiKeyById(keyA.id)).key).toBe(keyA.key);
  });

  it("rate-limits successful rotations per key with 429 and Retry-After while leaving other keys unaffected", async () => {
    let currentKey = keyA.key;
    for (let i = 0; i < rotateLib.ROTATE_LIMIT; i++) {
      const res = await postRotate(currentKey);
      expect(res.status).toBe(200);
      currentKey = (await res.json()).key;
    }

    const limited = await postRotate(currentKey);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(limited.headers.get("cache-control")).toBe("no-store");
    expect(limited.headers.get("access-control-allow-origin")).toBeNull();
    expect(await db.validateApiKey(currentKey)).toBe(true);

    const otherKeyRes = await postRotate(keyB.key);
    expect(otherKeyRes.status).toBe(200);

    const afterWindow = await rotateLib.rotateCustomerKey(currentKey, {
      now: Date.now() + rotateLib.ROTATE_WINDOW_MS + 1000,
    });
    expect(afterWindow.status).toBe("ok");
  });

  it("rejects cross-origin requests, missing Origin without Sec-Fetch-Site same-origin, and exports only POST", async () => {
    expect(rotateRoute.GET).toBeUndefined();
    expect(rotateRoute.PUT).toBeUndefined();
    expect(rotateRoute.DELETE).toBeUndefined();
    expect(rotateRoute.PATCH).toBeUndefined();
    expect(rotateRoute.OPTIONS).toBeUndefined();

    for (const extra of [
      {},
      { "sec-fetch-site": "none" },
      { origin: "https://evil.example" },
      { origin: "null" },
      { origin: "javascript:alert(1)" },
      { "sec-fetch-site": "cross-site" },
    ]) {
      const res = await postRotate(keyA.key, { extra });
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect((await db.getApiKeyById(keyA.id)).key).toBe(keyA.key);
  });

  it("attributes in-flight /v1 handler usage, price plan charge, and budget to the rotated key", async () => {
    const { handleEmbeddings } = await import("@/sse/handlers/embeddings.js");
    await db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "openai-fixture",
      apiKey: "sk-upstream-fixture",
      isActive: true,
    });
    await pricePlansRepo.setPricePlan("plan-2x", {
      name: "Double",
      markupPercent: 100,
      minFee: 1,
      models: {},
    });
    await pricePlansRepo.setKeyPlanId(keyA.id, "plan-2x");
    const billing = await import("@/lib/billing/index.js");
    billing.invalidateBillingCache();
    await budgetsRepo.setBudget(budgetsRepo.keyScope(keyA.id), {
      ...budgets.validateBudget({ spendLimit: 50, hardStop: true, period: "month" }).value,
    });
    budgets.invalidateBudgetCache({ counters: true });

    const oldKey = keyA.key;
    let rotatedKey = null;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      const rotRes = await postRotate(oldKey);
      expect(rotRes.status).toBe(200);
      rotatedKey = (await rotRes.json()).key;
      return new Response(
        JSON.stringify({
          object: "list",
          data: [{ object: "embedding", index: 0, embedding: [0.1] }],
          model: "text-embedding-3-small",
          usage: { prompt_tokens: 1000, total_tokens: 1000 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    try {
      const embedReq = new Request("https://regent.example.com/v1/embeddings", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${oldKey}`,
        },
        body: JSON.stringify({ model: "openai/text-embedding-3-small", input: "hello" }),
      });
      const embedRes = await handleEmbeddings(embedReq);
      expect(embedRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 30));
    } finally {
      globalThis.fetch = origFetch;
      adapter.run("DELETE FROM providerConnections");
    }

    expect(rotatedKey).toBeTruthy();
    const row = adapter.get("SELECT apiKey, cost, charge FROM usageHistory LIMIT 1");
    expect(row.apiKey).toBe(`id:${keyA.id}`);
    expect(row.charge).toBeGreaterThanOrEqual(1);

    const usageBody = await (await getUsage(rotatedKey)).json();
    expect(usageBody.period.requests).toBe(1);
    expect(usageBody.period.spend).toBeCloseTo(row.charge, 6);
    expect(usageBody.budget.ratio).toBeGreaterThan(0);
  });

  it("warns once when client IP is unknown without locking callers out", async () => {
    const prevToken = process.env.NINEROUTER_PEER_TOKEN;
    delete process.env.NINEROUTER_PEER_TOKEN;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const req = (key) =>
        rotateRoute.POST(
          new Request("https://regent.example.com/api/customer/rotate", {
            method: "POST",
            headers: {
              host: "regent.example.com",
              origin: "https://regent.example.com",
              authorization: `Bearer ${key}`,
              "x-forwarded-for": "198.51.100.2",
            },
          }),
        );
      for (let i = 0; i < 6; i++) expect((await req("bad")).status).toBe(401);
      expect((await req(keyA.key)).status).toBe(200);
      expect(warnSpy.mock.calls.some((args) => String(args[0]).includes("client IP unknown"))).toBe(
        true,
      );
    } finally {
      warnSpy.mockRestore();
      if (prevToken !== undefined) process.env.NINEROUTER_PEER_TOKEN = prevToken;
    }
  });

  it("does not count a concurrent rotation race against the IP failure lockout", async () => {
    const ip = "203.0.113.99";
    const originalRotate = apiKeysRepo.rotateApiKey;
    const spy = vi.spyOn(apiKeysRepo, "rotateApiKey").mockResolvedValue(null);
    try {
      for (let i = 0; i < 6; i++) {
        const res = await postRotate(keyA.key, { ip });
        expect(res.status).toBe(401);
      }
    } finally {
      spy.mockRestore();
      expect(apiKeysRepo.rotateApiKey).toBe(originalRotate);
    }
    expect((await postRotate(keyA.key, { ip })).status).toBe(200);
  });

  it("rejects a stale currentKey during atomic rotation and handles missing machineId", async () => {
    const stale = await apiKeysRepo.rotateApiKey(keyA.id, "sk-stale-key", keyA.machineId);
    expect(stale).toBeNull();
    expect((await db.getApiKeyById(keyA.id)).key).toBe(keyA.key);

    expect(await apiKeysRepo.rotateApiKey("missing-id", "sk-any")).toBeNull();
    expect(await apiKeysRepo.rotateApiKey(keyA.id, "")).toBeNull();

    adapter.run("UPDATE apiKeys SET machineId = NULL WHERE id = ?", [keyA.id]);
    const rotated = await apiKeysRepo.rotateApiKey(keyA.id, keyA.key);
    expect(rotated).not.toBeNull();
    expect(rotated.key).not.toBe(keyA.key);
  });
});
