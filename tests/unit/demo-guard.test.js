import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { DEMO_OUTBOUND_DISABLED_ERROR, DEMO_READ_ONLY_ERROR } from "@/lib/demo/guard.js";

const mocks = vi.hoisted(() => ({
  nextResponse: Symbol("next"),
  jsonResponse: vi.fn((body, init) => ({
    status: init?.status || 200,
    body,
  })),
  redirectResponse: vi.fn((url) => ({ status: 307, url: String(url) })),
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
  getConsistentMachineId: vi.fn(),
  verifyDashboardAuthToken: vi.fn(),
}));

vi.mock("next/server", () => ({
  NextResponse: {
    next: vi.fn(() => mocks.nextResponse),
    json: mocks.jsonResponse,
    redirect: mocks.redirectResponse,
  },
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  validateApiKey: mocks.validateApiKey,
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken: mocks.verifyDashboardAuthToken,
}));

process.env.ALLOWED_HOSTS = "demo.example.com";

const { proxy } = await import("../../src/dashboardGuard.js");

const PEER_TOKEN = "demo-peer-token";

function makeRequest(pathname, { method = "GET", headers = {}, body } = {}) {
  const normalized = new Headers({ host: "demo.example.com", ...headers });
  return {
    method,
    nextUrl: {
      pathname,
      searchParams: new URL(`https://demo.example.com${pathname}`).searchParams,
    },
    headers: normalized,
    cookies: { get: vi.fn(() => undefined) },
    url: `https://demo.example.com${pathname}`,
    json: async () => body,
  };
}

function makeLocalRequest(pathname, options = {}) {
  return makeRequest(pathname, {
    ...options,
    headers: {
      host: "localhost:20128",
      "x-9r-peer-token": PEER_TOKEN,
      "x-9r-real-ip": "127.0.0.1",
      ...options.headers,
    },
  });
}

