// 回归测试：日历 KV 快照投毒修复（2026-12-11 线上实测：09:35 快照还好，
// 11:00 已被污染——7d 财报/并购快照 total=0、stale=true，12-11 当天
// 财报 258→192，7d 总量 1089→853）。
// 投毒点：fetchCalendarType 末尾无条件写快照；上游一次“成功但为空”
// （HTTP 200、code:0、list:[]）就把 groups=[]、total=0 覆盖好快照并重置 TTL。
// 修复（src/actions.js）：① 写守卫——新结果 0 条而旧快照 >0 条时跳过写入、
// 返回旧快照；新旧皆空允许写；新结果非空正常写；某组 count>0 但取回 0 条
// 视为拉取不完整，同样不写。② 读守卫——空快照只在写入后 10 分钟新鲜窗口
// 内算命中，超出窗口视为未命中、迫使现拉自愈。③ refreshDaily 每类型记
// 一行日志，cached 只计真正写入，投毒信号记 WARNING。④ cron 24 任务按
// 范围串行、每范围最多 4 并发。
// 2026-12-14 残缺快照修复扩充：写守卫防缩水（新<旧80%且旧<12h 保留旧、
// guard=shrink，旧超 12h 放行）、完整性收紧（组取回明显小于 count、追取
// 批次为空、分页提前终止均 incomplete 不写）、非空快照超 1h 复核现拉、
// 现拉失败回退旧快照。
// 验证：node test/calendar-snapshot.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const actionsSrc = readFileSync(new URL('../src/actions.js', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const sliceFn = (src, startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, '找不到 ' + startMarker);
  const e = endMarker ? src.indexOf(endMarker, s) : src.length;
  assert.ok(e > s, '找不到 ' + endMarker);
  return src.slice(s, e);
};

// ---- 0. 静态：键/TTL 未变，守卫与可观测性代码就位 ----
assert.ok(actionsSrc.includes('const CAL_CACHE_PREFIX = "cache:calendar:v2";'), '快照键未变');
assert.ok(actionsSrc.includes('const CAL_CACHE_TTL = 86400;'), 'TTL 86400 未变');
assert.ok(actionsSrc.includes('const CAL_EMPTY_SNAPSHOT_FRESH_MS = 10 * 60 * 1000;'), '空快照新鲜窗口 10 分钟常量');
assert.ok(actionsSrc.includes('const CAL_NONEMPTY_RECHECK_MS = 60 * 60 * 1000;'), '非空快照复核窗口 1 小时常量');
assert.ok(actionsSrc.includes('const CAL_SHRINK_RATIO = 0.8;'), '防缩水比例 80% 常量');
assert.ok(actionsSrc.includes('const CAL_SHRINK_GUARD_MS = 12 * 60 * 60 * 1000;'), '防缩水旧快照年龄上限 12 小时常量');
const calSrc = sliceFn(actionsSrc, 'const EVENT_TYPE_ALIAS', '\nasync function getfinancecalendar');
assert.ok(calSrc.includes('CAL_EMPTY_SNAPSHOT_FRESH_MS'), '读守卫引用新鲜窗口常量');
assert.ok(calSrc.includes('const oldSnap = await kvGet(env, cacheKey);'), '写守卫用原始 KV 读值（不用 readCache）');
assert.ok(calSrc.includes('if (incomplete || (newEvents === 0 && oldTotal > 0) || shrink)'), '写守卫：空结果/不完整/缩水不覆盖好快照');
assert.ok(calSrc.includes('g.events.length < cnt * 0.9 && cnt - g.events.length > 2'), '不完整判定：组取回 < count 的 90% 且差值 >2');
assert.ok(calSrc.includes('chaseEmpty') && calSrc.includes('paginationIncomplete'), '不完整判定含追取批次为空与分页提前终止');
assert.ok(calSrc.includes('newEvents < oldEvents * CAL_SHRINK_RATIO'), '防缩水判定：新事件总数 < 旧快照 80%');
assert.ok(calSrc.includes('ageMs > CAL_NONEMPTY_RECHECK_MS'), '读守卫：非空快照超 1h 复核现拉');
assert.ok(calSrc.includes('calendar guard shrink'), 'shrink 记日志（fetchCalendarType 层，读路径可见）');
const refreshSrc = sliceFn(actionsSrc, 'export async function refreshDaily(env) {', null);
assert.ok(refreshSrc.includes('written=${!!r.written}'), 'refreshDaily 每类型记 total/groups/written');
assert.ok(refreshSrc.includes('refreshdaily calendar WARNING'), '投毒信号记 WARNING 日志');
assert.ok(refreshSrc.includes('if (r.written) cached++;'), 'cached 只计真正写入');
assert.ok(refreshSrc.includes('r.guard === "shrink"'), 'refreshDaily 有 shrink WARNING 分支');
assert.ok(refreshSrc.includes('runLimited(CAL_TYPES.map'), 'cron 按范围串行、每范围限并发');
assert.ok(refreshSrc.includes('}), 4);'), '每范围最多 4 并发');
ok('静态：键/TTL 未变，写守卫（含防缩水）+ 读守卫（含 1h 复核）+ 日志 + 限并发代码就位');

