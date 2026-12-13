/**
 * Generate a REAL MCP call trace for the README evidence block:
 * an agent calling audit_wallet_exit -> simulate_exit_route (BLOCK refused)
 * -> build_rescue_plan against a live public wallet, via the same JSON-RPC
 * handler the stdio MCP server uses. Output: samples/mcp-trace.txt.
 * Read-only / unsigned-only, like every tool.
 */
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { handleMcpMessage } from "../src/mcp.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WALLET = "GFA9Qgi6GWzN1aXUFoa28TLF6gqFVUrWwjLVtZRYkADF"; // high-haircut demo wallet
let id = 0;

async function call(name: string, args: Record<string, unknown>): Promise<any> {
  const res = await handleMcpMessage({
    jsonrpc: "2.0", id: ++id, method: "tools/call",
    params: { name, arguments: args },
  });
  const content = (res?.result as any)?.content?.[0]?.text ?? "";
  if ((res?.result as any)?.isError) return { __error: content };
  return JSON.parse(content);
}

async function main() {
  const lines: string[] = [];
  const at = new Date().toISOString();
  lines.push(`# Real MCP trace — ${at} — wallet ${WALLET.slice(0, 4)}…${WALLET.slice(-4)} (public demo wallet, live data)`);

  const audit = await call("audit_wallet_exit", {
    wallet: WALLET, maxDetailed: 8,
    strategy: "slippage cap 3%, rescue the zombies",
  });
  const r = audit.report;
  const s = r.summary;
  lines.push(
    `audit_wallet_exit -> paper $${s.paperNavUsd.toFixed(2)} -> realizable $${s.realizableExitValueUsd.toFixed(2)} ` +
    `(haircut ${s.liquidityHaircutBps} bps), verdicts ALLOW ${s.verdictCounts.ALLOW}/WARN ${s.verdictCounts.WARN}/` +
    `BLOCK ${s.verdictCounts.BLOCK}, dataMode ${r.dataMode}`,
  );
  for (const step of audit.exitPlan?.steps ?? []) {
    lines.push(
      `  plan ${step.order}. ${step.kind}${step.symbol ? " " + step.symbol : ""} [${step.verdict}]` +
      `${step.priority === "URGENT_DECAY" ? " URGENT_DECAY" : ""}` +
      `${step.cgRules?.length ? " cgRules=" + step.cgRules.join("+") : ""}` +
      (step.kind === "sell"
        ? ` clips=[${step.tranches.map((t: number) => Math.round(t * 100) + "%").join(",")}] expected $${step.expectedUsd?.toFixed(2)}`
        : ` reclaims ${step.expectedSol?.toFixed(6)} SOL`),
    );
    const cgLine = step.reasoning.find((x: string) => x.startsWith("CoinGecko rule"));
    if (cgLine) lines.push(`    ${cgLine}`);
  }

  const blocked = r.holdings.find((h: any) => h.result?.verdict === "BLOCK");
  if (blocked) {
    const sim = await call("simulate_exit_route", {
      wallet: WALLET, mint: blocked.mint, ata: blocked.ata,
      amountRaw: blocked.amountRaw, decimals: blocked.decimals,
      verdict: "BLOCK", score: blocked.result.score,
      haircutBps: blocked.haircutBps, cgTimestamp: r.generatedAt,
    });
    lines.push(
      `simulate_exit_route(${blocked.symbol}, ${blocked.program}) -> REFUSED: ${sim.__error ?? "unexpected success"}`,
    );
    const trap = (blocked.result.deductions ?? []).map((d: any) => d.rule).filter(Boolean);
    if (trap.length) lines.push(`  BLOCK deductions: ${trap.join(", ")}`);
  }

  const candidates = r.rescuePlan?.candidates ?? [];
  if (candidates.length) {
    const rescue = await call("build_rescue_plan", {
      wallet: WALLET, candidates, cgTimestamp: r.generatedAt,
    });
    const txs = rescue.transactions ?? rescue.txs ?? [];
    lines.push(
      `build_rescue_plan(${candidates.length} candidates) -> ${txs.length} unsigned tx(s), ` +
      `simulation ${txs.map((t: any) => (t.simulation?.ok ? "ok" : "FAILED")).join("/")}, ` +
      `memo ${txs[0]?.memo ?? "n/a"}`,
    );
  } else {
    lines.push("build_rescue_plan -> no rescue candidates in this wallet right now (honest empty).");
  }

  const out = lines.join("\n") + "\n";
  writeFileSync(resolve(ROOT, "samples/mcp-trace.txt"), out);
  console.log(out);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
