import { FORMATS } from "../formats.js";

// Cache-write count from an OpenAI-shaped prompt_tokens_details: ours (buildUsage) is
// cache_creation_tokens, OpenRouter reports cache_write_tokens. undefined when absent.
export function openaiCacheWriteTokens(details) {
  return details?.cache_creation_tokens ?? details?.cache_write_tokens;
}

export function openaiCacheReadTokens(details) {
  return details?.cached_tokens ?? details?.cache_tokens;
}

// USD the request actually cost, as an aggregator reports it in usage (OpenRouter:
// `cost`, which with BYOK is only OpenRouter's fee; the upstream then bills
// cost_details.upstream_inference_cost to the user's own key). undefined when absent.
export function reportedUsageCost(usage) {
  // Numbers only: a coerced "" or true would override the price table with $0 or $1.
  const cost = usage?.cost;
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return undefined;
  const upstream = usage.cost_details?.upstream_inference_cost;
  return usage.is_byok === true && typeof upstream === "number" && Number.isFinite(upstream) && upstream > 0 ? cost + upstream : cost;
}

// Build OpenAI usage object. Caller computes prompt/completion/total (provider math).
// Optional details added only when > 0 (matches existing claude/gemini/codex behavior).
export function buildUsage({ promptTokens, completionTokens, totalTokens, cachedTokens = 0, cacheCreationTokens = 0, reasoningTokens = 0 }) {
  const usage = { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens };
  if (cachedTokens > 0 || cacheCreationTokens > 0) {
    usage.prompt_tokens_details = {};
    if (cachedTokens > 0) usage.prompt_tokens_details.cached_tokens = cachedTokens;
    if (cacheCreationTokens > 0) usage.prompt_tokens_details.cache_creation_tokens = cacheCreationTokens;
  }
  if (reasoningTokens > 0) {
    usage.completion_tokens_details = { reasoning_tokens: reasoningTokens };
  }
  return usage;
}

const n = (v) => (typeof v === "number" ? v : 0);

// Per-provider raw token field-map + math. Returns buildUsage() args (NOT the usage object).
// Keeps each provider's exact semantics: claude/gemini fold cache+reasoning, others don't.
const USAGE_EXTRACTORS = {
  claude(raw) {
    const input = n(raw.input_tokens), output = n(raw.output_tokens);
    const cacheRead = n(raw.cache_read_input_tokens), cacheCreate = n(raw.cache_creation_input_tokens);
    const prompt = input + cacheRead + cacheCreate;
    return { promptTokens: prompt, completionTokens: output, totalTokens: prompt + output, cachedTokens: cacheRead, cacheCreationTokens: cacheCreate };
  },
  gemini(raw) {
    const cached = n(raw.cachedContentTokenCount);
    const prompt = n(raw.promptTokenCount);
    const thoughts = n(raw.thoughtsTokenCount);
    const total = n(raw.totalTokenCount);
    let candidates = n(raw.candidatesTokenCount);
    // Fallback: derive candidates from total when upstream omits it
    if (candidates === 0 && total > 0) {
      candidates = total - prompt - thoughts;
      if (candidates < 0) candidates = 0;
    }
    return { promptTokens: prompt, completionTokens: candidates + thoughts, totalTokens: total, cachedTokens: cached, reasoningTokens: thoughts };
  },
  kiro(raw) {
    const input = n(raw.inputTokens), output = n(raw.outputTokens);
    // ponytail: Amazon Q (Kiro upstream) does not expose cache fields today,
    // but pass through any cache_read/cache_creation/cached_tokens if the
    // event shape grows them later so cost tracking keeps working without
    // a second pass.
    const cached = n(raw.cache_read_input_tokens) || n(raw.cachedTokens) || n(raw.cached_tokens);
    const cacheCreation = n(raw.cache_creation_input_tokens);
    const out = { promptTokens: input, completionTokens: output, totalTokens: input + output };
    if (cached > 0) out.cachedTokens = cached;
    if (cacheCreation > 0) out.cacheCreationTokens = cacheCreation;
    return out;
  },
  ollama(raw) {
    const input = n(raw.prompt_eval_count),
      output = n(raw.eval_count),
      // prompt_eval_cached_count is a cache-read subset of prompt_eval_count
      // (Ollama reports prompt tokens cache-INCLUSIVE, matching OpenAI/Gemini).
      cached = n(raw.prompt_eval_cached_count);
    return { promptTokens: input, completionTokens: output, totalTokens: input + output, cachedTokens: cached };
  },
  commandcode(raw) {
    const input = n(raw.inputTokens), output = n(raw.outputTokens);
    const total = typeof raw.totalTokens === "number" ? raw.totalTokens : input + output;
    const cached = n(raw.inputTokenDetails?.cacheReadTokens);
    const cacheCreate = n(raw.inputTokenDetails?.cacheWriteTokens);
    return { promptTokens: input, completionTokens: output, totalTokens: total, cachedTokens: cached, cacheCreationTokens: cacheCreate };
  },
};

