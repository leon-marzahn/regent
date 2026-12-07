import { FORMATS } from "../translator/formats.js";
import { fallbackToolCallId } from "../translator/concerns/toolCall.js";
import { buildErrorBody } from "./error.js";
import { SSE_DONE } from "./sseConstants.js";

const sharedEncoder = new TextEncoder();

// Parse SSE data line
export function parseSSELine(line, format = null) {
  if (!line) return null;

  // NDJSON format (Ollama): raw JSON lines without "data:" prefix
  if (format === FORMATS.OLLAMA) {
    const trimmed = line.trim();
    if (trimmed.startsWith("{")) {
      try {
        return JSON.parse(trimmed);
      } catch (error) {
        return null;
      }
    }
    return null;
  }

  // Standard SSE format: "data: {...}"
  if (line.charCodeAt(0) !== 100) return null; // 'd' = 100

  const data = line.slice(5).trim();
  if (data === "[DONE]") return { done: true };

  try {
    return JSON.parse(data);
  } catch (error) {
    if (data.length > 0 && data.length < 1000) {
      console.log(`[WARN] Failed to parse SSE line (${data.length} chars): ${data.substring(0, 100)}...`);
    }
    return null;
  }
}

function hasChoicePayload(choice) {
  if (choice?.finish_reason) return true;
  const delta = choice?.delta;
  if (!delta) return false;
  return Boolean(
    (delta.content && delta.content !== "") ||
    (delta.reasoning_content && delta.reasoning_content !== "") ||
    (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) ||
    delta.role
  );
}

export function hasValuableContent(chunk, format) {
  if (format === FORMATS.OPENAI && chunk.choices?.[0]?.delta) {
    return hasChoicePayload(chunk.choices[0]) || (chunk.usage != null && typeof chunk.usage === "object");
  }

  if (format === FORMATS.CLAUDE) {
    const isContentBlockDelta = chunk.type === "content_block_delta";
    const hasText = chunk.delta?.text && chunk.delta.text !== "";
    const hasThinking = chunk.delta?.thinking && chunk.delta.thinking !== "";
    const hasInputJson = chunk.delta?.partial_json && chunk.delta.partial_json !== "";
    const hasSignature = chunk.delta?.signature && chunk.delta.signature !== "";
    
    if (isContentBlockDelta && !hasText && !hasThinking && !hasInputJson && !hasSignature) {
      return false;
    }
    return true;
  }

  return true;
}

export function isUsageOnlyChunk(chunk) {
  if (!chunk?.usage || typeof chunk.usage !== "object") return false;
  if (!Array.isArray(chunk.choices)) return false;
  if (chunk.choices.length === 0) return true;
  return !hasChoicePayload(chunk.choices[0]);
}

export function toolCallsDeltaLength(toolCalls) {
  if (!Array.isArray(toolCalls)) return 0;
  let length = 0;
  for (const tc of toolCalls) {
    if (typeof tc?.function?.name === "string") length += tc.function.name.length;
    if (typeof tc?.function?.arguments === "string") length += tc.function.arguments.length;
  }
  return length;
}

// Ensure every streamed tool_call carries an id.
//
// OpenAI's streaming contract: the id and function.name arrive on the FIRST
// fragment of a tool call; later fragments carry only `index` + argument
// deltas. Some providers instead open a brand-new `index` in a late fragment
// and omit the id entirely. Strict OpenAI-compatible clients
// (@ai-sdk/openai-compatible) then throw
// "AI_InvalidResponseDataError: Expected 'id' to be a string." and abort the
// whole turn.
//
// Fix: remember the id per tool-call index, and mint one only when a fragment
// opens an index the client has not seen yet. Continuation fragments of a known
// index are left alone (clients match them by index; the id belongs on the first
// fragment only). A fragment without an index continues the most recent call, so
// it reuses that call's id instead of minting a fresh one.
//
// Returns true when a chunk was modified.
const LAST_TOOL_CALL_ID = Symbol("last-tool-call-id");
const MINTED_TOOL_CALL_COUNT = Symbol("minted-tool-call-count");

