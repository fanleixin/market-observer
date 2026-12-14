// 市场切换一致性 + 过渡动画回归测试（2026-12-14）
// 用户原话：“点击切换市场时数据切换显示加上过渡动画，不要出现市场与数据不一致的情况”
// 截图根因：已选美股、标题“美股行情”、行业主题已是美股篮子，但指数卡仍是
// 恒生/国企/恒生科技——旧 loadMarketSection 先同步改标题、await 报价后才换卡，
// 等待期旧卡留屏；且无轮次守卫，快速连切先发后到的旧响应会回写。主题/异动
// 切换时不清、失败时旧数据顶替；paintHotData 在本市场分类未同步（marketCats
// 为空）时回落分支不触发，会直接画旧市场行。
// 本测试抽取 public/app.js 真实函数 + 假 DOM 跑行为断言：
// ① 切换瞬间（同步）标题/指数/主题/热度/页签/异动全部换新市场骨架，旧行一帧不留；
// ② 异步乱序：旧市场响应后到不回写；③ 失败显示错误/空状态，不旧数据顶替；
// ④ 缓存秒出只认同市场且带过渡钩子；⑤ 动画规格 200ms 淡入+4px、骨架同高、
//    prefers-reduced-motion 关闭；⑥ sticky/定时器等既有行为不变。
// 验证：node test/market-switch.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const tick = () => new Promise((r) => setTimeout(r, 0));
const deferred = () => { let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { p, res, rej }; };

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

function extractFn(name) {
  const m = appSrc.match(new RegExp('(?:async )?function ' + name + '\\('));
  assert.ok(m, 'public/app.js 中找不到函数 ' + name);
  let i = appSrc.indexOf('{', m.index), depth = 0;
  for (; i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') { depth--; if (!depth) break; }
  }
  return appSrc.slice(m.index, i + 1);
}
const slice = (a, b) => {
  const i = appSrc.indexOf(a), j = appSrc.indexOf(b, i);
  assert.ok(i >= 0 && j > i, `切片失败 ${a} .. ${b}`);
  return appSrc.slice(i, j);
};

const harness = `
const window = {};
let homeMarket = 'HK', hotKey = 'hot', hotData = null, hotCategories = [];
let hotRenderGen = 0, lastMovers = [], moversPromise = null, hotRetryTimer = null;
let hotLoadGen = 0, hotCategoriesPromise = null;
const HOT_CAT_TTL = 60000; let hotCatCache = new Map();
const esc = (v) => String(v == null ? '' : v);
const num = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
const fmtNum = (v) => (v == null || v === '' ? null : String(v));
const chgClass = () => '';
const sparkSVG = () => '<svg></svg>';
const indexTrendSVG = () => '<svg class="ic-trend-svg"></svg>';
const hhmm = () => '10:00';
const errorHTMLFor = (e) => '<div class="err">加载失败：' + (e && e.message || e) + '</div>';
const isRateLimitError = () => false;
const loadHotCache = () => null;
const saveHotCache = () => {};
const switchHotCategory = () => {};
const fetchQuotes = (syms) => globalThis.__quotesImpl(syms);
const fetchSparklines = () => Promise.resolve({});
const api = (action, body) => globalThis.__apiImpl(action, body);
${extractFn('marketOf')}
${extractFn('marketClass')}
${slice('const MARKET_INDEX_CARDS', '/* 地图浮动卡')}
${slice('let marketGen', '/* 点阵世界地图')}
${slice('const THEME_RULES', '/* 热门股票伪 Tab')}
${slice('const HOT_TAB_KEY', '\nlet hotData = null')}
${extractFn('loadMarketSection')}
${extractFn('ensureHotCategories')}
${extractFn('setHotTabActive')}
${extractFn('paintHotSkeletonForce')}
${extractFn('failHotLoad')}
${extractFn('getHotCatCached')}
${extractFn('setHotCatCache')}
${extractFn('refreshHotCategory')}
${extractFn('refreshHotTab')}
${extractFn('refreshMovers')}
${extractFn('paintHotSkeleton')}
${extractFn('paintHotTabs')}
${extractFn('paintHotData')}
${extractFn('loadHotSection')}
${extractFn('renderHotRows')}
${extractFn('fillHotSparks')}
${extractFn('renderMovers')}
${extractFn('renderThemes')}
this.F = { clearMarketModules, loadMarketSection, paintHotData, refreshHotTab, refreshMovers,
  renderThemes, renderMovers, loadHotSection, setHotCatCache, hotCacheKey, paintHotSkeletonForce };
this.__switch = (m) => { marketGen++; homeMarket = m; hotKey = 'hot'; };
this.__setCats = (c) => { hotCategories = c; };
this.__setHotData = (d) => { hotData = d; };
`;

