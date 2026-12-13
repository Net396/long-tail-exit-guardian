/**
 * Day 6 hardening tests: CoinGecko telemetry as HARD inputs to the agent
 * plan (URGENT_DECAY / CG_VOLUME_CAP / CG_DRAWDOWN). Pure fixtures, offline.
 * Removing the CoinGecko data must change tranche sizing and step order.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStrategy, buildExitPlanReport, cgSignalsOf } from "../src/agent/planner.js";
import type { AuditReport, AuditedHolding } from "../src/core/audit.js";

function holding(over: Partial<AuditedHolding>): AuditedHolding {
  const base = {
    mint: "Mint1111111111111111111111111111111111111",
    symbol: "TOK",
    name: "Token",
    program: "spl-token",
    ata: "Ata11111111111111111111111111111111111111",
    amountRaw: "1000000",
    decimals: 6,
    uiAmount: 1,
    positionUsd: 100,
    deepAudited: true,
    evidence: {
      cgPriceUsd: 100,
      mainPool: { address: "Pool111", reserveUsd: 100000, volumeUsd24h: null },
      mintAuthority: null,
      freezeAuthority: null,
      extensions: null,
      top1Share: null,
      top10Share: null,
      concentrationCaveat: "",
      jupiter: { hasRoute: true, executablePriceUsd: 99, priceImpactPct: 0.01 },
    },
    result: { verdict: "WARN", score: 60, deductions: [] },
    exitPlan: {
      rungs: [
        { fraction: 0.25, hasRoute: true, priceImpactPct: 0.002 },
        { fraction: 0.5, hasRoute: true, priceImpactPct: 0.005 },
        { fraction: 1, hasRoute: true, priceImpactPct: 0.01 },
      ],
    },
    realizableUsd: 99,
    haircutBps: 100,
    zombie: null,
    sellSimulation: null,
    listing: { listed: true, coinId: "tok" },
    trappedUsd: 1,
    secondOrder: null,
    provenance: {},
  };
  return { ...base, ...over } as unknown as AuditedHolding;
}

function report(holdings: AuditedHolding[]): AuditReport {
  return {
    wallet: "Wallet11111111111111111111111111111111111",
    summary: { paperNavUsd: 1000, realizableExitValueUsd: 900, liquidityHaircutBps: 1000 },
    holdings,
    rescuePlan: null,
  } as unknown as AuditReport;
}

const decayTrades = {
  sampled: 100, buys: 30, sells: 70,
  buyVolumeUsd: 270, sellVolumeUsd: 1000, // ratio 0.27
  imbalance: -0.575, windowFrom: null, windowTo: null,
};

function secondOrder(over: Record<string, unknown> = {}) {
  return {
    candleDays: 30, latestCloseUsd: 1, peakCloseUsd: 3, peakAt: null,
    drawdownFromPeakPct: -0.67, missedExitUsd: 42, missedExitSentence: null,
    trades: decayTrades, ...over,
  } as AuditedHolding["secondOrder"];
}

test("URGENT_DECAY: low cg buy/sell ratio + DEX-only forces tranches and goes first", () => {
  const decay = holding({
    symbol: "DECAY", positionUsd: 100, realizableUsd: 90,
    listing: { listed: false, coinId: null }, secondOrder: secondOrder(),
  });
  const big = holding({
    symbol: "BIG", mint: "Mint2222222222222222222222222222222222222",
    positionUsd: 800, realizableUsd: 790,
  });
  const plan = buildExitPlanReport(report([big, decay]), parseStrategy("slippage cap 5%"));
  const sells = plan.steps.filter((s) => s.kind === "sell");
  assert.equal(sells[0].symbol, "DECAY", "URGENT_DECAY outranks the larger position");
  assert.equal(sells[0].priority, "URGENT_DECAY");
  assert.ok(sells[0].cgRules.includes("URGENT_DECAY"));
  assert.ok(sells[0].tranches.length >= 4, "clips capped at 25% -> >=4 tranches");
  assert.ok(Math.max(...sells[0].tranches) <= 0.25 + 1e-9);
  assert.ok(sells[0].reasoning.some((r) => /cg_buy_sell_ratio 0\.27/.test(r)));
  assert.ok(plan.reasoningChain.some((r) => /URGENT_DECAY first: DECAY/.test(r)));
  // The healthy listed holding is untouched by CG rules.
  assert.equal(sells[1].priority, "normal");
  assert.deepEqual(sells[1].tranches, [1]);
});

test("no URGENT_DECAY when the token is CG-listed (CEX escape exists)", () => {
  const listed = holding({
    symbol: "LISTED", listing: { listed: true, coinId: "listed" },
    secondOrder: secondOrder(),
  });
  const plan = buildExitPlanReport(report([listed]), parseStrategy(""));
  const sell = plan.steps.find((s) => s.kind === "sell");
  assert.equal(sell?.priority, "normal");
  assert.ok(!sell?.cgRules.includes("URGENT_DECAY"));
  assert.deepEqual(sell?.tranches, [1]);
});

test("CG_VOLUME_CAP: clip may not exceed 5% of CoinGecko 24h pool volume", () => {
  const h = holding({ symbol: "THIN", positionUsd: 1000, realizableUsd: 950 });
  h.evidence.mainPool = { address: "Pool111", reserveUsd: 5000, volumeUsd24h: 4000 };
  // 5% of $4,000 = $200 per clip -> clip fraction <= 20% -> >=5 tranches.
  const plan = buildExitPlanReport(report([h]), parseStrategy("slippage cap 5%"));
  const sell = plan.steps.find((s) => s.kind === "sell");
  assert.ok(sell?.cgRules.includes("CG_VOLUME_CAP"));
  assert.ok((sell?.tranches.length ?? 0) >= 5);
  assert.ok(sell?.reasoning.some((r) => /CG_VOLUME_CAP/.test(r) && /24h volume/.test(r)));
});

test("CG_VOLUME_CAP does not fire when the clip fits inside 5% of 24h volume", () => {
  const h = holding({ symbol: "DEEP", positionUsd: 100, realizableUsd: 99 });
  h.evidence.mainPool = { address: "Pool111", reserveUsd: 900000, volumeUsd24h: 500000 };
  const plan = buildExitPlanReport(report([h]), parseStrategy(""));
  const sell = plan.steps.find((s) => s.kind === "sell");
  assert.deepEqual(sell?.cgRules, []);
  assert.deepEqual(sell?.tranches, [1]);
});

test("CG_DRAWDOWN cited when >50% below 30d peak with missed-exit cost", () => {
  const h = holding({
    symbol: "DOWN", listing: { listed: true, coinId: "down" },
    secondOrder: secondOrder({ trades: { ...decayTrades, buyVolumeUsd: 900, sellVolumeUsd: 1000 } }),
  });
  const plan = buildExitPlanReport(report([h]), parseStrategy(""));
  const sell = plan.steps.find((s) => s.kind === "sell");
  assert.ok(sell?.cgRules.includes("CG_DRAWDOWN"));
  assert.ok(sell?.reasoning.some((r) => /missed-exit cost \$42/.test(r)));
});

test("missing CoinGecko data fires nothing (fail-closed, plan unchanged)", () => {
  const h = holding({ symbol: "PLAIN", listing: { listed: null, coinId: null } });
  const sig = cgSignalsOf(h);
  assert.equal(sig.buySellRatio, null);
  assert.equal(sig.dexOnly, false);
  const plan = buildExitPlanReport(report([h]), parseStrategy(""));
  const sell = plan.steps.find((s) => s.kind === "sell");
  assert.deepEqual(sell?.cgRules, []);
  assert.equal(sell?.priority, "normal");
});
