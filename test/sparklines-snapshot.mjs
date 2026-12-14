// 回归测试：自选迷你线 KV 快照未命中（2026-12-10 线上实测：18:30 cron 后
// getsparklines 仍现拉 8.7–11.5 秒，快照命中应 <1–2 秒）。
// 根因（2026-12-10 定位，见 test/sparklines-refresh-burst.mjs）：刷新旧实现
// 用单连接分片、并发 8，超出 Longbridge 官方 Quote API 上限「并发请求不超过
// 5 个」（open.longbridge.com/docs），超出的请求被上游快速拒绝；runBatch 的
// allSettled 把拒绝记为 ok:false，onChunk 又静默跳过且无重试，于是每片随机
// 丢约三分之一（实测 20/50、13/30、25/80、36/79）。
// 修复（src/actions.js + src/lb.js）：刷新复用现拉已验证的 wsCandlesticksBatch
// （默认并发 4，实测 50/50），每 50 只一片各调一次、写完即增量写 KV；跑完
// 再对仍空的符号延迟 1.2 秒重拉一次（与 fetchLiveSparklines 同款兜底）；
// 失败记日志不再静默；空快照不写。分片增量版 wsCandlesticksBatchChunked
// （并发 8）已删除。
// 验证：node test/sparklines-snapshot.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const actionsSrc = readFileSync(new URL('../src/actions.js', import.meta.url), 'utf8');
const lbSrc = readFileSync(new URL('../src/lb.js', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const sliceFn = (src, startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, '找不到 ' + startMarker);
  const e = src.indexOf(endMarker, s);
  assert.ok(e > s, '找不到 ' + endMarker);
  return src.slice(s, e);
};

// ---- 1. 静态：刷新复用现拉批量路径（默认并发 4）+ 增量写 + 重拉兜底 ----
assert.ok(!actionsSrc.includes('wsCandlesticksBatchChunked'), 'actions 不再引用分片增量版');
assert.ok(!lbSrc.includes('wsCandlesticksBatchChunked'), 'lb 不再导出分片增量版');
assert.ok(!actionsSrc.includes('concurrency: 8') && !lbSrc.includes('concurrency = 8'), '不再有并发 8');
const refreshSrc = sliceFn(actionsSrc, 'export async function refreshSparklinesSnapshot', '\nasync function getnews');
assert.ok(refreshSrc.includes('wsCandlesticksBatch(env, chunk, "day", 30)'), '每片复用现拉批量路径');
assert.ok(refreshSrc.includes('symbols.slice(i, i + 50)'), '每 50 只一片');
assert.ok(refreshSrc.includes('wsCandlesticksBatch(env, stillEmpty, "day", 30)'), '仍空的符号重拉一次');
assert.ok(refreshSrc.includes('await sleep(1200);'), '重拉前延迟 1.2 秒');
assert.ok(refreshSrc.includes('await writeSnapshot(); // 每片写完即增量写 KV'), '每片写完即增量写');
assert.ok(refreshSrc.includes('if (!Object.keys(points).length) return;'), '空快照不写');
assert.ok(refreshSrc.includes('refresh-sparklines chunk'), '失败记日志，不再静默');
assert.ok(refreshSrc.includes('refresh-sparklines retry'), '重拉失败也记日志');
const liveSrc = sliceFn(lbSrc, 'export async function wsCandlesticksBatch(env', '\n// 批量当日分时线。');
assert.ok(liveSrc.includes('{ concurrency = 4, paceMs = WS_PACE_MS }'), '现拉批量默认并发 4、节流 WS_PACE_MS');
assert.ok(liveSrc.includes('runBatch(c, symbols.map'), '现拉批量仍走 runBatch');
assert.ok(actionsSrc.includes('const SPARKS_SNAP_KEY = "cache:sparklines:watchlist";'), '快照键未变');
assert.ok(actionsSrc.includes('const SPARKS_SNAP_TTL = 1200;'), 'TTL 1200 未变');
ok('静态：刷新复用现拉批量（默认并发 4）+ 每片增量写 + 重拉兜底 + 失败记日志，分片版已删');

// ---- 2. 行为：抽真实 refreshSparklinesSnapshot 跑（依赖全部 stub） ----
const pickListSrc = sliceFn(actionsSrc, 'function pickList(data) {', '\n// 小数比率');
const snapSymbolSrc = sliceFn(actionsSrc, 'function snapSymbol(sym) {', '\n// 现拉 30 日收盘价');
const refreshCode = refreshSrc.replace(/^export /, '');
const SPARKS_SNAP_KEY = 'cache:sparklines:watchlist';
const SPARKS_SNAP_TTL = 1200;

function buildHarness({ failSymbols = new Set(), failOnceSymbols = new Set(), emptySymbols = new Set(), throwOnCall = -1, throwError = null, groupsOverride = null, seedSnapshot = null } = {}) {
  const kv = new Map();
  if (seedSnapshot) kv.set(SPARKS_SNAP_KEY, JSON.parse(JSON.stringify(seedSnapshot)));
  const kvPutCalls = [];
  const logs = [];
  const batchCalls = [];
  const sleepCalls = [];
  const callCounts = new Map();
  const groups = groupsOverride ?? [
    { securities: [...Array.from({ length: 50 }, (_, i) => 'S' + String(i + 1).padStart(3, '0')), '.HSI.HK'] },
    { securities: [...Array.from({ length: 28 }, (_, i) => 'S' + String(i + 51).padStart(3, '0')), 'S001', '.HSI.HK'] },
  ];
  const lbRest = async () => ({ groups });
  const kvPut = async (env, key, value, ttl) => {
    kvPutCalls.push({ key, points: Object.keys(value.points).length, ttl });
    kv.set(key, JSON.parse(JSON.stringify(value)));
  };
  const sleep = async (ms) => { sleepCalls.push(ms); };
  // 桩批量日 K：按真实 wsCandlesticksBatch 返回形状 {symbol, ok, error, candlesticks}。
  const wsCandlesticksBatch = async (env, symbols, period, count, opts) => {
    const callIdx = batchCalls.length;
    batchCalls.push({ symbols: [...symbols], period, count, concurrency: opts?.concurrency });
    if (throwError) throw throwError;
    if (throwOnCall === callIdx) throw new Error('ws_closed');
    return symbols.map((s) => {
      const seen = (callCounts.get(s) || 0) + 1;
      callCounts.set(s, seen);
      if (failSymbols.has(s) || (failOnceSymbols.has(s) && seen === 1)) {
        return { symbol: s, ok: false, error: { code: 'ws_status_3', message: '请求错误：rate limit' }, candlesticks: [] };
      }
      if (emptySymbols.has(s)) return { symbol: s, ok: true, error: null, candlesticks: [] }; // 上游确实无数据
      return { symbol: s, ok: true, error: null, candlesticks: [{ close: '100.5' }, { close: '101.25' }] };
    });
  };
  const factory = new Function('lbRest', 'wsCandlesticksBatch', 'kvPut', 'sleep',
    'SPARKS_SNAP_KEY', 'SPARKS_SNAP_TTL', 'console',
    pickListSrc + '\n' + snapSymbolSrc + '\n' + refreshCode + '\nreturn { refreshSparklinesSnapshot };');
  const { refreshSparklinesSnapshot } = factory(lbRest, wsCandlesticksBatch, kvPut, sleep,
    SPARKS_SNAP_KEY, SPARKS_SNAP_TTL, { log: (...a) => logs.push(a.join(' ')) });
  return { kv, kvPutCalls, logs, batchCalls, sleepCalls, refreshSparklinesSnapshot };
}

// 场景 A：79 只（78 + 归一化后的 HSI.HK，含重复项）全部成功
{
  const h = buildHarness();
  const r = await h.refreshSparklinesSnapshot({});
  assert.equal(h.batchCalls.length, 2, '两片各调一次批量（不再单连接分片）');
  assert.equal(h.batchCalls[0].symbols.length, 50, '第一片 50 只');
  assert.equal(h.batchCalls[1].symbols.length, 29, '第二片 29 只');
  assert.equal(h.batchCalls[0].concurrency, undefined, '不传并发，用默认 4');
  assert.equal(h.batchCalls[0].period, 'day', '日 K');
  assert.equal(h.batchCalls[0].count, 30, '30 根');
  assert.equal(h.sleepCalls.length, 0, '全部成功不重拉');
  assert.equal(h.kvPutCalls.length, 2, '两片各写一次 KV');
  assert.equal(h.kvPutCalls[0].points, 50, '第一片写完即有 50 只');
  assert.equal(h.kvPutCalls[1].points, 79, '第二片写完 79 只');
  assert.equal(h.kvPutCalls[0].key, SPARKS_SNAP_KEY, '键一致');
  assert.equal(h.kvPutCalls[0].ttl, SPARKS_SNAP_TTL, 'TTL 一致');
  assert.deepEqual(h.kv.get(SPARKS_SNAP_KEY).points['S001'], [100.5, 101.25], '收盘价点位正确');
  assert.deepEqual(r, { cached: 79, symbols: 79, writes: 2, at: r.at }, '返回 cached/symbols/writes');
  ok('场景 A：79 只两片各调一次批量，增量写 2 次，第一片写完即有 50 只');
}

// 场景 B：全部失败——不写空快照（重拉也全失败，不多写）
{
  const all = new Set([...Array.from({ length: 78 }, (_, i) => 'S' + String(i + 1).padStart(3, '0')), 'HSI.HK']);
  const h = buildHarness({ failSymbols: all });
  const r = await h.refreshSparklinesSnapshot({});
  assert.equal(r.cached, 0, '0 只成功');
  assert.equal(r.writes, 0, '0 次写');
  assert.equal(h.kvPutCalls.length, 0, '空快照不写，不覆盖旧快照');
  assert.equal(h.kv.has(SPARKS_SNAP_KEY), false, 'KV 无写入');
  assert.equal(h.batchCalls.length, 3, '两片 + 一次重拉');
  assert.equal(h.batchCalls[2].symbols.length, 79, '重拉只含仍空的 79 只');
  assert.deepEqual(h.sleepCalls, [1200], '重拉前延迟 1.2 秒');
  assert.ok(h.logs.some((l) => l.includes('refresh-sparklines chunk 1: 50/50')), '第一片失败记日志');
  assert.ok(h.logs.some((l) => l.includes('refresh-sparklines retry: 79/79')), '重拉失败记日志');
  ok('场景 B：全失败时不写空快照，重拉一次后仍不写');
}

// 场景 C：第二片拉取时连接断开——部分快照保留，错误上抛给 scheduled 记日志
{
  const h = buildHarness({ throwOnCall: 1 });
  await assert.rejects(() => h.refreshSparklinesSnapshot({}), /ws_closed/, '连接级失败上抛');
  assert.equal(h.kvPutCalls.length, 1, '第一片已写一次');
  assert.equal(Object.keys(h.kv.get(SPARKS_SNAP_KEY).points).length, 50, '部分快照 50 只保留');
  ok('场景 C：中途断开仍保留第一片 50 只快照');
}

// 场景 D：空自选——不建无用快照
{
  const h = buildHarness({ groupsOverride: [] });
  const r = await h.refreshSparklinesSnapshot({});
  assert.deepEqual(r, { cached: 0, symbols: 0, writes: 0, at: r.at }, '空自选返回 0');
  assert.equal(h.batchCalls.length, 0, '空自选不调批量');
  assert.equal(h.kvPutCalls.length, 0, '空自选不写 KV');
  ok('场景 D：空自选不写 KV');
}

// 场景 E：第一片 20 只首轮被拒（并发 8 旧病复现），重拉一次全部恢复
{
  const failOnce = new Set(Array.from({ length: 20 }, (_, i) => 'S' + String(i + 1).padStart(3, '0')));
  const h = buildHarness({ failOnceSymbols: failOnce });
  const r = await h.refreshSparklinesSnapshot({});
  assert.equal(h.batchCalls.length, 3, '两片 + 一次重拉');
  assert.deepEqual(h.batchCalls[2].symbols, [...failOnce], '重拉只含首轮失败的 20 只');
  assert.deepEqual(h.sleepCalls, [1200], '重拉前延迟 1.2 秒');
  assert.equal(h.kvPutCalls.length, 3, '写 3 次：片 1（30 只）、片 2（59 只）、重拉后（79 只）');
  assert.deepEqual(h.kvPutCalls.map((c) => c.points), [30, 59, 79], '每次写入点位数递增');
  assert.equal(Object.keys(h.kv.get(SPARKS_SNAP_KEY).points).length, 79, '最终快照 79 只全量');
  assert.deepEqual(r, { cached: 79, symbols: 79, writes: 3, at: r.at }, '返回 cached 79 / writes 3');
  assert.ok(h.logs.some((l) => l.includes('refresh-sparklines chunk 1: 20/50')), '首轮失败记日志');
  ok('场景 E：部分失败经一次重拉恢复，最终快照 79 只全量');
}

// 场景 F：5 只永久失败——重拉恢复不出，不多写，旧片点位保留
{
  const fail = new Set(['S001', 'S002', 'S003', 'S004', 'S005']);
  const h = buildHarness({ failSymbols: fail });
  const r = await h.refreshSparklinesSnapshot({});
  assert.equal(h.batchCalls.length, 3, '两片 + 一次重拉');
  assert.equal(h.kvPutCalls.length, 2, '重拉无恢复则不补写');
  assert.deepEqual(h.kvPutCalls.map((c) => c.points), [45, 74], '两次写入点位数');
  assert.equal(Object.keys(h.kv.get(SPARKS_SNAP_KEY).points).length, 74, '最终快照 74 只');
  assert.deepEqual(r, { cached: 74, symbols: 79, writes: 2, at: r.at }, '返回 cached 74 / writes 2');
  ok('场景 F：重拉无恢复时不补写，部分快照 74 只保留');
}

// 场景 G：第一片全失败——不写空快照，第二片仍写，重拉恢复第一片
{
  const failOnce = new Set(Array.from({ length: 50 }, (_, i) => 'S' + String(i + 1).padStart(3, '0')));
  const h = buildHarness({ failOnceSymbols: failOnce });
  const r = await h.refreshSparklinesSnapshot({});
  assert.equal(h.kvPutCalls.length, 2, '写 2 次：片 2（29 只）、重拉后（79 只）');
  assert.deepEqual(h.kvPutCalls.map((c) => c.points), [29, 79], '第一片全失败时不写空快照');
  assert.equal(Object.keys(h.kv.get(SPARKS_SNAP_KEY).points).length, 79, '最终快照 79 只全量');
  assert.deepEqual(r, { cached: 79, symbols: 79, writes: 2, at: r.at }, '返回 cached 79 / writes 2');
  ok('场景 G：首片全失败不写空快照，后片与重拉仍补全 79 只');
}

// 场景 H：上游确实无数据的符号（如 BTCUSD.HAS）——ok 但空线，重拉也空，不阻塞其余
{
  const h = buildHarness({
    groupsOverride: [
      { securities: ['BTCUSD.HAS', 'ETHUSD.HAS', 'S001', 'S002'] },
    ],
    emptySymbols: new Set(['BTCUSD.HAS', 'ETHUSD.HAS']),
  });
  const r = await h.refreshSparklinesSnapshot({});
  assert.equal(h.batchCalls.length, 2, '一片 + 一次重拉（只含两只空线符号）');
  assert.deepEqual(h.batchCalls[1].symbols, ['BTCUSD.HAS', 'ETHUSD.HAS'], '重拉只含无数据符号');
  assert.equal(h.kvPutCalls.length, 1, '只写一次（有点的 2 只）');
  assert.equal(Object.keys(h.kv.get(SPARKS_SNAP_KEY).points).length, 2, '快照只含有点位的 2 只');
  assert.deepEqual(r, { cached: 2, symbols: 4, writes: 1, at: r.at }, '返回 cached 2 / symbols 4');
  ok('场景 H：无数据符号不阻塞快照，其余符号正常缓存');
}

console.log(`全部通过（${n} 组断言）`);
