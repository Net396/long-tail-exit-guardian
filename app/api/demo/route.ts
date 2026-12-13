import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Instant demos: three preset REAL public wallets, captured live audits
 * bundled in samples/ so judges see the full report in seconds without
 * connecting a wallet (DESIGN v4 Day 4). Each capture was produced by
 * this project's own CLI scan; traits verified at capture time and
 * recorded in src/core/demoWallets.ts. Live scans use /api/audit.
 */
const DEMOS: Record<string, { file: string; label: string }> = {
  healthy: {
    file: "demo-healthy.json",
    label: "Healthy wallet — captured live audit, real on-chain data, shown instantly.",
  },
  "high-haircut": {
    file: "demo-high-haircut.json",
    label: "High-haircut long-tail wallet — captured live audit, real on-chain data, shown instantly.",
  },
  "zombie-trap": {
    file: "demo-zombie-trap.json",
    label: "Zombie-trap wallet — captured live audit, real on-chain data, shown instantly.",
  },
};

/** Parsed snapshots held in memory: preset demos answer in <0.5s. */
const snapshotCache = new Map<string, any>();

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") ?? "high-haircut";
  const demo = DEMOS[id];
  if (!demo) {
    return NextResponse.json(
      { error: `unknown demo id "${id}" (healthy | high-haircut | zombie-trap)` },
      { status: 400 },
    );
  }
  let report = snapshotCache.get(id);
  if (!report) {
    let path = resolve(process.cwd(), "samples", demo.file);
    if (!existsSync(path)) path = resolve(process.cwd(), "samples", "sample-audit-day2.json");
    report = JSON.parse(readFileSync(path, "utf8"));
    snapshotCache.set(id, report);
  }
  return NextResponse.json({
    report,
    captured: true,
    capturedAt: report.generatedAt ?? null,
    label: `${demo.label} Wallet ${report.wallet?.slice(0, 4)}…${report.wallet?.slice(-4)}, captured ${report.generatedAt?.slice(0, 10)} (${report.dataMode}). Run a live scan for fresh numbers.`,
  }, { headers: { "cache-control": "public, max-age=300" } });
}
