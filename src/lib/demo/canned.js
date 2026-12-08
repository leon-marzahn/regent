import {
  CLAUDE_BLOCK,
  CLAUDE_DELTA,
  CLAUDE_EVENT,
  CLAUDE_STOP,
  GEMINI_FINISH,
  GEMINI_ROLE,
  OPENAI_FINISH,
  RESPONSES_EVENT,
  RESPONSES_EVENT_PREFIX,
  RESPONSES_ITEM,
  RESPONSES_STATUS,
  ROLE,
} from "open-sse/translator/schema/index.js";
import {
  DEMO_DEFAULT_MODEL,
  DEMO_GEMINI_MODEL,
  DEMO_MODELS,
  buildDemoQuotaFixture,
} from "./seed.js";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Regent-Demo": "1",
};

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "X-Regent-Demo": "1",
};

const CLAUDE_MESSAGE_START_EVENT = `${RESPONSES_ITEM.MESSAGE}_start`;
const CLAUDE_CONTENT_BLOCK_STOP_EVENT = `content_block_${OPENAI_FINISH.STOP}`;
const CLAUDE_MESSAGE_STOP_EVENT = `${RESPONSES_ITEM.MESSAGE}_${OPENAI_FINISH.STOP}`;
const RESPONSES_CREATED_EVENT = `${RESPONSES_EVENT_PREFIX}created`;

const CANNED_CHAT_PATHS = new Set([
  "/v1/chat/completions",
  "/api/v1/chat/completions",
  "/v1/api/chat",
  "/api/v1/api/chat",
  "/api/dashboard/chat/completions",
]);

const CANNED_MESSAGES_PATHS = new Set(["/v1/messages", "/api/v1/messages"]);
const CANNED_COUNT_TOKENS_PATHS = new Set([
  "/v1/messages/count_tokens",
  "/api/v1/messages/count_tokens",
]);
const CANNED_RESPONSES_PATHS = new Set(["/v1/responses", "/api/v1/responses", "/responses"]);
const CANNED_EMBEDDINGS_PATHS = new Set(["/v1/embeddings", "/api/v1/embeddings"]);
const CANNED_MODELS_LIST_PATHS = new Set([
  "/v1/models",
  "/api/v1/models",
  "/v1beta/models",
  "/api/v1beta/models",
]);

export function isCannedLlmPath(pathname) {
  return (
    CANNED_CHAT_PATHS.has(pathname) ||
    CANNED_MESSAGES_PATHS.has(pathname) ||
    CANNED_COUNT_TOKENS_PATHS.has(pathname) ||
    CANNED_RESPONSES_PATHS.has(pathname) ||
    CANNED_EMBEDDINGS_PATHS.has(pathname) ||
    pathname.startsWith("/codex/") ||
    pathname.startsWith("/v1beta/models/") ||
    pathname.startsWith("/api/v1beta/models/")
  );
}

export function isCannedModelsListPath(pathname) {
  return CANNED_MODELS_LIST_PATHS.has(pathname);
}

function buildDemoText(model) {
  return `Demo mode response for ${model}. No outbound provider call was made.`;
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function sseResponse(frames) {
  return new Response(frames.join(""), { status: 200, headers: SSE_HEADERS });
}

export function buildCannedModelsResponse(pathname) {
  if (pathname.includes("/v1beta/")) {
    return jsonResponse({
      models: DEMO_MODELS.map((id) => ({
        name: `models/${id}`,
        displayName: id,
        supportedGenerationMethods: ["generateContent", "streamGenerateContent"],
      })),
    });
  }
  return jsonResponse({
    object: "list",
    data: DEMO_MODELS.map((id) => ({
      id,
      object: "model",
      created: 1700000000,
      owned_by: "regent-demo",
    })),
  });
}

function openaiChatResponse(model, stream) {
  const text = buildDemoText(model);
  const created = Math.floor(Date.now() / 1000);
  if (!stream) {
    return jsonResponse({
      id: "chatcmpl-demo",
      object: "chat.completion",
      created,
      model,
      choices: [
        {
          index: 0,
          message: { role: ROLE.ASSISTANT, content: text },
          finish_reason: OPENAI_FINISH.STOP,
        },
      ],
      usage: { prompt_tokens: 16, completion_tokens: 14, total_tokens: 30 },
    });
  }
  const chunk1 = {
    id: "chatcmpl-demo",
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta: { role: ROLE.ASSISTANT, content: text }, finish_reason: null }],
  };
  const chunk2 = {
    id: "chatcmpl-demo",
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: OPENAI_FINISH.STOP }],
    usage: { prompt_tokens: 16, completion_tokens: 14, total_tokens: 30 },
  };
  return sseResponse([
    `data: ${JSON.stringify(chunk1)}\n\n`,
    `data: ${JSON.stringify(chunk2)}\n\n`,
    "data: [DONE]\n\n",
  ]);
}

