# DAY2-LOG — Day 2 构建日志（2026-12-10）

冷启动接手须知：先读 DESIGN.md（v4 现行版）、research/GEMINI-EVAL-1.md、本文件。
本日志由 Day 2 执行会话维护，记录进度、关键决定、验证结果。

## 范围（DESIGN v4 Day 2 里程碑）

1. Jupiter 卖出守卫接入审计（Day 1 已有全仓报价+偏差裁决 → 扩展，不重写）
2. 25%/50%/100% 三档报价阶梯 → 最大单笔安全卖出比例 + 分批退出计划
3. 卖出侧 simulateTransaction（捕捉冻结 / TransferHook / 高税 / 坏池）
4. 非零僵尸币判定（可变现 < 0.002039 SOL 租金等值、未冻结、非不可转让）
5. BurnChecked + CloseAccount 交易组装（6–8 户/笔，SPL + Token-2022，只组装不签名不发送）
6. 每笔卖出/救援交易附 SPL Memo（审计哈希 | CoinGecko 时间戳 | haircut bps | 裁决）
7. 小规模真实验证：demo 钱包端到端审计 + 救援交易 simulateTransaction 验证（不发送）

## 硬约束（用户/任务书）

- 不取 CoinGecko Analyst Key（Day 4 的事）；继续 GeckoTerminal 公开回退路径（当前无 .env，走 keyless fallback）。
- 不发送真实交易、不充钱、不用真实私钥签名；只模拟 + 未签名组装。
- 竞品只学设计模式，不复制代码。
- 检查通过后按逻辑单元本地 git commit，不 push（无远端）。

## 现状盘点（开工时，2026-12-10）

- Day 1 已落地：config / coingecko（双模式+GT 回退）/ solana（双程序持仓、Mint 证据、集中度、租金）/ jupiter（仅全仓 quote）/ score（纯函数裁决，测试 7/7）/ audit（编排）/ cli（scan）。
- jupiter.ts 注释里写明 swap 构建+模拟「live in the web layer (Day 2/3)」——Day 2 任务书要求卖出模拟进核心审计，故落在 core（txbuild.ts），浏览器签名仍留 Day 3 面板。
- @solana/spl-token 0.4.9 已含 createBurnCheckedInstruction / createCloseAccountInstruction；web3.js 1.98 无 Memo 程序导出 → Memo 程序地址用 SPL Memo 官方常量 MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr 自建指令。
- DESIGN.md 有未提交改动、research/ 未跟踪（Day 1 遗留，非 Day 2 范围，本会话不代为提交）。

## 关键决定

1. **安全包络（阶梯）**：单笔安全 = priceImpact ≤ 5% 且对 CoinGecko 公允价偏差 ≤ 10%，与 score.ts 的 WARN/硬 BLOCK 线对齐；任一指标未知 → 该档不安全（fail-closed）。无安全档时策略标 `no-safe-exit`，只给出「最小测试档 25%×4」的机械拆分并明确标注不推荐。
2. **僵尸判定加了纸面价值护栏**：realizable 为 0（无路由）但 CoinGecko 纸面价值 ≥ 租金门槛的仓位算「被困」不算僵尸，绝不进销毁名单——避免把「暂时卖不掉但账面值钱」的仓位误烧。realizable 未知、transferability 未知（Token-2022 扩展解析失败）一律不判僵尸；经典 SPL 程序的 nonTransferable 恒为 false（协议层面确定）。
3. **租金门槛 USD 化**：门槛 = 链上实时租金（getMinimumBalanceForRentExemption(165)，当前 0.00203928 SOL）× CoinGecko 的 SOL/USD 价（WSOL 一并加入批量拉价名单）。SOL 价拿不到 → 本轮跳过僵尸判定并在报告 notes 里声明。
4. **卖出模拟范围**：只对裁决 ALLOW/WARN 且有完整路由的前 3 大仓位做（控时延与 Jupiter 调用量）；swap 交易用钱包主人地址作 userPublicKey 构建未签名交易，simulateTransaction 时 sigVerify=false——不需要任何私钥。
5. **Memo 格式**：`LTG1|h=<16位审计哈希>|cg=<CoinGecko证据时间戳>|hc=<haircut bps 或 na>|v=<裁决>`。审计哈希 = sha256(wallet|mint|ata|amountRaw|verdict|score) 前 16 hex。救援交易 verdict 固定 RESCUE，哈希覆盖整组账户身份。
6. **救援组装**：目标 7 户/笔（DESIGN 的 6–8 区间内）；序列化超 1232 字节自动缩小分组。候选上限 24 户/轮（demo 钱包够用，超出在 notes 声明）。僵尸 = BurnChecked（全额、带 decimals 校验）+ CloseAccount；空账户只 CloseAccount；程序 ID 按账户所属程序逐户选（SPL / Token-2022 混装同笔）。
7. **git 身份**：本机无全局 git 身份，沿用 Day 1 提交的仓库级身份 `dev <dev@local>`（只写本仓库 config）。

