// 回归测试：个股页分时图右侧百分比刻度被裁切（2026-12-10 浏览器复核，版本 c9353c27）。
// 根因：分时 SVG viewBox 宽 W=760，绘图区右缘 W-20=740，百分比文本 x=W-16=744 且
// text-anchor="start"，"+3.32%" 约 31.5px 宽会伸到 775.5，超出 viewBox 被 SVG 裁切，只剩 "+3."。
// 日 K 无右侧标签（只有左侧 anchor=end 的价格刻度与右侧 anchor=end 的日期），故完整。
// 修复（public/app.js，renderIntradayChart）：左留白 44px 不变，绘图区右缘收到 PLOT_RIGHT=708，
// 百分比文本 x=PCT_X=712，右方预留 48px；网格线/昨收虚线/最新价虚线/十字线横线同步收到 708。
// 验证：无头 Chromium 实测（/tmp/gen-pct-verify.mjs）——旧几何 9/9 个百分比标签超界，
// 新几何 14/14 项全部落在 viewBox 内，最长 8 位标签 "-100.00%" 右缘 751.2，余 8.8px。
// 用法：node test/intraday-pct-labels.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

const fnBody = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, '找不到 ' + startMarker);
  const e = src.indexOf(endMarker, s);
  assert.ok(e > s, '找不到 ' + endMarker);
  return src.slice(s, e);
};
const intra = fnBody('function renderIntradayChart', 'function bindCrosshair');
const candle = fnBody('async function renderCandleChart', '/* ---- 资金流向');

// ---- 1. 几何常量一致：左 44 + 绘图 664 + 右 52 = 760；百分比文本 x=712 ----
const W = Number(src.match(/const W = (\d+), H = 300, VOL_H = 56;/)[1]);
const [, PLOT_L, PLOT_R] = intra.match(/const PLOT_L = (\d+), PLOT_R = (\d+);/).map(Number);
const PLOT_W = Number(intra.match(/const PLOT_W = W - PLOT_L - PLOT_R; \/\/ (\d+)/)[1]);
const PLOT_RIGHT = Number(intra.match(/const PLOT_RIGHT = PLOT_L \+ PLOT_W; \/\/ (\d+)/)[1]);
const PCT_X = Number(intra.match(/const PCT_X = PLOT_RIGHT \+ 4; \/\/ (\d+)/)[1]);
assert.equal(W, 760);
assert.equal(PLOT_L + PLOT_W + PLOT_R, W, '左右留白 + 绘图宽 = viewBox 宽');
assert.equal(PLOT_RIGHT, PLOT_L + PLOT_W, '绘图区右缘 = 左留白 + 绘图宽');
assert.equal(PCT_X, PLOT_RIGHT + 4, '百分比文本 x = 绘图区右缘 + 4');
ok('分时图几何常量一致（W=760，左 44 / 绘图 664 / 右 52，百分比 x=712）');

// ---- 2. 最长百分比标签放得下：右方预留 48px；
// 10px 字体下实测单字最宽约 5.2px（无头 Chromium），按保守 5.6px/字估算 8 位标签 "-100.00%" 需 44.8px ----
const reserve = W - PCT_X;
const worstLabel = '-100.00%'; // 符号 + 3 位整数 + 小数点 + 2 位小数 + %，toFixed(2) 的最长形态
assert.ok(reserve >= worstLabel.length * 5.6, `右预留 ${reserve}px 应 ≥ ${worstLabel.length * 5.6}px`);
ok(`右预留 ${reserve}px 容得下最长百分比标签 ${worstLabel}（保守估算 ${worstLabel.length * 5.6}px）`);

// 报告中的实测标签（NVDA.US：+3.32%/+1.66%/+0.00%/-1.66%/-3.32%）同样放得下
for (const t of ['+3.32%', '+1.66%', '+0.00%', '-1.66%', '-3.32%', '+10.00%', '-10.00%']) {
  assert.ok(reserve >= t.length * 5.6, t + ' 应放得下');
}
ok('报告中的 NVDA.US 实测标签（+3.32% 等）及 ±10% 涨停刻度全部放得下');

// ---- 3. 百分比文本确实用 PCT_X + anchor=start 绘制，且绘图区右缘不再是 W-20 ----
assert.ok(/<text x="' \+ PCT_X \+ '"[\s\S]*?text-anchor="start">/.test(intra), '百分比文本 x=PCT_X');
assert.ok(!intra.includes('(W - 16)'), '分时函数内不再有旧的百分比 x=W-16');
assert.ok(!intra.includes('(W - 20)'), '分时函数内不再有旧的右缘 W-20');
assert.ok(intra.includes("x2=\"' + PLOT_RIGHT + '\""), '网格线/虚线右缘 = PLOT_RIGHT');
ok('百分比标签绘制位置与网格线右缘均已改用新几何');

// ---- 4. 日 K/周 K/月 K（renderCandleChart）未动：无右侧 start 锚点文本，数值刻度仍完整 ----
assert.ok(!candle.includes('text-anchor="start"'), '日 K 函数无右侧 start 锚点文本');
assert.ok(candle.includes("(W - 20)"), '日 K 函数保持原几何（未动）');
assert.ok(candle.includes('text-anchor="end"'), '日 K 价格/日期标签仍为 anchor=end');
ok('日 K/周 K/月 K 共用的 renderCandleChart 未动，无右侧裁切源');

console.log(`\nintraday-pct-labels: ${n} 个断言组全部通过`);
