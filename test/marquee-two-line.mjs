// 顶部滚动大盘条两行版式回归测试（2026-12-14）
// 需求原话：“顶部滚动显示的大盘信息改为此风格”（截图：每项两行
// 文字 + 右侧迷你线，上行市场标签+指数名、下行价格+涨跌幅、右侧
// 迷你趋势线带面积填充与虚线基线、悬停浅底）；追加确认：数据为
// 当日最新或前一交易日最新（盘中当日、盘外前一交易日，与指数卡
// 一致），更旧数据不顶替。
// 实测依据（2026-12-14 11:01 CST 线上只读探测）：
//  - 报价 timestamp：港股当日 11:00、A股当日 10:45（延迟约 15
//    分钟）、美股上周五 17:03–17:15 美东（收盘定版，lastDone 为
//    周五收盘价）；分时 times 同步（港当日 09:30–10:59、A当日
//    09:30–10:44、美上周五 09:30–15:59 美东全天），10/10 有点位，
//    一批 10 指数 getintradaysparklines 约 6.6 秒。
// 本测试抽取 public/app.js 真实函数 + 假 DOM 跑行为断言：
// ①两行版式/标签配色/顺序/无缝复制/点击；②盘中当日与盘外前一
// 交易日日期正确；③线色与涨跌一致、铺满宽度、昨收基线；④陈旧
// 同伴/缺时间戳/整体过旧隐藏价格与线；⑤滚动/暂停/高度 CSS 守卫。
// 验证：node test/marquee-two-line.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

function extractFn(src, name) {
  const m = src.match(new RegExp('(?:async )?function ' + name + '\\('));
  assert.ok(m, '找不到函数 ' + name);
  let i = src.indexOf('{', m.index), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) break; }
  }
  return src.slice(m.index, i + 1);
}
const marqueeConst = appSrc.slice(appSrc.indexOf('const MARQUEE = ['), appSrc.indexOf('];', appSrc.indexOf('const MARQUEE = [')) + 2);

// ---- 假 DOM：track.innerHTML 解析出 .mq-item / .mq-spark 元素 ----
function makeTrack() { return { innerHTML: '', _cache: null, _els: {} }; }
function parseEls(track, sel) {
  if (track._cache !== track.innerHTML) { track._cache = track.innerHTML; track._els = {}; }
  if (track._els[sel]) return track._els[sel];
  const cls = sel.slice(1);
  const els = [...track.innerHTML.matchAll(new RegExp('class="' + cls + '" data-symbol="([^"]+)"', 'g'))]
    .map(m => ({
      dataset: { symbol: m[1] }, innerHTML: '', handlers: {},
      addEventListener(ev, fn) { this.handlers[ev] = fn; },
    }));
  track._els[sel] = els;
  return els;
}

let track = makeTrack();
let quotesStub = {}, sparksStub = {}, sparkCalls = [];
let fixedNow = Date.UTC(2026, 11, 14, 3, 5); // 2026-12-14 11:05 CST（周一盘中）
const locationStub = { hash: '' };