// ---- 假上游 / 假 KV  harness ----
const CAL_TYPES = ["report", "dividend", "split", "ipo", "macrodata", "closed", "meeting", "merge"];
const todaySrc = sliceFn(actionsSrc, 'function todayStr(daysOffset = 0) {', '\nfunction currencyFor');
const snapKey = (date, dateEnd, type) => `cache:calendar:v2:${date}:${dateEnd}:${type}`;
// 已映射事件（快照里存的形状）
const mappedEvent = (i, type) => ({
  content: `${type}事件${i}`, currency: '', datetime: String(1765401600 + i),
  id: `${type}-${i}`, kv: [], market: 'HK', name: '腾讯控股', star: '',
  symbol: '700.HK', type,
});
// 上游原始事件
const rawEvent = (i, type) => ({
  content: `${type}事件${i}`, id: `${type}-${i}`, symbol: '700.HK',
  counter_name: '腾讯控股', event_type: type === 'report' ? 'financial' : type,
  datetime: 1765401600 + i, market: 'HK', star: '',
});
const goodSnapshot = (type, date, count, ageMs = 0) => ({
  groups: [{ date, events: Array.from({ length: count }, (_, i) => mappedEvent(i + 1, type)) }],
  total: count, cachedAt: new Date(Date.now() - ageMs).toISOString(),
});
const poisonedSnapshot = (ageMs) => ({ groups: [], total: 0, cachedAt: new Date(Date.now() - ageMs).toISOString() });

function buildHarness({ upstream = {}, seed = {} } = {}) {
  const kv = new Map();
  for (const [k, v] of Object.entries(seed)) kv.set(k, JSON.parse(JSON.stringify(v)));
  const kvPutCalls = [];
  const logs = [];
  let lbCalls = 0;
  // upstream[type]: 'empty' | 'incomplete' | { count } | fn(type, query) -> 上游响应
  const lbRest = async (env, method, path, opts) => {
    lbCalls++;
    if (path.includes('market_temperature')) return {};
    const q = new URLSearchParams(opts?.query || '');
    const type = q.get('types');
    const behavior = upstream[type] ?? 'empty';
    if (typeof behavior === 'function') return behavior(type, q);
    if (behavior === 'empty') return { list: [] };
    if (behavior === 'incomplete') return { list: [{ date: q.get('date'), count: 5, infos: [] }] };
    const count = behavior.count ?? behavior;
    return { list: [{ date: q.get('date'), count, infos: Array.from({ length: count }, (_, i) => rawEvent(i + 1, type)) }] };
  };
  const kvGet = async (env, key) => {
    const v = kv.get(key);
    return v ? JSON.parse(JSON.stringify(v)) : null;
  };
  const kvPut = async (env, key, value, ttl) => {
    kvPutCalls.push({ key, total: value.total, groups: (value.groups || []).length, ttl });
    kv.set(key, JSON.parse(JSON.stringify(value)));
  };
  const factory = new Function('lbRest', 'kvGet', 'kvPut', 'console',
    'const CAL_TYPES = ["report", "dividend", "split", "ipo", "macrodata", "closed", "meeting", "merge"];\n' +
    todaySrc + '\n' + calSrc + '\n' + refreshSrc.replace(/^export /, '') +
    '\nreturn { fetchCalendarType, refreshDaily, todayStr };');
  const fns = factory(lbRest, kvGet, kvPut, { log: (...a) => logs.push(a.join(' ')) });
  return { kv, kvPutCalls, logs, get lbCalls() { return lbCalls; }, ...fns };
}

