// /api/<动作> 处理层：入参与返回与 SPEC-VERIFIED.md 逐动作一致。
// 上游未验证的返回字段按“合理映射 + 原样透传”处理，缺失数据不合成占位值。
import {
  LbError, lbRest, wsQuoteAndStatic, wsCandlesticksBatch, wsIntradayBatch,
  wsIntraday, wsCandlesticks, sleep,
  wsTrades, wsCapitalFlow, wsCalcIndex, toCamel, decSub, decChangeRate,
  kvGet, kvPut,
} from "./lb.js";
import { status as authStatus, testConnection } from "./oauth.js";

const CAL_TYPES = ["report", "dividend", "split", "ipo", "macrodata", "closed", "meeting", "merge"];

// 市场状态码 -> 中文文案（Longbridge TradeStatus 枚举，见官方 Rust/Node SDK）。
// 已验证：105=交易中、108=已收盘、204=隔夜交易、207=隔夜交易；其余中文标签按 SDK 英文名翻译，
// 未经实测——若实测文案不符，以实测为准修正；未映射的代码返回 status=null，
// 前端按“未映射代码隐藏”规则处理；statusCode 保留供排查。
// 204 依据（2026-12-10 16:51 CST 实测）：当时 US 返回 trade_status=204，对应美东时间
// 03:51（美股隔夜时段 20:00–04:00 ET），故 204=隔夜交易而非“已收盘”；开发版亦映射 204=隔夜交易。
// 官方 market-status 文档页只写“Trading status code”，未公布 101–210 全表，207 沿用开发版
// 与既往实测一致的“隔夜交易”。
const MARKET_STATUS_TEXT = {
  101: "清盘中", 102: "集合竞价", 103: "晨间休市", 105: "交易中",
  106: "午间休市", 107: "收盘集合竞价", 108: "已收盘",
  110: "暗盘交易中", 111: "暗盘已收盘", 112: "暗盘集合竞价",
  120: "盘后定价", 121: "半日收盘", 122: "未开盘", 123: "临时休市",
  201: "美股盘前", 202: "美股交易中", 203: "美股盘后", 204: "隔夜交易",
  205: "美股停牌", 206: "美股盘前清算", 207: "隔夜交易",
  209: "清算", 210: "清算",
};

