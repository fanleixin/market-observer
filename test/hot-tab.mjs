// 热门股票伪 Tab 回归测试（2026-12-11 更新）：开发版默认选中“热门股票”，Worker 版
// 改用开发版 client/src/lib.ts 的 HOT_SYMBOLS 固定常量（15 只，顺序即源码顺序）：
// 港股 700.HK 腾讯控股、9988.HK 阿里巴巴、3690.HK 美团、1810.HK 小米集团；
// 美股 SPCX.US SpaceX、AAPL.US 苹果、NVDA.US 英伟达、TSLA.US 特斯拉、
// MSFT.US 微软、AMZN.US 亚马逊、GOOGL.US 谷歌、META.US Meta；
// A 股 600519.SH 贵州茅台、300750.SZ 宁德时代、601318.SH 中国平安。
// 行价走 fetchQuotes/getquotes 实时拉取，无报价的行留空价；迷你线仍用当日分时。
// 断言：① 首绘默认热门股票、切市场回到热门股票；② 缓存守卫（单槽缓存的分类
// 与选中项不一致、或市场不符时不直接渲染旧榜单）；③ 热门股行用当日分时迷你线
// （getintradaysparklines，绝不用 30 日 getsparklines），有数据画线、无数据留空；
// ④ 热门 tab 不把 'hot' 传给 gethotrank（后端会对非 ib_ key 加 ib_ 前缀，
// 'hot' 会被拼成 ib_hot——本测试先实测该陷阱，再断言前端拦截）；
// ⑤ 榜单行有名次列（idx+1）与市场标签；⑥ 异动接线不受影响；
// ⑦ 页签分类由 ensureHotCategories 另行保证，热门 tab 本身不再拉 gethotrank。
// 验证：node test/hot-tab.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ACTIONS } from '../src/actions.js';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

// ---------- A 组：执行真实的热门 Tab 纯函数（原文切片，非复制粘贴） ----------
function extractFn(name) {
  const m = appSrc.match(new RegExp('function ' + name + '\\('));
  assert.ok(m, 'public/app.js 中找不到函数 ' + name);
  let i = appSrc.indexOf('{', m.index), depth = 0;
  for (; i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') { depth--; if (!depth) break; }
  }
  return appSrc.slice(m.index, i + 1);
}
const helpersStart = appSrc.indexOf('const HOT_TAB_KEY');
const helpersEnd = appSrc.indexOf('\nlet hotData = null');
assert.ok(helpersStart > 0 && helpersEnd > helpersStart, '热门 Tab 助手块须连续成段');
const helpersBlock = appSrc.slice(helpersStart, helpersEnd);
const harness = `
let homeMarket = 'HK';
let hotKey = 'hot';
${extractFn('marketOf')}
${helpersBlock}
this.__setMarket = (m) => { homeMarket = m; };
this.__setHotKey = (k) => { hotKey = k; };
this.F = { HOT_SYMBOLS, hotSymbolsForMarket, hotCacheKey, marketForSourceKey, hotDataMarket, hotCacheUsable, hotDataMatchesSelection };
`;
const sandbox = { Date, Math };
vm.createContext(sandbox);
vm.runInContext(harness, sandbox);
const F = sandbox.F;
const setMarket = sandbox.__setMarket, setHotKey = sandbox.__setHotKey;
const plain = (v) => JSON.parse(JSON.stringify(v)); // vm 沙箱数组与主 realm 原型不同，deepEqual 前归一化
const mkItems = (syms) => syms.map((s, i) => ({ symbol: s, name: `股${i}`, lastDone: '10', changeRate: '1.23' }));

