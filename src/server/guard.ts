/**
 * Public-demo guards (Day 6): protect the CoinGecko Analyst key quota and
 * the public RPC when the panel is deployed for judges.
 *  - Per-IP rate limit on LIVE audits (cache hits are free): 6 / 10 min.
 *  - Wallet-level result cache: same wallet+limit replays for 10 minutes.
 * In-memory only — one small Render instance, no Redis (by design).
 */
import type { AuditReport } from "../core/audit.js";

export const LIVE_AUDIT_LIMIT = 6;
export const RATE_WINDOW_MS = 10 * 60_000;
export const WALLET_CACHE_TTL_MS = 10 * 60_000;

const hits = new Map<string, number[]>();
const walletCache = new Map<string, { at: number; report: AuditReport }>();

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}

/** Returns seconds to wait when limited, or null when allowed (and records). */
export function checkLiveAuditRate(ip: string, now = Date.now()): number | null {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= LIVE_AUDIT_LIMIT) {
    hits.set(ip, recent);
    return Math.ceil((RATE_WINDOW_MS - (now - recent[0])) / 1000);
  }
  recent.push(now);
  hits.set(ip, recent);
  return null;
}

export function cachedReport(wallet: string, limit: number, now = Date.now()): AuditReport | null {
  const hit = walletCache.get(`${wallet}:${limit}`);
  if (!hit) return null;
  if (now - hit.at > WALLET_CACHE_TTL_MS) {
    walletCache.delete(`${wallet}:${limit}`);
    return null;
  }
  return hit.report;
}

export function storeReport(wallet: string, limit: number, report: AuditReport): void {
  walletCache.set(`${wallet}:${limit}`, { at: Date.now(), report });
}
