// 回归测试：市场状态条改版（2026-12-14）
// 纤细单行条合并进地图卡片底部：市场状态标签 + 圆点 + 中文市场名 + 状态 +
// 各市场本地时间（美股美东、港/A股北京、新加坡）；旧独立大卡删除；
// 未知码隐藏该市场、全无数据整条隐藏；窄屏换行。
// 验证：node test/market-status-strip.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const actionsSrc = readFileSync(new URL('../src/actions.js', import.meta.url), 'utf8');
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
const escLine = appSrc.match(/^const esc = .*;$/m)[0];
const harness = `
${escLine}
${['statusMarketMeta', 'statusDotClass', 'statusLocalTime', 'statusStripHTML']
  .map((f) => extractFunction(appSrc, f)).join('\n')}
return { statusMarketMeta, statusDotClass, statusLocalTime, statusStripHTML };
`;
const F = new Function(harness)();

// ---- 1. 渲染：标签、四市场中文名、顺序、状态、本地时间 ----
// 同一时刻 2026-12-14 10:28 北京时间 = 2026-12-13 21:28 美东（冬令时 EST）
const ts = Date.UTC(2026, 11, 14, 2, 28, 0) / 1000;
const html = F.statusStripHTML([
  { market: 'SG', status: '交易中', statusCode: 105, timestamp: ts },
  { market: 'CN', status: '交易中', statusCode: 105, timestamp: ts },
  { market: 'US', status: '隔夜交易', statusCode: 204, timestamp: ts },
  { market: 'HK', status: '交易中', statusCode: 105, timestamp: ts },
]);
assert.ok(html.startsWith('<span class="status-label">市场状态</span>'), '左侧“市场状态”标签');
for (const name of ['美股', '港股', 'A股', '新加坡']) assert.ok(html.includes('>' + name + '<'), `中文市场名 ${name}`);
assert.ok(!/>US<|>HK<|>CN<|>SG</.test(html), '不用 US/HK/CN/SG 代码');
const order = ['美股', '港股', 'A股', '新加坡'].map((x) => html.indexOf(x));
assert.ok(order.every((v, i) => i === 0 || v > order[i - 1]), '顺序 美股/港股/A股/新加坡（与上游返回顺序无关）');
assert.ok(html.includes('隔夜交易') && html.includes('交易中'), '状态文字');
assert.ok(html.includes('12/13 21:28'), '美股为美东本地时间 12/13 21:28');
assert.equal((html.match(/12\/14 10:28/g) || []).length, 3, '港股/A股/新加坡为 12/14 10:28');
assert.ok(/^\d{2}\/\d{2} \d{2}:\d{2}$/.test(F.statusLocalTime('US', ts)), '时间格式 MM/DD HH:mm');
// 夏令时：2026-07-01 10:28 北京 = 2026-06-30 22:28 美东（EDT，UTC-4）
const tsSummer = Date.UTC(2026, 6, 1, 2, 28, 0) / 1000;
assert.equal(F.statusLocalTime('US', tsSummer), '06/30 22:28', '美股夏令时自动换算');
assert.equal(F.statusLocalTime('HK', tsSummer), '07/01 10:28');
assert.equal(F.statusLocalTime('SG', tsSummer), '07/01 10:28');
// 美股状态前缀去重：美股交易中 -> 交易中（市场名已显示美股）
const usLive = F.statusStripHTML([{ market: 'US', status: '美股交易中', statusCode: 202, timestamp: ts }]);
assert.ok(usLive.includes('>美股<') && usLive.includes('>交易中<') && !usLive.includes('美股交易中'), '美股前缀不重复');
// 无原始时间戳：不显示时间，绝不用北京时间冒充美东
const noTs = F.statusStripHTML([{ market: 'US', status: '隔夜交易', statusCode: 204, time: '12/14 10:28' }]);
assert.ok(!noTs.includes('st-time') && !noTs.includes('12/14'), '无 timestamp 时隐藏时间');
ok('渲染：标签+四中文名+顺序+状态，美股美东/其余本地时间 MM/DD HH:mm（含夏令时）');

// ---- 2. 圆点分组覆盖全部已知状态码 ----
for (const c of [105, 110, 202]) assert.equal(F.statusDotClass(c), 'is-live', `${c} 绿`);
for (const c of [101, 102, 107, 112, 120, 201, 203, 204, 206, 207]) assert.equal(F.statusDotClass(c), 'is-extended', `${c} 琥珀`);
for (const c of [103, 106, 108, 111, 121, 122, 123, 205, 209, 210]) assert.equal(F.statusDotClass(c), 'is-closed', `${c} 灰`);
assert.ok(html.includes('status-dot is-extended'), '隔夜交易琥珀点');
assert.equal((html.match(/status-dot is-live/g) || []).length, 3, '交易中绿点 ×3');
ok('圆点分组：交易中绿 / 盘前盘后隔夜竞价琥珀 / 休市收盘未开市灰，覆盖全部已知码');