const ctx = vm.createContext({
  console,
  location: locationStub,
  $: (s) => (s === '#marqueeTrack' ? track : null),
  $$: (s, root) => parseEls(root, s),
  fetchQuotes: async () => quotesStub,
  fetchSparklines: async (syms, intraday) => { sparkCalls.push({ syms: [...syms], intraday }); return sparksStub; },
  syncHeaderH: () => {},
});
vm.runInContext(`
const num = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
class FakeDate extends Date {
  constructor(...a) { super(...(a.length ? a : [globalThis.__fixedNow])); }
  static now() { return globalThis.__fixedNow; }
}
globalThis.Date = FakeDate;
${marqueeConst}
const MQ_MAX_AGE_DAYS = 12;
let marqueeGen = 0;
let marqueeSparks = {};
${extractFn(appSrc, 'chgClass')}
${extractFn(appSrc, 'marketOf')}
${extractFn(appSrc, 'marketClass')}
${extractFn(appSrc, 'tsToDate')}
${extractFn(appSrc, 'fmtNum')}
${extractFn(appSrc, 'marketParts')}
${extractFn(appSrc, 'mqGroup')}
${extractFn(appSrc, 'mqDayOf')}
${extractFn(appSrc, 'mqDayDiff')}
${extractFn(appSrc, 'mqFreshDay')}
${extractFn(appSrc, 'mqGroupDays')}
${extractFn(appSrc, 'mqSparkDay')}
${extractFn(appSrc, 'marqueeSparkSVG')}
${extractFn(appSrc, 'renderMarquee')}
globalThis.__f = { MARQUEE, marqueeSparkSVG, renderMarquee,
  reset() { marqueeGen = 0; marqueeSparks = {}; } };
`, ctx);
ctx.__fixedNow = fixedNow;
const { MARQUEE, marqueeSparkSVG, renderMarquee } = ctx.__f;
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

// 时间戳构造：CST=UTC+8；美东 12 月为 EST=UTC-5
const cst = (d, h, mi) => Date.UTC(2026, 11, d, h - 8, mi) / 1000;
const et = (d, h, mi) => Date.UTC(2026, 11, d, h + 5, mi) / 1000;
const sparkOf = (times, base, drift) => ({
  points: times.map((_, i) => base + drift * i), times, prevClose: String(base),
});
async function runScenario(quotes, sparks, nowMs) {
  ctx.__f.reset();
  track = makeTrack();
  quotesStub = quotes; sparksStub = sparks; sparkCalls = [];
  ctx.__fixedNow = nowMs;
  locationStub.hash = '';
  await renderMarquee();
  await flush();
  return track;
}
const itemOf = (html, sym) => {
  const m = html.match(new RegExp('<div class="mq-item" data-symbol="' + sym.replace('.', '\\.') + '"[^>]*>.*?</span></span><span class="mq-spark"'));
  return m ? m[0] : '';
};

