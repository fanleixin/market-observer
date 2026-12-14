// 修复 2 验证：直接执行 public/app.js 里抽出的 mapCardPositions + MAP_DOTS/MAP_CARDS，
// 按新公式复现求解与点阵几何，对各视口断言 ①-⑤；<480px 按降级布局验收。
// 用法：node test/verify-map.mjs
// 地图宽 = min(视口-64, 1216)；高按 aspect-ratio：视口 ≤768px 用 94/52，否则 94/42。
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const sliceFn = (startMarker, endMarker) => {
  const a = src.indexOf(startMarker);
  if (a < 0) throw new Error('未找到 ' + startMarker);
  const b = src.indexOf(endMarker, a);
  if (b < 0) throw new Error('未找到结束标记 ' + endMarker);
  return src.slice(a, b + endMarker.length);
};
const boot = sliceFn('const MAP_CARDS = [', '];') + '\n' +
  sliceFn('const MAP_DOTS = [', '];') + '\n' +
  sliceFn('const MAP_CARD_MARGIN = 10, MAP_CARD_GAP = 6;', ';') + '\n' +
  sliceFn('function mapCardPositions(containerW, containerH) {', '\n}') + '\n' +
  (() => {
    const a = src.indexOf('function cityDots(W, H) {');
    const b = src.indexOf('\nfunction drawWorldMap', a);
    if (a < 0 || b < 0) throw new Error('未找到 cityDots');
    return src.slice(a, b);
  })() +
  '\nreturn { MAP_CARDS, MAP_DOTS, mapCardPositions, cityDots };';
const { MAP_CARDS, MAP_DOTS, mapCardPositions, cityDots } = new Function(boot)();

let failures = 0, passes = 0;
const ok = (cond, msg) => { if (cond) { passes++; console.log('PASS ' + msg); } else { failures++; console.log('FAIL ' + msg); } };

