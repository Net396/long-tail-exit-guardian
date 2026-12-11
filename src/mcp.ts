/**
 * MCP server (Day 3) — hand-rolled JSON-RPC 2.0 over stdio, zero new deps.
 *
 * Exposes the three guardian tools (audit_wallet_exit / simulate_exit_route
 * / build_rescue_plan) to any MCP client:
 *   npm run mcp
 * Protocol surface: initialize, notifications/initialized, ping,
 * tools/list, tools/call. Read-only / unsigned-only, like the tools.
 */
import { createInterface } from "node:readline";
import { TOOL_DEFINITIONS, callTool } from "./agent/tools.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const SERVER_INFO = { name: "longtail-exit-guardian", version: "0.3.0" };
const PROTOCOL_VERSION = "2024-11-05";

/** Handle one JSON-RPC message. Returns null for notifications. */
export async function handleMcpMessage(
  msg: JsonRpcRequest,
  call: typeof callTool = callTool,
): Promise<JsonRpcResponse | null> {
  const id = msg.id ?? null;
  const isNotification = msg.id === undefined;
  try {
    switch (msg.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion:
              typeof msg.params?.protocolVersion === "string"
                ? msg.params.protocolVersion
                : PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        };
      case "notifications/initialized":
      case "notifications/cancelled":
        return null;
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: TOOL_DEFINITIONS } };
      case "tools/call": {
        const name = msg.params?.name;
        if (typeof name !== "string") throw new Error("tools/call requires params.name");
        const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        try {
          const result = await call(name, args);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result) }],
              isError: false,
            },
          };
        } catch (e) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }],
              isError: true,
            },
          };
        }
      }
      default:
        if (isNotification) return null;
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${msg.method}` },
        };
    }
  } catch (e) {
    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: e instanceof Error ? e.message : String(e) },
    };
  }
}

async function main() {
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let msg: JsonRpcRequest;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      process.stdout.write(
        JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n",
      );
      continue;
    }
    const res = await handleMcpMessage(msg);
    if (res) process.stdout.write(JSON.stringify(res) + "\n");
  }
}

// Only run the stdio loop when executed directly (tests import the handler).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => {
    console.error("[mcp] fatal:", e);
    process.exit(1);
  });
}
