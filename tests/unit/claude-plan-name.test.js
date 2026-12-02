import { describe, it, expect } from "vite-plus/test";
import { claudePlanName } from "../../open-sse/services/usage/claude.js";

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
