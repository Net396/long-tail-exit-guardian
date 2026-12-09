/**
 * Configuration — secrets come ONLY from .env / environment. Never logged.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function loadDotEnv(): Record<string, string> {
  const path = resolve(ROOT, ".env");
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

export interface Config {
  coingeckoApiKey: string;
  /** "pro" for Analyst/Pro keys (pro-api.coingecko.com), "demo" for Demo keys. */
  coingeckoKeyType: "pro" | "demo";
  solanaRpcUrl: string;
  jupiterBase: string;
  cacheTtlMs: number;
}

export function loadConfig(): Config {
  const file = loadDotEnv();
  const get = (k: string, d = "") => process.env[k] ?? file[k] ?? d;
  const keyType = get("COINGECKO_KEY_TYPE", "pro").toLowerCase();
  return {
    coingeckoApiKey: get("COINGECKO_API_KEY", ""),
    coingeckoKeyType: keyType === "demo" ? "demo" : "pro",
    solanaRpcUrl: get("SOLANA_RPC_URL", "https://api.mainnet-beta.solana.com"),
    jupiterBase: get("JUPITER_API_BASE", "https://lite-api.jup.ag/swap/v1"),
    cacheTtlMs: Number(get("CACHE_TTL_SECONDS", "45")) * 1000,
  };
}

export const ATTRIBUTION = "Powered by CoinGecko API";