export function ensureStreamToolCallIds(chunk, seenIds) {
  if (!chunk?.choices?.length) return false;
  let changed = false;

  for (const choice of chunk.choices) {
    const calls = choice?.delta?.tool_calls;
    if (!Array.isArray(calls)) continue;

    for (const tc of calls) {
      if (!tc || typeof tc !== "object") continue;
      const hasIndex = tc.index !== undefined && tc.index !== null;

      if (typeof tc.id === "string" && tc.id.length > 0) {
        if (hasIndex) seenIds.set(tc.index, tc.id);
        seenIds.set(LAST_TOOL_CALL_ID, tc.id);
        continue;
      }

      if (hasIndex) {
        if (seenIds.has(tc.index)) continue; // continuation of a call the client already has
        const id = fallbackToolCallId(tc.index);
        tc.id = id;
        seenIds.set(tc.index, id);
        seenIds.set(LAST_TOOL_CALL_ID, id);
        changed = true;
        continue;
      }

      // No index. A fragment naming a function opens a NEW call (parallel index-less
      // calls must not share an id); a pure argument fragment continues the most recent
      // call, or opens one if there is none yet. Minted ids carry a per-stream counter,
      // since two calls can open within the same millisecond.
      const opensCall = typeof tc.function?.name === "string" && tc.function.name.length > 0;
      const last = seenIds.get(LAST_TOOL_CALL_ID);
      let id = last;
      if (opensCall || !last) {
        const n = (seenIds.get(MINTED_TOOL_CALL_COUNT) || 0) + 1;
        seenIds.set(MINTED_TOOL_CALL_COUNT, n);
        id = `${fallbackToolCallId()}_${n}`;
      }
      tc.id = id;
      seenIds.set(LAST_TOOL_CALL_ID, id);
      changed = true;
    }
  }

  return changed;
}

// Fix invalid id (generic or too short)
export function fixInvalidId(parsed) {
  if (parsed.id && (parsed.id === "chat" || parsed.id === "completion" || parsed.id.length < 8)) {
    const fallbackId = parsed.extend_fields?.requestId || 
                      parsed.extend_fields?.traceId || 
                      Date.now().toString(36);
    parsed.id = `chatcmpl-${fallbackId}`;
    return true;
  }
  return false;
}

function cleanUsagePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return payload;
  }

  let cleaned = payload;

  if ("usage" in cleaned) {
    if (cleaned.usage === null) {
      const { usage, ...payloadWithoutUsage } = cleaned;
      cleaned = payloadWithoutUsage;
    } else if (typeof cleaned.usage === "object" && cleaned.usage.perf_metrics === null) {
      const { perf_metrics, ...usageWithoutPerf } = cleaned.usage;
      cleaned = { ...cleaned, usage: usageWithoutPerf };
    }
  }

  if (cleaned.response && typeof cleaned.response === "object" && !Array.isArray(cleaned.response)) {
    const cleanedResponse = cleanUsagePayload(cleaned.response);
    if (cleanedResponse !== cleaned.response) {
      cleaned = { ...cleaned, response: cleanedResponse };
    }
  }

  return cleaned;
}

// Format output as SSE
export function formatSSE(data, sourceFormat) {
  if (data === null || data === undefined) return "data: null\n\n";
  if (data && data.done) return "data: [DONE]\n\n";

  // OpenAI Responses API format
  if (data && data.event && data.data) {
    const cleanedEventData = cleanUsagePayload(data.data);
    return `event: ${data.event}\ndata: ${JSON.stringify(cleanedEventData)}\n\n`;
  }

  data = cleanUsagePayload(data);

  // Claude format
  if (sourceFormat === FORMATS.CLAUDE && data && data.type) {
    return `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  return `data: ${JSON.stringify(data)}\n\n`;
}

// Terminal frames for a stream that aborted after HTTP 200 was already sent, so
// the status code can no longer change. OpenAI-compatible clients (openai-python
// raises APIError on any `data:` payload carrying an `error` key, checked before
// [DONE]) need the error frame first, then [DONE]; Anthropic clients need
// `event: error`. Never fabricate a successful finish_reason instead.
//
// Returns encoded bytes: onAbortTerminal callbacks are enqueued verbatim, same
// as buildAbortedResponsesTerminalBytes.
//
// NOTE: non-SSE client formats (Ollama NDJSON) get an SSE frame here — dead in
// practice because detectFormatByEndpoint never resolves to OLLAMA.
export function buildStreamErrorBytes(statusCode, message, clientFormat) {
  const { error } = buildErrorBody(statusCode, message);

  const sse = clientFormat === FORMATS.CLAUDE
    ? formatSSE({ type: "error", error }, FORMATS.CLAUDE)
    : clientFormat === FORMATS.OPENAI
      // finish_reason chunk so clients keyed on it don't see an "empty stream"
      ? formatSSE({ error }, clientFormat) +
        formatSSE({
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          choices: [{ index: 0, delta: {}, finish_reason: "error" }]
        }, clientFormat) + SSE_DONE
      : formatSSE({ error }, clientFormat) + SSE_DONE;

  return sharedEncoder.encode(sse);
}
