// Data for the Usage page: period stats + chart from /api/usage/*, the logged
// request feed (summaries only; bodies are fetched per request), all kept live
// by the usage SSE stream.
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type Period = "today" | "24h" | "7d" | "30d" | "all";
export const PERIODS: { value: Period; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "all", label: "All" },
];

export interface Scope {
  model: string | null;
  key: string | null;
}
export const NO_SCOPE: Scope = { model: null, key: null };

export interface ModelRow {
  model: string;
  requests: number;
  tokens: number;
  cost: number;
  credits: number;
}

/** One API key (a customer): what its requests cost upstream vs what it was charged. */
export interface KeyRow {
  key: string;
  name: string;
  requests: number;
  cost: number;
  charge: number;
}

export interface Active {
  model: string;
  provider: string;
  /** Display label (custom node name); `provider` is the id. */
  providerName?: string;
  account?: string;
  count: number;
}

export interface ChartPoint {
  label: string;
  requests: number;
  tokens: number;
  cost: number;
  credits: number;
}

/** One logged request (no bodies; fetch /api/usage/request-details/:id for those). */
export interface FeedItem {
  id: string;
  timestamp: string;
  model: string;
  provider: string;
  /** Display label (custom node name); `provider` is the id. */
  providerName?: string;
  status: string;
  inTokens: number;
  outTokens: number;
  cachedTokens: number;
  credits: number;
  cost: number;
  ttft?: number;
  total?: number;
  pxpipeSavedPct?: number;
  /** Routing trace id (attempts, fallbacks) for the request inspector. */
  traceId?: string;
  /** False for the stats fallback list (request logging off): no bodies; only the route trace. */
  logged: boolean;
}

export interface Totals {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cost: number;
  credits: number;
}

export interface Usage {
  totals: Totals;
  byModel: ModelRow[];
  byKey: KeyRow[];
  active: Active[];
  chart: ChartPoint[];
  /** Requests per minute over the last 10 minutes (oldest first). */
  perMinute: number[];
  /** Newest logged requests, or the stats' recent list when logging is off. */
  feed: FeedItem[];
  logging: boolean;
}

type Raw = Record<string, any>;

const FEED_PAGE = 60;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export const isFailed = (status: string) =>
  !!status && !["ok", "success", "200", "completed"].includes(String(status).toLowerCase());

export function feedItemOf(d: Raw): FeedItem {
  const t = d.tokens ?? {};
  const cached = num(t.cached_tokens) || num(t.cache_read_input_tokens);
  const prompt = num(t.prompt_tokens) || num(t.input_tokens);
  return {
    id: String(d.id),
    timestamp: d.timestamp,
    model: d.model ?? "unknown",
    provider: d.provider ?? "",
    providerName: d.providerName ?? undefined,
    status: d.status ?? "",
    // Legacy rows may store prompt cache-exclusive; never report less than the cache.
    inTokens: Math.max(prompt, cached),
    outTokens: num(t.completion_tokens) || num(t.output_tokens),
    cachedTokens: cached,
    credits: num(t.credits),
    cost: num(d.cost),
    ttft: d.latency?.ttft,
    total: d.latency?.total,
    pxpipeSavedPct: d.pxpipe?.applied ? d.pxpipe.savedPct : undefined,
    traceId: typeof d.traceId === "string" ? d.traceId : undefined,
    logged: true,
  };
}

const recentItemOf = (r: Raw, i: number): FeedItem => ({
  id: `recent-${r.timestamp}-${i}`,
  timestamp: r.timestamp,
  model: r.model ?? "unknown",
  provider: r.provider ?? "",
  providerName: r.providerName ?? undefined,
  status: r.status ?? "",
  inTokens: num(r.promptTokens),
  outTokens: num(r.completionTokens),
  cachedTokens: num(r.cachedTokens),
  credits: 0,
  cost: 0,
  traceId: typeof r.traceId === "string" ? r.traceId : undefined,
  logged: false,
});

const tokensOf = (r: Raw) => num(r.promptTokens) + num(r.completionTokens);

