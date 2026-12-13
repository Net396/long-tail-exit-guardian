/**
 * Audit orchestration: wallet -> holdings -> evidence -> verdicts -> exit
 * plans -> rescue transactions.
 * All numbers come from deterministic code; every section of the report
 * carries provenance (source endpoint / RPC method + fetch timestamp).
 *
 * Day 2 additions: 25/50/100% Jupiter quote ladder per deep-audited holding
 * (exit plan + tranche strategy), sell-side simulateTransaction on the best
 * exit candidates, non-zero zombie classification, and unsigned
 * BurnChecked+CloseAccount rescue transactions with SPL Memo evidence —
 * assembled and simulated only, never signed or sent.
 */
import { loadConfig, ATTRIBUTION } from "./config.js";
import { CoinGeckoClient } from "./coingecko.js";
import { SolanaReader, type Holding } from "./solana.js";
import { JupiterClient, USDC_MINT, WSOL_MINT } from "./jupiter.js";
import { scoreHolding, type HoldingEvidence, type ScoreResult, type Verdict } from "./score.js";
import {
  buildExitPlan,
  classifyZombie,
  computeAuditHash,
  buildAuditMemo,
  haircutBps,
  realizableUsdOf,
  type ExitPlan,
  type ZombieResult,
} from "./exit.js";
import {
  analyzeSecondOrder,
  selectTrappedTopN,
  trappedUsd,
  type SecondOrder,
} from "./secondOrder.js";
import {
  buildRescueTransactions,
  composeSellTransaction,
  simulateTxBase64,
  type RescueAccount,
  type SimulationOutcome,
} from "./txbuild.js";

export interface Provenance {
  source: string;
  fetchedAt: string;
}

export interface SellSimulation {
  status: "simulated-ok" | "simulated-failed" | "build-failed";
  err: string | null;
  trapSignals: string[];
  logTail: string[];
  /** SPL Memo evidence payload embedded in the composed sell transaction. */
  memo: string | null;
  source: string;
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
    mainPool: { address: string; reserveUsd: number | null; volumeUsd24h: number | null } | null;
    mintAuthority: string | null;
    freezeAuthority: string | null;
    extensions: unknown;
    top1Share: number | null;
    top10Share: number | null;
    concentrationCaveat: string;
    jupiter: { hasRoute: boolean; executablePriceUsd: number | null; priceImpactPct: number | null } | null;
  };
  result: ScoreResult | null;
  /** Day 2: quote ladder + tranche plan (deep-audited holdings only). */
  exitPlan: ExitPlan | null;
  /** Day 2: what a full exit would actually realise in USD. */
  realizableUsd: number | null;
  /** Day 2: (paper - realizable) / paper, in bps. */
  haircutBps: number | null;
  /** Day 2: zombie (burn-and-close rescue) classification. */
  zombie: ZombieResult | null;
  /** Day 2: sell-side simulation outcome for top exit candidates. */
  sellSimulation: SellSimulation | null;
  /** Day 4: CoinGecko main-site listing (CEX escape route). listed=null
   *  means unknown (token absent from CoinGecko response). */
  listing: { listed: boolean | null; coinId: string | null };
  /** Day 4: paper value a full exit cannot realise. */
  trappedUsd: number;
  /** Day 4: OHLCV/trades second-order data — Top-3 trapped holdings only. */
  secondOrder: SecondOrder | null;
  provenance: Record<string, Provenance>;
}

export interface RescuePlanReport {
  rentThresholdUsd: number | null;
  candidates: Array<{
    ata: string;
    mint: string;
    program: string;
    kind: "zombie" | "empty";
    burnAmountRaw: string;
    reason: string;
  }>;
  transactions: Array<{
    index: number;
    accounts: string[];
    memo: string;
    txBase64: string;
    byteLength: number;
    simulation: SimulationOutcome;
  }>;
  totalRentLamports: number;
  totalRentSol: number;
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
    /** Day 2: paper NAV vs what an exit would actually realise. */
    paperNavUsd: number | null;
    realizableExitValueUsd: number | null;
    liquidityHaircutBps: number | null;
    zombieAccounts: number;
    rescueTransactions: number;
    verdictCounts: Record<Verdict, number>;
    /** Day 4: total paper value a full exit cannot realise. */
    trappedUsd: number;
    /** Day 4: holdings listed on CoinGecko main site (CEX escape route). */
    listedOnCoinGecko: number;
    /** Day 4: holdings carrying OHLCV/trades second-order data (Top-3 trapped). */
    secondOrderHoldings: number;
  };
  holdings: AuditedHolding[];
  emptyAccounts: Array<{ ata: string; mint: string; program: string }>;
  /** Day 2: unsigned rescue transactions (burn zombies + close empties). */
  rescuePlan: RescuePlanReport | null;
  notes: string[];
}

