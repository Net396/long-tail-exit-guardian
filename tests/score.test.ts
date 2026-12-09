import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreHolding, type HoldingEvidence } from "../src/core/score.js";

const healthy: HoldingEvidence = {
  mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  uiAmount: 100,
  positionUsd: 100,
  cgPriceUsd: 1.0,
  mainPoolReserveUsd: 5_000_000,
  jupiterHasRoute: true,
  jupiterExecutablePriceUsd: 0.999,
  jupiterPriceImpactPct: 0.001,
  mintFound: true,
  mintAuthority: null,
  freezeAuthority: null,
  accountFrozen: false,
  isToken2022: false,
  extensions: null,
  top1Share: 0.05,
  top10Share: 0.3,
};

test("healthy holding -> ALLOW with score >= 80", () => {
  const r = scoreHolding(healthy);
  assert.equal(r.verdict, "ALLOW");
  assert.ok(r.score >= 80, `score=${r.score}`);
  assert.equal(r.deductions.length, 0);
});

test("active mint authority deducts and warns", () => {
  const r = scoreHolding({ ...healthy, mintAuthority: "Auth111111111111111111111111111111111111111" });
  assert.ok(r.deductions.some((d) => d.rule === "mint_authority_active" && d.points === 20));
  assert.equal(r.score, 80);
});

test("nonTransferable -> UNEXITABLE regardless of everything else", () => {
  const r = scoreHolding({
    ...healthy,
    isToken2022: true,
    extensions: {
      transferFeeBps: 0,
      transferFeeMaxRaw: "0",
      permanentDelegate: null,
      nonTransferable: true,
      transferHookProgram: null,
      defaultAccountFrozen: false,
      mintCloseAuthority: null,
    },
  });
  assert.equal(r.verdict, "UNEXITABLE");
  assert.equal(r.score, 0);
});

test("no pool and no route -> UNEXITABLE (fail-closed)", () => {
  const r = scoreHolding({ ...healthy, jupiterHasRoute: false, mainPoolReserveUsd: null, cgPriceUsd: null });
  assert.equal(r.verdict, "UNEXITABLE");
});

test("severe price deviation hard-blocks even a high score", () => {
  const r = scoreHolding({ ...healthy, jupiterExecutablePriceUsd: 0.85 }); // 15% below fair price
  assert.equal(r.verdict, "BLOCK");
  assert.ok(r.deductions.some((d) => d.rule === "price_deviation_severe"));
});

test("frozen account -> UNEXITABLE", () => {
  const r = scoreHolding({ ...healthy, accountFrozen: true });
  assert.equal(r.verdict, "UNEXITABLE");
});

test("position dwarfing the pool is heavily penalised", () => {
  const r = scoreHolding({ ...healthy, positionUsd: 6000, mainPoolReserveUsd: 10000 });
  assert.ok(r.deductions.some((d) => d.rule === "position_dwarfs_pool"));
  assert.ok(r.score <= 70);
});
