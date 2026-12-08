import { NextResponse } from "next/server";
import { DEMO_CONNECTION_PREFIX, DEMO_KEY_PREFIX, DEMO_NODE_ID } from "./seed.js";
import {
  buildCannedAuthStatusResponse,
  buildCannedLlmResponse,
  buildCannedModelsResponse,
  buildCannedQuotaResponse,
  buildCannedTunnelStatusResponse,
  buildCannedUpdatesResponse,
  isCannedLlmPath,
  isCannedModelsListPath,
} from "./canned.js";

export const DEMO_READ_ONLY_ERROR = "Demo mode is read-only; this action is disabled.";
export const DEMO_OUTBOUND_DISABLED_ERROR =
  "Disabled in demo mode; no outbound provider calls are made.";

const CORS_PREFLIGHT_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

const ALLOWED_READ_EXACT = new Set([
  "/api/health",
  "/api/init",
  "/api/locale",
  "/api/providers",
  "/api/providers/client",
  "/api/providers/stream",
  "/api/provider-nodes",
  "/api/keys",
  "/api/combos",
  "/api/combos/presets",
  "/api/combos/readiness",
  "/api/settings",
  "/api/settings/require-login",
  "/api/settings/notifications",
  "/api/settings/request-pipelines/stats",
  "/api/usage/stats",
  "/api/usage/history",
  "/api/usage/chart",
  "/api/usage/breakdown",
  "/api/usage/logs",
  "/api/usage/providers",
  "/api/usage/request-details",
  "/api/usage/request-logs",
  "/api/usage/stream",
  "/api/budgets",
  "/api/pricing",
  "/api/pricing/plans",
  "/api/proxy-pools",
  "/api/models",
  "/api/models/alias",
  "/api/models/availability",
  "/api/models/custom",
  "/api/models/disabled",
  "/api/dashboard/chat/keys",
  "/api/dashboard/chat/models",
  "/api/tags",
  "/api/translator/console-logs",
  "/api/translator/console-logs/stream",
  "/api/customer/usage",
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const CONN_PREFIX_RE = escapeRegExp(DEMO_CONNECTION_PREFIX);
const KEY_PREFIX_RE = escapeRegExp(DEMO_KEY_PREFIX);
const NODE_ID_RE = escapeRegExp(DEMO_NODE_ID);

const ALLOWED_READ_PATTERNS = [
  new RegExp(`^/api/providers/${CONN_PREFIX_RE}[^/]+$`),
  new RegExp(`^/api/provider-nodes/${NODE_ID_RE}$`),
  new RegExp(`^/api/keys/${KEY_PREFIX_RE}[^/]+$`),
  /^\/api\/combos\/[^/]+$/,
  /^\/api\/budgets\/[^/]+$/,
  /^\/api\/pricing\/plans\/[^/]+$/,
  /^\/api\/proxy-pools\/[^/]+$/,
  /^\/api\/usage\/request-details\/[^/]+$/,
  /^\/api\/usage\/traces\/[^/]+$/,
];

const DEMO_QUOTA_PATH_RE = new RegExp(`^/api/usage/(${CONN_PREFIX_RE}[^/]+)$`);
const DEMO_PROVIDER_MODELS_RE = new RegExp(`^/api/providers/${CONN_PREFIX_RE}[^/]+/models$`);

function matchesPrefix(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function refused(message = DEMO_READ_ONLY_ERROR) {
  return NextResponse.json({ error: message, code: "DEMO_READ_ONLY" }, { status: 403 });
}

function isSameOriginRequest(request) {
  const origin = request.headers.get("origin");
  const host = (request.headers.get("host") || "").toLowerCase();
  if (origin) {
    try {
      const url = new URL(origin);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        Boolean(host) &&
        url.host.toLowerCase() === host
      );
    } catch {
      return false;
    }
  }
  return request.headers.get("sec-fetch-site") === "same-origin";
}

function isAllowedApiReadPath(pathname) {
  return (
    ALLOWED_READ_EXACT.has(pathname) ||
    ALLOWED_READ_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

function cannedReadStub(pathname) {
  if (pathname === "/api/auth/status") return NextResponse.json(buildCannedAuthStatusResponse());
  if (pathname === "/api/tunnel/status")
    return NextResponse.json(buildCannedTunnelStatusResponse());
  if (pathname === "/api/settings/updates") return NextResponse.json(buildCannedUpdatesResponse());

  const quotaMatch = DEMO_QUOTA_PATH_RE.exec(pathname);
  if (quotaMatch) return NextResponse.json(buildCannedQuotaResponse(quotaMatch[1]));

  if (DEMO_PROVIDER_MODELS_RE.test(pathname) || pathname === "/api/providers/kilo/free-models") {
    return NextResponse.json({ models: [] });
  }
  if (matchesPrefix(pathname, "/api/media-providers/tts")) {
    return NextResponse.json({ voices: [], models: [] });
  }
  return null;
}

export async function handleDemoLlmRequest(request) {
  const { pathname } = request.nextUrl;
  const method = String(request.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    if (isCannedLlmPath(pathname) || isCannedModelsListPath(pathname)) {
      return new Response(null, { status: 204, headers: CORS_PREFLIGHT_HEADERS });
    }
    return refused(DEMO_OUTBOUND_DISABLED_ERROR);
  }

  if (method === "GET" || method === "HEAD") {
    if (isCannedModelsListPath(pathname)) {
      return buildCannedModelsResponse(pathname);
    }
    return refused(DEMO_OUTBOUND_DISABLED_ERROR);
  }

  if (method === "POST" && isCannedLlmPath(pathname)) {
    return await buildCannedLlmResponse(request);
  }

  return refused(DEMO_OUTBOUND_DISABLED_ERROR);
}

export async function handleDemoRequest(request) {
  const { pathname } = request.nextUrl;
  const method = String(request.method || "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD";

  if (pathname === "/api/dashboard/chat/completions" && method === "POST") {
    if (!isSameOriginRequest(request)) {
      return refused("Cross-origin Playground requests are not allowed.");
    }
    return await buildCannedLlmResponse(request);
  }

  if (pathname.startsWith("/api/") || pathname.startsWith("/v0/")) {
    if (method === "OPTIONS") {
      if (isAllowedApiReadPath(pathname) || cannedReadStub(pathname) !== null) {
        return new Response(null, { status: 204 });
      }
      return refused(DEMO_READ_ONLY_ERROR);
    }

    if (!isRead) {
      return refused(DEMO_READ_ONLY_ERROR);
    }

    if (isAllowedApiReadPath(pathname)) {
      return NextResponse.next();
    }

    const stub = cannedReadStub(pathname);
    if (stub) return stub;

    return refused(DEMO_READ_ONLY_ERROR);
  }

  if (pathname === "/") {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return NextResponse.next();
}
