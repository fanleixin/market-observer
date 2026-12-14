// 回归测试：2026-12-14 14:27 真机复核六项异常 + 14:33 分时轴逐段口径。
// ①量柱尖峰封顶明示+均价线时段重置断开 ②悬停市场本地时间 ③自选迷你线
// 缓存命中回调 ④骨架计数不跳变 ⑤同行/行业表不截断（上游实测各 3 行）
// ⑥内部滚动 overscroll contain ⑦逐段数据驱动轴（有点或未结束才预留）。
// 实测依据（2026-12-14 线上只读）：NVDA 12-11 15:59 美东量 29,431,165
// （全天 14.3%，turnover/volume=收盘价，收盘集合竞价真实巨量）；
// avgPrice 为时段累计 VWAP（常规段累计值与 15:59 avg 精确吻合，16:00
// 重置为该分钟 turnover/volume）；快照 78 只新鲜、getsparklines 78/80
// 有点（2 只 HAS 无数据）；getvaluationcomparison NVDA/AAPL/腾讯/工行
// peers 均 3 行（含本股）、industry 3/3/0/0，前端无 slice 截断。
// 用法：node test/real-device-fixes-1214.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const actSrc = readFileSync(new URL('../src/actions.js', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

function extract(name) {
  const m = src.match(new RegExp('function ' + name + '\\('));
  assert.ok(m, '找不到函数 ' + name);
  let i = src.indexOf('{', m.index), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) break; }
  }
  return src.slice(m.index, i + 1);
}
const FN = ['marketOf', 'tsToDate', 'requestSymbol', 'marketParts', 'marketMinutes', 'relMinutes',
  'marketHHMM', 'marketDateStr', 'intradayVolCap', 'avgSessionKey', 'intradayRefDate',
  'marketSegments', 'segX', 'totalSegMins', 'intradayRuns', 'renderIntradayChart'];
const sandbox = { console, Intl, Math, Date };
sandbox.esc = (v) => String(v == null ? '' : v);
sandbox.num = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
sandbox.fmtNum = (v) => String(v == null ? '' : v);
sandbox.fmtInt = (v) => String(v == null ? '' : Math.round(v).toLocaleString('zh-CN'));
sandbox.stockState = { quote: { prevClose: '100' } };
sandbox.__lines = []; sandbox.__labelFn = null; sandbox.__pts = null;
sandbox.api = async () => ({ lines: sandbox.__lines });
sandbox.bindCrosshair = (wrap, sel, pts, labelFn) => { sandbox.__pts = pts; sandbox.__labelFn = labelFn; };
vm.createContext(sandbox);
vm.runInContext(FN.map(extract).join('\n') +
  '\nthis.F = { marketHHMM, marketDateStr, intradayVolCap, avgSessionKey, marketSegments, totalSegMins, intradayRefDate, renderIntradayChart };', sandbox);
const F = sandbox.F;
// 市场本地时刻构造（12 月美东 EST=UTC-5，上海 UTC+8）
const et = (d, h, mi) => new Date(Date.UTC(2026, 11, d, h + 5, mi));
const cst = (d, h, mi) => new Date(Date.UTC(2026, 11, d, h - 8, mi));
const ptsAt = (dates) => dates.map(t => ({ t }));

