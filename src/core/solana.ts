/**
 * Solana deep-read layer — read-only. TailScout never signs or sends.
 *
 *   getParsedTokenAccountsByOwner  (BOTH token programs: SPL + Token-2022)
 *   getAccountInfo + @solana/spl-token unpack -> mint/freeze authority,
 *      Token-2022 extensions (transferFee, permanentDelegate,
 *      nonTransferable, transferHook, defaultAccountState, closeAuthority)
 *   getTokenLargestAccounts        -> holder concentration
 *   getMinimumBalanceForRentExemption(165) -> reclaimable rent per empty ATA
 */
import { Connection, PublicKey } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  getMint,
  getTransferFeeConfig,
  getPermanentDelegate,
  getNonTransferable,
  getTransferHook,
  getDefaultAccountState,
  getMintCloseAuthority,
  AccountState,
} from "@solana/spl-token";
import type { Config } from "./config.js";

export interface Holding {
  ata: string;
  mint: string;
  program: "spl-token" | "token-2022";
  amountRaw: string; // integer string (BigInt-safe)
  decimals: number;
  uiAmount: number | null;
  accountState: string; // "initialized" | "frozen"
}

export interface Token2022Extensions {
  transferFeeBps: number | null;
  transferFeeMaxRaw: string | null;
  permanentDelegate: string | null;
  nonTransferable: boolean;
  transferHookProgram: string | null;
  defaultAccountFrozen: boolean;
  mintCloseAuthority: string | null;
}

export interface MintEvidence {
  found: boolean;
  program: "spl-token" | "token-2022" | null;
  mintAuthority: string | null; // null (with found=true) == renounced
  freezeAuthority: string | null;
  supplyRaw: string | null;
  decimals: number | null;
  extensions: Token2022Extensions | null; // null == unknown / not applicable
}

export class SolanaReader {
  readonly connection: Connection;
  private rentCache: number | null = null;

  constructor(cfg: Config) {
    this.connection = new Connection(cfg.solanaRpcUrl, {
      commitment: "confirmed",
      confirmTransactionInitialTimeout: 60_000,
      // Day 4: web3.js otherwise retries HTTP 429 internally with long
      // backoff (observed: minutes per deep scan on the public RPC).
      // We fail closed per-metric instead (concentration -> unknown).
      disableRetryOnRateLimit: true,
    });
  }

  async getHoldings(ownerAddress: string): Promise<{ holdings: Holding[]; sources: string[] }> {
    const owner = new PublicKey(ownerAddress);
    const holdings: Holding[] = [];
    const sources: string[] = [];
    const programs: Array<[PublicKey, Holding["program"]]> = [
      [TOKEN_PROGRAM_ID, "spl-token"],
      [TOKEN_2022_PROGRAM_ID, "token-2022"],
    ];
    for (const [programId, label] of programs) {
      const resp = await this.connection.getParsedTokenAccountsByOwner(owner, { programId });
      sources.push(`solana-rpc:getParsedTokenAccountsByOwner(${label})`);
      for (const { pubkey, account } of resp.value) {
        const info = (account.data as any)?.parsed?.info;
        if (!info?.mint || !info?.tokenAmount) continue;
        holdings.push({
          ata: pubkey.toBase58(),
          mint: info.mint,
          program: label,
          amountRaw: String(info.tokenAmount.amount),
          decimals: Number(info.tokenAmount.decimals ?? 0),
          uiAmount: typeof info.tokenAmount.uiAmount === "number" ? info.tokenAmount.uiAmount : null,
          accountState: String(info.state ?? "initialized"),
        });
      }
    }
    return { holdings, sources };
  }

