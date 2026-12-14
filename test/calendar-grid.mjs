// 回归测试：财经日历格子化（图例 + 7 列日历网格 + 网格下方详情区）。
// 覆盖：三范围格子日期序列与星期对齐（前导空格、today 整周行）、星级颜色
// class 映射 0/1/2/3、标题排序（星级降序/时间升序）与截断 +X、空 kv 盒
// 隐藏（无占位符）、分类筛选后格子只含所选类型、选中日期切换详情（逻辑层）、
// 响应式标题条数档位、星级颜色变量（浅/深主题，2026-12-14 改为
// 3星红/2星黄/1星蓝/0星默认灰）、详情完整列表重要度降序。
// 日期锚定（北京时间）与逐类型请求语义由 calendar-beijing-date.mjs 覆盖。
// 验证：node test/calendar-grid.mjs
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
${['calStarClass', 'calSortEvents', 'calYmdAdd', 'calWeekdayMon', 'calGridDates',
  'calTitleLimit', 'calGroupByDate', 'calDefaultSelected', 'calResolveSelected',
  'calEventTitle', 'calLegendHTML', 'calCellHTML', 'calGridHTML', 'calDetailHTML',
  'calRowHTML'].map((f) => extractFunction(appSrc, f)).join('\n')}
return { calStarClass, calSortEvents, calYmdAdd, calWeekdayMon, calGridDates,
  calTitleLimit, calGroupByDate, calDefaultSelected, calResolveSelected,
  calLegendHTML, calCellHTML, calGridHTML, calDetailHTML, calRowHTML };
