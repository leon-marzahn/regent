import { describe, expect, it } from "vite-plus/test";
import "./registerAll.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import {
  OPENROUTER_ONLY_FIELDS,
  acceptsOpenRouterFields,
  carryClientProviderRouting,
  stripOpenRouterOnlyFields,
} from "../../open-sse/config/providerRouting.js";

const EXTRA_FIELDS = {
  provider: { only: ["anthropic"], sort: "price" },
  transforms: ["middle-out"],
  models: ["anthropic/claude-sonnet-4", "openai/gpt-4o"],
  route: "fallback",
  plugins: [{ id: "web" }],
};

describe("OpenRouter-only field helpers", () => {
  it("acceptsOpenRouterFields reads registry quirks and custom openai-compatible prefix", () => {
    expect(acceptsOpenRouterFields("openrouter")).toBe(true);
    expect(acceptsOpenRouterFields("kilocode")).toBe(true);
    expect(acceptsOpenRouterFields("kilo-gateway")).toBe(true);
    expect(acceptsOpenRouterFields("openai-compatible-chat-custom")).toBe(true);
    expect(acceptsOpenRouterFields("claude")).toBe(false);
    expect(acceptsOpenRouterFields("anthropic")).toBe(false);
    expect(acceptsOpenRouterFields("anthropic-compatible-chat-custom")).toBe(false);
    expect(acceptsOpenRouterFields("openai")).toBe(false);
    expect(acceptsOpenRouterFields("groq")).toBe(false);
    expect(acceptsOpenRouterFields("")).toBe(false);
    expect(acceptsOpenRouterFields(null)).toBe(false);
  });

  it("stripOpenRouterOnlyFields returns the same reference when no extra fields are present", () => {
    const clean = {
      model: "claude-sonnet-4-5",
      max_tokens: 64,
      messages: [{ role: "user", content: "hi" }],
    };
    expect(stripOpenRouterOnlyFields(clean)).toBe(clean);
    expect(stripOpenRouterOnlyFields(null)).toBeNull();
    expect(stripOpenRouterOnlyFields([])).toEqual([]);
  });

  it("stripOpenRouterOnlyFields removes every OpenRouter-only field without mutating the input", () => {
    const input = { model: "claude-sonnet-4-5", messages: [], ...EXTRA_FIELDS };
    const out = stripOpenRouterOnlyFields(input);
    expect(out).not.toBe(input);
    for (const key of OPENROUTER_ONLY_FIELDS) {
      expect(out).not.toHaveProperty(key);
      expect(input).toHaveProperty(key);
    }
    expect(out).toEqual({ model: "claude-sonnet-4-5", messages: [] });
  });

  it("carryClientProviderRouting carries over only provider without mutating either input", () => {
    const translated = {
      model: "anthropic/claude-sonnet-4",
      messages: [{ role: "user", content: "hi" }],
    };
    const client = {
      model: "combo",
      messages: [{ role: "user", content: "hi" }],
      ...EXTRA_FIELDS,
    };
    const out = carryClientProviderRouting(translated, client);
    expect(out).not.toBe(translated);
    expect(translated).not.toHaveProperty("provider");
    expect(out.provider).toEqual(EXTRA_FIELDS.provider);
    expect(out).not.toHaveProperty("models");
    expect(out).not.toHaveProperty("route");
    expect(out).not.toHaveProperty("plugins");
    expect(out).not.toHaveProperty("transforms");
  });

  it("carryClientProviderRouting returns translatedBody unchanged when provider is already present, absent on client, or body is not an object", () => {
    const withProvider = { model: "m", provider: { only: ["vertex"] } };
    expect(carryClientProviderRouting(withProvider, EXTRA_FIELDS)).toBe(withProvider);
    const clean = { model: "m", messages: [] };
    expect(carryClientProviderRouting(clean, clean)).toBe(clean);
    expect(carryClientProviderRouting(null, EXTRA_FIELDS)).toBeNull();
  });

  it("leaves Claude -> OpenAI translation byte-for-byte identical when no OpenRouter-only fields are sent", () => {
    const makeBody = () => ({
      model: "anthropic/claude-sonnet-4",
      max_tokens: 64,
      messages: [{ role: "user", content: "hi" }],
    });
    const forOpenRouter = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "anthropic/claude-sonnet-4",
      makeBody(),
      false,
      { apiKey: "sk-or" },
      "openrouter",
    );
    const forGroq = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "anthropic/claude-sonnet-4",
      makeBody(),
      false,
      { apiKey: "sk-groq" },
      "groq",
    );
    expect(JSON.stringify(forOpenRouter)).toBe(JSON.stringify(forGroq));
  });
});