  async getMintEvidence(mintAddress: string, programHint?: Holding["program"]): Promise<MintEvidence> {
    const mint = new PublicKey(mintAddress);
    const programs: Array<[PublicKey, Holding["program"]]> =
      programHint === "token-2022"
        ? [[TOKEN_2022_PROGRAM_ID, "token-2022"]]
        : programHint === "spl-token"
          ? [[TOKEN_PROGRAM_ID, "spl-token"]]
          : [
              [TOKEN_PROGRAM_ID, "spl-token"],
              [TOKEN_2022_PROGRAM_ID, "token-2022"],
            ];
    for (const [programId, label] of programs) {
      try {
        const mintInfo = await getMint(this.connection, mint, "confirmed", programId);
        const ev: MintEvidence = {
          found: true,
          program: label,
          mintAuthority: mintInfo.mintAuthority?.toBase58() ?? null,
          freezeAuthority: mintInfo.freezeAuthority?.toBase58() ?? null,
          supplyRaw: mintInfo.supply.toString(),
          decimals: mintInfo.decimals,
          extensions: null,
        };
        if (label === "token-2022") {
          try {
            const fee = getTransferFeeConfig(mintInfo);
            const defState = getDefaultAccountState(mintInfo);
            ev.extensions = {
              transferFeeBps: fee ? Number(fee.newerTransferFee.transferFeeBasisPoints) : null,
              transferFeeMaxRaw: fee ? fee.newerTransferFee.maximumFee.toString() : null,
              permanentDelegate: getPermanentDelegate(mintInfo)?.delegate?.toBase58() ?? null,
              nonTransferable: getNonTransferable(mintInfo) !== null,
              transferHookProgram: getTransferHook(mintInfo)?.programId?.toBase58() ?? null,
              defaultAccountFrozen: defState ? defState.state === AccountState.Frozen : false,
              mintCloseAuthority: getMintCloseAuthority(mintInfo)?.closeAuthority?.toBase58() ?? null,
            };
          } catch {
            ev.extensions = null; // fail-closed: scoring treats null as "unknown"
          }
        }
        return ev;
      } catch {
        // not a mint under this program — try the next one
      }
    }
    return {
      found: false,
      program: null,
      mintAuthority: null,
      freezeAuthority: null,
      supplyRaw: null,
      decimals: null,
      extensions: null,
    };
  }

  async getConcentration(
    mintAddress: string,
    supplyRaw: string | null,
    decimals: number | null,
  ): Promise<{ top1Share: number | null; top10Share: number | null; accountsReturned: number }> {
    try {
      // The public RPC specifically rate-limits this heavy method
      // (HTTP 429 "Too many requests for a specific RPC call", verified
      // 2026-12-09) — retry with backoff before giving up (fail-closed:
      // shares stay null and scoring simply skips concentration rules).
      let resp: Awaited<ReturnType<Connection["getTokenLargestAccounts"]>> | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          resp = await this.connection.getTokenLargestAccounts(new PublicKey(mintAddress));
          break;
        } catch {
          if (attempt < 1) await new Promise((r) => setTimeout(r, 1500));
        }
      }
      if (!resp) return { top1Share: null, top10Share: null, accountsReturned: 0 };
      const values = resp.value ?? [];
      if (!supplyRaw || decimals === null) {
        return { top1Share: null, top10Share: null, accountsReturned: values.length };
      }
      const supply = Number(BigInt(supplyRaw)) / 10 ** decimals;
      if (!supply || !Number.isFinite(supply)) {
        return { top1Share: null, top10Share: null, accountsReturned: values.length };
      }
      const amounts = values
        .map((v) => Number(BigInt(v.amount)) / 10 ** (v.decimals ?? decimals))
        .sort((a, b) => b - a);
      return {
        top1Share: amounts.length ? amounts[0] / supply : 0,
        top10Share: amounts.slice(0, 10).reduce((s, x) => s + x, 0) / supply,
        accountsReturned: values.length,
      };
    } catch {
      return { top1Share: null, top10Share: null, accountsReturned: 0 };
    }
  }

  /** Lamports locked in one standard 165-byte token account. */
  async getRentLamportsPerTokenAccount(): Promise<number> {
    if (this.rentCache === null) {
      this.rentCache = await this.connection.getMinimumBalanceForRentExemption(165);
    }
    return this.rentCache;
  }
}