// ---- (a) 上游“成功但为空”不覆盖好快照（cron forceRefresh 路径） ----
{
  const h = buildHarness({
    upstream: { report: 'empty' },
    seed: { [snapKey('2026-12-11', '2026-12-18', 'report')]: goodSnapshot('report', '2026-12-11', 60, 3600e3) },
  });
  const r = await h.fetchCalendarType({}, '2026-12-11', '2026-12-18', 'report', { forceRefresh: true });
  assert.equal(h.lbCalls, 1, '现拉一次（forceRefresh 绕过读缓存）');
  assert.equal(h.kvPutCalls.length, 0, '0 次写入，好快照未被覆盖');
  assert.equal(h.kv.get(snapKey('2026-12-11', '2026-12-18', 'report')).total, 60, 'KV 里好快照 total 仍为 60');
  assert.equal(h.kv.get(snapKey('2026-12-11', '2026-12-18', 'report')).groups[0].events.length, 60, 'KV 里 60 条事件保留');
  assert.equal(r.total, 60, '返回旧快照 total 60');
  assert.equal(r.groups[0].events.length, 60, '返回旧快照 60 条事件');
  assert.equal(r.stale, true, '返回 stale=true');
  assert.equal(r.written, false, 'written=false');
  assert.equal(r.guard, 'empty', 'guard=empty');
  ok('(a) 上游成功但为空不覆盖好快照：返回旧 60 条，0 次写入');
}

// ---- (b) 被毒化的空快照触发重拉并恢复（财报 60 + 并购 6） ----
{
  const h = buildHarness({
    upstream: { report: { count: 60 }, merge: { count: 6 } },
    seed: {
      [snapKey('2026-12-11', '2026-12-18', 'report')]: poisonedSnapshot(3 * 3600e3),
      [snapKey('2026-12-11', '2026-12-18', 'merge')]: poisonedSnapshot(3 * 3600e3),
    },
  });
  const r1 = await h.fetchCalendarType({}, '2026-12-11', '2026-12-18', 'report');
  assert.equal(h.lbCalls, 1, '过期空快照视为未命中，现拉一次');
  assert.equal(h.kvPutCalls.length, 1, '重拉成功后写回快照');
  assert.equal(h.kv.get(snapKey('2026-12-11', '2026-12-18', 'report')).total, 60, '财报快照恢复到 total 60');
  assert.equal(r1.total, 60, '本次返回 60 条');
  assert.equal(r1.written, true, 'written=true（恢复路径正常写）');
  const r2 = await h.fetchCalendarType({}, '2026-12-11', '2026-12-18', 'report');
  assert.equal(h.lbCalls, 1, '再次读取命中已恢复的快照，不再现拉');
  assert.equal(r2.total, 60, '再次读取返回恢复后的 60 条');
  assert.equal(r2.stale, true, '快照命中 stale=true');
  const m1 = await h.fetchCalendarType({}, '2026-12-11', '2026-12-18', 'merge');
  assert.equal(h.kv.get(snapKey('2026-12-11', '2026-12-18', 'merge')).total, 6, '并购快照恢复到 total 6');
  assert.equal(m1.total, 6, '并购本次返回 6 条');
  assert.equal(h.lbCalls, 2, '财报 + 并购共现拉 2 次');
  ok('(b) 毒化空快照自愈：财报恢复 60 条、并购恢复 6 条，再读命中缓存不再现拉');
}