function anthropicMessagesResponse(model, stream) {
  const text = buildDemoText(model);
  if (!stream) {
    return jsonResponse({
      id: "msg_demo",
      type: RESPONSES_ITEM.MESSAGE,
      role: ROLE.ASSISTANT,
      model,
      content: [{ type: CLAUDE_BLOCK.TEXT, text }],
      stop_reason: CLAUDE_STOP.END_TURN,
      stop_sequence: null,
      usage: { input_tokens: 16, output_tokens: 14 },
    });
  }
  const events = [
    {
      event: CLAUDE_MESSAGE_START_EVENT,
      data: {
        type: CLAUDE_MESSAGE_START_EVENT,
        message: {
          id: "msg_demo",
          type: RESPONSES_ITEM.MESSAGE,
          role: ROLE.ASSISTANT,
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 16, output_tokens: 0 },
        },
      },
    },
    {
      event: CLAUDE_EVENT.CONTENT_BLOCK_START,
      data: {
        type: CLAUDE_EVENT.CONTENT_BLOCK_START,
        index: 0,
        content_block: { type: CLAUDE_BLOCK.TEXT, text: "" },
      },
    },
    {
      event: CLAUDE_EVENT.CONTENT_BLOCK_DELTA,
      data: {
        type: CLAUDE_EVENT.CONTENT_BLOCK_DELTA,
        index: 0,
        delta: { type: CLAUDE_DELTA.TEXT, text },
      },
    },
    {
      event: CLAUDE_CONTENT_BLOCK_STOP_EVENT,
      data: { type: CLAUDE_CONTENT_BLOCK_STOP_EVENT, index: 0 },
    },
    {
      event: CLAUDE_EVENT.MESSAGE_DELTA,
      data: {
        type: CLAUDE_EVENT.MESSAGE_DELTA,
        delta: { stop_reason: CLAUDE_STOP.END_TURN, stop_sequence: null },
        usage: { output_tokens: 14 },
      },
    },
    { event: CLAUDE_MESSAGE_STOP_EVENT, data: { type: CLAUDE_MESSAGE_STOP_EVENT } },
  ];
  return sseResponse(
    events.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
  );
}