describe("dashboardGuard in demo mode", () => {
  const prevDemo = process.env.REGENT_DEMO;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.REGENT_DEMO = "1";
    process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
  });

  afterEach(() => {
    if (prevDemo === undefined) delete process.env.REGENT_DEMO;
    else process.env.REGENT_DEMO = prevDemo;
  });

  it.each([
    ["POST", "/api/providers"],
    ["PUT", "/api/providers/demo-conn-openai-1"],
    ["PATCH", "/api/providers/demo-conn-openai-1/overrides"],
    ["DELETE", "/api/providers/demo-conn-openai-1"],
    ["POST", "/api/providers/validate"],
    ["POST", "/api/provider-nodes"],
    ["POST", "/api/keys"],
    ["PATCH", "/api/keys/demo-key-laptop"],
    ["DELETE", "/api/keys/demo-key-laptop"],
    ["PUT", "/api/keys/demo-key-laptop/plan"],
    ["POST", "/api/combos"],
    ["DELETE", "/api/combos/coding"],
    ["PATCH", "/api/settings"],
    ["POST", "/api/settings/database"],
    ["GET", "/api/settings/database"],
    ["PATCH", "/api/settings/updates"],
    ["POST", "/api/settings/notifications/test"],
    ["POST", "/api/tunnel/enable"],
    ["POST", "/api/tunnel/disable"],
    ["POST", "/api/tunnel/tailscale-enable"],
    ["POST", "/api/cli-tools/claude-settings"],
    ["GET", "/api/cli-tools/all-statuses"],
    ["POST", "/api/cli-tools/restore"],
    ["POST", "/api/budgets"],
    ["PUT", "/api/pricing/plans/default"],
    ["POST", "/api/proxy-pools"],
    ["POST", "/api/shutdown"],
    ["GET", "/api/shutdown"],
    ["GET", "/api/oauth/cursor/auto-import"],
    ["POST", "/api/oauth/codex/import-token"],
    ["GET", "/api/mcp/demo/sse"],
    ["POST", "/api/headroom/start"],
    ["POST", "/api/pxpipe/install"],
    ["POST", "/api/auth/reset-password"],
    ["GET", "/api/auth/oidc/start"],
    ["POST", "/api/translator/send"],
  ])("refuses %s %s with 403 and clear demo error", async (method, pathname) => {
    const res = await proxy(makeLocalRequest(pathname, { method }));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe(DEMO_READ_ONLY_ERROR);
    expect(res.body.code).toBe("DEMO_READ_ONLY");
  });

  it.each([
    "/dashboard",
    "/dashboard/providers",
    "/dashboard/usage",
    "/api/providers",
    "/api/keys",
    "/api/combos",
    "/api/settings",
    "/api/usage/stats",
    "/api/usage/history",
    "/api/usage/request-details",
    "/api/budgets",
    "/api/pricing/plans",
    "/api/proxy-pools",
    "/api/models",
    "/api/health",
  ])("allows read-only GET %s without login", async (pathname) => {
    const res = await proxy(makeRequest(pathname));
    expect(res).toBe(mocks.nextResponse);
  });

  it("redirects / to /dashboard in demo mode", async () => {
    const res = await proxy(makeRequest("/"));
    expect(res.status).toBe(307);
    expect(res.url).toContain("/dashboard");
  });

  it("returns canned responses for outbound-calling dashboard GET routes", async () => {
    const quota = await proxy(makeRequest("/api/usage/demo-conn-claude-1"));
    expect(quota.status).toBe(200);
    expect(quota.body.plan).toBe("Max 20x");

    const unknownQuota = await proxy(makeRequest("/api/usage/demo-conn-other"));
    expect(unknownQuota.status).toBe(200);
    expect(unknownQuota.body.plan).toBe("Demo");

    const providerModels = await proxy(makeRequest("/api/providers/demo-conn-openai-1/models"));
    expect(providerModels.status).toBe(200);
    expect(providerModels.body).toEqual({ models: [] });

    const kiloModels = await proxy(makeRequest("/api/providers/kilo/free-models"));
    expect(kiloModels.status).toBe(200);
    expect(kiloModels.body).toEqual({ models: [] });

    const tts = await proxy(makeRequest("/api/media-providers/tts/voices"));
    expect(tts.status).toBe(200);
    expect(tts.body).toEqual({ voices: [], models: [] });

    const tunnel = await proxy(makeRequest("/api/tunnel/status"));
    expect(tunnel.status).toBe(200);
    expect(tunnel.body.tunnel.enabled).toBe(false);

    const updates = await proxy(makeRequest("/api/settings/updates"));
    expect(updates.status).toBe(200);
    expect(updates.body.checkEnabled).toBe(false);

    const authStatus = await proxy(makeRequest("/api/auth/status"));
    expect(authStatus.status).toBe(200);
    expect(authStatus.body.demoMode).toBe(true);
    expect(authStatus.body.requireLogin).toBe(false);
  });

  it("still enforces DNS-rebinding Host check in demo mode", async () => {
    const res = await proxy(
      makeRequest("/api/providers", { headers: { host: "evil.example.net" } }),
    );
    expect(res.status).toBe(421);
  });

  it("still requires an API key for remote /v1 requests in demo mode", async () => {
    const unauth = await proxy(
      makeRequest("/v1/chat/completions", {
        method: "POST",
        body: { model: "demo-smart", messages: [{ role: "user", content: "hi" }] },
      }),
    );
    expect(unauth.status).toBe(401);

    mocks.validateApiKey.mockResolvedValue(true);
    const authed = await proxy(
      makeRequest("/v1/chat/completions", {
        method: "POST",
        headers: { authorization: "Bearer sk-regent-demo-laptop-0000000000" },
        body: { model: "demo-smart", messages: [{ role: "user", content: "hi" }] },
      }),
    );
    expect(authed.status).toBe(200);
    const json = await authed.json();
    expect(json.id).toBe("chatcmpl-demo");
    expect(json.model).toBe("demo-smart");
  });

  it("answers GET /v1/models from canned data and refuses outbound /v1 routes", async () => {
    const models = await proxy(makeLocalRequest("/v1/models"));
    expect(models.status).toBe(200);
    expect(models.headers.get("x-regent-demo")).toBe("1");
    const modelsJson = await models.json();
    expect(modelsJson.object).toBe("list");
    expect(modelsJson.data.length).toBeGreaterThan(0);

    const betaModels = await proxy(makeLocalRequest("/v1beta/models"));
    expect(betaModels.status).toBe(200);
    const betaJson = await betaModels.json();
    expect(betaJson.models.length).toBeGreaterThan(0);

    const videoPoll = await proxy(makeLocalRequest("/v1/videos/vid_123"));
    expect(videoPoll.status).toBe(403);
    expect(videoPoll.body.error).toBe(DEMO_OUTBOUND_DISABLED_ERROR);

    const search = await proxy(
      makeLocalRequest("/v1/search", { method: "POST", body: { query: "test" } }),
    );
    expect(search.status).toBe(403);
    expect(search.body.error).toBe(DEMO_OUTBOUND_DISABLED_ERROR);

    const webFetch = await proxy(
      makeLocalRequest("/v1/web/fetch", { method: "POST", body: { url: "https://example.com" } }),
    );
    expect(webFetch.status).toBe(403);
    expect(webFetch.body.error).toBe(DEMO_OUTBOUND_DISABLED_ERROR);
  });

  it("refuses SSRF, unknown API GETs, and outbound sub-routes by default", async () => {
    const ssrf = await proxy(
      makeRequest("/api/providers/suggested-models?url=http://169.254.169.254/&type=opencode-go"),
    );
    expect(ssrf.status).toBe(403);
    expect(ssrf.body.code).toBe("DEMO_READ_ONLY");

    const unknownApi = await proxy(makeRequest("/api/unknown-future-endpoint"));
    expect(unknownApi.status).toBe(403);
    expect(unknownApi.body.code).toBe("DEMO_READ_ONLY");

    const v0 = await proxy(makeRequest("/v0/management/usage"));
    expect(v0.status).toBe(403);
    expect(v0.body.code).toBe("DEMO_READ_ONLY");

    const codexReset = await proxy(makeRequest("/api/usage/demo-conn-codex-1/codex-reset-credits"));
    expect(codexReset.status).toBe(403);
    expect(codexReset.body.code).toBe("DEMO_READ_ONLY");

    const claudeReset = await proxy(makeRequest("/api/usage/demo-conn-claude-1/claude-reset"));
    expect(claudeReset.status).toBe(403);
    expect(claudeReset.body.code).toBe("DEMO_READ_ONLY");
  });

  it("answers same-origin Playground POST with canned response and refuses cross-origin", async () => {
    const crossOrigin = await proxy(
      makeRequest("/api/dashboard/chat/completions", {
        method: "POST",
        headers: { origin: "https://evil.example.net" },
        body: { model: "demo-smart", messages: [{ role: "user", content: "hi" }] },
      }),
    );
    expect(crossOrigin.status).toBe(403);

    const sameOrigin = await proxy(
      makeRequest("/api/dashboard/chat/completions", {
        method: "POST",
        headers: { origin: "https://demo.example.com" },
        body: { model: "demo-smart", messages: [{ role: "user", content: "hi" }] },
      }),
    );
    expect(sameOrigin.status).toBe(200);
    const json = await sameOrigin.json();
    expect(json.choices[0].message.content).toContain("Demo mode response");
  });

  it("answers OPTIONS preflight with 204 for allowed/canned paths and 403 for refused paths", async () => {
    const allowedLlm = await proxy(makeRequest("/v1/chat/completions", { method: "OPTIONS" }));
    expect(allowedLlm.status).toBe(204);

    const refusedLlm = await proxy(makeRequest("/v1/search", { method: "OPTIONS" }));
    expect(refusedLlm.status).toBe(403);

    const allowedApi = await proxy(makeRequest("/api/providers", { method: "OPTIONS" }));
    expect(allowedApi.status).toBe(204);

    const refusedApi = await proxy(
      makeRequest("/api/cli-tools/claude-settings", { method: "OPTIONS" }),
    );
    expect(refusedApi.status).toBe(403);
  });
});