// ---- ⑦ 逐段数据驱动轴 ----
{
  const total = (sym, dates, now) => {
    const points = ptsAt(dates);
    const segs = F.marketSegments(sym, points, F.intradayRefDate(points, sym), now);
    return { total: F.totalSegMins(segs), labels: segs.map(s => s.label).join(',') };
  };
  // 只回常规段的美股（上一交易日）：轴=390，无盘前盘后空宽/标签
  let r = total('LOW.US', [et(11, 9, 30), et(11, 15, 59)], cst(14, 14, 30));
  assert.equal(r.total, 390); assert.equal(r.labels, '09:30');
  // 盘中未来段预留：美股盘前已有数据、08:00 美东，常规+盘后预留
  r = total('NVDA.US', [et(14, 4, 0), et(14, 7, 59)], et(14, 8, 0));
  assert.equal(r.total, 960, '盘前进行中预留常规+盘后');
  // 美股常规盘中、盘前零点已过去：盘前去掉，盘后未来预留
  r = total('NVDA.US', [et(14, 9, 30), et(14, 10, 0)], et(14, 10, 0));
  assert.equal(r.total, 630); assert.equal(r.labels, '09:30,16:00');
  // 港股上午：下午未来预留 330；显示上一交易日上午：下午过去零点去掉
  r = total('700.HK', [cst(14, 9, 30), cst(14, 10, 49)], cst(14, 10, 49));
  assert.equal(r.total, 330, '港上午预留下午段');
  r = total('700.HK', [cst(11, 9, 30), cst(11, 11, 59)], cst(14, 8, 0));
  assert.equal(r.total, 150, '上一交易日只纳入有点段');
  // A股上一交易日上午同理
  r = total('601398.SH', [cst(11, 9, 30), cst(11, 11, 29)], cst(14, 8, 0));
  assert.equal(r.total, 120);
  // 美股指数常规盘中：盘后非候选段不预留，维持 390
  r = total('.SPX.US', [et(14, 9, 30), et(14, 10, 0)], et(14, 10, 0));
  assert.equal(r.total, 390, '指数盘后无数据不预留');
  // 上一交易日全天三段有点：全纳入 960
  r = total('NVDA.US', [et(11, 4, 0), et(11, 9, 30), et(11, 16, 0), et(11, 19, 59)], cst(14, 14, 30));
  assert.equal(r.total, 960);
  ok('逐段轴：只回常规=390、盘中未来段预留、上一交易日只纳入有点段、指数不预留盘后');
}

// ---- ① 量柱封顶尺度 ----
{
  const vols = [...Array(900).fill(300000), ...Array(59).fill(600000), 29431165];
  const v = F.intradayVolCap(vols);
  assert.equal(v.capped, true); assert.equal(v.max, 29431165);
  assert.ok(v.cap >= 900000 && v.cap <= 2000000, `封顶 ${v.cap} 在 p99×1.5~p95×3 量级`);
  assert.ok(300000 / v.cap > 0.1, '常规量柱高度占比恢复可读（封顶前仅 1%）');
  // 工行式无极端峰值不封顶
  const calm = F.intradayVolCap([...Array(200).fill(20000), ...Array(12).fill(60000), 146864]);
  assert.equal(calm.capped, false); assert.equal(calm.cap, 146864);
  assert.equal(F.intradayVolCap([]).capped, false);
  // 均价分段键：美股 09:30/16:00 重置，港/A 全天一段
  assert.notEqual(F.avgSessionKey('NVDA.US', 569), F.avgSessionKey('NVDA.US', 570));
  assert.notEqual(F.avgSessionKey('NVDA.US', 959), F.avgSessionKey('NVDA.US', 960));
  assert.equal(F.avgSessionKey('700.HK', 719), F.avgSessionKey('700.HK', 780));
  ok('量柱封顶：巨量封顶可读、无极端峰值不封顶、均价分段键正确');
}

