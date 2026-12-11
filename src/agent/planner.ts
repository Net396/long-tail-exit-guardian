/**
 * Agent planning layer (Day 3) — PURE functions, no I/O, no LLM key needed.
 *
 * The user states a strategy in natural language ("slippage cap 3%, don't
 * touch JUP, rescue the zombies"); this module parses it deterministically
 * and orchestrates the audit report into an ordered Exit Plan with an
 * explicit reasoning chain. Every number in the plan is copied from the
 * AuditReport JSON — the planner never invents a price, a verdict or a
 * route (DESIGN §3.4: LLM/planner only orchestrates, numbers are code).
 *
 * Fail-closed throughout: BLOCK / UNEXITABLE holdings never become sell
 * steps, unknown values never become "safe", and anything the strategy
 * excludes is listed as skipped with the reason.
 */
import type { AuditReport, AuditedHolding } from "../core/audit.js";

export interface ExitStrategy {
  /** Max acceptable price impact for a single clip, fraction (0.03 = 3%). */
  maxPriceImpact: number;
  /** Symbols or mints the user told us not to touch (upper-cased symbols). */
  exclude: string[];
  /** Ignore sell steps worth less than this many USD (dust guard). */
  minPositionUsd: number;
  /** Include the burn+close zombie/empty rescue step. */
  includeRescue: boolean;
  /** Only exit holdings whose verdict is in this set. */
  allowedVerdicts: Array<"ALLOW" | "WARN">;
  /** Raw user text, kept for provenance. */
  raw: string;
}

export const DEFAULT_STRATEGY: Omit<ExitStrategy, "raw"> = {
  maxPriceImpact: 0.05,
  exclude: [],
  minPositionUsd: 1,
  includeRescue: true,
  allowedVerdicts: ["ALLOW", "WARN"],
};

const SYMBOL_STOPWORDS = new Set([
  "THE", "AND", "MAX", "CAP", "SELL", "EXIT", "ALL", "WITH", "UNDER", "OVER",
  "SLIPPAGE", "IMPACT", "PRICE", "USD", "SOL", "RESCUE", "ZOMBIE", "ZOMBIES",
]);

/**
 * Parse a natural-language exit strategy (EN + 中文 keywords).
 * Recognised: "slippage/impact cap 3%", "滑点上限 3%" / "冲击不超过3%",
 * "don't touch JUP" / "别动 JUP" / "保留 JUP" / "exclude JUP, BONK",
 * "min $5" / "至少5美元", "no rescue" / "不要救援", "only ALLOW" / "只卖ALLOW".
 * Anything unrecognised falls back to DEFAULT_STRATEGY — never guessed.
 */
