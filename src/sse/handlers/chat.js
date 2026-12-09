import "open-sse/index.js";

import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  isValidApiKey,
} from "../services/auth.js";
import { handleAntigravityQuotaError, clearAntigravityStrikes } from "../services/antigravityQuota.js";
import { deriveAffinityKey } from "../services/cacheAffinity.js";
import { getSettings } from "@/lib/localDb";
import { getModelInfo, getComboModels, stripComboPrefix } from "../services/model.js";
import { isStepReady } from "../services/stepReadiness.js";
import { resolveSmartChoice } from "../services/systemoneRouter.js";
import { normalizeSmartConfig, scopeSessionToKey } from "open-sse/services/systemoneRouter.js";
import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";
import { getTransform as getPxpipeTransform, getUnavailableReason as getPxpipeUnavailableReason } from "@/lib/pxpipe/loader.js";
import { appendPxpipeEvent } from "@/lib/pxpipe/events.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { upstreamResponseHeaders } from "open-sse/utils/upstreamHeaders.js";
import { handleComboChat, handleFusionChat, detectRequiredCapabilities } from "open-sse/services/combo.js";
import { augmentModelsWithCapacityAdapter, withCapacityAdapterStripping, getActiveAdapterStrategy } from "open-sse/services/capacityAdapter.js";
import { handleBypassRequest } from "open-sse/utils/bypassHandler.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { detectFormatByEndpoint } from "open-sse/translator/formats.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { getProjectIdForConnection } from "open-sse/services/projectId.js";
import { runWithProxyOptions, proxyOptionsFromCredentials } from "open-sse/utils/proxyScope.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { pickRegentHeaders } from "open-sse/handlers/chatCore/requestDetail.js";
import { PIPELINE_HEADER, LEGACY_PIPELINE_HEADER, hasKeyAttachments, selectPipelines } from "@/lib/request-pipelines/config.js";
import { runPipelines } from "@/lib/request-pipelines/run.js";
import { getKeyAccessContext, enforceKeyAccess, stripRestrictedKeyFields, filterAdapterModels } from "../services/keyAccess.js";
import { resolveRequestApiKeyId } from "../services/requestKeyId.js";
import { startTrace, runWithTrace, setRequestedModel, traceCombo, beginAttempt, endAttempt, finishTrace } from "@/lib/requestTrace.js";
import { enforceBudget } from "@/sse/services/budget.js";

/**
 * Handle chat completion request
 * Supports: OpenAI, Claude, Gemini, OpenAI Responses API formats
 * Format detection and translation handled by translator
 */
export async function handleChat(request, clientRawRequest = null) {
  // Routing trace for the Usage inspector: metadata only, bounded, fail-open.
  let endpoint = null;
  try { endpoint = new URL(request.url).pathname; } catch { /* no url */ }
  const trace = startTrace({ endpoint });
  const response = await runWithTrace(trace, () => handleChatTraced(request, clientRawRequest));
  finishTrace(trace, { status: response?.status, stream: isEventStream(response) });
  return response;
}

function isEventStream(response) {
  try { return (response?.headers?.get?.("content-type") || "").includes("text/event-stream"); } catch { return undefined; }
}

