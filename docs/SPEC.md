# 市场观察（Market Observer）— 规格文档

- **项目**：独立 Cloudflare Worker 项目（前端静态资源 + Worker 后端）
- **文档版本**：v1.0 — 2026-12-10
- **OAuth 回调**：按访问域名推导为 `https://your-domain.example.com/oauth/callback`
  （示例域名；实际部署时为你的域名 + `/oauth/callback`，无需改代码）
- **数据源**：Longbridge OpenAPI（唯一行情/基本面来源），用户 OAuth 授权

---

## 0. 本文档的可信度与方法说明

### 0.1 内容来源

本文件的内容来源有两类，已在每节标注：

- **官方文档**——2026-12-10 在 Longbridge 官方文档及官方 SDK 参考上逐条确认的
  内容（附文档 URL，见附录）。
- **既往实测**——2026-12-02 至 2026-12-10 期间经真实 Longbridge 授权验证过的
  产品事实（功能、文案、数值、修复记录）。这些事实在当时被验证过，但未必
  逐项复核；与实现冲突时以代码与实测为准。逐动作实测摘要见
  [SPEC-VERIFIED.md](SPEC-VERIFIED.md)。

### 0.2 标记约定

- **已核实**：官方文档原文可佐证。
- **既往已验证**：既往实测记录当时验证通过，未逐项复核。
- **未验证**：既未实测也未在官方文档中找到对应说明；**不要按猜测实现**，
  须实测后补全（见 §7 验证任务清单）。
- 本文档**不编造任何返回字段**。凡写出的字段结构，要么来自官方文档原文，
  要么明确标注为“未验证 / 待实测”。

### 0.3 安全约定

- 完整 Client ID、access/refresh token 不得写入任何公开文档、日志或前端；
  界面与接口只暴露 Client ID 尾号与令牌到期日。
- 验证时避免调用会改生产数据的动作（如清除授权、增删自选、重新注册客户端）；
  生成授权链接应复用已有 Client ID，不影响现有令牌。
- 令牌只存服务端 KV，到期前自动刷新；被撤销时引导重新授权。

---

## 1. 全站页面与模块清单

站名：**“市场观察”**（原名“股票看板”，2026-12-10 改名；站名 17px 加粗）。
语言：中文界面。数据单位与涨跌色见 §5。

### 1.1 全局规范（所有页面）

| 项目 | 规范 | 来源 |
|---|---|---|
| 标题层级 | H1 20px / 700；H2 16px / 700；H3 14px / 600；副标题 14px 次要色 | 既往已验证 |
| 站名 | “市场观察”17px 加粗 | 既往已验证 |
| 涨跌色 | **涨绿、跌红**（与大陆习惯相反，以此为准） | 既往已验证 |
| 市场后缀色 | HK 紫色；US 蓝色；SH / SZ 红色。适用范围：顶部指数条、全球市场卡片、热门股与自选行、搜索结果、个股页头、财经日历代码、资讯页自选 chips | 既往已验证 |
| 主题 | 白天 / 夜间 / 跟随系统，三档；设置页切换，立即生效并持久保存；默认白天。夜间为深色背景+深色卡片+浅色文字；强调色、涨跌色、市场色不变 | 既往已验证 |
| 动效 | 150–300ms，以 `transform` / `opacity` 为主 | 产品口径 |
| 顶部栏 | 导航链接；**时钟**（日期+时间，默认北京时间，点击切换美东时间，本地保存，每秒更新）位于导航链接与搜索胶囊之间；**搜索**为右上角圆角胶囊（在齿轮左侧）；**设置**为齿轮图标（20px 实心齿轮 SVG，打开时蓝色，未完成授权时保留红色圆点），位于导航行右侧、“刷新”左侧；**刷新**为 circular-arrow 图标 | 既往已验证 |
| 顶部指数条 | 无缝自动滚动 marquee，约 55 秒/圈；向下滚动时隐藏、向上滚动时重新展开；悬停/按压/聚焦时暂停；指数仍可点击。**2026-12-10 用户确认手机上工作正常，保持原样，不要再报“视口外项目不可达”** | 既往已验证 |
| 搜索 | 综合搜索，分组展示：股票/指数、新闻、财经日历结果 | 既往已验证 |
| 刷新策略 | 行情类数据 60 秒刷新（迷你走势线、热榜日内走势）；资讯快讯按分钟刷新 | 既往已验证 |
| 数据缺失总规则 | **接口没有的数据整项隐藏，不显示“暂无数据”/“暂无”/“--”占位** | 既往已验证（2026-12-09 用户明确要求） |

### 1.2 全球市场页（默认首页）

模块顺序与内容（既往已验证）：

1. **顶部指数条**（marquee，见 §1.1）。美股指数代码用前导点形式：`.SPX.US`、`.DJI.US`、`.IXIC.US` 等（既往已验证的修正）。
2. **市场切换 HK / US / A**：切换行 sticky，固定在顶栏下方；切换后过滤下方四个模块到所选市场。
3. **全球市场地图/卡片模块**：各市场卡片；下方一条**市场状态** strip（各市场开收盘状态）。
4. **热度排行卡片**（单一卡片，内含子选项）：
- **热门股**为热度排行卡片的第一个 tab；
- **异动提醒**已拆分为独立卡片（带展开新闻与摘要 strip）；异动按市场分别请求（见 §2 `gethotrank`）。
- 热榜行显示**当日日内走势**（2026-12-09 用户纠正：不是近 30 日）：日内分钟价、前收基线、绿/红、60 秒刷新，位于名称/代码与最新价之间；无日内数据时留空，**不做 30 日回退**。
5. **市场温度卡片**：指针式仪表（蓝、绿、黄、红四色）。**只有 A 股和 HK 两个仪表**，因 Longbridge 不提供美股数据（见 §5.3）。
6. **7×24 快讯时间线**：固定高度垂直滚动窗口，显示 10 条（窗口 800px，每条 80px）；关键新闻高亮区固定在滚动窗口上方；倒序排列、HH:mm 时间戳、关键 badge、按分钟刷新。

