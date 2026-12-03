import { beforeEach, describe, it, expect, vi } from "vite-plus/test";
import { getProviderConnections, getProviderConnectionById } from "@/lib/db/index.js";
import { GET as usageGET } from "@/app/api/usage/[connectionId]/route.js";
import { GET, POST } from "@/app/v0/management/[endpoint]/route.js";

vi.mock("@/lib/db/index.js", () => ({ getProviderConnections: vi.fn(), getProviderConnectionById: vi.fn() }));
vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({ GET: vi.fn() }));

const KEY = "test-mgmt-key";
const req = (method, endpoint, { key = KEY, body } = {}) => [
  new Request(`http://localhost/v0/management/${endpoint}`, {
    method,
    headers: key ? { authorization: `Bearer ${key}` } : {},
    ...(body && { body: JSON.stringify(body) }),
  }),
  { params: Promise.resolve({ endpoint }) },
];

describe("v0 management hub", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.REGENT_MANAGEMENT_KEY = KEY;
  });

  it("rejects a missing or wrong key", async () => {
    expect((await GET(...req("GET", "auth-files", { key: null }))).status).toBe(401);
    expect((await POST(...req("POST", "api-call", { key: "nope", body: {} }))).status).toBe(401);
    delete process.env.REGENT_MANAGEMENT_KEY;
    expect((await GET(...req("GET", "auth-files"))).status).toBe(401);
  });

  it("lists Kiro, Claude Code, and Antigravity accounts as claude auth files, prefixed by provider", async () => {
    getProviderConnections.mockImplementation(async ({ provider }) =>
      provider === "kiro"
        ? [
            { id: "k1", name: "a@b.c (google)", email: "a@b.c", isActive: true },
            { id: "k2", email: "a@b.c", isActive: false },
            { id: "k3", authType: "api_key", isActive: true },
            { id: "k4", authType: "oauth", isActive: true },
          ]
        : provider === "claude"
          ? [{ id: "c1", email: "max@example.com", authType: "oauth", isActive: true }]
          : provider === "antigravity"
            ? [{ id: "ag1", email: "dev@gmail.com", authType: "oauth", isActive: true }]
            : [],
    );
    const res = await GET(...req("GET", "auth-files"));
    const file = (id, email, disabled) => ({ id, auth_index: id, provider: "claude", email, disabled });
    expect(await res.json()).toEqual({
      files: [
        file("k1", "Kiro · a@b.c (google)", false),
        file("k2", "Kiro · a@b.c", true),
        file("k3", "Kiro · API Key", false),
        file("k4", "Kiro · OAuth Account", false),
        file("c1", "Claude · max@example.com", false),
        file("ag1", "Antigravity · dev@gmail.com", false),
      ],
    });
    expect(getProviderConnections).toHaveBeenCalledTimes(3);
  });

  it("answers api-call for a Claude Code account in Anthropic's usage shape", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "c1", provider: "claude" });
    usageGET.mockResolvedValue(
      Response.json({
        plan: "Claude Code",
        extraUsage: { is_enabled: false },
        quotas: {
          "session (5h)": { used: 12, total: 100, resetAt: "2026-11-20T08:00:00.000Z" },
          "weekly (7d)": { used: 40, total: 100, resetAt: "2026-11-25T00:00:00.000Z" },
          "weekly fable (7d)": { used: 55, total: 100, resetAt: "2026-11-25T00:00:00.000Z" },
        },
      }),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "c1" } }))).json();
    expect(out.status_code).toBe(200);
    // Per-model windows go in limits[] (weekly_scoped): T3 builds model bars only from those.
    expect(JSON.parse(out.body)).toEqual({
      five_hour: { utilization: 12, resets_at: "2026-11-20T08:00:00.000Z" },
      seven_day: { utilization: 40, resets_at: "2026-11-25T00:00:00.000Z" },
      extra_usage: { is_enabled: false },
      limits: [
        {
          kind: "weekly_scoped",
          percent: 55,
          resets_at: "2026-11-25T00:00:00.000Z",
          scope: { model: { display_name: "Fable" } },
        },
      ],
    });
  });

  it("reports a Claude account whose usage can't be read", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "c1", provider: "claude" });
    usageGET.mockResolvedValue(Response.json({ message: "Claude connected. Unable to fetch usage: timeout" }));
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "c1" } }))).json();
    expect(out.status_code).toBe(502);
    expect(JSON.parse(out.body).error).toContain("Unable to fetch usage");
  });

  it("reports a failed usage request even when it carries quotas", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "c1", provider: "claude" });
    usageGET.mockResolvedValue(
      Response.json(
        {
          error: "Credential refresh failed: invalid_grant",
          quotas: { "session (5h)": { used: 1, total: 100, resetAt: null } },
        },
        { status: 401 },
      ),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "c1" } }))).json();
    expect(out.status_code).toBe(502);
    expect(JSON.parse(out.body).error).toContain("Credential refresh failed");
  });

  it.each(["openrouter", "toString", "constructor"])(
    "refuses accounts of other providers (%s)",
    async (provider) => {
      getProviderConnectionById.mockResolvedValue({ id: "o1", provider });
      const out = await (
        await POST(...req("POST", "api-call", { body: { auth_index: "o1" } }))
      ).json();
      expect(out.status_code).toBe(502);
      expect(usageGET).not.toHaveBeenCalled();
    },
  );

  it("answers api-call locally with a JSON-string body", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "k1", provider: "kiro" });
    usageGET.mockResolvedValue(
      Response.json({
        quotas: {
          credit_freetrial: { used: 1, total: 50, resetAt: null },
          credit: { used: 42, total: 100, resetAt: "2026-12-01T00:00:00.000Z" },
        },
      }),
    );
    const res = await POST(...req("POST", "api-call", { body: { auth_index: "k1", method: "GET", url: "https://api.anthropic.com/api/oauth/usage" } }));
    const out = await res.json();
    expect(out.status_code).toBe(200);
    expect(typeof out.body).toBe("string");
    expect(JSON.parse(out.body)).toEqual({
      five_hour: null,
      seven_day: { utilization: 42, resets_at: "2026-12-01T00:00:00.000Z" },
    });
  });

  it("returns non-2xx status_code when usage can't be read", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "k1", provider: "kiro" });
    usageGET.mockResolvedValue(Response.json({ message: "Kiro quota API rejected the current token.", quotas: {} }));
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "k1" } }))).json();
    expect(out.status_code).toBe(502);
  });

  it("names the quota keys when no pool has a limit", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "k1", provider: "kiro" });
    usageGET.mockResolvedValue(Response.json({ quotas: { credit: { used: 0, total: 0 } } }));
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "k1" } }))).json();
    expect(out.status_code).toBe(502);
    expect(JSON.parse(out.body).error).toContain("quotas: credit");
  });

  it("answers api-call for an Antigravity paid account with 5h, weekly, and per-family limits", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "ag1", provider: "antigravity" });
    usageGET.mockResolvedValue(
      Response.json({
        plan: "Google AI Pro",
        quotas: {
          gemini_session: { used: 100, total: 1000, resetAt: "2026-12-03T18:00:00.000Z", remainingPercentage: 90 },
          gemini_weekly: { used: 250, total: 1000, resetAt: "2026-12-10T00:00:00.000Z", remainingPercentage: 75 },
          gemini_argon_weekly: { used: 570, total: 1000, resetAt: "2026-12-09T08:00:00.000Z", remainingPercentage: 43 },
          claude_gpt_session: { used: 400, total: 1000, resetAt: "2026-12-03T17:00:00.000Z", remainingPercentage: 60 },
          claude_gpt_weekly: { used: 807, total: 1000, resetAt: "2026-12-08T12:00:00.000Z", remainingPercentage: 19.3 },
        },
      }),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "ag1" } }))).json();
    expect(out.status_code).toBe(200);
    expect(JSON.parse(out.body)).toEqual({
      five_hour: { utilization: 40, resets_at: "2026-12-03T17:00:00.000Z" },
      seven_day: { utilization: 80.7, resets_at: "2026-12-08T12:00:00.000Z" },
      limits: [
        { kind: "weekly_scoped", percent: 10, resets_at: "2026-12-03T18:00:00.000Z", scope: { model: { display_name: "Gemini (5h)" } } },
        { kind: "weekly_scoped", percent: 25, resets_at: "2026-12-10T00:00:00.000Z", scope: { model: { display_name: "Gemini (Weekly)" } } },
        { kind: "weekly_scoped", percent: 57, resets_at: "2026-12-09T08:00:00.000Z", scope: { model: { display_name: "Gemini 4 Argon (Weekly)" } } },
        { kind: "weekly_scoped", percent: 40, resets_at: "2026-12-03T17:00:00.000Z", scope: { model: { display_name: "Claude & GPT (5h)" } } },
        { kind: "weekly_scoped", percent: 80.7, resets_at: "2026-12-08T12:00:00.000Z", scope: { model: { display_name: "Claude & GPT (Weekly)" } } },
      ],
    });
  });

  it("answers api-call for an Antigravity free-tier account with weekly quotas only", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "ag1", provider: "antigravity" });
    usageGET.mockResolvedValue(
      Response.json({
        plan: "Starter",
        quotas: {
          gemini_weekly: { used: 0, total: 1000, resetAt: "2026-12-10T00:00:00.000Z", remainingPercentage: 100 },
          claude_gpt_weekly: { used: 1000, total: 1000, resetAt: "2026-12-08T12:00:00.000Z", remainingPercentage: 0 },
        },
      }),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "ag1" } }))).json();
    expect(out.status_code).toBe(200);
    expect(JSON.parse(out.body)).toEqual({
      five_hour: null,
      seven_day: { utilization: 100, resets_at: "2026-12-08T12:00:00.000Z" },
      limits: [
        { kind: "weekly_scoped", percent: 0, resets_at: "2026-12-10T00:00:00.000Z", scope: { model: { display_name: "Gemini (Weekly)" } } },
        { kind: "weekly_scoped", percent: 100, resets_at: "2026-12-08T12:00:00.000Z", scope: { model: { display_name: "Claude & GPT (Weekly)" } } },
      ],
    });
  });

  it("falls back to per-model Antigravity quotas when summary buckets are absent", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "ag1", provider: "antigravity" });
    usageGET.mockResolvedValue(
      Response.json({
        plan: "Pro",
        quotas: {
          "gemini-3.8-flash-high": { used: 150, total: 1000, resetAt: "2026-12-03T19:00:00.000Z", remainingPercentage: 85 },
          "gemini-4-argon-high": { used: 570, total: 1000, resetAt: "2026-12-03T20:00:00.000Z", remainingPercentage: 43 },
          "claude-sonnet-4-6": { used: 290, total: 1000, resetAt: "2026-12-03T18:00:00.000Z", remainingPercentage: 71 },
        },
      }),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "ag1" } }))).json();
    expect(out.status_code).toBe(200);
    expect(JSON.parse(out.body)).toEqual({
      five_hour: { utilization: 57, resets_at: "2026-12-03T20:00:00.000Z" },
      seven_day: null,
      limits: [
        { kind: "weekly_scoped", percent: 15, resets_at: "2026-12-03T19:00:00.000Z", scope: { model: { display_name: "Gemini (5h)" } } },
        { kind: "weekly_scoped", percent: 57, resets_at: "2026-12-03T20:00:00.000Z", scope: { model: { display_name: "Gemini 4 Argon (5h)" } } },
        { kind: "weekly_scoped", percent: 29, resets_at: "2026-12-03T18:00:00.000Z", scope: { model: { display_name: "Claude & GPT (5h)" } } },
      ],
    });
  });

  it("does not duplicate an exhausted Antigravity weekly limit as a 5h session bucket", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "ag1", provider: "antigravity" });
    usageGET.mockResolvedValue(
      Response.json({
        quotas: {
          "gemini-3.8-flash-high": { used: 1000, total: 1000, resetAt: "2026-12-10T06:00:00.000Z", remainingPercentage: 0 },
          gemini_weekly: { used: 1000, total: 1000, resetAt: "2026-12-10T06:00:00.000Z", remainingPercentage: 0 },
        },
      }),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "ag1" } }))).json();
    expect(out.status_code).toBe(200);
    expect(JSON.parse(out.body)).toEqual({
      five_hour: null,
      seven_day: { utilization: 100, resets_at: "2026-12-10T06:00:00.000Z" },
      limits: [
        { kind: "weekly_scoped", percent: 100, resets_at: "2026-12-10T06:00:00.000Z", scope: { model: { display_name: "Gemini (Weekly)" } } },
      ],
    });
  });

  it("reports an Antigravity account whose usage can't be read", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "ag1", provider: "antigravity" });
    usageGET.mockResolvedValue(
      Response.json({ message: "Antigravity quota API access forbidden. Chat may still work.", quotas: {} }),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "ag1" } }))).json();
    expect(out.status_code).toBe(502);
    expect(JSON.parse(out.body).error).toContain("access forbidden");
  });
});
