// 回归测试：个股页分时图纵轴缩放（2026-12-11 NVDA.US 浏览器复核，版本 e7ca1157）。
// 根因（public/app.js renderIntradayChart，修复前）：
//   (1) 纵轴取全部 points 的极值——美股 1 分钟 K 线 count=1000 横跨 3 个交易日，
//       前几日的更高价（12-09 最高 133.85）把当日线压扁；
//   (2) 纵轴以昨收为中心对称张开（half = max(hi-mid, mid-lo) * 1.08），单边大跌日
//       （当日 -5.45%，昨收 132.82 位于当日线顶端）会把一半绘图高度留给价格从未到过的另一侧。
//       只改“取映射点”仍得旧范围，必须同时去掉对称——本测试 A 组会同时算旧公式，证明旧公式 fail。
// 修复：纵轴只按已映射到当日时间轴的点的极值 + 昨收（日内基线保留在范围内），上下各留 8% 边距；
//   成交量副图 maxVol 与量柱同取映射点；均线/高低标签/最新价虚线/刻度共用同一 Y()，自动对齐。
// 2026-12-14 横轴改压缩轴（只拼交易时段：港 330/A 240/美 960 分钟，美股去隔夜空段），
// 纵轴口径不变；I 组断言随新轴更新。
// 真实数据锚点：2026-12-11 09:33-09:40 CST 线上接口实测——
//   NVDA.US：1000 根跨 12-08（129.33~131.64）/12-09（129.02~133.85）/12-10（125.14~132.21，映射 390 根），昨收 132.82；
//   700.HK：开盘 4 点 342.20~345.40，昨收 349.40（跳空低开）；600519.SH：开盘 4 点 1521.19~1527.67，昨收 1525.52。
// 用法：node test/intraday-yaxis.mjs
// 注意：纵轴计算块从 public/app.js 原文提取后执行（非复制粘贴），避免测试与实现脱节。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function extractFn(name) {
  const m = src.match(new RegExp('function ' + name + '\\('));
  assert.ok(m, 'public/app.js 中找不到函数 ' + name);
  let i = src.indexOf('{', m.index), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) break; }
  }
  return src.slice(m.index, i + 1);
}
const FN_NAMES = ['marketOf', 'marketParts', 'marketMinutes', 'relMinutes', 'intradayRefDate', 'marketSegments', 'segX', 'totalSegMins'];
const code = FN_NAMES.map(extractFn).join('\n');
const sandbox = { Date, Intl, Math };
vm.createContext(sandbox);
vm.runInContext(code + '\nthis.F = { marketOf, marketParts, marketMinutes, relMinutes, intradayRefDate, marketSegments, segX, totalSegMins };', sandbox);
const F = sandbox.F;

// ---- 被测实现：从 renderIntradayChart 原文提取纵轴计算块并执行 ----
const intraFn = src.slice(src.indexOf('function renderIntradayChart'), src.indexOf('function bindCrosshair'));
const rangeStart = intraFn.indexOf('const mappedPrices');
const rangeEndMark = 'lo -= pad; hi += pad;';
const rangeEnd = intraFn.indexOf(rangeEndMark);
assert.ok(rangeStart >= 0 && rangeEnd > rangeStart, 'public/app.js 中找不到纵轴计算块（mappedPrices…lo -= pad）');
const rangeBlock = intraFn.slice(rangeStart, rangeEnd + rangeEndMark.length);

const PLOT_L = 44, PLOT_W = 664, PRICE_H = 300 - 56 - 8; // 与 app.js 一致：W=760，VOL_H=56
function runRange(sym, points, prevClose, xOverride) {
  const refDate = points.length ? F.intradayRefDate(points, sym) : new Date();
  const segs = F.marketSegments(sym);
  const X = xOverride || ((d) => {
    const v = F.segX(F.relMinutes(d, sym, refDate), segs, PLOT_W);
    return v == null ? null : PLOT_L + v;
  });
  const wrap = { innerHTML: 'x' };
  const fn = new Function('X', 'points', 'prevClose', 'wrap', rangeBlock + '\nreturn { lo, hi, mid, pad };');
  const out = fn(X, points, prevClose, wrap);
  return { out, wrap, refDate, X };
}
const Y = (lo, hi) => (v) => 8 + (1 - (v - lo) / (hi - lo)) * (PRICE_H - 16);
const fillPct = (lo, hi, dayLo, dayHi) => (dayHi - dayLo) / (hi - lo) * 100;
// 旧公式（修复前原样）：全部 points 极值 + 以昨收为中心对称 *1.08
function oldRange(points, prevClose) {
  const allP = points.map(p => p.price); if (prevClose != null) allP.push(prevClose);
  let lo = Math.min(...allP), hi = Math.max(...allP);
  const mid = prevClose != null ? prevClose : (lo + hi) / 2;
  const half = Math.max(hi - mid, mid - lo, 0.0001) * 1.08;
  return { lo: mid - half, hi: mid + half };
}

