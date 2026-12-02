import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/db/index.js", () => ({
  BREAKDOWN_PERIODS: new Set(["today", "7d"]),
  UNATTRIBUTED_KEY: "unattributed",
  getUsageBreakdown: vi.fn(),
}));

const { getUsageBreakdown } = await import("@/lib/db/index.js");
const { GET } = await import("@/app/api/usage/breakdown/route.js");

const call = (query) => GET(new Request(`http://localhost/api/usage/breakdown?${query}`));

describe("GET /api/usage/breakdown", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    getUsageBreakdown.mockResolvedValue({ totals: { requests: 1 } });
  });

  it("passes the period, model and key reference through", async () => {
    const res = await call("period=today&model=gpt-4&key=id:abc");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ totals: { requests: 1 } });
    expect(getUsageBreakdown).toHaveBeenCalledWith("today", { model: "gpt-4", key: "id:abc" });
  });

  it("accepts the local and unattributed buckets and a hashed key reference", async () => {
    for (const key of ["local-no-key", "unattributed", "key-0123456789abcdef"]) {
      expect((await call(`period=7d&key=${key}`)).status).toBe(200);
    }
  });

  it("defaults to 7 days with no filters", async () => {
    await call("");
    expect(getUsageBreakdown).toHaveBeenCalledWith("7d", { model: null, key: null });
  });

  it("rejects an unknown period, an overlong model and anything that is not a key reference", async () => {
    expect((await call("period=1y")).status).toBe(400);
    expect((await call(`period=7d&model=${"m".repeat(201)}`)).status).toBe(400);
    for (const key of ["sk-raw-secret-key", "id:", "key-xyz"]) {
      expect((await call(`period=7d&key=${encodeURIComponent(key)}`)).status).toBe(400);
    }
    expect(getUsageBreakdown).not.toHaveBeenCalled();
  });

  it("answers 500 when the breakdown fails", async () => {
    getUsageBreakdown.mockRejectedValue(new Error("db down"));
    expect((await call("period=7d")).status).toBe(500);
  });
});
