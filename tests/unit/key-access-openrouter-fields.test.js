import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchMock, state } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  state: {
    combos: [],
    keys: {},
    settings: {},
    storedRouting: {},
  },
}));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
  trackPendingRequest: vi.fn(),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => state.settings),
  getModelAliases: vi.fn(async () => ({})),
  getComboByName: vi.fn(async (name) => state.combos.find((c) => c.name === name) || null),
  getProviderNodes: vi.fn(async () => [
    { id: "openai-compatible-chat-n1", type: "openai-compatible", prefix: "compat" },
  ]),
}));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({
  getCombos: vi.fn(async () => state.combos),
}));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeyByKey: vi.fn(async (k) => state.keys[k] || null),
}));
vi.mock("../../src/sse/services/auth.js", async (importOriginal) => ({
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
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: false })),
  clearAccountError: vi.fn(async () => {}),
  extractApiKey: (await importOriginal()).extractApiKey,
  isValidApiKey: vi.fn(async () => true),
}));
vi.mock("../../src/sse/services/stepReadiness.js", () => ({
  isStepReady: vi.fn(async () => true),
}));
vi.mock("../../src/sse/services/tokenRefresh.js", () => ({
  updateProviderCredentials: vi.fn(async () => {}),
  checkAndRefreshToken: vi.fn(async (_p, c) => ({ ...c })),
}));

const { handleChat } = await import("../../src/sse/handlers/chat.js");

function openaiJsonResponse(text) {
  return new Response(
    JSON.stringify({
      id: "chatcmpl_fake_1",
      object: "chat.completion",
      created: 1,
      model: "gpt-4o",
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function sendChat(body, apiKey) {
  return handleChat(
    new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        stream: false,
        messages: [{ role: "user", content: "hi" }],
        ...body,
      }),
    }),
  );
}

function lastUpstreamBody() {
  const call = fetchMock.mock.calls.at(-1);
  expect(call).toBeDefined();
  return JSON.parse(call[1].body);
}

const PROVIDERS = [
  ["openrouter", "openrouter/openai/gpt-4o"],
  ["kilocode", "kilocode/openai/gpt-4o"],
  ["kilo-gateway", "kilo-gateway/openai/gpt-4o"],
  ["openai-compatible-chat-n1", "openai-compatible-chat-n1/gpt-4o"],
];

const OVERRIDE_CASES = [
  ["models", { models: ["anthropic/claude-opus-4", "openai/o3"] }],
  ["route", { route: "fallback" }],
  ["plugins", { plugins: [{ id: "web", max_results: 3 }] }],
];

beforeEach(() => {
  vi.clearAllMocks();
  state.combos = [
    {
      id: "c-or",
      name: "OrCombo",
      models: ["openrouter/openai/gpt-4o", "kilocode/openai/gpt-4o"],
    },
  ];
  state.settings = { requireApiKey: false, comboStrategy: "fallback" };
  state.storedRouting = {};
  state.keys = {
    "sk-open": {
      id: "k-open",
      name: "open",
      isActive: true,
      access: { restricted: false, allow: [] },
    },
    "sk-restricted": {
      id: "k-res",
      name: "restricted",
      isActive: true,
      access: {
        restricted: true,
        allow: [
          "openrouter/openai/gpt-4o",
          "openrouter/deepseek/deepseek-r1",
          "kilocode/openai/gpt-4o",
          "kilo-gateway/openai/gpt-4o",
          "openai-compatible-chat-n1/gpt-4o",
        ],
      },
    },
    "sk-combo": {
      id: "k-combo",
      name: "combo",
      isActive: true,
      access: { restricted: true, allow: ["OrCombo"] },
    },
  };
  fetchMock.mockImplementation(async () => openaiJsonResponse("ok"));
});

describe("restricted keys strip OpenRouter model/plugin override fields", () => {
  describe.each(PROVIDERS)("%s (%s)", (_provider, model) => {
    it.each(OVERRIDE_CASES)(
      "strips %s before the request reaches the upstream",
      async (field, payload) => {
        const res = await sendChat({ model, ...payload }, "sk-restricted");
        expect(res.status).toBe(200);
        const sent = lastUpstreamBody();
        expect(sent).not.toHaveProperty(field);
      },
    );
  });

  it("leaves an unrestricted key's body unchanged on OpenRouter", async () => {
    const res = await sendChat(
      {
        model: "openrouter/openai/gpt-4o",
        models: ["anthropic/claude-opus-4"],
        route: "fallback",
        plugins: [{ id: "web" }],
        provider: { only: ["openai"] },
        transforms: ["middle-out"],
      },
      "sk-open",
    );
    expect(res.status).toBe(200);
    const sent = lastUpstreamBody();
    expect(sent.models).toEqual(["anthropic/claude-opus-4"]);
    expect(sent.route).toBe("fallback");
    expect(sent.plugins).toEqual([{ id: "web" }]);
    expect(sent.provider).toEqual({ only: ["openai"] });
    expect(sent.transforms).toEqual(["middle-out"]);
  });

  it("preserves provider routing (client and operator-stored) while stripping overrides", async () => {
    state.storedRouting.openrouter = { only: ["google-vertex/global"] };
    const res = await sendChat(
      {
        model: "openrouter/openai/gpt-4o",
        models: ["anthropic/claude-opus-4"],
        route: "fallback",
        plugins: [{ id: "web" }],
        provider: { sort: "price" },
      },
      "sk-restricted",
    );
    expect(res.status).toBe(200);
    const sent = lastUpstreamBody();
    expect(sent).not.toHaveProperty("models");
    expect(sent).not.toHaveProperty("route");
    expect(sent).not.toHaveProperty("plugins");
    expect(sent.provider).toEqual({ sort: "price", only: ["google-vertex/global"] });
  });

  it("strips before combo expansion so every combo member is covered", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "first failed" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(openaiJsonResponse("from-kilocode"));

    const res = await sendChat(
      {
        model: "OrCombo",
        models: ["anthropic/claude-opus-4"],
        route: "fallback",
        plugins: [{ id: "web" }],
        provider: { only: ["openai"] },
      },
      "sk-combo",
    );
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      const sent = JSON.parse(init.body);
      expect(sent).not.toHaveProperty("models");
      expect(sent).not.toHaveProperty("route");
      expect(sent).not.toHaveProperty("plugins");
      expect(sent.provider).toEqual({ only: ["openai"] });
    }
  });

  it("strips before capacity-adapter augmentation so adapter models are covered", async () => {
    state.settings = {
      requireApiKey: false,
      comboStrategy: "fallback",
      capacityAdapter: {
        vision: {
          enabled: true,
          models: ["kilo-gateway/openai/gpt-4o"],
          strategy: "fallback",
        },
      },
    };
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "primary failed" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(openaiJsonResponse("from-adapter"));

    const res = await sendChat(
      {
        model: "openrouter/deepseek/deepseek-r1",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "describe" },
              { type: "image_url", image_url: { url: "https://example.com/a.png" } },
            ],
          },
        ],
        models: ["anthropic/claude-opus-4"],
        route: "fallback",
        plugins: [{ id: "web" }],
      },
      "sk-restricted",
    );
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      const sent = JSON.parse(init.body);
      expect(sent).not.toHaveProperty("models");
      expect(sent).not.toHaveProperty("route");
      expect(sent).not.toHaveProperty("plugins");
    }
  });
});
