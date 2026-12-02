// @vitest-environment happy-dom
import { createElement as h } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { LiveTraffic } = await import("@/app/(dashboard)/dashboard/usage/live/LiveTraffic");
const { assembleUsage } = await import("@/app/(dashboard)/dashboard/usage/live/useUsage");
const { FrameSlotsProvider } = await import("@/ui/frame/slots");
const page = () => h(FrameSlotsProvider, null, h(LiveTraffic));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MODELS = Array.from({ length: 9 }, (_, i) => `model-${i}`);
const detail = (id, model) => ({
  id,
  model,
  provider: "openai",
  status: "ok",
  timestamp: new Date().toISOString(),
  tokens: { prompt_tokens: 5, completion_tokens: 3 },
});

const routes = (url) => {
  const u = new URL(url, "http://localhost");
  if (u.pathname === "/api/usage/stats")
    return { recentRequests: [], activeRequests: [], last10Minutes: [] };
  if (u.pathname === "/api/usage/breakdown")
    return {
      totals: { requests: 9 },
      chart: [],
      models: MODELS.map((model) => ({ model, requests: 1, promptTokens: 1 })),
      keys: [{ key: "id:k1", name: "Acme", requests: 9, cost: 1, charge: 2 }],
    };
  const page = Number(u.searchParams.get("page"));
  const model = u.searchParams.get("model") ?? "model-0";
  return { details: [detail(`r${page}-${model}`, model)], pagination: { hasNext: page < 2 } };
};

let container;
let root;
let fetchMock;

class FakeEventSource {
  close() {}
}

beforeEach(() => {
  fetchMock = vi.fn(async (url) => ({ ok: true, json: async () => routes(url) }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const buttons = () => [...container.querySelectorAll("button")];
const button = (text) => buttons().find((b) => b.textContent.includes(text));
const click = async (el) => {
  await act(async () => el.click());
  await settle();
};
const breakdownUrls = () =>
  fetchMock.mock.calls.map(([u]) => u).filter((u) => u.startsWith("/api/usage/breakdown"));

describe("Usage page filters", () => {
  it("filters by a model picked from By model, and clears it from its chip", async () => {
    await act(async () => root.render(page()));
    await settle();
    expect(button("model-8")).toBeUndefined();
    await click(button("All 9 models"));
    expect(button("model-8")).toBeDefined();

    await click(button("model-3"));
    expect(breakdownUrls().at(-1)).toContain("model=model-3");
    expect(container.textContent).toContain("Requests to model-3");
    expect(button("Model")?.title).toBe("Stop filtering by model");

    await click(button("Model"));
    expect(breakdownUrls().at(-1)).not.toContain("model=");
    expect(container.textContent).not.toContain("Requests to");
  });

  it("combines a model and a key filter, and clears both at once", async () => {
    await act(async () => root.render(page()));
    await settle();
    await click(button("model-1"));
    await click(button("Acme"));
    expect(breakdownUrls().at(-1)).toContain("key=id%3Ak1");
    expect(container.textContent).toContain("isn't narrowed by key");

    await click(button("Clear all"));
    expect(breakdownUrls().at(-1)).not.toMatch(/model=|key=/);
  });

  it("follows a new filter while the feed is paused", async () => {
    await act(async () => root.render(page()));
    await settle();
    await click(button("Pause"));
    expect(button("Pause")).toBeUndefined();
    await click(button("model-4"));
    expect(container.querySelector('[data-req="r1-model-4"]')).not.toBeNull();
    expect(container.querySelector('[data-req="r1-model-0"]')).toBeNull();
    expect(button("Pause")).toBeDefined();
  });

  it("ignores a slow answer for a filter that has since changed", async () => {
    await act(async () => root.render(page()));
    await settle();
    let release;
    const stale = new Promise((resolve) => {
      release = () =>
        resolve({
          ok: true,
          json: async () => ({ totals: {}, chart: [], models: [{ model: "stale-model" }] }),
        });
    });
    fetchMock.mockImplementation(async (url) =>
      url.startsWith("/api/usage/breakdown") && url.includes("model=model-5")
        ? stale
        : { ok: true, json: async () => routes(url) },
    );
    await click(button("model-5"));
    await click(button("Model"));
    await act(async () => release());
    await settle();
    expect(button("stale-model")).toBeUndefined();
    expect(button("model-5")).toBeDefined();
  });

  it("loads older requests for the chosen model", async () => {
    await act(async () => root.render(page()));
    await settle();
    await click(button("model-2"));
    await click(button("Load older requests"));
    const older = fetchMock.mock.calls.map(([u]) => u).find((u) => u.includes("page=2"));
    expect(older).toContain("model=model-2");
    expect(container.querySelector('[data-req="r2-model-2"]')).not.toBeNull();
  });
});

describe("assembleUsage", () => {
  const stats = {
    recentRequests: [
      { id: "a", model: "gpt-4", timestamp: "2026-01-01T00:00:00Z" },
      { id: "b", model: "gpt-mini", timestamp: "2026-01-01T00:00:00Z" },
    ],
  };

  it("falls back to recent requests of the chosen model when nothing is logged", () => {
    const u = assembleUsage({ stats, breakdown: {}, details: {}, anyLogged: {}, model: "gpt-4" });
    expect(u.logging).toBe(false);
    expect(u.feed.map((r) => r.model)).toEqual(["gpt-4"]);
  });

  it("shows the logged feed when logging is on, even if the model has no logged requests", () => {
    const u = assembleUsage({
      stats,
      breakdown: {},
      details: { details: [] },
      anyLogged: { details: [detail("x", "other")] },
      model: "gpt-4",
    });
    expect(u.logging).toBe(true);
    expect(u.feed).toEqual([]);
  });
});
