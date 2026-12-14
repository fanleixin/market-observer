/* 市场观察 — 纯静态 SPA 前端
 * 只调后端 /api/*（POST /api/<动作名>，入参/返回与 SPEC-VERIFIED.md 一致）。
 * 不含任何密钥 / token / client_id；令牌只存服务端。
 */
'use strict';

/* ================= 工具 ================= */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* 错误归一化：错误形态不止一种——{error:{code,message}}、{code,message}、
 * Error 实例、字符串。统一抽成可读文案，形如「错误码：xxx，原因：yyy」；
 * 任何情况下都不输出 "[object Object]"。全站错误提示都经由此函数。 */
function formatError(err, fallback) {
  const fb = (typeof fallback === 'string' && fallback.trim()) || '未知错误';
  const codeOf = (v) => (v != null && v !== '' && typeof v !== 'object') ? String(v) : null;
  const split = (v) => { // -> {code, msg} | null
    if (v == null) return null;
    if (typeof v === 'string') { const s = v.trim(); return (s && s !== '[object Object]') ? { code: null, msg: s } : null; }
    if (v instanceof Error) return split(v.message);
    if (typeof v === 'object') {
      if (v.error != null) { const inner = split(v.error); if (inner) return { code: inner.code || codeOf(v.code), msg: inner.msg }; }
      if (v.message != null) { const m = split(v.message); if (m) return { code: codeOf(v.code), msg: m.msg }; }
      if (typeof v.msg === 'string') { const m = split(v.msg); if (m) return { code: codeOf(v.code), msg: m.msg }; }
      if (v.code != null) { const c = codeOf(v.code); if (c) return { code: c, msg: null }; }
    }
    return null;
  };
  const r = split(err);
  if (!r) return fb;
  if (r.msg) return r.code ? '错误码：' + r.code + '，原因：' + r.msg : r.msg;
  return '错误码：' + r.code;
}
const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const THEME_KEY = 'stockboard-theme-pref';
const CLOCK_KEY = 'stockboard-clock-zone';

function fmtNum(v, digits) {
  const n = num(v); if (n == null) return null;
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits == null ? 2 : digits, maximumFractionDigits: digits == null ? 2 : digits });
}
function fmtInt(v) { const n = num(v); return n == null ? null : Math.round(n).toLocaleString('zh-CN'); }
function fmtMoney(v) { // 成交额：万/亿
  const n = num(v); if (n == null) return null;
  if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(2) + '亿';
  if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(2) + '万';
  return fmtNum(n, 0);
}
function chgClass(v) { const n = num(v); if (n == null || n === 0) return ''; return n > 0 ? 'up' : 'down'; }
function chgArrow(v) { const n = num(v); if (n == null || n === 0) return ''; return n > 0 ? '▲' : '▼'; }
function marketOf(sym) {
  if (!sym) return '';
  const s = String(sym).toUpperCase();
  if (s.endsWith('.HK')) return 'HK';
  if (s.endsWith('.US')) return 'US';
  if (s.endsWith('.SH')) return 'SH';
  if (s.endsWith('.SZ')) return 'SZ';
  if (s.endsWith('.SG')) return 'SG';
  return '';
}
function marketLabel(sym) {
  const m = marketOf(sym);
  return { HK: '港股', US: '美股', SH: '沪股', SZ: '深股', SG: '新加坡' }[m] || m;
}
function marketClass(sym) { const m = marketOf(sym); return m ? 'mkt-' + m : ''; }
function tsToDate(ts) { // 秒级时间戳 -> Date
  const n = num(ts); if (n == null) return null;
  return new Date(n < 1e12 ? n * 1000 : n);
}
function hhmm(ts) {
  const d = typeof ts === 'number' || /^\d+$/.test(String(ts)) ? tsToDate(ts) : new Date(ts);
  if (!d || isNaN(d)) return '';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function dateStr(d, withWeek) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), dd = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + dd + (withWeek ? ' ' + WEEK_CN[d.getDay()] : '');
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function ymd(d) { return dateStr(d, false); }
/* 北京时间日期（Asia/Shanghai）：财经日历“今天/未来 N 天”一律按此锚定，
 * 不随浏览器本地时区、也不随顶栏时钟的北京时间/美东显示切换而变，
 * 与后端 src/actions.js todayStr（同为 Asia/Shanghai）及 cron 预热的
 * 快照键日期对齐。daysOffset 在北京日期上做纯日历加减（UTC 归一，
 * 跨月/跨年正确）。 */
function beijingYmd(d, daysOffset) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(d || new Date());
  const g = {}; parts.forEach(p => g[p.type] = p.value);
  const utc = new Date(Date.UTC(+g.year, +g.month - 1, +g.day + (daysOffset || 0)));
  return utc.toISOString().slice(0, 10);
}

/* ================= API ================= */
const cache = new Map(); // key -> {at, data}
function cacheKey(action, body) { return action + ':' + JSON.stringify(body || {}); }
/* 超时分档：报价类 20 秒，K 线类（getcandlesticks / getintraday*）30 秒。
 * opts.timeout 可覆盖；opts.signal（外部 AbortSignal，如手动刷新取消）与
 * 超时共用一个内部 AbortController：超时与外部取消都会让 fetch 拒绝，
 * fetchTimed 按 timedOut 区分两者，调用方凭文案区分“超时”与“已取消”。 */
function apiTimeoutFor(action) {
  return /candlestick|intraday/i.test(action || '') ? 30000 : 20000;
}
async function fetchTimed(url, init, timeout, signal, what) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);
  let onExtAbort = null;
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); throw new Error('请求已取消：' + what); }
    onExtAbort = () => ctrl.abort();
    signal.addEventListener('abort', onExtAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    if (timedOut) throw new Error('请求超时（' + Math.round(timeout / 1000) + '秒）：' + what);
    if (ctrl.signal.aborted) throw new Error('请求已取消：' + what);
    throw e;
  } finally {
    clearTimeout(timer);
    if (onExtAbort && signal) signal.removeEventListener('abort', onExtAbort);
  }
}
/* 非 JSON 错误响应：把 HTTP 状态码 + 响应体摘要（前 200 字符）带进错误，
 * 下次 503 才能直接定性是上游还是运行时 1102。 */
function httpErrorFrom(res, text, json) {
  if (json) return new Error(formatError(json, '请求失败 HTTP ' + res.status));
  const snippet = (text || '').trim().slice(0, 200);
  return new Error('请求失败 HTTP ' + res.status + (snippet ? '：' + snippet : ''));
}
async function readBodyText(res) {
  try { return await res.text(); } catch (e) { return ''; }
}
async function api(action, body, opts) {
  opts = opts || {};
  const key = cacheKey(action, body);
  if (!opts.nocache && cache.has(key)) {
    const c = cache.get(key);
    if (Date.now() - c.at < (opts.ttl || 30000)) return c.data;
  }
  const timeout = opts.timeout != null ? opts.timeout : apiTimeoutFor(action);
  let res;
  try {
    res = await fetchTimed('/api/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }, timeout, opts.signal, action);
  } catch (e) {
    if (/请求超时|请求已取消/.test(e.message || '')) throw e;
    throw new Error('网络请求失败：' + formatError(e, '网络异常'));
  }
  const text = await readBodyText(res);
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* 非 JSON */ }
  if (!res.ok) throw httpErrorFrom(res, text, json);
  let data = json;
  if (json && json.code === 0 && json.data !== undefined) data = json.data;
  else if (json && json.code !== undefined && json.code !== 0) throw new Error(formatError(json, '错误码 ' + json.code));
  if (!opts.nocache) cache.set(key, { at: Date.now(), data });
  return data;
}
async function apiGet(path, opts) { // 授权状态等 GET 接口
  opts = opts || {};
  const timeout = opts.timeout != null ? opts.timeout : 20000;
  let res;
  try {
    res = await fetchTimed(path, {}, timeout, opts.signal, path);
  } catch (e) {
    if (/请求超时|请求已取消/.test(e.message || '')) throw e;
    throw new Error('网络请求失败：' + formatError(e, '网络异常'));
  }
  const text = await readBodyText(res);
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* 非 JSON */ }
  if (!res.ok) throw httpErrorFrom(res, text, json);
  return (json && json.code === 0 && json.data !== undefined) ? json.data : json;
}
/* 财经日历逐类型会话缓存：key=`${date}|${dateEnd}|${type}` -> 归一化事件数组。
 * 分类取消/恢复只做本地过滤重绘，不重新请求已加载类型（2026-12-14 修复：
 * 此前恢复分红会重拉后端、撞上残缺快照丢数）。声明放在 bustCache 旁，
 * 使全局刷新（bustCache + route 重渲染）能一并清掉它强制重拉。 */
const calTypeCache = new Map();
function bustCache() { cache.clear(); calTypeCache.clear(); }

let authStatus = null; // {configured, clientIdTail, expiresAt, ...}
let authStatusStale = false; // 状态接口失败时保留上次成功值，并标记为可能过期
async function loadAuthStatus() {
  try { authStatus = await apiGet('/api/auth/status'); authStatusStale = false; }
  catch (e) {
    try { authStatus = await api('getcredentialstatus', {}); authStatusStale = false; }
    catch (e2) { authStatusStale = authStatus !== null; /* 保留旧值，不置 null */ }
  }
  updateAuthDot();
  return authStatus;
}
function isAuthorized() { return !!(authStatus && (authStatus.configured || authStatus.hasClient)); }
function updateAuthDot() {
  const dot = $('#authDot');
  if (dot) dot.hidden = isAuthorized();
  const gear = $('#settingsBtn');
  if (gear) gear.classList.toggle('active', location.hash.startsWith('#/settings'));
}
function authHintHTML() {
  return '<div class="auth-hint">尚未授权长桥账号，无法加载行情数据。<br><a href="#/settings">前往设置页完成授权 →</a></div>';
}
/* 错误分类：先判授权状态，再按错误类型给文案——只有真正未授权才显示 authHint；
 * 限流显示限流文案；授权状态未知（从未成功获取）时不谎称未授权，显示真实错误。 */
function isRateLimitError(e) {
  const m = formatError(e, '').toLowerCase();
  return /429|429002|429003|301606|rate limit|限流/.test(m);
}
/* 手动刷新取消在途请求时 api() 抛出的错误：调用方应静默收尾（新一轮接管），
 * 不渲染错误横幅、不安排重试——与“请求超时”严格区分。 */
function isCancelledError(e) {
  return /请求已取消/.test(formatError(e, ''));
}
function errorHTMLFor(e) {
  if (isRateLimitError(e)) return '<div class="err">请求限流，稍后自动重试。</div>';
  if (authStatus === null) return '<div class="err">授权状态未知：' + esc(formatError(e)) + '</div>';
  if (!isAuthorized()) return authHintHTML();
  return '<div class="err">加载失败：' + esc(formatError(e)) + '</div>';
}
function openUrl(u) { if (u) window.open(u, '_blank', 'noopener'); }

/* ================= 主题 ================= */
function applyTheme() {
  const pref = localStorage.getItem(THEME_KEY) || 'light';
  let theme = pref;
  if (pref === 'system') theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', theme);
  return pref;
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if ((localStorage.getItem(THEME_KEY) || 'light') === 'system') applyTheme();
});

/* ================= 时钟 ================= */
let clockTimer = null;
function clockZone() { return localStorage.getItem(CLOCK_KEY) || 'beijing'; }
function tickClock() {
  const el = $('#clock'); if (!el) return;
  const zone = clockZone();
  const tz = zone === 'us' ? 'America/New_York' : 'Asia/Shanghai';
  const label = zone === 'us' ? '美东时间' : '北京时间';
  const now = new Date();
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).formatToParts(now);
  const g = {}; parts.forEach(p => g[p.type] = p.value);
  const wd = WEEK_CN[now.getDay()];
  // weekday 以目标时区为准：用 formatToParts 的 weekday（周四）映射
  const wdMap = { '周日': '周日', '周一': '周一', '周二': '周二', '周三': '周三', '周四': '周四', '周五': '周五', '周六': '周六' };
  const wdText = wdMap[g.weekday] || wd;
  const full = g.year + '-' + g.month + '-' + g.day + ' ' + wdText + ' ' + g.hour + ':' + g.minute + ':' + g.second + ' ' + label;
  const compact = g.hour + ':' + g.minute + ' / ' + label;
  el.innerHTML = '<span class="clock-full">' + esc(full) + '</span><span class="clock-compact">' + esc(compact) + '</span>';
  el.title = '点击切换时区（当前：' + label + '）';
}

/* ================= 迷你走势线（SVG） ================= */
function sparkSVG(points, prevClose, w, h, opts) {
  opts = opts || {};
  w = w || 120; h = h || 34;
  const pts = (points || []).map(num).filter(v => v != null);
  if (pts.length < 2) return '<svg width="' + w + '" height="' + h + '"></svg>';
  const min = Math.min.apply(null, pts), max = Math.max.apply(null, pts);
  const span = (max - min) || 1;
  const pad = 2;
  const x = i => pad + i * (w - pad * 2) / (pts.length - 1);
  const y = v => pad + (1 - (v - min) / span) * (h - pad * 2);
  const d = pts.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join(' ');
  const last = pts[pts.length - 1], first = pts[0];
  const color = opts.color || (last >= first ? '#07916f' : '#e02b3c');
  let base = '';
  const pc = num(prevClose);
  if (pc != null && pc >= min - span * 0.05 && pc <= max + span * 0.05) {
    const by = y(Math.max(min, Math.min(max, pc)));
    base = '<line x1="0" y1="' + by.toFixed(1) + '" x2="' + w + '" y2="' + by.toFixed(1) + '" stroke="#9ca3af" stroke-width="1" stroke-dasharray="3 3"/>';
  }
  return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' + base +
    '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.5"/></svg>';
}
function spark30SVG(points, w, h) { // 30 日迷你线：灰色虚线基线位于序列起始价
  w = w || 120; h = h || 34;
  const pts = (points || []).map(num).filter(v => v != null);
  if (pts.length < 2) return '<svg width="' + w + '" height="' + h + '"></svg>';
  const min = Math.min.apply(null, pts), max = Math.max.apply(null, pts);
  const span = (max - min) || 1, pad = 2;
  const x = i => pad + i * (w - pad * 2) / (pts.length - 1);
  const y = v => pad + (1 - (v - min) / span) * (h - pad * 2);
  const d = pts.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join(' ');
  const color = pts[pts.length - 1] >= pts[0] ? '#07916f' : '#e02b3c';
  const by = y(pts[0]);
  return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
    '<line x1="0" y1="' + by.toFixed(1) + '" x2="' + w + '" y2="' + by.toFixed(1) + '" stroke="#9ca3af" stroke-width="1" stroke-dasharray="3 3"/>' +
    '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.5"/></svg>';
}

/* 个股页页眉迷你线（2026-12-14）：改当日分时（getintradaysparklines 批量
 * 通道，与指数卡/跑马灯同口径），线色按当日涨跌绿涨红跌、不按首尾价——
 * 修旧 30 日线“涨但首尾回落画红、与涨跌幅割裂”。纵轴含昨收，虚线为昨收
 * 基线；chg 缺失时退到末点对昨收、再退首尾；平盘灰。无点返回空串隐藏。 */
function stockHeadSparkSVG(sp, chg, prevClose) {
  const pts = ((sp && sp.points) || []).map(num).filter(v => v != null);
  if (pts.length < 2) return '';
  const pc = num(prevClose) != null ? num(prevClose) : num(sp && sp.prevClose);
  const vals = pts.slice(); if (pc != null) vals.push(pc);
  let lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  let padV = (hi - lo) * 0.08;
  if (!(padV > 0)) padV = Math.max(Math.abs(hi || 1) * 0.002, 0.01);
  lo -= padV; hi += padV;
  const W = 140, H = 40, padX = 2, padY = 3;
  const X = i => padX + i * (W - padX * 2) / (pts.length - 1);
  const Y = v => padY + (1 - (v - lo) / (hi - lo)) * (H - padY * 2);
  const dir = num(chg) != null ? num(chg)
    : (pc != null ? pts[pts.length - 1] - pc : pts[pts.length - 1] - pts[0]);
  const color = dir > 0 ? '#07916f' : (dir < 0 ? '#e02b3c' : '#9ca3af');
  const d = pts.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join(' ');
  let body = '';
  if (pc != null) {
    const by = Y(pc).toFixed(1);
    body += '<line x1="0" y1="' + by + '" x2="' + W + '" y2="' + by + '" stroke="#9ca3af" stroke-width="1" stroke-dasharray="3 3"/>';
  }
  body += '<path d="' + d + ' L' + X(pts.length - 1).toFixed(1) + ' ' + (H - padY) + ' L' + X(0).toFixed(1) + ' ' + (H - padY) + ' Z" fill="' + color + '" fill-opacity="0.12" stroke="none"/>' +
    '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.5"/>' +
    '<circle cx="' + X(pts.length - 1).toFixed(1) + '" cy="' + Y(pts[pts.length - 1]).toFixed(1) + '" r="2" fill="' + color + '"/>';
  return '<svg class="stock-head-spark" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' + body + '</svg>';
}

/* ================= 指数卡右侧全天分时趋势图 =================
 * 用户原话（2026-12-14）：“迷你趋势图放到右侧，显示当天实时的趋势，预留
 * 全天时间轴，收盘后或开盘前则显示当天或前一天趋势”。
 * 数据：getintradaysparklines 的 points+times（分钟级真实时刻）+ 昨收。
 * 实测长桥分时接口：盘中返回当日分钟点；收盘后/开盘前/周末返回最近已
 * 完成交易日全天点（美股指数 2026-12-14 14:20 CST 复测 .SPX/.DJI/.IXIC：
 * 分时与 1 分钟 K 均只有上周五 09:30–15:59 美东常规段 390 点，无盘前/
 * 盘后/隔夜点）。故美股指数轴现为常规段 390；轴构造与个股页共用
 * marketSegments 的数据驱动口径——日后上游若返回盘前/盘后/隔夜指数
 * 点，自动纳入预留并绘制，不静默丢弃。基准周期见 intradayRefDate：
 * 盘中线只占已走比例向右生长，收盘后占满全轴。
 * 横轴为交易时段拼接的压缩轴（2026-12-14 追加：“当日分时只
 * 显示和预留出交易时间段，非交易时间段不显示，全局都如此”）：港
 * 09:30–12:00 + 13:00–16:00 共 330 交易分钟、A 09:30–11:30 +
 * 13:00–15:00 共 240、美 09:30–16:00 美东共 390；午休不占宽，
 * 拼接处上午末点直连下午首点（不留空、不画假数据），预留的未来
 * 轴长只算剩余交易分钟（如港 14:15 线占 (150+75)/330≈68%）。
 * 面积填充、昨收虚线基线（贯穿全压缩轴）、末点随压缩轴走。线色按
 * 当日涨跌方向（与卡片涨跌幅同口径绿涨红跌），不再按首尾价判断。
 * 无真实点位返回空串，调用方隐藏趋势区（守“接口没有的数据不体现
 * 在页面上”）。 */
function indexTrendSegments(sym, points, refDate, now) {
  // 与个股页共用逐段数据驱动轴段（marketSegments，函数声明提升）：
  // 有点或尚未结束的段纳入、已过去零点段不占宽（港上午预留下午段、
  // 显示上一交易日只纳入有点段）；美股指数盘前/盘后/隔夜有点才纳入。
  // 无 points 时为默认轴。now 可注入供测试。
  return marketSegments(sym, points, refDate, now).map(sg => ({ s: sg.s, e: sg.e }));
}
function indexTrendSVG(sp, sym, chg, prevClose, now) {
  const points = (sp && sp.points) || [], times = (sp && sp.times) || [];
  if (points.length < 1 || times.length !== points.length) return '';
  const W = 220, H = 92, padX = 2, padY = 4;
  const raw = points.map((p, i) => ({ v: num(p), t: tsToDate(times[i]) })).filter(x => x.v != null && x.t);
  if (!raw.length) return '';
  raw.sort((a, b) => a.t - b.t);
  // 基准周期与个股页同口径（intradayRefDate）：隔夜点归属随周期拼接，
  // 前一晚 20:00–次日 04:00 的点相对基准日为负分钟/凌晨分钟，不再按
  // 自然日过滤丢弃；上一周期点相对分钟落在轴段外自然不画。
  const refDate = intradayRefDate(raw, sym);
  const refYmd = marketParts(refDate, sym).ymd;
  const segs = indexTrendSegments(sym, raw, refDate, now);
  const axisE = segs[segs.length - 1].e;
  const axisTotal = segs.reduce((a, sg) => a + (sg.e - sg.s), 0); // 全轴=交易分钟总数（港 330/A 240/美指数 390），午休不计
  const mapped = [];
  raw.forEach(x => {
    const rel = relMinutes(x.t, sym, refDate);
    // 收盘竞价等末段后 10 分钟内的真实点钳到轴右端；午休等非交易段不画
    const segIdx = segs.findIndex(sg => rel >= sg.s && rel <= sg.e + (sg === segs[segs.length - 1] ? 10 : 0));
    if (segIdx < 0) return;
    const mins = Math.min(rel, axisE);
    // 压缩偏移：此前各交易段总长 + 本段内已走分钟；午休分钟不计入，
    // 故 12:00 与 13:00（港）落在同一 x，拼接连续。
    let off = mins - segs[segIdx].s;
    for (let i = 0; i < segIdx; i++) off += segs[i].e - segs[i].s;
    mapped.push({ v: x.v, mins, off, x: padX + off / axisTotal * (W - padX * 2) });
  });
  if (!mapped.length) return '';
  const pc = num(prevClose) != null ? num(prevClose) : num(sp.prevClose);
  // 纵轴按分时点+昨收缩放（同个股页分时图已修复口径，不对称撑开压扁）
  const vals = mapped.map(p => p.v); if (pc != null) vals.push(pc);
  let lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  let pad = (hi - lo) * 0.08;
  if (!(pad > 0)) pad = Math.max(Math.abs(hi || 1) * 0.002, 0.01);
  lo -= pad; hi += pad;
  const Y = v => padY + (1 - (v - lo) / (hi - lo)) * (H - padY * 2);
  const dir = num(chg) != null ? num(chg)
    : (pc != null ? mapped[mapped.length - 1].v - pc : mapped[mapped.length - 1].v - mapped[0].v);
  const color = dir > 0 ? '#07916f' : (dir < 0 ? '#e02b3c' : '#9ca3af');
  // 按压缩偏移断段：交易分钟间隔 >30 另起子路径（真实停牌/数据断档
  // 仍断开不误连）；午休拼接处压缩偏移差≈0–1 分钟，上午末点直连
  // 下午首点不断线；分钟级点位（含降采样后约 1.6 分钟步长）不断碎。
  const runs = [];
  mapped.forEach(p => {
    const cur = runs[runs.length - 1];
    if (!cur || p.off - cur[cur.length - 1].off > 30) runs.push([p]);
    else cur.push(p);
  });
  let body = '';
  if (pc != null) {
    const by = Y(pc).toFixed(1);
    body += '<line x1="0" y1="' + by + '" x2="' + W + '" y2="' + by + '" stroke="#9ca3af" stroke-width="1" stroke-dasharray="3 3"/>';
  }
  runs.forEach(run => {
    if (run.length < 2) return;
    const d = run.map((p, i) => (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + Y(p.v).toFixed(1)).join(' ');
    body += '<path d="' + d + ' L' + run[run.length - 1].x.toFixed(1) + ' ' + (H - padY) + ' L' + run[0].x.toFixed(1) + ' ' + (H - padY) + ' Z" fill="' + color + '" fill-opacity="0.12" stroke="none"/>' +
      '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.5" vector-effect="non-scaling-stroke"/>';
  });
  const last = mapped[mapped.length - 1];
  body += '<circle cx="' + last.x.toFixed(1) + '" cy="' + Y(last.v).toFixed(1) + '" r="2.2" fill="' + color + '"/>';
  return '<svg class="ic-trend-svg" data-trend-day="' + refYmd + '" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' + body + '</svg>';
}

/* ================= 指数目录 ================= */
const MARQUEE = [
  { symbol: '.SPX.US', name: '标普500' }, { symbol: '.DJI.US', name: '道琼斯' },
  { symbol: '.IXIC.US', name: '纳斯达克' }, { symbol: '.HSI.HK', name: '恒生指数' },
  { symbol: '.HSCEI.HK', name: '国企指数' }, { symbol: '.HSTECH.HK', name: '恒生科技指数' },
  { symbol: '000001.SH', name: '上证指数' }, { symbol: '000300.SH', name: '沪深300' },
  { symbol: '399001.SZ', name: '深证成指' }, { symbol: '399006.SZ', name: '创业板指' }
];
const MARKET_INDEX_CARDS = {
  HK: [{ symbol: '.HSI.HK', name: '恒生指数' }, { symbol: '.HSCEI.HK', name: '国企指数' }, { symbol: '.HSTECH.HK', name: '恒生科技指数' }],
  US: [{ symbol: '.SPX.US', name: '标普500' }, { symbol: '.DJI.US', name: '道琼斯' }, { symbol: '.IXIC.US', name: '纳斯达克' }],
  A: [{ symbol: '000001.SH', name: '上证指数' }, { symbol: '000300.SH', name: '沪深300' }, { symbol: '399001.SZ', name: '深证成指' }]
};
/* 地图浮动卡：仅 5 张。2026-12-11 去引线：卡片首选位改为紧贴各自城市点——
 * ax/ay 为方向系数（单位：半张卡 + 12px 间隙），首选中心 = 城市点 +
 * (ax*(卡宽/2+12), ay*(卡高/2+12))：道琼斯左上、纳斯达克左下（同属纽约，
 * 上下错开）、上证右上、创业板右、恒生左下；再经 mapCardPositions 钳制
 *（10px 安全边距）与去重叠求解（8px 步长、离首选位最近优先）。
 * lon/lat 只用于城市圆点。 */
const MAP_CARDS = [
  { symbol: '.DJI.US', name: '道琼斯', lon: -74, lat: 40.7, ax: -1, ay: -1 },
  { symbol: '.IXIC.US', name: '纳斯达克', lon: -74, lat: 40.7, ax: -1, ay: 1 },
  { symbol: '000001.SH', name: '上证指数', lon: 121.5, lat: 31.2, ax: 1, ay: -1 },
  { symbol: '399006.SZ', name: '创业板指', lon: 114, lat: 22.5, ax: 1, ay: 0 },
  { symbol: '.HSI.HK', name: '恒生指数', lon: 114.2, lat: 22.3, ax: -1, ay: 1 }
];
const INDEX_NAMES = {}; // symbol -> 中文名
MARQUEE.concat(MARKET_INDEX_CARDS.HK, MARKET_INDEX_CARDS.US, MARKET_INDEX_CARDS.A, MAP_CARDS)
  .forEach(x => INDEX_NAMES[x.symbol] = x.name);

/* Longbridge 不接受带前导点的港股指数代码（.HSI.HK 请求不到报价/迷你线，
 * 不带点则正常；美股指数 .SPX.US 带点可用、去点反而 invalid）。请求时去点，
 * 回填时按原始符号还原，缓存键与渲染键保持带点不变，显示代码与路由
 * #/stock/.HSI.HK 不用改。2026-12-14 线上实测：个股页直调的 getintraday /
 * getcandlesticks / getcapitalflow / gettrades 对 .HSI/.HSCEI/.HSTECH.HK 均报
 * ws_status_7 invalid symbol，去点后正常（资金流 available:false、逐笔 []
 * 按无数据隐藏）；getnews/gettopics 带点报 400 symbol not found、
 * getvaluationcomparison 报 unknown_symbol，去点后正常。故个股页全部数据
 * 请求一律经 requestSymbol 转换（自选增删仍用原始符号，不在此列）。 */
function requestSymbol(sym) {
  return /^\.[^.]+\.HK$/i.test(sym) ? sym.slice(1) : sym;
}
let quotesCache = new Map(); // symbol -> quote（键为原始符号，含前导点）
let quotesCacheAt = new Map(); // symbol -> timestamp
// 上游明确无报价的符号（请求成功但未返回，如 BTCUSD.HAS / ETHUSD.HAS）：
// 自选页按“接口没有的数据不体现在页面上”整行隐藏；一旦某次返回了报价即移出。
let quotesNoData = new Set();
async function fetchQuotes(symbols, opts) {
  const now = Date.now();
  const missing = symbols.filter(s => !quotesCache.has(s) || (now - (quotesCacheAt.get(s) || 0)) > 20000);
  if (missing.length) {
    const data = await api('getquotes', { symbols: missing.map(requestSymbol) }, { ttl: 15000, signal: opts && opts.signal });
    (data.quotes || []).forEach(q => {
      const orig = missing.find(s => requestSymbol(s) === q.symbol) || q.symbol;
      quotesCache.set(orig, q); quotesCacheAt.set(orig, now);
      quotesNoData.delete(orig);
    });
    // 可观测日志：请求了但没回来的符号不再静默丢失
    missing.forEach(s => { if (!quotesCache.has(s)) { console.warn('fetchQuotes: 未返回报价', s); quotesNoData.add(s); } });
  }
  const out = {};
  symbols.forEach(s => { if (quotesCache.has(s)) out[s] = quotesCache.get(s); });
  return out;
}
// 30 日迷你线缓存：日 K 日内几乎不变，20 秒刷新不应全量重拉；
// 分时线（intraday=true，热榜用）变化快，不进此缓存。
let sparksCache = new Map(); // symbol -> {spark, at}
const SPARKS_TTL = 300000; // 5 分钟
async function fetchSparklines(symbols, intraday, onChunk, opts) {
  if (!symbols.length) return {};
  const action = intraday ? 'getintradaysparklines' : 'getsparklines';
  const now = Date.now();
  let cached = {};
  let missing = symbols;
  if (!intraday) {
    missing = symbols.filter(s => {
      const c = sparksCache.get(s);
      if (c && now - c.at < SPARKS_TTL) { cached[s] = c.spark; return false; }
      return true;
    });
    // 缓存命中也必须回调 onChunk（2026-12-14 真机复核根因）：首页预热已把
    // 迷你线填进 sparksCache 后进自选页，旧逻辑全缓存直接 return、部分缓存
    // 只回调新拉的片，loadWatchlist 又不使用返回值，watchState.sparks 永远
    // 为空、迷你图列全空白（快照/接口本身 78/80 正常）。命中即视为一片到齐。
    if (onChunk && Object.keys(cached).length) onChunk({ ...cached });
    if (!missing.length) return cached;
  }
  // 后端单次最多 50 个代码：80 只自选一次发过去会直接 400，迷你线全空；
  // 按 50 分片并行发，后端现为单连接批量拉取，不再每符号建连。
  // 每片到齐即回填并回调 onChunk，不等全部到齐：慢的一片只拖自己的 50 只。
  // 某片失败不再静默吞掉：经 opts.onChunkError(chunkSymbols, err) 上报，
  // 调用方在对应行显示“迷你线加载失败”，其余片不受影响。
  const chunks = [];
  for (let i = 0; i < missing.length; i += 50) chunks.push(missing.slice(i, i + 50));
  const out = { ...cached };
  await Promise.all(chunks.map(async cs => {
    let data = null;
    // opts.ttl / opts.maxPoints：指数卡全天轴趋势图传 ttl 25 秒（随市场区
    // 30 秒刷新同步更新）+ maxPoints 240（保分钟级形态）；其余调用方维持
    // 默认 55 秒缓存与后端默认 62 点，热度行口径不变。
    const body = { symbols: cs.map(requestSymbol) };
    if (intraday && opts && opts.maxPoints) body.maxPoints = opts.maxPoints;
    try { data = await api(action, body, { ttl: (opts && opts.ttl) || 55000, signal: opts && opts.signal }); }
    catch (e) { if (opts && opts.onChunkError) opts.onChunkError(cs, e); return; }
    if (!data) return;
    const got = {};
    (data.sparklines || []).forEach(s => {
      const orig = cs.find(x => requestSymbol(x) === s.symbol) || s.symbol;
      got[orig] = s;
      if (!intraday) sparksCache.set(orig, { spark: s, at: Date.now() });
    });
    Object.assign(out, got);
    if (onChunk) onChunk(got);
  }));
  return out;
}

/* 自选迷你线后台预热：首页加载后 2 秒开始拉自选代码 + 迷你线，只填前端
 * 5 分钟内存缓存（sparksCache），不渲染、不阻塞首屏。用户随后打开自选页时
 * fetchSparklines 直接命中内存缓存；已在自选页时由 loadWatchlist 负责，不重复拉。
 * 后端快照就绪后这一步只是 KV 读，成本很低；快照尚未就绪时则在后台走慢路径，
 * 同样不阻塞用户。失败静默忽略。 */
let watchWarmupDone = false;
function warmWatchlistSparks() {
  if (watchWarmupDone) return;
  watchWarmupDone = true;
  if ((location.hash || '').indexOf('#/watchlist') === 0) return;
  setTimeout(async () => {
    try {
      const data = await api('getlbwatchlist', {}, { ttl: 55000 });
      const syms = Array.from(new Set((data.groups || []).flatMap(g => g.symbols || [])))
        .filter(s => !quotesNoData.has(s));
      if (syms.length) await fetchSparklines(syms, false).catch(() => ({}));
    } catch (e) { /* 预热失败不影响页面，按冷启动路径正常拉取 */ }
  }, 2000);
}

/* 地图 SWR 缓存：内存 quotesCache 只保留 20 秒，返回首页时常已过期；另把地图
 * 5 只指数的最新报价持久化到 localStorage，返回/刷新页面时先用旧报价立即渲染，
 * 后台再拉新报价替换。旧报价的时间戳原样保留，fetchQuotes 仍会视其为过期去拉新。 */
const MAP_QUOTES_KEY = 'mo-map-quotes';
function cachedQuoteMap(symbols) {
  const out = {};
  symbols.forEach(s => { if (quotesCache.has(s)) out[s] = quotesCache.get(s); });
  return out;
}
function hydrateMapQuotes() {
  try {
    const saved = JSON.parse(localStorage.getItem(MAP_QUOTES_KEY) || 'null');
    if (!saved || !saved.quotes) return;
    MAP_CARDS.forEach(c => {
      const q = saved.quotes[c.symbol];
      if (q) { quotesCache.set(c.symbol, q); quotesCacheAt.set(c.symbol, saved.at || 0); }
    });
  } catch (e) { /* 损坏的缓存忽略，按无缓存处理 */ }
}
function saveMapQuotes(quoteMap) {
  try {
    const quotes = {};
    Object.keys(quoteMap).forEach(s => { quotes[s] = quoteMap[s]; });
    localStorage.setItem(MAP_QUOTES_KEY, JSON.stringify({ at: Date.now(), quotes }));
  } catch (e) { /* 存储不可用时忽略，不影响渲染 */ }
}

/* 热度排行 SWR 缓存：localStorage 持久化上次成功响应，初进先渲染旧榜单，
 * 后台再拉新数据替换（与地图卡片同款）。只存榜单/分类/异动，不存迷你线（现拉）。 */
const HOT_CACHE_KEY = 'mo-hot-rank';
function loadHotCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(HOT_CACHE_KEY) || 'null');
    if (!saved || !Array.isArray(saved.items) || !saved.items.length) return null;
    return saved;
  } catch (e) { return null; }
}
function saveHotCache(data) {
  try {
    localStorage.setItem(HOT_CACHE_KEY, JSON.stringify({
      at: Date.now(), categories: data.categories || [], items: data.items || [],
      movers: data.movers || lastMovers, selectedKey: data.selectedKey || '',
      // 缓存守卫用：秒出时须校验缓存的就是当前选中的热门 tab 且市场一致，
      // 只靠 selectedKey + items 推断市场不够稳，存一份显式市场与源分类
      market: hotDataMarket(data) || homeMarket, sourceKey: data.sourceKey || ''
    }));
  } catch (e) { /* 存储不可用时忽略，不影响渲染 */ }
}

