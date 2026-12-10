/**
 * Transaction building + simulation — UNSIGNED ONLY.
 *
 * Everything in this module assembles VersionedTransactions and runs them
 * through simulateTransaction. Nothing is signed, nothing is sent; the
 * user's browser wallet is the only signer (Day 3). Rescue transactions
 * batch BurnChecked + CloseAccount for zombie tokens (and plain
 * CloseAccount for empty accounts) across BOTH token programs, and every
 * transaction carries an SPL Memo instruction with the audit evidence
 * payload (see exit.ts buildAuditMemo) so the verdict is provable on-chain.
 */
import {
  Connection,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  createBurnCheckedInstruction,
  createCloseAccountInstruction,
} from "@solana/spl-token";

/** SPL Memo program (v2). web3.js ships no constant for it. */
export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

export function buildMemoInstruction(memo: string): TransactionInstruction {
  return new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [],
    data: Buffer.from(memo, "utf8"),
  });
}

// ------------------------------------------------------------- rescue ------

export interface RescueAccount {
  ata: string;
  mint: string;
  program: "spl-token" | "token-2022";
  /** Raw balance to burn first (zombie). "0" == empty account: close only. */
  burnAmountRaw: string;
  decimals: number;
  kind: "zombie" | "empty";
}

export interface BuiltRescueTx {
  index: number;
  accounts: RescueAccount[];
  memo: string;
  txBase64: string;
  byteLength: number;
}

const TX_SIZE_LIMIT = 1232;
/** DESIGN v4: batch 6–8 accounts per rescue transaction. */
export const RESCUE_BATCH_TARGET = 7;

function programIdOf(p: "spl-token" | "token-2022"): PublicKey {
  return p === "token-2022" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
}

function instructionsFor(owner: PublicKey, acc: RescueAccount): TransactionInstruction[] {
  const programId = programIdOf(acc.program);
  const ata = new PublicKey(acc.ata);
  const ixs: TransactionInstruction[] = [];
  const amount = BigInt(acc.burnAmountRaw);
  if (amount > 0n) {
    ixs.push(
      createBurnCheckedInstruction(ata, new PublicKey(acc.mint), owner, amount, acc.decimals, [], programId),
    );
  }
  ixs.push(createCloseAccountInstruction(ata, owner, owner, [], programId));
  return ixs;
}

async function compileTx(
  connection: Connection,
  owner: PublicKey,
  memo: string,
  accounts: RescueAccount[],
): Promise<{ tx: VersionedTransaction; bytes: number }> {
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const ixs = [buildMemoInstruction(memo), ...accounts.flatMap((a) => instructionsFor(owner, a))];
  const msg = new TransactionMessage({
    payerKey: owner,
    recentBlockhash: blockhash,
    instructions: ixs,
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  return { tx, bytes: tx.serialize().length };
}

/**
 * Assemble unsigned rescue transactions. Groups aim at RESCUE_BATCH_TARGET
 * accounts; a group is shrunk if its serialised size would exceed the
 * 1232-byte transaction limit.
 */
export async function buildRescueTransactions(
  connection: Connection,
  ownerAddress: string,
  accounts: RescueAccount[],
  memoFor: (group: RescueAccount[], index: number) => string,
): Promise<BuiltRescueTx[]> {
  const owner = new PublicKey(ownerAddress);
  const out: BuiltRescueTx[] = [];
  let cursor = 0;
  let index = 0;
  while (cursor < accounts.length) {
    let take = Math.min(RESCUE_BATCH_TARGET, accounts.length - cursor);
    let group = accounts.slice(cursor, cursor + take);
    let memo = memoFor(group, index);
    let { tx, bytes } = await compileTx(connection, owner, memo, group);
    while (bytes > TX_SIZE_LIMIT && take > 1) {
      take -= 1;
      group = accounts.slice(cursor, cursor + take);
      memo = memoFor(group, index);
      ({ tx, bytes } = await compileTx(connection, owner, memo, group));
    }
    out.push({
      index,
      accounts: group,
      memo,
      txBase64: Buffer.from(tx.serialize()).toString("base64"),
      byteLength: bytes,
    });
    cursor += take;
    index += 1;
  }
  return out;
}

// ------------------------------------------------------------ sell ---------

interface JupiterInstructionJson {
  programId: string;
  accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
  data: string; // base64
}

function decodeJupiterInstruction(j: JupiterInstructionJson): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(j.programId),
    keys: j.accounts.map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: a.isSigner,
      isWritable: a.isWritable,
    })),
    data: Buffer.from(j.data, "base64"),
  });
}