export function breakdownPart(b: Raw) {
  return {
    totals: {
      requests: num(b.totals?.requests),
      promptTokens: num(b.totals?.promptTokens),
      completionTokens: num(b.totals?.completionTokens),
      cachedTokens: num(b.totals?.cachedTokens),
      cost: num(b.totals?.cost),
      credits: num(b.totals?.credits),
    },
    chart: ((b.chart ?? []) as Raw[]).map((p) => ({
      label: String(p.label),
      requests: num(p.requests),
      tokens: tokensOf(p),
      cost: num(p.cost),
      credits: num(p.credits),
    })),
    byModel: ((b.models ?? []) as Raw[]).map((m) => ({
      model: String(m.model),
      requests: num(m.requests),
      tokens: tokensOf(m),
      cost: num(m.cost),
      credits: num(m.credits),
    })),
    byKey: ((b.keys ?? []) as Raw[]).map((k) => ({
      key: String(k.key),
      name: String(k.name),
      requests: num(k.requests),
      cost: num(k.cost),
      charge: num(k.charge),
    })),
  };
}

const getJson = (url: string): Promise<Raw> =>
  fetch(url).then((r) => (r.ok ? r.json() : Promise.resolve({})));

function query(params: Record<string, string | number | null>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null) q.set(k, String(v));
  return q.toString();
}

const feedUrl = (page: number, model: string | null) =>
  `/api/usage/request-details?${query({ page, pageSize: FEED_PAGE, summary: 1, model })}`;

interface OlderPages {
  model: string | null;
  page: number;
  items: FeedItem[];
}

export function useUsage(period: Period, scope: Scope) {
  const [data, setData] = useState<Usage | null>(null);
  const [older, setOlder] = useState<OlderPages>({ model: null, page: 1, items: [] });
  const [hasMore, setHasMore] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { model, key } = scope;

  const load = useCallback(async (): Promise<void> => {
    let s: Raw, b: Raw, d: Raw;
    try {
      [s, b, d] = await Promise.all([
        getJson(`/api/usage/stats?period=${period}`),
        getJson(`/api/usage/breakdown?${query({ period, model, key })}`),
        getJson(feedUrl(1, model)),
      ]);
    } catch {
      return; // Server unreachable; keep showing the last data until the next update.
    }
    const logged: FeedItem[] = (d.details ?? []).map(feedItemOf);
    const recent = ((s.recentRequests ?? []) as Raw[])
      .filter((r) => !model || r.model === model)
      .map(recentItemOf);
    setHasMore(!!d.pagination?.hasNext);
    setData({
      ...breakdownPart(b),
      active: (s.activeRequests ?? []) as Active[],
      perMinute: ((s.last10Minutes ?? []) as Raw[]).map((m) => num(m.requests)),
      feed: logged.length ? logged : recent,
      logging: logged.length > 0,
    });
  }, [period, model, key]);

  // Initial load, then live: the stream pushes in-flight requests immediately;
  // everything else refetches at most once a second while traffic flows.
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const es = new EventSource("/api/usage/stream");
    es.onmessage = (e) => {
      try {
        const s = JSON.parse(e.data);
        setData((prev) => (prev ? { ...prev, active: s.activeRequests ?? [] } : prev));
        if (!timer.current)
          timer.current = setTimeout(() => {
            timer.current = null;
            void load();
          }, 1000);
      } catch {
        // Ignore malformed frames; the next one replaces them.
      }
    };
    return () => {
      es.close();
      clearTimeout(first);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [load]);

  /** Fetch the next page of older logged requests (user-initiated, appended at the bottom). */
  const current = useMemo<OlderPages>(
    () => (older.model === model ? older : { model, page: 1, items: [] }),
    [older, model],
  );
  const loadOlder = useCallback(async () => {
    const page = current.page + 1;
    const d = await getJson(feedUrl(page, model));
    const items = ((d.details ?? []) as Raw[]).map(feedItemOf);
    setOlder({ model, page, items: [...current.items, ...items] });
    setHasMore(!!d.pagination?.hasNext);
  }, [current, model]);

  const merged = useMemo(() => {
    if (!data) return null;
    if (!current.items.length) return data;
    const seen = new Set(data.feed.map((r) => r.id));
    return { ...data, feed: [...data.feed, ...current.items.filter((r) => !seen.has(r.id))] };
  }, [data, current.items]);

  return { data: merged, loadOlder, hasMore: hasMore && !!data?.logging };
}

// ---------- formatting ----------

export function fmtTokens(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

export function fmtCost(n: number) {
  if (n >= 100) return `$${n.toFixed(0)}`;
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
}

export function timeAgo(iso: string, now: number) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Re-render every second for relative times. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export const cacheRate = (t: Totals) =>
  t.promptTokens ? Math.round((t.cachedTokens / t.promptTokens) * 100) : 0;
