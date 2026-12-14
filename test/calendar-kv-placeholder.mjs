// 回归测试：财经日历详情数值盒（前值/预测/公告）的 "--" 占位清洗。
// 上游无数据时给 "--"，宏观/财报的复合值如 "-- / --"、
// "-- / -- / 待公布 / 待公布" 是非空字符串，曾骗过“非空才显示”判断，
// 导致满屏 "--" 占位盒。规则：按 " / " 拆段剔除 "--"/空白段，剩余为空
// 隐藏整盒，有剩余只显示剩余段；三盒全空不显示数值区（接口没有的数据
// 不上页面）。分红单盒、拆股/并购/新股无数值盒、正常值原样显示不变。
// 验证：node test/calendar-kv-placeholder.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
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
const constLine = (name) => {
  const m = appSrc.match(new RegExp(`^const ${name} = .*;$`, 'm'));
  assert.ok(m, `找不到 const ${name}`);
  return m[0];
};
// CAL_TYPES 为多行数组字面量，整段抽取
const calTypesSrc = appSrc.slice(appSrc.indexOf('const CAL_TYPES = ['),
  appSrc.indexOf('];', appSrc.indexOf('const CAL_TYPES = [')) + 2);

const harness = `
${constLine('esc')}
${constLine('num')}
${constLine('WEEK_CN')}
${calTypesSrc}
${constLine('CAL_TYPE_ALIASES')}
${extractFunction(appSrc, 'marketOf')}
${extractFunction(appSrc, 'marketClass')}
${extractFunction(appSrc, 'tsToDate')}
${extractFunction(appSrc, 'hhmm')}
${extractFunction(appSrc, 'calStarClass')}
${extractFunction(appSrc, 'calEventTitle')}
${extractFunction(appSrc, 'calRowHTML')}
return { calRowHTML };
`;
const { calRowHTML } = new Function(harness)();
const count = (s, sub) => s.split(sub).length - 1;
const row = (kv, extra) => calRowHTML(
  { name: 'CPI', type: 'macrodata', star: 3, datetime: 1765670400, market: 'US', kv, ...(extra || {}) }, 0);

// ---- 1. 纯 "--"：整盒隐藏，三盒全 "--" 不显示数值区 ----
let r = row([{ key: '前值', value: '--' }, { key: '预测', value: '--' }, { key: '公告', value: '--' }]);
assert.ok(!r.includes('cal-kv'), '三盒纯 "--" 不显示数值区');
assert.equal(count(r, 'kv-cell'), 0);
assert.ok(!r.includes('--'), '页面不留 "--"');
assert.ok(!r.includes('>前值<') && !r.includes('>预测<') && !r.includes('>公告<'), '盒子标签也不显示');
r = row([{ key: '前值', value: '--' }]);
assert.ok(!r.includes('cal-kv'), '单盒纯 "--" 隐藏');
r = row([{ key: '前值', value: '--' }, { key: '预测', value: '2.5%' }, { key: '公告', value: '--' }]);
assert.equal(count(r, 'kv-cell'), 1, '只有预测有值时只显示 1 个盒子');
assert.ok(r.includes('repeat(1,'), '列数随盒子数自适应为 1');
assert.ok(r.includes('>预测<') && r.includes('2.5%'));
assert.ok(!r.includes('>前值<') && !r.includes('>公告<') && !r.includes('--'));
ok('纯 "--"：整盒隐藏（含标签），三盒全空无数值区，其余盒子与列数自适应不受影响');

// ---- 2. 复合全 "--"：非空字符串也须识别为无数据 ----
r = row([{ key: '前值', value: '-- / --' }, { key: '预测', value: '-- / --' },
  { key: '公告', value: '-- / -- / --' }]);
assert.ok(!r.includes('cal-kv'), 'keyed 复合全 "--" 不显示数值区');
assert.ok(!r.includes('--'));
// 财报型 kv 无 key：按位置两两拼接成 "-- / --" 复合值，同样全隐藏
r = row(['--', '--', '--', '--', '--', '--'].map((value) => ({ value })),
  { name: '某公司财报', type: 'financial' });
assert.ok(!r.includes('cal-kv'), '无 key 财报型复合全 "--" 不显示数值区');
assert.ok(!r.includes('--'));
assert.ok(r.includes('>财报<'), '类型标签保留');
ok('复合全 "--"：keyed 与无 key 财报型拼接值均识别为无数据，整区隐藏');

