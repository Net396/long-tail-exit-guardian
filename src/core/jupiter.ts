/**
 * Jupiter layer.
 *
 * Quotes: price any raw amount of a mint into USDC via the public lite API
 * (full position, or one rung of the 25/50/100% ladder) and compare the
 * executable price against the CoinGecko fair price.
 *
 * Swap building (Day 2): POST /swap turns a quote into an UNSIGNED
 * VersionedTransaction (base64) so the sell side can be run through
 * simulateTransaction before anyone signs. The transaction is built with
 * the wallet owner as the (placeholder) signer — simulation needs no
 * signature, and the real signature only ever happens in the user's
 * browser wallet (Day 3). The server never touches a private key.
 *
 * Endpoint: {JUPITER_API_BASE} default https://lite-api.jup.ag/swap/v1
 */
import type { Config } from "./config.js";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

export interface JupiterQuote {
  hasRoute: boolean;
  outAmountRaw: string | null; // USDC raw (6 decimals)
  outUsd: number | null; // USDC out in USD terms
  executablePriceUsd: number | null; // USD per 1 token (ui units)
  priceImpactPct: number | null; // fraction, e.g. 0.012 = 1.2%
  routeSteps: number;
  raw: any | null; // raw quote response, needed to build a swap transaction
  source: string;
}

export class JupiterClient {
  constructor(private cfg: Config) {}

  /** Quote an arbitrary raw amount of inputMint into USDC. */
  async quoteAmount(
    inputMint: string,
    amountRaw: string,
    inputDecimals: number,
    slippageBps = 100,
  ): Promise<JupiterQuote> {
    const source = `jupiter:GET /swap/v1/quote (${inputMint} -> USDC)`;
    const none: JupiterQuote = {
      hasRoute: false,
      outAmountRaw: null,
      outUsd: null,
      executablePriceUsd: null,
      priceImpactPct: null,
      routeSteps: 0,
      raw: null,
      source,
    };
    if (inputMint === USDC_MINT) {
      const ui = Number(BigInt(amountRaw)) / 10 ** inputDecimals;
      return {
        ...none,
        hasRoute: true,
        outAmountRaw: amountRaw,
        outUsd: ui,
        executablePriceUsd: 1,
        priceImpactPct: 0,
        source,
      };
    }
    if (BigInt(amountRaw) === 0n) return none;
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
        outUsd: outUi,
        executablePriceUsd: inUi > 0 ? outUi / inUi : null,
        priceImpactPct: q.priceImpactPct !== undefined ? Number(q.priceImpactPct) : null,
        routeSteps: Array.isArray(q.routePlan) ? q.routePlan.length : 0,
        raw: q,
        source,
      };
    } catch {
      return none;
    }
  }

  /** Quote the FULL position (Day-1 behaviour, kept as a thin wrapper). */
  async quoteFullPosition(
    inputMint: string,
    amountRaw: string,
    inputDecimals: number,
    slippageBps = 100,
  ): Promise<JupiterQuote> {
    return this.quoteAmount(inputMint, amountRaw, inputDecimals, slippageBps);
  }

  /**
   * Build an UNSIGNED swap transaction (base64 VersionedTransaction) for a
   * previously fetched quote. `userPublicKey` is the position owner; the tx
   * is only ever simulated server-side or signed later in the user's wallet.
   */
  async buildSwapTransaction(
    rawQuote: any,
    userPublicKey: string,
  ): Promise<{ txBase64: string; lastValidBlockHeight: number | null; source: string }> {
    const source = "jupiter:POST /swap/v1/swap";
    const resp = await fetch(`${this.cfg.jupiterBase}/swap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: rawQuote,
        userPublicKey,
        wrapAndUnwrapSol: false,
        // NOTE: dynamicComputeUnitLimit:true makes the lite API stall
        // (>90s, verified 2026-12-10) — the plain body answers in ~0.3s.
      }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!resp.ok) throw new Error(`Jupiter swap build -> HTTP ${resp.status}`);
    const data = await resp.json();
    if (!data?.swapTransaction) throw new Error("Jupiter swap build returned no transaction");
    return {
      txBase64: String(data.swapTransaction),
      lastValidBlockHeight:
        typeof data.lastValidBlockHeight === "number" ? data.lastValidBlockHeight : null,
      source,
    };
  }

  /**
   * Fetch the swap as raw instructions (POST /swap-instructions) instead of
   * a pre-built transaction, so we can compose the sell transaction
   * ourselves — DESIGN v4 requires every sell transaction to carry our SPL
   * Memo audit-evidence instruction, which the pre-built /swap response
   * leaves no room for.
   */
  async buildSwapInstructions(
    rawQuote: any,
    userPublicKey: string,
  ): Promise<{ instructions: any; source: string }> {
    const source = "jupiter:POST /swap/v1/swap-instructions";
    const resp = await fetch(`${this.cfg.jupiterBase}/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: rawQuote,
        userPublicKey,
        wrapAndUnwrapSol: false,
      }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!resp.ok) throw new Error(`Jupiter swap-instructions -> HTTP ${resp.status}`);
    const data = await resp.json();
    if (data?.error || !data?.swapInstruction) {
      throw new Error(`Jupiter swap-instructions returned no swap instruction (${data?.error ?? "empty"})`);
    }
    return { instructions: data, source };
  }
}
