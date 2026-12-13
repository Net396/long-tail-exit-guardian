# DAY4-LOG — Day 4 构建日志（2026-12-12）

冷启动接手须知：先读 DESIGN.md（v4 现行版）、DAY3-LOG.md、本文件。
范围（DESIGN v4 Day 4）：二阶数据（Top3 被困币 OHLCV/trades + 主站收录
标注）+ 3 个预置演示钱包 + 部署准备 + Analyst Key 切换实测。
Day 3 已完成（38/38 测试、面板+签名流），无遗留补做。

## 协作与阻塞

- **Antigravity/Google 登录仍过期**（账号页 Signed out，2026-12-12 上午
  实测）：按 2026-12-10 规则立即上报用户本人输密码恢复；Gemini Day 4
  方案咨询未做成，不依赖 Gemini 的部分照常全部完成。Day 5 提交前复评
  关卡仍需登录恢复后补。
- 硬约束全程遵守：免费、无真实交易、无私钥签名（只模拟+未签名组装）、
  不注册第三方账号、不付费。Analyst key 只从 `.env` 读，日志未打印。

## Analyst Key 切换实测（关键发现）

- `.env` 已有 Analyst key（pro 模式）：`/ping` 200，`dataMode: "pro"`。
- **抓到真 bug**：原 `tokens/multi?addresses=...` query 式在 pro 域名
  返回 **404**；正确是路径式 `/onchain/networks/solana/tokens/multi/{addrs}`
  （200 实测）。已修复 `coingecko.ts`——否则带 key 上线第一天拉价全挂。
- 批量响应带 `coingecko_coin_id`：WSOL→`wrapped-solana`、Glow→null，
  与主站 `/coins/solana/contract/{addr}` 200/404 完全一致 → 主站收录
  标注全钱包免费拿到，零额外请求。
- OHLCV `/pools/{addr}/ohlcv/day` 与 trades `/pools/{addr}/trades`
  pro 模式均 200 实测（trades 一次 300 笔，kind+volume_in_usd 齐全）。

## 交付

### 二阶数据（src/core/secondOrder.ts 纯函数 + audit 集成）
- 每仓 `trappedUsd`（paper − realisable；BLOCK/UNEXITABLE 无报价则全额
  被困）+ `listing{listed, coinId}`（全钱包标注，面板 CG-listed /
  DEX-only 徽章，汇总 `listedOnCoinGecko`）。
- Top-3 被困币（深审+有主池）拉 30 天日 OHLCV + 最近 trades：峰值收盘、
  距峰回撤、**错失撤退成本**（持仓量×(峰值−最新收盘)）+ 确定性句式、
  买卖笔数/金额失衡。失败 fail-closed（secondOrder=null，裁决不受影响）。
- 面板证据区展示二阶句 + 资金流失衡；CLI 同步打印；溯源进 provenance。

### 3 个预置演示钱包（全部 2026-12-12 真扫验证，pro 模式）
| 预置 | 钱包 | 性状（捕获报告） |
|---|---|---|
| 🟢 healthy | 3EKX…7GGQ | Paper $18,527.67→Realizable $18,421.85（57bps），SOL ALLOW 100 |
| 🟠 high-haircut | GFA9…kADF | Paper $1,316.76→$1,160.26（1188bps），被困 $156.50，Glow BLOCK 错失撤退 $123.28 |
| 🧟 zombie-trap | HuAT…4Zrr | 102 账户中 85 空 ATA 锁 0.06413 SOL，救援 4 笔未签名交易 simulate 通过 |
- 僵尸钱包经 CoinGecko Glow 池 trades 找到候选后全量扫描验证，非编造。
- 面板三按钮一键出捕获报告（`/api/demo?id=...`，samples/demo-*.json），
  免连钱包秒开；任意钱包仍可真扫。`demoWallets.ts` 记录性状与日期。

### 性能修复（部署/演示关键）
- web3.js 默认对 RPC 429 长退避重试 → 深扫 2.5 分钟+。设
  `disableRetryOnRateLimit: true` + 集中度 2 次短重试 fail-closed 后，
  深扫实测 **38–47 秒**（三个演示钱包均在此区间，瓶颈仍是公共 RPC）。

### 部署准备（未上线，无现成免费账号）
- 本机无已登录的 Vercel/Railway/Fly 账号，按约束不注册。备好可部署包：
  `vercel.json`（函数超时）+ `Dockerfile`/`.dockerignore`（密钥只走
  运行时 env）+ `DEPLOY.md`（三条路线 + 环境变量清单）。用户本人登录
  任一免费平台导入仓库几分钟可上线；或本地 build+start 录视频。
- `.gitignore` 补 `node_modules/`（此前缺失）。

## 验证结果（2026-12-12，全部实测）

- `npm run typecheck` 通过；`npm test` **44/44**（38 + 新增二阶 6）。
- `npm run build` 通过；生产服务实测：首页 200，三个 `/api/demo?id=`
  均返回当日 pro 模式捕获报告（汇总数字见上表），非法 id 返回 400。
- 三个演示钱包 CLI 真扫全部跑通（38–47s/个），二阶数据 3/3 仓位齐全，
  救援/卖出 simulate 通过（未签名、未发送）。

## 遗留 / Day 5（12-13）· Day 6（12-14）

1. **Antigravity 登录过期**：需用户本人输密码恢复，Day 5 Gemini 复评
   关卡依赖它。
2. 部署上线需用户本人登录免费平台（DEPLOY.md 路线 A），或决定只交
   仓库+视频。
3. Day 5：README 全文 + SUBMISSION_KIT + Gemini 复评 + 演示彩排
   （含 Phantom 真签名小额走一遍，需用户本人钱包）。
4. Day 6：修 bug + 录 3 分钟视频 + 备好提交包；12-15 缓冲；
   截止 12-16 07:59 CST，最终提交由用户本人在手机完成。
5. 公共 RPC 集中度 429 仍在（已 fail-closed）；若要真扫更快，用户本人
   注册免费 RPC key 后填 `.env` 的 `SOLANA_RPC_URL` 即可。

## 用户决定（2026-12-12 11:49 CST）
- 部署走本地直跑：不注册/登录第三方免费平台，演示视频在本地运行面板录制。Day 5/6 按此执行，不再为部署等账号。
- Antigravity 登录由用户本人输密码恢复（主会话已开浏览器窗口接管）。
