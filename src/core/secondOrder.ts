/**
 * Day 4 second-order CoinGecko data: for the Top-3 trapped holdings only,
 * pool OHLCV (missed-exit cost) + recent trades (buy/sell imbalance).
 * Pure functions over already-fetched data — deterministic, offline-testable.
 * Every number here is computed from the report's own fetched evidence;
 * nothing is estimated or invented (DESIGN §3.4).
 */

export interface OhlcvCandle {
  /** Unix seconds. */
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

export interface PoolTrade {
  kind: "buy" | "sell" | string;
  volumeUsd: number | null;
  blockTimestamp: string | null;
}

export interface SecondOrder {
  /** Days of daily candles actually returned. */
  candleDays: number;
  latestCloseUsd: number | null;
  /** Highest daily close in the window and when it happened. */
  peakCloseUsd: number | null;
  peakAt: string | null;
  /** (latest - peak) / peak, <= 0 when below peak. */
  drawdownFromPeakPct: number | null;
  /** uiAmount * (peak - latest): what exiting at the window peak would
   *  have realised over exiting at the latest close. Null when unknown. */
  missedExitUsd: number | null;
  /** One deterministic sentence for the panel / agent narration. */
  missedExitSentence: string | null;
  trades: {
    sampled: number;
    buys: number;
    sells: number;
    buyVolumeUsd: number;
    sellVolumeUsd: number;
    /** (buyVol - sellVol) / (buyVol + sellVol) in [-1, 1]; null if no volume. */
    imbalance: number | null;
    windowFrom: string | null;
    windowTo: string | null;
  } | null;
}

export function analyzeSecondOrder(input: {
  candles: OhlcvCandle[];
  trades: PoolTrade[];
  uiAmount: number | null;
  symbol: string | null;
}): SecondOrder {
  const candles = [...input.candles]
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.ts - b.ts);
  const latest = candles.length ? candles[candles.length - 1] : null;
  let peak: OhlcvCandle | null = null;
  for (const c of candles) if (!peak || c.close > peak.close) peak = c;

  const drawdown =
    latest && peak && peak.close > 0 ? (latest.close - peak.close) / peak.close : null;
  const missedExitUsd =
    latest && peak && input.uiAmount !== null && peak.close > latest.close
      ? input.uiAmount * (peak.close - latest.close)
      : latest && peak
        ? 0
        : null;
  const sym = input.symbol ?? "This holding";
  const missedExitSentence =
    latest && peak && drawdown !== null && missedExitUsd !== null
      ? missedExitUsd > 0
        ? `${sym} peaked at $${peak.close.toPrecision(4)} on ${new Date(peak.ts * 1000).toISOString().slice(0, 10)} and is now ${(Math.abs(drawdown) * 100).toFixed(1)}% below that peak — exiting this position at the peak would have realised $${missedExitUsd.toFixed(2)} more than exiting at the latest close.`
        : `${sym} is at its ${candles.length}-day peak close — no missed-exit cost in this window.`
      : null;

  let trades: SecondOrder["trades"] = null;
  if (input.trades.length) {
    let buys = 0, sells = 0, buyVolumeUsd = 0, sellVolumeUsd = 0;
    const stamps: string[] = [];
    for (const t of input.trades) {
      if (t.blockTimestamp) stamps.push(t.blockTimestamp);
      if (t.kind === "buy") { buys++; buyVolumeUsd += t.volumeUsd ?? 0; }
      else if (t.kind === "sell") { sells++; sellVolumeUsd += t.volumeUsd ?? 0; }
    }
    const total = buyVolumeUsd + sellVolumeUsd;
    stamps.sort();
    trades = {
      sampled: input.trades.length,
      buys,
      sells,
      buyVolumeUsd,
      sellVolumeUsd,
      imbalance: total > 0 ? (buyVolumeUsd - sellVolumeUsd) / total : null,
      windowFrom: stamps[0] ?? null,
      windowTo: stamps[stamps.length - 1] ?? null,
    };
  }

  return {
    candleDays: candles.length,
    latestCloseUsd: latest?.close ?? null,
    peakCloseUsd: peak?.close ?? null,
    peakAt: peak ? new Date(peak.ts * 1000).toISOString() : null,
    drawdownFromPeakPct: drawdown,
    missedExitUsd,
    missedExitSentence,
    trades,
  };
}

/** Trapped value of a holding: paper value that a full exit cannot realise.
 *  UNEXITABLE/BLOCK holdings with no realisable quote trap their full paper
 *  value; zombies trap only their (tiny) paper value. */
export function trappedUsd(h: {
  positionUsd: number | null;
  realizableUsd: number | null;
  verdict: string | null;
}): number {
  const paper = h.positionUsd ?? 0;
  if (paper <= 0) return 0;
  if (h.realizableUsd === null) {
    return h.verdict === "BLOCK" || h.verdict === "UNEXITABLE" ? paper : 0;
  }
  return Math.max(0, paper - h.realizableUsd);
}

/** Indices of the Top-N trapped holdings (deep-audited, with a main pool),
 *  largest trapped USD first. Ties keep report order. */
export function selectTrappedTopN<T extends {
  positionUsd: number | null;
  realizableUsd: number | null;
  deepAudited: boolean;
  hasMainPool: boolean;
  verdict: string | null;
}>(holdings: T[], n = 3): number[] {
  return holdings
    .map((h, i) => ({ i, trapped: trappedUsd(h), eligible: h.deepAudited && h.hasMainPool }))
    .filter((x) => x.eligible && x.trapped > 0)
    .sort((a, b) => b.trapped - a.trapped || a.i - b.i)
    .slice(0, n)
    .map((x) => x.i);
}
