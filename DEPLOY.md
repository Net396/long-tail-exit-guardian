# DEPLOY.md — Render 免费层部署（Day 6，2026-12-13）

状态：**部署包就绪，等用户本人登录 Render 上线**（用户 2026-12-13 拍板
三项补强全做，含公开 Demo；账号注册/登录只能本人完成）。

为什么 Render 而不是 Vercel Hobby：常驻 Node 容器，真扫 40 秒不会撞
Serverless 10 秒超时；三个预置钱包是打包的真实捕获快照，内存缓存秒开
（<0.5s，带捕获时间戳）；真扫走 4 步进度流（RPC 持仓 → Jupiter 阶梯 →
CoinGecko 遥测 → 安全模拟）；后端 IP 限流（真扫 6 次/10 分钟/IP）+
10 分钟钱包级缓存，保护 Analyst key 配额。

## 上线步骤（约 5 分钟，用户只做登录）
1. 用户本人用 GitHub 账号登录 render.com（免费档，不用绑卡）——
   优先在助手的云端浏览器里接管登录，登完交还，剩下由助手配置；
   用户也可以在自己设备上登录后按下面步骤自助完成。
2. New → Blueprint → 选仓库 `Net396/long-tail-exit-guardian`
   （仓库根目录已有 `render.yaml`，服务名 long-tail-exit-guardian，
   Docker 运行时，免费档，健康检查 `/api/health`）。
3. 在环境变量里填（**只填值，变量名已由 render.yaml 预置**）：
   - `COINGECKO_API_KEY` = Analyst key。云端浏览器路线由助手从
     项目 `.env` 直接填入面板（不经聊天、不展示、不进日志/仓库）；
     自助路线由用户从自己邮箱里的原始钥匙邮件复制粘贴。
   - 其余已预置：`COINGECKO_KEY_TYPE=pro`、`SOLANA_RPC_URL`、
     `JUPITER_API_BASE`、`CACHE_TTL_SECONDS=45`
4. Apply / Deploy，等构建完成，拿到 `https://long-tail-exit-guardian.onrender.com`
   形式的公开链接，填进 README 与提交表单。

## ⚠️ 免费层休眠与保活
Render 免费 Web Service 闲置约 15 分钟后休眠，冷启动约 30–60 秒。
评审期（提交后到 2026-12-22 公布）需保活：部署上线后，唯在 VM 上建
定时任务每 10 分钟 ping 一次 `GET /api/health`（任务等拿到公开链接
后再建，本文件先注明）。演示视频里预置钱包秒开不受休眠影响
（录制走本地或已唤醒的实例）。

## 本地 / Docker 自跑（彩排、录视频）
```bash
npm ci && npm run build && npm run start   # http://localhost:3000
docker build -t longtail-guardian .
docker run -p 3000:3000 --env-file .env longtail-guardian
npm run mcp                                 # MCP stdio 工具层
npm run scan -- <wallet> --limit 12         # CLI 审计
```
`.dockerignore` 已排除 `.env` / `.burner.json`，密钥只从运行时环境注入。

## 已知约束
- 公共 Solana RPC 对 `getTokenLargestAccounts` 限流（429），真扫一个
  钱包约 40 秒（Analyst 批量端点已把 CoinGecko 拉价压到秒级）。
  预置快照保证评委第一眼秒出；真扫有进度流 + 钱包缓存。
- 无密钥时自动回退 GeckoTerminal 公共 API（同一数据集）；公开 Demo
  以 CoinGecko Analyst key 为准（`dataMode: "pro"`）。
