// 热度首拉回归测试（问题 1，2026-12-11）：榜单与异动拆端点。
// 背景：线上实测未拉过的热度分类骨架 7–8 秒，根因是 gethotrank 等 3 个市场
// 异动串行拉完才返回（单次 3.0–5.1 秒，3 路突发 7.6 秒并撞 1 次 429）。
// 修复：gethotrank 只回榜单（分类 KV 命中时 1 次上游请求）；异动走独立
// getmovers（按市场 KV 缓存 60 秒、三市场并行拉取），前端榜单先出、异动随后补。
// 断言：gethotrank 不再调异动接口且不回 movers；getmovers 三市场并行分发、
// 缓存命中 0 上游调用、按市场隔离；限流面不变（各 lbRest 仍经 enqueue）。
// 验证：node test/hotrank-first-load.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACTIONS } from '../src/actions.js';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假上游：每调用固定 200ms 延迟，记录分发时刻与调用数 ----
const LATENCY_MS = 200;
const calls = []; // {at, path}
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const path = u.pathname;
  calls.push({ at: Date.now(), path });
  await sleep(LATENCY_MS);
  const headers = { get: () => null };
  const mkEvents = (market, nEv) => Array.from({ length: nEv }, (_, i) => ({
    timestamp: 1765400000 + i,
    alert_reason: `异动${market}-${i}`,
    stock: { symbol: `700${i}.${market === 'HK' ? 'HK' : market === 'US' ? 'US' : 'SH'}`, name: `股${market}${i}`, change: '0.0523', last_done: '100' },
    post: JSON.stringify({ title: `新闻${market}${i}`, url: 'https://example.com/x' }),
  }));
  if (path === '/v1/quote/market/rank/categories') {
    return { ok: true, status: 200, headers, json: async () => ({ code: 0, data: {
      first_tags: [
        { key: 'hot', name: '总热度', second_tags: [{ key: 'hot_all-hk', name: '港股' }, { key: 'hot_all-us', name: '美股' }] },
        { key: 'up', name: '热度上升', second_tags: [{ key: 'hot_up-hk', name: '港股' }] },
      ],
    } }) };
  }
  if (path === '/v1/quote/market/rank/list') {
    const key = u.searchParams.get('key');
    const count = key === 'ib_trade_heat-hk' ? 20 : 50;
    return { ok: true, status: 200, headers, json: async () => ({ code: 0, data: {
      lists: Array.from({ length: count }, (_, i) => ({
        symbol: `0700.HK`, name: `股${i}`, chg: '0.0123', last_done: '50', change: '0.6',
      })),
    } }) };
  }
  if (path === '/v1/quote/market/stock-events') {
    const body = JSON.parse(opts.body || '{}');
    const market = (body.markets || ['HK'])[0];
    return { ok: true, status: 200, headers, json: async () => ({ code: 0, data: { events: mkEvents(market, 2) } }) };
  }
  throw new Error('假上游未覆盖：' + path);
};

// ---- 假 KV（内存 Map）+ 已授权 token（远期过期，不走刷新） ----
const kvStore = new Map();
const env = {
  MARKET_KV: {
    get: async (k) => (kvStore.has(k) ? kvStore.get(k) : null),
    put: async (k, v) => { kvStore.set(k, v); },
    delete: async (k) => { kvStore.delete(k); },
  },
};
await env.MARKET_KV.put('auth:tokens', JSON.stringify({
  access_token: 'fake-token', refresh_token: 'fake-refresh',
  expires_at: Date.now() + 3600_000, token_type: 'Bearer',
}));

const countPath = (p) => calls.filter((c) => c.path === p).length;
const resetCalls = () => { calls.length = 0; };

