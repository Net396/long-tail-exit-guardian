/**
 * Built-in demo wallets — REAL public addresses, each verified by an actual
 * scan with this project's CLI before being listed here (see
 * `verifiedTraits`). Judges can run a full audit without connecting a
 * wallet; the panel serves the captured reports in samples/demo-*.json
 * instantly (GET /api/demo?id=healthy|high-haircut|zombie-trap) and can
 * re-scan any of them live. Never add an address from memory — scan first.
 */
export interface DemoWallet {
  id: "healthy" | "high-haircut" | "zombie-trap";
  address: string;
  label: string;
  verifiedTraits: string;
  verifiedAt: string;
  sampleFile: string;
}

export const DEMO_WALLETS: DemoWallet[] = [
  {
    id: "healthy",
    address: "3EKX2bfqj6hKNeM4yMxEDMZB4vGB9RmQcdovgQZb7GGQ",
    label: "Healthy wallet",
    verifiedTraits:
      "291 token accounts; Paper NAV $18,527.67 -> Realizable $18,421.85 (57 bps haircut), dominated by a $18,507 SOL position scoring ALLOW 100/100; hundreds of long-tail dust positions behind it, 3 empty ATAs. The healthy-baseline story. Sample: samples/demo-healthy.json.",
    verifiedAt: "2026-12-12",
    sampleFile: "samples/demo-healthy.json",
  },
  {
    id: "high-haircut",
    address: "GFA9Qgi6GWzN1aXUFoa28TLF6gqFVUrWwjLVtZRYkADF",
    label: "High-haircut long-tail wallet",
    verifiedTraits:
      "55 token accounts; Paper NAV $1,316.76 -> Realizable $1,160.26 (1188 bps haircut), $156.50 trapped; largest long-tail position Glow (Token-2022) BLOCK - 1056 bps haircut, 25.9% below its 30-day peak close ($123.28 missed-exit cost); Lucia BLOCK with no Jupiter route. 16 holdings listed on CoinGecko main site, the rest DEX-only. Sample: samples/demo-high-haircut.json.",
    verifiedAt: "2026-12-12",
    sampleFile: "samples/demo-high-haircut.json",
  },
  {
    id: "zombie-trap",
    address: "HuAThhGVYLiPX8bNqvnC2crW9S5xkBW9DQQ9xxWC4Zrr",
    label: "Zombie-trap wallet",
    verifiedTraits:
      "102 token accounts of which 85 are empty ATAs locking 0.06413 SOL of reclaimable rent (rescue plan: 4 unsigned burn/close transactions, simulate-verified); only $67.16 paper NAV across 17 non-empty holdings. Found via recent Glow-pool trades on CoinGecko, then verified by full scan. Sample: samples/demo-zombie-trap.json.",
    verifiedAt: "2026-12-12",
    sampleFile: "samples/demo-zombie-trap.json",
  },
];
