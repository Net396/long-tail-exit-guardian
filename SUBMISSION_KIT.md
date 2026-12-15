# SUBMISSION_KIT — Long-Tail Exit & Wallet Guardian

Superteam Earn × CoinGecko Hackathon「Long Tail: AI Agents with CoinGecko Data」
截止：2026-12-15 23:59 UTC（北京时间 12-16 07:59）· 最终提交由作者本人在手机完成
本文件是我们自己的提交包装：提交表单逐项照抄、视频脚本、证据清单、提交前检查。
**密钥绝不进本文件/仓库/视频画面。**

---

## 1. 一句话命题（所有材料第一句）

> **Phantom shows your paper balance. We show — and rescue — what you can actually exit.**

中文：钱包显示的是账面余额；我们显示并救回你真正能退出来的钱。

## 2. 提交表单文案（照抄区）

**Title**
Long-Tail Exit & Wallet Guardian — Paper NAV vs. Realizable Exit Value for Solana wallets

**Short description（一两句版）**
An agent that audits whether you can actually get OUT of your Solana long-tail
positions: Paper NAV → Realizable Exit Value haircut waterfall, per-position
ALLOW/WARN/BLOCK/UNEXITABLE verdicts with full provenance, and a rescue loop
(safe exit + zombie burn/close rent recovery) signed by your own wallet.
Powered by CoinGecko API.

**Long description**
Buying a long-tail token on Solana takes one click. Exiting is where people get
hurt: thin pools, executable prices far below chart prices, un-renounced
authorities, Token-2022 traps (transfer fees, permanent delegates,
non-transferable), zombie positions whose rent exceeds their value — or no
route out at all.

Long-Tail Exit & Wallet Guardian takes any Solana wallet and prices the exit,
not the chart. The first screen is a Paper NAV → Realizable Exit Value
waterfall: every SPL / Token-2022 position is quoted at Jupiter for the
holder's *full size* and cross-checked against the CoinGecko fair price, so
the haircut and the trapped amount are explicit. Each position then gets a
deterministic Exit Safety Score (0–100) and verdict
(ALLOW / WARN / BLOCK / UNEXITABLE, fail-closed), built from CoinGecko Onchain
pool depth, batch fair prices and main-site listing status, Solana mint
authority + Token-2022 extension parsing, holder concentration, and — for the
top-3 trapped positions — CoinGecko OHLCV missed-exit cost and trades
buy/sell imbalance. Every number carries its source endpoint and timestamp.

