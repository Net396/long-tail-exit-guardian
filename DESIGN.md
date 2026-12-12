# DESIGN.md — Long-Tail Exit & Wallet Guardian

**赛道**：Superteam Earn × CoinGecko Hackathon —「Long Tail: AI Agents with CoinGecko Data」
**截止**：2026-12-15 23:59 UTC（北京时间 12-16 07:59）
**参赛主体**：用户本人（真人报名/领奖），AI 为建造工具（规则明确允许）
**方案版本**：v2（经 Gemini 咨询评审后定稿；原「新池侦察」方案降为副 Tab）

---

## 1. 选定方案（一句话）

**Long-Tail Exit & Wallet Guardian — 一个审计 Solana 钱包「长尾持仓能不能安全退出」的 Agent**：输入任意 Solana 钱包，它逐仓体检每笔长尾 SPL / Token-2022 持仓的**可退出性**——主池深度能否吃下你的仓位、Jupiter 实际能卖出的价格与 CoinGecko 公允价差多少、链上有没有权限/扩展陷阱、钱包里有多少租金锁在空账户里——给出 ALLOW / WARN / BLOCK 的确定性裁决；用户确认后，可在浏览器用自己的钱包签名执行「安全撤退」（Jupiter 兑换）或「关闭空账户回收租金」。

原方案（新池风险侦察）降为**副 Tab**：对 trending / new pools 的代币点开做同深度体检，复用同一套取证与评分引擎。

### 为什么换方案（评审视角）
- 「新币侦察/风险评分」是本赛道最拥挤的模板，撞车率高，且纯只读集成偏薄。
- 「持仓退出审计」直击长尾持有者最痛的真实问题（买得进、卖不出/卖出即归零），CoinGecko 数据、Solana 深度读取、Jupiter 比价与模拟、真实签名写操作四层集成缺一不可，**集成深度本身就是护城河**。
- 演示确定性强：内置已验证的真实公开钱包一键扫描，评委不连钱包也能看完整流程；连钱包后还能走到真实签名。

## 2. 技术栈决策：TypeScript 单仓（Next.js），不用 Python

**决定：TypeScript 单仓。** 核心理由是本方案的定义性功能只在 JS 生态里成立：

1. **钱包签名在浏览器端**——「安全撤退」与「关空账户」两类写操作必须由用户钱包（Phantom 等）在浏览器签名，Solana Wallet Adapter + web3.js 是唯一成熟路径。Python 方案最终也得为签名路径手写 JS，等于双栈双倍风险。
2. **Token-2022 扩展解析**——`@solana/spl-token` 提供官方审计过的 Mint TLV 扩展解析（transferFee / permanentDelegate / nonTransferable / transferHook / defaultAccountState）。Python 侧需手写 TLV 解析，5 天内出错概率高，而这恰是核心卖点。
3. **Jupiter 交易流**——Quote → 构建未签名 VersionedTransaction → 钱包签名 → simulate/send 的官方文档与类型都在 web3.js 生态。
4. **单仓共享**——确定性审计引擎写成框架无关的 TS 模块，Day1 先由 CLI 驱动验证，Day3 起 Next.js 面板直接 import 同一引擎，零重写。
5. 本机环境已验证：Node v24 / npm 10 可用。

代价（接受）：v1 的 Python 探针代码（CoinGecko/Solana 客户端）按 TS 重写；其已验证的接口结论（见 §7）全部沿用，不浪费。

加分项（有余力才做）：核心审计函数再包一层 MCP server 接口，供其他 Agent 调用。

## 3. 产品设计

### 3.1 主流程：钱包退出审计（Home）
输入钱包地址（或连接钱包）→ 输出逐仓审计表 + 钱包级汇总：

**逐仓指标（全部确定性计算，每条带溯源：来源端点/RPC 方法 + 时间戳）**

| 维度 | 指标 | 数据来源 |
|---|---|---|
| 仓位规模 | 持仓数量（BigInt 原始值 + decimals 换算）、按 CoinGecko 价估值 | Solana RPC + CoinGecko |
| 池子承载力 | 仓位 USD / 主池 reserve_in_usd 比率 | CoinGecko Onchain `tokens/{addr}/pools` |
| 可成交价 | Jupiter 全仓报价 → 实际执行价、priceImpactPct、有无路由 | Jupiter Quote API |
| 公允价偏差 | \|Jupiter 执行价 − CoinGecko 价\| / CoinGecko 价 → ALLOW/WARN/BLOCK | CoinGecko × Jupiter 交叉校验 |
| 权限陷阱 | mintAuthority / freezeAuthority 是否放弃 | Solana RPC `getAccountInfo` (jsonParsed) |
| Token-2022 扩展 | transferFee（含费率）、permanentDelegate、nonTransferable、transferHook、defaultAccountState | Solana RPC + spl-token 扩展解析 |
| 集中度 | Top-1 / Top-10 持有人份额（标注：含池/曲线账户，为上限估计） | Solana RPC `getTokenLargestAccounts` |
| 账户状态 | 该 ATA 是否被冻结 | Solana RPC |

