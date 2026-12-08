import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  buildCannedLlmResponse,
  buildCannedQuotaResponse,
  isCannedLlmPath,
} from "@/lib/demo/canned.js";

function jsonRequest(pathname, body) {
  return new Request(`http://localhost:20128${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("canned demo LLM responder", () => {
  it("matches supported LLM endpoints and rejects non-canned paths", () => {
    expect(isCannedLlmPath("/v1/chat/completions")).toBe(true);
    expect(isCannedLlmPath("/v1/messages")).toBe(true);
    expect(isCannedLlmPath("/v1/messages/count_tokens")).toBe(true);
    expect(isCannedLlmPath("/v1/responses")).toBe(true);
    expect(isCannedLlmPath("/codex/responses")).toBe(true);
    expect(isCannedLlmPath("/v1/embeddings")).toBe(true);
    expect(isCannedLlmPath("/v1beta/models/gemini-2.5-flash:generateContent")).toBe(true);
    expect(isCannedLlmPath("/api/dashboard/chat/completions")).toBe(true);
    expect(isCannedLlmPath("/v1/web/fetch")).toBe(false);
    expect(isCannedLlmPath("/v1/search")).toBe(false);
  });

  it("returns 400 for invalid JSON or non-object bodies", async () => {
    const badJson = await buildCannedLlmResponse(jsonRequest("/v1/chat/completions", "{bad"));
    expect(badJson.status).toBe(400);

    const arrayBody = await buildCannedLlmResponse(jsonRequest("/v1/chat/completions", []));
    expect(arrayBody.status).toBe(400);
  });

  it("answers OpenAI chat completions in both JSON and SSE streaming modes", async () => {
    const res = await buildCannedLlmResponse(
      jsonRequest("/v1/chat/completions", { model: "openai/gpt-4o-mini", stream: false }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-regent-demo")).toBe("1");
    const json = await res.json();
    expect(json.object).toBe("chat.completion");
    expect(json.model).toBe("openai/gpt-4o-mini");
    expect(json.choices[0].message.content).toContain("No outbound provider call");

    const streamRes = await buildCannedLlmResponse(
      jsonRequest("/v1/chat/completions", { model: "openai/gpt-4o-mini", stream: true }),
    );
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");
    const sse = await streamRes.text();
    expect(sse).toContain("chat.completion.chunk");
    expect(sse).toContain("data: [DONE]");
  });

  it("answers Anthropic messages in JSON, SSE streaming, and count_tokens", async () => {
    const res = await buildCannedLlmResponse(
      jsonRequest("/v1/messages", { model: "anthropic/claude-sonnet-4-5" }),
    );
    const json = await res.json();
    expect(json.type).toBe("message");
    expect(json.content[0].text).toContain("anthropic/claude-sonnet-4-5");

    const streamRes = await buildCannedLlmResponse(
      jsonRequest("/v1/messages", { model: "anthropic/claude-sonnet-4-5", stream: true }),
    );
    const sse = await streamRes.text();
    expect(sse).toContain("event: message_start");
    expect(sse).toContain("event: content_block_delta");
    expect(sse).toContain("event: message_stop");

    const countRes = await buildCannedLlmResponse(
      jsonRequest("/v1/messages/count_tokens", { model: "claude-sonnet-4-5" }),
    );
    expect(await countRes.json()).toEqual({ input_tokens: 42 });
  });

  it("answers OpenAI Responses API in JSON and SSE streaming modes", async () => {
    const res = await buildCannedLlmResponse(jsonRequest("/v1/responses", { model: "cx/gpt-5" }));
    const json = await res.json();
    expect(json.object).toBe("response");
    expect(json.output[0].content[0].text).toContain("cx/gpt-5");

    const streamRes = await buildCannedLlmResponse(
      jsonRequest("/v1/responses", { model: "cx/gpt-5", stream: true }),
    );
    const sse = await streamRes.text();
    expect(sse).toContain("event: response.created");
    expect(sse).toContain("event: response.output_text.delta");
    expect(sse).toContain("event: response.completed");
  });

  it("answers OpenAI embeddings with deterministic vectors", async () => {
    const res = await buildCannedLlmResponse(
      jsonRequest("/v1/embeddings", { model: "text-embedding-3-small", input: ["a", "b"] }),
    );
    const json = await res.json();
    expect(json.object).toBe("list");
    expect(json.data).toHaveLength(2);
    expect(json.data[0].embedding).toHaveLength(8);
  });

  it("answers Gemini generateContent and streamGenerateContent", async () => {
    const res = await buildCannedLlmResponse(
      jsonRequest("/v1beta/models/gemini-2.5-flash:generateContent", {}),
    );
    const json = await res.json();
    expect(json.candidates[0].content.parts[0].text).toContain("gemini-2.5-flash");

    const streamRes = await buildCannedLlmResponse(
      jsonRequest("/v1beta/models/gemini-2.5-flash:streamGenerateContent", {}),
    );
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");
    expect(await streamRes.text()).toContain("gemini-2.5-flash");
  });

  it("returns canned quotas for seeded connections", () => {
    expect(buildCannedQuotaResponse("demo-conn-claude-1").plan).toBe("Max 20x");
    expect(buildCannedQuotaResponse("demo-conn-claude-2").plan).toBe("Pro");
    expect(buildCannedQuotaResponse("demo-conn-codex-1").plan).toBe("pro");
    expect(buildCannedQuotaResponse("demo-conn-groq-1").quotas).toHaveProperty("Requests / day");
    expect(buildCannedQuotaResponse("demo-conn-deepseek-1").plan).toBe("DeepSeek");
    expect(buildCannedQuotaResponse("unknown-id").plan).toBe("Demo");
  });

  it("uses open-sse translator schema constants instead of hardcoded role/block/event/model strings (R1-B3)", () => {
    const source = fs.readFileSync(
      path.join(import.meta.dirname, "../../src/lib/demo/canned.js"),
      "utf8",
    );
    expect(source).toContain("open-sse/translator/schema/");
    for (const literal of [
      '"assistant"',
      '"end_turn"',
      '"text_delta"',
      '"content_block_delta"',
      '"response.completed"',
      '"gemini-2.5-flash"',
      '"demo-smart"',
    ]) {
      expect(source).not.toContain(literal);
    }
  });
});
