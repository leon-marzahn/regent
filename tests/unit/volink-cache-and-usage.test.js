import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchMock, saveRequestUsage } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  saveRequestUsage: vi.fn(async () => {}),
}));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage,
  trackPendingRequest: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { extractUsage, canonicalizeUsage, estimateInputTokens, estimateOutputTokens } =
  await import("../../open-sse/utils/usageTracking.js");
const { formatDoneLine } = await import("../../open-sse/handlers/chatCore/requestDetail.js");
const { claudeUsageFromOpenAI, mergeClaudeUsage, mergeOpenAIUsageAsClaude } =
  await import("../../open-sse/translator/concerns/usage.js");

const VOLINK_MODEL = "claude-sonnet-5-5-by-anthropic";
const BASE_CHUNK = {
  id: "chatcmpl-volink-0001",
  object: "chat.completion.chunk",
  created: 1700000000,
  model: VOLINK_MODEL,
};

function sseResponse(chunks) {
  const body =
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function parseSSEData(text) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("data:") && line.slice(5).trim() !== "[DONE]")
    .map((line) => JSON.parse(line.slice(5).trim()));
}

async function runChat({
  client,
  stream = true,
  provider = "volink",
  model = VOLINK_MODEL,
  extraBody = {},
}) {
  const isClaude = client === "claude";
  const body = isClaude
    ? {
        model,
        stream,
        max_tokens: 128,
        system: "Be concise.",
        messages: [{ role: "user", content: "Hello" }],
        ...extraBody,
      }
    : {
        model,
        stream,
        messages: [{ role: "user", content: "Hello" }],
        ...extraBody,
      };
  const result = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-volink-test" },
    clientRawRequest: {
      endpoint: isClaude ? "/v1/messages" : "/v1/chat/completions",
      body,
      headers: {},
    },
    connectionId: "conn-volink-test",
    apiKey: "sk-client-test",
    sourceFormatOverride: isClaude ? "claude" : undefined,
  });
  expect(result.success).toBe(true);
  const text = await result.response.text();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { text, body };
}

const lastUpstreamBody = () => JSON.parse(fetchMock.mock.calls.at(-1)[1].body);
const lastRecordedTokens = () => saveRequestUsage.mock.calls.at(-1)?.[0]?.tokens;

beforeEach(() => {
  fetchMock.mockReset();
  saveRequestUsage.mockReset();
});

describe("Volink top-level cache_control", () => {
  it("adds default ephemeral cache_control for OpenAI and Claude clients when absent or null", async () => {
    fetchMock.mockImplementation(() =>
      sseResponse([
        {
          ...BASE_CHUNK,
          choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }],
        },
        { ...BASE_CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { ...BASE_CHUNK, choices: [], usage: { prompt_tokens: 20, completion_tokens: 2 } },
      ]),
    );

    await runChat({ client: "openai" });
    expect(lastUpstreamBody().cache_control).toEqual({ type: "ephemeral" });

    await runChat({ client: "openai", extraBody: { cache_control: null } });
    expect(lastUpstreamBody().cache_control).toEqual({ type: "ephemeral" });

    await runChat({ client: "claude" });
    expect(lastUpstreamBody().cache_control).toEqual({ type: "ephemeral" });

    await runChat({ client: "claude", extraBody: { cache_control: null } });
    expect(lastUpstreamBody().cache_control).toEqual({ type: "ephemeral" });
  });

  it("preserves a client's own top-level cache_control for OpenAI and Claude clients", async () => {
    const customCacheControl = { type: "ephemeral", ttl: "1h" };
    fetchMock.mockImplementation(() =>
      sseResponse([
        {
          ...BASE_CHUNK,
          choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }],
        },
        { ...BASE_CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { ...BASE_CHUNK, choices: [], usage: { prompt_tokens: 20, completion_tokens: 2 } },
      ]),
    );

    await runChat({ client: "openai", extraBody: { cache_control: customCacheControl } });
    expect(lastUpstreamBody().cache_control).toEqual(customCacheControl);

    await runChat({ client: "claude", extraBody: { cache_control: customCacheControl } });
    expect(lastUpstreamBody().cache_control).toEqual(customCacheControl);
  });

  it("leaves non-Volink providers unchanged", async () => {
    fetchMock.mockImplementation(() =>
      sseResponse([
        {
          ...BASE_CHUNK,
          choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }],
        },
        { ...BASE_CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { ...BASE_CHUNK, choices: [], usage: { prompt_tokens: 20, completion_tokens: 2 } },
      ]),
    );

    await runChat({ client: "openai", provider: "openai", model: "gpt-4o" });
    expect(lastUpstreamBody().cache_control).toBeUndefined();

    await runChat({
      client: "claude",
      provider: "openai",
      model: "gpt-4o",
      extraBody: { cache_control: { type: "ephemeral", ttl: "1h" } },
    });
    expect(lastUpstreamBody().cache_control).toBeUndefined();
  });
});

