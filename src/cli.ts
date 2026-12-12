/**
 * TailScout CLI — Day-1 verification entry point.
 *   npm run scan -- <walletAddress> [--out <file>] [--limit <n>]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { auditWallet } from "./core/audit.js";

async function main() {
  const [cmd, wallet, ...rest] = process.argv.slice(2);
  if (cmd !== "scan" || !wallet) {
    console.error("Usage: npm run scan -- <walletAddress> [--out <file>] [--limit <n>]");
    process.exit(2);
  }
  let out: string | null = null;
  let limit = 12;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--out") out = rest[++i];
    if (rest[i] === "--limit") limit = Number(rest[++i] ?? limit);
  }

  console.error(`[tailscout] auditing ${wallet} …`);
  const report = await auditWallet(wallet, { maxDetailed: limit });

  const s = report.summary;
  console.log(`\n=== ${report.product} — ${report.attribution} ===`);
  console.log(`Wallet:        ${report.wallet}`);
  console.log(`Data mode:     ${report.dataMode}`);
  console.log(`Token accounts:${s.tokenAccounts}  non-empty:${s.nonEmptyHoldings}  deep-audited:${s.deepAudited}`);
  console.log(`Empty accounts:${s.emptyAccounts}  reclaimable rent: ${s.rentReclaimableSol.toFixed(5)} SOL`);
  console.log(`Paper NAV:     $${(s.paperNavUsd ?? 0).toFixed(2)}  ->  Realizable Exit Value: $${(s.realizableExitValueUsd ?? 0).toFixed(2)}  (liquidity haircut ${s.liquidityHaircutBps ?? "n/a"} bps)`);
  console.log(`Zombies:       ${s.zombieAccounts}  Rescue txs built: ${s.rescueTransactions}`);
  console.log(`Trapped:       $${(s.trappedUsd ?? 0).toFixed(2)}  CG-listed holdings: ${s.listedOnCoinGecko ?? 0}  second-order (Top-3 trapped): ${s.secondOrderHoldings ?? 0}`);
  console.log(`Verdicts:      ALLOW ${s.verdictCounts.ALLOW} · WARN ${s.verdictCounts.WARN} · BLOCK ${s.verdictCounts.BLOCK} · UNEXITABLE ${s.verdictCounts.UNEXITABLE}\n`);
  for (const h of report.holdings) {
    const r = h.result;
    const line = r
      ? `[${r.verdict.padEnd(10)} ${String(r.score).padStart(3)}]`
      : "[price-only ]";
    console.log(
      `${line} ${(h.symbol ?? "?").padEnd(10)} ${h.mint.slice(0, 8)}…  pos=$${(h.positionUsd ?? 0).toFixed(2)}` +
        (r?.deductions.length ? `  — ${r.deductions.map((d) => `${d.rule}(-${d.points})`).join(", ")}` : ""),
    );
    if (h.exitPlan) {
      const p = h.exitPlan;
      console.log(
        `             ladder: maxSafe=${p.maxSafeFraction !== null ? `${p.maxSafeFraction * 100}%` : "none"}` +
          `  strategy=${p.strategy}  tranches=[${p.tranches.map((x) => `${x * 100}%`).join(", ")}]` +
          `  realizable=$${h.realizableUsd !== null ? h.realizableUsd.toFixed(4) : "n/a"}  haircut=${h.haircutBps ?? "n/a"}bps`,
      );
    }
    if (h.zombie?.zombie) console.log(`             ZOMBIE -> rescue candidate (burn + close)`);
    if (h.secondOrder?.missedExitSentence) console.log(`             📉 ${h.secondOrder.missedExitSentence}`);
    if (h.sellSimulation) {
      console.log(
        `             sell-sim: ${h.sellSimulation.status}` +
          (h.sellSimulation.trapSignals.length ? `  traps: ${h.sellSimulation.trapSignals.join("; ")}` : "") +
          (h.sellSimulation.err ? `  err=${h.sellSimulation.err}` : ""),
      );
    }
  }
  if (report.rescuePlan) {
    const rp = report.rescuePlan;
    console.log(
      `\nRescue plan: ${rp.candidates.length} accounts (${rp.candidates.filter((c) => c.kind === "zombie").length} zombie + ${rp.candidates.filter((c) => c.kind === "empty").length} empty), ` +
        `${rp.transactions.length} unsigned tx(s), total rent ${(rp.totalRentSol).toFixed(5)} SOL`,
    );
    for (const tx of rp.transactions) {
      console.log(
        `  tx#${tx.index}: ${tx.accounts.length} accounts, ${tx.byteLength}B, memo="${tx.memo}", simulation ${tx.simulation.ok ? "OK" : `FAILED err=${tx.simulation.err}`}`,
      );
    }
  }

  const target = out
    ? resolve(out)
    : resolve("output", `audit-${wallet.slice(0, 8)}-${Date.now()}.json`);
  mkdirSync(resolve(target, ".."), { recursive: true });
  writeFileSync(target, JSON.stringify(report, null, 2));
  console.log(`\nFull JSON report -> ${target}`);
}

main().catch((e) => {
  console.error("[tailscout] FAILED:", e);
  process.exit(1);
});
