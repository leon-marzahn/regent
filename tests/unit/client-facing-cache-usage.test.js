import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchMock, saveRequestUsage, appendRequestLog, saveRequestDetail } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  saveRequestUsage: vi.fn(async () => {}),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
}));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog,
  saveRequestDetail,
  saveRequestUsage,
  trackPendingRequest: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { formatDoneLine } = await import("../../open-sse/handlers/chatCore/requestDetail.js");
const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { claudeToOpenAIResponse } = await import("../../open-sse/translator/response/claude-to-openai.js");
const { canonicalizeUsage, formatClientUsage, stripClientUsage } = await import(
  "../../open-sse/utils/usageTracking.js"
);

const CLAUDE_USAGE = {
  input_tokens: 1000,
  output_tokens: 20,
  cache_read_input_tokens: 900,
  cache_creation_input_tokens: 50,
};

const OPENAI_USAGE = {
  prompt_tokens: 1950,
  completion_tokens: 20,
  total_tokens: 1970,
  prompt_tokens_details: {
    cached_tokens: 900,
    cache_creation_tokens: 50,
  },
};

const EXPECTED_OPENAI = {
  prompt_tokens: 1950,
  completion_tokens: 20,
  total_tokens: 1970,
  prompt_tokens_details: {
    cached_tokens: 900,
    cache_creation_tokens: 50,
  },
};

const EXPECTED_RESPONSES = {
  input_tokens: 1950,
  output_tokens: 20,
  total_tokens: 1970,
  input_tokens_details: {
    cached_tokens: 900,
  },
};

const EXPECTED_CLAUDE = {
  input_tokens: 1000,
  output_tokens: 20,
  cache_read_input_tokens: 900,
  cache_creation_input_tokens: 50,
};

const EXPECTED_CANONICAL = {
  prompt_tokens: 1950,
  completion_tokens: 20,
  total_tokens: 1970,
  cached_tokens: 900,
  cache_creation_input_tokens: 50,
};

const CLAUDE_MODEL = "claude-sonnet-4-5";
const OPENAI_MODEL = "gpt-4o";

function claudeUpstream(_url, init) {
  const body = JSON.parse(init.body);
  if (!body.stream) {
    return Response.json({
      id: "msg_cache_1",
      type: "message",
      role: "assistant",
      model: CLAUDE_MODEL,
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: CLAUDE_USAGE,
    });
  }
  const events = [
    {
      event: "message_start",
      data: {
        type: "message_start",
        message: {
          id: "msg_cache_1",
          type: "message",
          role: "assistant",
          model: CLAUDE_MODEL,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 1000,
            output_tokens: 1,
            cache_read_input_tokens: 900,
            cache_creation_input_tokens: 50,
          },
        },
      },
    },
    {
      event: "content_block_start",
      data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    },
    {
      event: "content_block_delta",
      data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    {
      event: "message_delta",
      data: {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 20 },
      },
    },
    { event: "message_stop", data: { type: "message_stop" } },
  ];
  const sse = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join("");
  return new Response(sse, { headers: { "content-type": "text/event-stream" } });
}

function openaiUpstream(_url, init) {
  const body = JSON.parse(init.body);
  const base = {
    id: "chatcmpl-cache-1",
    object: "chat.completion.chunk",
    created: 1700000000,
    model: OPENAI_MODEL,
  };
  if (!body.stream) {
    return Response.json({
      ...base,
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: OPENAI_USAGE,
    });
  }
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { ...base, choices: [], usage: OPENAI_USAGE },
  ];
  const sse = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(sse, { headers: { "content-type": "text/event-stream" } });
}

const CLIENTS = {
  openai: {
    endpoint: "/v1/chat/completions",
    sourceFormat: FORMATS.OPENAI,
    body: (model, stream, extra = {}) => ({
      model,
      stream,
      messages: [{ role: "user", content: "hi" }],
      ...extra,
    }),
  },
  responses: {
    endpoint: "/v1/responses",
    sourceFormat: FORMATS.OPENAI_RESPONSES,
    body: (model, stream) => ({
      model,
      stream,
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
    }),
  },
  claude: {
    endpoint: "/v1/messages",
    sourceFormat: FORMATS.CLAUDE,
    body: (model, stream) => ({
      model,
      stream,
      max_tokens: 64,
      messages: [{ role: "user", content: "hi" }],
    }),
  },
};

async function callGateway({ client, stream, provider, model, extra = {} }) {
  const spec = CLIENTS[client];
  const body = spec.body(model, stream, extra);
  const result = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-test-fake" },
    clientRawRequest: { endpoint: spec.endpoint, body, headers: {} },
    connectionId: "conn-cache-test",
    apiKey: "sk-client-test",
    sourceFormatOverride: spec.sourceFormat,
  });
  expect(result.success).toBe(true);
  const text = await result.response.text();
  await new Promise((r) => setTimeout(r, 0));
  return text;
}

