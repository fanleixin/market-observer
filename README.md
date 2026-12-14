# 市场观察（Market Observer）

一个部署在 Cloudflare Workers 上的个人股票看板，数据来自
[长桥 OpenAPI](https://open.longbridge.com/docs)（Longbridge）。单 Worker
同时提供后端 API 与前端静态页面，授权令牌只存服务端 KV，零运行时依赖。

## 功能

- **全球市场**：点阵世界地图 + 主要指数卡、市场状态条（美股/港股/A股/新加坡）、
  港股/美股/A股三市场行情切换、行业与主题表现、顶部指数跑马灯（带当日分时迷你线）。
- **市场温度**：A股/港股温度仪表（长桥市场温度指数 0–100；上游无美股数据，故不设美股仪表）。
- **热榜与异动**：长桥热度排行 + 异动提醒双卡，按市场切换。
- **财经日历**：未来 7/30 天事件（财报/分红/拆股/新股/宏观/休市/股东大会/并购），
  日历网格 + 重要度圆点（3 星红、2 星黄、1 星蓝），点日期看详情；「今天」按北京时间锚定。
- **资讯**：7×24 快讯（恒生/标普/上证频道聚合去重）、个股新闻与讨论。
- **自选**：同步长桥自选分组，迷你走势线、关键事件时间线；另有本地自选记录接口。
- **个股页**：分时/K 线图（分时轴只显示交易时段，午休与隔夜不占宽度；美股含盘前/盘后，
  无数据的时段不预留）、资金流向、逐笔成交、财务报表、分析师评级、估值区间与同行对比、
  公司概况、股东信息、一周回顾。
- **设置页**：主题（白天/夜间/跟随系统）、长桥 OAuth 授权与连接测试。
- **无数据隐藏原则**：上游不提供的数据整块隐藏，不显示「暂无」/「--」占位，不编造数值。

## 技术架构

- **Cloudflare Worker**（`src/index.js` 入口）：`/api/*` 后端动作、`/oauth/callback`
  授权回调、其余路径落到 `public/` 静态前端（SPA）；两条 cron 预热缓存
  （每天 02:00 UTC 财经日历/市场温度、每 10 分钟自选迷你线快照）。
- **长桥 OpenAPI OAuth 2.0**：动态注册公开客户端（无 secret）+ 授权码 + PKCE S256。
  `redirect_uri` 按访问域名自动推导为 `<origin>/oauth/callback`，部署到任意域名
  （Cloudflare 默认域名或自定义域名）零配置可用；client_id 与令牌只存 KV，
  前端只看到 Client ID 尾号与令牌到期日。
- **行情通道**：官方 Node SDK 是 NAPI 原生模块、无法在 Workers 运行，故按官方
  proto 与协议手写最小 protobuf 编解码与 WebSocket v1 帧协议（`src/proto.js`、
  `src/lb.js`）；REST 接口走 HTTPS。全部上游调用经串行队列限速（见注意事项）。
- **前端**：原生 JS 单文件（`public/app.js`）+ `styles.css`，无构建步骤、无框架。
- **零运行时依赖**：`package.json` 只有 devDependencies（Cloudflare `cf` 工具链）。

## 前置条件

1. **Cloudflare 账号**（免费计划即可：Workers + KV）。
2. **长桥账号**，并已开通 OpenAPI 权限（在 Longbridge App 内完成开户与开通）。
3. **Node.js**：`^22.23.0 || ^24.22.0 || ^26.12.0`（见 `package.json` 的 `engines`）。

## 部署

```bash
npm install
npx cf auth login        # 登录 Cloudflare（或使用全局安装的 cf）
```

1. **创建 KV namespace**：Dashboard → Storage & Databases → KV → Create a
   namespace（名字任意，如 `market-observer-kv`），记下它的 id。
2. **填写配置占位符**：编辑 `cloudflare.config.ts`，把
   `YOUR_CLOUDFLARE_ACCOUNT_ID` 换成你的 Account ID（Dashboard 的
   Workers & Pages 页面右侧可见），把 `YOUR_KV_NAMESPACE_ID` 换成上一步的 KV id。
   填入真实值后请勿提交到公开仓库（可用
   `git update-index --skip-worktree cloudflare.config.ts` 防误提交）。
3. **回调域名**：无需改代码。OAuth 回调按访问域名自动推导，Cloudflare 默认域名与
   自定义域名均可；建议固定用一个域名访问与授权——换域名时会自动重新注册
   OAuth 客户端并要求重新授权。如确需固定回调地址，可设置环境变量
   `OAUTH_REDIRECT_URI` 覆盖（须与实际可达的回调地址一致）。
4. **部署**：

   ```bash
   npm run deploy         # 等价于 cf deploy
   ```

5. **（可选）绑定自定义域名**：Dashboard → Workers & Pages → `market-observer`
   → Settings → Domains & Routes，添加你的域名。
6. **首次授权**：打开站点 → 右上角齿轮进入设置页 → 「去长桥登录授权」，
   在长桥页面登录并确认后会自动跳回设置页，显示「已授权」即完成。
   若未自动跳回，把浏览器地址栏中的完整回调地址粘贴到设置页的备用框即可。

无需配置任何 secret 环境变量：OAuth 为公开客户端动态注册，client_id 与
令牌保存在 KV（键 `auth:client` / `auth:tokens`）。

## 配置清单

| 位置 | 占位符 / 配置 | 说明 |
|---|---|---|
| `cloudflare.config.ts` | `YOUR_CLOUDFLARE_ACCOUNT_ID` | 你的 Cloudflare Account ID |
| `cloudflare.config.ts` | `YOUR_KV_NAMESPACE_ID` | 你创建的 KV namespace id（绑定名 `MARKET_KV`） |
| `cloudflare.config.ts` | `worker.name` | Worker 名称，默认 `market-observer`，可改 |
| 环境变量（可选） | `OAUTH_REDIRECT_URI` | 固定 OAuth 回调地址覆盖；不设置则按访问域名推导 |
| Dashboard | 自定义域名 | 可选；不绑定则用 Cloudflare 默认域名 |
| `package.json` | `repository.url` | 占位 `your-username/market-observer`，发布时改成你的仓库 |

## 目录结构

```
├── cloudflare.config.ts   # Worker 配置（accountId / KV 绑定 / cron / 静态资源）
├── src/
│   ├── index.js           # Worker 入口：/api/*、/oauth/callback、cron
│   ├── actions.js         # 后端动作表（行情/日历/资讯/自选/个股等约 25 个）
│   ├── oauth.js           # OAuth 2.0 动态注册 + PKCE + 令牌管理
│   ├── lb.js              # 长桥接入：REST + WebSocket 行情 + 串行限速队列
│   └── proto.js           # 手写 protobuf 编解码
├── public/
│   ├── index.html         # 前端入口
│   ├── app.js             # 前端单文件应用
│   ├── styles.css         # 样式
│   └── favicon.ico
├── test/                  # 34 个回归测试（node 直跑，见下）
└── docs/
    ├── SPEC.md            # 规格文档（页面/接口/口径）
    └── SPEC-VERIFIED.md   # 真实授权逐动作实测记录摘要
```

## 本地开发

```bash
npm install
npm run dev              # 等价于 cf dev，本地开发服务器（KV 为本地模拟）
```

本地 KV 与线上隔离；不要用 `--remote` 写真实命名空间做测试，除非明确需要。
本地授权时回调推导为本地 origin；若长桥侧拒绝本地回调注册，可先部署到
Cloudflare 默认域名完成授权，或在设置页用「粘贴回调地址」备用方式。

## 测试

`test/` 下是 34 个自包含回归测试（`node:assert` 源码断言 + VM 执行抽取的
真实函数，fixture 均为假数据，不访问网络）：

```bash
npm test                 # 逐个运行全部 test/*.mjs，任一失败则整体非零退出
node test/verify-map.mjs # 也可以单独跑某一个
```

说明：测试文件不符合 vitest 的命名约定，故不用 `vp test`，`npm test` 是
逐个 `node test/*.mjs` 的串行循环（POSIX shell，Linux/macOS 可用）。
已知 `test/verify-map.mjs` 有 1 项既存失败（过期断言），其余通过；
该失败与部署无关，欢迎顺手修复。

## 注意事项

- **长桥限流**：OpenAPI 限流约 ≤10 次/秒、≤5 并发。本项目全部上游调用经
  同一串行队列执行并留间隔，限流错误码退避后重试一次；财经日历与迷你线
  有 KV 快照缓存 + cron 预热，避免高频直连上游。请勿改成并行直连。
- **数据口径**：涨绿跌红；财经日历「今天」与 7/30 天范围按北京时间；
  分时图只显示/预留交易时段（午休、隔夜不占宽度），无数据的时段不预留；
  美股隔夜分钟数据上游不提供，该段诚实留空。
- **令牌安全**：access/refresh token 只存服务端 KV，永不返回前端、不写日志；
  到期前自动刷新，被撤销时引导重新授权。清除授权在设置页操作。
- **单用户设计**：授权与自选为全局一份（存 KV），适合个人自部署；
  公开部署前请自行评估访问控制（任何人打开站点都能看到你的看板数据，
  但拿不到令牌）。
- 本项目与长桥证券无隶属关系；行情数据版权与使用条款以长桥 OpenAPI 为准。

## License

[MIT](LICENSE)
