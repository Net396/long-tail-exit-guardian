import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Liveness probe for Render health checks + keepalive pings. */
export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "long-tail-exit-guardian",
    attribution: "Powered by CoinGecko API",
    time: new Date().toISOString(),
  });
}