function openaiResponsesResponse(model, stream) {
  const text = buildDemoText(model);
  const completed = {
    id: "resp_demo",
    object: "response",
    status: RESPONSES_STATUS.COMPLETED,
    model,
    output: [
      {
        id: "msg_demo",
        type: RESPONSES_ITEM.MESSAGE,
        status: RESPONSES_STATUS.COMPLETED,
        role: ROLE.ASSISTANT,
        content: [{ type: RESPONSES_ITEM.OUTPUT_TEXT, text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 16, output_tokens: 14, total_tokens: 30 },
  };
  if (!stream) return jsonResponse(completed);
  const events = [
    {
      event: RESPONSES_CREATED_EVENT,
      data: {
        type: RESPONSES_CREATED_EVENT,
        response: { id: "resp_demo", status: "in_progress", model },
      },
    },
    {
      event: RESPONSES_EVENT.OUTPUT_TEXT_DELTA,
      data: {
        type: RESPONSES_EVENT.OUTPUT_TEXT_DELTA,
        output_index: 0,
        content_index: 0,
        delta: text,
      },
    },
    {
      event: RESPONSES_EVENT.COMPLETED,
      data: { type: RESPONSES_EVENT.COMPLETED, response: completed },
    },
  ];
  return sseResponse(
    events.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
  );
}

function openaiEmbeddingsResponse(model, body) {
  const inputs = Array.isArray(body?.input) ? body.input : [body?.input ?? ""];
  const vector = [0.125, -0.25, 0.5, 0.0, -0.125, 0.25, 0.375, -0.5];
  return jsonResponse({
    object: "list",
    data: inputs.map((_, index) => ({ object: "embedding", index, embedding: vector })),
    model,
    usage: { prompt_tokens: 8 * inputs.length, total_tokens: 8 * inputs.length },
  });
}

function geminiResponse(pathname, model) {
  const text = buildDemoText(model);
  const payload = {
    candidates: [
      {
        content: { role: GEMINI_ROLE.MODEL, parts: [{ text }] },
        finishReason: GEMINI_FINISH.STOP,
      },
    ],
    usageMetadata: { promptTokenCount: 16, candidatesTokenCount: 14, totalTokenCount: 30 },
  };
  if (pathname.includes(":streamGenerateContent")) {
    return sseResponse([`data: ${JSON.stringify(payload)}\n\n`]);
  }
  return jsonResponse(payload);
}

function modelFromGeminiPath(pathname) {
  const tail = pathname.split("/models/")[1] || DEMO_GEMINI_MODEL;
  return tail.replace(/:(streamGenerateContent|generateContent).*$/, "") || DEMO_GEMINI_MODEL;
}

export async function buildCannedLlmResponse(request) {
  const pathname = request.nextUrl?.pathname ?? new URL(request.url).pathname;
  let body = {};
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      { error: { message: "Invalid JSON body", type: "invalid_request_error" } },
      400,
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(
      { error: { message: "Request body must be a JSON object", type: "invalid_request_error" } },
      400,
    );
  }

  const model =
    typeof body.model === "string" && body.model.trim()
      ? body.model.trim()
      : pathname.includes("/models/")
        ? modelFromGeminiPath(pathname)
        : DEMO_DEFAULT_MODEL;
  const stream = body.stream === true;

  if (CANNED_COUNT_TOKENS_PATHS.has(pathname)) {
    return jsonResponse({ input_tokens: 42 });
  }
  if (CANNED_MESSAGES_PATHS.has(pathname)) {
    return anthropicMessagesResponse(model, stream);
  }
  if (CANNED_RESPONSES_PATHS.has(pathname) || pathname.startsWith("/codex/")) {
    return openaiResponsesResponse(model, stream);
  }
  if (CANNED_EMBEDDINGS_PATHS.has(pathname)) {
    return openaiEmbeddingsResponse(model, body);
  }
  if (pathname.startsWith("/v1beta/models/") || pathname.startsWith("/api/v1beta/models/")) {
    return geminiResponse(pathname, model);
  }
  return openaiChatResponse(model, stream);
}

export function buildCannedQuotaResponse(connectionId) {
  return buildDemoQuotaFixture(connectionId);
}

export function buildCannedTunnelStatusResponse() {
  return {
    tunnel: { enabled: false },
    tailscale: { enabled: false },
    download: null,
  };
}

export function buildCannedUpdatesResponse() {
  return {
    current: "demo",
    checkEnabled: false,
    update: null,
    webhook: {
      set: false,
      hasToken: false,
      host: null,
      channel: "major",
      lastVersion: null,
      lastResult: null,
    },
  };
}

export function buildCannedAuthStatusResponse() {
  return {
    requireLogin: false,
    authMode: "password",
    ssoType: "oidc",
    oidcConfigured: false,
    oidcLoginLabel: "Sign in with OIDC",
    samlConfigured: false,
    samlLoginLabel: "Sign in with SAML SSO",
    hasPassword: false,
    displayName: "Demo visitor",
    loginMethod: "Demo",
    authenticated: true,
    demoMode: true,
    oidcName: null,
    oidcEmail: null,
    oidcLogin: false,
    samlName: null,
    samlEmail: null,
    samlLogin: false,
  };
}
