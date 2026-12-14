// 回归测试：市场温度卡改版（2026-12-14，旧版风格）
// 子卡结构：左上市场名+上游描述原样、右上近30日面积线、半圆仪表、
// 大号数值/100/区间名、估值/情绪横条、更新于 MM/DD HH:mm；
// 缺失数据整块隐藏；只有 A股/港股；窄屏堆叠。
// 验证：node test/market-temperature-card.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到 function ${name}`);
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`function ${name} 花括号不配对`);
}
const line = (re) => appSrc.match(re)[0];
const zonesSrc = appSrc.slice(appSrc.indexOf('const GAUGE_ZONES = ['),
  appSrc.indexOf('];', appSrc.indexOf('const GAUGE_ZONES = [')) + 2);
const harness = `
${line(/^const esc = .*;$/m)}
${line(/^const num = .*;$/m)}
${zonesSrc}
${['gaugeZoneColor', 'gaugeSVG', 'tempWord', 'tempSparkSVG', 'tempBarHTML', 'tempUpdatedText', 'tempCardHTML']
  .map((f) => extractFunction(appSrc, f)).join('\n')}
return { tempWord, tempSparkSVG, tempBarHTML, tempUpdatedText, tempCardHTML };
`;
const F = new Function(harness)();

// 实测样本（2026-12-14 线上）：CN 76 偏热且快速上升 / HK 63 适中且快速上升
const ts = Date.UTC(2026, 11, 14, 2, 30, 0) / 1000; // 北京 12/14 10:30
const hist = Array.from({ length: 21 }, (_, i) => ({ temperature: 42 + i, timestamp: ts - (21 - i) * 86400 }));
const cn = F.tempCardHTML({ market: 'CN', temperature: 76, description: '偏热且快速上升', valuation: 65, sentiment: 88, history: hist, timestamp: ts });
const hk = F.tempCardHTML({ market: 'HK', temperature: 63, description: '适中且快速上升', valuation: 41, sentiment: 84, history: hist, timestamp: ts });

// ---- 1. 子卡头：市场名加粗 + 上游描述原样 + 右上走势线 ----
assert.ok(cn.includes('<h3>A股</h3>') && cn.includes('偏热且快速上升'), 'A股 + 上游描述原样（76 分仍显示偏热，不改写）');
assert.ok(hk.includes('<h3>港股</h3>') && hk.includes('适中且快速上升'), '港股 + 上游描述原样（63 分仍显示适中）');
assert.ok(cn.includes('gauge-spark') && cn.includes('近 30 日走势'), '右上近 30 日走势块');
assert.ok(cn.includes('stroke="#07916f"') && cn.includes('fill="rgba(7,145,111,.12)"'), '绿色线 + 面积填充');
assert.ok(cn.indexOf('gauge-head') < cn.indexOf('gauge-main'), '子卡头在仪表上方');
ok('子卡头：市场名+上游描述原样，右上绿色近30日面积线');

// ---- 2. 仪表 + 大号数值 ----
for (const label of ['冷清', '适中', '偏热', '过热']) assert.ok(cn.includes(label), `仪表区内标签 ${label}`);
assert.ok(cn.includes('>76<span class="gauge-val-max"> / 100</span>'), '大号数值 76 / 100');
assert.ok(cn.includes('gauge-val-word">过热<'), '76 区间名过热（仪表四区）');
assert.ok(hk.includes('>63<span') && hk.includes('gauge-val-word">偏热<'), '63 / 100 偏热');
assert.ok(cn.includes('color:#ef4444') && hk.includes('color:#eab308'), '数值区色：过热红/偏热黄');
ok('仪表四区保留，大号数值+/100灰+区间名区色');

// ---- 3. 估值/情绪横条 ----
assert.ok(cn.includes('估值') && cn.includes('width:65%;background:#eab308'), 'A股估值 65 黄条');
assert.ok(cn.includes('情绪') && cn.includes('width:88%;background:#ef4444'), 'A股情绪 88 红条');
assert.ok(hk.includes('width:41%;background:#22c55e'), '港股估值 41 绿条');
assert.equal((cn.match(/temp-bar-row/g) || []).length, 2, '两条横条');
assert.equal(F.tempBarHTML('估值', null), '', '子分数缺失整行隐藏');
assert.equal(F.tempBarHTML('估值', ''), '', '空字符串子分数隐藏');
assert.ok(F.tempBarHTML('估值', 120).includes('width:100%'), '超界钳制 100%');
ok('估值/情绪条：标签+区色填充+右侧数值，缺失隐藏');

// ---- 4. 更新时间 + 缺失隐藏规则 ----
assert.ok(cn.includes('更新于 12/14 10:30'), '底部更新于 MM/DD HH:mm（北京时间）');
assert.equal(F.tempUpdatedText(null), '');
const bare = F.tempCardHTML({ market: 'CN', temperature: 40 });
assert.ok(!bare.includes('gauge-spark') && !bare.includes('近 30 日走势'), '无历史序列整块隐藏，不造假线');
assert.ok(!bare.includes('temp-bar-row') && !bare.includes('更新于'), '无子分数/无时间戳整块隐藏');
assert.ok(bare.includes('>适中<') || bare.includes('适中'), '无上游描述时只显示区间名');
assert.equal(F.tempCardHTML({ market: 'US', temperature: 60 }), '', '无美股子卡');
assert.equal(F.tempCardHTML({ market: 'CN' }), '', '无温度数值不画假仪表');
assert.equal(F.tempSparkSVG([{ temperature: 1 }]), '', '单点不画线');
ok('更新时间格式正确；历史/子分数/时间缺失整块隐藏；只有 A股/港股');

// ---- 5. 卡头与布局 CSS ----
assert.ok(appSrc.includes('<h2>市场温度</h2><span class="subtitle">长桥市场温度指数 0–100（越高越贪婪）· 每分钟刷新</span>'),
  '卡头左标题右说明文案不变');
assert.ok(css.includes('#tempCard .subtitle{margin-left:auto;'), '说明右对齐');
assert.ok(css.includes('.gauge-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}'), '子卡并排两列');
assert.ok(css.includes('.gauge-box{display:flex;flex-direction:column;border:1px solid var(--border);border-radius:12px;'), '子卡边框圆角+flex 等高');
const media768 = css.slice(css.indexOf('@media (max-width:768px)'));
assert.ok(media768.includes('.gauge-grid{grid-template-columns:1fr}'), '窄屏子卡上下堆叠');
assert.ok(css.includes('.gauge-spark svg{width:92px;height:26px}'), '超窄屏走势线缩小不溢出');
assert.ok(css.includes('.temp-bar-track{flex:1;min-width:0;'), '横条轨道可收缩不溢出');
assert.ok(appSrc.includes("api('getmarkettemperature', {}, { ttl: 55000 })"), '每分钟刷新不变');
assert.ok(appSrc.includes('if (!html) { card.hidden = true;'), '无数据整卡隐藏不变');
ok('卡头/并排/窄屏堆叠/刷新与隐藏规则');

console.log(`\nmarket-temperature-card: ${n} 组断言全部通过`);