### 1.3 财经日历页

- 类型分开展示：财报、宏观数据、市场休市等。**关键实现约束：宏观数据与市场休市类型合并在一次请求中会触发 301101 错误，必须分类型请求再合并**（既往已验证的修复，见 §2 `getfinancecalendar`）。
- 代码带市场后缀色（§1.1）。

### 1.4 资讯页

- 新闻列表 + 自选股 chips（带市场后缀色）。
- 7×24 快讯时间线（同 §1.2 第 6 项的形态与刷新规则）。
- 关键新闻高亮区固定在滚动窗口上方。

### 1.5 自选页

- **只显示 Longbridge 自选**（`getlbwatchlist` 的结果）。
- 每只股票按个股页头形式展示：名称、代码·交易所·货币、价格、涨跌、迷你走势线（带虚线基线）、最高/最低/开盘/成交量/成交额。
- 本地自选记录保留但**不在此页显示**。
- 迷你走势线：取最近 30 根日 K 收盘价绘制，60 秒刷新；每条线有一条灰色虚线基线，位置在该序列起始价水平；无数据时不画假线（既往已验证）。

### 1.6 个股页（AAPL.US 与 700.HK 为代表）

模块顺序（既往已验证）：

1. **页头**：名称、代码·交易所·货币、价格、涨跌、迷你走势线（虚线基线）、最高/最低/开盘/成交量/成交额；市场后缀色。
2. **分时图**（日内走势图）：
- 全日预留时间轴：HK 09:30–16:00（含 12:00/13:00 午休）；A 股 09:30–15:00（含 11:30/13:00 午休）；美股自前一日 20:00 夜盘起，经盘前 04:00、常规 09:30–16:00、盘后至 20:00。
- 左价格轴 / 右涨跌幅轴，以前收为中心对称；最新价虚线 + 双标签；橙色均价线；最高/最低标签；面积填充；下方成交量子图。
- **Longbridge 不提供美股隔夜分钟数据**（SPCX.US 的 1 分钟 K 仅覆盖 04:00–19:59，共 960 分钟），夜盘段**诚实留空，不编造**。
- Y 轴仅按价格序列缩放，排除 Longbridge 对指数返回的无意义 ~7–23 的 avgPrice；图表尾部 / 最后一根 K 线与页头最新报价对齐（既往已验证的修复）。
- 均价线说明：分时 `avg_price` 对指数无意义时不参与 Y 轴缩放（同上）。
3. **资金流向模块**（分时图下方）：大/中/小单净流入分时线。**资金流向 REST 404，须走 WebSocket**（既往已验证，见 §2 `getcapitalflow` / §4）。
4. **逐笔成交**：最新 20 条，位于资金流向下方。
5. **估值对比**（估值 tab）：同行/行业 PE·PB 对比。**A 股返回空表时整段隐藏**（见 §5.4）。
6. 其余基本面 tab（按既往记录）：公司概况、财务报表、分析师评级、股东信息——对应动作见 §2；各 tab 的具体字段与顺序**未验证**（本次未 页面核查），见 §7。

### 1.7 设置页

- 齿轮图标进入；打开时齿轮变蓝；授权未完成时红色圆点。
- 内容（既往已验证）：
- **授权状态**：显示“已授权”；Client ID 尾号（仅显示尾号，**不得把完整 Client ID 写入任何公开文档**）；access token 有效期（当时至 2026-12-16）与自动刷新；**测试连接**两阶段：先校验 token，再拉取真实报价，报错卡片显示真实原因。
- **主题**：白天 / 夜间 / 跟随系统。
- **OAuth 流程**：自动注册客户端 + 单个“授权”按钮；用户仍需把 回调地址粘贴回来（因看板无公开回调地址，该步无法省掉——既往已验证的结论；上线后回调改为生产地址，见 §3）。
- 旧的 legacy App Key / App Secret / Access Token 入口已在 2026-12-02 的 OAuth 迁移中移除；迁移时重建了设置表并清空了旧值。**本项目只做 OAuth 2.0，不恢复 legacy HMAC 签名**。

### 1.8 页面清单（路由建议见 §6）

| 页面 | 路由建议 | 既往验证状态 |
|---|---|---|
| 全球市场 | `/` | 既往已验证 |
| 财经日历 | `/calendar` | 既往已验证（模块级） |
| 资讯 | `/news` | 既往已验证（模块级） |
| 自选 | `/watchlist` | 既往已验证 |
| 个股 | `/stock/:symbol`（如 `/stock/AAPL.US`、`/stock/700.HK`） | 既往已验证（模块级） |
| 设置 | `/settings`（或弹窗，待实测确认） | 未验证（呈现形式待核查） |

---

## 2. 服务端动作 → Longbridge 接口映射表

### 2.1 通用说明

