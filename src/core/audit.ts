/**
 * Audit orchestration: wallet -> holdings -> evidence -> verdicts.
 * All numbers come from deterministic code; every section of the report
 * carries provenance (source endpoint / RPC method + fetch timestamp).
 */
import { loadConfig, ATTRIBUTION } from "./config.js";
import { CoinGeckoClient } from "./coingecko.js";
import { SolanaReader, type Holding } from "./solana.js";
import { JupiterClient, USDC_MINT } from "./jupiter.js";
import { scoreHolding, type HoldingEvidence, type ScoreResult, type Verdict } from "./score.js";

export interface Provenance {
  source: string;
  fetchedAt: string;
}

export interface AuditedHolding {
  mint: string;
  symbol: string | null;
  name: string | null;
  program: "spl-token" | "token-2022";
  ata: string;
  amountRaw: string;
  decimals: number;
  uiAmount: number | null;
  positionUsd: number | null;
  deepAudited: boolean;
  evidence: {
    cgPriceUsd: number | null;
    mainPool: { address: string; reserveUsd: number | null } | null;
    mintAuthority: string | null;
    freezeAuthority: string | null;
    extensions: unknown;
    top1Share: number | null;
    top10Share: number | null;
    concentrationCaveat: string;
    jupiter: { hasRoute: boolean; executablePriceUsd: number | null; priceImpactPct: number | null } | null;
  };
  result: ScoreResult | null;
  provenance: Record<string, Provenance>;
}

export interface AuditReport {
  product: string;
  attribution: string;
  wallet: string;
  generatedAt: string;
  dataMode: string;
  summary: {
    tokenAccounts: number;
    nonEmptyHoldings: number;
    deepAudited: number;
    emptyAccounts: number;
    rentReclaimableLamports: number;
    rentReclaimableSol: number;
    totalPositionUsd: number | null;
    verdictCounts: Record<Verdict, number>;
  };
  holdings: AuditedHolding[];
  emptyAccounts: Array<{ ata: string; mint: string; program: string }>;
  notes: string[];
}

