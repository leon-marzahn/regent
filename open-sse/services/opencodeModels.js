const OPENCODE_MODELS_URL = "https://opencode.ai/zen/v1/models";
const OPENCODE_MODELS_TIMEOUT_MS = 5000;
const OPENCODE_MODELS_TTL_MS = 5 * 60 * 1000;
const KNOWN_FREE_MODELS = new Set(["big-pickle"]);
const RETIRED_FREE_MODELS = new Set(["deepseek-v4-flash-free"]);

const modelId = (m) => m?.id || m?.name;

const isServedFreeModel = (m) => {
  const id = modelId(m);
  if (typeof id !== "string" || RETIRED_FREE_MODELS.has(id)) return false;
  return id.endsWith("-free") || KNOWN_FREE_MODELS.has(id);
};

function toCatalogRow(m) {
  const id = modelId(m);
  const caps = {};
  if (m.limit?.context) caps.contextWindow = m.limit.context;
  if (m.limit?.output) caps.maxOutput = m.limit.output;
  if (m.capabilities?.reasoning?.supported) caps.reasoning = true;
  if (m.capabilities?.tools?.supported) caps.tools = true;
  return { id, name: m.name || id, capabilities: Object.keys(caps).length ? caps : undefined };
}

async function fetchFreeModels(fetchImpl) {
  try {
    const res = await fetchImpl(OPENCODE_MODELS_URL, {
      headers: { "x-opencode-client": "desktop" },
      cache: "no-store",
      signal: AbortSignal.timeout(OPENCODE_MODELS_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const raw = Array.isArray(data?.models) ? data.models : Array.isArray(data?.data) ? data.data : [];
    const models = raw.filter(isServedFreeModel).map(toCatalogRow);
    return models.length ? { models } : null;
  } catch {
    return null;
  }
}

export function createOpencodeFreeModelsResolver({ fetchImpl = fetch, ttlMs = OPENCODE_MODELS_TTL_MS, now = Date.now } = {}) {
  let cached = null;
  let cachedAt = 0;
  return async function resolveOpencodeFreeModels() {
    if (cached && now() - cachedAt < ttlMs) return cached;
    const result = await fetchFreeModels(fetchImpl);
    if (result) {
      cached = result;
      cachedAt = now();
    }
    return result;
  };
}