// OpenAI usage → Gemini usageMetadata for Gemini-format clients. OpenAI
// completion_tokens includes reasoning; Gemini reports thoughts separately from
// candidates, so candidates + thoughts = completion (no double count).
export function toGeminiUsageMetadata(usage) {
  if (!usage || typeof usage !== "object") return null;
  const completion = n(usage.completion_tokens);
  const reasoning = n(usage.completion_tokens_details?.reasoning_tokens);
  const meta = {
    promptTokenCount: n(usage.prompt_tokens),
    candidatesTokenCount: Math.max(0, completion - reasoning),
    totalTokenCount: n(usage.total_tokens),
  };
  if (reasoning > 0) meta.thoughtsTokenCount = reasoning;
  const cached = n(openaiCacheReadTokens(usage.prompt_tokens_details));
  if (cached > 0) meta.cachedContentTokenCount = cached;
  return meta;
}

// Convert provider-native usage object → OpenAI usage. Returns null if no extractor/raw.
export function toOpenAIUsage(raw, kind) {
  const extract = USAGE_EXTRACTORS[kind];
  if (!extract || !raw || typeof raw !== "object") return null;
  return buildUsage(extract(raw));
}

export function claudeUsageFromOpenAI(usage) {
  const cacheRead = n(openaiCacheReadTokens(usage?.prompt_tokens_details));
  const cacheCreate = n(openaiCacheWriteTokens(usage?.prompt_tokens_details));
  return {
    input_tokens: Math.max(0, n(usage?.prompt_tokens) - cacheRead - cacheCreate),
    output_tokens: n(usage?.completion_tokens),
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreate,
  };
}

export function mergeClaudeUsage(prev, patch) {
  const input = typeof patch.input_tokens === "number" ? patch.input_tokens : n(prev?.input_tokens);
  const output = typeof patch.output_tokens === "number" ? patch.output_tokens : n(prev?.output_tokens);
  const cacheRead =
    typeof patch.cache_read_input_tokens === "number"
      ? patch.cache_read_input_tokens
      : n(prev?.cache_read_input_tokens);
  const cacheCreate =
    typeof patch.cache_creation_input_tokens === "number"
      ? patch.cache_creation_input_tokens
      : n(prev?.cache_creation_input_tokens);
  const merged = { input_tokens: input, output_tokens: output };
  if (cacheRead > 0) merged.cache_read_input_tokens = cacheRead;
  if (cacheCreate > 0) merged.cache_creation_input_tokens = cacheCreate;
  return merged;
}

