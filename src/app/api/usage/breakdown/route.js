import { NextResponse } from "next/server";
import { BREAKDOWN_PERIODS, UNATTRIBUTED_KEY, getUsageBreakdown } from "@/lib/db/index.js";
import { NO_KEY_BUCKET, isKeyRef } from "@/lib/db/helpers/usageKeyRef.js";

export const dynamic = "force-dynamic";

const MAX_MODEL_LENGTH = 200;

const isKeyFilter = (key) => key === NO_KEY_BUCKET || key === UNATTRIBUTED_KEY || isKeyRef(key);

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const period = searchParams.get("period") || "7d";
  const model = searchParams.get("model") || null;
  const key = searchParams.get("key") || null;

  if (!BREAKDOWN_PERIODS.has(period)) {
    return NextResponse.json({ error: "Invalid period" }, { status: 400 });
  }
  if (model && model.length > MAX_MODEL_LENGTH) {
    return NextResponse.json({ error: "Invalid model" }, { status: 400 });
  }
  if (key && !isKeyFilter(key)) {
    return NextResponse.json({ error: "Invalid key" }, { status: 400 });
  }

  try {
    return NextResponse.json(await getUsageBreakdown(period, { model, key }), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    console.error("[API] Failed to get usage breakdown:", error);
    return NextResponse.json({ error: "Failed to fetch usage breakdown" }, { status: 500 });
  }
}
