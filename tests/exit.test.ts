import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildExitPlan,
  classifyZombie,
  computeAuditHash,
  buildAuditMemo,
  haircutBps,
  realizableUsdOf,
  type LadderQuoteInput,
} from "../src/core/exit.js";

const rung = (fraction: number, over: Partial<LadderQuoteInput> = {}): LadderQuoteInput => ({
  fraction,
  amountRaw: "1000",
  hasRoute: true,
  outUsd: 100 * fraction,
  executablePriceUsd: 0.1,
  priceImpactPct: 0.01,
  ...over,
});

// ------------------------------------------------------------- ladder -----

test("ladder: full position inside envelope -> single clip, maxSafe 1", () => {
  const plan = buildExitPlan([rung(0.25), rung(0.5), rung(1)], 0.1);
  assert.equal(plan.strategy, "single");
  assert.equal(plan.maxSafeFraction, 1);
  assert.deepEqual(plan.tranches, [1]);
  assert.equal(realizableUsdOf(plan), 100);
});

test("ladder: 100% too impactful, 50% safe -> two tranches of 50%", () => {
  const plan = buildExitPlan(
    [rung(0.25), rung(0.5), rung(1, { priceImpactPct: 0.12 })],
    0.1,
  );
  assert.equal(plan.strategy, "tranche");
  assert.equal(plan.maxSafeFraction, 0.5);
  assert.deepEqual(plan.tranches, [0.5, 0.5]);
});

test("ladder: only 25% safe -> four tranches of 25% summing to 1", () => {
  const plan = buildExitPlan(
    [rung(0.25), rung(0.5, { priceImpactPct: 0.09 }), rung(1, { priceImpactPct: 0.3 })],
    0.1,
  );
  assert.equal(plan.maxSafeFraction, 0.25);
  assert.equal(plan.tranches.length, 4);
  assert.ok(Math.abs(plan.tranches.reduce((s, x) => s + x, 0) - 1) < 1e-9);
});

test("ladder: deviation beyond 10% makes a rung unsafe even with low impact", () => {
  const plan = buildExitPlan(
    [rung(0.25), rung(0.5), rung(1, { executablePriceUsd: 0.08 })], // 20% below CG 0.10
    0.1,
  );
  assert.equal(plan.rungs.find((r) => r.fraction === 1)?.safe, false);
  assert.equal(plan.maxSafeFraction, 0.5);
});

test("ladder: no route anywhere -> no-safe-exit, realizable 0", () => {
  const dead: Partial<LadderQuoteInput> = {
    hasRoute: false,
    outUsd: null,
    executablePriceUsd: null,
    priceImpactPct: null,
  };
  const plan = buildExitPlan([rung(0.25, dead), rung(0.5, dead), rung(1, dead)], null);
  assert.equal(plan.strategy, "no-safe-exit");
  assert.equal(plan.maxSafeFraction, null);
  assert.equal(realizableUsdOf(plan), 0);
});

test("ladder: unknown impact is fail-closed (rung not safe)", () => {
  const plan = buildExitPlan([rung(1, { priceImpactPct: null })], 0.1);
  assert.equal(plan.rungs[0].safe, false);
  assert.equal(plan.strategy, "no-safe-exit");
});

// ------------------------------------------------------------- zombie -----

const zombieBase = {
  amountRaw: "5000",
  paperUsd: 0.01,
  realizableUsd: 0.008,
  accountFrozen: false,
  nonTransferable: false as boolean | null,
  rentThresholdUsd: 0.31, // ~0.00203928 SOL at ~$152
};

test("zombie: dust worth less than its rent -> candidate", () => {
  const r = classifyZombie(zombieBase);
  assert.equal(r.zombie, true);
});

test("zombie: value above rent threshold -> not a zombie", () => {
  const r = classifyZombie({ ...zombieBase, paperUsd: 5, realizableUsd: 4.8 });
  assert.equal(r.zombie, false);
});

test("zombie: no route (realisable 0) but large paper value -> trapped, NOT burned", () => {
  const r = classifyZombie({ ...zombieBase, paperUsd: 120, realizableUsd: 0 });
  assert.equal(r.zombie, false);
});

test("zombie: no price anywhere and no route -> worthless dust is a zombie", () => {
  const r = classifyZombie({ ...zombieBase, paperUsd: null, realizableUsd: 0 });
  assert.equal(r.zombie, true);
});

test("zombie: frozen account -> not a candidate", () => {
  assert.equal(classifyZombie({ ...zombieBase, accountFrozen: true }).zombie, false);
});

test("zombie: nonTransferable or unknown transferability -> not a candidate", () => {
  assert.equal(classifyZombie({ ...zombieBase, nonTransferable: true }).zombie, false);
  assert.equal(classifyZombie({ ...zombieBase, nonTransferable: null }).zombie, false);
});

test("zombie: unknown realisable value -> fail-closed", () => {
  assert.equal(classifyZombie({ ...zombieBase, realizableUsd: null }).zombie, false);
});

test("zombie: zero balance is the empty-account bucket", () => {
  assert.equal(classifyZombie({ ...zombieBase, amountRaw: "0" }).zombie, false);
});

// --------------------------------------------------------------- memo -----

test("memo: payload format is the compact LTG1 evidence string", () => {
  const memo = buildAuditMemo({
    auditHash: "0123456789abcdef",
    cgTimestamp: "2026-12-10T05:00:00.000Z",
    haircutBps: 732,
    verdict: "WARN",
  });
  assert.equal(memo, "LTG1|h=0123456789abcdef|cg=2026-12-10T05:00:00.000Z|hc=732|v=WARN");
});

test("memo: unknown haircut renders as na", () => {
  const memo = buildAuditMemo({
    auditHash: "aaaaaaaaaaaaaaaa",
    cgTimestamp: "2026-12-10T05:00:00.000Z",
    haircutBps: null,
    verdict: "UNEXITABLE",
  });
  assert.ok(memo.includes("|hc=na|"));
});

test("memo: audit hash is deterministic and input-sensitive", () => {
  const a = computeAuditHash({
    wallet: "W", mint: "M", ata: "A", amountRaw: "100", verdict: "ALLOW", score: 95,
  });
  const b = computeAuditHash({
    wallet: "W", mint: "M", ata: "A", amountRaw: "100", verdict: "ALLOW", score: 95,
  });
  const c = computeAuditHash({
    wallet: "W", mint: "M", ata: "A", amountRaw: "100", verdict: "BLOCK", score: 20,
  });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{16}$/);
});

// ------------------------------------------------------------ haircut -----

test("haircut: bps between paper and realisable, clamped", () => {
  assert.equal(haircutBps(100, 92.68), 732);
  assert.equal(haircutBps(100, 0), 10_000);
  assert.equal(haircutBps(100, 130), 0); // realisable above paper clamps to 0
  assert.equal(haircutBps(null, 5), null);
  assert.equal(haircutBps(0, 0), null);
});
