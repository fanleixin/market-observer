// 指数卡右侧全天分时趋势图回归测试（2026-12-14）
// 用户原话：“迷你趋势图放到右侧，显示当天实时的趋势，预留全天时间轴，
// 收盘后或开盘前则显示当天或前一天趋势”
// 实测依据（2026-12-14 10:49 CST 线上只读探测）：
//  - 港股三指数分时当日 09:30–10:49 共 80 点；A股三指数 09:30–10:34
//    共 65 点（延迟约 15 分钟）；均含昨收（报价 prevClose）。
//  - 美股三指数隔夜/周末返回上周五 2026-12-11 09:30–15:59 美东全天
//    390 点，无盘前/盘后/隔夜点——收盘后/开盘前默认即最近已完成交易日。
//  - 1 分钟 K 线验证历史日形态：港 12-11 共 331 点 09:30–16:00、
//    午休 11:59->13:00 断档；A股 241 点 09:30–15:00、11:29->13:00 断档。
// 2026-12-14 追加（产品）：“当日分时只显示和预留出交易时间段，非
// 交易时间段不显示，全局都如此”——横轴改交易时段拼接的压缩轴：
// 港总长 330 交易分钟、A 240、美 390，午休不占宽、拼接处直连，
// 预留只算剩余交易分钟（如港 14:15 占 225/330≈68%）。
// 本测试抽取 public/app.js / src/actions.js 真实函数跑行为断言：
// ①右侧布局结构与骨架等高；②盘中部分轴/午休拼接连续/收盘后全轴/
// 开盘前取前一交易日；③线色与涨跌幅同口径；④无数据隐藏；
// ⑤后端降采样保首尾且 times 与 points 同步。
// 验证：node test/index-trend.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const actSrc = readFileSync(new URL('../src/actions.js', import.meta.url), 'utf8');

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

const ctx = vm.createContext({ console });
vm.runInContext(`
const num = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
${extractFn(appSrc, 'marketOf')}
${extractFn(appSrc, 'tsToDate')}
${extractFn(appSrc, 'marketParts')}
${extractFn(appSrc, 'marketMinutes')}
${extractFn(appSrc, 'relMinutes')}
${extractFn(appSrc, 'intradayRefDate')}
${extractFn(appSrc, 'marketSegments')}
${extractFn(appSrc, 'segX')}
${extractFn(appSrc, 'totalSegMins')}
${extractFn(appSrc, 'indexTrendSegments')}
${extractFn(appSrc, 'indexTrendSVG')}
${extractFn(actSrc, 'downsamplePairs')}
globalThis.__f = { indexTrendSVG, indexTrendSegments, downsamplePairs };
`, ctx);
const { indexTrendSVG, indexTrendSegments, downsamplePairs } = ctx.__f;

// 时间戳构造：CST=UTC+8；美东 12 月为 EST=UTC-5
const cst = (d, h, mi) => Date.UTC(2026, 11, d, h - 8, mi) / 1000;
const et = (d, h, mi) => Date.UTC(2026, 11, d, h + 5, mi) / 1000;
const series = (times, base = 100) => ({
  points: times.map((_, i) => base + Math.sin(i / 5) * 2),
  times, prevClose: String(base),
});
const linePaths = (svg) => [...svg.matchAll(/<path d="([^"]+)" fill="none" stroke="([^"]+)"/g)]
  .map(m => ({ d: m[1], color: m[2] }));
const xsOf = (d) => [...d.matchAll(/[ML]([\d.]+) /g)].map(m => parseFloat(m[1]));
const dotX = (svg) => parseFloat(svg.match(/<circle cx="([\d.]+)"/)[1]);

