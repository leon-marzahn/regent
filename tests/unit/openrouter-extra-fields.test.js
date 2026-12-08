import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchMock, state } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  state: {
    combos: {},
    storedRouting: {},
  },
}));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
  trackPendingRequest: vi.fn(),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ default: fetchMock, proxyAwareFetch: fetchMock }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));
vi.mock("@/lib/localDb", () => ({ getSettings: vi.fn(async () => ({})) }));
vi.mock("../../src/sse/services/auth.js", () => ({
  getProviderCredentials: vi.fn(async (provider, excluded) => {
    const id = `${provider}-a1`;
    if (excluded.has(id)) return null;
    const providerSpecificData = {};
    if (state.storedRouting[provider]) {
      providerSpecificData.providerRouting = state.storedRouting[provider];
    }
    if (provider.startsWith("openai-compatible-")) {
      providerSpecificData.baseUrl = `http://${provider}.test/v1`;
    }
    return {
      connectionId: id,
      connectionName: "a1",
      apiKey: `sk-${provider}-test`,
      providerSpecificData,
    };
  }),
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: true })),
  clearAccountError: vi.fn(async () => {}),
  extractApiKey: vi.fn(() => null),
  isValidApiKey: vi.fn(async () => true),
}));
vi.mock("../../src/sse/services/model.js", () => ({
  getModelInfo: vi.fn(async (m) => ({
    provider: m.slice(0, m.indexOf("/")),
    model: m.slice(m.indexOf("/") + 1),
  })),
  getComboModels: vi.fn(async (m) => state.combos[m] ?? null),
  stripComboPrefix: (m) => m,
}));
vi.mock("../../src/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: vi.fn(async () => null),
  enforceKeyAccess: vi.fn(async () => null),
  stripRestrictedKeyFields: vi.fn((_ctx, body) => body),
  filterAdapterModels: vi.fn(async (_ctx, models) => models),
  extractClientApiKey: vi.fn(() => null),
}));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: vi.fn(async () => null) }));
vi.mock("../../src/sse/services/stepReadiness.js", () => ({
  isStepReady: vi.fn(async () => true),
}));
vi.mock("../../src/sse/services/tokenRefresh.js", () => ({
  updateProviderCredentials: vi.fn(async () => {}),
  checkAndRefreshToken: vi.fn(async (_p, c) => ({ ...c })),
}));

const { handleChat } = await import("../../src/sse/handlers/chat.js");

const OPENROUTER_EXTRA_FIELDS = ["provider", "transforms", "models", "route", "plugins"];

const ALL_EXTRA_PAYLOAD = {
  provider: { only: ["anthropic"], sort: "price" },
  transforms: ["middle-out"],
  models: ["anthropic/claude-sonnet-4", "openai/gpt-4o"],
  route: "fallback",
  plugins: [{ id: "web" }],
};

