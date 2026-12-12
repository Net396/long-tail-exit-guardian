# DEPLOY.md — 部署准备（Day 4，2026-12-12）

状态：**可部署包已备好，尚未上线**。本机没有已登录的免费部署账号
（无 Vercel/Railway/Fly 登录态），按约束不擅自注册第三方账号、不付费。
用户本人任选一条免费路线登录后，几分钟即可上线；或直接用本地
`npm run build && npm run start` 录演示视频（评委看仓库 + 视频也成立）。

## 路线 A：Vercel（推荐，免费档）
1. 用户本人登录 vercel.com（GitHub 账号 Net396 即可），Import 本仓库。
2. Framework 自动识别 Next.js（`vercel.json` 已设函数超时：
   `/api/audit` 300s、tx 组装 60s；免费档实际 cap 以平台为准）。
3. 环境变量（Settings → Environment Variables，只填这几个）：
   - `COINGECKO_API_KEY` = Analyst key（从本地 `.env` 复制，绝不进仓库）
   - `COINGECKO_KEY_TYPE` = `pro`
   - `SOLANA_RPC_URL` = `https://api.mainnet-beta.solana.com`（或自有免费 RPC）
   - `JUPITER_API_BASE` = `https://lite-api.jup.ag/swap/v1`
4. Deploy。首屏三个演示钱包是打包的真实捕获报告（`samples/demo-*.json`），
   秒开、不依赖函数超时；真扫任意钱包走 `/api/audit`。

## 路线 B：Docker（任意免费容器平台 / 本地）
```bash
docker build -t longtail-guardian .
docker run -p 3000:3000 --env-file .env longtail-guardian
```
`.dockerignore` 已排除 `.env`，密钥只从运行时环境注入，绝不进镜像。

## 路线 C：本地直跑（录视频 / 彩排）
```bash
npm ci && npm run build && npm run start   # http://localhost:3000
npm run mcp                                 # MCP stdio 工具层
npm run scan -- <wallet> --limit 12         # CLI 审计
```

## 已知约束
- 公共 Solana RPC 对 `getTokenLargestAccounts` 限流（429），深扫一个钱包
  实测约 2–3 分钟（Analyst 批量端点已把 CoinGecko 拉价压到秒级，瓶颈在
  RPC 集中度查询）。演示靠预置捕获报告保证秒出；真扫界面已明示耗时。
- 无密钥时自动回退 GeckoTerminal 公共 API（同一数据集），提交版以
  CoinGecko Analyst key 为准（`dataMode: "pro"`）。
