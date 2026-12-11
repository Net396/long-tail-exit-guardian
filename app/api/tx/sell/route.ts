import { NextResponse } from "next/server";
import { buildSellTx } from "@/src/agent/txflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Assemble + simulate an UNSIGNED sell transaction. The response is signed
 * only by the user's browser wallet; the server never sees a private key.
 * BLOCK / UNEXITABLE verdicts are refused inside buildSellTx.
 */
export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  try {
    const result = await buildSellTx({
      wallet: String(body.wallet ?? ""),
      mint: String(body.mint ?? ""),
      ata: String(body.ata ?? ""),
      amountRaw: String(body.amountRaw ?? ""),
      decimals: Number(body.decimals),
      verdict: String(body.verdict ?? ""),
      score: typeof body.score === "number" ? body.score : null,
      haircutBps: typeof body.haircutBps === "number" ? body.haircutBps : null,
      cgTimestamp: String(body.cgTimestamp ?? new Date().toISOString()),
      slippageBps: typeof body.slippageBps === "number" ? body.slippageBps : undefined,
    });
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 422 },
    );
  }
}
