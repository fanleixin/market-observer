// 回归测试：自选页“静默空白”修复（2026-12-10 18:52–18:57 浏览器复核，线上版）。
// 现象：自选页 80 行空白 59 秒以上、手动刷新无效；个股页图表报光秃秃的“请求失败 HTTP 503”。
// 根因（前端）：loadWatchlist 把 fetchQuotes/fetchSparklines 的失败静默吞掉
//   （.catch(() => ({}))），无超时、无错误提示、无旧数据保留，手动刷新被 watchLoading
//   守卫静默 return。
// 修复（public/app.js）：api()/apiGet() 加 AbortController 超时（报价类 20 秒、
//   K 线类 30 秒），非 JSON 错误响应附带 HTTP 状态码 + 响应体摘要（前 200 字符）；
//   loadWatchlist 不再吞错——报价失败时有旧数据保留旧表 + 顶部真实错误横幅、无旧数据
//   显示真实错误（不留 80 行空白骨架），并安排一次带退避的重试；迷你线按片记错，
//   失败片对应行显示“迷你线加载失败”；手动刷新 abort 在途首轮再重拉，按钮给
//   “正在刷新…”状态；20 秒定时刷新仍跳过重叠轮次。
// 验证：node test/watchlist-errors.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const sliceFn = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, '找不到 ' + startMarker);
  const e = src.indexOf(endMarker, s);
  assert.ok(e > s, '找不到 ' + endMarker);
  return src.slice(s, e);
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---- 1. 行为：api() 超时分档 + 外部取消（抽真实代码跑） ----
const apiCode = sliceFn('function formatError(err, fallback) {', 'const WEEK_CN') +
  sliceFn('/* ================= API ================= */', 'function bustCache() {');
const hangingFetch = (url, init) => new Promise((_, reject) => {
  init.signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })), { once: true });
});
const { api, apiGet, apiTimeoutFor } = new Function('fetch', apiCode + '; return { api, apiGet, apiTimeoutFor };')(hangingFetch);
assert.equal(apiTimeoutFor('getcandlesticks'), 30000, 'K 线类 30 秒');
assert.equal(apiTimeoutFor('getintraday'), 30000, '分时类 30 秒');
assert.equal(apiTimeoutFor('getintradaysparklines'), 30000, '分时迷你线 30 秒');
assert.equal(apiTimeoutFor('getquotes'), 20000, '报价类 20 秒');
assert.equal(apiTimeoutFor('getlbwatchlist'), 20000, '默认 20 秒');
{
  const t0 = Date.now();
  await assert.rejects(api('getquotes', { symbols: ['700.HK'] }, { timeout: 60, nocache: true }), /请求超时/);
  assert.ok(Date.now() - t0 < 1000, '超时不等 20 秒才抛（60ms 档位约 60ms 即抛）');
}
ok('api() 超时分档：报价 20 秒 / K 线 30 秒，超时按错误抛出');
{
  const c = new AbortController();
  setTimeout(() => c.abort(), 10);
  await assert.rejects(
    api('getquotes', { symbols: ['700.HK'] }, { timeout: 5000, signal: c.signal, nocache: true }),
    /请求已取消/);
}
ok('api() 外部 signal 中断时抛“请求已取消”，与超时文案区分');
{
  const t0 = Date.now();
  await assert.rejects(apiGet('/api/auth/status', { timeout: 60 }), /请求超时/);
  assert.ok(Date.now() - t0 < 1000, 'apiGet 超时同样即抛');
}
ok('apiGet() 也有超时（默认 20 秒）');

