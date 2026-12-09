/**
 * Jupiter cross-check layer (read-only in this module).
 *
 * Quote the FULL position into USDC via the public lite API and compare the
 * executable price against the CoinGecko fair price. Swap-transaction
 * building + simulation live in the web layer (Day 2/3); the user's wallet
 * signs in the browser — the server never touches a private key.
 *
 * Endpoint: GET {JUPITER_API_BASE}/quote (default https://lite-api.jup.ag/swap/v1)
 */
import type { Config } from "./config.js";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

export interface JupiterQuote {
  hasRoute: boolean;
  outAmountRaw: string | null; // USDC raw (6 decimals)
  executablePriceUsd: number | null; // USD per 1 token (ui units)
  priceImpactPct: number | null; // fraction, e.g. 0.012 = 1.2%
  routeSteps: number;
  source: string;
}

export class JupiterClient {
  constructor(private cfg: Config) {}

  async quoteFullPosition(
    inputMint: string,
    amountRaw: string,
    inputDecimals: number,
    slippageBps = 100,
  ): Promise<JupiterQuote> {
    const source = `jupiter:GET /swap/v1/quote (${inputMint} -> USDC)`;
    const none: JupiterQuote = {
      hasRoute: false,
      outAmountRaw: null,
      executablePriceUsd: null,
      priceImpactPct: null,
      routeSteps: 0,
      source,
    };
    if (inputMint === USDC_MINT) {
      return { ...none, hasRoute: true, executablePriceUsd: 1, priceImpactPct: 0, source };
    }
    const url =
      `${this.cfg.jupiterBase}/quote?inputMint=${inputMint}&outputMint=${USDC_MINT}` +
      `&amount=${amountRaw}&slippageBps=${slippageBps}`;
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(25_000) });
      if (!resp.ok) return none; // 400/404 from Jupiter == no route for this pair/size
      const q = await resp.json();
      if (!q?.outAmount) return none;
      const inUi = Number(BigInt(amountRaw)) / 10 ** inputDecimals;
      const outUi = Number(BigInt(q.outAmount)) / 1e6;
      return {
        hasRoute: true,
        outAmountRaw: String(q.outAmount),
        executablePriceUsd: inUi > 0 ? outUi / inUi : null,
        priceImpactPct: q.priceImpactPct !== undefined ? Number(q.priceImpactPct) : null,
        routeSteps: Array.isArray(q.routePlan) ? q.routePlan.length : 0,
        source,
      };
    } catch {
      return none;
    }
  }
}