async function handleChatTraced(request, clientRawRequest) {
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn("CHAT", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  // Build clientRawRequest for logging (if not provided)
  if (!clientRawRequest) {
    const url = new URL(request.url);
    clientRawRequest = {
      endpoint: url.pathname,
      body,
      headers: Object.fromEntries(request.headers.entries())
    };
  }
  // Claude Code marks a 1M-context request as `<model>[1m]`; the marker matches
  // no combo, alias or provider/model pair, so it must not reach resolution.
  // The capability travels in the anthropic-beta header, forwarded as-is.
  const { model: rawModelStr, contextMarker } = stripModelContextMarker(body.model);
  // "combo/<name>" always means the combo, even when a model has the same name.
  const modelStr = stripComboPrefix(rawModelStr);
  if (contextMarker || modelStr !== rawModelStr) body.model = modelStr;
  setRequestedModel(rawModelStr);

  // Request summary is emitted as the unified "▶" line in chatCore (has fmt/thinking/account)

  // Log API key (masked)
  const apiKey = extractApiKey(request);
  if (apiKey) {
    const masked = log.maskKey(apiKey);
    log.debug("AUTH", `API Key: ${masked}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  // Enforce API key if enabled in settings
  const settings = await getSettings();
  if (settings.requireApiKey) {
    if (!apiKey) {
      log.warn("AUTH", "Missing API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    }
    const valid = await isValidApiKey(apiKey);
    if (!valid) {
      log.warn("AUTH", "Invalid API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
    }
  }

  const apiKeyId = await resolveRequestApiKeyId(apiKey);

  if (!modelStr) {
    log.warn("CHAT", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }

  // Per-key access control: a restricted key may call only its listed combos and
  // models. Checked once on the requested target, before bypass, combo expansion
  // and any credential lookup; an allowed combo grants the members it routes to.
  const keyAccess = await getKeyAccessContext(request);
  const keyAccessDenied = await enforceKeyAccess(keyAccess, modelStr);
  if (keyAccessDenied) return keyAccessDenied;
  body = stripRestrictedKeyFields(keyAccess, body);
  // Spend budget (hard stop): refused before any upstream call; fail-open.
  const overBudget = await enforceBudget(request);
  if (overBudget) return overBudget;

  try {
    // Pipelines attached to the key or the requested combo always run; the header adds one.
    const pipelines = settings.requestPipelines;
    const keyId = hasKeyAttachments(pipelines) ? apiKeyId : null;
    const selected = selectPipelines(pipelines, {
      header: request.headers.get(PIPELINE_HEADER) ?? request.headers.get(LEGACY_PIPELINE_HEADER),
      keyId,
      combo: (await getComboModels(modelStr)) ? modelStr : null,
    });
    body = (await runPipelines(body, selected, { track: true })).body;
  } catch (error) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, error.message);
  }
  // This is a router control header; keep it out of forwarded provider headers.
  if (clientRawRequest?.headers) {
    clientRawRequest = {
      ...clientRawRequest,
      // Captured before the strip so the request log still shows the pipeline header.
      regentHeaders: pickRegentHeaders(clientRawRequest.headers),
      headers: Object.fromEntries(
        Object.entries(clientRawRequest.headers).filter(([key]) => ![PIPELINE_HEADER, LEGACY_PIPELINE_HEADER].includes(key.toLowerCase()))
      ),
    };
  }

  // Bypass naming/warmup requests before combo rotation to avoid wasting rotation slots
  const userAgent = request?.headers?.get("user-agent") || "";
  const bypassResponse = handleBypassRequest(body, modelStr, userAgent, !!settings.ccFilterNaming);
  if (bypassResponse) return bypassResponse.response || bypassResponse;

  const requiredCapabilities = detectRequiredCapabilities(body);

  // Check if model is a combo (has multiple models with fallback)
  const comboModels = await getComboModels(modelStr);
  if (!comboModels && modelStr !== rawModelStr) {
    return errorResponse(HTTP_STATUS.NOT_FOUND, `No combo named "${modelStr}"`);
  }
  if (comboModels) {
    // Check for combo-specific strategy first, fallback to global
    const comboStrategies = settings.comboStrategies || {};
    const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
    const comboStrategy = comboSpecificStrategy || settings.comboStrategy || "fallback";
    const augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, settings), comboModels);
    const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));

    traceCombo({ name: modelStr, strategy: comboStrategy, models: comboStrategy === "fusion" ? comboModels : augmentedModels });
    if (comboStrategy === "fusion") {
      log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: fusion)`);
      return handleFusionChat({
        body,
        signal: request?.signal,
        models: comboModels,
        handleSingleModel: (b, m, isPanel, signal) => {
          let cleanRawReq = clientRawRequest;
          if (isPanel && clientRawRequest) {
            const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
            cleanRawReq = { ...clientRawRequest, body: cleanBody };
          }
          return handleSingleModelChat(b, m, cleanRawReq, request, apiKey, undefined, signal, apiKeyId);
        },
        log,
        comboName: modelStr,
        judgeModel: comboStrategies[modelStr]?.judgeModel,
        tuning: comboStrategies[modelStr]?.fusionTuning,
      });
    }

    const comboStickyLimit = settings.comboStickyRoundRobinLimit;
    log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
    return handleComboChat({
      body,
      signal: request?.signal,
      models: augmentedModels,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, undefined, null, apiKeyId),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy,
      comboStickyLimit,
      ...comboAffinityOptions(comboStrategies[modelStr], comboStrategy, body, request),
      ...comboSmartOptions(comboStrategies[modelStr], comboStrategy, body, request, apiKey, modelStr),
    });
  }

  // Single model request — may still switch to a capacity-adapter model if the
  // target lacks a capability the request needs (e.g. no vision, request has an image).
  const soloAugmented = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter([modelStr], requiredCapabilities, settings), [modelStr]);
  if (soloAugmented.length > 1) {
    const adapterAdded = soloAugmented.filter((m) => m !== modelStr);
    traceCombo({ name: modelStr, strategy: "capacity-adapter", models: soloAugmented });
    log.info("CHAT", `Capacity adapter for [${[...requiredCapabilities].join(",")}] on "${modelStr}" → trying ${soloAugmented.join(", ")}`);
    return handleComboChat({
      body,
      signal: request?.signal,
      models: soloAugmented,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, undefined, null, apiKeyId),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy: getActiveAdapterStrategy(requiredCapabilities, settings)
    });
  }

  return handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, contextMarker ? `${modelStr.slice(modelStr.indexOf("/") + 1)}[${contextMarker}]` : null, null, apiKeyId);
}