// ---- (c) 合法 0：无旧快照时空结果可写；新鲜空快照窗口内命中、不反复现拉；过期后重拉 ----
{
  const h = buildHarness({ upstream: { split: 'empty' } });
  const r1 = await h.fetchCalendarType({}, '2026-12-11', '2026-12-18', 'split');
  assert.equal(h.lbCalls, 1, '首次现拉一次');
  assert.equal(h.kvPutCalls.length, 1, '新旧皆空，允许写一次');
  assert.equal(h.kv.get(snapKey('2026-12-11', '2026-12-18', 'split')).total, 0, '写入 total 0 的合法空快照');
  assert.equal(r1.total, 0, '返回 total 0');
  assert.equal(r1.written, true, 'written=true');
  const r2 = await h.fetchCalendarType({}, '2026-12-11', '2026-12-18', 'split');
  assert.equal(h.lbCalls, 1, '新鲜空快照窗口内命中，不再现拉');
  assert.equal(r2.total, 0, '窗口内返回 total 0');
  assert.equal(r2.stale, true, '窗口内命中 stale=true');
  const r3 = await h.fetchCalendarType({}, '2026-12-11', '2026-12-18', 'split');
  assert.equal(h.lbCalls, 1, '第三次读仍命中，不现拉');
  // 把空快照老化到窗口外（11 分钟前），应再次现拉并写回、刷新 cachedAt
  const aged = h.kv.get(snapKey('2026-12-11', '2026-12-18', 'split'));
  aged.cachedAt = new Date(Date.now() - 11 * 60e3).toISOString();
  h.kv.set(snapKey('2026-12-11', '2026-12-18', 'split'), aged);
  const r4 = await h.fetchCalendarType({}, '2026-12-11', '2026-12-18', 'split');
  assert.equal(h.lbCalls, 2, '窗口外空快照视为未命中，再次现拉');
  assert.equal(h.kvPutCalls.length, 2, '重拉仍为空时按新旧皆空写回');
  assert.equal(r4.total, 0, '重拉仍为空，返回 total 0');
  assert.ok(Date.now() - Date.parse(h.kv.get(snapKey('2026-12-11', '2026-12-18', 'split')).cachedAt) < 60e3, '写回后 cachedAt 已刷新');
  ok('(c) 合法 0：无旧快照可写；新鲜空快照窗口内 3 次读只现拉 1 次；过期后重拉写回');
}

// ---- (d) 拉取不完整（某组 count>0 但取回 0 条）不覆盖好快照 ----
{
  const h = buildHarness({
    upstream: { report: 'incomplete' },
    seed: { [snapKey('2026-12-11', '2026-12-18', 'report')]: goodSnapshot('report', '2026-12-11', 60, 3600e3) },
  });
  const r = await h.fetchCalendarType({}, '2026-12-11', '2026-12-18', 'report', { forceRefresh: true });
  assert.equal(h.lbCalls, 2, '首批 + 一次 offset 追取');
  assert.equal(h.kvPutCalls.length, 0, '不完整拉取 0 次写入');
  assert.equal(h.kv.get(snapKey('2026-12-11', '2026-12-18', 'report')).total, 60, '好快照 total 仍为 60');
  assert.equal(r.total, 60, '返回旧快照 total 60');
  assert.equal(r.stale, true, '返回 stale=true');
  assert.equal(r.guard, 'incomplete', 'guard=incomplete');
  assert.equal(r.written, false, 'written=false');
  ok('(d) 拉取不完整（count=5 取回 0 条）不覆盖好快照，返回旧 60 条');
}

