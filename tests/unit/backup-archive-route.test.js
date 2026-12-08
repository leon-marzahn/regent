import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  createBackupArchive: vi.fn(),
  restoreBackupArchive: vi.fn(),
  getSettings: vi.fn(),
  applyOutboundProxyEnv: vi.fn(),
  verifyDashboardPassword: vi.fn(),
}));

class MockBackupArchiveError extends Error {
  constructor(message) {
    super(message);
    this.name = "BackupArchiveError";
  }
}

vi.mock("@/lib/db/archive", () => ({
  BackupArchiveError: MockBackupArchiveError,
  MAX_COMPRESSED_BYTES: 128 * 1024 * 1024,
  createBackupArchive: mocks.createBackupArchive,
  restoreBackupArchive: mocks.restoreBackupArchive,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
}));
vi.mock("@/lib/network/outboundProxy", () => ({
  applyOutboundProxyEnv: mocks.applyOutboundProxyEnv,
}));
vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardPassword: mocks.verifyDashboardPassword,
}));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: vi.fn(async () => "real-cli-token"),
}));

const { GET, POST } = await import("../../src/app/api/settings/backup/route.js");

const URL = "http://localhost/api/settings/backup";
const SECRET_PASS = "FAKE-super-secret-password-999";
const SECRET_KEY = "FAKE-credentials-key-material-888";
const FAKE_ARCHIVE = Buffer.from("FAKE-archive-binary-bytes-777");

let logSpy;
let warnSpy;
let errorSpy;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createBackupArchive.mockResolvedValue(FAKE_ARCHIVE);
  mocks.restoreBackupArchive.mockResolvedValue({ restored: true });
  mocks.getSettings.mockResolvedValue({});
  mocks.verifyDashboardPassword.mockImplementation(async (p) => p === SECRET_PASS);
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  logSpy.mockRestore();
  warnSpy.mockRestore();
  errorSpy.mockRestore();
});

