/**
 * Built-in demo wallets — REAL public addresses, each verified by an actual
 * TailScout scan before being listed here (see `verifiedTraits`).
 * Judges can run a full audit without connecting a wallet.
 * Never add an address from memory — scan it first.
 */
export interface DemoWallet {
  address: string;
  label: string;
  verifiedTraits: string;
  verifiedAt: string;
}

export const DEMO_WALLETS: DemoWallet[] = [
  {
    address: "GFA9Qgi6GWzN1aXUFoa28TLF6gqFVUrWwjLVtZRYkADF",
    label: "Active long-tail trader",
    verifiedTraits:
      "47 token accounts (43 non-empty, mostly pump.fun micro-caps), 4 empty ATAs with 0.00595 SOL reclaimable rent; largest position (Glow, Token-2022) audited WARN — Jupiter executable price deviates 7.0% from CoinGecko fair price, 7.0% price impact on the full position. Sample: samples/sample-audit-1.json.",
    verifiedAt: "2026-12-09",
  },
  {
    address: "3EKX2bfqj6hKNeM4yMxEDMZB4vGB9RmQcdovgQZb7GGQ",
    label: "High-volume wallet — clean baseline",
    verifiedTraits:
      "290 token accounts (287 non-empty), $19,120 priced total dominated by a $19,118 SOL position scoring ALLOW 100/100 (the healthy-baseline story), hundreds of long-tail dust positions, 3 empty ATAs with 0.00447 SOL reclaimable rent. Sample: samples/sample-audit-2.json.",
    verifiedAt: "2026-12-09",
  },
];