/* ================= 跑马灯 =================
 * 2026-12-14 改版（需求截图）：每项两行文字 + 右侧迷你趋势线——
 * 上行市场标签（HK 紫/US 蓝/SH、SZ 红，沿用全站后缀色）+ 指数名，
 * 下行价格 + 涨跌幅（绿涨红跌），右侧当日分时迷你线（面积填充 +
 * 昨收虚线基线，悬停浅底）。指数集合与顺序不变。
 * 数据口径（追加确认）：当日最新或前一交易日最新，与指数卡
 * 一致——盘中实时报价 + 当日分时；开盘前/收盘后/周末假期为前一
 * 交易日收盘价 + 该日全天分时。实测（2026-12-14 11:01 CST）报价
 * timestamp 语义：港股当日 11:00、A股当日 10:45（上游延迟约 15
 * 分钟）、美股上周五 17:03–17:15 美东（收盘后定版，lastDone 即
 * 周五收盘价，与分时末点 15:59 一致）；分时 times 同步（港当日
 * 09:30–10:59、A当日 09:30–10:44、美上周五全天）。即上游默认
 * 返回最近交易日，无需带日期参数。
 * 陈旧防护（不拿更旧数据顶替）：以同市场同伴指数的最新数据日为
 * 基准日（美/港/A 三组，SH+SZ 同组）——盘中基准日为当日、盘外为
 * 前一交易日（假期全组同为假期前交易日，照常显示）；某指数报价
 * 日期落后于同组基准日（当日与前一交易日都无数据）或时间戳缺失
 * 不可验证时，隐藏其价格/涨跌，迷你线同理只画基准日当天的点；
 * 基准日本身距市场今日超过 12 个自然日（覆盖春节/国庆长假的最
 * 长间隔）视为上游整体陈旧，整组隐藏价格与线。名称不是数据，
 * 保留以维持轨道版式稳定。
 * 负载：分时走 getintradaysparklines 批量通道（10 指数一次请求，
 * 默认 62 点、api 缓存 55 秒），首页 30 秒/全局 60 秒刷新下上游
 * 至多每分钟一批（2026-12-14 线上实测一批约 6.6 秒、10/10 有
 * 点位）；报价先行绘制、迷你线到后原位填入固定宽槽位，不阻塞
 * 首绘、不改变轨道宽度（滚动动画不跳），刷新间保留上一批线。 */
const MQ_MAX_AGE_DAYS = 12; // 基准日距市场今日的自然日上限（长假余量）
function mqGroup(sym) {
  const m = marketOf(sym);
  return (m === 'SH' || m === 'SZ') ? 'CN' : m;
}
function mqDayOf(sym, tsSec) { // 秒级时间戳 -> 市场时区日期 ymd（无效返回 null）
  const d = tsToDate(tsSec);
  return d ? marketParts(d, sym).ymd : null;
}
function mqDayDiff(aYmd, bYmd) { // a - b（自然日）
  const toDays = (y) => Date.UTC(+y.slice(0, 4), +y.slice(5, 7) - 1, +y.slice(8, 10)) / 86400000;
  return toDays(aYmd) - toDays(bYmd);
}
function mqFreshDay(sym, day, now) { // 日期在 [今日-12, 今日+1] 内才可作基准日
  if (!day) return null;
  const today = marketParts(now || new Date(), sym).ymd;
  const diff = mqDayDiff(day, today);
  return (diff >= -MQ_MAX_AGE_DAYS && diff <= 1) ? day : null;
}
function mqGroupDays(dayBySym, now) { // symbol->ymd 映射 -> 组基准日（组内最新且新鲜）
  const out = {};
  MARQUEE.forEach(m => {
    const day = mqFreshDay(m.symbol, dayBySym[m.symbol], now);
    if (!day) return;
    const g = mqGroup(m.symbol);
    if (!out[g] || day > out[g]) out[g] = day;
  });
  return out;
}
function mqSparkDay(sp, sym) { // 分时最新点所在市场日期
  const times = (sp && sp.times) || [];
  if (!times.length) return null;
  return mqDayOf(sym, Math.max.apply(null, times.map(Number).filter(Number.isFinite)));
}
/* 迷你分时线：铺满槽位宽度（按点序等距，不预留全天轴，上午不留
 * 大片空白；午休在点序上自然压缩）。只画基准日当天的点，线色按
 * 当日涨跌绿涨红跌（不按首尾价，修旧截图港股涨绿线红的割裂）；
 * 纵轴含昨收使虚线基线可见。无基准日数据返回空串（隐藏不画假线）。 */
function marqueeSparkSVG(sp, sym, chg, prevClose, expectedDay) {
  const points = (sp && sp.points) || [], times = (sp && sp.times) || [];
  if (points.length < 2 || times.length !== points.length) return '';
  const day = mqSparkDay(sp, sym);
  if (!day || (expectedDay && day !== expectedDay)) return '';
  const pts = points.map((p, i) => ({ v: num(p), d: mqDayOf(sym, times[i]) }))
    .filter(x => x.v != null && x.d === day).map(x => x.v);
  if (pts.length < 2) return '';
  const pc = num(prevClose) != null ? num(prevClose) : num(sp.prevClose);
  const vals = pts.slice(); if (pc != null) vals.push(pc);
  let lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  let padV = (hi - lo) * 0.08;
  if (!(padV > 0)) padV = Math.max(Math.abs(hi || 1) * 0.002, 0.01);
  lo -= padV; hi += padV;
  const W = 72, H = 36, padX = 2, padY = 3;
  const X = i => padX + i * (W - padX * 2) / (pts.length - 1);
  const Y = v => padY + (1 - (v - lo) / (hi - lo)) * (H - padY * 2);
  const dir = num(chg) != null ? num(chg)
    : (pc != null ? pts[pts.length - 1] - pc : pts[pts.length - 1] - pts[0]);
  const color = dir > 0 ? '#07916f' : (dir < 0 ? '#e02b3c' : '#9ca3af');
  const d = pts.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join(' ');
  let body = '';
  if (pc != null) {
    const by = Y(pc).toFixed(1);
    body += '<line x1="0" y1="' + by + '" x2="' + W + '" y2="' + by + '" stroke="#9ca3af" stroke-width="1" stroke-dasharray="3 3"/>';
  }
  body += '<path d="' + d + ' L' + X(pts.length - 1).toFixed(1) + ' ' + (H - padY) + ' L' + X(0).toFixed(1) + ' ' + (H - padY) + ' Z" fill="' + color + '" fill-opacity="0.12" stroke="none"/>' +
    '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.5"/>' +
    '<circle cx="' + X(pts.length - 1).toFixed(1) + '" cy="' + Y(pts[pts.length - 1]).toFixed(1) + '" r="2" fill="' + color + '"/>';
  return '<svg class="mq-spark-svg" data-spark-day="' + day + '" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' + body + '</svg>';
}
let marqueeGen = 0;
let marqueeSparks = {}; // 上一批分时（刷新间保留，基准日校验在绘制时做）
async function renderMarquee() {
  const track = $('#marqueeTrack'); if (!track) return;
  const gen = ++marqueeGen;
  try {
    const syms = MARQUEE.map(m => m.symbol);
    const quotes = await fetchQuotes(syms).catch(() => ({}));
    if (gen !== marqueeGen) return; // 已有更新一轮接管轨道
    const now = new Date();
    const quoteDays = {}, sparkDays = {};
    MARQUEE.forEach(m => {
      const q = quotes[m.symbol];
      quoteDays[m.symbol] = q ? mqDayOf(m.symbol, q.timestamp) : null;
      sparkDays[m.symbol] = mqSparkDay(marqueeSparks[m.symbol], m.symbol);
    });
    const qGroup = mqGroupDays(quoteDays, now);
    const sGroup = mqGroupDays(sparkDays, now);
    // 每项基准日：优先报价组基准日；报价全缺时退到分时组基准日
    const expectedDay = (m) => qGroup[mqGroup(m.symbol)] || sGroup[mqGroup(m.symbol)] || null;
    const items = MARQUEE.map(m => {
      const q = quotes[m.symbol];
      const day = expectedDay(m);
      // 报价日期须与组基准日一致（当日或前一交易日）才显示价格/涨跌
      const fresh = !!(q && day && quoteDays[m.symbol] === day);
      const price = fresh ? fmtNum(q.lastDone) : null;
      const chg = fresh ? num(q.changeRate) : null;
      const spark = marqueeSparkSVG(marqueeSparks[m.symbol], m.symbol, chg,
        q ? q.prevClose : null, day);
      return '<div class="mq-item" data-symbol="' + esc(m.symbol) + '"' +
        (fresh ? ' data-day="' + day + '"' : '') + ' role="link" tabindex="0">' +
        '<span class="mq-text">' +
        '<span class="mq-top"><span class="mq-mkt ' + marketClass(m.symbol) + '">' + esc(marketOf(m.symbol)) + '</span>' +
        '<span class="mq-name">' + esc(m.name) + '</span></span>' +
        '<span class="mq-bottom num ' + chgClass(chg) + '">' +
        (price ? '<span class="mq-price">' + price + '</span>' : '') +
        (chg != null ? '<span class="mq-chg">' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%</span>' : '') +
        '</span></span>' +
        '<span class="mq-spark" data-symbol="' + esc(m.symbol) + '">' + spark + '</span></div>';
    }).join('');
    track.innerHTML = items + items; // 复制一份实现无缝循环
    $$('.mq-item', track).forEach(el => {
      el.addEventListener('click', () => location.hash = '#/stock/' + encodeURIComponent(el.dataset.symbol));
      el.addEventListener('keydown', e => { if (e.key === 'Enter') location.hash = '#/stock/' + encodeURIComponent(el.dataset.symbol); });
    });
    // 分时后到原位填入（不等待、不重绑点击、不改轨道宽度）；
    // 只接受基准日当天的线，陈旧批次不覆盖、不顶替。
    fetchSparklines(syms, true).then(sparks => {
      if (gen !== marqueeGen || !sparks) return;
      const freshDays = {};
      MARQUEE.forEach(m => { freshDays[m.symbol] = mqSparkDay(sparks[m.symbol], m.symbol); });
      const fsGroup = mqGroupDays(freshDays, new Date());
      MARQUEE.forEach(m => {
        const day = qGroup[mqGroup(m.symbol)] || fsGroup[mqGroup(m.symbol)] || null;
        if (day && freshDays[m.symbol] === day) marqueeSparks[m.symbol] = sparks[m.symbol];
      });
      $$('.mq-spark', track).forEach(el => {
        const m = MARQUEE.find(x => x.symbol === el.dataset.symbol);
        if (!m) return;
        const q = quotes[m.symbol];
        const day = qGroup[mqGroup(m.symbol)] || fsGroup[mqGroup(m.symbol)] || null;
        const fresh = !!(q && day && quoteDays[m.symbol] === day);
        el.innerHTML = marqueeSparkSVG(marqueeSparks[m.symbol], m.symbol,
          fresh ? num(q.changeRate) : null, q ? q.prevClose : null, day);
      });
    }).catch(() => { /* 分时失败保留上一批线（仍过基准日校验） */ });
  } catch (e) { /* 未授权时跑马灯留空，不渲染占位 */ } finally { syncHeaderH(); }
}

/* ================= 搜索 ================= */
let searchTimer = null, searchCache = { news: [], calendar: [] };
function closeSearch() { const r = $('#searchResults'); if (r) r.hidden = true; }
async function doSearch(q) {
  const box = $('#searchResults'); if (!box) return;
  q = q.trim();
  if (!q) { box.hidden = true; return; }
  const groups = [];
  // 个股/指数：本地目录 + 热榜缓存 + 裸代码探查
  const stockHits = [];
  const qLower = q.toLowerCase();
  Object.keys(INDEX_NAMES).forEach(sym => {
    if (INDEX_NAMES[sym].includes(q) || sym.toLowerCase().includes(qLower)) {
      stockHits.push({ symbol: sym, name: INDEX_NAMES[sym] });
    }
  });
  (window.__hotNames || []).forEach(h => {
    if ((h.name && h.name.includes(q)) || (h.symbol && h.symbol.toLowerCase().includes(qLower))) {
      if (!stockHits.some(x => x.symbol === h.symbol)) stockHits.push(h);
    }
  });
  if (/^[A-Za-z0-9.]+$/.test(q) && !stockHits.some(x => x.symbol.toUpperCase() === q.toUpperCase())) {
    try {
      const data = await api('getquotes', { symbols: [q.toUpperCase()] }, { ttl: 0, nocache: true });
      const hit = (data.quotes || [])[0];
      if (hit) stockHits.unshift({ symbol: hit.symbol, name: hit.nameCn || hit.nameEn || hit.symbol });
    } catch (e) { /* 探查失败即无结果 */ }
  }
  if (stockHits.length) {
    groups.push('<div class="search-group"><h4>个股 / 指数</h4>' + stockHits.slice(0, 8).map(h =>
      '<div class="search-item" data-sym="' + esc(h.symbol) + '"><span class="s-title">' + esc(h.name) + ' <span class="muted">' + esc(h.symbol) + '</span></span><span class="' + marketClass(h.symbol) + '">' + esc(marketLabel(h.symbol)) + '</span></div>'
    ).join('') + '</div>');
  }
  // 资讯：本地快讯缓存标题匹配
  const newsHits = searchCache.news.filter(n => n.title && n.title.includes(q)).slice(0, 5);
  if (newsHits.length) {
    groups.push('<div class="search-group"><h4>资讯</h4>' + newsHits.map(n =>
      '<div class="search-item" data-url="' + esc(n.url || '') + '"><span class="s-title">' + esc(n.title) + '</span></div>'
    ).join('') + '</div>');
  }
  // 财经日历：本地日历缓存标题匹配
  const calHits = searchCache.calendar.filter(ev => (ev.name && ev.name.includes(q)) || (ev.content && ev.content.includes(q))).slice(0, 5);
  if (calHits.length) {
    groups.push('<div class="search-group"><h4>财经日历</h4>' + calHits.map(ev =>
      '<div class="search-item" data-cal="1"><span class="s-title">' + esc(ev.name || ev.content || '') + '</span><span class="muted">' + esc(ev.date || '') + '</span></div>'
    ).join('') + '</div>');
  }
  if (!groups.length) {
    box.innerHTML = '<div class="search-group"><div class="search-item"><span class="muted">无匹配结果</span></div></div>';
  } else box.innerHTML = groups.join('');
  box.hidden = false;
  $$('.search-item[data-sym]', box).forEach(el => el.addEventListener('click', () => {
    closeSearch(); $('#searchInput').value = '';
    location.hash = '#/stock/' + encodeURIComponent(el.dataset.sym);
  }));
  $$('.search-item[data-url]', box).forEach(el => el.addEventListener('click', () => { closeSearch(); openUrl(el.dataset.url); }));
  $$('.search-item[data-cal]', box).forEach(el => el.addEventListener('click', () => { closeSearch(); location.hash = '#/calendar'; }));
}

/* ================= 快讯聚合 ================= */
let flashNews = []; // {title, url, publishedAt, source, likesCount, commentsCount}
let flashNewsLoaded = false, flashNewsError = null; // 资讯页按“是否已授权 + 最后一次错误”决定提示
async function loadFlashNews(limit) {
  const channels = ['HSI.HK', '.SPX.US', '000001.SH']; // .HSI.HK 会报 400 symbol not found，港股频道用不带点代码
  const seen = new Map();
  for (const sym of channels) {
    try {
      const data = await api('getnews', { symbol: sym, limit: 20 }, { ttl: 55000 });
      (data.items || []).forEach(it => {
        const key = it.id || it.url || it.title;
        if (key && !seen.has(key)) seen.set(key, it);
      });
    } catch (e) { flashNewsError = e; /* 单频道失败不阻塞其他频道 */ }
    await sleep(300);
  }
  flashNews = Array.from(seen.values())
    .sort((a, b) => (num(b.publishedAt) || 0) - (num(a.publishedAt) || 0))
    .slice(0, limit || 60);
  flashNewsLoaded = true;
  if (flashNews.length) flashNewsError = null;
  searchCache.news = flashNews;
  renderFlashBanner();
  return flashNews;
}
function renderFlashBanner() {
  const bar = $('#flashBanner'), track = $('#flashBannerTrack');
  if (!bar || !track) return;
  // 2026-12-11：滚动文字装进独立的 overflow:hidden 视口（一次性包一层），
  // 动画轨道再也画不到左侧“7×24 快讯”标签上方；各页面共用同一条横幅。
  if (!track.parentElement.classList.contains('flash-banner-viewport')) {
    const vp = document.createElement('div');
    vp.className = 'flash-banner-viewport';
    bar.insertBefore(vp, track);
    vp.appendChild(track);
  }
  if (!flashNews.length) { bar.hidden = true; return; }
  bar.hidden = false;
  const items = flashNews.slice(0, 12).map(n =>
    '<span data-url="' + esc(n.url || '') + '">' + esc(n.title) + ' · ' + esc(hhmm(n.publishedAt)) + '</span>').join('');
  track.innerHTML = items + items;
  $$('span[data-url]', track).forEach(el => el.addEventListener('click', () => openUrl(el.dataset.url)));
}

/* ================= 路由 ================= */
let pageTimer = null, pageTimer2 = null;
function clearPageTimers() { if (pageTimer) clearInterval(pageTimer); if (pageTimer2) clearInterval(pageTimer2); pageTimer = pageTimer2 = null; }
function setNav(route) {
  $$('.main-nav a').forEach(a => a.classList.toggle('active', a.dataset.nav === route));
  updateAuthDot();
}
async function route() {
  clearPageTimers();
  const hash = location.hash || '#/';
  const parts = hash.replace(/^#\//, '').split('/');
  const app = $('#app');
  app.classList.remove('view-enter'); void app.offsetWidth; app.classList.add('view-enter');
  window.scrollTo(0, 0);
  if (parts[0] === '' || parts[0] === 'home') { setNav('home'); await renderHome(app); }
  else if (parts[0] === 'calendar') { setNav('calendar'); await renderCalendar(app); }
  else if (parts[0] === 'news') { setNav('news'); await renderNews(app); }
  else if (parts[0] === 'watchlist') { setNav('watchlist'); await renderWatchlist(app); }
  else if (parts[0] === 'stock' && parts[1]) { setNav(''); await renderStock(app, decodeURIComponent(parts[1])); }
  else if (parts[0] === 'settings') { setNav(''); await renderSettings(app); }
  else { setNav('home'); await renderHome(app); }
}

/* ================= 全球市场页 ================= */
let homeMarket = localStorage.getItem('mo-market') || 'HK';
/* 市场切换一致性（2026-12-14）：marketGen 为切换轮次，每次点切换条 +1。
 * 根因（截图：已选美股/标题“美股行情”下仍是恒生/国企/恒生科技卡）：旧
 * loadMarketSection 先同步改标题、await 报价后才换指数卡，等待期间旧市场卡
 * 原样留在新标题下；且无轮次守卫，快速连切时先发后到的旧响应会回写覆盖。
 * 行业主题/异动同理：切换时不清，旧篮子/旧异动要等新榜单绘出才被替换，
 * 加载失败时更会一直顶替。修复三件套：①切换瞬间同步清空全部受过滤模块
 * （标题+指数/主题/热度/异动骨架，见 clearMarketModules），旧市场一帧不留；
 * ②每个异步加载捕获 {gen, market}，回写前 marketStillCurrent 校验，乱序
 * 旧响应直接丢弃；③各模块容器 dataset.market 标记数据所属市场，缓存秒出
 * 与定时刷新只认同市场标记，失败显示错误/空状态、绝不旧数据顶替。 */
let marketGen = 0;
function marketStillCurrent(gen, market) { return gen === marketGen && market === homeMarket; }
/* 过渡动画钩子：容器淡入+轻微上移 200ms（.market-enter，见 styles.css；
 * prefers-reduced-motion 时全站规则将其压到 ~0）。数据到手即绘，动画不阻塞。 */
function marketEnter(el) {
  if (!el) return;
  el.classList.remove('market-enter'); void el.offsetWidth; el.classList.add('market-enter');
}
/* 标记容器数据所属市场并收尾加载态；市场变了、或刚从骨架换成真数据时播过渡，
 * 同市场定时刷新（标记未变且非骨架）不重播，避免每 30/60 秒闪一次。 */
function markMarket(el, market) {
  if (!el) return;
  const changed = el.dataset.market !== market;
  const wasBusy = el.getAttribute('aria-busy') === 'true';
  el.dataset.market = market;
  el.removeAttribute('aria-busy');
  if (changed || wasBusy) marketEnter(el);
}
function paintIdxSkeleton(market) {
  const grid = $('#idxCards'); if (!grid) return;
  grid.dataset.market = market;
  grid.setAttribute('aria-busy', 'true');
  // 骨架卡带新市场指数名/代码（与标题同市场），左右布局与真卡一致
  // （左侧文字骨架 + 右侧趋势区骨架，绝不显示旧市场趋势线），同高防跳动
  grid.innerHTML = MARKET_INDEX_CARDS[market].map(d =>
    '<div class="idx-card idx-skel" aria-hidden="true">' +
    '<div class="ic-main"><div class="ic-name">' + esc(d.name) + ' <span class="' + marketClass(d.symbol) + ' small">' + esc(d.symbol) + '</span></div>' +
    '<i class="skel-line w60"></i><i class="skel-line w40"></i><i class="skel-line"></i></div>' +
    '<div class="ic-trend ic-trend-skel"></div></div>').join('');
}
function paintThemeSkeleton() {
  const card = $('#themeCard'), grid = $('#themeGrid');
  if (!card || !grid || card.hidden) return; // 本就无数据隐藏时不凭空撑出骨架
  grid.dataset.market = homeMarket;
  grid.setAttribute('aria-busy', 'true');
  grid.classList.remove('grid-2'); grid.classList.add('grid-3');
  grid.innerHTML = Array.from({ length: 3 }, () =>
    '<div class="card theme-card theme-skel" aria-hidden="true"><i class="skel-line w40"></i><i class="skel-line w60"></i><i class="skel-line"></i></div>').join('');
}
function paintMoverSkeleton() {
  const card = $('#moverCard'), listEl = $('#moverList'), sumEl = $('#moverSummary');
  if (!card || !listEl || card.hidden) return;
  listEl.dataset.market = homeMarket;
  listEl.setAttribute('aria-busy', 'true');
  listEl.innerHTML = Array.from({ length: 4 }, () =>
    '<div class="hot-skel mover-skel" aria-hidden="true"><i class="a"></i><i class="b"></i><i class="c"></i></div>').join('');
  if (sumEl) sumEl.textContent = '';
}
/* 主题/异动还停在骨架（新市场数据未到）时收成空状态：整卡隐藏，不留骨架冒充、
 * 更不回填旧市场数据（守“接口没有的数据不体现在页面上”）。已有同市场真数据
 * 时不动（切分类失败不连带清掉同市场主题/异动）。 */
function hideSkeletonThemeMover() {
  const tc = $('#themeCard'), tg = $('#themeGrid');
  if (tc && tg && tg.querySelector('.theme-skel')) {
    tc.hidden = true; tg.innerHTML = ''; tg.dataset.market = homeMarket; tg.removeAttribute('aria-busy');
  }
  const mc = $('#moverCard'), ml = $('#moverList'), ms = $('#moverSummary');
  if (mc && ml && ml.querySelector('.mover-skel')) {
    mc.hidden = true; ml.innerHTML = ''; if (ms) ms.textContent = '';
    ml.dataset.market = homeMarket; ml.removeAttribute('aria-busy');
  }
}
/* 切换瞬间（同一帧、任何 await 之前）同步换掉全部受过滤模块：标题改新市场，
 * 指数/主题/热度/异动换骨架，热度页签按新市场重绘（分类未到只留热门股票，
 * 绝不把旧市场分类药丸留在新选中态下）。旧市场数据一帧都不出现。 */
function clearMarketModules() {
  const label = { HK: '港股', US: '美股', A: 'A股' }[homeMarket];
  const title = $('#marketTitle');
  if (title) { title.textContent = label + '行情'; title.dataset.market = homeMarket; marketEnter(title); }
  paintIdxSkeleton(homeMarket);
  paintThemeSkeleton();
  paintMoverSkeleton();
  const tabsEl = $('#hotTabs');
  if (tabsEl) {
    const mk = homeMarket === 'A' ? 'cn' : homeMarket.toLowerCase();
    const marketCats = hotCategories.filter(c => c.key.endsWith('-' + mk));
    paintHotTabs(tabsEl, hotCategories, marketCats);
  }
  paintHotSkeletonForce();
}

/* 点阵世界地图：94×42 手工位图（Natural Earth 110m 海岸线光栅化，
 * 纬度 84°～-58°，共 1199 个陆地点；94×42=3948 格，陆地约占 30%，
 * 陆地点数上限约 1200）。行 j 纬度 lat = 84 - (j+0.5)*142/42，
 * 列 i 经度 lon = -180 + (i+0.5)*360/94。白天点色 #b9bfc8。 */
const MAP_DOTS = [
  '0000000000000000000000001111111000011111000000000000000000000000000000000000000000000000000000',
  '0000000000000000000100110110011111111111110000000011100000000000000000001100000000000000000000',
  '0000000000000000111000010100000011111111110000000000000000000011000000111111100000011000000000',
  '0000000000000011111101011110000001111111100000000000000000000000010111111111111110011100000000',
  '0000111111111111111000110101100000111111000000000001111110000001010111111111111111111111111111',
  '0101111111111111111111110001100001111000011000000011101101111111111111111111111111111111111111',
  '0000111111111111111111100001000000110000000000001111011111111111111111111111111111111111111110',
  '0000011000011111111111100001101000000000000000001010011111111111111111111111111111110000000000',
  '0000100000000111111111111001111000000000000000100100011111111111111111111111111111100000100000',
  '0000000000000011111111111111111100000000000010101111111111111111111111111111111111110000000000',
  '0000000000000011111111111111110010000000000000111111111111111111111111111111111111110000000000',
  '0000000000000001111111111111101000000000000000011101111001111111111111111111111111100000000000',
  '0000000000000001111111111111100000000000000001110010110100111111111111111111111110000000000000',
  '0000000000000001111111111110000000000000000001100000001111111111111111111111110010010000000000',
  '0000000000000001111111111110000000000000000001111100010111111111111111111111110011110000000000',
  '0000000000000000011111111100000000000000000011111110110011111111111111111111111000000000000000',
  '0000000000000000011111000100000000000000000011111111111111111111111111111111111000000000000000',
  '0000000000000000000111000000000000000000000111111111111101110100111111111111110000000000000000',
  '0000000000000000000011000010000000000000000111111111111111111100011111011110000000000000000000',
  '0000000000000000000011110000010000000000000111111111111110111100001110001110001000000000000000',
  '0000000000000000000000011000000000000000001111111111111111110000001100000110001000000000000000',
  '0000000000000000000000000000000000000000000111111111111111000000000100000010000100000000000000',
  '0000000000000000000000000001111100000000000011111111111111110000000000000000000100000000000000',
  '0000000000000000000000000001111110000000000000001111111111110000000000001100010000000000000000',
  '0000000000000000000000000011111111000000000000000111111111100000000000000101110110000000000000',
  '0000000000000000000000000011111111100000000000000111111111000000000000000100101000000000000000',
  '0000000000000000000000000011111111111100000000000011111110000000000000000010000000011010000000',
  '0000000000000000000000000011111111111100000000000011111110000000000000000000010000000100000000',
  '0000000000000000000000000001111111111000000000000011111111000000000000000000000001100000000000',
  '0000000000000000000000000000111111111000000000000011111111010000000000000000000111101000000000',
  '0000000000000000000000000000011111111000000000000011111100010000000000000000000111111000000000',
  '0000000000000000000000000000011111110000000000000001111100110000000000000000011111111100000000',
  '0000000000000000000000000000011111000000000000000001111100000000000000000000011111111110000000',
  '0000000000000000000000000000111111000000000000000001111000000000000000000000011111111110000000',
  '0000000000000000000000000000111110000000000000000000110000000000000000000000011100111110000000',
  '0000000000000000000000000000111100000000000000000000000000000000000000000000000000011100000010',
  '0000000000000000000000000000111000000000000000000000000000000000000000000000000000000000000010',
  '0000000000000000000000000000110000000000000000000000000000000000000000000000000000000100000000',
  '0000000000000000000000000001100000000000000000000000000000000000000000000000000000000000000000',
  '0000000000000000000000000001100000000000000000000000000000000000000000000000000000000000000000',
  '0000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000',
  '0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
];
/* 城市圆点渲染位置：真实经纬度按 (lon+180)/360*W、(84-lat)/142*H 换算。
 * 深圳（创业板）与香港（恒生）相距仅 ~30km，世界地图比例下两圆点中心距
 * 约 1px——后画的恒生点会完全盖住创业板点（且涨跌色不同时被盖住的点连
 * 颜色信息都丢了）。真实经纬度不动；仅在渲染时把 0<中心距<10px 的两不同
 * 城市点沿其连线对称推开到 10px（直径 9px + 1px 间隙），中点不变。
 * 完全重合的同城点（纽约道琼斯/纳斯达克）保持共用一点。 */
function cityDots(W, H) {
  const pts = MAP_CARDS.map(c => ({ symbol: c.symbol, x: (c.lon + 180) / 360 * W, y: (84 - c.lat) / 142 * H }));
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const a = pts[i], b = pts[j];
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
      if (d === 0 || d >= 10) continue;
      const push = (10 - d) / 2, ux = dx / d, uy = dy / d;
      a.x -= ux * push; a.y -= uy * push;
      b.x += ux * push; b.y += uy * push;
    }
  }
  const m = new Map();
  pts.forEach(p => m.set(p.symbol, { x: p.x, y: p.y }));
  return m;
}
function drawWorldMap(canvas, quoteMap) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H) return;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const dotColor = dark ? '#4b5563' : '#b9bfc8';
  const cell = Math.min(W / 94, H / 42);
  const r = Math.max(1.0, cell * 0.30);
  for (let j = 0; j < MAP_DOTS.length; j++) {
    const lat = 84 - (j + 0.5) * (84 - (-58)) / MAP_DOTS.length;
    const y = (84 - lat) / 142 * H;
    const row = MAP_DOTS[j];
    for (let i = 0; i < row.length; i++) {
      if (row[i] !== '1') continue;
      const lon = -180 + (i + 0.5) * 360 / row.length;
      const x = (lon + 180) / 360 * W;
      ctx.fillStyle = dotColor;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  }
  // 城市点：9px 直径圆点，位置取 cityDots（含深圳/香港推开，见上）
  const dots = cityDots(W, H);
  MAP_CARDS.forEach(c => {
    const q = quoteMap[c.symbol];
    const p = dots.get(c.symbol);
    const x = p.x, y = p.y;
    const up = q ? num(q.changeRate) >= 0 : true;
    ctx.fillStyle = up ? '#16a34a' : '#dc2626';
    ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = dark ? '#e5e7eb' : '#111827'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.stroke();
  });
}
/* 地图卡片定位：容器内留 10px 安全边距，卡片之间留 6px 间隙。
 * 桌面卡宽 120、≤768px 卡宽 112、≤400px 卡宽 84（与 styles.css 的三档 width 一致），
 * 卡高按 80（≤400px 按 66，超窄屏字号与内边距同步缩小）保守估算。首选位
 * 紧贴各自城市点（MAP_CARDS 的 ax/ay 方向，半张卡 + 12px 间隙），先钳制进
 * 容器，再以 8px 步长按离首选位最近优先搜索不重叠位置；搜不到则保留钳制后
 * 的首选位。候选位置另有一条拒绝规则：矩形含任一城市点（±6px）则拒绝，
 * 圆点须始终可见。2026-12-11 去引线后，“引线不穿卡”的拒绝规则与线段求交
 * 已随引线一并删除。
 * cx/cy 为城市圆点（按陆地纬度带 84°～-58° 换算，与画布上的圆点一致；
 * 深圳/香港经 cityDots 推开后取推开后的位置）。 */
const MAP_CARD_MARGIN = 10, MAP_CARD_GAP = 6;
function mapCardPositions(containerW, containerH) {
  const cardW = containerW <= 400 ? 84 : containerW <= 768 ? 112 : 120;
  const cardH = containerW <= 400 ? 66 : 80;
  const H = containerH || 300;
  const dots = cityDots(containerW, H);
  const base = MAP_CARDS.map(c => {
    const p = dots.get(c.symbol);
    const x = p.x, y = p.y;
    const cx = x + c.ax * (cardW / 2 + 12), cy = y + c.ay * (cardH / 2 + 12);
    return {
      ...c, w: cardW, h: cardH, cx: x, cy: y,
      px: Math.max(MAP_CARD_MARGIN, Math.min(cx - cardW / 2, containerW - cardW - MAP_CARD_MARGIN)),
      py: Math.max(MAP_CARD_MARGIN, Math.min(cy - cardH / 2, H - cardH - MAP_CARD_MARGIN))
    };
  });
  const placed = [];
  const overlaps = (x, y) => placed.some(q =>
    x < q.px + cardW + MAP_CARD_GAP && q.px < x + cardW + MAP_CARD_GAP &&
    y < q.py + cardH + MAP_CARD_GAP && q.py < y + cardH + MAP_CARD_GAP);
  const rejected = (x, y) => {
    // 候选矩形含任一城市点（±6px）
    const cityPts = base.map(p => ({ x: p.cx, y: p.cy })); // 推开后的圆点，与画布一致
    return cityPts.some(pt => pt.x >= x - 6 && pt.x <= x + cardW + 6 && pt.y >= y - 6 && pt.y <= y + cardH + 6);
  };
  for (const p of base) {
    const cands = [];
    const maxDx = Math.ceil((containerW - cardW) / 8), maxDy = Math.ceil((H - cardH) / 8);
    for (let dy = -maxDy; dy <= maxDy; dy++) {
      for (let dx = -maxDx; dx <= maxDx; dx++) {
        const x = p.px + dx * 8, y = p.py + dy * 8;
        if (x < MAP_CARD_MARGIN || y < MAP_CARD_MARGIN ||
          x + cardW > containerW - MAP_CARD_MARGIN || y + cardH > H - MAP_CARD_MARGIN) continue;
        cands.push({ x, y, d: Math.abs(dx) + Math.abs(dy) });
      }
    }
    cands.sort((a, b) => a.d - b.d);
    const hit = cands.find(cd => !overlaps(cd.x, cd.y) && !rejected(cd.x, cd.y));
    placed.push({ ...p, px: hit ? hit.x : p.px, py: hit ? hit.y : p.py });
  }
  return placed;
}