function allLoggedText() {
  return [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
    .flat()
    .map((v) => String(v))
    .join("\n");
}

describe("GET /api/settings/backup", () => {
  it.each([
    ["missing auth", {}],
    ["wrong password", { "x-9r-password": "wrong-password" }],
    ["fake cli token", { "x-9r-cli-token": "not-the-token" }],
    ["prefix of cli token", { "x-9r-cli-token": "real-cli" }],
  ])("rejects %s with 401", async (_name, headers) => {
    const res = await GET(new Request(URL, { headers }));
    expect(res.status).toBe(401);
    expect(mocks.createBackupArchive).not.toHaveBeenCalled();
  });

  it("downloads the archive with valid dashboard password and no-store headers", async () => {
    const res = await GET(new Request(URL, { headers: { "x-9r-password": SECRET_PASS } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="regent-backup-\d{4}-\d{2}-\d{2}\.tar\.gz"$/,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(FAKE_ARCHIVE)).toBe(true);
  });

  it("allows download with valid CLI token", async () => {
    const res = await GET(new Request(URL, { headers: { "x-9r-cli-token": "real-cli-token" } }));
    expect(res.status).toBe(200);
    expect(mocks.createBackupArchive).toHaveBeenCalledOnce();
  });

  it("never logs or returns the password, key, or archive on failure", async () => {
    mocks.createBackupArchive.mockRejectedValue(
      new Error(`boom ${SECRET_PASS} ${SECRET_KEY} ${FAKE_ARCHIVE.toString()}`),
    );
    const res = await GET(new Request(URL, { headers: { "x-9r-password": SECRET_PASS } }));
    expect(res.status).toBe(500);
    const bodyText = await res.text();
    const logs = allLoggedText();
    for (const secret of [SECRET_PASS, SECRET_KEY, FAKE_ARCHIVE.toString()]) {
      expect(bodyText).not.toContain(secret);
      expect(logs).not.toContain(secret);
    }
  });
});

describe("POST /api/settings/backup", () => {
  it("rejects unauthorized multipart and binary requests without buffering unauthorized binary bodies", async () => {
    const form = new FormData();
    form.set("password", "wrong");
    form.set("file", new Blob([FAKE_ARCHIVE]), "backup.tar.gz");
    expect((await POST(new Request(URL, { method: "POST", body: form }))).status).toBe(401);

    const arrayBufferSpy = vi.fn();
    const fakeUnauthorizedBinaryReq = {
      headers: new Headers({
        "content-type": "application/gzip",
        "x-9r-cli-token": "wrong",
      }),
      arrayBuffer: arrayBufferSpy,
    };
    expect((await POST(fakeUnauthorizedBinaryReq)).status).toBe(401);
    expect(arrayBufferSpy).not.toHaveBeenCalled();

    const wrongHeaderPassReq = {
      headers: new Headers({
        "content-type": "multipart/form-data; boundary=x",
        "x-9r-password": "wrong",
      }),
      formData: vi.fn(),
    };
    expect((await POST(wrongHeaderPassReq)).status).toBe(401);
    expect(wrongHeaderPassReq.formData).not.toHaveBeenCalled();

    const oversizedMultipartReq = {
      headers: new Headers({
        "content-type": "multipart/form-data; boundary=x",
        "content-length": String(200 * 1024 * 1024),
      }),
      formData: vi.fn(),
    };
    expect((await POST(oversizedMultipartReq)).status).toBe(413);
    expect(oversizedMultipartReq.formData).not.toHaveBeenCalled();

    expect(mocks.restoreBackupArchive).not.toHaveBeenCalled();
  });

  it("restores from multipart formData with dashboard password in body", async () => {
    const form = new FormData();
    form.set("password", SECRET_PASS);
    form.set("file", new Blob([FAKE_ARCHIVE]), "backup.tar.gz");
    const res = await POST(new Request(URL, { method: "POST", body: form }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ restored: true });
    expect(mocks.restoreBackupArchive).toHaveBeenCalledWith(FAKE_ARCHIVE);
    expect(mocks.applyOutboundProxyEnv).toHaveBeenCalledOnce();
  });

  it("restores from raw binary body with valid CLI token or header password", async () => {
    const res = await POST(
      new Request(URL, {
        method: "POST",
        headers: {
          "content-type": "application/gzip",
          "x-9r-cli-token": "real-cli-token",
        },
        body: FAKE_ARCHIVE,
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ restored: true });
    expect(mocks.restoreBackupArchive).toHaveBeenCalledWith(FAKE_ARCHIVE);

    const resPass = await POST(
      new Request(URL, {
        method: "POST",
        headers: {
          "content-type": "application/gzip",
          "x-9r-password": SECRET_PASS,
        },
        body: FAKE_ARCHIVE,
      }),
    );
    expect(resPass.status).toBe(200);
  });

  it("returns 400 when archive is missing, multipart is malformed, or archive is corrupt", async () => {
    const badMultipart = await POST(
      new Request(URL, {
        method: "POST",
        headers: {
          "content-type": "multipart/form-data; boundary=broken",
          "x-9r-cli-token": "real-cli-token",
        },
        body: "not-multipart",
      }),
    );
    expect(badMultipart.status).toBe(400);

    const missingMultipart = new FormData();
    missingMultipart.set("password", SECRET_PASS);
    expect((await POST(new Request(URL, { method: "POST", body: missingMultipart }))).status).toBe(
      400,
    );

    const emptyBinary = await POST(
      new Request(URL, {
        method: "POST",
        headers: {
          "content-type": "application/gzip",
          "x-9r-cli-token": "real-cli-token",
        },
      }),
    );
    expect(emptyBinary.status).toBe(400);

    mocks.restoreBackupArchive.mockRejectedValue(
      new MockBackupArchiveError("Invalid or corrupt backup archive"),
    );
    const corrupt = await POST(
      new Request(URL, {
        method: "POST",
        headers: {
          "content-type": "application/gzip",
          "x-9r-cli-token": "real-cli-token",
        },
        body: FAKE_ARCHIVE,
      }),
    );
    expect(corrupt.status).toBe(400);
    expect(await corrupt.json()).toEqual({ error: "Invalid or corrupt backup archive" });
  });

  it("never logs or returns the password, key, or archive on restore failure", async () => {
    mocks.restoreBackupArchive.mockRejectedValue(
      new Error(`unexpected ${SECRET_PASS} ${SECRET_KEY} ${FAKE_ARCHIVE.toString()}`),
    );
    const form = new FormData();
    form.set("password", SECRET_PASS);
    form.set("file", new Blob([FAKE_ARCHIVE]), "backup.tar.gz");
    const res = await POST(new Request(URL, { method: "POST", body: form }));
    expect(res.status).toBe(500);
    const bodyText = await res.text();
    const logs = allLoggedText();
    for (const secret of [SECRET_PASS, SECRET_KEY, FAKE_ARCHIVE.toString()]) {
      expect(bodyText).not.toContain(secret);
      expect(logs).not.toContain(secret);
    }
  });
});
