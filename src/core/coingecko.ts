/**
 * CoinGeckoClient — dual-mode CoinGecko Onchain API client.
 *
 * Mode selection (the classic pitfall is pairing the wrong domain/header):
 *   Demo key    -> https://api.coingecko.com/api/v3        + x-cg-demo-api-key
 *   Pro/Analyst -> https://pro-api.coingecko.com/api/v3    + x-cg-pro-api-key
 *   No key (dev fallback only) -> https://api.geckoterminal.com/api/v2
 *        (GeckoTerminal is CoinGecko's own DEX product, same dataset/schema;
 *         the shipped product runs on the CoinGecko API with a key.)
 *
 * Batch endpoints first, 30–60s in-memory cache, exponential backoff on 429.
 * Every method returns provenance (endpoint template) for the audit report.
 */
import type { Config } from "./config.js";

export interface CgTokenInfo {
  address: string;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  priceUsd: number | null;
  fdvUsd: number | null;
  totalSupply: number | null;
  /** CoinGecko main-site coin id when listed there (CEX/off-ramp escape
   *  route exists); null = DEX-only long tail. Verified 2026-12-12:
   *  WSOL -> "wrapped-solana", Glow -> null, matching
   *  GET /coins/solana/contract/{addr} 200 vs 404. */
  coingeckoCoinId: string | null;
}

export interface CgPool {
  poolAddress: string;
  name: string | null;
  reserveUsd: number | null;
  fdvUsd: number | null;
  volumeUsd24h: number | null;
  createdAt: string | null;
}

interface CacheEntry { at: number; data: unknown }

const f = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : (v as number);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

export class CoinGeckoClient {
  readonly mode: "pro" | "demo" | "geckoterminal-fallback";
  private base: string;
  private prefix: string;
  private headers: Record<string, string>;
  private cache = new Map<string, CacheEntry>();

  constructor(private cfg: Config) {
    if (cfg.coingeckoApiKey && cfg.coingeckoKeyType === "demo") {
      this.mode = "demo";
      this.base = "https://api.coingecko.com/api/v3";
      this.prefix = "/onchain";
      this.headers = { "x-cg-demo-api-key": cfg.coingeckoApiKey };
    } else if (cfg.coingeckoApiKey) {
      this.mode = "pro";
      this.base = "https://pro-api.coingecko.com/api/v3";
      this.prefix = "/onchain";
      this.headers = { "x-cg-pro-api-key": cfg.coingeckoApiKey };
    } else {
      this.mode = "geckoterminal-fallback";
      this.base = "https://api.geckoterminal.com/api/v2";
      this.prefix = "";
      this.headers = {};
    }
  }

