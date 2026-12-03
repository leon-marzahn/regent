// CLIProxyAPI-compatible "hub" usage endpoints, so T3 Code's Usage page can show Kiro credits,
// Claude Code limits, and Antigravity quotas. Only the two calls T3 makes: GET auth-files and
// POST api-call (answered locally, never forwarded).
import { getProviderConnections, getProviderConnectionById } from "@/lib/db/index.js";
import { cliTokenMatches } from "@/lib/auth/cliToken";
import { GET as getConnectionUsage } from "@/app/api/usage/[connectionId]/route.js";

// Providers listed to T3, with the prefix that tells them apart there: T3 only accepts
// claude/codex auth files and shows nothing but `email`, so all appear as "claude".
const HUB_PROVIDERS = { kiro: "Kiro", claude: "Claude", antigravity: "Antigravity" };

// Separate from regent API keys. Unset = hub disabled (every request 401s).
function authorized(request) {
  const auth = request.headers.get("authorization") || "";
  return cliTokenMatches(
    auth.startsWith("Bearer ") ? auth.slice(7) : "",
    process.env.REGENT_MANAGEMENT_KEY,
  );
}

const unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });
const hubError = (message) =>
  Response.json({ status_code: 502, body: JSON.stringify({ error: message }) });
const hubOk = (body) => Response.json({ status_code: 200, body: JSON.stringify(body) });

// The label the dashboard's connection row shows (providers/[id]/ConnectionRow.js).
// displayName is set by some sign-in flows, not users.
const connectionLabel = (c) =>
  c.name?.trim() ||
  c.email?.trim() ||
  c.displayName?.trim() ||
  (c.authType === "oauth" ? "OAuth Account" : "API Key");

export async function GET(request, { params }) {
  if (!authorized(request)) return unauthorized();
  if ((await params).endpoint !== "auth-files")
    return Response.json({ error: "Not found" }, { status: 404 });
  const files = [];
  for (const [provider, prefix] of Object.entries(HUB_PROVIDERS)) {
    for (const c of await getProviderConnections({ provider })) {
      files.push({
        id: c.id,
        auth_index: c.id,
        provider: "claude",
        email: `${prefix} · ${connectionLabel(c)}`,
        disabled: c.isActive === false,
      });
    }
  }
  return Response.json({ files });
}

// Kiro's resourceType names the pool (e.g. "credit"), so take the first paid pool with a limit.
// ponytail: monthly credit pool shown as the 7-day bar; free-trial pool not reported.
function kiroUsageBody(usage) {
  const quotas = usage?.quotas || {};
  const q = Object.entries(quotas).find(([k, v]) => !k.endsWith("_freetrial") && v?.total > 0)?.[1];
  if (!q) {
    return {
      error:
        usage?.error ||
        usage?.message ||
        `Kiro usage unavailable (quotas: ${Object.keys(quotas).join(", ") || "none"})`,
    };
  }
  return {
    five_hour: null,
    seven_day: {
      utilization: Math.min(100, (q.used / q.total) * 100),
      resets_at: q.resetAt ?? null,
    },
  };
}

// Back to Anthropic's own /api/oauth/usage shape, which T3 reads: services/usage/claude.js
// names the windows "session (5h)", "weekly (7d)" and "weekly <model> (7d)", used = % used.
// T3 builds per-model bars only from limits[] entries of kind "weekly_scoped".
function claudeUsageBody(usage) {
  const quotas = usage?.quotas || {};
  const window = (q) => ({ utilization: q.used, resets_at: q.resetAt ?? null });
  const body = {
    five_hour: quotas["session (5h)"] ? window(quotas["session (5h)"]) : null,
    seven_day: quotas["weekly (7d)"] ? window(quotas["weekly (7d)"]) : null,
    extra_usage: usage?.extraUsage ?? null,
    limits: [],
  };
  for (const [key, q] of Object.entries(quotas)) {
    const model = /^weekly (.+) \(7d\)$/.exec(key)?.[1];
    if (!model) continue;
    body.limits.push({
      kind: "weekly_scoped",
      percent: q.used,
      resets_at: q.resetAt ?? null,
      scope: { model: { display_name: model.charAt(0).toUpperCase() + model.slice(1) } },
    });
  }
  if (!body.five_hour && !body.seven_day) {
    return { error: usage?.error || usage?.message || "Claude usage unavailable" };
  }
  return body;
}

function quotaPercentUsed(q) {
  if (!q || typeof q !== "object") return null;
  if (Number.isFinite(q.total) && q.total > 0 && Number.isFinite(q.used)) {
    return Math.min(100, Math.max(0, Math.round((q.used / q.total) * 1000) / 10));
  }
  if (Number.isFinite(q.remainingPercentage)) {
    return Math.min(100, Math.max(0, Math.round((100 - q.remainingPercentage) * 10) / 10));
  }
  return null;
}

