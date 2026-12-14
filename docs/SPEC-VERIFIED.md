# SPEC 补充：Live 实测记录（2026-12-10，真实授权逐动作验证）

> 本文件补充 SPEC.md：只记录用真实 Longbridge 授权实际测到的内容（示例中的尾号、时间均为占位）。
> 凡未在此列出的动作/字段，以 SPEC.md 的标注为准（官方文档确认 / 既往实测 / 未验证）。
> 调用纪律：串行、每次只调一个、间隔数秒；429003 限流时重试一次。

## 1. 已实测动作（返回结构摘要）

### getcredentialstatus `{}` → 已验证
`{clientIdTail:"abcd", configured:true, expiresAt:"<ISO 时间，示例>", hasClient:true, pendingAuth:false, redirectUri:"https://your-domain.example.com/oauth/callback", updatedAt:"<ISO 时间，示例>"}`

### getmarkettemperature `{}` → 已验证；US 冲突已解决：无美股数据
只返回两个市场：`markets[]`，每项 `{description, history[], market, sentiment, temperature, timestamp, valuation}`；
`history[]` 每项 `{temperature, timestamp}`（约 30 日）。
实测值：CN temperature 74（sentiment 90、valuation 57、描述“偏热且快速上升”）；HK temperature 54（sentiment 72、valuation 36、描述“适中且逐渐上升”）。
结论：Longbridge 该接口只提供 CN 和 HK，无 US；本项目市场温度卡只做 A股+港股两个仪表。

### getmarketstatus `{}` → 已验证
`{markets:[{market, status, time}]}`，status 为已映射好的中文文案（非数字代码），time 为 "12/10 15:12" 格式。
实测：美股“隔夜交易”、港股“交易中”、A股“已收盘”、新加坡“交易中”。
注意：数字代码→文案的映射在 服务端完成，本项目须自带映射表（108=已收盘等，见 SPEC.md §5）。

### getquotes `{"symbols":[".SPX.US","700.HK","600519.SH"]}` → 已验证
入参键为 `symbols`（数组）。返回 `{quotes[]}`，每项字段：
`board, bps, change, changeRate, circulatingShares, currency, dividendYield, eps, epsTtm, exchange, high, lastDone, lotSize, low, nameCn, nameEn, open, postMarket, preMarket, prevClose, symbol, timestamp, totalShares, tradeStatus, turnover, volume`。
注意：指数（.SPX.US）的 `bps/eps/epsTtm/dividendYield` 为空字符串、盘前盘后为 null——前端须按“接口没有的数据整项隐藏”规则处理，不得显示空值/占位。
价格类为字符串（如 "7258.070"）；`timestamp` 为 int 秒级时间戳。

### listwatchlist `{}` → 已验证
`{items:[{addedAt, symbol}]}`——本地自选记录，与 Longbridge 自选分开存储；自选页不显示本地记录。
实测仅 1 条本地记录（700.HK）。`addwatchlist` / `removewatchlist` 操作本地记录（本次未调用）。

### getfinancecalendar `{"date":"2026-12-10","dateEnd":"2026-12-11","types":["macrodata"]}` → 已验证
入参 `{date, dateEnd, types[]}` 必填；types 枚举：report, dividend, split, ipo, macrodata, closed, meeting, merge。
返回 `{groups:[{date, events[]}], total, stale}`；event 字段：`{content, currency, datetime(字符串秒级), id, kv:[{key, value}], market, name, star, symbol, type}`。
注意：kv 为前值/预测/公告三项，缺失值上游给字面 "--"——前端须过滤掉值为 "--" 的 kv 行（既往规则）；`content` 形如“美国, 联储超额准备金率”（国家前缀已在标题中，页面须去重）；单日 macrodata 即返回 50 条（total=50，疑似上限，本项目注意分页/截断）；`stale:false` 表示非缓存快照。

