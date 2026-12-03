import { timingSafeEqual } from "node:crypto";
import { DailyUnconfigured, runDaily } from "@/lib/daily-run";
import { FirestoreAdminUnconfigured } from "@/lib/firestore-admin";
import { type NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The daily-note scheduler's entry point, called by the Vercel schedule in vercel.json every
// quarter hour. Public by necessity (a path target), so it refuses anything that does not
// carry the CRON_SECRET Vercel sends as a bearer token.
function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.get("authorization") ?? "";
  if (!secret || secret.length < 16) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const stats = await runDaily(new Date(), 240_000);
    return NextResponse.json(stats);
  } catch (err) {
    if (
      err instanceof FirestoreAdminUnconfigured ||
      err instanceof DailyUnconfigured
    ) {
      return NextResponse.json(
        { error: "daily-unconfigured" },
        { status: 503 },
      );
    }
    console.error("daily note run failed:", err);
    return NextResponse.json({ error: "run-failed" }, { status: 500 });
  }
}
