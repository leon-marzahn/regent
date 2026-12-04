export const HUB_PROVIDERS = {
  kiro: "Kiro",
  claude: "Claude",
  antigravity: "Antigravity",
};

export function connectionLabel(connection) {
  return (
    connection.name?.trim() ||
    connection.email?.trim() ||
    connection.displayName?.trim() ||
    (connection.authType === "oauth" ? "OAuth Account" : "API Key")
  );
}

export function accountLabel(provider, connection) {
  return `${HUB_PROVIDERS[provider]} · ${connectionLabel(connection)}`;
}

function clampPercent(value) {
  return Math.min(100, Math.max(0, value));
}

function toIsoDateTime(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function uniqueWindowId(baseId, seenIds) {
  let candidate = baseId;
  let suffix = 2;
  while (seenIds.has(candidate)) {
    candidate = `${baseId}-${suffix}`;
    suffix += 1;
  }
  seenIds.add(candidate);
  return candidate;
}

function quotaPercentUsed(quota) {
  if (!quota || typeof quota !== "object") return null;
  if (Number.isFinite(quota.total) && quota.total > 0 && Number.isFinite(quota.used)) {
    return clampPercent(Math.round((quota.used / quota.total) * 1000) / 10);
  }
  if (Number.isFinite(quota.remainingPercentage)) {
    return clampPercent(Math.round((100 - quota.remainingPercentage) * 10) / 10);
  }
  return null;
}

function pickWorstWindow(windows) {
  let worst = null;
  for (const win of windows) {
    if (
      !worst ||
      win.usedPercent > worst.utilization ||
      (win.usedPercent === worst.utilization &&
        win.resetAt &&
        (!worst.resets_at || new Date(win.resetAt) < new Date(worst.resets_at)))
    ) {
      worst = { utilization: win.usedPercent, resets_at: win.resetAt };
    }
  }
  return worst;
}

function worstQuota(entries) {
  const candidates = [];
  for (const quota of entries) {
    const usedPercent = quotaPercentUsed(quota);
    if (usedPercent === null) continue;
    candidates.push({ usedPercent, resetAt: quota.resetAt ?? null });
  }
  return pickWorstWindow(candidates);
}

function normalizeKiroQuotas(usage) {
  const quotas = usage?.quotas || {};
  const quota =
    Object.entries(quotas).find(
      ([key, value]) => !key.endsWith("_freetrial") && value?.total > 0,
    )?.[1] ?? null;
  const usedPercent = quotaPercentUsed(quota);
  return {
    windows:
      usedPercent === null
        ? []
        : [
            {
              id: "monthly",
              kind: "monthly",
              label: "Monthly",
              usedPercent,
              resetAt: quota.resetAt ?? null,
              summarySlot: "seven_day",
              limitName: null,
            },
          ],
    unavailableError:
      usage?.error ||
      usage?.message ||
      `Kiro usage unavailable (quotas: ${Object.keys(quotas).join(", ") || "none"})`,
  };
}

function normalizeClaudeQuotas(usage) {
  const quotas = usage?.quotas || {};
  const windows = [];
  const seenIds = new Set();

  const session = quotas["session (5h)"];
  if (session && Number.isFinite(session.used)) {
    windows.push({
      id: uniqueWindowId("session", seenIds),
      kind: "session",
      label: "Session (5h)",
      usedPercent: clampPercent(session.used),
      resetAt: session.resetAt ?? null,
      summarySlot: "five_hour",
      limitName: null,
    });
  }

  const weekly = quotas["weekly (7d)"];
  if (weekly && Number.isFinite(weekly.used)) {
    windows.push({
      id: uniqueWindowId("weekly", seenIds),
      kind: "weekly",
      label: "Weekly (7d)",
      usedPercent: clampPercent(weekly.used),
      resetAt: weekly.resetAt ?? null,
      summarySlot: "seven_day",
      limitName: null,
    });
  }

  for (const [key, quota] of Object.entries(quotas)) {
    const model = /^weekly (.+) \(7d\)$/.exec(key)?.[1];
    if (!model || !Number.isFinite(quota?.used)) continue;
    const displayName = model.charAt(0).toUpperCase() + model.slice(1);
    const slug = slugify(model) || "model";
    windows.push({
      id: uniqueWindowId(`weekly-${slug}`, seenIds),
      kind: "weekly",
      label: `${displayName} (Weekly)`,
      usedPercent: clampPercent(quota.used),
      resetAt: quota.resetAt ?? null,
      summarySlot: null,
      limitName: displayName,
    });
  }

  return {
    windows,
    extraUsage: usage?.extraUsage ?? null,
    unavailableError: usage?.error || usage?.message || "Claude usage unavailable",
  };
}

function normalizeAntigravityQuotas(usage) {
  const quotas = usage?.quotas || {};
  const entries = Object.entries(quotas);

  const pickFallback = (predicate, weekly) => {
    const matched = entries.filter(([key]) => predicate(key)).map(([, quota]) => quota);
    const representative = worstQuota(matched);
    if (!representative) return null;
    if (
      weekly &&
      representative.resets_at === (weekly.resetAt ?? null) &&
      representative.utilization === 100
    ) {
      return null;
    }
    return { used: representative.utilization, total: 100, resetAt: representative.resets_at };
  };

  const families = [
    {
      id: "gemini",
      label: "Gemini",
      session:
        quotas.gemini_session ||
        pickFallback(
          (key) => key.startsWith("gemini-") && !key.includes("image") && !key.includes("argon"),
          quotas.gemini_weekly,
        ),
      weekly: quotas.gemini_weekly || null,
    },
    {
      id: "gemini-argon",
      label: "Gemini 4 Argon",
      session:
        quotas.gemini_argon_session ||
        (!quotas.gemini_argon_weekly
          ? pickFallback((key) => key.startsWith("gemini-") && key.includes("argon"), null)
          : null),
      weekly: quotas.gemini_argon_weekly || null,
    },
    {
      id: "claude-gpt",
      label: "Claude & GPT",
      session:
        quotas.claude_gpt_session ||
        pickFallback((key) => key.startsWith("claude-"), quotas.claude_gpt_weekly),
      weekly: quotas.claude_gpt_weekly || null,
    },
  ];

  if (!quotas.gemini_argon_session && !quotas.gemini_argon_weekly && families[1].session) {
    const argon = families[1].session;
    const argonPct = quotaPercentUsed(argon);
    const duplicate = [quotas.gemini_session, quotas.gemini_weekly].some(
      (quota) =>
        quota &&
        (quota.resetAt ?? null) === (argon.resetAt ?? null) &&
        quotaPercentUsed(quota) === argonPct,
    );
    if (duplicate) families[1].session = null;
  }

  const windows = [];
  for (const { id, label, session, weekly } of families) {
    if (session) {
      const usedPercent = quotaPercentUsed(session);
      if (usedPercent !== null) {
        windows.push({
          id: `${id}-session`,
          kind: "session",
          label: `${label} (5h)`,
          usedPercent,
          resetAt: session.resetAt ?? null,
          summarySlot: "five_hour",
          limitName: `${label} (5h)`,
        });
      }
    }
    if (weekly) {
      const usedPercent = quotaPercentUsed(weekly);
      if (usedPercent !== null) {
        windows.push({
          id: `${id}-weekly`,
          kind: "weekly",
          label: `${label} (Weekly)`,
          usedPercent,
          resetAt: weekly.resetAt ?? null,
          summarySlot: "seven_day",
          limitName: `${label} (Weekly)`,
        });
      }
    }
  }

  return {
    windows,
    unavailableError:
      usage?.error ||
      usage?.message ||
      `Antigravity usage unavailable (quotas: ${Object.keys(quotas).join(", ") || "none"})`,
  };
}

const PROVIDER_NORMALIZERS = {
  kiro: normalizeKiroQuotas,
  claude: normalizeClaudeQuotas,
  antigravity: normalizeAntigravityQuotas,
};

function toHttpWindow({ id, kind, label, usedPercent, resetAt }) {
  const resetsAt = toIsoDateTime(resetAt);
  return {
    id,
    kind,
    label,
    usedPercent,
    ...(resetsAt ? { resetsAt } : {}),
  };
}

export function buildHttpQuotaWindows(provider, usage) {
  return PROVIDER_NORMALIZERS[provider](usage).windows.map(toHttpWindow);
}

export function buildHubUsageBody(provider, usage) {
  const { windows, extraUsage, unavailableError } = PROVIDER_NORMALIZERS[provider](usage);
  const five_hour = pickWorstWindow(windows.filter((w) => w.summarySlot === "five_hour"));
  const seven_day = pickWorstWindow(windows.filter((w) => w.summarySlot === "seven_day"));

  if (!five_hour && !seven_day) {
    return { error: unavailableError };
  }

  const limits = windows
    .filter((w) => w.limitName)
    .map((w) => ({
      kind: "weekly_scoped",
      percent: w.usedPercent,
      resets_at: w.resetAt,
      scope: { model: { display_name: w.limitName } },
    }));

  return {
    five_hour,
    seven_day,
    ...(extraUsage !== undefined ? { extra_usage: extraUsage } : {}),
    ...(limits.length > 0 || extraUsage !== undefined ? { limits } : {}),
  };
}
