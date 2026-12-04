import { getProviderConnections, getProviderConnectionById } from "@/lib/db/index.js";
import { cliTokenMatches } from "@/lib/auth/cliToken";
import { GET as getConnectionUsage } from "@/app/api/usage/[connectionId]/route.js";
import {
  HUB_PROVIDERS,
  accountLabel,
  buildHttpQuotaWindows,
  buildHubUsageBody,
} from "../hubQuotas.js";

const ACCOUNT_USAGE_TIMEOUT_MS = 6000;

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
const isDisabled = (connection) => connection.isActive === false;

async function listHubConnections() {
  const groups = await Promise.all(
    Object.keys(HUB_PROVIDERS).map(async (provider) => {
      const connections = await getProviderConnections({ provider });
      return connections.map((connection) => ({ provider, connection }));
    }),
  );
  return groups.flat();
}

async function readConnectionUsage(connectionId) {
  const res = await getConnectionUsage(new Request("http://localhost/"), {
    params: Promise.resolve({ connectionId }),
  });
  const usage = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, usage };
}

function giveUpAfter(promise, ms) {
  let timerId;
  const deadline = new Promise((resolve) => {
    timerId = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timerId));
}

async function readAccountWindows(provider, connection) {
  if (isDisabled(connection)) return [];
  try {
    const result = await giveUpAfter(readConnectionUsage(connection.id), ACCOUNT_USAGE_TIMEOUT_MS);
    if (!result || !result.ok) return [];
    return buildHttpQuotaWindows(provider, result.usage);
  } catch {
    return [];
  }
}

async function listAuthFiles() {
  const entries = await listHubConnections();
  const files = entries.map(({ provider, connection }) => ({
    id: connection.id,
    auth_index: connection.id,
    provider: "claude",
    email: accountLabel(provider, connection),
    disabled: isDisabled(connection),
  }));
  return Response.json({ files });
}

async function listHttpQuotaAccounts() {
  const entries = await listHubConnections();
  const accounts = await Promise.all(
    entries.map(async ({ provider, connection }) => ({
      id: connection.id,
      label: accountLabel(provider, connection),
      windows: await readAccountWindows(provider, connection),
    })),
  );
  return Response.json({ version: 1, accounts });
}

export async function GET(request, { params }) {
  if (!authorized(request)) return unauthorized();
  const { endpoint } = await params;
  if (endpoint === "auth-files") return listAuthFiles();
  if (endpoint === "usage") return listHttpQuotaAccounts();
  return Response.json({ error: "Not found" }, { status: 404 });
}

export async function POST(request, { params }) {
  if (!authorized(request)) return unauthorized();
  if ((await params).endpoint !== "api-call") {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const body = await request.json().catch(() => null);
  const id = body?.auth_index;
  if (typeof id !== "string" || !id) {
    return Response.json({ error: "auth_index required" }, { status: 400 });
  }

  const conn = await getProviderConnectionById(id);
  if (!Object.hasOwn(HUB_PROVIDERS, conn?.provider ?? "")) return hubError("Unknown account");
  if (isDisabled(conn)) return hubError("Account disabled");

  const { ok, status, usage } = await readConnectionUsage(id);
  const out = buildHubUsageBody(conn.provider, usage);
  if (!ok && !out.error) out.error = usage?.error || `Usage request failed (${status})`;
  return out.error ? hubError(out.error) : hubOk(out);
}