// ---- 2. 行为：非 JSON 错误响应附带状态码 + 响应体摘要（B3） ----
const errFetch = (url) => Promise.resolve({
  ok: false, status: 503,
  text: async () => 'error code: 1102, service unavailable (upstream timeout)',
});
const { api: apiErr } = new Function('fetch', apiCode + '; return { api };')(errFetch);
await assert.rejects(apiErr('getquotes', { symbols: ['700.HK'] }, { nocache: true }), (e) => {
  assert.match(e.message, /HTTP 503/);
  assert.match(e.message, /1102/);
  return true;
});
ok('非 JSON 503 错误附带状态码与响应体摘要（可定性 1102）');
{
  const longFetch = (url) => Promise.resolve({
    ok: false, status: 503, text: async () => 'x'.repeat(300) + 'TAILMARKER',
  });
  const { api: apiLong } = new Function('fetch', apiCode + '; return { api };')(longFetch);
  await assert.rejects(apiLong('getquotes', { symbols: ['700.HK'] }, { nocache: true }), (e) => {
    assert.ok(e.message.includes('x'.repeat(200)), '摘要取前 200 字符');
    assert.ok(!e.message.includes('TAILMARKER'), '摘要截断，不带 200 字符之后的内容');
    return true;
  });
}
ok('响应体摘要截断在前 200 字符');
{
  const jsonFetch = (url) => Promise.resolve({
    ok: false, status: 429,
    text: async () => JSON.stringify({ error: { code: 429002, message: 'rate limit' } }),
  });
  const { api: apiJson } = new Function('fetch', apiCode + '; return { api };')(jsonFetch);
  await assert.rejects(apiJson('getquotes', { symbols: ['700.HK'] }, { nocache: true }), /429002/);
  const okFetch = (url) => Promise.resolve({
    ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { quotes: [] } }),
  });
  const { api: apiOk } = new Function('fetch', apiCode + '; return { api };')(okFetch);
  assert.deepEqual(await apiOk('getquotes', { symbols: ['700.HK'] }, { nocache: true }), { quotes: [] });
}
ok('JSON 错误仍走原有错误码路径，成功响应正常返回');

// ---- 3. 行为：fetchSparklines 按片记错（抽真实代码跑） ----
const sparkCode = sliceFn('function requestSymbol(sym) {', 'let quotesCache') +
  sliceFn('let sparksCache = new Map();', '/* 地图 SWR 缓存');
{
  const seenSignals = [];
  const apiStub = async (action, body, opts) => {
    seenSignals.push(!!(opts && opts.signal));
    if (body.symbols[0] === 'S001') return { sparklines: body.symbols.map(s => ({ symbol: s, points: [1, 2, 3] })) };
    throw new Error('请求失败 HTTP 503：error code: 1102');
  };
  const { fetchSparklines } = new Function('api', sparkCode + '; return { fetchSparklines };')(apiStub);
  const syms = Array.from({ length: 78 }, (_, i) => 'S' + String(i + 1).padStart(3, 0));
  const failed = [];
  const ctrl = new AbortController();
  const out = await fetchSparklines(syms, false, () => {}, { signal: ctrl.signal, onChunkError: (cs, e) => failed.push({ cs, e }) });
  assert.equal(Object.keys(out).length, 50, '第一片成功返回 50 只');
  assert.equal(failed.length, 1, '失败片上报一次');
  assert.equal(failed[0].cs.length, 28, '失败片为 28 只');
  assert.match(failed[0].e.message, /503/, '上报的错误带真实原因');
  assert.ok(seenSignals.every(Boolean), 'signal 透传到每片请求');
}
ok('迷你线按片记错：成功片照常返回，失败片经 onChunkError 上报');

// ---- 4. 静态：loadWatchlist 不再吞错 + 横幅 + 重试 + 手动刷新可取消 ----
const wl = sliceFn('function showWatchError(e) {', 'function watchDerivedFilters');
assert.ok(!wl.includes('fetchQuotes(allSyms).catch(() => ({}))'), 'fetchQuotes 失败不再吞掉');
assert.ok(wl.includes('quotesError'), '报价失败单独记错');
assert.ok(wl.includes('showWatchError(quotesError)'), '报价失败挂顶部真实错误横幅');
assert.ok(wl.includes('body.innerHTML = errorHTMLFor(quotesError);'), '无旧数据时不留空白骨架，直接显示真实错误');
assert.ok(wl.includes('if (hadGoodQuotes)'), '有旧数据保留旧表、无旧数据给错误，二者区分');
assert.ok(wl.includes('scheduleWatchRetry()'), '报价失败后安排重试');
assert.ok(wl.includes('watchRetryDelay = Math.min(watchRetryDelay * 2, 60000);'), '重试带退避、上限 60 秒');
assert.ok(wl.includes('if (watchAbort) watchAbort.abort();'), '手动刷新先取消在途首轮');
assert.ok(wl.includes('isCancelledError(e)'), '取消的旧轮静默收尾，不挂横幅、不重试');
assert.ok(src.includes("await loadWatchlist(true, true)"), '刷新按钮以手动模式调用');
assert.ok(src.includes("btn.textContent = '正在刷新…'"), '手动刷新给出“正在刷新…”状态');
assert.ok(wl.includes('const nextSymbols = allSyms.filter(s => !quotesNoData.has(s));'), '个别标的无报价仍整行隐藏，规则不变');
assert.ok(wl.indexOf('showWatchError(quotesError)') < wl.indexOf('watchState.quotes = quotes;'), '失败分支在覆盖旧报价之前处理，旧数据不被空对象冲掉');
assert.ok(src.includes("watchState.sparkErrors"), '迷你线失败记在 watchState.sparkErrors');
assert.ok(src.includes('迷你线加载失败'), '失败片对应行显示“迷你线加载失败”');
assert.ok(src.includes('function markWatchSparkErrors(symbols)'), 'markWatchSparkErrors 存在');
ok('loadWatchlist 接线齐全：不吞错、横幅、重试、手动取消、F4 区分');