/**
 * Handle single model chat request
 */
async function handleSingleModelChat(body, modelStr, clientRawRequest = null, request = null, apiKey = null, requestedModel = null, clientSignal = null, apiKeyId = null) {
  const modelInfo = await getModelInfo(modelStr);

  // If provider is null, this might be a combo name - check and handle
  if (!modelInfo.provider) {
    const comboModels = await getComboModels(modelStr);
    if (comboModels) {
      const chatSettings = await getSettings();
      // Check for combo-specific strategy first, fallback to global
      const comboStrategies = chatSettings.comboStrategies || {};
      const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
      const comboStrategy = comboSpecificStrategy || chatSettings.comboStrategy || "fallback";
      const requiredCapabilities = detectRequiredCapabilities(body);
      // Nested combo (a combo member that is itself a combo): the access decision
      // was made on the outer target; only drop adapter models the key may not call.
      const keyAccess = await getKeyAccessContext(request);
      const augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, chatSettings), comboModels);
      const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));

      traceCombo({ name: modelStr, strategy: comboStrategy, models: comboStrategy === "fusion" ? comboModels : augmentedModels });
      if (comboStrategy === "fusion") {
        log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: fusion)`);
        return handleFusionChat({
          body,
          signal: request?.signal,
          models: comboModels,
          handleSingleModel: (b, m, isPanel, signal) => {
            let cleanRawReq = clientRawRequest;
            if (isPanel && clientRawRequest) {
              const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
              cleanRawReq = { ...clientRawRequest, body: cleanBody };
            }
            return handleSingleModelChat(b, m, cleanRawReq, request, apiKey, undefined, signal, apiKeyId);
          },
          log,
          comboName: modelStr,
          judgeModel: comboStrategies[modelStr]?.judgeModel,
          tuning: comboStrategies[modelStr]?.fusionTuning,
        });
      }

      const comboStickyLimit = chatSettings.comboStickyRoundRobinLimit;
      log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
      return handleComboChat({
        body,
        signal: request?.signal,
        models: augmentedModels,
        handleSingleModel: withCapacityAdapterStripping(
          (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, undefined, null, apiKeyId),
          adapterAdded
        ),
        log,
        comboName: modelStr,
        comboStrategy,
        comboStickyLimit,
        ...comboAffinityOptions(comboStrategies[modelStr], comboStrategy, body, request),
        ...comboSmartOptions(comboStrategies[modelStr], comboStrategy, body, request, apiKey, modelStr),
      });
    }
    log.warn("CHAT", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;

  // Routing shown in the unified "▶" line (client model → provider/model)

  // Extract userAgent from request
  const userAgent = request?.headers?.get("user-agent") || "";

  // Try with available accounts (fallback on errors)
  const excludeConnectionIds = new Set();
  // Opaque digest only; used by the "cache-affinity" account strategy.
  const affinityKey = deriveAffinityKey(body, request?.headers);
  let lastError = null;
  let lastStatus = null;
  let lastHeaders = null;

  while (true) {
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { requestedModel: requestedModel || model, affinityKey });

    // All accounts unavailable
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = HTTP_STATUS.SERVICE_UNAVAILABLE;
        // Every account is cooling down: record the skip so the trace explains the 503.
        endAttempt(beginAttempt({ provider, model }), { status, error: errorMsg, reason: "cooldown", skipped: true });
        log.warn("CHAT", `[${provider}/${model}] ${errorMsg} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${provider}/${model}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman, lastHeaders);
      }
      if (excludeConnectionIds.size === 0) {
        log.warn("AUTH", `No active credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.NOT_FOUND, `No active credentials for provider: ${provider}`);
      }
      log.warn("CHAT", "No more accounts available", { provider });
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable", lastHeaders);
    }

    // Account selection shown in the unified "▶" line (acc:...)
    const refreshedCredentials = await checkAndRefreshToken(provider, credentials);

    // Ensure real project ID is available for providers that need it (P0 fix: cold miss)
    if ((provider === "antigravity" || provider === "gemini-cli") && !refreshedCredentials.projectId) {
      const pid = await runWithProxyOptions(proxyOptionsFromCredentials(refreshedCredentials), () =>
        getProjectIdForConnection(credentials.connectionId, refreshedCredentials.accessToken, provider));
      if (pid) {
        refreshedCredentials.projectId = pid;
        // Persist to DB in background so subsequent requests have it immediately
        updateProviderCredentials(credentials.connectionId, { projectId: pid }).catch(() => { });
      }
    }

    // Use shared chatCore
    const chatSettings = await getSettings();
    const providerThinking = (chatSettings.providerThinking || {})[provider] || null;
    const traceAttempt = beginAttempt({ provider, model, connectionId: credentials.connectionId, connectionLabel: credentials.connectionName, requestedModel: modelStr });
    const result = await handleChatCore({
      traceAttempt,
      body: { ...body, model: `${provider}/${model}` },
      modelInfo: { provider, model },
      credentials: refreshedCredentials,
      log,
      clientRawRequest,
      connectionId: credentials.connectionId,
      userAgent,
      apiKey,
      apiKeyId,
      ccFilterNaming: !!chatSettings.ccFilterNaming,
      rtkEnabled: !!chatSettings.rtkEnabled,
      headroomEnabled: !!chatSettings.headroomEnabled,
      headroomUrl: chatSettings.headroomUrl || DEFAULT_HEADROOM_URL,
      headroomCompressUserMessages: !!chatSettings.headroomCompressUserMessages,
      headroomTimeoutMs: chatSettings.headroomTimeoutMs,
      cavemanEnabled: !!chatSettings.cavemanEnabled,
      cavemanLevel: chatSettings.cavemanLevel || "full",
      ponytailEnabled: !!chatSettings.ponytailEnabled,
      ponytailLevel: chatSettings.ponytailLevel || "full",
      customPromptEnabled: !!chatSettings.customPromptEnabled,
      customPrompt: chatSettings.customPrompt || "",
      pxpipeEnabled: !!chatSettings.pxpipeEnabled,
      pxpipeMinChars: chatSettings.pxpipeMinChars,
      pxpipeTimeoutMs: chatSettings.pxpipeTimeoutMs,
      // Lazily warms the in-process module on first use; null when not installed (fail-open)
      pxpipeTransform: chatSettings.pxpipeEnabled ? await getPxpipeTransform() : null,
      pxpipeUnavailableReason: chatSettings.pxpipeEnabled ? getPxpipeUnavailableReason() : null,
      onPxpipeEvent: appendPxpipeEvent,
      providerThinking,
      // Per-provider user overrides (custom headers / connect timeout) from settings
      providerOverrides: (chatSettings.providerOverrides || {})[provider] || null,
      clientSignal,
      // Detect source format by endpoint + body
      sourceFormatOverride: request?.url ? detectFormatByEndpoint(new URL(request.url).pathname, body) : null,
      onCredentialsRefreshed: async (newCreds) => {
        await updateProviderCredentials(credentials.connectionId, {
          ...newCreds,
          existingProviderSpecificData: credentials.providerSpecificData,
          testStatus: "active"
        });
      },
      onRequestSuccess: async () => {
        await clearAccountError(credentials.connectionId, credentials, model);
        // "Consecutive" strikes: a success clears the breaker for this pair.
        clearAntigravityStrikes(credentials.connectionId, model);
      }
    });

    if (result.success) {
      endAttempt(traceAttempt, { status: result.response?.status ?? 200 });
      return result.response;
    }

    // Antigravity 409/429: refresh live quota to get exact resetAt before locking
    let quotaResetMs = null;
    let resetsAtMs = result.resetsAtMs;
    if (provider === "antigravity" && (result.status === 409 || result.status === 429)) {
      quotaResetMs = await handleAntigravityQuotaError(
        credentials.connectionId, result.status, model,
        refreshedCredentials.accessToken, credentials.providerSpecificData
      );
      if (quotaResetMs) resetsAtMs = quotaResetMs;
    }

    // Exhausted Antigravity model is blocked only in RAM cache until upstream resetAt.
    // Do not persist a modelLock_* for this path.
    const shouldFallback = provider === "antigravity" && quotaResetMs
      ? true
      : (await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model, resetsAtMs)).shouldFallback;

    endAttempt(traceAttempt, { status: result.status ?? result.response?.status, error: result.error, fallback: shouldFallback ? "account" : null });
    if (shouldFallback) {
      log.warn("FALLBACK", `⇄ ACC:${credentials.connectionName} UNAVAILABLE (${result.status}) → NEXT ACCOUNT`);
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      lastHeaders = upstreamResponseHeaders(result.response?.headers);
      continue;
    }

    return result.response;
  }
}

/**
 * Per-combo "Per chat" / "after a fallback" options for handleComboChat.
 * stickAfterFallback defaults on for per-chat (warm cache) and off for in-order
 * (go back to the top step), and can be set per combo in comboStrategies.
 */
function comboAffinityOptions(entry, strategy, body, request) {
  const stick = typeof entry?.stickAfterFallback === "boolean" ? entry.stickAfterFallback : strategy === "per-chat";
  const needsKey = strategy === "per-chat" || (stick && strategy === "fallback");
  return {
    affinityKey: needsKey ? deriveAffinityKey(body, request?.headers) : null,
    stickAfterFallback: stick,
    isStepReady,
  };
}

/**
 * "Smart" combo options for handleComboChat: a System One router model ranks the steps
 * for each request, and a conversation keeps its chosen step (warm prompt cache) unless
 * the router is confident the task changed. Conversations are tracked per API key.
 * Without a router model the steps are tried in order.
 */
export function comboSmartOptions(entry, strategy, body, request, apiKey, comboName) {
  if (strategy !== "smart") return {};
  const cfg = normalizeSmartConfig(entry);
  if (!cfg.routerModel) log.warn("COMBO", `Smart combo "${comboName}" has no router model; trying steps in order`);
  return {
    sessionId: scopeSessionToKey(deriveAffinityKey(body, request?.headers), apiKey),
    smartPolicy: cfg.policy,
    sessionSticky: cfg.policy !== "per-turn",
    confidenceThreshold: cfg.threshold,
    resolveSmartChoice: cfg.routerModel
      ? (b, m) => resolveSmartChoice({ body: b, models: m, routerModel: cfg.routerModel, log, apiKey, comboName })
      : null,
  };
}