### getvaluationcomparison `{"symbol":"AAPL.US"}` → 已验证
入参 `{symbol}`。返回 `{industry:[{bps, dps, eps, name, pe, symbol}], peers:[{divYld, isSelf, market, marketValue, name, pb, pe, priceClose, ps, roe, symbol}]}`。
注意：A股（600519.SH、300750.SZ）返回空表，整段隐藏（既往已验证，本次未重测）。

### getvaluationdata `{"symbol":"AAPL.US"}` → 已验证
入参 `{symbol}`。返回 `{history:[{timestamp, value}], metrics:[]}`；history 为 PE 历史序列（约 2 年日频）。
注意：本次实测 AAPL.US 的 `metrics` 为空数组——估值指标（PE/PB/PS/股息率+5 年区间）若为空，前端按无数据规则隐藏对应行，不得显示占位。

### getfinancials `{"symbol":"AAPL.US"}` → 已验证（返回空）
入参 `{symbol}`。返回 `{reports:[]}`——本次实测 AAPL.US 为空数组。
注意：财务 Tab 无数据时整段隐藏（无数据规则）。本项目若发现其他标的有数据，按同一结构渲染；若持续为空，保持隐藏逻辑。

### getanalyst `{"symbol":"AAPL.US"}` → 已验证
入参 `{symbol}`。返回 `{consensus:[{details:[{actual, comp, compValue, estimate, key, name}], fiscalYear, periodText}], currency, forecastEps:[{endDate, highest, institutionDown, institutionTotal, institutionUp, lowest, mean, median, startDate}], industryName, industryRank, industryTotal, rating:{buy, hold, noOpinion, over, sell, total, under}, target:{highest, lowest, prevClose}}`。
details 的 key 枚举：revenue（营业收入）、ebit（息税前利润）、net_income（净利润）、normalized_net_income（净利润（调整后））、eps（每股收益）、normalized_eps（每股收益（调整后））；comp 为 "" 或 "beat_est"；forecastEps 序列很长（330+ 项），前端取近期项即可。

### getcompanyprofile `{"symbol":"AAPL.US"}` → 已验证
入参 `{symbol}`。返回 `{acts:[{action, date, dateType, desc, type}], executives:[], profile:{address, category, chairman, companyName, description, email, employees, founded, issuePrice, listingDate, manager, market, name, phone, region, website, yearEnd}}`。
注意：AAPL.US 的 `executives` 为空数组——高管区无数据时隐藏；profile 中大量字段为空字符串，同样按行隐藏。

### getshareholders `{"symbol":"AAPL.US"}` → 已验证
入参 `{symbol}`。返回 `{periods:[{holders:[{filingDate, name, percentChanged, percentHeld, sharesChanged, sharesHeld, title}], period}]}`；period 如“最新”、“Q3 2026”。

### gettopics `{"symbol":"AAPL.US","limit":3}` → 已验证
入参 `{symbol, limit?}`（limit 默认 20、最大 50）。返回 `{items:[{authorName, commentsCount, createdAt, description, id, likesCount, title, url, viewsCount}]}`。
注意：createdAt 可能为 0、authorName 可能为空；description 含 `[st]…[/st]`、`[at]…[/at]` 等标记，前端须按原文渲染/剥离标记；返回的话题不一定只与所查标的有关（社区综合话题）。

### getsparklines `{"symbols":[".SPX.US","700.HK"]}` → 已验证
入参 `{symbols[]}`（最多 50）。返回 `{sparklines:[{points:number[], symbol}]}`，每符号最近 30 个日收盘价（数字数组），最后一个点为最新价；无日 K 数据时回退到当日分时线。

### getintradaysparklines `{"symbols":["700.HK","AAPL.US"]}` → 已验证
入参 `{symbols[]}`（最多 50）。返回 `{sparklines:[{points:number[], prevClose, symbol}]}`，当日分钟价降采样至最多 62 点；prevClose 为昨收（基线）；无分时数据时该符号无假线（空）。

