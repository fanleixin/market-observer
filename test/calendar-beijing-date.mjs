// 回归测试：财经日历“今天/未来 7 天/未来 30 天”按北京时间锚定（2026-12-12）。
// 背景：周六北京时间早上日历“今天”仍停在 2026-12-11，而“未来 7 天”里
// 2026-12-12 有数据。根因在前端：calDateRange 原用 new Date() + ymd()
// （dateStr 的 getFullYear/getMonth/getDate，即浏览器本地时区），设备在
// 美东时区时北京周六早上仍是美东周五；与顶栏时钟显示切换无关（时钟只
// 影响 tickClock 显示）。后端 todayStr/refreshDaily 本就是 Asia/Shanghai，
// 故前端日期与 cron 预热快照键错位。修复：前端新增 beijingYmd
// （Intl timeZone:'Asia/Shanghai'），calDateRange 三个范围一律用它。
// 验证：node test/calendar-beijing-date.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const actionsSrc = readFileSync(new URL('../src/actions.js', import.meta.url), 'utf8');
const indexSrc = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
const configSrc = readFileSync(new URL('../cloudflare.config.ts', import.meta.url), 'utf8');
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
const beijingSrc = extractFunction(appSrc, 'beijingYmd');
const calRangeSrc = extractFunction(appSrc, 'calDateRange');
const clockZoneSrc = extractFunction(appSrc, 'clockZone');
const tickClockSrc = extractFunction(appSrc, 'tickClock');

// ---- 0. 静态：锚定点与无关项 ----
assert.ok(beijingSrc.includes("timeZone: 'Asia/Shanghai'"), 'beijingYmd 显式 Asia/Shanghai');
assert.ok(calRangeSrc.includes('beijingYmd(base, 0)'), 'calDateRange 起始日用 beijingYmd');
assert.ok(calRangeSrc.includes('beijingYmd(base, 7)') && calRangeSrc.includes('beijingYmd(base, 30)'),
  'calDateRange 7d/30d 结束日用 beijingYmd');