**裁决（Fail-Closed）**
- `UNEXITABLE`：无池且无 Jupiter 路由 / nonTransferable / 账户被冻结 —— 明说退不出，不假装能卖。
- `BLOCK`：偏差 >10%、priceImpact >15%、permanentDelegate 存在等高危组合 —— 默认拦下，理由逐条列明。
- `WARN`：偏差 2–10%、仓位/池深比 >5%、权限未放弃等 —— 可退出但要知道代价。
- `ALLOW`：各项指标健康。
- 同时输出 **Exit Safety Score 0–100**（规则扣分制，每条扣分出证据，规则表见代码 `score.ts` 与 README）。

**租金回收**：扫描双 Token 程序下 amount=0 的空 ATA，统计数量与可回收租金（每账户 ≈ 0.00203928 SOL，以链上 `getMinimumBalanceForRentExemption` 实时值为准），一键构建「批量关闭账户」未签名交易，用户钱包签名后租金回钱包。

**安全撤退**：对 WARN/ALLOW 仓位，构建 Jupiter 兑换未签名交易 → 先 `simulateTransaction` 预演（防蜜罐/异常）→ 用户钱包签名发送。**服务端只构建、永不接触私钥。**

### 3.2 副 Tab：长尾侦察（Scout）
CoinGecko `networks/solana/trending_pools` + `new_pools` 列表，点开任意代币 → 跳转同一审计引擎做单币深挖（权限/扩展/集中度/池深/可成交价）。复用 v1 已验证的发现层。

### 3.3 演示钱包（评委免连钱包）
内置 2–3 个**真实公开钱包地址**一键扫描，覆盖：正常主流币持仓、低流动性长尾币、含空 ATA。地址须经本项目 CLI 实扫验证性状后再写进代码（见 `src/core/demoWallets.ts`，每个地址附验证日期与性状备注）。**绝不凭记忆编地址。**

### 3.4 LLM 的角色边界
数值全部由确定性代码计算；LLM 只做编排与自然语言解释，且只能引用报告 JSON 中已有的数字（每条带溯源）。零编造是硬约束。

## 4. 关键实现要点

- **CoinGeckoClient 双模式自动切换**（配错域名是最常见翻车点）：
  - Demo Key → `https://api.coingecko.com/api/v3` + header `x-cg-demo-api-key`
  - Analyst/Pro Key → `https://pro-api.coingecko.com/api/v3` + header `x-cg-pro-api-key`（黑客松 Analyst 钥匙属 Pro 体系）
  - Onchain 路径统一拼 `/onchain/...`；批量优先：`onchain/networks/solana/token_price/multi`、`tokens/multi`、`tokens/{addr}/pools`、`pools/{addr}/ohlcv`、`pools/{addr}/trades`、`tokens/{addr}/info`
  - 服务端缓存 30–60s、429 指数退避、请求节流
  - 开发期无密钥回退：GeckoTerminal 公共 API（CoinGecko 旗下、同一数据集）保证 Day1 不阻塞；**提交版以 CoinGecko API + Analyst 密钥为准**
  - 署名：页面与回复中规范标注 **"Powered by CoinGecko API"**
- **Solana 四步集成**：①深度读（双 Token 程序扫持仓 + Mint 权限/扩展解析 + 最大账户）→ ②Jupiter Quote 与 CoinGecko 价交叉校验 → ③`simulateTransaction` 预演 → ④两类写操作（用户浏览器钱包签名，服务端只构建未签名交易）
- **Jupiter 端点**：`https://lite-api.jup.ag/swap/v1`（quote/swap/simulate 辅助）。已实测 quote 可用；旧 `quote-api.jup.ag/v6` 已停服，不用。
- **金额计算**：全程 BigInt + 链上 decimals，禁止浮点做钱；展示层才格式化。
- **脏数据 Fail-Closed**：RPC/接口缺字段 → 该指标标 `unknown` 并保守裁决，不崩、不猜。
- **密钥纪律**：只从 `.env` 读；`.env` 进 `.gitignore`；日志不打印密钥。

## 5. 架构（TS 单仓）

