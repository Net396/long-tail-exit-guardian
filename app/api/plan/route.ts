import { NextResponse } from "next/server";
import { parseStrategy, buildExitPlanReport } from "@/src/agent/planner";
import type { AuditReport } from "@/src/core/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Agent planning layer: natural-language strategy -> ordered Exit Plan. */
export async function POST(req: Request) {
  let body: { report?: AuditReport; strategy?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!body.report || !Array.isArray(body.report.holdings) || !body.report.summary) {
    return NextResponse.json({ error: "Missing audit report." }, { status: 400 });
  }
  const plan = buildExitPlanReport(body.report, parseStrategy(body.strategy ?? ""));
  return NextResponse.json({ plan });
}
