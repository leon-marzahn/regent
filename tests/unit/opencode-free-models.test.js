import { describe, it, expect, vi } from "vite-plus/test";
import { createOpencodeFreeModelsResolver } from "open-sse/services/opencodeModels.js";

const catalog = {
  data: [
    { id: "big-pickle", name: "Big Pickle", limit: { context: 200000, output: 32000 } },
    { id: "muse-free", capabilities: { tools: { supported: true } } },
    { id: "deepseek-v4-flash-free" },
    { id: "paid-model" },
  ],
};

const okFetch = () => vi.fn(async () => new Response(JSON.stringify(catalog), { status: 200 }));

describe("opencode free-model catalog for /v1/models", () => {
  it("lists the free models with their limits and drops paid and dead ones", async () => {
    const resolve = createOpencodeFreeModelsResolver({ fetchImpl: okFetch() });
    const result = await resolve();
    expect(result.models.map((m) => m.id)).toEqual(["big-pickle", "muse-free"]);
    expect(result.models[0].capabilities).toEqual({ contextWindow: 200000, maxOutput: 32000 });
    expect(result.models[1].capabilities).toEqual({ tools: true });
  });

  it("asks opencode.ai once per TTL window", async () => {
    let clock = 0;
    const fetchImpl = okFetch();
    const resolve = createOpencodeFreeModelsResolver({ fetchImpl, ttlMs: 1000, now: () => clock });
    await resolve();
    clock = 999;
    await resolve();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock = 1000;
    await resolve();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("bounds the upstream call with a timeout signal", async () => {
    const fetchImpl = okFetch();
    await createOpencodeFreeModelsResolver({ fetchImpl })();
    expect(fetchImpl.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("returns null without caching when the upstream fails", async () => {
    const fetchImpl = vi.fn(async () => { throw new Error("timeout"); });
    const resolve = createOpencodeFreeModelsResolver({ fetchImpl });
    expect(await resolve()).toBeNull();
    expect(await resolve()).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
