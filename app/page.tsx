"use client";

/**
 * Day-3 panel: Paper NAV -> Realizable Exit Value waterfall, per-holding
 * audit table + verdict cards, agent Exit Plan, and the two signing flows
 * (safe exit / rent rescue). The server only assembles UNSIGNED
 * transactions; signing happens here, in the user's own Phantom wallet,
 * after an explicit click. BLOCK / UNEXITABLE holdings get no sell button.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Buffer } from "buffer";
import { VersionedTransaction } from "@solana/web3.js";
import type { AuditReport, AuditedHolding } from "@/src/core/audit";
import type { ExitPlanReport } from "@/src/agent/planner";

if (typeof globalThis !== "undefined" && !(globalThis as any).Buffer) {
  (globalThis as any).Buffer = Buffer;
}

interface PhantomProvider {
  isPhantom?: boolean;
  publicKey?: { toString(): string };
  connect(): Promise<{ publicKey: { toString(): string } }>;
  signAndSendTransaction(tx: VersionedTransaction): Promise<{ signature: string }>;
}
const phantom = (): PhantomProvider | null =>
  typeof window !== "undefined" ? ((window as any).solana as PhantomProvider) ?? null : null;

const usd = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const pct = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : `${(v * 100).toFixed(2)}%`;
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

interface BuiltTx {
  txBase64: string;
  byteLength: number;
  memo: string | null;
  simulation: { ok: boolean; err: string | null; trapSignals: string[] };
  source: string;
  quote?: { outUsd: number | null; priceImpactPct: number | null } | null;
}

export default function Home() {
  const [report, setReport] = useState<AuditReport | null>(null);
  const [capturedLabel, setCapturedLabel] = useState<string | null>(null);
  const [walletInput, setWalletInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState<string | null>(null);
  const [strategy, setStrategy] = useState("slippage cap 3%, rescue the zombies");
  const [plan, setPlan] = useState<ExitPlanReport | null>(null);
  const [built, setBuilt] = useState<{ title: string; txs: BuiltTx[] } | null>(null);
  const [txStatus, setTxStatus] = useState<string | null>(null);
  const [scanStages, setScanStages] = useState<Record<string, string>>({});

  const loadDemo = useCallback(async (id = "high-haircut") => {
    setBusy("Loading captured demo audit…");
    setError(null);
    try {
      const r = await fetch(`/api/demo?id=${id}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setReport(d.report);
      setCapturedLabel(d.label);
      setPlan(null);
      setBuilt(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    void loadDemo();
  }, [loadDemo]);

  async function runLiveAudit() {
    const wallet = walletInput.trim();
    if (!wallet) return;
    setBusy("Live audit running…");
    setScanStages({});
    setError(null);
    try {
      const r = await fetch("/api/audit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet, limit: 8, stream: true }),
      });
      if (!r.ok || !r.body) {
        const d = await r.json().catch(() => ({}));
        throw new Error(d.error ?? `HTTP ${r.status}`);
      }
      // NDJSON progress: holdings -> ladder -> telemetry -> simulation.
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let done = false;
      while (!done) {
        const chunk = await reader.read();
        done = chunk.done;
        buf += decoder.decode(chunk.value ?? new Uint8Array(), { stream: !done });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.type === "progress") {
            setScanStages((prev) => ({ ...prev, [ev.stage]: ev.detail }));
          } else if (ev.type === "result") {
            setReport(ev.report);
            setCapturedLabel(ev.cached ? "📸 Served from the 10-minute wallet cache." : null);
            setPlan(null);
            setBuilt(null);
          } else if (ev.type === "error") {
            throw new Error(ev.error);
          }
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function connectWallet() {
    const p = phantom();
    if (!p?.isPhantom) {
      setError("Phantom not detected in this browser — install it to sign; auditing works without it.");
      return;
    }
    try {
      const res = await p.connect();
      setConnected(res.publicKey.toString());
      setWalletInput(res.publicKey.toString());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function buildPlan() {
    if (!report) return;
    setBusy("Agent is planning your exit…");
    setError(null);
    try {
      const r = await fetch("/api/plan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ report, strategy }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setPlan(d.plan);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const cgTimestamp = useMemo(() => {
    if (!report) return new Date().toISOString();
    const first = report.holdings.find((h) => h.provenance?.price?.fetchedAt);
    return first?.provenance.price.fetchedAt ?? report.generatedAt;
  }, [report]);

  async function buildSell(h: AuditedHolding) {
    if (!report || !h.result || !h.exitPlan?.maxSafeFraction) return;
    const fraction = h.exitPlan.maxSafeFraction;
    const amountRaw = ((BigInt(h.amountRaw) * BigInt(Math.round(fraction * 100))) / 100n).toString();
    setBusy(`Building unsigned sell transaction for ${h.symbol ?? short(h.mint)} (fresh quote + simulate)…`);
    setError(null);
    setTxStatus(null);
    try {
      const r = await fetch("/api/tx/sell", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          wallet: report.wallet,
          mint: h.mint,
          ata: h.ata,
          amountRaw,
          decimals: h.decimals,
          verdict: h.result.verdict,
          score: h.result.score,
          haircutBps: h.haircutBps,
          cgTimestamp,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setBuilt({
        title: `Safe exit — sell ${(fraction * 100).toFixed(0)}% of ${h.symbol ?? short(h.mint)} → USDC`,
        txs: [d as BuiltTx],
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function buildRescue() {
    if (!report?.rescuePlan) return;
    setBusy("Rebuilding rescue transactions with a fresh blockhash + simulating…");
    setError(null);
    setTxStatus(null);
    try {
      const candidates = report.rescuePlan.candidates.map((c) => {
        const h = report.holdings.find((x) => x.ata === c.ata);
        return { ...c, decimals: h?.decimals ?? 0 };
      });
      const r = await fetch("/api/tx/rescue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: report.wallet, candidates, cgTimestamp }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setBuilt({
        title:
          `Rent rescue — burn zombies + close ${candidates.length - (d.droppedAccounts?.length ?? 0)} account(s)` +
          (d.droppedAccounts?.length
            ? ` (${d.droppedAccounts.length} already closed on-chain, dropped)`
            : ""),
        txs: d.transactions,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function signBuilt(tx: BuiltTx) {
    const p = phantom();
    if (!p?.isPhantom || !connected) {
      setError("Connect Phantom first — signing happens only in your wallet.");
      return;
    }
    if (report && connected !== report.wallet) {
      setError(
        `Connected wallet ${short(connected)} does not own the audited positions (${short(report.wallet)}) — refusing to sign.`,
      );
      return;
    }
    try {
      setTxStatus("Waiting for your signature in Phantom…");
      const bytes = Uint8Array.from(atob(tx.txBase64), (c) => c.charCodeAt(0));
      const vtx = VersionedTransaction.deserialize(bytes);
      const { signature } = await p.signAndSendTransaction(vtx);
      setTxStatus(`Sent by your wallet. Signature: ${signature}`);
    } catch (e) {
      setTxStatus(`Signing cancelled or failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const s = report?.summary;
  const haircutUsd =
    s && s.paperNavUsd !== null && s.realizableExitValueUsd !== null
      ? s.paperNavUsd - s.realizableExitValueUsd
      : null;

  return (
    <main className="wrap">
      <header className="hero">
        <div className="kicker">Long-Tail Exit &amp; Wallet Guardian · Powered by CoinGecko API</div>
        <h1>
          Phantom shows your paper balance.
          <br />
          We show — <em>and rescue</em> — what you can actually exit.
        </h1>
        <p>
          Every long-tail holding is checked against CoinGecko fair price, Jupiter executable price,
          pool depth and Token-2022 traps. Verdicts are deterministic and evidence-backed; exits and
          rent rescues are unsigned transactions your own wallet signs. The server never sees a key.
        </p>
      </header>

      <section className="panel">
        <div className="row">
          <input
            type="text"
            placeholder="Solana wallet address…"
            value={walletInput}
            onChange={(e) => setWalletInput(e.target.value)}
          />
          <button onClick={runLiveAudit} disabled={!!busy || !walletInput.trim()}>
            Audit wallet (live)
          </button>
          <button className="secondary" onClick={() => loadDemo("healthy")} disabled={!!busy}>
            🟢 Healthy wallet
          </button>
          <button className="secondary" onClick={() => loadDemo("high-haircut")} disabled={!!busy}>
            🟠 High-haircut long-tail
          </button>
          <button className="secondary" onClick={() => loadDemo("zombie-trap")} disabled={!!busy}>
            🧟 Zombie trap
          </button>
          <button className="secondary" onClick={connectWallet}>
            {connected ? `Phantom ${short(connected)}` : "Connect Phantom"}
          </button>
        </div>
        {busy && <p className="small">⏳ {busy}</p>}
        {Object.keys(scanStages).length > 0 && (
          <ol className="small" style={{ margin: "4px 0 8px 18px", padding: 0 }}>
            {(
              [
                ["holdings", "RPC holdings (SPL + Token-2022)"],
                ["ladder", "Jupiter 25/50/100% exit ladder"],
                ["telemetry", "CoinGecko telemetry (30d OHLCV + trades)"],
                ["simulation", "Safety simulation (simulateTransaction)"],
              ] as const
            ).map(([key, label]) => (
              <li key={key}>
                {scanStages[key] ? "✅" : "⬜"} {label}
                {scanStages[key] ? <span> — {scanStages[key]}</span> : null}
              </li>
            ))}
          </ol>
        )}
        {error && <p className="small error">⚠️ {error}</p>}
        {capturedLabel && report && <p className="small">📸 {capturedLabel}</p>}
        {report && (
          <p className="small">
            Wallet <span className="mono">{report.wallet}</span> · data mode {report.dataMode} ·{" "}
            {new Date(report.generatedAt).toLocaleString()} · {s?.tokenAccounts} token accounts,{" "}
            {s?.deepAudited} deep-audited
          </p>
        )}
      </section>

      {report && s && (
        <>
          <section className="panel" aria-label="Liquidity waterfall">
            <div className="kicker">The liquidity haircut</div>
            <div className="waterfall">
              <div className="wf-card">
                <div className="label">Paper NAV (CoinGecko price)</div>
                <div className="value">{usd(s.paperNavUsd)}</div>
                <div className="small">What your wallet app shows you.</div>
                <div className="bar"><div style={{ width: "100%" }} /></div>
              </div>
              <div className="wf-card">
                <div className="label">Liquidity haircut</div>
                <div className="value" style={{ color: "var(--warn)" }}>
                  −{usd(haircutUsd)}
                </div>
                <div className="small">
                  {s.liquidityHaircutBps ?? "—"} bps lost to thin pools &amp; price impact.
                </div>
                <div className="bar haircut">
                  <div style={{ width: `${Math.min(100, (s.liquidityHaircutBps ?? 0) / 100)}%` }} />
                </div>
              </div>
              <div className="wf-card">
                <div className="label">Realizable exit value (Jupiter)</div>
                <div className="value" style={{ color: "var(--accent)" }}>
                  {usd(s.realizableExitValueUsd)}
                </div>
                <div className="small">What a full exit would actually realise today.</div>
                <div className="bar">
                  <div
                    style={{
                      width: `${s.paperNavUsd ? Math.min(100, ((s.realizableExitValueUsd ?? 0) / s.paperNavUsd) * 100) : 0}%`,
                    }}
                  />
                </div>
              </div>
              <div className="wf-card">
                <div className="label">Trapped / rescuable</div>
                <div className="value">
                  {s.zombieAccounts} 🧟 · {s.emptyAccounts} empty
                </div>
                <div className="small">
                  Verdicts: ALLOW {s.verdictCounts.ALLOW} · WARN {s.verdictCounts.WARN} · BLOCK{" "}
                  {s.verdictCounts.BLOCK} · UNEXITABLE {s.verdictCounts.UNEXITABLE}
                  {s.trappedUsd !== undefined && (
                    <> · trapped {usd(s.trappedUsd)} · {s.listedOnCoinGecko ?? 0} listed on CoinGecko main site (CEX escape route)</>
                  )}
                </div>
              </div>
            </div>
          </section>

          <section className="panel" aria-label="Agent exit plan">
            <div className="kicker">Agent exit plan</div>
            <p className="small">
              Tell the agent your constraints in plain language — it orchestrates the audit into an
              ordered plan. Numbers come only from the report; BLOCK/UNEXITABLE never become sells.
            </p>
            <div className="row">
              <input
                type="text"
                value={strategy}
                onChange={(e) => setStrategy(e.target.value)}
                placeholder="e.g. slippage cap 3%, don't touch JUP, rescue the zombies"
              />
              <button onClick={buildPlan} disabled={!!busy}>
                Plan my exit
              </button>
            </div>
            {plan && (
              <div>
                <ul className="tight small">
                  {plan.reasoningChain.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
                {plan.steps.map((step) => (
                  <div key={step.order} className={`step ${step.kind}`}>
                    <strong>
                      {step.order}. {step.kind === "rescue" ? "🧟 Rent rescue" : `Sell ${step.symbol ?? ""}`}{" "}
                    </strong>
                    {step.verdict && <span className={`chip ${step.verdict === "RESCUE" ? "ZOMBIE" : step.verdict}`}>{step.verdict}</span>}{" "}
                    {step.priority === "URGENT_DECAY" && <span className="chip BLOCK">🚨 URGENT_DECAY</span>}{" "}
                    {step.cgRules?.map((r) => (
                      <span key={r} className="chip WARN">CoinGecko: {r}</span>
                    ))}{" "}
                    <span className="small">
                      {step.kind === "sell"
                        ? `clips [${step.tranches.map((t) => `${(t * 100).toFixed(0)}%`).join(", ")}] · expected ${usd(step.expectedUsd)}`
                        : `reclaims ${step.expectedSol?.toFixed(6)} SOL`}
                    </span>
                    <ul className="tight small">
                      {step.reasoning.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </div>
                ))}
                {plan.skipped.length > 0 && (
                  <details>
                    <summary>Skipped holdings ({plan.skipped.length}) — with reasons</summary>
                    <ul className="tight small">
                      {plan.skipped.map((k) => (
                        <li key={k.mint}>
                          {k.symbol ?? short(k.mint)} {k.verdict ? `(${k.verdict})` : ""}: {k.reason}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
          </section>

          {report.rescuePlan && report.rescuePlan.candidates.length > 0 && (
            <section className="panel" aria-label="Rent rescue">
              <div className="kicker">Rent rescue</div>
              <p className="small">
                {report.rescuePlan.candidates.length} dead account(s) lock{" "}
                {report.rescuePlan.totalRentSol.toFixed(6)} SOL. Burn zombies + close empties in{" "}
                {report.rescuePlan.transactions.length} unsigned transaction(s), each carrying SPL
                Memo audit evidence and simulate-verified.
              </p>
              <ul className="tight small">
                {report.rescuePlan.candidates.map((c) => (
                  <li key={c.ata}>
                    <span className="chip ZOMBIE">{c.kind}</span> <span className="mono">{short(c.ata)}</span>{" "}
                    mint <span className="mono">{short(c.mint)}</span> ({c.program}) — {c.reason}
                  </li>
                ))}
              </ul>
              <button onClick={buildRescue} disabled={!!busy}>
                Build unsigned rescue transaction(s)
              </button>
            </section>
          )}

          {built && (
            <section className="panel" aria-label="Unsigned transaction">
              <div className="kicker">Unsigned transaction — your wallet signs</div>
              <p>
                <strong>{built.title}</strong>
              </p>
              {built.txs.map((tx, i) => (
                <div key={i} className="step">
                  <div className="small">
                    {tx.byteLength} bytes · simulation{" "}
                    {tx.simulation.ok ? "✅ OK" : `❌ FAILED ${tx.simulation.err ?? ""}`}
                    {tx.quote?.outUsd != null && <> · fresh quote out {usd(tx.quote.outUsd)} (impact {pct(tx.quote.priceImpactPct)})</>}
                    {tx.simulation.trapSignals.length > 0 && <> · traps: {tx.simulation.trapSignals.join("; ")}</>}
                  </div>
                  {tx.memo && <div className="mono small">Memo: {tx.memo}</div>}
                  <div className="small">Source: {tx.source}</div>
                  <div className="row" style={{ marginTop: 8 }}>
                    <button onClick={() => signBuilt(tx)} disabled={!tx.simulation.ok}>
                      Sign &amp; send with Phantom
                    </button>
                    {!connected && <span className="small">Connect Phantom (owner wallet) to sign.</span>}
                    {connected && connected !== report.wallet && (
                      <span className="small error">
                        Connected wallet doesn&apos;t own these positions — signing disabled for safety.
                      </span>
                    )}
                  </div>
                </div>
              ))}
              {txStatus && <p className="small">{txStatus}</p>}
            </section>
          )}

          <section className="panel" aria-label="Audit table">
            <div className="kicker">Per-holding audit</div>
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>Token</th>
                    <th>Verdict</th>
                    <th>Paper</th>
                    <th>Realizable</th>
                    <th className="hide-sm">Haircut</th>
                    <th className="hide-sm">Ladder (max safe clip)</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {report.holdings.map((h) => (
                    <tr key={h.ata}>
                      <td>
                        <strong>{h.symbol ?? "?"}</strong>{" "}
                        {h.zombie?.zombie && <span className="chip ZOMBIE">ZOMBIE</span>}{" "}
                        {h.listing?.listed === true && (
                          <span className="chip ALLOW" title={`CoinGecko main site: ${h.listing.coinId}`}>
                            CG-listed
                          </span>
                        )}
                        {h.listing?.listed === false && <span className="chip NONE">DEX-only</span>}
                        <div className="small mono">
                          {short(h.mint)} · {h.program}
                        </div>
                        {h.result && (
                          <details>
                            <summary>Evidence &amp; deductions</summary>
                            <ul className="tight small">
                              <li>Score {h.result.score}/100</li>
                              {h.result.deductions.map((d, i) => (
                                <li key={i}>
                                  −{d.points} {d.rule}: {d.evidence}
                                </li>
                              ))}
                              <li>
                                CoinGecko {usd(h.evidence.cgPriceUsd)} · Jupiter exec{" "}
                                {usd(h.evidence.jupiter?.executablePriceUsd)} · impact{" "}
                                {pct(h.evidence.jupiter?.priceImpactPct)} · pool reserve{" "}
                                {usd(h.evidence.mainPool?.reserveUsd)}
                              </li>
                              <li>
                                Mint authority {h.evidence.mintAuthority ?? "renounced"} · freeze{" "}
                                {h.evidence.freezeAuthority ?? "renounced"} · top-1{" "}
                                {pct(h.evidence.top1Share)} / top-10 {pct(h.evidence.top10Share)} (upper bounds)
                              </li>
                              {h.secondOrder && (
                                <li>
                                  📉 Top-3 trapped — {h.secondOrder.missedExitSentence}
                                  {h.secondOrder.trades && (
                                    <>
                                      {" "}Recent pool flow: {h.secondOrder.trades.buys} buys ({usd(h.secondOrder.trades.buyVolumeUsd)}) vs{" "}
                                      {h.secondOrder.trades.sells} sells ({usd(h.secondOrder.trades.sellVolumeUsd)}), imbalance{" "}
                                      {h.secondOrder.trades.imbalance !== null
                                        ? h.secondOrder.trades.imbalance.toFixed(2)
                                        : "—"}
                                      .
                                    </>
                                  )}
                                </li>
                              )}
                              {h.sellSimulation && (
                                <li>
                                  Sell simulation: {h.sellSimulation.status}
                                  {h.sellSimulation.memo ? ` · memo ${h.sellSimulation.memo}` : ""}
                                </li>
                              )}
                              <li className="mono">
                                Sources: {Object.entries(h.provenance).map(([k, v]) => `${k}=${v.source}`).join(" · ")}
                              </li>
                            </ul>
                          </details>
                        )}
                      </td>
                      <td>
                        {h.result ? (
                          <span className={`chip ${h.result.verdict}`}>{h.result.verdict} {h.result.score}</span>
                        ) : (
                          <span className="chip NONE">price-only</span>
                        )}
                      </td>
                      <td>{usd(h.positionUsd)}</td>
                      <td>{usd(h.realizableUsd)}</td>
                      <td className="hide-sm">{h.haircutBps ?? "—"} bps</td>
                      <td className="hide-sm small">
                        {h.exitPlan
                          ? h.exitPlan.maxSafeFraction
                            ? `${(h.exitPlan.maxSafeFraction * 100).toFixed(0)}% · ${h.exitPlan.strategy}`
                            : "no safe clip"
                          : "—"}
                      </td>
                      <td>
                        {h.result &&
                        (h.result.verdict === "ALLOW" || h.result.verdict === "WARN") &&
                        !h.zombie?.zombie &&
                        h.exitPlan?.maxSafeFraction ? (
                          <button className="secondary" onClick={() => buildSell(h)} disabled={!!busy}>
                            Build exit tx
                          </button>
                        ) : (
                          <span className="small">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="tight small">
              {report.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </section>
        </>
      )}

      <footer className="footer">
        Powered by CoinGecko API · Jupiter executable prices · Solana RPC evidence. Deterministic
        engine — no number on this page is generated by a language model. Unsigned transactions only;
        your wallet is the only signer. Also available as MCP tools: audit_wallet_exit /
        simulate_exit_route / build_rescue_plan (<span className="mono">npm run mcp</span>).
      </footer>
    </main>
  );
}