// A1) 固定常量：共 15 只，顺序即源码顺序，名称与开发版 HOT_SYMBOLS 一致
const EXPECTED = [
  ['700.HK', '腾讯控股'], ['9988.HK', '阿里巴巴'], ['3690.HK', '美团'], ['1810.HK', '小米集团'],
  ['SPCX.US', 'SpaceX'], ['AAPL.US', '苹果'], ['NVDA.US', '英伟达'], ['TSLA.US', '特斯拉'],
  ['MSFT.US', '微软'], ['AMZN.US', '亚马逊'], ['GOOGL.US', '谷歌'], ['META.US', 'Meta'],
  ['600519.SH', '贵州茅台'], ['300750.SZ', '宁德时代'], ['601318.SH', '中国平安'],
];
assert.equal(F.HOT_SYMBOLS.length, 15, 'HOT_SYMBOLS 共 15 只');
assert.deepEqual(plain(F.HOT_SYMBOLS.map(s => [s.symbol, s.name])), EXPECTED, '顺序与名称须与开发版 HOT_SYMBOLS 源码顺序一致');
ok('固定常量：HOT_SYMBOLS 共 15 只，顺序与名称与开发版一致');

// A2) 按市场过滤：HK 4 只 / US 8 只 / A 3 只，每市场内保持源码顺序
assert.deepEqual(plain(F.hotSymbolsForMarket('HK').map(s => s.symbol)), ['700.HK', '9988.HK', '3690.HK', '1810.HK']);
assert.deepEqual(plain(F.hotSymbolsForMarket('US').map(s => s.symbol)), ['SPCX.US', 'AAPL.US', 'NVDA.US', 'TSLA.US', 'MSFT.US', 'AMZN.US', 'GOOGL.US', 'META.US']);
assert.deepEqual(plain(F.hotSymbolsForMarket('A').map(s => s.symbol)), ['600519.SH', '300750.SZ', '601318.SH']);
setMarket('US'); assert.deepEqual(plain(F.hotSymbolsForMarket().map(s => s.symbol)), plain(F.hotSymbolsForMarket('US').map(s => s.symbol)), '不传市场时取当前所选市场');
setMarket('A'); assert.deepEqual(plain(F.hotSymbolsForMarket().map(s => s.symbol)), ['600519.SH', '300750.SZ', '601318.SH']);
setMarket('HK');
ok('按市场过滤：HK 4 只 / US 8 只 / A 3 只（A 股取 .SH/.SZ），源码顺序不变');

// A3) 热门 tab 缓存分 key：HK/US/A 互不串味
assert.equal(F.hotCacheKey('HK'), 'hot:HK');
assert.equal(F.hotCacheKey('US'), 'hot:US');
assert.equal(F.hotCacheKey('A'), 'hot:A');
assert.notEqual(F.hotCacheKey('HK'), F.hotCacheKey('US'));
ok('hotCatCache 热门 tab 分 key：hot:HK / hot:US / hot:A');

// A4) 缓存守卫：只有“缓存的就是热门 tab 且市场一致”才秒出
const hotHk = { selectedKey: 'hot', market: 'HK', items: mkItems(['700.HK']) };
const hotUs = { selectedKey: 'hot', market: 'US', items: mkItems(['AAPL.US']) };
const catHk = { selectedKey: 'ib_hot_all-hk', items: mkItems(['700.HK']) }; // 旧单槽缓存：上次看的是榜单分类
setMarket('HK');
assert.equal(F.hotCacheUsable(hotHk), true, '热门缓存 + 市场一致 -> 秒出');
assert.equal(F.hotCacheUsable(hotUs), false, '热门缓存但市场不符（US 缓存 / 当前 HK）-> 不秒出');
assert.equal(F.hotCacheUsable(catHk), false, '缓存是榜单分类、选中项是热门股 -> 不直接渲染旧榜单');
assert.equal(F.hotCacheUsable({ selectedKey: 'hot', market: 'HK', items: [] }), false, '空缓存不秒出');
assert.equal(F.hotCacheUsable(null), false, '无缓存不秒出');
// 无显式 market 字段时从首只代码推断市场
assert.equal(F.hotCacheUsable({ selectedKey: 'hot', items: mkItems(['AAPL.US']) }), false, '无 market 字段：按代码推断 US，与当前 HK 不符');
setMarket('US');
assert.equal(F.hotCacheUsable({ selectedKey: 'hot', items: mkItems(['AAPL.US']) }), true, '无 market 字段：推断 US，与当前 US 一致');
setMarket('HK');
ok('缓存守卫：分类不一致或市场不符时不秒出旧榜单，一致时才秒出');