// ---------- ① 盘中当日 + 盘外前一交易日（2026-12-14 周一 11:05 CST 实测形态）----------
{
  const q = (lastDone, changeRate, prevClose, timestamp) => ({ lastDone, changeRate, prevClose, timestamp });
  const quotes = {
    '.SPX.US': q('7066.170', '0.27', '7046.570', et(11, 17, 3)),
    '.DJI.US': q('48993.880', '-0.31', '49148.590', et(11, 17, 3)),
    '.IXIC.US': q('23587.962', '1.08', '23334.339', et(11, 17, 15)),
    '.HSI.HK': q('22308.400', '0.36', '22227.410', cst(14, 11, 0)),
    '.HSCEI.HK': q('7574.110', '0.54', '7533.420', cst(14, 11, 0)),
    '.HSTECH.HK': q('3623.980', '1.79', '3560.250', cst(14, 11, 0)),
    '000001.SH': q('3639.93', '0.29', '3629.10', cst(14, 10, 45)),
    '000300.SH': q('4008.70', '0.47', '3989.75', cst(14, 10, 45)),
    '399001.SZ': q('10822.73', '1.29', '10684.36', cst(14, 10, 45)),
    '399006.SZ': q('2339.12', '0.95', '2316.96', cst(14, 10, 45)),
  };
  const hkTimes = Array.from({ length: 62 }, (_, i) => cst(14, 9, 30) + i * 87);
  const aTimes = Array.from({ length: 62 }, (_, i) => cst(14, 9, 30) + i * 73);
  const usTimes = Array.from({ length: 62 }, (_, i) => et(11, 9, 30) + i * 381);
  const sparks = {
    // 恒生当日上涨但分时首尾回落：旧口径画红，新口径按涨跌画绿
    '.HSI.HK': sparkOf(hkTimes, 22388, -1.3),
    '.HSCEI.HK': sparkOf(hkTimes, 7533, 0.6),
    '.HSTECH.HK': sparkOf(hkTimes, 3560, 1.0),
    '000001.SH': sparkOf(aTimes, 3629, 0.17),
    '000300.SH': sparkOf(aTimes, 3989, 0.3),
    '399001.SZ': sparkOf(aTimes, 10684, 2.2),
    '399006.SZ': sparkOf(aTimes, 2316, 0.37),
    '.SPX.US': sparkOf(usTimes, 7046, 0.32),
    // 道琼斯当日下跌但分时首尾回升：按涨跌画红
    '.DJI.US': sparkOf(usTimes, 48900, 1.5),
    '.IXIC.US': sparkOf(usTimes, 23334, 4.1),
  };
  const t = await runScenario(quotes, sparks, Date.UTC(2026, 11, 14, 3, 5));
  const html = t.innerHTML;
  const symsInOrder = [...html.matchAll(/class="mq-item" data-symbol="([^"]+)"/g)].map(m => m[1]);
  assert.equal(JSON.stringify(symsInOrder.slice(0, 10)), JSON.stringify(MARQUEE.map(m => m.symbol)), '指数集合与顺序不变');
  assert.equal(JSON.stringify(symsInOrder.slice(10)), JSON.stringify(symsInOrder.slice(0, 10)), '复制一份无缝循环（共 20 项）');
  // 两行结构：上行标签+名、下行价格+涨跌、右侧迷你线槽
  const hsi = itemOf(html, '.HSI.HK');
  assert.ok(hsi.includes('<span class="mq-top"><span class="mq-mkt mkt-HK">HK</span><span class="mq-name">恒生指数</span></span>'),
    '上行：HK 标签（港紫 mkt-HK）+ 全名恒生指数');
  assert.ok(hsi.includes('<span class="mq-bottom num up"><span class="mq-price">22,308.40</span><span class="mq-chg">+0.36%</span></span>'),
    '下行：价格（现行 2 位小数格式）+ 涨跌幅，整行绿涨');
  assert.ok(itemOf(html, '.SPX.US').includes('<span class="mq-mkt mkt-US">US</span>'), '美股标签 US（蓝 mkt-US）');
  assert.ok(itemOf(html, '000001.SH').includes('<span class="mq-mkt mkt-SH">SH</span><span class="mq-name">上证指数</span>'),
    'A股标签 SH（红 mkt-SH）+ 上证指数');
  assert.ok(itemOf(html, '399006.SZ').includes('<span class="mq-mkt mkt-SZ">SZ</span>'), '深股标签 SZ（红 mkt-SZ）');
  assert.ok(itemOf(html, '.DJI.US').includes('mq-bottom num down'), '下跌整行红跌');
  // 数据日期：港/A 当日、美股前一交易日（周五）
  assert.ok(hsi.includes('data-day="2026-12-14"'), '港股盘中数据日为当日');
  assert.ok(itemOf(html, '000001.SH').includes('data-day="2026-12-14"'), 'A股盘中（延迟 15 分钟）数据日仍为当日');
  assert.ok(itemOf(html, '.SPX.US').includes('data-day="2026-12-11"'), '美股盘外数据日为前一交易日周五');
  // 分时批量通道：一次请求 10 指数、intraday=true
  assert.equal(sparkCalls.length, 1, '分时只发一次批量请求');
  assert.equal(sparkCalls[0].intraday, true, '走 getintradaysparklines 当日分时（非 30 日线）');
  assert.equal(JSON.stringify(sparkCalls[0].syms), JSON.stringify(MARQUEE.map(m => m.symbol)), '批量含全部 10 指数');
  // 迷你线填入两份轨道，日期与线色正确
  const slots = parseEls(t, '.mq-spark');
  assert.equal(slots.length, 20, '迷你线槽位 20 个（两份轨道）');
  const slotOf = (sym) => slots.filter(e => e.dataset.symbol === sym);
  assert.ok(slotOf('.HSI.HK').every(e => e.innerHTML.includes('data-spark-day="2026-12-14"')), '恒生迷你线为当日分时（两份一致）');
  assert.ok(slotOf('.SPX.US').every(e => e.innerHTML.includes('data-spark-day="2026-12-11"')), '标普迷你线为前一交易日全天分时');
  assert.ok(slotOf('.HSI.HK')[0].innerHTML.includes('stroke="#07916f"'), '上涨画绿（不按首尾价，修旧截图割裂）');
  assert.ok(slotOf('.DJI.US')[0].innerHTML.includes('stroke="#e02b3c"'), '下跌画红（不按首尾价）');
  assert.ok(slotOf('.HSI.HK')[0].innerHTML.includes('stroke-dasharray="3 3"'), '带昨收虚线基线');
  assert.ok(slotOf('.HSI.HK')[0].innerHTML.includes('fill-opacity="0.12"'), '带面积填充');
  // 点击进个股页
  const items = parseEls(t, '.mq-item');
  items[3].handlers.click();
  assert.equal(locationStub.hash, '#/stock/' + encodeURIComponent('.HSI.HK'), '点击进个股页');
  items[3].handlers.keydown({ key: 'Enter' });
  assert.equal(locationStub.hash, '#/stock/' + encodeURIComponent('.HSI.HK'), '回车进个股页');
  ok('盘中/盘外：两行版式、标签配色、顺序复制、点击；港/A当日、美股前一交易日，线色与涨跌一致');
}