function worstQuota(entries) {
  let worst = null;
  for (const q of entries) {
    const pct = quotaPercentUsed(q);
    if (pct === null) continue;
    const resetAt = q.resetAt ?? null;
    if (
      !worst ||
      pct > worst.utilization ||
      (pct === worst.utilization &&
        resetAt &&
        (!worst.resets_at || new Date(resetAt) < new Date(worst.resets_at)))
    ) {
      worst = { utilization: pct, resets_at: resetAt };
    }
  }
  return worst;
}

// Antigravity splits quotas across model families (Gemini, Gemini 4 Argon, Claude & GPT),
// each with optional 5h session and weekly buckets. Surface the most-used 5h / weekly pool
// on five_hour / seven_day, and expose every family bucket in limits[] (weekly_scoped).
function antigravityUsageBody(usage) {
  const quotas = usage?.quotas || {};
  const entries = Object.entries(quotas);

  const pickFallback = (predicate, weekly) => {
    const matched = entries.filter(([k]) => predicate(k)).map(([, q]) => q);
    const rep = worstQuota(matched);
    if (!rep) return null;
    if (weekly && rep.resets_at === (weekly.resetAt ?? null) && rep.utilization === 100) {
      return null;
    }
    return { used: rep.utilization, total: 100, resetAt: rep.resets_at };
  };

  const families = [
    {
      label: "Gemini",
      session:
        quotas.gemini_session ||
        pickFallback(
          (k) => k.startsWith("gemini-") && !k.includes("image") && !k.includes("argon"),
          quotas.gemini_weekly,
        ),
      weekly: quotas.gemini_weekly || null,
    },
    {
      label: "Gemini 4 Argon",
      session:
        quotas.gemini_argon_session ||
        (!quotas.gemini_argon_weekly
          ? pickFallback((k) => k.startsWith("gemini-") && k.includes("argon"), null)
          : null),
      weekly: quotas.gemini_argon_weekly || null,
    },
    {
      label: "Claude & GPT",
      session:
        quotas.claude_gpt_session ||
        pickFallback((k) => k.startsWith("claude-"), quotas.claude_gpt_weekly),
      weekly: quotas.claude_gpt_weekly || null,
    },
  ];

  if (!quotas.gemini_argon_session && !quotas.gemini_argon_weekly && families[1].session) {
    const argon = families[1].session;
    const argonPct = quotaPercentUsed(argon);
    const dup = [quotas.gemini_session, quotas.gemini_weekly].some(
      (g) => g && (g.resetAt ?? null) === (argon.resetAt ?? null) && quotaPercentUsed(g) === argonPct,
    );
    if (dup) families[1].session = null;
  }

  const sessions = [];
  const weeklies = [];
  const limits = [];

  for (const { label, session, weekly } of families) {
    if (session) {
      const pct = quotaPercentUsed(session);
      if (pct !== null) {
        sessions.push(session);
        limits.push({
          kind: "weekly_scoped",
          percent: pct,
          resets_at: session.resetAt ?? null,
          scope: { model: { display_name: `${label} (5h)` } },
        });
      }
    }
    if (weekly) {
      const pct = quotaPercentUsed(weekly);
      if (pct !== null) {
        weeklies.push(weekly);
        limits.push({
          kind: "weekly_scoped",
          percent: pct,
          resets_at: weekly.resetAt ?? null,
          scope: { model: { display_name: `${label} (Weekly)` } },
        });
      }
    }
  }

  const five_hour = worstQuota(sessions);
  const seven_day = worstQuota(weeklies);

  if (!five_hour && !seven_day) {
    return {
      error:
        usage?.error ||
        usage?.message ||
        `Antigravity usage unavailable (quotas: ${Object.keys(quotas).join(", ") || "none"})`,
    };
  }

  return { five_hour, seven_day, limits };
}

const USAGE_BUILDERS = {
  kiro: kiroUsageBody,
  claude: claudeUsageBody,
  antigravity: antigravityUsageBody,
};

export async function POST(request, { params }) {
  if (!authorized(request)) return unauthorized();
  if ((await params).endpoint !== "api-call")
    return Response.json({ error: "Not found" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const id = body?.auth_index;
  if (typeof id !== "string" || !id)
    return Response.json({ error: "auth_index required" }, { status: 400 });

  const conn = await getProviderConnectionById(id);
  if (!Object.hasOwn(HUB_PROVIDERS, conn?.provider ?? "")) return hubError("Unknown account");

  // Same path as the dashboard: token refresh, connection proxy, auth-expired retry.
  // Fresh request: T3's query string (e.g. ?force=1) must not reach the usage cache.
  const res = await getConnectionUsage(new Request("http://localhost/"), {
    params: Promise.resolve({ connectionId: id }),
  });
  const usage = await res.json().catch(() => null);
  const out = USAGE_BUILDERS[conn.provider](usage);
  if (!res.ok && !out.error) out.error = usage?.error || `Usage request failed (${res.status})`;
  return out.error ? hubError(out.error) : hubOk(out);
}