/* 市场温度仪表盘（SVG）：半圆 24 宽粗彩色扇区弧带，四区 0–25 蓝冷清 /
 * 25–50 绿适中 / 50–75 黄偏热 / 75–100 红过热，标签写在扇区内 11px；
 * 底色 track 弧 + 色区弧内缩 0.8 形成扇区分隔缝；外圈 0/25/50/75/100
 * 刻度与数字；指针为分区色细 dart 针加圆毂（与开发版同款几何，
 * 针尖 r=74、底边半宽 6、毂后 15 短尾）。定性词只按 tempWord（色区阈值）推导。 */
const GAUGE_ZONES = [
  { from: 0, to: 25, color: '#3b82f6', label: '冷清', text: '#ffffff' },
  { from: 25, to: 50, color: '#22c55e', label: '适中', text: '#ffffff' },
  { from: 50, to: 75, color: '#eab308', label: '偏热', text: '#451a03' },
  { from: 75, to: 100, color: '#ef4444', label: '过热', text: '#ffffff' }
];
function gaugeZoneColor(v) {
  return v < 25 ? '#3b82f6' : v < 50 ? '#22c55e' : v < 75 ? '#eab308' : '#ef4444';
}
function gaugeSVG(value) {
  const cx = 140, cy = 138, r = 98, bw = 24;
  const v = Math.max(0, Math.min(100, num(value) || 0));
  const pt = (deg, rad) => [cx + Math.cos(deg * Math.PI / 180) * rad, cy - Math.sin(deg * Math.PI / 180) * rad];
  let s = '<svg viewBox="0 0 280 160" width="280" height="160" role="img" aria-label="市场温度 ' + v.toFixed(0) + ' / 100">';
  // 底色 track 弧（整段 0→100）：色区弧内缩 0.8 后，露出的底色在扇区间形成分隔缝
  const t0 = pt(180, r), t1 = pt(0, r);
  s += '<path d="M ' + t0[0].toFixed(1) + ' ' + t0[1].toFixed(1) + ' A ' + r + ' ' + r + ' 0 0 1 ' + t1[0].toFixed(1) + ' ' + t1[1].toFixed(1) + '" fill="none" stroke="var(--border)" stroke-width="' + bw + '"/>';
  GAUGE_ZONES.forEach(z => {
    const a0 = 180 - (z.from + 0.8) * 1.8, a1 = 180 - (z.to - 0.8) * 1.8;
    const p0 = pt(a0, r), p1 = pt(a1, r);
    s += '<path d="M ' + p0[0].toFixed(1) + ' ' + p0[1].toFixed(1) + ' A ' + r + ' ' + r + ' 0 0 1 ' + p1[0].toFixed(1) + ' ' + p1[1].toFixed(1) + '" fill="none" stroke="' + z.color + '" stroke-width="' + bw + '"/>';
    const pm = pt((a0 + a1) / 2, r);
    s += '<text x="' + pm[0].toFixed(1) + '" y="' + pm[1].toFixed(1) + '" fill="' + z.text + '" font-size="11" font-weight="600" text-anchor="middle" dominant-baseline="central">' + z.label + '</text>';
  });
  // 细 dart 针（开发版同款几何，按色带半径 98/72 缩放）：
  // 针尖 r=74（不碰色带内缘 r=86）、底边半宽 6、毂后 15 短尾、毂心 r=4 浅色点。
  // 旧粗三角针（底边宽 14、针尖 r=84）在 r=50 处半宽角约 ±3.8°，针身横跨
  // 50 分界线两侧，51 与 50 肉眼无别；细针在针尖附近半宽 <1.2px，1 分
  // （1.8°）偏转使针尖偏离 50 刻度线 2.3px，清晰可辨。针/毂仍按所在色区
  // 着色（50 归偏热黄），阈值不动。
  const a = (180 - v * 1.8) * Math.PI / 180;
  const dx = Math.cos(a), dy = -Math.sin(a);
  const tip = [cx + dx * 74, cy + dy * 74];
  const b1 = [cx - dy * 6, cy + dx * 6], b2 = [cx + dy * 6, cy - dx * 6];
  const tail = [cx - dx * 15, cy - dy * 15];
  const zc = gaugeZoneColor(v);
  const f = n => n.toFixed(1);
  s += '<polygon points="' + f(tip[0]) + ',' + f(tip[1]) + ' ' + f(b1[0]) + ',' + f(b1[1]) + ' ' + f(tail[0]) + ',' + f(tail[1]) + ' ' + f(b2[0]) + ',' + f(b2[1]) + '" fill="' + zc + '"/>';
  s += '<circle cx="' + cx + '" cy="' + cy + '" r="9" fill="' + zc + '" stroke="#ffffff" stroke-width="1.5"/>';
  s += '<circle cx="' + cx + '" cy="' + cy + '" r="4" fill="var(--surface)"/>';
  // 刻度与数字 0/25/50/75/100：刻度线 r=110→115（色带外缘 r=110），数字 r=123；
  // 0/100 两端数字 y+11，避免与横向刻度线连成减号
  [0, 25, 50, 75, 100].forEach(tv => {
    const deg = 180 - tv * 1.8;
    const q1 = pt(deg, 110), q2 = pt(deg, 115), ql = pt(deg, 123);
    const qy = (tv === 0 || tv === 100) ? ql[1] + 11 : ql[1];
    s += '<line x1="' + q1[0].toFixed(1) + '" y1="' + q1[1].toFixed(1) + '" x2="' + q2[0].toFixed(1) + '" y2="' + q2[1].toFixed(1) + '" stroke="var(--muted)" stroke-width="1.5"/>';
    s += '<text x="' + ql[0].toFixed(1) + '" y="' + qy.toFixed(1) + '" fill="var(--muted)" font-size="10" text-anchor="middle" dominant-baseline="central">' + tv + '</text>';
  });
  return s + '</svg>';
}

async function renderHome(app) {
  app.innerHTML =
    '<section class="card"><div class="card-head"><h2 style="font-size:20px">全球纵览</h2></div>' +
    '<div class="map-wrap" id="mapWrap"><canvas id="worldMap"></canvas><div class="map-legend">● <span class="up">上涨</span> &nbsp;● <span class="down">下跌</span></div>' +
    '<div id="mapCards"></div></div><div class="map-cards-row" id="mapCardsRow" hidden></div>' +
    '<div class="status-strip" id="statusStrip" hidden></div></section>' +
    '<section class="card" id="tempCard" hidden><div class="card-head"><h2>市场温度</h2><span class="subtitle">长桥市场温度指数 0–100（越高越贪婪）· 每分钟刷新</span></div><div class="gauge-grid" id="gaugeGrid"></div></section>' +
    '<div class="market-switch"><div class="chip-row" id="marketSwitch">' +
    [['HK', '港股'], ['US', '美股'], ['A', 'A股']].map(m =>
      '<button class="chip' + (homeMarket === m[0] ? ' on' : '') + '" data-m="' + m[0] + '">' + m[1] + '</button>').join('') +
    '</div></div>' +
    '<div class="page-head"><h1 id="marketTitle"></h1><span class="right">数据来源：长桥 OpenAPI · 每 30 秒自动刷新</span></div>' +
    '<div class="idx-cards" id="idxCards"></div>' +
    '<section class="card" id="themeCard" hidden><div class="card-head"><h2>行业与主题表现</h2><span class="right note">按本看板热门股名单分组，平均涨跌幅由各股实时行情聚合</span></div><div class="grid-3" id="themeGrid"></div></section>' +
    '<div class="dual"><section class="card" id="hotCard"><div class="card-head"><h2>热度排行</h2><span class="right">长桥热度榜 · 每分钟刷新</span></div>' +
    '<div class="subtabs" id="hotTabs" style="margin-bottom:10px"></div><div class="hot-list" id="hotList"></div></section>' +
    '<section class="card" id="moverCard" hidden><div class="card-head"><h2>异动提醒</h2><span class="right">长桥异动 · 每分钟刷新</span></div>' +
    '<div class="hot-list" id="moverList"></div><div class="mover-summary" id="moverSummary"></div></section></div>';

  $$('#marketSwitch .chip').forEach(b => b.addEventListener('click', () => {
    marketGen++; // 新一轮切换：此前在途的旧市场响应回写时一律丢弃
    homeMarket = b.dataset.m; localStorage.setItem('mo-market', homeMarket);
    $$('#marketSwitch .chip').forEach(x => x.classList.toggle('on', x === b));
    // 切市场回到热门股票：热度卡不保留上次分类，hotKey 与热度区一起重置
    hotKey = HOT_TAB_KEY;
    // 同步清空全部受过滤模块（标题/指数/主题/热度/异动）再发请求：
    // 旧市场数据不得在新标题/选中态下出现哪怕一帧
    clearMarketModules();
    setHotTabActive(HOT_TAB_KEY);
    loadMarketSection();
    loadHotSection();
  }));

  loadMapSection();
  loadStatusSection();
  loadTempSection();
  loadMarketSection();
  loadHotSection();
  if (!flashNews.length) loadFlashNews(60);
  pageTimer = setInterval(() => { loadStatusSection(); loadTempSection(); loadHotSection(); if (!flashNews.length) loadFlashNews(60); }, 60000);
  pageTimer2 = setInterval(() => { loadMarketSection(); renderMarquee(); }, 30000);
}

async function loadMapSection() {
  const wrap = $('#mapWrap'); if (!wrap) return;
  hydrateMapQuotes();
  let loading = true; // 后台刷新完成前，未拿到报价的卡片显示骨架占位
  const paint = (quoteMap) => {
    const canvas = $('#worldMap'); if (!canvas) return;
    drawWorldMap(canvas, quoteMap);
    const W = wrap.clientWidth, H = wrap.clientHeight || 300;
    const row = $('#mapCardsRow');
    const cardHTML = (p, floating) => {
      const q = quoteMap[p.symbol];
      const style = floating ? ' style="left:' + p.px + 'px;top:' + p.py + 'px"' : '';
      if (q) {
        const chg = num(q.changeRate);
        return '<button class="map-card ' + (chg != null && chg < 0 ? 'down' : 'up') + '"' + style + ' data-symbol="' + esc(p.symbol) + '">' +
          '<div class="mc-name">' + esc(p.name) + '</div>' +
          '<div class="mc-price num">' + esc(fmtNum(q.lastDone) || '') + '</div>' +
          '<div class="mc-chg num ' + chgClass(chg) + '">' + (chg != null ? (chg > 0 ? '+' : '') + chg.toFixed(2) + '%' : '') + '</div></button>';
      }
      if (!loading) return ''; // 刷新失败且无缓存：不留假骨架，只显示地图
      return '<div class="map-card map-card-skeleton" aria-hidden="true"' + style + '>' +
        '<div class="mc-name">' + esc(p.name) + '</div>' +
        '<div class="mc-skel-line"></div><div class="mc-skel-line short"></div></div>';
    };
    const bindClicks = (root) => $$(root + ' .map-card[data-symbol]').forEach(el => el.addEventListener('click', () => location.hash = '#/stock/' + encodeURIComponent(el.dataset.symbol)));
    // 超窄屏（容器宽 <480px）降级：只显示点阵地图，卡片移到地图下方横向滚动行
    if (W < 480) {
      $('#mapCards').innerHTML = '';
      if (row) {
        row.hidden = false;
        row.innerHTML = MAP_CARDS.map(c => cardHTML(c, false)).join('');
        bindClicks('#mapCardsRow');
      }
      return;
    }
    if (row) { row.hidden = true; row.innerHTML = ''; }
    const pos = mapCardPositions(W, H);
    // 2026-12-11：引线已去掉，卡片紧贴各自城市点，不再画线
    $('#mapCards').innerHTML = pos.map(p => cardHTML(p, true)).join('');
    bindClicks('#mapCards');
  };
  // 立即绘制：点阵地图 + 缓存卡片（无缓存时为骨架占位），不再等行情返回才画
  paint(cachedQuoteMap(MAP_CARDS.map(c => c.symbol)));
  let fresh = {};
  try {
    fresh = await fetchQuotes(MAP_CARDS.map(c => c.symbol));
    if (Object.keys(fresh).length) saveMapQuotes(fresh);
  } catch (e) { /* 刷新失败：保留缓存卡片/地图，不吞错——卡片区只是不更新 */ }
  loading = false;
  paint(Object.keys(fresh).length ? fresh : cachedQuoteMap(MAP_CARDS.map(c => c.symbol)));
  window.addEventListener('resize', () => paint(cachedQuoteMap(MAP_CARDS.map(c => c.symbol))));
}

/* 市场状态条（2026-12-14 改版）：纤细单行条合并进地图卡片底部（点阵地图下方、
 * 轻分隔线之上），不再是独立大卡。左侧“市场状态”标签 + 每市场
 * 彩色圆点 + 中文名 + 状态 + 本地时间（MM/DD HH:mm）。
 * 时间语义：上游 market-status 每市场 timestamp 为同一时刻的秒级 epoch
 * （后端 fmtStatusTime 原先统一按北京时间格式化，线上四市场同为当前分钟），
 * 后端现另透传原始 timestamp，前端按各市场时区换算：美股 America/New_York
 * （含夏令时）、港股/A股 Asia/Shanghai、新加坡 Asia/Singapore。无原始
 * 时间戳时不显示时间，绝不用北京时间冒充美东时间。 */
function statusMarketMeta(market) {
  const meta = {
    US: { label: '美股', tz: 'America/New_York', order: 0 },
    HK: { label: '港股', tz: 'Asia/Shanghai', order: 1 },
    CN: { label: 'A股', tz: 'Asia/Shanghai', order: 2 },
    SG: { label: '新加坡', tz: 'Asia/Singapore', order: 3 },
    '美股': { label: '美股', tz: 'America/New_York', order: 0 },
    '港股': { label: '港股', tz: 'Asia/Shanghai', order: 1 },
    'A股': { label: 'A股', tz: 'Asia/Shanghai', order: 2 },
    '新加坡': { label: '新加坡', tz: 'Asia/Singapore', order: 3 },
  };
  return meta[String(market || '').trim()] || null;
}
function statusDotClass(statusCode, statusText) {
  // 圆点分组（状态点非涨跌，不与绿涨红跌冲突）：
  // 绿 is-live 交易中：105 交易中、110 暗盘交易中、202 美股交易中；
  // 琥珀 is-extended 盘前/盘后/隔夜/竞价等扩展时段：101 清盘中、102 集合竞价、
  //   107 收盘集合竞价、112 暗盘集合竞价、120 盘后定价、201 美股盘前、
  //   203 美股盘后、204/207 隔夜交易、206 美股盘前清算；
  // 灰 is-closed 休市/收盘/未开市：103 晨间休市、106 午间休市、108 已收盘、
  //   111 暗盘已收盘、121 半日收盘、122 未开盘、123 临时休市、205 美股停牌、
  //   209/210 清算。未知码后端 status=null 已在渲染前过滤，不会走到这里。
  const code = Number(statusCode);
  if ([105, 110, 202].includes(code)) return 'is-live';
  if ([101, 102, 107, 112, 120, 201, 203, 204, 206, 207].includes(code)) return 'is-extended';
  if ([103, 106, 108, 111, 121, 122, 123, 205, 209, 210].includes(code)) return 'is-closed';
  const t = String(statusText || '');
  if (/交易中/.test(t) && !/暗盘已/.test(t)) return 'is-live';
  if (/盘前|盘后|隔夜|竞价|定价|清盘/.test(t)) return 'is-extended';
  return 'is-closed';
}
function statusLocalTime(market, timestamp) {
  const meta = statusMarketMeta(market);
  const n = Number(timestamp);
  if (!meta || !Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n < 1e12 ? n * 1000 : n);
  if (isNaN(d)) return '';
  const p = new Intl.DateTimeFormat('zh-CN', {
    timeZone: meta.tz, month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d).reduce((o, x) => ({ ...o, [x.type]: x.value }), {});
  // hour12:false 个别环境午夜返回 24，归一为 00
  const hh = p.hour === '24' ? '00' : p.hour;
  return p.month + '/' + p.day + ' ' + hh + ':' + p.minute;
}
function statusStripHTML(markets) {
  const items = (Array.isArray(markets) ? markets : [])
    .filter(m => m && m.status && statusMarketMeta(m.market))
    .sort((a, b) => statusMarketMeta(a.market).order - statusMarketMeta(b.market).order);
  if (!items.length) return '';
  return '<span class="status-label">市场状态</span>' + items.map(m => {
    const meta = statusMarketMeta(m.market);
    // 美股状态文案后端带“美股”前缀（美股盘前/美股交易中…），条内已有市场名，去前缀防重复
    const text = meta.label === '美股' ? String(m.status).replace(/^美股/, '') : String(m.status);
    const time = statusLocalTime(m.market, m.timestamp);
    return '<span class="status-item"><span class="status-dot ' + statusDotClass(m.statusCode, m.status) + '" aria-hidden="true"></span>' +
      '<span class="st-name">' + esc(meta.label) + '</span>' +
      '<span class="st-val">' + esc(text) + '</span>' +
      (time ? '<span class="st-time num">' + esc(time) + '</span>' : '') + '</span>';
  }).join('');
}
async function loadStatusSection() {
  const strip = $('#statusStrip');
  if (!strip) return;
  try {
    const data = await api('getmarketstatus', {}, { ttl: 55000 });
    const html = statusStripHTML(data.markets);
    strip.innerHTML = html;
    strip.hidden = !html; // 全无数据/全未知码：整条隐藏，不留空占位
  } catch (e) { strip.innerHTML = ''; strip.hidden = true; }
}

/* 市场温度子卡（2026-12-14 改版，旧版风格）：A股/港股并排子卡。
 * 描述文案为上游 description 原样显示（实测 CN“偏热且快速上升”76 分、
 * HK“适中且快速上升”63 分——上游自有分档，与仪表四区名可不一致，
 * 按截图原样呈现）；上游无描述时只显示仪表区间名，不编造趋势。
 * 近 30 日走势用后端已取的 history 序列（history_market_temperature，
 * 实测每市场 21 个交易日点）；无序列整块隐藏，绝不造假线。 */
function tempWord(v) { return v < 25 ? '冷清' : v < 50 ? '适中' : v < 75 ? '偏热' : '过热'; }
function tempSparkSVG(points) {
  const pts = (points || []).map(num).filter(v => v != null);
  if (pts.length < 2) return '';
  const w = 120, h = 34, pad = 2;
  const min = Math.min.apply(null, pts), max = Math.max.apply(null, pts);
  const span = (max - min) || 1;
  const x = i => pad + i * (w - pad * 2) / (pts.length - 1);
  const y = v => pad + (1 - (v - min) / span) * (h - pad * 2);
  const line = pts.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join(' ');
  const area = line + ' L' + x(pts.length - 1).toFixed(1) + ' ' + h + ' L' + x(0).toFixed(1) + ' ' + h + ' Z';
  return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
    '<path d="' + area + '" fill="rgba(7,145,111,.12)"/>' +
    '<line x1="0" y1="' + y(pts[0]).toFixed(1) + '" x2="' + w + '" y2="' + y(pts[0]).toFixed(1) + '" stroke="#9ca3af" stroke-width="1" stroke-dasharray="3 3"/>' +
    '<path d="' + line + '" fill="none" stroke="#07916f" stroke-width="1.5"/></svg>';
}
function tempBarHTML(label, value) {
  const v = num(value);
  if (v == null) return ''; // 子分数缺失整行隐藏
  const pct = Math.max(0, Math.min(100, v));
  return '<div class="temp-bar-row"><span class="temp-bar-label">' + esc(label) + '</span>' +
    '<span class="temp-bar-track"><span class="temp-bar-fill" style="width:' + pct.toFixed(0) + '%;background:' + gaugeZoneColor(v) + '"></span></span>' +
    '<span class="temp-bar-val num">' + v.toFixed(0) + '</span></div>';
}
function tempUpdatedText(timestamp) {
  const n = Number(timestamp);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n < 1e12 ? n * 1000 : n);
  if (isNaN(d)) return '';
  const p = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d).reduce((o, x) => ({ ...o, [x.type]: x.value }), {});
  return p.month + '/' + p.day + ' ' + (p.hour === '24' ? '00' : p.hour) + ':' + p.minute;
}
function tempCardHTML(m) {
  if (!m || (m.market !== 'CN' && m.market !== 'HK')) return '';
  const t = num(m.temperature);
  if (t == null) return ''; // 无温度数值不画假仪表
  const label = m.market === 'CN' ? 'A股' : '港股';
  const desc = String(m.description || '').trim() || tempWord(t);
  const hist = (m.history || []).map(h => num(h && h.temperature)).filter(v => v != null);
  const spark = tempSparkSVG(hist);
  const upd = tempUpdatedText(m.timestamp);
  const bars = tempBarHTML('估值', m.valuation) + tempBarHTML('情绪', m.sentiment);
  return '<div class="gauge-box">' +
    '<div class="gauge-head"><div class="gauge-title"><h3>' + esc(label) + '</h3>' +
    '<span class="gauge-desc">' + esc(desc) + '</span></div>' +
    (spark ? '<div class="gauge-spark">' + spark + '<div class="gauge-spark-label">近 30 日走势</div></div>' : '') +
    '</div>' +
    '<div class="gauge-main">' + gaugeSVG(t) +
    '<div class="gauge-val num" style="color:' + gaugeZoneColor(t) + '">' + t.toFixed(0) +
    '<span class="gauge-val-max"> / 100</span> <span class="gauge-val-word">' + tempWord(t) + '</span></div></div>' +
    (bars ? '<div class="gauge-bars">' + bars + '</div>' : '') +
    (upd ? '<div class="gauge-updated">更新于 ' + esc(upd) + '</div>' : '') +
    '</div>';
}
async function loadTempSection() {
  const card = $('#tempCard'), grid = $('#gaugeGrid');
  if (!card || !grid) return;
  try {
    const data = await api('getmarkettemperature', {}, { ttl: 55000 });
    const order = { CN: 0, HK: 1 };
    const html = (data.markets || [])
      .filter(m => m.market === 'CN' || m.market === 'HK')
      .sort((a, b) => order[a.market] - order[b.market])
      .map(tempCardHTML).filter(Boolean).join('');
    if (!html) { card.hidden = true; grid.innerHTML = ''; return; }
    card.hidden = false;
    grid.innerHTML = html;
  } catch (e) { card.hidden = true; }
}