## 进度

- [x] exit.ts 纯逻辑（阶梯计划 / 僵尸判定 / Memo 载荷 / haircut）+ 单测 — commit 2ffb769
- [x] jupiter.ts 扩展（任意金额报价 + 原始 quote 保留 + swap 交易构建）
- [x] txbuild.ts（Memo 指令 / 救援交易组装 / simulateTransaction 封装）— 与上一项同 commit 7c71bac
- [x] audit.ts 集成（阶梯、僵尸、卖出模拟、救援计划、钱包级 Paper NAV vs Realizable）
- [x] cli.ts 输出补阶梯与救援计划
- [x] typecheck + 全部测试（25/25：原 7 + 新 18）
- [x] demo 钱包真实端到端验证（两轮，见下）
- [x] audit 集成单元 commit（验证通过后提交）

## 验证结果（2026-12-10 下午，全部实测）

- `npm run typecheck` 通过；`npm test` 25/25（score 原 7 + exit 新 18：阶梯安全档/拆单、僵尸 8 个边界、Memo 格式与哈希确定性、haircut）。
- **全量实扫**（demo 钱包 1，limit 12，约 11.7 分钟）：Paper NAV $212.68 → Realizable Exit Value $204.09（钱包级 haircut 404 bps）；12 个深审仓位全部产出阶梯（策略 single / no-safe-exit 均有实例）；识别 **5 个僵尸币**（含 2 个带 permanentDelegate+transferHook 的 Token-2022 xStocks 类代币）；救援交易 1 笔打包 6 户（5 僵尸 Burn+Close + 1 空户 Close，778 字节，Memo `LTG1|h=08a549d0c2d1df27|cg=…|hc=10000|v=RESCUE`），**simulateTransaction 通过**。报告：`samples/sample-audit-day2.json`。
- **卖出模拟**：第一轮 3 笔全 `build-failed`——定位到 Jupiter lite-api 的 `/swap` 在请求体带 `dynamicComputeUnitLimit:true` 时挂起 >90s，去掉后 0.3s 返回（已写入 jupiter.ts 注释）。另发现阶梯报价在慢速回退模式下会陈旧数分钟、模拟必挂滑点——改为模拟前**重新拉新鲜全仓报价**再构建。第二轮（limit 3）：Glow / Rocky / CINU 三笔卖出全部 **simulated-ok**（日志含 Jupiter Route 完整执行）。中途还真实抓到过一次陈旧报价的 Glow 模拟失败（custom error 0x1788），正是卖出侧模拟要抓的「报价有数、真卖出错」场景，证据留存在会话记录。
- 钱包状态在两轮之间有漂移（账户 32→33、价格变动）：该钱包是活跃交易钱包，属正常；demoWallets.ts 的 verifiedTraits 是 12-09 的快照，Day 4 定稿时需重验。
- **卖出交易带 Memo（补验）**：初版卖出模拟用 Jupiter 预构建的 /swap 交易，塞不进 Memo——改为走 `/swap-instructions` 自行组装（Memo 指令排第一位）。实测 Glow 全仓卖出：组装 795 字节，解码确认首条指令为 Memo 程序、载荷 `LTG1|h=6e6e715a4b0c4840|cg=…|hc=452|v=ALLOW`，**simulateTransaction 通过**（161,236 CU）。instructions 端点失败时自动回退预构建交易（报告 source 字段会注明 memo 未嵌入）。

## 遗留问题 / 给后续会话的提醒

1. **租金数值与 DESIGN 不一致（重要）**：当前 RPC 端点 `getMinimumBalanceForRentExemption(165)` 实测返回 **754,475 lamports（0.000754475 SOL）**，且 0/82/165 字节呈一致的线性费率（329,600 + 2,575/字节）——与 DESIGN §3.1 写的经典值 0.00203928 SOL 对不上。本项目全程以**链上实时返回值**为准（汇总、僵尸门槛、救援金额同源一致，模拟也是对同一端点验证的）。若 Day 4 换标准主网 RPC 端点，门槛会自动跟随。提交前值得再核一次该端点与真实主网的租金差异。
2. 全量扫描在无密钥回退模式下约 12 分钟（逐币拉价 1.2s 节流 + 公共 RPC 慢），Analyst 密钥到位（Day 4）后应大幅缩短；卖出模拟已按「模拟前重拉报价」防陈旧。
3. 卖出模拟目前只覆盖 ALLOW/WARN 前 3 大仓位；BLOCK 仓位不模拟（裁决已拦），UNEXITABLE 无路由可模拟。
4. 救援候选上限 24 户/轮；demo 钱包 2（290 账户）未跑 Day 2 全量验证（时间成本），Day 4 演示钱包定稿时补。