// ---------- ② 周末全组前一交易日 + 长假余量 + 整体过旧隐藏 ----------
{
  const mk = (dayCst, dayEt) => {
    const quotes = {}, sparks = {};
    MARQUEE.forEach(m => {
      const isUS = m.symbol.endsWith('.US');
      quotes[m.symbol] = { lastDone: '100.00', changeRate: '0.50', prevClose: '99.50',
        timestamp: isUS ? et(dayEt, 17, 3) : cst(dayCst, 16, 5) };
      const t0 = isUS ? et(dayEt, 9, 30) : cst(dayCst, 9, 30);
      sparks[m.symbol] = sparkOf([t0, t0 + 3600, t0 + 7200], 99.5, 0.25);
    });
    return { quotes, sparks };
  };
  // 周日 2026-12-13：全组周五 12-11 数据照常显示
  let s = mk(11, 11);
  let t = await runScenario(s.quotes, s.sparks, Date.UTC(2026, 11, 13, 4, 0));
  assert.ok(itemOf(t.innerHTML, '.HSI.HK').includes('data-day="2026-12-11"'), '周末港股显示前一交易日');
  assert.ok(itemOf(t.innerHTML, '.HSI.HK').includes('mq-price'), '周末价格不隐藏');
  assert.ok(parseEls(t, '.mq-spark')[3].innerHTML.includes('data-spark-day="2026-12-11"'), '周末迷你线为前一交易日全天');
  // 长假第 9 天（数据 12-14、今日 12-23）：仍在 12 天余量内，照常显示
  s = mk(14, 14);
  t = await runScenario(s.quotes, s.sparks, Date.UTC(2026, 11, 23, 4, 0));
  assert.ok(itemOf(t.innerHTML, '.HSI.HK').includes('mq-price'), '长假内前一交易日数据照常显示（12 天余量）');
  // 整体过旧（数据 11-30、今日 12-14，14 天）：整组隐藏价格与线，不顶替
  const old = mk(30 - 30, 11); // 占位，下面手工改日期
  MARQUEE.forEach(m => {
    const isUS = m.symbol.endsWith('.US');
    old.quotes[m.symbol].timestamp = (isUS ? Date.UTC(2026, 10, 30, 22, 3) : Date.UTC(2026, 10, 30, 8, 5)) / 1000;
    const t0 = (isUS ? Date.UTC(2026, 10, 30, 14, 30) : Date.UTC(2026, 10, 30, 1, 30)) / 1000;
    old.sparks[m.symbol] = sparkOf([t0, t0 + 3600, t0 + 7200], 99.5, 0.25);
  });
  t = await runScenario(old.quotes, old.sparks, Date.UTC(2026, 11, 14, 3, 5));
  assert.ok(!t.innerHTML.includes('mq-price'), '整体过旧（>12 天）隐藏全部价格');
  assert.ok(parseEls(t, '.mq-spark').every(e => e.innerHTML === ''), '整体过旧隐藏全部迷你线');
  assert.ok(t.innerHTML.includes('恒生指数'), '名称保留维持轨道版式');
  ok('周末/长假：前一交易日照常显示；整体过旧（>12 天）隐藏价格与线');
}

