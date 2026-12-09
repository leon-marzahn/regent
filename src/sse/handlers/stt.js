import {
  extractApiKey, isValidApiKey,
  getProviderCredentials, markAccountUnavailable, clearAccountError,
} from "../services/auth.js";
import { getSettings, getCustomModels } from "@/lib/localDb";
import { getModelInfo } from "../services/model.js";
import { getKeyAccessContext, enforceKeyAccessResolved } from "../services/keyAccess.js";
import { handleSttCore } from "open-sse/handlers/sttCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import * as log from "../utils/logger.js";
import { enforceBudget } from "@/sse/services/budget.js";
import { checkAndRefreshToken } from "../services/tokenRefresh.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { saveRequestUsage } from "@/lib/usageDb.js";
import { resolveRequestApiKeyId } from "../services/requestKeyId.js";
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";

const STT_ENDPOINT = "/v1/audio/transcriptions";

// Codex transcription runs at most two conversions per process (codexStt.js). One API
// key may hold only one of them, so a single key can't take every slot from the rest.
export const CODEX_STT_PER_KEY = 1;
const codexInFlight = new Map(); // slot -> running requests
// Callers without a valid, active key (no key, or a made-up one while "require API key"
// is off) all share this slot, so inventing bearers can't get around the limit.
export const SHARED_STT_SLOT = "unvalidated";

/** Slot for a caller: the stored key's id when the bearer is a real, active key. */
async function codexSlotFor(apiKey) {
  if (!apiKey) return SHARED_STT_SLOT;
  try {
    const record = await getApiKeyByKey(apiKey);
    return record?.id && record.isActive ? `key:${record.id}` : SHARED_STT_SLOT;
  } catch {
    return SHARED_STT_SLOT;
  }
}

/**
 * One usage row per successful transcription, against the calling key, so request-limit
 * budgets and customer charges count it. Transcription reports no tokens. Never throws.
 */
function recordSttUsage({ provider, model, requestedModel, connectionId, apiKey, apiKeyId }) {
  saveRequestUsage({
    provider,
    model,
    requestedModel,
    connectionId: connectionId || undefined,
    apiKey: apiKey || undefined,
    apiKeyId: apiKeyId || undefined,
    endpoint: STT_ENDPOINT,
    tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    status: "success",
  }).catch(() => {});
}

// Providers requiring credentials for STT
const CREDENTIALED_PROVIDERS = new Set(
  Object.entries(AI_PROVIDERS)
    .filter(([, p]) => p.serviceKinds?.includes("stt") && !p.noAuth && p.sttConfig?.authType !== "none")
    .map(([id]) => id)
);

// Custom-model transport marker: models registered through
// /api/models/custom may pin a specialized STT transport (e.g.
// "gemini-live"). The engine dispatches on the marker itself, so the app
// layer only resolves it — same getModelInfo-style provider+model pairing,
// restricted to type "stt" records.
async function resolveCustomModelTransport(provider, model) {
  try {
    const customModels = await getCustomModels();
    const hit = customModels.find((c) => c && c.type === "stt"
      && c.providerAlias === provider && c.id === model
      && typeof c.transport === "string" && c.transport.trim());
    return hit ? hit.transport.trim() : null;
  } catch {
    return null; // DB unreadable → built-in registry marker still applies
  }
}

