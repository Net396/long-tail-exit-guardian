/**
 * Day 3 tests: strategy parsing, exit-plan orchestration over the real
 * Day-2 sample report, tool dispatch (injected deps), MCP protocol handler.
 * All offline.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseStrategy, buildExitPlanReport } from "../src/agent/planner.js";
import { TOOL_DEFINITIONS, callTool, type ToolDeps } from "../src/agent/tools.js";
import { handleMcpMessage } from "../src/mcp.js";
import type { AuditReport } from "../src/core/audit.js";

const sample = JSON.parse(
  readFileSync(new URL("../samples/sample-audit-day2.json", import.meta.url), "utf8"),
) as AuditReport;

// ------------------------------------------------------------ parseStrategy
test("parseStrategy: defaults when text is empty", () => {
  const s = parseStrategy("");
  assert.equal(s.maxPriceImpact, 0.05);
  assert.equal(s.includeRescue, true);
  assert.deepEqual(s.exclude, []);
});

test("parseStrategy: english slippage cap + exclusion", () => {
  const s = parseStrategy("slippage cap 3%, don't touch JUP");
  assert.equal(s.maxPriceImpact, 0.03);
  assert.deepEqual(s.exclude, ["JUP"]);
});

test("parseStrategy: chinese 滑点上限 + 别动 + 不要救援", () => {
  const s = parseStrategy("滑点上限 2%，别动 Glow，不要救援");
  assert.equal(s.maxPriceImpact, 0.02);
  assert.deepEqual(s.exclude, ["GLOW"]);
  assert.equal(s.includeRescue, false);
});

test("parseStrategy: min USD + only ALLOW", () => {
  const s = parseStrategy("only ALLOW, min $10");
  assert.deepEqual(s.allowedVerdicts, ["ALLOW"]);
  assert.equal(s.minPositionUsd, 10);
});

// ------------------------------------------------------- buildExitPlanReport
test("plan over Day-2 sample: rescue first, sells ordered, BLOCK never sells", () => {
  const plan = buildExitPlanReport(sample, parseStrategy("slippage cap 5%"));
  assert.equal(plan.steps[0].kind, "rescue");
  assert.ok((plan.steps[0].expectedSol ?? 0) > 0);
  const sells = plan.steps.filter((s) => s.kind === "sell");
  assert.ok(sells.length >= 3, `expected >=3 sell steps, got ${sells.length}`);
  for (const s of sells) assert.ok(s.verdict === "ALLOW" || s.verdict === "WARN");
  const usds = sells.map((s) => s.expectedUsd ?? 0);
  assert.deepEqual(usds, [...usds].sort((a, b) => b - a), "sells sorted by expected USD desc");
  // Lucia is BLOCK with $0.62 paper — must be skipped, never a sell step.
  assert.ok(!sells.some((s) => s.symbol === "Lucia"));
  assert.ok(plan.skipped.some((s) => s.symbol === "Lucia" && /BLOCK/.test(s.reason)));
  // Zombies go to rescue, not market sells.
  assert.ok(!sells.some((s) => s.symbol === "NEWSCUM"));
  assert.ok(plan.totals.expectedUsd > 190);
  assert.ok(plan.reasoningChain.length >= 3);
});

test("plan: excluded symbol is skipped with reason", () => {
  const plan = buildExitPlanReport(sample, parseStrategy("don't touch Glow"));
  assert.ok(!plan.steps.some((s) => s.symbol === "Glow"));
  assert.ok(plan.skipped.some((s) => s.symbol === "Glow" && /Excluded/.test(s.reason)));
});

test("plan: ultra-tight impact cap fails closed (no unsafe sells)", () => {
  const plan = buildExitPlanReport(sample, parseStrategy("slippage cap 0.01%"));
  for (const s of plan.steps.filter((x) => x.kind === "sell")) {
    // Any surviving sell must have a rung inside the cap — Glow (7% impact) cannot.
    assert.notEqual(s.symbol, "Glow");
  }
  assert.ok(plan.skipped.some((s) => s.symbol === "Glow"));
});

test("plan: rescue disabled removes the rescue step", () => {
  const plan = buildExitPlanReport(sample, parseStrategy("no rescue"));
  assert.equal(plan.totals.rescueSteps, 0);
});

// ------------------------------------------------------------------- tools
const fakeDeps: ToolDeps = {
  audit: async () => sample,
  sellTx: async () => {
    throw new Error("should not be called in this test");
  },
  rescueTxs: async () => ({ droppedAccounts: [], transactions: [], source: "fake" }),
};

test("tools: definitions are the three guardian tools with schemas", () => {
  assert.deepEqual(
    TOOL_DEFINITIONS.map((t) => t.name),
    ["audit_wallet_exit", "simulate_exit_route", "build_rescue_plan"],
  );
  for (const t of TOOL_DEFINITIONS) assert.equal(t.inputSchema.type, "object");
});

test("tools: audit_wallet_exit with strategy returns report + plan", async () => {
  const r = (await callTool(
    "audit_wallet_exit",
    { wallet: sample.wallet, strategy: "slippage cap 3%" },
    fakeDeps,
  )) as { report: AuditReport; exitPlan: unknown };
  assert.equal(r.report.wallet, sample.wallet);
  assert.ok(r.exitPlan);
});

test("tools: unknown tool and missing args throw", async () => {
  await assert.rejects(() => callTool("nope", {}, fakeDeps), /Unknown tool/);
  await assert.rejects(() => callTool("audit_wallet_exit", {}, fakeDeps), /wallet/);
  await assert.rejects(
    () => callTool("build_rescue_plan", { wallet: "x", candidates: [], cgTimestamp: "t" }, fakeDeps),
    /candidates/,
  );
});

// --------------------------------------------------------------------- mcp
test("mcp: initialize + tools/list + ping", async () => {
  const init = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal((init?.result as any).serverInfo.name, "longtail-exit-guardian");
  const list = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal((list?.result as any).tools.length, 3);
  const ping = await handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "ping" });
  assert.deepEqual(ping?.result, {});
  const notif = await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notif, null);
});

test("mcp: tools/call routes and wraps errors as isError", async () => {
  const ok = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "audit_wallet_exit", arguments: { wallet: sample.wallet } },
    },
    (name, args) => callTool(name, args, fakeDeps),
  );
  assert.equal((ok?.result as any).isError, false);
  const bad = await handleMcpMessage(
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope", arguments: {} } },
    (name, args) => callTool(name, args, fakeDeps),
  );
  assert.equal((bad?.result as any).isError, true);
  const unknown = await handleMcpMessage({ jsonrpc: "2.0", id: 6, method: "bogus" });
  assert.equal(unknown?.error?.code, -32601);
});