assert.ok(!/clockZone|CLOCK_KEY|America\/New_York|\bymd\(|addDays\(/.test(calRangeSrc + beijingSrc),
  '日历日期不引用时钟切换/美东/本地 ymd/addDays');
assert.ok(tickClockSrc.includes("'America/New_York'") && tickClockSrc.includes("'Asia/Shanghai'"),
  '顶栏时钟双时区显示行为保持原样');
assert.ok(appSrc.includes("api('getfinancecalendar', { date, dateEnd, types: [type] }"),
  'loadCalendar 仍以 calDateRange 的 date/dateEnd 发请求');
ok('静态：前端日历锚定 Asia/Shanghai，与时钟切换解耦，时钟显示未动');

// 后端本就是北京时间：todayStr + refreshDaily 范围 + 快照键 + cron 时刻不变
const todayStrSrc = extractFunction(actionsSrc, 'todayStr');
assert.ok(todayStrSrc.includes('timeZone: "Asia/Shanghai"'), '后端 todayStr 为 Asia/Shanghai');
const refreshSrc = actionsSrc.slice(actionsSrc.indexOf('export async function refreshDaily(env) {'));
assert.ok(refreshSrc.includes('const date = todayStr(0);'), 'refreshDaily 起始日 todayStr(0)');
for (const off of [7, 0, 30]) assert.ok(refreshSrc.includes(`dateEnd: todayStr(${off})`), `refreshDaily 预热 todayStr(${off})`);
assert.ok(actionsSrc.includes('const CAL_CACHE_PREFIX = "cache:calendar:v2";'), '日历快照键前缀未变');
assert.ok(actionsSrc.includes('const cacheKey = `${CAL_CACHE_PREFIX}:${date}:${dateEnd}:${type}`;'),
  '快照键由请求 date/dateEnd 拼成（前端北京日期即与预热键对齐）');
assert.ok(indexSrc.includes('event.cron === "0 2 * * *"') && configSrc.includes('schedule: "0 2 * * *"'),
  'cron 触发时刻 02:00 UTC 未改');
ok('静态：后端 todayStr/refreshDaily/快照键/cron 时刻均已是北京锚定且未改');

// ---- 前端 harness：真实 beijingYmd + calDateRange + clockZone ----
const store = new Map();
const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
const CLOCK_KEY = 'stockboard-clock-zone';
let calRange = 'today';
const front = new Function('localStorage', 'CLOCK_KEY', 'getCalRange',
  `${clockZoneSrc}\n${beijingSrc}\nlet calRange;\n${calRangeSrc.replace('calRange ===', 'getCalRange() ===').replace('calRange ===', 'getCalRange() ===')}\nreturn { beijingYmd, calDateRange, clockZone };`
)(localStorage, CLOCK_KEY, () => calRange);
const rangeAt = (range, iso) => { calRange = range; return front.calDateRange(new Date(iso)); };
const etYmd = (iso) => new Intl.DateTimeFormat('en-CA',
  { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

// ---- a. 2026-12-12 周六 07:50 北京时间（美东仍 12-11 18:50）----
const satMorning = '2026-12-12T07:50:00+08:00';
assert.equal(etYmd(satMorning), '2026-12-11', '对照：该时刻美东日期确为 2026-12-11');
assert.deepEqual(rangeAt('today', satMorning), { date: '2026-12-12', dateEnd: '2026-12-12' });
assert.deepEqual(rangeAt('7d', satMorning), { date: '2026-12-12', dateEnd: '2026-12-19' });
assert.deepEqual(rangeAt('30d', satMorning), { date: '2026-12-12', dateEnd: '2027-01-11' });
ok('(a) 周六 07:50 北京时间：今天=2026-12-12，未来7天 12-12~12-19，未来30天 12-12~2027-01-11');

// ---- b. 跨日边界：北京时间 00:30，美东仍前一天 ----
const afterMidnight = '2026-12-13T00:30:00+08:00'; // 美东 2026-12-12 11:30
assert.equal(etYmd(afterMidnight), '2026-12-12', '对照：该时刻美东仍为 2026-12-12');
assert.deepEqual(rangeAt('today', afterMidnight), { date: '2026-12-13', dateEnd: '2026-12-13' });
assert.deepEqual(rangeAt('7d', afterMidnight), { date: '2026-12-13', dateEnd: '2026-12-20' });
// 北京午夜前后一分钟
assert.equal(rangeAt('today', '2026-12-12T23:59:00+08:00').date, '2026-12-12');
assert.equal(rangeAt('today', '2026-12-13T00:00:00+08:00').date, '2026-12-13');
// 跨年偏移
assert.equal(front.beijingYmd(new Date('2026-12-31T12:00:00+08:00'), 1), '2027-01-01');
ok('(b) 跨日边界：北京 00:30（美东前一天）今天=北京日期；午夜前后/跨年偏移正确');

// ---- c. 后端 todayStr 在同一时刻与前端对齐 ----
const backendTodayStr = (iso) => {
  const fixed = Date.parse(iso);
  class FakeDate extends Date { static now() { return fixed; } }
  return new Function('Date', 'Intl', `${todayStrSrc}\nreturn todayStr;`)(FakeDate, Intl);
};
for (const iso of [satMorning, afterMidnight]) {
  const todayStr = backendTodayStr(iso);
  assert.equal(todayStr(0), rangeAt('today', iso).date, `todayStr(0) 与前端今天对齐 @${iso}`);
  assert.equal(todayStr(7), rangeAt('7d', iso).dateEnd, `todayStr(7) 与前端 7d 结束对齐 @${iso}`);
  assert.equal(todayStr(30), rangeAt('30d', iso).dateEnd, `todayStr(30) 与前端 30d 结束对齐 @${iso}`);
}
ok('(c) 后端 todayStr(0/7/30) 与前端三范围在周六早上/跨日边界逐一对齐（快照键一致）');

// ---- d. 顶栏时钟切换不影响日历锚定 ----
for (const zone of ['us', 'beijing']) {
  store.set(CLOCK_KEY, zone);
  assert.equal(front.clockZone(), zone);
  assert.deepEqual(rangeAt('today', satMorning), { date: '2026-12-12', dateEnd: '2026-12-12' },
    `时钟=${zone} 时今天仍为 2026-12-12`);
  assert.deepEqual(rangeAt('7d', afterMidnight), { date: '2026-12-13', dateEnd: '2026-12-20' },
    `时钟=${zone} 时跨日边界仍按北京时间`);
}
store.delete(CLOCK_KEY);
assert.equal(rangeAt('today', satMorning).date, '2026-12-12', '时钟未设置（默认北京）同样锚定');
ok('(d) 时钟切美东/北京/未设置，日历日期锚定不变');

console.log(`\ncalendar-beijing-date: ${n} 项全部通过`);