- **传输层**：Longbridge OpenAPI 分两层（已核实，见 Elixir SDK 综述与官方文档）：
- **Quote WebSocket**（Protobuf，二进制）：实时行情拉取与推送。端点
`wss://openapi-quote.longbridge.com`（文档正文）；SDK 默认
`wss://openapi-quote.longbridge.com/v2`；TCP `openapi-quote.longbridge.com:2020`。
WS 鉴权用一次性口令（OTP，由 access token 换取）。
- **HTTP REST**：`https://openapi.longbridge.com`（中国区 `https://openapi.longbridge.cn`），
OAuth 下用 `Authorization: Bearer <access_token>`；legacy 才用 HMAC-SHA256 签名，
**本项目不用 legacy**。
- **通用信封**（已核实，HTTP 参考页实测示例）：`{"code": 0, "message": "success", "data": {...}}`。
- **限流**：官方文档错误码 `301606` = 限流（降低请求频次）；产品口径的 实测观测为
高频调用触发 `429003`。本项目必须：串行调用、动作间留几秒间隔、失败串行重试一次、
不并行轰炸。Quote WS 的内置限流按连接时 `user_quote_profile`（cmd 4）下发的值执行（已核实）。
- **小数**：价格/金额以**字符串**传输（如 `"448.600"`），保持精度，不得转浮点再格式化丢失精度（已核实，CLI `serve` 文档）。
- **代码格式**：一律 `ticker.region`，如 `700.HK`、`AAPL.US`、`600519.SH`；美股指数加前导点，
如 `.SPX.US`、`.DJI.US`、`.IXIC.US`（既往已验证）。
- **下表“返回结构”栏**：标注的来自官方文档原文；标注的表示本次未实测、
官方文档也未直接给出该 后端动作的返回体，**以实测为准，不得照抄猜测**。

### 2.2 行情类（QuoteContext，WS cmd）

| 后端动作 | Longbridge 对应接口 | 传输 / cmd | 请求参数（代表值） | 返回结构 | 状态 |
|---|---|---|---|---|---|
| `getquotes` | 实时行情 `QuoteContext.quote`（业务指令 11） | WS cmd **11** | `symbol: string[]`，上限 500/次；代表值 `[".SPX.US",".DJI.US",".IXIC.US","700.HK","600519.SH"]` | `secu_quote[]`：`symbol, last_done, prev_close, open, high, low, timestamp(int64), volume(int64), turnover, trade_status(int32)`，均为 string（价格类）除注明外；另有 `pre_market_quote`、`post_market_quote`、`overnight_quote`（各含 `last_done, timestamp, volume, turnover, high, low, prev_close`）；`overnight_quote` 仅在开启 `enable_overnight` 时返回，否则 null。文档：`https://open.longbridge.com/zh-CN/docs/quote/pull/quote.md` | 已核实（字段级） |
| `getintraday` | 当日分时 `QuoteContext.intraday` | WS cmd **18** | `symbol: string`；`trade_session`（0=盘中，100=全部）；代表值 `AAPL.US`、`700.HK` | `{symbol, lines[]}`；`lines[]` 每项 `{price(string), timestamp(int64, 分钟开始时间), volume(int64), turnover(string), avg_price(string)}`。注意：指数的 `avg_price` 约为 7–23 的无意义值，Y 轴缩放须排除（既往已验证）。文档：`https://open.longbridge.com/zh-CN/docs/quote/pull/intraday` | 已核实（字段级） |
| `getcandlesticks` | K 线 `QuoteContext.candlesticks` | WS cmd **19**；历史分页 cmd **27** | `symbol, period(int32, Period 枚举), count(int32, 最大 1000), adjust_type(int32, 0=不复权）, trade_session（0 盘中 / 100 全部）`；代表值 `AAPL.US`/`700.HK`，日 K 30 根（迷你走势线用） | `{symbol, candlesticks[]}`；每项 `{close, open, low, high, volume(int64), turnover, timestamp(int64), trade_session(int32)}`，价格类为 string。单次最多 1000 根，更长须用历史 K 线接口。文档：`https://open.longbridge.com/zh-CN/docs/quote/pull/candlestick` | 已核实（字段级） |
| `getsparklines` | 同上 `candlesticks`（日 K，取最近 30 根收盘价） | WS cmd 19 | 代表值：自选/指数列表（具体符号集未验证） | 服务端的聚合返回体（每符号收盘价序列 + 基线）待实测。底层字段同 `getcandlesticks`。 | 未验证（聚合层） |
| `getintradaysparklines` | 同上 `intraday`（当日分钟价序列） | WS cmd 18 | 代表值：热榜符号集（具体符号集未验证） | 服务端聚合返回体待实测。底层字段同 `getintraday`。 | 未验证（聚合层） |
| `gettrades` | 逐笔成交 `QuoteContext.trades` | WS cmd **17** | `symbol: string, count`；代表值 `AAPL.US`、`700.HK`，个股页取最新 20 条 | `Trade{price(string), volume(int64), timestamp(int64), trade_type(string), direction(int32)}`；另有 WS 推送 cmd 104。完整字段表未在本次打开的文档页中展开，标记为部分核实。 | 部分核实 |
| `getcapitalflow` | 资金流向分时 `QuoteContext.capital_flow`（intraday）+ 资金分布 `capital_distribution` | WS cmd **24**（分时）、**25**（分布） | `symbol: string`；代表值 `AAPL.US`、`700.HK` | 分时返回大/中/小单净流入时间序列；分布返回超大/大/中/小四档分布。MCP 参考：分时 `items[]{timestamp, inflow, outflow, net_flow}`（当日）；分布对无资金流数据的标的（如指数）`data_available=false`，其余字段为无意义的 0。**资金流向 REST 404，须走 WS**（既往已验证）。精确字段名待实测。 | 部分核实 |
| `getmarketstatus` | 市场交易时段 `QueryMarketTradePeriod` / `market-status` REST | WS cmd **8**；REST `GET /v1/quote/market-status`（已核实，见 CLI `serve` 文档：返回 `trade_status: 204` 而非渲染文案） | 无参或按市场；代表值：全部市场 | 旧版应用 返回体待实测。既往已验证的显示规则：`status 108` 显示“已收盘”；未映射的代码**隐藏**，不显示原始数字。`trade_status: 204` 与 `108` 的对应关系**未验证**，实现时必须以实测映射表为准，不得猜测。 | 未验证（映射） |
| `getmarkettemperature` | 市场温度（Quote HTTP Context） | REST（已核实存在；精确路径未在官方文档页中确认，见下） | 无参（服务端）；CLI 对应 `longbridge market-temp [HK\|US\|CN\|SG]`，0–100，越高越看涨 | 精确 REST 路径与返回字段待实测。已知事实：页面只渲染 **CN 和 HK** 两个仪表（既往已验证：Longbridge 不提供美股数据）；但 CLI 文档称 temperature 支持 US 参数——**两者冲突，未验证**，以实测为准。 | 未验证（路径/字段；US 冲突） |
| `gethotrank` | 热度排行 / 异动提醒（MarketContext：rank lists / anomaly alerts） | REST（MarketContext，HTTP；精确路径未确认） | 默认一次 + `ib_hot_all-hk` 各一次（产品口径）；异动按市场分别请求，`markets` 参数、`limit 50`、串行 + 单次重试（既往已验证） | 返回体待实测。MCP 参考（非官方文档原文）：anomaly 入参 `market: HK/US/CN/SG`，`symbol` 可选，`count` 默认 50、最大 100。`ib_hot_all-hk` 的含义与返回字段待实测。 | 未验证 |