function fmtStatusTime(tsSeconds) {
  const d = new Date((tsSeconds || Date.now() / 1000) * 1000);
  const p = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(d).reduce((o, x) => ({ ...o, [x.type]: x.value }), {});
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
}
function todayStr(daysOffset = 0) {
  const d = new Date(Date.now() + daysOffset * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function currencyFor(symbol) {
  if (symbol.endsWith(".HK")) return "HKD";
  if (symbol.endsWith(".SH") || symbol.endsWith(".SZ")) return "CNY";
  if (symbol.endsWith(".SG")) return "SGD";
  return "USD";
}
function pickList(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];
  return data.list || data.items || data.events || data.groups ||
    data.market_time || data.categories || data.lists || data.records ||
    data.shareholder_list || [];
}

// 小数比率（如 "0.0523"）-> 百分比数值字符串（"5.23"）；前端按百分比显示。
// Longbridge 的 chg / change 等比率字段均为小数形式；无法解析时返回 ""。
function rateToPct(v) {
  if (v === null || v === undefined || v === "") return "";
  const n = typeof v === "number" ? v : parseFloat(String(v));
  if (!Number.isFinite(n)) return "";
  return (n * 100).toFixed(2);
}

// "2026-12-10" -> "20261210"（历史市场温度等接口要求的日期格式）。
function compactDate(d) { return String(d || "").replace(/-/g, ""); }

// 多接口聚合时的可选子调用：授权类错误必须上抛，其余失败返回 fallback（空态），
// 由前端按无数据隐藏规则处理，不把一种错误渲染成另一种。
async function tryOptional(promise, fallback) {
  try { return await promise; }
  catch (e) {
    if (e?.code === "unauthorized" || e?.code === "token_refresh_failed") throw e;
    return fallback;
  }
}

// TopMoversEvent.post 是 JSON 字符串（原始新闻帖子），结构未在 SDK 中定型，
// 防御性提取标题/链接，取不到则为空字符串，不编造。
function parsePost(post) {
  if (!post) return { title: "", url: "" };
  let o = post;
  if (typeof post === "string") {
    try { o = JSON.parse(post); } catch { return { title: "", url: "" }; }
  }
  if (!o || typeof o !== "object") return { title: "", url: "" };
  return {
    title: o.title ?? o.news_title ?? o.headline ?? "",
    url: o.url ?? o.news_url ?? o.link ?? "",
  };
}

// ---------- 行情类（WS） ----------
async function getquotes(env, body) {
  const symbols = body?.symbols;
  if (!Array.isArray(symbols) || symbols.length === 0) throw new LbError("bad_request", "symbols 不能为空", 400);
  if (symbols.length > 500) throw new LbError("bad_request", "单次最多 500 个代码", 400);
  // 报价与静态信息共用一条 WS 连接（原先各建一次连接串行，80 只约 4.5 秒）。
  // 上游对个别代码无报价时（如 BTCUSD.HAS / ETHUSD.HAS）直接不返回该条，
  // 不合成占位值；前端按无数据隐藏规则处理。
  const { quote: q, staticInfo: s } = await wsQuoteAndStatic(env, symbols);
  const statics = new Map((s.secu_static_info || []).map((x) => [x.symbol, x]));
  const quotes = (q.secu_quote || []).map((x) => {
    const st = statics.get(x.symbol) || {};
    const pre = x.pre_market_quote ? {
      lastDone: x.pre_market_quote.last_done, timestamp: x.pre_market_quote.timestamp,
      volume: x.pre_market_quote.volume, turnover: x.pre_market_quote.turnover,
      high: x.pre_market_quote.high, low: x.pre_market_quote.low, prevClose: x.pre_market_quote.prev_close,
    } : null;
    const post = x.post_market_quote ? {
      lastDone: x.post_market_quote.last_done, timestamp: x.post_market_quote.timestamp,
      volume: x.post_market_quote.volume, turnover: x.post_market_quote.turnover,
      high: x.post_market_quote.high, low: x.post_market_quote.low, prevClose: x.post_market_quote.prev_close,
    } : null;
    return {
      board: st.board ?? "", bps: st.bps ?? "", change: decSub(x.last_done, x.prev_close),
      changeRate: decChangeRate(x.last_done, x.prev_close),
      circulatingShares: st.circulating_shares ?? "", currency: st.currency ?? "",
      dividendYield: st.dividend_yield ?? "", eps: st.eps ?? "", epsTtm: st.eps_ttm ?? "",
      exchange: st.exchange ?? "", high: x.high ?? "", lastDone: x.last_done ?? "",
      lotSize: st.lot_size ?? "", low: x.low ?? "", nameCn: st.name_cn ?? "", nameEn: st.name_en ?? "",
      open: x.open ?? "", postMarket: post, preMarket: pre, prevClose: x.prev_close ?? "",
      symbol: x.symbol, timestamp: x.timestamp ?? "", totalShares: st.total_shares ?? "",
      tradeStatus: x.trade_status ?? "", turnover: x.turnover ?? "", volume: x.volume ?? "",
    };
  });
  return { quotes };
}

async function getmarketstatus(env) {
  const data = await lbRest(env, "GET", "/v1/quote/market-status");
  // 上游信封键为 market_time（MarketStatusResponse{market_time:[...]}）。
  const items = data?.market_time ?? pickList(data);
  const markets = items.map((it) => {
    const code = it.trade_status ?? it.status ?? it.tradeStatus;
    const ts = Number(it.timestamp ?? it.time);
    return {
      market: it.market ?? it.name ?? "",
      status: MARKET_STATUS_TEXT[code] ?? null,
      statusCode: typeof code === "number" ? code : undefined,
      time: fmtStatusTime(it.timestamp ?? it.time),
      // 原始秒级 epoch 时间戳（四市场为同一时刻）：前端状态条按各市场
      // 本地时区换算显示（美股美东、港/A股北京、新加坡），time 保留兼容。
      timestamp: Number.isFinite(ts) && ts > 0 ? ts : null,
    };
  });
  return { markets };
}

async function getmarkettemperature(env) {
  // 历史接口日期须为 YYYYMMDD（带横杠触发 310010 param_error）。
  const end = compactDate(todayStr(0)), start = compactDate(todayStr(-30));
  const markets = [];
  for (const market of ["CN", "HK"]) { // 只取 CN 和 HK：Longbridge 不提供美股温度（已验证）
    const d = await lbRest(env, "GET", "/v1/quote/market_temperature", { query: `market=${market}` });
    const h = await lbRest(env, "GET", "/v1/quote/history_market_temperature", { query: `market=${market}&start_date=${start}&end_date=${end}` });
    const hist = pickList(h).map((x) => ({ temperature: x.temperature ?? x.temp, timestamp: x.timestamp ?? x.date }));
    markets.push({
      description: d.description ?? d.desc ?? "",
      history: hist,
      market,
      sentiment: d.sentiment ?? "",
      temperature: d.temperature ?? d.temp ?? "",
      // 当前温度响应的时间字段是 updated_at（整型秒级时间戳）。
      timestamp: d.updated_at ?? d.timestamp ?? d.date ?? "",
      valuation: d.valuation ?? "",
    });
  }
  return { markets };
}

async function gethotrank(env, body) {
  const keyRaw = body?.key;
  const key = keyRaw ? (keyRaw.startsWith("ib_") ? keyRaw : `ib_${keyRaw}`) : "ib_hot_all-us";
  // 分类几乎不变，KV 缓存 1 小时：缓存命中时单次调用只有 1 次上游请求（榜单），
  // 避让 1 秒窗口限流（429002）。缓存失效或未命中时重新拉取。
  // 异动已拆到 getmovers（独立端点 + 按市场 KV 缓存 60 秒）：此前榜单要等 3 个
  // 市场异动串行拉完才返回，线上实测单次 3.0–5.1 秒、突发 7.6 秒并撞 429；
  // 拆分后榜单先返回，异动随后补（见 getmovers 与前端 refreshMovers）。
  let cats = await kvGet(env, "cache:hotrank:categories");
  if (!cats) {
    cats = await lbRest(env, "GET", "/v1/quote/market/rank/categories");
    await kvPut(env, "cache:hotrank:categories", cats, 3600);
  }
  // 上游 RankCategoriesResponse 实际结构是 {first_tags:[{key, name, second_tags:[{key, name, market}]}]}；
  // 前端的 14 项扁平列表是把 second_tags 展开、label 取“一级名 · 二级名”得到的。
  const categories = [];
  for (const c of cats?.first_tags ?? cats?.categories ?? []) {
    for (const sub of c.second_tags ?? c.sub_categories ?? c.subCategories ?? []) {
      const sk = sub.key ?? "";
      if (!sk) continue;
      const label = c.name && sub.name ? `${c.name} · ${sub.name}` : (sub.name ?? sk);
      categories.push({ key: sk.startsWith("ib_") ? sk : `ib_${sk}`, label });
    }
  }
  const listData = await lbRest(env, "GET", "/v1/quote/market/rank/list", { query: `key=${encodeURIComponent(key)}&delay_bmp=false&need_article=false` });
  // 上游 RankListResponse{bmp, lists:[...]}；涨跌幅字段是 chg（小数比率），不是 change_rate。
  const items = (listData?.lists ?? []).map((x) => ({
    change: x.change ?? "", changeRate: rateToPct(x.chg ?? x.change_rate ?? x.changeRate),
    lastDone: x.last_done ?? x.lastDone ?? "", name: x.name ?? x.name_cn ?? "", symbol: x.symbol ?? "",
  }));
  return { categories, items, selectedKey: key };
}

// 异动：按市场分别请求（markets 参数、limit 15），各市场 KV 缓存 60 秒。
// 上游 TopMoversResponse{events:[...]}，单条为 TopMoversEvent{timestamp, alert_reason,
// alert_type, stock:{symbol, code, name, full_name, change, last_done, market, ...}, post}，
// post 为 JSON 字符串。stock.change 是小数比率，需转百分比。
const MOVERS_CACHE_PREFIX = "cache:movers";
const MOVERS_CACHE_TTL = 60; // 与前端每分钟刷新同频：同一分钟内多 isolate / 多次调用均命中缓存
async function fetchMoversForMarket(env, market) {
  const key = `${MOVERS_CACHE_PREFIX}:${market}`;
  const cached = await kvGet(env, key);
  if (Array.isArray(cached)) return cached;
  const d = await lbRest(env, "POST", "/v1/quote/market/stock-events", { body: { markets: [market], sort: 0, limit: 15 } });
  const out = (d?.events ?? []).map((x) => {
    const st = x.stock || {};
    const post = parsePost(x.post);
    return {
      changeRate: rateToPct(st.change ?? ""),
      lastDone: st.last_done ?? st.lastDone ?? "",
      name: st.name ?? st.full_name ?? "",
      newsTitle: post.title, newsUrl: post.url,
      reason: x.alert_reason ?? x.alertReason ?? "",
      symbol: st.symbol ?? "", timestamp: x.timestamp ?? x.update_at ?? "",
    };
  });
  await kvPut(env, key, out, MOVERS_CACHE_TTL);
  return out;
}

async function getmovers(env, body) {
  const want = Array.isArray(body?.markets) && body.markets.length ? body.markets : ["HK", "US", "CN"];
  const markets = [...new Set(want.map((m) => String(m).toUpperCase()))].filter((m) => ["HK", "US", "CN"].includes(m));
  if (!markets.length) throw new LbError("bad_request", "markets 须为 HK/US/CN", 400);
  // 三市场并行拉取（Promise.all 保序：返回顺序仍为 HK、US、CN，与拆分前一致）。
  // 限流核算：各 lbRest 仍经 enqueue（4 lane + 300ms 启动间隔 + 全局槽位信号量
  // 上限 4 + 429 重试一次），3 路并行分发约 600ms 摊开，≤3.3 次/秒，远低于
  // 1 秒 10 次上限；KV 命中时 0 次上游调用。未绕过任何现有节流。
  const lists = await Promise.all(markets.map((m) => fetchMoversForMarket(env, m)));
  return { movers: lists.flat(), markets };
}

// 上游 event_type -> 请求类型别名（实测 2026-12-10：report 型事件的 event_type
// 有 "financial"，其余类型与请求类型一致）。未知值保留原值，前端别名表兜底，永不展示英文原词。
const EVENT_TYPE_ALIAS = { financial: "report" };

// 日历 KV 快照键：cache:calendar:v2:<date>:<dateEnd>:<type>，值为归一化后的
// {groups:[{date, events[]}], total, cachedAt}。旧 key 存的是上游原始首
// 页响应（多日范围不完整），不再读写，靠 TTL 自然过期。
const CAL_CACHE_PREFIX = "cache:calendar:v2";
const CAL_CACHE_TTL = 86400;

// 空快照新鲜窗口（10 分钟）：合法 0 类型（拆股/新股/休市/股东大会）的空快照
// 在窗口内视为命中，避免同一轮 cron / 同一次页面加载反复现拉；超出窗口
// 的空快照视为未命中，迫使现拉自愈。被毒化的空快照 cachedAt 已是数小时前，
// 会立即触发重拉；窗口远小于 24h TTL，重拉成功有数据时写守卫会重写快照，
// 重拉仍为空时按“新旧皆空”写回并刷新 cachedAt、再安静 10 分钟。
const CAL_EMPTY_SNAPSHOT_FRESH_MS = 10 * 60 * 1000;

// 非空快照复核窗口（1 小时，2026-12-14 残缺快照修复）：非空快照超过 1 小时
// 不再无条件命中，读路径现拉复核；现拉失败或被写守卫拦截时回退旧快照，
// 不报错给用户。此前非空快照在 24h TTL 内永不复核，一次残缺写入（上游
// 抖动截断未来日期分红）白天无自愈路径。空快照仍走上面的 10 分钟窗口。
const CAL_NONEMPTY_RECHECK_MS = 60 * 60 * 1000;
// 写守卫防缩水：新结果事件总数 < 旧快照事件总数的 80%，且旧快照年龄
// < 12 小时时判不可信、保留旧快照（guard:"shrink"）；旧快照超 12 小时
// 放行，避免真实数据变化（事件取消等）被永久挡住。
const CAL_SHRINK_RATIO = 0.8;
const CAL_SHRINK_GUARD_MS = 12 * 60 * 60 * 1000;

const mapCalendarEvent = (ev, type) => ({
  content: ev.content ?? "", currency: ev.currency ?? "",
  datetime: ev.datetime !== undefined && ev.datetime !== null ? String(ev.datetime) : "",
  id: ev.id ?? "", kv: (ev.data_kv ?? ev.kv ?? []).map((k) => ({ key: k.key ?? "", value: k.value ?? "" })),
  market: ev.market ?? "", name: ev.counter_name ?? ev.name ?? "", star: ev.star ?? "",
  symbol: ev.symbol ?? "",
  type: EVENT_TYPE_ALIAS[ev.event_type ?? ev.type] ?? ev.event_type ?? ev.type ?? type,
});

// 单类型日历全量拉取：KV 快照优先命中，未命中才走上游（分页 + offset 追取）。
// 301101 约束：一次上游请求只带一个 type，多类型由调用方分别拉取再合并，绝不合并请求。
// 上游调用仍受 src/lb.js 全局串行队列节流（300ms 间隔 + 限流重试），并发只影响排队顺序。
async function fetchCalendarType(env, date, dateEnd, type, { forceRefresh = false } = {}) {
  const cacheKey = `${CAL_CACHE_PREFIX}:${date}:${dateEnd}:${type}`;
  const readCache = async () => {
    const cached = await kvGet(env, cacheKey);
    if (!cached || !Array.isArray(cached.groups)) return null;
    // 读守卫：空快照只在写入后短暂新鲜窗口内算命中；超出窗口视为未命中，
    // 迫使读路径现拉（自愈）。非空快照超过复核窗口（1 小时）同样视为未命中，
    // 现拉复核（残缺快照自愈）；现拉失败/被写守卫拦截时由下方回退原始旧快照。
    const isEmpty = !cached.groups.length ||
      cached.groups.every((g) => !(g.events || []).length);
    const at = Date.parse(cached.cachedAt || "");
    const ageMs = Number.isFinite(at) ? Date.now() - at : Infinity;
    if (isEmpty) {
      if (ageMs > CAL_EMPTY_SNAPSHOT_FRESH_MS) return null;
    } else if (ageMs > CAL_NONEMPTY_RECHECK_MS) {
      return null;
    }
    return cached;
  };
  // 原始旧快照（不经读守卫）：现拉失败或写守卫拦截时的回退目标，
  // 哪怕它已超过复核窗口也比报错/残缺数据好。
  const readRawSnapshot = async () => {
    const snap = await kvGet(env, cacheKey);
    return snap && Array.isArray(snap.groups) ? snap : null;
  };
  if (!forceRefresh) {
    const cached = await readCache();
    if (cached) return { groups: cached.groups, total: cached.total ?? 0, stale: true, written: false, guard: null };
  }
  const fetchPage = (pageDate, pageEnd, offset) =>
    lbRest(env, "GET", "/v1/quote/finance_calendar",
      { query: `date=${pageDate}&date_end=${pageEnd}&types=${type}&count=100${offset ? `&offset=${offset}` : ""}` });
  const groupsMap = new Map(); // date -> events[]
  const upstreamCount = new Map(); // date -> 该组上游 g.count 的最大值
  // 完整性信号（2026-12-14 收紧）：追取批次为空（offset 处本应有数据却
  // 返回 0 条）、分页因页数上限或 next_date 未推进提前终止且未覆盖到
  // dateEnd，都判 incomplete 不写快照——残缺非空结果不能再通过写守卫。
  // next_date 存在即表示上游声称还有下一页：它未推进（<= 当前页起始日）
  // 时我们无法取到声称的后续数据，故判不完整；next_date 越过 dateEnd
  // 则视为已覆盖全程。组取回数明显小于 count 的判定在写守卫处统一做。
  let chaseEmpty = false, paginationIncomplete = false;
  let pageDate = date, pages = 0;
  try {
    while (pages++ < 5) {
      if (pageDate > dateEnd) break; // 分页越过 dateEnd 即停
      const data = await fetchPage(pageDate, dateEnd, 0);
      const groups = data.list ?? data.groups ?? [];
      const chaseJobs = [];
      for (const g of groups) {
        const gDate = g.date ?? "";
        if (!gDate || gDate > dateEnd) continue; // 丢弃超出 dateEnd 的组
        const infos = g.infos ?? g.events ?? [];
        upstreamCount.set(gDate, Math.max(upstreamCount.get(gDate) ?? 0, g.count ?? 0));
        const cur = groupsMap.get(gDate) || [];
        groupsMap.set(gDate, [...cur, ...infos.map((ev) => mapCalendarEvent(ev, type))]);
        // 组内截断：infos 少于 count 说明该日被截断，用 offset 追取剩余事件。
        // offset 是绝对位置（首批取回数起步，每次 +100），可预先算出，故并发追取；
        // 每次追取按 count=100 请求，默认返回满 100，仅最后一批可能不足。
        const want = g.count ?? infos.length;
        for (let off = infos.length; off < want && off < infos.length + 1000; off += 100) {
          chaseJobs.push((async () => {
            const more = await fetchPage(gDate, gDate, off);
            const mg = (more.list ?? more.groups ?? []).find((x) => (x.date ?? "") === gDate);
            return { gDate, expected: Math.min(100, want - off),
              events: (mg?.infos ?? mg?.events ?? []).map((ev) => mapCalendarEvent(ev, type)) };
          })());
        }
      }
      // Promise.all 保持提交顺序（同组 offset 递增），按序拼回各组。
      // 追取批次为空不再静默跳过：该批本应取回 >2 条却为 0 时记 chaseEmpty
      // （本应取回 ≤2 条为空多半是 count 本身 ±1 膨胀，容忍，避免永远不写）。
      for (const { gDate, events, expected } of await Promise.all(chaseJobs)) {
        if (!events.length) { if (expected > 2) chaseEmpty = true; continue; }
        groupsMap.set(gDate, [...(groupsMap.get(gDate) || []), ...events]);
      }
      if (!data.next_date) break;
      if (data.next_date <= pageDate) { paginationIncomplete = true; break; } // 服务端未推进，避免死循环
      pageDate = data.next_date;
      if (pages >= 5 && pageDate <= dateEnd) paginationIncomplete = true; // 页数上限，未覆盖到 dateEnd
    }
  } catch (e) {
    // 上游失败（含追取批次失败、复核现拉失败）时回退原始 KV 快照
    // （stale=true，哪怕已超过复核窗口），无快照才抛错。
    const cached = await readRawSnapshot();
    if (!cached) throw e;
    return { groups: cached.groups, total: cached.total ?? 0, stale: true, written: false, guard: null };
  }
  const groups = [...groupsMap.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([d, events]) => ({ date: d, events }));
  // total = 各分组 count 之和；但上游 macrodata 组的 count 实测为 0（单日 50 条
  // 事件仍 total=0），故每组取 max(上游 count, 实际取回数)——count 可信时与 Σcount 一致。
  const total = groups.reduce((s, g) => s + Math.max(upstreamCount.get(g.date) ?? 0, g.events.length), 0);
  const result = { groups, total };
  // 写守卫（2026-12-11 日历快照投毒修复）：上游一次“成功但为空”（HTTP 200、
  // code:0、list:[]）绝不能覆盖已有的好快照。注意用原始 KV 读值（不用上面
  // 的 readCache——守卫需要看到旧快照的真实内容，哪怕它是已被读守卫判为
  // 过期的空快照）。代码层面合法 0 与投毒空写入的 KV 值完全一样，故按新旧
  // 对照判定：新结果 0 条而旧快照 >0 条时跳过写入、返回旧快照；新旧皆空时
  // 允许写（保留拆股等合法 0 类型的缓存行为）；新结果非空且未触发下方
  // incomplete/shrink 时正常写（恢复路径）。
  const newEvents = groups.reduce((s, g) => s + g.events.length, 0);
  // 拉取不完整（2026-12-14 收紧）：①某组上游 g.count > 0 但取回明显偏少
  // （取回 < count 的 90% 且差值 >2；容忍 count 本身 ±1 膨胀，如 7d total
  // 比实际事件多 1，避免永远不写快照）；②追取批次为空（chaseEmpty）；
  // ③分页提前终止未覆盖 dateEnd（paginationIncomplete）。任一成立即判
  // 该次拉取不可信、不写快照。macrodata 的 count 实测为 0，不触发①。
  const incomplete = chaseEmpty || paginationIncomplete || groups.some((g) => {
    const cnt = upstreamCount.get(g.date) ?? 0;
    return cnt > 0 && g.events.length < cnt * 0.9 && cnt - g.events.length > 2;
  });
  const oldSnap = await kvGet(env, cacheKey);
  const oldEvents = oldSnap && Array.isArray(oldSnap.groups)
    ? oldSnap.groups.reduce((s, g) => s + (g.events || []).length, 0) : 0;
  const oldTotal = oldSnap && Array.isArray(oldSnap.groups)
    ? (oldSnap.total ?? oldEvents) : 0;
  // 防缩水（2026-12-14）：新结果非空但事件总数比旧快照少 20% 以上、且旧
  // 快照年龄 < 12 小时，判上游抖动截断不可信，保留旧快照。cachedAt 读法
  // 与读守卫一致（Date.parse）；解析不了视为年龄未知、按保护旧快照处理。
  // 旧快照超 12 小时放行，真实变化不会被永久挡住。
  const oldAt = Date.parse(oldSnap?.cachedAt || "");
  const oldAgeMs = Number.isFinite(oldAt) ? Date.now() - oldAt : null;
  const shrink = newEvents > 0 && oldEvents > 0 &&
    newEvents < oldEvents * CAL_SHRINK_RATIO &&
    (oldAgeMs === null || oldAgeMs < CAL_SHRINK_GUARD_MS);
  if (incomplete || (newEvents === 0 && oldTotal > 0) || shrink) {
    const guard = incomplete ? "incomplete" : (newEvents === 0 ? "empty" : "shrink");
    if (guard === "shrink") {
      console.log(`calendar guard shrink ${type} ${date}~${dateEnd}: newEvents=${newEvents} oldEvents=${oldEvents} oldAgeMs=${oldAgeMs}, write skipped`);
    }
    if (oldTotal > 0 && oldSnap && Array.isArray(oldSnap.groups)) {
      return { groups: oldSnap.groups, total: oldSnap.total ?? oldTotal, stale: true, written: false, guard, oldTotal, newEvents };
    }
    // 无好快照可保：把本次拉到的数据返回，不缓存，不抛错。
    return { ...result, stale: false, written: false, guard, oldTotal, newEvents };
  }
  await kvPut(env, cacheKey, { ...result, cachedAt: new Date().toISOString() }, CAL_CACHE_TTL);
  return { ...result, stale: false, written: true, guard: null };
}

async function getfinancecalendar(env, body) {
  const { date, dateEnd, types } = body || {};
  if (!date || !dateEnd || !Array.isArray(types) || types.length === 0) {
    throw new LbError("bad_request", "date、dateEnd、types[] 必填", 400);
  }
  // 上游 CalendarEventsResponse{date, next_date, list:[{date, count, infos:[...]}]}，
  // 事件为 CalendarEventInfo{symbol, market, content, counter_name, id, date, datetime,
  // event_type, star, data_kv:[{key, value, value_raw, value_type}], ...}。
  // 注意：dateEnd 不是硬边界，服务端可能返回更晚的日期，须自行按日期过滤。
  // 多类型并发拉取（各类型仍单独请求，301101 安全），结果按日期合并。
  const results = await Promise.all(types.map((t) => fetchCalendarType(env, date, dateEnd, t)));
  const groupsMap = new Map();
  let total = 0, stale = false;
  for (const r of results) {
    total += r.total ?? 0;
    if (r.stale) stale = true;
    for (const g of r.groups || []) {
      groupsMap.set(g.date, [...(groupsMap.get(g.date) || []), ...(g.events || [])]);
    }
  }
  const groups = [...groupsMap.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([d, events]) => ({ date: d, events }));
  return { groups, total, stale };
}

async function getcandlesticks(env, body) {
  const { symbol, period, count = 30 } = body || {};
  if (!symbol || !period) throw new LbError("bad_request", "symbol、period 必填", 400);
  const res = await wsCandlesticks(env, symbol, period, Math.min(count, 5000));
  return { candles: (res.candlesticks || []).map((c) => toCamel(c)) };
}

async function getintraday(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  const res = await wsIntraday(env, symbol);
  return { lines: (res.lines || []).map((l) => toCamel(l)) };
}

// 分时点降采样：等距取点且必保首尾（旧实现 floor(i*step) 丢掉尾点，
// 盘后全天 390 点降到 62 时尾点可差数分钟价格，线色/末值与报价涨跌割裂）。
// 输入为 {p: 价格, t: 秒级时间戳} 数组，价格与时间同步采样不拆对。
function downsamplePairs(pairs, max) {
  if (pairs.length <= max) return pairs;
  const out = [];
  for (let i = 0; i < max; i++) out.push(pairs[Math.round(i * (pairs.length - 1) / (max - 1))]);
  return out;
}

async function getintradaysparklines(env, body) {  const symbols = body?.symbols;
  if (!Array.isArray(symbols) || symbols.length === 0) throw new LbError("bad_request", "symbols 不能为空", 400);
  if (symbols.length > 50) throw new LbError("bad_request", "单次最多 50 个代码", 400);
  // maxPoints 可选（指数卡右侧全天轴趋势图传 240，保分钟级形态；热度行不传
  // 维持默认 62）。钳制 10–400 防滥用放大响应；上游请求数不变（仍每符号一次
  // 分时请求走 wsIntradayBatch 节流），只是少丢点。
  const maxPoints = Math.max(10, Math.min(400, Math.floor(Number(body?.maxPoints)) || 62));
  // 与 getsparklines 同根因：原先每符号各建一次连接，50 符号约 123 秒且后半段
  // 易被限流静默成空线；现报价与分时各只建一次连接批量拉取。
  const { quote: q } = await wsQuoteAndStatic(env, symbols);
  const prev = new Map((q.secu_quote || []).map((x) => [x.symbol, x.prev_close]));
  const batch = await wsIntradayBatch(env, symbols);
  for (const r of batch) {
    if (!r.ok && (r.error?.code === "unauthorized" || r.error?.code === "token_refresh_failed")) throw r.error;
  }
  const linesBySym = new Map(batch.map((r) => [r.symbol, r.ok ? (r.lines || []) : []]));
  const stillEmpty = symbols.filter((s) => !(linesBySym.get(s) || []).length);
  if (stillEmpty.length) { // 并发突发易被上游限流致个别失败：延迟 1.2 秒后只对仍空的符号重拉一次。
    await sleep(1200);
    const retry = await wsIntradayBatch(env, stillEmpty);
    for (const r of retry) {
      if (!r.ok && (r.error?.code === "unauthorized" || r.error?.code === "token_refresh_failed")) throw r.error;
      if (r.ok && (r.lines || []).length) linesBySym.set(r.symbol, r.lines);
    }
  }
  // times 与 points 等长同序（秒级 epoch）：指数卡按真实时刻映射到预留的
  // 全天时间轴（盘中只占已走比例、午休留空断线），热度行忽略 times 不受影响。
  // 实测（2026-12-14）：长桥分时接口盘中返回当日分钟点（港 09:30 起、A股
  // 延迟约 15 分钟），美股隔夜/周末返回上一交易日常规时段全天点
  // （09:30–15:59 美东 390 点，无盘前/盘后/隔夜点），故收盘后/开盘前
  // 默认即最近已完成交易日完整分时，无需带日期参数。
  const sparklines = symbols.map((s) => {
    const pairs = (linesBySym.get(s) || [])
      .map((l) => ({ p: parseFloat(l.price), t: Number(l.timestamp) }))
      .filter((x) => Number.isFinite(x.p) && Number.isFinite(x.t) && x.t > 0)
      .sort((a, b) => a.t - b.t);
    const sampled = downsamplePairs(pairs, maxPoints);
    return {
      points: sampled.map((x) => x.p),
      times: sampled.map((x) => x.t),
      prevClose: prev.get(s) ?? "", symbol: s,
    };
  });
  return { sparklines };
}

// ---------- 自选迷你线快照 ----------
// 根因（2026-12-10 线上实测）：getsparklines 冷启动一整片 50 只约 11.7 秒，
// 其中 WS 建连（OTP + 握手 + 鉴权）约 1.8 秒，其余约 10 秒是 50 次日 K 请求
// 以并发 4 分批跑完（每轮约 0.7 秒 × 13 轮）。自选代码固定、日 K 日内几乎
// 不变，适合与日历快照同款模式：cron 每 10 分钟预取一次写 KV，请求先读快照。
const SPARKS_SNAP_KEY = "cache:sparklines:watchlist";
const SPARKS_SNAP_TTL = 1200; // 20 分钟；过期未刷新则自动回落到现拉路径
// 诊断接口（src/index.js）需要读这两个常量：导出只是改声明，不改值与行为。
export { SPARKS_SNAP_KEY, SPARKS_SNAP_TTL };
// 与前端 requestSymbol 同款：Longbridge 不接受带前导点的港股指数代码，
// 快照键必须用请求时实际用的符号形式，否则命中不上。
function snapSymbol(sym) {
  return /^\.[^.]+\.HK$/i.test(sym) ? sym.slice(1) : sym;
}
// 现拉 30 日收盘价（原 getsparklines 的后端逻辑，未改）：单连接批量日 K，
// 无日 K 的回退当日分时，仍空的延迟 1.2 秒重拉一次日 K。返回 Map(symbol -> points)。
async function fetchLiveSparklines(env, symbols) {
  const batch = await wsCandlesticksBatch(env, symbols, "day", 30);
  for (const r of batch) {
    if (!r.ok && (r.error?.code === "unauthorized" || r.error?.code === "token_refresh_failed")) throw r.error;
  }
  const pointsBySym = new Map(batch.map((r) => [r.symbol,
    (r.candlesticks || []).map((c) => parseFloat(c.close)).filter((n) => Number.isFinite(n))]));
  const needFallback = symbols.filter((s) => !(pointsBySym.get(s) || []).length);
  if (needFallback.length) { // 无日 K：回退当日分时线（与日 K 共用一批连接更好，
    // 但分时回退只涉及少数符号，另开一次批量连接仍远快于逐符号建连）
    const intra = await wsIntradayBatch(env, needFallback);
    for (const r of intra) {
      if (!r.ok && (r.error?.code === "unauthorized" || r.error?.code === "token_refresh_failed")) throw r.error;
      if (r.ok) pointsBySym.set(r.symbol, (r.lines || []).map((l) => parseFloat(l.price)).filter((n) => Number.isFinite(n)));
    }
  }
  const stillEmpty = symbols.filter((s) => !(pointsBySym.get(s) || []).length);
  if (stillEmpty.length) { // 并发突发易被上游限流致个别失败：延迟 1.2 秒后只对
    // 仍空的符号重拉一次日 K（小批量实测均可恢复）。
    await sleep(1200);
    const retry = await wsCandlesticksBatch(env, stillEmpty, "day", 30);
    for (const r of retry) {
      if (!r.ok && (r.error?.code === "unauthorized" || r.error?.code === "token_refresh_failed")) throw r.error;
      if (r.ok) {
        const pts = (r.candlesticks || []).map((c) => parseFloat(c.close)).filter((n) => Number.isFinite(n));
        if (pts.length) pointsBySym.set(r.symbol, pts);
      }
    }
  }
  return pointsBySym;
}

async function getsparklines(env, body) {
  const symbols = body?.symbols;
  if (!Array.isArray(symbols) || symbols.length === 0) throw new LbError("bad_request", "symbols 不能为空", 400);
  if (symbols.length > 50) throw new LbError("bad_request", "单次最多 50 个代码", 400);
  // 先读快照：命中且有点的符号直接返回，不建 WS 连接、不进全局串行队列；
  // 快照缺失/损坏/KV 异常时一律回落现拉，不把缓存问题渲染成数据错误。
  let snap = null;
  try { snap = await kvGet(env, SPARKS_SNAP_KEY); } catch { snap = null; }
  const snapPoints = (snap && snap.points && typeof snap.points === "object") ? snap.points : {};
  const pointsBySym = new Map();
  const missing = [];
  for (const s of symbols) {
    const pts = snapPoints[snapSymbol(s)] ?? snapPoints[s];
    if (Array.isArray(pts) && pts.length) pointsBySym.set(s, pts);
    else missing.push(s);
  }
  if (missing.length) {
    const live = await fetchLiveSparklines(env, missing);
    for (const [s, pts] of live) if (pts.length) pointsBySym.set(s, pts);
  }
  return { sparklines: symbols.map((s) => ({ points: pointsBySym.get(s) || [], symbol: s })) };
}

// refreshSparklinesSnapshot：cron 每 10 分钟预取自选全部代码的 30 日收盘价写 KV。
// 只做日 K 一批（不做分时回退：快照是尽力而为，缺的符号请求时现拉补齐）。
// 根因（2026-12-10 线上实测 + 官方文档核实）：旧实现用单连接分片、并发 8，
// 超出 Longbridge 官方 Quote API 上限「并发请求不超过 5 个」（另有 1 秒 10 次
// 上限；open.longbridge.com/docs）。超出的请求被上游快速拒绝；runBatch 的
// allSettled 把拒绝记为 ok:false，onChunk 又静默跳过且无重试，于是每片随机
// 丢约三分之一（实测 20/50、13/30、25/80、36/79），且 runOnce 的限流重试
// 对 allSettled 吞掉的单条失败根本不会触发。修复：复用现拉已验证的
// wsCandlesticksBatch（默认并发 4，实测 50/50），每 50 只一片各调一次、写完
// 即增量写 KV；跑完再对仍空的符号延迟 1.2 秒重拉一次（与 fetchLiveSparklines
// 同款兜底），只恢复出新点位才补写一次。失败不再静默：每片记一行日志
// （失败数 + 前 3 条原因），便于下次直接定位。
// 2026-12-11 续：并发 4 仍丢约 15%——单条往返约 0.15 秒时并发 4 瞬时约 27 次/秒，
// 仍超 1 秒 10 次上限；wsCandlesticksBatch 现另按 150ms 间隔节流（见 src/lb.js），
// 本函数逻辑未动。
// onChunkDone 为可选插桩回调（诊断接口 POST /api/refresh-sparklines 用它收集
// 每片计数）：每片写完后调用一次 onChunkDone({ size, cached, totalCached, writes })，
// size=本片符号数，cached=本片成功写入点位数，totalCached=截至本片累计点位数，
// writes=截至本片 KV 写入次数。重拉恢复出新点位时另调一次（size=重拉符号数）。
// 不传时不触发，刷新逻辑与返回值与原来完全一致。
export async function refreshSparklinesSnapshot(env, onChunkDone) {
  const d = await lbRest(env, "GET", "/v1/watchlist/groups");
  const groups = pickList(d);
  const raw = groups.flatMap((g) => (g.securities || g.symbols || [])
    .map((s) => (typeof s === "string" ? s : s.symbol)).filter(Boolean));
  const symbols = [...new Set(raw.map(snapSymbol))];
  const points = {};
  let cached = 0, writes = 0;
  const writeSnapshot = async () => {
    // 只有有点才写：全失败时不写空快照，保留上一次的好快照。
    if (!Object.keys(points).length) return;
    try {
      await kvPut(env, SPARKS_SNAP_KEY, { at: new Date().toISOString(), points }, SPARKS_SNAP_TTL);
      writes++;
    } catch (e) { console.log(`refresh-sparklines kvPut failed: ${e.message}`); }
  };
  // 单条结果归集：有点的进快照；失败或空线记入 failed（供日志与重拉判断）。
  const collect = (batch) => {
    let chunkCached = 0;
    const failed = [];
    for (const r of batch) {
      if (!r.ok) { failed.push(`${r.symbol}:${r.error?.code || r.error?.message || "?"}`); continue; }
      const pts = (r.candlesticks || []).map((c) => parseFloat(c.close)).filter((n) => Number.isFinite(n));
      if (pts.length) { points[r.symbol] = pts; cached++; chunkCached++; }
      else failed.push(`${r.symbol}:empty`);
    }
    return { chunkCached, failed };
  };
  // 每 50 只一片，复用现拉已验证的批量路径（默认并发 4）；每片写完即增量写 KV，
  // 连接级失败由 scheduled 的日志记录（中途已写出的部分快照保留）。
  for (let i = 0; i < symbols.length; i += 50) {
    const chunk = symbols.slice(i, i + 50);
    const batch = await wsCandlesticksBatch(env, chunk, "day", 30);
    const { chunkCached, failed } = collect(batch);
    if (failed.length) {
      console.log(`refresh-sparklines chunk ${i / 50 + 1}: ${failed.length}/${chunk.length} 无点位，如 ${failed.slice(0, 3).join("；")}`);
    }
    await writeSnapshot(); // 每片写完即增量写 KV
    if (onChunkDone) await onChunkDone({ size: batch.length, cached: chunkCached, totalCached: cached, writes });
  }
  const stillEmpty = symbols.filter((s) => !points[s]);
  if (stillEmpty.length) { // 并发突发偶发失败的兜底：延迟 1.2 秒后只对仍空的符号重拉一次。
    await sleep(1200);
    const retry = await wsCandlesticksBatch(env, stillEmpty, "day", 30);
    const { chunkCached, failed } = collect(retry);
    if (failed.length) {
      console.log(`refresh-sparklines retry: ${failed.length}/${stillEmpty.length} 仍无点位，如 ${failed.slice(0, 3).join("；")}`);
    }
    if (chunkCached > 0) { // 只恢复出新点位才补写；全军覆没不产生多余写入。
      await writeSnapshot();
      if (onChunkDone) await onChunkDone({ size: retry.length, cached: chunkCached, totalCached: cached, writes });
    }
  }
  return { cached, symbols: symbols.length, writes, at: new Date().toISOString() };
}

async function getnews(env, body) {
  const limit = Math.min(Math.max(body?.limit || 20, 1), 50);
  const fetchOne = async (symbol) => {
    const d = await lbRest(env, "GET", `/v1/content/${encodeURIComponent(symbol)}/news`,
      { query: `limit=${limit}&lang=zh-CN` });
    return pickList(d).map((x) => toCamel(x));
  };
  let items;
  if (body?.symbol) {
    items = await fetchOne(body.symbol);
  } else {
    // 7×24 快讯：恒生 / 标普 / 上证三频道串行聚合去重
    const all = [];
    for (const s of [".HSI.HK", ".SPX.US", "000001.SH"]) {
      try { all.push(...await fetchOne(s)); } catch { /* 单频道失败不影响其他 */ }
    }
    const seen = new Set();
    items = all.filter((x) => {
      const k = x.id || x.url;
      if (!k || seen.has(k)) return false;
      seen.add(k); return true;
    }).sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
  }
  return { items: items.slice(0, limit) };
}

// sparklinesSnapshotStatus：诊断用，快照状态查询（GET /api/sparklines-snapshot-status）。
// 快照缺失/损坏/KV 异常时返回 exists:false，其余字段 null/0，不抛错（查询接口本身
// 不能因为快照不存在而 500）。注意：Cloudflare KV 的 get 拿不到剩余 TTL，
// ttlRemainingSeconds 是用 at + SPARKS_SNAP_TTL - now 推算出来的，不是 KV 返回的。
// 位置说明：放在 getnews 之后——test/sparklines-snapshot.mjs 用源码切片抽
// refreshSparklinesSnapshot（切到 getnews 为止），本函数若夹在中间会带入
// export 关键字导致 new Function 解析失败。
export async function sparklinesSnapshotStatus(env) {
  const empty = { exists: false, at: null, ageSeconds: null, symbols: 0, ttlRemainingSeconds: null, key: SPARKS_SNAP_KEY };
  let snap = null;
  try { snap = await kvGet(env, SPARKS_SNAP_KEY); } catch { snap = null; }
  if (!snap || !snap.points || typeof snap.points !== "object") return empty;
  const atMs = Date.parse(snap.at);
  if (!Number.isFinite(atMs)) return empty; // at 缺失/非法：快照损坏，按不存在处理
  const ageSeconds = Math.max(0, Math.floor((Date.now() - atMs) / 1000));
  return {
    exists: true,
    at: snap.at,
    ageSeconds,
    symbols: Object.keys(snap.points).length,
    // 推算值：KV 已按 SPARKS_SNAP_TTL 过期，快照过期后键即消失，正常情况下不会为负。
    ttlRemainingSeconds: Math.max(0, SPARKS_SNAP_TTL - ageSeconds),
    key: SPARKS_SNAP_KEY,
  };
}

async function gettopics(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  const limit = Math.min(Math.max(body?.limit || 20, 1), 50);
  // 上游 GET /v1/content/{symbol}/topics 不接受分页参数，固定返回默认页 50 条，
  // 后端必须按 limit 截断（同 getnews）。TopicItem 无 author/created_at/views_count，
  // 至少把 publishedAt 映射为 createdAt；缺失字段保持缺失，不编造。
  const d = await lbRest(env, "GET", `/v1/content/${encodeURIComponent(symbol)}/topics`);
  const items = pickList(d).map((x) => {
    const c = toCamel(x);
    return { ...c, createdAt: c.publishedAt ?? "" };
  });
  return { items: items.slice(0, limit) };
}

async function getcapitalflow(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  const { flow, dist } = await wsCapitalFlow(env, symbol);
  const lines = (flow.capital_flow_lines || []).map((l) => ({ inflow: l.inflow ?? "", timestamp: l.timestamp ?? "" }));
  const cin = dist.capital_in || {}, cout = dist.capital_out || {};
  const distribution = {
    inLarge: cin.large ?? "", inMedium: cin.medium ?? "", inSmall: cin.small ?? "",
    outLarge: cout.large ?? "", outMedium: cout.medium ?? "", outSmall: cout.small ?? "",
    timestamp: dist.timestamp ?? "",
  };
  return { available: lines.length > 0, distribution, flow: lines };
}

async function gettrades(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  const res = await wsTrades(env, symbol, 20);
  const trades = (res.trades || []).map((t) => toCamel(t))
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  return { trades };
}

// ---------- 基本面类（REST） ----------
async function getvaluationcomparison(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  const ids = await lbRest(env, "POST", "/v1/quote/symbol-to-counter-ids", { body: { ticker_regions: [symbol] } });
  const counterId = ids?.list?.[symbol] || ids?.[symbol];
  if (!counterId) throw new LbError("unknown_symbol", `无法解析代码：${symbol}`, 400);
  const d = await lbRest(env, "GET", "/v1/quote/compare/valuation",
    { query: `counter_id=${encodeURIComponent(counterId)}&currency=${currencyFor(symbol)}` });
  // 上游 ValuationComparisonResponse 只有 {list}，无 industry/peers。
  // peers 项字段：pe/pb/ps/roe/marketValue/divYld/priceClose 原样透传；
  // divYld/roe 已是百分数值（2026-12-14 实测 NVDA 0.596/117.3644 即
  // 0.60%/117.36%），前端直显不 ×100。isSelf/market 由后端补。
  const market = symbol.includes(".") ? symbol.slice(symbol.lastIndexOf(".") + 1) : "";
  const peers = (d.list ?? d.peers ?? []).map((p) => {
    const c = toCamel(p);
    return { ...c, isSelf: c.symbol === symbol, market: c.market ?? market };
  });
  // industry 来自独立接口 industry-valuation-comparison。
  const ind = await tryOptional(
    lbRest(env, "GET", "/v1/quote/industry-valuation-comparison", { query: `symbol=${encodeURIComponent(symbol)}` }), null);
  const industry = toCamel(ind?.list ?? []);
  return { industry, peers };
}

async function getvaluationdata(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  // indicator 必需：缺失时服务端返回退化结果，metrics 变成 {"": {...}}
  // 空键对象；单 indicator 只回该指标（实测 indicator=pe 只回 pe 一项，
  // 含 low/median/high/desc/list，当前值在 list 末点）。前端要 PE/PB 两张
  // 区间卡，故 pe、pb 各拉一次合并；pb 拉取失败不拖垮 pe（tryOptional），
  // 前端按无数据隐藏 PB 卡。range=1 为近1年（desc 自述「近 1 年」）。
  const parseMetrics = (d) => {
    const map = d?.metrics ?? {};
    return Array.isArray(map) ? toCamel(map)
      : Object.entries(map)
        .filter(([k]) => k !== "")
        .map(([k, v]) => ({ key: k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase()), ...toCamel(v) }));
  };
  const d = await lbRest(env, "GET", "/v1/quote/valuation", { query: `symbol=${encodeURIComponent(symbol)}&indicator=pe&range=1` });
  const dPb = await tryOptional(
    lbRest(env, "GET", "/v1/quote/valuation", { query: `symbol=${encodeURIComponent(symbol)}&indicator=pb&range=1` }), null);
  const seen = new Set();
  const metrics = [...parseMetrics(d), ...parseMetrics(dPb)]
    .filter((m) => m.key && !seen.has(m.key) && seen.add(m.key));
  // history 不在 /valuation 响应里，来自 /valuation/detail：
  // ValuationHistoryResponse{history:{metrics:{pe:{list:[{timestamp, value}]}}}}。
  const det = await tryOptional(
    lbRest(env, "GET", "/v1/quote/valuation/detail", { query: `symbol=${encodeURIComponent(symbol)}` }), null);
  const detC = toCamel(det ?? {});
  const peList = detC.history?.metrics?.pe?.list ?? [];
  const history = (Array.isArray(peList) ? peList : [])
    .map((p) => ({ timestamp: p.timestamp ?? "", value: p.value ?? "" }));
  return { history, metrics };
}