describe("Volink prompt_tokens_details.cache_tokens accounting", () => {
  const usageWithCacheTokens = {
    prompt_tokens: 1000,
    completion_tokens: 50,
    total_tokens: 1050,
    prompt_tokens_details: { cache_tokens: 600 },
  };

  it("records cache_tokens in streaming OpenAI and Claude flows and exposes cache_read_input_tokens to Claude", async () => {
    fetchMock.mockImplementation(() =>
      sseResponse([
        {
          ...BASE_CHUNK,
          choices: [{ index: 0, delta: { role: "assistant", content: "Hi" }, finish_reason: null }],
        },
        { ...BASE_CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { ...BASE_CHUNK, choices: [], usage: usageWithCacheTokens },
      ]),
    );

    await runChat({ client: "openai", stream: true });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 50,
      cached_tokens: 600,
      total_tokens: 1050,
    });

    const { text: claudeText } = await runChat({ client: "claude", stream: true });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 50,
      cached_tokens: 600,
      total_tokens: 1050,
    });
    const messageDelta = parseSSEData(claudeText).find((event) => event.type === "message_delta");
    expect(messageDelta?.usage).toMatchObject({
      input_tokens: 400,
      output_tokens: 50,
      cache_read_input_tokens: 600,
    });
  });

  it("records cache_tokens in non-streaming OpenAI and Claude flows and handles the zero-cache doc fixture", async () => {
    fetchMock.mockImplementation(() =>
      Response.json({
        ...BASE_CHUNK,
        object: "chat.completion",
        choices: [
          { index: 0, message: { role: "assistant", content: "Hi" }, finish_reason: "stop" },
        ],
        usage: usageWithCacheTokens,
      }),
    );

    await runChat({ client: "openai", stream: false });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 50,
      cached_tokens: 600,
      total_tokens: 1050,
    });

    const { text: claudeRaw } = await runChat({ client: "claude", stream: false });
    const claudeJson = JSON.parse(claudeRaw);
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 50,
      cached_tokens: 600,
      total_tokens: 1050,
    });
    expect(claudeJson.usage).toMatchObject({
      input_tokens: 400,
      output_tokens: 50,
      cache_read_input_tokens: 600,
    });

    const docsChatUsage = {
      prompt_tokens: 20,
      completion_tokens: 12,
      total_tokens: 32,
      prompt_tokens_details: { cache_tokens: 0 },
    };
    fetchMock.mockImplementation(() =>
      Response.json({
        ...BASE_CHUNK,
        object: "chat.completion",
        choices: [
          { index: 0, message: { role: "assistant", content: "Hi" }, finish_reason: "stop" },
        ],
        usage: docsChatUsage,
      }),
    );
    await runChat({ client: "openai", stream: false });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 20,
      completion_tokens: 12,
      cached_tokens: 0,
      total_tokens: 32,
    });
  });

  it("formats cache_tokens in done line and canonicalizeUsage", () => {
    const raw = {
      prompt_tokens: 500,
      completion_tokens: 20,
      prompt_tokens_details: { cache_tokens: 300 },
    };
    expect(canonicalizeUsage(raw)).toMatchObject({
      prompt_tokens: 500,
      completion_tokens: 20,
      cached_tokens: 300,
    });
    expect(formatDoneLine({ usage: raw, latency: { total: 100 } })).toContain("CACHE ↻300");
  });

  it("shares claudeUsageFromOpenAI semantics through concerns/usage merge helpers", () => {
    const promptPart = {
      prompt_tokens: 1000,
      prompt_tokens_details: { cache_tokens: 600 },
    };
    expect(claudeUsageFromOpenAI(promptPart)).toEqual({
      input_tokens: 400,
      output_tokens: 0,
      cache_read_input_tokens: 600,
      cache_creation_input_tokens: 0,
    });

    const afterPrompt = mergeOpenAIUsageAsClaude(null, promptPart);
    expect(afterPrompt).toEqual({
      input_tokens: 400,
      output_tokens: 0,
      cache_read_input_tokens: 600,
    });

    const afterOutput = mergeOpenAIUsageAsClaude(afterPrompt, { completion_tokens: 42 });
    expect(afterOutput).toEqual({
      input_tokens: 400,
      output_tokens: 42,
      cache_read_input_tokens: 600,
    });

    expect(
      mergeClaudeUsage(
        {
          input_tokens: 18,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
        { output_tokens: 17 },
      ),
    ).toEqual({
      input_tokens: 18,
      output_tokens: 17,
    });
  });
});