// ---- (e) refreshDaily：每类型日志 + cached 只计真正写入 + 投毒 WARNING ----
{
  const h = buildHarness({
    upstream: { report: 'empty', merge: { count: 6 } },
    seed: {},
  });
  const d0 = h.todayStr(0), d7 = h.todayStr(7), d30 = h.todayStr(30);
  // 三个范围的财报好快照（total 60）预置为“将被毒化”的目标
  for (const dateEnd of [d7, d0, d30]) {
    h.kv.set(snapKey(d0, dateEnd, 'report'), goodSnapshot('report', d0, 60, 3600e3));
  }
  const r = await h.refreshDaily({});
  const calLogs = h.logs.filter((l) => l.startsWith('refreshdaily calendar ') && !l.includes('WARNING'));
  assert.equal(calLogs.length, 24, '24 个类型/范围各记一行');
  assert.ok(calLogs.every((l) => /total=\d+ groups=\d+ written=(true|false)/.test(l)), '每行含 total/groups/written');
  const warnLogs = h.logs.filter((l) => l.includes('WARNING'));
  assert.equal(warnLogs.length, 3, '3 个范围的财报各记一条投毒 WARNING');
  assert.ok(warnLogs.every((l) => l.includes('report') && l.includes('old snapshot total=60')), 'WARNING 含类型与旧 total=60');
  // 写入：24 日历 - 3 被守卫跳过 + 2 市场温度 = 23
  assert.equal(r.cached, 23, 'cached=23（21 日历写入 + 2 市场温度）');
  assert.equal(h.kvPutCalls.filter((c) => c.key.startsWith('cache:calendar:v2')).length, 21, '日历 KV 实际写 21 次');
  for (const dateEnd of [d7, d0, d30]) {
    assert.equal(h.kv.get(snapKey(d0, dateEnd, 'report')).total, 60, `财报 ${d0}~${dateEnd} 好快照保留 60`);
    assert.equal(h.kv.get(snapKey(d0, dateEnd, 'merge')).total, 6, `并购 ${d0}~${dateEnd} 快照写入 6`);
  }
  assert.ok(calLogs.some((l) => l.includes('report') && l.includes('total=60') && l.includes('written=false')), '财报日志行 total=60 written=false');
  ok('(e) refreshDaily：24 行日志 + 3 条投毒 WARNING + cached=23（跳过 3 次毒化写入）');
}

// ---- (f) 防缩水：完整快照后上游残缺（缩水 >20%）保留旧快照，guard=shrink ----
{
  const h = buildHarness({
    // 上游只返回 30 条（旧 100 条的 30%，模拟未来日期分红被截断）
    upstream: { dividend: { count: 30 } },
    seed: { [snapKey('2026-12-14', '2026-12-21', 'dividend')]: goodSnapshot('dividend', '2026-12-14', 100, 3600e3) },
  });
  const r = await h.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'dividend', { forceRefresh: true });
  assert.equal(h.kvPutCalls.length, 0, '缩水结果 0 次写入');
  assert.equal(h.kv.get(snapKey('2026-12-14', '2026-12-21', 'dividend')).total, 100, 'KV 好快照 total 仍为 100');
  assert.equal(r.total, 100, '返回旧快照 total 100');
  assert.equal(r.groups[0].events.length, 100, '返回旧快照 100 条');
  assert.equal(r.guard, 'shrink', 'guard=shrink');
  assert.equal(r.written, false, 'written=false');
  assert.equal(r.stale, true, 'stale=true');
  assert.equal(r.newEvents, 30, 'newEvents=30 供日志');
  assert.ok(h.logs.some((l) => l.includes('calendar guard shrink dividend')), '记 shrink 日志');
  // 恰好 80% 不算缩水（边界放行）：新 80 条正常写
  const h2 = buildHarness({
    upstream: { dividend: { count: 80 } },
    seed: { [snapKey('2026-12-14', '2026-12-21', 'dividend')]: goodSnapshot('dividend', '2026-12-14', 100, 3600e3) },
  });
  const r2 = await h2.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'dividend', { forceRefresh: true });
  assert.equal(r2.written, true, '恰好 80% 放行写入');
  assert.equal(h2.kv.get(snapKey('2026-12-14', '2026-12-21', 'dividend')).total, 80, '快照更新为 80');
  ok('(f) 防缩水：新 30/旧 100 保留旧快照 guard=shrink 记日志；恰好 80% 放行');
}

