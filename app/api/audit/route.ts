import { NextResponse } from "next/server";
import { auditWallet, type AuditStage } from "@/src/core/audit";
import {
  cachedReport,
  checkLiveAuditRate,
  clientIp,
  storeReport,
} from "@/src/server/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Live audit of any Solana wallet. Read-only.
 * Guards: 10-minute wallet cache (replays free) + per-IP live-scan rate
 * limit, so a public demo cannot burn the CoinGecko Analyst quota.
 * With { stream: true } the response is NDJSON progress events
 * (holdings -> ladder -> telemetry -> simulation) then one result event.
 */
export async function POST(req: Request) {
  let body: { wallet?: string; limit?: number; stream?: boolean };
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

  const cached = cachedReport(wallet, limit);
  if (cached) {
    if (body.stream) {
      return ndjson([
        { type: "progress", stage: "holdings", detail: "Served from 10-minute wallet cache." },
        { type: "result", report: cached, captured: false, cached: true },
      ]);
    }
    return NextResponse.json({ report: cached, captured: false, cached: true });
  }

  const waitSec = checkLiveAuditRate(clientIp(req));
  if (waitSec !== null) {
    return NextResponse.json(
      {
        error:
          `Live-scan rate limit reached (protects the CoinGecko API quota). ` +
          `Try again in ~${waitSec}s, or use a preset demo wallet — those are instant.`,
      },
      { status: 429, headers: { "retry-after": String(waitSec) } },
    );
  }

  if (!body.stream) {
    try {
      const report = await auditWallet(wallet, { maxDetailed: limit });
      storeReport(wallet, limit, report);
      return NextResponse.json({ report, captured: false, cached: false });
    } catch (e) {
      return NextResponse.json(
        { error: e instanceof Error ? e.message : String(e) },
        { status: 502 },
      );
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) =>
        controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
      try {
        const report = await auditWallet(wallet, {
          maxDetailed: limit,
          onProgress: (stage: AuditStage, detail: string) =>
            send({ type: "progress", stage, detail }),
        });
        storeReport(wallet, limit, report);
        send({ type: "result", report, captured: false, cached: false });
      } catch (e) {
        send({ type: "error", error: e instanceof Error ? e.message : String(e) });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" },
  });
}

function ndjson(events: unknown[]): Response {
  return new Response(events.map((e) => JSON.stringify(e)).join("\n") + "\n", {
    headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" },
  });
}