async function getfinancials(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  // kind 必需（IS/BS/CF/ALL），缺失时服务端返回空 list。
  const d = await lbRest(env, "GET", "/v1/quote/financial-reports", { query: `symbol=${encodeURIComponent(symbol)}&kind=ALL` });
  // 上游 FinancialReports{list} 是按 kind 分组的对象（键为 IS/BS/CF），须归一化成数组。
  const list = d.list ?? d.reports ?? {};
  const reports = [];
  if (Array.isArray(list)) {
    for (const r of list) reports.push(toCamel(r));
  } else if (list && typeof list === "object") {
    for (const [kind, v] of Object.entries(list)) {
      if (Array.isArray(v)) for (const r of v) reports.push({ ...toCamel(r), kind });
      else if (v && typeof v === "object") reports.push({ ...toCamel(v), kind });
    }
  }
  return { reports };
}

async function getanalyst(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  // 前端的 getanalyst 是 4 个上游接口的聚合；institution-ratings 未单独暴露，暂不调。
  const latest = toCamel(await lbRest(env, "GET", "/v1/quote/institution-rating-latest", { query: `symbol=${encodeURIComponent(symbol)}` }));
  // rating 取 evaluate（{buy, over, hold, under, sell, noOpinion, total}），
  // target.highest/lowest 取 highest_price/lowest_price。
  const ev = latest.evaluate ?? {};
  const tg = latest.target ?? {};
  const rating = Object.keys(ev).length ? {
    buy: ev.buy ?? "", over: ev.over ?? "", hold: ev.hold ?? "", under: ev.under ?? "",
    sell: ev.sell ?? "", noOpinion: ev.noOpinion ?? "", total: ev.total ?? "",
  } : {};
  const target = Object.keys(tg).length ? {
    highest: tg.highestPrice ?? "", lowest: tg.lowestPrice ?? "", prevClose: tg.prevClose ?? "",
  } : {};
  // consensus ← financial-consensus-detail。
  const cons = await tryOptional(
    lbRest(env, "GET", "/v1/quote/financial-consensus-detail", { query: `symbol=${encodeURIComponent(symbol)}` }), null);
  const consC = toCamel(cons ?? {});
  const consensus = (consC.list ?? []).map((c) => ({
    fiscalYear: c.fiscalYear ?? "", fiscalPeriod: c.fiscalPeriod ?? "",
    periodText: c.periodText ?? "",
    details: (c.details ?? []).map((x) => ({
      actual: x.actual ?? "", comp: x.comp ?? "", compValue: x.compValue ?? "",
      estimate: x.estimate ?? "", key: x.key ?? "", name: x.name ?? "",
    })),
  }));
  // forecastEps ← forecast-eps，重命名 forecast_eps_* / forecast_*_date。
  const fc = await tryOptional(
    lbRest(env, "GET", "/v1/quote/forecast-eps", { query: `symbol=${encodeURIComponent(symbol)}` }), null);
  const fcC = toCamel(fc ?? {});
  const forecastEps = (fcC.items ?? fcC.list ?? []).map((x) => ({
    median: x.forecastEpsMedian ?? "", mean: x.forecastEpsMean ?? "",
    lowest: x.forecastEpsLowest ?? "", highest: x.forecastEpsHighest ?? "",
    institutionTotal: x.institutionTotal ?? "", institutionUp: x.institutionUp ?? "",
    institutionDown: x.institutionDown ?? "",
    startDate: x.forecastStartDate !== undefined && x.forecastStartDate !== null ? String(x.forecastStartDate) : "",
    endDate: x.forecastEndDate !== undefined && x.forecastEndDate !== null ? String(x.forecastEndDate) : "",
  }));
  return {
    consensus, currency: consC.currency ?? "", forecastEps,
    industryName: latest.industryName ?? "", industryRank: latest.industryRank ?? "",
    industryTotal: latest.industryTotal ?? "", rating, target,
  };
}