```
src/core/            # 框架无关的确定性引擎（CLI 与 Web 共用）
  config.ts          # .env 加载与校验
  coingecko.ts       # 双模式客户端：批量端点、缓存、退避、署名常量
  solana.ts          # RPC 深度读：双程序持仓、Mint/扩展解析、最大账户、租金
  jupiter.ts         # Quote 交叉校验、swap 交易构建、模拟
  score.ts           # 纯函数裁决引擎（ALLOW/WARN/BLOCK/UNEXITABLE + 扣分证据）
  audit.ts           # 编排：scan wallet -> AuditReport JSON（全程溯源）
  demoWallets.ts     # 已验证的演示钱包
src/cli.ts           # Day1 验证入口：scan <wallet> -> JSON
app/                 # Day3 起 Next.js 面板（钱包连接、审计表、副Tab、签名流）
samples/             # 真实扫描样例报告（离线可看）
tests/               # score 引擎离线单测（fixture 驱动）
```

## 6. 里程碑（截止 12-15 23:59 UTC）

| 日 | 目标 |
|---|---|
| **Day1（12-09）** | ✅ 方案定稿；核心引擎跑通 scan → 批量拉取 → 确定性评分 JSON（CLI 先行）；真实钱包实扫样例落盘 |
| **Day2（12-10）** | Jupiter 比价 + simulateTransaction 打通；一笔真实小额主网成交验证（由用户钱包执行，金额由用户定） |
| **Day3（12-11）** | Agent 工具调用层 + Next.js 面板（审计表、裁决卡、租金回收与安全撤退签名流） |
| **Day4（12-12）** | 演示钱包定稿 + 副 Tab 侦察 + 部署；Analyst 密钥切换实测（领取截止 12-13 07:59 CST） |
| **Day5（12-13）** | README 全文 + 按 README 从零复现验证 + 录屏排练 |
| **Day6（12-14）** | 只修 bug；录 3 分钟视频；**提前提交**（12-15 缓冲，只兜底） |

## 7. 已验证的接口事实（v1 探针，2026-12-09 实测）

- CoinGecko Onchain 无密钥调用 → 401（必须带 Demo/Pro 密钥）；`/api/v3/ping` 正常。
- GeckoTerminal 公共 API 的 Solana `trending_pools` / `new_pools`（include=base_token）无密钥可调、字段完整 —— 开发期回退通道。
- Solana 公共主网 RPC 可用但慢（单调用数秒至数十秒）→ 客户端必须超时/重试/缓存；端点走 `.env` 可替换。**若限流成为实际阻塞：停下汇报，由用户本人注册免费 RPC Key（不擅自注册 Helius/QuickNode 等第三方账号）。**
- Jupiter `lite-api.jup.ag/swap/v1/quote` 实测返回完整报价（含 priceImpactPct、routePlan）；旧 v6 域名无响应。
- GeckoTerminal 公共 API **没有** `tokens/multi` 批量端点（实测 404；该端点只在带密钥的 CoinGecko Onchain API 上）→ 客户端回退模式改用逐个 `tokens/{address}` + 节流；带密钥模式仍走批量。GT 免费层突发请求会 429，客户端已做缓存 + 退避。
- TS 核心引擎已落地并通过类型检查；评分引擎离线单测 7/7 通过（ALLOW 基线、权限扣分、nonTransferable/冻结/无池无路由 → UNEXITABLE、严重偏差硬 BLOCK、仓位压池扣分）。
- 公共 RPC 对 `getTokenLargestAccounts` 有单独限流（实测 HTTP 429 "Too many requests for a specific RPC call"）→ 已加退避重试（3 次）；仍失败时集中度标 unknown、评分跳过该维度（fail-closed）。**这是目前唯一被公共端点实际限流的方法**；若后续频繁触发，需要用户本人注册免费 RPC Key 解决（不擅自注册）。
- 首个真实钱包端到端实扫成功（47 个账户 / 43 非空持仓 / 4 个空 ATA 可回收 0.00595 SOL；最大仓位 Token-2022 代币 Glow 被裁 WARN：Jupiter 执行价偏离 CoinGecko 公允价 7.0%、全仓 priceImpact 7.0%，证据链完整）。样例：`samples/sample-audit-1.json`。
- 性能注意：无密钥回退模式逐个拉价，一次全钱包扫描约 3–5 分钟；Analyst 密钥到位后批量端点会把拉价阶段压到 2–3 次请求。

## 8. 还缺什么（等用户 / 主 agent）

1. CoinGecko Analyst API 密钥（用户填表中，12-13 07:59 CST 截止领取）——到位前用 Demo 模式结构 + GeckoTerminal 回退开发。
2. Superteam Earn 账号（提交入口）。
3. 用户本人的 Solana 钱包（连接钱包演示 + Day2 小额验证 + 领奖）——产品审计任意公开地址不需要钱包。
4. （可能）RPC 免费 Key：仅当公共 RPC 限流实际阻塞时，由用户本人注册。

