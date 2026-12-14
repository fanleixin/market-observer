// 回归测试：详情页 tab 无数据整段隐藏（2026-12-14 国企指数估值 tab 真机复核）。
// 根因：各 tab 无数据时只把 #stockTabBody.innerHTML 置空，外层 .card 自带
// padding/边框/圆角，空内容仍呈现一条空白白色圆角条。修复：renderStockTab
// 在渲染后按内容空否置 body.hidden（CSS #stockTabBody[hidden] 兜底），初始
// markup 即 hidden；各 tab 空条目/空段先过滤（财务 values 全空、简况全空
// profile、股东空期、预测空 EPS/一致预期、估值空同行行、新闻/讨论空条目、
// 一周回顾无量/无高低假零）。有真实数据显示不变（含简况稀疏两项）。
// 数据形态锚点（2026-12-14 线上实测）：HSCEI.HK/.SPX.US 估值 metrics 仅
// {key:'pe',low:'',...list:[]} 且 peers/industry 空；财务 indicators 齐全但
// values 全空；预测 rating/target 空对象；股东 periods 空；简况仅 name+region。
// NVDA.US 估值有 history+peers/industry、财务 values 47 期、股东/预测有数据。
// 用法：node test/stock-tab-empty.mjs（抽 app.js 原文函数执行，非复制粘贴）
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

function extractFn(name) {
  const m = src.match(new RegExp('(?:async )?function ' + name + '\\('));
  assert.ok(m, '找不到函数 ' + name);
  let i = src.indexOf('{', m.index), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) break; }
  }
  return src.slice(m.index, i + 1);
}

// 工具函数原文 + 9 tab 段原文（renderStockTab…renderTabWeek）
const helpers = ['formatError', 'fmtNum', 'fmtInt', 'fmtMoney', 'chgClass', 'tsToDate', 'hhmm', 'dateStr', 'stripTags']
  .map(extractFn).join('\n');
const tabStart = src.indexOf('async function renderStockTab()');
const tabEnd = src.indexOf('/* ================= 设置页 ================= */');
assert.ok(tabStart > 0 && tabEnd > tabStart, '找不到 tab 段');
const tabCode = src.slice(tabStart, tabEnd);