async function getcompanyprofile(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  const raw = await lbRest(env, "GET", "/v1/quote/comp-overview", { query: `symbol=${encodeURIComponent(symbol)}` });
  // 上游 CompanyOverview 是扁平对象，profile 本身就是简介字符串字段；
  // 前端读 profile.description，须把简介重命名为 description。
  const profile = toCamel(raw ?? {});
  if (profile.description === undefined || profile.description === "") {
    profile.description = typeof profile.profile === "string" ? profile.profile : "";
  }
  delete profile.profile;
  // phone 上游键名可能是大写 Phone，toCamel 不改首字母，需显式处理。
  if ((profile.phone === undefined || profile.phone === "") && raw?.Phone) profile.phone = raw.Phone;
  delete profile.Phone;
  delete profile.acts; delete profile.executives;
  // acts ← company-act（CorpActions{items:[{action, date, date_type, act_type, act_desc}]}）。
  const actsRaw = await tryOptional(
    lbRest(env, "GET", "/v1/quote/company-act", { query: `symbol=${encodeURIComponent(symbol)}` }), null);
  const acts = pickList(actsRaw ?? {}).map((x) => {
    const c = toCamel(x);
    return {
      action: c.action ?? "", date: c.date ?? c.dateStr ?? "", dateType: c.dateType ?? "",
      desc: c.actDesc ?? c.desc ?? "", type: c.actType ?? c.type ?? "",
    };
  });
  // executives ← company-professionals（ExecutiveList{professional_list:[{professionals:[{name, title}]}]}）。
  const execRaw = await tryOptional(
    lbRest(env, "GET", "/v1/quote/company-professionals", { query: `symbol=${encodeURIComponent(symbol)}` }), null);
  const execC = toCamel(execRaw ?? {});
  const executives = [];
  const groups = execC.professionalList ?? [];
  if (Array.isArray(groups)) {
    for (const g of groups) {
      for (const p of g.professionals ?? []) executives.push({ name: p.name ?? "", title: p.title ?? "" });
    }
  }
  if (!executives.length && Array.isArray(execC.professionals)) {
    for (const p of execC.professionals) executives.push({ name: p.name ?? "", title: p.title ?? "" });
  }
  return { acts, executives, profile };
}