async function loadMarketSection() {
  const title = $('#marketTitle'), grid = $('#idxCards');
  if (!title || !grid) return;
  const market = homeMarket, gen = marketGen; // 捕获本轮市场，响应回来先验轮次
  const label = { HK: '港股', US: '美股', A: 'A股' }[market];
  title.textContent = label + '行情';
  title.dataset.market = market;
  // 初进/切市场（容器标记与当前市场不符）：先骨架，不让旧市场指数卡留在新标题下；
  // 同市场 30 秒定时刷新标记一致，保留现卡原地更新、不闪骨架
  if (grid.dataset.market !== market) paintIdxSkeleton(market);
  const defs = MARKET_INDEX_CARDS[market];
  let quoteError = null;
  try {
    const syms = defs.map(d => d.symbol);
    const [quotes, sparks] = await Promise.all([
      fetchQuotes(syms).catch(e => { quoteError = e; return {}; }),
      // 右侧全天分时趋势图：ttl 25 秒随市场区 30 秒刷新同步更新，
      // maxPoints 240 保分钟级形态；三卡一次批量请求走后端节流队列
      fetchSparklines(syms, true, null, { ttl: 25000, maxPoints: 240 }).catch(() => ({}))
    ]);
    if (!marketStillCurrent(gen, market)) return; // 已切走：旧市场响应（含趋势线）不回写
    const html = defs.map(d => {
      const q = quotes[d.symbol];
      if (!q) return '';
      const chg = num(q.changeRate), chgAmt = num(q.change);
      const sp = sparks[d.symbol];
      // 趋势图在右侧、预留全天时间轴；无真实分时点则整区隐藏、文字占满
      const trend = sp ? indexTrendSVG(sp, d.symbol, chg, q.prevClose) : '';
      return '<button class="idx-card" data-symbol="' + esc(d.symbol) + '">' +
        '<div class="ic-main">' +
        '<div class="ic-name">' + esc(d.name) + ' <span class="' + marketClass(d.symbol) + ' small">' + esc(d.symbol) + '</span></div>' +
        '<div class="ic-price num">' + esc(fmtNum(q.lastDone) || '') + '</div>' +
        '<div class="num ' + chgClass(chg) + '">' + (chgAmt != null ? (chgAmt > 0 ? '+' : '') + fmtNum(chgAmt) : '') +
        (chg != null ? '（' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%）' : '') + '</div>' +
        '<div class="ic-range">日内 ' + (fmtNum(q.low) || '') + ' – ' + (fmtNum(q.high) || '') + '</div>' +
        '</div>' +
        (trend ? '<div class="ic-trend">' + trend + '</div>' : '') +
        '</button>';
    }).join('');
    // 全无报价且确有错误：显示失败状态（与骨架可区分），不留旧卡顶替；
    // 无错误但接口没给报价：空状态，整区不体现代替数据
    grid.innerHTML = (!html && quoteError) ? errorHTMLFor(quoteError) : html;
    markMarket(grid, market);
    $$('.idx-card', grid).forEach(el => el.addEventListener('click', () => location.hash = '#/stock/' + encodeURIComponent(el.dataset.symbol)));
  } catch (e) {
    if (!marketStillCurrent(gen, market)) return;
    grid.innerHTML = errorHTMLFor(e);
    markMarket(grid, market);
  }
}
/* 行业/主题：按名称关键词分组热门股（分组规则为前端启发式，见汇报） */
const THEME_RULES = [
  ['平台互联网', ['腾讯', '阿里', '美团', '京东', '百度', '快手', '哔哩', '拼多多', '网易', '微博', '携程', 'Tencent', 'Alibaba', 'Meituan', 'JD', 'Baidu', 'Kuaishou', 'Bilibili', 'Pinduoduo']],
  ['消费电子与汽车', ['苹果', '特斯拉', '小米', '比亚迪', '蔚来', '理想', '小鹏', '华为', '中芯', 'Apple', 'Tesla', 'Xiaomi', 'BYD', 'NIO', 'Li Auto', 'XPeng']],
  ['半导体', ['台积电', '英伟达', '超微', '博通', '阿斯麦', '中芯', '华虹', 'TSMC', 'NVIDIA', 'AMD', 'Broadcom']],
  ['医药生物', ['药明', '百济', '信达', '康方', '翰森', '石药', '中国生物制药', 'WuXi', 'BeiGene']],
  ['金融', ['汇丰', '建设银行', '工商银行', '招商银行', '中国平安', '港交所', 'HSBC', 'AIA', '友邦']],
  ['能源与原材料', ['中石油', '中石化', '中国海洋石油', '中国神华', '紫金矿业', '赣锋锂业', 'PetroChina']],
  ['消费', ['农夫山泉', '蒙牛', '海底捞', '华润啤酒', '安踏', '李宁', '泡泡玛特']]
];
function themeOf(name) {
  for (const [theme, kws] of THEME_RULES) if (kws.some(k => name.includes(k))) return theme;
  return '其他热门股';
}

/* 热门股票伪 Tab（2026-12-11）：开发版默认选中的“热门股票”在 Worker 版改用
 * 开发版 client/src/lib.ts 的 HOT_SYMBOLS 固定常量（15 只，顺序即源码顺序）：
 * 港股 700.HK 腾讯控股 / 9988.HK 阿里巴巴 / 3690.HK 美团 / 1810.HK 小米集团；
 * 美股 SPCX.US SpaceX / AAPL.US 苹果 / NVDA.US 英伟达 / TSLA.US 特斯拉 /
 * MSFT.US 微软 / AMZN.US 亚马逊 / GOOGL.US 谷歌 / META.US Meta；
 * A 股 600519.SH 贵州茅台 / 300750.SZ 宁德时代 / 601318.SH 中国平安。
 * 按当前市场过滤（港股 .HK、美股 .US、A 股 .SH/.SZ），每市场内保持源码顺序。
 * 行价走 fetchQuotes/getquotes 实时拉取（无报价的行留空价，不编造占位）；
 * 迷你线仍用当日分时（fillHotSparks，绝不用 30 日线）。
 * 关键拦截：gethotrank 会对非 ib_ key 自动加 ib_ 前缀（src/actions.js:171），
 * 'hot' 会被拼成 ib_hot——热门 tab 绝不能走 refreshHotCategory('hot')，只走
 * refreshHotTab()，且 refreshHotTab 不再拉 gethotrank 源分类。
 * 页签分类来源：热门 tab 本身不再拉榜单，分类由 ensureHotCategories()
 * 在初进/切 Tab 时另行拉一次 gethotrank（默认 key）取 categories，
 * 或复用已缓存/已绘制数据的 categories，不得让页签变空白；榜单分类
 * 本身仍走原有 gethotrank 路径。 */
const HOT_TAB_KEY = 'hot';
const HOT_SYMBOLS = [
  { symbol: '700.HK', name: '腾讯控股' },
  { symbol: '9988.HK', name: '阿里巴巴' },
  { symbol: '3690.HK', name: '美团' },
  { symbol: '1810.HK', name: '小米集团' },
  { symbol: 'SPCX.US', name: 'SpaceX' },
  { symbol: 'AAPL.US', name: '苹果' },
  { symbol: 'NVDA.US', name: '英伟达' },
  { symbol: 'TSLA.US', name: '特斯拉' },
  { symbol: 'MSFT.US', name: '微软' },
  { symbol: 'AMZN.US', name: '亚马逊' },
  { symbol: 'GOOGL.US', name: '谷歌' },
  { symbol: 'META.US', name: 'Meta' },
  { symbol: '600519.SH', name: '贵州茅台' },
  { symbol: '300750.SZ', name: '宁德时代' },
  { symbol: '601318.SH', name: '中国平安' },
];
function hotSymbolsForMarket(market) {
  const mk = market || homeMarket;
  return HOT_SYMBOLS.filter(s => {
    const m = marketOf(s.symbol);
    if (mk === 'A') return m === 'SH' || m === 'SZ';
    return m === mk;
  });
}
function hotCacheKey(market) { return 'hot:' + (market || homeMarket); } // 热门 tab 在 hotCatCache 里的分 key，避免 HK/US/A 串味
function marketForSourceKey(key) {
  if (typeof key !== 'string') return null;
  if (key.endsWith('-hk')) return 'HK';
  if (key.endsWith('-us')) return 'US';
  if (key.endsWith('-cn')) return 'A';
  return null;
}
// 数据所属市场：sourceKey/selectedKey 后缀优先，其次缓存里存的 market，最后从首只代码推断。
function hotDataMarket(data) {
  if (!data) return null;
  if (data.sourceKey) { const m = marketForSourceKey(data.sourceKey); if (m) return m; }
  if (data.selectedKey && data.selectedKey !== HOT_TAB_KEY) { const m = marketForSourceKey(data.selectedKey); if (m) return m; }
  if (data.market) return data.market;
  const first = (data.items || [])[0];
  if (first && first.symbol) {
    const m = marketOf(first.symbol);
    if (m === 'HK' || m === 'US') return m;
    if (m === 'SH' || m === 'SZ') return 'A';
  }
  return null;
}
// 缓存守卫：mo-hot-rank 是单槽缓存，只有“缓存的就是当前选中的热门 tab、且市场
// 一致”时才秒出；否则先画骨架直接拉取，不以错位换首绘速度。
function hotCacheUsable(cached) {
  if (!cached || cached.selectedKey !== HOT_TAB_KEY) return false;
  if (!Array.isArray(cached.items) || !cached.items.length) return false;
  const m = cached.market || hotDataMarket(cached);
  if (!m) return false;
  return m === homeMarket;
}
// 当前热度数据是否可直接画在屏上（选中项 + 市场都匹配）：路由重建/定时刷新时用，
// 不匹配时一律不画旧数据、走骨架 + 拉取。热门 tab 的数据只能是 selectedKey='hot'
// 的固定名单数据，榜单分类数据不再匹配热门 tab。
function hotDataMatchesSelection(data) {
  if (!data || !Array.isArray(data.items) || !data.items.length) return false;
  const m = hotDataMarket(data);
  if (m && m !== homeMarket) return false;
  if (hotKey === HOT_TAB_KEY) {
    if (data.selectedKey !== HOT_TAB_KEY) return false;
    return (data.market || m) === homeMarket;
  }
  return data.selectedKey === hotKey;
}

let hotData = null, hotKey = HOT_TAB_KEY, hotRetryTimer = null; // 首次挂载无条件默认热门股票，不再用单槽缓存恢复上次看过的榜单分类；限流时 30 秒后重试一次
let hotCategories = []; // 榜单页签分类：热门 tab 不再拉榜单，由 ensureHotCategories / 已绘制数据同步填充
let hotRenderGen = 0; // 迷你线填充的代次：榜单重渲染后，旧请求的填充直接丢弃
let lastMovers = []; // 异动与榜单已拆端点：榜单先出，异动随后补；切分类/切市场时先用上次异动顶住，不隐藏卡片
let moversPromise = null; // getmovers 在途去重：并发调用共用同一请求
/* 切 Tab 即时反馈：高亮同步改、骨架立即画、榜单按分类缓存 60 秒。
 * 根因：旧点击处理只改 hotKey 变量，高亮与骨架都要等 gethotrank 回包
 * （后端单次调用含榜单 + 3 次串行异动请求，线上实测 3.0–5.1 秒，页面并发时 7–8 秒），
 * 且每次点击 bustCache() 清掉全部接口缓存，切回拉过的分类也要重新等上游。
 * 2026-12-11 拆分：gethotrank 只回榜单（1 次上游请求），异动走独立 getmovers
 * （按市场 KV 缓存 60 秒、三市场并行），榜单先出、异动随后补（见 refreshMovers）。 */
const HOT_CAT_TTL = 60000; // 榜单按分类缓存 60 秒
let hotCatCache = new Map(); // key -> {at, data}
let hotLoadGen = 0; // 榜单请求的代次：旧响应回来时若已切走，直接丢弃
function getHotCatCached(key) {
  const c = hotCatCache.get(key);
  if (!c) return null;
  if (Date.now() - c.at > HOT_CAT_TTL) { hotCatCache.delete(key); return null; }
  return c.data;
}
function setHotCatCache(key, data) { hotCatCache.set(key, { at: Date.now(), data }); }
/* 页签分类来源：热门 tab 不再拉 gethotrank 源分类，分类须另行保证。
 * 初进/切 Tab 时拉一次 gethotrank（不传 key，后端默认 ib_hot_all-us）只取
 * categories；到手后若仍在热门 tab 即重绘页签。已同步过分类时直接返回，
 * 在途去重，不阻塞热门股行（行价走 fetchQuotes 先出）。 */
let hotCategoriesPromise = null;
async function ensureHotCategories() {
  const gen = marketGen, market = homeMarket;
  if (hotCategories.length) return hotCategories;
  if (hotCategoriesPromise) return hotCategoriesPromise;
  hotCategoriesPromise = (async () => {
    try {
      const data = await api('gethotrank', {}, { ttl: 55000 });
      if (data && data.categories && data.categories.length) hotCategories = data.categories;
      if (data && data.selectedKey) setHotCatCache(data.selectedKey, data);
      // 分类到手时若已切市场、或屏上热度数据已不属当前选中项，不拿旧数据重绘
      if (marketStillCurrent(gen, market) && hotKey === HOT_TAB_KEY && hotData && hotData.selectedKey === HOT_TAB_KEY && hotDataMatchesSelection(hotData)) {
        hotData.categories = hotCategories;
        paintHotData(hotData);
        saveHotCache(hotData);
      }
      return hotCategories;
    } finally { hotCategoriesPromise = null; }
  })();
  return hotCategoriesPromise;
}
/* 同步更新 Tab 高亮：不等待网络，点下即变 */
function setHotTabActive(key) {
  const tabsEl = $('#hotTabs'); if (!tabsEl) return;
  $$('.subtab', tabsEl).forEach(b => b.classList.toggle('on', b.dataset.key === key));
}
/* 切 Tab 时强制画骨架：替换旧榜单行，立即给反馈（paintHotSkeleton 只在空屏时画） */
function paintHotSkeletonForce() {
  const listEl = $('#hotList'); if (!listEl) return;
  hotRenderGen++; // 旧榜单迷你线填充一并作废
  listEl.dataset.market = homeMarket;
  listEl.setAttribute('aria-busy', 'true');
  listEl.innerHTML = Array.from({ length: 8 }, () =>
    '<div class="hot-skel" aria-hidden="true"><i class="a"></i><i class="b"></i><i class="c"></i></div>').join('');
}
/* 热度加载失败收尾：屏上已有同市场真行（缓存秒出/后台刷新）时保留——那是当前
 * 市场数据，不算旧数据顶替；否则显示错误状态（与骨架可区分），主题/异动骨架
 * 收成隐藏空状态。调用方须先验 marketStillCurrent，旧轮次失败不碰新市场屏面。 */
function failHotLoad(e, background) {
  const listEl = $('#hotList'); if (!listEl) return;
  const hasCurrentRows = !!listEl.querySelector('.hot-row') && listEl.dataset.market === homeMarket;
  if (background && hasCurrentRows) return;
  if (!hasCurrentRows) {
    const tabsEl = $('#hotTabs');
    if (tabsEl && !tabsEl.querySelector('.subtab')) tabsEl.innerHTML = '';
    listEl.innerHTML = errorHTMLFor(e);
    markMarket(listEl, homeMarket);
    hideSkeletonThemeMover();
  }
}
/* 切分类：高亮与占位同步出；有 60 秒内缓存直接出榜单、后台刷新；无缓存先画骨架再拉 */
function switchHotCategory(key) {
  if (!key) return;
  const listEl = $('#hotList');
  if (key === hotKey && listEl && listEl.querySelector('.hot-row')) return; // 重复点同一分类不重复拉取
  hotKey = key;
  setHotTabActive(key);
  if (key === HOT_TAB_KEY) {
    // 热门 tab：按市场分 key 查缓存，命中秒出、后台刷新报价；未命中先画骨架再拉
    const cached = getHotCatCached(hotCacheKey());
    if (cached) {
      paintHotData(cached);
      refreshHotTab(true);
    } else {
      paintHotSkeletonForce();
      refreshHotTab(false);
    }
    ensureHotCategories().catch(() => {}); // 热门 tab 不拉榜单，分类另行保证
    return;
  }
  const cached = getHotCatCached(key);
  if (cached) {
    paintHotData(cached);
    refreshHotCategory(key, true);
  } else {
    paintHotSkeletonForce();
    refreshHotCategory(key, false);
  }
}
/* 拉取某分类榜单：成功后只在仍是当前分类时绘制；后台刷新失败不扰动屏幕 */
async function refreshHotCategory(reqKey, background) {
  // 拦截：'hot' 绝不能进 gethotrank——后端会对非 ib_ key 自动加 ib_ 前缀，会拼成 ib_hot
  if (reqKey === HOT_TAB_KEY) { refreshHotTab(background); return; }
  const gen = ++hotLoadGen;
  const mGen = marketGen, market = homeMarket;
  try {
    const data = await api('gethotrank', reqKey ? { key: reqKey } : {}, { ttl: 55000 });
    if (gen !== hotLoadGen) return; // 已有更新的请求，丢弃旧响应
    if (!marketStillCurrent(mGen, market)) return; // 已切市场：旧市场榜单不回写
    const effKey = data.selectedKey || reqKey;
    if (hotKey && effKey && effKey !== hotKey) return; // 用户已切到其他分类
    if (marketForSourceKey(effKey) && marketForSourceKey(effKey) !== market) return; // 分类不属当前市场
    hotData = data;
    if (effKey) setHotCatCache(effKey, data);
    if (data.categories && data.categories.length) hotCategories = data.categories;
    paintHotData(data);
    saveHotCache(data);
  } catch (e) {
    if (gen !== hotLoadGen) return;
    if (!marketStillCurrent(mGen, market)) return; // 旧市场失败不扰动新市场屏面
    failHotLoad(e, background);
    if (isRateLimitError(e) && !hotRetryTimer) {
      hotRetryTimer = setTimeout(() => { hotRetryTimer = null; if (hotKey && marketStillCurrent(mGen, market)) refreshHotCategory(hotKey, false); }, 30000);
    }
  }
}
/* 热门 tab 拉取：按当前市场取 HOT_SYMBOLS 固定名单，走 fetchQuotes/getquotes
 * 拉实时价格/涨跌幅填入行（无报价的行留空价，不编造占位），再走 paintHotData
 * 热门分支绘制；迷你线照常由 fillHotSparks 补当日分时线。绝不把 'hot' 传给
 * gethotrank，也不再拉任何源分类。成功后只在仍是热门 tab 时绘制；
 * 后台刷新失败不扰动屏幕。 */
async function refreshHotTab(background) {
  const gen = ++hotLoadGen;
  const mGen = marketGen, market = homeMarket;
  const syms = hotSymbolsForMarket();
  try {
    const quotes = await fetchQuotes(syms.map(s => s.symbol));
    if (gen !== hotLoadGen) return; // 已有更新的请求，丢弃旧响应
    if (!marketStillCurrent(mGen, market)) return; // 已切市场：旧名单报价不回写（防 market 标记与名单串味）
    if (hotKey !== HOT_TAB_KEY) return; // 用户已切到榜单分类
    const items = syms.map(s => {
      const q = quotes[s.symbol];
      return { symbol: s.symbol, name: s.name, lastDone: q ? (q.lastDone ?? '') : '', changeRate: q ? (q.changeRate ?? '') : '' };
    });
    const hot = { categories: hotCategories, items, selectedKey: HOT_TAB_KEY, market: homeMarket };
    hotData = hot;
    setHotCatCache(hotCacheKey(), hot);
    paintHotData(hot);
    saveHotCache(hot);
  } catch (e) {
    if (gen !== hotLoadGen) return;
    if (!marketStillCurrent(mGen, market)) return;
    failHotLoad(e, background);
    if (isRateLimitError(e) && !hotRetryTimer) {
      hotRetryTimer = setTimeout(() => { hotRetryTimer = null; if (hotKey === HOT_TAB_KEY && marketStillCurrent(mGen, market)) refreshHotTab(false); }, 30000);
    }
  }
}
/* 异动独立拉取：不阻塞榜单首绘；失败静默（卡片保留上次数据，不报错、不清屏）。
 * 在途去重 + api() 55 秒内存缓存，后端另有按市场 KV 缓存 60 秒，同一分钟内
 * 多次调用几乎不产生上游请求。 */
async function refreshMovers() {
  const gen = marketGen, market = homeMarket;
  // 在途去重只共享请求本身；每个调用方各自验轮次——切市场后新调用方等同一
  // 响应（异动本就三市场全量、渲染时按当前市场过滤），失败也由新轮次收尾，
  // 不会因旧轮次先返回而把新市场骨架晾在屏上。
  if (!moversPromise) {
    moversPromise = (async () => {
      try { return await api('getmovers', {}, { ttl: 55000 }); }
      finally { moversPromise = null; }
    })();
  }
  try {
    const data = await moversPromise;
    if (!marketStillCurrent(gen, market)) return; // 已切走：由新轮次的调用方渲染
    lastMovers = data.movers || [];
    renderMovers(lastMovers);
    if (hotData && hotDataMatchesSelection(hotData)) saveHotCache(hotData); // SWR 缓存里的异动随之刷新
  } catch (e) {
    if (!marketStillCurrent(gen, market)) return;
    // 失败：屏上已有同市场异动行则保留（同市场数据）；还在骨架/旧标记则收成
    // 隐藏空状态，绝不让旧市场异动在新选中态下顶替
    const listEl = $('#moverList');
    const hasCurrentRows = listEl && listEl.querySelector('.mover-row') && listEl.dataset.market === homeMarket;
    if (!hasCurrentRows) hideSkeletonThemeMover();
    const card = $('#moverCard');
    if (!hasCurrentRows && card && listEl && listEl.dataset.market !== homeMarket) {
      card.hidden = true; listEl.innerHTML = ''; listEl.dataset.market = homeMarket; listEl.removeAttribute('aria-busy');
    }
  }
}
function paintHotSkeleton() {
  const tabsEl = $('#hotTabs'), listEl = $('#hotList');
  if (tabsEl && !tabsEl.querySelector('.subtab') && !tabsEl.querySelector('.skel-pill')) {
    tabsEl.innerHTML = '<span class="skel-pill" aria-hidden="true"></span><span class="skel-pill" aria-hidden="true"></span><span class="skel-pill" aria-hidden="true"></span><span class="skel-pill" aria-hidden="true"></span>';
  }
  if (listEl && !listEl.querySelector('.hot-row') && !listEl.querySelector('.hot-skel')) {
    listEl.innerHTML = Array.from({ length: 8 }, () =>
      '<div class="hot-skel" aria-hidden="true"><i class="a"></i><i class="b"></i><i class="c"></i></div>').join('');
  }
}
/* 分类行：热门股票伪 Tab 排在最前，与 ib_* 分类 key 互斥 */
function paintHotTabs(tabsEl, cats, marketCats) {
  const showCats = marketCats; // 本市场分类未到时只留热门股票，绝不拿别市场分类药丸顶替
  tabsEl.innerHTML = '<button class="subtab' + (hotKey === HOT_TAB_KEY ? ' on' : '') + '" data-key="' + HOT_TAB_KEY + '">热门股票</button>' +
    showCats.map(c =>
      '<button class="subtab' + (c.key === hotKey ? ' on' : '') + '" data-key="' + esc(c.key) + '">' + esc(c.label) + '</button>').join('');
  $$('.subtab', tabsEl).forEach(b => b.addEventListener('click', () => switchHotCategory(b.dataset.key)));
}
/* 榜单/分类/异动/主题一次绘出：缓存与新数据共用同一入口 */
function paintHotData(data) {
  const tabsEl = $('#hotTabs'), listEl = $('#hotList');
  if (!listEl) return;
  // 分类同步：带 categories 的数据（榜单响应 / SWR 缓存）即同步到 hotCategories，
  // 热门固定名单数据本身 categories 可能为空时，复用已同步的分类画页签。
  if (data.categories && data.categories.length) hotCategories = data.categories;
  const cats = hotCategories;
  const mk = homeMarket === 'A' ? 'cn' : homeMarket.toLowerCase();
  const marketCats = cats.filter(c => c.key.endsWith('-' + mk));
  // 数据所属市场与当前选中不符（旧缓存/乱序响应/分类未同步时的回落）：一律不画
  // 旧行/旧主题/旧异动，先骨架再拉当前市场。旧代码在 marketCats 为空时回落
  // 分支不触发、会把旧市场行直接画出来（paintHotData fallback 已知问题）。
  const dataMarket = hotDataMarket(data);
  if (dataMarket && dataMarket !== homeMarket) {
    if (tabsEl) paintHotTabs(tabsEl, cats, marketCats);
    paintHotSkeletonForce();
    paintThemeSkeleton();
    paintMoverSkeleton();
    if (hotKey === HOT_TAB_KEY) refreshHotTab(false);
    else if (marketCats.length) {
      hotKey = marketCats[0].key;
      if (tabsEl) paintHotTabs(tabsEl, cats, marketCats);
      refreshHotCategory(hotKey, false);
    } else {
      hotKey = HOT_TAB_KEY;
      if (tabsEl) paintHotTabs(tabsEl, cats, marketCats);
      refreshHotTab(false);
    }
    return;
  }
  // 热门 tab 分支（须在市场回落之前）：渲染热门股伪 Tab + 固定名单行，不碰榜单分类行
  if (hotKey === HOT_TAB_KEY || data.selectedKey === HOT_TAB_KEY) {
    hotKey = HOT_TAB_KEY;
    // 数据与当前市场不符（如切市场后旧缓存）：不画旧市场行，画骨架并拉新市场固定名单
    if (hotDataMarket(data) && hotDataMarket(data) !== homeMarket) {
      if (tabsEl) paintHotTabs(tabsEl, cats, marketCats);
      paintHotSkeletonForce();
      refreshHotTab(false);
      return;
    }
    if (tabsEl) paintHotTabs(tabsEl, cats, marketCats);
    const items = (data.items || []).slice(0, 20);
    window.__hotNames = items.map(i => ({ symbol: i.symbol, name: i.name }));
    renderHotRows(items);
    markMarket(listEl, homeMarket);
    // 榜单响应不再带 movers（已拆到 getmovers）：有则更新，无则沿用上次异动，不隐藏卡片
    if (data.movers && data.movers.length) lastMovers = data.movers;
    renderMovers(lastMovers);
    renderThemes(items);
    return;
  }
  let sel = data.selectedKey || (marketCats[0] && marketCats[0].key) || (cats[0] && cats[0].key);
  // 缓存的 selectedKey 可能属于上次的市场：与当前市场不符时回落到本市场首个分类，
  // 并同步更新 hotKey（旧代码只改局部 sel，Tab 高亮与 hotKey 仍指旧分类，且会把
  // 旧市场行画出来——与已知 open item“paintHotData market fallback 可短暂渲染
  // 旧市场行”同一根因）。回落时不画旧数据：画骨架并拉本市场分类。
  if (marketCats.length && sel && !sel.endsWith('-' + mk)) {
    hotKey = sel = marketCats[0].key;
    if (tabsEl) paintHotTabs(tabsEl, cats, marketCats);
    paintHotSkeletonForce();
    refreshHotCategory(sel, false);
    return;
  }
  if (sel) hotKey = sel;
  if (tabsEl) paintHotTabs(tabsEl, cats, marketCats);
  const items = (data.items || []).slice(0, 20);
  window.__hotNames = items.map(i => ({ symbol: i.symbol, name: i.name }));
  renderHotRows(items);
  markMarket(listEl, homeMarket);
  // 榜单响应不再带 movers（已拆到 getmovers）：有则更新，无则沿用上次异动，不隐藏卡片
  if (data.movers && data.movers.length) lastMovers = data.movers;
  renderMovers(lastMovers);
  renderThemes(items);
}
async function loadHotSection() {
  const listEl = $('#hotList');
  if (!listEl) return;
  // 1) 初进：默认热门股票，先画骨架占位。缓存守卫：单槽缓存只有“缓存的就是热门
  //    tab 且市场一致”时才秒出（hotCacheUsable）；缓存是旧榜单分类、或市场不符时
  //    不直接渲染旧榜单，先画骨架直接拉取。
  if (!hotData) {
    // 立即出骨架占位：分类药丸 + 榜单行，首屏不再整块空白等上游
    paintHotSkeleton();
    const cached = loadHotCache();
    if (cached && hotCacheUsable(cached)) {
      paintHotData(cached);
      setHotCatCache(hotCacheKey(cached.market || hotDataMarket(cached)), cached);
    }
    if (hotKey === HOT_TAB_KEY) refreshHotTab(false);
    else refreshHotCategory(hotKey, false);
    if (hotKey === HOT_TAB_KEY) ensureHotCategories().catch(() => {}); // 页签分类另行保证
    refreshMovers(); // 与榜单并行：异动不阻塞榜单首绘
    return;
  }
  // 2) 定时刷新 / 路由重建 / 切市场：热门 tab 先看按市场分 key 的缓存、再看当前热度
  //    数据，选中项与市场都匹配才画出来后台刷新；否则画骨架直接拉取，不把旧市场行留在屏上
  const hasRows = !!listEl.querySelector('.hot-row') && listEl.dataset.market === homeMarket;
  if (!hasRows && listEl.querySelector('.hot-row')) {
    // 防御：屏上行不属当前市场（任何路径漏清）——立即骨架，主题/异动同步清
    paintHotSkeletonForce(); paintThemeSkeleton(); paintMoverSkeleton();
  }
  if (hotKey === HOT_TAB_KEY) {
    const cached = getHotCatCached(hotCacheKey());
    if (!hasRows) {
      if (cached) paintHotData(cached);
      else if (hotDataMatchesSelection(hotData)) paintHotData(hotData);
      else paintHotSkeleton();
    }
    refreshHotTab(hasRows || !!cached || hotDataMatchesSelection(hotData));
    ensureHotCategories().catch(() => {}); // 页签分类另行保证
    refreshMovers(); // 与榜单并行：异动不阻塞榜单刷新
    return;
  }
  // 榜单分类：榜单在屏且 60 秒内有分类缓存时后台静默刷新，否则拉取
  // （旧榜单保留在屏；空屏时先画骨架，不留空白等上游）
  if (!hasRows) paintHotSkeleton();
  refreshHotCategory(hotKey, hasRows && !!getHotCatCached(hotKey));
  refreshMovers(); // 与榜单并行：异动不阻塞榜单刷新
}
function renderHotRows(items) {
  const listEl = $('#hotList'); if (!listEl) return;
  if (!items.length) { listEl.innerHTML = '<div class="muted small" style="padding:16px">热榜暂无数据（接口返回为空）</div>'; return; }
  const gen = ++hotRenderGen;
  // 行先出：名次/名称/代码/价格/涨跌幅立即渲染，不等迷你线
  listEl.innerHTML = items.map((it, idx) => {
    const chg = num(it.changeRate);
    return '<div class="hot-row stagger-in" style="--i:' + Math.min(idx, 20) + '" data-symbol="' + esc(it.symbol) + '">' +
      '<div class="hr-rank num' + (idx < 3 ? ' top' : '') + '">' + (idx + 1) + '</div>' +
      '<div class="hr-name"><div class="n">' + esc(it.name || it.symbol) + '</div><div class="c ' + marketClass(it.symbol) + '">' + esc(it.symbol) + '</div></div>' +
      '<div class="hr-spark"></div>' +
      '<div class="hr-price"><div class="p num">' + esc(fmtNum(it.lastDone) || '') + '</div>' +
      '<div class="r num ' + chgClass(chg) + '">' + (chg != null ? (chg > 0 ? '+' : '') + chg.toFixed(2) + '%' : '') + '</div></div></div>';
  }).join('');
  $$('.hot-row', listEl).forEach(el => el.addEventListener('click', () => location.hash = '#/stock/' + encodeURIComponent(el.dataset.symbol)));
  // 迷你线后补：到后按行填入，不阻塞榜单首绘
  fillHotSparks(items, gen);
}
async function fillHotSparks(items, gen) {
  let sparks = {};
  try { sparks = await fetchSparklines(items.map(i => i.symbol), true); } catch (e) { /* 无分时数据留空 */ }
  if (gen !== hotRenderGen) return; // 已重渲染，丢弃旧填充
  const listEl = $('#hotList'); if (!listEl) return;
  $$('.hot-row', listEl).forEach(row => {
    const sp = sparks[row.dataset.symbol];
    if (!sp || !sp.points || sp.points.length <= 1) return;
    const cell = row.querySelector('.hr-spark');
    if (cell) cell.innerHTML = sparkSVG(sp.points, sp.prevClose, 120, 34);
  });
}
function renderMovers(movers) {
  const card = $('#moverCard'), listEl = $('#moverList'), sumEl = $('#moverSummary');
  if (!card || !listEl) return;
  const mk = homeMarket === 'A' ? 'CN' : homeMarket;
  const valid = movers.filter(m => m.symbol); // 剔除 symbol 为空的空壳
  const mine = valid.filter(m => marketOf(m.symbol) === mk || (mk === 'CN' && (marketOf(m.symbol) === 'SH' || marketOf(m.symbol) === 'SZ')));
  const show = mine; // 不再用全量回退：本市场无异动时隐藏卡片，不渲染空行
  if (!show.length) {
    card.hidden = true; listEl.innerHTML = ''; // 清掉旧市场行 DOM，不留隐藏的串味数据
    if (sumEl) sumEl.textContent = '';
    listEl.dataset.market = homeMarket; listEl.removeAttribute('aria-busy');
    return;
  }
  card.hidden = false;
  listEl.innerHTML = show.slice(0, 15).map(m => {
    const chg = num(m.changeRate);
    return '<div class="mover-row"><div class="mv-top"><span><strong>' + esc(m.name || m.symbol) + '</strong> <span class="muted small">' + esc(m.symbol) + '</span></span>' +
      '<span class="num ' + chgClass(chg) + '">' + (chg != null ? (chg > 0 ? '+' : '') + chg.toFixed(2) + '%' : '') + '</span></div>' +
      (m.reason ? '<div class="mv-reason">' + esc(m.reason) + (m.timestamp ? ' · ' + esc(hhmm(m.timestamp)) : '') + '</div>' : '') +
      (m.newsTitle ? '<div class="mv-news"><a href="' + esc(m.newsUrl || '#') + '" target="_blank" rel="noopener">' + esc(m.newsTitle) + '</a></div>' : '') +
      '</div>';
  }).join('');
  markMarket(listEl, homeMarket);
  const upN = show.filter(m => num(m.changeRate) > 0).length;
  if (sumEl) sumEl.textContent = '当日异动 ' + show.length + ' 条 · 上涨 ' + upN + ' 条 · 下跌 ' + (show.length - upN) + ' 条';
}
async function renderThemes(items) {
  const card = $('#themeCard'), grid = $('#themeGrid');
  if (!card || !grid) return;
  if (!items.length) {
    // 无当前市场篮子：隐藏空状态并清旧 DOM（旧代码直接 return，旧市场主题一直留屏）
    card.hidden = true; grid.innerHTML = '';
    grid.dataset.market = homeMarket; grid.removeAttribute('aria-busy');
    return;
  }
  const groups = {};
  items.forEach(it => { const t = themeOf(it.name || ''); (groups[t] = groups[t] || []).push(it); });
  const entries = Object.entries(groups).sort((a, b) => b[1].length - a[1].length).slice(0, 6);
  if (!entries.length) { card.hidden = true; return; }
  card.hidden = false;
  // 2026-12-11：篮子 ≤2 个时用两列铺满整行，不留第三列死白；≥3 个恢复三列
  grid.classList.toggle('grid-2', entries.length <= 2);
  grid.classList.toggle('grid-3', entries.length > 2);
  grid.innerHTML = entries.map(([theme, list]) => {
    const avg = list.reduce((s, it) => s + (num(it.changeRate) || 0), 0) / list.length;
    return '<div class="card theme-card" style="margin-bottom:0"><div class="th-name">' + esc(theme) + '</div>' +
      '<div class="th-meta">' + list.length + ' 只热门股 · 平均涨跌幅 <span class="num ' + chgClass(avg) + '">' + (avg > 0 ? '+' : '') + avg.toFixed(2) + '%</span></div>' +
      '<div class="small muted" style="margin-top:6px">' + list.slice(0, 4).map(i => esc(i.name || i.symbol)).join('、') + '</div></div>';
  }).join('');
  markMarket(grid, homeMarket);
}

/* ================= 财经日历页 ================= */
const CAL_TYPES = [
  { key: 'report', label: '财报' }, { key: 'dividend', label: '分红' },
  { key: 'split', label: '拆股' }, { key: 'ipo', label: '新股' },
  { key: 'macrodata', label: '宏观数据' }, { key: 'closed', label: '休市' },
  { key: 'meeting', label: '股东大会' }, { key: 'merge', label: '并购' }
];
// 上游 event_type 别名 -> 规范类型（实测 2026-12-10：财报事件的 event_type 为 "financial"）。
const CAL_TYPE_ALIASES = { financial: 'report' };
let calRange = '7d', calTypes = new Set(CAL_TYPES.map(t => t.key));
let calEvents = [];
let calSelected = null;    // 详情区当前选中日期 'YYYY-MM-DD'
let calUserPicked = false; // 本轮加载内用户是否手动选过日期（渐进重绘时保留其选择）
let calLoadGen = 0;        // 加载轮次：切换范围/分类后旧轮结果不再回写
let calView = null;        // 当前网格视图 {range,date,dateEnd,byDate}，供 resize 重绘
let calLastLimit = null;   // 上次渲染的格子标题条数（resize 跨档才重绘）
let calResizeBound = false;

/* ---- 日历格子纯逻辑（test/calendar-grid.mjs 抽取验证） ---- */
function calStarClass(star) { // 星级 -> 圆点标记颜色 class（3红/2黄/1蓝/0灰，见 styles.css --star-*）
  const s = Math.round(num(star) || 0);
  return 'star-' + Math.max(0, Math.min(3, s));
}
function calSortEvents(evs) {
  // 重要度降序（格子标题与详情完整列表共用）：星级 3→2→1→0，同星级
  // 时间升序，时间相同再按类型/名称稳定排序（不改原数组）。高星级宏观
  // 事件排最前，0 星分红等沉底；不按类型分组、不纯按时间。
  return (evs || []).slice().sort((a, b) =>
    ((num(b.star) || 0) - (num(a.star) || 0)) ||
    ((num(a.datetime) || 0) - (num(b.datetime) || 0)) ||
    String(a.type || '').localeCompare(String(b.type || '')) ||
    calEventTitle(a).localeCompare(calEventTitle(b)));
}
function calYmdAdd(ymdStr, offset) { // 'YYYY-MM-DD' 纯日历加减（UTC 归一，跨月/跨年正确）
  const p = String(ymdStr).split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + offset)).toISOString().slice(0, 10);
}
function calWeekdayMon(ymdStr) { // 0=周一 … 6=周日
  const p = String(ymdStr).split('-').map(Number);
  return (new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay() + 6) % 7;
}
function calGridDates(range, date, dateEnd) {
  // 格子序列 [{date:'YYYY-MM-DD'|null, inRange:bool}]，周一为第一列。
  // today：包含今天的整周一行，仅今天 inRange（其余淡显不可选）；
  // 7d/30d：首日按星期前导空格对齐，范围内每天一格（含无事件日）。
  if (range === 'today') {
    const mon = calYmdAdd(date, -calWeekdayMon(date));
    return [0, 1, 2, 3, 4, 5, 6].map(i => {
      const d = calYmdAdd(mon, i);
      return { date: d, inRange: d === date };
    });
  }
  const cells = [];
  for (let i = 0; i < calWeekdayMon(date); i++) cells.push({ date: null, inRange: false });
  for (let d = date; ; d = calYmdAdd(d, 1)) {
    cells.push({ date: d, inRange: true });
    if (d === dateEnd) break;
  }
  return cells;
}
function calTitleLimit(width) { // 格子内标题条数：>900 显示 5，601–900 显示 3，≤600 显示 0（只显示圆点列）
  if (width > 900) return 5;
  if (width > 600) return 3;
  return 0;
}
function calGroupByDate(events, typeSet) { // 按日期分组；typeSet 给定时只保留所选分类
  const byDate = {};
  (events || []).forEach(ev => {
    const canon = CAL_TYPE_ALIASES[ev.type] || ev.type;
    if (typeSet && !typeSet.has(canon)) return;
    if (!ev.date) return;
    (byDate[ev.date] = byDate[ev.date] || []).push(ev);
  });
  return byDate;
}
function calDefaultSelected(range, date, dateEnd, byDate) {
  // 今天（范围起始日）已有数据 -> 今天；否则范围内第一个有事件日；都没有 -> 今天（空详情）
  if (byDate[date] && byDate[date].length) return date;
  const cells = calGridDates(range, date, dateEnd);
  for (const c of cells) {
    if (c.inRange && c.date && byDate[c.date] && byDate[c.date].length) return c.date;
  }
  return date;
}
function calResolveSelected(current, userPicked, range, date, dateEnd, byDate) {
  // 用户已选且仍在范围内 -> 保留；否则回落默认选中（切换范围/分类后 userPicked 已重置）
  if (userPicked && current) {
    const ok = calGridDates(range, date, dateEnd).some(c => c.inRange && c.date === current);
    if (ok) return current;
  }
  return calDefaultSelected(range, date, dateEnd, byDate);
}
function calEventTitle(ev) { return ev.name || ev.content || ev.symbol || ev.market || ''; }
function calLegendHTML() {
  // 星级圆点配色（2026-12-14 确认）：红=3星、黄=2星、蓝=1星、
  // 灰=普通（0 星）；色值见 styles.css --star-*。
  return '<div class="cal-legend"><span>圆点颜色表示重要程度（星级）：</span>' +
    '<span class="cal-legend-item"><i class="cal-dot star-3"></i>红=3星</span>' +
    '<span class="cal-legend-item"><i class="cal-dot star-2"></i>黄=2星</span>' +
    '<span class="cal-legend-item"><i class="cal-dot star-1"></i>蓝=1星</span>' +
    '<span class="cal-legend-item"><i class="cal-dot star-0"></i>灰=普通</span></div>';
}
function calCellHTML(cell, evs, opts) {
  const o = opts || {};
  if (!cell.date) return '<div class="cal-cell blank" aria-hidden="true"></div>';
  const day = Number(cell.date.slice(8, 10));
  // 首格与每月 1 日标注月份，30 天范围跨月时不混淆
  const monthTag = (day === 1 || o.first)
    ? '<span class="cal-month">' + Number(cell.date.slice(5, 7)) + '月</span>' : '';
  if (!cell.inRange) { // 范围外（如“今天”整周行里的其他天）：日期淡显、不可选
    return '<div class="cal-cell muted" aria-hidden="true"><span class="cal-cell-head">' + monthTag +
      '<span class="cal-day num">' + day + '</span></span></div>';
  }
  const list = calSortEvents(evs || []);
  const limit = o.limit == null ? 5 : o.limit;
  let items = '';
  if (limit > 0) {
    items = list.slice(0, limit).map(ev =>
      '<span class="cal-item"><i class="cal-dot ' + calStarClass(ev.star) + '"></i>' +
      '<span class="cal-item-title">' + esc(calEventTitle(ev)) + '</span></span>').join('');
    if (list.length > limit) items += '<span class="cal-more">+' + (list.length - limit) + ' 项</span>';
  } else if (list.length) { // 窄屏：不显示标题，只显示最多 6 个圆点
    items = '<span class="cal-dots">' + list.slice(0, 6).map(ev =>
      '<i class="cal-dot ' + calStarClass(ev.star) + '"></i>').join('') + '</span>';
  }
  const isToday = cell.date === o.today;
  const selected = cell.date === o.selected;
  return '<button type="button" class="cal-cell' + (isToday ? ' today' : '') + (selected ? ' selected' : '') +
    '" data-date="' + cell.date + '" aria-pressed="' + (selected ? 'true' : 'false') +
    '" aria-label="' + cell.date + ' ' + WEEK_CN[(calWeekdayMon(cell.date) + 1) % 7] + '，共' + list.length + '项">' +
    '<span class="cal-cell-head">' + monthTag + '<span class="cal-day num">' + day + '</span>' +
    (isToday ? '<span class="cal-today-tag">今天</span>' : '') +
    (list.length ? '<span class="cal-count num">' + list.length + '项</span>' : '') + '</span>' +
    (items ? '<span class="cal-items">' + items + '</span>' : '') + '</button>';
}
function calGridHTML(range, date, dateEnd, byDate, selected, limit) {
  // date 为范围起始日，即北京时间的今天（calDateRange 语义），据此标“今天”
  const cells = calGridDates(range, date, dateEnd);
  let firstDated = true;
  const cellHTML = cells.map(c => {
    const first = firstDated && !!c.date;
    if (c.date) firstDated = false;
    return calCellHTML(c, c.date ? byDate[c.date] : null,
      { today: date, selected: selected, limit: limit, first: first });
  }).join('');
  return '<div class="cal-week" aria-hidden="true">' +
    ['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map(w => '<span>' + w + '</span>').join('') + '</div>' +
    '<div class="cal-grid range-' + range + '">' + cellHTML + '</div>';
}
function calDetailHTML(dateYmd, evs) {
  const list = calSortEvents(evs || []);
  const wd = WEEK_CN[(calWeekdayMon(dateYmd) + 1) % 7];
  const starSum = [3, 2, 1].map(s => {
    const n = list.filter(ev => Math.round(num(ev.star) || 0) === s).length;
    return n ? '<span class="cal-legend-item"><i class="cal-dot star-' + s + '"></i>' + s + '星' + n + '项</span>' : '';
  }).join('');
  const head = '<div class="cal-detail-head"><h3>' + dateYmd + ' ' + wd + ' · 共' + list.length + '项</h3>' +
    (starSum ? '<span class="cal-star-sum">' + starSum + '</span>' : '') + '</div>';
  if (!list.length) return head + '<div class="muted small" style="padding:12px 2px">该日暂无日历事件</div>';
  return head + '<div class="cal-scroll" id="calDetailScroll">' +
    list.map((ev, i) => calRowHTML(ev, i)).join('') + '</div>';
}

async function renderCalendar(app) {
  app.innerHTML =
    '<div class="page-head"><h1>财经日历</h1><span class="subtitle">财经日历与全球市场事件</span></div>' +
    '<section class="card"><div class="chip-row" id="calRangeRow" style="margin-bottom:12px">' +
    [['today', '今天'], ['7d', '未来 7 天'], ['30d', '未来 30 天']].map(r =>
      '<button class="chip' + (calRange === r[0] ? ' on' : '') + '" data-r="' + r[0] + '">' + r[1] + '</button>').join('') +
    '<span class="right note" id="calRangeLabel" style="margin-left:auto"></span></div>' +
    '<div class="chip-row" id="calTypeRow">' +
    CAL_TYPES.map(t => '<button class="chip' + (calTypes.has(t.key) ? ' on' : '') + '" data-t="' + t.key + '">' + t.label + '</button>').join('') +
    '</div><div id="calWarn" class="note" style="margin-top:10px" hidden>至少选择一种事件类型</div>' +
    '<div id="calBody" style="margin-top:12px"></div></section>';
  $$('#calRangeRow .chip').forEach(b => b.addEventListener('click', () => {
    calRange = b.dataset.r;
    $$('#calRangeRow .chip').forEach(x => x.classList.toggle('on', x === b));
    loadCalendar();
  }));
  $$('#calTypeRow .chip').forEach(b => b.addEventListener('click', () => {
    const t = b.dataset.t;
    if (calTypes.has(t)) calTypes.delete(t); else calTypes.add(t);
    b.classList.toggle('on', calTypes.has(t));
    loadCalendar();
  }));
  bindCalResize();
  await loadCalendar();
}
function calDateRange(now) {
  // 起始日一律北京时间（见 beijingYmd）：与浏览器本地时区、顶栏时钟显示
  // 时区无关；now 仅供回归测试注入时刻，页面调用不传。
  const base = now || new Date();
  if (calRange === 'today') return { date: beijingYmd(base, 0), dateEnd: beijingYmd(base, 0) };
  if (calRange === '7d') return { date: beijingYmd(base, 0), dateEnd: beijingYmd(base, 7) };
  return { date: beijingYmd(base, 0), dateEnd: beijingYmd(base, 30) };
}
function calCurrentLimit() { // 按视口宽度档位决定格子标题条数（与 CSS 断点一致）
  if (window.matchMedia('(max-width: 600px)').matches) return calTitleLimit(600);
  if (window.matchMedia('(max-width: 900px)').matches) return calTitleLimit(900);
  return calTitleLimit(901);
}
function bindCalResize() {
  if (calResizeBound) return;
  calResizeBound = true;
  window.addEventListener('resize', () => {
    if (!$('#calGrid') || !calView) return; // 不在日历页时不做事
    if (calCurrentLimit() === calLastLimit) return; // 只在跨档时重绘网格
    paintCalGrid();
  });
}
function paintCalGrid() {
  const grid = $('#calGrid');
  if (!grid || !calView) return;
  const limit = calCurrentLimit();
  calLastLimit = limit;
  // 渐进重绘不丢键盘焦点：记住当前聚焦的格子日期，重绘后恢复
  const active = document.activeElement;
  const activeDate = active && grid.contains(active) && active.dataset ? active.dataset.date : null;
  grid.innerHTML = calGridHTML(calView.range, calView.date, calView.dateEnd, calView.byDate, calSelected, limit);
  if (activeDate) {
    const el = grid.querySelector('[data-date="' + activeDate + '"]');
    if (el) el.focus({ preventScroll: true });
  }
}
function paintCalDetail(keepScroll) {
  const box = $('#calDetail');
  if (!box || !calView || !calSelected) return;
  const prev = $('#calDetailScroll');
  const top = keepScroll && prev ? prev.scrollTop : 0; // 渐进重绘保留详情滚动位置
  box.innerHTML = calDetailHTML(calSelected, calView.byDate[calSelected] || []);
  const sc = $('#calDetailScroll');
  if (sc && top) sc.scrollTop = top;
}
function paintCal(keepScroll) { paintCalGrid(); paintCalDetail(keepScroll); }
async function loadCalendar() {
  const body = $('#calBody'), warn = $('#calWarn'), label = $('#calRangeLabel');
  if (!body) return;
  const gen = ++calLoadGen;
  const range = calRange;
  const { date, dateEnd } = calDateRange();
  if (label) label.textContent = date + ' 至 ' + dateEnd;
  calUserPicked = false; calSelected = null; // 切换范围/分类后重置为默认选中
  if (calTypes.size === 0) {
    if (warn) warn.hidden = false;
    body.innerHTML = ''; calView = null;
    return;
  }
  if (warn) warn.hidden = true;
  const typeSet = new Set(calTypes); // 快照：加载中途用户改选类型时不影响本次收尾判断
  // 逐类型会话缓存（2026-12-14）：已加载类型直接用缓存、只请求缺失类型；
  // 分类取消/恢复只做本地过滤重绘（calGroupByDate 的 typeSet），不重新
  // 请求——恢复分红不再撞后端残缺快照丢数。全局刷新 bustCache() 清缓存。
  const cacheKeyOf = (type) => date + '|' + dateEnd + '|' + type;
  const allEvents = [];
  const missingTypes = [];
  for (const t of CAL_TYPES) {
    if (!typeSet.has(t.key)) continue;
    const hit = calTypeCache.get(cacheKeyOf(t.key));
    if (hit) allEvents.push(...hit);
    else missingTypes.push(t.key);
  }
  // 同范围重绘（分类切换/恢复）保留现有网格 DOM，不清空成“只剩 1 项”的
  // 中间态；范围变化才重建骨架。有请求在途时网格半透明 + #calMsg 显示
  // “加载中…（已到 X/N 类）”，全部 settle 后清除。
  const reuseDom = !!(calView && calView.range === range && calView.date === date &&
    calView.dateEnd === dateEnd && $('#calGrid') && $('#calDetail') && $('#calMsg'));
  calView = { range: range, date: date, dateEnd: dateEnd, byDate: {} };
  calSelected = calResolveSelected(null, false, range, date, dateEnd, calView.byDate);
  if (!reuseDom) {
    body.innerHTML = calLegendHTML() + '<div id="calGrid"></div>' +
      '<div class="cal-detail" id="calDetail"></div><div class="cal-msg" id="calMsg"></div>';
    $('#calGrid').addEventListener('click', (e) => {
      const cell = e.target.closest ? e.target.closest('.cal-cell[data-date]') : null;
      if (!cell || !calView) return;
      calSelected = cell.dataset.date;
      calUserPicked = true;
      paintCal(false); // 换日查看详情，滚动回顶部
    });
  }
  const isEmptyEvent = (ev) => {
    const blank = (v) => v == null || String(v).trim() === '';
    return blank(ev.name) && blank(ev.content) && blank(ev.symbol) && !(ev.kv && ev.kv.length);
  };
  let settled = 0, firstError = null; const failedTypes = [];
  const totalCalls = missingTypes.length;
  const paint = () => {
    if (gen !== calLoadGen || !$('#calGrid')) return; // 已切换范围/分类或已离开日历页
    calView.byDate = calGroupByDate(allEvents, typeSet);
    calSelected = calResolveSelected(calSelected, calUserPicked, range, date, dateEnd, calView.byDate);
    calEvents = allEvents.slice();
    searchCache.calendar = calEvents;
    paintCal(true); // 只重绘网格/详情，绝不触碰 #calMsg（加载/失败提示不被覆盖）
  };
  const setDim = (dim) => {
    for (const sel of ['#calGrid', '#calDetail']) {
      const el = $(sel);
      if (el && el.style) el.style.opacity = dim ? '0.55' : '';
    }
  };
  const showLoading = () => {
    if (gen !== calLoadGen) return;
    const msg = $('#calMsg');
    if (msg) msg.innerHTML = '<div class="muted small" style="padding:8px 2px">加载中…（已到 ' +
      settled + '/' + totalCalls + ' 类）</div>';
  };
  const finish = () => {
    if (gen !== calLoadGen || !$('#calGrid')) return;
    setDim(false);
    paint();
    const msg = $('#calMsg');
    if (!msg) return;
    if (!allEvents.length) {
      msg.innerHTML = firstError
        ? '<div class="err">加载失败：' + esc(formatError(firstError)) + '</div>'
        : '<div class="muted small" style="padding:16px">本时段暂无日历事件</div>';
    } else if (failedTypes.length) {
      // 部分类型失败不吞错：数据照常显示，并注明缺失的类型（失败类型未入
      // 会话缓存，下次切回/刷新会重试；本提示在全部 settle 后写入，后续
      // paint 不触碰 #calMsg，不会被覆盖掉）
      const failedLabels = failedTypes.map(t => (CAL_TYPES.find(x => x.key === t) || {}).label || t).join('、');
      msg.innerHTML = '<div class="err">部分类型加载失败（' + esc(failedLabels) + '），已显示其余类型</div>';
    } else {
      msg.innerHTML = '';
    }
  };
  paint(); // 先用缓存数据（或空网格）出图，缺失类型到达后渐进填充
  if (!missingTypes.length) { finish(); return; } // 全命中缓存：本地重绘，无请求无加载指示
  setDim(true);
  showLoading();
  // 301101 约束：每种类型单独请求（后端仍按类型分别向上游取数，绝不合并）；
  // 缺失类型并行发出，先到先渲染，不必等最慢的类型。
  const fetchOne = async (type) => {
    try {
      const data = await api('getfinancecalendar', { date, dateEnd, types: [type] }, { ttl: 55000 });
      const evs = [];
      (data.groups || []).forEach(g => {
        (g.events || []).forEach(ev => {
          if (isEmptyEvent(ev)) return; // 全空事件丢弃，不计入“共 N 项”
          const d = ev.date || g.date;
          // 类型归一化：别名映射到规范类型，未知类型归到本次请求的类型，
          // 保证分类筛选（calGroupByDate）只留下所选类型
          const canon = CAL_TYPE_ALIASES[ev.type] || ev.type;
          const evType = CAL_TYPES.some(t => t.key === canon) ? canon : type;
          evs.push({ ...ev, date: d, type: evType });
        });
      });
      // 即使本轮已被切换取代，取回的数据对该范围/类型仍有效，入会话缓存
      // 供切回时直接用；只有仍是当前轮次才并入本轮渲染。
      calTypeCache.set(cacheKeyOf(type), evs);
      if (gen === calLoadGen) { allEvents.push(...evs); paint(); }
    } catch (e) {
      if (gen === calLoadGen) {
        failedTypes.push(type);
        if (!firstError) firstError = e;
      }
    } finally {
      settled++;
      if (gen === calLoadGen && $('#calGrid')) {
        if (settled === totalCalls) finish();
        else showLoading(); // 更新已到 X/N，加载指示全程可见
      }
    }
  };
  await Promise.allSettled(missingTypes.map(fetchOne));
}
function calRowHTML(ev, idx) {
  // 上游 event_type 别名（后端已归一化，此处再兜底）：financial = 财报。
  // 未映射的英文原词不直接展示，无标签时隐藏该 tag。
  const canonType = CAL_TYPE_ALIASES[ev.type] || ev.type;
  const typeLabel = (CAL_TYPES.find(t => t.key === canonType) || {}).label || '';
  const title = calEventTitle(ev); // 防御：标题仍为空时回退到代码/市场，避免纯空行
  const kv = (ev.kv || []).filter(k => k.value != null && String(k.value).trim() !== '');
  let kvHTML = '';
  if (kv.length) {
    const pick = (re) => { const k = kv.find(x => x.key && re.test(x.key)); return k ? String(k.value) : null; };
    const hasKeys = kv.some(k => k.key);
    let prev, pred, ann;
    if (hasKeys) {
      prev = pick(/前|实际|上期|上次/); pred = pick(/预测|预期|预估/); ann = pick(/公告|公布|实际值|今值/);
      if (prev == null && pred == null && ann == null) {
        prev = kv[0] ? String(kv[0].value) : null;
        pred = kv[1] ? String(kv[1].value) : null;
        ann = kv[2] ? String(kv[2].value) : null;
      }
    } else {
      // 财报型 kv 无 key：按位置映射 前值(实际)/预测(预期)/公告
      const vals = kv.map(k => String(k.value));
      const joinVals = (arr) => arr.filter(v => v.trim() !== '').join(' / ') || null;
      prev = joinVals(vals.slice(0, 2));
      pred = joinVals(vals.slice(2, 4));
      ann = joinVals(vals.slice(4));
    }
    // 只显示有值的盒子：空的前值/预测/公告直接隐藏，列数随盒子数自适应，
    // 三个都空则不显示 kv 区，绝不出现占位符。上游无数据给 "--"，复合值
    // 如 "-- / --"、"-- / -- / 待公布 / 待公布" 是非空字符串，须按 " / "
    // 拆段剔除 "--"/空白段：剩余为空隐藏整盒，有剩余只显示剩余段拼接
    // （接口没有的数据不上页面，正常值原样）。
    const cleanVal = (v) => {
      if (v == null) return null;
      const parts = String(v).split(' / ').map(s => s.trim())
        .filter(s => s !== '' && s !== '--');
      return parts.length ? parts.join(' / ') : null;
    };
    const cells = [['前值', prev], ['预测', pred], ['公告', ann]]
      .map(c => [c[0], cleanVal(c[1])])
      .filter(c => c[1] != null);
    if (cells.length) {
      kvHTML = '<div class="cal-kv" style="grid-template-columns:repeat(' + cells.length + ',minmax(0,1fr))">' +
        cells.map(c => '<div class="kv-cell"><div class="k">' + c[0] + '</div><div class="v">' + esc(c[1]) + '</div></div>').join('') + '</div>';
    }
  }
  const sym = ev.symbol ? '<a href="#/stock/' + encodeURIComponent(ev.symbol) + '" class="' + marketClass(ev.symbol) + '">' + esc(ev.symbol) + '</a>' : '';
  const content = (ev.content && ev.name && ev.content !== ev.name) ? ev.content : '';
  const star = Math.round(num(ev.star) || 0);
  // 每条详情标题前一个星级圆点（0 星灰点也显示），与格子内一致
  const dotTitle = star > 0 ? '重要程度 ' + Math.min(3, star) + '星' : '普通';
  return '<div class="cal-row">' +
    (typeLabel ? '<span class="tag cal-type">' + esc(typeLabel) + '</span>' : '') +
    '<div class="cal-main"><div class="cal-title"><i class="cal-dot ' + calStarClass(star) +
    '" title="' + dotTitle + '"></i><span>' + esc(title) + (sym ? ' ' + sym : '') + '</span></div>' +
    (content ? '<div class="cal-sub">' + esc(content) + '</div>' : '') + kvHTML + '</div>' +
    '<div class="cal-right"><div class="cal-time num">' + esc(hhmm(ev.datetime)) + '</div>' +
    (ev.market ? '<span class="tag">' + esc(ev.market) + '</span>' : '') + '</div></div>';
}

/* ================= 资讯页 ================= */
async function renderNews(app) {
  app.innerHTML =
    '<div class="page-head"><h1>7×24 小时快讯</h1></div>' +
    '<div id="newsBody"><div class="card"><div class="muted small" style="padding:16px">加载中…</div></div></div>';
  const paint = () => {
    const body = $('#newsBody'); if (!body) return;
    if (!flashNewsLoaded) return; // 首次加载中，保持“加载中…”
    if (!flashNews.length) {
      body.innerHTML = flashNewsError ? errorHTMLFor(flashNewsError)
        : '<div class="muted small" style="padding:16px">快讯暂无数据</div>';
      return;
    }
    const top = flashNews.slice(0, 3), rest = flashNews.slice(3, 53);
    body.innerHTML =
      '<div class="flash-highlight">' + top.map(n =>
        '<article class="flash-hl" data-url="' + esc(n.url || '') + '">' +
        '<div><span class="tag key">重点</span> <span class="tiny muted">' + esc(flashSource(n)) + ' · 重点资讯</span></div>' +
        '<div class="fh-title">' + esc(n.title) + '</div>' +
        (n.description ? '<div class="fh-desc">' + esc(stripTags(n.description)) + '</div>' : '') +
        '<div class="fh-meta">' + esc(hhmm(n.publishedAt)) + (n.likesCount != null ? ' · 👍 ' + n.likesCount : '') + (n.commentsCount != null ? ' · 💬 ' + n.commentsCount : '') + '</div></article>'
      ).join('') + '</div>' +
      '<section class="card" style="padding:8px 16px"><div class="timeline">' +
      rest.map((n, idx) =>
        '<div class="tl-item stagger-in" style="--i:' + Math.min(idx, 20) + '"><div class="tl-time">' + esc(hhmm(n.publishedAt)) + '</div>' +
        '<div class="tl-body"><div class="tl-title" data-url="' + esc(n.url || '') + '">' + esc(n.title) + '</div>' +
        '<div class="tl-meta">' + (n.likesCount != null || n.commentsCount != null ? '评论 ' + (n.commentsCount || 0) + ' · 点赞 ' + (n.likesCount || 0) : '') + '</div></div></div>'
      ).join('') + '</div></section>';
    $$('[data-url]', body).forEach(el => el.addEventListener('click', () => openUrl(el.dataset.url)));
  };
  paint();
  if (!flashNews.length) { try { await loadFlashNews(60); } catch (e) { /* 保持提示 */ } paint(); }
  pageTimer = setInterval(async () => { await loadFlashNews(60); paint(); }, 60000);
}
function flashSource(n) {
  // 频道来源无法从单条区分，按标题关键词粗分；无法判断时不显示具体市场
  const t = (n.title || '') + (n.description || '');
  if (/恒生|港股|腾讯|阿里|美团/.test(t)) return '港股';
  if (/标普|美股|纳斯达克|苹果|英伟达|特斯拉/.test(t)) return '美股';
  if (/上证|A股|沪深|创业板/.test(t)) return 'A股';
  return '长桥资讯';
}
function stripTags(s) { return String(s || '').replace(/\[[^\]]*\]/g, '').replace(/<[^>]*>/g, ''); }