The agent layer turns a plain-language strategy ("slippage cap 3%, don't touch
JUP, rescue the zombies") into an ordered Exit Plan with a reasoning chain, and
the same engine is exposed as three MCP tools (audit_wallet_exit,
simulate_exit_route, build_rescue_plan) for other agents. Actions close the
loop: safe-exit swaps and batched zombie burn/close rescue transactions are
assembled server-side as *unsigned* transactions, simulate-checked, stamped
with an SPL Memo audit proof (auditHash|cg_ts|haircut_bps|verdict), and signed
in the browser by the user's own Phantom wallet. The server never sees a
private key.

Three preset, scan-verified demo wallets (healthy / high-haircut /
zombie-trap) let judges see the full flow in seconds without connecting a
wallet; any wallet can be scanned live. 50/50 offline tests, production build
verified, CoinGecko Analyst API live-verified. Powered by CoinGecko API.

**Tech / tags**
TypeScript · Next.js · Solana web3.js · @solana/spl-token · Jupiter lite API ·
CoinGecko Onchain API (Analyst) · MCP

**Links（提交时填）**
- Repo: https://github.com/Net396/long-tail-exit-guardian
- Demo video (3 min): https://youtu.be/k74NzJNyRq4（约2:31，含 2026-12-14 真实 MCP 调用段；源文件 `video/long-tail-exit-guardian-demo.mp4`）
- Live demo: Render 公开链接待填（部署包就绪，作者 2026-12-15 登录 Render
  上线后填，预期 https://long-tail-exit-guardian.onrender.com）；本地亦可
  `npm install && npm run build && npm run start`，3 个预置钱包免连钱包秒开。
- Mainnet rescue proof (Solscan): 待填（作者 2026-12-15 往测试钱包充约
  0.05 SOL 后真发一笔救援交易，Solscan 链接填此处与 README）。

## 3. 证据清单（评委 30 秒能核到的）

| 证据 | 位置 |
|---|---|
| 3 个真实演示钱包 + 捕获报告（healthy 57bps / high-haircut 1188bps 被困 $156.50 / zombie 85 空 ATA 锁 0.06413 SOL） | `samples/demo-*.json`、`src/core/demoWallets.ts`（含验证日期与性状） |
| CoinGecko Analyst 实测（含 tokens/multi 路径式修正、OHLCV/trades 200、主站收录标注） | `DAY4-LOG.md`、`src/core/coingecko.ts` |
| 50/50 离线测试 + typecheck | `npm test`、`tests/` |
| 评分规则透明表 | README「Scoring」、`src/core/score.ts` |
| 未签名组装 + simulate + Memo 存证 | `src/core/txbuild.ts`、`src/agent/txflow.ts`、DAY2/DAY3-LOG |
| Agent 规划 + 3 工具 MCP | `src/agent/planner.ts`、`src/mcp.ts` |
| 逐日构建日志 Day1–Day5 | `DESIGN.md`、`DAY*-LOG.md` |

## 4. 3 分钟视频脚本（Day 6 录制，本地面板）

> Gemini 复评后按其分段建议微调（见 DAY5-LOG）；骨架如下，前 20 秒钉差异化。

- **0:00–0:20 命题**：面板首屏瀑布图特写。台词："Phantom shows your paper
  balance. We show — and rescue — what you can actually exit." 点 high-haircut
  预置：$1,316.76 → $1,160.26，被困 $156.50。
- **0:20–1:00 逐仓审计**：Glow BLOCK 卡展开——Token-2022、偏差、池深比、
  扣分证据逐条带来源；二阶句：距 30 天峰值错失撤退 $123.28（CoinGecko OHLCV）。
- **1:00–1:40 三档阶梯 + Agent 计划**：25/50/100% 报价阶梯；输入策略
  "slippage cap 3%, rescue the zombies" → Exit Plan 推理链。
- **1:40–2:30 救援闭环**：zombie-trap 预置：85 空 ATA 锁 0.06413 SOL →
  救援 4 笔未签名交易 → simulate 通过 → Phantom 签名界面（不真签或小额真签
  由作者本人决定）→ Memo 证据格式特写。
- **2:30–3:00 收尾**：healthy 预置对照（57bps）+ MCP 三工具一闪 +
  "Powered by CoinGecko API" + README 复现命令。台词收在命题句。

录制纪律：画面不出现 .env/密钥/邮箱；钱包地址只用公开演示钱包；
本地 `npm run build && npm run start` 后录；先彩排一遍计时。

## 5. 提交前检查表（12-15 缓冲日逐项打勾）

- [ ] `npm run typecheck` + `npm test` 全过（记录数字）
- [ ] 按 README 从零复现跑通（干净目录 npm install → test → build → start → 三预置）
- [ ] 仓库无密钥：`git grep` 查 key 形态、`.env` 未被跟踪、`.env.example` 为空值
- [ ] README 数字与 samples 捕获报告一致（57bps / 1188bps / $156.50 / 0.06413 SOL）
- [ ] 视频 ≤3 分钟、链接可公开打开、前 20 秒有命题+瀑布图
- [ ] 表单文案与本文件第 2 节一致，链接填齐
- [ ] 作者本人在手机 Superteam Earn 提交，截图/提交 ID 回报留档
- [ ] 截止 12-16 07:59 CST 前完成，12-15 内提交不拖到最后一刻

## 6. 已知短板与口径（被问到时如实答）

- 线上 Demo / 主网救援收据：2026-12-13 已拍板都做，部署包与救援脚本就绪；
  作者登录 Render + 充约 0.05 SOL 后（计划 2026-12-15）填入公开链接与
  Solscan 链接。填入前如实标注待填，不冒充已上线/已成交。
- 公共 RPC 慢（真扫 ~40 秒）且集中度接口限流：已 fail-closed 标 unknown，
  `SOLANA_RPC_URL` 可换任意 RPC。
- Realizable 是审计时刻 Jupiter 可执行报价估计，非成交保证——所以签名前必 simulate。