### 2.3 日历 / 资讯 / 自选类（HTTP REST）

| 后端动作 | Longbridge 对应接口 | 传输 | 请求参数（代表值） | 返回结构 | 状态 |
|---|---|---|---|---|---|
| `getfinancecalendar` | 财经日历 `CalendarContext`：财报、股息、拆股、IPO、宏观数据、市场休市 | REST | 日期范围：今天前后（代表值）；**分类型请求**：宏观数据与市场休市须分开请求再合并，合并请求触发 **301101**（既往已验证的 bug） | 返回体与类型枚举值待实测。 | 未验证 |
| `getnews` | 新闻 `ContentContext` | REST | 代表值：`AAPL.US`、`700.HK` 各一次（单股新闻）；另有全市场快讯（7×24） | 返回体（标题、时间、来源、链接、是否关键）待实测。 | 未验证 |
| `gettopics` | 社区话题 `ContentContext` | REST | 参数未验证 | 返回体与调用场景待实测（是否用于资讯页话题区）。 | 未验证 |
| `getlbwatchlist` | Longbridge 自选（QuoteContext watchlist / HTTP） | REST/WS（待确认） | 无参（取用户全部自选分组） | 返回体（分组、符号列表）待实测。 | 未验证 |
| `listwatchlist` | 自选分组列表（与 `getlbwatchlist` 的关系待确认：可能是本地自选分组列表） | 未验证 | 无参 | 返回体与和 `getlbwatchlist` 的区别待实测。注意：自选页只显示 Longbridge 自选，本地记录不显示（既往已验证）。 | 未验证 |

### 2.4 基本面类（FundamentalContext，HTTP REST）

| 后端动作 | Longbridge 对应接口 | 传输 | 请求参数（代表值） | 返回结构 | 状态 |
|---|---|---|---|---|---|
| `getvaluationcomparison` | 估值对比（同行/行业 PE·PB） | REST | 代表值 `AAPL.US`、`700.HK` | 返回体待实测。**A 股返回空表时整段隐藏**（既往已验证）。 | 未验证 |
| `getvaluationdata` | 估值数据（单股 PE/PB/EPS 等；对应 `calc-index` / `QuerySecurityCalcIndex`） | WS cmd **26** 或 REST（待确认） | 代表值 `AAPL.US`、`700.HK` | cmd 26 为“查询标的指标数据”；CLI `calc-index` 可取 pe、pb、eps、换手率等。精确返回字段待实测。 | 部分核实 |
| `getfinancials` | 财务报表 `FundamentalContext` | REST | 代表值 `AAPL.US`、`700.HK` | 返回体待实测。 | 未验证 |
| `getanalyst` | 分析师评级 `FundamentalContext` | REST | 代表值 `AAPL.US`、`700.HK` | 返回体待实测。 | 未验证 |
| `getcompanyprofile` | 公司概况 `FundamentalContext` | REST | 代表值 `AAPL.US`、`700.HK` | 返回体待实测。 | 未验证 |
| `getshareholders` | 股东信息 `FundamentalContext` | REST | 代表值 `AAPL.US`、`700.HK` | 返回体待实测。 | 未验证 |

### 2.5 授权 / 连接类

| 后端动作 | 说明 | 状态 |
|---|---|---|
| `getcredentialstatus` | 返回授权状态（已授权 / 未授权）、Client ID 尾号、token 有效期。只读。 | 未验证（返回体待实测；显示文案见 §1.7） |
| `testconnection` | 两阶段测试：① token 有效性；② 拉取真实报价。报错卡片显示真实原因。只读。 | 未验证（返回体待实测） |
| `startoauthauthorization` | 生成授权链接（复用已有 Client ID，见 §3）。**仅在必须确认授权链接结构时调一次。** | 未验证（链接结构待确认一次） |
| `completeoauthauthorization` | 用回调 `code` + `code_verifier` 换 token（见 §3 步骤 4）。 | 未验证（入参/返回体待实测） |
| `registeroauthclient` | **禁止调用**（会注册新客户端）。动态注册端点见 §3 步骤 1，仅作文档记录。 | 禁止 |
| `clearcredentials` / `addwatchlist` / `removewatchlist` | **禁止调用**（改生产数据）。 | 禁止 |