### testconnection `{}` → 已验证
入参无。返回 `{connected:true, message:"连接成功：OAuth 令牌有效，行情通道（WebSocket）拉取正常（700.HK 最新价 351.600；SPCX.US 最新价 137.980）"}`——message 含真实价格，两阶段（token + 真实行情拉取）。

### startoauthauthorization `{}` → 已验证（仅调一次）
入参无。返回 `{authorizeUrl, autoRegistered:false, clientIdTail:"abcd"}`；autoRegistered=false 表示复用已有 Client ID，未重新注册。
authorizeUrl 结构：`https://openapi.longbridge.com/oauth2/authorize?response_type=code&client_id=<uuid>&redirect_uri=https%3A%2F%2Fyour-domain.example.com%2Foauth%2Fcallback&scope=3&state=<32 hex>&code_challenge=<base64url>&code_challenge_method=S256`。
注意：client_id 全值不得写入任何文件/日志；redirect_uri 按访问域名推导为 `https://your-domain.example.com/oauth/callback`（示例），scope=3、S256 不变。

### gethotrank `{"key":"ib_hot_all-hk"}` → 已验证
入参 `key` 指定分类时 selectedKey 随之改变，items 为该分类的 20 条（如港股）；movers 仍为三市场合并的 45 条不变；categories 每次全量返回。

### getfinancecalendar `{"date":"2026-12-10","dateEnd":"2026-12-10","types":["report"]}` → 已验证
财报型 event 的 kv：key 全部为空字符串、共 8 个位置值（如 EPS 实际/营收实际/EPS 预期/营收预期/…），值含 "--" 与“待公布”；前端按位置映射并过滤 "--"；total=234（单日财报数）。
与 macrodata 型的区别：macrodata 的 kv 有 key（前值/预测/公告）；report 型的 kv 无 key。两种都要支持。

### getnews `{"symbol":"AAPL.US","limit":5}` → 已验证
入参 `{symbol, limit?}`（limit 默认 20、最大 50）。返回 `{items:[{commentsCount, description, id, likesCount, publishedAt, title, url}]}`；publishedAt 为秒级时间戳；url 为 longbridge.com 原文链接。
注意：7×24 快讯用的是多标的新闻聚合（恒生/标普/上证频道并行去重），不是单个 getnews 调用——本项目须按 SPEC.md §1.4 实现聚合逻辑。

### getcapitalflow `{"symbol":"AAPL.US"}` → 已验证
入参 `{symbol}`。返回 `{available, distribution:{inLarge, inMedium, inSmall, outLarge, outMedium, outSmall, timestamp}, flow:[{inflow, timestamp}]}`。
flow 为每分钟累计净流入序列（inflow 可正可负，字符串）；distribution 为大/中/小单流入/流出累计值。`available=false` 时整模块隐藏（如指数、无数据标的）。

### gettrades `{"symbol":"AAPL.US"}` → 已验证
入参 `{symbol}`。返回 `{trades:[{direction, price, timestamp, tradeType, volume}]}`，最新 20 条倒序。
direction 取值 0/1；tradeType 取值 "I" 或 ""。direction 与主动买卖方向的对应关系以 proto 为准（SPEC.md §4），实现时核对：页面主动卖红、主动买绿。

### getcandlesticks `{"symbol":"AAPL.US","period":"day","count":5}` → 已验证
入参 `{symbol, period, count?, fillDay?}`；period 枚举：1m, 5m, 15m, 30m, 60m, day, week, month, year。
返回 `{candles:[{close, high, low, open, timestamp, turnover, volume}]}`——字段名是 `candles`。价格为字符串，volume 为整数（字符串形式数值？实测 volume 为数字 33543945，turnover 为字符串）。

