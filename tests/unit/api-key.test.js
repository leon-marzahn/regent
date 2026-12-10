import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const MACHINE_ID = "abcdef0123456789";
const LEGACY_CONSTANT_SECRET = "endpoint-proxy-api-key-secret";

function computeCrc(secret, machineId, keyId) {
  return crypto
    .createHmac("sha256", secret)
    .update(machineId + keyId)
    .digest("hex")
    .slice(0, 8);
}

describe("apiKey", () => {
  let tempDir;
  let originalDataDir;
  let originalSecret;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-api-key-"));
    originalDataDir = process.env.DATA_DIR;
    originalSecret = process.env.API_KEY_SECRET;
    process.env.DATA_DIR = tempDir;
    delete process.env.API_KEY_SECRET;
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
    if (originalSecret === undefined) delete process.env.API_KEY_SECRET;
    else process.env.API_KEY_SECRET = originalSecret;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("generates keys with crypto.randomInt and a keyId longer than 6 chars that parseApiKey accepts", async () => {
    const randomIntSpy = vi.spyOn(crypto, "randomInt");
    const apiKey = await import("@/shared/utils/apiKey.js");

    const first = apiKey.generateApiKeyWithMachine(MACHINE_ID);
    const second = apiKey.generateApiKeyWithMachine(MACHINE_ID);

    expect(randomIntSpy).toHaveBeenCalled();
    expect(randomIntSpy.mock.calls.length).toBeGreaterThanOrEqual(48);
    expect(first.keyId.length).toBe(24);
    expect(first.keyId.length).toBeGreaterThan(6);
    expect(first.keyId).toMatch(/^[a-z0-9]{24}$/);
    expect(first.key).toMatch(new RegExp(`^sk-${MACHINE_ID}-[a-z0-9]{24}-[0-9a-f]{8}$`));
    expect(first.key).not.toBe(second.key);
    expect(apiKey.parseApiKey(first.key)).toEqual({
      machineId: MACHINE_ID,
      keyId: first.keyId,
      isNewFormat: true,
    });
    expect(apiKey.verifyApiKeyCrc(first.key)).toBe(true);
    expect(apiKey.isNewFormatKey(first.key)).toBe(true);
  });

  it("still validates old 6-char keys in 4-part format and legacy 2-part keys", async () => {
    process.env.API_KEY_SECRET = "explicit-test-secret";
    const apiKey = await import("@/shared/utils/apiKey.js");

    const oldKeyId = "a1b2c3";
    const oldCrc = computeCrc("explicit-test-secret", MACHINE_ID, oldKeyId);
    const oldKey = `sk-${MACHINE_ID}-${oldKeyId}-${oldCrc}`;

    expect(apiKey.parseApiKey(oldKey)).toEqual({
      machineId: MACHINE_ID,
      keyId: oldKeyId,
      isNewFormat: true,
    });
    expect(apiKey.verifyApiKeyCrc(oldKey)).toBe(true);
    expect(apiKey.isNewFormatKey(oldKey)).toBe(true);

    expect(apiKey.parseApiKey("sk-legacy12")).toEqual({
      machineId: null,
      keyId: "legacy12",
      isNewFormat: false,
    });
    expect(apiKey.verifyApiKeyCrc("sk-legacy12")).toBe(true);
    expect(apiKey.isNewFormatKey("sk-legacy12")).toBe(false);
  });

  it("does not fall back to the legacy constant secret when API_KEY_SECRET is unset", async () => {
    const apiKey = await import("@/shared/utils/apiKey.js");
    const { key, keyId } = apiKey.generateApiKeyWithMachine(MACHINE_ID);
    const actualCrc = key.split("-")[3];
    const constantCrc = computeCrc(LEGACY_CONSTANT_SECRET, MACHINE_ID, keyId);

    const secretPath = path.join(tempDir, "api-key-secret");
    expect(fs.existsSync(secretPath)).toBe(true);
    const persisted = fs.readFileSync(secretPath, "utf8").trim();
    expect(persisted).toMatch(/^[0-9a-f]{64}$/);
    expect(persisted).not.toBe(LEGACY_CONSTANT_SECRET);
    expect(actualCrc).toBe(computeCrc(persisted, MACHINE_ID, keyId));
    expect(actualCrc).not.toBe(constantCrc);

    if (process.platform !== "win32") {
      expect(fs.statSync(secretPath).mode & 0o777).toBe(0o600);
    }

    vi.resetModules();
    const reloaded = await import("@/shared/utils/apiKey.js");
    expect(reloaded.parseApiKey(key)).toEqual({
      machineId: MACHINE_ID,
      keyId,
      isNewFormat: true,
    });

    const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-api-key-other-"));
    try {
      process.env.DATA_DIR = otherDir;
      vi.resetModules();
      const otherInstance = await import("@/shared/utils/apiKey.js");
      otherInstance.generateApiKeyWithMachine(MACHINE_ID);
      const otherPersisted = fs.readFileSync(path.join(otherDir, "api-key-secret"), "utf8").trim();
      expect(otherPersisted).not.toBe(persisted);
    } finally {
      fs.rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it("uses API_KEY_SECRET when set without creating a secret file and ignores blank values", async () => {
    process.env.API_KEY_SECRET = "configured-secret-value";
    const apiKey = await import("@/shared/utils/apiKey.js");
    const { key, keyId } = apiKey.generateApiKeyWithMachine(MACHINE_ID);

    expect(key.split("-")[3]).toBe(computeCrc("configured-secret-value", MACHINE_ID, keyId));
    expect(fs.existsSync(path.join(tempDir, "api-key-secret"))).toBe(false);

    process.env.API_KEY_SECRET = "   ";
    const fromBlank = apiKey.generateApiKeyWithMachine(MACHINE_ID);
    expect(fs.existsSync(path.join(tempDir, "api-key-secret"))).toBe(true);
    const persisted = fs.readFileSync(path.join(tempDir, "api-key-secret"), "utf8").trim();
    expect(fromBlank.key.split("-")[3]).toBe(computeCrc(persisted, MACHINE_ID, fromBlank.keyId));
  });

  it("retries reading the winner secret after EEXIST when an empty file is populated concurrently", async () => {
    const secretPath = path.join(tempDir, "api-key-secret");
    const winnerSecret = "b".repeat(64);
    const { loadOrCreateSecretFile } = await import("@/lib/secretFile.js");

    const realReadFileSync = fs.readFileSync;
    const realWriteFileSync = fs.writeFileSync;
    let readsAfterEexist = 0;

    vi.spyOn(fs, "writeFileSync").mockImplementation((target, data, options) => {
      if (target === secretPath) {
        const err = Object.assign(new Error("EEXIST"), { code: "EEXIST" });
        throw err;
      }
      return realWriteFileSync.call(fs, target, data, options);
    });

    vi.spyOn(fs, "readFileSync").mockImplementation((target, encoding) => {
      if (target === secretPath) {
        readsAfterEexist += 1;
        if (readsAfterEexist <= 2) return "";
        return `${winnerSecret}\n`;
      }
      return realReadFileSync.call(fs, target, encoding);
    });

    const resolved = loadOrCreateSecretFile("api-key-secret", { dir: tempDir, retryDelayMs: 0 });
    expect(resolved).toBe(winnerSecret);
    expect(fs.writeFileSync).toHaveBeenCalledTimes(1);
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      secretPath,
      expect.stringMatching(/^[0-9a-f]{64}$/),
      { flag: "wx", mode: 0o600 },
    );
  });

  it("refuses to overwrite an empty secret file without wx after EEXIST", async () => {
    const secretPath = path.join(tempDir, "api-key-secret");
    fs.writeFileSync(secretPath, "   \n", { mode: 0o600 });

    const { loadOrCreateSecretFile } = await import("@/lib/secretFile.js");
    const writeSpy = vi.spyOn(fs, "writeFileSync");

    expect(() =>
      loadOrCreateSecretFile("api-key-secret", { dir: tempDir, retryDelayMs: 0 }),
    ).toThrow(/exists but is empty/);
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy.mock.calls[0][2]).toEqual({ flag: "wx", mode: 0o600 });
    expect(fs.readFileSync(secretPath, "utf8")).toBe("   \n");
  });

  it("rejects keys with empty segments or mismatched CRC", async () => {
    process.env.API_KEY_SECRET = "explicit-test-secret";
    const apiKey = await import("@/shared/utils/apiKey.js");
    const emptyMachineKey = `sk--abcdef-${computeCrc("explicit-test-secret", "", "abcdef")}`;
    const emptyKeyIdKey = `sk-${MACHINE_ID}--${computeCrc("explicit-test-secret", MACHINE_ID, "")}`;

    for (const bad of [
      null,
      "",
      "sk---12345678",
      emptyMachineKey,
      emptyKeyIdKey,
      `sk-${MACHINE_ID}-abcdef-00000000`,
    ]) {
      expect(apiKey.parseApiKey(bad)).toBe(null);
      expect(apiKey.verifyApiKeyCrc(bad)).toBe(false);
    }
  });

  it("does not ship the legacy constant secret as an active default in .env.example", () => {
    const envExample = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../.env.example"),
      "utf8",
    );
    expect(envExample).not.toContain(LEGACY_CONSTANT_SECRET);
    expect(envExample).toMatch(/^#\s*API_KEY_SECRET=/m);
  });
});