// A5) 数据-市场推断：显式 market / selectedKey 后缀 / 首只代码三路
assert.equal(F.hotDataMarket({ selectedKey: 'hot', market: 'HK', items: [] }), 'HK');
assert.equal(F.hotDataMarket({ selectedKey: 'hot', market: 'A', items: [] }), 'A');
assert.equal(F.hotDataMarket({ selectedKey: 'ib_hot_all-hk', items: [] }), 'HK');
assert.equal(F.hotDataMarket({ selectedKey: 'ib_discuss_heat-cn', items: [] }), 'A');
assert.equal(F.hotDataMarket({ selectedKey: 'hot', sourceKey: 'ib_hot_all-us', items: [] }), 'US');
assert.equal(F.hotDataMarket({ selectedKey: 'hot', items: mkItems(['600519.SH']) }), 'A');
assert.equal(F.hotDataMarket({ selectedKey: 'hot', items: mkItems(['700.HK']) }), 'HK');
assert.equal(F.marketForSourceKey('ib_hot_all-hk'), 'HK');
assert.equal(F.marketForSourceKey('ib_discuss_heat-cn'), 'A');
assert.equal(F.marketForSourceKey('ib_hot'), null, 'ib_hot 不是合法源分类，无对应市场');
ok('数据-市场推断：显式 market / selectedKey 后缀 / 首只代码三路一致');

// A6) 当前数据是否可画：选中项 + 市场都须匹配；榜单分类数据不再匹配热门 tab
setMarket('HK'); setHotKey('hot');
assert.equal(F.hotDataMatchesSelection({ selectedKey: 'hot', market: 'HK', items: mkItems(['700.HK']) }), true, '热门 tab + 固定名单 HK 数据 -> 可画');
assert.equal(F.hotDataMatchesSelection({ selectedKey: 'hot', market: 'US', items: mkItems(['AAPL.US']) }), false, '热门 tab + US 固定名单 + 当前 HK -> 不画旧市场行');
assert.equal(F.hotDataMatchesSelection({ selectedKey: 'ib_hot_all-hk', items: mkItems(['700.HK']) }), false, '热门 tab + 榜单分类数据（非固定名单）-> 不画');
assert.equal(F.hotDataMatchesSelection({ selectedKey: 'hot', sourceKey: 'ib_hot_all-hk', items: mkItems(['700.HK']) }), true, '旧缓存的热门数据（sourceKey 遗留）-> 可画');
setHotKey('ib_hot_all-hk');
assert.equal(F.hotDataMatchesSelection({ selectedKey: 'ib_hot_all-hk', items: mkItems(['700.HK']) }), true, '榜单分类 + 同 key -> 可画');
assert.equal(F.hotDataMatchesSelection({ selectedKey: 'ib_hot_all-us', items: mkItems(['AAPL.US']) }), false, '榜单分类 + 不同 key -> 不画');
setHotKey('hot');
ok('hotDataMatchesSelection：选中项与市场都匹配才画，榜单分类数据不再匹配热门 tab');

// ---------- B 组：假上游 + 真 ACTIONS，榜单分类拉取与 'hot' 陷阱 ----------
const LATENCY_MS = 50;
const calls = []; // {at, path, key}
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const path = u.pathname;
  calls.push({ at: Date.now(), path, key: u.searchParams.get('key') });
  await sleep(LATENCY_MS);
  const headers = { get: () => null };
  if (path === '/v1/quote/market/rank/categories') {
    return { ok: true, status: 200, headers, json: async () => ({ code: 0, data: {
      first_tags: [
        { key: 'hot', name: '总热度', second_tags: [{ key: 'hot_all-hk', name: '港股' }, { key: 'hot_all-us', name: '美股' }] },
        { key: 'discuss', name: '热议', second_tags: [{ key: 'discuss_heat-cn', name: 'A股' }, { key: 'watchlist_heat-cn', name: '关注度' }] },
      ],
    } }) };
  }
  if (path === '/v1/quote/market/rank/list') {
    const key = u.searchParams.get('key');
    const suffix = key?.endsWith('-hk') ? 'HK' : key?.endsWith('-us') ? 'US' : key?.endsWith('-cn') ? 'SH' : 'HK';
    const count = key === 'ib_discuss_heat-cn' ? 25 : 50;
    return { ok: true, status: 200, headers, json: async () => ({ code: 0, data: {
      lists: Array.from({ length: count }, (_, i) => ({
        symbol: `${1000 + i}.${suffix}`, name: `股${i}`, chg: '0.0123', last_done: '50', change: '0.6',
      })),
    } }) };
  }
  throw new Error('假上游未覆盖：' + path);
};
const kvStore = new Map();
const env = {
  MARKET_KV: {
    get: async (k) => (kvStore.has(k) ? kvStore.get(k) : null),
    put: async (k, v) => { kvStore.set(k, v); },
    delete: async (k) => { kvStore.delete(k); },
  },
};
await env.MARKET_KV.put('auth:tokens', JSON.stringify({
  access_token: 'fake-token', refresh_token: 'fake-refresh',
  expires_at: Date.now() + 3600_000, token_type: 'Bearer',
}));
const rankListKeys = () => calls.filter((c) => c.path === '/v1/quote/market/rank/list').map((c) => c.key);