### getintraday `{"symbol":"700.HK"}` → 已验证
入参 `{symbol}`。返回 `{lines:[{avgPrice, price, timestamp, turnover, volume}]}`；timestamp 秒级、间隔 60 秒；含午休间隙（12:00–13:00 无点，时间戳跳跃可见）；avgPrice 为字符串均价。
实测 700.HK 当日约 240+ 点（09:30 起）。

### gethotrank `{}` / `{"key":"ib_hot_all-hk"}` → 已验证（默认调用）
`{categories[], items[], movers[], selectedKey}`。
- `categories[]` 共 14 项 `{key, label}`：ib_hot_all-us/hk（总热度）、ib_hot_up-us/hk（热度上升）、ib_trade_heat-us/hk（热门交易）、ib_discuss_heat-us/hk/cn/sg（热议）、ib_watchlist_heat-us/hk/cn/sg（关注度）。注意：A股只有热议与关注度两类，无总热度/热度上升/热门交易。
- `items[]` 每项 `{change, changeRate, lastDone, name, symbol}`（默认 selectedKey=ib_hot_all-us，20 条美股）。
- `movers[]` 为按市场分别取数后合并（每市场 15 条，共 45 条），每项 `{changeRate, lastDone, name, newsTitle, newsUrl, reason, symbol, timestamp}`；reason 实测均为“波动超 20 日均值”；newsTitle/newsUrl 可能为空字符串。
- 入参 `key` 可选，指定分类；不传则默认。

### getlbwatchlist `{}` → 已验证
`{groups:[{id, name, symbols[]}]}`；symbols 为 `ticker.region` 字符串数组。
实测分组示例：若干用户自建分组 + all / us / hk / cn / sg 等系统分组（空组亦返回）。
本项目自选页只显示 Longbridge 自选（即此接口），本地记录不显示。

## 3. 页面核查（结果摘要）
- 全球市场/财经日历/资讯/自选页，桌面+手机。
- 个股页（AAPL.US、700.HK）+ 设置页，桌面+手机。
- 以下为实现关键点摘要（证据缺口：日历/资讯/自选三页、夜间主题、个股页与设置页无本次实拍截图，细节来自源码记录，可信度 probable；动态隐藏模块的实际呈现取决于长桥当时是否返回数据）。

### 顶栏与全局
站名“市场观察”17px 粗体；导航当前页下划线高亮；时钟 localStorage 键 stockboard-clock-zone，默认北京，每秒更新，点击切换北京/美东；搜索占位“搜索个股 / 指数 / 资讯 / 日历”，300ms 防抖，分组：个股/指数（含本地目录与裸代码实时探查）、资讯、财经日历；齿轮 aria-label“设置”20px，打开变蓝，未授权带红点；刷新点击使全部缓存失效重拉。手机：站名+压缩时钟两行+搜索+齿轮/刷新在第一行，导航单独第二行全宽。主题 localStorage 键 stockboard-theme-pref，默认白天；`<html>` data-theme / data-resolved-theme 切换 CSS 变量。

### 跑马灯
共 10 只指数：标普500、道琼斯、纳斯达克、恒生、国企、恒生科技、上证、沪深300、深证成指、创业板指；每项价格+涨跌幅+迷你走势图，可点；55 秒循环、向下滚动收起、向上恢复、悬停/按住暂停。

### 全球市场页顺序
全球纵览（点阵地图 + 5 张浮动指数卡：道琼斯、纳斯达克、上证指数、创业板指、恒生指数；图例“●上涨 ●下跌”）→ 市场状态条（美股/港股/A股/新加坡，状态文案+市场时间，每分钟刷新）→ 市场温度（副文案“长桥市场温度指数 0–100（越高越贪婪）· 每分钟刷新”；描述文案直接取接口 description 字段，不由数值推导；仅 CN+HK 两个仪表）→ 吸顶切换行 港股/美股/A股 → “{市场}行情”h1（右上小字“数据来源：长桥 OpenAPI · 每 30 秒自动刷新”）+ 3 张指数卡（港股：HSI/HSCEI/HSTECH，含日内最高–最低与迷你走势图）→ 行业与主题表现（按热门股名单分组，附注“按本看板热门股名单分组，平均涨跌幅由各股实时行情聚合”）→ 热度排行/异动提醒并排双卡（副文案分别为“长桥热度榜 · 每分钟刷新”“长桥异动 · 每分钟刷新”）→ 底部 7×24 快讯横幅。无自选预览卡、无 7×24 快讯大卡。