// ---- (g) 旧快照超 12h：缩水放行（真实变化不被永久挡住） ----
{
  const h = buildHarness({
    upstream: { dividend: { count: 30 } },
    seed: { [snapKey('2026-12-14', '2026-12-21', 'dividend')]: goodSnapshot('dividend', '2026-12-14', 100, 13 * 3600e3) },
  });
  const r = await h.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'dividend', { forceRefresh: true });
  assert.equal(r.written, true, '旧快照 13h，缩水放行写入');
  assert.equal(r.guard, null, 'guard=null');
  assert.equal(h.kv.get(snapKey('2026-12-14', '2026-12-21', 'dividend')).total, 30, '快照更新为 30');
  assert.equal(r.total, 30, '返回新结果 30');
  ok('(g) 旧快照超 12h 缩水放行：写入新 30 条');
}

// ---- (h) 组取回明显小于 count -> incomplete 不写；count ±1 膨胀容忍 ----
{
  // count=100 但首批只给 50 条、追取也只补 10 条（共 60 < 90 且差 40）
  const h = buildHarness({
    upstream: { dividend: (type, q) => {
      const off = Number(q.get('offset') || 0);
      const n = off === 0 ? 50 : 10;
      return { list: [{ date: q.get('date'), count: 100, infos: Array.from({ length: n }, (_, i) => rawEvent(off + i + 1, type)) }] };
    } },
    seed: { [snapKey('2026-12-14', '2026-12-21', 'dividend')]: goodSnapshot('dividend', '2026-12-14', 100, 3600e3) },
  });
  const r = await h.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'dividend', { forceRefresh: true });
  assert.equal(r.guard, 'incomplete', '组取回 60/count 100 判 incomplete');
  assert.equal(h.kvPutCalls.length, 0, 'incomplete 0 次写入');
  assert.equal(r.total, 100, '返回旧快照 100');
  // 追取批次为空：count=300 首批 100，offset 追取全空 -> incomplete
  const h2 = buildHarness({
    upstream: { dividend: (type, q) => {
      const off = Number(q.get('offset') || 0);
      return { list: [{ date: q.get('date'), count: 300, infos: off === 0 ? Array.from({ length: 100 }, (_, i) => rawEvent(i + 1, type)) : [] }] };
    } },
  });
  const r2 = await h2.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'dividend');
  assert.equal(r2.guard, 'incomplete', '追取批次为空判 incomplete');
  assert.equal(h2.kvPutCalls.length, 0, '追取为空不写快照（无旧快照返回本次数据）');
  assert.equal(r2.groups[0].events.length, 100, '无好快照时返回本次取回的 100 条');
  // count 膨胀 +1：count=101 实有 100，追取 offset=100 为空 -> 容忍，正常写
  const h3 = buildHarness({
    upstream: { dividend: (type, q) => {
      const off = Number(q.get('offset') || 0);
      return { list: [{ date: q.get('date'), count: 101, infos: off === 0 ? Array.from({ length: 100 }, (_, i) => rawEvent(i + 1, type)) : [] }] };
    } },
  });
  const r3 = await h3.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'dividend');
  assert.equal(r3.written, true, 'count=101 实取 100 容忍写入');
  assert.equal(h3.kv.get(snapKey('2026-12-14', '2026-12-21', 'dividend')).groups[0].events.length, 100, '快照 100 条');
  // 分页 next_date 未推进：声称有下一页却指回当前页 -> incomplete 不写
  const h4 = buildHarness({
    upstream: { dividend: (type, q) => ({ list: [{ date: q.get('date'), count: 5, infos: Array.from({ length: 5 }, (_, i) => rawEvent(i + 1, type)) }], next_date: q.get('date') }) },
  });
  const r4 = await h4.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'dividend');
  assert.equal(r4.guard, 'incomplete', 'next_date 未推进判 incomplete');
  assert.equal(h4.kvPutCalls.length, 0, '分页提前终止不写快照');
  ok('(h) 完整性收紧：组取回 60/100、追取为空、next_date 未推进均 incomplete 不写；count+1 膨胀容忍写入');
}

