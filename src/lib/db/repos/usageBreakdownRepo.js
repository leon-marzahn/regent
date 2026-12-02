import { getAdapter } from "../driver.js";
import { parseJson } from "../helpers/jsonCol.js";
import { NO_KEY_BUCKET } from "../helpers/usageKeyRef.js";
import { describeKeyRef, getLocalDateKey, keysByIdMap, loadDaysInRange } from "./usageRepo.js";

const HOUR_MS = 3600000;
const HOURLY_SLOTS = 24;
const DAYS_BY_PERIOD = { "7d": 7, "30d": 30, "60d": 60 };
const UNKNOWN_MODEL = "unknown";
export const UNATTRIBUTED_KEY = "unattributed";
const SPECIAL_KEY_NAMES = {
  [NO_KEY_BUCKET]: "Local (no key)",
  [UNATTRIBUTED_KEY]: "Unattributed (older data)",
};

export const BREAKDOWN_PERIODS = new Set(["today", "24h", "7d", "30d", "60d", "all"]);

const COUNT_FIELDS = [
  "requests",
  "promptTokens",
  "completionTokens",
  "cachedTokens",
  "cost",
  "charge",
  "credits",
];

const emptyCounts = () => Object.fromEntries(COUNT_FIELDS.map((field) => [field, 0]));

function addCounts(into, from) {
  for (const field of COUNT_FIELDS) into[field] += from[field];
}

const hourLabel = (ms) =>
  new Date(ms).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
const dayLabel = (date) => date.toLocaleDateString("en-US", { month: "short", day: "numeric" });

function hourlyWindowStart(period, now) {
  if (period === "24h") return now - HOURLY_SLOTS * HOUR_MS;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start.getTime();
}

function historySlices(db, period, now) {
  const start = hourlyWindowStart(period, now);
  const labels = Array.from({ length: HOURLY_SLOTS }, (_, i) => hourLabel(start + i * HOUR_MS));
  const rows = db.all(
    `SELECT timestamp, model, apiKey, promptTokens, completionTokens, cost, charge, tokens FROM usageHistory WHERE timestamp >= ?`,
    [new Date(start).toISOString()],
  );
  const slices = [];
  for (const r of rows) {
    const slot = Math.min(
      Math.floor((Date.parse(r.timestamp) - start) / HOUR_MS),
      HOURLY_SLOTS - 1,
    );
    if (!(slot >= 0)) continue;
    const t = parseJson(r.tokens, {}) || {};
    slices.push({
      slot,
      keyRef: r.apiKey || NO_KEY_BUCKET,
      model: r.model || UNKNOWN_MODEL,
      counts: {
        requests: 1,
        promptTokens: t.prompt_tokens || t.input_tokens || r.promptTokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || r.completionTokens || 0,
        cachedTokens: t.cached_tokens || t.cache_read_input_tokens || 0,
        cost: r.cost || 0,
        charge: r.charge ?? r.cost ?? 0,
        credits: t.credits || 0,
      },
    });
  }
  return { labels, slices };
}

function dayAxis(period, dayRows, today) {
  const count =
    DAYS_BY_PERIOD[period] ??
    (dayRows.length
      ? Math.max(1, Math.round((today - new Date(`${dayRows[0].dateKey}T00:00:00`)) / 86400000) + 1)
      : 0);
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(today);
    date.setDate(date.getDate() - (count - 1 - i));
    return date;
  });
}

function bucketKeyRef(bucketId, bucket) {
  if (typeof bucket.keyRef === "string" && bucket.keyRef) return bucket.keyRef;
  return bucketId.split("|")[0] || NO_KEY_BUCKET;
}

const hasBuckets = (group) => !!group && Object.keys(group).length > 0;

function dayBuckets(day) {
  if (hasBuckets(day.byApiKey)) {
    return Object.entries(day.byApiKey).map(([id, bucket]) => ({
      keyRef: bucketKeyRef(id, bucket),
      model: bucket.rawModel || id.split("|")[1] || UNKNOWN_MODEL,
      bucket,
    }));
  }
  if (hasBuckets(day.byModel)) {
    return Object.entries(day.byModel).map(([id, bucket]) => ({
      keyRef: UNATTRIBUTED_KEY,
      model: bucket.rawModel || id.split("|")[0] || UNKNOWN_MODEL,
      bucket,
    }));
  }
  return day.requests ? [{ keyRef: UNATTRIBUTED_KEY, model: UNKNOWN_MODEL, bucket: day }] : [];
}

function dailySlices(db, period, now) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const dayRows = loadDaysInRange(db, DAYS_BY_PERIOD[period] ?? null);
  const dates = dayAxis(period, dayRows, today);
  const slotByDateKey = new Map(dates.map((date, slot) => [getLocalDateKey(date), slot]));
  const slices = [];
  for (const row of dayRows) {
    const slot = slotByDateKey.get(row.dateKey);
    if (slot == null) continue;
    const day = parseJson(row.data, {}) || {};
    for (const { keyRef, model, bucket: b } of dayBuckets(day)) {
      slices.push({
        slot,
        keyRef,
        model,
        counts: {
          requests: b.requests || 0,
          promptTokens: b.promptTokens || 0,
          completionTokens: b.completionTokens || 0,
          cachedTokens: b.cachedTokens || 0,
          cost: b.cost || 0,
          charge: b.charge ?? b.cost ?? 0,
          credits: b.credits || 0,
        },
      });
    }
  }
  return { labels: dates.map(dayLabel), slices };
}

function groupInto(groups, id, counts) {
  if (!groups.has(id)) groups.set(id, emptyCounts());
  addCounts(groups.get(id), counts);
}

const byRequests = (a, b) => b.requests - a.requests || b.cost - a.cost;
const byCharge = (a, b) => b.charge - a.charge || b.requests - a.requests;

export async function getUsageBreakdown(period, { model = null, key = null } = {}) {
  const db = await getAdapter();
  const now = Date.now();
  const { labels, slices } =
    period === "today" || period === "24h"
      ? historySlices(db, period, now)
      : dailySlices(db, period, now);

  const totals = emptyCounts();
  const chart = labels.map((label) => ({ label, ...emptyCounts() }));
  const models = new Map();
  const keys = new Map();
  for (const s of slices) {
    const modelMatches = !model || s.model === model;
    const keyMatches = !key || s.keyRef === key;
    if (modelMatches && keyMatches) {
      addCounts(totals, s.counts);
      addCounts(chart[s.slot], s.counts);
    }
    if (keyMatches) groupInto(models, s.model, s.counts);
    if (modelMatches) groupInto(keys, s.keyRef, s.counts);
  }

  const keysById = await keysByIdMap();
  const keyName = (ref) => SPECIAL_KEY_NAMES[ref] ?? describeKeyRef(ref, keysById).keyName;
  return {
    totals,
    chart,
    models: [...models].map(([id, counts]) => ({ model: id, ...counts })).sort(byRequests),
    keys: [...keys]
      .map(([ref, counts]) => ({ key: ref, name: keyName(ref), ...counts }))
      .sort(byCharge),
  };
}