export function parseStrategy(raw: string): ExitStrategy {
  const text = raw ?? "";
  const s: ExitStrategy = { ...DEFAULT_STRATEGY, exclude: [], raw: text };

  const impact =
    text.match(/(?:slippage|price\s*impact|impact)\s*(?:cap|max|limit|under|below|<=?)?\s*(\d+(?:\.\d+)?)\s*%/i) ??
    text.match(/(?:滑点|冲击|价格冲击)\s*(?:上限|不超过|最大|控制在|<=?)?\s*(\d+(?:\.\d+)?)\s*%/);
  if (impact) {
    const pct = Number(impact[1]);
    if (Number.isFinite(pct) && pct > 0 && pct <= 100) s.maxPriceImpact = pct / 100;
  }

  const minUsd =
    text.match(/(?:min(?:imum)?|at\s*least|over|above)\s*\$?\s*(\d+(?:\.\d+)?)/i) ??
    text.match(/(?:至少|不低于|大于)\s*\$?\s*(\d+(?:\.\d+)?)\s*(?:美元|USD|刀)?/i);
  if (minUsd) {
    const v = Number(minUsd[1]);
    if (Number.isFinite(v) && v >= 0) s.minPositionUsd = v;
  }

  if (/\bno\s+rescue\b|skip\s+rescue|不要救援|不救援|别烧|不要烧/i.test(text)) {
    s.includeRescue = false;
  }
  if (/only\s+allow|只卖\s*allow|仅\s*allow/i.test(text)) {
    s.allowedVerdicts = ["ALLOW"];
  }

  // Exclusions: "don't touch X" / "exclude X, Y" / "别动 X" / "保留 X" …
  const excludePatterns = [
    /(?:don'?t\s+touch|do\s+not\s+touch|exclude|keep|hold|skip)\s+([A-Za-z0-9,\s]{1,60})/gi,
    /(?:别动|不要动|保留|别卖|不要卖|排除)\s*([A-Za-z0-9,\s]{1,60})/g,
  ];
  const found = new Set<string>();
  for (const re of excludePatterns) {
    for (const m of text.matchAll(re)) {
      for (const tok of m[1].split(/[\s,，、]+/)) {
        const t = tok.trim().toUpperCase();
        if (!t || SYMBOL_STOPWORDS.has(t)) continue;
        if (/^\d/.test(t)) continue;
        // A mint address (base58, 32-44 chars) is kept verbatim-case.
        found.add(tok.trim().length >= 32 ? tok.trim() : t);
      }
    }
  }
  s.exclude = [...found];
  return s;
}

export interface PlanStep {
  order: number;
  kind: "sell" | "rescue";
  symbol: string | null;
  mint: string | null;
  ata: string | null;
  verdict: string | null;
  /** Clip fractions for a sell step (from the Day-2 ladder, capped). */
  tranches: number[];
  /** USD this step is expected to realise (from the report, never invented). */
  expectedUsd: number | null;
  /** SOL rent reclaimed (rescue step only). */
  expectedSol: number | null;
  reasoning: string[];
}

export interface SkippedHolding {
  symbol: string | null;
  mint: string;
  verdict: string | null;
  reason: string;
}

export interface ExitPlanReport {
  wallet: string;
  generatedAt: string;
  strategy: ExitStrategy;
  steps: PlanStep[];
  skipped: SkippedHolding[];
  totals: {
    expectedUsd: number;
    expectedSolRent: number;
    sellSteps: number;
    rescueSteps: number;
  };
  reasoningChain: string[];
}

function isExcluded(h: AuditedHolding, exclude: string[]): boolean {
  return exclude.some(
    (e) => e === h.mint || (h.symbol !== null && e === h.symbol.toUpperCase()),
  );
}

/**
 * Build the ordered Exit Plan for an audit report under a strategy.
 * Order: rescue first (pure rent recovery, no market risk), then sells by
 * expected USD descending. A sell step's tranches come from the holding's
 * Day-2 ladder but are re-checked against the strategy impact cap: if the
 * full-position rung breaches the cap we fall back to the largest rung
 * inside it, and if no rung fits the holding is skipped (fail-closed).
 */
export function buildExitPlanReport(
  report: AuditReport,
  strategy: ExitStrategy,
): ExitPlanReport {
  const reasoningChain: string[] = [
    `Strategy parsed: max price impact ${(strategy.maxPriceImpact * 100).toFixed(1)}% per clip, ` +
      `min position $${strategy.minPositionUsd}, verdicts ${strategy.allowedVerdicts.join("/")}, ` +
      `exclude [${strategy.exclude.join(", ") || "none"}], rescue ${strategy.includeRescue ? "on" : "off"}.`,
    `Wallet paper NAV $${(report.summary.paperNavUsd ?? 0).toFixed(2)} -> realizable ` +
      `$${(report.summary.realizableExitValueUsd ?? 0).toFixed(2)} ` +
      `(haircut ${report.summary.liquidityHaircutBps ?? "n/a"} bps, from the audit report).`,
  ];
  const steps: PlanStep[] = [];
  const skipped: SkippedHolding[] = [];

  // ---- rescue step -------------------------------------------------------
  if (strategy.includeRescue && report.rescuePlan && report.rescuePlan.candidates.length) {
    const rp = report.rescuePlan;
    steps.push({
      order: 0,
      kind: "rescue",
      symbol: null,
      mint: null,
      ata: null,
      verdict: "RESCUE",
      tranches: [],
      expectedUsd: null,
      expectedSol: rp.totalRentSol,
      reasoning: [
        `${rp.candidates.length} account(s) (${rp.candidates.filter((c) => c.kind === "zombie").length} zombie burn+close, ` +
          `${rp.candidates.filter((c) => c.kind === "empty").length} empty close) in ${rp.transactions.length} unsigned transaction(s).`,
        `Reclaims ${rp.totalRentSol.toFixed(6)} SOL of locked rent; no market exposure, so it goes first.`,
        `Each transaction carries the SPL Memo audit evidence and was simulateTransaction-verified in the audit.`,
      ],
    });
    reasoningChain.push(
      `Rescue first: ${rp.candidates.length} dead account(s) reclaim ${rp.totalRentSol.toFixed(6)} SOL with zero market risk.`,
    );
  } else if (report.rescuePlan?.candidates.length) {
    reasoningChain.push("Rescue candidates exist but the strategy disabled rescue — skipped.");
  }

  // ---- sell steps ---------------------------------------------------------
  const sellCandidates: PlanStep[] = [];
  for (const h of report.holdings) {
    const verdict = h.result?.verdict ?? null;
    const skip = (reason: string) =>
      skipped.push({ symbol: h.symbol, mint: h.mint, verdict, reason });

    if (h.zombie?.zombie) {
      skip("Zombie — handled by the rescue step (burn + close), not a market sell.");
      continue;
    }
    if (!h.deepAudited || !verdict) {
      skip("Price-only row — not deep-audited, no verdict to act on (fail-closed).");
      continue;
    }
    if (verdict === "BLOCK" || verdict === "UNEXITABLE") {
      skip(`${verdict} verdict — the safety lock refuses a market exit; see deductions in the audit.`);
      continue;
    }
    if (!strategy.allowedVerdicts.includes(verdict as "ALLOW" | "WARN")) {
      skip(`Verdict ${verdict} is outside the strategy's allowed set (${strategy.allowedVerdicts.join("/")}).`);
      continue;
    }
    if (isExcluded(h, strategy.exclude)) {
      skip("Excluded by the user's strategy.");
      continue;
    }
    if ((h.positionUsd ?? 0) < strategy.minPositionUsd) {
      skip(`Paper value $${(h.positionUsd ?? 0).toFixed(2)} is below the $${strategy.minPositionUsd} dust guard.`);
      continue;
    }
    if (!h.exitPlan) {
      skip("No Jupiter ladder in the report — cannot plan clips (fail-closed).");
      continue;
    }
    // Re-check ladder rungs against the strategy impact cap.
    const fitting = h.exitPlan.rungs.filter(
      (r) => r.hasRoute && r.priceImpactPct !== null && r.priceImpactPct <= strategy.maxPriceImpact,
    );
    if (!fitting.length) {
      skip(
        `No ladder rung stays within the ${(strategy.maxPriceImpact * 100).toFixed(1)}% impact cap ` +
          `(full-position impact ${h.evidence.jupiter?.priceImpactPct != null ? (h.evidence.jupiter.priceImpactPct * 100).toFixed(2) + "%" : "unknown"}) — fail-closed.`,
      );
      continue;
    }
    const maxFit = Math.max(...fitting.map((r) => r.fraction));
    const nClips = Math.round(1 / maxFit);
    const tranches: number[] =
      maxFit >= 1
        ? [1]
        : Array.from({ length: nClips }, (_: unknown, i: number) =>
            i === nClips - 1 ? 1 - maxFit * (nClips - 1) : maxFit,
          );
    sellCandidates.push({
      order: 0,
      kind: "sell",
      symbol: h.symbol,
      mint: h.mint,
      ata: h.ata,
      verdict,
      tranches,
      expectedUsd: h.realizableUsd,
      expectedSol: null,
      reasoning: [
        `Verdict ${verdict} (score ${h.result?.score ?? "n/a"}/100); paper $${(h.positionUsd ?? 0).toFixed(2)} -> ` +
          `realizable $${h.realizableUsd != null ? h.realizableUsd.toFixed(2) : "unknown"} (haircut ${h.haircutBps ?? "n/a"} bps).`,
        tranches.length === 1
          ? `Full position clears the ${(strategy.maxPriceImpact * 100).toFixed(1)}% impact cap in one clip.`
          : `Split into ${tranches.length} clips of ${(maxFit * 100).toFixed(0)}% — the largest rung inside the impact cap.`,
        h.sellSimulation
          ? `Sell-side simulation in audit: ${h.sellSimulation.status}.`
          : "No sell-side simulation in audit — the signing flow re-simulates before returning the unsigned transaction.",
      ],
    });
  }
  sellCandidates.sort((a, b) => (b.expectedUsd ?? 0) - (a.expectedUsd ?? 0));
  steps.push(...sellCandidates);
  steps.forEach((s, i) => (s.order = i + 1));

  const expectedUsd = sellCandidates.reduce((sum, s) => sum + (s.expectedUsd ?? 0), 0);
  const expectedSolRent = steps.reduce((sum, s) => sum + (s.expectedSol ?? 0), 0);
  reasoningChain.push(
    `${sellCandidates.length} sell step(s) planned (largest first), ${skipped.length} holding(s) skipped with reasons; ` +
      `expected $${expectedUsd.toFixed(2)} USDC + ${expectedSolRent.toFixed(6)} SOL rent if every step is signed.`,
    "Nothing here is signed or sent: each step becomes an unsigned transaction the user's own wallet signs in the browser.",
  );

  return {
    wallet: report.wallet,
    generatedAt: new Date().toISOString(),
    strategy,
    steps,
    skipped,
    totals: {
      expectedUsd,
      expectedSolRent,
      sellSteps: sellCandidates.length,
      rescueSteps: steps.filter((s) => s.kind === "rescue").length,
    },
    reasoningChain,
  };
}