### 2.6 动作清单完整性核对

产品口径的后端动作中，本表覆盖：`getquotes`、`getmarketstatus`、`getmarkettemperature`、
`gethotrank`、`getfinancecalendar`、`getcandlesticks`、`getintraday`、`getintradaysparklines`、
`getsparklines`、`getnews`、`gettopics`、`getcapitalflow`、`gettrades`、`getvaluationcomparison`、
`getvaluationdata`、`getfinancials`、`getanalyst`、`getcompanyprofile`、`getshareholders`、
`getlbwatchlist`、`listwatchlist`、`getcredentialstatus`、`testconnection`、
`completeoauthauthorization`、`startoauthauthorization`（25 个已列出）+ 3 个禁调动作。
**全量清单以代码 ACTIONS 表为准**：实际动作数、各动作的
request schema、以及是否存在任务清单之外的动作（如 `getdepth`、`getstaticinfo`、
`gettradingdays` 等）**全部未验证**，见 §7。

---

## 3. OAuth 2.0 流程（完整时序）

全部端点已核实（官方 HTTP API 参考页，2026-12-10 打开）：
`https://open.longbridge.com/docs/api?page=overview`。

### 3.1 端点

| 用途 | 端点（生产） | 中国区 |
|---|---|---|
| Discovery | `https://openapi.longbridge.com/.well-known/oauth-authorization-server` | `https://openapi.longbridge.cn/.well-known/oauth-authorization-server` |
| 动态注册 | `POST https://openapi.longbridge.com/oauth2/register` | 同域名替换 |
| 授权 | `https://openapi.longbridge.com/oauth2/authorize` | 同上 |
| 换 token / 刷新 | `POST https://openapi.longbridge.com/oauth2/token` | `https://openapi.longbridge.cn/oauth2/token` |
| HTTP API 基地址 | `https://openapi.longbridge.com` | `https://openapi.longbridge.cn` |

支持的 grant：`authorization_code`、`refresh_token`（discovery 已核实）。

### 3.2 时序（目标形态）

```
用户（浏览器） Worker (your-domain.example.com) Longbridge
│ │ │
│ ① 点“授权” │ │
│ ───────────────────────────► │ │
│ │ ② 生成 PKCE + state │
│ │ verifier: 43–128 位 URL 安全随机串 │
│ │ challenge = BASE64URL(SHA256(verifier)) │
│ │ state: 随机串（防 CSRF） │
│ │ 将 verifier+state 存入短期安全存储 │
│ │ （KV/cookie，绑定本次会话） │
│ ③ 302 跳转授权页 │ │
│ ◄─────────────────────────── │ ── 授权 URL ────────────────────► │
│ https://openapi.longbridge.com/oauth2/authorize │
│?response_type=code │
│ &client_id=<已有 Client ID> │
│ &redirect_uri=https://your-domain.example.com/oauth/callback │
│ &scope=3 │
│ &state=<state> │
│ &code_challenge=<challenge> │
│ &code_challenge_method=S256 │
│ │ │
│ ④ 用户在 Longbridge 登录并同意 │ │
│ ─────────────────────────────────────────────────────────────► │
│ │ │
│ ⑤ 回调 GET /oauth/callback?code=<code>&state=<state> │
│ ───────────────────────────► │ │
│ │ ⑥ 校验 state 与会话一致 │
│ │ 取出 code_verifier │
│ │ ⑦ POST /oauth2/token │
│ │ Content-Type: application/x-www-form-urlencoded │
│ │ grant_type=authorization_code │
│ │ client_id=<Client ID> │
│ │ redirect_uri=<同上回调地址> │
│ │ code=<code> │
│ │ code_verifier=<verifier> │
│ │ （public client 无 client_secret，不传） │
│ │ ───────────────────────────────► │
│ │ ◄── {access_token, refresh_token,│
│ │ expires_in: 2592000, token_type: "Bearer"} │
│ │ ⑧ 令牌存入 Worker 侧安全存储 │
│ │ （KV，服务端持有，不回传前端） │
│ ⑨ 回设置页，显示“已授权” │ │
│ ◄─────────────────────────── │ │
```

要点（已核实 + 既往已验证）：