// ---- ①+② 分时图渲染：封顶明示、均价断段、悬停美东时间 ----
{
  // 960 点真实形态：盘前/常规/盘后每分钟一点，15:59 集合竞价巨量，
  // avgPrice 时段内累计、16:00 重置到收盘价附近。
  sandbox.__lines = [];
  for (let mins = 240; mins < 1200; mins++) {
    const h = Math.floor(mins / 60), mi = mins % 60;
    const price = 99 + (mins - 240) / 300;
    let volume = mins < 570 ? 20000 : mins < 960 ? 400000 : 20000;
    if (mins === 959) volume = 29431165;
    if (mins === 960) volume = 6700939;
    const avg = mins < 570 ? 99.2 : mins < 960 ? 100.6 : 102.0;
    sandbox.__lines.push({
      timestamp: et(11, h, mi).getTime() / 1000,
      price: String(price), volume, avgPrice: String(avg),
    });
  }
  const wrap = { innerHTML: '' };
  await F.renderIntradayChart(wrap, 'NVDA.US');
  const html = wrap.innerHTML;
  assert.ok(html.includes('量柱封顶'), '图上明示封顶');
  assert.ok(html.includes('峰值 29,431,165'), '明示真实峰值，不静默截断');
  assert.ok(html.includes('class="vol-capped"'), '封顶柱有描边标记');
  const orange = [...html.matchAll(/<path d="([^"]+)" fill="none" stroke="#ea580c"/g)];
  assert.equal(orange.length, 3, '均价线按盘前/常规/盘后三段断开，不跨重置点陡跳');
  // 悬停提示与横轴一致（美东），不是浏览器/北京时间
  const post = sandbox.__pts.find(p => p.vol === 6700939);
  assert.ok(sandbox.__labelFn(post).startsWith('16:00 '), '悬停显示美东 16:00');
  assert.ok(sandbox.__labelFn(post).includes('量柱封顶显示'), '悬停注明封顶且量为真实值');
  assert.ok(html.includes('19:59 最新'), '图例时间为市场本地时间');
  ok('分时渲染：封顶明示+标记、均价三段断开、悬停/图例美东时间');
}

// ---- ② 市场本地时间格式化 ----
assert.equal(F.marketHHMM(et(11, 16, 0), 'NVDA.US'), '16:00');
assert.equal(F.marketHHMM(cst(14, 9, 30), '700.HK'), '09:30');
assert.equal(F.marketHHMM(cst(14, 13, 0), '601398.SH'), '13:00');
assert.equal(F.marketDateStr(et(11, 16, 0), 'NVDA.US'), '2026-12-11');
ok('时区：美股美东、港/A 北京，与横轴一致');

// ---- ③ 迷你线缓存命中回调（预热后进自选页不空白） ----
{
  const slice = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const code = slice('function requestSymbol(sym) {', 'let quotesCache') +
    slice('let sparksCache = new Map();', '/* 地图 SWR 缓存');
  const api = async (action, body) => ({ sparklines: body.symbols.map(s => ({ symbol: s, points: [1, 2, 3] })) });
  const { fetchSparklines } = new Function('api', code + '; return { fetchSparklines };')(api);
  const syms = ['NVDA.US', '700.HK', '601398.SH'];
  await fetchSparklines(syms, false); // 模拟首页预热填缓存
  let got = null;
  await fetchSparklines(syms, false, g => { got = g; }); // 进自选页全缓存
  assert.ok(got && Object.keys(got).length === 3, '全缓存回调补齐迷你线');
  ok('迷你线：缓存命中回调 onChunk，预热后进自选页有线');
}

// ---- ④ 骨架计数不显示未确认值 ----
{
  const body = { innerHTML: '', querySelector: () => null };
  const note = { textContent: '' };
  const symbols = Array.from({ length: 80 }, (_, i) => 'S' + i + '.US');
  const sb = {
    console, $: (sel) => sel === '#wlBody' ? body : sel === '#wlNote' ? note : null, $$: () => [],
    esc: (v) => String(v == null ? '' : v),
    num: (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; },
    fmtNum: (v) => String(v == null ? '' : v), marketClass: () => '', marketLabel: () => '美股',
    spark30SVG: () => '<svg></svg>', chgClass: () => '', quotesNoData: new Set(),
    renderWatchEvents: async () => {},
    watchState: { groups: [], symbols, quotes: {}, sparks: {}, sparkErrors: new Set(),
      sort: { key: null, dir: 1 }, filter: '全部标的', selected: symbols[0], countReady: false },
  };
  vm.createContext(sb);
  vm.runInContext([extract('marketOf'), extract('watchFilteredSymbols'), extract('renderWatchTable'),
    'this.renderWatchTable = renderWatchTable;'].join('\n'), sb);
  sb.renderWatchTable();
  assert.ok(!/共 \d+ 只/.test(note.textContent), '骨架阶段页脚不显示未确认计数');
  sb.watchState.countReady = true;
  sb.watchState.symbols = symbols.slice(0, 78);
  sb.renderWatchTable();
  assert.ok(note.textContent.startsWith('共 78 只'), '报价确认后显示计数');
  ok('骨架计数：未确认不显示，确认后一次到位无跳变');
}

