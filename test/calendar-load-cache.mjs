// 回归测试：财经日历加载缓存与加载指示（2026-12-14 异常二前端修复）。
// 背景：分类切换此前全量重新请求，55 秒 api 缓存过期后恢复分红会重拉
// 后端、撞上残缺快照丢数；loadCalendar 先清空网格逐类型渐进 paint 且无
// 加载指示，出现“多日只显示 1 项”中间态。修复（public/app.js）：
// ①逐类型会话缓存 calTypeCache（范围+类型），只请求缺失类型，取消/恢复
// 只做本地过滤重绘；全局刷新 bustCache() 一并清缓存强制重拉。
// ②有请求在途时 #calMsg 显示“加载中…（已到 X/N 类）”、网格半透明，
// 全部 settle 后清除；paint 不触碰 #calMsg，失败提示不被覆盖。
// 验证：node test/calendar-load-cache.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到 function ${name}`);
  const from = src.slice(Math.max(0, start - 6), start) === 'async ' ? start - 6 : start;
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(from, i + 1);
  }
  throw new Error(`function ${name} 花括号不配对`);
}
const constLine = (name) => {
  const m = appSrc.match(new RegExp(`^const ${name} = .*;$`, 'm'));
  assert.ok(m, `找不到 const ${name}`);
  return m[0];
};
const calTypesSrc = appSrc.slice(appSrc.indexOf('const CAL_TYPES = ['),
  appSrc.indexOf('];', appSrc.indexOf('const CAL_TYPES = [')) + 2);

// ---- 静态：缓存键/只请求缺失/加载指示/全局刷新清缓存 ----
assert.ok(appSrc.includes('const calTypeCache = new Map();'), '逐类型会话缓存声明');
assert.ok(appSrc.includes('function bustCache() { cache.clear(); calTypeCache.clear(); }'),
  '全局刷新 bustCache 一并清日历会话缓存');
assert.ok(appSrc.includes("const cacheKeyOf = (type) => date + '|' + dateEnd + '|' + type;"),
  '缓存键 = 范围(date|dateEnd)+类型');
assert.ok(appSrc.includes('missingTypes'), '只请求缺失类型');
assert.ok(appSrc.includes('加载中…（已到 '), '加载指示文案含已到 X/N 类');
assert.ok(appSrc.includes("api('getfinancecalendar', { date, dateEnd, types: [type] }"),
  '仍逐类型请求（301101 约束不变）');
ok('静态：会话缓存键、只请求缺失、加载指示、bustCache 清缓存就位');

// ---- 假 DOM ----
class El {
  constructor(id) {
    this.id = id; this._innerHTML = ''; this.textContent = ''; this.hidden = false;
    this.style = {}; this.dataset = {}; this.scrollTop = 0; this._listeners = {};
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  set innerHTML(v) {
    this._innerHTML = v;
    if (this.id === 'calBody') {
      for (const id of ['calGrid', 'calDetail', 'calMsg']) {
        if (v.includes(`id="${id}"`)) registry.set('#' + id, new El(id));
        else registry.delete('#' + id);
      }
    }
  }
  get innerHTML() { return this._innerHTML; }
  addEventListener(ev, fn) { this._listeners[ev] = fn; }
  querySelector() { return null; }
  contains() { return false; }
  focus() {}
}
let registry;
const tick = () => new Promise((r) => setTimeout(r, 0));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
// 北京时间今天/明天（与 calDateRange 同锚定，构造事件日期用）
const bj = (off) => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date());
  const g = {}; p.forEach((x) => { g[x.type] = x.value; });
  return new Date(Date.UTC(+g.year, +g.month - 1, +g.day + off)).toISOString().slice(0, 10);
};
const D0 = bj(0), D1 = bj(1);
const ev = (type, i, date) => ({
  name: `${type}事件${i}`, content: '', symbol: '', market: 'HK', star: type === 'macrodata' ? 3 : 0,
  datetime: 1765401600 + i, date, type, kv: [],
});
// 每类型响应：分红 D0 5 条 + D1 3 条，其余类型 D0 各 1 条
const responseFor = (type) => type === 'dividend'
  ? { groups: [
      { date: D0, events: Array.from({ length: 5 }, (_, i) => ev(type, i + 1, D0)) },
      { date: D1, events: Array.from({ length: 3 }, (_, i) => ev(type, i + 6, D1)) },
    ] }
  : { groups: [{ date: D0, events: [ev(type, 1, D0)] }] };