`;
const cal = new Function(harness)();
const count = (s, sub) => s.split(sub).length - 1;

// ---- 0. 静态：标题/副标题/图例/保留行为 ----
assert.ok(appSrc.includes('<h1>财经日历</h1>'), '页面标题改为“财经日历”');
assert.ok(!appSrc.includes('<h1>宏观数据</h1>'), '旧标题“宏观数据”已去掉');
assert.ok(appSrc.includes('财经日历与全球市场事件'), '副标题保留');
assert.ok(appSrc.includes('至少选择一种事件类型'), '至少选一种提示保留');
assert.ok(appSrc.includes('部分类型加载失败'), '部分类型失败提示保留');
assert.ok(appSrc.includes("api('getfinancecalendar', { date, dateEnd, types: [type] }"),
  '仍逐类型请求（301101 约束不变）');
assert.ok(!appSrc.includes('starText') && !appSrc.includes('★'), '星形文字已去掉（starText 无其他页共用，一并删除）');
const legend = cal.calLegendHTML();
for (const t of ['圆点颜色表示重要程度（星级）：', '红=3星', '黄=2星', '蓝=1星', '灰=普通']) assert.ok(legend.includes(t), `图例含 ${t}`);
for (const c of ['star-3', 'star-2', 'star-1', 'star-0']) assert.ok(legend.includes('cal-dot ' + c), `图例圆点 ${c}`);
ok('静态：标题“财经日历”+副标题+图例（红=3星/黄=2星/蓝=1星/灰=普通），原提示与逐类型请求保留');

// ---- 1. 格子日期序列与星期对齐 ----
// 2026-12-14 周一，2026-12-16 周三，2026-12-20 周日（已用 date 核对）
assert.equal(cal.calWeekdayMon('2026-12-14'), 0);
assert.equal(cal.calWeekdayMon('2026-12-16'), 2);
assert.equal(cal.calWeekdayMon('2026-12-20'), 6);
assert.equal(cal.calYmdAdd('2026-12-31', 1), '2027-01-01');
assert.equal(cal.calYmdAdd('2026-12-14', -1), '2026-12-13');

// today（周三）：整周一行周一~周日，仅今天 inRange
let cells = cal.calGridDates('today', '2026-12-16', '2026-12-16');
assert.deepEqual(cells.map((c) => c.date),
  ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
assert.deepEqual(cells.map((c) => c.inRange), [false, false, true, false, false, false, false]);
// today 为周一 / 周日时整周行边界
cells = cal.calGridDates('today', '2026-12-14', '2026-12-14');
assert.equal(cells[0].date, '2026-12-14'); assert.equal(cells[0].inRange, true);
assert.equal(cells[6].date, '2026-12-20');
cells = cal.calGridDates('today', '2026-12-20', '2026-12-20');
assert.equal(cells[0].date, '2026-12-14');
assert.equal(cells[6].date, '2026-12-20'); assert.equal(cells[6].inRange, true);
ok('today 范围：包含今天的整周一行（周一~周日），仅今天格 inRange（周一/周三/周日均正确）');

// 7d（周三起）：前导 2 空格 + 今天至 +7 天共 8 天
cells = cal.calGridDates('7d', '2026-12-16', '2026-12-23');
assert.equal(cells.length, 2 + 8);
assert.deepEqual(cells.slice(0, 2), [{ date: null, inRange: false }, { date: null, inRange: false }]);
assert.deepEqual(cells.slice(2).map((c) => c.date),
  ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23']);
assert.ok(cells.slice(2).every((c) => c.inRange));
// 7d 周一起：无前导空格
cells = cal.calGridDates('7d', '2026-12-14', '2026-12-21');
assert.equal(cells.length, 8); assert.equal(cells[0].date, '2026-12-14');
// 30d（周三起，跨年）：前导 2 空格 + 共 31 天，末日 2027-01-15
cells = cal.calGridDates('30d', '2026-12-16', '2027-01-15');
assert.equal(cells.filter((c) => c.date).length, 31);
assert.equal(cells.filter((c) => !c.date).length, 2);
assert.equal(cells[cells.length - 1].date, '2027-01-15');
ok('7d/30d：首日按星期前导空格对齐，范围内每天一格（8/31 天，含无事件日，跨年正确）');

// 网格 HTML：表头周一~周日顺序、前导空格数、范围 class
let grid = cal.calGridHTML('7d', '2026-12-16', '2026-12-23', {}, '2026-12-16', 5);
const weekOrder = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map((w) => grid.indexOf(w));
assert.ok(weekOrder.every((v, i) => v >= 0 && (i === 0 || v > weekOrder[i - 1])), '表头周一~周日顺序');
assert.equal(count(grid, 'cal-cell blank'), 2, '前导空格 2 个');
assert.ok(grid.includes('cal-grid range-7d'));
assert.equal(count(grid, 'data-date='), 8, '8 个可选格子');
assert.ok(grid.includes('cal-today-tag">今天<'), '今天格有“今天”标记');
assert.ok(grid.includes('data-date="2026-12-16" aria-pressed="true"'), '选中格 aria-pressed');
grid = cal.calGridHTML('today', '2026-12-16', '2026-12-16', {}, '2026-12-16', 5);
assert.equal(count(grid, 'data-date='), 1, 'today 范围仅今天可选');
assert.equal(count(grid, 'cal-cell muted'), 6, '其余 6 格 muted 不可选');
ok('网格 HTML：周一~周日表头、前导空格、today 整周行仅今天可选其余 muted');

// ---- 2. 星级颜色 class 映射 ----
assert.equal(cal.calStarClass(3), 'star-3');
assert.equal(cal.calStarClass(2), 'star-2');
assert.equal(cal.calStarClass(1), 'star-1');
assert.equal(cal.calStarClass(0), 'star-0');
assert.equal(cal.calStarClass(null), 'star-0');
assert.equal(cal.calStarClass(undefined), 'star-0');
assert.equal(cal.calStarClass(5), 'star-3', '超上限钳制到 3');
assert.equal(cal.calStarClass(-1), 'star-0');
ok('星级 class 映射：0/1/2/3 与空值/越界钳制');

// ---- 3. 标题排序与截断 +X ----
const ev = (name, star, dt, extra) => ({ name, star, datetime: dt, date: '2026-12-16', type: 'macrodata', ...(extra || {}) });
const unsorted = [
  ev('分红A', 0, 100), ev('CPI', 3, 300), ev('PMI', 2, 200),
  ev('就业', 3, 100), ev('零售', 1, 50), ev('分红B', 0, 50), ev('利率', 3, 200),
];
const sorted = cal.calSortEvents(unsorted);
assert.deepEqual(sorted.map((e) => e.name), ['就业', '利率', 'CPI', 'PMI', '零售', '分红B', '分红A'],
  '星级降序、同星级时间升序');
assert.equal(unsorted[0].name, '分红A', '不改原数组');

let cell = cal.calCellHTML({ date: '2026-12-16', inRange: true }, unsorted,
  { today: '2026-12-16', selected: '2026-12-16', limit: 5, first: true });
assert.equal(count(cell, 'cal-item-title'), 5, '宽屏显示前 5 条');
assert.ok(cell.includes('+2 项'), '超过显示 +X 项');
assert.ok(cell.includes('7项'), '右上总项数');
const titleOrder = ['就业', '利率', 'CPI', 'PMI', '零售'].map((t) => cell.indexOf(t));
assert.ok(titleOrder.every((v, i) => v >= 0 && (i === 0 || v > titleOrder[i - 1])), '格内标题按排序显示');
assert.ok(cell.includes('cal-dot star-3') && cell.includes('cal-dot star-2') && cell.includes('cal-dot star-1'));
assert.ok(cell.includes('selected') && cell.includes('today'));
cell = cal.calCellHTML({ date: '2026-12-16', inRange: true }, unsorted, { limit: 3 });
assert.equal(count(cell, 'cal-item-title'), 3, '中屏显示前 3 条');
assert.ok(cell.includes('+4 项'), '+X 与显示条数匹配');
cell = cal.calCellHTML({ date: '2026-12-16', inRange: true }, unsorted, { limit: 0 });
assert.equal(count(cell, 'cal-item-title'), 0, '窄屏不显示标题');
assert.equal(count(cell, 'cal-dot star-'), 6, '窄屏最多 6 个圆点');
assert.ok(cell.includes('7项'), '窄屏仍显示项数');
cell = cal.calCellHTML({ date: '2026-12-19', inRange: true }, [], { limit: 5 });
assert.ok(!cell.includes('cal-count'), '0 项不显示右上项数（aria-label 仍报共0项）');
assert.ok(cell.includes('>19<'), '空格子只显示日期数字');
ok('格子标题：星级降序/时间升序，前 5/3 条截断 +X 一致，窄屏圆点列≤6，0 项无项数');

// 响应式档位
assert.equal(cal.calTitleLimit(1280), 5);
assert.equal(cal.calTitleLimit(901), 5);
assert.equal(cal.calTitleLimit(900), 3);
assert.equal(cal.calTitleLimit(601), 3);
assert.equal(cal.calTitleLimit(600), 0);
assert.equal(cal.calTitleLimit(360), 0);
assert.ok(appSrc.includes("matchMedia('(max-width: 600px)')") && appSrc.includes("matchMedia('(max-width: 900px)')"),
  'JS matchMedia 决定显示条数');
assert.ok(appSrc.includes("addEventListener('resize'"), 'resize 监听重绘');
ok('响应式档位：>900 显示 5，601–900 显示 3，≤600 显示 0（matchMedia + resize）');

// ---- 4. 详情与空 kv 盒隐藏 ----
const detail = cal.calDetailHTML('2026-12-14', unsorted.map((e) => ({ ...e, date: '2026-12-14' })));
assert.ok(detail.includes('2026-12-14 周一 · 共7项'), '详情标题行');
assert.ok(detail.includes('3星3项') && detail.includes('2星1项') && detail.includes('1星1项'), '星级构成');
assert.ok(detail.indexOf('就业') < detail.indexOf('分红A'), '详情星级降序');
assert.ok(detail.includes('cal-scroll'), '详情内滚动容器');
const emptyDetail = cal.calDetailHTML('2026-12-19', []);
assert.ok(emptyDetail.includes('2026-12-19 周六 · 共0项'));
assert.ok(emptyDetail.includes('该日暂无日历事件'), '无事件日空提示');
ok('详情区：标题行+星级构成+排序，空日简短提示');

// 详情完整列表重要度降序（2026-12-14）：3→2→1→0，同星级时间升序，
// 时间相同按类型/名称稳定排序；0 星分红沉底，不按类型分组、不纯按时间。
{
  const mixedStars = [
    ev('分红早', 0, 50, { type: 'dividend', date: '2026-12-14' }),
    ev('蓝星事件', 1, 10, { type: 'ipo', date: '2026-12-14' }),
    ev('红星晚', 3, 300, { type: 'macrodata', date: '2026-12-14' }),
    ev('黄星事件', 2, 20, { type: 'macrodata', date: '2026-12-14' }),
    ev('红星早', 3, 100, { type: 'macrodata', date: '2026-12-14' }),
    ev('分红晚', 0, 900, { type: 'dividend', date: '2026-12-14' }),
    ev('同星同时B', 2, 20, { type: 'report', date: '2026-12-14' }),
  ];
  const order = cal.calSortEvents(mixedStars).map((e) => e.name);
  assert.deepEqual(order,
    ['红星早', '红星晚', '黄星事件', '同星同时B', '蓝星事件', '分红早', '分红晚'],
    '星级 3→2→1→0、同星级时间升序、同星同时按类型/名称（macrodata 黄星事件在 report 同星同时B 前）');
  const detailHtml = cal.calDetailHTML('2026-12-14', mixedStars);
  const pos = order.map((name) => detailHtml.indexOf(name));
  assert.ok(pos.every((v, i) => v >= 0 && (i === 0 || v > pos[i - 1])),
    '详情渲染顺序与重要度降序一致（分红沉底）');
  // 格子标题同序（前 5 条为高星级）
  const cellHtml = cal.calCellHTML({ date: '2026-12-14', inRange: true }, mixedStars,
    { today: '2026-12-14', selected: '2026-12-14', limit: 5, first: true });
  assert.ok(cellHtml.includes('红星早') && cellHtml.includes('蓝星事件') && !cellHtml.includes('分红晚'),
    '格子前 5 条为高星级、0 星分红不进前 5');
  ok('详情重要度降序：3→2→1→0、同星级时间升序、同星同时类型/名称稳定序，分红沉底');
}

const kvRow = (kv, extra) => cal.calRowHTML(
  { name: 'CPI', type: 'macrodata', star: 3, datetime: 1765670400, market: 'US', kv, ...(extra || {}) }, 0);
let row = kvRow([{ key: '前值', value: '2.4%' }, { key: '预测', value: '' }, { key: '公告', value: null }]);
assert.equal(count(row, 'kv-cell'), 1, '只有前值时只显示 1 个盒子');
assert.ok(row.includes('repeat(1,'), 'kv 网格列数自适应为 1');
assert.ok(!row.includes('--'), '不出现占位符');
assert.ok(!row.includes('>预测<') && !row.includes('>公告<'), '空盒标签也不显示');
row = kvRow([{ key: '前值', value: '2.4%' }, { key: '公告', value: '2.6%' }]);
assert.equal(count(row, 'kv-cell'), 2);
assert.ok(row.includes('repeat(2,'));
row = kvRow([{ key: '前值', value: '1' }, { key: '预测', value: '2' }, { key: '公告', value: '3' }]);
assert.equal(count(row, 'kv-cell'), 3);
assert.ok(row.includes('repeat(3,'));
row = kvRow([{ key: '前值', value: '' }, { key: '预测', value: ' ' }]);
assert.ok(!row.includes('cal-kv'), '三个都空不显示 kv 区');
row = kvRow(undefined);
assert.ok(!row.includes('cal-kv') && !row.includes('--'), '无 kv 不显示 kv 区');
row = kvRow([{ value: '0.50' }]); // 财报型无 key、值为 0 开头字符串
assert.equal(count(row, 'kv-cell'), 1);
assert.ok(row.includes('0.50'));
ok('空 kv 盒隐藏：有几个显示几个、列数自适应、全空无 kv 区、绝无占位符');

// 详情行保留要素：类型标签/代码链接市场配色/内容/时间/市场标签/标题前圆点
row = cal.calRowHTML({ name: '腾讯控股', content: '派发末期股息', symbol: '700.HK', type: 'dividend',
  star: 0, datetime: 1765670400, market: 'HK' }, 0);
assert.ok(row.includes('>分红<'), '类型标签');
assert.ok(row.includes('href="#/stock/700.HK"') && row.includes('mkt-HK'), '代码链接+市场后缀配色');
assert.ok(row.includes('派发末期股息'), '内容描述');
assert.ok(row.includes('>HK<'), '市场标签');
assert.ok(row.includes('cal-dot star-0'), '0 星详情标题前显示灰色圆点');
assert.ok(row.indexOf('cal-dot star-0') < row.indexOf('腾讯控股'), '圆点在详情标题前');
row = kvRow([]);
assert.ok(row.includes('cal-dot star-3') && row.includes('title="重要程度 3星"'), '详情标题前红色圆点带重要程度 title');
assert.ok(row.includes('>宏观数据<'));
row = cal.calRowHTML({ name: '某公司财报', type: 'financial', star: 0, datetime: 1765670400 }, 0);
assert.ok(row.includes('>财报<'), 'financial 别名映射财报标签');
ok('详情行：类型/标题/代码配色/内容/时间/市场保留，每条标题前星级圆点');

// ---- 5. 分类筛选后格子只含所选类型 ----
const mixed = [
  ev('CPI', 3, 100, { type: 'macrodata' }),
  ev('腾讯分红', 0, 100, { type: 'dividend' }),
  ev('某财报', 0, 100, { type: 'financial' }),
  ev('新股申购', 0, 100, { type: 'ipo', date: '2026-12-17' }),
];
let byDate = cal.calGroupByDate(mixed, new Set(['macrodata', 'report']));
assert.deepEqual(Object.keys(byDate), ['2026-12-16']);
assert.deepEqual(byDate['2026-12-16'].map((e) => e.name).sort(), ['CPI', '某财报'],
  '只含所选类型（financial 别名归财报）');
cell = cal.calCellHTML({ date: '2026-12-16', inRange: true }, byDate['2026-12-16'], { limit: 5 });
assert.ok(cell.includes('CPI') && cell.includes('某财报') && !cell.includes('腾讯分红'),
  '筛选后格子标题只含所选类型');
assert.ok(cell.includes('2项'), '筛选后项数同步');
byDate = cal.calGroupByDate(mixed, null);
assert.equal(byDate['2026-12-16'].length, 3);
assert.equal(byDate['2026-12-17'].length, 1);
ok('分类筛选：分组只保留所选类型，格子标题与项数随之变化');

// ---- 6. 选中日期逻辑（默认/保留/切换） ----
// 今天有数据 -> 默认今天
assert.equal(cal.calDefaultSelected('7d', '2026-12-16', '2026-12-23',
  { '2026-12-16': [ev('CPI', 3, 1)], '2026-12-17': [ev('x', 0, 1)] }), '2026-12-16');
// 今天无数据 -> 范围内第一个有事件日
assert.equal(cal.calDefaultSelected('7d', '2026-12-16', '2026-12-23',
  { '2026-12-18': [ev('x', 0, 1)], '2026-12-17': [ev('y', 0, 1)] }), '2026-12-17');
// 全无数据 -> 今天（空详情）
assert.equal(cal.calDefaultSelected('7d', '2026-12-16', '2026-12-23', {}), '2026-12-16');
// today 范围默认今天
assert.equal(cal.calDefaultSelected('today', '2026-12-16', '2026-12-16', {}), '2026-12-16');
// 用户已选：渐进到达新数据（含今天数据）仍保留用户选择
assert.equal(cal.calResolveSelected('2026-12-18', true, '7d', '2026-12-16', '2026-12-23',
  { '2026-12-16': [ev('CPI', 3, 1)], '2026-12-18': [ev('x', 0, 1)] }), '2026-12-18');
// 用户已选但不在新范围内 -> 回落默认
assert.equal(cal.calResolveSelected('2026-12-18', true, 'today', '2026-12-16', '2026-12-16', {}),
  '2026-12-16');
// 未手动选（切换范围/分类后重置）：按默认选中
assert.equal(cal.calResolveSelected('2026-12-18', false, '7d', '2026-12-16', '2026-12-23',
  { '2026-12-17': [ev('y', 0, 1)] }), '2026-12-17');
// 选中切换详情：不同日期详情内容随之变化
const d1 = cal.calDetailHTML('2026-12-16', [ev('CPI', 3, 100)]);
const d2 = cal.calDetailHTML('2026-12-17', [ev('新股申购', 0, 100, { type: 'ipo', date: '2026-12-17' })]);
assert.ok(d1.includes('CPI') && !d1.includes('新股申购'));
assert.ok(d2.includes('新股申购') && d2.includes('2026-12-17 周四'));
ok('选中逻辑：默认今天/首个有事件日、用户选择保留、越界与重置回落、切换日期详情随之变化');

// ---- 7. CSS：网格/格子/颜色变量/响应式/滚动条 ----
assert.ok(css.includes('--star-3:#cc0000') && css.includes('--star-2:#c99300') && css.includes('--star-1:#0057e7'),
  '浅色星级颜色：3星红 #cc0000 / 2星金黄 #c99300 / 1星蓝 #0057e7');
assert.ok(css.includes('--star-0:#96938a'), '0 星默认灰（浅色 #96938a）');
assert.ok(!css.includes('--star-0:var(--text)'), '0 星不用正文文字色变量');
assert.ok(!css.includes('#e11d48') && !css.includes('#d97706') && !css.includes('#ca8a04') && !css.includes('#cfccc2'),
  '旧玫红/琥珀/淡黄/灰色值已清除');
const darkBlock = css.slice(css.indexOf('html[data-theme="dark"]{'), css.indexOf('}', css.indexOf('html[data-theme="dark"]{')));
assert.ok(darkBlock.includes('--star-3:#ff3b30') && darkBlock.includes('--star-2:#ffd60a') && darkBlock.includes('--star-1:#4d9fff'),
  '深色主题星级颜色提亮：红 #ff3b30 / 黄 #ffd60a / 蓝 #4d9fff');
assert.ok(darkBlock.includes('--star-0:#76736a'), '深色 0 星默认灰 #76736a');
assert.ok(css.includes('.cal-dot{display:inline-block;width:8px;height:8px;border-radius:50%'), '圆点标记 8px 实心正圆');
assert.ok(!css.includes('.cal-bar') && !appSrc.includes('cal-bar'), '旧 cal-bar 类名已清除（改 cal-dot）');
assert.ok(!appSrc.includes('横线') && !css.includes('横线'), '日历文案/注释无“横线”字样');
assert.ok(css.includes('.cal-item{display:flex;align-items:center;gap:5px'), '格子圆点与标题垂直居中、间距克制');
assert.ok(css.includes('.cal-row .cal-title{display:flex;align-items:center;gap:6px'), '详情圆点与标题垂直居中');
assert.ok(css.includes('.cal-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr))'), '网格 7 列不溢出');
assert.ok(css.includes('min-height:118px'), '格子最小高度 118px');
assert.ok(css.includes('.cal-grid.range-30d .cal-cell{min-height:104px}'), '30d 格子略矮 104px');
assert.ok(css.includes('.cal-cell.selected{border-color:var(--accent)'), '选中格 accent 高亮');
assert.ok(css.includes('button.cal-cell{width:100%;cursor:pointer}'), '整格可点');
assert.ok(css.includes('.cal-scroll{max-height:560px;overflow-y:auto;'), '详情 max-height 560 内滚动');
assert.ok(css.includes('.cal-scroll::-webkit-scrollbar'), '详情在细滚动条选择器组内');
assert.ok(css.includes('@media (max-width:900px)') && css.includes('@media (max-width:600px)'), '响应式断点');
const narrow = css.slice(css.indexOf('@media (max-width:600px){\n  .cal-week'));
assert.ok(narrow.includes('min-height:64px'), '≤600px 格子最小高度 64px');
assert.ok(!css.includes('.stars{'), '旧星形文字样式已删除');
ok('CSS：星级变量双主题、7 列网格、格子高度/选中高亮、详情滚动与细滚动条、窄屏 64px');

console.log(`\ncalendar-grid: ${n} 项全部通过`);