async function getshareholders(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  // 上游有两个股东接口，不可混用：
  // /v1/quote/shareholders 返回扁平 shareholder_list（全部股东，含个人/高管，
  // 按 report_date 散列，无 period 分组；institution_type 常为空，无法据此过滤机构）——
  // 按 report_date 分组会得到 10 个 period、多为个人持有人，与开发版不一致。
  // /v1/quote/shareholders/top 返回按期分组的 info（每期最多 20 名主要股东，
  // 字段含 title=Institution/Individual/Insider），开发版即用此接口，
  // 取前 2 期、每期前 20 名。官方文档：open.longbridge.com/docs/api/shareholder_top.md。
  const d = await lbRest(env, "GET", "/v1/quote/shareholders/top", { query: `symbol=${encodeURIComponent(symbol)}` });
  const periods = (d.info ?? d.periods ?? []).slice(0, 2).map((p) => ({
    // 上游期名 "Latest" -> 前端约定的 "最新"（前端据此渲染“最新一期”）。
    period: p.period === "Latest" ? "最新" : (p.period ?? ""),
    holders: (p.share_holders ?? p.holders ?? []).slice(0, 20).map((h) => ({
      name: h.name ?? "",
      title: h.title ?? "",
      sharesHeld: h.shares_held ?? h.sharesHeld ?? "",
      // /top 的百分比字段自带 % 号（如 "9.71%"）；前端按小数比率 *100 显示，
      // 故后端归一化为小数（"0.0971"），保持与其他接口一致的字段契约。
      percentHeld: pctToFraction(h.percent_shares_held ?? h.percentHeld ?? ""),
      sharesChanged: h.shares_changed ?? h.sharesChanged ?? "",
      percentChanged: pctToFraction(h.percent_shares_changed ?? h.percentChanged ?? ""),
      filingDate: h.filing_date ?? h.filingDate ?? "",
    })),
  }));
  return { periods };
}