### 财经日历页
h1“宏观数据”，副标题“财经日历与全球市场事件”。范围 Chip 默认“未来 7 天”，右端显示起止日期；类型筛选 8 个（财报/分红/拆股/新股/宏观数据/休市/股东大会/并购，多选，全取消显示“至少选择一种事件类型”）；按日期分组，h3 如“2026-12-10 周四 共 N 项”吸顶；行含类型标签、标题/代码（可点进个股页）、HH:mm、★重要程度、市场色标；宏观行三栏 前值/预测/公告；列表滚动窗 560px（宽屏 640px）。

### 资讯页
h1“7×24 小时快讯”。上部 3 张“重点”高亮卡（桌面三列，徽标“重点”，来源“港股/美股/A股 · 重点资讯”，时间+两行摘要）；下部 800px（10 条×80px）滚动时间线，倒序、左侧 HH:mm、重点条带徽标与评论/点赞数，点标题开原文；底部附注“快讯来自长桥资讯（恒生指数 / 标普 500 / 上证指数频道合并去重），按时间倒序，每分钟自动刷新”。

### 自选页
无一级标题。筛选 Tab 行：“全部标的”+ 真实长桥分组名 + 派生的市场/指数/ETF 筛选（仅当自选里真有该类标的时出现），右侧独立刷新按钮；表头后三列可升降序；行 5 列，点行选中、点行尾“›”进个股页；右侧（手机下方）“关键事件时间线”卡（副行选中股名+代码，右上“个股页 →”），按日期分组倒序，HH:mm、评论/点赞数，固定高度滚动；底部附注“共 N 只 · 行情每 20 秒自动刷新；点一行选中并在旁边查看其资讯时间线，点行尾箭头进个股页”。本地自选记录不显示。

### 个股页
顺序：返回行 → 股票头（h1 名 20px/700、副行“代码 · 交易所 · 货币 · 英文名”、右侧“+ 加入自选 / 已自选”）→ 特大最新价 text-4xl + 涨跌额/涨跌幅/方向箭头 → 交易状态、时间戳（US 另附盘前/盘后价，仅有值时出现）→ 公司简介（两行截断 + “展开/收起”）→ 周期 Chip（分时、1分、5分、15分、30分、60分、日K、周K、月K、年K）→ 类型 Chip（蜡烛、线型；右侧小字“下方为成交量副图 · 虚线为最新价”）→ 图表卡（手绘 SVG：价格区+成交量副图、最新价虚线、十字线与 OHLC 图例；Y 轴只按价格序列含昨收定域，均价线不参与定域）→ 资金流向卡（右上角“长桥资金流 · 金额单位 港元/美元/人民币/新元 · 每分钟刷新”；三格：今日累计净流入、主力净流入（大单）、散户净流入（小单）；累计净流入面积图；大/中/小单流入流出分档条）→ 逐笔成交卡（右上角“最新 20 笔 · 每 15 秒刷新”；表头 时间/价格/成交量/方向；方向文案 主动买/主动卖/中性）→ 三组数据卡（交易 / 市值与股本 / 估值与盈利；字段见页面核查记录，无值行整行隐藏）→ 9 个 Tab（顺序：概览、新闻、讨论、财务、预测、估值、股东、简况、一周回顾；默认概览）。概览：摘要四格（总市值/市盈率 TTM/成交额/股息率）、“分析师预测”（右上角“查看预测详情 →”）、“公司行动”、“最新新闻”（右上角“全部新闻 →”）。新闻/讨论最高 560px 滚动列表。财务按报告分组。预测：“综合评级分布”（买入/增持/持有/减持/卖出）、“EPS 预测”、“一致预期”。估值：PE/PB/PS/股息率五年区间卡 + “市盈率历史走势”线图 + “同行估值对比”与“行业内估值”。股东按期分组（“最新一期”或期名）。简况：公司全称/成立年份/上市日期/上市市场/所属地区/董事长/总经理 / CEO/员工人数/发行价/财年结束/公司类别/注册地址/官网/电话/邮箱 + “主要高管”。一周回顾：一周涨跌/一周最高/一周最低/一周成交量 + 最近 5 个交易日逐日行，附注“基于长桥日 K 数据计算（最近 5 个交易日）”。
分时差异：AAPL.US 用当日 1 分钟全时段 K 线，时轴前一日 20:00 起（含隔夜 21:00→03:55、盘前 04:00→09:30、盘中 09:30→16:00、盘后 16:00→20:00，20:00→21:00 维护缺口），均价线为累计 VWAP，夜间无数据留空；700.HK 用长桥日内分时线，时轴 09:30–16:00（含 12:00/13:00 午休），橙色 avgPrice 均价线，标当日最高/最低。