// ---------- ③ 陈旧同伴 / 缺时间戳：只隐藏该项数据 ----------
{
  const quotes = {}, sparks = {};
  MARQUEE.forEach(m => {
    const isUS = m.symbol.endsWith('.US');
    quotes[m.symbol] = { lastDone: '100.00', changeRate: '0.50', prevClose: '99.50',
      timestamp: isUS ? et(11, 17, 3) : cst(14, 11, 0) };
    const t0 = isUS ? et(11, 9, 30) : cst(14, 9, 30);
    sparks[m.symbol] = sparkOf([t0, t0 + 3600, t0 + 7200], 99.5, 0.25);
  });
  // 恒生科技停留在上周四（当日与前一交易日都无数据），同伴为当日
  quotes['.HSTECH.HK'].timestamp = cst(10, 16, 5);
  sparks['.HSTECH.HK'] = sparkOf([cst(10, 9, 30), cst(10, 10, 30), cst(10, 11, 30)], 99.5, 0.25);
  // 创业板指报价缺时间戳（不可验证新鲜度）
  delete quotes['399006.SZ'].timestamp;
  const t = await runScenario(quotes, sparks, Date.UTC(2026, 11, 14, 3, 5));
  const stale = itemOf(t.innerHTML, '.HSTECH.HK');
  assert.ok(!stale.includes('mq-price') && !stale.includes('data-day'), '陈旧同伴隐藏价格/涨跌，不拿旧数据顶替');
  assert.ok(stale.includes('恒生科技指数'), '陈旧项名称保留');
  const slot = parseEls(t, '.mq-spark').find(e => e.dataset.symbol === '.HSTECH.HK');
  assert.equal(slot.innerHTML, '', '陈旧同伴隐藏迷你线');
  assert.ok(itemOf(t.innerHTML, '.HSI.HK').includes('mq-price'), '同组新鲜同伴照常显示');
  assert.ok(!itemOf(t.innerHTML, '399006.SZ').includes('mq-price'), '缺时间戳隐藏价格（不可验证）');
  ok('陈旧防护：落后同组基准日或缺时间戳只隐藏该项价格与线，同伴不受影响');
}