// ---- ⑤ 同行/行业表不截断（上游 3 行属实） ----
assert.ok(!/peers\.slice\(|industry\.slice\(/.test(src), '前端同行/行业表无 slice 截断');
assert.ok(src.includes('peers.map(p =>') && src.includes('industry.map(i =>'), '两表全量 map 渲染');
assert.ok(actSrc.includes('const peers = (d.list ?? d.peers ?? []).map'), '后端 peers 全量透传');
assert.ok(actSrc.includes('const industry = toCamel(ind?.list ?? []);'), '后端 industry 全量透传');
ok('同行/行业：上下游均不截断，上游只给 3 行属实不改');

// ---- ⑥ overscroll contain 覆盖全部内部滚动容器 ----
{
  const m = css.match(/([^{}]+)\{overscroll-behavior:contain\}/);
  assert.ok(m, 'CSS 有 overscroll-behavior:contain 规则');
  for (const cls of ['.watch-scroll', '.list-scroll', '.tab-scroll', '.hot-list', '.timeline',
    '.cal-scroll', '.event-list', '.map-cards-row', '.search-results', '#wlFilters', '.scroll-box'])
    assert.ok(m[1].includes(cls), cls + ' 不传递滚动链');
  assert.ok((src.match(/overscroll-behavior:contain/g) || []).length >= 2, '内联 overflow-x 容器同样 contain');
  ok('滚动链：全部内部滚动容器 overscroll-behavior:contain');
}

// ---- ⑧ 并排卡等高下端对齐（2026-12-14 截图追加） ----
{
  assert.ok(css.includes('.dual{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:stretch}'));
  assert.ok(css.includes('.dual .card{height:clamp(480px,calc(100vh - var(--header-h,104px) - 160px),640px)}'));
  assert.ok(css.includes('.dual .hot-list{flex:1 1 auto;min-height:0;max-height:none}'));
  assert.ok(!css.includes('#hotCard{align-self:start}'), '热度卡不再 align-self:start 收缩');
  assert.ok(!src.includes('id="moverList" style='), '异动列表无内联 max-height 阻碍 flex 填充');
  assert.ok(css.includes('align-items:stretch;height:clamp(480px,calc(100vh - var(--header-h,104px) - 96px),820px)'));
  assert.ok(css.includes('.watch-layout>.card{display:flex;flex-direction:column;min-height:0}'));
  assert.ok(css.includes('#wlBody{flex:1 1 auto;min-height:0;display:flex;flex-direction:column}'));
  assert.ok(css.includes('.watch-scroll{overflow-y:auto;flex:1 1 auto;min-height:0;'));
  assert.ok(css.includes('.event-list{flex:1 1 auto;min-height:0;overflow-y:auto;'));
  assert.ok(css.includes('#themeGrid{align-items:stretch}'), '主题篮子同行等高');
  assert.ok(css.includes('.gauge-box{display:flex;flex-direction:column;') &&
    css.includes('.gauge-updated{margin-top:auto;'), '温度子卡等高、更新时间钉底');
  assert.ok(css.includes('.data-card-shrink{align-self:start}'), '个股估值卡保持收缩（取舍：防大块内空白）');
  const media1024 = css.slice(css.indexOf('@media (max-width:1024px)'), css.indexOf('@media (max-width:768px)'));
  assert.ok(media1024.includes('.watch-layout{grid-template-columns:1fr;height:auto}'), '窄屏自选行自然高度');
  assert.ok(media1024.includes('.dual .card{height:auto}'), '窄屏热度/异动自然高度');
  assert.ok(media1024.includes('.event-list{flex:none;height:520px}'), '窄屏事件列表恢复固定高');
  assert.ok(media1024.includes('.dual .hot-list{flex:none;max-height:480px}'), '窄屏热度列表恢复限高');
  ok('卡片对齐：两对等高 flex 填充页脚钉底、顺查对齐/收缩取舍、窄屏堆叠自然高');
}

console.log(`\nreal-device-fixes-1214: ${n} 个断言组全部通过`);