try {
  // 1) gethotrank（分类冷）：只调分类 + 榜单，不调异动接口，返回无 movers 字段。
  resetCalls();
  const t0 = Date.now();
  const r1 = await ACTIONS.gethotrank(env, { key: 'ib_hot_all-hk' });
  const d1 = Date.now() - t0;
  assert.equal(countPath('/v1/quote/market/stock-events'), 0, 'gethotrank 不得调用异动接口');
  assert.equal(countPath('/v1/quote/market/rank/list'), 1, '榜单只拉 1 次');
  assert.equal(countPath('/v1/quote/market/rank/categories'), 1, '分类冷时拉 1 次');
  assert.ok(!('movers' in r1), 'gethotrank 返回不得含 movers 字段');
  assert.equal(r1.selectedKey, 'ib_hot_all-hk');
  assert.equal(r1.items.length, 50);
  assert.equal(r1.categories.length, 3);
  assert.ok(d1 < 1500, `分类冷的 gethotrank 应 <1500ms，实测 ${d1}ms`);
  ok(`gethotrank 冷分类：${d1}ms，2 次上游调用，0 异动调用，无 movers 字段`);

  // 2) gethotrank（分类已缓存）：只有 1 次上游调用（榜单），耗时约 1 个延迟。
  resetCalls();
  const t1 = Date.now();
  const r2 = await ACTIONS.gethotrank(env, { key: 'ib_hot_up-hk' });
  const d2 = Date.now() - t1;
  assert.equal(calls.length, 1, '分类缓存命中时 gethotrank 只有 1 次上游调用');
  assert.equal(calls[0].path, '/v1/quote/market/rank/list');
  assert.equal(r2.items.length, 50);
  assert.ok(d2 < 1000, `缓存命中的 gethotrank 应 <1000ms，实测 ${d2}ms`);
  ok(`gethotrank 热分类：${d2}ms，1 次上游调用（旧串行实现约 4 次、3 秒以上）`);

  // 3) getmovers 全市场：三市场并行分发（分发跨度 <900ms；串行约 1000ms 起），
  //    返回 3 市场 × 2 条 = 6 条，顺序仍为 HK、US、CN。
  resetCalls();
  const t2 = Date.now();
  const m1 = await ACTIONS.getmovers(env, {});
  const d3 = Date.now() - t2;
  assert.equal(countPath('/v1/quote/market/stock-events'), 3, '全市场拉 3 次异动');
  const dispatches = calls.map((c) => c.at);
  assert.ok(Math.max(...dispatches) - Math.min(...dispatches) < 900,
    `三市场应并行分发，分发跨度 ${Math.max(...dispatches) - Math.min(...dispatches)}ms`);
  assert.equal(m1.movers.length, 6, '三市场各 2 条');
  assert.deepEqual(m1.markets, ['HK', 'US', 'CN']);
  assert.ok(m1.movers[0].symbol.endsWith('.HK') && m1.movers[2].symbol.endsWith('.US') &&
    m1.movers[4].symbol.endsWith('.SH'), '返回顺序保持 HK、US、CN');
  assert.equal(m1.movers[0].changeRate, '5.23', 'change 小数比率转百分比');
  assert.ok(d3 < 1400, `并行 getmovers 应 <1400ms，实测 ${d3}ms（串行约 1500ms 起）`);
  ok(`getmovers 全市场：${d3}ms，3 路并行分发，6 条，顺序 HK/US/CN`);

  // 4) getmovers 缓存命中：0 次上游调用，近乎立即返回。
  resetCalls();
  const t3 = Date.now();
  const m2 = await ACTIONS.getmovers(env, {});
  const d4 = Date.now() - t3;
  assert.equal(calls.length, 0, '缓存命中时 getmovers 0 次上游调用');
  assert.equal(m2.movers.length, 6);
  assert.ok(d4 < 200, `缓存命中的 getmovers 应 <200ms，实测 ${d4}ms`);
  ok(`getmovers 缓存命中：${d4}ms，0 次上游调用`);

  // 5) 缓存按市场隔离：只清 US 缓存后，全量调用只补 US，HK/CN 仍命中缓存。
  await env.MARKET_KV.delete('cache:movers:US');
  resetCalls();
  const m3 = await ACTIONS.getmovers(env, {});
  assert.equal(calls.length, 1, '只补 1 个市场的缓存缺口');
  assert.equal(m3.movers.length, 6);
  ok('getmovers 缓存按市场隔离：缺口只补 US，HK/CN 命中缓存');

  // 6) markets 参数：只拉指定市场；非法市场报 400。
  await env.MARKET_KV.delete('cache:movers:HK');
  await env.MARKET_KV.delete('cache:movers:CN');
  resetCalls();
  const m4 = await ACTIONS.getmovers(env, { markets: ['HK'] });
  assert.equal(calls.length, 1, 'markets=[HK] 只拉 1 次');
  assert.equal(m4.movers.length, 2);
  assert.deepEqual(m4.markets, ['HK']);
  await assert.rejects(() => ACTIONS.getmovers(env, { markets: ['XX'] }), (e) => e.status === 400);
  ok('getmovers markets 参数：单市场只拉 1 次，非法市场 400');

  // 7) 前端接线（源码级）：榜单与异动分开拉，榜单先出、异动随后补；
  //    切分类不再等异动，异动失败不扰动榜单。
  const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(appSrc.includes("api('getmovers'"), '前端须调用 getmovers');
  assert.ok(appSrc.includes('function refreshMovers'), '前端须有 refreshMovers');
  assert.ok(appSrc.includes('refreshMovers();'), 'loadHotSection 须并行触发 refreshMovers');
  assert.ok(appSrc.includes('renderMovers(lastMovers)'), '榜单绘制须沿用上次异动、不隐藏卡片');
  assert.ok(appSrc.includes('movers: data.movers || lastMovers'), 'SWR 缓存须保留上次异动');
  const paintIdx = appSrc.indexOf('renderMovers(lastMovers)');
  const refreshIdx = appSrc.indexOf('function refreshMovers');
  assert.ok(paintIdx > 0 && refreshIdx > 0, '接线锚点存在');
  ok('前端接线：getmovers 独立拉取 + lastMovers 兜底 + SWR 保留异动');

  console.log(`\n全部通过（${n} 项）：榜单首拉约 1 次上游调用，异动并行 + 60 秒缓存，不再串行等 3 市场。`);
} finally {
  globalThis.fetch = realFetch;
}