let apiData = {};
const body = { innerHTML: 'x', hidden: false };
const sandbox = {
  console, Date, Intl, Math, JSON, Object, Array, String, Number,
  $: (sel, root) => (root ? null : body), // 带 root 的查询（goto 链接等）视为不存在
  $$: () => [],
  esc: (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
  num: (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; },
  WEEK_CN: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
  requestSymbol: (s) => s,
  openUrl: () => {},
  sparkSVG: () => '<svg></svg>',
  renderDataCards: () => {},
  stockState: { symbol: 'HSCEI.HK', tab: '估值', quote: {} },
  api: async (action) => {
    if (!(action in apiData)) throw new Error('no stub ' + action);
    return apiData[action];
  },
};
vm.createContext(sandbox);
vm.runInContext(helpers + '\n' + tabCode, sandbox);

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
async function runTab(tab, data, quote = {}) {
  apiData = data;
  sandbox.stockState = { symbol: 'HSCEI.HK', tab, quote };
  body.innerHTML = 'stale'; body.hidden = false;
  await sandbox.renderStockTab();
  return body;
}

// ---- 估值：指数无数据隐藏 / 个股有数据显示 ----
await runTab('估值', {
  getvaluationdata: { history: [], metrics: [{ key: 'pe', low: '', median: '', high: '', desc: '', list: [] }] },
  getvaluationcomparison: { peers: [], industry: [] },
});
assert.equal(body.hidden, true, '指数估值无数据应整卡隐藏');
assert.equal(body.innerHTML.trim(), '');
ok('估值 tab 指数无数据整卡隐藏（无空白圆角条）');

await runTab('估值', {
  getvaluationdata: { history: [{ value: '13.58' }, { value: '14.15' }], metrics: [{ key: 'pe', low: '27.77', high: '43.84', list: [] }] },
  getvaluationcomparison: { peers: [{ name: '英伟达', pe: '25.60', pb: '11.53', ps: '8.49', divYld: '0.596', roe: '117.3644', isSelf: true }], industry: [] },
});
assert.equal(body.hidden, false);
assert.ok(body.innerHTML.includes('市盈率历史走势') && body.innerHTML.includes('同行估值对比') && body.innerHTML.includes('英伟达'));
assert.ok(body.innerHTML.includes('0.60%') && body.innerHTML.includes('117.36%') && !body.innerHTML.includes('59.59%') && !body.innerHTML.includes('11736'), 'divYld/roe 已是百分数值直显');
ok('估值 tab 个股有数据显示不变');

await runTab('估值', {
  getvaluationdata: { history: [], metrics: [] },
  getvaluationcomparison: { peers: [{ name: '空行公司' }], industry: [{ name: '空行业' }] },
});
assert.equal(body.hidden, true, '同行/行业全空行不应撑起表格');
ok('估值同行/行业空行过滤后整卡隐藏');

// ---- 财务：指数 values 全空隐藏 / 个股最新期真实值 ----
const finIndex = { reports: [{ kind: 'BS', indicators: [{ title: '资产与负债', accounts: [
  { name: '总资产(HKD)', percent: false, values: [] }, { name: '总负债(HKD)', percent: false, values: [] }] }] }] };
await runTab('财务', { getfinancials: finIndex });
assert.equal(body.hidden, true);
assert.ok(!body.innerHTML.includes('[object Object]'));
ok('财务 tab 指数 values 全空整卡隐藏（不再 [object Object]）');

await runTab('财务', { getfinancials: { reports: [
  { kind: 'BS', indicators: [{ title: '资产与负债', accounts: [
    { name: '总资产(USD)', percent: false, values: [{ period: 'Q3 2027', value: '372188000000.0000' }] }] }] },
  { kind: 'IS', indicators: [{ title: '毛利率', accounts: [
    { name: '毛利率', percent: true, values: [{ period: 'Q3 2027', value: '74.8213' }] }] }] },
] } });
assert.equal(body.hidden, false);
assert.ok(body.innerHTML.includes('资产负债表') && body.innerHTML.includes('总资产(USD)') &&
  body.innerHTML.includes('3721.88亿') && body.innerHTML.includes('74.82%') && !body.innerHTML.includes('[object Object]'));
ok('财务 tab 个股显示最新期真实值');

await runTab('财务', { getfinancials: { reports: [] } });
assert.equal(body.hidden, true);
ok('财务 tab reports 空整卡隐藏（00700.HK 形态）');

// ---- 预测 / 股东 / 简况 ----
await runTab('预测', { getanalyst: { rating: {}, target: {}, forecastEps: [], consensus: [] } });
assert.equal(body.hidden, true);
ok('预测 tab 指数空对象整卡隐藏');

await runTab('预测', { getanalyst: { rating: {}, target: {}, forecastEps: [{ startDate: '', endDate: '', mean: '', lowest: '', highest: '' }],
  consensus: [{ periodText: 'Q4', details: [{ key: 'revenue', estimate: '', actual: '' }] }] } });
assert.equal(body.hidden, true, '空 EPS/一致预期不应撑起标题');
ok('预测空 EPS/一致预期过滤后整卡隐藏');

await runTab('股东', { getshareholders: { periods: [] } });
assert.equal(body.hidden, true);
await runTab('股东', { getshareholders: { periods: [{ period: '最新', holders: [{ name: 'BlackRock, Inc.', percentHeld: '0.0807', sharesHeld: '1940885915' }] }] } });
assert.equal(body.hidden, false);
assert.ok(body.innerHTML.includes('BlackRock') && body.innerHTML.includes('8.07%'));
ok('股东 tab 指数空隐藏 / 个股有数据显示');

await runTab('简况', { getcompanyprofile: { profile: { name: '国企指数', region: 'HK', sector: 0, icon: 'x' }, executives: [] } });
assert.equal(body.hidden, false, '简况稀疏两项应保留');
assert.ok(body.innerHTML.includes('国企指数') && body.innerHTML.includes('HK'));
await runTab('简况', { getcompanyprofile: { profile: { name: '', region: '', sector: 0, icon: '' }, executives: [] } });
assert.equal(body.hidden, true, '全空 profile（sector:0）应隐藏');
ok('简况 tab 稀疏真实保留 / 全空隐藏');

// ---- 新闻 / 讨论 / 概览 ----
await runTab('新闻', { getnews: { items: [] } });
assert.equal(body.hidden, true);
await runTab('讨论', { gettopics: { items: [{ title: '', description: '', authorName: '匿名', commentsCount: 0 }] } });
assert.equal(body.hidden, true, '无标题无正文讨论不应留空行');
await runTab('新闻', { getnews: { items: [{ title: '真实新闻', publishedAt: '1797214762', commentsCount: 0, likesCount: 0 }] } });
assert.equal(body.hidden, false);
assert.ok(body.innerHTML.includes('真实新闻'));
ok('新闻/讨论空隐藏、空条目过滤、有数据显示');

await runTab('概览', {
  getvaluationdata: { history: [], metrics: [] },
  getanalyst: { rating: {}, target: {} },
  getcompanyprofile: { acts: [{ date: '', action: '', desc: '' }], profile: {} },
  getnews: { items: [] },
}, {});
assert.equal(body.hidden, true, '概览全空应整卡隐藏');
await runTab('概览', {
  getvaluationdata: { history: [], metrics: [] },
  getanalyst: { rating: {}, target: {} },
  getcompanyprofile: { acts: [], profile: {} },
  getnews: { items: [{ title: '指数新闻', publishedAt: '1797214762' }] },
}, { turnover: '32717639615' });
assert.equal(body.hidden, false);
assert.ok(body.innerHTML.includes('成交额') && body.innerHTML.includes('指数新闻'));
ok('概览 tab 全空隐藏 / 指数有成交额+新闻显示');

// ---- 一周回顾 ----
const candle = (d, close, extra = {}) => ({ timestamp: 1796360400 + d * 86400, close, ...extra });
await runTab('一周回顾', { getcandlesticks: { candles: [candle(0, '100')] } });
assert.equal(body.hidden, true);
await runTab('一周回顾', { getcandlesticks: { candles: [0, 1, 2, 3, 4, 5].map(d => candle(d, String(100 + d), { high: 101 + d, low: 99 + d })) } });
assert.equal(body.hidden, false);
assert.ok(body.innerHTML.includes('一周最高') && !body.innerHTML.includes('一周成交量') && !body.innerHTML.includes('量 0'),
  '无成交量不应显示假零');
await runTab('一周回顾', { getcandlesticks: { candles: [0, 1, 2, 3, 4, 5].map(d => candle(d, String(100 + d), { high: 101 + d, low: 99 + d, volume: 1000 })) } });
assert.ok(body.innerHTML.includes('一周成交量'));
ok('一周回顾空隐藏 / 无量不假零 / 有量显示');

// ---- 源码/CSS 不变量 ----
assert.ok(src.includes('<section class="card" id="stockTabBody" hidden>'), '初始 tab 卡应 hidden');
assert.ok(css.includes('#stockTabBody[hidden]{display:none}'), 'CSS 应兜底 hidden');
assert.ok(!/\.chart-legend\{position:absolute/.test(css), '图例不应再 absolute 遮挡轴标签');
assert.ok((src.match(/H - 18 - vh/g) || []).length >= 2, '分时/K线量柱底边应为 H-18 不压时间轴');
ok('初始 hidden / CSS 兜底 / 图例不遮挡 / 量柱不压轴');

console.log(`\n${n} passed`);