function makeHarness(apiImpl) {
  registry = new Map();
  for (const id of ['calBody', 'calWarn', 'calRangeLabel']) registry.set('#' + id, new El(id));
  const calls = [];
  const api = (action, body) => { calls.push({ action, ...body, types: [...body.types] }); return apiImpl(body.types[0], body); };
  const $ = (sel) => registry.get(sel) || null;
  const windowStub = { matchMedia: () => ({ matches: false }), addEventListener() {} };
  const documentStub = { activeElement: null };
  const code = `
${constLine('esc')}
${constLine('num')}
${constLine('WEEK_CN')}
${calTypesSrc}
${constLine('CAL_TYPE_ALIASES')}
const cache = new Map();
const calTypeCache = new Map();
let calRange = '7d', calTypes = new Set(CAL_TYPES.map(t => t.key));
let calEvents = [], calSelected = null, calUserPicked = false, calLoadGen = 0;
let calView = null, calLastLimit = null;
let searchCache = { news: [], calendar: [] };
${['formatError', 'marketOf', 'marketClass', 'tsToDate', 'hhmm', 'beijingYmd', 'bustCache',
  'calStarClass', 'calSortEvents', 'calYmdAdd', 'calWeekdayMon', 'calGridDates', 'calTitleLimit',
  'calGroupByDate', 'calDefaultSelected', 'calResolveSelected', 'calEventTitle', 'calLegendHTML',
  'calCellHTML', 'calGridHTML', 'calDetailHTML', 'calDateRange', 'calCurrentLimit',
  'paintCalGrid', 'paintCalDetail', 'paintCal', 'loadCalendar', 'calRowHTML']
  .map((f) => extractFunction(appSrc, f)).join('\n')}
return { loadCalendar, bustCache, paintCal, calTypes, calTypeCache,
  setRange: (r) => { calRange = r; }, getView: () => calView };
`;
  const fns = new Function('$', 'api', 'window', 'document', code)($, api, windowStub, documentStub);
  return { ...fns, calls, el: (id) => registry.get('#' + id) };
}
const counts = (h) => {
  const by = h.getView().byDate;
  return { [D0]: (by[D0] || []).length, [D1]: (by[D1] || []).length };
};

// ---- 1. 8 类乱序到达（小类型先到、分红最后）：加载指示在途可见、settle 后消失 ----
{
  const pending = new Map();
  const h = makeHarness((type) => { const d = deferred(); pending.set(type, d); return d.promise; });
  const done = h.loadCalendar();
  await tick();
  assert.equal(h.calls.length, 8, '首轮请求 8 类');
  assert.ok(h.calls.every((c) => c.types.length === 1), '逐类型单独请求');
  assert.ok(h.el('calMsg').innerHTML.includes('加载中…（已到 0/8 类）'), '在途显示加载中 0/8');
  assert.equal(h.el('calGrid').style.opacity, '0.55', '在途网格半透明');
  // 7 个小类型先到，分红最后
  for (const [type, d] of pending) if (type !== 'dividend') d.resolve(responseFor(type));
  await tick(); await tick();
  assert.ok(h.el('calMsg').innerHTML.includes('加载中…（已到 7/8 类）'), '已到 7/8 指示仍可见');
  assert.deepEqual(counts(h), { [D0]: 7, [D1]: 0 }, '分红未到时 D0 只有 7 项（且有加载指示说明未完）');
  pending.get('dividend').resolve(responseFor('dividend'));
  await done;
  assert.equal(h.el('calMsg').innerHTML, '', '全部 settle 后加载指示消失');
  assert.equal(h.el('calGrid').style.opacity, '', 'settle 后网格恢复不透明');
  assert.deepEqual(counts(h), { [D0]: 12, [D1]: 3 }, '全到后 D0 12 项、D1 3 项');
  assert.ok(h.el('calGrid').innerHTML.includes('12项') && h.el('calGrid').innerHTML.includes('3项'),
    '网格格子项数 12/3');
  ok('乱序到达：加载中 0/8→7/8 全程可见+网格半透明，settle 后消失，项数 D0=12/D1=3');

  // ---- 2. 全选 -> 取消分红 -> 恢复分红：恢复不发新请求，项数与初始一致 ----
  h.calTypes.delete('dividend');
  await h.loadCalendar();
  assert.equal(h.calls.length, 8, '取消分红不发请求（本地过滤）');
  assert.deepEqual(counts(h), { [D0]: 7, [D1]: 0 }, '取消后 D0 7 项、D1 0 项');
  assert.ok(!h.el('calGrid').innerHTML.includes('dividend事件'), '取消后格子无分红标题');
  assert.equal(h.el('calMsg').innerHTML, '', '取消后无加载指示/失败提示残留');
  h.calTypes.add('dividend');
  await h.loadCalendar();
  assert.equal(h.calls.length, 8, '恢复分红不发出新的分红请求（会话缓存命中）');
  assert.deepEqual(counts(h), { [D0]: 12, [D1]: 3 }, '恢复后各日项数与初始一致');
  assert.equal(h.el('calMsg').innerHTML, '', '恢复后无加载指示');
  ok('取消/恢复分红：全程 0 新请求，恢复后项数回到 D0=12/D1=3');

  // ---- 3. 范围切换到未加载范围正常请求；切回已加载范围不请求 ----
  // apiImpl 仍是 deferred 版：新范围 8 类请求挂起，逐个 resolve
  h.setRange('today');
  const doneToday = h.loadCalendar();
  await tick();
  assert.equal(h.calls.length, 16, '切到未加载的 today 范围请求 8 类');
  assert.ok(h.calls.slice(8).every((c) => c.date === D0 && c.dateEnd === D0), 'today 范围 date=dateEnd=今天');
  assert.ok(h.el('calMsg').innerHTML.includes('加载中…'), '新范围加载指示可见');
  for (const [, d] of pending) d.resolve(responseFor('report'));
  await doneToday;
  h.setRange('7d');
  await h.loadCalendar();
  assert.equal(h.calls.length, 16, '切回已加载 7d 范围不发请求');
  assert.deepEqual(counts(h), { [D0]: 12, [D1]: 3 }, '切回 7d 项数仍为 12/3');
  ok('范围切换：未加载范围请求缺失类型，切回已加载范围走缓存');
}