// ---------- ④ 迷你线单元：铺满 / 跨日过滤 / 无数据隐藏 ----------
{
  const morning = sparkOf([cst(14, 9, 30), cst(14, 9, 45), cst(14, 10, 0)], 100, 0.5);
  const svg = marqueeSparkSVG(morning, '.HSI.HK', 0.5, '99.5', '2026-12-14');
  const xs = [...svg.matchAll(/[ML]([\d.]+) /g)].map(m => parseFloat(m[1]));
  assert.equal(Math.min(...xs), 2, '上午少量点也从左缘铺满（不预留全天轴）');
  assert.equal(Math.max(...xs), 70, '末点到右缘铺满槽位');
  // 跨日点只画最新一天
  const cross = { points: [90, 91, 100, 101, 102],
    times: [cst(11, 15, 0), cst(11, 16, 0), cst(14, 9, 30), cst(14, 10, 0), cst(14, 10, 30)], prevClose: '99.5' };
  const crossSvg = marqueeSparkSVG(cross, '.HSI.HK', 1, '99.5', '2026-12-14');
  assert.ok(crossSvg.includes('data-spark-day="2026-12-14"'), '跨日只取最新交易日');
  assert.equal(marqueeSparkSVG(cross, '.HSI.HK', 1, '99.5', '2026-12-11'), '', '与基准日不符隐藏');
  assert.equal(marqueeSparkSVG(null, '.HSI.HK', 1, '100', '2026-12-14'), '', '无数据隐藏不画假线');
  assert.equal(marqueeSparkSVG({ points: [100], times: [cst(14, 9, 30)] }, '.HSI.HK', 1, '100', '2026-12-14'), '', '单点不画线');
  assert.equal(marqueeSparkSVG({ points: [100, 101], times: [cst(14, 9, 30)] }, '.HSI.HK', 1, '100', '2026-12-14'), '', 'points/times 不等长隐藏');
  const flat = marqueeSparkSVG(sparkOf([cst(14, 9, 30), cst(14, 10, 0)], 100, 0), '.HSI.HK', 0, '100', '2026-12-14');
  assert.ok(flat.includes('stroke="#9ca3af"'), '涨跌为 0 画灰线');
  ok('迷你线：铺满宽度、只画基准日、无数据隐藏、平盘灰线');
}

// ---------- ⑤ CSS / 行为守卫 ----------
assert.ok(css.includes('--marquee-h:51px'), '跑马灯高 51px（两行项 50 + 边框 1）');
assert.ok(css.includes('--header-h:104px'), '--header-h 兜底 104px（52+51+1 边框）');
assert.ok(css.includes('.mq-item{display:flex;align-items:center;gap:12px;height:50px;padding:7px 18px;'), '两行项高 50px');
assert.ok(css.includes('.mq-item:hover,.mq-item:focus-visible{background:var(--surface-2)}'), '悬停/聚焦浅底高亮（三主题变量）');
assert.ok(css.includes('.mq-spark{flex:0 0 72px;width:72px;height:36px;'), '迷你线槽位固定 72x36（填入不改轨道宽）');
assert.ok(css.includes('.mq-text{display:flex;flex-direction:column;'), '左侧两行纵向排布');
assert.ok(css.includes('--hk:#9333ea; --us:#2563eb; --cn:#dc2626'), '市场标签色沿用全站后缀色（港紫/美蓝/A红）');
assert.ok(css.includes('.marquee-track{display:flex;width:max-content;animation:marquee 55s linear infinite}'), '55 秒无缝循环不变');
assert.ok(css.includes('.marquee:hover .marquee-track,.marquee:active .marquee-track,.marquee:focus-within .marquee-track{animation-play-state:paused}'),
  '悬停/按压/聚焦暂停不变');
assert.ok(css.includes('#topbar.marquee-hidden .marquee{max-height:0;'), '向下滚动只收起跑马灯不变');
assert.ok(appSrc.includes('fetchSparklines(syms, true)'), '跑马灯分时走批量通道（默认 62 点、55 秒缓存）');
assert.ok(!extractFn(appSrc, 'renderMarquee').includes('spark30SVG'), '跑马灯不再用 30 日线');
assert.ok(appSrc.includes('setInterval(renderMarquee, 60000)'), '全局 60 秒刷新节奏不变');
assert.ok(appSrc.includes('pageTimer2 = setInterval(() => { loadMarketSection(); renderMarquee(); }, 30000)'), '首页 30 秒刷新节奏不变');
ok('CSS/行为：高度同步变量、悬停高亮、固定槽位、55s 循环与暂停、刷新节奏不变');

console.log(`\n全部 ${n} 组断言通过`);