/**
 * Compose a sell transaction from Jupiter swap-instructions with our SPL
 * Memo audit-evidence instruction FIRST. Unsigned; simulate or hand to the
 * user's wallet (Day 3) from here.
 */
export async function composeSellTransaction(
  connection: Connection,
  ownerAddress: string,
  memo: string,
  swapInstructions: any,
): Promise<{ txBase64: string; byteLength: number }> {
  const owner = new PublicKey(ownerAddress);
  const ordered: JupiterInstructionJson[] = [
    ...(swapInstructions.computeBudgetInstructions ?? []),
    ...(swapInstructions.setupInstructions ?? []),
    ...(swapInstructions.tokenLedgerInstruction ? [swapInstructions.tokenLedgerInstruction] : []),
    swapInstructions.swapInstruction,
    ...(swapInstructions.cleanupInstruction ? [swapInstructions.cleanupInstruction] : []),
  ];
  const ixs = [buildMemoInstruction(memo), ...ordered.map(decodeJupiterInstruction)];
  const altAddresses: string[] = swapInstructions.addressLookupTableAddresses ?? [];
  const alts = [];
  for (const addr of altAddresses) {
    const res = await connection.getAddressLookupTable(new PublicKey(addr));
    if (res.value) alts.push(res.value);
  }
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: owner,
    recentBlockhash: blockhash,
    instructions: ixs,
  }).compileToV0Message(alts);
  const tx = new VersionedTransaction(msg);
  const bytes = tx.serialize();
  return { txBase64: Buffer.from(bytes).toString("base64"), byteLength: bytes.length };
}

// ---------------------------------------------------------- simulation -----

export interface SimulationOutcome {
  ok: boolean;
  err: string | null;
  unitsConsumed: number | null;
  logTail: string[];
  /** Trap signals spotted in the simulation (sell-side honeypot catches). */
  trapSignals: string[];
}

const TRAP_PATTERNS: Array<{ re: RegExp; signal: string }> = [
  { re: /frozen/i, signal: "frozen account or mint state detected in simulation logs" },
  { re: /transfer ?hook/i, signal: "Token-2022 transfer hook executed during the simulated transfer" },
  { re: /insufficient (funds|lamports)|not enough/i, signal: "insufficient funds/lamports in simulation" },
  { re: /slippage|price impact/i, signal: "slippage / price-movement failure in simulation" },
  { re: /0x1771|SlippageToleranceExceeded/i, signal: "Jupiter slippage tolerance exceeded in simulation (quote went stale or price moved)" },
  { re: /custom program error: 0x1\b/i, signal: "program error 0x1 (insufficient funds) in simulation" },
];

export function classifyTrapSignals(err: string | null, logs: string[]): string[] {
  const haystack = [err ?? "", ...logs].join("\n");
  const hits = TRAP_PATTERNS.filter((p) => p.re.test(haystack)).map((p) => p.signal);
  return [...new Set(hits)];
}

/** Run an unsigned base64 VersionedTransaction through simulateTransaction. */
export async function simulateTxBase64(
  connection: Connection,
  txBase64: string,
): Promise<SimulationOutcome> {
  const tx = VersionedTransaction.deserialize(Buffer.from(txBase64, "base64"));
  const res = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
  });
  const err = res.value.err ? JSON.stringify(res.value.err) : null;
  const logs = res.value.logs ?? [];
  return {
    ok: err === null,
    err,
    unitsConsumed: res.value.unitsConsumed ?? null,
    logTail: logs.slice(-8),
    trapSignals: classifyTrapSignals(err, logs),
  };
}