/* ================= 自选页 ================= */
let watchState = { groups: [], symbols: [], quotes: {}, sparks: {}, sparkErrors: new Set(), sort: { key: null, dir: 1 }, filter: '全部标的', selected: null, countReady: false };
async function renderWatchlist(app) {
  app.innerHTML =
    '<div class="watch-layout"><section class="card"><div class="card-head" style="gap:8px"><div class="chip-row" id="wlFilters" style="flex:1"></div>' +
    '<button class="btn" id="wlRefresh" title="刷新">↻ 刷新</button></div>' +
    '<div id="wlError"></div>' +
    '<div id="wlBody"><div class="muted small" style="padding:16px">加载中…</div></div>' +
    '<div class="note" id="wlNote" style="margin-top:10px"></div></section>' +
    '<aside class="card"><div class="card-head"><div><h2>关键事件时间线</h2><div class="subtitle" id="wlSelName"></div></div>' +
    '<a class="right" id="wlGoStock" href="#">个股页 →</a></div>' +
    '<div class="event-list" id="wlEvents"></div></aside></div>';
  $('#wlRefresh').addEventListener('click', async () => { bustCache(); await loadWatchlist(true, true); });
  await loadWatchlist(false);
  pageTimer = setInterval(() => loadWatchlist(true), 20000);
}
let watchLoading = false; // 定时刷新与上一轮重叠时跳过，避免两次渲染交错闪烁
let watchAbort = null; // 在途一轮的 AbortController：手动刷新先取消它再重拉
let watchGen = 0; // 轮次号：被取消的旧轮静默收尾，不碰新轮的状态与 watchLoading
let watchRetryTimer = null; // 报价失败后的一次性重试定时器（单例，成功/新一轮即清）
let watchRetryDelay = 20000; // 重试退避：20 秒起，每失败一次翻倍，上限 60 秒
/* 自选页顶部错误横幅（#wlError 槽位，与表格分离：渲染表格不冲掉横幅，
 * 有旧数据时保留旧表只挂横幅）。成功后由 clearWatchError() 清空。 */
function showWatchError(e) {
  const slot = $('#wlError'); if (!slot) return;
  slot.innerHTML = errorHTMLFor(e) + '<div class="muted small">已安排自动重试（20 秒定时刷新或退避重试）。</div>';
}
function clearWatchError() {
  const slot = $('#wlError'); if (!slot) return;
  slot.innerHTML = '';
}
function clearWatchRetry() {
  if (watchRetryTimer) { clearTimeout(watchRetryTimer); watchRetryTimer = null; }
}
function scheduleWatchRetry() {
  if (watchRetryTimer) return; // 单例：不并行多发、不死循环刷
  const delay = watchRetryDelay;
  watchRetryDelay = Math.min(watchRetryDelay * 2, 60000);
  watchRetryTimer = setTimeout(() => {
    watchRetryTimer = null;
    if ($('#wlBody')) loadWatchlist(true);
  }, delay);
}
async function loadWatchlist(force, manual) {
  const body = $('#wlBody'); if (!body) return;
  if (watchLoading) {
    if (!manual) return; // 20 秒定时刷新仍跳过重叠轮次
    if (watchAbort) watchAbort.abort(); // 手动刷新：取消在途首轮再重拉，不静默 return
  }
  watchLoading = true;
  const gen = ++watchGen;
  const ctrl = new AbortController();
  watchAbort = ctrl;
  const signal = ctrl.signal;
  const isCurrent = () => gen === watchGen && !!$('#wlBody');
  const hadGoodQuotes = Object.keys(watchState.quotes).length > 0; // 旧数据：失败时保留旧表的依据
  const btn = $('#wlRefresh');
  if (manual && btn) { btn.disabled = true; btn.textContent = '正在刷新…'; }
  clearWatchRetry(); // 新一轮开始，待重试作废
  try {
    const data = await api('getlbwatchlist', {}, force ? { ttl: 0, nocache: true, signal } : { ttl: 55000, signal });
    if (!isCurrent()) return; // 已被手动刷新取消/取代，静默收尾
    const groups = (data.groups || []).filter(g => g.symbols && g.symbols.length);
    const allSyms = Array.from(new Set(groups.flatMap(g => g.symbols)));
    watchState.groups = groups;
    const isRefresh = force && watchState.symbols.length > 0;
    if (!isRefresh) {
      // 首屏才出表骨架（仅代码）：刷新时不再把 symbols 重置回未过滤的全部代码。
      // 骨架阶段计数未确认（无报价标的尚未过滤，如 80 只含 2 只无报价）：
      // countReady=false 时页脚不显示“共 X 只”，报价到齐过滤后才显示，
      // 消除 80→78 跳变（2026-12-14 真机复核）。
      watchState.countReady = false;
      watchState.symbols = allSyms;
      if (!watchState.selected || !allSyms.includes(watchState.selected)) watchState.selected = allSyms[0] || null;
      renderWatchFilters();
      renderWatchTable(); // 先出表骨架（仅代码），不等行情：首屏不再空等 ~6 秒
    }
    // 迷你线与报价并行拉取：迷你线只依赖代码列表，不必等报价到齐才启动；
    // 已缓存的线直接复用，到齐一片就地补一片，不等全部到齐才渲染。
    // 某片失败只记该片的行（迷你线加载失败），不吞错、不影响报价路径。
    fetchSparklines(allSyms.filter(s => !quotesNoData.has(s)), false, got => {
      if (!isCurrent()) return;
      Object.assign(watchState.sparks, got);
      Object.keys(got).forEach(s => watchState.sparkErrors.delete(s));
      updateWatchSparkCells(got);
    }, {
      signal,
      onChunkError: (cs, e) => {
        if (!isCurrent() || isCancelledError(e)) return;
        cs.forEach(s => watchState.sparkErrors.add(s));
        markWatchSparkErrors(cs);
      }
    }).then(got => {
      // 返回值兜底（与 onChunk 同步幂等）：任一路径漏回调时仍补齐迷你线
      if (!isCurrent() || !got) return;
      Object.assign(watchState.sparks, got);
      updateWatchSparkCells(got);
    }).catch(() => {});
    let quotes = {};
    let quotesError = null;
    try {
      quotes = await fetchQuotes(allSyms, { signal });
    } catch (e) {
      if (isCancelledError(e)) return; // 手动刷新取消：新轮接管，本轮静默收尾
      quotesError = e; // 报价请求失败（超时/503/网络错）：不吞错，走横幅 + 重试
    }
    if (!isCurrent()) return;
    if (quotesError) {
      // 上游对个别标的无报价（quotesNoData）是另一回事：fetchQuotes 成功返回时
      // 才整行隐藏；这里是整批请求失败，绝不因此隐藏行。
      if (hadGoodQuotes) {
        watchState.countReady = true; // 保留旧表时计数沿用旧表已确认值
        showWatchError(quotesError); // 有旧数据：保留旧表 + 顶部真实错误横幅
      } else {
        body.innerHTML = errorHTMLFor(quotesError); // 无旧数据：不留 80 行空白骨架
      }
      scheduleWatchRetry();
      return;
    }
    clearWatchError();
    watchRetryDelay = 20000;
    watchState.countReady = true; // 报价到齐、行集合已过滤，页脚计数可显示
    watchState.quotes = quotes;
    // 上游无报价的标的整行隐藏（接口没有的数据不体现在页面上，如 BTCUSD.HAS /
    // ETHUSD.HAS）；上游一旦返回报价，下一轮刷新即自动恢复显示。
    const nextSymbols = allSyms.filter(s => !quotesNoData.has(s));
    const setChanged = nextSymbols.length !== watchState.symbols.length ||
      nextSymbols.some((s, i) => s !== watchState.symbols[i]);
    watchState.symbols = nextSymbols;
    if (!watchState.selected || !watchState.symbols.includes(watchState.selected)) watchState.selected = watchState.symbols[0] || null;
    renderWatchFilters();
    if (!isRefresh || setChanged || watchState.sort.key) {
      // 首屏 / 行集合变化 / 已按价格排序：全量渲染（此时报价已到齐，
      // 不会再出现未过滤的空骨架）
      renderWatchTable();
      renderWatchEvents();
    } else {
      // 定时刷新且行集合不变：原地更新价格/涨跌，不重建表格——
      // 不回 80 只骨架、不重播入场动画；迷你线由上面的 onChunk 就地补。
      updateWatchQuoteCells();
    }
  } catch (e) {
    if (isCancelledError(e) || !isCurrent()) return; // 手动刷新取消：静默收尾
    // getlbwatchlist 本身失败：有旧数据保留旧表 + 横幅，无旧数据给真实错误
    if (hadGoodQuotes) showWatchError(e);
    else body.innerHTML = errorHTMLFor(e);
    scheduleWatchRetry();
  } finally {
    if (gen === watchGen) { // 只有当前轮才能复位守卫与按钮，旧轮不碰
      watchLoading = false;
      if (watchAbort === ctrl) watchAbort = null;
      if (btn) { btn.disabled = false; btn.textContent = '↻ 刷新'; }
    }
  }
}
function watchDerivedFilters() {
  const out = [];
  const syms = watchState.symbols;
  const has = (re) => syms.some(s => re.test(s));
  if (has(/\.HK$/)) out.push({ key: 'mkt:HK', label: '港股' });
  if (has(/\.US$/)) out.push({ key: 'mkt:US', label: '美股' });
  if (has(/\.(SH|SZ)$/)) out.push({ key: 'mkt:A', label: 'A股' });
  if (has(/\.SG$/)) out.push({ key: 'mkt:SG', label: '新加坡' });
  const isIndex = (s) => {
    if (/^\./.test(s)) return true;
    const q = watchState.quotes[s];
    const n = (q && (q.nameCn || q.nameEn || '')) || '';
    return /指数/.test(n);
  };
  if (syms.some(isIndex)) out.push({ key: 'cat:IDX', label: '指数' });
  const etf = syms.filter(s => { const q = watchState.quotes[s]; const n = (q && (q.nameCn || q.nameEn || '')) || ''; return /ETF|指数|基金/i.test(n) || /^\d{6}\.(SH|SZ)$/.test(s) && /指数/.test(n); });
  if (etf.length) out.push({ key: 'cat:ETF', label: 'ETF' });
  return out;
}
function renderWatchFilters() {
  const row = $('#wlFilters'); if (!row) return;
  // 2026-12-11：标签用 key 做身份、label 只做显示——用户分组名可能与派生筛
  // 选同名（如分组“ETF”与类型筛选“ETF”是两个不同筛选），同 label 不可再共用
  // 一个 filter 值，否则先查分组会让派生筛选永远不可达。key：分组 'g:<名>'，
  // 派生沿用 watchDerivedFilters 的 key（mkt:*/cat:*），全部标的不变。
  const chips = [{ key: '全部标的', label: '全部标的', title: '' }]
    .concat(watchState.groups.map(g => ({ key: 'g:' + g.name, label: g.name, title: '分组' })))
    .concat(watchDerivedFilters().map(d => ({ key: d.key, label: d.label, title: d.key.indexOf('mkt:') === 0 ? '市场' : '类型' })));
  row.innerHTML = chips.map(c =>
    '<button class="chip' + (watchState.filter === c.key ? ' on' : '') + '" data-f="' + esc(c.key) + '"' +
    (c.title ? ' title="' + esc(c.title + '：' + c.label) + '"' : '') + '>' + esc(c.label) + '</button>').join('');
  $$('.chip', row).forEach(b => b.addEventListener('click', () => {
    watchState.filter = b.dataset.f;
    $$('.chip', row).forEach(x => x.classList.toggle('on', x === b));
    renderWatchTable();
  }));
}
function watchFilteredSymbols() {
  const f = watchState.filter;
  if (f === '全部标的') return watchState.symbols;
  // 分组 key 'g:<名>'（2026-12-11：与派生筛选同名时不再抢占，后者见下）
  if (f.indexOf('g:') === 0) {
    const g = watchState.groups.find(x => x.name === f.slice(2));
    if (g) return g.symbols.filter(s => !quotesNoData.has(s)); // 无报价行在分组里同样隐藏
    return watchState.symbols;
  }
  if (f === 'mkt:HK') return watchState.symbols.filter(s => marketOf(s) === 'HK');
  if (f === 'mkt:US') return watchState.symbols.filter(s => marketOf(s) === 'US');
  if (f === 'mkt:A') return watchState.symbols.filter(s => marketOf(s) === 'SH' || marketOf(s) === 'SZ');
  if (f === 'mkt:SG') return watchState.symbols.filter(s => marketOf(s) === 'SG');
  if (f === 'cat:IDX') return watchState.symbols.filter(s => {
    if (/^\./.test(s)) return true;
    const q = watchState.quotes[s];
    const n = (q && (q.nameCn || q.nameEn || '')) || '';
    return /指数/.test(n);
  });
  if (f === 'cat:ETF') return watchState.symbols.filter(s => { const q = watchState.quotes[s]; const n = (q && (q.nameCn || q.nameEn || '')) || ''; return /ETF|指数|基金/i.test(n); });
  return watchState.symbols;
}
function renderWatchTable() {
  const body = $('#wlBody'), note = $('#wlNote');
  if (!body) return;
  let syms = watchFilteredSymbols();
  const q = watchState.quotes;
  const s = watchState.sort;
  if (s.key) {
    syms = syms.slice().sort((a, b) => {
      const qa = q[a] || {}, qb = q[b] || {};
      const va = s.key === 'price' ? num(qa.lastDone) : s.key === 'chgRate' ? num(qa.changeRate) : num(qa.change);
      const vb = s.key === 'price' ? num(qb.lastDone) : s.key === 'chgRate' ? num(qb.changeRate) : num(qb.change);
      return ((va == null ? -Infinity : va) - (vb == null ? -Infinity : vb)) * s.dir;
    });
  }
  // 2026-12-11：页脚计数用筛选后数量；无筛选时显示总数
  const total = watchState.symbols.length;
  // 骨架阶段（countReady=false）不显示未确认计数，只留说明文字
  const countText = watchState.countReady === false ? '' :
    (syms.length === total ? '共 ' + total + ' 只 · ' : '共 ' + syms.length + ' 只（筛选后）· 全部 ' + total + ' 只 · ');
  if (note) note.textContent = countText + '行情每 20 秒自动刷新；点一行选中并在旁边查看其资讯时间线，点行尾箭头进个股页';
  const th = (key, label) => '<th class="sortable" data-sort="' + key + '">' + label + (s.key === key ? (s.dir > 0 ? ' ↑' : ' ↓') : '') + '</th>';
  // 容器内滚动（.watch-scroll 限高+表头吸顶）：同筛选重渲染（刷新/排序）
  // 保留滚动位置，切换筛选回顶部；筛选/计数/行点击行为不变。
  const prevScroll = body.querySelector ? body.querySelector('.watch-scroll') : null;
  const keepTop = (prevScroll && prevScroll.dataset.filter === watchState.filter) ? prevScroll.scrollTop : 0;
  body.innerHTML = '<div class="watch-scroll" data-filter="' + esc(watchState.filter) + '"><table class="watch-table"><thead><tr><th>名称 / 代码</th><th>迷你走势图</th>' + th('price', '价格') + th('chgRate', '涨跌幅') + th('change', '涨跌额') + '<th></th></tr></thead><tbody>' +
    syms.map((sym, idx) => {
      const qq = q[sym] || {};
      const chg = num(qq.changeRate), amt = num(qq.change);
      const sp = watchState.sparks[sym];
      return '<tr data-sym="' + esc(sym) + '" class="' + (watchState.selected === sym ? 'selected ' : '') + 'stagger-in" style="--i:' + Math.min(idx, 20) + '">' +
        '<td><div class="w-name">' + esc(qq.nameCn || qq.nameEn || sym) + '</div><div class="w-code">' + esc(sym) + ' <span class="' + marketClass(sym) + '">' + esc(marketLabel(sym)) + '</span></div></td>' +
        '<td class="w-spark">' + (sp && sp.points && sp.points.length > 1 ? spark30SVG(sp.points, 110, 30) : (watchState.sparkErrors.has(sym) ? '<span class="muted small">迷你线加载失败</span>' : '')) + '</td>' +
        '<td class="w-price num">' + esc(fmtNum(qq.lastDone) || '') + '</td>' +
        '<td class="w-chg"><span class="chg-block ' + (chg == null ? 'flat' : chg > 0 ? 'up' : chg < 0 ? 'down' : 'flat') + ' num">' + (chg != null ? (chg > 0 ? '+' : '') + chg.toFixed(2) + '%' : '') + '</span></td>' +
        '<td class="w-amt num ' + chgClass(amt) + '">' + (amt != null ? (amt > 0 ? '+' : '') + fmtNum(amt, 3) : '') + '</td>' +
        '<td class="go-arrow" data-go="' + esc(sym) + '">›</td></tr>';
    }).join('') + '</tbody></table></div>';
  const scroller = body.querySelector ? body.querySelector('.watch-scroll') : null;
  if (scroller && keepTop) scroller.scrollTop = keepTop;
  $$('th.sortable', body).forEach(el => el.addEventListener('click', () => {
    const k = el.dataset.sort;
    if (watchState.sort.key === k) watchState.sort.dir *= -1;
    else watchState.sort = { key: k, dir: -1 };
    renderWatchTable();
  }));
  $$('tbody tr', body).forEach(tr => tr.addEventListener('click', async (e) => {
    if (e.target.dataset.go) { location.hash = '#/stock/' + encodeURIComponent(e.target.dataset.go); return; }
    watchState.selected = tr.dataset.sym;
    $$('tbody tr', body).forEach(x => x.classList.toggle('selected', x === tr));
    await renderWatchEvents();
  }));
}
/* 原地更新：定时刷新且行集合不变时只改单元格文本/迷你线，不重建表格，
 * 避免回到骨架与重播 stagger-in 入场动画。名称列不更新：名称来自报价，
 * 首屏/行集合变化时已由 renderWatchTable 全量渲染过。 */
function updateWatchQuoteCells() {
  const body = $('#wlBody'); if (!body) return;
  $$('tbody tr', body).forEach(tr => {
    const qq = watchState.quotes[tr.dataset.sym] || {};
    const chg = num(qq.changeRate), amt = num(qq.change);
    const priceEl = tr.querySelector('.w-price');
    if (priceEl) priceEl.textContent = fmtNum(qq.lastDone) || '';
    const chgEl = tr.querySelector('.w-chg .chg-block');
    if (chgEl) {
      chgEl.className = 'chg-block ' + (chg == null ? 'flat' : chg > 0 ? 'up' : chg < 0 ? 'down' : 'flat') + ' num';
      chgEl.textContent = chg != null ? (chg > 0 ? '+' : '') + chg.toFixed(2) + '%' : '';
    }
    const amtEl = tr.querySelector('.w-amt');
    if (amtEl) {
      amtEl.className = 'w-amt num ' + chgClass(amt);
      amtEl.textContent = amt != null ? (amt > 0 ? '+' : '') + fmtNum(amt, 3) : '';
    }
  });
}
function updateWatchSparkCells(sparks) {
  const body = $('#wlBody'); if (!body) return;
  $$('tbody tr', body).forEach(tr => {
    const sp = sparks[tr.dataset.sym];
    if (!sp) return;
    const cell = tr.querySelector('.w-spark');
    if (cell) cell.innerHTML = (sp.points && sp.points.length > 1) ? spark30SVG(sp.points, 110, 30) : '';
  });
}
/* 迷你线某片失败：在对应行写“迷你线加载失败”，而不是留空白；
 * 已有线的行不动，成功后重拉到线时由 onChunk 清掉标记并补线。 */