  private async get(path: string): Promise<any> {
    const hit = this.cache.get(path);
    if (hit && Date.now() - hit.at < this.cfg.cacheTtlMs) return hit.data;
    const url = `${this.base}${this.prefix}${path}`;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const resp = await fetch(url, {
          headers: { accept: "application/json", ...this.headers },
          signal: AbortSignal.timeout(30_000),
        });
        if (resp.status === 429) {
          await new Promise((r) => setTimeout(r, 2 ** attempt * 1500));
          continue;
        }
        if (!resp.ok) throw new Error(`CoinGecko GET ${path} -> HTTP ${resp.status}`);
        const data = await resp.json();
        this.cache.set(path, { at: Date.now(), data });
        return data;
      } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 2 ** attempt * 800));
      }
    }
    throw new Error(`CoinGecko GET ${path} failed: ${String(lastErr)}`);
  }

  /** Batch token info incl. USD price. Endpoint: GET /networks/{n}/tokens/multi.
   *  NOTE: the batch endpoint exists on the CoinGecko Onchain API (keyed modes).
   *  The keyless GeckoTerminal fallback does NOT serve it (HTTP 404, verified
   *  2026-12-09), so fallback mode uses throttled per-token GETs instead. */
  async tokensMulti(network: string, addresses: string[]): Promise<{ tokens: Map<string, CgTokenInfo>; source: string }> {
    const tokens = new Map<string, CgTokenInfo>();
    const parse = (a: any) => {
      if (!a?.address) return;
      tokens.set(a.address, {
        address: a.address,
        name: a.name ?? null,
        symbol: a.symbol ?? null,
        decimals: typeof a.decimals === "number" ? a.decimals : null,
        priceUsd: f(a.price_usd),
        fdvUsd: f(a.fdv_usd),
        totalSupply: f(a.total_supply),
        coingeckoCoinId: typeof a.coingecko_coin_id === "string" ? a.coingecko_coin_id : null,
      });
    };
    if (this.mode === "geckoterminal-fallback") {
      const source = `coingecko:GET /onchain/networks/${network}/tokens/{address} (fallback: per-token, batch n/a keyless)`;
      for (const addr of addresses) {
        try {
          const raw = await this.get(`/networks/${network}/tokens/${addr}`);
          parse(raw?.data?.attributes);
        } catch {
          // unknown token on CoinGecko -> stays absent; scoring treats price as unknown (fail-closed)
        }
        await new Promise((r) => setTimeout(r, 1200)); // respect keyless rate limits
      }
      return { tokens, source };
    }
    const source = `coingecko:GET /onchain/networks/${network}/tokens/multi`;
    for (let i = 0; i < addresses.length; i += 20) {
      const chunk = addresses.slice(i, i + 20);
      // Path form verified live on Analyst/Pro 2026-12-12; the
      // ?addresses= query form returns HTTP 404 there.
      const raw = await this.get(
        `/networks/${network}/tokens/multi/${chunk.join(",")}?include=top_pools`,
      );
      for (const item of raw?.data ?? []) parse(item?.attributes);
    }
    return { tokens, source };
  }

  /** Pools for a token, richest first. Endpoint: GET /networks/{n}/tokens/{addr}/pools */
  async tokenPools(network: string, address: string): Promise<{ pools: CgPool[]; source: string }> {
    const source = `coingecko:GET /onchain/networks/${network}/tokens/{address}/pools`;
    const raw = await this.get(`/networks/${network}/tokens/${address}/pools?sort=h24_volume_usd_desc`);
    const pools: CgPool[] = (raw?.data ?? []).map((p: any) => ({
      poolAddress: p?.attributes?.address,
      name: p?.attributes?.name ?? null,
      reserveUsd: f(p?.attributes?.reserve_in_usd),
      fdvUsd: f(p?.attributes?.fdv_usd),
      volumeUsd24h: f(p?.attributes?.volume_usd?.h24),
      createdAt: p?.attributes?.pool_created_at ?? null,
    }));
    pools.sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0));
    return { pools, source };
  }

  /** Daily OHLCV for a pool. Endpoint: GET /networks/{n}/pools/{addr}/ohlcv/day
   *  Verified live on Analyst/Pro 2026-12-12 (200, ohlcv_list rows are
   *  [ts, open, high, low, close, volume_usd], newest first). */
  async poolOhlcvDaily(network: string, poolAddress: string, limit = 30): Promise<{ candles: import("./secondOrder.js").OhlcvCandle[]; source: string }> {
    const source = `coingecko:GET /onchain/networks/${network}/pools/{address}/ohlcv/day`;
    const raw = await this.get(`/networks/${network}/pools/${poolAddress}/ohlcv/day?aggregate=1&limit=${limit}`);
    const rows: unknown[] = raw?.data?.attributes?.ohlcv_list ?? [];
    const candles = rows
      .filter((r): r is number[] => Array.isArray(r) && r.length >= 6)
      .map((r) => ({ ts: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volumeUsd: r[5] }));
    return { candles, source };
  }

  /** Recent trades for a pool. Endpoint: GET /networks/{n}/pools/{addr}/trades
   *  Verified live on Analyst/Pro 2026-12-12 (200, up to 300 trades with
   *  kind buy/sell + volume_in_usd). */
  async poolTrades(network: string, poolAddress: string): Promise<{ trades: import("./secondOrder.js").PoolTrade[]; source: string }> {
    const source = `coingecko:GET /onchain/networks/${network}/pools/{address}/trades`;
    const raw = await this.get(`/networks/${network}/pools/${poolAddress}/trades`);
    const trades = (raw?.data ?? []).map((t: any) => ({
      kind: t?.attributes?.kind ?? "unknown",
      volumeUsd: f(t?.attributes?.volume_in_usd),
      blockTimestamp: t?.attributes?.block_timestamp ?? null,
    }));
    return { trades, source };
  }

  /** Scout tab: trending pools. Endpoint: GET /networks/{n}/trending_pools */
  async trendingPools(network = "solana"): Promise<{ raw: any; source: string }> {
    const source = `coingecko:GET /onchain/networks/${network}/trending_pools`;
    return { raw: await this.get(`/networks/${network}/trending_pools?include=base_token`), source };
  }

  /** Scout tab: newest pools. Endpoint: GET /networks/{n}/new_pools */
  async newPools(network = "solana"): Promise<{ raw: any; source: string }> {
    const source = `coingecko:GET /onchain/networks/${network}/new_pools`;
    return { raw: await this.get(`/networks/${network}/new_pools?include=base_token`), source };
  }
}