// "9.71%" -> "0.0971"；已是小数/空值时原样返回。
function pctToFraction(v) {
  if (v === null || v === undefined || v === "") return "";
  const s = String(v).trim();
  if (!s.endsWith("%")) return s;
  const n = parseFloat(s);
  return Number.isFinite(n) ? String(n / 100) : "";
}

// ---------- 自选 ----------
async function getlbwatchlist(env) {
  const d = await lbRest(env, "GET", "/v1/watchlist/groups");
  const groups = pickList(d).map((g) => ({
    id: g.id ?? "", name: g.name ?? "",
    symbols: (g.securities || g.symbols || []).map((s) => (typeof s === "string" ? s : s.symbol)).filter(Boolean),
  }));
  return { groups };
}

async function listwatchlist(env) {
  const items = (await kvGet(env, "watchlist:local")) || [];
  return { items };
}
async function addwatchlist(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  const items = (await kvGet(env, "watchlist:local")) || [];
  if (!items.some((x) => x.symbol === symbol)) {
    items.push({ addedAt: new Date().toISOString(), symbol });
    await kvPut(env, "watchlist:local", items);
  }
  return { items };
}
async function removewatchlist(env, body) {
  const { symbol } = body || {};
  if (!symbol) throw new LbError("bad_request", "symbol 必填", 400);
  const items = ((await kvGet(env, "watchlist:local")) || []).filter((x) => x.symbol !== symbol);
  await kvPut(env, "watchlist:local", items);
  return { items };
}

