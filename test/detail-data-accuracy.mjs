// 回归测试：详情页数据正确性（2026-12-14 线上实测锚点，真实量级数值）。
// 1) 股息率：报价 dividendYield 是每股股息金额（00700.HK 5.316、NVDA
//    0.76、600519.SH 52.023≈dps），真股息率=金额/现价（1.51%/0.60%/
//    3.36%，与同行表 divYld 交叉一致）；同行 divYld/roe 已是百分数值
//    直显（0.596→0.60%、117.3644→117.36%），不再 ×100。
// 2) 行业表 PB 列渲染真 pb（NVDA 11.53），不渲染 bps（11.08）。
// 3) 估值卡：metrics 当前值=list 末点（PE TTM 13.58 + 近1年合理区间
//    27.77~43.84（≈p20/p80 非极值）+ 近1年中位数 32.78 + desc 上游
//    原文，两卡同 98.85% 非串数据）；区间外标记钳制+注明；PB 同构；
//    无当前值隐藏。行业内公司表 EPS 逐行映射（9.309127 与 9.31 同显
//    9.31 为上游巧合）；亏损兜底回填 >0 守卫；历史走势频率标注。
//    数据卡市盈率（静）/市净率/TTM 由现价÷eps/bps/epsTtm 派生。
// 4) 概览公司行动纯空白字段 trim 后过滤；tab 竞态旧响应丢弃。
// 5) 负/零倍数口径全站统一（蔚来 2026-12-14 线上实测：pe 当前
//    -34.10、区间 -12.05~-4.32、同行 pe -3.02/pb 9.70/ps 0.36/
//    roe -32.18%、eps -0.08）：概览小卡、估值指标卡、同行表、
//    行业表、数据卡非正倍数一律隐藏/留空，整行整卡无有效值隐藏；
//    负 ROE/负股息率/负 EPS 照常显示；现价 0/缺失/非正数据卡
//    倍数与股息率隐藏，不算出 0 倍数。
// 6) 同行/行业表 pe=市盈率（静）（NVDA 25.598=127.53/eps4.982033，
//    TTM 13.584=127.53/epsTtm9.388257）表头标注；评级六档全显
//    （蔚来 12/4/6/1/0/0=23、NVDA 40/11/12/0/2/3=68）合计=总数、
//    total 不符以分项和为准；单张区间卡满宽、估值数据卡高收缩。
// 7) 日期/长数字格式化（2026-12-14 线上实测三股）：EPS 预测
//    start/endDate 秒级时间戳（NVDA 末行 1796947200/0、NIO
//    1796169600/0、700.HK 1795478400/0）为预测有效区间，末行
//    end=0 未结束；公司行动 date=20261223（YYYYMMDD）；一致预期
//    营收千亿级金额用亿缩写；简况员工人数千分位。原始长数字不直显。
// 用法：node test/detail-data-accuracy.mjs（抽 app.js 原文执行）
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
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
const helpers = ['formatError', 'fmtNum', 'fmtInt', 'fmtMoney', 'chgClass', 'tsToDate', 'hhmm', 'dateStr', 'stripTags', 'renderDataCards']
  .map(extractFn).join('\n');
const tabStart = src.indexOf('/* ---- 9 个 Tab ---- */');
const tabEnd = src.indexOf('/* ================= 设置页 ================= */');
assert.ok(tabStart > 0 && tabEnd > tabStart);
const tabCode = src.slice(tabStart, tabEnd);

