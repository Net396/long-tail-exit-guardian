import { NextResponse } from "next/server";
import { buildRescueTxs } from "@/src/agent/txflow";
import type { RescueAccount } from "@/src/core/txbuild";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Rebuild rescue transactions with a fresh blockhash + simulate each.
 * Unsigned only — signing happens in the user's browser wallet.
 */
export async function POST(req: Request) {
  let body: { wallet?: string; candidates?: RescueAccount[]; cgTimestamp?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  try {
    const result = await buildRescueTxs(
      String(body.wallet ?? ""),
      body.candidates ?? [],
      String(body.cgTimestamp ?? new Date().toISOString()),
    );
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 422 },
    );
  }
}