// ---- 3. 未知码隐藏该市场、全无数据整条隐藏 ----
const mixed = F.statusStripHTML([
  { market: 'US', status: null, statusCode: 999, timestamp: ts },
  { market: 'HK', status: '交易中', statusCode: 105, timestamp: ts },
  { market: 'XX', status: '交易中', statusCode: 105, timestamp: ts },
]);
assert.ok(!mixed.includes('美股') && mixed.includes('港股'), '未知码/未知市场隐藏该市场');
assert.equal(F.statusStripHTML([]), '', '空数组整条隐藏');
assert.equal(F.statusStripHTML(null), '', '无数据整条隐藏');
assert.equal(F.statusStripHTML([{ market: 'US', status: null, statusCode: 999 }]), '', '全未知码整条隐藏');
assert.ok(appSrc.includes('strip.hidden = !html'), '全无数据时整条 hidden，不留占位');
assert.ok(appSrc.includes("api('getmarketstatus', {}, { ttl: 55000 })"), '数据源/刷新节奏不变（每分钟）');
ok('未知码隐藏该市场；全无数据整条隐藏；数据源与每分钟刷新不变');

// ---- 4. 合并位置：地图卡内部、旧独立卡删除、温度卡紧随其后 ----
assert.ok(!appSrc.includes('statusCard'), '旧独立市场状态卡已删除');
const mapIdx = appSrc.indexOf('id="mapWrap"');
const stripIdx = appSrc.indexOf('id="statusStrip"');
const tempIdx = appSrc.indexOf('id="tempCard"');
assert.ok(mapIdx >= 0 && stripIdx > mapIdx && tempIdx > stripIdx, '状态条在地图之后、市场温度之前');
const between = appSrc.slice(mapIdx, tempIdx);
assert.ok(between.includes('mapCardsRow') && between.indexOf('mapCardsRow') < between.indexOf('statusStrip'),
  '状态条在点阵地图/窄屏卡片行下方');
assert.equal((between.match(/<\/section>/g) || []).length, 1, '地图卡在状态条之后才闭合（状态条在卡内）');
assert.ok(appSrc.includes('<div class="status-strip" id="statusStrip" hidden></div></section>'),
  '状态条为地图卡内底部元素，初始 hidden');
ok('合并：状态条位于地图卡片内部底部，旧独立卡删除，市场温度紧随其后');

// ---- 5. CSS：单行紧凑条、分隔线、主题变量、窄屏换行 ----
assert.ok(css.includes('.status-strip{display:flex;flex-wrap:wrap;align-items:center;'), 'flex 单行+可换行');
assert.ok(css.includes('border-top:1px solid var(--border)'), '卡内轻分隔线');
assert.ok(css.includes('.status-strip[hidden]{display:none}'), 'hidden 时不占位');
assert.ok(css.includes('.status-dot{flex:0 0 auto;width:8px;height:8px;border-radius:50%;'), '8px 圆点');
for (const v of ['--status-live', '--status-extended', '--status-closed']) {
  assert.equal((css.match(new RegExp(v + ':', 'g')) || []).length, 2, `${v} 白天/夜间双主题定义`);
  assert.ok(css.includes(`background:var(${v})`), `${v} 驱动圆点`);
}
assert.ok(!css.includes('.status-item{flex:1;min-width:140px'), '旧四列大卡样式已删除');
const media768 = css.slice(css.indexOf('@media (max-width:768px)'));
assert.ok(media768.includes('.status-strip{gap:5px 14px;'), '窄屏档位收紧间距');
assert.ok(css.includes('.status-item{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;max-width:100%}'),
  '单项不拆行、不横向溢出，整条靠 flex-wrap 换行');
ok('CSS：紧凑条+分隔线+双主题圆点变量+窄屏换行档位，无横向溢出');

// ---- 6. 后端最小改动：透传原始 timestamp，映射不变 ----
assert.ok(actionsSrc.includes('timestamp: Number.isFinite(ts) && ts > 0 ? ts : null'), '后端透传原始秒级 timestamp');
assert.ok(actionsSrc.includes('204: "隔夜交易"') && actionsSrc.includes('108: "已收盘"'), '状态码映射不变（204 隔夜/108 已收盘）');
assert.ok(actionsSrc.includes('time: fmtStatusTime(it.timestamp ?? it.time)'), '原 time 字段保留兼容');
ok('后端：仅新增 timestamp 透传，状态映射与 time 字段不变');

console.log(`\nmarket-status-strip: ${n} 组断言全部通过`);