function claudeJsonResponse(text) {
  return new Response(
    JSON.stringify({
      id: "msg_fake_1",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-5",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function openaiJsonResponse(text) {
  return new Response(
    JSON.stringify({
      id: "chatcmpl_fake_1",
      object: "chat.completion",
      created: 1,
      model: "anthropic/claude-sonnet-4",
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function strictAnthropicResponse(body, text = "from-claude") {
  for (const field of OPENROUTER_EXTRA_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) {
      return new Response(
        JSON.stringify({
          type: "error",
          error: {
            type: "invalid_request_error",
            message: `${field}: Extra inputs are not permitted`,
          },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
  }
  return claudeJsonResponse(text);
}

function postMessages(body, extraHeaders = {}) {
  return handleChat(
    new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", ...extraHeaders },
      body: JSON.stringify(body),
    }),
  );
}

function postChatCompletions(body, extraHeaders = {}) {
  return handleChat(
    new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", ...extraHeaders },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  state.combos = {};
  state.storedRouting = {};
});

describe("OpenRouter-only extra fields on non-OpenRouter upstreams", () => {
  it("drops top-level provider on a Claude-format request to Claude (translated path)", async () => {
    const received = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(init.body);
      received.push(parsed);
      return strictAnthropicResponse(parsed);
    });

    const res = await postMessages({
      model: "claude/claude-sonnet-4-5",
      max_tokens: 64,
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      provider: { only: ["anthropic"] },
    });

    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]).not.toHaveProperty("provider");
  });

  it("drops top-level provider on a Claude Code native passthrough request to Claude", async () => {
    const received = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(init.body);
      received.push(parsed);
      return strictAnthropicResponse(parsed);
    });

    const res = await postMessages(
      {
        model: "claude/claude-sonnet-4-5",
        max_tokens: 64,
        stream: false,
        messages: [{ role: "user", content: "hi" }],
        ...ALL_EXTRA_PAYLOAD,
      },
      { "user-agent": "claude-cli/2.1.0 (external, cli)" },
    );

    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    for (const field of OPENROUTER_EXTRA_FIELDS) {
      expect(received[0]).not.toHaveProperty(field);
    }
  });

  it("drops all OpenRouter-only fields on an OpenAI-format request to a non-OpenRouter upstream", async () => {
    const received = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(init.body);
      received.push(parsed);
      return openaiJsonResponse("from-groq");
    });

    const res = await postChatCompletions({
      model: "groq/llama-3.3-70b-versatile",
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      ...ALL_EXTRA_PAYLOAD,
    });

    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    for (const field of OPENROUTER_EXTRA_FIELDS) {
      expect(received[0]).not.toHaveProperty(field);
    }
  });

  it("keeps client provider and merges stored routing on OpenRouter for OpenAI-format clients", async () => {
    state.storedRouting.openrouter = { only: ["google-vertex/global"], allow_fallbacks: false };
    const received = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(init.body);
      received.push(parsed);
      return openaiJsonResponse("from-openrouter");
    });

    const res = await postChatCompletions({
      model: "openrouter/anthropic/claude-sonnet-4",
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      ...ALL_EXTRA_PAYLOAD,
    });

    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].provider).toEqual({
      only: ["google-vertex/global"],
      allow_fallbacks: false,
      sort: "price",
    });
    expect(received[0].transforms).toEqual(ALL_EXTRA_PAYLOAD.transforms);
    expect(received[0].models).toEqual(ALL_EXTRA_PAYLOAD.models);
    expect(received[0].route).toBe("fallback");
    expect(received[0].plugins).toEqual(ALL_EXTRA_PAYLOAD.plugins);
  });

  it("carries over only provider (not models, route, plugins, or transforms) on Claude-format requests to OpenRouter", async () => {
    const received = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(init.body);
      received.push(parsed);
      return openaiJsonResponse("from-openrouter");
    });

    const res = await postMessages({
      model: "openrouter/anthropic/claude-sonnet-4",
      max_tokens: 64,
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      ...ALL_EXTRA_PAYLOAD,
    });

    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].provider).toEqual(ALL_EXTRA_PAYLOAD.provider);
    expect(received[0]).not.toHaveProperty("models");
    expect(received[0]).not.toHaveProperty("route");
    expect(received[0]).not.toHaveProperty("plugins");
    expect(received[0]).not.toHaveProperty("transforms");
  });

  it("keeps OpenRouter fields for OpenAI-format requests to OpenRouter-backed kilocode and custom openai-compatible nodes", async () => {
    const received = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(init.body);
      received.push(parsed);
      return openaiJsonResponse("from-compat");
    });

    const kiloRes = await postChatCompletions({
      model: "kilocode/anthropic/claude-sonnet-4-20250514",
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      ...ALL_EXTRA_PAYLOAD,
    });
    expect(kiloRes.status).toBe(200);

    const compatRes = await postChatCompletions({
      model: "openai-compatible-chat-custom/my-model",
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      ...ALL_EXTRA_PAYLOAD,
    });
    expect(compatRes.status).toBe(200);

    expect(received).toHaveLength(2);
    for (const body of received) {
      expect(body.provider).toEqual(ALL_EXTRA_PAYLOAD.provider);
      expect(body.transforms).toEqual(ALL_EXTRA_PAYLOAD.transforms);
      expect(body.models).toEqual(ALL_EXTRA_PAYLOAD.models);
    }
  });

  it("combo [openrouter, claude] completes on OpenRouter with provider and falls back to Claude without it", async () => {
    state.combos["or-then-claude"] = [
      "openrouter/anthropic/claude-sonnet-4",
      "claude/claude-sonnet-4-5",
    ];
    state.storedRouting.openrouter = { allow_fallbacks: false };

    let failOpenRouter = false;
    const calls = [];
    fetchMock.mockImplementation(async (url, init) => {
      const host = new URL(url).host;
      const body = JSON.parse(init.body);
      calls.push({ host, body });
      if (host.includes("openrouter")) {
        if (failOpenRouter) {
          return new Response(JSON.stringify({ error: { message: "upstream down" } }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        }
        return openaiJsonResponse("from-openrouter");
      }
      return strictAnthropicResponse(body, "from-claude");
    });

    const requestBody = {
      model: "or-then-claude",
      max_tokens: 64,
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      provider: { only: ["anthropic"], sort: "price" },
    };

    const firstRes = await postMessages(requestBody, {
      "user-agent": "claude-cli/2.1.0 (external, cli)",
    });
    expect(firstRes.status).toBe(200);
    const firstJson = await firstRes.json();
    expect(firstJson.content[0].text).toBe("from-openrouter");
    expect(calls).toHaveLength(1);
    expect(calls[0].host).toContain("openrouter");
    expect(calls[0].body.provider).toEqual({
      only: ["anthropic"],
      sort: "price",
      allow_fallbacks: false,
    });

    calls.length = 0;
    failOpenRouter = true;

    const fallbackRes = await postMessages(requestBody, {
      "user-agent": "claude-cli/2.1.0 (external, cli)",
    });
    expect(fallbackRes.status).toBe(200);
    const fallbackJson = await fallbackRes.json();
    expect(fallbackJson.content[0].text).toBe("from-claude");
    expect(calls).toHaveLength(2);
    expect(calls[0].host).toContain("openrouter");
    expect(calls[0].body.provider).toEqual({
      only: ["anthropic"],
      sort: "price",
      allow_fallbacks: false,
    });
    expect(calls[1].host).toContain("anthropic");
    expect(calls[1].body).not.toHaveProperty("provider");
  });

  it("combo [claude, openrouter] keeps provider for OpenRouter after Claude fails", async () => {
    state.combos["claude-then-or"] = [
      "claude/claude-sonnet-4-5",
      "openrouter/anthropic/claude-sonnet-4",
    ];

    const calls = [];
    fetchMock.mockImplementation(async (url, init) => {
      const host = new URL(url).host;
      const body = JSON.parse(init.body);
      calls.push({ host, body });
      if (host.includes("anthropic")) {
        return new Response(
          JSON.stringify({
            type: "error",
            error: { type: "api_error", message: "upstream error" },
          }),
          {
            status: 500,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return openaiJsonResponse("from-openrouter-fallback");
    });

    const res = await postMessages(
      {
        model: "claude-then-or",
        max_tokens: 64,
        stream: false,
        messages: [{ role: "user", content: "hi" }],
        provider: { only: ["anthropic"] },
      },
      { "user-agent": "claude-cli/2.1.0 (external, cli)" },
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.content[0].text).toBe("from-openrouter-fallback");
    expect(calls).toHaveLength(2);
    expect(calls[0].host).toContain("anthropic");
    expect(calls[0].body).not.toHaveProperty("provider");
    expect(calls[1].host).toContain("openrouter");
    expect(calls[1].body.provider).toEqual({ only: ["anthropic"] });
  });
});
