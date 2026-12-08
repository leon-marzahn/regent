// @vitest-environment happy-dom
import { createElement as h, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Backup } from "@/app/(dashboard)/dashboard/profile/settings/General";
import { useNotificationStore } from "@/store/notificationStore";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
let api;
let downloads;
let notifications;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api = { settings: {}, save: vi.fn(async () => ({})), reload: vi.fn(async () => {}) };
  downloads = [];
  notifications = { success: [], error: [] };

  vi.spyOn(useNotificationStore, "getState").mockReturnValue({
    success: (m) => notifications.success.push(m),
    error: (m) => notifications.error.push(m),
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-download");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function clickSpy() {
    downloads.push({ href: this.href, download: this.download });
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderBackup() {
  await act(async () => root.render(h(Backup, { api })));
}

function buttonByText(scope, text) {
  return [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(text));
}

async function click(el) {
  await act(async () => {
    el.click();
  });
}

async function typePassword(value) {
  const input = document.querySelector('[role="dialog"] input[type="password"]');
  await act(async () => {
    Reflect.set(window.HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function selectFile(file, selector = 'input[type="file"]') {
  const input = container.querySelector(selector);
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("Settings Backup section", () => {
  it("downloads the full backup archive after password confirmation", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: new Headers({
        "content-disposition": 'attachment; filename="regent-backup-2026-12-08.tar.gz"',
      }),
      blob: async () => new Blob(["archive-data"], { type: "application/gzip" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    await renderBackup();
    await click(buttonByText(container, "Download"));
    await typePassword("secret-pass");
    await click(buttonByText(document.querySelector('[role="dialog"]'), "Download"));

    expect(fetchMock).toHaveBeenCalledWith("/api/settings/backup", {
      headers: { "x-9r-password": "secret-pass" },
    });
    expect(downloads).toEqual([
      { href: "blob:test-download", download: "regent-backup-2026-12-08.tar.gz" },
    ]);
    expect(notifications.success).toEqual(["Backup downloaded"]);
  });

  it("restores a full backup archive via multipart POST /api/settings/backup", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ restored: true }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    await renderBackup();
    await click(buttonByText(container, "Restore"));
    const archiveFile = new File(["gzip-bytes"], "regent-backup.tar.gz", {
      type: "application/gzip",
    });
    await selectFile(archiveFile, 'input[type="file"][accept*="tar.gz"]');

    const confirmDialog = document.querySelector('[role="dialog"]');
    expect(confirmDialog.textContent).toContain("regent-backup.tar.gz");
    await click(buttonByText(confirmDialog, "Restore"));

    await typePassword("secret-pass");
    await click(buttonByText(document.querySelector('[role="dialog"]'), "Restore"));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/settings/backup");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.get("password")).toBe("secret-pass");
    expect(init.body.get("file").name).toBe("regent-backup.tar.gz");
    expect(api.reload).toHaveBeenCalledTimes(1);
    expect(notifications.success).toEqual(["Backup restored"]);
  });

  it("keeps the existing JSON export and import under Portable export", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ settings: { theme: "dark" } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await renderBackup();
    expect(container.textContent).toContain("Portable export");

    await click(buttonByText(container, "Export JSON"));
    await typePassword("secret-pass");
    await click(buttonByText(document.querySelector('[role="dialog"]'), "Download"));

    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/settings/database", {
      headers: { "x-9r-password": "secret-pass" },
    });
    expect(downloads[0].download).toMatch(/^regent-export-.*\.json$/);
    expect(notifications.success).toContain("Portable export downloaded");

    await click(buttonByText(container, "Import JSON"));
    const jsonFile = new File([JSON.stringify({ settings: {} })], "legacy.json", {
      type: "application/json",
    });
    await selectFile(jsonFile, 'input[type="file"][accept*="json"]');
    await click(buttonByText(document.querySelector('[role="dialog"]'), "Restore"));
    await typePassword("secret-pass");
    await click(buttonByText(document.querySelector('[role="dialog"]'), "Restore"));

    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/settings/database", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: {}, password: "secret-pass" }),
    });
    expect(api.reload).toHaveBeenCalledTimes(1);
    expect(notifications.success).toContain("Portable export restored");
  });

  it("reports server errors and invalid JSON portable imports cleanly", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      json: async () => ({ error: "Invalid password" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    await renderBackup();
    await click(buttonByText(container, "Download"));
    await typePassword("wrong-pass");
    await click(buttonByText(document.querySelector('[role="dialog"]'), "Download"));
    expect(notifications.error).toContain("Invalid password");

    await click(buttonByText(container, "Import JSON"));
    const badFile = new File(["not-json"], "bad.json", { type: "application/json" });
    await selectFile(badFile, 'input[type="file"][accept*="json"]');
    await click(buttonByText(document.querySelector('[role="dialog"]'), "Restore"));
    await typePassword("secret-pass");
    await click(buttonByText(document.querySelector('[role="dialog"]'), "Restore"));
    expect(notifications.error).toContain("That file isn't a portable export");
  });
});