- **注册**：`POST /oauth2/register`，JSON 体
`{"client_name": "...", "redirect_uris": ["https://your-domain.example.com/oauth/callback"], "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"]}`。
注册可能只返回 `client_id`（public client，无 `client_secret`），此时全程 PKCE、不传 secret。
已有客户端且回调一致时应复用 Client ID，不重复注册；注册端点见下。
既往已验证：已实现“自动注册客户端 + 单个授权按钮”。
- **redirect_uri 规则**（未验证细节）：注册时登记的 URI 必须与授权与换 token 时传的完全一致；
生产回调为 `https://your-domain.example.com/oauth/callback`（产品口径）。
旧流程需用户手动粘贴回回调地址；本项目回调自动跳回，手动粘贴仅作备用。动态注册的 redirect_uris 须与实际回调一致，且回调地址须已在
Longbridge 侧登记，否则授权会失败；**登记状态未验证**，上线前必须核对。
- **scope=3**：官方示例值（已核实），含义未在文档页中展开，照抄即可，不得改动。
- **令牌存储与刷新**：
- 换 token 响应示例（已核实）：`{"access_token": "...", "refresh_token": "...", "expires_in": 2592000, "token_type": "Bearer"}`（30 天）。
- 既往已验证：当时 access token 有效期至 2026-12-16，自动刷新。刷新请求：
`POST /oauth2/token`，`grant_type=refresh_token&client_id=...&refresh_token=...`
（public client 不传 secret）。legacy `/v1/token/refresh` 仅作向后兼容，**新集成不用**。
- 刷新时机：token 过期前主动刷新；刷新失败则标记未授权并引导重新授权，不得静默丢 token。
- **令牌只存服务端**（Worker KV / Secrets），绝不写进前端代码、日志或 URL；前端只拿
“已授权/未授权 + 有效期”状态。
- **Client ID 展示**：设置页仅显示尾号（如 `••••abcd`，既往已验证的当时值），不得展示完整值。

---

## 4. WebSocket 行情协议细节

已核实来源：官方文档《订阅行情推送》
`https://open.longbridge.com/zh-CN/docs/socket/subscribe_quote`、
proto 定义（`protos/api.proto`，Elixir SDK 0.1.2 镜像）、CLI `serve` 文档。

### 4.1 连接

- 端点：`wss://openapi-quote.longbridge.com`（文档正文）；SDK 默认带 `/v2` 路径
（`wss://openapi-quote.longbridge.com/v2`）；TCP 备用 `openapi-quote.longbridge.com:2020`。
- 握手 → 登录鉴权（OTP：由 access token 换取的一次性口令）→ 订阅 → 推送。
- 断线重连后须**重订阅**（SDK 行为已核实）；推送可能比订阅后取的快照更旧，
须以快照为准叠加推送，不得把推送当快照用（CLI `serve` 文档已核实）。

### 4.2 命令号（Command 枚举，proto 已核实）

| cmd | 含义 | 方向 |
|---|---|---|
| 4 | `QueryUserQuoteProfile` 查询用户行情信息（限流配额） | 请求 |
| 5 | `Subscription` 查询已订阅 | 请求 |
| 6 | `Subscribe` 订阅行情数据 | 请求 |
| 8 | `QueryMarketTradePeriod` 各市场当日交易时段 | 请求 |
| 9 | `QueryMarketTradeDay` 交易日 | 请求 |
| 10 | `QuerySecurityStaticInfo` 标的基础信息 | 请求 |
| 11 | `QuerySecurityQuote` 标的行情 | 请求 |
| 12 | `QueryOptionQuote` 期权行情 | 请求 |
| 13 | `QueryWarrantQuote` 轮证行情 | 请求 |
| 14 | `QueryDepth` 盘口 | 请求 |
| 15 | `QueryBrokers` 经纪队列 | 请求 |
| 16 | `QueryParticipantBrokerIds` 券商经纪席位 | 请求 |
| 17 | `QueryTrade` 成交明细（逐笔） | 请求 |
| 18 | `QueryIntraday` 当日分时 | 请求 |
| 19 | `QueryCandlestick` K 线 | 请求 |
| 20 / 21 | 期权链日期 / 某日行权价信息 | 请求 |
| 22 / 23 | 轮证发行商 Id / 轮证筛选列表 | 请求 |
| 24 | `QueryCapitalFlowIntraday` 资金流分时 | 请求 |
| 25 | `QueryCapitalFlowDistribution` 资金流大小单分布 | 请求 |
| 26 | `QuerySecurityCalcIndex` 标的指标数据（PE/PB 等） | 请求 |
| 27 | `QueryHistoryCandlestick` 历史 K 线（分页） | 请求 |
| 101 | `PushQuoteData` 实时价格推送 | 推送 |
| 102 | `PushDepthData` 实时盘口推送 | 推送 |
| 103 | `PushBrokersData` 实时经纪队列推送 | 推送 |
| 104 | `PushTradeData` 实时成交明细推送 | 推送 |

- 订阅请求示例（文档）：`req_id: 10, cmd: 6`；订阅类型（SubFlags）：`QUOTE` / `DEPTH` / `BROKERS` / `TRADE`。
- 推送 `quote.updated` 为“一笔跳动，不是完整报价”，不带 `prev_close` 与标的名称，
须叠加到快照上（CLI `serve` 文档已核实）。
- 退订会退订该标的的**全部字段**，不只是列出的字段（已核实）。

### 4.3 与 后端动作的对应

- `getquotes` → cmd 11；`getintraday` → cmd 18；`getcandlesticks` → cmd 19（分页 cmd 27）；
`gettrades` → cmd 17（推送 cmd 104）；`getcapitalflow` → cmd 24 / 25；
`getvaluationdata` 疑似 cmd 26（待实测确认）；`getmarketstatus` 疑似 cmd 8（待实测确认）。
- **K 线推送模式**：`realtime` 或 `confirmed`（SDK 环境变量 `LONGBRIDGE_PUSH_CANDLESTICK_MODE`，
默认 `realtime`）；服务端用哪种**未验证**。
- **订阅上限**：单连接 500 标的（第三方网关文档提及，非官方原文，标记未验证）；
单次 quote 请求上限 500 个符号（官方文档已核实）。

### 4.4 本项目 WS 设计约束

