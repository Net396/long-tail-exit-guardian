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

- （待记）

## 进度

- [ ] exit.ts 纯逻辑（阶梯计划 / 僵尸判定 / Memo 载荷 / haircut）+ 单测
- [ ] jupiter.ts 扩展（任意金额报价 + 原始 quote 保留 + swap 交易构建）
- [ ] txbuild.ts（Memo 指令 / 救援交易组装 / simulateTransaction 封装）
- [ ] audit.ts 集成（阶梯、僵尸、卖出模拟、救援计划、钱包级 Paper NAV vs Realizable）
- [ ] cli.ts 输出补阶梯与救援计划
- [ ] typecheck + 全部测试
- [ ] demo 钱包真实端到端验证
- [ ] 分单元 commit

## 验证结果

- （待记）