const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_SELL_SIMULATIONS = 3;
const MAX_RESCUE_ACCOUNTS = 24;

/** Live-scan progress stages, in UI order. Emitted as each phase starts. */
export type AuditStage = "holdings" | "ladder" | "telemetry" | "simulation";

export async function auditWallet(
  wallet: string,
  opts: {
    maxDetailed?: number;
    onProgress?: (stage: AuditStage, detail: string) => void;
  } = {},
): Promise<AuditReport> {
  const progress = opts.onProgress ?? (() => {});
  const cfg = loadConfig();
  const cg = new CoinGeckoClient(cfg);
  const sol = new SolanaReader(cfg);
  const jup = new JupiterClient(cfg);
  const maxDetailed = opts.maxDetailed ?? 12;

  progress("holdings", "Reading SPL + Token-2022 accounts via Solana RPC…");
  const { holdings, sources } = await sol.getHoldings(wallet);
  const empty = holdings.filter((h) => h.amountRaw === "0");
  const nonEmpty = holdings.filter((h) => h.amountRaw !== "0");

  // Batch prices first so the deep audit can prioritise by position size.
  // WSOL is always included: its price converts the per-account rent into
  // the USD threshold used by zombie classification.
  const mints = [...new Set([...nonEmpty.map((h) => h.mint), WSOL_MINT])];
  const { tokens, source: priceSource } = await cg.tokensMulti("solana", mints);
  const priceFetchedAt = now();
  const solPriceUsd = tokens.get(WSOL_MINT)?.priceUsd ?? null;

  const priceOf = (h: Holding): number | null => {
    const t = tokens.get(h.mint);
    if (!t || t.priceUsd === null || h.uiAmount === null) return null;
    return h.uiAmount * t.priceUsd;
  };
  const sorted = [...nonEmpty].sort((a, b) => (priceOf(b) ?? 0) - (priceOf(a) ?? 0));
  const detailed = sorted.slice(0, maxDetailed);

  const rentLamports = await sol.getRentLamportsPerTokenAccount();
  const rentThresholdUsd = solPriceUsd !== null ? (rentLamports / 1e9) * solPriceUsd : null;

  progress(
    "ladder",
    `${nonEmpty.length} holdings priced by CoinGecko; deep-auditing top ${detailed.length} ` +
      `(mint traps, concentration, pool depth, Jupiter 25/50/100% ladder)…`,
  );
  const audited: AuditedHolding[] = [];
  const rawQuotes = new Map<string, any>(); // ata -> raw Jupiter quote (for swap building)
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
      exitPlan: null,
      realizableUsd: null,
      haircutBps: null,
      zombie: null,
      sellSimulation: null,
      listing: {
        listed: t ? t.coingeckoCoinId !== null : null,
        coinId: t?.coingeckoCoinId ?? null,
      },
      trappedUsd: 0,
      secondOrder: null,
      provenance: { price: { source: priceSource, fetchedAt: priceFetchedAt } },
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

    let mainPool: { address: string; reserveUsd: number | null; volumeUsd24h: number | null } | null = null;
    try {
      const { pools, source } = await cg.tokenPools("solana", h.mint);
      if (pools.length) mainPool = { address: pools[0].poolAddress, reserveUsd: pools[0].reserveUsd, volumeUsd24h: pools[0].volumeUsd24h };
      base.provenance.pool = { source, fetchedAt: now() };
    } catch {
      base.provenance.pool = { source: "coingecko:tokenPools (failed — treated as unknown)", fetchedAt: now() };
    }
    base.evidence.mainPool = mainPool;

    // ---- Jupiter ladder: 25% / 50% / 100% of the position ------------------
    let quote: { hasRoute: boolean; executablePriceUsd: number | null; priceImpactPct: number | null } | null = null;
    if (h.mint !== USDC_MINT) {
      const amount = BigInt(h.amountRaw);
      const rungAmounts: Array<{ fraction: number; raw: string }> = [
        { fraction: 0.25, raw: ((amount * 25n) / 100n).toString() },
        { fraction: 0.5, raw: ((amount * 50n) / 100n).toString() },
        { fraction: 1, raw: h.amountRaw },
      ];
      const ladderInputs = [];
      let fullQuote: Awaited<ReturnType<JupiterClient["quoteAmount"]>> | null = null;
      for (const rung of rungAmounts) {
        const q = await jup.quoteAmount(h.mint, rung.raw, h.decimals);
        ladderInputs.push({
          fraction: rung.fraction,
          amountRaw: rung.raw,
          hasRoute: q.hasRoute,
          outUsd: q.outUsd,
          executablePriceUsd: q.executablePriceUsd,
          priceImpactPct: q.priceImpactPct,
        });
        if (rung.fraction === 1) fullQuote = q;
      }
      base.exitPlan = buildExitPlan(ladderInputs, t?.priceUsd ?? null);
      base.realizableUsd = realizableUsdOf(base.exitPlan);
      base.haircutBps = haircutBps(base.positionUsd, base.realizableUsd);
      base.provenance.ladder = {
        source: "jupiter:GET /swap/v1/quote x3 (25%/50%/100% of position)",
        fetchedAt: now(),
      };
      if (fullQuote) {
        quote = {
          hasRoute: fullQuote.hasRoute,
          executablePriceUsd: fullQuote.executablePriceUsd,
          priceImpactPct: fullQuote.priceImpactPct,
        };
        if (fullQuote.raw) rawQuotes.set(h.ata, fullQuote.raw);
        base.provenance.jupiter = { source: fullQuote.source, fetchedAt: now() };
      }
    } else {
      quote = { hasRoute: true, executablePriceUsd: 1, priceImpactPct: 0 };
      base.realizableUsd = base.positionUsd;
      base.haircutBps = 0;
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

    // ---- zombie classification (needs ladder realisable + extensions) ------
    if (rentThresholdUsd !== null) {
      const nonTransferable = mintEv.extensions
        ? mintEv.extensions.nonTransferable
        : h.program === "spl-token"
          ? false
          : null;
      base.zombie = classifyZombie({
        amountRaw: h.amountRaw,
        paperUsd: base.positionUsd,
        realizableUsd: base.realizableUsd,
        accountFrozen: h.accountState === "frozen",
        nonTransferable,
        rentThresholdUsd,
      });
    }
    audited.push(base);
    await sleep(200); // be gentle with the public RPC
  }

  progress("simulation", "Simulating sell + rescue transactions (simulateTransaction)…");
  // ---- sell-side simulation: top exitable candidates, largest first --------
  const simCandidates = audited
    .filter(
      (a) =>
        a.deepAudited &&
        a.result &&
        (a.result.verdict === "ALLOW" || a.result.verdict === "WARN") &&
        rawQuotes.has(a.ata),
    )
    .slice(0, MAX_SELL_SIMULATIONS);
  for (const a of simCandidates) {
    try {
      // Re-quote fresh: the ladder quote may be minutes old by now (the deep
      // loop is slow in keyless fallback mode) and a stale quote fails
      // simulation on slippage alone, which would be noise, not signal.
      const fresh = await jup.quoteAmount(a.mint, a.amountRaw, a.decimals);
      if (!fresh.hasRoute || !fresh.raw) {
        throw new Error("fresh Jupiter quote lost the route before simulation");
      }
      // DESIGN v4: every sell transaction carries the SPL Memo evidence
      // payload. Compose from swap-instructions so the memo fits; fall back
      // to Jupiter's pre-built /swap transaction (no memo) if the
      // instructions endpoint fails.
      const memo = buildAuditMemo({
        auditHash: computeAuditHash({
          wallet,
          mint: a.mint,
          ata: a.ata,
          amountRaw: a.amountRaw,
          verdict: a.result?.verdict ?? "UNKNOWN",
          score: a.result?.score ?? null,
        }),
        cgTimestamp: priceFetchedAt,
        haircutBps: a.haircutBps,
        verdict: a.result?.verdict ?? "UNKNOWN",
      });
      let txBase64: string;
      let buildSource: string;
      try {
        const { instructions, source } = await jup.buildSwapInstructions(fresh.raw, wallet);
        const composed = await composeSellTransaction(sol.connection, wallet, memo, instructions);
        txBase64 = composed.txBase64;
        buildSource = source;
      } catch {
        const built = await jup.buildSwapTransaction(fresh.raw, wallet);
        txBase64 = built.txBase64;
        buildSource = `${built.source} (fallback: instructions path failed, memo not embedded)`;
      }
      const sim = await simulateTxBase64(sol.connection, txBase64);
      a.sellSimulation = {
        status: sim.ok ? "simulated-ok" : "simulated-failed",
        err: sim.err,
        trapSignals: sim.trapSignals,
        logTail: sim.logTail,
        memo,
        source: `${buildSource} + solana-rpc:simulateTransaction`,
      };
    } catch (e) {
      a.sellSimulation = {
        status: "build-failed",
        err: e instanceof Error ? e.message : String(e),
        trapSignals: [],
        logTail: [],
        memo: null,
        source: "jupiter:POST /swap/v1/swap (failed)",
      };
    }
    a.provenance.sellSimulation = { source: a.sellSimulation.source, fetchedAt: now() };
  }

  // ---- rescue plan: zombies (burn+close) + empty accounts (close) ---------
  const rescueAccounts: RescueAccount[] = [];
  const candidateReasons = new Map<string, string>();
  for (const a of audited) {
    if (a.zombie?.zombie) {
      rescueAccounts.push({
        ata: a.ata,
        mint: a.mint,
        program: a.program,
        burnAmountRaw: a.amountRaw,
        decimals: a.decimals,
        kind: "zombie",
      });
      candidateReasons.set(a.ata, a.zombie.reason);
    }
  }
  for (const h of empty) {
    rescueAccounts.push({
      ata: h.ata,
      mint: h.mint,
      program: h.program,
      burnAmountRaw: "0",
      decimals: h.decimals,
      kind: "empty",
    });
    candidateReasons.set(h.ata, "Empty account — close reclaims the locked rent.");
  }
  const cappedRescue = rescueAccounts.slice(0, MAX_RESCUE_ACCOUNTS);

  let rescuePlan: RescuePlanReport | null = null;
  if (cappedRescue.length) {
    const holdingByAta = new Map(audited.map((a) => [a.ata, a]));
    const built = await buildRescueTransactions(
      sol.connection,
      wallet,
      cappedRescue,
      (group, index) => {
        const first = holdingByAta.get(group[0].ata);
        const hash = computeAuditHash({
          wallet,
          mint: group.map((g) => g.mint).join(","),
          ata: group.map((g) => g.ata).join(","),
          amountRaw: group.map((g) => g.burnAmountRaw).join(","),
          verdict: "RESCUE",
          score: index,
        });
        return buildAuditMemo({
          auditHash: hash,
          cgTimestamp: priceFetchedAt,
          haircutBps: first?.haircutBps ?? null,
          verdict: "RESCUE",
        });
      },
    );
    const transactions: RescuePlanReport["transactions"] = [];
    for (const tx of built) {
      const simulation = await simulateTxBase64(sol.connection, tx.txBase64);
      transactions.push({
        index: tx.index,
        accounts: tx.accounts.map((a) => a.ata),
        memo: tx.memo,
        txBase64: tx.txBase64,
        byteLength: tx.byteLength,
        simulation,
      });
    }
    rescuePlan = {
      rentThresholdUsd,
      candidates: cappedRescue.map((c) => ({
        ata: c.ata,
        mint: c.mint,
        program: c.program,
        kind: c.kind,
        burnAmountRaw: c.burnAmountRaw,
        reason: candidateReasons.get(c.ata) ?? "",
      })),
      transactions,
      totalRentLamports: rentLamports * cappedRescue.length,
      totalRentSol: (rentLamports * cappedRescue.length) / 1e9,
    };
  }

  const verdictCounts: Record<Verdict, number> = { ALLOW: 0, WARN: 0, BLOCK: 0, UNEXITABLE: 0 };
  for (const a of audited) if (a.result) verdictCounts[a.result.verdict]++;

  progress("telemetry", "CoinGecko second-order telemetry for top trapped positions (30d OHLCV + trades)…");
  // ---- Day 4: trapped value + second-order data for Top-3 trapped -------
  for (const a of audited) {
    a.trappedUsd = trappedUsd({
      positionUsd: a.positionUsd,
      realizableUsd: a.realizableUsd,
      verdict: a.result?.verdict ?? null,
    });
  }
  const trappedIdx = selectTrappedTopN(
    audited.map((a) => ({
      positionUsd: a.positionUsd,
      realizableUsd: a.realizableUsd,
      deepAudited: a.deepAudited,
      hasMainPool: a.evidence.mainPool !== null,
      verdict: a.result?.verdict ?? null,
    })),
    3,
  );
  for (const i of trappedIdx) {
    const a = audited[i];
    const pool = a.evidence.mainPool;
    if (!pool) continue;
    try {
      const [ohlcv, trades] = await Promise.all([
        cg.poolOhlcvDaily("solana", pool.address, 30),
        cg.poolTrades("solana", pool.address),
      ]);
      a.secondOrder = analyzeSecondOrder({
        candles: ohlcv.candles,
        trades: trades.trades,
        uiAmount: a.uiAmount,
        symbol: a.symbol,
      });
      a.provenance.secondOrder = {
        source: `${ohlcv.source} + ${trades.source}`,
        fetchedAt: now(),
      };
    } catch {
      // fail-closed: second-order stays null, verdicts unaffected
      a.provenance.secondOrder = {
        source: "coingecko:ohlcv/trades (failed — second-order unknown)",
        fetchedAt: now(),
      };
    }
  }

  const paperNavUsd = audited.reduce((s, a) => s + (a.positionUsd ?? 0), 0);
  const realizableExitValueUsd = audited.reduce(
    (s, a) => s + (a.realizableUsd ?? a.positionUsd ?? 0),
    0,
  );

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
      totalPositionUsd: paperNavUsd,
      paperNavUsd,
      realizableExitValueUsd,
      liquidityHaircutBps: haircutBps(paperNavUsd, realizableExitValueUsd),
      zombieAccounts: rescueAccounts.filter((c) => c.kind === "zombie").length,
      rescueTransactions: rescuePlan?.transactions.length ?? 0,
      verdictCounts,
      trappedUsd: audited.reduce((sum, a) => sum + a.trappedUsd, 0),
      listedOnCoinGecko: audited.filter((a) => a.listing.listed === true).length,
      secondOrderHoldings: audited.filter((a) => a.secondOrder !== null).length,
    },
    holdings: audited,
    emptyAccounts: empty.map((h) => ({ ata: h.ata, mint: h.mint, program: h.program })),
    rescuePlan,
    notes: [
      `Holdings read from both token programs (${sources.join("; ")}).`,
      `Deep audit limited to the ${maxDetailed} largest priced positions; the rest are price-only rows.`,
      "Concentration shares are upper bounds (pool accounts included).",
      "Realizable Exit Value uses the 100% Jupiter ladder rung for deep-audited holdings; price-only rows contribute their paper value (unverified upper bound).",
      "CoinGecko main-site listing comes from coingecko_coin_id in the tokens/multi batch response (null = DEX-only, no CEX escape route).",
      "Second-order OHLCV/trades data is fetched for the Top-3 trapped holdings only (trapped = paper - realisable).",
      "Rescue transactions are assembled unsigned and verified with simulateTransaction only — nothing is signed or sent server-side.",
      ...(rescueAccounts.length > MAX_RESCUE_ACCOUNTS
        ? [`Rescue plan capped at ${MAX_RESCUE_ACCOUNTS} accounts per audit run (${rescueAccounts.length} candidates found).`]
        : []),
      ...(rentThresholdUsd === null
        ? ["SOL price unavailable — zombie classification skipped this run (fail-closed)."]
        : []),
    ],
  };
}