// ---- 4. 全局刷新 bustCache 清会话缓存，强制重拉 ----
{
  const h = makeHarness((type) => Promise.resolve(responseFor(type)));
  await h.loadCalendar();
  assert.equal(h.calls.length, 8, '首轮 8 类');
  await h.loadCalendar();
  assert.equal(h.calls.length, 8, '再次 loadCalendar 全命中缓存不请求');
  h.bustCache(); // 全局刷新按钮路径：bustCache() + route() 重渲染 -> loadCalendar
  assert.equal(h.calTypeCache.size, 0, 'bustCache 清空日历会话缓存');
  await h.loadCalendar();
  assert.equal(h.calls.length, 16, '全局刷新后强制重拉 8 类');
  assert.deepEqual(counts(h), { [D0]: 12, [D1]: 3 }, '重拉后项数一致');
  ok('全局刷新：bustCache 清缓存后 loadCalendar 重拉 8 类');
}

// ---- 5. 某类型失败：提示可见且不被后续 paint 覆盖；失败类型不入缓存可重试 ----
{
  const pending = new Map();
  let mergeFails = true;
  const h = makeHarness((type) => {
    if (type === 'merge' && mergeFails) return Promise.reject(new Error('upstream 503'));
    const d = deferred(); pending.set(type, d); return d.promise;
  });
  const done = h.loadCalendar();
  await tick(); await tick();
  // 并购已失败、其余在途：显示加载中而非提前的失败提示
  assert.ok(h.el('calMsg').innerHTML.includes('加载中…'), '失败先到、其余在途时仍显示加载中');
  for (const [type, d] of pending) d.resolve(responseFor(type));
  await done;
  assert.ok(h.el('calMsg').innerHTML.includes('部分类型加载失败（并购）'), 'settle 后部分失败提示可见');
  assert.ok(h.el('calMsg').innerHTML.includes('已显示其余类型'), '提示说明已显示其余类型');
  assert.deepEqual(counts(h), { [D0]: 11, [D1]: 3 }, '其余类型照常显示（D0 少并购 1 项）');
  h.paintCal(true); // 后续重绘（如 resize）不得覆盖失败提示
  assert.ok(h.el('calMsg').innerHTML.includes('部分类型加载失败（并购）'), '后续 paint 不覆盖失败提示');
  // 失败类型未入缓存：再次 loadCalendar 只重试并购，成功后提示清除
  mergeFails = false;
  const retry = h.loadCalendar();
  await tick();
  assert.equal(h.calls.length, 9, '重试只请求失败的并购 1 类');
  assert.equal(h.calls[8].types[0], 'merge', '重试请求类型为 merge');
  pending.get('merge').resolve(responseFor('merge'));
  await retry;
  assert.equal(h.el('calMsg').innerHTML, '', '重试成功后失败提示清除');
  assert.deepEqual(counts(h), { [D0]: 12, [D1]: 3 }, '重试成功后项数完整');
  ok('类型失败：部分失败提示可见、不被 paint 覆盖，失败类型不入缓存且可单独重试');
}

console.log(`\ncalendar-load-cache: ${n} 项全部通过`);
