const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { DISPLAY_NAME } = require("../utils/brand");
const { CLI_TOKEN_HEADER, ensureCliToken, resolveDataDir } = require("../utils/cliToken");

const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_PORT = 20128;
const IDLE_TIMEOUT_MS = 60_000;
const BACKUP_API_PATH = "/api/settings/backup";
const FALLBACK_FILENAME = "regent-backup.tar.gz";

const BACKUP_HELP = `
Usage: regent backup [file] [options]

Download a full backup archive (.tar.gz) from the running local ${DISPLAY_NAME} instance.
Includes the database and credentials key.

Options:
  -p, --port <port>   Local gateway port (default: ${DEFAULT_PORT})
  -h, --help          Show this help
`;

const RESTORE_HELP = `
Usage: regent restore <file> [options]

Restore a full backup archive (.tar.gz) into the running local ${DISPLAY_NAME} instance.
Replaces the database and credentials key.

Options:
  -p, --port <port>   Local gateway port (default: ${DEFAULT_PORT})
  -h, --help          Show this help
`;

function parsePort(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return parsed;
}

function parseArgs(argv) {
  const opts = {
    port: parsePort(process.env.PORT, DEFAULT_PORT),
    file: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      return value;
    };
    if (arg === "-p" || arg === "--port") {
      opts.port = parsePort(next());
    } else if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!opts.file) {
      opts.file = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return opts;
}

function sanitizeMessage(text, token) {
  let out = String(text ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9._-]{8,}\b/g, "[redacted]");
  if (token) out = out.split(token).join("[redacted]");
  return out;
}

function extractErrorMessage(res, token) {
  if (res.status === 401) {
    return `Authentication failed (HTTP 401). Make sure DATA_DIR matches the running ${DISPLAY_NAME} instance.`;
  }
  try {
    const parsed = JSON.parse(res.body.toString("utf8"));
    if (typeof parsed?.error === "string" && parsed.error.trim()) {
      return sanitizeMessage(parsed.error.trim(), token);
    }
  } catch {}
  return `HTTP ${res.status}`;
}

function filenameFromHeader(contentDisposition) {
  const match = /filename="([^"]+)"/i.exec(String(contentDisposition || ""));
  return match?.[1] ? path.basename(match[1]) : FALLBACK_FILENAME;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function writeOwnerOnlyAtomic(targetPath, data) {
  const resolved = path.resolve(targetPath);
  const tmpPath = `${resolved}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmpPath, data, { mode: 0o600 });
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }
}

function requestBackupApi({ port, token, method, body }) {
  return new Promise((resolve, reject) => {
    const origin = `http://${LOOPBACK_HOST}:${port}`;
    const headers = { [CLI_TOKEN_HEADER]: token };
    if (body) {
      headers["Content-Type"] = "application/gzip";
      headers["Content-Length"] = body.length;
    }

    const req = http.request(
      {
        hostname: LOOPBACK_HOST,
        port,
        path: BACKUP_API_PATH,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );

    req.setTimeout(IDLE_TIMEOUT_MS, () => {
      const msg =
        method === "POST"
          ? "Request timed out waiting for the server. The restore outcome is unknown; check the dashboard before retrying."
          : "Request timed out due to inactivity.";
      req.destroy(new Error(msg));
    });
    req.on("error", (err) => {
      if (err?.code === "ECONNREFUSED") {
        reject(
          new Error(
            `Could not connect to ${DISPLAY_NAME} at ${origin}. Make sure the server is running.`,
          ),
        );
        return;
      }
      reject(new Error(`Request failed: ${err?.message || String(err)}`));
    });

    if (body) req.write(body);
    req.end();
  });
}

function readArchiveFile(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new Error(`Backup file not found: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length === 0) {
    throw new Error(`Backup file is empty: ${filePath}`);
  }
  return buf;
}

async function run(command, argv = []) {
  const isRestore = command === "restore";
  const helpText = isRestore ? RESTORE_HELP : BACKUP_HELP;

  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`❌ ${err.message}`);
    console.log(helpText);
    return 1;
  }

  if (opts.help) {
    console.log(helpText);
    return 0;
  }

  if (isRestore && !opts.file) {
    console.error("❌ Backup file path is required");
    console.log(helpText);
    return 1;
  }

  let token = "";
  try {
    const dataDir = resolveDataDir();
    if (!fs.existsSync(dataDir)) {
      throw new Error(
        `Could not read local CLI credentials. Make sure ${DISPLAY_NAME} is running with the same DATA_DIR.`,
      );
    }
    token = ensureCliToken(dataDir);

    if (isRestore) {
      const archive = readArchiveFile(opts.file);
      const res = await requestBackupApi({ port: opts.port, token, method: "POST", body: archive });
      if (res.status !== 200) {
        console.error(`❌ Restore failed: ${extractErrorMessage(res, token)}`);
        return 1;
      }
      console.log(`✅ Backup restored from ${opts.file}`);
      return 0;
    }

    const res = await requestBackupApi({ port: opts.port, token, method: "GET" });
    if (res.status !== 200) {
      console.error(`❌ Backup failed: ${extractErrorMessage(res, token)}`);
      return 1;
    }
    const outputPath = opts.file || filenameFromHeader(res.headers["content-disposition"]);
    writeOwnerOnlyAtomic(outputPath, res.body);
    console.log(`✅ Backup saved to ${outputPath} (${formatBytes(res.body.length)})`);
    return 0;
  } catch (err) {
    console.error(`❌ ${sanitizeMessage(err?.message || String(err), token)}`);
    return 1;
  }
}

module.exports = { run, parseArgs };