---

# v3 增补（2026-12-09 晚，GitHub 竞品精读后，详见 research/LEARNINGS.md）

同赛道已有 GeckoGuard、GeckoSentinel 两家公开作品，均为单币/单笔"守卫"视角。我们的差异化收紧为：

1. **钱包级汇总指标**：可退出率 %、被困资金 $、可回收租金 SOL——报告第一屏给钱包级结论，再展开逐币明细。
2. **仓位感知结论**：verdict 由"该钱包实际持仓量 vs 池深度"决定，同币不同仓位结论不同（竞品用假设金额）。
3. **Token-2022 陷阱扩展**为一级公民：transfer fee / permanent delegate / non-transferable / freeze 单独成节展示（竞品未提及）。
4. **行动闭环**：审计 → Exit Plan（按可回收金额排序）→ 用户签名逐项执行（关户回收租金 / 守卫通过的安全退出），每笔先 simulate。
5. **证据标注**：每个数字带来源端点 + UTC 时间戳（与竞品同为表 stakes，实现自研）。

工程借鉴（只学设计不抄码）：Solana Agent Kit 的工具定义规范（Day 3 工具层）、cyanheads/coingecko-mcp-server 的工具命名与 429 退避、GeckoSentinel 的 bps 阈值梯度（60% 预警线）与 fail-closed 思路、GeckoGuard 的 SUBMISSION_KIT 提交包装（Day 5 产出我们自己的）。

## 评估关卡（用户 2026-12-09 要求：尽可能得奖，Gemini 好好评估）
1. 设计期评估（2026-12-09 晚进行中）：Gemini 以评委身份按官方五维度打分 + 预估名次 + 三大弱点 + 按优先级排序的补强清单。
2. 提交前评估（Day 5）：把近成品（仓库+演示）再交 Gemini 复评一轮，按清单补强后再录视频提交。
两次评估的补强项按"伤害程度"进开发队列，优先于锦上添花功能。

---

# v4（2026-12-09 晚，采纳 Gemini 评委模拟评估 #1，详见 research/GEMINI-EVAL-1.md）

评估结论：v3 预估 36/50、名次 10–25，无缘领奖台。按 P0/P1/P2 补强后预估 ~44.5/50，可冲前 3。以下变更即刻生效：

**叙事与首屏**：命题定为 "Phantom shows your paper balance. We show—and rescue—what you can actually exit." 首屏 = Paper NAV → Realizable Exit Value 流动性折价瀑布图；ALLOW/WARN/BLOCK 退居执行前安全锁，不再做 headline。

**功能增删**：
- 增：非零僵尸币判定（可变现 USD < 0.002039 SOL 租金且未冻结/非不可转让）→ BurnChecked+CloseAccount 打包（单笔 6–8 户，兼容 SPL/Token-2022），一次签名回收租金。
- 增：每笔卖出/救灾交易附 SPL Memo 指令（auditHash|cg_ts|haircut_bps|verdict），审计证据上链，Solscan 可见。
- 增：Jupiter 三档报价阶梯（25%/50%/100% 仓位）→ 最佳单次安全退出比例 + 拆单计划。
- 增：Agent 规划层——自然语言策略（如"滑点上限 3%、别动 JUP"）→ Agent 自主编排工具产出有序 Exit Plan（含推理链）；核心引擎薄封装 3 工具 MCP（audit_wallet_exit / simulate_exit_route / build_rescue_plan）。
- 增：CoinGecko 二阶数据——主站收录状态（CEX 退路）全钱包标注；仅 Top 3 被困币拉 OHLCV + /trades，算买卖失衡 + "错失撤退成本"回测句。
- 删：新池侦察标签页（砍掉，Exit-First 垂直定位；原 Day 4 安排取消）。
- 增：3 个预置演示钱包一键按钮（健康 / 高折价长尾 / 僵尸陷阱），免连钱包 3 秒出结果。

**修订里程碑**：
- Day 2（12-10）：Jupiter 守卫 + 三档阶梯 + 卖出模拟 + 僵尸判定与 Burn/Close 交易组装 + Memo 指令；小额真验。
- Day 3（12-11）：Agent 规划层 + 3 工具 MCP + 面板（瀑布图首屏 + 签名流）。
- Day 4（12-12）：二阶数据（Top3 OHLCV/trades + 主站收录）+ 预置演示钱包 + 部署 + Analyst Key 切换测试。
- Day 5（12-13）：README + SUBMISSION_KIT + Gemini 复评关卡 + 演示彩排。（12-14 缓冲）
- Day 6（12-15）：只修 bug，录视频，提前 ≥4h 提交。
