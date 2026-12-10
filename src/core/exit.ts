/**
 * Exit planning — PURE functions, no I/O (offline-testable).
 *
 *   - Quote ladder: given Jupiter quotes for 25% / 50% / 100% of a position,
 *     pick the largest single-clip fraction that stays inside the safety
 *     envelope and derive a tranche plan for the remainder.
 *   - Zombie classification: a non-zero balance whose realisable value is
 *     worth less than the rent locked in its token account is a rescue
 *     candidate (burn + close reclaims the rent). Fail-closed: unknown
 *     value / frozen / possibly non-transferable => NOT a zombie.
 *   - Audit memo payload: the compact evidence string embedded as an SPL
 *     Memo instruction in every sell / rescue transaction we build, so the
 *     audit verdict is provable on-chain (Solscan-visible).
 */
import { createHash } from "node:crypto";

export const LADDER_FRACTIONS = [0.25, 0.5, 1] as const;

/** Safety envelope for a single clip (aligned with score.ts WARN lines). */
export const MAX_SAFE_PRICE_IMPACT = 0.05; // >5% impact == price_impact_high in score.ts
export const MAX_SAFE_DEVIATION = 0.1; // >10% deviation == price_deviation_severe in score.ts

// ---------------------------------------------------------------- ladder ---

export interface LadderRung {
  fraction: number; // 0.25 | 0.5 | 1
  amountRaw: string;
  hasRoute: boolean;
  outUsd: number | null; // USDC out, USD terms
  executablePriceUsd: number | null;
  priceImpactPct: number | null; // fraction
  deviationVsCg: number | null; // |exec - cg| / cg
  safe: boolean; // inside the safety envelope (fail-closed on unknowns)
}

export interface ExitPlan {
  rungs: LadderRung[];
  /** Largest ladder fraction that is safe to sell in one clip, or null. */
  maxSafeFraction: number | null;
  /** Ordered clip fractions summing to 1 (the tranche plan). */
  tranches: number[];
  strategy: "single" | "tranche" | "no-safe-exit";
  notes: string[];
}

export interface LadderQuoteInput {
  fraction: number;
  amountRaw: string;
  hasRoute: boolean;
  outUsd: number | null;
  executablePriceUsd: number | null;
  priceImpactPct: number | null;
}

export function buildExitPlan(
  inputs: LadderQuoteInput[],
  cgPriceUsd: number | null,
  opts: { maxImpact?: number; maxDeviation?: number } = {},
): ExitPlan {
  const maxImpact = opts.maxImpact ?? MAX_SAFE_PRICE_IMPACT;
  const maxDeviation = opts.maxDeviation ?? MAX_SAFE_DEVIATION;
  const notes: string[] = [];

  const rungs: LadderRung[] = inputs
    .slice()
    .sort((a, b) => a.fraction - b.fraction)
    .map((q) => {
      const deviationVsCg =
        cgPriceUsd && q.executablePriceUsd
          ? Math.abs(q.executablePriceUsd - cgPriceUsd) / cgPriceUsd
          : null;
      // Fail-closed: a rung is only "safe" when route, impact AND (when a
      // fair price exists) deviation are all known to be inside the envelope.
      const safe =
        q.hasRoute &&
        q.priceImpactPct !== null &&
        q.priceImpactPct <= maxImpact &&
        (cgPriceUsd === null || (deviationVsCg !== null && deviationVsCg <= maxDeviation));
      return { ...q, deviationVsCg, safe };
    });

  const safeRungs = rungs.filter((r) => r.safe);
  const maxSafeFraction = safeRungs.length ? Math.max(...safeRungs.map((r) => r.fraction)) : null;

  let tranches: number[] = [];
  let strategy: ExitPlan["strategy"];
  if (maxSafeFraction === null) {
    strategy = "no-safe-exit";
    notes.push(
      "No ladder rung sits inside the safety envelope (impact <= " +
        `${(maxImpact * 100).toFixed(0)}%, deviation <= ${(maxDeviation * 100).toFixed(0)}%); ` +
        "do not force a market exit — re-check later or accept the smallest tested clip only with eyes open.",
    );
    // Still describe the least-bad mechanical split so the UI can show it,
    // clearly labelled as not-safe rather than as a recommendation.
    tranches = [0.25, 0.25, 0.25, 0.25];
  } else if (maxSafeFraction >= 1) {
    strategy = "single";
    tranches = [1];
    notes.push("Full position clears the safety envelope in a single clip.");
  } else {
    strategy = "tranche";
    const n = Math.round(1 / maxSafeFraction);
    tranches = Array.from({ length: n }, (_, i) =>
      i === n - 1 ? 1 - maxSafeFraction * (n - 1) : maxSafeFraction,
    );
    notes.push(
      `Sell in ${n} clips of ${(maxSafeFraction * 100).toFixed(0)}% — the largest clip whose ` +
        "price impact and CoinGecko deviation stay inside the safety envelope.",
    );
  }
  return { rungs, maxSafeFraction, tranches, strategy, notes };
}