function parseOpenAISSE(text) {
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
    .map((l) => JSON.parse(l.slice(6)));
}

function parseNamedSSE(text) {
  return text
    .split("\n\n")
    .map((block) => {
      const event = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      return data && data !== "[DONE]" ? { event, data: JSON.parse(data) } : null;
    })
    .filter(Boolean);
}

const storedUsage = () => saveRequestUsage.mock.calls.at(-1)[0].tokens;

beforeEach(() => {
  fetchMock.mockReset();
  saveRequestUsage.mockClear();
  appendRequestLog.mockClear();
  saveRequestDetail.mockClear();
});

describe("client-facing usage with cache (Claude upstream)", () => {
  beforeEach(() => {
    fetchMock.mockImplementation(claudeUpstream);
  });

  it("OpenAI chat non-streaming returns inclusive 1950 and keeps stored usage unchanged", async () => {
    const text = await callGateway({
      client: "openai",
      stream: false,
      provider: "anthropic",
      model: CLAUDE_MODEL,
    });
    const body = JSON.parse(text);
    expect(body.usage).toEqual(EXPECTED_OPENAI);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
    expect(appendRequestLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "200 OK",
        tokens: expect.objectContaining({
          prompt_tokens: 1000,
          completion_tokens: 20,
          cache_read_input_tokens: 900,
          cache_creation_input_tokens: 50,
        }),
      }),
    );
    expect(saveRequestDetail).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "success",
        tokens: expect.objectContaining({
          prompt_tokens: 1000,
          completion_tokens: 20,
          cache_read_input_tokens: 900,
          cache_creation_input_tokens: 50,
        }),
      }),
    );
    expect(formatDoneLine({ usage: storedUsage(), latency: { total: 12 } })).toBe(
      "DONE 12ms · IN 1950 (CACHE ↻900 +50) · OUT 20",
    );
  });

  it("OpenAI chat streaming returns inclusive 1950 once on the include_usage trailer", async () => {
    const text = await callGateway({
      client: "openai",
      stream: true,
      provider: "anthropic",
      model: CLAUDE_MODEL,
      extra: { stream_options: { include_usage: true } },
    });
    const chunks = parseOpenAISSE(text);
    const finish = chunks.find((c) => c.choices?.[0]?.finish_reason);
    const trailer = chunks.find((c) => Array.isArray(c.choices) && c.choices.length === 0 && c.usage);
    expect(finish.usage).toBeUndefined();
    expect(trailer.usage).toEqual(EXPECTED_OPENAI);
    expect(chunks.filter((c) => c.usage)).toHaveLength(1);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("Responses non-streaming returns inclusive 1950 with input_tokens_details.cached_tokens", async () => {
    const text = await callGateway({
      client: "responses",
      stream: false,
      provider: "anthropic",
      model: CLAUDE_MODEL,
    });
    const body = JSON.parse(text);
    expect(body.object).toBe("response");
    expect(body.usage).toEqual(EXPECTED_RESPONSES);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("Responses streaming returns inclusive 1950 on response.completed", async () => {
    const text = await callGateway({
      client: "responses",
      stream: true,
      provider: "anthropic",
      model: CLAUDE_MODEL,
    });
    const completed = parseNamedSSE(text).find((e) => e.data?.type === "response.completed");
    expect(completed.data.response.usage).toEqual(EXPECTED_RESPONSES);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("Claude non-streaming returns exclusive 1000 with separate cache fields", async () => {
    const text = await callGateway({
      client: "claude",
      stream: false,
      provider: "anthropic",
      model: CLAUDE_MODEL,
    });
    const body = JSON.parse(text);
    expect(body.usage).toEqual(EXPECTED_CLAUDE);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("Claude streaming preserves exclusive 1000 and separate cache fields", async () => {
    const text = await callGateway({
      client: "claude",
      stream: true,
      provider: "anthropic",
      model: CLAUDE_MODEL,
    });
    const events = parseNamedSSE(text);
    const start = events.find((e) => e.data?.type === "message_start");
    const delta = events.find((e) => e.data?.type === "message_delta");
    expect(start.data.message.usage).toMatchObject({
      input_tokens: 1000,
      cache_read_input_tokens: 900,
      cache_creation_input_tokens: 50,
    });
    expect(delta.data.usage).toEqual({ output_tokens: 20 });
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });
});

describe("client-facing usage with cache (OpenAI upstream)", () => {
  beforeEach(() => {
    fetchMock.mockImplementation(openaiUpstream);
  });

  it("OpenAI chat non-streaming returns inclusive 1950", async () => {
    const text = await callGateway({
      client: "openai",
      stream: false,
      provider: "openai-compatible-chat-cache",
      model: OPENAI_MODEL,
    });
    expect(JSON.parse(text).usage).toEqual(EXPECTED_OPENAI);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("OpenAI chat streaming returns inclusive 1950 once on the include_usage trailer", async () => {
    const text = await callGateway({
      client: "openai",
      stream: true,
      provider: "openai-compatible-chat-cache",
      model: OPENAI_MODEL,
      extra: { stream_options: { include_usage: true } },
    });
    const chunks = parseOpenAISSE(text);
    const finish = chunks.find((c) => c.choices?.[0]?.finish_reason);
    const trailer = chunks.find((c) => Array.isArray(c.choices) && c.choices.length === 0 && c.usage);
    expect(finish.usage).toBeUndefined();
    expect(trailer.usage).toEqual(EXPECTED_OPENAI);
    expect(chunks.filter((c) => c.usage)).toHaveLength(1);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("Responses non-streaming returns inclusive 1950 with cached_tokens", async () => {
    const text = await callGateway({
      client: "responses",
      stream: false,
      provider: "openai-compatible-chat-cache",
      model: OPENAI_MODEL,
    });
    const body = JSON.parse(text);
    expect(body.object).toBe("response");
    expect(body.usage).toEqual(EXPECTED_RESPONSES);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("Responses streaming returns inclusive 1950 with cached_tokens", async () => {
    const text = await callGateway({
      client: "responses",
      stream: true,
      provider: "openai-compatible-chat-cache",
      model: OPENAI_MODEL,
    });
    const completed = parseNamedSSE(text).find((e) => e.data?.type === "response.completed");
    expect(completed.data.response.usage).toEqual(EXPECTED_RESPONSES);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("Claude non-streaming returns exclusive 1000 with separate cache fields", async () => {
    const text = await callGateway({
      client: "claude",
      stream: false,
      provider: "openai-compatible-chat-cache",
      model: OPENAI_MODEL,
    });
    expect(JSON.parse(text).usage).toEqual(EXPECTED_CLAUDE);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("Claude streaming returns exclusive 1000 with separate cache fields", async () => {
    const text = await callGateway({
      client: "claude",
      stream: true,
      provider: "openai-compatible-chat-cache",
      model: OPENAI_MODEL,
    });
    const delta = parseNamedSSE(text).find((e) => e.data?.type === "message_delta");
    expect(delta.data.usage).toEqual(EXPECTED_CLAUDE);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });
});

describe("formatClientUsage, canonicalizeUsage, stripClientUsage, and forced SSE-to-JSON", () => {
  it("converts canonical usage across every client format without double-counting", () => {
    expect(formatClientUsage(EXPECTED_CANONICAL, FORMATS.OPENAI)).toEqual(EXPECTED_OPENAI);
    expect(formatClientUsage(EXPECTED_CANONICAL, FORMATS.OPENAI_RESPONSES)).toEqual(EXPECTED_RESPONSES);
    expect(formatClientUsage(EXPECTED_CANONICAL, FORMATS.CLAUDE)).toEqual(EXPECTED_CLAUDE);
    expect(formatClientUsage(EXPECTED_CANONICAL, FORMATS.GEMINI)).toEqual({
      promptTokenCount: 1950,
      candidatesTokenCount: 20,
      totalTokenCount: 1970,
      cachedContentTokenCount: 900,
    });
    expect(
      formatClientUsage(
        { promptTokenCount: 1950, candidatesTokenCount: 20, totalTokenCount: 1970, cachedContentTokenCount: 900 },
        FORMATS.GEMINI,
      ),
    ).toEqual({
      promptTokenCount: 1950,
      candidatesTokenCount: 20,
      totalTokenCount: 1970,
      cachedContentTokenCount: 900,
    });
    expect(formatClientUsage(null, FORMATS.OPENAI)).toBeNull();
  });

  it("canonicalizes Responses usage with nested cached and reasoning tokens", () => {
    expect(
      canonicalizeUsage({
        input_tokens: 1950,
        output_tokens: 20,
        total_tokens: 1970,
        input_tokens_details: { cached_tokens: 900 },
        output_tokens_details: { reasoning_tokens: 7 },
      }),
    ).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 20,
      total_tokens: 1970,
      cached_tokens: 900,
      cache_creation_input_tokens: 0,
      reasoning_tokens: 7,
    });
  });

  it("keeps stripClientUsage as a pure field filter without rewriting prompt counts", () => {
    const chunk = {
      id: "chatcmpl-1",
      choices: [],
      usage: {
        prompt_tokens: 1950,
        completion_tokens: 20,
        total_tokens: 1970,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 50,
      },
    };
    expect(stripClientUsage(chunk).usage).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 20,
      total_tokens: 1970,
    });
  });

  it("preserves Responses cache and reasoning details in handleForcedSSEToJson for clients and stored usage", async () => {
    const responsesUsage = {
      input_tokens: 1950,
      output_tokens: 20,
      total_tokens: 1970,
      input_tokens_details: { cached_tokens: 900 },
      output_tokens_details: { reasoning_tokens: 7 },
    };
    const responsesSSE = [
      `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id: "resp_1", created_at: 1700000000, status: "in_progress", output: [] } })}\n\n`,
      `event: response.output_item.done\ndata: ${JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] } })}\n\n`,
      `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "resp_1", status: "completed", usage: responsesUsage } })}\n\n`,
    ].join("");

    const makeRes = () =>
      new Response(responsesSSE, { headers: { "content-type": "text/event-stream" } });

    const openaiRes = await handleForcedSSEToJson({
      traceAttempt: null,
      providerResponse: makeRes(),
      sourceFormat: FORMATS.OPENAI,
      targetFormat: FORMATS.OPENAI_RESPONSES,
      provider: "codex",
      model: "gpt-5",
      body: { model: "gpt-5", messages: [{ role: "user", content: "hi" }] },
      stream: false,
      requestStartTime: Date.now(),
      trackDone: () => {},
      appendLog: (entry) => appendRequestLog(entry),
    });
    expect((await openaiRes.response.json()).usage).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 20,
      total_tokens: 1970,
      prompt_tokens_details: { cached_tokens: 900 },
      completion_tokens_details: { reasoning_tokens: 7 },
    });
    expect(storedUsage()).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 20,
      total_tokens: 1970,
      cached_tokens: 900,
      cache_creation_input_tokens: 0,
      reasoning_tokens: 7,
    });

    const claudeRes = await handleForcedSSEToJson({
      traceAttempt: null,
      providerResponse: makeRes(),
      sourceFormat: FORMATS.CLAUDE,
      targetFormat: FORMATS.OPENAI_RESPONSES,
      provider: "codex",
      model: "gpt-5",
      body: { model: "gpt-5", messages: [{ role: "user", content: "hi" }] },
      stream: false,
      requestStartTime: Date.now(),
      trackDone: () => {},
      appendLog: (entry) => appendRequestLog(entry),
    });
    expect((await claudeRes.response.json()).usage).toEqual({
      input_tokens: 1050,
      output_tokens: 20,
      cache_read_input_tokens: 900,
    });
  });

  it("aligns Claude forced-SSE usage with stored canonical usage for cache-exclusive prompt_tokens", async () => {
    const kiroLikeSSE = [
      `data: ${JSON.stringify({ id: "chatcmpl-k1", object: "chat.completion.chunk", created: 1700000000, model: "claude-sonnet-4-5", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] })}\n\n`,
      `data: ${JSON.stringify({ id: "chatcmpl-k1", object: "chat.completion.chunk", created: 1700000000, model: "claude-sonnet-4-5", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 20, cache_read_input_tokens: 900, cache_creation_input_tokens: 50 } })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");

    const claudeRes = await handleForcedSSEToJson({
      traceAttempt: null,
      providerResponse: new Response(kiroLikeSSE, { headers: { "content-type": "text/event-stream" } }),
      sourceFormat: FORMATS.CLAUDE,
      targetFormat: FORMATS.OPENAI,
      provider: "kiro",
      model: "claude-sonnet-4-5",
      body: { model: "claude-sonnet-4-5", max_tokens: 64, messages: [{ role: "user", content: "hi" }] },
      stream: false,
      requestStartTime: Date.now(),
      trackDone: () => {},
      appendLog: (entry) => appendRequestLog(entry),
    });

    const claudeBody = await claudeRes.response.json();
    expect(claudeBody.usage).toEqual(EXPECTED_CLAUDE);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
    expect(claudeBody.usage.input_tokens + claudeBody.usage.cache_read_input_tokens + claudeBody.usage.cache_creation_input_tokens).toBe(
      storedUsage().prompt_tokens,
    );
  });

  it("forces message_start placeholder output_tokens to 0 when message_delta omits usage", () => {
    const state = { toolCalls: new Map() };
    claudeToOpenAIResponse(
      {
        type: "message_start",
        message: {
          id: "msg_start_only",
          model: CLAUDE_MODEL,
          usage: {
            input_tokens: 1000,
            output_tokens: 1,
            cache_read_input_tokens: 900,
            cache_creation_input_tokens: 50,
          },
        },
      },
      state,
    );
    const chunks = claudeToOpenAIResponse(
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
      state,
    );
    expect(chunks.at(-1).usage).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 0,
      total_tokens: 1950,
      prompt_tokens_details: { cached_tokens: 900, cache_creation_tokens: 50 },
    });
  });
});
