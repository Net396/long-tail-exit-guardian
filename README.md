# Long-Tail Exit & Wallet Guardian

**Phantom shows your paper balance. We show — and rescue — what you can actually exit.**

*Powered by CoinGecko API*

Built for the Superteam Earn × CoinGecko Hackathon — *Long Tail: AI Agents with
CoinGecko Data*. Entry owner: a real person (the author). AI tools assisted
development, as the hackathon rules allow.


## Verify in 30 seconds

**[🎬 3-minute demo video](https://youtu.be/k74NzJNyRq4)** ·
**Run it locally in one command** (below) — three preset wallets load instantly,
no wallet connection needed.

> **Rescue transactions are simulate-verified, not sent:** rescue plans are
> assembled as unsigned transactions and checked with Solana
> `simulateTransaction` before any signing (see the real MCP trace in
> `samples/mcp-trace.txt`: `build_rescue_plan -> 1 unsigned tx(s), simulation
> ok`, with SPL Memo audit hash). Signing happens in the user's own Phantom
> wallet; the server never sees a private key.

Three preset **real public wallets** (captured live audits, CoinGecko Analyst
`pro` mode, 2026-12-12; instant in the demo, re-scannable live):

| Wallet | Paper NAV → Realizable | Haircut | BLOCK traps | Rescue rent | CG missed-exit cost | DEX-only (deep-audited) |
|---|---|---|---|---|---|---|
| 🟢 Healthy | $18,527.67 → $18,421.85 | 57 bps | 7 | 0.002263 SOL | $6,602.66 | 7/8 |
| 🟠 High-haircut | $1,316.76 → $1,160.26 | 1188 bps | 3 | 0.000754 SOL | $124.77 | 9/12 |
| 🧟 Zombie-trap | $67.16 → $66.20 | 143 bps | 3 | 0.018107 SOL (24 accounts) | $0.00 | 11/12 |

CoinGecko telemetry **drives** the agent plan (hard rules, not decoration):
`URGENT_DECAY` (30d buy/sell ratio < 0.5 + DEX-only → planned first, clips
≤25%), `CG_VOLUME_CAP` (one clip ≤ 5% of the pool's CoinGecko 24h volume),
`CG_DRAWDOWN` (>50% below 30d peak). Real MCP trace, live data
(full file: `samples/mcp-trace.txt`):

```text
# Real MCP trace — 2026-12-13T04:56:11.789Z — wallet GFA9…kADF (public demo wallet, live data)
audit_wallet_exit -> paper $1230.61 -> realizable $1041.27 (haircut 1539 bps), verdicts ALLOW 2/WARN 3/BLOCK 3, dataMode pro
  plan 1. rescue [RESCUE] reclaims 0.002263 SOL
  plan 2. sell 🔪 [WARN] URGENT_DECAY cgRules=URGENT_DECAY+CG_VOLUME_CAP clips=[10%,10%,10%,10%,10%,10%,10%,10%,10%,10%] expected $144.36
    CoinGecko rule URGENT_DECAY: cg_buy_sell_ratio 0.11 (< 0.5) and DEX-only (no CoinGecko main-site listing, no CEX escape) -> planned first, clips capped at 25% (forced tranches).
  plan 3. sell POINTLESS [ALLOW] clips=[50%,50%] expected $79.02
  plan 4. sell Rocky [WARN] cgRules=CG_VOLUME_CAP clips=[10%,10%,10%,10%,10%,10%,10%,10%,10%,10%] expected $64.07
    CoinGecko rule CG_VOLUME_CAP: one clip ($33.82) would exceed 5% of the main pool's CoinGecko 24h volume ($3.85) -> clip fraction cut to 10% (floor: pool volume is so thin even a 10% clip exceeds the cap).
  plan 5. sell BTC [ALLOW] clips=[100%] expected $13.48
simulate_exit_route(Glow, token-2022) -> REFUSED: Refusing to build a sell transaction for a BLOCK holding (safety lock).
  BLOCK deductions: position_notable_vs_pool, price_deviation_severe, price_impact_high
build_rescue_plan(3 candidates) -> 1 unsigned tx(s), simulation ok, memo LTG1|h=db8678ea1c292985|cg=2026-12-13T04:56:42.163Z|hc=na|v=RESCUE
```

Typecheck: 0 errors · Tests: 50/50 passed · Clean-room CLI mainnet scan
verified (CoinGecko Analyst Pro) · Powered by CoinGecko API

---

## The problem

On Solana, buying a long-tail token takes one click. **Exiting** is where people
get hurt: the pool is too thin to absorb your position, the aggregator's
executable price is 8% below the chart price, the mint authority was never
renounced, a Token-2022 extension lets a delegate move your tokens, your wallet
is full of dead "zombie" positions whose rent is worth more than the tokens —
or there is simply **no route out at all**. Charts show you a price; nobody
shows you your *exit*.

## What the Guardian does

Give it any Solana wallet address. The first screen is the wallet-level truth:

> **Paper NAV → Realizable Exit Value** — a liquidity-haircut waterfall that
> prices every position at what Jupiter can actually pay for *your full size*,
> cross-checked against the CoinGecko fair price. The gap is your trapped money.

Then, per holding (SPL + Token-2022), a deterministic, fully traceable audit:

| Check | How |
|---|---|
| **Pool capacity** | Your position's USD value vs. the main pool's reserves (CoinGecko Onchain) |
| **Executable price** | Jupiter quote for your *full* position vs. CoinGecko fair price → deviation %; plus a 25% / 50% / 100% exit ladder → best single-shot exit fraction + tranche plan |
| **Authority traps** | `mintAuthority` / `freezeAuthority` read straight from the mint account |
| **Token-2022 traps** | transferFee (with rate), permanentDelegate, nonTransferable, transferHook, defaultAccountState — parsed from mint extensions |
| **Holder concentration** | Top-1 / Top-10 share via `getTokenLargestAccounts` (labelled an upper bound — pool accounts included) |
| **CoinGecko listing** | Every holding labelled CG-listed (has a main-site coin page / CEX off-ramp) or DEX-only, from the batch response's `coingecko_coin_id` |
| **Second-order evidence** | For the top-3 trapped positions: 30-day OHLCV drawdown + **missed-exit cost** (your size × peak-to-now), and recent-trades buy/sell imbalance |
| **Zombie & rent rescue** | Empty ATAs + non-zero zombie positions (realizable value below the rent locked in the account) → batched BurnChecked + CloseAccount rescue |

Every holding gets an **Exit Safety Score (0–100)** and a verdict —
`ALLOW` / `WARN` / `BLOCK` / `UNEXITABLE` — as the execution safety lock, with
a deduction list where **every number traces to its source endpoint / RPC
method and timestamp**. No pool and no route? The verdict is `UNEXITABLE`, not
a guess (**fail-closed** everywhere: missing data ⇒ `unknown` + conservative
verdict, never a crash, never an invented number).

### Action loop (your wallet signs, the server never sees a key)

1. **Safe Exit** — Jupiter swap assembled server-side as an *unsigned*
   transaction, always preceded by `simulateTransaction` (honeypot / frozen /
   hook traps surface before you sign), then signed in your browser by Phantom.
2. **Rescue** — batched burn/close of zombie + empty accounts (6–8 accounts per
   transaction, SPL + Token-2022), rent back to your wallet.
3. **On-chain evidence** — every sell/rescue transaction carries an SPL Memo:
   `auditHash|cg_ts|haircut_bps|verdict`, so the audit that justified the trade
   is visible on Solscan forever.

### Agent layer

A planning layer turns a plain-language strategy ("slippage cap 3%, don't touch
JUP, rescue the zombies") into an ordered Exit Plan with a reasoning chain —
deterministically; numbers are copied only from the audit report, never
generated. The same engine is exposed as three MCP tools
(`audit_wallet_exit`, `simulate_exit_route`, `build_rescue_plan`) via
`npm run mcp`, so other agents can call the Guardian.

## Try it in 10 seconds (no wallet needed)

Three preset demo wallets — **real public addresses, each scan-verified with
this project's own CLI on 2026-12-12** (traits recorded in
`src/core/demoWallets.ts`, captured reports in `samples/demo-*.json`) — load
instantly in the panel; any of them (or any wallet) can also be re-scanned live:

| Preset | Wallet | Verified story (2026-12-12 capture) |
|---|---|---|
| 🟢 Healthy | `3EKX2bfqj6hKNeM4yMxEDMZB4vGB9RmQcdovgQZb7GGQ` | Paper $18,527.67 → Realizable $18,421.85 (57 bps haircut); SOL position ALLOW 100/100 |
| 🟠 High-haircut | `GFA9Qgi6GWzN1aXUFoa28TLF6gqFVUrWwjLVtZRYkADF` | Paper $1,316.76 → $1,160.26 (1188 bps), $156.50 trapped; Glow (Token-2022) BLOCK, $123.28 missed-exit cost |
| 🧟 Zombie-trap | `HuAThhGVYLiPX8bNqvnC2crW9S5xkBW9DQQ9xxWC4Zrr` | 102 accounts, 85 empty ATAs locking 0.06413 SOL; rescue = 4 unsigned transactions, simulate-verified |

## Quickstart

Requires Node ≥ 20 (developed on Node 24 / npm 10).

```bash
npm install
cp .env.example .env        # add your CoinGecko API key (see below)
npm test                    # 50 offline tests, no network, no key needed
npm run typecheck

# Web panel (waterfall, audit table, agent plan, Phantom signing flows)
npm run build && npm run start        # http://localhost:3000
# …or for development: npm run dev

# CLI audit of any wallet (console summary + full JSON report in output/)
npm run scan -- GFA9Qgi6GWzN1aXUFoa28TLF6gqFVUrWwjLVtZRYkADF --limit 6

# MCP server (stdio) for other agents
npm run mcp
```

**Keys.** Set `COINGECKO_API_KEY` + `COINGECKO_KEY_TYPE=pro` (Analyst/Pro) or
`=demo` in `.env`. No key? Leave it empty: the client falls back to the public
GeckoTerminal API (CoinGecko's own DEX product, same dataset) so the full flow
still runs; the shipped product runs on the CoinGecko API with a key.
`SOLANA_RPC_URL` defaults to public mainnet RPC (works, but slow/rate-limited —
a live deep scan takes ~40 s; any provider URL can be dropped in).
Secrets live only in `.env` (git-ignored) — never in code, logs, or this README.

## How CoinGecko API is used

CoinGecko is the discovery layer and half the scoring evidence — this product
does not exist without it. Client: `src/core/coingecko.ts` (dual-mode: Demo key
→ `api.coingecko.com` + `x-cg-demo-api-key`; Analyst/Pro key →
`pro-api.coingecko.com` + `x-cg-pro-api-key`; 30–60 s cache, 429 backoff).
All endpoints below were live-verified with an Analyst key on 2026-12-12.

Onchain endpoints (network = `solana`):

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/tokens/multi/{addresses}` | Batch token info + USD fair price + `coingecko_coin_id` (main-site listing) for every holding — path-style, verified live (the query-style form 404s on the Pro domain) |
| `GET /onchain/networks/solana/tokens/{address}` | Per-token info (keyless fallback path) |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Main-pool selection + reserve depth → pool-capacity ratio |
| `GET /onchain/networks/solana/pools/{address}/ohlcv/day` | Top-3 trapped positions: 30-day drawdown + missed-exit cost |
| `GET /onchain/networks/solana/pools/{address}/trades` | Top-3 trapped positions: buy/sell count + volume imbalance |

Solana JSON-RPC (read-only in the audit): `getParsedTokenAccountsByOwner`
(both token programs), `getAccountInfo` (mint + Token-2022 extensions via
`@solana/spl-token`), `getTokenLargestAccounts`,
`getMinimumBalanceForRentExemption`, `simulateTransaction`.
Jupiter public lite API (`lite-api.jup.ag/swap/v1`, quote + swap-instructions)
provides executable prices and unsigned swap assembly.

*Powered by CoinGecko API.*

## Scoring (transparent rules)

Score starts at 100; deductions (each emitted with evidence):
mint authority active −20 · freeze authority active −15 · permanent delegate
−25 (hard BLOCK) · transfer hook −10 · transfer fee >10% −20 / >1% −10 ·
Top-1 >35% −10 · Top-10 >60% −10 · position/pool >50% −30 / >20% −20 / >5%
−10 · Jupiter-vs-CoinGecko deviation >10% −25 (hard BLOCK) / >5% −15 / >2%
−5 · price impact >15% −20 (hard BLOCK) / >5% −10 · no Jupiter route −25
(hard BLOCK) · fair price unknown −10.
`UNEXITABLE` overrides everything: nonTransferable extension, frozen account,
or no pool **and** no route. Full rule table: `src/core/score.ts`, covered by
offline fixture tests in `tests/`.

## Architecture

```
src/core/    framework-free deterministic engine (shared by CLI + web + MCP)
  config.ts · coingecko.ts · solana.ts · jupiter.ts · score.ts · exit.ts
  secondOrder.ts · txbuild.ts · audit.ts · demoWallets.ts
src/agent/   planning layer (strategy -> Exit Plan), 3-tool layer, unsigned-tx flows
src/cli.ts   CLI entry (scan -> JSON report)
src/mcp.ts   MCP stdio server (hand-rolled JSON-RPC, zero extra deps)
app/         Next.js panel: NAV->realizable waterfall, audit table, verdict
             cards, agent plan, Phantom signing flows (unsigned txs only)
samples/     real captured audit reports (incl. the 3 demo wallets)
tests/       offline tests (fixtures, no network) — 50/50
```

Amounts are computed with BigInt + on-chain decimals; floats are used only for
display ratios. The LLM/agent layer only orchestrates and explains — every
number comes from deterministic code with provenance.

## Safety model

- The server **only builds unsigned transactions**; signing happens in the
  user's browser wallet. No private key ever touches this codebase.
- Every sell/rescue is `simulateTransaction`-checked before signing is offered.
- Fail-closed: missing/rate-limited data ⇒ `unknown` + conservative verdict.
- Read-only audit of any public address needs no wallet connection at all.

## Known limitations (honest list)

- Public Solana RPC rate-limits `getTokenLargestAccounts` (HTTP 429) — the
  client retries briefly, then marks concentration `unknown` (fail-closed).
  Set `SOLANA_RPC_URL` to any provider endpoint to remove this.
- Live deep scans take ~40 s on public RPC (hundreds of accounts); the preset
  demo reports are instant.
- Holder concentration includes pool/curve accounts — labelled in-product as
  an upper-bound estimate.
- Realizable value uses Jupiter's quote at audit time; it is an executable
  estimate, not a guarantee — which is exactly why simulation precedes signing.

## Status

- Day 1 (2026-12-09): design locked (v4 after judge-simulation review), core
  engine + CLI end-to-end on real wallets.
- Day 2 (2026-12-10): Jupiter guard + 25/50/100 ladder + sell simulation +
  zombie burn/close rescue + SPL Memo evidence, live-verified.
- Day 3 (2026-12-11): agent planning layer + 3-tool MCP + Next.js panel
  (waterfall, verdict cards, signing flows); 38/38 tests; production build.
- Day 4 (2026-12-12): second-order CoinGecko data (Top-3 OHLCV/trades +
  main-site listing), 3 scan-verified demo wallets, Analyst key live-verified
  (incl. the `tokens/multi` path-style fix); 50/50 tests.
- Day 5 (2026-12-13): this README + submission kit + from-scratch reproduction
  check + judge-simulation re-review + demo rehearsal.
- Day 6 prep (2026-12-13): CoinGecko hard rules in the agent decision chain
  (URGENT_DECAY / CG_VOLUME_CAP / CG_DRAWDOWN, 50/50 tests), Render deploy
  package (preset snapshots instant, 4-step live-scan progress, IP rate
  limit + wallet cache), mainnet burner rescue script ready, public repo.
- Day 6 (2026-12-14): real MCP trace + 3-minute demo video + submission
  package; rescue flow simulate-verified; deadline 2026-12-16 07:59 CST
  (2026-12-15 23:59 UTC).