function markWatchSparkErrors(symbols) {
  const body = $('#wlBody'); if (!body) return;
  $$('tbody tr', body).forEach(tr => {
    if (!symbols.includes(tr.dataset.sym)) return;
    if (watchState.sparks[tr.dataset.sym]) return;
    const cell = tr.querySelector('.w-spark');
    if (cell && !cell.textContent.trim()) cell.innerHTML = '<span class="muted small">迷你线加载失败</span>';
  });
}
async function renderWatchEvents() {
  const box = $('#wlEvents'), nameEl = $('#wlSelName'), go = $('#wlGoStock');
  if (!box) return;
  const sym = watchState.selected;
  if (!sym) { box.innerHTML = ''; return; }
  const q = watchState.quotes[sym] || {};
  if (nameEl) nameEl.textContent = (q.nameCn || q.nameEn || sym) + ' ' + sym;
  if (go) go.href = '#/stock/' + encodeURIComponent(sym);
  box.innerHTML = '<div class="muted small" style="padding:12px">加载中…</div>';
  try {
    // 请求符号经 requestSymbol（自选含 .HSI.HK 类港指时去点，否则 getnews 400 静默空白）；
    // 上方显示名与个股页路由仍用原始符号 sym，不变。
    const data = await api('getnews', { symbol: requestSymbol(sym), limit: 20 }, { ttl: 55000 });
    const items = (data.items || []).sort((a, b) => (num(b.publishedAt) || 0) - (num(a.publishedAt) || 0));
    if (!items.length) { box.innerHTML = ''; return; }
    const byDate = {};
    items.forEach(it => { const d = tsToDate(it.publishedAt); const k = d ? dateStr(d, true) : ''; (byDate[k] = byDate[k] || []).push(it); });
    box.innerHTML = Object.keys(byDate).map(d =>
      '<div class="sticky-date"><h3>' + esc(d) + '</h3></div>' +
      byDate[d].map(it =>
        '<div class="ev-item" data-url="' + esc(it.url || '') + '"><div class="ev-title">' + esc(it.title) + '</div>' +
        '<div class="ev-meta">' + esc(hhmm(it.publishedAt)) + ' · 评论 ' + (it.commentsCount || 0) + ' · 点赞 ' + (it.likesCount || 0) + '</div></div>'
      ).join('')
    ).join('');
    $$('.ev-item', box).forEach(el => el.addEventListener('click', () => openUrl(el.dataset.url)));
  } catch (e) { box.innerHTML = ''; }
}

/* ================= 个股页 ================= */
const PERIODS = [
  { key: 'intraday', label: '分时' }, { key: '1m', label: '1分' }, { key: '5m', label: '5分' },
  { key: '15m', label: '15分' }, { key: '30m', label: '30分' }, { key: '60m', label: '60分' },
  { key: 'day', label: '日K' }, { key: 'week', label: '周K' }, { key: 'month', label: '月K' }, { key: 'year', label: '年K' }
];
const STOCK_TABS = ['概览', '新闻', '讨论', '财务', '预测', '估值', '股东', '简况', '一周回顾'];
let stockState = {};

async function renderStock(app, symbol) {
  stockState = { symbol, period: 'intraday', chartType: 'candle', tab: '概览', quote: null, inWatchlist: false };
  app.innerHTML =
    '<div class="back-row"><a href="javascript:history.back()">← 返回</a><span id="stockCodeLine">' + esc(symbol) + '</span></div>' +
    '<section class="card" id="stockHeadCard"><div class="muted small" style="padding:16px">加载中…</div></section>' +
    '<section class="card"><div class="chip-row" id="periodRow">' +
    PERIODS.map(p => '<button class="chip' + (p.key === 'intraday' ? ' on' : '') + '" data-p="' + p.key + '">' + p.label + '</button>').join('') +
    '</div><div class="chip-row" style="margin-top:10px"><span class="small muted">类型</span>' +
    '<button class="chip on" data-t="candle">蜡烛</button><button class="chip" data-t="line">线型</button>' +
    '<span class="right note" style="margin-left:auto">下方为成交量副图 · 虚线为最新价</span></div>' +
    '<div class="chart-wrap" id="chartWrap" style="margin-top:12px"><div class="muted small" style="padding:16px">加载图表…</div></div></section>' +
    '<section class="card" id="flowCard" hidden><div class="card-head"><h2>资金流向</h2><span class="right">长桥资金流 · 金额单位 港元/美元/人民币/新元 · 每分钟刷新</span></div><div id="flowBody"></div></section>' +
    '<section class="card" id="tradeCard" hidden><div class="card-head"><h2>逐笔成交</h2><span class="right">最新 20 笔 · 每 15 秒刷新</span></div><div id="tradeBody"></div></section>' +
    '<section class="data-grid" id="dataGrid"></section>' +
    '<div class="tabs" id="stockTabs">' + STOCK_TABS.map(t => '<button data-tab="' + t + '" class="' + (t === '概览' ? 'on' : '') + '">' + t + '</button>').join('') + '</div>' +
    '<section class="card" id="stockTabBody" hidden></section>';

  $$('#periodRow .chip').forEach(b => b.addEventListener('click', () => {
    stockState.period = b.dataset.p;
    $$('#periodRow .chip').forEach(x => x.classList.toggle('on', x === b));
    loadStockChart();
  }));
  $$('.chip[data-t]').forEach(b => b.addEventListener('click', () => {
    stockState.chartType = b.dataset.t;
    $$('.chip[data-t]').forEach(x => x.classList.toggle('on', x === b));
    loadStockChart();
  }));
  $$('#stockTabs button').forEach(b => b.addEventListener('click', () => {
    stockState.tab = b.dataset.tab;
    $$('#stockTabs button').forEach(x => x.classList.toggle('on', x === b));
    renderStockTab();
  }));

  await loadStockHead();
  await loadStockChart();
  loadCapitalFlow();
  loadTrades();
  renderStockTab();
  pageTimer = setInterval(() => { loadStockHead(); loadStockChart(); loadCapitalFlow(); }, 60000);
  pageTimer2 = setInterval(() => loadTrades(), 15000);
}

async function loadStockHead() {
  const card = $('#stockHeadCard'); if (!card) return;
  const sym = stockState.symbol;
  try {
    const data = await fetchQuotes([sym]);
    const q = data[sym];
    if (!q) { card.innerHTML = errorHTMLFor(new Error('未返回该标的的行情数据：' + sym)); return; }
    stockState.quote = q;
    const chg = num(q.changeRate), amt = num(q.change);
    const pre = q.preMarket && num(q.preMarket.lastDone) != null ? q.preMarket : null;
    const post = q.postMarket && num(q.postMarket.lastDone) != null ? q.postMarket : null;
    // 本地自选成员判定
    try {
      const wl = await api('listwatchlist', {}, { ttl: 55000 });
      stockState.inWatchlist = (wl.items || []).some(i => i.symbol === sym);
    } catch (e) { /* 忽略 */ }
    const sparks = await fetchSparklines([sym], true).catch(() => ({})); // 当日分时，与指数卡/跑马灯同口径
    const sp = sparks[sym];
    card.innerHTML =
      '<div class="stock-head"><div><h1>' + esc(q.nameCn || q.nameEn || sym) + '</h1>' +
      '<div class="subtitle">' + esc([sym, q.exchange, q.currency, (q.nameEn && q.nameCn) ? q.nameEn : ''].map(v => String(v || '').trim()).filter(Boolean).join(' · ')) + '</div></div>' +
      '<button class="btn" id="wlToggle">' + (stockState.inWatchlist ? '✓ 已自选' : '+ 加入自选') + '</button></div>' +
      '<div style="display:flex;align-items:flex-end;gap:18px;flex-wrap:wrap;margin-top:14px">' +
      '<div class="stock-price-big num">' + esc(fmtNum(q.lastDone) || '') + '</div>' +
      '<div class="stock-chg num ' + chgClass(chg) + '">' + chgArrow(chg) + ' ' + (amt != null ? (amt > 0 ? '+' : '') + fmtNum(amt) : '') + (chg != null ? '（' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%）' : '') + '</div>' +
      (sp && sp.points && sp.points.length > 1 ? '<div>' + stockHeadSparkSVG(sp, chg, q.prevClose) + '</div>' : '') + '</div>' +
      '<div class="small muted" style="margin-top:10px">' +
      (q.tradeStatus ? esc(String(q.tradeStatus)) + ' · ' : '') +
      (q.timestamp ? '更新 ' + esc(marketHHMM(tsToDate(q.timestamp), sym)) : '') +
      (pre ? ' · 盘前 ' + esc(fmtNum(pre.lastDone)) : '') +
      (post ? ' · 盘后 ' + esc(fmtNum(post.lastDone)) : '') + '</div>' +
      '<div id="stockIntro"></div>';
    const btn = $('#wlToggle');
    if (btn) btn.addEventListener('click', async () => {
      try {
        if (stockState.inWatchlist) await api('removewatchlist', { symbol: sym }, { nocache: true });
        else await api('addwatchlist', { symbol: sym }, { nocache: true });
        stockState.inWatchlist = !stockState.inWatchlist;
        btn.textContent = stockState.inWatchlist ? '✓ 已自选' : '+ 加入自选';
        bustCache();
      } catch (e) { btn.textContent = '操作失败：' + formatError(e); }
    });
    loadStockIntro();
  } catch (e) { card.innerHTML = '<div class="err">加载失败：' + esc(formatError(e)) + '</div>'; }
}
async function loadStockIntro() {
  const box = $('#stockIntro'); if (!box) return;
  try {
    const data = await api('getcompanyprofile', { symbol: requestSymbol(stockState.symbol) }, { ttl: 300000 });
    const desc = data.profile && data.profile.description;
    if (!desc || !String(desc).trim()) return;
    box.innerHTML = '<div class="intro" id="introText" style="margin-top:12px">' + esc(desc) + '</div>' +
      '<button class="small" id="introToggle" style="color:var(--accent)">展开</button>';
    const t = $('#introText'), b = $('#introToggle');
    b.addEventListener('click', () => {
      const open = t.classList.toggle('open');
      b.textContent = open ? '收起' : '展开';
    });
  } catch (e) { /* 无简介则隐藏 */ }
}

/* ---- 分时轴段（相对基准日 00:00 的分钟；只含交易时段，拼接压缩） ----
 * 2026-12-14：“当日分时只显示和预留出交易时间段，非交易时间
 * 段不显示，全局都如此”＋“美股预留全部有数据的交易时间段”。口径：
 * 有数据的交易时段全部预留并绘制，无数据的时段不占宽。segX 按各段
 * 时长占总交易分钟的比例拼接，故港/A 午休不占宽（330/240，12:00 与
 * 13:00 同 x 直连）。
 * 美股数据源实测（2026-12-14 14:20 CST，串行只读探测 NVDA/AAPL/SPCX/
 * SPY/QQQ/BRK.B 与 .SPX/.DJI/.IXIC）：个股 getintraday 返回上一交易日
 * 盘前 04:00–09:29（330 点）+常规 09:30–15:59（390）+盘后 16:00–19:59
 * （240）共 960 点，量与 avgPrice 齐全，无隔夜点；1 分钟 K（count
 * 1000）却只有常规段 390 点/日——旧个股页用 1 分钟 K 画 960 分钟轴，
 * 盘前/盘后占宽空白无线即源于此（真机复核 NVDA/AAPL）。现个股页统一
 * 走 getintraday（见 renderIntradayChart）。美股指数分时与 1 分钟 K
 * 均只有常规段，故指数轴 390，盘前/盘后不预留。
 * 隔夜段数据驱动：返回点中确有隔夜点才纳入轴（预留 480 分钟＋绘制＋
 * 20:00/00:00 标签），无隔夜点维持 960（个股）/390（指数）不占空宽。
 * 隔夜归属：前一晚 20:00–基准日 04:00 为前置隔夜段（相对分钟
 * -240..240），归属基准日周期、拼在盘前之前；基准日晚 20:00–次日
 * 04:00 为后置隔夜段（1200..1680），与当日盘前/常规/盘后同轴连续
 * 显示，两侧都有点时两侧都纳入，任何真实点不静默丢弃。
 * 逐段数据驱动（2026-12-14 14:33 定口径“没数据的段就不预留”，
 * 推翻此前“个股某段无成交仍预留”的旧假设）：候选段纳入条件为该段在
 * 所显示周期已有数据点，或该段尚未结束（进行中/未来时段，预留给线
 * 生长，如盘中预留收盘前剩余段、港股上午预留下午段）；已过去且零点
 * 的段不占宽——低流动性美股只回常规段时轴只剩 390，显示上一交易日
 * 全天时各段全为过去时段、只纳入有点段。美股指数盘前/盘后不是候选
 * 段（上游无此数据产品）、有点才临时纳入，隔夜段同理有点才纳入；
 * 其余候选段（个股盘前/常规/盘后、港/A 上下午）统一走同一逐段判定，
 * 不分个股/指数两套。无 points 上下文时返回候选全轴（默认轴长口径）。
 * now 可注入供测试固定“现在”，生产默认真实时间。 */
function marketSegments(sym, points, refDate, now) {
  const m = marketOf(sym);
  const rels = (points && refDate) ? points.map(p => relMinutes(p.t, sym, refDate)) : null;
  const has = (lo, hi) => !!rels && rels.some(r => r >= lo && r < hi);
  let candidates;
  if (m === 'HK') {
    candidates = [{ s: 570, e: 720, label: '09:30' }, { s: 780, e: 960, label: '13:00' }]; // 09:30-12:00, 13:00-16:00，共 330 交易分钟
  } else if (m === 'SH' || m === 'SZ') {
    candidates = [{ s: 570, e: 690, label: '09:30' }, { s: 780, e: 900, label: '13:00' }]; // 09:30-11:30, 13:00-15:00，共 240 交易分钟
  } else {
    const isIndex = /^\./.test(sym); // 美股指数 .SPX.US 等：盘前/盘后非候选段，有点才纳入
    candidates = [];
    if (has(-240, 240)) candidates.push({ s: -240, e: 240, label: '20:00', midMins: 0, midLabel: '00:00', overnight: true }); // 前置隔夜 前晚20:00-04:00
    if (!isIndex || has(240, 570)) candidates.push({ s: 240, e: 570, label: '04:00' }); // 盘前
    candidates.push({ s: 570, e: 960, label: '09:30' }); // 常规
    if (!isIndex || has(960, 1200)) candidates.push({ s: 960, e: 1200, label: '16:00' }); // 盘后（20:00 整点归盘后右缘）
    if (rels && rels.some(r => r > 1200 && r <= 1680)) candidates.push({ s: 1200, e: 1680, label: '20:00', midMins: 1440, midLabel: '00:00', overnight: true }); // 后置隔夜 20:00-次日04:00
  }
  if (!rels) return candidates; // 无数据上下文：候选全轴
  const relNow = marketMinutes(now || new Date(), sym, refDate);
  return candidates.filter((sg, i) => {
    if (sg.overnight) return true; // 隔夜段已按有点才进候选，不因未来预留
    // 段内有点：半开区间 [s,e)，末段右缘整点（如港 16:00/美盘后 20:00）归本段；
    // 段界整点（如 09:30/16:00）归后一段，不误留前段。
    const isLast = i === candidates.length - 1;
    const hasPoint = rels.some(r => r >= sg.s && (r < sg.e || (isLast && r === sg.e)));
    return hasPoint || sg.e > relNow; // 有点，或尚未结束（进行中/未来）预留生长
  });
}
function marketParts(date, sym) {
  // 市场时区下的日期与分钟（美股 America/New_York，其余 Asia/Shanghai）
  const m = marketOf(sym);
  const tz = m === 'US' ? 'America/New_York' : 'Asia/Shanghai';
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const parts = {}; fmt.formatToParts(date).forEach(p => parts[p.type] = p.value);
  return { ymd: parts.year + '-' + parts.month + '-' + parts.day, mins: (parseInt(parts.hour, 10) % 24) * 60 + parseInt(parts.minute, 10) };
}
function marketMinutes(date, sym, refDate) {
  // 相对基准日 00:00 的分钟（实际自然日差×1440+当日分钟）：前一晚
  // 21:00 相对基准日为 -180，次日 01:00 为 1500；更早周期点落在
  // 轴段外，不会误拼进隔夜段（旧实现只 ±1440，多日数据会串段）。
  const { ymd: ymdLocal, mins } = marketParts(date, sym);
  const refYmd = marketParts(refDate || new Date(), sym).ymd;
  const toDays = (y) => Date.UTC(+y.slice(0, 4), +y.slice(5, 7) - 1, +y.slice(8, 10)) / 86400000;
  return (toDays(ymdLocal) - toDays(refYmd)) * 1440 + mins;
}
function relMinutes(date, sym, refDate) { return marketMinutes(date, sym, refDate); }
/* 市场本地时间格式化（与分时横轴一致：美股美东、港/A 北京，2026-12-14
 * 真机复核修悬停提示显示浏览器本地时间且无标注）。图表图例/悬停/逐笔
 * 时间一律走这里，不再用浏览器时区的 hhmm/dateStr。 */
function marketHHMM(date, sym) {
  if (!date || isNaN(date)) return '';
  const mins = marketParts(date, sym).mins;
  return String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
}
function marketDateStr(date, sym) {
  if (!date || isNaN(date)) return '';
  return marketParts(date, sym).ymd;
}
/* 分时量柱封顶尺度（2026-12-14 真机复核）：收盘集合竞价分钟量真实巨量
 * （实测 NVDA 2026-12-11 15:59 美东量 29,431,165，占全天 14.3%，
 * turnover/volume=127.535 与收盘价吻合，非累计量误入），线性尺度把
 * 其余量柱压成贴底刻痕。峰值超过 p95 的 4 倍时按 max(p99×1.5, p95×3)
 * 封顶绘制，封顶柱加描边标记、图上明示封顶值与真实峰值、悬停显示
 * 真实量——只截断显示高度，不改数据。无极端峰值时不封顶（港/A 常规
 * 开盘量如腾讯 1.32M 约 p95 的 8 倍同样封顶，工行峰值约 p95 的 2-3
 * 倍不封顶）。 */
function intradayVolCap(vols) {
  const sorted = (vols || []).filter(v => v != null && v > 0).sort((a, b) => a - b);
  if (!sorted.length) return { cap: 1, max: 0, capped: false };
  const max = sorted[sorted.length - 1];
  const pct = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  const p95 = pct(0.95), p99 = pct(0.99);
  if (!(max > p95 * 4)) return { cap: max, max, capped: false };
  const cap = Math.max(p99 * 1.5, p95 * 3);
  return { cap: Math.min(cap, max), max, capped: cap < max };
}
/* 均价线分段键：上游 avgPrice 为时段内累计 VWAP，美股在 09:30/16:00
 * 重置（2026-12-14 实测 NVDA：常规段累计 turnover/volume 与 15:59
 * avgPrice 126.792219 精确吻合；16:00 avgPrice 127.529789 等于该分钟
 * turnover/volume，与 15:59 的 126.79 无关）。跨重置点连线会出现与
 * 价格无关的近垂直陡跳，故美股均价线按时段断开不连；港/A 午休不重置
 * （腾讯 11:59 avg 352.825→13:00 352.788 连续），全天同一段。 */
function avgSessionKey(sym, rel) {
  if (marketOf(sym) !== 'US') return 0;
  if (rel < 240) return 0; // 前置隔夜
  if (rel < 570) return 1; // 盘前
  if (rel < 960) return 2; // 常规
  if (rel < 1200) return 3; // 盘后
  return 4; // 后置隔夜
}
function intradayRefDate(points, sym) {
  // 分时基准周期（不是浏览器今天）：隔夜/盘前最新数据仍是上一周期，
  // 按“今天”映射全部点会落到轴段外。美股以最新点定周期：
  // - 最新点在盘前/常规/盘后/凌晨隔夜（00:00–04:00）：基准日=其
  //   自然日，前一晚 20:00 起的隔夜点作前置段拼入本周期；
  // - 最新点在晚间隔夜（20:00 后）且当日已有盘前/常规/盘后点：
  //   基准日=当日，隔夜作后置段与当日全天同轴连续；
  // - 最新点在晚间隔夜但当日无盘前/常规/盘后点（如周日晚新周期
  //   隔夜先行）：基准日=次日，隔夜作前置段、其后预留次日全天。
  // 港/A 取最新点当日（盘中/收盘后为当日，开盘前上游返回上一交易
  // 日全天）。
  const sorted = points.slice().sort((a, b) => a.t - b.t);
  const last = sorted[sorted.length - 1];
  if (marketOf(sym) === 'US') {
    const lp = marketParts(last.t, sym);
    if (lp.mins >= 1200) {
      const hasDay = sorted.some(p => {
        const mp = marketParts(p.t, sym);
        return mp.ymd === lp.ymd && mp.mins >= 240 && mp.mins < 1200;
      });
      if (!hasDay) return new Date(last.t.getTime() + 12 * 3600000); // 次日周期（+12h 落次日白天，日期判定稳）
    }
  }
  return last.t;
}
function segX(mins, segs, width) {
  let acc = 0;
  for (const s of segs) {
    if (mins >= s.s && mins <= s.e) return acc + (mins - s.s) / (s.e - s.s) * (width * (s.e - s.s) / totalSegMins(segs));
    acc += width * (s.e - s.s) / totalSegMins(segs);
  }
  return null;
}
function totalSegMins(segs) { return segs.reduce((a, s) => a + (s.e - s.s), 0); }
function intradayRuns(linePts) {
  // 按压缩轴交易分钟间隔断段（与指数卡同口径）：间隔 >30 另起子路径，
  // 真实停牌/某段无成交不断假连斜线；午休拼接、盘前→常规→盘后→隔夜
  // 段界间隔≈1 分钟连续不断。linePts 须带 off（压缩轴分钟偏移）。
  const runs = [];
  linePts.forEach(p => {
    const cur = runs[runs.length - 1];
    if (!cur || p.off - cur[cur.length - 1].off > 30) runs.push([p]);
    else cur.push(p);
  });
  return runs;
}

async function loadStockChart() {
  const wrap = $('#chartWrap'); if (!wrap) return;
  const sym = stockState.symbol, period = stockState.period;
  wrap.innerHTML = '<div class="muted small" style="padding:16px">加载图表…</div>';
  try {
    if (period === 'intraday') await renderIntradayChart(wrap, sym);
    else await renderCandleChart(wrap, sym, period);
  } catch (e) {
    wrap.innerHTML = '<div class="err">图表加载失败：' + esc(formatError(e)) + '</div>';
  }
}

function svgChartShell(w, h, volH) {
  return { w, h, volH, priceH: h - volH - 8 };
}
function renderIntradayChart(wrap, sym) {
  return (async () => {
    let points = []; // {t: Date, price, volume, avg}
    let prevClose = null;
    const q = stockState.quote;
    if (q) prevClose = num(q.prevClose);
    // 全市场统一走分时接口 getintraday（2026-12-14 实测改版）：美股
    // 个股分时含盘前+常规+盘后 960 点（量/avgPrice 齐全），而旧数据源
    // 1 分钟 K 只有常规段 390 点/日，画在 960 分钟轴上盘前/盘后占宽
    // 空白（真机 NVDA/AAPL 复核）。切换后请求数不变（仍一次、55 秒
    // 缓存），响应点数相近（960 vs 1000），均价改用上游 avgPrice
    // （与港/A 同口径，不再自算 VWAP）。
    const data = await api('getintraday', { symbol: requestSymbol(sym) }, { ttl: 55000 });
    points = (data.lines || []).map(l => ({
      t: tsToDate(l.timestamp), price: num(l.price), volume: num(l.volume), avg: num(l.avgPrice)
    })).filter(p => p.t && p.price != null);
    if (prevClose == null && points.length) prevClose = points[0].price;
    if (!points.length) { wrap.innerHTML = ''; return; }
    // 基准周期由最新点判定（见 intradayRefDate）：隔夜/盘前最新数据仍是
    // 上一周期，否则全部点落到轴段之外、priceLine 为空（2026-12-10
    // NVDA.US 盘前复现）。轴段数据驱动：隔夜有点才纳入（marketSegments）。
    points.sort((a, b) => a.t - b.t);
    const refDate = intradayRefDate(points, sym);
    const segs = marketSegments(sym, points, refDate);
    const W = 760, H = 300, VOL_H = 56;
    // 分时图几何：左 44px 为价格刻度，右预留 52px 给百分比刻度。
    // 旧值：绘图区右缘 W-20=740，百分比文本 x=W-16=744 且 anchor=start，
    // "+3.32%" 约 34px 宽会伸到约 778，超出 viewBox（760）被 SVG 裁切，只剩 "+3."。
    // 新值：绘图区右缘 708，百分比文本 x=712，8 位标签（"-100.00%"）也落在 760 内。
    const PLOT_L = 44, PLOT_R = 52;
    const PLOT_W = W - PLOT_L - PLOT_R; // 664
    const PLOT_RIGHT = PLOT_L + PLOT_W; // 708
    const PCT_X = PLOT_RIGHT + 4; // 712
    const priceH = H - VOL_H - 8;
    const X = (d) => { const v = segX(relMinutes(d, sym, refDate), segs, PLOT_W); return v == null ? null : PLOT_L + v; };
    // 纵轴只按已映射到轴上的点缩放（2026-12-11 NVDA.US 浏览器复核）：
    // lo/hi 只取映射点的最低/最高价与昨收（日内基线保留在范围内），
    // 不对称撑开，上下各留 8% 边距。
    const mappedPrices = points.filter(p => X(p.t) != null).map(p => p.price);
    if (!mappedPrices.length) { wrap.innerHTML = ''; return; } // 无一点落在当日轴段上时不画图（原有隐藏规则）
    if (prevClose != null) mappedPrices.push(prevClose);
    let lo = Math.min.apply(null, mappedPrices), hi = Math.max.apply(null, mappedPrices);
    const mid = prevClose != null ? prevClose : (lo + hi) / 2;
    let pad = (hi - lo) * 0.08;
    if (!(pad > 0)) pad = Math.max(Math.abs(mid) * 0.002, 0.01); // 全天横盘/仅一点：给 ±0.2% 画幅，防 hi-lo=0
    lo -= pad; hi += pad;
    const Y = (v) => 8 + (1 - (v - lo) / (hi - lo)) * (priceH - 16);
    const Ypct = (v) => ((v - mid) / mid * 100);
    // 均价线：长桥 avgPrice（全市场同口径），指数无意义值（< 昨收一半）时隐藏
    const avgPts = points.filter(p => p.avg != null && (prevClose == null || p.avg > prevClose * 0.5));
    const axisTotal = totalSegMins(segs);
    const line = (pts, key) => pts.map(p => {
      const rel = relMinutes(p.t, sym, refDate);
      const v = segX(rel, segs, PLOT_W);
      // off=压缩轴分钟偏移，供 intradayRuns 按 >30 交易分钟断档断线
      return v == null ? null : { x: PLOT_L + v, off: segX(rel, segs, axisTotal), rel, y: Y(p[key]), v: p[key], t: p.t, vol: p.volume };
    }).filter(Boolean);
    const priceLine = line(points, 'price');
    if (!priceLine.length) { wrap.innerHTML = ''; return; } // 有数据但无一点落在轴段上时不画图、不抛错
    const avgLine = line(avgPts, 'avg');
    const pathOf = (arr) => arr.map((p, i) => (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' ');
    // 断档断线（与指数卡同口径）：每段独立面积+线，孤点画小圆不丢弃，
    // 不以斜线跨越停牌/无成交段假连接。
    const lastP = priceLine[priceLine.length - 1];
    const lastChg = (lastP.v - mid) / mid * 100;
    const lineColor = lastChg >= 0 ? '#07916f' : '#e02b3c';
    const priceRunsSVG = intradayRuns(priceLine).map(run => run.length < 2
      ? '<circle cx="' + run[0].x.toFixed(1) + '" cy="' + run[0].y.toFixed(1) + '" r="2" fill="' + lineColor + '"/>'
      : '<path d="' + pathOf(run) + ' L ' + run[run.length - 1].x.toFixed(1) + ' ' + priceH.toFixed(1) + ' L ' + run[0].x.toFixed(1) + ' ' + priceH + ' Z" fill="url(#ag)"/>' +
        '<path d="' + pathOf(run) + '" fill="none" stroke="' + lineColor + '" stroke-width="1.6"/>').join('');
    // 均价线按时段断开：avgPrice 为时段内累计 VWAP、美股 09:30/16:00
    // 重置（见 avgSessionKey），跨段连线会画出与价格无关的陡跳。
    const avgBySession = [];
    avgLine.forEach(p => {
      const k = avgSessionKey(sym, p.rel);
      const cur = avgBySession[avgBySession.length - 1];
      if (!cur || cur.k !== k) avgBySession.push({ k, pts: [p] });
      else cur.pts.push(p);
    });
    const avgRunsSVG = avgBySession.flatMap(g => intradayRuns(g.pts)).filter(run => run.length > 1)
      .map(run => '<path d="' + pathOf(run) + '" fill="none" stroke="#ea580c" stroke-width="1.2"/>').join('');
    // 最高/最低只在已映射到轴上的点里取：旧交易日的点 X 为 null，取之会使下方 X(...).toFixed 抛错
    const hiP = priceLine.reduce((a, b) => b.v > a.v ? b : a, priceLine[0]);
    const loP = priceLine.reduce((a, b) => b.v < a.v ? b : a, priceLine[0]);
    // 成交量副图与纵轴同取映射点；极端峰值（收盘集合竞价巨量）封顶
    // 绘制并明示，见 intradayVolCap。
    const volScale = intradayVolCap(priceLine.map(p => p.vol || 0));
    // 轴刻度
    const ticks = [];
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * i / 4;
      ticks.push({ v, y: Y(v) });
    }
    const segLabels = segs.map(s => { // 标交易段起点（港/A 09:30、13:00；美 04:00、09:30、16:00），隔夜段另标 00:00，随压缩轴对齐
      const labelAt = (mins, text) => {
        const x = segX(mins, segs, PLOT_W);
        return x == null ? '' : '<text x="' + (PLOT_L + x).toFixed(1) + '" y="' + (H - 4) + '" font-size="10" fill="#9ca3af">' + text + '</text>';
      };
      return labelAt(s.s, s.label) + (s.midLabel ? labelAt(s.midMins, s.midLabel) : '');
    }).join('');
    wrap.innerHTML =
      '<div class="chart-legend" id="chartLegend">' + esc(lastP ? marketHHMM(lastP.t, sym) : '') + ' 最新 ' + esc(fmtNum(lastP ? lastP.v : '')) + '</div>' +
      '<svg id="intraSvg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' +
      '<defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + lineColor + '" stop-opacity="0.25"/><stop offset="1" stop-color="' + lineColor + '" stop-opacity="0"/></linearGradient></defs>' +
      ticks.map(t =>
        '<line x1="44" y1="' + t.y.toFixed(1) + '" x2="' + PLOT_RIGHT + '" y2="' + t.y.toFixed(1) + '" stroke="#e5e3dc" stroke-width="1"/>' +
        '<text x="40" y="' + (t.y + 3).toFixed(1) + '" font-size="10" fill="#74736b" text-anchor="end">' + fmtNum(t.v) + '</text>' +
        '<text x="' + PCT_X + '" y="' + (t.y + 3).toFixed(1) + '" font-size="10" fill="' + (Ypct(t.v) >= 0 ? '#07916f' : '#e02b3c') + '" text-anchor="start">' + (Ypct(t.v) >= 0 ? '+' : '') + Ypct(t.v).toFixed(2) + '%</text>'
      ).join('') +
      '<line x1="44" y1="' + Y(mid).toFixed(1) + '" x2="' + PLOT_RIGHT + '" y2="' + Y(mid).toFixed(1) + '" stroke="#9ca3af" stroke-width="1" stroke-dasharray="2 2"/>' +
      priceRunsSVG +
      avgRunsSVG +
      (lastP ? '<line x1="44" y1="' + lastP.y.toFixed(1) + '" x2="' + PLOT_RIGHT + '" y2="' + lastP.y.toFixed(1) + '" stroke="' + lineColor + '" stroke-width="1" stroke-dasharray="4 3"/>' +
        '<text x="' + PLOT_RIGHT + '" y="' + (lastP.y - 4).toFixed(1) + '" font-size="10" fill="' + lineColor + '" text-anchor="end">' + fmtNum(lastP.v) + '</text>' : '') +
      '<text x="' + hiP.x.toFixed(1) + '" y="' + (Y(hiP.v) - 5).toFixed(1) + '" font-size="10" fill="#74736b" text-anchor="middle">高 ' + fmtNum(hiP.v) + '</text>' +
      '<text x="' + loP.x.toFixed(1) + '" y="' + (Y(loP.v) + 13).toFixed(1) + '" font-size="10" fill="#74736b" text-anchor="middle">低 ' + fmtNum(loP.v) + '</text>' +
      priceLine.map(p => { // 已是映射点：x/v/vol 齐全，不再逐点重算 X、不过滤轴外点
        const cappedBar = volScale.capped && (p.vol || 0) > volScale.cap;
        const vh = Math.min(p.vol || 0, volScale.cap) / volScale.cap * (VOL_H - 22); // 量柱底边 H-18，给底部时间轴文字留空不重叠
        // 封顶柱加深色描边标记，与图上封顶明示对应，不静默截断
        return '<rect x="' + (p.x - 1).toFixed(1) + '" y="' + (H - 18 - vh).toFixed(1) + '" width="2" height="' + vh.toFixed(1) + '" fill="' + (p.v >= (prevClose || p.v) ? '#07916f' : '#e02b3c') + '" opacity="' + (cappedBar ? '0.95' : '0.6') + '"' + (cappedBar ? ' stroke="#374151" stroke-width="0.8" class="vol-capped"' : '') + '/>';
      }).join('') +
      '<text x="44" y="' + (H - VOL_H - 2) + '" font-size="10" fill="#9ca3af">成交量' + (volScale.capped ? '（量柱封顶 ' + fmtInt(volScale.cap) + '，峰值 ' + fmtInt(volScale.max) + '）' : '') + '</text>' +
      segLabels +
      '<line id="crossV" x1="0" y1="0" x2="0" y2="' + H + '" stroke="#74736b" stroke-width="1" style="display:none"/>' +
      '<line id="crossH" x1="44" y1="0" x2="' + PLOT_RIGHT + '" y2="0" stroke="#74736b" stroke-width="1" style="display:none"/>' +
      '</svg>';
    bindCrosshair(wrap, '#intraSvg', priceLine, (p) => marketHHMM(p.t, sym) + ' 价格 ' + fmtNum(p.v) + (p.vol != null ? ' · 量 ' + fmtInt(p.vol) + (volScale.capped && p.vol > volScale.cap ? '（量柱封顶显示）' : '') : ''));
  })();
}
function bindCrosshair(wrap, svgSel, pts, labelFn) {
  const svg = $(svgSel, wrap); if (!svg) return;
  const legend = $('#chartLegend', wrap);
  const cv = $('#crossV', wrap), ch = $('#crossH', wrap);
  const onMove = (clientX, clientY) => {
    const rect = svg.getBoundingClientRect();
    const scaleX = 760 / rect.width;
    const x = (clientX - rect.left) * scaleX;
    let best = null, bd = Infinity;
    pts.forEach(p => { const d = Math.abs(p.x - x); if (d < bd) { bd = d; best = p; } });
    if (!best || bd > 30) { if (cv) cv.style.display = 'none'; if (ch) ch.style.display = 'none'; return; }
    if (cv) { cv.setAttribute('x1', best.x); cv.setAttribute('x2', best.x); cv.style.display = ''; }
    if (ch) { ch.setAttribute('y1', best.y); ch.setAttribute('y2', best.y); ch.style.display = ''; }
    if (legend) legend.textContent = labelFn(best);
  };
  svg.addEventListener('mousemove', e => onMove(e.clientX, e.clientY));
  svg.addEventListener('touchmove', e => { const t = e.touches[0]; if (t) onMove(t.clientX, t.clientY); }, { passive: true });
  svg.addEventListener('mouseleave', () => { if (cv) cv.style.display = 'none'; if (ch) ch.style.display = 'none'; });
}
async function renderCandleChart(wrap, sym, period) {
  const data = await api('getcandlesticks', { symbol: requestSymbol(sym), period, count: 120 }, { ttl: 55000 });
  const candles = (data.candles || []).map(c => ({
    t: tsToDate(c.timestamp), open: num(c.open), high: num(c.high), low: num(c.low), close: num(c.close), volume: num(c.volume) || 0
  })).filter(c => c.t && c.close != null);
  if (!candles.length) { wrap.innerHTML = ''; return; }
  const W = 760, H = 300, VOL_H = 56, priceH = H - VOL_H - 8;
  let lo = Math.min.apply(null, candles.map(c => c.low)), hi = Math.max.apply(null, candles.map(c => c.high));
  const pad = (hi - lo) * 0.06 || 1; lo -= pad; hi += pad;
  const X = (i) => 44 + i * (W - 64) / Math.max(1, candles.length - 1);
  const Y = (v) => 8 + (1 - (v - lo) / (hi - lo)) * (priceH - 16);
  const maxVol = Math.max.apply(null, candles.map(c => c.volume)) || 1;
  const bw = Math.max(2, (W - 64) / candles.length * 0.6);
  const pts = candles.map((c, i) => ({ x: X(i), y: Y(c.close), ...c }));
  const last = stockState.quote ? num(stockState.quote.lastDone) : null;
  wrap.innerHTML =
    '<div class="chart-legend" id="chartLegend">' + esc(marketDateStr(candles[candles.length - 1].t, sym)) + ' 收 ' + esc(fmtNum(candles[candles.length - 1].close)) + '</div>' +
    '<svg id="candleSvg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' +
    [0, 1, 2, 3, 4].map(i => {
      const v = lo + (hi - lo) * i / 4, y = Y(v);
      return '<line x1="44" y1="' + y.toFixed(1) + '" x2="' + (W - 20) + '" y2="' + y.toFixed(1) + '" stroke="#e5e3dc" stroke-width="1"/>' +
        '<text x="40" y="' + (y + 3).toFixed(1) + '" font-size="10" fill="#74736b" text-anchor="end">' + fmtNum(v) + '</text>';
    }).join('') +
    (stockState.chartType === 'line'
      ? '<path d="' + pts.map((p, i) => (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' ') + '" fill="none" stroke="#2563eb" stroke-width="1.6"/>'
      : pts.map(p => {
        const up = p.close >= p.open, col = up ? '#07916f' : '#e02b3c';
        return '<line x1="' + p.x.toFixed(1) + '" y1="' + Y(p.high).toFixed(1) + '" x2="' + p.x.toFixed(1) + '" y2="' + Y(p.low).toFixed(1) + '" stroke="' + col + '" stroke-width="1"/>' +
          '<rect x="' + (p.x - bw / 2).toFixed(1) + '" y="' + Y(Math.max(p.open, p.close)).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(1, Math.abs(Y(p.open) - Y(p.close))).toFixed(1) + '" fill="' + col + '"/>';
      }).join('')) +
    (last != null && last >= lo && last <= hi
      ? '<line x1="44" y1="' + Y(last).toFixed(1) + '" x2="' + (W - 20) + '" y2="' + Y(last).toFixed(1) + '" stroke="#2563eb" stroke-width="1" stroke-dasharray="4 3"/>' : '') +
    candles.map((c, i) => {
      const vh = c.volume / maxVol * (VOL_H - 22); // 同分时：量柱底边 H-18，不压底部日期轴文字
      return '<rect x="' + (X(i) - bw / 2).toFixed(1) + '" y="' + (H - 18 - vh).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + vh.toFixed(1) + '" fill="' + (c.close >= c.open ? '#07916f' : '#e02b3c') + '" opacity="0.6"/>';
    }).join('') +
    '<text x="44" y="' + (H - VOL_H - 2) + '" font-size="10" fill="#9ca3af">成交量</text>' +
    '<text x="44" y="' + (H - 4) + '" font-size="10" fill="#9ca3af">' + esc(marketDateStr(candles[0].t, sym)) + '</text>' +
    '<text x="' + (W - 20) + '" y="' + (H - 4) + '" font-size="10" fill="#9ca3af" text-anchor="end">' + esc(marketDateStr(candles[candles.length - 1].t, sym)) + '</text>' +
    '<line id="crossV" x1="0" y1="0" x2="0" y2="' + H + '" stroke="#74736b" stroke-width="1" style="display:none"/>' +
    '<line id="crossH" x1="44" y1="0" x2="' + (W - 20) + '" y2="0" stroke="#74736b" stroke-width="1" style="display:none"/>' +
    '</svg>';
  bindCrosshair(wrap, '#candleSvg', pts, (p) =>
    marketDateStr(p.t, sym) + ' 开 ' + fmtNum(p.open) + ' 高 ' + fmtNum(p.high) + ' 低 ' + fmtNum(p.low) + ' 收 ' + fmtNum(p.close) + ' · 量 ' + fmtInt(p.volume));
}

/* ---- 资金流向 / 逐笔 ---- */
async function loadCapitalFlow() {
  const card = $('#flowCard'), body = $('#flowBody');
  if (!card || !body) return;
  try {
    const data = await api('getcapitalflow', { symbol: requestSymbol(stockState.symbol) }, { ttl: 55000 });
    if (!data.available) { card.hidden = true; return; }
    const flow = (data.flow || []).map(f => ({ t: tsToDate(f.timestamp), v: num(f.inflow) })).filter(f => f.t && f.v != null);
    const dist = data.distribution || {};
    const distVals = [dist.inLarge, dist.outLarge, dist.inMedium, dist.outMedium, dist.inSmall, dist.outSmall].map(num);
    if (!flow.length && !distVals.some(v => v != null && v !== 0)) { card.hidden = true; return; }
    card.hidden = false;
    const inL = num(dist.inLarge) || 0, outL = num(dist.outLarge) || 0;
    const inM = num(dist.inMedium) || 0, outM = num(dist.outMedium) || 0;
    const inS = num(dist.inSmall) || 0, outS = num(dist.outSmall) || 0;
    const totalNet = flow.length ? flow[flow.length - 1].v : 0;
    const mainNet = inL - outL, retailNet = inS - outS;
    const money = (v) => (v >= 0 ? '+' : '') + fmtMoney(v);
    const area = flow.length > 1 ? sparkSVG(flow.map(f => f.v), 0, 700, 90, { color: totalNet >= 0 ? '#07916f' : '#e02b3c' }) : '';
    const barRow = (label, inn, out) => {
      const tot = Math.abs(inn) + Math.abs(out) || 1;
      return '<div><div class="small" style="display:flex;justify-content:space-between"><span>' + label + '</span><span>流入 ' + fmtMoney(inn) + ' · 流出 ' + fmtMoney(out) + '</span></div>' +
        '<div class="dist-bar"><div style="width:' + (Math.abs(inn) / tot * 100).toFixed(1) + '%;background:#07916f"></div><div style="width:' + (Math.abs(out) / tot * 100).toFixed(1) + '%;background:#e02b3c"></div></div></div>';
    };
    body.innerHTML =
      '<div class="flow-stats">' +
      '<div class="flow-stat"><div class="fs-label">今日累计净流入</div><div class="fs-val num ' + (totalNet >= 0 ? 'up' : 'down') + '">' + money(totalNet) + '</div></div>' +
      '<div class="flow-stat"><div class="fs-label">主力净流入（大单）</div><div class="fs-val num ' + (mainNet >= 0 ? 'up' : 'down') + '">' + money(mainNet) + '</div></div>' +
      '<div class="flow-stat"><div class="fs-label">散户净流入（小单）</div><div class="fs-val num ' + (retailNet >= 0 ? 'up' : 'down') + '">' + money(retailNet) + '</div></div></div>' +
      (area ? '<div style="overflow-x:auto;overscroll-behavior:contain">' + area + '</div><div class="tiny muted">累计净流入趋势</div>' : '') +
      '<div style="margin-top:12px;display:grid;gap:10px">' +
      barRow('大单', inL, outL) + barRow('中单', inM, outM) + barRow('小单', inS, outS) + '</div>' +
      '<div class="dist-legend" style="margin-top:8px"><span><i style="display:inline-block;width:10px;height:10px;background:#07916f;border-radius:2px"></i> 流入</span><span><i style="display:inline-block;width:10px;height:10px;background:#e02b3c;border-radius:2px"></i> 流出</span></div>';
  } catch (e) { card.hidden = true; }
}
async function loadTrades() {
  const card = $('#tradeCard'), body = $('#tradeBody');
  if (!card || !body) return;
  try {
    const data = await api('gettrades', { symbol: requestSymbol(stockState.symbol) }, { ttl: 10000 });
    const trades = (data.trades || []).filter(tr => tr && num(tr.price) != null).slice(0, 20);
    if (!trades.length) { card.hidden = true; return; }
    card.hidden = false;
    const dirText = (d, t) => {
      if (d === 1) return '<span class="up">主动买</span>';
      if (d === 0) return '<span class="down">主动卖</span>';
      return '<span class="muted">中性</span>';
    };
    body.innerHTML = '<div class="list-scroll"><table class="trades-table"><thead><tr><th>时间</th><th>价格</th><th>成交量</th><th>方向</th></tr></thead><tbody>' +
      trades.map(tr =>
        '<tr><td>' + esc(marketHHMM(tsToDate(tr.timestamp), stockState.symbol)) + '</td><td class="num">' + esc(fmtNum(tr.price) || '') + '</td><td class="num">' + esc(fmtInt(tr.volume) || '') + '</td><td>' + dirText(num(tr.direction), tr.tradeType) + '</td></tr>'
      ).join('') + '</tbody></table></div>';
  } catch (e) { card.hidden = true; }
}

/* ---- 三组数据卡 ---- */
function renderDataCards() {
  const grid = $('#dataGrid'); if (!grid) return;
  const q = stockState.quote;
  if (!q) { grid.innerHTML = ''; return; }
  const row = (k, v) => v == null || String(v).trim() === '' ? '' : '<div class="kv-row"><span class="k">' + k + '</span><span class="v num">' + esc(v) + '</span></div>';
  const price = num(q.lastDone), prev = num(q.prevClose);
  const amp = (num(q.high) != null && num(q.low) != null && prev) ? ((num(q.high) - num(q.low)) / prev * 100).toFixed(2) + '%' : null;
  const mktCap = (num(q.totalShares) != null && price != null) ? fmtMoney(num(q.totalShares) * price) : null;
  const circCap = (num(q.circulatingShares) != null && price != null) ? fmtMoney(num(q.circulatingShares) * price) : null;
  const pre = q.preMarket && num(q.preMarket.lastDone) != null ? fmtNum(q.preMarket.lastDone) : null;
  const post = q.postMarket && num(q.postMarket.lastDone) != null ? fmtNum(q.postMarket.lastDone) : null;
  const v = stockState.valuation || {};
  // 市盈率（静）=现价/每股收益、市净率=现价/每股净资产、市盈率 TTM=现价/
  // 每股收益 TTM（2026-12-14 线上交叉验证：NVDA 现价127.53/eps4.982=25.60
  // 与同行表 self pe 25.598 一致；127.53/bps11.065=11.53 与 self pb
  // 11.5256 一致；127.53/epsTtm9.388=13.58 与估值 desc「当前市盈率13.58」
  // 一致）。分母非正（亏损/净资产为负）时倍数无意义，隐藏该行；估值 tab
  // 回填的 stockState.valuation 仅作报价字段缺失时的兜底，且兜底值须
  // 为正：分母已知非正（亏损/净资产为负）时倍数无意义，估值 tab 回填
  // 的负倍数（或与亏损矛盾的正倍数）不得让该行重新出现。现价缺失/
  // 非正时倍数行一律隐藏：现价 0 不得算出 0 倍数，兜底值也不回填。
  const multiple = (denom, fallback) => {
    const d = num(denom), f = num(fallback);
    if (price == null || price <= 0) return null;
    if (d != null && d <= 0) return null;
    if (d > 0) return price / d;
    return f != null && f > 0 ? f : null;
  };
  const peStatic = multiple(q.eps, v.pe);
  const pbVal = multiple(q.bps, v.pb);
  const peTtm = multiple(q.epsTtm, v.peTtm);
  const card = (title, rows, cls) => {
    const body = rows.join('');
    return body ? '<section class="card data-card' + (cls ? ' ' + cls : '') + '"><h3>' + title + '</h3>' + body + '</section>' : '';
  };
  grid.innerHTML =
    card('交易', [
      row('最新价', fmtNum(q.lastDone)), row('涨跌额', num(q.change) != null ? (num(q.change) > 0 ? '+' : '') + fmtNum(q.change) : null),
      row('涨跌幅', num(q.changeRate) != null ? (num(q.changeRate) > 0 ? '+' : '') + num(q.changeRate).toFixed(2) + '%' : null),
      row('今开', fmtNum(q.open)), row('最高', fmtNum(q.high)), row('最低', fmtNum(q.low)),
      row('昨收', fmtNum(q.prevClose)), row('成交量', fmtInt(q.volume)), row('成交额', fmtMoney(q.turnover)),
      row('振幅', amp)
    ]) +
    card('市值与股本', [
      row('总市值', mktCap), row('流通市值', circCap),
      row('总股本', fmtInt(q.totalShares)), row('流通股本', fmtInt(q.circulatingShares)),
      row('每手股数', q.lotSize), row('每股净资产', fmtNum(q.bps)),
      row('每股收益', fmtNum(q.eps)), row('每股收益 TTM', fmtNum(q.epsTtm)),
      row('交易货币', q.currency), row('交易所', q.exchange), row('板块', q.board)
    ]) +
    card('估值与盈利', [
      row('市盈率 TTM', peTtm != null ? fmtNum(peTtm) : null),
      row('市盈率（静）', peStatic != null ? fmtNum(peStatic) : null),
      row('市净率', pbVal != null ? fmtNum(pbVal) : null),
      row('股息率', dividendYieldText(q)),
      row('盘前价', pre), row('盘后价', post)
    ], 'data-card-shrink'); // 内容少时高度随内容收缩，不被网格等高撑出下半部留白
}

/* ---- 9 个 Tab ---- */
async function renderStockTab() {
  const body = $('#stockTabBody'); if (!body) return;
  const tab = stockState.tab, sym = stockState.symbol;
  const gen = ++stockTabGen;
  body.hidden = false;
  body.innerHTML = '<div class="muted small" style="padding:12px">加载中…</div>';
  try {
    if (tab === '概览') await renderTabOverview(body, sym, gen);
    else if (tab === '新闻') await renderTabNews(body, sym, gen);
    else if (tab === '讨论') await renderTabTopics(body, sym, gen);
    else if (tab === '财务') await renderTabFinancials(body, sym, gen);
    else if (tab === '预测') await renderTabAnalyst(body, sym, gen);
    else if (tab === '估值') await renderTabValuation(body, sym, gen);
    else if (tab === '股东') await renderTabShareholders(body, sym, gen);
    else if (tab === '简况') await renderTabProfile(body, sym, gen);
    else if (tab === '一周回顾') await renderTabWeek(body, sym, gen);
  } catch (e) {
    if (gen !== stockTabGen) return; // 旧 tab 失败不扰动新 tab 屏面
    body.innerHTML = '<div class="err">加载失败：' + esc(formatError(e)) + '</div>';
  }
  if (gen !== stockTabGen) return; // 已切走：不改 hidden、不重绘数据卡
  // 无数据整段隐藏（2026-12-14 国企指数估值 tab 真机复核）：各 tab 无数据时
  // 只把 innerHTML 置空还不够——外层 .card 自带 padding/边框/圆角，空内容
  // 仍呈现为一条空白白色圆角条。内容为空时连卡片一起 hidden；有内容
  // （含加载中/报错）照常显示。估值 tab 按钮保留：隐藏它须先预取估值+
  // 对比两接口才能确定无数据，会引入闪烁/竞态且多两请求，故只藏内容区。
  body.hidden = !body.innerHTML.trim();
  renderDataCards();
}
/* 详情页日期字段格式化（2026-12-14 线上实测三股对照）：EPS 预测
 * startDate/endDate 是 forecast_start/end_date 秒级时间戳（UTC 零点，
 * NVDA 末行 1796947200/0、NIO 1796169600/0、700.HK 1795478400/0），
 * 相邻行首尾相接（NVDA 41/41 对），是该组预测值的有效区间而非财报期；
 * 末行 endDate="0" 为未结束哨兵。公司行动 date 是 YYYYMMDD
 * （NVDA 20261223）；简况 founded/listingDate 已是年份/ISO 日期、
 * 财务/股东/一致预期 period 已是 Q3 2027 类文本，原样保留。纯长数字
 * 一律不得直显：秒/毫秒时间戳按 UTC 取日（与北京时间同日；用本地
 * 时区美东会退一天），0/空/超范围返回空，已可读文本原样返回。 */
function fmtDetailDate(v) {
  if (v == null) return '';
  const s = String(v).trim();
  if (!s || s === '0') return '';
  const iso = s.match(/^(\d\d\d\d)[-/](\d\d)[-/](\d\d)/);
  if (iso) return iso[1] + '-' + iso[2] + '-' + iso[3];
  if (/^\d\d\d\d\d\d\d\d$/.test(s)) {
    const mo = +s.slice(4, 6), dy = +s.slice(6, 8);
    return (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31)
      ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) : '';
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = num(s);
    if (n == null || n <= 0) return '';
    if (n >= 1e12 && n < 4102444800000) return new Date(n).toISOString().slice(0, 10);
    if (n >= 1e8 && n < 4102444800) return new Date(n * 1000).toISOString().slice(0, 10);
    return n < 1e8 ? s : ''; // 年份等短数字保留；超范围长数字不直显
  }
  return s;
}
function forecastEpsLabel(f) {
  const start = fmtDetailDate(f && f.startDate), end = fmtDetailDate(f && f.endDate);
  if (start && end) return start === end ? start : start + ' – ' + end;
  if (start) return start + ' 起'; // endDate=0 未结束（最新一组预测）
  if (end) return '至 ' + end;
  return '预测值';
}
/* 股息率口径（2026-12-14 线上实测交叉验证）：报价 dividendYield 并非
 * 百分比，而是每股股息金额——00700.HK 为 5.316，同行表 divYld 1.5311%
 * ×昨收347.2=5.316；NVDA 0.76=0.5959%×127.53；600519.SH 52.023≈同行表
 * dps 51.95，divYld 3.3737%×1542=52.023。故真股息率=该金额/现价×100
 * （00700:5.316/351.2=1.51%，NVDA:0.76/127.53=0.60%，茅台:3.36%）。
 * 旧渲染 ×100 显示 531.60% 为错；直显 5.32% 同样不实（茅台会显示
 * 52.02%）。现价缺失/非正时隐藏，不占位。 */
function dividendYieldText(q) {
  const dps = num(q && q.dividendYield), price = num(q && q.lastDone);
  if (dps == null || price == null || price <= 0) return null;
  return (dps / price * 100).toFixed(2) + '%';
}
/* 估值 metrics 当前值：接口无 value/current 字段，当前值是 list（近1年
 * 序列）末点——NVDA list 313 点末点 13.58，与 desc「当前市盈率
 * 13.58」、现价/epsTtm 13.584 三方一致。low/high/median 语义
 * （2026-12-14 线上实测 NVDA+AAPL 两股 pe/pb 四组）：median≈list
 * 中位数（NVDA pe 32.78 与 list 中位数全等，pb 26.69 vs 26.68、
 * AAPL pb 44.33 vs 44.31 为上游未舍入计算的 0.01~0.02 差）；
 * low/high≈list 的 20/80 分位（NVDA pe 27.77/43.84 vs p20/p80
 * 27.75/44.04，区间内点数占 59.7%；AAPL 两组同理约六成），即
 * desc 所称「合理区间」而非序列极值（NVDA pe 极值 13.37/47.71），
 * 当前值落在区间外是正常形态。desc 为上游原文（后端 indicator=
 * pe/pb 分别拉取透传、前端仅去标签）：NVDA 两卡同为 98.85% 不是
 * 串数据——两 desc 的指标名/当前值/行业排名（10/89 vs 75/89）/
 * 行业中位数（8.35 vs 2.57）各异，且两 list 中高于当前值的点数
 * 恰同为 308/313；该百分位上游按自身窗口计算（与 list 粗算
 * 98.40% 略差，AAPL 33.46%/54.62% vs 粗算 33.23%/53.99% 同理），
 * 前端不复算、原文保留。list 为空时回退旧字段名，仍无则隐藏该卡。 */
function metricCurrent(m) {
  const list = m && Array.isArray(m.list) ? m.list : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const v = num(list[i] && list[i].value);
    if (v != null) return v;
  }
  return num(m && (m.value ?? m.current ?? m.latest ?? m.now));
}
let stockTabGen = 0; // tab 渲染轮次：快速切 tab 时旧响应回写一律丢弃
/* 分析师无数据形态（2026-12-14 线上实测 HSCEI.HK / .SPX.US）：getanalyst
 * 返回 rating:{}、target:{}，空对象为真值，旧判断会渲染“共 0 家”/全零
 * 评级条/空白目标价行。按“接口没有的数据不体现在页面上”，rating/target
 * 须有有效字段才算有数据：评级任一档位计数（buy/over/hold/under/
 * sell/noOpinion）为正数；目标价 highest/lowest 任一为正数（prevClose
 * 不是目标价，不计）。全零/全空字符串同样视为无数据整段隐藏；有真实
 * 数据的个股（如 NVDA.US）显示不变。 */