- Worker 内维持**单条**上游 WS 长连接（复用），前端不直连 Longbridge；
前端用 Worker 的 WS/SSE 或 60 秒轮询拿快照（具体由前端开发按 §6 定）。
- 上游 WS 消息为 Protobuf 二进制，Worker 侧须按 `api.proto` / `subscribe.proto` /
`control.proto` 编解码，不得按 JSON 猜测字段。
- 资金流向（cmd 24/25）**必须走 WS**，REST 返回 404（既往已验证）。

---

## 5. 数据规则与边界情况清单

| # | 规则 | 来源 |
|---|---|---|
| 5.1 | 接口没有的数据整项隐藏，不显示“暂无数据”/“暂无”/“--”占位 | 既往已验证（用户明确要求） |
| 5.2 | 美股无隔夜分钟数据：分时夜盘段（前一日 20:00–04:00）留空，不编造；SPCX.US 1 分钟 K 仅 04:00–19:59（960 分钟） | 既往已验证 |
| 5.3 | 市场温度只返回 CN 和 HK，无美股：页面只有 A 股和 HK 两个仪表；**CLI 文档称 temperature 支持 US 参数，与此冲突，未验证**，以实测为准 | 既往已验证 + 冲突待核 |
| 5.4 | A 股估值对比返回空表 → 整段隐藏 | 既往已验证 |
| 5.5 | 资金流向 REST 404 → 必须走 WS（cmd 24/25）；指数等无资金流数据的标的 `data_available=false`，其余字段为无意义的 0，不得展示 | 既往已验证 + MCP 参考 |
| 5.6 | 财经日历多类型合并请求触发 301101 → 宏观数据与市场休市必须分类型请求再合并 | 既往已验证 |
| 5.7 | 异动接口按市场分别请求（`markets` 参数、`limit 50`、串行 + 单次重试）；未映射的市场状态码隐藏，不显示原始数字；`status 108` 显示“已收盘” | 既往已验证 |
| 5.8 | 高频调用限流：官方 `301606`；实测观测 `429003`。串行调用、间隔几秒、失败串行重试一次、不并行 | 产品口径 + 文档 |
| 5.9 | 分时 `avg_price` 对指数无意义（约 7–23），Y 轴缩放排除它；图表尾部与页头最新报价对齐 | 既往已验证 |
| 5.10 | 热榜日内走势无数据时留空，不用 30 日 K 线回退；迷你走势线无数据时不画假线，灰色虚线基线位于序列起始价水平 | 既往已验证 |
| 5.11 | 美股指数代码用前导点形式（`.SPX.US` 等）；K 线单次最多 1000 根；quote 单次最多 500 个符号 | 已核实 + 既往已验证 |
| 5.12 | 价格/金额为字符串传输，保持精度；`overnight_quote` 仅在开启 `enable_overnight` 时返回 | 已核实 |
| 5.13 | 顶部指数 marquee 在手机上工作正常，保持原样；不要再报“视口外项目不可达” | 既往已验证（用户 2026-12-10 确认） |
| 5.14 | 官方错误码（已核实）：`301600` 无效请求；`301602` 服务端内部错误；`301603` 标的无行情；`301604` 无权限；`301606` 限流；另 `301607` 历史额度为 0（第三方文档提及，未验证） | 已核实（30160x 系列） |
| 5.15 | 行情权限：美股默认 US LV1（含盘前/盘中/盘后/夜盘，夜盘需 `enable_overnight`）；港股默认 LV1；美股期权默认无权限 | 已核实 |
| 5.16 | 财报/分红等日历类型、新闻关键 badge、话题区的具体判定逻辑 | 未验证（见 §7） |

---

## 6. 前端路由与状态管理建议

> 本节为**建议**（非 旧版应用 实测结论），供开发者定夺；凡与实测冲突以实测为准。

### 6.1 路由

- `/` 全球市场；`/calendar` 财经日历；`/news` 资讯；`/watchlist` 自选；
`/stock/:symbol` 个股（symbol 需 URL 编码，如 `700.HK`、`AAPL.US`、`.SPX.US`）；
`/settings` 设置；`/oauth/callback` 生产 OAuth 回调（仅后端处理，不渲染页面）。
- 顶栏常驻：站名、导航、时钟（北京/美东切换，本地持久化）、搜索胶囊、齿轮、刷新图标。
- 指数 marquee 全站常驻顶部（首页行为已验证，其他页是否常驻**未验证**）。

### 6.2 状态管理

- **服务端状态**（Worker 侧）：OAuth token（KV，加密/访问受限）、Client ID、PKCE
verifier/state（短期 KV，回调后立即删除）、上游 WS 连接与订阅表、行情快照缓存
（TTL 60 秒，与前端刷新节律对齐）。
- **客户端状态**：主题（白天/夜间/跟随系统，localStorage）、时钟时区（北京/美东，
localStorage）、市场切换 HK/US/A（URL 参数或本地状态，待实测）、搜索输入、个股页
当前 tab。
- **刷新节律**：行情 60 秒轮询；快讯 60 秒；热榜日内走势 60 秒；分时图与个股页头
60 秒；不得为每个模块各开高频轮询，应由 Worker 侧合并/缓存后一次下发。
- **缓存与去重**：同参数请求在 Worker 侧 singleflight 合并；上游 429/301606 时指数
退避，不得立即重试轰炸。
- **错误处理**：上游错误原样透传错误码与可读原因到前端错误卡片（测试连接已要求
“显示真实原因”）；缺失数据按 §5.1 隐藏，不得用占位符掩盖。
- **主题实现**：CSS 变量切换；夜间深色背景/卡片/浅色文字，强调色、涨跌色、市场色不变。

### 6.3 Worker 结构建议

