import { NextResponse } from "next/server";
import { hasValidCliToken } from "@/lib/auth/cliToken";
import { verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import {
  BackupArchiveError,
  MAX_COMPRESSED_BYTES,
  createBackupArchive,
  restoreBackupArchive,
} from "@/lib/db/archive";
import { getSettings } from "@/lib/localDb";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";

const PASSWORD_HEADER = "x-9r-password";
const MAX_RESTORE_BODY_BYTES = MAX_COMPRESSED_BYTES + 1024 * 1024;

function exceedsContentLengthLimit(request) {
  const raw = request.headers.get("content-length");
  if (!raw) return false;
  const len = Number(raw);
  return Number.isFinite(len) && len > MAX_RESTORE_BODY_BYTES;
}

async function checkHeaderAuth(request) {
  if (await hasValidCliToken(request)) return "ok";
  const headerPassword = request.headers.get(PASSWORD_HEADER);
  if (headerPassword !== null) {
    return (await verifyDashboardPassword(headerPassword)) ? "ok" : "denied";
  }
  return "none";
}

export async function GET(request) {
  try {
    if ((await checkHeaderAuth(request)) !== "ok") {
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }
    const archive = await createBackupArchive();
    const date = new Date().toISOString().slice(0, 10);
    return new NextResponse(archive, {
      status: 200,
      headers: {
        "content-type": "application/gzip",
        "content-disposition": `attachment; filename="regent-backup-${date}.tar.gz"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    console.error("[Settings][Backup] Failed to create backup archive");
    return NextResponse.json({ error: "Failed to create backup archive" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const headerAuth = await checkHeaderAuth(request);
    if (headerAuth === "denied") {
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }
    if (exceedsContentLengthLimit(request)) {
      return NextResponse.json({ error: "Backup archive exceeds maximum size" }, { status: 413 });
    }

    const contentType = (request.headers.get("content-type") || "").toLowerCase();
    let archive;
    if (contentType.includes("multipart/form-data")) {
      let form;
      try {
        form = await request.formData();
      } catch {
        return NextResponse.json({ error: "Invalid restore request body" }, { status: 400 });
      }
      if (headerAuth !== "ok") {
        const password = typeof form.get("password") === "string" ? form.get("password") : null;
        if (!(await verifyDashboardPassword(password))) {
          return NextResponse.json({ error: "Invalid password" }, { status: 401 });
        }
      }
      const file = form.get("file") ?? form.get("archive");
      archive =
        file && typeof file.arrayBuffer === "function"
          ? Buffer.from(await file.arrayBuffer())
          : null;
    } else {
      if (headerAuth !== "ok") {
        return NextResponse.json({ error: "Invalid password" }, { status: 401 });
      }
      archive = Buffer.from(await request.arrayBuffer());
    }

    if (!archive || archive.length === 0) {
      return NextResponse.json({ error: "Backup archive is required" }, { status: 400 });
    }
    const result = await restoreBackupArchive(archive);

    try {
      const settings = await getSettings();
      applyOutboundProxyEnv(settings);
    } catch {
      console.warn("[Settings][Backup] Failed to re-apply outbound proxy settings");
    }

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof BackupArchiveError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[Settings][Backup] Failed to restore backup archive");
    return NextResponse.json({ error: "Failed to restore backup archive" }, { status: 500 });
  }
}
