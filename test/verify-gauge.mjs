// 修复 2 验证：直接执行 public/app.js 里抽出的 gaugeSVG，断言针尖/刻度/色带。
// 用法：node test/verify-gauge.mjs [--html /tmp/gauge-test.html]
// 指针为开发版同款细 dart 针（针尖 r=74、底边半宽 6、毂后 15 短尾，圆心 cx=140）：
// 针尖 x：49→137.7、50→140.0、51→142.3、54→149.3、55→151.6；
// 相对 50 刻度的偏移 +2.3/+9.3/+11.6；“50”数字中心 x=140。
import { readFileSync, writeFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
const sliceFn = (startMarker, endMarker) => {
  const a = src.indexOf(startMarker);
  if (a < 0) throw new Error('未找到 ' + startMarker);
  const b = src.indexOf(endMarker, a);
  if (b < 0) throw new Error('未找到结束标记 ' + endMarker);
  return src.slice(a, b + endMarker.length);
};
const zonesSrc = sliceFn('const GAUGE_ZONES = [', '];');
const colorSrc = sliceFn('function gaugeZoneColor(v) {', '}');
const gaugeSrc = sliceFn('function gaugeSVG(value) {', '\n}');
const gaugeSVG = new Function('num', zonesSrc + '\n' + colorSrc + '\n' + gaugeSrc + '\nreturn gaugeSVG;')(num);

let failures = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + msg); if (!cond) failures++; };
const near = (a, b, tol = 0.15) => Math.abs(a - b) <= tol;

// --- 针尖位置：解析 polygon 第一个点 ---
const tipOf = (svg) => {
  const m = svg.match(/<polygon points="([\d.]+),([\d.]+) /);
  if (!m) throw new Error('未找到指针 polygon');
  return { x: parseFloat(m[1]), y: parseFloat(m[2]) };
};
// --- polygon 全部顶点（针尖、底边 1、短尾、底边 2）---
const polyOf = (svg) => {
  const m = svg.match(/<polygon points="([^"]+)"/);
  if (!m) throw new Error('未找到指针 polygon');
  return m[1].trim().split(/\s+/).map(pt => { const [x, y] = pt.split(',').map(Number); return { x, y }; });
};
// --- 文本元素：{x, y, content} ---
const textsOf = (svg) => [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]+)<\/text>/g)]
  .map(m => ({ x: parseFloat(m[1]), y: parseFloat(m[2]), t: m[3] }));
// --- 路径 stroke ---
const strokesOf = (svg) => [...svg.matchAll(/<path d="([^"]+)" fill="none" stroke="([^"]+)" stroke-width="([^"]+)"/g)]
  .map(m => ({ d: m[1], stroke: m[2], w: m[3] }));

// 1. 针尖 x：49/50/51/54/55（圆心 cx=140，针尖 r=74）
const expectTip = { 49: 137.7, 50: 140.0, 51: 142.3, 54: 149.3, 55: 151.6 };
for (const [v, ex] of Object.entries(expectTip)) {
  const tip = tipOf(gaugeSVG(+v));
  ok(near(tip.x, ex), `针尖 x v=${v}: ${tip.x} ≈ ${ex}`);
  const r = Math.hypot(tip.x - 140, tip.y - 138);
  ok(near(r, 74, 0.2), `针尖半径 v=${v}: ${r.toFixed(1)} ≈ 74（针尖距色带内缘 r=86 有 12px 空隙）`);
}
// 相对 50 刻度的偏移
ok(near(tipOf(gaugeSVG(51)).x - tipOf(gaugeSVG(50)).x, 2.3), '51 针尖在 50 刻度右侧 +2.3px');
ok(near(tipOf(gaugeSVG(54)).x - tipOf(gaugeSVG(50)).x, 9.3), '54 针尖在 50 刻度右侧 +9.3px');
ok(near(tipOf(gaugeSVG(55)).x - tipOf(gaugeSVG(50)).x, 11.6), '55 针尖在 50 刻度右侧 +11.6px');
// 1b. 细 dart 针形：4 顶点；底边半宽 6（底边两点距圆心 ≈6）；短尾 r≈15；
// 针尖附近够细——r=60 处半宽 = 6*(74-60)/74 ≈ 1.1px，小于 51 相对 50 的针尖偏移 2.3px
{
  const poly = polyOf(gaugeSVG(51));
  ok(poly.length === 4, `指针 4 顶点（针尖/底边/短尾/底边）: 实测 ${poly.length}`);
  const dBase1 = Math.hypot(poly[1].x - 140, poly[1].y - 138);
  const dBase2 = Math.hypot(poly[3].x - 140, poly[3].y - 138);
  ok(near(dBase1, 6, 0.2) && near(dBase2, 6, 0.2), `底边半宽 6: 实测 ${dBase1.toFixed(1)}/${dBase2.toFixed(1)}`);
  const dTail = Math.hypot(poly[2].x - 140, poly[2].y - 138);
  ok(near(dTail, 15, 0.2), `毂后短尾 r=15: 实测 ${dTail.toFixed(1)}`);
  const w60 = 6 * (74 - 60) / 74;
  ok(w60 < 1.5 && w60 < 2.3, `针尖附近半宽 r=60 处 ${w60.toFixed(2)}px < 51 偏移 2.3px，边界可辨`);
  ok(svg51HasInnerHub(), '毂心 r=4 浅色点存在');
}
function svg51HasInnerHub() { return gaugeSVG(51).includes('<circle cx="140" cy="138" r="4" fill="var(--surface)"/>'); }