// ---- 5. 行为：整文件 VM 加载，报价失败出横幅、无空白骨架、重试恢复；手动刷新中断在途首轮 ----
function elStub(id) {
  return {
    id, innerHTML: '', textContent: '', disabled: false, value: '',
    style: {}, dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    appendChild() {}, remove() {}, closest() { return null; },
    setAttribute() {}, getAttribute() { return null; },
  };
}
function loadApp(fetchStub) {
  const els = {
    wlBody: elStub('wlBody'), wlError: elStub('wlError'), wlRefresh: elStub('wlRefresh'),
    wlFilters: elStub('wlFilters'), wlNote: elStub('wlNote'),
  };
  const timers = [];
  let nowOffset = 0; // 可调时钟：让报价缓存过期，复现“有旧数据时定时刷新失败”
  class FakeDate extends Date {
    static now() { return Date.now() + nowOffset; }
  }
  const advanceTime = (ms) => { nowOffset += ms; };
  const sandbox = {
    console,
    fetch: fetchStub,
    document: {
      querySelector: (sel) => (typeof sel === 'string' && sel.startsWith('#') ? (els[sel.slice(1)] || null) : null),
      querySelectorAll: () => [],
      addEventListener() {},
      documentElement: { setAttribute() {}, getAttribute() { return 'light'; } },
      createElement: () => elStub('x'),
    },
    window: {
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {}, scrollY: 0, open() {},
    },
    location: { hash: '#/watchlist' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ fn, ms, id }); return id; },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController, URL, Date: FakeDate,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src + '\n;globalThis.__t = { loadWatchlist, watchState, setAuthStatus: (v) => { authStatus = v; } };', sandbox);
  return { t: sandbox.__t, els, timers, advanceTime };
}
const okJSON = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data }) });
{
  let mode = 'quotes-fail';
  const calls = [];
  const fetchStub = (url, init) => {
    const action = String(url).replace('/api/', '');
    calls.push(action);
    if (action === 'getlbwatchlist') return Promise.resolve(okJSON({ groups: [{ name: '自选', symbols: ['700.HK', 'BTCUSD.HAS'] }] }));
    if (action === 'getquotes') {
      if (mode === 'quotes-fail') return Promise.resolve({ ok: false, status: 503, text: async () => 'error code: 1102, service unavailable' });
      return Promise.resolve(okJSON({ quotes: [{ symbol: '700.HK', lastDone: 100, changeRate: 1.5, change: 1.5, nameCn: '腾讯' }] }));
    }
    if (action === 'getsparklines') return Promise.resolve(okJSON({ sparklines: [{ symbol: '700.HK', points: [1, 2, 3] }] }));
    if (action === 'getnews') return Promise.resolve(okJSON({ items: [] }));
    return Promise.resolve(okJSON({}));
  };
  const { t, els, timers, advanceTime } = loadApp(fetchStub);
  t.setAuthStatus({ configured: true, hasClient: true });
  await t.loadWatchlist(false);
  assert.equal(els.wlError.innerHTML, '', '无旧数据：错误显示在正文，横幅槽位为空');
  assert.ok(!els.wlBody.innerHTML.includes('watch-table'), '无旧数据：不留 80 行空白骨架');
  assert.match(els.wlBody.innerHTML, /503/, '无旧数据：正文显示真实错误');
  assert.match(els.wlBody.innerHTML, /1102/, '正文错误带响应体摘要中的 1102');
  assert.equal(Object.keys(t.watchState.quotes).length, 0, '失败不冲掉旧报价（此处本就无旧数据）');
  // 注意：fetchTimed 的超时定时器也是 20000ms；重试定时器在该轮所有请求
  // 之后才创建，所以取最后一个 20000ms 定时器。
  const retry = timers.filter(x => x.ms === 20000).pop();
  assert.ok(retry, '失败后安排了一次 20 秒重试');
  ok('报价失败（无旧数据）：正文显示真实错误、无空白骨架、安排重试');
  // 重试恢复：上游恢复后，横幅清空、表格出数据、无报价标的仍隐藏
  mode = 'quotes-ok';
  await retry.fn();
  await sleep(50);
  assert.equal(els.wlError.innerHTML, '', '重试成功后横幅清空');
  assert.ok(els.wlBody.innerHTML.includes('700.HK'), '重试成功后表格出数据');
  assert.ok(!els.wlBody.innerHTML.includes('BTCUSD.HAS'), '无报价标的仍整行隐藏');
  ok('重试恢复：横幅清空、表格出数据、无报价行仍隐藏');
  // 有旧数据时定时刷新失败：保留旧表 + 顶部真实错误横幅
  advanceTime(21000); // 报价缓存过期，下一轮必重新请求
  mode = 'quotes-fail';
  await t.loadWatchlist(true);
  await sleep(20);
  assert.match(els.wlError.innerHTML, /503/, '有旧数据：顶部横幅带真实状态码');
  assert.match(els.wlError.innerHTML, /1102/, '横幅带响应体摘要中的 1102');
  assert.ok(els.wlBody.innerHTML.includes('watch-table'), '有旧数据：旧表保留');
  assert.ok(els.wlBody.innerHTML.includes('700.HK'), '有旧数据：旧表数据保留');
  assert.ok(t.watchState.quotes['700.HK'], '失败不冲掉旧报价');
  ok('报价失败（有旧数据）：保留旧表 + 顶部真实错误横幅');
}
{
  // 手动刷新中断在途首轮：首轮 getlbwatchlist 挂起，手动刷新应取消它并重拉成功
  let mode = 'hang';
  const calls = [];
  const fetchStub = (url, init) => {
    const action = String(url).replace('/api/', '');
    calls.push(action);
    if (action === 'getlbwatchlist') {
      if (mode === 'hang') {
        return new Promise((_, reject) => {
          init.signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })), { once: true });
        });
      }
      return Promise.resolve(okJSON({ groups: [{ name: '自选', symbols: ['700.HK'] }] }));
    }
    if (action === 'getquotes') return Promise.resolve(okJSON({ quotes: [{ symbol: '700.HK', lastDone: 100, changeRate: 1.5, change: 1.5, nameCn: '腾讯' }] }));
    if (action === 'getsparklines') return Promise.resolve(okJSON({ sparklines: [{ symbol: '700.HK', points: [1, 2, 3] }] }));
    if (action === 'getnews') return Promise.resolve(okJSON({ items: [] }));
    return Promise.resolve(okJSON({}));
  };
  const { t, els } = loadApp(fetchStub);
  t.setAuthStatus({ configured: true, hasClient: true });
  const first = t.loadWatchlist(false); // 首轮挂起，不 await
  await sleep(30);
  mode = 'ok';
  await t.loadWatchlist(true, true); // 手动刷新：应立即取消首轮并重拉
  await first; // 被取消的旧轮应静默收尾，不抛错
  await sleep(30);
  assert.equal(calls.filter(a => a === 'getlbwatchlist').length, 2, '手动刷新发起了第二轮请求');
  assert.ok(els.wlBody.innerHTML.includes('700.HK'), '手动刷新后表格出数据');
  assert.equal(els.wlError.innerHTML, '', '取消的旧轮不挂错误横幅');
  assert.equal(els.wlRefresh.textContent, '↻ 刷新', '刷新按钮文案恢复');
  assert.equal(els.wlRefresh.disabled, false, '刷新按钮恢复可用');
  ok('手动刷新中断在途首轮：旧轮静默收尾，新轮出数据，按钮恢复');
}

console.log(`全部通过（${n} 组断言）`);