// ---------- 源码级不变量 ----------
ok(!src.includes('(90 - '), '旧 y 映射 (90-lat)/180 已清除');
ok((src.match(/\(84 - /g) || []).length === 3, '新 y 映射 (84-lat)/142：点阵循环 2 处 + cityDots 1 处（画布圆点/求解器/拒绝规则同取 cityDots）');
ok(src.includes('function cityDots(W, H)'), 'cityDots 存在：近重合的不同城市点沿两点连线推开到 10px');
ok(src.includes('dots.get(c.symbol)'), '画布圆点与求解器 cx/cy 同取 cityDots');
ok(src.includes('cell * 0.30') && src.includes('Math.max(1.0,'), '点半径 r = max(1.0, cell*0.30)');
ok(!src.includes("'<line x1=\"' + p.cx"), '引线绘制代码已删除（loadMapSection 不再画线）');
ok(!src.includes('mapSvg') && !src.includes('map-svg'), '引线 svg 元素与样式已删除（无 mapSvg / map-svg 残留）');
ok(!src.includes('segHitsRect'), '引线穿卡的线段求交代码已随引线删除');
ok(!src.includes('leftPct') && !src.includes('topPct') && !src.includes('mLeft') && !src.includes('mTop'), '旧百分比锚点（leftPct/topPct/mLeft/mTop）已删除');
ok(src.includes('ax: -1, ay: -1') && src.includes('ax: -1, ay: 1') && src.includes('ax: 1, ay: -1') &&
  src.includes('ax: 1, ay: 0') && src.includes('ax: -1, ay: 1'), '卡片首选位改为紧贴城市点的方向系数 ax/ay（道琼斯左上、纳斯达克左下、上证右上、创业板右、恒生左下）');
ok(src.includes("c.ax * (cardW / 2 + 12)"), '首选中心 = 城市点 + 方向×(半张卡 + 12px 间隙）');
ok(!src.includes('{ once: true }'), 'resize 监听不再 once:true（常驻）');
ok(src.includes("if (W < 480)"), 'loadMapSection 有 W<480 降级分支');
ok(css.includes('aspect-ratio:94/42') && css.includes('aspect-ratio:94/52'), 'map-wrap aspect-ratio 94/42（桌面）/ 94/52（≤768px）');
ok(css.includes('.map-cards-row{display:flex') && css.includes('overflow-x:auto') &&
  css.includes('.map-cards-row[hidden]{display:none}') &&
  css.includes('.map-cards-row .map-card{position:static;flex:0 0 auto}'),
  '降级 CSS：行样式与视口断点无关（平时 hidden 隐藏）、卡片横向滚动行；地图已无引线');
ok(/@media \(max-width:400px\)\{\s*\.map-card\{width:84px/.test(css), '手机卡宽 96px→84px（≤400px）');

// ---------- 位图不变量 ----------
let total = 0, south = 0, south35 = 0;
MAP_DOTS.forEach((row, j) => {
  const lat = 84 - (j + 0.5) * 142 / MAP_DOTS.length;
  for (const ch of row) {
    if (ch !== '1') continue;
    total++;
    if (lat < 0) south++;
    if (lat < -35) south35++;
  }
});
ok(MAP_DOTS.length === 42, `MAP_DOTS 42 行: 实测 ${MAP_DOTS.length}`);
ok(total === 1199, `位图 1199 点未动: 实测 ${total}（南半球 ${south}，南纬-35°以南 ${south35}）`);

// ---------- 几何工具 ----------
// 城市圆点取 cityDots 的渲染位置（含深圳/香港推开），与源码同源
const cityPt = (c, W, H) => cityDots(W, H).get(c.symbol);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const VIEWPORTS = [320, 360, 400, 480, 640, 768, 900, 1024, 1280];
for (const vp of VIEWPORTS) {
  const W = Math.min(vp - 64, 1216);
  const H = vp <= 768 ? W * 52 / 94 : W * 42 / 94;
  console.log(`\n--- 视口 ${vp}px → 地图 ${W}×${H.toFixed(1)} ---`);
  // 点阵几何（与 drawWorldMap 同公式）
  const cell = Math.min(W / 94, H / 42);
  const r = Math.max(1.0, cell * 0.30);
  let minY = Infinity, maxY = -Infinity;
  MAP_DOTS.forEach((row, j) => {
    const lat = 84 - (j + 0.5) * 142 / MAP_DOTS.length;
    const y = (84 - lat) / 142 * H;
    for (let i = 0; i < row.length; i++) if (row[i] === '1') { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  });
  const topEmpty = minY - r, bottomEmpty = H - (maxY + r);
  // 底沿残留为空：位图最南陆地在第 40 行（约 -53°），其下两行（-54.6°～-58°）
  // 本无陆地，属数据本身，非映射错误；界取 ≤1.5 个行高（约 3.6% 高），
  // 并与旧映射 (90-lat)/180 同高对比，要求不到旧底空的 1/4（旧约 20% 高）。
  let lastLat = null;
  MAP_DOTS.forEach((row, j) => { if (row.includes('1')) lastLat = 84 - (j + 0.5) * 142 / MAP_DOTS.length; });
  const rOld = Math.max(1.2, Math.min(2.1, (W / 94) * 0.17, (H / 42) * 0.22));
  const oldBottom = H - ((90 - lastLat) / 180 * H + rOld);
  ok(topEmpty < 0.5 * (H / 42) + 1 && bottomEmpty <= 1.5 * (H / 42),
    `⑤ 点阵纵贯全高：顶空 ${topEmpty.toFixed(1)}px / 底空 ${bottomEmpty.toFixed(1)}px（旧映射底空 ${oldBottom.toFixed(1)}px，现为旧的 ${(bottomEmpty / oldBottom * 100).toFixed(0)}%）`);
  console.log(`    点半径 r=${r.toFixed(2)}px，直径 ${(2 * r).toFixed(2)}px，横向间距 ${(W / 94).toFixed(2)}px，填充率 ${(2 * r / (W / 94) * 100).toFixed(0)}%`);

  if (W < 480) {
    // 降级布局验收：卡片行总宽 > 容器宽（可横向滚动）、单卡不收缩、无溢出（overflow-x:auto）
    const cardW = vp <= 400 ? 84 : 112; // CSS 三档：≤400px→84，401–768→112
    const rowW = 5 * cardW + 4 * 8;
    ok(rowW > W, `降级：卡片行总宽 ${rowW}px > 地图宽 ${W}px，横向滚动，无溢出`);
    ok(css.includes('.map-cards-row .map-card{position:static;flex:0 0 auto}'), '降级：行内卡片 position:static + flex:0 0 auto（不收缩）');
    console.log(`    降级布局：无引线，5 张 ${cardW}px 卡片在地图下方横向滚动行`);
    continue;
  }
  const t0 = Date.now();
  const pos = mapCardPositions(W, H);
  const dt = Date.now() - t0;
  ok(pos.length === 5, `求解返回 5 张卡（${dt}ms）`);
  const rect = p => ({ x: p.px, y: p.py, w: p.w, h: p.h });
  // ① 卡片全在 10px 边距内、无两两重叠（≥6px）
  let inMargin = true, noOverlap = true, worstGap = Infinity;
  for (const p of pos) {
    if (p.px < 10 - 1e-9 || p.py < 10 - 1e-9 || p.px + p.w > W - 10 + 1e-9 || p.py + p.h > H - 10 + 1e-9) inMargin = false;
  }
  for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) {
    const a = rect(pos[i]), b = rect(pos[j]);
    const gx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
    const gy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
    const gap = Math.max(gx, gy); // 任一方向 ≥6 即分离
    worstGap = Math.min(worstGap, gap);
    if (gap < 6 - 1e-9) noOverlap = false;
  }
  ok(inMargin, '① 卡片全在 10px 边距内');
  ok(noOverlap, `① 卡片两两无重叠（最小分离间隙 ${worstGap.toFixed(1)}px ≥ 6px）`);
  // ② 任一城市点不在任何卡片矩形内
  const dots = MAP_CARDS.map(c => ({ ...cityPt(c, W, H), name: c.name, symbol: c.symbol }));
  let dotInCard = null, minDotDist = Infinity;
  for (const d of dots) for (const p of pos) {
    const rr = rect(p);
    if (d.x >= rr.x && d.x <= rr.x + rr.w && d.y >= rr.y && d.y <= rr.y + rr.h) dotInCard = `${d.name}点落入${p.name}卡`;
    const dx = Math.max(rr.x - d.x, 0, d.x - (rr.x + rr.w));
    const dy = Math.max(rr.y - d.y, 0, d.y - (rr.y + rr.h));
    minDotDist = Math.min(minDotDist, Math.hypot(dx, dy));
  }
  ok(!dotInCard, `② 城市点不在任何卡片内${dotInCard ? '：' + dotInCard : `（最近点–卡距离 ${minDotDist.toFixed(1)}px）`}`);
  // ③（2026-12-11 去引线）引线相关断言已删除，改为：每张卡紧贴自己的城市点
  // （点到卡片矩形的最短距离 ≤50px；实测各宽度最大 45.6px，见首选位移报告）
  let farCard = null, maxDotDist = 0;
  for (const p of pos) {
    const d = cityPt(p, W, H);
    const rr = rect(p);
    const dx = Math.max(rr.x - d.x, 0, d.x - (rr.x + rr.w));
    const dy = Math.max(rr.y - d.y, 0, d.y - (rr.y + rr.h));
    const dd = Math.hypot(dx, dy);
    maxDotDist = Math.max(maxDotDist, dd);
    if (dd > 50) farCard = `${p.name}距${p.name}点 ${dd.toFixed(1)}px`;
  }
  ok(!farCard, `③ 每张卡紧贴自己的城市点${farCard ? '：' + farCard : `（最大点–卡距 ${maxDotDist.toFixed(1)}px ≤ 50px）`}`);
  // ④b 深圳/香港两圆点分开（中心距 10px，各色可见）；纽约两卡同城，仍共用一点
  const sz = cityDots(W, H).get('399006.SZ'), hk = cityDots(W, H).get('.HSI.HK');
  const nyA = cityDots(W, H).get('.DJI.US'), nyB = cityDots(W, H).get('.IXIC.US');
  ok(Math.abs(dist(sz, hk) - 10) < 0.01, `④b 深圳/香港圆点中心距 ${dist(sz, hk).toFixed(2)}px ≈ 10px（直径 9px + 1px 间隙）`);
  ok(dist(nyA, nyB) === 0, '④b 纽约两卡同城共用一点（中心距 0）');
  const trueSz = { x: (114 + 180) / 360 * W, y: (84 - 22.5) / 142 * H };
  const trueHk = { x: (114.2 + 180) / 360 * W, y: (84 - 22.3) / 142 * H };
  ok(dist(trueSz, trueHk) < 2, `④b 真实坐标下两点仅距 ${dist(trueSz, trueHk).toFixed(2)}px（<2px，不推开必重叠）`);
  // 首选位移报告：卡片中心 vs 紧贴城市点的首选位（方向 ax/ay × 半张卡+12px）
  for (const p of pos) {
    const d = cityPt(p, W, H);
    const prefX = d.x + p.ax * (p.w / 2 + 12), prefY = d.y + p.ay * (p.h / 2 + 12);
    console.log(`    ${p.name}：中心 (${(p.px + p.w / 2).toFixed(1)},${(p.py + p.h / 2).toFixed(1)})，首选位 (${prefX.toFixed(1)},${prefY.toFixed(1)})，位移 ${Math.hypot(p.px + p.w / 2 - prefX, p.py + p.h / 2 - prefY).toFixed(1)}px，卡 ${p.px.toFixed(0)},${p.py.toFixed(0)} ${p.w}×${p.h}`);
  }
}

// ---------- 回归不变量 ----------
ok(src.includes("dotColor = dark ? '#4b5563' : '#b9bfc8'"), '回归：主题切换点色 #b9bfc8/#4b5563 不变');
ok(src.includes("location.hash = '#/stock/'"), '回归：卡片点击路由不变');
ok(src.includes("const MAP_DOTS = [") && !src.includes('南极'), '回归：MAP_DOTS 未膨胀（无南极洲行）');

console.log(failures ? `\n${failures} 项 FAIL / ${passes} 项 PASS` : `\n全部通过（${passes} 项 PASS）`);
process.exit(failures ? 1 : 0);
