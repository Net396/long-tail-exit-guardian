# DAY3-LOG — Day 3 构建日志（2026-12-11）

冷启动接手须知：先读 DESIGN.md（v4 现行版）、DAY2-LOG.md、本文件。
范围（DESIGN v4 Day 3）：Agent 规划层 + 3 工具 MCP + Next.js 面板
（瀑布图首屏 + 审计表/裁决卡 + 租金回收与安全撤退签名流）。

## 协作与阻塞

- 按用户长期规则先通过 Antigravity 向 Gemini（orches neon）咨询架构评审，
  但 **Antigravity/Google 登录已过期**（账号页显示 Signed out），按
  2026-12-10 规则立即停下、不干等，已在汇报中明确请用户本人输一次密码
  恢复。不依赖 Gemini 的部分照常推进完成；Gemini 评审顺延到登录恢复后
  （Day 5 提交前复评关卡本来就要做）。
- 硬约束全程遵守：免费、无真实交易、无私钥、无 Analyst key（Day 4 事）、
  无第三方账号注册。签名流只组装未签名交易。

## 交付

### Agent 规划层（src/agent/planner.ts，纯函数）
- `parseStrategy`：自然语言策略确定性解析（中英关键词）——滑点/冲击上限、
  排除币种（"don't touch JUP" / "别动 Glow"）、最小金额、救援开关、
  only-ALLOW；无法识别的一律回退默认值，不猜。
- `buildExitPlanReport`：审计报告 → 有序 Exit Plan + 推理链。救援第一步
  （零市场风险），卖出按预期 USD 降序；阶梯按策略冲击上限重新校验，
  无档位达标即跳过（fail-closed）；BLOCK/UNEXITABLE/僵尸/被排除/粉尘
  全部进 skipped 并附理由。数字只抄报告 JSON，零编造（DESIGN §3.4）。
  不依赖 LLM API key——无 key 也能跑。

### 工具层 + MCP（src/agent/tools.ts / txflow.ts、src/mcp.ts）
- 3 工具：`audit_wallet_exit`（可带 strategy 直接出 Exit Plan）、
  `simulate_exit_route`（组装未签名卖出交易+Memo+simulate，BLOCK/
  UNEXITABLE 拒绝）、`build_rescue_plan`（新鲜 blockhash 重组救援交易
  +逐笔 simulate）。JSON Schema 定义，调度器可注入依赖离线测。
- MCP：手写 stdio JSON-RPC 2.0（initialize/ping/tools/list/tools/call），
  零新依赖，`npm run mcp`。
- txflow 与面板 API 共用同一组装逻辑；救援重组前先
  `getMultipleAccountsInfo` 剔除已不存在的账户并明示 droppedAccounts
  （实测抓到 demo 钱包捕获样本里的空 ATA 已被钱包主人关闭，旧交易
  simulate 报 IncorrectProgramId——剔除后 736B 交易 simulate 通过）。

### Next.js 面板（app/，Next 15.5 + React 19）
- 首屏瀑布图：Paper NAV → 流动性折价（bps）→ Realizable Exit Value，
  + 僵尸/空账户与裁决计数（v4 叙事）。
- 审计表 + 裁决卡：逐仓 verdict/score、paper vs realizable、haircut、
  阶梯最大安全档；展开看扣分证据、CoinGecko/Jupiter 价格、权限、
  集中度、卖出模拟、每项数据溯源。
- Agent 规划区：输入策略 → Exit Plan 步骤卡 + 推理链 + skipped 理由。
- 签名流：卖出（仅 ALLOW/WARN 非僵尸且有安全档；点击时服务端新鲜
  报价组装+simulate+Memo）与租金救援（新鲜 blockhash 重组+simulate）；
  浏览器 Phantom 注入式 provider 反序列化未签名 VersionedTransaction，
  用户点「Sign & send」才签；连接钱包与被审计钱包不一致时拒绝签名；
  simulate 失败时签名按钮禁用。服务端永不接触私钥。
  （未用 wallet-adapter 依赖包：注入式 provider 覆盖 Phantom 演示路径，
  少一层依赖风险；Day 4 部署时若需多钱包再评估。）
- Demo 一键：内置 Day 2 真实捕获报告（samples/sample-audit-day2.json）
  秒出全页，明确标注 captured；任意钱包可真扫（/api/audit，limit≤12，
  界面明示无密钥回退模式可能数分钟）。
- API：/api/demo、/api/audit、/api/plan、/api/tx/sell、/api/tx/rescue；
  核心引擎 .js 扩展名导入经 next.config webpack extensionAlias 映射，
  CLI 与面板共用同一引擎零重写。

## 验证结果（2026-12-11，全部实测）

- `npm run typecheck` 通过；`npm test` **38/38**（Day 2 基线 25 + 新增
  13：策略解析 4、规划编排 4、工具调度 3、MCP 协议 2）。
- `npm run build` 通过（Next 15.5.29，首页 180kB First Load）。
- 生产服务实测（localhost:3100）：首页 200 且含 v4 主标题；
  /api/demo 返回 Day 2 报告（Paper $212.68 → Realizable $204.09）；
  /api/plan 对 "slippage cap 3%, rescue the zombies" 产出救援+3 笔卖出
  （Glow/Rocky 50%×2、Crack 全仓，预期 $188.52 + 0.004527 SOL），
  CINU 因全仓冲击 3.58% 超 3% 上限被 fail-closed 跳过并说明。
- 卖出组装实测：Glow 25% 仓位新鲜报价 out $34.68、冲击 1.50%，
  795B 未签名交易带 Memo `LTG1|h=554b…|hc=452|v=ALLOW`，
  simulateTransaction 通过（161,334 CU）。BLOCK 请求被 API 422 拒绝。
- 救援组装实测：剔除已关闭的空 ATA 后 5 僵尸打包 736B，
  simulate 通过；droppedAccounts 明示。
- MCP stdio 实测：initialize + tools/list 返回 3 工具。
- 未验证：浏览器里 Phantom 真签名（需用户本人钱包+真钱，按约束不做；
  代码路径已按注入式 provider 标准接口实现，Day 4/5 彩排时由用户
  本人在演示环境走一遍小额）；面板视觉未截图（本机无浏览器，
  以构建+接口实测为准）。

## 遗留问题 / Day 4（12-12）

1. **Antigravity 登录过期**：需用户本人输密码恢复后补 Gemini 评审。
2. Day 4 范围（DESIGN v4）：二阶数据（Top3 被困币 OHLCV/trades +
   主站收录标注）+ 预置演示钱包定稿（3 个，含重验性状）+ 部署 +
   Analyst 密钥切换实测（key 在用户邮箱，领取截止 12-13 07:59 CST；
   绝不让用户贴聊天里，走 .env 本地填）。
3. Day 2 遗留仍在：租金数值与经典值不一致（以链上实时值为准）、
   无密钥全量扫描约 12 分钟（Analyst 批量端点应大幅缩短）、
   卖出模拟只覆盖前 3 大仓位。
4. 部署注意：/api/audit 真扫在无密钥模式可能数分钟，部署平台函数
   超时需评估（maxDuration 已设 300，平台上限为准）；demo 捕获报告
   保证评委首屏秒开。
