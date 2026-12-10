// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CustomerView } from "@/ui/customer/CustomerView";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const STORAGE_KEY = "regent.customerKey";
const OLD_KEY = "sk-regent-old-key-0000000000000001";
const NEW_KEY = "sk-regent-new-key-0000000000000002";

const SAMPLE_USAGE = {
  key: { name: "Laptop" },
  period: {
    period: "month",
    start: "2026-12-01T00:00:00.000Z",
    resetsAt: "2027-01-01T00:00:00.000Z",
    spend: 12.34,
    tokens: 50000,
    requests: 42,
  },
  budget: null,
  daily: [{ date: "2026-12-09", requests: 42, tokens: 50000, spend: 12.34 }],
  byModel: [
    {
      model: "claude-sonnet-4",
      requests: 42,
      inputTokens: 30000,
      outputTokens: 20000,
      spend: 12.34,
    },
  ],
  recent: [
    {
      time: "2026-12-09T14:00:00.000Z",
      model: "claude-sonnet-4",
      status: "ok",
      inputTokens: 1000,
      outputTokens: 500,
      spend: 0.12,
    },
  ],
};

function jsonResponse(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
  };
}

let container;
let root;
let clipboardWrites;

beforeEach(() => {
  sessionStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  clipboardWrites = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: vi.fn(async (text) => {
        clipboardWrites.push(text);
      }),
    },
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function buttonByText(scope, text) {
  return [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().includes(text));
}

async function click(el) {
  await act(async () => {
    el.click();
  });
}

async function signInWithKey(fetchMock, key = OLD_KEY) {
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => root.render(h(CustomerView)));
  const input = container.querySelector('input[type="password"]');
  await act(async () => {
    Reflect.set(window.HTMLInputElement.prototype, "value", key, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(buttonByText(container, "View usage"));
}

async function openConfirmAndConfirm() {
  await click(buttonByText(container, "Rotate key"));
  const confirmDialog = document.querySelector('[role="dialog"]');
  expect(confirmDialog.textContent).toContain("Rotate this key?");
  expect(confirmDialog.textContent).toContain(
    "Your current key stops working the moment you confirm.",
  );
  await click(buttonByText(confirmDialog, "Rotate key"));
}

describe("CustomerView key rotation", () => {
  it("rotates the key, shows it once with copy, updates sessionStorage, and refreshes with the new key", async () => {
    const consoleCalls = [];
    for (const method of ["log", "error", "warn", "info", "debug"]) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        consoleCalls.push(args.map(String).join(" "));
      });
    }
    const fetchMock = vi.fn(async (url, init) => {
      if (url === "/api/customer/usage") return jsonResponse(SAMPLE_USAGE, 200);
      if (url === "/api/customer/rotate") {
        expect(init.method).toBe("POST");
        expect(init.cache).toBe("no-store");
        expect(init.credentials).toBe("omit");
        expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${OLD_KEY}`);
        return jsonResponse({ key: NEW_KEY }, 200);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(OLD_KEY);

    await openConfirmAndConfirm();

    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(NEW_KEY);
    expect(window.location.href).not.toContain(OLD_KEY);
    expect(window.location.href).not.toContain(NEW_KEY);

    const revealDialog = document.querySelector('[role="dialog"]');
    expect(revealDialog.textContent).toContain("Your new key");
    expect(revealDialog.textContent).toContain(NEW_KEY);
    expect(revealDialog.textContent).toContain("Your old key has stopped working.");

    const closeBtn = revealDialog.querySelector('button[aria-label="Close"]');
    expect(closeBtn.disabled).toBe(true);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    await click(revealDialog.querySelector('button[aria-label="Copy new key"]'));
    expect(clipboardWrites).toEqual([NEW_KEY]);

    await click(buttonByText(revealDialog, "I've saved it"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain(NEW_KEY);
    expect(container.textContent).toContain(
      "This tab now uses the new key; the old one no longer works.",
    );

    await click(buttonByText(container, "Refresh"));
    const lastCall = fetchMock.mock.calls.at(-1);
    expect(lastCall[0]).toBe("/api/customer/usage");
    expect(new Headers(lastCall[1].headers).get("Authorization")).toBe(`Bearer ${NEW_KEY}`);
    const logged = consoleCalls.join("\n");
    expect(logged).not.toContain(OLD_KEY);
    expect(logged).not.toContain(NEW_KEY);
  });

  it("drops stale Refresh results so an in-flight refresh never writes the old key back after rotate", async () => {
    let resolveStaleRefresh;
    let usageCalls = 0;
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/customer/usage") {
        usageCalls += 1;
        if (usageCalls === 1) return jsonResponse(SAMPLE_USAGE, 200);
        if (usageCalls === 2) {
          return new Promise((resolve) => {
            resolveStaleRefresh = () => resolve(jsonResponse(SAMPLE_USAGE, 200));
          });
        }
        return jsonResponse(SAMPLE_USAGE, 200);
      }
      if (url === "/api/customer/rotate") return jsonResponse({ key: NEW_KEY }, 200);
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    await click(buttonByText(container, "Refresh"));
    await openConfirmAndConfirm();
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(NEW_KEY);

    await act(async () => {
      resolveStaleRefresh();
    });

    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(NEW_KEY);
    await click(buttonByText(document.querySelector('[role="dialog"]'), "I've saved it"));
    await click(buttonByText(container, "Refresh"));
    expect(new Headers(fetchMock.mock.calls.at(-1)[1].headers).get("Authorization")).toBe(
      `Bearer ${NEW_KEY}`,
    );
  });

  it("handles 429 with Retry-After in minutes and re-enables the button after the wait", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/customer/usage") return jsonResponse(SAMPLE_USAGE, 200);
      if (url === "/api/customer/rotate") {
        return jsonResponse({ error: "Too many key rotations" }, 429, { "Retry-After": "125" });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    await openConfirmAndConfirm();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain(
      "Too many attempts. Try again in 3 minutes. Your current key still works.",
    );
    const rotateBtn = buttonByText(container, "Rotate key");
    expect(rotateBtn.disabled).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(125_000);
    });
    expect(buttonByText(container, "Rotate key").disabled).toBe(false);
    expect(container.textContent).not.toContain("Too many attempts");
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(OLD_KEY);
  });

  it("uses singular '1 minute' and disables the button when Retry-After is <= 60", async () => {
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/customer/usage") return jsonResponse(SAMPLE_USAGE, 200);
      if (url === "/api/customer/rotate") {
        return jsonResponse({ error: "Too many key rotations" }, 429, { "Retry-After": "45" });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    await openConfirmAndConfirm();
    expect(container.textContent).toContain(
      "Too many attempts. Try again in 1 minute. Your current key still works.",
    );
    expect(buttonByText(container, "Rotate key").disabled).toBe(true);
  });

  it("falls back to 'a moment' and leaves the button enabled when Retry-After is missing or invalid", async () => {
    let header = null;
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/customer/usage") return jsonResponse(SAMPLE_USAGE, 200);
      if (url === "/api/customer/rotate") {
        const headers = header ? { "Retry-After": header } : {};
        return jsonResponse({ error: "Too many key rotations" }, 429, headers);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    await openConfirmAndConfirm();
    expect(container.textContent).toContain(
      "Too many attempts. Try again in a moment. Your current key still works.",
    );
    expect(buttonByText(container, "Rotate key").disabled).toBe(false);

    header = "not-a-number";
    await openConfirmAndConfirm();
    expect(container.textContent).toContain(
      "Too many attempts. Try again in a moment. Your current key still works.",
    );
    expect(buttonByText(container, "Rotate key").disabled).toBe(false);
  });

  it("closes the confirm dialog cleanly on Cancel without calling rotate", async () => {
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/customer/usage") return jsonResponse(SAMPLE_USAGE, 200);
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    await click(buttonByText(container, "Rotate key"));
    const confirmDialog = document.querySelector('[role="dialog"]');
    await click(buttonByText(confirmDialog, "Cancel"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("re-checks the current key on 5xx and shows failed note when the key still works", async () => {
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/customer/usage") return jsonResponse(SAMPLE_USAGE, 200);
      if (url === "/api/customer/rotate") return jsonResponse({ error: "boom" }, 500);
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    await openConfirmAndConfirm();

    expect(fetchMock.mock.calls.filter(([u]) => u === "/api/customer/usage")).toHaveLength(2);
    expect(container.textContent).toContain(
      "Couldn't rotate the key. Nothing changed: your current key still works. Try again.",
    );
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(OLD_KEY);
  });

  it("signs out with the rejected message when a network/5xx rotate fails and the re-check returns 401", async () => {
    let usageCalls = 0;
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/customer/usage") {
        usageCalls += 1;
        return usageCalls === 1
          ? jsonResponse(SAMPLE_USAGE, 200)
          : jsonResponse({ error: "Invalid or unauthorized API key" }, 401);
      }
      if (url === "/api/customer/rotate") {
        throw new TypeError("Failed to fetch");
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    await openConfirmAndConfirm();

    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(container.textContent).toContain(
      "This key no longer works. It may have been rotated in another tab or turned off. Enter your current key. If you don't have it, ask whoever gave you the key for a new one.",
    );
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
  });

  it("treats a 200 response with a missing or empty key as a failure and re-checks the current key", async () => {
    let payload = {};
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/customer/usage") return jsonResponse(SAMPLE_USAGE, 200);
      if (url === "/api/customer/rotate") return jsonResponse(payload, 200);
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    await openConfirmAndConfirm();
    expect(container.textContent).toContain(
      "Couldn't rotate the key. Nothing changed: your current key still works. Try again.",
    );
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(OLD_KEY);

    payload = { key: "" };
    await openConfirmAndConfirm();
    expect(container.textContent).toContain(
      "Couldn't rotate the key. Nothing changed: your current key still works. Try again.",
    );
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(OLD_KEY);
  });

  it("signs out with the rejected message when rotate returns 401 directly", async () => {
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/customer/usage") return jsonResponse(SAMPLE_USAGE, 200);
      if (url === "/api/customer/rotate") {
        return jsonResponse({ error: "Invalid or unauthorized API key" }, 401);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await signInWithKey(fetchMock);
    await openConfirmAndConfirm();

    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(container.textContent).toContain(
      "This key no longer works. It may have been rotated in another tab or turned off. Enter your current key. If you don't have it, ask whoever gave you the key for a new one.",
    );
  });
});