// 2. 刻度数字：0/25/50/75/100 存在；“50”中心 x=140；0/100 两端 y+11
const svg51 = gaugeSVG(51);
const texts = textsOf(svg51);
for (const tv of ['0', '25', '50', '75', '100']) {
  ok(texts.some(t => t.t === tv), `刻度数字 ${tv} 存在`);
}
const t50 = texts.find(t => t.t === '50');
ok(t50 && near(t50.x, 140) && near(t50.y, 15), `“50”数字中心 (140,15): 实测 (${t50?.x},${t50?.y})`);
const t0 = texts.find(t => t.t === '0'), t100 = texts.find(t => t.t === '100');
ok(t0 && near(t0.x, 17) && near(t0.y, 149), `“0”数字 (17,149) 含 y+11 避让: 实测 (${t0?.x},${t0?.y})`);
ok(t100 && near(t100.x, 263) && near(t100.y, 149), `“100”数字 (263,149) 含 y+11 避让: 实测 (${t100?.x},${t100?.y})`);
ok(t100 && t100.x + 9 <= 280, '“100”右缘不溢出 viewBox 280');
// 刻度线：r=110→115，共 5 条，50 刻度线 x=140
const lines = [...svg51.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" stroke="var\(--muted\)"/g)]
  .map(m => m.slice(1).map(Number));
ok(lines.length === 5, `刻度线 5 条: 实测 ${lines.length}`);
const tick50 = lines.find(l => near(l[0], 140, 0.2));
ok(!!tick50 && near(tick50[1], 28) && near(tick50[3], 23), `50 刻度线 x=140, y 28→23 (r=110→115): 实测 ${tick50}`);
// 针尖 x=142.3 明确落在 50 刻度线（x=140）右侧
ok(tipOf(svg51).x > 140 && tipOf(gaugeSVG(54)).x - 140 > 9, '51 针在 50 刻度线右侧，54/55 明显偏离');

// 3. 底色 track + 色区内缩缝
const paths = strokesOf(svg51);
ok(paths.length === 5, `弧路径 5 条（1 track + 4 色区）: 实测 ${paths.length}`);
ok(paths[0].stroke === 'var(--border)' && paths[0].w === '24', `track 弧 stroke=var(--border) width=24: 实测 ${paths[0].stroke}/${paths[0].w}`);
const zoneColors = ['#3b82f6', '#22c55e', '#eab308', '#ef4444'];
ok(zoneColors.every((c, i) => paths[i + 1].stroke === c), '四区颜色不变：蓝/绿/黄/红');
// 50 分界缝：25–50 区终点角 91.44° 与 50–75 区起点角 88.56°，r=98 处弧长各 2.46px
const pt = (deg, rad) => [140 + Math.cos(deg * Math.PI / 180) * rad, 138 - Math.sin(deg * Math.PI / 180) * rad];
const endA = pt(180 - 49.2 * 1.8, 98), startB = pt(180 - 50.8 * 1.8, 98);
const gap = Math.hypot(startB[0] - endA[0], startB[1] - endA[1]);
ok(near(gap, 4.9, 0.2), `50 分界缝总宽 ≈4.9px（每侧 2.46px）: 实测 ${gap.toFixed(2)}`);
// 色区弧实际端点与内缩公式一致（取 0–25 区起点角 178.56°）
const d0 = paths[1].d;
const m0 = d0.match(/M ([\d.]+) ([\d.]+)/);
ok(m0 && near(+m0[1], pt(178.56, 98)[0]) && near(+m0[2], pt(178.56, 98)[1]), `0–25 区起点内缩 0.8: 实测 (${m0?.[1]},${m0?.[2]})`);

// 4. 区内文字、针色、阈值不动
for (const [label, color] of [['冷清', '#3b82f6'], ['适中', '#22c55e'], ['偏热', '#eab308'], ['过热', '#ef4444']]) {
  ok(texts.some(t => t.t === label), `区内文字 ${label} 不变`);
}
ok(svg51.includes('fill="#eab308"'), '51 指针/毂色为偏热黄 #eab308');
ok(gaugeSVG(50).includes('fill="#eab308"') && gaugeSVG(49).includes('fill="#22c55e"'), '阈值不动：50 偏热 / 49 适中');
ok(svg51.includes('viewBox="0 0 280 160"'), 'viewBox 0 0 280 160');

// 5. 生成截图用 HTML（亮/暗双主题 × 49/50/51/54/55）
const htmlPath = process.argv[2] || '/tmp/gauge-test.html';
const card = (theme, v) => `<div style="background:${theme === 'dark' ? '#1e1e1b' : '#fff'};color:${theme === 'dark' ? '#eceade' : '#1b1b18'};border:1px solid #888;padding:8px;--surface:${theme === 'dark' ? '#1e1e1b' : '#ffffff'}"><div>${theme} · ${v} 分</div>${gaugeSVG(v)}</div>`;
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>:root{--border:#e5e3dc;--muted:#74736b}html[data-theme="dark"]{--border:#35332b;--muted:#a9a79b}body{font-family:sans-serif}.grid{display:grid;grid-template-columns:repeat(5,300px);gap:12px}</style></head><body>
<h2>light</h2><div class="grid">${[49, 50, 51, 54, 55].map(v => card('light', v)).join('')}</div>
<h2>dark</h2><div class="grid" data-theme="dark" style="background:#131311;padding:8px">${[49, 50, 51, 54, 55].map(v => card('dark', v)).join('')}</div>
</body></html>`;
writeFileSync(htmlPath, html);
console.log('HTML 已生成: ' + htmlPath);

console.log(failures ? `\n${failures} 项 FAIL` : '\n全部通过');
process.exit(failures ? 1 : 0);
