// 诊断接口测试：POST /api/refresh-sparklines 手动刷新 + GET /api/sparklines-snapshot-status。
// 覆盖 onChunkDone 插桩回调、返回值形状回归、全失败/中途断开/重拉恢复、状态查询四路、
// 路由分发与回归静态检查。风格与 test/sparklines-snapshot.mjs 一致：
// node:assert/strict + 源码切片 + new Function 抽真实函数跑 stub 依赖，直跑。
// 根因备注：刷新已改走现拉已验证的 wsCandlesticksBatch（默认并发 4），每 50 只
// 一片各调一次，仍空的符号延迟 1.2 秒重拉一次；并发 8 的分片增量版已删除，
// 详见 test/sparklines-refresh-burst.mjs。
// 验证：node test/sparklines-diagnostics.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const actionsSrc = readFileSync(new URL('../src/actions.js', import.meta.url), 'utf8');
const indexSrc = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
const configSrc = readFileSync(new URL('../cloudflare.config.ts', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const sliceFn = (src, startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, '找不到 ' + startMarker);
  if (endMarker == null) return src.slice(s);
  const e = src.indexOf(endMarker, s);
  assert.ok(e > s, '找不到 ' + endMarker);
  return src.slice(s, e);
};

// LbError 同款 stub（src/lb.js）：code/message/status 原样透传用。
class LbError extends Error {
  constructor(code, message, status = 502) {
    super(message || String(code));
    this.code = code; this.status = status;
  }
}

// ---- 共享：抽真实 refreshSparklinesSnapshot（与旧测试同款 harness，
//      桩 wsCandlesticksBatch + sleep；加 onChunkDone 透传、立即抛错、
//      首轮失败后重拉恢复、预置旧快照四个选项） ----
const pickListSrc = sliceFn(actionsSrc, 'function pickList(data) {', '\n// 小数比率');
const snapSymbolSrc = sliceFn(actionsSrc, 'function snapSymbol(sym) {', '\n// 现拉 30 日收盘价');
const refreshSrc = sliceFn(actionsSrc, 'export async function refreshSparklinesSnapshot', '\nasync function getnews');
const refreshCode = refreshSrc.replace(/^export /, '');
const SPARKS_SNAP_KEY = 'cache:sparklines:watchlist';
const SPARKS_SNAP_TTL = 1200;

function buildRefreshHarness({ failSymbols = new Set(), failOnceSymbols = new Set(), throwOnCall = -1, throwError = null, groupsOverride = null, seedSnapshot = null } = {}) {
  const kv = new Map();
  if (seedSnapshot) kv.set(SPARKS_SNAP_KEY, JSON.parse(JSON.stringify(seedSnapshot)));
  const kvPutCalls = [];
  const logs = [];
  const batchCalls = [];
  const sleepCalls = [];
  const callCounts = new Map();
  const groups = groupsOverride ?? [
    { securities: [...Array.from({ length: 50 }, (_, i) => 'S' + String(i + 1).padStart(3, '0'))] },
    { securities: [...Array.from({ length: 29 }, (_, i) => 'S' + String(i + 51).padStart(3, '0'))] },
  ];
  const lbRest = async () => ({ groups });
  const kvPut = async (env, key, value, ttl) => {
    kvPutCalls.push({ key, points: Object.keys(value.points).length, ttl });
    kv.set(key, JSON.parse(JSON.stringify(value)));
  };
  const sleep = async (ms) => { sleepCalls.push(ms); };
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

// ---- 1. 手动刷新成功路：onChunkDone 每片各调一次，数值正确 ----
{
  const h = buildRefreshHarness();
  const chunks = [];
  const r = await h.refreshSparklinesSnapshot({}, (c) => { chunks.push({ ...c }); });
  assert.equal(chunks.length, 2, '两片各调一次 onChunkDone');
  assert.deepEqual(chunks[0], { size: 50, cached: 50, totalCached: 50, writes: 1 }, '第一片 50 只');
  assert.deepEqual(chunks[1], { size: 29, cached: 29, totalCached: 79, writes: 2 }, '第二片 29 只，累计 79');
  assert.equal(r.cached, 79, '返回值 cached 与 chunks 累计一致');
  assert.equal(r.symbols, 79, '返回值 symbols 一致');
  assert.equal(r.writes, 2, '返回值 writes 与 chunks 一致');
  assert.equal(typeof r.at, 'string', 'at 为 ISO 字符串');
  assert.ok(!Number.isNaN(Date.parse(r.at)), 'at 可解析');
  assert.equal(h.batchCalls.length, 2, '两片各调一次批量');
  assert.equal(h.batchCalls[0].concurrency, undefined, '不传并发，用默认 4');
  assert.deepEqual(h.sleepCalls, [], '全部成功不重拉');
  ok('成功路：onChunkDone 两片各调一次（50+29），数值与返回值一致');
}

// ---- 2. 不传 onChunkDone：返回值形状与旧版完全一致 ----
{
  const h = buildRefreshHarness();
  const r = await h.refreshSparklinesSnapshot({});
  assert.deepEqual(Object.keys(r).sort(), ['at', 'cached', 'symbols', 'writes'], '只含旧版四个键');
  assert.deepEqual(r, { cached: 79, symbols: 79, writes: 2, at: r.at }, '旧测试的 deepEqual 仍成立');
  assert.equal(h.kvPutCalls.length, 2, '不传回调仍正常增量写');
  ok('不传 onChunkDone：返回值形状与旧版一致');
}

// ---- 3. 刷新全失败：不写空快照，错误原样透传，旧快照保留 ----
{
  const oldSnap = { at: '2026-12-10T09:00:00.000Z', points: { S001: [100.5, 101.25], S002: [99, 100] } };
  const err = new LbError('token_refresh_failed', 'token 刷新失败', 502);
  const h = buildRefreshHarness({ throwError: err, seedSnapshot: oldSnap });
  await assert.rejects(() => h.refreshSparklinesSnapshot({}), (e) => {
    assert.equal(e, err, '同一错误对象上抛');
    assert.equal(e.code, 'token_refresh_failed', 'code 原样');
    assert.equal(e.message, 'token 刷新失败', 'message 原样');
    assert.equal(e.status, 502, 'status 原样');
    return true;
  }, 'LbError 原样透传');
  assert.equal(h.kvPutCalls.length, 0, '全失败不写 KV');
  assert.deepEqual(h.kv.get(SPARKS_SNAP_KEY), oldSnap, '旧快照不被覆盖');
  ok('全失败：不写空快照、旧快照保留、LbError 原样透传');
}

// ---- 4. 第一片成功、第二片拉取时断开：chunks 已有第一片，错误上抛，部分快照保留 ----
{
  const h = buildRefreshHarness({ throwOnCall: 1 });
  const chunks = [];
  await assert.rejects(() => h.refreshSparklinesSnapshot({}, (c) => { chunks.push({ ...c }); }), /ws_closed/, '连接级失败上抛');
  assert.equal(chunks.length, 1, '断开前只收集到第一片');
  assert.deepEqual(chunks[0], { size: 50, cached: 50, totalCached: 50, writes: 1 }, '第一片记录正确');
  assert.equal(h.kvPutCalls.length, 1, '第一片已写一次');
  assert.equal(Object.keys(h.kv.get(SPARKS_SNAP_KEY).points).length, 50, '第一片 50 只快照保留');
  ok('中途断开：chunks 含第一片、错误上抛、第一片 50 只快照保留');
}

// ---- 4b. 部分失败经重拉恢复：chunks 多一条重拉记录，累计与返回值一致 ----
{
  const failOnce = new Set(Array.from({ length: 20 }, (_, i) => 'S' + String(i + 1).padStart(3, '0')));
  const h = buildRefreshHarness({ failOnceSymbols: failOnce });
  const chunks = [];
  const r = await h.refreshSparklinesSnapshot({}, (c) => { chunks.push({ ...c }); });
  assert.equal(chunks.length, 3, '两片 + 一条重拉记录');
  assert.deepEqual(chunks[0], { size: 50, cached: 30, totalCached: 30, writes: 1 }, '第一片 30 只');
  assert.deepEqual(chunks[1], { size: 29, cached: 29, totalCached: 59, writes: 2 }, '第二片 29 只，累计 59');
  assert.deepEqual(chunks[2], { size: 20, cached: 20, totalCached: 79, writes: 3 }, '重拉 20 只，累计 79');
  assert.equal(r.cached, 79, '返回值 cached 与 chunks 累计一致');
  assert.equal(r.writes, 3, '返回值 writes 与 chunks 一致');
  assert.deepEqual(h.sleepCalls, [1200], '重拉前延迟 1.2 秒');
  assert.deepEqual(h.batchCalls[2].symbols, [...failOnce], '重拉只含首轮失败的 20 只');
  ok('重拉恢复路：chunks 多一条重拉记录（20 只），累计 79 与返回值一致');
}

// ---- 4c. 部分失败重拉无恢复：不补写、不多一条 chunks 记录 ----
{
  const fail = new Set(['S001', 'S002', 'S003', 'S004', 'S005']);
  const h = buildRefreshHarness({ failSymbols: fail });
  const chunks = [];
  const r = await h.refreshSparklinesSnapshot({}, (c) => { chunks.push({ ...c }); });
  assert.equal(chunks.length, 2, '重拉无恢复则不多记录');
  assert.deepEqual(chunks[1], { size: 29, cached: 29, totalCached: 74, writes: 2 }, '第二片累计 74');
  assert.equal(r.cached, 74, '返回值 cached 74');
  assert.equal(r.writes, 2, '返回值 writes 2（无补写）');
  assert.equal(h.kvPutCalls.length, 2, '只写两次');
  ok('重拉无恢复路：chunks 仍为两片，writes 不多计');
}

// ---- 5. 状态查询四路：抽真实 sparklinesSnapshotStatus 跑 stub kvGet ----
const statusSrc = sliceFn(actionsSrc, 'export async function sparklinesSnapshotStatus', '\nasync function gettopics');
const statusCode = statusSrc.replace(/^export /, '');
function buildStatusHarness(snap, { throwKv = false } = {}) {
  const kvGet = async () => {
    if (throwKv) throw new Error('kv down');
    return snap === undefined ? null : JSON.parse(JSON.stringify(snap));
  };
  const factory = new Function('kvGet', 'SPARKS_SNAP_KEY', 'SPARKS_SNAP_TTL',
    statusCode + '\nreturn { sparklinesSnapshotStatus };');
  return factory(kvGet, SPARKS_SNAP_KEY, SPARKS_SNAP_TTL).sparklinesSnapshotStatus;
}

// 5a. 快照存在：刚写入 age≈0、ttl≈1200；接近过期 ttl≈0（钳制）；age+ttl 恒为 1200
{
  const now = Date.now();
  const fn = buildStatusHarness({ at: new Date(now - 500).toISOString(), points: Object.fromEntries(Array.from({ length: 79 }, (_, i) => ['S' + String(i + 1).padStart(3, '0'), [100.5, 101.25]])) });
  const s = await fn({});
  assert.equal(s.exists, true, '存在');
  assert.equal(s.symbols, 79, '符号数 79');
  assert.equal(s.key, SPARKS_SNAP_KEY, '键一致');
  assert.ok(s.ageSeconds === 0 || s.ageSeconds === 1, '刚写入 age≈0，实测 ' + s.ageSeconds);
  assert.ok(s.ttlRemainingSeconds === 1200 || s.ttlRemainingSeconds === 1199, '刚写入 ttl≈1200，实测 ' + s.ttlRemainingSeconds);
  assert.equal(s.ageSeconds + s.ttlRemainingSeconds, 1200, 'age+ttl 恒为 TTL');

  const fn2 = buildStatusHarness({ at: new Date(now - 1195000).toISOString(), points: { S001: [1] } });
  const s2 = await fn2({});
  assert.equal(s2.exists, true, '接近过期仍存在');
  assert.ok(s2.ageSeconds >= 1194 && s2.ageSeconds <= 1196, 'age≈1195，实测 ' + s2.ageSeconds);
  assert.ok(s2.ttlRemainingSeconds >= 4 && s2.ttlRemainingSeconds <= 6, 'ttl≈5，实测 ' + s2.ttlRemainingSeconds);
  assert.equal(s2.ageSeconds + s2.ttlRemainingSeconds, 1200, 'age+ttl 恒为 TTL');

  const fn3 = buildStatusHarness({ at: new Date(now - 1300000).toISOString(), points: { S001: [1] } });
  const s3 = await fn3({});
  assert.equal(s3.ttlRemainingSeconds, 0, '超过 TTL 按 0 下限钳制');
  assert.ok(s3.ageSeconds >= 1300, 'age 继续增长，实测 ' + s3.ageSeconds);
  ok('状态存在路：age/ttl 推算正确，含刚写入与近过期边界，ttl 按 0 钳制');
}

// 5b. 快照缺失：不抛错，exists:false
{
  const fn = buildStatusHarness(null);
  const s = await fn({});
  assert.deepEqual(s, { exists: false, at: null, ageSeconds: null, symbols: 0, ttlRemainingSeconds: null, key: SPARKS_SNAP_KEY }, '缺失返回空状态');
  ok('状态缺失路：exists:false，不抛错');
}

// 5c. points 损坏 / at 非法：不抛错，均按不存在处理
{
  const fnBadPoints = buildStatusHarness({ at: new Date().toISOString(), points: 'not-an-object' });
  assert.deepEqual(await fnBadPoints({}), { exists: false, at: null, ageSeconds: null, symbols: 0, ttlRemainingSeconds: null, key: SPARKS_SNAP_KEY }, 'points 非对象按不存在');
  const fnNoPoints = buildStatusHarness({ at: new Date().toISOString() });
  assert.equal((await fnNoPoints({})).exists, false, 'points 缺失按不存在');
  const fnBadAt = buildStatusHarness({ at: 'not-a-date', points: { S001: [1] } });
  assert.equal((await fnBadAt({})).exists, false, 'at 非法按不存在');
  const fnNoAt = buildStatusHarness({ points: { S001: [1] } });
  assert.equal((await fnNoAt({})).exists, false, 'at 缺失按不存在');
  ok('状态损坏路：points 损坏 / at 非法均返回 exists:false，不抛错');
}

// 5d. kvGet 抛错：不抛错，exists:false
{
  const fn = buildStatusHarness(null, { throwKv: true });
  const s = await fn({});
  assert.deepEqual(s, { exists: false, at: null, ageSeconds: null, symbols: 0, ttlRemainingSeconds: null, key: SPARKS_SNAP_KEY }, 'KV 异常返回空状态');
  ok('状态 KV 异常路：exists:false，不抛错');
}

// ---- 6. 路由与回归：抽真实 fetch handler（src/index.js 的 export default 对象）跑 stub 依赖 ----
const workerSrc = sliceFn(indexSrc, 'function json(data, status = 200) {', null)
  .replace('export default {', 'const worker = {');
const buildWorker = (stubs) => {
  const factory = new Function('handleCallback', 'prepare', 'complete', 'status', 'testConnection',
    'clearAuth', 'saveClient', 'registerNew', 'refreshSparklinesSnapshot', 'sparklinesSnapshotStatus',
    'SPARKS_SNAP_KEY', 'ACTIONS', 'refreshDaily', 'LbError', 'console',
    workerSrc + '\nreturn worker;');
  return factory(
    stubs.handleCallback ?? (async () => new Response('cb')),
    stubs.prepare ?? (async () => ({})), stubs.complete ?? (async () => ({})),
    stubs.status ?? (async () => ({})), stubs.testConnection ?? (async () => ({})),
    stubs.clearAuth ?? (async () => ({})), stubs.saveClient ?? (async () => ({})),
    stubs.registerNew ?? (async () => ({})),
    stubs.refreshSparklinesSnapshot ?? (async () => ({ cached: 0, symbols: 0, writes: 0, at: new Date().toISOString() })),
    stubs.sparklinesSnapshotStatus ?? (async () => ({ exists: false, at: null, ageSeconds: null, symbols: 0, ttlRemainingSeconds: null, key: SPARKS_SNAP_KEY })),
    SPARKS_SNAP_KEY, stubs.ACTIONS ?? {}, stubs.refreshDaily ?? (async () => ({})), LbError, console);
};
const req = (path, method = 'GET', body = '') => ({
  url: 'http://localhost' + path, method, text: async () => body,
});

// 6a. POST /api/refresh-sparklines 成功：200，ok:true，chunks 与返回值一致，durationMs 为数字 ≥0
{
  const worker = buildWorker({
    refreshSparklinesSnapshot: async (env, onChunkDone) => {
      await onChunkDone({ size: 50, cached: 50, totalCached: 50, writes: 1 });
      await onChunkDone({ size: 29, cached: 29, totalCached: 79, writes: 2 });
      return { cached: 79, symbols: 79, writes: 2, at: '2026-12-10T10:00:00.000Z' };
    },
  });
  const res = await worker.fetch(req('/api/refresh-sparklines', 'POST'), {});
  assert.equal(res.status, 200, '成功 200');
  const b = await res.json();
  assert.equal(b.ok, true, 'ok:true');
  assert.equal(b.cached, 79, 'cached 79');
  assert.equal(b.symbols, 79, 'symbols 79');
  assert.equal(b.writes, 2, 'writes 2');
  assert.deepEqual(b.chunks, [
    { size: 50, cached: 50, totalCached: 50, writes: 1 },
    { size: 29, cached: 29, totalCached: 79, writes: 2 },
  ], 'chunks 与回调记录一致');
  assert.equal(b.key, SPARKS_SNAP_KEY, 'key 一致');
  assert.equal(b.at, '2026-12-10T10:00:00.000Z', 'at 原样');
  assert.equal(typeof b.durationMs, 'number', 'durationMs 为数字');
  assert.ok(b.durationMs >= 0, 'durationMs ≥ 0');
  ok('路由：POST /api/refresh-sparklines 成功分发，200 + chunks + durationMs');
}

// 6b. POST /api/refresh-sparklines 失败：LbError 原样透传（code/message/status），附已收集 chunks 与 durationMs，不返回假成功
{
  const worker = buildWorker({
    refreshSparklinesSnapshot: async (env, onChunkDone) => {
      await onChunkDone({ size: 50, cached: 50, totalCached: 50, writes: 1 });
      throw new LbError('token_refresh_failed', 'token 刷新失败', 502);
    },
  });
  const res = await worker.fetch(req('/api/refresh-sparklines', 'POST'), {});
  assert.equal(res.status, 502, 'LbError status 原样 502');
  const b = await res.json();
  assert.equal(b.ok, false, 'ok:false，不返回假成功');
  assert.equal(b.error.code, 'token_refresh_failed', 'code 原样透传');
  assert.equal(b.error.message, 'token 刷新失败', 'message 原样透传');
  assert.equal(b.chunks.length, 1, '失败前已收集的第一片仍在');
  assert.deepEqual(b.chunks[0], { size: 50, cached: 50, totalCached: 50, writes: 1 }, '第一片记录正确');
  assert.equal(typeof b.durationMs, 'number', '失败也附 durationMs');
  assert.ok(b.durationMs >= 0, 'durationMs ≥ 0');
  ok('路由：POST 刷新失败 LbError 原样透传，附 chunks + durationMs');
}

// 6c. POST /api/refresh-sparklines 非 LbError：记 internal_error/500
{
  const worker = buildWorker({
    refreshSparklinesSnapshot: async () => { throw new Error('ws_closed'); },
  });
  const res = await worker.fetch(req('/api/refresh-sparklines', 'POST'), {});
  assert.equal(res.status, 500, '非 LbError 记 500');
  const b = await res.json();
  assert.equal(b.ok, false, 'ok:false');
  assert.equal(b.error.code, 'internal_error', 'code internal_error');
  assert.equal(b.error.message, 'ws_closed', 'message 为原错误信息');
  assert.deepEqual(b.chunks, [], '无片记录时 chunks 为空数组');
  ok('路由：POST 刷新非 LbError 记 internal_error/500');
}

// 6d. GET /api/sparklines-snapshot-status：200（不是 405），状态原样返回
{
  const worker = buildWorker({
    sparklinesSnapshotStatus: async () => ({
      exists: true, at: '2026-12-10T10:00:00.000Z', ageSeconds: 12, symbols: 79,
      ttlRemainingSeconds: 1188, key: SPARKS_SNAP_KEY,
    }),
  });
  const res = await worker.fetch(req('/api/sparklines-snapshot-status', 'GET'), {});
  assert.equal(res.status, 200, '状态查询 200，不是 405');
  const b = await res.json();
  assert.equal(b.exists, true, 'exists 原样');
  assert.equal(b.symbols, 79, 'symbols 原样');
  assert.equal(b.ttlRemainingSeconds, 1188, 'ttl 原样');
  ok('路由：GET /api/sparklines-snapshot-status 返回 200');
}

// 6e. 其他 GET /api/* 仍 405；未知 POST 动作仍 404 unknown_action；
//     已知动作仍走通用分发（诊断路由未遮挡 ACTIONS）
{
  const worker = buildWorker({
    ACTIONS: { getsparklines: async () => ({ marker: 'getsparklines-ok' }) },
  });
  const r405 = await worker.fetch(req('/api/getsparklines', 'GET'), {});
  assert.equal(r405.status, 405, '其他 GET /api/* 仍 405');
  assert.equal((await r405.json()).error.code, 'method_not_allowed', '405 code 未变');
  const r404 = await worker.fetch(req('/api/foobar', 'POST', '{}'), {});
  assert.equal(r404.status, 404, '未知动作 404');
  assert.equal((await r404.json()).error.code, 'unknown_action', '404 code 未变');
  const rOk = await worker.fetch(req('/api/getsparklines', 'POST', '{}'), {});
  assert.equal(rOk.status, 200, '已知动作仍走通用分发');
  assert.deepEqual(await rOk.json(), { marker: 'getsparklines-ok' }, 'ACTIONS 分发结果原样');
  ok('路由：其他 GET 仍 405、未知动作仍 404、已知动作仍走 ACTIONS 分发');
}

// 6f. scheduled 仍无参调用 refreshSparklinesSnapshot（onChunkDone 不进 cron 路径）
{
  const calls = [];
  const worker = buildWorker({
    refreshSparklinesSnapshot: async (...args) => {
      calls.push(args.length);
      return { cached: 1, symbols: 1, writes: 1, at: new Date().toISOString() };
    },
    refreshDaily: async () => ({ cached: 0, date: '2026-12-10' }),
  });
  await worker.scheduled({ cron: '*/10 * * * *' }, {});
  assert.deepEqual(calls, [1], '10 分钟触发无参调用一次');
  await worker.scheduled({ cron: '0 2 * * *' }, {});
  assert.deepEqual(calls, [1, 1], '02:00 触发同样无参调用');
  ok('scheduled：仍无参调用 refreshSparklinesSnapshot');
}

// ---- 7. 回归静态检查：ACTIONS 表、getsparklines 现拉路径、路由位置、cron 配置未动；
//      刷新改走现拉批量路径（默认并发 4）+ 重拉兜底 ----
{
  // 诊断接口不进 ACTIONS 表（显式路由），表内仍有 getsparklines
  const actionsTable = sliceFn(actionsSrc, 'export const ACTIONS = {', '\n};');
  assert.ok(!actionsTable.includes('refresh-sparklines'), 'ACTIONS 表无 refresh-sparklines');
  assert.ok(!actionsTable.includes('sparklines-snapshot-status'), 'ACTIONS 表无 sparklines-snapshot-status');
  assert.ok(actionsTable.includes('getsparklines'), 'ACTIONS 表仍有 getsparklines');
  // getsparklines 现拉路径未动：仍先读快照
  const sparkSrc = sliceFn(actionsSrc, 'async function getsparklines', '\n// refreshSparklinesSnapshot');
  assert.ok(sparkSrc.includes('kvGet(env, SPARKS_SNAP_KEY)'), 'getsparklines 仍先读快照');
  // 常量导出且值未变
  assert.ok(actionsSrc.includes('export { SPARKS_SNAP_KEY, SPARKS_SNAP_TTL };'), '常量已导出');
  assert.ok(actionsSrc.includes('const SPARKS_SNAP_KEY = "cache:sparklines:watchlist";'), '快照键未变');
  assert.ok(actionsSrc.includes('const SPARKS_SNAP_TTL = 1200;'), 'TTL 1200 未变');
  // 刷新改走现拉批量路径：无分片增量版，每片一次批量调用，仍空的重拉一次
  assert.ok(!actionsSrc.includes('wsCandlesticksBatchChunked'), 'actions 无分片增量版');
  assert.ok(refreshSrc.includes('wsCandlesticksBatch(env, chunk, "day", 30)'), '每片复用现拉批量');
  assert.ok(refreshSrc.includes('wsCandlesticksBatch(env, stillEmpty, "day", 30)'), '仍空的重拉一次');
  assert.ok(refreshSrc.includes('await sleep(1200);'), '重拉前延迟 1.2 秒');
  // sparklinesSnapshotStatus 仍在 getnews 之后（旧测试切片位置关系未动）
  assert.ok(actionsSrc.indexOf('async function getnews') < actionsSrc.indexOf('export async function sparklinesSnapshotStatus'), '状态函数仍在 getnews 之后');
  // 显式路由在授权类路由之后、通用分发与 405 分支之前
  const idxAuth = indexSrc.indexOf('if (path === "/api/auth/prepare"');
  const idxRefresh = indexSrc.indexOf('if (path === "/api/refresh-sparklines" && request.method === "POST")');
  const idxStatus = indexSrc.indexOf('if (path === "/api/sparklines-snapshot-status" && request.method === "GET")');
  const idxGenericPost = indexSrc.indexOf('if (path.startsWith("/api/") && request.method === "POST")');
  const idx405 = indexSrc.indexOf('if (path.startsWith("/api/")) {');
  assert.ok(idxAuth > 0 && idxAuth < idxRefresh, '刷新路由在授权类路由之后');
  assert.ok(idxRefresh < idxGenericPost, '刷新路由在通用 POST 分发之前');
  assert.ok(idxStatus < idx405, '状态路由在 405 分支之前');
  assert.ok(idxStatus < idxGenericPost, '状态路由在通用 POST 分发之前');
  // cron 配置未动
  assert.ok(configSrc.includes('triggers.scheduled({ schedule: "0 2 * * *" })'), '02:00 cron 未动');
  assert.ok(configSrc.includes('triggers.scheduled({ schedule: "*/10 * * * *" })'), '每 10 分钟 cron 未动');
  ok('静态：ACTIONS 表 / getsparklines / 路由位置 / cron 配置均未动；刷新改走现拉批量 + 重拉');
}

console.log(`全部通过（${n} 组断言）`);