let apiData = {}, apiDelay = {};
const body = { innerHTML: 'x', hidden: false };
const grid = { innerHTML: '' };
const sandbox = {
  console, Date, Intl, Math, JSON, Object, Array, String, Number, Promise, setTimeout,
  $: (sel, root) => (root ? null : sel === '#dataGrid' ? grid : body),
  $$: () => [],
  esc: (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  num: (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; },
  WEEK_CN: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
  requestSymbol: (s) => s,
  openUrl: () => {},
  sparkSVG: () => '<svg></svg>',
  stockState: { symbol: 'NVDA.US', tab: '估值', quote: {}, valuation: {} },
  api: async (action) => {
    if (apiDelay[action]) await new Promise(r => setTimeout(r, apiDelay[action]));
    if (!(action in apiData)) throw new Error('no stub ' + action);
    return apiData[action];
  },
};
vm.createContext(sandbox);
vm.runInContext(helpers + '\n' + tabCode, sandbox);

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
async function runTab(tab, data, quote = {}) {
  apiData = data; apiDelay = {};
  sandbox.stockState = { symbol: 'NVDA.US', tab, quote, valuation: {} };
  body.innerHTML = 'stale'; body.hidden = false;
  await sandbox.renderStockTab();
  return body;
}

// ---- 1) 股息率口径（真实量级）----
assert.equal(sandbox.dividendYieldText({ dividendYield: '5.315994346208097', lastDone: '351.200' }), '1.51%');
assert.equal(sandbox.dividendYieldText({ dividendYield: '0.76', lastDone: '127.530' }), '0.60%');
assert.equal(sandbox.dividendYieldText({ dividendYield: '52.0231733623843649', lastDone: '1548.00' }), '3.36%');
assert.equal(sandbox.dividendYieldText({ dividendYield: '', lastDone: '351.2' }), null);
assert.equal(sandbox.dividendYieldText({ dividendYield: '5.316', lastDone: '' }), null);
ok('股息率=每股股息/现价（00700 1.51%、NVDA 0.60%、茅台 3.36%），缺现价隐藏');

// ---- 2+3) 估值卡 / 同行 / 行业 PB ----
const valNVDA = {
  getvaluationdata: {
    // NVDA 历史月频（60 点，末点 2026-12-01 值 16.69 ≠ 当前 TTM 13.58）
    history: [{ timestamp: '1793505600', value: '25.57' }, { timestamp: '1796101200', value: '16.69' }],
    metrics: [
      { key: 'pe', low: '27.77', median: '32.78', high: '43.84',
        desc: '当前市盈率 <strong>13.58</strong>，<strong>低于</strong>合理区间，比近 <strong>1</strong> 年 <strong>98.85%</strong> 的时间便宜，行业排名 <strong>10/89</strong>，行业中位数 <strong>8.35</strong>。',
        list: [{ timestamp: '1765688400', value: '42.87' }, { timestamp: '1797138000', value: '13.58' }] },
      { key: 'pb', low: '23.39', median: '26.69', high: '34.94',
        desc: '当前市净率 <strong>11.53</strong>，<strong>低于</strong>合理区间，比近 <strong>1</strong> 年 <strong>98.85%</strong> 的时间便宜，行业排名 <strong>75/89</strong>，行业中位数 <strong>2.57</strong>。',
        list: [{ timestamp: '1765688400', value: '35.77' }, { timestamp: '1797138000', value: '11.53' }] },
    ],
  },
  getvaluationcomparison: {
    peers: [{ name: '英伟达', pe: '25.5979827929406081', pb: '11.5255525638814097', ps: '8.4947624154247557', divYld: '0.59593821061711', roe: '117.3644', isSelf: true }],
    industry: [
      { name: '英伟达', pe: '25.5979827929406081', pb: '11.5255525638814097', bps: '11.081993', eps: '9.309127' },
      { name: '台积电', pe: '31.3816868657736133', pb: '7.8257226971114577', bps: '42.292579537974515414247', eps: '15.3469411345081772545' },
      { name: '博通', pe: '36.831684261690054', pb: '14.8868266538830808', bps: '23.537978', eps: '9.31' },
    ],
  },
};
await runTab('估值', valNVDA);
const h = body.innerHTML;
assert.ok(h.includes('市盈率 TTM') && h.includes('13.58') && h.includes('近1年合理区间 27.77 ~ 43.84') && h.includes('近1年中位数 32.78'), 'PE 卡当前值+合理区间+近1年中位数');
assert.ok(h.includes('当前市盈率 13.58') && !h.includes('<strong>'), 'desc 去标签显示');
assert.ok(h.includes('市净率') && h.includes('11.53') && h.includes('近1年合理区间 23.39 ~ 34.94') && h.includes('近1年中位数 26.69'), 'PB 卡渲染');
assert.ok(!h.includes('近1年区间') && !h.includes('5 年区间'), '区间文案不误标极值范围/5 年');
// 两卡当前值均低于合理区间下限：标记钳制左端（left:0.0%）+ 空心 out 类 + 注明
assert.equal((h.match(/当前低于区间/g) || []).length, 2, '两卡均注明当前低于区间');
assert.equal((h.match(/class="out" style="left:0\.0%"/g) || []).length, 2, '区间外标记钳制条端');
// desc 上游原文：两卡同 98.85% 但排名/行业中位数各异，非串数据
assert.ok(h.includes('行业排名 10/89') && h.includes('行业中位数 8.35') && h.includes('行业排名 75/89') && h.includes('行业中位数 2.57'), 'pe/pb desc 各自原文不串');
assert.equal((h.match(/98\.85%/g) || []).length, 2, '98.85% 两卡保留上游原文');
assert.ok(h.includes('市盈率历史走势（月频）'), '历史走势标注月频');
assert.ok(h.includes('0.60%') && h.includes('117.36%') && !h.includes('59.59%') && !h.includes('11736'), '同行 divYld/roe 直显');
assert.ok(h.includes('>25.60<') && h.includes('>11.53<') && h.includes('>8.49<'), '正常股同行 PE/PB/PS 显示不变');
const indSection = h.slice(h.indexOf('行业内公司估值'));
assert.ok(indSection.includes('<th style="text-align:left">公司</th>') && !indSection.includes('>行业</th>'), '行业表标题/首列与公司行对齐');
assert.ok(indSection.includes('<th>PB</th>') && indSection.includes('11.53') && !indSection.includes('11.08'), '行业表 PB 列渲染 pb 非 bps');
// EPS 逐行映射：英伟达 9.309127→9.31、台积电 15.35、博通 9.31（上游巧合）
const indRows = indSection.split('<tr>').slice(2); // 跳过表头行
assert.ok(indRows[0].includes('英伟达') && indRows[0].includes('>9.31<'), '英伟达 EPS 9.309127 显示 9.31');
assert.ok(indRows[1].includes('台积电') && indRows[1].includes('>15.35<'), '台积电 EPS 逐行映射无串行');
assert.ok(indRows[2].includes('博通') && indRows[2].includes('>9.31<'), '博通 EPS 原值 9.31');
assert.equal(sandbox.stockState.valuation.peTtm, 13.58);
assert.ok(Math.abs(sandbox.stockState.valuation.pe - 25.598) < 0.001 && Math.abs(sandbox.stockState.valuation.pb - 11.5256) < 0.001);
ok('估值 PE/PB 卡、同行百分比、行业 PB 对齐、valuation 回填');

// 无当前值（指数形态）整卡隐藏，不占位
await runTab('估值', {
  getvaluationdata: { history: [], metrics: [{ key: 'pe', low: '', median: '', high: '', desc: '', list: [] }, { key: 'pb', low: '', median: '', high: '', desc: '', list: [] }] },
  getvaluationcomparison: { peers: [], industry: [] },
});
assert.equal(body.hidden, true);
assert.equal(body.innerHTML.trim(), '');
ok('估值指标无当前值整段隐藏');

// ---- 3) 数据卡派生行 ----
sandbox.stockState = { symbol: 'NVDA.US', tab: '概览', valuation: {},
  quote: { lastDone: '127.530', prevClose: '125.570', change: '1.96', changeRate: '1.56',
    eps: '4.9820331950207469', epsTtm: '9.3882572614107884', bps: '11.0649792531120332',
    dividendYield: '0.76', totalShares: '24100000000', turnover: '100000000' } };
sandbox.renderDataCards();
assert.ok(grid.innerHTML.includes('市盈率 TTM') && grid.innerHTML.includes('13.58'), '数据卡 PE TTM=现价/epsTtm');
assert.ok(grid.innerHTML.includes('市盈率（静）') && grid.innerHTML.includes('25.60'), '数据卡市盈率（静）=现价/eps');
assert.ok(grid.innerHTML.includes('市净率') && grid.innerHTML.includes('11.53'), '数据卡市净率=现价/bps');
assert.ok(grid.innerHTML.includes('股息率') && grid.innerHTML.includes('0.60%') && !grid.innerHTML.includes('76.00%'), '数据卡股息率');
assert.ok(grid.innerHTML.includes('+1.56%'), 'changeRate 已是百分比直显不误改');
// 亏损（eps 非正）隐藏倍数行
sandbox.stockState.quote = { lastDone: '10', eps: '-1', epsTtm: '-2', bps: '5', dividendYield: '' };
sandbox.renderDataCards();
assert.ok(!grid.innerHTML.includes('市盈率') && grid.innerHTML.includes('市净率') && !grid.innerHTML.includes('股息率'));
ok('数据卡派生 PE/PB/股息率，亏损隐藏市盈率行');

// 亏损股先访估值 tab 回填后回数据卡：负倍数兜底不得重现倍数行；
// 分母已知非正时与之矛盾的正兜底同样不用；分母缺失时正兜底照常、
// 负兜底隐藏（>0 守卫）。
sandbox.stockState = { symbol: 'X.US', tab: '概览',
  quote: { lastDone: '10', eps: '-1', epsTtm: '-2', bps: '-5', dividendYield: '' },
  valuation: { pe: -10, peTtm: -5, pb: -2 } };
sandbox.renderDataCards();
assert.ok(!grid.innerHTML.includes('市盈率') && !grid.innerHTML.includes('市净率'), '负倍数兜底不重现');
sandbox.stockState.valuation = { pe: 20, peTtm: 18, pb: 3 };
sandbox.renderDataCards();
assert.ok(!grid.innerHTML.includes('市盈率') && !grid.innerHTML.includes('市净率'), '分母已知非正时正兜底亦不用');
sandbox.stockState.quote = { lastDone: '10', dividendYield: '' };
sandbox.stockState.valuation = { pe: 20, peTtm: -5, pb: 3 };
sandbox.renderDataCards();
assert.ok(grid.innerHTML.includes('市盈率（静）') && grid.innerHTML.includes('20.00') && !grid.innerHTML.includes('市盈率 TTM') && grid.innerHTML.includes('市净率'), '分母缺失正兜底显示/负兜底隐藏');
// 估值 tab 回填本身不存非正倍数
await runTab('估值', {
  getvaluationdata: { history: [], metrics: [{ key: 'pe', low: '-30', median: '-20', high: '-10', desc: '', list: [{ value: '-5' }] }] },
  getvaluationcomparison: { peers: [{ name: '亏损股', pe: '-10', pb: '-2', isSelf: true }], industry: [] },
});
assert.deepEqual({ ...sandbox.stockState.valuation }, { peTtm: null, pe: null, pb: null }, '回填非正倍数置 null');
ok('亏损兜底 >0 守卫（数据卡+回填双层）');

// 区间上方 + 周频历史（AAPL 实测形态：当前在区间内、history 周频）
await runTab('估值', {
  getvaluationdata: {
    history: [{ timestamp: '1796101200', value: '37.00' }, { timestamp: '1796706000', value: '38.42' }],
    metrics: [{ key: 'pe', low: '33.36', median: '35.75', high: '38.15', desc: '', list: [{ value: '40.00' }] }],
  },
  getvaluationcomparison: { peers: [], industry: [] },
});
assert.ok(body.innerHTML.includes('当前高于区间') && body.innerHTML.includes('class="out" style="left:100.0%"'), '高于区间钳制右端+注明');
assert.ok(body.innerHTML.includes('市盈率历史走势（周频）'), '周频序列如实标注周频不写死月频');
ok('区间上方呈现 + 历史频率按间隔标注');

// ---- 4) 概览 trim + 市盈率 TTM 取 metrics 当前值 ----
await runTab('概览', {
  getvaluationdata: valNVDA.getvaluationdata,
  getanalyst: { rating: {}, target: {} },
  getcompanyprofile: { acts: [{ date: ' ', action: '  ', type: '', desc: '\t' }], profile: {} },
  getnews: { items: [] },
}, { lastDone: '127.530', epsTtm: '9.3882572614107884', dividendYield: '0.76', turnover: '100000000', totalShares: '24100000000' });
assert.ok(!body.innerHTML.includes('公司行动'), '纯空白公司行动 trim 后不撑行');
assert.ok(body.innerHTML.includes('市盈率 TTM') && body.innerHTML.includes('13.58') && !body.innerHTML.includes('16.69'), '概览 PE TTM 取当前值非月频末点');
assert.ok(body.innerHTML.includes('0.60%'), '概览股息率');
ok('概览 trim 过滤 + PE TTM 当前值 + 股息率');

// ---- 4) tab 竞态守卫：慢旧 tab 不覆盖新 tab ----
apiData = {
  getnews: { items: [{ title: '旧新闻', publishedAt: '1797214762' }] },
  gettopics: { items: [{ title: '新讨论', createdAt: '1797214762' }] },
};
apiDelay = { getnews: 60, gettopics: 0 };
sandbox.stockState = { symbol: 'NVDA.US', tab: '新闻', quote: {}, valuation: {} };
body.innerHTML = ''; body.hidden = false;
const slow = sandbox.renderStockTab();
sandbox.stockState.tab = '讨论';
await sandbox.renderStockTab();
assert.ok(body.innerHTML.includes('新讨论'), '新 tab 先渲染');
await slow;
assert.ok(body.innerHTML.includes('新讨论') && !body.innerHTML.includes('旧新闻'), '慢旧响应丢弃不覆盖');
assert.equal(body.hidden, false);
ok('renderStockTab 轮次守卫');

// ---- 5) 负/零倍数口径统一：概览小卡 ----
const overviewStub = (metrics) => ({
  getvaluationdata: { history: [], metrics },
  getanalyst: { rating: {}, target: {} },
  getcompanyprofile: { acts: [], profile: {} },
  getnews: { items: [] },
});
await runTab('概览', overviewStub([
  { key: 'pe', low: '-12.05', median: '-8.89', high: '-4.32', desc: '', list: [{ value: '-34.10' }] },
]), { lastDone: '6.850', epsTtm: '-0.2009', dividendYield: '', turnover: '850000000', totalShares: '2500000000' });
assert.ok(!body.innerHTML.includes('市盈率 TTM') && !body.innerHTML.includes('-34.10'), '概览亏损股负 PE 小卡隐藏');
assert.ok(body.innerHTML.includes('总市值') && body.innerHTML.includes('成交额'), '概览其余小卡不受影响');
// 当前值已知为零时不回退派生正倍数（6.85/0.45=15.22 不得出现）
await runTab('概览', overviewStub([
  { key: 'pe', low: '', median: '', high: '', desc: '', list: [{ value: '0' }] },
]), { lastDone: '6.850', epsTtm: '0.45', dividendYield: '', turnover: '850000000', totalShares: '2500000000' });
assert.ok(!body.innerHTML.includes('市盈率 TTM') && !body.innerHTML.includes('15.22'), '概览零倍数隐藏且不回退派生');
// metrics 缺失时派生守卫：现价 0 / epsTtm 负均隐藏，不出 0 倍数
await runTab('概览', overviewStub([]),
  { lastDone: '0', epsTtm: '9.3882572614107884', dividendYield: '0.76', turnover: '100000000', totalShares: '24100000000' });
assert.ok(!body.innerHTML.includes('市盈率 TTM') && !body.innerHTML.includes('股息率'), '概览现价 0 派生 PE 与股息率隐藏');
await runTab('概览', overviewStub([]),
  { lastDone: '6.850', epsTtm: '-0.2009', dividendYield: '', turnover: '850000000', totalShares: '2500000000' });
assert.ok(!body.innerHTML.includes('市盈率 TTM'), '概览 epsTtm 负派生 PE 隐藏');
ok('概览负/零倍数小卡隐藏（metrics 当前值与派生双路）');

// ---- 5) 负/零倍数口径统一：估值卡 + 同行表 + 行业表 ----
await runTab('估值', {
  getvaluationdata: {
    history: [],
    metrics: [
      { key: 'pe', low: '-12.05', median: '-8.89', high: '-4.32',
        desc: '当前市盈率 <strong>-34.10</strong>，<strong>低于</strong>合理区间，行业中位数 <strong>-0.13</strong>。',
        list: [{ value: '-34.10' }] },
      { key: 'pb', low: '3.49', median: '5.96', high: '9.67', desc: '', list: [{ value: '9.70' }] },
      { key: 'ps', low: '-2.10', median: '-1.25', high: '-0.40', desc: '', list: [{ value: '-1.25' }] },
      { key: 'dvdYld', low: '-1.20', median: '-0.60', high: '-0.10', desc: '', list: [{ value: '-0.85' }] },
    ],
  },
  getvaluationcomparison: {
    peers: [
      { name: '蔚来', pe: '-3.0188564516080057', pb: '9.6980938040221389', ps: '0.3574547239861537', divYld: '0', roe: '-32.1832', isSelf: true },
      { name: '亏损同行', pe: '-15.30', pb: '-2.41', ps: '-0.87', divYld: '-1.23', roe: '-8.42' },
      { name: '纯负倍数公司', pe: '-22.60', pb: '0', ps: '-3.14' },
    ],
    industry: [
      { name: '蔚来', pe: '-3.0188564516080057', pb: '9.6980938040221389', bps: '0.271669574293595727744', eps: '-0.0787545339252764813763' },
      { name: '负净资产公司', pe: '18.42', pb: '-4.56', eps: '1.27' },
      { name: '纯负倍数行业公司', pe: '-9.87', pb: '-1.02', eps: '' },
    ],
  },
});
{
  const vh = body.innerHTML;
  assert.ok(!vh.includes('市盈率 TTM') && !vh.includes('-34.10') && !vh.includes('-12.05'), '估值 PE 卡当前非正整卡隐藏（desc 随卡消失）');
  assert.ok(!vh.includes('市销率') && !vh.includes('-1.25'), '估值 PS 卡当前非正整卡隐藏');
  assert.ok(vh.includes('市净率') && vh.includes('9.70') && vh.includes('近1年合理区间 3.49 ~ 9.67'), '估值 PB 卡正值显示不变');
  assert.ok(vh.includes('股息率') && vh.includes('-0.85%'), '估值股息率卡负值照常显示');
  const peerSection = vh.slice(vh.indexOf('同行估值对比'), vh.indexOf('行业内公司估值'));
  const peerRow = (name) => peerSection.split('<tr').find(r => r.includes(name)) || '';
  const nioRow = peerRow('蔚来'), lossRow = peerRow('亏损同行');
  assert.ok(nioRow && !nioRow.includes('-3.02') && nioRow.includes('>9.70<') && nioRow.includes('>0.36<'), '同行蔚来 PE 留空、PB/PS 显示');
  assert.ok(nioRow.includes('>0.00%<') && nioRow.includes('>-32.18%<'), '同行股息率 0 与负 ROE 照常显示');
  assert.equal((lossRow.match(/<td class="num"><\/td>/g) || []).length, 3, '同行亏损股 PE/PB/PS 三格留空');
  assert.ok(lossRow.includes('>-1.23%<') && lossRow.includes('>-8.42%<'), '同行负股息率/负 ROE 照常显示');
  assert.ok(!peerSection.includes('纯负倍数公司'), '同行整行无有效值整行隐藏');
  const indSec = vh.slice(vh.indexOf('行业内公司估值'));
  const indRow = (name) => indSec.split('<tr').find(r => r.includes(name)) || '';
  const indNio = indRow('蔚来'), indNeg = indRow('负净资产公司');
  assert.ok(indNio && !indNio.includes('-3.02') && indNio.includes('>9.70<') && indNio.includes('>-0.08<'), '行业表蔚来 PE 留空、PB 显示、负 EPS 照常');
  assert.ok(indNeg.includes('>18.42<') && !indNeg.includes('-4.56') && indNeg.includes('>1.27<'), '行业表负 PB 留空、PE/EPS 显示');
  assert.ok(!indSec.includes('纯负倍数行业公司'), '行业表整行无有效值整行隐藏');
  assert.ok(!vh.includes('--') && !vh.includes('暂无'), '无值单元格留空不写占位');
  assert.equal(sandbox.stockState.valuation.peTtm, null);
  assert.equal(sandbox.stockState.valuation.pe, null);
  assert.ok(Math.abs(sandbox.stockState.valuation.pb - 9.6981) < 0.001, '回填仅正 PB');
}
ok('估值卡/同行表/行业表负倍数隐藏，负 ROE/股息率/EPS 照常');

// 全部非正倍数且无其他有效值：估值 tab 整段隐藏
await runTab('估值', {
  getvaluationdata: { history: [], metrics: [
    { key: 'pe', low: '-12.05', median: '-8.89', high: '-4.32', desc: '', list: [{ value: '-34.10' }] },
    { key: 'pb', low: '-6.10', median: '-4.56', high: '-2.30', desc: '', list: [{ value: '-4.56' }] },
  ] },
  getvaluationcomparison: {
    peers: [{ name: '纯负倍数公司', pe: '-22.60', pb: '-2.41', ps: '-3.14', isSelf: true }],
    industry: [{ name: '纯负倍数行业公司', pe: '-9.87', pb: '-1.02', eps: '' }],
  },
});
assert.equal(body.hidden, true);
assert.equal(body.innerHTML.trim(), '');
// 当前值为正但区间下界为负：只留当前值，负区间界不显示
await runTab('估值', {
  getvaluationdata: { history: [], metrics: [
    { key: 'pe', low: '-4.20', median: '12.60', high: '28.40', desc: '', list: [{ value: '15.30' }] },
  ] },
  getvaluationcomparison: { peers: [], industry: [] },
});
assert.ok(body.innerHTML.includes('市盈率 TTM') && body.innerHTML.includes('15.30'), '当前正倍数卡保留');
assert.ok(!body.innerHTML.includes('近1年合理区间') && !body.innerHTML.includes('-4.20'), '负区间界不显示');
ok('估值全非正整段隐藏；正当前值负区间界只留当前值');

// ---- 5) 现价 0/缺失/非正：数据卡倍数与股息率隐藏 ----
for (const badPrice of ['0', '', '-127.530']) {
  sandbox.stockState = { symbol: 'NVDA.US', tab: '概览',
    quote: { lastDone: badPrice, eps: '4.9820331950207469', epsTtm: '9.3882572614107884',
      bps: '11.0649792531120332', dividendYield: '0.76' },
    valuation: { pe: 25.60, peTtm: 13.58, pb: 11.53 } };
  sandbox.renderDataCards();
  assert.ok(!grid.innerHTML.includes('市盈率') && !grid.innerHTML.includes('市净率') && !grid.innerHTML.includes('股息率'),
    '现价 ' + JSON.stringify(badPrice) + ' 数据卡倍数/股息率隐藏（兜底不回填）');
  // 「最新价 0.00」是价格本身照常显示；估值卡段不得出现 0.00 倍数
  const valCard = grid.innerHTML.slice(grid.innerHTML.indexOf('估值与盈利'));
  assert.ok(!grid.innerHTML.includes('估值与盈利') || !valCard.includes('>0.00<'),
    '现价 ' + JSON.stringify(badPrice) + ' 不算出 0 倍数');
}
assert.equal(sandbox.dividendYieldText({ dividendYield: '0.76', lastDone: '0' }), null);
assert.equal(sandbox.dividendYieldText({ dividendYield: '-0.76', lastDone: '127.530' }), '-0.60%');
sandbox.stockState = { symbol: 'NVDA.US', tab: '概览', valuation: {},
  quote: { lastDone: '127.530', eps: '4.9820331950207469', epsTtm: '9.3882572614107884',
    bps: '11.0649792531120332', dividendYield: '-0.76' } };
sandbox.renderDataCards();
assert.ok(grid.innerHTML.includes('股息率') && grid.innerHTML.includes('-0.60%'), '数据卡负股息率照常显示');
assert.ok(grid.innerHTML.includes('13.58') && grid.innerHTML.includes('25.60') && grid.innerHTML.includes('11.53'), '数据卡正常倍数显示不变');
ok('现价 0/缺失/非正隐藏倍数与股息率，负股息率照常');

// ---- 6) 同行/行业表 PE 口径标注 + 评级档位合计 + 单卡满宽/卡高收缩 ----
// PE 口径实测（2026-12-14 线上 NVDA）：两表 pe 同为 25.5979827929406081
// =现价127.53/报价eps4.9820331950207469（市盈率（静））；
// 现价/epsTtm9.3882572614107884=13.584 为 TTM。两表头须标（静）。
await runTab('估值', {
  getvaluationdata: { history: [], metrics: [
    { key: 'pe', low: '27.77', median: '32.78', high: '43.84', desc: '', list: [{ value: '13.58' }] },
    { key: 'pb', low: '14.10', median: '26.69', high: '40.20', desc: '', list: [{ value: '11.53' }] },
  ] },
  getvaluationcomparison: {
    peers: [{ name: '英伟达', pe: '25.5979827929406081', pb: '11.5255525638814097', ps: '8.4947624154247557', divYld: '0.59593821061711', roe: '117.3644', isSelf: true }],
    industry: [{ name: '英伟达', pe: '25.5979827929406081', pb: '11.5255525638814097', eps: '9.309127' }],
  },
});
assert.equal((body.innerHTML.match(/<th>市盈率（静）<\/th>/g) || []).length, 2, '同行/行业两表表头均标市盈率（静）');
assert.ok(!body.innerHTML.includes('<th>PE</th>'), '无未标注口径的 PE 表头残留');
assert.ok(body.innerHTML.includes('>25.60<'), '两表 PE 值 25.60 显示不变');
assert.ok(!body.innerHTML.includes('range-cards-single') && body.innerHTML.includes('repeat(auto-fit,minmax(200px,1fr))'),
  '两张区间卡保持 auto-fit 并排（不单卡满宽）');
// 单卡：蔚来量级 PE 负倍数隐藏、仅 PB 一卡 -> 满宽
await runTab('估值', {
  getvaluationdata: { history: [], metrics: [
    { key: 'pe', low: '-12.05', median: '-8.89', high: '-4.32', desc: '', list: [{ value: '-34.10' }] },
    { key: 'pb', low: '3.49', median: '5.96', high: '9.67', desc: '', list: [{ value: '9.70' }] },
  ] },
  getvaluationcomparison: { peers: [], industry: [] },
});
assert.equal((body.innerHTML.match(/class="range-card"/g) || []).length, 1, '蔚来量级只剩 PB 一张区间卡');
assert.ok(body.innerHTML.includes('range-cards range-cards-single') && body.innerHTML.includes('grid-template-columns:1fr'),
  '单张区间卡占满整行宽');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
assert.ok(/\.range-cards-single\{grid-template-columns:1fr\}/.test(css), 'CSS 单卡满宽规则');
assert.ok(/\.data-card-shrink\{align-self:start\}/.test(css), 'CSS 估值卡高度随内容收缩规则');
sandbox.stockState = { symbol: 'NIO.US', tab: '概览',
  quote: { lastDone: '2.630', eps: '-0.8711908108777813', epsTtm: '-0.0771352214888818', bps: '0.271187313006732', dividendYield: '' },
  valuation: {} };
sandbox.renderDataCards();
assert.ok(grid.innerHTML.includes('card data-card data-card-shrink') && grid.innerHTML.includes('估值与盈利'),
  '估值与盈利卡带收缩类（不被网格等高撑出留白）');
// 评级档位：蔚来/NVDA 线上原始 rating，概览与预测均全档位、合计=总数
const tierSum = (html) => [...html.matchAll(/(?:买入|增持|持有|减持|卖出|无意见) (\d+)/g)]
  .reduce((a, m) => a + Number(m[1]), 0);
const NIO_RATING = { buy: 12, over: 4, hold: 6, under: 1, sell: 0, noOpinion: 0, total: 23 };
const NVDA_RATING = { buy: 40, over: 11, hold: 12, under: 0, sell: 2, noOpinion: 3, total: 68 };
for (const [rating, total] of [[NIO_RATING, 23], [NVDA_RATING, 68]]) {
  await runTab('概览', {
    getvaluationdata: { history: [], metrics: [] },
    getanalyst: { rating, target: {} },
    getcompanyprofile: { acts: [], profile: {} }, getnews: { items: [] },
  }, { lastDone: '2.630' });
  assert.equal(tierSum(body.innerHTML), total, '概览评级各档合计=' + total);
  assert.ok(body.innerHTML.includes('（共 ' + total + ' 家）'), '概览总数=' + total);
  await runTab('预测', { getanalyst: { rating, target: {}, forecastEps: [], consensus: [] } });
  const barSum = [...body.innerHTML.matchAll(/rb-num">(\d+)</g)].reduce((a, m) => a + Number(m[1]), 0);
  assert.equal(barSum, total, '预测评级条各档合计=' + total);
  assert.ok(body.innerHTML.includes('共 ' + total + ' 家机构评级'), '预测总数=' + total);
}
assert.ok(body.innerHTML.includes('无意见'), 'NVDA 无意见 3 档位显示（预测）');
// 上游 total 与分项和不符：以分项和为准，不留对不上的数字
await runTab('概览', {
  getvaluationdata: { history: [], metrics: [] },
  getanalyst: { rating: { ...NIO_RATING, total: 99 }, target: {} },
  getcompanyprofile: { acts: [], profile: {} }, getnews: { items: [] },
}, { lastDone: '2.630' });
assert.ok(body.innerHTML.includes('（共 23 家）') && !body.innerHTML.includes('99'), 'total 不符时以分项和 23 为准');
ok('PE 表头口径（静）两表一致；评级全档位合计=总数；单卡满宽；估值卡收缩');

// ---- 7) EPS 预测时间戳标签 + 详情页长数字格式化 ----
assert.equal(sandbox.fmtDetailDate('1796947200'), '2026-12-11', '秒级时间戳按 UTC 取日');
assert.equal(sandbox.fmtDetailDate('1796947200000'), '2026-12-11', '毫秒时间戳同样格式化');
assert.equal(sandbox.fmtDetailDate('0'), '', 'endDate=0 哨兵不显示');
assert.equal(sandbox.fmtDetailDate(''), '');
assert.equal(sandbox.fmtDetailDate(null), '');
assert.equal(sandbox.fmtDetailDate('20261223'), '2026-12-23', '公司行动 YYYYMMDD 格式化');
assert.equal(sandbox.fmtDetailDate('2004-06-16'), '2004-06-16', 'ISO 日期原样');
assert.equal(sandbox.fmtDetailDate('1993'), '1993', '成立年份短数字保留');
assert.equal(sandbox.fmtDetailDate('Q3 2027'), 'Q3 2027', '财报期文本原样');
assert.equal(sandbox.fmtDetailDate('12 月 31 日'), '12 月 31 日', '财年结束文本原样');
assert.equal(sandbox.fmtDetailDate('99999999999999'), '', '超范围长数字不直显');
assert.equal(sandbox.forecastEpsLabel({ startDate: '1796947200', endDate: '0' }), '2026-12-11 起', 'NVDA 末行未结束区间');
assert.equal(sandbox.forecastEpsLabel({ startDate: '1796860800', endDate: '1796947200' }), '2026-12-10 – 2026-12-11', 'NVDA 闭合区间');
assert.equal(sandbox.forecastEpsLabel({ startDate: '1796169600', endDate: '0' }), '2026-12-02 起', 'NIO 末行');
assert.equal(sandbox.forecastEpsLabel({ startDate: '1795478400', endDate: '0' }), '2026-11-24 起', '腾讯末行');
assert.equal(sandbox.forecastEpsLabel({ startDate: '2026-01-01', endDate: '2026-12-31' }), '2026-01-01 – 2026-12-31', 'ISO 区间兼容');
assert.equal(sandbox.forecastEpsLabel({ startDate: '', endDate: '' }), '预测值', '无日期不留原始数字/空白标签');
// NVDA 量级预测 tab 全渲染：标签日期化、无原始时间戳/千亿直显
await runTab('预测', { getanalyst: {
  rating: NVDA_RATING, target: { highest: '350.000', lowest: '135.000' },
  forecastEps: [
    { median: '14.615', mean: '14.435', lowest: '11.36', highest: '15.989', startDate: '1796774400', endDate: '1796860800' },
    { median: '14.615', mean: '14.435', lowest: '11.36', highest: '15.989', startDate: '1796860800', endDate: '1796947200' },
    { median: '14.615', mean: '14.435', lowest: '11.36', highest: '15.989', startDate: '1796947200', endDate: '0' },
  ],
  consensus: [{ periodText: 'Q4 2027', details: [
    { key: 'revenue', name: '营业收入', estimate: '130265250480.0000', actual: '' },
    { key: 'net_income', name: '净利润', estimate: '68855276430.0000', actual: '' },
    { key: 'eps', name: '每股收益', estimate: '2.8367', actual: '' },
  ] }],
} });
{
  const fh = body.innerHTML;
  assert.ok(fh.includes('2026-12-11 起') && fh.includes('2026-12-10 – 2026-12-11') && fh.includes('2026-12-09 – 2026-12-10'), 'EPS 行标签为日期区间');
  assert.ok(!fh.includes('1796947200') && !fh.includes('1796860800') && !fh.includes('– 0'), '无原始时间戳与 0 尾巴');
  assert.ok(fh.includes('均值 14.44') && fh.includes('（11.36 – 15.99）'), 'EPS 均值/区间值显示不变');
  assert.ok(fh.includes('一致预期 · Q4 2027'), '一致预期期文本保留');
  assert.ok(fh.includes('预期 1302.65亿') && fh.includes('预期 688.55亿'), '一致预期金额亿缩写');
  assert.ok(fh.includes('预期 2.84'), '一致预期 EPS 小数值两位小数');
  assert.ok(!/\d{9,}/.test(fh.replace(/<[^>]*>/g, '')), '预测 tab 可见文本无 9 位以上原始长数字直显（style 宽度除外）');
}
// 概览公司行动 YYYYMMDD
await runTab('概览', {
  getvaluationdata: { history: [], metrics: [] },
  getanalyst: { rating: {}, target: {} },
  getcompanyprofile: { acts: [{ date: '20261223', action: 'DividendExDate', type: '分配方案', desc: '每股派息 0.25 USD' }], profile: {} },
  getnews: { items: [] },
}, { lastDone: '127.530' });
assert.ok(body.innerHTML.includes('2026-12-23') && !body.innerHTML.includes('20261223'), '公司行动日期格式化');
// 简况：腾讯量级员工人数/发行价/日期
await runTab('简况', { getcompanyprofile: {
  profile: { companyName: '腾讯控股有限公司', founded: '1999-11-23', listingDate: '2004-06-16',
    employees: '115849', issuePrice: '3.7', yearEnd: '12 月 31 日', region: 'HK' },
  executives: [],
} });
assert.ok(body.innerHTML.includes('115,849') && !body.innerHTML.includes('>115849<'), '员工人数千分位');
assert.ok(body.innerHTML.includes('2004-06-16') && body.innerHTML.includes('1999-11-23'), '上市/成立日期可读');
assert.ok(body.innerHTML.includes('>3.70<') && body.innerHTML.includes('12 月 31 日'), '发行价两位小数、财年结束文本保留');
// 财务/股东期文本与金额已格式化不回退
await runTab('财务', { getfinancials: { reports: [{ kind: 'IS', indicators: [{ title: '', accounts: [
  { name: '营业收入(USD)', percent: false, values: [{ period: 'Q3 2027', value: '115844000000.0000' }] },
] }] }] } });
assert.ok(body.innerHTML.includes('利润表 · Q3 2027') && body.innerHTML.includes('1158.44亿'), '财务期文本+金额亿缩写');
await runTab('股东', { getshareholders: { periods: [{ period: 'Q3 2026', holders: [
  { name: 'BlackRock, Inc.', percentHeld: '0.0806', sharesHeld: '1940885915.00' },
] }] } });
assert.ok(body.innerHTML.includes('Q3 2026') && body.innerHTML.includes('8.06%') && body.innerHTML.includes('1,940,885,915 股'), '股东期/百分比/股数千分位');
// 新闻/讨论计数千分位；上游缺失的阅读数不编造 0
await runTab('新闻', { getnews: { items: [
  { title: '新闻标题', publishedAt: '1797217831', commentsCount: 12345, likesCount: 678 },
] } });
assert.ok(body.innerHTML.includes('评论 12,345') && body.innerHTML.includes('点赞 678'), '新闻计数千分位');
assert.ok(!body.innerHTML.includes('1797217831'), '新闻时间戳不直显');
await runTab('讨论', { gettopics: { items: [
  { title: '讨论标题', authorName: '作者', createdAt: '1797220561', commentsCount: 21, likesCount: 3, viewsCount: null },
] } });
assert.ok(body.innerHTML.includes('评论 21') && body.innerHTML.includes('点赞 3'), '讨论计数显示');
assert.ok(!body.innerHTML.includes('阅读') && !body.innerHTML.includes('1797220561'), '缺失阅读数隐藏、时间戳不直显');
ok('EPS 时间戳日期标签 + 一致预期/公司行动/简况/计数长数字格式化，无原始长数字直显');

// ---- 源码不变量：无残留 ×100 百分比渲染 ----
assert.ok(!/dividendYield\) \* 100|divYld\) \* 100|roe\) \* 100/.test(src), '无股息率/ROE ×100 残留');
assert.ok(src.includes('percentHeld) * 100'), 'percentHeld 小数比率 ×100 保留（后端 pctToFraction）');
assert.ok(src.includes('posMult(i.pb)') && src.includes('posMult(p.pe)'), '行业/同行表倍数经非正守卫渲染 pb/pe');

console.log(`\n${n} passed`);