const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function auditWallet(
  wallet: string,
  opts: { maxDetailed?: number } = {},
): Promise<AuditReport> {
  const cfg = loadConfig();
  const cg = new CoinGeckoClient(cfg);
  const sol = new SolanaReader(cfg);
  const jup = new JupiterClient(cfg);
  const maxDetailed = opts.maxDetailed ?? 12;

  const { holdings, sources } = await sol.getHoldings(wallet);
  const empty = holdings.filter((h) => h.amountRaw === "0");
  const nonEmpty = holdings.filter((h) => h.amountRaw !== "0");

  // Batch prices first so the deep audit can prioritise by position size.
  const mints = [...new Set(nonEmpty.map((h) => h.mint))];
  const { tokens, source: priceSource } = mints.length
    ? await cg.tokensMulti("solana", mints)
    : { tokens: new Map(), source: "coingecko:(skipped — no holdings)" };

  const priceOf = (h: Holding): number | null => {
    const t = tokens.get(h.mint);
    if (!t || t.priceUsd === null || h.uiAmount === null) return null;
    return h.uiAmount * t.priceUsd;
  };
  const sorted = [...nonEmpty].sort((a, b) => (priceOf(b) ?? 0) - (priceOf(a) ?? 0));
  const detailed = sorted.slice(0, maxDetailed);

  const rentLamports = empty.length ? await sol.getRentLamportsPerTokenAccount() : 0;

  const audited: AuditedHolding[] = [];
  for (const h of sorted) {
    const t = tokens.get(h.mint);
    const base: AuditedHolding = {
      mint: h.mint,
      symbol: t?.symbol ?? null,
      name: t?.name ?? null,
      program: h.program,
      ata: h.ata,
      amountRaw: h.amountRaw,
      decimals: h.decimals,
      uiAmount: h.uiAmount,
      positionUsd: priceOf(h),
      deepAudited: false,
      evidence: {
        cgPriceUsd: t?.priceUsd ?? null,
        mainPool: null,
        mintAuthority: null,
        freezeAuthority: null,
        extensions: null,
        top1Share: null,
        top10Share: null,
        concentrationCaveat:
          "Largest accounts include liquidity-pool / bonding-curve accounts; shares are upper bounds.",
        jupiter: null,
      },
      result: null,
      provenance: { price: { source: priceSource, fetchedAt: now() } },
    };
    if (!detailed.includes(h)) {
      audited.push(base);
      continue;
    }

    // ---- deep audit -------------------------------------------------------
    base.deepAudited = true;
    const mintEv = await sol.getMintEvidence(h.mint, h.program);
    base.provenance.mint = {
      source: "solana-rpc:getAccountInfo(jsonParsed) via @solana/spl-token getMint",
      fetchedAt: now(),
    };
    base.evidence.mintAuthority = mintEv.mintAuthority;
    base.evidence.freezeAuthority = mintEv.freezeAuthority;
    base.evidence.extensions = mintEv.extensions;

    const conc = await sol.getConcentration(h.mint, mintEv.supplyRaw, mintEv.decimals);
    base.evidence.top1Share = conc.top1Share;
    base.evidence.top10Share = conc.top10Share;
    base.provenance.concentration = { source: "solana-rpc:getTokenLargestAccounts", fetchedAt: now() };

    let mainPool: { address: string; reserveUsd: number | null } | null = null;
    try {
      const { pools, source } = await cg.tokenPools("solana", h.mint);
      if (pools.length) mainPool = { address: pools[0].poolAddress, reserveUsd: pools[0].reserveUsd };
      base.provenance.pool = { source, fetchedAt: now() };
    } catch {
      base.provenance.pool = { source: "coingecko:tokenPools (failed — treated as unknown)", fetchedAt: now() };
    }
    base.evidence.mainPool = mainPool;

    let quote: { hasRoute: boolean; executablePriceUsd: number | null; priceImpactPct: number | null } | null = null;
    if (h.mint !== USDC_MINT) {
      const q = await jup.quoteFullPosition(h.mint, h.amountRaw, h.decimals);
      quote = {
        hasRoute: q.hasRoute,
        executablePriceUsd: q.executablePriceUsd,
        priceImpactPct: q.priceImpactPct,
      };
      base.provenance.jupiter = { source: q.source, fetchedAt: now() };
    } else {
      quote = { hasRoute: true, executablePriceUsd: 1, priceImpactPct: 0 };
    }
    base.evidence.jupiter = quote;

    const ev: HoldingEvidence = {
      mint: h.mint,
      uiAmount: h.uiAmount,
      positionUsd: base.positionUsd,
      cgPriceUsd: t?.priceUsd ?? null,
      mainPoolReserveUsd: mainPool?.reserveUsd ?? null,
      jupiterHasRoute: quote?.hasRoute ?? false,
      jupiterExecutablePriceUsd: quote?.executablePriceUsd ?? null,
      jupiterPriceImpactPct: quote?.priceImpactPct ?? null,
      mintFound: mintEv.found,
      mintAuthority: mintEv.mintAuthority,
      freezeAuthority: mintEv.freezeAuthority,
      accountFrozen: h.accountState === "frozen",
      isToken2022: h.program === "token-2022" || mintEv.program === "token-2022",
      extensions: mintEv.extensions,
      top1Share: conc.top1Share,
      top10Share: conc.top10Share,
    };
    base.result = scoreHolding(ev);
    audited.push(base);
    await sleep(200); // be gentle with the public RPC
  }

  const verdictCounts: Record<Verdict, number> = { ALLOW: 0, WARN: 0, BLOCK: 0, UNEXITABLE: 0 };
  for (const a of audited) if (a.result) verdictCounts[a.result.verdict]++;

  return {
    product: "Long-Tail Exit & Wallet Guardian",
    attribution: ATTRIBUTION,
    wallet,
    generatedAt: now(),
    dataMode: cg.mode,
    summary: {
      tokenAccounts: holdings.length,
      nonEmptyHoldings: nonEmpty.length,
      deepAudited: detailed.length,
      emptyAccounts: empty.length,
      rentReclaimableLamports: rentLamports * empty.length,
      rentReclaimableSol: (rentLamports * empty.length) / 1e9,
      totalPositionUsd: audited.reduce((s, a) => s + (a.positionUsd ?? 0), 0),
      verdictCounts,
    },
    holdings: audited,
    emptyAccounts: empty.map((h) => ({ ata: h.ata, mint: h.mint, program: h.program })),
    notes: [
      `Holdings read from both token programs (${sources.join("; ")}).`,
      `Deep audit limited to the ${maxDetailed} largest priced positions; the rest are price-only rows.`,
      "Concentration shares are upper bounds (pool accounts included).",
    ],
  };
}
