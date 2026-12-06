// What a streaming client sees as usage, per stream path. The request matrix covers the
// end-to-end cells; these pin the timing: content is never held, only the finish waits
// (bounded) for the upstream's usage trailer.
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { FORMATS } from "../../open-sse/translator/formats.js";
import { createPassthroughStreamWithLogger, createSSETransformStreamWithLogger } from "../../open-sse/utils/stream.js";
import { jsonResponseToSSE } from "../../open-sse/handlers/chatCore/jsonToSSE.js";

const USAGE = { prompt_tokens: 1234, completion_tokens: 567, total_tokens: 1801 };
const base = { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1700000000, model: "m" };
const line = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const contentChunk = line({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Hello" }, finish_reason: null }] });
const finishChunk = line({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
const trailer = line({ ...base, choices: [], usage: USAGE });
const body = { model: "m", messages: [{ role: "user", content: "hi" }] };

/** A pipe whose upstream side the test drives chunk by chunk. */
function drive(transform) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let up;
  const upstream = new ReadableStream({ start: (c) => (up = c) });
  const reader = upstream.pipeThrough(transform).getReader();
  let text = "";
  // Read continuously in the background, as a client would.
  const finished = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) text += decoder.decode(value, { stream: true });
      if (done) return text;
    }
  })();
  /** Wait until `pred(text)` or until `ticks` macrotasks passed. */
  const readUntil = async (pred, ticks = 20) => {
    for (let i = 0; i < ticks && !pred(text); i++) await new Promise((r) => setTimeout(r, 0));
    return text;
  };
  return {
    send: (s) => up.enqueue(encoder.encode(s)),
    end: () => up.close(),
    readUntil,
    readAll: () => finished,
    get text() {
      return text;
    },
  };
}

const claudeEvents = (text) =>
  text
    .split("\n\n")
    .map((b) => ({ event: b.match(/^event: (.+)$/m)?.[1], data: b.match(/^data: (.+)$/m)?.[1] }))
    .filter((e) => e.event)
    .map((e) => ({ event: e.event, data: JSON.parse(e.data) }));

afterEach(() => vi.useRealTimers());

describe("Claude client behind an OpenAI chat stream", () => {
  const claude = () => createSSETransformStreamWithLogger(FORMATS.OPENAI, FORMATS.CLAUDE, "test", null, null, "m", null, body);

  it("streams content immediately and puts the trailer's real usage on message_delta", async () => {
    const s = drive(claude());
    s.send(contentChunk);
    // Time to first token: the text delta is out before the upstream has finished.
    expect(await s.readUntil((t) => t.includes("Hello"))).toContain("text_delta");

    s.send(finishChunk);
    // message_delta waits for the usage trailer (no estimate goes out).
    expect(await s.readUntil((t) => t.includes("message_delta"), 5)).not.toContain("message_delta");

    s.send(trailer);
    await s.readUntil((t) => t.includes("message_stop"));
    s.send("data: [DONE]\n\n");
    s.end();
    const events = claudeEvents(await s.readAll());
    const delta = events.find((e) => e.event === "message_delta");
    expect(delta.data.usage).toEqual({ input_tokens: USAGE.prompt_tokens, output_tokens: USAGE.completion_tokens });
    expect(events.at(-1).event).toBe("message_stop");
    expect(events.filter((e) => e.event === "message_stop")).toHaveLength(1);
  });

  it("releases message_delta at [DONE] with an estimate when the upstream sends no usage", async () => {
    const s = drive(claude());
    s.send(contentChunk + finishChunk + "data: [DONE]\n\n");
    const events = claudeEvents(await s.readUntil((t) => t.includes("message_stop")));
    const delta = events.find((e) => e.event === "message_delta");
    expect(delta.data.usage.estimated).toBe(true);
    s.end();
    await s.readAll();
  });

  it("does not hold message_delta longer than the flush timeout on a stalled upstream", async () => {
    vi.useFakeTimers();
    const s = drive(claude());
    s.send(contentChunk + finishChunk);
    await vi.advanceTimersByTimeAsync(10);
    expect(s.text).not.toContain("message_delta");
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.text).toContain("message_delta");
    expect(s.text.trimEnd().endsWith("data: {\"type\":\"message_stop\"}")).toBe(true);
    s.end();
    await s.readAll();
  });
});

describe("OpenAI client, passthrough stream", () => {
  it("folds an unrequested usage trailer into the finish chunk and drops it", async () => {
    // No stream_options sent upstream (strict node), but the upstream sends a trailer anyway.
    const s = drive(createPassthroughStreamWithLogger("test", null, "m", null, body, null, null, { awaitTrailer: true, dropTrailer: true }));
    s.send(contentChunk);
    expect(await s.readUntil((t) => t.includes("Hello"))).toContain("Hello");
    s.send(finishChunk + trailer + "data: [DONE]\n\n");
    s.end();
    const chunks = (await s.readAll())
      .split("\n")
      .filter((l) => l.startsWith("data: {"))
      .map((l) => JSON.parse(l.slice(6)));
    expect(chunks.filter((c) => c.usage && !c.choices.length)).toHaveLength(0);
    const finish = chunks.find((c) => c.choices[0]?.finish_reason);
    expect(finish.usage).toMatchObject({ prompt_tokens: USAGE.prompt_tokens, completion_tokens: USAGE.completion_tokens });
  });
});