// ---- 假 DOM ----
class El {
  constructor() {
    this.innerHTML = ''; this.textContent = ''; this.dataset = {}; this.hidden = false;
    this.attrs = {}; this.offsetWidth = 100; this._cls = new Set();
    const self = this;
    this.classList = {
      add: (...c) => c.forEach((x) => self._cls.add(x)),
      remove: (...c) => c.forEach((x) => self._cls.delete(x)),
      toggle: (c, on) => { if (on === undefined) on = !self._cls.has(c); on ? self._cls.add(c) : self._cls.delete(c); },
      contains: (c) => self._cls.has(c),
    };
  }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener() {}
  querySelector(sel) { return this.innerHTML.includes(sel.slice(1)) ? new El() : null; }
  querySelectorAll() { return []; }
}
const els = {};
['#marketTitle', '#idxCards', '#themeCard', '#themeGrid', '#hotTabs', '#hotList', '#moverCard', '#moverList', '#moverSummary']
  .forEach((s) => { els[s] = new El(); });
const sandbox = {
  console, setTimeout, clearTimeout, Promise, Date, Math, Map, Set, JSON, Object, Array,
  document: { querySelector: (s) => els[s] || null, querySelectorAll: () => [] },
  __quotesImpl: () => Promise.resolve({}),
  __apiImpl: () => Promise.resolve({}),
};
sandbox.globalThis = sandbox;
// $ / $$ 与 app.js 同定义（querySelector 捷径）
const prelude = `const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));\n`;
vm.createContext(sandbox);
vm.runInContext(prelude + harness, sandbox);
const F = sandbox.F;
const CATS = [
  { key: 'ib_hot_all-hk', label: '港股热度' }, { key: 'ib_hot_all-us', label: '美股热度' },
  { key: 'ib_hot_all-cn', label: 'A股热度' },
];
function seedHkScreen() {
  els['#marketTitle'].textContent = '港股行情'; els['#marketTitle'].dataset.market = 'HK';
  els['#idxCards'].innerHTML = '<button class="idx-card">恒生指数 .HSI.HK</button><button class="idx-card">国企指数</button><button class="idx-card">恒生科技指数</button>';
  els['#idxCards'].dataset.market = 'HK';
  els['#themeCard'].hidden = false;
  els['#themeGrid'].innerHTML = '<div class="card theme-card">平台互联网 腾讯控股</div>';
  els['#themeGrid'].dataset.market = 'HK';
  els['#hotTabs'].innerHTML = '<button class="subtab on" data-key="hot">热门股票</button><button class="subtab" data-key="ib_hot_all-hk">港股热度</button>';
  els['#hotList'].innerHTML = '<div class="hot-row" data-symbol="700.HK">腾讯控股</div>';
  els['#hotList'].dataset.market = 'HK';
  els['#moverCard'].hidden = false;
  els['#moverList'].innerHTML = '<div class="mover-row">腾讯控股 700.HK 异动</div>';
  els['#moverList'].dataset.market = 'HK';
  els['#moverSummary'].textContent = '当日异动 1 条';
  sandbox.__setCats(CATS);
}

// ① 切换瞬间同步清空：旧市场一帧不留
seedHkScreen();
sandbox.__switch('US');
F.clearMarketModules();
assert.equal(els['#marketTitle'].textContent, '美股行情');
assert.ok(els['#idxCards'].innerHTML.includes('标普500') && els['#idxCards'].innerHTML.includes('idx-skel'), '指数骨架带新市场指数名');
assert.ok(!/恒生|国企/.test(els['#idxCards'].innerHTML), '旧港股指数卡同步消失（截图根因）');
assert.ok(els['#themeGrid'].innerHTML.includes('theme-skel') && !els['#themeGrid'].innerHTML.includes('腾讯'), '旧主题篮子同步换骨架');
assert.ok(els['#hotList'].innerHTML.includes('hot-skel') && !els['#hotList'].innerHTML.includes('700.HK'), '旧热度行同步换骨架');
assert.ok(els['#hotTabs'].innerHTML.includes('ib_hot_all-us') && !els['#hotTabs'].innerHTML.includes('-hk'), '页签按新市场重绘，无旧市场药丸');
assert.ok(els['#moverList'].innerHTML.includes('mover-skel') && !els['#moverList'].innerHTML.includes('700.HK'), '旧异动同步换骨架');
assert.equal(els['#moverSummary'].textContent, '');
for (const s of ['#idxCards', '#themeGrid', '#hotList', '#moverList']) {
  assert.equal(els[s].dataset.market, 'US', s + ' 标记新市场');
  assert.equal(els[s].getAttribute('aria-busy'), 'true', s + ' 加载态');
}
assert.ok(els['#marketTitle'].classList.contains('market-enter'), '标题带过渡钩子');
ok('切换瞬间同步清空：标题/指数/主题/热度/页签/异动全换新市场骨架，旧数据一帧不留');

