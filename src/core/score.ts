/**
 * Deterministic exit-ability scoring. PURE functions — no I/O, no LLM.
 * Every deduction carries its evidence so any number in the report can be
 * traced back to the raw on-chain / API value it came from.
 *
 * Verdicts: ALLOW | WARN | BLOCK | UNEXITABLE (fail-closed).
 */
import type { Token2022Extensions } from "./solana.js";

export type Verdict = "ALLOW" | "WARN" | "BLOCK" | "UNEXITABLE";

export interface HoldingEvidence {
  mint: string;
  uiAmount: number | null;
  positionUsd: number | null;
  cgPriceUsd: number | null;
  mainPoolReserveUsd: number | null;
  jupiterHasRoute: boolean;
  jupiterExecutablePriceUsd: number | null;
  jupiterPriceImpactPct: number | null;
  mintFound: boolean;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  accountFrozen: boolean;
  isToken2022: boolean;
  extensions: Token2022Extensions | null; // null == could not be determined
  top1Share: number | null;
  top10Share: number | null;
}

export interface Deduction {
  rule: string;
  points: number;
  evidence: string;
}

export interface ScoreResult {
  score: number; // 0..100, higher = safer exit
  verdict: Verdict;
  priceDeviation: number | null; // |jup - cg| / cg
  positionPoolRatio: number | null; // positionUsd / mainPoolReserveUsd
  deductions: Deduction[];
  flags: string[];
}

const pct = (x: number) => `${(x * 100).toFixed(2)}%`;

