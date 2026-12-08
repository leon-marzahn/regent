import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const require = createRequire(import.meta.url);
const backupCmd = require("../../cli/src/cli/commands/backup.js");
const cliTokenMod = require("../../cli/src/cli/utils/cliToken.js");
const apiClient = require("../../cli/src/cli/api/client.js");

const MACHINE_ID = "test-machine-id-secret-value";
const CLI_SECRET = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const EXPECTED_TOKEN = crypto
  .createHash("sha256")
  .update(`${MACHINE_ID}9r-cli-auth${CLI_SECRET}`)
  .digest("hex")
  .substring(0, 16);

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        port,
        origin: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

describe("regent backup and restore CLI", () => {
  let tmpDir;
  let dataDir;
  let stdout;
  let stderr;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-cli-backup-"));
    dataDir = path.join(tmpDir, "data");
    fs.mkdirSync(path.join(dataDir, "auth"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "machine-id"), MACHINE_ID, { mode: 0o600 });
    fs.writeFileSync(path.join(dataDir, "auth", "cli-secret"), CLI_SECRET, { mode: 0o600 });
    vi.stubEnv("DATA_DIR", dataDir);
    stdout = [];
    stderr = [];
    vi.spyOn(console, "log").mockImplementation((...args) => stdout.push(args.join(" ")));
    vi.spyOn(console, "error").mockImplementation((...args) => stderr.push(args.join(" ")));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("downloads the archive with the CLI token, writes owner-only file, and prints no secrets", async () => {
    const payload = Buffer.from("fake-gzip-archive-bytes-with-secret-key");
    let seenToken = null;
    let seenPath = null;
    const server = await startMockServer((req, res) => {
      seenToken = req.headers["x-9r-cli-token"];
      seenPath = req.url;
      res.writeHead(200, {
        "content-type": "application/gzip",
        "content-disposition": 'attachment; filename="regent-backup-2026-12-08.tar.gz"',
      });
      res.end(payload);
    });

    try {
      const outFile = path.join(tmpDir, "my-backup.tar.gz");
      const code = await backupCmd.run("backup", [outFile, "--port", String(server.port)]);
      expect(code).toBe(0);
      expect(seenPath).toBe("/api/settings/backup");
      expect(seenToken).toBe(EXPECTED_TOKEN);
      expect(fs.readFileSync(outFile).equals(payload)).toBe(true);
      if (process.platform !== "win32") {
        expect(fs.statSync(outFile).mode & 0o777).toBe(0o600);
      }
      const combined = [...stdout, ...stderr].join("\n");
      expect(combined).toContain("Backup saved");
      expect(combined).not.toContain(EXPECTED_TOKEN);
      expect(combined).not.toContain(CLI_SECRET);
      expect(combined).not.toContain(MACHINE_ID);
    } finally {
      await server.close();
    }
  });

  it("uses the Content-Disposition filename when no output file is given", async () => {
    const payload = Buffer.from("archive-default-name");
    const server = await startMockServer((_req, res) => {
      res.writeHead(200, {
        "content-type": "application/gzip",
        "content-disposition": 'attachment; filename="regent-backup-2026-12-08.tar.gz"',
      });
      res.end(payload);
    });
    const prevCwd = process.cwd();
    const workDir = path.join(tmpDir, "cwd");
    fs.mkdirSync(workDir, { recursive: true });
    process.chdir(workDir);

    try {
      const code = await backupCmd.run("backup", ["--port", String(server.port)]);
      expect(code).toBe(0);
      const written = path.join(workDir, "regent-backup-2026-12-08.tar.gz");
      expect(fs.readFileSync(written).equals(payload)).toBe(true);
    } finally {
      process.chdir(prevCwd);
      await server.close();
    }
  });

  it("restores an archive using POST /api/settings/backup and the CLI token", async () => {
    const archiveBytes = Buffer.from("valid-archive-bytes");
    const inFile = path.join(tmpDir, "restore.tar.gz");
    fs.writeFileSync(inFile, archiveBytes);

    let received = null;
    let seenToken = null;
    let seenContentType = null;
    const server = await startMockServer((req, res) => {
      seenToken = req.headers["x-9r-cli-token"];
      seenContentType = req.headers["content-type"];
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        received = Buffer.concat(chunks);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ restored: true }));
      });
    });

    try {
      const code = await backupCmd.run("restore", [inFile, "-p", String(server.port)]);
      expect(code).toBe(0);
      expect(seenToken).toBe(EXPECTED_TOKEN);
      expect(seenContentType).toBe("application/gzip");
      expect(received.equals(archiveBytes)).toBe(true);
      const combined = [...stdout, ...stderr].join("\n");
      expect(combined).toContain("Backup restored");
      expect(combined).not.toContain(EXPECTED_TOKEN);
      expect(combined).not.toContain(CLI_SECRET);
      expect(combined).not.toContain(MACHINE_ID);
    } finally {
      await server.close();
    }
  });

  it("redacts secrets if the server echoes a token in an error response", async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: `Unexpected failure with Bearer secret-bearer-token-12345 and sk-live-secret-9999 and ${EXPECTED_TOKEN}`,
        }),
      );
    });

    try {
      const code = await backupCmd.run("backup", [
        path.join(tmpDir, "out.tar.gz"),
        "--port",
        String(server.port),
      ]);
      expect(code).toBe(1);
      const errOut = stderr.join("\n");
      expect(errOut).not.toContain("secret-bearer-token-12345");
      expect(errOut).not.toContain("sk-live-secret-9999");
      expect(errOut).not.toContain(EXPECTED_TOKEN);
      expect(errOut).toContain("[redacted]");
    } finally {
      await server.close();
    }
  });

  it("reports clear errors for 401, missing credentials, missing file, empty file, and bad args", async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid password" }));
    });

    try {
      expect(
        await backupCmd.run("backup", [path.join(tmpDir, "x.tar.gz"), "-p", String(server.port)]),
      ).toBe(1);
      expect(stderr.join("\n")).toContain("Authentication failed (HTTP 401)");

      expect(await backupCmd.run("restore", [])).toBe(1);
      expect(stderr.join("\n")).toContain("Backup file path is required");

      expect(await backupCmd.run("restore", [path.join(tmpDir, "missing.tar.gz")])).toBe(1);
      expect(stderr.join("\n")).toContain("Backup file not found");

      const emptyFile = path.join(tmpDir, "empty.tar.gz");
      fs.writeFileSync(emptyFile, "");
      expect(await backupCmd.run("restore", [emptyFile])).toBe(1);
      expect(stderr.join("\n")).toContain("Backup file is empty");

      expect(await backupCmd.run("backup", ["--bogus"])).toBe(1);
      expect(stderr.join("\n")).toContain("Unknown option");

      expect(await backupCmd.run("backup", ["--port", "99999"])).toBe(1);
      expect(stderr.join("\n")).toContain("Invalid port");

      vi.stubEnv("DATA_DIR", path.join(tmpDir, "no-creds"));
      expect(await backupCmd.run("backup", [path.join(tmpDir, "out.tar.gz")])).toBe(1);
      expect(stderr.join("\n")).toContain("Could not read local CLI credentials");
    } finally {
      await server.close();
    }
  });

  it("initializes CLI credentials in an existing empty DATA_DIR with owner-only permissions", () => {
    const freshDir = path.join(tmpDir, "fresh-data");
    fs.mkdirSync(freshDir, { recursive: true });
    const token = cliTokenMod.ensureCliToken(freshDir);
    expect(token).toMatch(/^[a-f0-9]{16}$/);
    const machineId = fs.readFileSync(path.join(freshDir, "machine-id"), "utf8").trim();
    const cliSecret = fs.readFileSync(path.join(freshDir, "auth", "cli-secret"), "utf8").trim();
    expect(machineId.length).toBeGreaterThan(0);
    expect(cliSecret).toMatch(/^[a-f0-9]{64}$/);
    expect(cliTokenMod.ensureCliToken(freshDir)).toBe(token);
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(freshDir, "auth", "cli-secret")).mode & 0o777).toBe(0o600);
    }
  });

  it("rejects non-loopback host or url flags without sending any request or CLI token", async () => {
    const requestSpy = vi.spyOn(http, "request");
    expect(
      await backupCmd.run("backup", [
        path.join(tmpDir, "out.tar.gz"),
        "--url",
        "http://example.net:20128",
      ]),
    ).toBe(1);
    expect(
      await backupCmd.run("backup", [path.join(tmpDir, "out.tar.gz"), "--host", "example.net"]),
    ).toBe(1);
    expect(requestSpy).not.toHaveBeenCalled();
    expect(stderr.join("\n")).not.toContain(EXPECTED_TOKEN);
  });

  it("sends backup and restore requests to 127.0.0.1 only", async () => {
    const payload = Buffer.from("loopback-archive");
    const server = await startMockServer((req, res) => {
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "application/gzip" });
        res.end(payload);
        return;
      }
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ restored: true }));
      });
    });

    const requestSpy = vi.spyOn(http, "request");
    try {
      const outFile = path.join(tmpDir, "loopback.tar.gz");
      expect(await backupCmd.run("backup", [outFile, "-p", String(server.port)])).toBe(0);
      expect(await backupCmd.run("restore", [outFile, "-p", String(server.port)])).toBe(0);
      expect(requestSpy).toHaveBeenCalledTimes(2);
      for (const [reqOpts] of requestSpy.mock.calls) {
        expect(reqOpts.hostname).toBe("127.0.0.1");
      }
    } finally {
      await server.close();
    }
  });

  it("shares CLI token derivation between backup command and API client using defaultDataDir", async () => {
    const homeDir = path.join(tmpDir, "home");
    const regentDir = path.join(homeDir, ".regent");
    fs.mkdirSync(path.join(regentDir, "auth"), { recursive: true });
    fs.writeFileSync(path.join(regentDir, "machine-id"), MACHINE_ID, { mode: 0o600 });
    fs.writeFileSync(path.join(regentDir, "auth", "cli-secret"), CLI_SECRET, { mode: 0o600 });

    vi.stubEnv("DATA_DIR", "");
    vi.spyOn(os, "homedir").mockReturnValue(homeDir);
    expect(cliTokenMod.ensureCliToken()).toBe(EXPECTED_TOKEN);

    let seenClientToken = null;
    const server = await startMockServer((req, res) => {
      seenClientToken = req.headers["x-9r-cli-token"];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    try {
      apiClient.configure({ host: "127.0.0.1", port: server.port, protocol: "http:" });
      const res = await apiClient.getSettings();
      expect(res.success).toBe(true);
      expect(seenClientToken).toBe(EXPECTED_TOKEN);
    } finally {
      await server.close();
    }
  });

  it("supports --help and is wired into cli/cli.js", async () => {
    expect(await backupCmd.run("backup", ["--help"])).toBe(0);
    expect(stdout.join("\n")).toContain("Usage: regent backup");

    stdout = [];
    expect(await backupCmd.run("restore", ["--help"])).toBe(0);
    expect(stdout.join("\n")).toContain("Usage: regent restore");

    const cliPath = path.resolve(import.meta.dirname, "../../cli/cli.js");
    const backupHelp = execFileSync(process.execPath, [cliPath, "backup", "--help"], {
      encoding: "utf8",
    });
    expect(backupHelp).toContain("Usage: regent backup");

    const restoreHelp = execFileSync(process.execPath, [cliPath, "restore", "--help"], {
      encoding: "utf8",
    });
    expect(restoreHelp).toContain("Usage: regent restore");
  });
});
