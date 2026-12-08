// @vitest-environment happy-dom
import { createElement as h, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getOpenDesignUsage } from "open-sse/services/usage/opendesign.js";
import {
  OPENDESIGN_CONTROL_KEY_LABEL,
  openDesignControlKeyUrl,
  usesOpenDesignControlKeyForm,
} from "@/shared/components/OpenDesignControlKeyField";

const AddApiKeyModal = (await import("@/app/(dashboard)/dashboard/providers/[id]/AddApiKeyModal"))
  .default;
const EditConnectionModal = (await import("@/shared/components/EditConnectionModal")).default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ valid: true }),
    })),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const dialog = () => document.querySelector("[role=dialog]");
const controlKeyInput = () => dialog()?.querySelector('input[name="opendesignControlKey"]') ?? null;
const inputByPlaceholder = (placeholder) =>
  dialog()?.querySelector(`input[placeholder="${placeholder}"]`) ?? null;
const buttonByText = (text) =>
  [...(dialog()?.querySelectorAll("button") ?? [])].find((b) =>
    b.textContent.trim().startsWith(text),
  );

async function type(input, value) {
  await act(async () => {
    Reflect.set(window.HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(el) {
  await act(async () => el.click());
}

async function openAddDialog(provider = "opendesign-go") {
  const onSave = vi.fn(async () => {});
  await act(async () =>
    root.render(
      h(AddApiKeyModal, {
        isOpen: true,
        provider,
        providerName: provider === "opendesign-go" ? "OpenDesign Go" : "OpenAI",
        authType: "apikey",
        proxyPools: [],
        onSave,
        onClose: () => {},
      }),
    ),
  );
  return onSave;
}

async function openEditDialog(connection) {
  const onSave = vi.fn(async () => {});
  await act(async () =>
    root.render(
      h(EditConnectionModal, {
        isOpen: true,
        connection,
        proxyPools: [],
        onSave,
        onClose: () => {},
      }),
    ),
  );
  return onSave;
}

const opendesignConnection = (providerSpecificData) => ({
  id: "conn-odg-1",
  name: "OpenDesign Go Demo",
  priority: 1,
  authType: "apikey",
  provider: "opendesign-go",
  providerSpecificData,
});

describe("OpenDesign Go Control Key field", () => {
  describe("AddApiKeyModal", () => {
    it("renders a secret Control Key input with hint for opendesign-go and saves trimmed key", async () => {
      const onSave = await openAddDialog("opendesign-go");
      const input = controlKeyInput();

      expect(input).not.toBeNull();
      expect(input.type).toBe("password");
      expect(input.getAttribute("autocomplete")).toBe("new-password");
      expect(input.className).toContain("font-mono");
      expect(input.placeholder).toBe("vela_ctrl_...");
      expect(usesOpenDesignControlKeyForm("opendesign-go")).toBe(true);
      expect(usesOpenDesignControlKeyForm("openai")).toBe(false);
      expect(openDesignControlKeyUrl("opendesign-go")).toBe(
        "https://open-design.ai/cloud/api-keys",
      );
      expect(dialog().textContent).toContain(OPENDESIGN_CONTROL_KEY_LABEL);
      expect(dialog().textContent).toContain("open-design.ai/cloud/api-keys");

      await type(inputByPlaceholder("Production Key"), "Main Key");
      const apiKeyInput = dialog().querySelector(
        'input[type="password"]:not([name="opendesignControlKey"])',
      );
      await type(apiKeyInput, "sk-amr-runtime-123");
      await type(input, "  vela_ctrl_secret_123  ");
      await click(buttonByText("Save"));

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0].providerSpecificData).toEqual({
        opendesignControlKey: "vela_ctrl_secret_123",
      });
    });

    it("omits providerSpecificData when Control Key is left blank", async () => {
      const onSave = await openAddDialog("opendesign-go");

      await type(inputByPlaceholder("Production Key"), "Main Key");
      const apiKeyInput = dialog().querySelector(
        'input[type="password"]:not([name="opendesignControlKey"])',
      );
      await type(apiKeyInput, "sk-amr-runtime-123");
      await click(buttonByText("Save"));

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0].providerSpecificData).toBeUndefined();
    });

    it("does not render the Control Key field for other providers", async () => {
      await openAddDialog("openai");
      expect(controlKeyInput()).toBeNull();
    });
  });

  describe("EditConnectionModal", () => {
    it("shows Configured when hasOpendesignControlKey is true, never prefills, and keeps stored key on blank save", async () => {
      const onSave = await openEditDialog(
        opendesignConnection({
          hasOpendesignControlKey: true,
          opendesignControlKey: "vela_ctrl_should_never_echo",
        }),
      );
      const input = controlKeyInput();

      expect(input).not.toBeNull();
      expect(input.type).toBe("password");
      expect(input.getAttribute("autocomplete")).toBe("new-password");
      expect(input.placeholder).toBe("vela_ctrl_...");
      expect(input.value).toBe("");
      expect(dialog().textContent).toContain("Configured");
      expect(dialog().textContent).toContain("Leave blank to keep the saved control key.");
      expect(dialog().textContent).not.toContain("vela_ctrl_should_never_echo");

      await click(buttonByText("Save"));

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0].providerSpecificData).toBeUndefined();
    });

    it("shows unset state when hasOpendesignControlKey is absent and saves a newly entered key", async () => {
      const onSave = await openEditDialog(opendesignConnection({}));
      const input = controlKeyInput();

      expect(input).not.toBeNull();
      expect(input.value).toBe("");
      expect(dialog().textContent).not.toContain("Configured");

      await type(input, "  vela_ctrl_updated_456  ");
      await click(buttonByText("Save"));

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0].providerSpecificData).toEqual({
        opendesignControlKey: "vela_ctrl_updated_456",
      });
    });

    it("does not render the Control Key field for other providers", async () => {
      const onSave = await openEditDialog({
        ...opendesignConnection({ hasOpendesignControlKey: true }),
        provider: "openai",
      });

      expect(controlKeyInput()).toBeNull();
      await click(buttonByText("Save"));
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0]).not.toHaveProperty("providerSpecificData");
    });
  });

  describe("quota message alignment", () => {
    it("points at the Control Key field by its real label", async () => {
      const usage = await getOpenDesignUsage({
        provider: "opendesign-go",
        apiKey: "sk-amr-runtime",
        providerSpecificData: {},
      });

      expect(usage.message).toContain(OPENDESIGN_CONTROL_KEY_LABEL);
    });
  });
});