/** Realisable USD value of the full position from its 100% ladder rung. */
export function realizableUsdOf(plan: ExitPlan | null): number | null {
  if (!plan) return null;
  const full = plan.rungs.find((r) => r.fraction === 1);
  if (!full) return null;
  if (full.hasRoute) return full.outUsd;
  return 0; // a tested no-route full position realises nothing via Jupiter
}

/** Liquidity haircut in bps: (paper - realisable) / paper. Null when unknown. */
export function haircutBps(paperUsd: number | null, realizableUsd: number | null): number | null {
  if (paperUsd === null || realizableUsd === null || paperUsd <= 0) return null;
  const bps = Math.round(((paperUsd - realizableUsd) / paperUsd) * 10_000);
  return Math.max(0, Math.min(10_000, bps));
}

// ---------------------------------------------------------------- zombie ---

export interface ZombieInput {
  amountRaw: string;
  /** CoinGecko paper value of the balance (null == CoinGecko has no price). */
  paperUsd: number | null;
  /** What a full exit would actually realise (null == unknown). */
  realizableUsd: number | null;
  accountFrozen: boolean;
  /** null == unknown (fail-closed: NOT a zombie). Classic SPL is always false. */
  nonTransferable: boolean | null;
  /** USD value of one token account's rent (0.00203928 SOL in USD). */
  rentThresholdUsd: number;
}

export interface ZombieResult {
  zombie: boolean;
  reason: string;
}

export function classifyZombie(i: ZombieInput): ZombieResult {
  if (i.amountRaw === "0") {
    return { zombie: false, reason: "Zero balance — empty-account bucket, not a zombie." };
  }
  if (i.accountFrozen) {
    return { zombie: false, reason: "Account is frozen — cannot burn until unfrozen." };
  }
  if (i.nonTransferable !== false) {
    return {
      zombie: false,
      reason: i.nonTransferable
        ? "Token-2022 nonTransferable — burning is the owner's only option, but it is not a rent-rescue candidate here."
        : "Transferability unknown — fail-closed, not classified as zombie.",
    };
  }
  if (i.realizableUsd === null) {
    return { zombie: false, reason: "Realisable value unknown — fail-closed, not classified as zombie." };
  }
  // Paper value is an upper bound on worth; only burn when even the paper
  // value (when known) is below the rent the account locks up.
  const paperBound = i.paperUsd ?? 0;
  if (i.realizableUsd < i.rentThresholdUsd && paperBound < i.rentThresholdUsd) {
    return {
      zombie: true,
      reason:
        `Realisable $${i.realizableUsd.toFixed(4)} and paper $${paperBound.toFixed(4)} are both below ` +
        `the $${i.rentThresholdUsd.toFixed(4)} rent locked in this account — burn + close reclaims more than the tokens are worth.`,
    };
  }
  return {
    zombie: false,
    reason: `Value (realisable $${i.realizableUsd.toFixed(4)}, paper $${paperBound.toFixed(4)}) is not below the rent threshold $${i.rentThresholdUsd.toFixed(4)}.`,
  };
}

// ----------------------------------------------------------------- memo ----

export interface AuditMemoInput {
  wallet: string;
  mint: string;
  ata: string;
  amountRaw: string;
  verdict: string;
  score: number | null;
}

/** Deterministic 16-hex-char audit fingerprint over the evidence identity. */
export function computeAuditHash(i: AuditMemoInput): string {
  const canonical = [i.wallet, i.mint, i.ata, i.amountRaw, i.verdict, i.score ?? "na"].join("|");
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/**
 * SPL Memo payload embedded in sell / rescue transactions:
 *   LTG1|h=<auditHash>|cg=<CoinGecko evidence ISO ts>|hc=<haircut bps>|v=<verdict>
 * Compact on purpose — every byte costs transaction size.
 */
export function buildAuditMemo(input: {
  auditHash: string;
  cgTimestamp: string;
  haircutBps: number | null;
  verdict: string;
}): string {
  const hc = input.haircutBps === null ? "na" : String(input.haircutBps);
  return `LTG1|h=${input.auditHash}|cg=${input.cgTimestamp}|hc=${hc}|v=${input.verdict}`;
}
