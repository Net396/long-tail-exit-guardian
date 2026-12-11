/**
 * Signing-flow transaction assembly (Day 3) — UNSIGNED ONLY.
 *
 * Shared by the Next.js API routes and the agent tool layer. The server
 * assembles a fresh unsigned VersionedTransaction (fresh Jupiter quote +
 * fresh blockhash, SPL Memo audit evidence first), verifies it with
 * simulateTransaction, and returns base64. Signing happens exclusively in
 * the user's browser wallet; no private key ever reaches this code.
 */
import { loadConfig } from "../core/config.js";
import { SolanaReader } from "../core/solana.js";
import { JupiterClient } from "../core/jupiter.js";
import { buildAuditMemo, computeAuditHash } from "../core/exit.js";
import {
  buildRescueTransactions,
  composeSellTransaction,
  simulateTxBase64,
  type RescueAccount,
  type SimulationOutcome,
} from "../core/txbuild.js";

export interface SellTxRequest {
  wallet: string;
  mint: string;
  ata: string;
  amountRaw: string;
  decimals: number;
  verdict: string;
  score: number | null;
  haircutBps: number | null;
  /** CoinGecko evidence timestamp from the audit report (memo payload). */
  cgTimestamp: string;
  slippageBps?: number;
}

export interface UnsignedTxResult {
  txBase64: string;
  byteLength: number;
  memo: string | null;
  simulation: SimulationOutcome;
  source: string;
  /** Fresh quote facts the UI shows next to the sign button. */
  quote: { outUsd: number | null; priceImpactPct: number | null } | null;
}

/** Build + simulate an unsigned Jupiter sell transaction with memo evidence. */
export async function buildSellTx(req: SellTxRequest): Promise<UnsignedTxResult> {
  if (req.verdict === "BLOCK" || req.verdict === "UNEXITABLE") {
    throw new Error(`Refusing to build a sell transaction for a ${req.verdict} holding (safety lock).`);
  }
  const cfg = loadConfig();
  const sol = new SolanaReader(cfg);
  const jup = new JupiterClient(cfg);

  const fresh = await jup.quoteAmount(req.mint, req.amountRaw, req.decimals, req.slippageBps ?? 100);
  if (!fresh.hasRoute || !fresh.raw) {
    throw new Error("Jupiter has no route for this amount right now — nothing to sign (fail-closed).");
  }
  const memo = buildAuditMemo({
    auditHash: computeAuditHash({
      wallet: req.wallet,
      mint: req.mint,
      ata: req.ata,
      amountRaw: req.amountRaw,
      verdict: req.verdict,
      score: req.score,
    }),
    cgTimestamp: req.cgTimestamp,
    haircutBps: req.haircutBps,
    verdict: req.verdict,
  });

  let txBase64: string;
  let byteLength: number;
  let source: string;
  let embeddedMemo: string | null = memo;
  try {
    const { instructions, source: s } = await jup.buildSwapInstructions(fresh.raw, req.wallet);
    const composed = await composeSellTransaction(sol.connection, req.wallet, memo, instructions);
    txBase64 = composed.txBase64;
    byteLength = composed.byteLength;
    source = s;
  } catch {
    const built = await jup.buildSwapTransaction(fresh.raw, req.wallet);
    txBase64 = built.txBase64;
    byteLength = Buffer.from(txBase64, "base64").length;
    source = `${built.source} (fallback: memo not embedded)`;
    embeddedMemo = null;
  }
  const simulation = await simulateTxBase64(sol.connection, txBase64);
  return {
    txBase64,
    byteLength,
    memo: embeddedMemo,
    simulation,
    source: `${source} + solana-rpc:simulateTransaction`,
    quote: { outUsd: fresh.outUsd, priceImpactPct: fresh.priceImpactPct },
  };
}

export interface RescueTxResult {
  /** Candidates dropped because the account no longer exists on-chain
   *  (stale report — e.g. the owner already closed it). */
  droppedAccounts: string[];
  transactions: Array<{
    index: number;
    accounts: string[];
    memo: string;
    txBase64: string;
    byteLength: number;
    simulation: SimulationOutcome;
  }>;
  source: string;
}

/**
 * Rebuild rescue transactions with a fresh blockhash (the copies inside an
 * audit report go stale in ~60s) and simulate each before returning.
 */
export async function buildRescueTxs(
  wallet: string,
  candidates: RescueAccount[],
  cgTimestamp: string,
): Promise<RescueTxResult> {
  if (!candidates.length) throw new Error("No rescue candidates supplied.");
  if (candidates.length > 24) throw new Error("Rescue candidate cap is 24 accounts per run.");
  const cfg = loadConfig();
  const sol = new SolanaReader(cfg);
  // A report can go stale (active wallets close accounts themselves);
  // drop candidates whose account is gone instead of building a
  // transaction simulation would reject. Verified live 2026-12-11:
  // demo wallet's captured empty ATA had already been closed.
  const { PublicKey } = await import("@solana/web3.js");
  const infos = await sol.connection.getMultipleAccountsInfo(
    candidates.map((c) => new PublicKey(c.ata)),
  );
  const live = candidates.filter((_, i) => infos[i] !== null);
  const droppedAccounts = candidates.filter((_, i) => infos[i] === null).map((c) => c.ata);
  if (!live.length) throw new Error("All rescue candidates are already closed on-chain — nothing to build.");
  const built = await buildRescueTransactions(sol.connection, wallet, live, (group, index) =>
    buildAuditMemo({
      auditHash: computeAuditHash({
        wallet,
        mint: group.map((g) => g.mint).join(","),
        ata: group.map((g) => g.ata).join(","),
        amountRaw: group.map((g) => g.burnAmountRaw).join(","),
        verdict: "RESCUE",
        score: index,
      }),
      cgTimestamp,
      haircutBps: null,
      verdict: "RESCUE",
    }),
  );
  const transactions: RescueTxResult["transactions"] = [];
  for (const tx of built) {
    transactions.push({
      index: tx.index,
      accounts: tx.accounts.map((a) => a.ata),
      memo: tx.memo,
      txBase64: tx.txBase64,
      byteLength: tx.byteLength,
      simulation: await simulateTxBase64(sol.connection, tx.txBase64),
    });
  }
  return {
    droppedAccounts,
    transactions,
    source: "txbuild:buildRescueTransactions + solana-rpc:simulateTransaction",
  };
}
