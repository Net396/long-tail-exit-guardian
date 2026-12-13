/**
 * Mainnet rescue proof (Day 6 hardening) — burner wallet, tiny amounts.
 *
 * Purpose: produce ONE real mainnet BurnChecked + CloseAccount + SPL Memo
 * transaction (Solscan-verifiable) so the "rescue" claim is chain-proven,
 * per the Gemini pre-submission review. The burner wallet is disposable;
 * the user's Phantom wallet is never touched.
 *
 * Flow (--send only, after the user funds the burner with ~0.05 SOL):
 *   1. Create dust mints we control: 1 classic SPL + 1 Token-2022 with a
 *      TransferFeeConfig extension (+ 1 empty SPL account, close-only).
 *   2. Mint dust; for Token-2022 route a transfer through a temp account
 *      so a withheld transfer fee actually accrues in the burner ATA.
 *   3. Rescue tx (engine memo evidence): withdraw withheld fees first if
 *      present (they block CloseAccount), then BurnChecked + CloseAccount
 *      for every account, SPL Memo audit hash embedded. Simulated first;
 *      aborted if simulation fails.
 *   4. Print the Solscan link + rent reclaimed. Optional --sell adds a
 *      tiny Jupiter SOL->USDC sell with the same memo evidence.
 *
 * Default mode is DRY-RUN: balance check + offline instruction-assembly
 * verification. Nothing is signed or sent without --send --confirm-funded.
 * The burner secret lives in ./.burner.json (gitignored, chmod 600) and
 * is never printed.
 */
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionMessage, VersionedTransaction, sendAndConfirmTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ExtensionType, getMintLen,
  getAssociatedTokenAddressSync, createAssociatedTokenAccountInstruction,
  createInitializeMintInstruction, createInitializeTransferFeeConfigInstruction,
  createMintToCheckedInstruction, createTransferCheckedWithFeeInstruction,
  createBurnCheckedInstruction, createCloseAccountInstruction,
  createWithdrawWithheldTokensFromAccountsInstruction,
  getAccount, getTransferFeeAmount,
} from "@solana/spl-token";
import { loadConfig } from "../src/core/config.js";
import { buildMemoInstruction, simulateTxBase64 } from "../src/core/txbuild.js";
import { buildAuditMemo, computeAuditHash } from "../src/core/exit.js";
import { JupiterClient, WSOL_MINT } from "../src/core/jupiter.js";
import { composeSellTransaction } from "../src/core/txbuild.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STATE_PATH = resolve(ROOT, ".burner-state.json");
const args = new Set(process.argv.slice(2));
const SEND = args.has("--send") && args.has("--confirm-funded");
const SELL = args.has("--sell");
const MIN_BALANCE_SOL = 0.03;
const DECIMALS = 6;