// ---- (i) 非空快照超 1h 复核现拉；现拉失败/被守卫拦截回退旧快照 ----
{
  // 快照 2h 前 60 条，上游现返回 70 条 -> 复核现拉并更新
  const h = buildHarness({
    upstream: { report: { count: 70 } },
    seed: { [snapKey('2026-12-14', '2026-12-21', 'report')]: goodSnapshot('report', '2026-12-14', 60, 2 * 3600e3) },
  });
  const r = await h.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'report');
  assert.equal(h.lbCalls, 1, '非空快照超 1h 触发复核现拉');
  assert.equal(r.total, 70, '返回复核后的 70 条');
  assert.equal(r.written, true, '复核结果写入快照');
  assert.equal(h.kv.get(snapKey('2026-12-14', '2026-12-21', 'report')).total, 70, 'KV 更新为 70');
  const rAgain = await h.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'report');
  assert.equal(h.lbCalls, 1, '复核后 1h 内再读命中，不重复现拉');
  assert.equal(rAgain.total, 70, '再读返回 70');
  // 1h 内非空快照直接命中（不现拉）
  const hFresh = buildHarness({
    upstream: { report: { count: 70 } },
    seed: { [snapKey('2026-12-14', '2026-12-21', 'report')]: goodSnapshot('report', '2026-12-14', 60, 30 * 60e3) },
  });
  const rFresh = await hFresh.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'report');
  assert.equal(hFresh.lbCalls, 0, '30 分钟快照命中，不现拉');
  assert.equal(rFresh.total, 60, '返回快照 60');
  // 复核现拉失败（上游抛错）-> 回退旧快照，不报错
  const hFail = buildHarness({
    upstream: { report: () => { throw new Error('upstream 503'); } },
    seed: { [snapKey('2026-12-14', '2026-12-21', 'report')]: goodSnapshot('report', '2026-12-14', 60, 2 * 3600e3) },
  });
  const rFail = await hFail.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'report');
  assert.equal(hFail.lbCalls, 1, '复核现拉尝试一次');
  assert.equal(rFail.total, 60, '现拉失败回退旧快照 60，不抛错');
  assert.equal(rFail.stale, true, '回退 stale=true');
  assert.equal(hFail.kvPutCalls.length, 0, '失败不写快照');
  // 复核现拉被防缩水拦截 -> 回退旧快照（残缺上游不污染、用户看到旧完整数据）
  const hShrink = buildHarness({
    upstream: { dividend: { count: 30 } },
    seed: { [snapKey('2026-12-14', '2026-12-21', 'dividend')]: goodSnapshot('dividend', '2026-12-14', 100, 2 * 3600e3) },
  });
  const rShrink = await hShrink.fetchCalendarType({}, '2026-12-14', '2026-12-21', 'dividend');
  assert.equal(rShrink.guard, 'shrink', '复核现拉残缺被防缩水拦截');
  assert.equal(rShrink.total, 100, '回退旧快照 100');
  assert.equal(hShrink.kv.get(snapKey('2026-12-14', '2026-12-21', 'dividend')).total, 100, 'KV 仍为完整 100');
  ok('(i) 非空快照超 1h 复核现拉更新；1h 内命中；现拉失败/缩水拦截均回退旧快照不报错');
}

console.log(`全部通过（${n} 组断言）`);