// ② 指数乱序：HK 慢响应后到，不回写 US 屏面
seedHkScreen(); sandbox.__switch('HK');
const hkQ = deferred(), usQ = deferred();
sandbox.__quotesImpl = (syms) => (syms[0].includes('HSI') ? hkQ.p : usQ.p);
const pHk = F.loadMarketSection();
sandbox.__switch('US'); F.clearMarketModules();
const pUs = F.loadMarketSection();
usQ.res({ '.SPX.US': { lastDone: '6000', changeRate: '1.00', change: '60', low: '5900', high: '6050' } });
await pUs; await tick();
assert.ok(els['#idxCards'].innerHTML.includes('标普500') && els['#idxCards'].innerHTML.includes('6000'), 'US 指数先到先绘');
assert.ok(els['#idxCards'].classList.contains('market-enter'), '骨架换真数据播过渡');
assert.equal(els['#idxCards'].getAttribute('aria-busy'), null, '加载态收尾');
hkQ.res({ '.HSI.HK': { lastDone: '20000', changeRate: '2.00', change: '400', low: '19800', high: '20100' } });
await pHk; await tick();
assert.ok(!els['#idxCards'].innerHTML.includes('恒生') && els['#idxCards'].innerHTML.includes('标普500'), '旧市场慢响应不回写');
ok('异步乱序：先发后到的旧市场指数响应被轮次守卫丢弃');

// ③ 指数失败：错误状态，不旧卡顶替
sandbox.__switch('A'); F.clearMarketModules();
sandbox.__quotesImpl = () => Promise.reject(new Error('上游 503'));
await F.loadMarketSection(); await tick();
assert.ok(els['#idxCards'].innerHTML.includes('err') && els['#idxCards'].innerHTML.includes('上游 503'), '失败显示错误状态');
assert.ok(!/标普|恒生/.test(els['#idxCards'].innerHTML), '失败不留旧市场卡');
assert.equal(els['#idxCards'].dataset.market, 'A');
ok('指数加载失败：错误状态与骨架可区分，无旧数据顶替');

// ④ paintHotData 旧市场数据 + 分类未同步（marketCats 为空）：不画旧行，拉新市场
sandbox.__switch('US'); F.clearMarketModules();
sandbox.__setCats([]);
sandbox.__quotesImpl = (syms) => Promise.resolve(Object.fromEntries(syms.map((s) => [s, { lastDone: '100', changeRate: '1.00' }])));
F.paintHotData({ selectedKey: 'ib_hot_all-hk', items: [{ symbol: '700.HK', name: '腾讯控股', lastDone: '400', changeRate: '1.00' }] });
assert.ok(!els['#hotList'].innerHTML.includes('700.HK'), '同步检查：旧市场行未画出（fallback 根因）');
assert.ok(els['#hotList'].innerHTML.includes('hot-skel'), '先骨架');
await tick(); await tick();
assert.ok(els['#hotList'].innerHTML.includes('AAPL.US') && !els['#hotList'].innerHTML.includes('700.HK'), '随后绘出新市场热门股');
assert.ok(!els['#hotTabs'].innerHTML.includes('-hk'), '页签无旧市场分类');
ok('paintHotData 市场不符（含分类未同步）：骨架 + 拉新市场，绝不画旧行');

// ⑤ 热度失败：错误状态，主题/异动骨架收成隐藏，不顶替
seedHkScreen(); sandbox.__switch('US'); F.clearMarketModules();
sandbox.__quotesImpl = () => Promise.reject(new Error('报价超时'));
await F.refreshHotTab(false); await tick();
assert.ok(els['#hotList'].innerHTML.includes('err'), '热度失败显示错误');
assert.ok(!els['#hotList'].innerHTML.includes('700.HK'));
assert.equal(els['#themeCard'].hidden, true, '主题骨架收成隐藏空状态');
assert.equal(els['#moverCard'].hidden, true, '异动骨架收成隐藏空状态');
assert.ok(!els['#themeGrid'].innerHTML.includes('腾讯') && !els['#moverList'].innerHTML.includes('700'));
ok('热度加载失败：错误状态 + 主题/异动空状态，无旧数据顶替');

// ⑥ 缓存秒出同市场 + 过渡；异动按市场过滤、失败不顶替
seedHkScreen(); sandbox.__switch('US'); F.clearMarketModules();
sandbox.__setHotData({ selectedKey: 'hot', market: 'HK', items: [{ symbol: '700.HK', name: '腾讯控股' }] }); // 内存里还是旧市场数据
F.setHotCatCache(F.hotCacheKey('US'), {
  selectedKey: 'hot', market: 'US', categories: CATS,
  items: [{ symbol: 'AAPL.US', name: '苹果', lastDone: '200', changeRate: '1.00' }],
});
const bgQ = deferred();
sandbox.__quotesImpl = () => bgQ.p; // 后台刷新挂起，缓存应先秒出
sandbox.__apiImpl = (action) => action === 'getmovers'
  ? Promise.resolve({ movers: [
      { symbol: '700.HK', name: '腾讯控股', changeRate: '3.00', reason: '港股异动' },
      { symbol: 'NVDA.US', name: '英伟达', changeRate: '4.00', reason: '美股异动' }] })
  : Promise.resolve({ categories: CATS, selectedKey: 'ib_hot_all-us', items: [] });