- 单一 Worker：静态前端 + `/api/*` 后端 + `/oauth/callback` 回调 + （可选）`/ws` 前端推送。
- 路由表（建议名，后端开发按实测动作定）：
`/api/quotes`、`/api/intraday`、`/api/candlesticks`、`/api/trades`、`/api/capital-flow`、
`/api/market-status`、`/api/market-temperature`、`/api/hot-rank`、`/api/calendar`、
`/api/news`、`/api/topics`、`/api/watchlist`、`/api/valuation/*`、`/api/financials`、
`/api/analyst`、`/api/company`、`/api/shareholders`、`/api/credential-status`、
`/api/test-connection`、`/api/oauth/authorize`、`/api/oauth/complete`。
- 每个 `/api/*` 必须在实现后对照 §2 逐项实测回填返回结构，不得跳过。

---

## 7. 未验证 / 存疑点与后续验证任务清单

### 7.1 待核对事项

1. **全量动作清单**：后端动作以 `src/actions.js` 的 ACTIONS 表为准；本文 §2
   的对照表为设计期记录，如与代码不一致以代码为准并回填本文。
2. 是否另有上游能力（如 depth / static info / trading days）未接入，待评估。

### 7.2 逐动作实测任务（只读调用，串行、间隔几秒、失败重试一次）

- `getquotes`：`[.SPX.US,.DJI.US,.IXIC.US, 700.HK, 600519.SH]`，核对返回字段与 §2.2 是否一致，
特别是指数的 `pre/post/overnight_quote` 有无。
- `getmarkettemperature`：无参；核对精确 REST 路径、返回字段、**US 是否真无数据**（§5.3 冲突）。
- `gethotrank`：默认与 `ib_hot_all-hk` 各一次；核对 `ib_hot_all-hk` 含义、返回字段、异动
`markets`/`limit` 参数。
- `getfinancecalendar`：今天前后范围，分类型请求，核对类型枚举与 301101 复现条件。
- `getcandlesticks` / `getintraday` / `getnews` / `getcapitalflow` / `gettrades` /
`getvaluationcomparison`：`AAPL.US` 与 `700.HK` 各一次，记录完整返回结构。
- `getmarketstatus`、`getlbwatchlist`、`listwatchlist`、`getcredentialstatus`、
`getsparklines`、`getintradaysparklines`、`testconnection`：各一次。
- `gettopics`、`getvaluationdata`、`getfinancials`、`getanalyst`、`getcompanyprofile`、
`getshareholders`：各一次（代表符号 `AAPL.US` / `700.HK`）。
- `startoauthauthorization`：如需确认授权链接结构，**只调一次**，核对 `redirect_uri` 是否
已为当前域名回调、`scope` 是否为 3、`code_challenge_method` 是否为 S256。
- `completeoauthauthorization`：仅在有真实回调 `code` 时验证，不得伪造 code。

### 7.3 页面核查任务

- 全球市场、财经日历、资讯、自选、个股（`AAPL.US`、`700.HK`）、设置页，桌面 + 手机。
- 记录：各页模块顺序、中文标签原文、点击/切换/筛选/滚动行为、设置页呈现形式
（独立页还是弹窗）、搜索分组细节、财经日历类型 tab 文案、个股页各 tab 顺序与文案、
资讯页话题区是否存在及形态。
- 本文档中 §1 的页面描述来自既往记录，**未经本次 页面核查 复核**，以 页面核查 结果为准修订。

### 7.4 存疑点

- `trade_status: 204`（REST market-status 示例）与 `status 108 = 已收盘` 的对应关系。
- `getmarkettemperature` 的 US 数据：CLI 称支持 US，既往实测称无美股数据。
- `getlbwatchlist` 与 `listwatchlist` 的区别；`gettopics` 的调用场景。
- `getvaluationdata` 走 WS cmd 26 还是 REST；`getmarketstatus` 走 WS cmd 8 还是 REST。
- K 线推送模式（`realtime` vs `confirmed`）旧版应用 用哪种。
- 回调 `https://your-domain.example.com/oauth/callback`（示例）是否已在 Longbridge 侧登记为该 Client ID 的 redirect_uri（动态注册时自动登记）。
- `getfinancecalendar` 的 301101 是否仅在“宏观+休市合并”时触发，其他组合是否安全。

---

## 附录：官方文档链接（原文为准）

- HTTP API 参考 / OAuth：`https://open.longbridge.com/docs/api?page=overview`
- 实时行情：`https://open.longbridge.com/zh-CN/docs/quote/pull/quote.md`
- K 线：`https://open.longbridge.com/zh-CN/docs/quote/pull/candlestick`
- 分时：`https://open.longbridge.com/zh-CN/docs/quote/pull/intraday`
- 订阅推送：`https://open.longbridge.com/zh-CN/docs/socket/subscribe_quote`
- CLI serve（含 market-status 示例与推送语义）：`https://open.longbridge.com/zh-CN/docs/cli/serve`
- 开发者首页：`https://open.longbridge.com/docs`
- Proto（cmd 号）：Elixir SDK 镜像 `protos/api.proto`（`longbridge 0.1.2`，hex.pm）
- SDK 参考：`https://longbridge.github.io/openapi/nodejs/index.html`、
`https://longbridge.hexdocs.pm/0.3.0/Longbridge.QuoteContext.html`、
`https://longbridge.hexdocs.pm/0.3.0/Longbridge.OAuth.html`

> 注意：Longbridge 文档为英文/中文双语，同一接口中英文页内容一致；本文件引用的字段名以
> 英文 proto / JSON 字段为准，中文说明仅作翻译参考。
