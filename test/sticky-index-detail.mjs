// 两处异常回归（2026-12-14 真机复核）：
// ① 市场切换行不吸顶：.app{overflow-x:hidden} 使 overflow-y 计算为 auto，
//    .app 成滚动容器，内部 .market-switch 的 sticky 被困其中随页面滚走；
//    改 overflow-x:clip（裁溢出但不建滚动容器）后恢复相对视口吸顶。
//    另 --header-h 旧分项相加漏 #topbar 1px 底边框（103 vs 实际 104，重叠 1px），
//    改实测 bar.offsetHeight：展开 104 / 收起 53，间隙 0 不重叠。
// ② 指数详情图表 ws_status_7 invalid symbol：个股页直调接口未走 requestSymbol，
//    .HSCEI.HK 原样发出被长桥拒绝（线上实测 getintraday/getcandlesticks/
//    getcapitalflow/gettrades 带点全 502、去点 200；.SPX.US 带点 200、去点 502）。
//    个股页全部数据请求统一经 requestSymbol；资金流 available:false / 逐笔 []
//    仍按无数据隐藏。页眉迷你线改当日分时 + 按当日涨跌着色（绿涨红跌）。
// ③ analyst 空对象假零（同日验证残留）：HSCEI.HK/.SPX.US 的 getanalyst
//    返回 rating:{}、target:{}，概览显示“共 0 家”、预测 tab 全零评级条+
//    空白目标价行；rating/target 改非空有效字段判断，无数据整段隐藏。
// ④ 自选事件新闻原始符号：renderWatchEvents 的 getnews 未经 requestSymbol，
//    自选含 .HSI.HK 类港指会 400 静默空白；请求转换、显示/路由不变。
// 验证：node test/sticky-index-detail.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `app.js 含 function ${name}`);
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`${name} 花括号不配对`);
}
function ruleBody(selector) {
  const m = cssNoComments.match(new RegExp('(^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}'));
  assert.ok(m, `styles.css 含 ${selector} 规则`);
  return m[2];
}