function loadBurner(): Keypair {
  const raw = JSON.parse(readFileSync(resolve(ROOT, ".burner.json"), "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

interface State {
  splMint?: string; splAta?: string;
  t22Mint?: string; t22Ata?: string; tempAta?: string;
  emptyAta?: string; emptyMint?: string;
  rescueTx?: string; sellTx?: string;
}
const loadState = (): State =>
  existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, "utf8")) : {};
const saveState = (s: State) => writeFileSync(STATE_PATH, JSON.stringify(s, null, 2));

const sol = (lamports: number) => (lamports / 1e9).toFixed(6);

async function sendIxs(
  connection: Connection, payer: Keypair, ixs: TransactionInstruction[],
  extraSigners: Keypair[] = [],
): Promise<string> {
  const tx = new Transaction().add(...ixs);
  return sendAndConfirmTransaction(connection, tx, [payer, ...extraSigners], {
    commitment: "confirmed",
  });
}

async function main() {
  const cfg = loadConfig();
  const connection = new Connection(cfg.solanaRpcUrl, "confirmed");
  const burner = loadBurner();
  const owner = burner.publicKey;
  const balance = await connection.getBalance(owner);
  console.log(`Burner: ${owner.toBase58()}`);
  console.log(`Balance: ${sol(balance)} SOL (need >= ${MIN_BALANCE_SOL} SOL; user funds ~0.05)`);

  if (!SEND) {
    // ---- dry-run: offline assembly verification, nothing signed/sent ----
    const dummyMint = Keypair.generate().publicKey;
    const dummyAta = getAssociatedTokenAddressSync(dummyMint, owner);
    const memo = buildAuditMemo({
      auditHash: computeAuditHash({
        wallet: owner.toBase58(), mint: dummyMint.toBase58(), ata: dummyAta.toBase58(),
        amountRaw: "1000", verdict: "RESCUE", score: 0,
      }),
      cgTimestamp: new Date().toISOString(), haircutBps: null, verdict: "RESCUE",
    });
    const ixs = [
      buildMemoInstruction(memo),
      createWithdrawWithheldTokensFromAccountsInstruction(
        dummyMint, dummyAta, owner, [], [dummyAta], TOKEN_2022_PROGRAM_ID),
      createBurnCheckedInstruction(dummyAta, dummyMint, owner, 1000n, DECIMALS, [], TOKEN_2022_PROGRAM_ID),
      createCloseAccountInstruction(dummyAta, owner, owner, [], TOKEN_2022_PROGRAM_ID),
      createBurnCheckedInstruction(dummyAta, dummyMint, owner, 1000n, DECIMALS, [], TOKEN_PROGRAM_ID),
      createCloseAccountInstruction(dummyAta, owner, owner, [], TOKEN_PROGRAM_ID),
    ];
    const msg = new TransactionMessage({
      payerKey: owner,
      recentBlockhash: "11111111111111111111111111111111",
      instructions: ixs,
    }).compileToV0Message();
    const bytes = new VersionedTransaction(msg).serialize().length;
    console.log(`Dry-run OK: rescue instruction set assembles (${ixs.length} ixs, ${bytes} bytes, memo "${memo}").`);
    console.log("Plan: create SPL dust + Token-2022 transfer-fee dust (withheld fee accrued) + 1 empty ATA,");
    console.log("then ONE rescue tx: withdraw withheld -> BurnChecked -> CloseAccount x3 + SPL Memo.");
    console.log("Estimated setup rent ~0.012 SOL, of which ATA rent (~0.0061 SOL) is reclaimed by the rescue.");
    console.log(balance / 1e9 >= MIN_BALANCE_SOL
      ? "Burner is funded. Re-run with --send --confirm-funded to execute (add --sell for the optional Jupiter sell)."
      : `Waiting for funding: send ~0.05 SOL to ${owner.toBase58()}, then re-run with --send --confirm-funded.`);
    return;
  }

  if (balance / 1e9 < MIN_BALANCE_SOL) {
    throw new Error(`Burner balance ${sol(balance)} SOL < ${MIN_BALANCE_SOL} SOL — not funded yet, aborting.`);
  }
  const state = loadState();
  const rentExempt = async (space: number) =>
    connection.getMinimumBalanceForRentExemption(space);

  // ---- 1. classic SPL dust mint + ATA + mint -----------------------------
  if (!state.splMint) {
    const mint = Keypair.generate();
    const ata = getAssociatedTokenAddressSync(mint.publicKey, owner);
    await sendIxs(connection, burner, [
      SystemProgram.createAccount({
        fromPubkey: owner, newAccountPubkey: mint.publicKey,
        space: getMintLen([]), lamports: await rentExempt(getMintLen([])),
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeMintInstruction(mint.publicKey, DECIMALS, owner, null, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(owner, ata, owner, mint.publicKey),
      createMintToCheckedInstruction(mint.publicKey, ata, owner, 1000n, DECIMALS),
    ], [mint]);
    state.splMint = mint.publicKey.toBase58();
    state.splAta = ata.toBase58();
    saveState(state);
    console.log(`SPL dust ready: mint ${state.splMint}, ATA ${state.splAta} (1000 raw units)`);
  }

  // ---- 2. Token-2022 transfer-fee dust, withheld fee accrued -------------
  if (!state.t22Mint) {
    const mint = Keypair.generate();
    const temp = Keypair.generate(); // ephemeral holder; burner pays rent/fees
    const mintLen = getMintLen([ExtensionType.TransferFeeConfig]);
    const tempAta = getAssociatedTokenAddressSync(mint.publicKey, temp.publicKey, false, TOKEN_2022_PROGRAM_ID);
    const ata = getAssociatedTokenAddressSync(mint.publicKey, owner, false, TOKEN_2022_PROGRAM_ID);
    await sendIxs(connection, burner, [
      SystemProgram.createAccount({
        fromPubkey: owner, newAccountPubkey: mint.publicKey,
        space: mintLen, lamports: await rentExempt(mintLen),
        programId: TOKEN_2022_PROGRAM_ID,
      }),
      // 1% transfer fee, withdraw authority = burner (so rescue can withdraw).
      createInitializeTransferFeeConfigInstruction(mint.publicKey, owner, owner, 100, 1_000_000n, TOKEN_2022_PROGRAM_ID),
      createInitializeMintInstruction(mint.publicKey, DECIMALS, owner, null, TOKEN_2022_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(owner, tempAta, temp.publicKey, mint.publicKey, TOKEN_2022_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(owner, ata, owner, mint.publicKey, TOKEN_2022_PROGRAM_ID),
      createMintToCheckedInstruction(mint.publicKey, tempAta, owner, 100_000n, DECIMALS, [], TOKEN_2022_PROGRAM_ID),
    ], [mint]);
    // Transfer temp -> burner: 1% fee withheld inside the burner ATA.
    await sendIxs(connection, burner, [
      createTransferCheckedWithFeeInstruction(
        tempAta, mint.publicKey, ata, temp.publicKey, 100_000n, DECIMALS, 1000n, [], TOKEN_2022_PROGRAM_ID),
    ], [temp]);
    state.t22Mint = mint.publicKey.toBase58();
    state.t22Ata = ata.toBase58();
    state.tempAta = tempAta.toBase58();
    saveState(state);
    console.log(`Token-2022 dust ready: mint ${state.t22Mint}, ATA ${state.t22Ata} (withheld fee accrued)`);
  }

  // ---- 3. empty SPL account (close-only candidate) -----------------------
  if (!state.emptyAta) {
    const mint = Keypair.generate();
    const ata = getAssociatedTokenAddressSync(mint.publicKey, owner);
    await sendIxs(connection, burner, [
      SystemProgram.createAccount({
        fromPubkey: owner, newAccountPubkey: mint.publicKey,
        space: getMintLen([]), lamports: await rentExempt(getMintLen([])),
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeMintInstruction(mint.publicKey, DECIMALS, owner, null, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(owner, ata, owner, mint.publicKey),
    ], [mint]);
    state.emptyMint = mint.publicKey.toBase58();
    state.emptyAta = ata.toBase58();
    saveState(state);
    console.log(`Empty account ready: ATA ${state.emptyAta}`);
  }

  // ---- 4. the rescue transaction ------------------------------------------
  if (!state.rescueTx) {
    const accounts = [
      { ata: state.splAta!, mint: state.splMint!, program: TOKEN_PROGRAM_ID },
      { ata: state.t22Ata!, mint: state.t22Mint!, program: TOKEN_2022_PROGRAM_ID },
      { ata: state.emptyAta!, mint: state.emptyMint!, program: TOKEN_PROGRAM_ID },
    ];
    let rentLamports = 0;
    const ixs: TransactionInstruction[] = [];
    const memo = buildAuditMemo({
      auditHash: computeAuditHash({
        wallet: owner.toBase58(),
        mint: accounts.map((a) => a.mint).join(","),
        ata: accounts.map((a) => a.ata).join(","),
        amountRaw: "burner-proof", verdict: "RESCUE", score: 0,
      }),
      cgTimestamp: new Date().toISOString(), haircutBps: null, verdict: "RESCUE",
    });
    ixs.push(buildMemoInstruction(memo));
    for (const a of accounts) {
      const ataPk = new PublicKey(a.ata);
      const info = await connection.getAccountInfo(ataPk);
      if (!info) throw new Error(`ATA ${a.ata} not found — setup incomplete.`);
      rentLamports += info.lamports;
      const acc = await getAccount(connection, ataPk, "confirmed", a.program);
      let amount = acc.amount;
      if (a.program.equals(TOKEN_2022_PROGRAM_ID)) {
        const withheld = getTransferFeeAmount(acc)?.withheldAmount ?? 0n;
        if (withheld > 0n) {
          // Withheld fees block CloseAccount; withdraw them into the ATA
          // first, then burn the full (increased) balance.
          ixs.push(createWithdrawWithheldTokensFromAccountsInstruction(
            new PublicKey(a.mint), ataPk, owner, [], [ataPk], TOKEN_2022_PROGRAM_ID));
          amount += withheld;
          console.log(`Withheld transfer fee ${withheld} raw units -> withdraw before burn/close.`);
        }
      }
      if (amount > 0n) {
        ixs.push(createBurnCheckedInstruction(
          ataPk, new PublicKey(a.mint), owner, amount, DECIMALS, [], a.program));
      }
      ixs.push(createCloseAccountInstruction(ataPk, owner, owner, [], a.program));
    }
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: owner, recentBlockhash: blockhash, instructions: ixs,
    }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    const sim = await simulateTxBase64(connection, Buffer.from(tx.serialize()).toString("base64"));
    console.log(`Rescue simulation: ok=${sim.ok} err=${sim.err ?? "none"} units=${sim.unitsConsumed ?? "n/a"}`);
    if (!sim.ok) throw new Error(`Rescue simulation failed, NOT sending. Logs: ${sim.logTail.join(" | ")}`);
    tx.sign([burner]);
    const sig = await connection.sendTransaction(tx);
    await connection.confirmTransaction(sig, "confirmed");
    state.rescueTx = sig;
    saveState(state);
    console.log(`RESCUE TX: https://solscan.io/tx/${sig}`);
    console.log(`Memo: ${memo}`);
    console.log(`Rent reclaimed: ${sol(rentLamports)} SOL (3 accounts closed)`);
  } else {
    console.log(`Rescue already done: https://solscan.io/tx/${state.rescueTx}`);
  }

  // ---- 5. optional tiny Jupiter sell (SOL -> USDC) ------------------------
  if (SELL && !state.sellTx) {
    const jup = new JupiterClient(cfg);
    const lamports = 5_000_000; // 0.005 SOL
    const quote = await jup.quoteAmount(WSOL_MINT, String(lamports), 9, 100);
    if (!quote.hasRoute || !quote.raw) throw new Error("Jupiter has no SOL->USDC route right now.");
    const memo = buildAuditMemo({
      auditHash: computeAuditHash({
        wallet: owner.toBase58(), mint: WSOL_MINT, ata: owner.toBase58(),
        amountRaw: String(lamports), verdict: "ALLOW", score: 100,
      }),
      cgTimestamp: new Date().toISOString(), haircutBps: 0, verdict: "ALLOW",
    });
    const { instructions } = await jup.buildSwapInstructions(quote.raw, owner.toBase58());
    const composed = await composeSellTransaction(connection, owner.toBase58(), memo, instructions);
    const sim = await simulateTxBase64(connection, composed.txBase64);
    console.log(`Sell simulation: ok=${sim.ok} err=${sim.err ?? "none"}`);
    if (!sim.ok) throw new Error(`Sell simulation failed, NOT sending. Logs: ${sim.logTail.join(" | ")}`);
    const tx = VersionedTransaction.deserialize(Buffer.from(composed.txBase64, "base64"));
    tx.sign([burner]);
    const sig = await connection.sendTransaction(tx);
    await connection.confirmTransaction(sig, "confirmed");
    state.sellTx = sig;
    saveState(state);
    console.log(`SELL TX: https://solscan.io/tx/${sig} (memo ${memo})`);
  }

  const after = await connection.getBalance(owner);
  console.log(`Burner balance after: ${sol(after)} SOL`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
