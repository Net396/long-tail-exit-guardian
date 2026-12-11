import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Instant demo: the real Day-2 captured audit of demo wallet #1
 * (samples/sample-audit-day2.json). Judges see the full report in seconds
 * without connecting a wallet; live scans use /api/audit.
 */
export async function GET() {
  const path = resolve(process.cwd(), "samples", "sample-audit-day2.json");
  const report = JSON.parse(readFileSync(path, "utf8"));
  return NextResponse.json({
    report,
    captured: true,
    label:
      "Captured live audit (2026-12-10) of demo wallet GFA9…kADF — real on-chain data, " +
      "shown instantly. Run a live scan for fresh numbers.",
  });
}
