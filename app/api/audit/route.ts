import { NextResponse } from "next/server";
import { auditWallet } from "@/src/core/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Live audit of any Solana wallet. Read-only; can take minutes keyless. */
export async function POST(req: Request) {
  let body: { wallet?: string; limit?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const wallet = (body.wallet ?? "").trim();
  if (!BASE58.test(wallet)) {
    return NextResponse.json({ error: "Not a valid Solana wallet address." }, { status: 400 });
  }
  const limit =
    typeof body.limit === "number" ? Math.max(1, Math.min(12, Math.floor(body.limit))) : 8;
  try {
    const report = await auditWallet(wallet, { maxDetailed: limit });
    return NextResponse.json({ report, captured: false });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 502 },
    );
  }
}