try {
  // B1) 陷阱实测：把 'hot' 传给 gethotrank，后端真的拼成 ib_hot（故前端必须拦截）。
  calls.length = 0;
  const trap = await ACTIONS.gethotrank(env, { key: 'hot' });
  assert.deepEqual(rankListKeys(), ['ib_hot'], "gethotrank('hot') 会请求 ib_hot");
  assert.equal(trap.selectedKey, 'ib_hot');
  ok("陷阱实测：gethotrank('hot') -> 请求 key=ib_hot（前端拦截 load-bearing 的证据）");

  // B2) 三市场榜单分类：请求 key 就是分类本身，绝不是 ib_hot；耗时数字。
  // 热门 tab 已不再依赖源分类派生，榜单分类本身仍走 gethotrank。
  const timings = {};
  for (const [market, srcKey, expectCount] of [
    ['HK', 'ib_hot_all-hk', 50], ['US', 'ib_hot_all-us', 50], ['A', 'ib_discuss_heat-cn', 25],
  ]) {
    calls.length = 0;
    const t0 = Date.now();
    const r = await ACTIONS.gethotrank(env, { key: srcKey });
    const d = Date.now() - t0;
    timings[market] = d;
    assert.deepEqual(rankListKeys(), [srcKey], `${market} 榜单分类请求 key 须为 ${srcKey}`);
    assert.ok(!rankListKeys().includes('ib_hot'), `${market} 不得请求 ib_hot`);
    assert.equal(r.selectedKey, srcKey);
    assert.equal(r.items.length, expectCount, `${market} 榜单分类应回 ${expectCount} 条`);
    assert.ok(r.categories.length >= 4, `${market} 榜单分类须带 categories 供页签渲染`);
    assert.ok(d < 1500, `${market} 榜单分类拉取应 <1500ms，实测 ${d}ms`);
  }
  ok(`三市场榜单分类拉取：HK ${timings.HK}ms / US ${timings.US}ms / A ${timings.A}ms（分类已缓存，各 1 次上游调用，无 ib_hot）`);

  // B3) 分类缓存命中后，榜单分类拉取只有 1 次上游调用。
  calls.length = 0;
  const t1 = Date.now();
  await ACTIONS.gethotrank(env, { key: 'ib_hot_all-hk' });
  const d1 = Date.now() - t1;
  assert.equal(calls.length, 1, '分类缓存命中时榜单分类拉取只有 1 次上游调用');
  assert.ok(d1 < 1000, `缓存命中的榜单分类拉取应 <1000ms，实测 ${d1}ms`);
  ok(`榜单分类缓存命中：${d1}ms，1 次上游调用`);
} finally {
  globalThis.fetch = realFetch;
}

// ---------- C 组：前端接线（源码级） ----------
const count = (s) => (appSrc.split(s).length - 1);