F.loadHotSection();
assert.ok(els['#hotList'].innerHTML.includes('AAPL.US'), '同市场缓存同步秒出，不闪骨架等网络');
assert.ok(!els['#hotList'].innerHTML.includes('700.HK'), '缓存秒出不串旧市场');
assert.ok(els['#hotList'].classList.contains('market-enter'), '缓存秒出带过渡钩子');
await tick(); await tick();
assert.ok(els['#moverList'].innerHTML.includes('NVDA.US') && !els['#moverList'].innerHTML.includes('700.HK'), '异动只绘当前市场');
bgQ.res({ 'AAPL.US': { lastDone: '201', changeRate: '1.50' } });
await tick(); await tick();
// 异动失败（新市场骨架态）：隐藏，不留旧行
seedHkScreen(); sandbox.__switch('A'); F.clearMarketModules();
sandbox.__apiImpl = () => Promise.reject(new Error('异动接口失败'));
await F.refreshMovers(); await tick();
assert.equal(els['#moverCard'].hidden, true, '异动失败隐藏空状态');
assert.ok(!els['#moverList'].innerHTML.includes('700.HK'), '异动失败无旧市场行顶替');
ok('缓存秒出同市场一致 + 过渡；异动过滤/失败均不串市场');

// ⑦ 主题/异动空数据清旧 DOM
seedHkScreen(); sandbox.__switch('US');
await F.renderThemes([]);
assert.equal(els['#themeCard'].hidden, true);
assert.equal(els['#themeGrid'].innerHTML, '', '主题空数据清旧篮子 DOM');
F.renderMovers([{ symbol: '700.HK', name: '腾讯控股', changeRate: '1.00' }]);
assert.equal(els['#moverCard'].hidden, true, '本市场无异动隐藏');
assert.equal(els['#moverList'].innerHTML, '', '异动空数据清旧行 DOM');
ok('主题/异动无当前市场数据：隐藏空状态并清旧 DOM');

// ⑧ 动画规格 + 既有行为不变（源码/CSS 断言）
assert.ok(css.includes('@keyframes marketIn{from{opacity:0;transform:translateY(4px)}'), '淡入+4px 上移');
assert.ok(css.includes('.market-enter{animation:marketIn .2s ease both}'), '200ms 过渡');
assert.ok(/\.idx-skel\{min-height:124px/.test(css) && /\.theme-skel\{min-height:86px/.test(css), '骨架保留高度防跳动');
const rm = css.slice(css.indexOf('@media (prefers-reduced-motion:reduce)'));
assert.ok(rm.includes('.market-enter{animation:none}'), 'reduced-motion 关闭市场过渡');
assert.ok(css.includes('.market-switch{position:sticky'), '切换行 sticky 不变');
assert.ok(appSrc.includes('pageTimer2 = setInterval(() => { loadMarketSection(); renderMarquee(); }, 30000)'), '指数 30 秒刷新不变');
assert.ok(appSrc.includes('loadStatusSection(); loadTempSection(); loadHotSection();'), '60 秒刷新不变（地图/状态/温度不受影响）');
const clickIdx = appSrc.indexOf("$$('#marketSwitch .chip').forEach");
const clickBlock = appSrc.slice(clickIdx, appSrc.indexOf('loadMapSection();', clickIdx));
assert.ok(clickBlock.includes('marketGen++'), '点击先推进轮次');
assert.ok(clickBlock.indexOf('clearMarketModules()') < clickBlock.indexOf('loadMarketSection()')
  && clickBlock.indexOf('clearMarketModules()') < clickBlock.indexOf('loadHotSection()'), '同步清空在发请求之前');
assert.ok(clickBlock.includes('hotKey = HOT_TAB_KEY'), '切换后热度默认回热门股票不变');
for (const fn of ['loadMarketSection', 'refreshHotTab', 'refreshHotCategory', 'refreshMovers']) {
  assert.ok(extractFn(fn).includes('marketStillCurrent'), fn + ' 有轮次/市场守卫');
}
ok('动画 200ms 淡入+4px、骨架同高、reduced-motion 关闭；sticky/刷新/热门默认不变');

console.log(`\n全部通过（${n} 项）：切换瞬间同步清空、乱序不回写、失败不顶替、缓存秒出一致、200ms 过渡。`);