export async function handleStt(request) {
  let formData;
  try {
    formData = await request.formData();
  } catch {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid multipart form data");
  }

  const modelStr = formData.get("model");
  log.request("POST", `/v1/audio/transcriptions | ${modelStr}`);

  const settings = await getSettings();
  const apiKey = extractApiKey(request);
  if (settings.requireApiKey) {
    if (!apiKey) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    const valid = await isValidApiKey(apiKey);
    if (!valid) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
  }
  const apiKeyId = await resolveRequestApiKeyId(apiKey);

  if (!modelStr) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  if (!formData.get("file")) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: file");

  const modelInfo = await getModelInfo(modelStr);
  if (!modelInfo.provider) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");

  const { provider, model } = modelInfo;
  if (provider === "codex" && model !== "transcribe") return errorResponse(400, "Use model cx/transcribe for Codex STT");

  // Per-key access control: checked before any credential lookup.
  const keyAccessDenied = await enforceKeyAccessResolved(await getKeyAccessContext(request), modelStr, provider, model);
  if (keyAccessDenied) return keyAccessDenied;
  // Spend budget (hard stop): refused before any upstream call; fail-open.
  const overBudget = await enforceBudget(request);
  if (overBudget) return overBudget;

  log.info("ROUTING", `Provider: ${provider}, Model: ${model}`);

  const modelTransport = await resolveCustomModelTransport(provider, model);

  // noAuth providers
  if (!CREDENTIALED_PROVIDERS.has(provider)) {
    const result = await handleSttCore({ provider, model, formData, sttConfig: AI_PROVIDERS[provider]?.sttConfig, transport: modelTransport });
    if (result.success) {
      recordSttUsage({ provider, model, requestedModel: modelStr, apiKey, apiKeyId });
      return result.response;
    }
    return errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "STT failed");
  }

  if (provider !== "codex") return transcribeWithAccounts({ request, provider, model, modelStr, formData, modelTransport, apiKey, apiKeyId });

  const slot = await codexSlotFor(apiKey);
  const running = codexInFlight.get(slot) || 0;
  if (running >= CODEX_STT_PER_KEY) {
    return errorResponse(HTTP_STATUS.RATE_LIMITED, "Too many transcriptions in progress for this key; wait for one to finish");
  }
  codexInFlight.set(slot, running + 1);
  try {
    return await transcribeWithAccounts({ request, provider, model, modelStr, formData, modelTransport, apiKey, apiKeyId });
  } finally {
    const left = (codexInFlight.get(slot) || 1) - 1;
    if (left > 0) codexInFlight.set(slot, left);
    else codexInFlight.delete(slot);
  }
}

// Credentialed — account fallback loop
async function transcribeWithAccounts({ request, provider, model, modelStr, formData, modelTransport, apiKey, apiKeyId }) {
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  while (true) {
    let credentials = await getProviderCredentials(provider, excludeConnectionIds, model);

    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allRateLimited) {
        const msg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        return unavailableResponse(status, `[${provider}/${model}] ${msg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) return errorResponse(HTTP_STATUS.BAD_REQUEST, `No credentials for provider: ${provider}`);
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
    }

    log.info("AUTH", `\x1b[32mUsing ${provider} account: ${credentials.connectionName}\x1b[0m`);

    let result;
    try {
      const isCodex = provider === "codex";
      if (isCodex) credentials = await checkAndRefreshToken(provider, credentials);
      const proxyOptions = isCodex
        ? await resolveConnectionProxyConfig(credentials._connection?.providerSpecificData || credentials.providerSpecificData)
        : undefined;
      const args = { provider, model, formData, credentials, sttConfig: AI_PROVIDERS[provider]?.sttConfig, transport: modelTransport, signal: request.signal, proxyOptions };
      result = await handleSttCore(args);
      if (isCodex && result.status === 401 && credentials.refreshToken && !request.signal.aborted) {
        const previous = credentials.accessToken;
        credentials = await checkAndRefreshToken(provider, credentials, { force: true });
        if (credentials.accessToken !== previous) result = await handleSttCore({ ...args, credentials });
      }
      if (result.success) {
        if (isCodex) await clearAccountError(credentials.connectionId, credentials, model);
        recordSttUsage({ provider, model, requestedModel: modelStr, connectionId: credentials.connectionId, apiKey, apiKeyId });
        return result.response;
      }
    } catch {
      return errorResponse(HTTP_STATUS.BAD_GATEWAY, "STT credential or transport failure");
    }

    if (request.signal.aborted) return errorResponse(504, "Transcription cancelled");
    // Refusals the gateway made itself (bad audio, capacity, a timeout) say nothing about
    // the account: hand them back without marking it. A down account proxy skips the
    // account, again without marking it.
    if (result.local === "connection") {
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }
    if (result.local === "request" || (provider === "codex" && [400, 413, 504].includes(result.status))) {
      return result.response || errorResponse(result.status, result.error);
    }

    const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model);
    if (shouldFallback) {
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }
    return result.response || errorResponse(result.status, result.error);
  }
}