// C1) 首绘默认热门股票，不再用单槽缓存恢复上次分类
assert.ok(appSrc.includes("let hotData = null, hotKey = HOT_TAB_KEY"), '首次挂载 hotKey 默认 HOT_TAB_KEY');
assert.ok(!appSrc.includes('hotKey = null'), '不得再把 hotKey 初始化为 null');
assert.ok(appSrc.includes('if (hotKey === HOT_TAB_KEY) refreshHotTab(false);'), '初进默认走 refreshHotTab');
ok('首绘默认热门股票：hotKey=HOT_TAB_KEY，不再恢复上次榜单分类');

// C2) 切市场回到热门股票
const switchIdx = appSrc.indexOf("$$('#marketSwitch .chip')");
assert.ok(switchIdx > 0, '市场切换 handler 存在');
const switchBlock = appSrc.slice(switchIdx, appSrc.indexOf('loadMapSection();', switchIdx));
assert.ok(switchBlock.includes('hotKey = HOT_TAB_KEY'), '切市场须重置 hotKey 为热门股票');
assert.ok(switchBlock.includes('loadHotSection();'), '切市场须重载热度区');
// 2026-12-14 市场切换一致性：同步清空收进 clearMarketModules（标题/指数/主题/
// 热度/异动全清，内部含 paintHotSkeletonForce），点击 handler 须在发请求前调用
assert.ok(switchBlock.includes('clearMarketModules();'), '切市场先同步清空全部受过滤模块');
const clearIdx = appSrc.indexOf('function clearMarketModules()');
assert.ok(clearIdx > 0 && appSrc.slice(clearIdx, appSrc.indexOf('\n}', clearIdx)).includes('paintHotSkeletonForce();'), 'clearMarketModules 内含热度骨架');
ok('切市场回到热门股票：hotKey 重置 + 热度区重载 + 旧行先清');

// C3) 热门 tab 用固定常量 + fetchQuotes，不拉 gethotrank 源分类，不传 'hot'
assert.ok(!appSrc.includes('hotSourceKey') && !appSrc.includes('deriveHotData') && !appSrc.includes('HOT_SOURCE_BY_MARKET'), '派生逻辑须删干净：无 hotSourceKey / deriveHotData / HOT_SOURCE_BY_MARKET');
assert.ok(appSrc.includes('const HOT_SYMBOLS = ['), '须有 HOT_SYMBOLS 固定常量');
assert.ok(appSrc.includes('function hotSymbolsForMarket(market)'), '须有 hotSymbolsForMarket 按市场过滤');
assert.ok(appSrc.includes("if (reqKey === HOT_TAB_KEY) { refreshHotTab(background); return; }"), 'refreshHotCategory 须拦截 hot');
assert.ok(appSrc.includes('function refreshHotTab(background)'), '须有 refreshHotTab');
const hotTabIdx = appSrc.indexOf('async function refreshHotTab');
const hotTabBlock = appSrc.slice(hotTabIdx, appSrc.indexOf('/* 异动独立拉取', hotTabIdx));
assert.ok(hotTabBlock.includes('hotSymbolsForMarket()'), 'refreshHotTab 须按当前市场取 HOT_SYMBOLS');
assert.ok(hotTabBlock.includes('fetchQuotes(syms.map'), 'refreshHotTab 须走 fetchQuotes 拉实时报价');
assert.ok(hotTabBlock.includes("lastDone: q ? (q.lastDone ?? '') : ''"), '无报价的行留空价，不编造占位');
assert.ok(hotTabBlock.includes('selectedKey: HOT_TAB_KEY, market: homeMarket'), '热门数据带 selectedKey=hot 与显式市场');
assert.ok(hotTabBlock.includes('setHotCatCache(hotCacheKey(), hot)'), '热门数据按市场分 key 缓存');
assert.ok(!hotTabBlock.includes('gethotrank'), 'refreshHotTab 不得拉 gethotrank');
assert.equal(count("api('gethotrank'"), 2, 'gethotrank 只有两处调用：refreshHotCategory（榜单分类）与 ensureHotCategories（页签分类）');
assert.ok(!appSrc.includes("{ key: 'hot' }") && !appSrc.includes('key: HOT_TAB_KEY'), "任何地方不得把 'hot' 当 key 传给 gethotrank");
assert.ok(!appSrc.includes("api('gethotrank', { key: 'ib_hot'"), '不得请求 ib_hot');
assert.ok(appSrc.includes("api('getquotes'"), '报价须走 getquotes（fetchQuotes 内）');
ok("热门 tab：HOT_SYMBOLS 固定名单 + fetchQuotes/getquotes，不拉 gethotrank 源分类，不传 'hot'");

