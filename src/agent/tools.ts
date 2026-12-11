/**
 * Agent tool layer (Day 3): the deterministic engine exposed as three
 * tools other agents can call — audit_wallet_exit, simulate_exit_route,
 * build_rescue_plan. Tool definitions follow the JSON-Schema shape used by
 * MCP / Solana Agent Kit; the same definitions back the MCP stdio server
 * (src/mcp.ts) and are importable by any in-process agent.
 *
 * Safety contract, identical for every tool: read-only or unsigned-only.
 * No tool signs, sends, or accepts a private key.
 */
import { auditWallet, type AuditReport } from "../core/audit.js";
import { parseStrategy, buildExitPlanReport, type ExitPlanReport } from "./planner.js";
import { buildSellTx, buildRescueTxs, type UnsignedTxResult, type RescueTxResult } from "./txflow.js";
import type { RescueAccount } from "../core/txbuild.js";

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
  };
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "audit_wallet_exit",
    description:
      "Audit whether a Solana wallet can actually EXIT its long-tail SPL / Token-2022 positions. " +
      "Returns paper NAV vs realizable exit value, per-holding ALLOW/WARN/BLOCK/UNEXITABLE verdicts " +
      "with evidence (CoinGecko fair price, Jupiter executable price, pool depth, authority/extension " +
      "traps), a 25/50/100% quote ladder per holding, zombie classification, and — when a natural-language " +
      "strategy is supplied — an ordered Exit Plan with reasoning. Read-only; powered by CoinGecko API.",
    inputSchema: {
      type: "object",
      properties: {
        wallet: { type: "string", description: "Solana wallet address (base58 public key)." },
        maxDetailed: {
          type: "number",
          description: "Deep-audit at most this many largest positions (default 12).",
        },
        strategy: {
          type: "string",
          description:
            "Optional natural-language exit strategy, e.g. 'slippage cap 3%, don't touch JUP, rescue zombies'.",
        },
      },
      required: ["wallet"],
    },
  },
  {
    name: "simulate_exit_route",
    description:
      "Build an UNSIGNED Jupiter sell transaction for one audited holding (SPL Memo audit evidence " +
      "embedded), verify it with simulateTransaction, and return the base64 transaction for the user's " +
      "own wallet to sign. Refuses BLOCK/UNEXITABLE verdicts. Never signs or sends.",
    inputSchema: {
      type: "object",
      properties: {
        wallet: { type: "string", description: "Position owner (signer in their browser wallet)." },
        mint: { type: "string", description: "Token mint to sell." },
        ata: { type: "string", description: "Owner's token account for the mint." },
        amountRaw: { type: "string", description: "Raw amount to sell (integer string, on-chain decimals)." },
        decimals: { type: "number", description: "Mint decimals." },
        verdict: { type: "string", description: "Audit verdict: ALLOW or WARN (BLOCK/UNEXITABLE refused)." },
        score: { type: "number", description: "Exit Safety Score from the audit (memo evidence)." },
        haircutBps: { type: "number", description: "Liquidity haircut bps from the audit (memo evidence)." },
        cgTimestamp: { type: "string", description: "CoinGecko evidence ISO timestamp from the audit." },
        slippageBps: { type: "number", description: "Jupiter slippage tolerance bps (default 100)." },
      },
      required: ["wallet", "mint", "ata", "amountRaw", "decimals", "verdict", "cgTimestamp"],
    },
  },
  {
    name: "build_rescue_plan",
    description:
      "Assemble UNSIGNED burn+close rescue transactions for zombie/empty token accounts (6-8 accounts " +
      "per transaction, SPL Memo evidence embedded), simulate each, and return base64 transactions for " +
      "the user's own wallet to sign, reclaiming the locked rent. Never signs or sends.",
    inputSchema: {
      type: "object",
      properties: {
        wallet: { type: "string", description: "Account owner (signer in their browser wallet)." },
        candidates: {
          type: "array",
          description: "Rescue candidates from an audit report's rescuePlan.candidates (max 24).",
          items: {
            type: "object",
            properties: {
              ata: { type: "string" },
              mint: { type: "string" },
              program: { type: "string", enum: ["spl-token", "token-2022"] },
              burnAmountRaw: { type: "string" },
              decimals: { type: "number" },
              kind: { type: "string", enum: ["zombie", "empty"] },
            },
            required: ["ata", "mint", "program", "burnAmountRaw", "decimals", "kind"],
          },
        },
        cgTimestamp: { type: "string", description: "CoinGecko evidence ISO timestamp from the audit." },
      },
      required: ["wallet", "candidates", "cgTimestamp"],
    },
  },
];

export interface AuditToolResult {
  report: AuditReport;
  exitPlan: ExitPlanReport | null;
}

/** Injectable dependencies so the dispatcher is unit-testable offline. */
export interface ToolDeps {
  audit: (wallet: string, maxDetailed: number) => Promise<AuditReport>;
  sellTx: typeof buildSellTx;
  rescueTxs: typeof buildRescueTxs;
}

export const defaultDeps: ToolDeps = {
  audit: (wallet, maxDetailed) => auditWallet(wallet, { maxDetailed }),
  sellTx: buildSellTx,
  rescueTxs: buildRescueTxs,
};

function requireString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || !v) throw new Error(`Missing required string argument: ${key}`);
  return v;
}

/** Dispatch one tool call. Throws on unknown tool / bad arguments. */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
  deps: ToolDeps = defaultDeps,
): Promise<AuditToolResult | UnsignedTxResult | RescueTxResult> {
  switch (name) {
    case "audit_wallet_exit": {
      const wallet = requireString(args, "wallet");
      const maxDetailed =
        typeof args.maxDetailed === "number" && args.maxDetailed > 0
          ? Math.min(24, Math.floor(args.maxDetailed))
          : 12;
      const report = await deps.audit(wallet, maxDetailed);
      const exitPlan =
        typeof args.strategy === "string" && args.strategy.trim()
          ? buildExitPlanReport(report, parseStrategy(args.strategy))
          : null;
      return { report, exitPlan };
    }
    case "simulate_exit_route": {
      return deps.sellTx({
        wallet: requireString(args, "wallet"),
        mint: requireString(args, "mint"),
        ata: requireString(args, "ata"),
        amountRaw: requireString(args, "amountRaw"),
        decimals: typeof args.decimals === "number" ? args.decimals : (() => { throw new Error("Missing required number argument: decimals"); })(),
        verdict: requireString(args, "verdict"),
        score: typeof args.score === "number" ? args.score : null,
        haircutBps: typeof args.haircutBps === "number" ? args.haircutBps : null,
        cgTimestamp: requireString(args, "cgTimestamp"),
        slippageBps: typeof args.slippageBps === "number" ? args.slippageBps : undefined,
      });
    }
    case "build_rescue_plan": {
      const wallet = requireString(args, "wallet");
      const cgTimestamp = requireString(args, "cgTimestamp");
      if (!Array.isArray(args.candidates) || !args.candidates.length) {
        throw new Error("Missing required non-empty array argument: candidates");
      }
      return deps.rescueTxs(wallet, args.candidates as RescueAccount[], cgTimestamp);
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