export function mergeOpenAIUsageAsClaude(prev, rawUsage) {
  const converted = claudeUsageFromOpenAI(rawUsage);
  const patch = {};
  if (typeof rawUsage.prompt_tokens === "number") patch.input_tokens = converted.input_tokens;
  if (typeof rawUsage.completion_tokens === "number") patch.output_tokens = converted.output_tokens;
  if (typeof openaiCacheReadTokens(rawUsage.prompt_tokens_details) === "number") {
    patch.cache_read_input_tokens = converted.cache_read_input_tokens;
  }
  if (typeof openaiCacheWriteTokens(rawUsage.prompt_tokens_details) === "number") {
    patch.cache_creation_input_tokens = converted.cache_creation_input_tokens;
  }
  const merged = mergeClaudeUsage(prev, patch);
  const costUsd = reportedUsageCost(rawUsage) ?? prev?.cost_usd;
  if (costUsd !== undefined) merged.cost_usd = costUsd;
  return merged;
}

function copyDefined(target, source, keys) {
  if (!source || typeof source !== "object") return target;
  for (const key of keys) {
    if (source[key] !== undefined) target[key] = source[key];
  }
  return target;
}

function mergeDetail(rawDetail, patch) {
  return rawDetail && typeof rawDetail === "object" ? { ...rawDetail, ...patch } : patch;
}

function buildUsageFromCanonical(canonical) {
  return buildUsage({
    promptTokens: canonical.prompt_tokens,
    completionTokens: canonical.completion_tokens,
    totalTokens: canonical.total_tokens,
    cachedTokens: canonical.cached_tokens,
    cacheCreationTokens: canonical.cache_creation_input_tokens,
    reasoningTokens: canonical.reasoning_tokens || 0,
  });
}

const USAGE_FORMAT_ALIASES = {
  [FORMATS.GEMINI_CLI]: FORMATS.GEMINI,
  [FORMATS.ANTIGRAVITY]: FORMATS.GEMINI,
  [FORMATS.OPENAI_RESPONSE]: FORMATS.OPENAI_RESPONSES,
};

export function resolveUsageFormat(format) {
  return USAGE_FORMAT_ALIASES[format] || format;
}

const CLIENT_FORMATTERS = {
  [FORMATS.CLAUDE]: (canonical, raw) => {
    const cached = canonical.cached_tokens || 0;
    const cacheCreation = canonical.cache_creation_input_tokens || 0;
    const out = {
      input_tokens: Math.max(0, canonical.prompt_tokens - cached - cacheCreation),
      output_tokens: canonical.completion_tokens,
    };
    if (cached > 0 || raw?.cache_read_input_tokens !== undefined) {
      out.cache_read_input_tokens = cached;
    }
    if (cacheCreation > 0 || raw?.cache_creation_input_tokens !== undefined) {
      out.cache_creation_input_tokens = cacheCreation;
    }
    return copyDefined(out, raw, ["cache_creation", "server_tool_use", "service_tier", "estimated"]);
  },
  [FORMATS.OPENAI_RESPONSES]: (canonical, raw) => {
    const cached = canonical.cached_tokens || 0;
    const reasoning = canonical.reasoning_tokens || 0;
    const out = {
      input_tokens: canonical.prompt_tokens,
      output_tokens: canonical.completion_tokens,
      total_tokens: canonical.total_tokens,
    };
    if (cached > 0 || raw?.input_tokens_details?.cached_tokens !== undefined) {
      out.input_tokens_details = mergeDetail(raw?.input_tokens_details, { cached_tokens: cached });
    }
    if (reasoning > 0 || raw?.output_tokens_details?.reasoning_tokens !== undefined) {
      out.output_tokens_details = mergeDetail(raw?.output_tokens_details, { reasoning_tokens: reasoning });
    }
    return copyDefined(out, raw, ["estimated"]);
  },
  [FORMATS.GEMINI]: (canonical) => toGeminiUsageMetadata(buildUsageFromCanonical(canonical)),
  default: (canonical, raw) => copyDefined(buildUsageFromCanonical(canonical), raw, ["credits", "credit_unit", "estimated"]),
};

export function fromCanonicalUsage(canonical, format, raw = null) {
  if (!canonical || typeof canonical !== "object") return null;
  const formatter = CLIENT_FORMATTERS[resolveUsageFormat(format)] || CLIENT_FORMATTERS.default;
  return formatter(canonical, raw);
}
