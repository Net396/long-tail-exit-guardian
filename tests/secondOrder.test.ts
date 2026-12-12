import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeSecondOrder,
  selectTrappedTopN,
  trappedUsd,
} from "../src/core/secondOrder.js";

const candle = (day: number, close: number) => ({
  ts: 1_700_000_000 + day * 86_400,
  open: close, high: close, low: close, close, volumeUsd: 100,
});

test("second-order: missed-exit cost from peak close", () => {
  const r = analyzeSecondOrder({
    candles: [candle(0, 1), candle(1, 2), candle(2, 0.5)],
    trades: [],
    uiAmount: 100,
    symbol: "Glow",
  });
  assert.equal(r.peakCloseUsd, 2);
  assert.equal(r.latestCloseUsd, 0.5);
  assert.equal(r.drawdownFromPeakPct, -0.75);
  assert.equal(r.missedExitUsd, 150);
  assert.match(r.missedExitSentence ?? "", /75\.0% below that peak/);
  assert.match(r.missedExitSentence ?? "", /\$150\.00 more/);
  assert.equal(r.trades, null);
});

test("second-order: at peak means zero missed-exit cost", () => {
  const r = analyzeSecondOrder({
    candles: [candle(0, 1), candle(1, 3)],
    trades: [],
    uiAmount: 10,
    symbol: "SOL",
  });
  assert.equal(r.missedExitUsd, 0);
  assert.match(r.missedExitSentence ?? "", /no missed-exit cost/);
});

test("second-order: empty candles fail closed to nulls", () => {
  const r = analyzeSecondOrder({ candles: [], trades: [], uiAmount: 5, symbol: null });
  assert.equal(r.candleDays, 0);
  assert.equal(r.missedExitUsd, null);
  assert.equal(r.missedExitSentence, null);
});

test("second-order: trade imbalance by USD volume", () => {
  const r = analyzeSecondOrder({
    candles: [candle(0, 1)],
    trades: [
      { kind: "buy", volumeUsd: 30, blockTimestamp: "2026-12-12T00:00:00Z" },
      { kind: "sell", volumeUsd: 10, blockTimestamp: "2026-12-12T01:00:00Z" },
      { kind: "sell", volumeUsd: null, blockTimestamp: null },
    ],
    uiAmount: 1,
    symbol: "X",
  });
  assert.equal(r.trades?.sampled, 3);
  assert.equal(r.trades?.buys, 1);
  assert.equal(r.trades?.sells, 2);
  assert.equal(r.trades?.imbalance, 0.5);
  assert.equal(r.trades?.windowFrom, "2026-12-12T00:00:00Z");
});

test("trapped: paper minus realisable, BLOCK without quote traps full paper", () => {
  assert.equal(trappedUsd({ positionUsd: 100, realizableUsd: 60, verdict: "WARN" }), 40);
  assert.equal(trappedUsd({ positionUsd: 100, realizableUsd: 120, verdict: "ALLOW" }), 0);
  assert.equal(trappedUsd({ positionUsd: 100, realizableUsd: null, verdict: "BLOCK" }), 100);
  assert.equal(trappedUsd({ positionUsd: 100, realizableUsd: null, verdict: "ALLOW" }), 0);
  assert.equal(trappedUsd({ positionUsd: null, realizableUsd: null, verdict: null }), 0);
});

test("trapped Top-3: only deep-audited with pool, largest first", () => {
  const mk = (paper: number, real: number | null, deep = true, pool = true) => ({
    positionUsd: paper, realizableUsd: real, deepAudited: deep,
    hasMainPool: pool, verdict: "WARN",
  });
  const idx = selectTrappedTopN([
    mk(100, 90),        // trapped 10
    mk(100, 0),         // trapped 100
    mk(1000, 0, false), // not deep-audited -> excluded
    mk(50, 10),         // trapped 40
    mk(80, 80),         // trapped 0 -> excluded
    mk(30, 5, true, false), // no pool -> excluded
  ]);
  assert.deepEqual(idx, [1, 3, 0]);
});