// 按市场本地时间构造 1 分钟点（2026-12：美东 EST=UTC-5，上海 CST=UTC+8）。
function pt(localDate, hhmm, price, volume = 1000, utcOffsetHours = -5) {
  const [y, mo, d] = localDate.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  return { t: new Date(Date.UTC(y, mo - 1, d, h - utcOffsetHours, mi)), price, volume };
}

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const approx = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;

// ---- 0. 源码级不变量：旧对称公式已删，新逻辑与成交量取数均为映射点 ----
{
  assert.ok(!intraFn.includes('Math.max(hi - mid, mid - lo'), '旧对称公式 half = max(hi-mid, mid-lo) 已删除');
  assert.ok(!intraFn.includes('* 1.08'), '旧 1.08 对称张开系数已删除');
  assert.ok(intraFn.includes('const mappedPrices = points.filter(p => X(p.t) != null)'), '纵轴取映射点极值');
  assert.ok(intraFn.includes('let pad = (hi - lo) * 0.08;'), '边距为极值跨度的 8%');
  assert.ok(intraFn.includes('priceLine.map(p => p.vol || 0)'), 'maxVol 取映射点（priceLine）的量');
  assert.ok(intraFn.includes('priceLine.map(p => {'), '成交量柱改画 priceLine，不再逐点重算 X');
  assert.ok(!/points\.map\(p => \{\s*\n\s*const x = X\(p\.t\)/.test(intraFn), '成交量柱不再遍历全部 points');
  ok('旧对称公式已删；纵轴/maxVol/量柱均取映射点');
}

// ---- A. NVDA 真实数据复现：3 日 1000 根，昨收 132.82，当日 125.135~132.205 ----
{
  const pts = [
    pt('2026-12-08', '09:30', 129.915), pt('2026-12-08', '12:00', 131.64), pt('2026-12-08', '15:59', 129.33),
    pt('2026-12-09', '09:30', 129.02), pt('2026-12-09', '12:00', 133.85), pt('2026-12-09', '15:59', 132.82),
    pt('2026-12-10', '09:30', 131.94), pt('2026-12-10', '12:00', 132.205), pt('2026-12-10', '15:00', 125.135), pt('2026-12-10', '15:59', 125.51),
  ];
  const prevClose = 132.82, dayLo = 125.135, dayHi = 132.205;
  const old = oldRange(pts, prevClose);
  assert.ok(approx(old.lo, 124.52) && approx(old.hi, 141.12), `旧范围应为 [124.52, 141.12]，实得 [${old.lo.toFixed(2)}, ${old.hi.toFixed(2)}]`);
  assert.ok(fillPct(old.lo, old.hi, dayLo, dayHi) < 50, '旧公式线体占比 <50%（复现 bug）');
  assert.ok(Y(old.lo, old.hi)(dayHi) > 120, '旧公式线顶 y>120：上半部只有网格线（复现浏览器所见）');
  ok(`A0 旧公式复现 bug：纵轴 [${old.lo.toFixed(2)}, ${old.hi.toFixed(2)}]，线体占比 ${fillPct(old.lo, old.hi, dayLo, dayHi).toFixed(1)}%，线顶 y=${Y(old.lo, old.hi)(dayHi).toFixed(1)}`);

  const { out, refDate } = runRange('NVDA.US', pts, prevClose);
  assert.equal(F.marketParts(refDate, 'NVDA.US').ymd, '2026-12-10', '基准日仍为最新一根的交易日');
  assert.ok(approx(out.lo, 124.52) && approx(out.hi, 133.43), `新范围应为 [124.52, 133.43]，实得 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]`);
  assert.ok(out.lo <= prevClose && prevClose <= out.hi, '昨收保留在范围内');
  assert.ok(fillPct(out.lo, out.hi, dayLo, dayHi) > 75, `新公式线体占比应 >75%，实得 ${fillPct(out.lo, out.hi, dayLo, dayHi).toFixed(1)}%`);
  const y = Y(out.lo, out.hi);
  assert.ok(y(dayHi) < 60 && y(dayLo) > 200, `线顶 y=${y(dayHi).toFixed(1)}（<60）、线底 y=${y(dayLo).toFixed(1)}（>200）：线体占满高度主要部分`);
  assert.ok(y(dayLo) <= PRICE_H - 8 && y(dayHi) >= 8, '高低点落在绘图区内');
  ok(`A1 修复后 NVDA 纵轴 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]，线体占比 ${fillPct(out.lo, out.hi, dayLo, dayHi).toFixed(1)}%，线顶 y=${y(dayHi).toFixed(1)}`);
}

// ---- B. 极端单边上涨日：昨收 100，当日 100→110 ----
{
  const pts = [pt('2026-12-10', '09:30', 100), pt('2026-12-10', '12:00', 105), pt('2026-12-10', '15:59', 110)];
  const old = oldRange(pts, 100);
  assert.ok(fillPct(old.lo, old.hi, 100, 110) < 50, '旧对称公式在 +10% 日线体占比仍 <50%');
  const { out } = runRange('NVDA.US', pts, 100);
  assert.ok(approx(out.lo, 99.2) && approx(out.hi, 110.8), `新范围应为 [99.20, 110.80]，实得 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]`);
  assert.ok(fillPct(out.lo, out.hi, 100, 110) > 80, '新公式 +10% 日线体占比 >80%');
  ok(`B 极端上涨日 +10%：纵轴 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]，占比 ${fillPct(out.lo, out.hi, 100, 110).toFixed(1)}%`);
}

// ---- C. 极端单边下跌日：昨收 100，当日 100→90 ----
{
  const pts = [pt('2026-12-10', '09:30', 100), pt('2026-12-10', '12:00', 95), pt('2026-12-10', '15:59', 90)];
  const { out } = runRange('NVDA.US', pts, 100);
  assert.ok(approx(out.lo, 89.2) && approx(out.hi, 100.8), `新范围应为 [89.20, 100.80]，实得 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]`);
  assert.ok(fillPct(out.lo, out.hi, 90, 100) > 80, '新公式 -10% 日线体占比 >80%');
  ok(`C 极端下跌日 -10%：纵轴 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]，占比 ${fillPct(out.lo, out.hi, 90, 100).toFixed(1)}%`);
}

// ---- D. 跳空低开日（700.HK 真实快照）：4 点 342.20~345.40，昨收 349.40 ----
{
  const pts = [
    pt('2026-12-11', '09:30', 345.4, 1000, 8), pt('2026-12-11', '09:31', 345.4, 1000, 8),
    pt('2026-12-11', '09:32', 343.8, 1000, 8), pt('2026-12-11', '09:33', 342.2, 1000, 8),
  ];
  const old = oldRange(pts, 349.4);
  assert.ok(fillPct(old.lo, old.hi, 342.2, 345.4) < 25, '旧公式跳空日线体占比 <25%');
  const { out } = runRange('700.HK', pts, 349.4);
  assert.ok(approx(out.lo, 341.62) && approx(out.hi, 349.98), `新范围应为 [341.62, 349.98]，实得 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]`);
  assert.ok(out.lo <= 349.4 && 349.4 <= out.hi, '昨收保留在范围内（跳空缺口诚实占位，占比提升有限）');
  assert.ok(fillPct(out.lo, out.hi, 342.2, 345.4) > fillPct(old.lo, old.hi, 342.2, 345.4), '新公式占比高于旧公式');
  ok(`D 700.HK 跳空低开：纵轴 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]，占比 ${fillPct(out.lo, out.hi, 342.2, 345.4).toFixed(1)}%（旧 ${fillPct(old.lo, old.hi, 342.2, 345.4).toFixed(1)}%）`);
}

// ---- E. 昨收在日内区间内（600519.SH 真实快照）：1521.19~1527.67，昨收 1525.52 ----
{
  const pts = [
    pt('2026-12-11', '09:30', 1526.25, 1000, 8), pt('2026-12-11', '09:31', 1521.19, 1000, 8),
    pt('2026-12-11', '09:32', 1523.61, 1000, 8), pt('2026-12-11', '09:33', 1527.67, 1000, 8),
  ];
  const { out } = runRange('600519.SH', pts, 1525.52);
  assert.ok(approx(out.lo, 1520.67) && approx(out.hi, 1528.19), `新范围应为 [1520.67, 1528.19]，实得 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]`);
  assert.ok(fillPct(out.lo, out.hi, 1521.19, 1527.67) > 80, '新公式占比 >80%');
  ok(`E 600519.SH：纵轴 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]，占比 ${fillPct(out.lo, out.hi, 1521.19, 1527.67).toFixed(1)}%`);
}

// ---- F. 跳空高开日：昨收 100 在当日区间之下，当日 105~108 ----
{
  const pts = [pt('2026-12-10', '09:30', 105), pt('2026-12-10', '12:00', 108), pt('2026-12-10', '15:59', 106)];
  const { out } = runRange('NVDA.US', pts, 100);
  assert.ok(approx(out.lo, 99.36) && approx(out.hi, 108.64), `新范围应为 [99.36, 108.64]，实得 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]`);
  assert.ok(out.lo <= 100 && 100 <= out.hi, '昨收保留在范围内');
  ok('F 跳空高开日：昨收仍在范围内');
}

// ---- G. 横盘/仅一点：全天价格 = 昨收，不出现 hi-lo=0 ----
{
  const pts = [pt('2026-12-10', '09:30', 50), pt('2026-12-10', '12:00', 50), pt('2026-12-10', '15:59', 50)];
  const { out } = runRange('NVDA.US', pts, 50);
  assert.ok(Number.isFinite(out.lo) && Number.isFinite(out.hi) && out.lo < 50 && 50 < out.hi, '横盘日纵轴有限且包含昨收');
  assert.ok(approx(out.lo, 49.9) && approx(out.hi, 50.1), `横盘日应给 ±0.2% 画幅 [49.90, 50.10]，实得 [${out.lo.toFixed(2)}, ${out.hi.toFixed(2)}]`);
  const single = runRange('NVDA.US', [pt('2026-12-10', '09:30', 200)], 200);
  assert.ok(Number.isFinite(single.out.lo) && Number.isFinite(single.out.hi) && single.out.lo < 200 && 200 < single.out.hi, '仅一点时纵轴仍有限');
  ok('G 横盘/仅一点：纵轴有限，±0.2% 画幅');
}

// ---- H. 空数据：无一点映射到当日轴段时留空、不抛错（原有隐藏规则） ----
{
  const pts = [pt('2026-12-10', '09:30', 100), pt('2026-12-10', '15:59', 101)];
  const r = runRange('NVDA.US', pts, 100, () => null); // X 全返回 null，模拟无一点落入轴段
  assert.equal(r.out, undefined, '无映射点时纵轴块提前返回');
  assert.equal(r.wrap.innerHTML, '', '无映射点时图表区留空');
  const empty = runRange('NVDA.US', [], null, () => null);
  assert.equal(empty.out, undefined, '空 points 时提前返回');
  assert.equal(empty.wrap.innerHTML, '', '空 points 时图表区留空');
  ok('H 空数据/无映射点：留空不抛错');
}

// ---- I. 压缩轴：只拼交易时段，总长=交易分钟，美股无隔夜空段 ----
{
  assert.equal(F.marketSegments('700.HK').length, 2, '港股 2 段');
  assert.equal(F.marketSegments('600519.SH').length, 2, 'A 股 2 段');
  assert.equal(F.marketSegments('NVDA.US').length, 3, '美股 3 段（盘前/常规/盘后，无隔夜段）');
  assert.equal(F.marketSegments('NVDA.US')[0].s, 240, '美股轴自盘前 04:00 起');
  assert.equal(F.totalSegMins(F.marketSegments('700.HK')), 330, '港股轴总长 330 交易分钟');
  assert.equal(F.totalSegMins(F.marketSegments('600519.SH')), 240, 'A股轴总长 240 交易分钟');
  assert.equal(F.totalSegMins(F.marketSegments('NVDA.US')), 960, '美股轴总长 960 分钟');
  ok('I 压缩轴（HK 330 / A股 240 / 美股 960，无隔夜空段）');
}

console.log(`\nintraday-yaxis: ${n} 个断言组全部通过`);