// ---------- A 组：切换行吸顶——祖先链无滚动容器 ----------
{
  // DOM 祖先链：header#topbar 与 main#app.app 为 body 下兄弟；.market-switch
  // 由 renderHome 直接写入 #app（祖先链 body > main.app > .market-switch）。
  assert.ok(html.indexOf('<header id="topbar">') < html.indexOf('<main id="app" class="app">'), '#topbar 在 .app 之外（其 sticky 不受 .app 影响）');
  assert.ok(appSrc.includes("'<div class=\"market-switch\">"), 'renderHome 把 .market-switch 直接写入 #app');

  // CSS 规范：overflow-x 非 visible/clip 且 overflow-y 为 visible 时，
  // overflow-y 计算为 auto -> 该元素成滚动容器 -> 内部 sticky 相对它而非视口。
  const computedY = (x, y) => (y === 'visible' && x !== 'visible' && x !== 'clip') ? 'auto' : y;
  assert.equal(computedY('hidden', 'visible'), 'auto', '对照：overflow-x:hidden 会把 overflow-y 变成 auto（旧根因）');
  assert.equal(computedY('clip', 'visible'), 'visible', 'overflow-x:clip 不触发 overflow-y 计算为 auto');

  const appRule = ruleBody('.app');
  const oxDecls = [...appRule.matchAll(/overflow-x:([a-z]+)/g)].map(m => m[1]);
  assert.ok(oxDecls.length >= 1, '.app 仍裁横向溢出');
  assert.equal(oxDecls[oxDecls.length - 1], 'clip', `.app 生效 overflow-x 为 clip（实测声明序 ${oxDecls.join('>')}），不建滚动容器`);
  assert.ok(!/overflow-y:(hidden|auto|scroll)/.test(appRule), '.app 无 overflow-y 滚动/裁剪');
  assert.ok(!/(^|\n)(html|body)[^{]*\{[^}]*overflow/.test(cssNoComments), 'html/body 无 overflow，不困 sticky');
  assert.ok(!/\.app\{[^}]*(transform|contain|filter|will-change)/.test(cssNoComments), '.app 无 transform/contain/filter 牵连 sticky');

  const sw = ruleBody('.market-switch');
  assert.ok(sw.includes('position:sticky'), '.market-switch 仍 sticky');
  assert.ok(sw.includes('top:var(--header-h,'), '.market-switch top 随 --header-h（展开/收起/窄屏同源）');
  assert.ok(sw.includes('z-index:40') && sw.includes('background:var(--bg)'), '切换行 z-index/实底不变（吸顶时不透字）');
  ok('吸顶祖先链：.app overflow-x:clip 不建滚动容器，切换行 sticky 相对视口、top 随 --header-h');
}

// ---------- B 组：--header-h 两态偏移（展开 104 / 收起 53 / 窄屏实测） ----------
{
  const values = [];
  let barH = 104;
  const sb = {
    document: {
      querySelector: (s) => (s === '#topbar' ? { get offsetHeight() { return barH; } } : null),
      documentElement: { style: { setProperty: (k, v) => { if (k === '--header-h') values.push(v); } } },
    },
    $: (s) => sb.document.querySelector(s),
    console,
  };
  vm.createContext(sb);
  vm.runInContext(extractFn(appSrc, 'syncHeaderH'), sb);
  const sync = () => vm.runInContext('syncHeaderH()', sb);
  barH = 104; sync(); // 展开：52 标题栏 + 51 跑马灯 + 1 顶栏底边框
  barH = 53; sync();  // 收起：52 + 0 + 1
  barH = 141; sync(); // 窄屏标题栏换行两行：实测整体高
  assert.deepEqual(values, ['104px', '53px', '141px'], `--header-h 随 #topbar 实测高（实测 ${values.join(',')}）`);
  // 间隙 = top(--header-h) - #topbar 实际底边(barH) = 0，两态均不重叠不留缝
  assert.ok(css.includes('--header-h:104px;'), ':root 兜底 104px 与展开实测一致（JS 同步前也不重叠）');
  ok('--header-h 两态：展开 104px / 收起 53px / 窄屏实测，切换行贴顶栏下沿间隙 0');
}

// ---------- C 组：指数代码形态（requestSymbol + 个股页取数路径） ----------
{
  const sb = { console };
  vm.createContext(sb);
  vm.runInContext(extractFn(appSrc, 'requestSymbol') + ';globalThis.__rs = requestSymbol;', sb);
  const rs = sb.__rs;
  assert.equal(rs('.HSI.HK'), 'HSI.HK', '港股指数去前导点');
  assert.equal(rs('.HSCEI.HK'), 'HSCEI.HK', '国企指数去前导点（真机报错符号）');
  assert.equal(rs('.HSTECH.HK'), 'HSTECH.HK', '恒生科技去前导点');
  assert.equal(rs('.SPX.US'), '.SPX.US', '美股指数保留前导点（去点反而 invalid，线上实测）');
  assert.equal(rs('.DJI.US'), '.DJI.US', '道琼斯保留前导点');
  assert.equal(rs('.IXIC.US'), '.IXIC.US', '纳斯达克保留前导点');
  assert.equal(rs('700.HK'), '700.HK', '港股个股不变');
  assert.equal(rs('NVDA.US'), 'NVDA.US', '美股个股不变');
  assert.equal(rs('000001.SH'), '000001.SH', 'A股指数不变');

  // 个股页区段内全部数据请求必须经 requestSymbol（自选增删除外，仍原始符号）
  const stockSrc = appSrc.slice(appSrc.indexOf('/* ================= 个股页 ================= */'),
    appSrc.indexOf('/* ================= 设置页 ================= */'));
  const calls = [...stockSrc.matchAll(/api\('([a-z]+)', \{ symbol: ([^,}]+)/g)];
  assert.ok(calls.length >= 18, `个股页数据请求共 ${calls.length} 处`);
  for (const [, action, arg] of calls) {
    if (action === 'addwatchlist' || action === 'removewatchlist') continue;
    assert.ok(arg.startsWith('requestSymbol('), `${action} 经 requestSymbol 转换（实测入参 ${arg}）`);
  }
  for (const a of ['getintraday', 'getcandlesticks', 'getcapitalflow', 'gettrades']) {
    assert.ok(calls.some(c => c[1] === a && c[2].startsWith('requestSymbol(')), `图表/资金流/逐笔 ${a} 已转换`);
  }
  // 无数据隐藏不留报错占位：资金流 available:false、逐笔空均整卡隐藏
  assert.ok(stockSrc.includes('if (!data.available) { card.hidden = true; return; }'), '资金流无数据整卡隐藏（指数 available:false）');
  assert.ok(stockSrc.includes('if (!trades.length) { card.hidden = true; return; }'), '逐笔无数据整卡隐藏（指数 trades:[]）');
  ok('指数详情取数：港指去点/美指留点，个股页全部数据请求经 requestSymbol，无数据模块隐藏');
}

// ---------- D 组：页眉迷你线按当日涨跌着色（反例） ----------
{
  const sb = { console };
  vm.createContext(sb);
  vm.runInContext(
    'const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };' +
    extractFn(appSrc, 'stockHeadSparkSVG') + ';globalThis.__f = stockHeadSparkSVG;', sb);
  const f = sb.__f;
  const GREEN = '#07916f', RED = '#e02b3c', GREY = '#9ca3af';
  // 涨但首尾回落（真机国企指数 +0.53% 线红的形态）-> 必须绿
  const upFall = f({ points: [110, 112, 108], prevClose: 100 }, 0.53, 100);
  assert.ok(upFall.includes(`stroke="${GREEN}"`) && !upFall.includes(RED), '涨但首尾回落画绿（不按首尾价）');
  // 跌但首尾回升 -> 必须红
  const downRise = f({ points: [90, 88, 92], prevClose: 100 }, -1.2, 100);
  assert.ok(downRise.includes(`stroke="${RED}"`) && !downRise.includes(GREEN), '跌但首尾回升画红（不按首尾价）');
  assert.ok(f({ points: [100, 101], prevClose: 100 }, 0, 100).includes(GREY), '平盘灰');
  // chg 缺失退末点对昨收：末点高于昨收绿、低于红
  assert.ok(f({ points: [105, 103], prevClose: 100 }, null, 100).includes(GREEN), 'chg 缺失按末点>昨收绿');
  assert.ok(f({ points: [95, 97], prevClose: 100 }, null, 100).includes(RED), 'chg 缺失按末点<昨收红');
  assert.equal(f({ points: [100] }, 1, 100), '', '单点不画线（隐藏）');
  assert.equal(f(null, 1, 100), '', '无数据隐藏不画假线');

  const headFn = extractFn(appSrc, 'loadStockHead');
  assert.ok(headFn.includes('fetchSparklines([sym], true)'), '页眉线改当日分时（getintradaysparklines 通道）');
  assert.ok(headFn.includes('stockHeadSparkSVG(sp, chg, q.prevClose)'), '页眉线按当日涨跌 chg 着色');
  assert.ok(!headFn.includes('spark30SVG'), '页眉不再用 30 日线');
  ok('页眉迷你线：当日分时 + 按涨跌着色（涨回落绿/跌回升红/平盘灰/无数据隐藏）');
}

// ---------- E 组：analyst 空对象隐藏 + 自选事件新闻符号转换 ----------
{
  function extractAsyncFn(src, name) {
    const start = src.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, `app.js 含 async function ${name}`);
    let i = src.indexOf('{', start), depth = 0;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
    }
    throw new Error(`${name} 花括号不配对`);
  }
  let els = {}, apiImpl = async () => null;
  const sb = {
    console,
    stockState: { quote: {} },
    watchState: { selected: null, quotes: {} },
    $: (s) => els[s] || null,
    $$: () => [],
    api: (action, body, opts) => apiImpl(action, body, opts),
    openUrl: () => {},
  };
  vm.createContext(sb);
  vm.runInContext(
    'const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };' +
    "const esc = (v) => String(v == null ? '' : v).replace(/[&<>\"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' }[c]));" +
    'const hhmm = () => "12:00"; const tsToDate = () => new Date(2026, 11, 14); const dateStr = () => "2026-12-14 周一";' +
    extractFn(appSrc, 'fmtNum') + extractFn(appSrc, 'fmtMoney') +
    extractFn(appSrc, 'requestSymbol') +
    extractFn(appSrc, 'analystRatingTiers') + extractFn(appSrc, 'hasAnalystRating') + extractFn(appSrc, 'analystRatingTotal') +
    extractFn(appSrc, 'hasAnalystTarget') +
    'let stockTabGen = 0;' +
    extractFn(appSrc, 'dividendYieldText') + extractFn(appSrc, 'metricCurrent') +
    extractFn(appSrc, 'fmtDetailDate') + extractFn(appSrc, 'forecastEpsLabel') +
    extractAsyncFn(appSrc, 'renderTabOverview') +
    extractAsyncFn(appSrc, 'renderTabAnalyst') +
    extractAsyncFn(appSrc, 'renderWatchEvents') +
    ';globalThis.__x = { hasAnalystRating, analystRatingTotal, hasAnalystTarget, renderTabOverview, renderTabAnalyst, renderWatchEvents };',
    sb);
  const x = sb.__x;

  // 非空有效字段判断：空对象/全零/全空字符串/仅 prevClose 均无数据
  assert.equal(x.hasAnalystRating({}), false, 'rating:{} 无数据（HSCEI.HK/.SPX.US 实测形态）');
  assert.equal(x.hasAnalystRating(null), false, 'rating:null 无数据');
  assert.equal(x.hasAnalystRating({ buy: 0, over: 0, hold: 0, under: 0, sell: 0, total: 0 }), false, 'rating 全零无数据（不显示全零条/共 0 家）');
  assert.equal(x.hasAnalystRating({ buy: '', over: '', hold: '', under: '', sell: '', noOpinion: '', total: '' }), false, 'rating 全空字符串无数据（后端缺字段形态）');
  assert.equal(x.hasAnalystRating({ buy: 10, hold: 3, sell: 1, total: 20 }), true, 'rating 有真实计数有数据');
  assert.equal(x.hasAnalystRating({ buy: '10', total: '20' }), true, 'rating 字符串数字有数据');
  assert.equal(x.analystRatingTotal({ buy: 10, over: 5, hold: 3, under: 1, sell: 1, total: 20 }), 20, '六档和=total 时总数一致');
  assert.equal(x.analystRatingTotal({ buy: 12, over: 4, hold: 6, under: 1, sell: 0, noOpinion: 0, total: 99 }), 23, '上游 total 与分项和不符时以分项和为准（蔚来量级）');
  assert.equal(x.hasAnalystRating({ buy: 0, over: 0, hold: 0, under: 0, sell: 0, noOpinion: 0, total: 23 }), false, '仅 total 有值无分布信息视为无数据');
  assert.equal(x.analystRatingTotal({ buy: 2, hold: 1, sell: 0 }), 3, 'total 缺失用分项和（不显示假共 0 家）');
  assert.equal(x.hasAnalystTarget({}), false, 'target:{} 无数据');
  assert.equal(x.hasAnalystTarget({ highest: '', lowest: '', prevClose: 100 }), false, 'target 仅 prevClose/空值无数据（prevClose 不是目标价）');
  assert.equal(x.hasAnalystTarget({ highest: 0, lowest: 0 }), false, 'target 全零无数据');
  assert.equal(x.hasAnalystTarget({ highest: 300, lowest: 200 }), true, 'target 有真实目标价有数据');
  assert.equal(x.hasAnalystTarget({ highest: 300 }), true, 'target 单侧有值有数据');

  const REAL_RATING = { buy: 10, over: 5, hold: 3, under: 1, sell: 1, noOpinion: 0, total: 20 };
  const overview = async (analyst) => {
    apiImpl = async (action) => (action === 'getanalyst' ? analyst : null);
    const body = { innerHTML: '' };
    await x.renderTabOverview(body, 'HSCEI.HK', 0);
    return body.innerHTML;
  };
  const ovEmpty = await overview({ rating: {}, target: {} });
  assert.ok(!ovEmpty.includes('分析师预测') && !ovEmpty.includes('共 0 家') && !ovEmpty.includes('gotoForecast'),
    '概览：rating 空对象整段隐藏（无分析师预测/共 0 家/详情链接）');
  const ovZero = await overview({ rating: { buy: 0, hold: 0, sell: 0, total: 0 } });
  assert.ok(!ovZero.includes('分析师预测') && !ovZero.includes('共 0 家'), '概览：rating 全零整段隐藏');
  const ovReal = await overview({ rating: REAL_RATING, target: { highest: 300, lowest: 200 } });
  assert.ok(ovReal.includes('分析师预测') && ovReal.includes('买入 10') && ovReal.includes('增持 5') &&
    ovReal.includes('持有 3') && ovReal.includes('减持 1') && ovReal.includes('卖出 1') &&
    ovReal.includes('共 20 家'), '概览：全部档位显示且合计=总数（NVDA.US 类）');

  const forecast = async (data) => {
    apiImpl = async (action) => (action === 'getanalyst' ? data : null);
    const body = { innerHTML: '旧内容' };
    await x.renderTabAnalyst(body, '.SPX.US', 0);
    return body.innerHTML;
  };
  assert.equal(await forecast({ rating: {}, target: {}, forecastEps: [], consensus: [] }), '',
    '预测：rating/target 空对象整 tab 空白隐藏（无全零条/空白目标价行）');
  assert.equal(await forecast({ rating: { buy: '', total: '' }, target: { highest: '', lowest: '' }, forecastEps: [], consensus: [] }), '',
    '预测：rating/target 全空字符串整 tab 空白隐藏');
  const fcReal = await forecast({ rating: REAL_RATING, target: { highest: 300, lowest: 200 }, forecastEps: [], consensus: [] });
  assert.ok(fcReal.includes('综合评级分布') && fcReal.includes('rating-bar') && fcReal.includes('共 20 家机构评级') &&
    fcReal.includes('目标价') && fcReal.includes('300.00') && fcReal.includes('200.00'),
    '预测：真实 rating/target 显示不变（评级条+共 N 家+目标价最高/最低）');
  const fcRatingOnly = await forecast({ rating: REAL_RATING, target: {}, forecastEps: [], consensus: [] });
  assert.ok(fcRatingOnly.includes('综合评级分布') && !fcRatingOnly.includes('目标价'),
    '预测：有评级无目标价时只隐藏目标价区块');
  const fcTargetOnly = await forecast({ rating: {}, target: { highest: 300, lowest: '' }, forecastEps: [], consensus: [] });
  assert.ok(fcTargetOnly.includes('目标价') && fcTargetOnly.includes('最高') && fcTargetOnly.includes('300.00') &&
    !fcTargetOnly.includes('最低') && !fcTargetOnly.includes('综合评级分布'),
    '预测：目标价单侧有值只渲染该行（无空白行），无评级不渲染评级条');
  const fcEpsOnly = await forecast({
    rating: {}, target: {}, consensus: [],
    forecastEps: [{ startDate: '2026-01-01', endDate: '2026-12-31', mean: 5, lowest: 4, highest: 6 }],
  });
  assert.ok(fcEpsOnly.includes('EPS 预测') && !fcEpsOnly.includes('综合评级分布') && !fcEpsOnly.includes('目标价'),
    '预测：rating/target 空但有 EPS 时 EPS 仍显示（守卫不误伤其他区块）');

  // 自选事件新闻：请求经 requestSymbol，显示名/路由仍原始符号
  const watchNews = async (sym) => {
    els = { '#wlEvents': { innerHTML: '' }, '#wlSelName': { textContent: '' }, '#wlGoStock': { href: '' } };
    sb.watchState = { selected: sym, quotes: { [sym]: { nameCn: '测试指数' } } };
    const calls = [];
    apiImpl = async (action, body) => {
      calls.push([action, body]);
      return { items: [{ title: '新闻标题', url: 'https://example.com', publishedAt: 1765684800, commentsCount: 0, likesCount: 0 }] };
    };
    await x.renderWatchEvents();
    return { calls, els };
  };
  const wHk = await watchNews('.HSI.HK');
  assert.deepEqual(wHk.calls.map(c => [c[0], c[1].symbol]), [['getnews', 'HSI.HK']],
    '自选事件：.HSI.HK 请求去点（不再 400 静默空白）');
  assert.ok(wHk.els['#wlSelName'].textContent.includes('.HSI.HK'), '自选事件：显示名仍原始符号 .HSI.HK');
  assert.equal(wHk.els['#wlGoStock'].href, '#/stock/.HSI.HK', '自选事件：个股页路由仍原始符号');
  assert.ok(wHk.els['#wlEvents'].innerHTML.includes('新闻标题'), '自选事件：新闻正常渲染');
  const wUs = await watchNews('.SPX.US');
  assert.equal(wUs.calls[0][1].symbol, '.SPX.US', '自选事件：.SPX.US 请求保留前导点');
  const wStock = await watchNews('NVDA.US');
  assert.equal(wStock.calls[0][1].symbol, 'NVDA.US', '自选事件：普通个股符号不变');
  const watchFn = extractAsyncFn(appSrc, 'renderWatchEvents');
  assert.ok(watchFn.includes("api('getnews', { symbol: requestSymbol(sym)"), 'renderWatchEvents getnews 经 requestSymbol（源码断言）');
  ok('analyst 空对象隐藏（概览/预测整段、真实数据显示不变）+ 自选事件新闻经 requestSymbol（显示/路由不变）');
}

console.log(`\n全部 ${n} 项通过`);