// ---- 3. 复合部分 "--"：只显示剩余段，不留 "--" ----
r = row([{ key: '公告', value: '-- / -- / 待公布 / 待公布' }]);
assert.equal(count(r, 'kv-cell'), 1);
assert.ok(r.includes('待公布 / 待公布'), '只显示剩余段拼接');
assert.ok(!r.includes('--'), '不留 "--" 段');
// 无 key 财报型真实形态：前值/预测两两全 "--"，公告段含待公布
r = row(['--', '--', '--', '--', '--', '--', '待公布', '待公布'].map((value) => ({ value })),
  { name: '某公司财报', type: 'financial' });
assert.equal(count(r, 'kv-cell'), 1, '仅公告盒显示');
assert.ok(r.includes('>公告<') && r.includes('待公布 / 待公布'));
assert.ok(!r.includes('>前值<') && !r.includes('>预测<') && !r.includes('--'));
// 两盒部分 "--"、一盒全 "--"：剩余段显示，列数自适应
r = row([{ key: '前值', value: '2.4% / --' }, { key: '预测', value: '-- / 2.5%' },
  { key: '公告', value: '-- / --' }]);
assert.equal(count(r, 'kv-cell'), 2);
assert.ok(r.includes('repeat(2,'));
assert.ok(r.includes('>2.4%<') && r.includes('>2.5%<'), '各盒只剩真实值段');
assert.ok(!r.includes('>公告<') && !r.includes('--'));
// 空白段一并剔除；只有空白/"--" 段的盒子隐藏
r = row([{ key: '前值', value: '2.4% /  / --' }, { key: '预测', value: ' / -- /  ' }]);
assert.equal(count(r, 'kv-cell'), 1);
assert.ok(r.includes('>2.4%<') && !r.includes('>预测<') && !r.includes('--'));
ok('复合部分 "--"：剔除 "--"/空白段后只显示剩余段拼接，列数自适应');

// ---- 4. 正常值原样显示（含负数、正常复合、无空格斜杠） ----
r = row([{ key: '前值', value: '-0.3%' }, { key: '预测', value: '2.5%' }, { key: '公告', value: '2.6%' }]);
assert.equal(count(r, 'kv-cell'), 3);
assert.ok(r.includes('repeat(3,'));
assert.ok(r.includes('>-0.3%<') && r.includes('>2.5%<') && r.includes('>2.6%<'),
  '负数不被误判为占位，三盒原样');
r = row([{ value: '1.20' }, { value: '3.40' }], { name: '某公司财报', type: 'financial' });
assert.equal(count(r, 'kv-cell'), 1);
assert.ok(r.includes('1.20 / 3.40'), '正常复合值原样拼接显示');
r = row([{ key: '前值', value: '1/2' }]);
assert.ok(r.includes('>1/2<'), '无空格斜杠值原样');
r = row([{ key: '前值', value: '' }, { key: '预测', value: ' ' }]);
assert.ok(!r.includes('cal-kv'), '空字符串/空白仍隐藏（原有行为）');
ok('正常值原样显示：负数、正常复合、无空格斜杠不误伤；空值隐藏不变');

// ---- 5. 分红单盒不变 ----
r = row([{ key: '派息', value: '每股派息 0.50 港元' }],
  { name: '腾讯控股', type: 'dividend', star: 0, symbol: '700.HK', market: 'HK' });
assert.equal(count(r, 'kv-cell'), 1, '分红仍为单盒');
assert.ok(r.includes('repeat(1,'));
assert.ok(r.includes('每股派息 0.50 港元'), '分红值原样');
assert.ok(r.includes('>分红<'));
// 分红值本身为 "--" 时按同一规则隐藏（接口没有的数据不上页面）
r = row([{ key: '派息', value: '--' }], { name: '腾讯控股', type: 'dividend', star: 0 });
assert.ok(!r.includes('cal-kv'), '分红 "--" 同样隐藏');
ok('分红单盒不变：正常值单盒原样显示，"--" 按统一规则隐藏');

// ---- 6. 拆股/并购/新股无数值盒不变 ----
for (const [type, label] of [['split', '拆股'], ['merge', '并购'], ['ipo', '新股']]) {
  for (const kv of [undefined, []]) {
    r = row(kv, { name: '某公司', type, star: 0 });
    assert.ok(!r.includes('cal-kv') && !r.includes('kv-cell'), `${label} 无 kv 不显示数值盒`);
    assert.ok(r.includes(`>${label}<`), `${label} 类型标签保留`);
  }
}
ok('拆股/并购/新股：无 kv 时不显示数值盒，类型标签保留（原有行为）');

console.log(`\ncalendar-kv-placeholder: ${n} 项全部通过`);