/* 评级档位全集（2026-12-14 线上实测 getanalyst rating 原始字段）：
 * NIO.US {buy:12, over:4, hold:6, under:1, sell:0, noOpinion:0,
 * total:23}、NVDA.US {buy:40, over:11, hold:12, under:0, sell:2,
 * noOpinion:3, total:68}，两股六档之和均与 total 相等。旧概览只显
 * 买入/持有/卖出（蔚来合计 18≠23）、预测 tab 漏无意见（英伟达
 * 65≠68）。现两处均显全部档位（无意见为 0 时不占位，合计不受
 * 影响）；总数以六档之和为准，上游 total 与分项和不符时也不留
 * 对不上的数字。仅 total 有值、分项全零时无分布信息，视为无数据。 */
function analystRatingTiers(r) {
  return [
    ['buy', '买入', '#16a34a'], ['over', '增持', '#22c55e'],
    ['hold', '持有', '#eab308'], ['under', '减持', '#f97316'],
    ['sell', '卖出', '#dc2626'], ['noOpinion', '无意见', '#9ca3af']
  ].map(([key, label, color]) => ({ key, label, color, count: Math.max(0, num(r && r[key]) || 0) }));
}
function hasAnalystRating(r) {
  if (!r || typeof r !== 'object') return false;
  return analystRatingTiers(r).some(t => t.count > 0);
}
function analystRatingTotal(r) {
  const sum = analystRatingTiers(r).reduce((s, t) => s + t.count, 0);
  if (sum > 0) return sum;
  const total = num(r && r.total);
  return total != null && total > 0 ? total : 0;
}
function hasAnalystTarget(t) {
  if (!t || typeof t !== 'object') return false;
  return [t.highest, t.lowest].some(v => { const n = num(v); return n != null && n > 0; });
}
async function renderTabOverview(body, sym, gen) {
  const q = stockState.quote || {};
  const [valData, analyst, profile, news] = await Promise.all([
    api('getvaluationdata', { symbol: requestSymbol(sym) }, { ttl: 300000 }).catch(() => null),
    api('getanalyst', { symbol: requestSymbol(sym) }, { ttl: 300000 }).catch(() => null),
    api('getcompanyprofile', { symbol: requestSymbol(sym) }, { ttl: 300000 }).catch(() => null),
    api('getnews', { symbol: requestSymbol(sym), limit: 5 }, { ttl: 55000 }).catch(() => null)
  ]);
  if (gen !== stockTabGen) return;
  const price = num(q.lastDone);
  const mktCap = (num(q.totalShares) != null && price != null) ? fmtMoney(num(q.totalShares) * price) : null;
  // 市盈率 TTM 取 metrics pe 当前值（list 末点，见 metricCurrent 注释）；
  // 旧取 history（月频）末点为上月值（NVDA 16.69 vs 当前 13.58）已弃。
  // metrics 无数据时回退现价/epsTtm 派生，仍无则隐藏该格。负/零倍数
  // 口径全站统一：当前值已知非正（亏损，如蔚来 -34.10）隐藏该格，
  // 不回退派生出与之矛盾的正倍数；派生亦须现价与 epsTtm 均为正。
  const peMetric = valData && Array.isArray(valData.metrics) ? valData.metrics.find(m => m && m.key === 'pe') : null;
  const peCurrent = metricCurrent(peMetric);
  const pe = peCurrent != null
    ? (peCurrent > 0 ? peCurrent : null)
    : ((price != null && price > 0 && num(q.epsTtm) > 0) ? price / num(q.epsTtm) : null);
  const cell = (k, v) => v == null ? '' : '<div class="flow-stat"><div class="fs-label">' + k + '</div><div class="fs-val num">' + esc(v) + '</div></div>';
  const sumCells = [cell('总市值', mktCap), cell('市盈率 TTM', pe != null ? fmtNum(pe) : null), cell('成交额', fmtMoney(q.turnover)), cell('股息率', dividendYieldText(q))].join('');
  const acts = profile && profile.acts ? profile.acts.filter(a => a &&
    [a.date, a.action, a.type, a.desc].some(x => String(x || '').trim())).slice(0, 5) : [];
  const newsItems = news && news.items ? news.items.filter(n => n && String(n.title || '').trim()).slice(0, 5) : [];
  const rating = analyst && hasAnalystRating(analyst.rating) ? analyst.rating : null;
  body.innerHTML =
    (sumCells ? '<div class="flow-stats" style="grid-template-columns:repeat(4,1fr)">' + sumCells + '</div>' : '') +
    (rating ? '<div class="card-head" style="margin-top:16px"><h3>分析师预测</h3><a class="right small" href="javascript:void(0)" id="gotoForecast" style="color:var(--accent)">查看预测详情 →</a></div>' +
      '<div class="small">' + analystRatingTiers(rating)
        .filter(t => t.key !== 'noOpinion' || t.count > 0)
        .map(t => t.label + ' ' + t.count).join(' · ') +
        '（共 ' + analystRatingTotal(rating) + ' 家）</div>' : '') +
    (acts.length ? '<div class="card-head" style="margin-top:16px"><h3>公司行动</h3></div>' +
      acts.map(a => '<div class="kv-row"><span class="k">' + esc([fmtDetailDate(a.date), a.action || a.type || ''].filter(Boolean).join(' ')) + '</span><span class="v" style="font-weight:400;text-align:right">' + esc(a.desc || '') + '</span></div>').join('') : '') +
    (newsItems.length ? '<div class="card-head" style="margin-top:16px"><h3>最新新闻</h3><a class="right small" href="javascript:void(0)" id="gotoNews" style="color:var(--accent)">全部新闻 →</a></div>' +
      newsItems.map(n => '<div class="news-item" data-url="' + esc(n.url || '') + '"><div class="ni-title">' + esc(n.title) + '</div><div class="ni-meta">' + esc(hhmm(n.publishedAt)) + '</div></div>').join('') : '');
  const gf = $('#gotoForecast', body); if (gf) gf.addEventListener('click', () => switchStockTab('预测'));
  const gn = $('#gotoNews', body); if (gn) gn.addEventListener('click', () => switchStockTab('新闻'));
  $$('.news-item', body).forEach(el => el.addEventListener('click', () => openUrl(el.dataset.url)));
}
function switchStockTab(tab) {
  stockState.tab = tab;
  $$('#stockTabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === tab));
  renderStockTab();
}
async function renderTabNews(body, sym, gen) {
  const data = await api('getnews', { symbol: requestSymbol(sym), limit: 20 }, { ttl: 55000 });
  if (gen !== stockTabGen) return;
  const items = (data.items || []).filter(n => n && (String(n.title || '').trim() || stripTags(n.description).trim()))
    .sort((a, b) => (num(b.publishedAt) || 0) - (num(a.publishedAt) || 0));
  if (!items.length) { body.innerHTML = ''; return; }
  body.innerHTML = '<div class="tab-scroll">' + items.map((n, idx) =>
    '<div class="news-item stagger-in" style="--i:' + Math.min(idx, 20) + '" data-url="' + esc(n.url || '') + '"><div class="ni-title">' + esc(n.title) + '</div>' +
    (n.description ? '<div class="ni-meta">' + esc(stripTags(n.description).slice(0, 120)) + '</div>' : '') +
    '<div class="ni-meta">' + esc([hhmm(n.publishedAt),
      n.commentsCount != null ? '评论 ' + fmtInt(n.commentsCount) : '',
      n.likesCount != null ? '点赞 ' + fmtInt(n.likesCount) : ''].filter(Boolean).join(' · ')) + '</div></div>'
  ).join('') + '</div>';
  $$('.news-item', body).forEach(el => el.addEventListener('click', () => openUrl(el.dataset.url)));
}
async function renderTabTopics(body, sym, gen) {
  const data = await api('gettopics', { symbol: requestSymbol(sym), limit: 20 }, { ttl: 55000 });
  if (gen !== stockTabGen) return;
  const items = (data.items || []).filter(t => t && (stripTags(t.title).trim() || stripTags(t.description).trim()));
  if (!items.length) { body.innerHTML = ''; return; }
  body.innerHTML = '<div class="tab-scroll">' + items.map(t =>
    '<div class="news-item" data-url="' + esc(t.url || '') + '"><div class="ni-title">' + esc(stripTags(t.title)) + '</div>' +
    (t.description ? '<div class="ni-meta">' + esc(stripTags(t.description).slice(0, 120)) + '</div>' : '') +
    '<div class="ni-meta">' + esc([t.authorName || '匿名', t.createdAt ? hhmm(t.createdAt) : '',
      t.commentsCount != null ? '评论 ' + fmtInt(t.commentsCount) : '',
      t.likesCount != null ? '点赞 ' + fmtInt(t.likesCount) : '',
      t.viewsCount != null ? '阅读 ' + fmtInt(t.viewsCount) : ''].filter(Boolean).join(' · ')) + '</div></div>'
  ).join('') + '</div>';
  $$('.news-item', body).forEach(el => el.addEventListener('click', () => openUrl(el.dataset.url)));
}
async function renderTabFinancials(body, sym, gen) {
  const data = await api('getfinancials', { symbol: requestSymbol(sym) }, { ttl: 300000 });
  if (gen !== stockTabGen) return;
  // 真实结构（2026-12-14 线上实测）：reports=[{kind:'BS'|'CF'|'IS',
  // indicators:[{title,accounts:[{name,percent,values:[{period,value}]}]}]}]。
  // 指数（HSCEI.HK/.SPX.US）indicators/accounts 齐全但 values 全为空数组，
  // 旧 Object.entries 渲染会打出 [object Object] 行；个股（NVDA.US）values
  // 有 47 期。现只渲染每科目最新一期真实值，无值科目/报表整段跳过，
  // 全部无值则整 tab 隐藏（renderStockTab 连卡片一起 hidden）。
  const KIND_LABELS = { BS: '资产负债表', CF: '现金流量表', IS: '利润表' };
  const fmtVal = (a, v) => {
    const n = num(v); if (n == null) return null;
    if (a.percent) return fmtNum(n) + '%'; // percent 科目上游已是百分数值（如毛利率 74.82）
    return Math.abs(n) >= 1e4 ? fmtMoney(n) : fmtNum(n);
  };
  const sections = (data.reports || []).map(r => {
    const rows = [];
    let period = '';
    (r.indicators || []).forEach(ind => (ind.accounts || []).forEach(a => {
      const latest = (a.values || []).find(v => v && num(v.value) != null);
      if (!latest) return;
      if (!period && latest.period) period = latest.period;
      rows.push('<div class="kv-row"><span class="k">' + esc(a.name || ind.title || '') + '</span><span class="v num">' + esc(fmtVal(a, latest.value)) + '</span></div>');
    }));
    if (!rows.length) return '';
    return '<h3 style="margin:14px 0 6px">' + esc(KIND_LABELS[r.kind] || r.kind || '财务报表') +
      (period ? ' · ' + esc(fmtDetailDate(period)) : '') + '</h3>' + rows.join('');
  }).filter(Boolean);
  body.innerHTML = sections.length ? '<div class="tab-scroll">' + sections.join('') + '</div>' : ''; // 三张报表行数多，tab 内滚动不拉长页面
}
async function renderTabAnalyst(body, sym, gen) {
  const data = await api('getanalyst', { symbol: requestSymbol(sym) }, { ttl: 300000 });
  if (gen !== stockTabGen) return;
  // rating/target 空对象（或全零）视为无数据：各区块独立判断，全部无数据整 tab 空白隐藏
  const r = data && hasAnalystRating(data.rating) ? data.rating : null;
  const target = data && hasAnalystTarget(data.target) ? data.target : null;
  const epsList = data && data.forecastEps ? data.forecastEps.filter(f => f && [f.mean, f.lowest, f.highest].some(v => num(v) != null)) : [];
  const consensusDetails = data && data.consensus && data.consensus[0] && data.consensus[0].details
    ? data.consensus[0].details.filter(d => d && (num(d.estimate) != null || num(d.actual) != null)) : [];
  const hasEps = epsList.length > 0;
  const hasConsensus = consensusDetails.length > 0;
  if (!r && !target && !hasEps && !hasConsensus) { body.innerHTML = ''; return; }
  let html = '';
  if (r) {
    const total = analystRatingTotal(r);
    html += '<h3 style="margin-bottom:8px">综合评级分布</h3>' + analystRatingTiers(r)
      .filter(t => t.key !== 'noOpinion' || t.count > 0)
      .map(t => '<div class="rating-bar"><span class="rb-label">' + t.label + '</span><div class="rb-track"><div class="rb-fill" style="width:' + (total ? t.count / total * 100 : 0) + '%;background:' + t.color + '"></div></div><span class="rb-num">' + t.count + '</span></div>')
      .join('') + '<div class="small muted">共 ' + total + ' 家机构评级</div>';
  }
  if (target) {
    // 只渲染有值的目标价行，缺失一侧不留空白行
    const targetRows = [['最高', target.highest], ['最低', target.lowest]]
      .filter(([, v]) => { const n = num(v); return n != null && n > 0; })
      .map(([label, v]) => '<div class="kv-row"><span class="k">' + label + '</span><span class="v num">' + esc(fmtNum(v) || '') + '</span></div>').join('');
    if (targetRows) html += '<h3 style="margin:16px 0 6px">目标价</h3>' + targetRows;
  }
  if (hasEps) {
    const recent = epsList.slice(-5).reverse();
    html += '<h3 style="margin:16px 0 6px">EPS 预测</h3>' + recent.map(f => {
      const parts = [];
      if (num(f.mean) != null) parts.push('均值 ' + fmtNum(f.mean));
      if (num(f.lowest) != null && num(f.highest) != null) parts.push('（' + fmtNum(f.lowest) + ' – ' + fmtNum(f.highest) + '）');
      const range = forecastEpsLabel(f); // 时间戳格式化为日期区间，endDate=0 显示「起」不留尾巴
      return '<div class="kv-row"><span class="k">' + esc(range) + '</span><span class="v num">' + esc(parts.join('')) + '</span></div>';
    }).join('');
  }
  if (hasConsensus) {
    const c = data.consensus[0];
    const keyLabel = { revenue: '营业收入', ebit: '息税前利润', net_income: '净利润', normalized_net_income: '净利润（调整后）', eps: '每股收益', normalized_eps: '每股收益（调整后）' };
    html += '<h3 style="margin:16px 0 6px">一致预期' + (c.periodText ? ' · ' + esc(fmtDetailDate(c.periodText)) : '') + '</h3>' +
      consensusDetails.map(d => {
        // 营收/利润类一致预期为千亿级金额（NVDA 营收 130265250480），
        // 与财务 tab 同口径用万/亿缩写；EPS 类小数值仍 fmtNum 两位。
        const fmtCons = (v) => Math.abs(num(v)) >= 1e4 ? fmtMoney(v) : fmtNum(v);
        const parts = [];
        if (num(d.estimate) != null) parts.push('预期 ' + fmtCons(d.estimate));
        if (num(d.actual) != null) parts.push('实际 ' + fmtCons(d.actual));
        if (d.comp === 'beat_est') parts.push('超预期');
        return '<div class="kv-row"><span class="k">' + esc(keyLabel[d.key] || d.name || d.key) + '</span><span class="v num">' + esc(parts.join(' · ')) + '</span></div>';
      }).join('');
  }
  body.innerHTML = html || '';
}
async function renderTabValuation(body, sym, gen) {
  const [valData, comp] = await Promise.all([
    api('getvaluationdata', { symbol: requestSymbol(sym) }, { ttl: 300000 }).catch(() => null),
    api('getvaluationcomparison', { symbol: requestSymbol(sym) }, { ttl: 300000 }).catch(() => null)
  ]);
  if (gen !== stockTabGen) return;
  stockState.valuation = {}; // 供数据卡兜底（无数据时保持隐藏）
  let html = '';
  // 估值指标卡：当前值=list 末点（metricCurrent 注释有交叉验证），
  // low/high=近1年合理区间（≈序列 20/80 分位，非极值，当前值可在
  // 区间外）、median=近1年中位数（后端 range=1）。卡面标签与此口径
  // 对齐，不再标「近1年区间」以免误读为极值范围；区间外时标记钳制
  // 在条端并注明低于/高于区间。pe 当前值实为市盈率 TTM，如实标注。
  // 股息率类指标上游已是百分数值（同行 divYld NVDA 0.596 即 0.60%），
  // 直显不 ×100。无当前值的指标整卡隐藏（无数据规则）。倍数类
  // （pe/pb/ps）当前值非正（亏损/负净资产，如蔚来 pe 当前 -34.10、
  // 区间 -12.05~-4.32）整卡隐藏，desc 原文随卡一并消失；股息率可为
  // 负且有意义，不受此限。当前值为正但区间界非正时区间段不显示
  // （负倍数界无意义、条位跨符号亦不可读），只留当前值。
  const metrics = (valData && Array.isArray(valData.metrics)) ? valData.metrics : [];
  const METRIC_LABELS = { pe: '市盈率 TTM', pb: '市净率', ps: '市销率', dvdYld: '股息率', divYld: '股息率' };
  const metricCardList = metrics.map(m => {
    const key = m.key || '';
    const isYld = key === 'dvdYld' || key === 'divYld';
    const isMultiple = key === 'pe' || key === 'pb' || key === 'ps';
    const v = metricCurrent(m);
    if (v == null || (isMultiple && v <= 0)) return '';
    const label = METRIC_LABELS[key] || key;
    const fmtV = (x) => isYld ? x.toFixed(2) + '%' : fmtNum(x);
    const lo = num(m.low), hi = num(m.high), median = num(m.median);
    let rangeHTML = '';
    if (lo != null && hi != null && hi > lo && (!isMultiple || (lo > 0 && hi > 0))) {
      const pct = Math.max(0, Math.min(100, (v - lo) / (hi - lo) * 100));
      const outside = v < lo ? '当前低于区间' : v > hi ? '当前高于区间' : '';
      rangeHTML = '<div class="rc-bar"><i' + (outside ? ' class="out"' : '') + ' style="left:' + pct.toFixed(1) + '%"></i></div>' +
        '<div class="rc-range">近1年合理区间 ' + esc(fmtV(lo)) + ' ~ ' + esc(fmtV(hi)) +
        (median != null && (!isMultiple || median > 0) ? ' · 近1年中位数 ' + esc(fmtV(median)) : '') +
        (outside ? ' · ' + outside : '') + '</div>';
    }
    const desc = stripTags(m.desc || '').trim();
    return '<div class="range-card"><div class="rc-name">' + esc(label) + '</div><div class="rc-val num">' + esc(fmtV(v)) + '</div>' +
      rangeHTML + (desc ? '<div class="rc-range" style="margin-top:6px">' + esc(desc) + '</div>' : '') + '</div>';
  }).filter(Boolean);
  // 只剩一张区间卡（如蔚来 PE 卡因负倍数隐藏、仅 PB）时占满整行宽，
  // 不留右半空白；两张时保持 auto-fit 并排，窄屏堆叠不变。
  if (metricCardList.length) {
    const single = metricCardList.length === 1;
    html += '<div class="range-cards' + (single ? ' range-cards-single' : '') + '" style="margin-bottom:14px;grid-template-columns:' +
      (single ? '1fr' : 'repeat(auto-fit,minmax(200px,1fr))') + '">' + metricCardList.join('') + '</div>';
  }
  // 负/零倍数口径全站统一：同行/行业表 PE/PB/PS 非正时单元格留空
  // （不写 --/暂无），整行无任何有效值时整行隐藏、整表随之隐藏。
  // 股息率/ROE/EPS 可为负且有意义（如蔚来 ROE -32.18%、EPS -0.08），
  // 照常显示并可单独撑行。
  const posOrNull = (x) => { const n = num(x); return n != null && n > 0 ? n : null; };
  const posMult = (x) => { const n = posOrNull(x); return n != null ? fmtNum(n) : ''; };
  const peers = comp && comp.peers ? comp.peers.filter(p => p && (p.name || p.symbol) &&
    ([p.pe, p.pb, p.ps].some(v => posOrNull(v) != null) || [p.divYld, p.roe].some(v => num(v) != null))) : [];
  // 行业表字段（2026-12-14 线上实测 NVDA）：pb=11.5256 为真市净率
  // （=现价127.53/报价bps11.065），bps=11.082 为每股净资产。旧表头
  // 「PB」下渲染 bps 属错标，现改渲染 pb 与表头对齐。行实为行业内
  // 公司（英伟达/台积电/博通，与同行表同批公司、另带 EPS），标题与
  // 首列据此标「行业内公司估值/公司」，不再标「行业」。EPS 两行同显
  // 9.31 为上游原值 2 位小数巧合：英伟达 eps 原始 "9.309127"、博通
  // "9.31"（台积电 15.3469 居中证明逐行映射无串行），不改数。
  const industry = comp && comp.industry ? comp.industry.filter(i => i && (i.name || i.symbol) &&
    ([i.pe, i.pb].some(v => posOrNull(v) != null) || num(i.eps) != null)) : [];
  // 供数据卡兜底：peTtm 取 metrics pe 当前值；市盈率（静）/市净率取
  // 同行表本股 pe/pb（报价 eps/bps 缺失时才用，见 renderDataCards）。
  // 非正倍数（亏损/负净资产）不回填，免得数据卡重现负倍数行。
  const selfPeer = peers.find(p => p.isSelf) || null;
  const peMetric = metrics.find(m => m && m.key === 'pe');
  stockState.valuation = {
    peTtm: posOrNull(metricCurrent(peMetric)),
    pe: selfPeer ? posOrNull(selfPeer.pe) : null,
    pb: selfPeer ? posOrNull(selfPeer.pb) : null
  };
  // 历史走势频率随股而异（2026-12-14 实测：NVDA 60 点月频、末点
  // 2026-12-01 值 16.69 与当前 TTM 13.58 不同时点；AAPL 156 点
  // 周频），按相邻时间戳中位间隔如实标注，不写死月频。
  const histPts = valData && valData.history ? valData.history.filter(h => h && num(h.value) != null) : [];
  const hist = histPts.map(h => num(h.value));
  if (hist.length > 1) {
    const gaps = histPts.slice(1).map((h, i) => (num(h.timestamp) - num(histPts[i].timestamp)) / 86400)
      .filter(g => g != null && g > 0).sort((a, b) => a - b);
    const medGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
    const freq = medGap == null ? '' : medGap >= 20 ? '月频' : medGap >= 5 ? '周频' : '日频';
    html += '<h3 style="margin-bottom:8px">市盈率历史走势' + (freq ? '（' + freq + '）' : '') + '</h3><div style="overflow-x:auto;overscroll-behavior:contain">' + sparkSVG(hist, null, 700, 120) + '</div>';
  }
  if (peers.length) {
    // divYld/roe 上游已是百分数值（NVDA 0.596/117.3644 即 0.60%/117.36%），
    // 直显不 ×100（旧渲染 59.59%/11736.44% 差 100 倍）。pe 口径
    // （2026-12-14 线上实测 NVDA）：同行/行业两表 pe 同为
    // 25.5979827929406081，与现价127.53/报价eps4.9820331950207469
    // =25.59798279294061 精确吻合，即市盈率（静）；现价/epsTtm
    // 9.3882572614107884=13.584 为区间卡市盈率 TTM，两口径不可混标。
    // 两表表头据此统一标「市盈率（静）」。
    html += '<h3 style="margin:16px 0 8px">同行估值对比</h3><div class="list-scroll"><table class="trades-table"><thead><tr><th style="text-align:left">公司</th><th>市盈率（静）</th><th>PB</th><th>PS</th><th>股息率</th><th>ROE</th></tr></thead><tbody>' +
      peers.map(p => '<tr' + (p.isSelf ? ' style="font-weight:700"' : '') + '><td style="text-align:left">' + esc(p.name || p.symbol) + (p.isSelf ? ' <span class="tag">本股</span>' : '') + '</td><td class="num">' + esc(posMult(p.pe)) + '</td><td class="num">' + esc(posMult(p.pb)) + '</td><td class="num">' + esc(posMult(p.ps)) + '</td><td class="num">' + (num(p.divYld) != null ? num(p.divYld).toFixed(2) + '%' : '') + '</td><td class="num">' + (num(p.roe) != null ? num(p.roe).toFixed(2) + '%' : '') + '</td></tr>').join('') + '</tbody></table></div>';
  }
  if (industry.length) {
    html += '<h3 style="margin:16px 0 8px">行业内公司估值</h3><div class="list-scroll"><table class="trades-table"><thead><tr><th style="text-align:left">公司</th><th>市盈率（静）</th><th>PB</th><th>EPS</th></tr></thead><tbody>' +
      industry.map(i => '<tr><td style="text-align:left">' + esc(i.name || i.symbol) + '</td><td class="num">' + esc(posMult(i.pe)) + '</td><td class="num">' + esc(posMult(i.pb)) + '</td><td class="num">' + esc(fmtNum(i.eps) || '') + '</td></tr>').join('') + '</tbody></table></div>';
  }
  body.innerHTML = html; // 全部为空时整段隐藏（空字符串）
}
async function renderTabShareholders(body, sym, gen) {
  const data = await api('getshareholders', { symbol: requestSymbol(sym) }, { ttl: 300000 });
  if (gen !== stockTabGen) return;
  const periods = (data.periods || []).map(p => ({
    period: p.period,
    holders: (p.holders || []).filter(h => h && (String(h.name || '').trim() || num(h.percentHeld) != null || num(h.sharesHeld) != null))
  })).filter(p => p.holders.length);
  if (!periods.length) { body.innerHTML = ''; return; }
  body.innerHTML = '<div class="tab-scroll">' + periods.map(p =>
    '<h3 style="margin:14px 0 6px">' + esc(p.period === '最新' ? '最新一期' : fmtDetailDate(p.period)) + '</h3>' +
    p.holders.map(h =>
      '<div class="kv-row"><span class="k">' + esc(h.name || '') + (h.title ? ' · ' + esc(h.title) : '') + '</span><span class="v num">' + (num(h.percentHeld) != null ? (num(h.percentHeld) * 100).toFixed(2) + '%' : '') + (num(h.sharesHeld) != null ? ' · ' + fmtInt(h.sharesHeld) + ' 股' : '') + '</span></div>').join('')
  ).join('') + '</div>'; // 多期股东行数多，tab 内滚动
}
async function renderTabProfile(body, sym, gen) {
  const data = await api('getcompanyprofile', { symbol: requestSymbol(sym) }, { ttl: 300000 });
  if (gen !== stockTabGen) return;
  const p = data.profile || {};
  // 以实际渲染行判定有无数据：全空 profile 仍含 sector:0/icon 等非空字段，
  // 旧 Object.values 判定会放行后渲染空白卡；指数仅公司全称/所属地区
  // 两项属稀疏但真实，保留显示。
  const row = (k, v) => (v == null || String(v).trim() === '') ? '' : '<div class="kv-row"><span class="k">' + k + '</span><span class="v" style="font-weight:400;text-align:right">' + esc(String(v)) + '</span></div>';
  const execs = (data.executives || []).filter(e => e && (String(e.name || '').trim() || String(e.title || '').trim())).map(e =>
    '<div class="kv-row"><span class="k">' + esc(e.name || '') + '</span><span class="v" style="font-weight:400">' + esc(e.title || '') + '</span></div>').join('');
  // 纯数字员工人数/发行价格式化（腾讯 115849 人、发行价 3.7）；
  // 非纯数字原文（如带单位文本）不经 num 截断，原样保留。
  const numField = (v, fmt) => {
    const t = String(v == null ? '' : v).trim();
    return /^-?\d+(\.\d+)?$/.test(t) ? fmt(t) : v;
  };
  body.innerHTML =
    row('公司全称', p.companyName || p.name) + row('成立年份', fmtDetailDate(p.founded)) + row('上市日期', fmtDetailDate(p.listingDate)) +
    row('上市市场', p.market) + row('所属地区', p.region) + row('董事长', p.chairman) +
    row('总经理 / CEO', p.manager) + row('员工人数', numField(p.employees, fmtInt)) + row('发行价', numField(p.issuePrice, fmtNum)) +
    row('财年结束', fmtDetailDate(p.yearEnd)) + row('公司类别', p.category) + row('注册地址', p.address) +
    row('官网', p.website) + row('电话', p.phone) + row('邮箱', p.email) +
    (execs ? '<h3 style="margin:16px 0 6px">主要高管</h3>' + execs : '');
}
async function renderTabWeek(body, sym, gen) {
  const data = await api('getcandlesticks', { symbol: requestSymbol(sym), period: 'day', count: 6 }, { ttl: 55000 });
  if (gen !== stockTabGen) return;
  const candles = (data.candles || []).map(c => ({
    t: tsToDate(c.timestamp), close: num(c.close), high: num(c.high), low: num(c.low), volume: num(c.volume)
  })).filter(c => c.t && c.close != null);
  if (candles.length < 2) { body.innerHTML = ''; return; }
  const last5 = candles.slice(-5);
  const first = candles[0].close, lastC = candles[candles.length - 1].close;
  const weekChg = (lastC - first) / first * 100;
  const highs = last5.map(c => c.high).filter(v => v != null);
  const lows = last5.map(c => c.low).filter(v => v != null);
  const vols = last5.map(c => c.volume).filter(v => v != null && v > 0);
  const cells = [
    '<div class="flow-stat"><div class="fs-label">一周涨跌</div><div class="fs-val num ' + chgClass(weekChg) + '">' + (weekChg > 0 ? '+' : '') + weekChg.toFixed(2) + '%</div></div>',
    highs.length ? '<div class="flow-stat"><div class="fs-label">一周最高</div><div class="fs-val num">' + esc(fmtNum(Math.max.apply(null, highs))) + '</div></div>' : '',
    lows.length ? '<div class="flow-stat"><div class="fs-label">一周最低</div><div class="fs-val num">' + esc(fmtNum(Math.min.apply(null, lows))) + '</div></div>' : '',
    vols.length ? '<div class="flow-stat"><div class="fs-label">一周成交量</div><div class="fs-val num">' + esc(fmtInt(vols.reduce((s, v) => s + v, 0))) + '</div></div>' : ''
  ].filter(Boolean);
  body.innerHTML =
    '<div class="flow-stats" style="grid-template-columns:repeat(' + cells.length + ',1fr)">' + cells.join('') + '</div>' +
    last5.slice().reverse().map((c, i) => {
      const prevC = last5[last5.length - 2 - i] ? last5[last5.length - 2 - i].close : c.close;
      const chg = prevC ? (c.close - prevC) / prevC * 100 : 0;
      return '<div class="week-row"><span>' + esc(dateStr(c.t, true)) + '</span><span class="num">' + esc(fmtNum(c.close)) + '</span><span class="num ' + chgClass(chg) + '">' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%</span>' +
        (c.volume != null && c.volume > 0 ? '<span class="muted num">量 ' + esc(fmtInt(c.volume)) + '</span>' : '') + '</div>';
    }).join('') +
    '<div class="note" style="margin-top:10px">基于长桥日 K 数据计算（最近 5 个交易日）</div>';
}

/* ================= 设置页 ================= */
// OAuth 回调地址按当前访问域名推导，与后端 redirectUriFor 口径一致，换域名无需改代码。
const OAUTH_CALLBACK = location.origin + '/oauth/callback';
async function renderSettings(app) {
  app.innerHTML =
    '<div class="settings-wrap"><div class="page-head"><h1>设置</h1></div>' +
    '<section class="card"><div class="card-head"><h2>主题</h2></div>' +
    '<p class="note">选择后立即生效，并保存在这台设备上，下次打开仍是所选主题；「跟随系统」会按系统的浅色 / 深色外观自动切换，系统切换时实时跟随。</p>' +
    '<div class="theme-options" id="themeOptions">' +
    [['light', '白天主题', '浅色底、白卡片', 'light'], ['dark', '夜间主题', '深色底、浅色文字', 'dark'], ['system', '跟随系统', '按系统外观自动切换', 'system']].map(t =>
      '<button class="theme-opt" data-theme-opt="' + t[0] + '"><div class="to-name">' + t[1] + '</div><div class="to-desc">' + t[2] + '</div><div class="to-preview ' + t[3] + '"></div></button>').join('') +
    '</div></section>' +
    '<section class="card"><div class="card-head"><h2>长桥 OAuth 2.0 授权</h2></div><div id="authBox"><div class="muted small">加载授权状态…</div></div></section>' +
    '<section class="card" id="authGoCard" hidden><h3>去长桥授权</h3>' +
    '<p class="note">打开本页时看板已在后台自动完成 OAuth 客户端注册与授权链接生成（已有 Client ID 会直接复用，不会重复注册），你只需点下方按钮，在长桥页面登录并确认授权。</p>' +
    '<button class="btn orange" id="goAuthBtn">去长桥登录授权 →</button>' +
    '<ol class="steps"><li>第 1 步：点上方按钮去长桥登录并确认授权。</li>' +
    '<li>第 2 步：授权后会自动跳回本站设置页；若未自动跳回，把浏览器地址栏中的完整回调地址粘贴到下方备用框，粘贴后自动提交。</li></ol>' +
    '<p class="note">当前注册的回调地址：<code id="callbackAddr">' + OAUTH_CALLBACK + '</code></p>' +
    '<h4 style="margin-top:16px">备用方式 · 粘贴回调地址（自动跳回不可用时）</h4>' +
    '<div class="field"><label for="callbackInput">回调地址或授权码 code</label>' +
    '<input id="callbackInput" type="text" placeholder="粘贴 ' + OAUTH_CALLBACK + '?code=… 完整地址" autocomplete="off"></div>' +
    '<button class="btn primary" id="completeAuthBtn">完成授权</button> <span class="small muted" id="completeMsg"></span>' +
    '<details class="advanced"><summary>高级：手动填写已有 Client ID（一般不用）</summary>' +
    '<div class="field"><label for="advClientId">Client ID</label><input id="advClientId" type="text" autocomplete="off"></div>' +
    '<div class="field"><label for="advClientSecret">Client Secret</label><input id="advClientSecret" type="password" autocomplete="off"></div>' +
    '<button class="btn" id="saveClientBtn">保存 Client ID</button> ' +
    '<button class="btn" id="registerClientBtn">注册新客户端并替换</button> <span class="small muted" id="advMsg"></span></details></section>' +
    '<section class="card"><h3>说明</h3><ol class="explain">' +
    '<li>使用前需在 Longbridge App 完成开户并开通 OpenAPI 权限。</li>' +
    '<li>授权采用长桥官方 OAuth 2.0 授权码 + PKCE 流程（<a href="https://open.longbridge.com/docs" target="_blank" rel="noopener">长桥 OpenAPI 文档</a>），不再使用旧版 App Key / App Secret / Access Token。</li>' +
    '<li>访问令牌到期前自动续期，若长桥侧撤销授权则重新授权。</li>' +
    '<li>回调地址按当前访问域名自动生成，部署到任意域名均可全自动跳回；建议固定使用一个域名访问与授权，换域名需重新授权。</li></ol>' +
    '<p class="note">安全说明：令牌只存服务端，页面只显示 Client ID 尾号与令牌到期日，令牌永不回显；授权码只能使用一次且很快过期。</p></section></div>';

  // 主题
  const pref = localStorage.getItem(THEME_KEY) || 'light';
  $$('#themeOptions .theme-opt').forEach(b => {
    b.classList.toggle('on', b.dataset.themeOpt === pref);
    b.addEventListener('click', () => {
      localStorage.setItem(THEME_KEY, b.dataset.themeOpt);
      applyTheme();
      $$('#themeOptions .theme-opt').forEach(x => x.classList.toggle('on', x === b));
    });
  });

  // 授权状态
  const box = $('#authBox');
  const st = await loadAuthStatus();
  paintAuthBox(box, st);
  if (st && st.redirectUri) { const ca = $('#callbackAddr'); if (ca) ca.textContent = st.redirectUri; }

  // 去长桥授权（仅未授权）
  const goCard = $('#authGoCard');
  if (!isAuthorized()) {
    goCard.hidden = false;
    $('#goAuthBtn').addEventListener('click', async () => {
      const btn = $('#goAuthBtn');
      btn.disabled = true; btn.textContent = '生成授权链接中…';
      try {
        const data = await api('auth/prepare', {}, { nocache: true });
        const url = data.authorizeUrl || data.url;
        if (url) openUrl(url);
        else btn.textContent = '生成失败，请重试';
      } catch (e) { btn.textContent = '生成失败：' + formatError(e); }
      btn.disabled = false; btn.textContent = '去长桥登录授权 →';
    });
    const input = $('#callbackInput'), msg = $('#completeMsg'), btn = $('#completeAuthBtn');
    let deb = null;
    input.addEventListener('input', () => {
      clearTimeout(deb);
      deb = setTimeout(() => { if (input.value.trim()) submitCallback(input.value.trim()); }, 600);
    });
    btn.addEventListener('click', () => submitCallback(input.value.trim()));
    async function submitCallback(value) {
      if (!value) return;
      msg.textContent = ''; btn.disabled = true; btn.textContent = '换取令牌中…';
      try {
        let code = value, redirectUri = OAUTH_CALLBACK;
        if (/^https?:\/\//.test(value)) {
          const u = new URL(value);
          code = u.searchParams.get('code') || value;
          redirectUri = u.origin + u.pathname;
        }
        const data = await api('auth/complete', { code, redirectUri }, { nocache: true });
        if (data && (data.ok === false)) throw new Error(formatError(data, '授权失败'));
        msg.textContent = '授权成功';
        bustCache();
        const st2 = await loadAuthStatus();
        paintAuthBox(box, st2);
        if (isAuthorized()) goCard.hidden = true;
      } catch (e) { msg.textContent = '授权失败：' + formatError(e); }
      btn.disabled = false; btn.textContent = '完成授权';
    }
    $('#saveClientBtn').addEventListener('click', async () => {
      const cid = $('#advClientId').value.trim(), sec = $('#advClientSecret').value.trim();
      const m = $('#advMsg');
      if (!cid) { m.textContent = '请填写 Client ID'; return; }
      try {
        await api('auth/client', { clientId: cid, clientSecret: sec || undefined }, { nocache: true });
        m.textContent = '已保存';
      } catch (e) { m.textContent = '保存失败：' + formatError(e); }
    });
    $('#registerClientBtn').addEventListener('click', async () => {
      const m = $('#advMsg');
      try {
        await api('auth/register', {}, { nocache: true });
        m.textContent = '已注册新客户端';
        bustCache(); paintAuthBox(box, await loadAuthStatus());
      } catch (e) { m.textContent = '注册失败：' + formatError(e); }
    });
  }
}
function paintAuthBox(box, st) {
  if (!box) return;
  if (!st) {
    // 从未成功获取过授权状态：是“状态未知”，不是“未授权”
    box.innerHTML = '<p>状态：未知 · 授权状态暂时无法获取，请检查网络后刷新页面重试</p><div style="display:flex;gap:8px"><button class="btn" disabled>测试连接</button></div><p class="note">测试连接验证 OAuth 令牌与 WebSocket 行情通道两条链路。</p>';
    return;
  }
  const authorized = st.configured || st.hasClient;
  const tail = st.clientIdTail || '';
  let exp = '';
  if (st.expiresAt) {
    const d = new Date(st.expiresAt);
    if (!isNaN(d)) exp = ' · 访问令牌有效期至 ' + d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '（到期前会自动用刷新令牌续期）';
  }
  box.innerHTML =
    '<p>' + (authorized
      ? '状态：已授权 · Client ID 尾号 ••••' + esc(tail) + exp
      : '状态：未授权 · 尚未授权') + '</p>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
    '<button class="btn" id="testConnBtn"' + (authorized ? '' : ' disabled') + '>测试连接</button>' +
    (authorized || tail ? '<button class="btn danger" id="clearAuthBtn">清除授权</button>' : '') +
    '</div><p class="note">测试连接验证 OAuth 令牌与 WebSocket 行情通道两条链路。</p>' +
    (authStatusStale ? '<p class="note">授权状态接口暂时不可用，显示为上次成功获取的状态。</p>' : '') +
    '<div class="small" id="testConnMsg" style="margin-top:8px"></div>';
  const testBtn = $('#testConnBtn', box);
  if (testBtn) testBtn.addEventListener('click', async () => {
    const m = $('#testConnMsg', box);
    testBtn.disabled = true; m.textContent = '测试中…';
    try {
      const data = await api('testconnection', {}, { nocache: true });
      m.textContent = (data && data.message) || (data && data.connected ? '连接成功' : '测试完成');
      m.className = 'small ' + (data && data.connected === false ? '' : 'up');
    } catch (e) { m.textContent = '测试失败：' + formatError(e); }
    testBtn.disabled = false;
  });
  const clearBtn = $('#clearAuthBtn', box);
  if (clearBtn) clearBtn.addEventListener('click', () => {
    if (clearBtn.dataset.confirm) {
      clearBtn.disabled = true; clearBtn.textContent = '清除中…';
      api('auth/clear', {}, { nocache: true }).then(() => {
        bustCache(); loadAuthStatus().then(s2 => { paintAuthBox(box, s2); renderSettings($('#app')); });
      }).catch(e => { clearBtn.disabled = false; clearBtn.textContent = '清除失败：' + formatError(e); });
    } else {
      clearBtn.dataset.confirm = '1'; clearBtn.textContent = '确认清除';
      const cancel = document.createElement('button');
      cancel.className = 'btn'; cancel.textContent = '取消';
      cancel.addEventListener('click', () => { paintAuthBox(box, authStatus); });
      clearBtn.after(cancel);
    }
  });
}

/* ================= 初始化 ================= */
// 2026-12-11：切换条吸顶顶距 = #topbar 实测高度（标题栏 + 可见跑马灯），
// 覆盖跑马灯可见 / 收起 / 为空（未授权或数据未返回前高为 0）与手机端标题栏
// 换行两种高度。只在高度可能变化时调用（初始化 / resize / 跑马灯渲染后 /
// 收起状态切换时）；收起切换后另用 trackHeaderDuringTransition 在 250ms
// 过渡内逐帧同步，滚动中不重复读 offsetHeight。
function syncHeaderH() {
  const bar = $('#topbar'); if (!bar) return;
  // 直接读 #topbar 整体实测高（含其 1px 底边框）：过渡期间 offsetHeight 是
  // 插值，--header-h 跟随实际高度走，切换条始终贴紧顶栏底边（间隙 0、不重叠）；
  // 展开稳态 104px（52+51+1）、收起稳态 53px（52+0+1）、手机换行同理由实测覆盖。
  // 旧写法 inner+marquee 分项相加漏掉顶栏底边框，切换条与顶栏重叠 1px。
  const h = bar.offsetHeight;
  document.documentElement.style.setProperty('--header-h', h + 'px');
}
// 跑马灯折叠过渡期间逐帧同步 --header-h（250ms 过渡 + 余量），结束再同步一次终值。
// 展开时 toggle 瞬间跑马灯高度仍为 0，若不同步终值 --header-h 会一直停在 53px，
// 切换条顶距错位 51px，直到下次 renderMarquee/resize 才恢复。
let headerSyncRaf = 0;
function trackHeaderDuringTransition() {
  cancelAnimationFrame(headerSyncRaf);
  const stopAt = performance.now() + 400;
  const step = () => {
    syncHeaderH();
    if (performance.now() < stopAt) headerSyncRaf = requestAnimationFrame(step);
  };
  headerSyncRaf = requestAnimationFrame(step);
}
function init() {
  applyTheme();
  tickClock();
  clockTimer = setInterval(tickClock, 1000);
  $('#clock').addEventListener('click', () => {
    localStorage.setItem(CLOCK_KEY, clockZone() === 'us' ? 'beijing' : 'us');
    tickClock();
  });
  $('#settingsBtn').addEventListener('click', () => { location.hash = '#/settings'; });
  $('#refreshBtn').addEventListener('click', async () => {
    bustCache(); quotesCache.clear(); quotesCacheAt.clear();
    await renderMarquee();
    await route();
  });
  const input = $('#searchInput');
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => doSearch(input.value), 300);
  });
  input.addEventListener('focus', () => { if (input.value.trim()) doSearch(input.value); });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrap')) closeSearch();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSearch(); });
  // 跑马灯随滚动收起 / 恢复（2026-12-11：只折叠跑马灯本身，标题栏始终 sticky
  // 可见；旧 hidden-bar 整体 translateY 会把标题栏一起藏掉，已废弃）
  // 2026-12-11 抖动修复：原监听按“本次 y 与上次 y 的方向”直接翻转 marquee-hidden，
  // 而折叠/展开使文档高 ∓51px；浏览器滚动锚定为补偿位移反向调整 scrollY（∓51px），
  // 近底部时还会钳制 scrollY，于是监听收到方向交替的 scroll 事件 -> 类反复翻转 ->
  // 标题栏在 0~51px 间上下抖动（触发位置：向下越过 y=120 时、向上恢复时、近底部
  // 大步进顶到底时；模拟见 test/header-jitter.mjs）。修复三件套：
  // ① 方向死区 8px：只看自上次决策起的净位移，过滤触控板微小往复；
  // ② 切换后锁定 300ms（覆盖 250ms 折叠过渡 + 锚定沉降），锁定期间不决策；
  // ③ 锁定期间把 scrollY 吸收进决策基线，锚定/钳制回跳不被误读为用户反向滚动。
  // 既定行为不变：标题栏始终吸顶、向下过 120 收起、向上展开、切换条贴紧标题栏底边。
  // 注：不在 #topbar 加 overflow-anchor:none——锚点在 .app 内容里而不在顶栏内，
  // 只禁顶栏子树做锚点断不掉回路；回路由本处死区 + 锁定断掉（锚定开着也能收敛）。
  // == marquee-scroll-block begin ==
  let marqueeBaseY = window.scrollY;
  let marqueeLockUntil = 0;
  const MARQUEE_DEADZONE = 8;
  const MARQUEE_LOCK_MS = 300;
  window.addEventListener('scroll', () => {
    const bar = $('#topbar'); if (!bar) return;
    const y = window.scrollY;
    const now = performance.now();
    if (now < marqueeLockUntil) { marqueeBaseY = y; return; }
    const hidden = bar.classList.contains('marquee-hidden');
    const dy = y - marqueeBaseY;
    let toggled = false;
    if (!hidden && y > 120 && dy >= MARQUEE_DEADZONE) {
      bar.classList.add('marquee-hidden'); toggled = true;
    } else if (hidden && -dy >= MARQUEE_DEADZONE) {
      bar.classList.remove('marquee-hidden'); toggled = true;
    }
    if (toggled) {
      marqueeBaseY = y;
      marqueeLockUntil = now + MARQUEE_LOCK_MS;
      syncHeaderH();
      trackHeaderDuringTransition();
    }
  }, { passive: true });
  // == marquee-scroll-block end ==
  window.addEventListener('resize', syncHeaderH);
  syncHeaderH();
  window.addEventListener('hashchange', route);
  loadAuthStatus();
  renderMarquee();
  setInterval(renderMarquee, 60000);
  route();
  warmWatchlistSparks();
}
document.addEventListener('DOMContentLoaded', init);