describe("OpenAI client behind a Responses-API stream", () => {
  const responses = (events) => events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join("");
  const done = { id: "resp_1", object: "response", model: "m", status: "completed", output: [], usage: { input_tokens: 1234, output_tokens: 567, total_tokens: 1801 } };
  const upstream = responses([
    ["response.created", { response: { ...done, status: "in_progress", usage: null } }],
    ["response.output_text.delta", { output_index: 0, content_index: 0, item_id: "msg_1", delta: "Hello" }],
    ["response.completed", { response: done }],
  ]);

  for (const includeUsage of [false, true]) {
    it(`ends with [DONE]${includeUsage ? " after the requested usage trailer" : ""}`, async () => {
      const clientBody = { ...body, stream: true, ...(includeUsage && { stream_options: { include_usage: true } }) };
      const s = drive(createSSETransformStreamWithLogger(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, "test", null, null, "m", null, clientBody));
      s.send(upstream);
      s.end();
      const text = await s.readAll();
      expect(text.split("data: [DONE]").length - 1).toBe(1);
      expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
      const chunks = text
        .split("\n")
        .filter((l) => l.startsWith("data: {"))
        .map((l) => JSON.parse(l.slice(6)));
      const finish = chunks.find((c) => c.choices?.[0]?.finish_reason);
      const trailers = chunks.filter((c) => c.usage && !c.choices?.length);
      const withUsage = chunks.filter((c) => c.usage);
      expect(withUsage).toHaveLength(1);
      expect(trailers).toHaveLength(includeUsage ? 1 : 0);
      if (includeUsage) {
        expect(finish.usage).toBeUndefined();
        expect(trailers[0].usage).toMatchObject({ prompt_tokens: 1234, completion_tokens: 567 });
      } else {
        expect(finish.usage).toMatchObject({ prompt_tokens: 1234, completion_tokens: 567 });
      }
    });
  }
});

describe("JSON answer replayed as an OpenAI stream", () => {
  const json = { id: "c1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "Hi" }, finish_reason: "stop" }], usage: { prompt_tokens: 3234, completion_tokens: 567, total_tokens: 3801 } };
  const trailers = (text) =>
    text
      .split("\n")
      .filter((l) => l.startsWith("data: {"))
      .map((l) => JSON.parse(l.slice(6)))
      .filter((c) => !c.choices.length);

  it("adds the usage-only trailer with the real usage only when asked", () => {
    const parse = (text) =>
      text
        .split("\n")
        .filter((l) => l.startsWith("data: {"))
        .map((l) => JSON.parse(l.slice(6)));
    const withoutFlag = parse(jsonResponseToSSE(json, FORMATS.OPENAI));
    expect(withoutFlag.filter((c) => !c.choices.length)).toHaveLength(0);
    expect(withoutFlag.filter((c) => c.usage)).toHaveLength(1);
    expect(withoutFlag.find((c) => c.choices[0]?.finish_reason).usage).toEqual(json.usage);

    const text = jsonResponseToSSE(json, FORMATS.OPENAI, { includeUsage: true, realUsage: USAGE });
    const withFlag = parse(text);
    expect(withFlag.filter((c) => c.usage)).toHaveLength(1);
    expect(withFlag.find((c) => c.choices[0]?.finish_reason).usage).toBeUndefined();
    expect(trailers(text)).toEqual([expect.objectContaining({ usage: USAGE })]);
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });
});

describe("OpenAI passthrough: held finish chunks", () => {
  const pass = (onStreamComplete = null) =>
    createPassthroughStreamWithLogger("test", null, "m", null, body, onStreamComplete, null, { awaitTrailer: true, dropTrailer: true });
  const dataChunks = (text) =>
    text
      .split("\n")
      .filter((l) => l.startsWith("data: {"))
      .map((l) => JSON.parse(l.slice(6)));
  const choice = (index, delta, finish_reason = null) => line({ ...base, choices: [{ index, delta, finish_reason }] });

  it("keeps every choice's finish chunk when n>1", async () => {
    const s = drive(pass());
    s.send(choice(0, { content: "a" }) + choice(1, { content: "b" }) + choice(0, {}, "stop") + choice(1, {}, "length") + "data: [DONE]\n\n");
    s.end();
    const finishes = dataChunks(await s.readAll()).filter((c) => c.choices[0]?.finish_reason);
    expect(finishes.map((c) => [c.choices[0].index, c.choices[0].finish_reason])).toEqual([
      [0, "stop"],
      [1, "length"],
    ]);
  });

  it("sends content riding on the finish chunk immediately and holds only the empty finish", async () => {
    vi.useFakeTimers();
    const s = drive(pass());
    s.send(choice(0, { content: "Hello" }, "stop"));
    await vi.advanceTimersByTimeAsync(10);
    const early = dataChunks(s.text);
    expect(early).toHaveLength(1);
    expect(early[0].choices[0]).toMatchObject({ delta: { content: "Hello" }, finish_reason: null });
    await vi.advanceTimersByTimeAsync(3000);
    const finish = dataChunks(s.text).find((c) => c.choices[0]?.finish_reason);
    expect(finish.choices[0]).toMatchObject({ delta: {}, finish_reason: "stop" });
    s.end();
    await s.readAll();
  });

  it("records usage once when the client cancels while a finish is held", async () => {
    vi.useFakeTimers();
    const onStreamComplete = vi.fn();
    const transform = pass(onStreamComplete);
    const writer = transform.writable.getWriter();
    const reader = transform.readable.getReader();
    writer.write(new TextEncoder().encode(contentChunk + finishChunk)).catch(() => {});
    await reader.read();
    await reader.cancel("client gone");
    expect(onStreamComplete).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onStreamComplete).toHaveBeenCalledTimes(1);
  });
});
