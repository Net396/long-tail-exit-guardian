# DAY6-PREP-LOG — 补强轮（2026-12-13，用户拍板三项全做）

背景：Gemini 复评 39/50（GEMINI-REVIEW-DAY5.md），三项必须修做完预计
43.5–44.5。用户 12-13 12:51 CST 拍板：他出小额 SOL、他注册部署平台。
本轮做完不用等用户的部分；截止 2026-12-16 07:59 CST，12-15 晚手机提交。

## 本轮完成

1. **CoinGecko 指标硬连 Agent 决策链**（src/agent/planner.ts）
   - `URGENT_DECAY`：30d 买卖比 <0.5 且 DEX-only → 计划排最前、clip ≤25%
     强制分批；`CG_VOLUME_CAP`：单 clip ≤ 主池 CoinGecko 24h 量 5%
     （下限 10% clip 并注明）；`CG_DRAWDOWN`：低于 30d 峰值 >50% 且
     missed-exit >0 → 推理链引用。PlanStep 新增 priority + cgRules，
     面板显示徽章。audit 报告新增 mainPool.volumeUsd24h（加法字段）。
   - 新增 tests/cg-decision.test.ts 6 项，**50/50 全绿**（原 44 不减）。
   - 真实 MCP trace（samples/mcp-trace.txt，2026-12-13 04:56 UTC 实跑）：
     🔪 URGENT_DECAY（cg_buy_sell_ratio 0.11）+ CG_VOLUME_CAP 双触发；
     Glow BLOCK 被 simulate_exit_route 拒绝；rescue 模拟 ok。

2. **Render 部署准备**
   - render.yaml（Docker、免费档、健康检查 /api/health、密钥 sync:false
     只在面板填）；Dockerfile 支持 $PORT + next.config.mjs 入镜像。
   - 预置钱包快照内存缓存（本地实测 23ms）+ capturedAt 时间戳 +
     Cache-Control；真扫 NDJSON 4 步进度（RPC 持仓 → Jupiter 阶梯 →
     CoinGecko 遥测 → 安全模拟）+ 面板进度清单；IP 限流真扫 6 次/
     10 分钟 + 10 分钟钱包缓存（src/server/guard.ts）。
   - DEPLOY.md 重写：用户登录步骤、环境变量名（无值）、免费层休眠 +
     评审期 VM 定时 ping /api/health 保活（等公开链接后建任务）。

3. **README 前置证据块**：标题下 Verify in 30 seconds——Demo/视频/
   Solscan 三链接占位（TODO_*_URL，待填）、3 预置钱包真实指标对比表
   （2026-12-12 pro 捕获实数）、真实 MCP trace、验收一行。测试数
   更新为 50/50。

4. **公开仓库**：github.com/Net396/long-tail-exit-guardian（推送前
   grep 无密钥/.env/.burner/research 竞品代码；About = 命题句）。

5. **主网救援脚本备好未真发**（scripts/burner-rescue.ts，npm run burner）
   - burner Gzm6h4oqFhkLc4HWzTMqGff4Yt6voavSPJ8Xh7C9Vec1，私钥
     .burner.json（600、gitignore，未打印）。dry-run 实测通过：
     指令集组装 6 ixs/421 字节、余额 0 待充值。
   - --send --confirm-funded 流程：自建 SPL 尘埃 + Token-2022
     TransferFee 尘埃（经临时账户转账真实产生 withheld fee）+ 1 空
     账户 → 一笔救援 tx（withdraw withheld → BurnChecked →
     CloseAccount×3 + SPL Memo），先模拟、失败不发；输出 Solscan
     链接 + 回收租金。可选 --sell 加小额 Jupiter SOL→USDC。
     状态存 .burner-state.json（gitignore），可断点续跑。

## 验证
- typecheck 0 错误；npm test 50/50；next build 过；本地冒烟：
  /api/health 200、demo 23ms、非法地址 400、首页命题句在页。

## 等用户两步（其余全自动）
1. **充约 0.05 SOL** 到 burner 地址
   `Gzm6h4oqFhkLc4HWzTMqGff4Yt6voavSPJ8Xh7C9Vec1`，充完告诉唯 →
   唯跑 `npm run burner -- --send --confirm-funded --sell` 拿 Solscan
   链接填 README/SUBMISSION_KIT。
2. **登录 Render**（GitHub 登录、Blueprint 选本仓库、填
   COINGECKO_API_KEY）→ 公开链接发回 → 唯填 README/提交表单 +
   建保活 ping 任务。