export function scoreHolding(ev: HoldingEvidence): ScoreResult {
  const deductions: Deduction[] = [];
  const flags: string[] = [];
  const add = (rule: string, points: number, evidence: string) =>
    deductions.push({ rule, points, evidence });

  const priceDeviation =
    ev.cgPriceUsd && ev.jupiterExecutablePriceUsd
      ? Math.abs(ev.jupiterExecutablePriceUsd - ev.cgPriceUsd) / ev.cgPriceUsd
      : null;
  const positionPoolRatio =
    ev.positionUsd !== null && ev.mainPoolReserveUsd
      ? ev.positionUsd / ev.mainPoolReserveUsd
      : null;

  // ---- Fail-closed: hard UNEXITABLE conditions ---------------------------
  let unexitable: string | null = null;
  if (ev.extensions?.nonTransferable) {
    unexitable = "Token-2022 nonTransferable extension: this token cannot be transferred or sold.";
  } else if (ev.accountFrozen) {
    unexitable = "This token account is frozen on-chain.";
  } else if (!ev.jupiterHasRoute && ev.mainPoolReserveUsd === null) {
    unexitable = "No CoinGecko pool found and no Jupiter route for this position.";
  }
  if (unexitable) {
    flags.push(unexitable);
    return { score: 0, verdict: "UNEXITABLE", priceDeviation, positionPoolRatio, deductions, flags };
  }

  let hardBlock = false;

  // ---- Authority traps ----------------------------------------------------
  if (!ev.mintFound) {
    add("mint_not_found", 15, "Mint account could not be read via RPC; nothing can be verified.");
  }
  if (ev.mintAuthority) {
    add("mint_authority_active", 20, `mintAuthority=${ev.mintAuthority} (supply can still be inflated)`);
  }
  if (ev.freezeAuthority) {
    add("freeze_authority_active", 15, `freezeAuthority=${ev.freezeAuthority} (your account can be frozen)`);
  }

  // ---- Token-2022 extensions ---------------------------------------------
  if (ev.isToken2022 && ev.extensions === null) {
    add("extensions_unknown", 5, "Token-2022 mint extensions could not be parsed; treating as unknown risk.");
  }
  const ext = ev.extensions;
  if (ext?.permanentDelegate) {
    add("permanent_delegate", 25, `permanentDelegate=${ext.permanentDelegate} (delegate can move/burn your tokens)`);
    hardBlock = true;
  }
  if (ext?.transferHookProgram) {
    add("transfer_hook", 10, `transferHook program=${ext.transferHookProgram} (arbitrary logic runs on every transfer)`);
  }
  if (ext && ext.transferFeeBps !== null) {
    if (ext.transferFeeBps > 1000) add("transfer_fee_high", 20, `transferFee=${ext.transferFeeBps}bps`);
    else if (ext.transferFeeBps > 100) add("transfer_fee_medium", 10, `transferFee=${ext.transferFeeBps}bps`);
    else if (ext.transferFeeBps > 0) add("transfer_fee_low", 3, `transferFee=${ext.transferFeeBps}bps`);
  }
  if (ext?.defaultAccountFrozen) {
    add("default_account_frozen", 10, "Mint defaultAccountState=Frozen (new accounts start frozen).");
  }

  // ---- Holder concentration (upper bound: includes pool accounts) --------
  if (ev.top1Share !== null && ev.top1Share > 0.35) {
    add("top1_concentration", 10, `Top-1 account holds ${pct(ev.top1Share)} of supply (upper bound incl. pool accounts)`);
  }
  if (ev.top10Share !== null && ev.top10Share > 0.6) {
    add("top10_concentration", 10, `Top-10 accounts hold ${pct(ev.top10Share)} of supply (upper bound incl. pool accounts)`);
  }

  // ---- Pool capacity -------------------------------------------------------
  if (positionPoolRatio !== null) {
    if (positionPoolRatio > 0.5) add("position_dwarfs_pool", 30, `Position is ${pct(positionPoolRatio)} of main pool reserve ($${ev.mainPoolReserveUsd?.toFixed(2)})`);
    else if (positionPoolRatio > 0.2) add("position_large_vs_pool", 20, `Position is ${pct(positionPoolRatio)} of main pool reserve`);
    else if (positionPoolRatio > 0.05) add("position_notable_vs_pool", 10, `Position is ${pct(positionPoolRatio)} of main pool reserve`);
  }

  // ---- Executable price vs CoinGecko fair price ----------------------------
  if (!ev.jupiterHasRoute) {
    add("no_jupiter_route", 25, "No Jupiter route for the full position (direct-DEX exit only).");
    hardBlock = true;
  }
  if (ev.cgPriceUsd === null) {
    add("fair_price_unknown", 10, "CoinGecko has no price for this token; fair value cannot be verified.");
  }
  if (priceDeviation !== null) {
    if (priceDeviation > 0.1) {
      add("price_deviation_severe", 25, `Jupiter executable price deviates ${pct(priceDeviation)} from CoinGecko price`);
      hardBlock = true;
    } else if (priceDeviation > 0.05) {
      add("price_deviation_high", 15, `Jupiter executable price deviates ${pct(priceDeviation)} from CoinGecko price`);
    } else if (priceDeviation > 0.02) {
      add("price_deviation_moderate", 5, `Jupiter executable price deviates ${pct(priceDeviation)} from CoinGecko price`);
    }
  }
  if (ev.jupiterPriceImpactPct !== null) {
    if (ev.jupiterPriceImpactPct > 0.15) {
      add("price_impact_severe", 20, `Jupiter priceImpact=${pct(ev.jupiterPriceImpactPct)} for the full position`);
      hardBlock = true;
    } else if (ev.jupiterPriceImpactPct > 0.05) {
      add("price_impact_high", 10, `Jupiter priceImpact=${pct(ev.jupiterPriceImpactPct)} for the full position`);
    }
  }

  const score = Math.max(0, 100 - deductions.reduce((s, d) => s + d.points, 0));
  let verdict: Verdict = score >= 80 ? "ALLOW" : score >= 50 ? "WARN" : "BLOCK";
  if (hardBlock && (verdict === "ALLOW" || verdict === "WARN")) verdict = "BLOCK";
  if (hardBlock) flags.push("Hard-block rule triggered (see deductions).");
  return { score, verdict, priceDeviation, positionPoolRatio, deductions, flags };
}