// ---------- 授权 / 连接 ----------
async function getcredentialstatus(env) { return authStatus(env); }

// ---------- 动作表 ----------
export const ACTIONS = {
  getquotes, getmarketstatus, getmarkettemperature, gethotrank, getmovers, getfinancecalendar,
  getcandlesticks, getintraday, getintradaysparklines, getsparklines,
  getnews, gettopics, getcapitalflow, gettrades,
  getvaluationcomparison, getvaluationdata, getfinancials, getanalyst,
  getcompanyprofile, getshareholders, getlbwatchlist,
  listwatchlist, addwatchlist, removewatchlist,
  getcredentialstatus,
  testconnection: testConnection,
};

// refreshdaily：cron 每天一次，预热财经日历快照 + 市场温度快照。
// 日历按前端实际请求的三个范围（未来 7 天 / 今天 / 未来 30 天）× 8 类型预热，
// 每个类型拉全量（分页 + offset 追取）后写归一化快照；7 天范围优先提交，
// 即使 cron 中途被打断，默认视图的快照也已就绪。
export async function refreshDaily(env) {
  const date = todayStr(0);
  const ranges = [
    { date, dateEnd: todayStr(7) },
    { date, dateEnd: todayStr(0) },
    { date, dateEnd: todayStr(30) },
  ];
  let cached = 0;
  // 24 个日历任务按范围串行、每范围最多 4 并发（原先 24 路 Promise.all 全并发）：
  // 降低 10:00 窗口对全局上游队列的冲击；7 天范围仍优先完成，默认视图快照先就绪。
  // 上游本身已由 src/lb.js 全局队列节流（300ms 间隔 + 槽位上限 4），此处只改变
  // 分发节奏，不改变节流规则；总耗时基本不变（瓶颈本就在上游队列）。
  const runLimited = async (fns, limit) => {
    for (let i = 0; i < fns.length; i += limit) {
      await Promise.all(fns.slice(i, i + limit).map((f) => f()));
    }
  };
  for (const { date: d, dateEnd } of ranges) {
    await runLimited(CAL_TYPES.map((type) => async () => {
      try {
        const r = await fetchCalendarType(env, d, dateEnd, type, { forceRefresh: true });
        // cached 只在真正写入时计数（写守卫跳过的不计）。
        if (r.written) cached++;
        console.log(`refreshdaily calendar ${type} ${d}~${dateEnd}: total=${r.total ?? 0} groups=${(r.groups || []).length} written=${!!r.written}`);
        // 投毒的直接信号：新 total==0 而旧快照 total>0（写守卫已跳过写入）。
        if (r.guard === "empty") {
          console.log(`refreshdaily calendar WARNING ${type} ${d}~${dateEnd}: upstream empty but old snapshot total=${r.oldTotal}, write skipped`);
        } else if (r.guard === "incomplete") {
          console.log(`refreshdaily calendar WARNING ${type} ${d}~${dateEnd}: upstream fetch incomplete (count vs fetched / chase / pagination), write skipped (old total=${r.oldTotal})`);
        } else if (r.guard === "shrink") {
          console.log(`refreshdaily calendar WARNING ${type} ${d}~${dateEnd}: upstream shrunk newEvents=${r.newEvents} vs old snapshot total=${r.oldTotal}, write skipped`);
        }
      } catch (e) { console.log(`refreshdaily calendar ${type} ${d}~${dateEnd} failed: ${e.message}`); }
    }), 4);
  }
  for (const market of ["CN", "HK"]) {
    try {
      const d = await lbRest(env, "GET", "/v1/quote/market_temperature", { query: `market=${market}` });
      await kvPut(env, `cache:market-temp:${market}`, { ...d, cachedAt: new Date().toISOString() }, 86400);
      cached++;
    } catch (e) { console.log(`refreshdaily market-temp ${market} failed: ${e.message}`); }
  }
  return { cached, date };
}