### 设置页
独立页（非弹窗），顶栏齿轮进入；h1“设置”，内容最大宽 880px。区块顺序：① h2“主题”（最上方；说明文案见页面核查记录；三选项横排单选：白天主题/夜间主题/跟随系统）；② h2“长桥 OAuth 2.0 授权”（已授权文案“状态：已授权 · Client ID 尾号 ••••（尾号） · 访问令牌有效期至（日期）（到期前会自动用刷新令牌续期）”；按钮 测试连接/清除授权；小字说明验证 OAuth 令牌与 WebSocket 行情通道两条链路）；③ 仅未授权时 h3“去长桥授权”（主按钮全宽橙色“去长桥登录授权 →”新标签页；两步说明；显示“当前注册的回调地址：https://your-domain.example.com/oauth/callback”——回调按当前域名推导为 https://your-domain.example.com/oauth/callback（示例））；其下 h4“备用方式 · 粘贴回调地址（自动跳回不可用时）”（输入框标签“回调地址或授权码 code”，占位“粘贴 https://your-domain.example.com/oauth/callback?code=… 完整地址”——占位为当前域名回调地址；按钮“完成授权”，进行中“换取令牌中…”）；折叠“高级：手动填写已有 Client ID（一般不用）”（Client ID / Client Secret 输入框 + “保存 Client ID / 注册新客户端并替换”按钮）；④ h3“说明”四条（开户+OpenAPI 权限；OAuth 2.0 授权码 + PKCE，附“长桥 OpenAPI 文档”链接，不再用旧版 App Key/Secret/Access Token；令牌到期前自动续期，被撤销则重新授权；生产环境做法与当前环境限制）+ 安全说明（令牌只存服务端，页面只显示尾号与到期日，永不回显，授权码一次有效且很快过期）。

## 4. 待实测（按 §7 任务清单继续）
gethotrank（默认 + ib_hot_all-hk）、getfinancecalendar、getcandlesticks、getintraday、getintradaysparklines、getsparklines、getnews、gettopics、getcapitalflow、gettrades、getvaluationcomparison、getvaluationdata、getfinancials、getanalyst、getcompanyprofile、getshareholders、getlbwatchlist、listwatchlist、testconnection、startoauthauthorization（仅一次，确认链接结构）。

## 3. 页面 页面核查（进行中）
- 全球市场/财经日历/资讯/自选页，桌面+手机。
- 个股页（AAPL.US、700.HK）+ 设置页，桌面+手机。
结果回填到此处。
