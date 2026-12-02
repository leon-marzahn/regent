import { afterEach, beforeEach, describe, it, expect, vi } from "vite-plus/test";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");
const { claudePlanName, getClaudePlanName } = await import("../../open-sse/services/usage/claude.js");

const profile = (organization_type, rate_limit_tier) => ({
  ok: true,
  json: async () => ({ organization: { organization_type, rate_limit_tier } }),
});

describe("claudePlanName", () => {
  it("names the Max tier with its rate-limit multiplier", () => {
    expect(
      claudePlanName({
        organization: { organization_type: "claude_max", rate_limit_tier: "default_claude_max_20x" },
      }),
    ).toBe("Claude Max 20x");
    expect(
      claudePlanName({
        organization: { organization_type: "claude_max", rate_limit_tier: "default_claude_max_5x" },
      }),
    ).toBe("Claude Max 5x");
  });

  it("names Pro, Team and Enterprise organizations", () => {
    expect(claudePlanName({ organization: { organization_type: "claude_pro" } })).toBe("Claude Pro");
    expect(claudePlanName({ organization: { organization_type: "claude_team" } })).toBe("Claude Team");
    expect(claudePlanName({ organization: { organization_type: "claude_enterprise" } })).toBe(
      "Claude Enterprise",
    );
  });

  it("falls back to the account flags, then to the provider name", () => {
    expect(claudePlanName({ account: { has_claude_max: true } })).toBe("Claude Max");
    expect(claudePlanName({ account: { has_claude_pro: true } })).toBe("Claude Pro");
    expect(claudePlanName({ organization: { organization_type: "api" } })).toBe("Claude Code");
    expect(claudePlanName(null)).toBe("Claude Code");
  });
});

describe("getClaudePlanName", () => {
  beforeEach(() => {
    proxyAwareFetch.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the profile once and serves the plan from cache after that", async () => {
    proxyAwareFetch.mockResolvedValue(profile("claude_max", "default_claude_max_20x"));
    expect(await getClaudePlanName("tok-ok")).toBe("Claude Max 20x");
    expect(await getClaudePlanName("tok-ok")).toBe("Claude Max 20x");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch.mock.calls[0][1].headers.Authorization).toBe("Bearer tok-ok");
  });

  it("remembers a failed lookup so a token without profile access isn't asked every time", async () => {
    proxyAwareFetch.mockResolvedValue({ ok: false, status: 403 });
    expect(await getClaudePlanName("tok-403")).toBe("Claude Code");
    expect(await getClaudePlanName("tok-403")).toBe("Claude Code");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);

    proxyAwareFetch.mockRejectedValue(new Error("network down"));
    expect(await getClaudePlanName("tok-throws")).toBe("Claude Code");
  });

  it("aborts a slow profile call and remembers the fallback", async () => {
    vi.useFakeTimers();
    proxyAwareFetch.mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    );
    const plan = getClaudePlanName("tok-slow");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await plan).toBe("Claude Code");
    expect(proxyAwareFetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(await getClaudePlanName("tok-slow")).toBe("Claude Code");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });
});
