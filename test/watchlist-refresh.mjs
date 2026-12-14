// 回归测试：自选页迷你线慢 + 每 20 秒自动刷新闪回骨架（2026-12-10 浏览器复核，版本 c9353c27）。
// 根因 (a) 迷你线：loadWatchlist 串行等报价到齐才启动 fetchSparklines，且 fetchSparklines
//   无缓存、Promise.all 等两片全部到齐后才一次 renderWatchTable；首屏约 12 秒才出完。
// 根因 (b) 刷新闪回：每次 loadWatchlist(true) 都把 watchState.symbols 重置回未过滤的
//   80 只并立即 renderWatchTable 出骨架，报价到齐后才滤回 78 只；且全量重建会重播
//   stagger-in 入场动画。
// 2026-12-10 晚 F3：守卫改为可取消——定时刷新仍跳过重叠轮次，手动刷新
//   loadWatchlist(true, true) 先 abort 在途首轮再重拉（见 test/watchlist-errors.mjs）。
//   因此本文件的切片起点与守卫断言随签名更新，其余断言不变。
// 修复（public/app.js）：30 日迷你线加 sparksCache（5 分钟，只缓存非分时线）；迷你线与
//   报价并行启动，每片到齐即 onChunk 就地补；刷新且行集合不变时原地更新价格/迷你线，
//   不重建表格；行集合变化/首屏/已排序时才全量渲染（此时报价已到齐，无空骨架）。
// 验证：node test/watchlist-refresh.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const sliceFn = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, '找不到 ' + startMarker);
  const e = src.indexOf(endMarker, s);
  assert.ok(e > s, '找不到 ' + endMarker);
  return src.slice(s, e);
};

// ---- 1. 静态：loadWatchlist 刷新路径不再重置 symbols / 不先出骨架 ----
const wl = sliceFn('async function loadWatchlist(force, manual) {', 'function watchDerivedFilters');
assert.ok(wl.includes('const isRefresh = force && watchState.symbols.length > 0;'), 'isRefresh 判定');
assert.equal((wl.match(/watchState\.symbols = allSyms;/g) || []).length, 1, 'symbols = allSyms 只出现一次');
assert.ok(wl.indexOf('watchState.symbols = allSyms;') > wl.indexOf('if (!isRefresh) {'), '重置只在首屏分支内');
assert.ok(wl.includes('const nextSymbols = allSyms.filter(s => !quotesNoData.has(s));'), '先算过滤后的集合再赋值');
assert.ok(wl.includes('updateWatchQuoteCells();'), '行集合不变时原地更新价格');
assert.ok(wl.includes('updateWatchSparkCells(got);'), '迷你线到齐一片就地补一片');
assert.ok(wl.includes('if (!manual) return;'), '定时刷新仍跳过重叠轮次，避免交错渲染');
assert.ok(wl.includes('if (watchAbort) watchAbort.abort();'), '手动刷新先取消在途首轮再重拉');
assert.ok(wl.indexOf('fetchSparklines(allSyms.filter') < wl.indexOf('await fetchQuotes'),
  '迷你线与报价并行启动，不等报价到齐');
ok('loadWatchlist 刷新不再回未过滤骨架，迷你线并行启动');

// ---- 2. 静态：原地更新的单元格钩子存在 ----
const table = sliceFn('function renderWatchTable() {', '/* 原地更新');
assert.ok(table.includes('class="w-spark"'), '迷你线单元格有 w-spark');
assert.ok(table.includes('class="w-chg"'), '涨跌幅单元格有 w-chg');
assert.ok(table.includes('w-amt num'), '涨跌额单元格有 w-amt');
assert.ok(src.includes('function updateWatchQuoteCells()'), 'updateWatchQuoteCells 存在');
assert.ok(src.includes('function updateWatchSparkCells(sparks)'), 'updateWatchSparkCells 存在');
ok('原地更新钩子齐全');

// ---- 3. 行为：fetchSparklines 分片渐进 + 缓存复用（抽真实代码跑） ----
const code = sliceFn('function requestSymbol(sym) {', 'let quotesCache') +
  sliceFn('let sparksCache = new Map();', '/* 地图 SWR 缓存');
const apiCalls = [];
const api = async (action, body) => {
  apiCalls.push(body.symbols.slice());
  // 第一片快、第二片慢：验证先到先回调，不等全部到齐
  await new Promise(r => setTimeout(r, body.symbols[0] === 'S001' ? 10 : 120));
  return { sparklines: body.symbols.map(s => ({ symbol: s, points: [1, 2, 3] })) };
};
const { fetchSparklines } = new Function('api', code + '; return { fetchSparklines };')(api);
const syms = Array.from({ length: 78 }, (_, i) => 'S' + String(i + 1).padStart(3, '0'));
const chunkEvents = [];
const t0 = Date.now();
const first = await fetchSparklines(syms, false, got => chunkEvents.push({ at: Date.now() - t0, n: Object.keys(got).length }));
const tEnd = Date.now() - t0;
assert.equal(apiCalls.length, 2, '78 只分两片请求');
assert.equal(apiCalls[0].length, 50, '第一片 50 只');
assert.equal(apiCalls[1].length, 28, '第二片 28 只');
assert.equal(Object.keys(first).length, 78, '返回 78 只迷你线');
assert.equal(chunkEvents.length, 2, '每片到齐各回调一次');
assert.equal(chunkEvents[0].n, 50, '先回调第一片 50 只');
assert.ok(chunkEvents[0].at < tEnd - 50, `第一片先出（${chunkEvents[0].at}ms < 全部 ${tEnd}ms），不等全部到齐`);
ok(`分片渐进：第一片 ${chunkEvents[0].at}ms 即出，全部 ${tEnd}ms`);

// 缓存复用：立即再取，零请求
const before = apiCalls.length;
let cachedChunk = null;
const second = await fetchSparklines(syms, false, got => { cachedChunk = got; });
assert.equal(apiCalls.length, before, '5 分钟内复用缓存，不再请求');
assert.equal(Object.keys(second).length, 78, '缓存返回 78 只');
// 2026-12-14 真机复核：全缓存必须回调 onChunk，否则预热后进自选页
// watchState.sparks 为空、迷你图列全空白（旧断言“不重复回调”即根因）。
assert.ok(cachedChunk && Object.keys(cachedChunk).length === 78, '全缓存时回调 onChunk 补齐 78 只');
ok('迷你线缓存复用：20 秒刷新零请求且回调补线');

// TTL 过期后只重拉（此处全部过期，应再发两片）
const realNow = Date.now;
Date.now = () => realNow() + 300001;
try {
  await fetchSparklines(syms, false);
  assert.equal(apiCalls.length, before + 2, '过期后重新拉取');
} finally { Date.now = realNow; }
ok('缓存过期后重新拉取');

console.log(`全部通过（${n} 组断言）`);