// C4) 页签：热门股票排最前，与 ib_* 分类互斥
assert.ok(appSrc.includes('function paintHotTabs'), '须有 paintHotTabs');
const tabsIdx = appSrc.indexOf('function paintHotTabs');
const tabsBlock = appSrc.slice(tabsIdx, appSrc.indexOf('function paintHotData', tabsIdx));
assert.ok(tabsBlock.includes('热门股票'), '页签须有“热门股票”');
assert.ok(tabsBlock.indexOf('热门股票') < tabsBlock.indexOf('showCats.map'), '热门股票须排在榜单分类之前');
assert.ok(tabsBlock.includes("data-key=\"' + HOT_TAB_KEY + '\""), '热门 Tab 的 key 为 hot，与 ib_* 互斥');
assert.ok(tabsBlock.includes("switchHotCategory(b.dataset.key)"), '页签点击走 switchHotCategory');
ok('页签：热门股票排最前，key=hot，与 ib_* 分类互斥');

// C5) paintHotData：热门分支在市场回落之前；回落同步更新 hotKey，不画旧市场行
const paintIdx = appSrc.indexOf('function paintHotData');
const paintBlock = appSrc.slice(paintIdx, appSrc.indexOf('async function loadHotSection', paintIdx));
assert.ok(paintBlock.indexOf('hotKey === HOT_TAB_KEY') < paintBlock.indexOf('hotKey = sel = marketCats[0].key'), '热门分支须在市场回落之前');
assert.ok(paintBlock.includes('hotKey = sel = marketCats[0].key'), '市场回落须同步更新 hotKey（修旧代码只改局部 sel）');
assert.ok(paintBlock.includes('refreshHotTab(false);'), '热门数据市场不符时画骨架并拉新市场固定名单');
assert.ok(paintBlock.includes('renderMovers(lastMovers)'), '热门分支仍沿用上次异动');
assert.ok(paintBlock.includes('hotCategories'), 'paintHotData 须复用已同步的 hotCategories 画页签');
ok('paintHotData：热门分支优先；回落同步 hotKey、不画旧市场行');

// C6) 缓存守卫接线：初进只在 hotCacheUsable 时秒出
const loadIdx = appSrc.indexOf('async function loadHotSection');
const loadBlock = appSrc.slice(loadIdx, appSrc.indexOf('function renderHotRows', loadIdx));
assert.ok(loadBlock.includes('hotCacheUsable(cached)'), '初进须经 hotCacheUsable 校验才秒出缓存');
assert.ok(loadBlock.includes('refreshHotTab(false)'), '初进缓存不可用时直接拉固定名单报价');
assert.ok(loadBlock.includes('getHotCatCached(hotCacheKey())'), '热门 tab 读按市场分 key 的缓存');
assert.ok(loadBlock.includes('refreshHotTab(hasRows'), '定时刷新走 refreshHotTab');
assert.ok(loadBlock.includes('ensureHotCategories()'), '初进/定时刷新须另行保证页签分类');
ok('缓存守卫接线：loadHotSection 只在 hotCacheUsable 时秒出，否则骨架 + 拉取');

// C7) 榜单行：名次列 + 市场标签 + 点击进个股页
const rowsIdx = appSrc.indexOf('function renderHotRows');
const rowsBlock = appSrc.slice(rowsIdx, appSrc.indexOf('async function fillHotSparks', rowsIdx));
assert.ok(rowsBlock.includes("'<div class=\"hr-rank num'"), '榜单行须有名次列');
assert.ok(rowsBlock.includes('(idx + 1)'), '名次由 idx+1 派生');
assert.ok(rowsBlock.includes('marketClass(it.symbol)'), '代码行须带市场标签 class');
assert.ok(rowsBlock.includes("location.hash = '#/stock/' + encodeURIComponent(el.dataset.symbol)"), '行点击进个股页');
assert.ok(rowsBlock.includes('fillHotSparks(items, gen)'), '榜单行画完后补迷你线');
assert.ok(css.includes('.hot-row .hr-rank'), '名次列须有样式');
ok('榜单行：名次 idx+1 + 市场标签着色 + 点击进个股页');

