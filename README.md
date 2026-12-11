# Long-Tail Exit & Wallet Guardian

**An agent that audits whether you can actually get OUT of your Solana long-tail positions — before you try.**

*Powered by CoinGecko API*

Built for the Superteam Earn × CoinGecko Hackathon — *Long Tail: AI Agents with CoinGecko Data*.
Entry owner: a real person (the author). AI tools assisted development, as the hackathon rules allow.

---

## The problem

On Solana, buying a long-tail token takes one click. **Exiting** is where people get hurt:
the pool is too thin to absorb your position, the aggregator price is 8% below the
chart price, the mint authority was never renounced, a Token-2022 extension lets a
delegate move your tokens — or there is simply **no route out at all**. Charts show
you a price; nobody shows you your *exit*.

## What the Guardian does

Give it any Solana wallet address. For every SPL / Token-2022 holding it runs a
deterministic, fully-traceable exit audit:

| Check | How |
|---|---|
| **Pool capacity** | Your position's USD value vs. the main pool's reserves (CoinGecko Onchain) |
| **Executable price** | Jupiter quote for your *full* position, cross-checked against the CoinGecko fair price → deviation % |
| **Authority traps** | `mintAuthority` / `freezeAuthority` read straight from the mint account |
| **Token-2022 traps** | transferFee, permanentDelegate, nonTransferable, transferHook, defaultAccountState — parsed from mint extensions |
| **Holder concentration** | Top-1 / Top-10 share of supply via `getTokenLargestAccounts` (labelled as an upper bound — pool accounts included) |
| **Rent recovery** | Empty token accounts in your wallet and the SOL locked in them |

Every holding gets an **Exit Safety Score (0–100)** and a verdict —
`ALLOW` / `WARN` / `BLOCK` / `UNEXITABLE` — with a deduction list where **every
number traces back to its source endpoint / RPC method and timestamp**.
No pool and no route? The verdict is `UNEXITABLE`, not a guess (**fail-closed**).

From the web app, two actions can follow the audit — both are built
server-side as *unsigned* transactions and **signed in your browser by your own
wallet** (the server never sees a private key):

1. **Safe Exit** — Jupiter swap for a holding, always preceded by `simulateTransaction`.
2. **Reclaim Rent** — close your empty token accounts and recover the SOL.

An **agent planning layer** turns a plain-language strategy ("slippage cap 3%,
don't touch JUP, rescue the zombies") into an ordered Exit Plan with a reasoning
chain — deterministically, numbers copied only from the audit report. The same
engine is exposed as three MCP tools (`audit_wallet_exit`, `simulate_exit_route`,
`build_rescue_plan`) via `npm run mcp`.

## Quickstart (CLI — available now)

```bash
npm install
cp .env.example .env        # add your CoinGecko API key (see below)
npm run scan -- <WALLET_ADDRESS> --limit 6
# -> console summary + full JSON report in output/
npm test                    # offline scoring-engine tests
```

No key yet? Leave `COINGECKO_API_KEY` empty: the client falls back to the public
GeckoTerminal API (CoinGecko's own DEX product, same dataset) so you can try the
full flow. The shipped product runs on the CoinGecko API with a key.

**Try it without any wallet:** the built-in demo wallet
`GFA9Qgi6GWzN1aXUFoa28TLF6gqFVUrWwjLVtZRYkADF` is a real, scan-verified active
long-tail trader wallet (43 micro-cap positions, 4 empty accounts, a WARN-flagged
Token-2022 position). A captured report lives in `samples/sample-audit-1.json`.

## How CoinGecko API is used

CoinGecko data is the discovery layer and half of the scoring evidence — this
product does not exist without it. Client: `src/core/coingecko.ts`
(dual-mode: Demo key → `api.coingecko.com` + `x-cg-demo-api-key`;
Analyst/Pro key → `pro-api.coingecko.com` + `x-cg-pro-api-key`;
30–60 s cache, 429 backoff).

Onchain endpoints (network = `solana`):

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/tokens/multi` | Batch token info + USD fair price for every holding |
| `GET /onchain/networks/solana/tokens/{address}` | Per-token info (keyless fallback path) |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Main pool selection + reserve depth → pool-capacity ratio |
| `GET /onchain/networks/solana/pools/{address}/ohlcv` | Trapped-position exit-cost backtest (Day 4) |
| `GET /onchain/networks/solana/pools/{address}/trades` | Buy/sell imbalance on trapped positions (Day 4) |

Solana JSON-RPC (read-only in the audit): `getParsedTokenAccountsByOwner`
(both token programs), `getAccountInfo` (mint + extensions, via `@solana/spl-token`),
`getTokenLargestAccounts`, `getMinimumBalanceForRentExemption`.
Jupiter public lite API (`/swap/v1/quote`) provides executable prices.

*Powered by CoinGecko API.*

## Scoring (transparent rules)

Score starts at 100; deductions (each emitted with evidence):
mint authority active −20 · freeze authority active −15 · permanent delegate −25
(hard BLOCK) · transfer hook −10 · transfer fee >10% −20 / >1% −10 ·
Top-1 >35% −10 · Top-10 >60% −10 · position/pool >50% −30 / >20% −20 / >5% −10 ·
Jupiter-vs-CoinGecko deviation >10% −25 (hard BLOCK) / >5% −15 / >2% −5 ·
price impact >15% −20 (hard BLOCK) / >5% −10 · no Jupiter route −25 (hard BLOCK) ·
fair price unknown −10.
`UNEXITABLE` overrides everything: nonTransferable extension, frozen account,
or no pool **and** no route.

## Architecture

```
src/core/   framework-free deterministic engine (shared by CLI + web app)
  config.ts · coingecko.ts · solana.ts · jupiter.ts · score.ts · audit.ts · demoWallets.ts
src/cli.ts  Day-1 CLI entry (scan -> JSON report)
src/agent/  planning layer (strategy -> Exit Plan), 3-tool layer, unsigned-tx flows
src/mcp.ts  MCP stdio server (hand-rolled JSON-RPC, zero extra deps)
app/        Next.js panel: NAV->realizable waterfall, audit table, verdict cards,
            agent plan, Phantom signing flows (unsigned txs only)
tests/      offline scoring tests (fixtures, no network)
samples/    real captured audit reports
```

Amounts are computed with BigInt + on-chain decimals; floats are used only for
display ratios. All secrets come from `.env` (git-ignored), never from code.

## Status

Day 1 (2026-12-09): design locked, core engine + CLI end-to-end on real wallets.
Day 2 (2026-12-10): Jupiter ladder + sell simulation + zombie burn/close rescue
+ SPL Memo evidence, live-verified (25/25 tests).
Day 3 (2026-12-11): agent planning layer + 3-tool MCP server + Next.js panel
(waterfall, audit table, verdict cards, signing flows), 38/38 tests, production
build verified, sell/rescue assembly simulate-verified live. Next: second-order
CoinGecko data + demo-wallet finalisation + deployment + Analyst key switch
(Day 4), README/submission kit + rehearsal (Day 5), video + early submit (Day 6).

Run the panel: `npm run build && npm run start` — the demo wallet audit loads
instantly; any wallet can be scanned live.

Known limitation: the public Solana RPC rate-limits `getTokenLargestAccounts`
(HTTP 429) — the client retries with backoff and treats concentration as
"unknown" (fail-closed) when unavailable. Any RPC endpoint can be configured
via `SOLANA_RPC_URL`.