// ---------- ① 布局结构 / 骨架 ----------
assert.ok(css.includes('.idx-card{display:flex;align-items:stretch;gap:12px;min-height:124px;'), '指数卡左右 flex 布局、min-height 124px');
assert.ok(css.includes('.ic-main{flex:1 1 auto;min-width:0}'), '左侧文字区弹性占位');
assert.ok(css.includes('.ic-trend{flex:0 0 48%;min-width:0;display:flex}'), '右侧趋势图约占卡宽 48%');
assert.ok(css.includes('.ic-trend svg{display:block;width:100%;height:100%}'), '趋势图高度与文字块齐平');
assert.ok(/\.idx-skel\{min-height:124px/.test(css), '骨架与真卡同高 124px');
assert.ok(css.includes('.ic-trend{flex-basis:44%}'), '窄屏（≤480px）趋势图仍在右侧、略收窄保文字');
assert.ok(!appSrc.includes('ic-spark'), '底部全宽迷你线结构已移除');
const skel = extractFn(appSrc, 'paintIdxSkeleton');
assert.ok(skel.includes('ic-main') && skel.includes('ic-trend ic-trend-skel'), '骨架含左侧文字 + 右侧趋势骨架');
assert.ok(!skel.includes('<svg'), '骨架期趋势区为空骨架，不显示旧市场趋势线');
const load = extractFn(appSrc, 'loadMarketSection');
assert.ok(load.includes("fetchSparklines(syms, true, null, { ttl: 25000, maxPoints: 240 })"), '随市场区 30 秒刷新（ttl 25 秒）+ 240 点保形态');
assert.ok(load.includes("trend ? '<div class=\"ic-trend\">' + trend + '</div>' : ''"), '无分时数据隐藏趋势区');
assert.ok(load.includes('marketStillCurrent(gen, market)'), '轮次守卫覆盖趋势线，切换不串市场');
ok('布局：右侧 48% 趋势图、骨架同高且无旧线、窄屏仍在右侧');

// ---------- ② 分时映射（压缩轴：只拼交易时段） ----------
// 轴总长=交易分钟数：港 330 / A 240 / 美 390
{
  const total = (sym) => indexTrendSegments(sym).reduce((a, s) => a + (s.e - s.s), 0);
  assert.equal(total('.HSI.HK'), 330, '港股轴总长 330 交易分钟');
  assert.equal(total('000001.SH'), 240, 'A股轴总长 240 交易分钟');
  assert.equal(total('.SPX.US'), 390, '美股轴总长 390 交易分钟');
}
// 盘中部分轴：港股 09:30–10:49（79 交易分钟），全轴 330 交易分钟
{
  const times = Array.from({ length: 80 }, (_, i) => cst(14, 9, 30) + i * 60);
  const svg = indexTrendSVG(series(times), '.HSI.HK', 0.42, '99', new Date(cst(14, 10, 49) * 1000)); // 固定上午“现在”：下午段未来预留
  assert.ok(svg.includes('data-trend-day="2026-12-14"'), '基准日为当日');
  const expectX = 2 + 79 / 330 * 216;
  assert.ok(Math.abs(dotX(svg) - expectX) < 0.2, `盘中末点只占已走交易比例 x=${dotX(svg)} ≈ ${expectX.toFixed(1)}（预留只算剩余交易分钟）`);
  assert.equal(linePaths(svg).length, 1, '上午段单条线');
}
// 港股 14:15：已走 150+75=225 交易分钟，线占全轴 225/330≈68%
{
  const times = [];
  for (let m = 570; m <= 720; m += 15) times.push(cst(14, 0, 0) + m * 60);
  for (let m = 780; m <= 855; m += 15) times.push(cst(14, 0, 0) + m * 60);
  const svg = indexTrendSVG(series(times), '.HSI.HK', 0.5, '99', new Date(cst(14, 14, 15) * 1000));
  assert.equal(linePaths(svg).length, 1, '午休拼接处连续不断线');
  const ratio = (dotX(svg) - 2) / 216;
  assert.ok(Math.abs(ratio - 225 / 330) < 0.01, `14:15 末点占全轴 ${(ratio * 100).toFixed(1)}% ≈ 68%（不被午休稀释）`);
}
// 午休拼接连续：港股全天（09:30–11:59 + 13:00–16:00）
{
  const times = [];
  for (let m = 570; m <= 719; m += 10) times.push(cst(11, 0, 0) + m * 60);
  for (let m = 780; m <= 960; m += 10) times.push(cst(11, 0, 0) + m * 60);
  const svg = indexTrendSVG(series(times), '.HSI.HK', 0.5, '99');
  const paths = linePaths(svg);
  assert.equal(paths.length, 1, '午休拼接为单条连续线（不留空、不断线）');
  const xs = xsOf(paths[0].d);
  const maxStep = Math.max(...xs.slice(1).map((x, i) => x - xs[i]));
  assert.ok(maxStep <= 10 / 330 * 216 + 0.2, `拼接处步长 ${maxStep.toFixed(1)}px 不超过 10 交易分钟步长，午休不占宽`);
  assert.ok(svg.includes('<line x1="0"') && svg.includes('x2="220"'), '昨收基线贯穿全压缩轴');
  assert.equal((svg.match(/fill-opacity="0.12"/g) || []).length, 1, '面积填充随压缩轴单段连续');
  assert.ok(dotX(svg) > 215, '收盘后全天线占满全轴');
  assert.ok(svg.includes('data-trend-day="2026-12-11"'), '开盘前/周末显示前一交易日');
}
// A股午休 11:30–13:00 拼接：11:30 与 13:00 同 x，全轴 240 交易分钟
{
  const times = [];
  for (let m = 570; m <= 690; m += 10) times.push(cst(14, 0, 0) + m * 60);
  for (let m = 780; m <= 900; m += 10) times.push(cst(14, 0, 0) + m * 60);
  const svg = indexTrendSVG(series(times), '000001.SH', 0.3, '99');
  const paths = linePaths(svg);
  assert.equal(paths.length, 1, 'A股午休拼接连续不断线');
  const xs = xsOf(paths[0].d);
  const spliceX = 2 + 120 / 240 * 216; // 上午 120 交易分钟走完即轴中点
  assert.ok(xs.some(x => Math.abs(x - spliceX) < 0.2), '11:30/13:00 拼接点在轴中点（午休不占宽）');
  assert.ok(dotX(svg) > 215, 'A股收盘后占满全轴');
  // A股上午 10:30：60/240=25%
  const am = Array.from({ length: 61 }, (_, i) => cst(14, 9, 30) + i * 60);
  const amSvg = indexTrendSVG(series(am), '000001.SH', 0.3, '99', new Date(cst(14, 10, 30) * 1000)); // 上午固定“现在”
  assert.ok(Math.abs(dotX(amSvg) - (2 + 60 / 240 * 216)) < 0.2, 'A股 10:30 末点占 25%（按交易分钟预留）');
}
// 美股上一交易日全天（隔夜实测形态）：09:30–15:59 美东
{
  const times = Array.from({ length: 390 }, (_, i) => et(11, 9, 30) + i * 60);
  const svg = indexTrendSVG(series(times), '.SPX.US', 0.28, '99');
  assert.ok(svg.includes('data-trend-day="2026-12-11"'), '美股隔夜显示上一交易日');
  assert.ok(dotX(svg) > 215, '美股全天占满常规时段轴');
  assert.equal(JSON.stringify(indexTrendSegments('.SPX.US')), JSON.stringify([{ s: 570, e: 960 }]), '美股轴仅常规时段（实测无盘外点）');
}
ok('映射：压缩轴总长=交易分钟、盘中按交易分钟预留、午休拼接连续、收盘后/开盘前全轴（前一交易日）');

// 美股指数盘外点数据驱动纳入（2026-12-14 复测上游暂无盘前/盘后/隔夜点，
// 轴维持常规 390；若日后返回，自动预留并绘制不丢弃）
{
  // 盘前+常规+盘后点：轴扩为 960，盘前点在左段、盘后点近右缘
  const times = [];
  for (let m = 240; m <= 1170; m += 30) times.push(et(11, 0, 0) + m * 60);
  times.push(et(11, 19, 59));
  const svg = indexTrendSVG(series(times), '.SPX.US', 0.28, '99');
  const xs = xsOf(linePaths(svg).map(p => p.d).join(' '));
  assert.ok(Math.min(...xs) < 2 + 330 / 960 * 216, '指数盘前点落在盘前段');
  assert.ok(dotX(svg) > 215, '指数盘后末点近轴右缘');
  // 前置隔夜点（前晚 22:00 + 凌晨 02:00 + 常规）：归属基准日周期绘制
  const onTimes = [];
  for (let m = -240; m <= 930; m += 30) onTimes.push(et(11, 0, 0) + m * 60);
  onTimes.push(et(11, 15, 59));
  const onSvg = indexTrendSVG(series(onTimes), '.SPX.US', 0.28, '99');
  assert.ok(onSvg.includes('data-trend-day="2026-12-11"'), '隔夜点归属 12-11 周期');
  const onXs = xsOf(linePaths(onSvg).map(p => p.d).join(' '));
  assert.ok(Math.min(...onXs) < 2 + 480 / 1200 * 216, '指数隔夜点落在前置隔夜段');
  assert.ok(dotX(onSvg) > 2 + 216 * 0.6, '常规末点在隔夜段之后');
}
ok('美股指数卡：无盘外点维持常规轴，有盘前/盘后/隔夜点数据驱动纳入绘制');

// ---------- ③ 线色与涨跌同口径 ----------
{
  // 当日上涨但线首尾回落：旧口径画红，新口径按涨跌幅画绿
  const times = [cst(14, 9, 30), cst(14, 10, 0), cst(14, 10, 30)];
  const up = indexTrendSVG({ points: [105, 108, 103], times, prevClose: '100' }, '.HSI.HK', 3.0, '100');
  assert.equal(linePaths(up)[0].color, '#07916f', '涨幅为正画绿（不按首尾价）');
  const down = indexTrendSVG({ points: [95, 92, 97], times, prevClose: '100' }, '.HSI.HK', -3.0, '100');
  assert.equal(linePaths(down)[0].color, '#e02b3c', '跌幅为负画红（不按首尾价）');
  assert.ok(up.includes('stroke-dasharray="3 3"'), '带昨收虚线基线');
  assert.ok(up.includes('fill-opacity="0.12"'), '克制面积填充');
}
ok('线色：绿涨红跌与卡片涨跌幅一致 + 昨收基线 + 面积填充');

// ---------- ④ 无数据隐藏 ----------
assert.equal(indexTrendSVG(null, '.HSI.HK', 1, '100'), '', '无数据返回空');
assert.equal(indexTrendSVG({ points: [], times: [] }, '.HSI.HK', 1, '100'), '', '空点位返回空');
assert.equal(indexTrendSVG({ points: [1, 2], times: [cst(14, 9, 30)] }, '.HSI.HK', 1, '100'), '', 'points/times 不等长返回空');
assert.equal(indexTrendSVG({ points: [100], times: [cst(14, 3, 0)] }, '.HSI.HK', 1, '100'), '', '时段外点位不画假线');
ok('无数据：整区隐藏，不画假线/平线');

// ---------- ⑤ 后端降采样 ----------
{
  const pairs = Array.from({ length: 390 }, (_, i) => ({ p: 100 + i, t: 1000 + i * 60 }));
  const out = downsamplePairs(pairs, 240);
  assert.equal(out.length, 240, '降采样到 maxPoints');
  assert.equal(out[0], pairs[0], '保首点');
  assert.equal(out[out.length - 1], pairs[pairs.length - 1], '保尾点（旧实现丢尾点）');
  assert.ok(out.every((x, i) => i === 0 || x.t > out[i - 1].t), 'times 单调同序');
  assert.equal(downsamplePairs(pairs.slice(0, 80), 240).length, 80, '点数不足不采样');
  assert.ok(actSrc.includes('times: sampled.map((x) => x.t)'), '后端返回与 points 等长的 times');
  assert.ok(actSrc.includes('Math.max(10, Math.min(400,'), 'maxPoints 钳制防滥用');
}
ok('后端：降采样保首尾、times 同步、maxPoints 钳制');

console.log(`\n全部 ${n} 组断言通过`);
