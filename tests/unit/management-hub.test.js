import { beforeEach, describe, it, expect, vi } from "vite-plus/test";
import { getProviderConnections, getProviderConnectionById } from "@/lib/db/index.js";
import { GET as usageGET } from "@/app/api/usage/[connectionId]/route.js";
import { GET, POST } from "@/app/v0/management/[endpoint]/route.js";

vi.mock("@/lib/db/index.js", () => ({ getProviderConnections: vi.fn(), getProviderConnectionById: vi.fn() }));
vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({ GET: vi.fn() }));

const KEY = "test-mgmt-key";
const mockConnections = (byProvider) =>
  getProviderConnections.mockImplementation(async ({ provider }) => byProvider[provider] ?? []);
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
    expect((await GET(...req("GET", "usage", { key: null }))).status).toBe(401);
    expect((await GET(...req("GET", "usage", { key: "nope" }))).status).toBe(401);
    expect((await POST(...req("POST", "api-call", { key: "nope", body: {} }))).status).toBe(401);
    delete process.env.REGENT_MANAGEMENT_KEY;
    expect((await GET(...req("GET", "auth-files"))).status).toBe(401);
    expect((await GET(...req("GET", "usage"))).status).toBe(401);
  });

  it("returns 404 for unknown endpoints", async () => {
    expect((await GET(...req("GET", "unknown"))).status).toBe(404);
    expect((await POST(...req("POST", "unknown", { body: {} }))).status).toBe(404);
  });

  it("lists Kiro, Claude Code, Antigravity, and Codex accounts as claude auth files, prefixed by provider", async () => {
    mockConnections({
      kiro: [
        { id: "k1", name: "a@b.c (google)", email: "a@b.c", isActive: true },
        { id: "k2", email: "a@b.c", isActive: false },
        { id: "k3", authType: "api_key", isActive: true },
        { id: "k4", authType: "oauth", isActive: true },
      ],
      claude: [{ id: "c1", email: "max@example.com", authType: "oauth", isActive: true }],
      antigravity: [{ id: "ag1", email: "dev@gmail.com", authType: "oauth", isActive: true }],
      codex: [
        { id: "cx1", name: "work", email: "work@openai.com", authType: "oauth", isActive: true },
        { id: "cx2", email: "paused@openai.com", authType: "oauth", isActive: false },
      ],
    });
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
        file("cx1", "Codex · work", false),
        file("cx2", "Codex · paused@openai.com", true),
      ],
    });
    expect(getProviderConnections).toHaveBeenCalledTimes(4);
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

  it.each(["kiro", "claude", "antigravity", "codex"])(
    "refuses disabled %s accounts without reading usage",
    async (provider) => {
      getProviderConnectionById.mockResolvedValue({ id: "d1", provider, isActive: false });
      const out = await (
        await POST(...req("POST", "api-call", { body: { auth_index: "d1" } }))
      ).json();
      expect(out.status_code).toBe(502);
      expect(JSON.parse(out.body)).toEqual({ error: "Account disabled" });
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

  it("answers api-call for a Codex account with 5h, weekly, review, and spark limits", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "cx1", provider: "codex" });
    usageGET.mockResolvedValue(
      Response.json({
        plan: "pro",
        quotas: {
          session: { used: 18, total: 100, remaining: 82, resetAt: "2026-12-08T06:00:00.000Z" },
          weekly: { used: 44, total: 100, remaining: 56, resetAt: "2026-12-14T00:00:00.000Z" },
          review_session: { used: 10, total: 100, remaining: 90, resetAt: "2026-12-08T05:00:00.000Z" },
          review_weekly: { used: 30, total: 100, remaining: 70, resetAt: "2026-12-14T00:00:00.000Z" },
          spark_session: { used: 22, total: 100, remaining: 78, resetAt: "2026-12-08T07:00:00.000Z" },
          spark_weekly: { used: 65, total: 100, remaining: 35, resetAt: "2026-12-15T00:00:00.000Z" },
        },
      }),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "cx1" } }))).json();
    expect(out.status_code).toBe(200);
    expect(JSON.parse(out.body)).toEqual({
      five_hour: { utilization: 18, resets_at: "2026-12-08T06:00:00.000Z" },
      seven_day: { utilization: 44, resets_at: "2026-12-14T00:00:00.000Z" },
      limits: [
        { kind: "weekly_scoped", percent: 10, resets_at: "2026-12-08T05:00:00.000Z", scope: { model: { display_name: "Review (5h)" } } },
        { kind: "weekly_scoped", percent: 30, resets_at: "2026-12-14T00:00:00.000Z", scope: { model: { display_name: "Review (Weekly)" } } },
        { kind: "weekly_scoped", percent: 22, resets_at: "2026-12-08T07:00:00.000Z", scope: { model: { display_name: "Spark (5h)" } } },
        { kind: "weekly_scoped", percent: 65, resets_at: "2026-12-15T00:00:00.000Z", scope: { model: { display_name: "Spark (Weekly)" } } },
      ],
    });
  });

  it("answers api-call for a Codex account with only main windows and omits limits", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "cx1", provider: "codex" });
    usageGET.mockResolvedValue(
      Response.json({
        plan: "plus",
        quotas: {
          weekly: { used: 72, total: 100, remaining: 28, resetAt: "2026-12-14T00:00:00.000Z" },
        },
      }),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "cx1" } }))).json();
    expect(out.status_code).toBe(200);
    expect(JSON.parse(out.body)).toEqual({
      five_hour: null,
      seven_day: { utilization: 72, resets_at: "2026-12-14T00:00:00.000Z" },
    });
  });

  it("reports a Codex account whose usage can't be read", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "cx1", provider: "codex" });
    usageGET.mockResolvedValue(
      Response.json({ message: "Codex connected. Usage API temporarily unavailable (503)." }),
    );
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "cx1" } }))).json();
    expect(out.status_code).toBe(502);
    expect(JSON.parse(out.body).error).toContain("temporarily unavailable");
  });

  it("names Codex quota keys when no usable window is present", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "cx1", provider: "codex" });
    usageGET.mockResolvedValue(Response.json({ quotas: {} }));
    const out = await (await POST(...req("POST", "api-call", { body: { auth_index: "cx1" } }))).json();
    expect(out.status_code).toBe(502);
    expect(JSON.parse(out.body).error).toContain("Codex usage unavailable (quotas: none)");
  });

  it("returns T3 http quota source accounts for Kiro, Claude, Antigravity, and Codex without leaking secrets", async () => {
    mockConnections({
      kiro: [
        {
          id: "k1",
          name: "a@b.c (google)",
          email: "a@b.c",
          isActive: true,
          accessToken: "secret-kiro-token",
          apiKey: "secret-kiro-key",
        },
      ],
      claude: [
        {
          id: "c1",
          email: "max@example.com",
          authType: "oauth",
          isActive: true,
          refreshToken: "secret-claude-refresh",
        },
      ],
      antigravity: [
        {
          id: "ag1",
          email: "dev@gmail.com",
          authType: "oauth",
          isActive: true,
          accessToken: "secret-ag-token",
        },
      ],
      codex: [
        {
          id: "cx1",
          name: "plus",
          email: "dev@openai.com",
          authType: "oauth",
          isActive: true,
          accessToken: "secret-codex-token",
          refreshToken: "secret-codex-refresh",
        },
      ],
    });

    usageGET.mockImplementation(async (_req, { params }) => {
      const { connectionId } = await params;
      if (connectionId === "k1") {
        return Response.json({
          quotas: {
            credit_freetrial: { used: 1, total: 50, resetAt: null },
            credit: { used: 42, total: 100, resetAt: "2026-12-01T00:00:00.000Z" },
          },
        });
      }
      if (connectionId === "c1") {
        return Response.json({
          quotas: {
            "session (5h)": { used: 12, total: 100, resetAt: "2026-11-20T08:00:00.000Z" },
            "weekly (7d)": { used: 40, total: 100, resetAt: "2026-11-25T00:00:00.000Z" },
            "weekly sonnet (7d)": { used: 55, total: 100, resetAt: null },
          },
        });
      }
      if (connectionId === "ag1") {
        return Response.json({
          quotas: {
            gemini_session: { used: 100, total: 1000, resetAt: "2026-12-03T18:00:00.000Z", remainingPercentage: 90 },
            gemini_weekly: { used: 250, total: 1000, resetAt: "2026-12-10T00:00:00.000Z", remainingPercentage: 75 },
            claude_gpt_weekly: { used: 807, total: 1000, resetAt: "2026-12-08T12:00:00.000Z", remainingPercentage: 19.3 },
          },
        });
      }
      if (connectionId === "cx1") {
        return Response.json({
          quotas: {
            session: { used: 18, total: 100, resetAt: "2026-12-08T06:00:00.000Z" },
            weekly: { used: 44, total: 100, resetAt: "2026-12-14T00:00:00.000Z" },
            review_session: { used: 10, total: 100, resetAt: "2026-12-08T05:00:00.000Z" },
            review_weekly: { used: 30, total: 100, resetAt: null },
            spark_session: { used: 22, total: 100, resetAt: "2026-12-08T07:00:00.000Z" },
            spark_weekly: { used: 65, total: 100, resetAt: "2026-12-15T00:00:00.000Z" },
          },
        });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    });

    const res = await GET(...req("GET", "usage"));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("secret-");
    expect(JSON.parse(text)).toEqual({
      version: 1,
      accounts: [
        {
          id: "k1",
          label: "Kiro · a@b.c (google)",
          windows: [
            {
              id: "monthly",
              kind: "monthly",
              label: "Monthly",
              usedPercent: 42,
              resetsAt: "2026-12-01T00:00:00.000Z",
            },
          ],
        },
        {
          id: "c1",
          label: "Claude · max@example.com",
          windows: [
            {
              id: "session",
              kind: "session",
              label: "Session (5h)",
              usedPercent: 12,
              resetsAt: "2026-11-20T08:00:00.000Z",
            },
            {
              id: "weekly",
              kind: "weekly",
              label: "Weekly (7d)",
              usedPercent: 40,
              resetsAt: "2026-11-25T00:00:00.000Z",
            },
            {
              id: "weekly-sonnet",
              kind: "weekly",
              label: "Sonnet (Weekly)",
              usedPercent: 55,
            },
          ],
        },
        {
          id: "ag1",
          label: "Antigravity · dev@gmail.com",
          windows: [
            {
              id: "gemini-session",
              kind: "session",
              label: "Gemini (5h)",
              usedPercent: 10,
              resetsAt: "2026-12-03T18:00:00.000Z",
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini (Weekly)",
              usedPercent: 25,
              resetsAt: "2026-12-10T00:00:00.000Z",
            },
            {
              id: "claude-gpt-weekly",
              kind: "weekly",
              label: "Claude & GPT (Weekly)",
              usedPercent: 80.7,
              resetsAt: "2026-12-08T12:00:00.000Z",
            },
          ],
        },
        {
          id: "cx1",
          label: "Codex · plus",
          windows: [
            {
              id: "session",
              kind: "session",
              label: "Session (5h)",
              usedPercent: 18,
              resetsAt: "2026-12-08T06:00:00.000Z",
            },
            {
              id: "weekly",
              kind: "weekly",
              label: "Weekly (7d)",
              usedPercent: 44,
              resetsAt: "2026-12-14T00:00:00.000Z",
            },
            {
              id: "review-session",
              kind: "session",
              label: "Review (5h)",
              usedPercent: 10,
              resetsAt: "2026-12-08T05:00:00.000Z",
            },
            {
              id: "review-weekly",
              kind: "weekly",
              label: "Review (Weekly)",
              usedPercent: 30,
            },
            {
              id: "spark-session",
              kind: "session",
              label: "Spark (5h)",
              usedPercent: 22,
              resetsAt: "2026-12-08T07:00:00.000Z",
            },
            {
              id: "spark-weekly",
              kind: "weekly",
              label: "Spark (Weekly)",
              usedPercent: 65,
              resetsAt: "2026-12-15T00:00:00.000Z",
            },
          ],
        },
      ],
    });
  });

  it("reports disabled and failing accounts with empty windows without breaking healthy ones", async () => {
    mockConnections({
      kiro: [
        { id: "k-disabled", email: "off@example.com", isActive: false },
        { id: "k-fail", email: "err@example.com", isActive: true },
      ],
      claude: [{ id: "c-throw", email: "boom@example.com", isActive: true }],
      antigravity: [{ id: "ag-ok", email: "ok@gmail.com", isActive: true }],
      codex: [
        { id: "cx-disabled", email: "off@openai.com", isActive: false },
        { id: "cx-fail", email: "err@openai.com", isActive: true },
      ],
    });

    usageGET.mockImplementation(async (_req, { params }) => {
      const { connectionId } = await params;
      if (connectionId === "k-fail") {
        return Response.json(
          { error: "Upstream token Bearer secret-xyz rejected" },
          { status: 502 },
        );
      }
      if (connectionId === "c-throw") {
        throw new Error("socket hang up secret-abc");
      }
      if (connectionId === "ag-ok") {
        return Response.json({
          quotas: {
            gemini_weekly: { used: 1200, total: 1000, resetAt: "not-a-date" },
          },
        });
      }
      if (connectionId === "cx-fail") {
        return Response.json(
          { error: "Codex token Bearer secret-cx rejected" },
          { status: 502 },
        );
      }
      throw new Error(`unexpected usage call for ${connectionId}`);
    });

    const res = await GET(...req("GET", "usage"));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("secret-");
    expect(JSON.parse(text)).toEqual({
      version: 1,
      accounts: [
        { id: "k-disabled", label: "Kiro · off@example.com", windows: [] },
        { id: "k-fail", label: "Kiro · err@example.com", windows: [] },
        { id: "c-throw", label: "Claude · boom@example.com", windows: [] },
        {
          id: "ag-ok",
          label: "Antigravity · ok@gmail.com",
          windows: [
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini (Weekly)",
              usedPercent: 100,
            },
          ],
        },
        { id: "cx-disabled", label: "Codex · off@openai.com", windows: [] },
        { id: "cx-fail", label: "Codex · err@openai.com", windows: [] },
      ],
    });
    expect(usageGET).toHaveBeenCalledTimes(4);
  });

  it("times out a hanging account read well under T3's 10s deadline without breaking healthy accounts", async () => {
    vi.useFakeTimers();
    try {
      mockConnections({
        kiro: [{ id: "k-hang", email: "slow@example.com", isActive: true }],
        claude: [{ id: "c-fast", email: "fast@example.com", isActive: true }],
      });

      usageGET.mockImplementation(async (_req, { params }) => {
        const { connectionId } = await params;
        if (connectionId === "k-hang") {
          return new Promise(() => {});
        }
        return Response.json({
          quotas: {
            "session (5h)": { used: 25, total: 100, resetAt: "2026-12-04T06:00:00.000Z" },
          },
        });
      });

      let settled = false;
      const pending = GET(...req("GET", "usage")).then((res) => {
        settled = true;
        return res;
      });

      await vi.advanceTimersByTimeAsync(8000);
      expect(settled).toBe(true);

      const res = await pending;
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        version: 1,
        accounts: [
          { id: "k-hang", label: "Kiro · slow@example.com", windows: [] },
          {
            id: "c-fast",
            label: "Claude · fast@example.com",
            windows: [
              {
                id: "session",
                kind: "session",
                label: "Session (5h)",
                usedPercent: 25,
                resetsAt: "2026-12-04T06:00:00.000Z",
              },
            ],
          },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps Claude scoped window ids unique when model names differ only by case or punctuation", async () => {
    mockConnections({
      claude: [{ id: "c1", email: "max@example.com", isActive: true }],
    });
    usageGET.mockResolvedValue(
      Response.json({
        quotas: {
          "weekly claude-4 (7d)": { used: 10, total: 100, resetAt: null },
          "weekly claude.4 (7d)": { used: 20, total: 100, resetAt: null },
          "weekly Claude-4 (7d)": { used: 30, total: 100, resetAt: null },
        },
      }),
    );

    const res = await GET(...req("GET", "usage"));
    const body = await res.json();
    const ids = body.accounts[0].windows.map((w) => w.id);
    expect(new Set(ids).size).toBe(3);
  });

  it("reports the same rounded Kiro percent in api-call and http usage", async () => {
    mockConnections({
      kiro: [{ id: "k1", email: "a@b.c", isActive: true }],
    });
    getProviderConnectionById.mockResolvedValue({ id: "k1", provider: "kiro" });
    usageGET.mockImplementation(async () =>
      Response.json({
        quotas: {
          credit: { used: 1, total: 3, resetAt: "2026-12-01T00:00:00.000Z" },
        },
      }),
    );

    const httpBody = await (await GET(...req("GET", "usage"))).json();
    const hubOut = await (await POST(...req("POST", "api-call", { body: { auth_index: "k1" } }))).json();
    const hubBody = JSON.parse(hubOut.body);

    expect(httpBody.accounts[0].windows[0].usedPercent).toBe(33.3);
    expect(hubBody.seven_day.utilization).toBe(33.3);
  });

  it("clamps out-of-range Claude used values and drops non-finite windows in both endpoints", async () => {
    mockConnections({
      claude: [{ id: "c1", email: "max@example.com", isActive: true }],
    });
    getProviderConnectionById.mockResolvedValue({ id: "c1", provider: "claude" });
    usageGET.mockImplementation(async () =>
      Response.json({
        quotas: {
          "session (5h)": { used: 140, total: 100, resetAt: "2026-12-04T06:00:00.000Z" },
          "weekly (7d)": { used: Number.NaN, total: 100, resetAt: null },
          "weekly sonnet (7d)": { used: -5, total: 100, resetAt: null },
        },
      }),
    );

    const httpBody = await (await GET(...req("GET", "usage"))).json();
    const hubOut = await (await POST(...req("POST", "api-call", { body: { auth_index: "c1" } }))).json();
    const hubBody = JSON.parse(hubOut.body);

    expect(httpBody.accounts[0].windows).toEqual([
      {
        id: "session",
        kind: "session",
        label: "Session (5h)",
        usedPercent: 100,
        resetsAt: "2026-12-04T06:00:00.000Z",
      },
      {
        id: "weekly-sonnet",
        kind: "weekly",
        label: "Sonnet (Weekly)",
        usedPercent: 0,
      },
    ]);
    expect(hubBody).toEqual({
      five_hour: { utilization: 100, resets_at: "2026-12-04T06:00:00.000Z" },
      seven_day: null,
      extra_usage: null,
      limits: [
        {
          kind: "weekly_scoped",
          percent: 0,
          resets_at: null,
          scope: { model: { display_name: "Sonnet" } },
        },
      ],
    });
  });
});