describe("Stream output token recording across Volink stream shapes", () => {
  it("merges split usage chunks (prompt first, completion_tokens last) for OpenAI and Claude clients", async () => {
    fetchMock.mockImplementation(() =>
      sseResponse([
        {
          ...BASE_CHUNK,
          choices: [
            { index: 0, delta: { role: "assistant", content: "Hello" }, finish_reason: null },
          ],
          usage: { prompt_tokens: 1000, prompt_tokens_details: { cache_tokens: 600 } },
        },
        { ...BASE_CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { ...BASE_CHUNK, choices: [], usage: { completion_tokens: 42 } },
      ]),
    );

    await runChat({ client: "openai", stream: true });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 42,
      cached_tokens: 600,
    });

    const { text: openaiIncludeUsageText } = await runChat({
      client: "openai",
      stream: true,
      extraBody: { stream_options: { include_usage: true } },
    });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 42,
      cached_tokens: 600,
    });
    const trailer = parseSSEData(openaiIncludeUsageText).find(
      (chunk) => Array.isArray(chunk.choices) && chunk.choices.length === 0 && chunk.usage,
    );
    expect(trailer?.usage).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 42,
      total_tokens: 1042,
      prompt_tokens_details: { cached_tokens: 600 },
    });

    const { text: claudeText } = await runChat({ client: "claude", stream: true });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 42,
      cached_tokens: 600,
    });
    const messageDelta = parseSSEData(claudeText).find((event) => event.type === "message_delta");
    expect(messageDelta?.usage).toMatchObject({
      input_tokens: 400,
      output_tokens: 42,
      cache_read_input_tokens: 600,
    });
  });

  it("extracts completion_tokens-only usage chunks directly", () => {
    expect(extractUsage({ usage: { completion_tokens: 42 } })).toEqual({ completion_tokens: 42 });
  });

  it("records usage from an empty-delta usage chunk in passthrough and translate modes", async () => {
    fetchMock.mockImplementation(() =>
      sseResponse([
        {
          ...BASE_CHUNK,
          choices: [{ index: 0, delta: { role: "assistant", content: "Hi" }, finish_reason: null }],
        },
        { ...BASE_CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        {
          ...BASE_CHUNK,
          choices: [{ index: 0, delta: {}, finish_reason: null }],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 55,
            prompt_tokens_details: { cache_tokens: 600 },
          },
        },
      ]),
    );

    await runChat({ client: "openai", stream: true });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 55,
      cached_tokens: 600,
    });

    await runChat({
      client: "openai",
      stream: true,
      extraBody: { stream_options: { include_usage: true } },
    });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 55,
      cached_tokens: 600,
    });

    const { text: claudeText } = await runChat({ client: "claude", stream: true });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: 1000,
      completion_tokens: 55,
      cached_tokens: 600,
    });
    const messageDelta = parseSSEData(claudeText).find((event) => event.type === "message_delta");
    expect(messageDelta?.usage).toMatchObject({
      input_tokens: 400,
      output_tokens: 55,
      cache_read_input_tokens: 600,
    });
  });

  it("estimates exact output tokens for a tool-call-only turn with no usage in OpenAI and Claude streams", async () => {
    const toolName = "get_weather";
    const toolArgs = '{"city":"Berlin","units":"metric"}';
    const expectedOutput = estimateOutputTokens(toolName.length + toolArgs.length);

    fetchMock.mockImplementation(() =>
      sseResponse([
        {
          ...BASE_CHUNK,
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: toolName, arguments: "" },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        {
          ...BASE_CHUNK,
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: toolArgs } }],
              },
              finish_reason: null,
            },
          ],
        },
        { ...BASE_CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      ]),
    );

    const { body: openaiBody } = await runChat({ client: "openai", stream: true });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: estimateInputTokens(openaiBody),
      completion_tokens: expectedOutput,
      cached_tokens: 0,
    });

    const { text: claudeText, body: claudeBody } = await runChat({
      client: "claude",
      stream: true,
    });
    expect(lastRecordedTokens()).toMatchObject({
      prompt_tokens: estimateInputTokens(claudeBody),
      completion_tokens: expectedOutput,
      cached_tokens: 0,
    });
    const messageDelta = parseSSEData(claudeText).find((event) => event.type === "message_delta");
    expect(messageDelta?.usage).toMatchObject({
      input_tokens: estimateInputTokens(claudeBody),
      output_tokens: expectedOutput,
    });
  });
});