// C8) 迷你线：当日分时（intraday=true），绝不用 30 日 getsparklines
const fillIdx = appSrc.indexOf('async function fillHotSparks');
const fillBlock = appSrc.slice(fillIdx, appSrc.indexOf('function renderMovers', fillIdx));
assert.ok(fillBlock.includes('fetchSparklines(items.map(i => i.symbol), true)'), '热门股行须调当日分时迷你线（intraday=true）');
assert.ok(!fillBlock.includes('getsparklines'), 'fillHotSparks 不得用 30 日 getsparklines');
assert.ok(fillBlock.includes('sparkSVG(sp.points, sp.prevClose, 120, 34)'), '迷你线用 sparkSVG（含前收灰色虚线基线）');
assert.ok(fillBlock.includes('if (!sp || !sp.points || sp.points.length <= 1) return;'), '无分时数据留空');
ok('迷你线：当日分时 getintradaysparklines + 前收基线，无数据留空，不用 30 日线');

// C9) 异动不受影响：refreshMovers 与 lastMovers 接线未动
assert.ok(appSrc.includes('function refreshMovers'), 'refreshMovers 须保留');
assert.ok(appSrc.includes('renderMovers(lastMovers)'), '榜单绘制须沿用上次异动');
assert.ok(appSrc.includes("api('getmovers'"), '异动仍走独立 getmovers');
const moverIdx = appSrc.indexOf('function renderMovers');
const moverBlock = appSrc.slice(moverIdx, appSrc.indexOf('async function renderThemes', moverIdx));
assert.ok(moverBlock.includes("marketOf(m.symbol) === mk"), '异动卡片仍按当前市场过滤');
ok('异动不受影响：refreshMovers / lastMovers / 按市场过滤均未动');

// C10) 60 秒定时器仍刷新热度区
assert.ok(appSrc.includes('setInterval(() => { loadStatusSection(); loadTempSection(); loadHotSection();'), '首页 60 秒定时器仍含 loadHotSection');
ok('60 秒定时器：loadHotSection 仍在刷新路径内');

// C11) 页签分类另行保证：ensureHotCategories 只取 categories，不碰热门名单
assert.ok(appSrc.includes('async function ensureHotCategories()'), '须有 ensureHotCategories');
const ensIdx = appSrc.indexOf('async function ensureHotCategories');
const ensBlock = appSrc.slice(ensIdx, appSrc.indexOf('/* 同步更新 Tab 高亮', ensIdx));
assert.ok(ensBlock.includes("api('gethotrank', {}, { ttl: 55000 })"), 'ensureHotCategories 拉 gethotrank（不传 key）只取 categories');
assert.ok(ensBlock.includes('hotCategoriesPromise'), 'ensureHotCategories 须在途去重');
assert.ok(ensBlock.includes('paintHotData(hotData)'), '分类到手后若仍在热门 tab 即重绘页签');
assert.ok(!ensBlock.includes('HOT_SYMBOLS') && !ensBlock.includes('fetchQuotes'), 'ensureHotCategories 不碰热门名单与报价');
assert.ok(appSrc.includes('if (data.categories && data.categories.length) hotCategories = data.categories;'), '榜单响应须同步 hotCategories');
const switchHotIdx = appSrc.indexOf('function switchHotCategory');
const switchHotBlock = appSrc.slice(switchHotIdx, appSrc.indexOf('async function refreshHotCategory', switchHotIdx));
assert.ok(switchHotBlock.includes('ensureHotCategories()'), '切到热门 Tab 时须保证页签分类');
ok('页签分类：ensureHotCategories 另行拉取 + 同步，到手重绘，不让页签变空白');

console.log(`\n全部通过（${n} 项）：热门股票=HOT_SYMBOLS 固定 15 只（HK 4 / US 8 / A 3），行价走 getquotes，默认选中、切市场重置、缓存守卫、分时迷你线、'hot' 永不进 gethotrank。`);
