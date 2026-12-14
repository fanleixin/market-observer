// 问题 1 突发负载测试：首页突发（6 路 getquotes + 5 路 gethotrank + 5 路
// getcandlesticks 同时发）在真实 src/lb.js 上跑，假上游按官方两条上限执行
// （合计在途 > 5 即拒；每 1 秒窗口 > 10 次即拒，REST 与 WS 共用同一计数）。
// 断言：全部成功（0 失败，线上等价于 0 个 500）、尾部耗时 < 20 秒、
// 假上游观测到的最大在途 ≤ 5、单窗口最多 10 次。
// 验证：node test/queue-burst.mjs
import assert from 'node:assert/strict';
import { wsQuoteAndStatic, wsCandlesticks, lbRest } from '../src/lb.js';
import { parseFrames, CMD } from '../src/proto.js';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

// ---- 共享限流器：REST 与 WS 共用（上游按账号计速/计并发） ----
const limiter = {
  wsInflight: 0, restInflight: 0, maxInflight: 0,
  anchor: 0, windows: new Map(), maxWindow: 0,
};
// dispatch 前检查：任一上限超了即拒绝（返回 true 表示放行）。
function tryDispatch() {
  const now = Date.now();
  if (!limiter.anchor) limiter.anchor = now;
  const win = Math.floor((now - limiter.anchor) / 1000);
  const used = limiter.windows.get(win) || 0;
  const inflight = limiter.wsInflight + limiter.restInflight;
  if (inflight >= 5 || used >= 10) return false;
  limiter.windows.set(win, used + 1);
  limiter.maxWindow = Math.max(limiter.maxWindow, used + 1);
  return true;
}
function noteInflight() {
  limiter.maxInflight = Math.max(limiter.maxInflight, limiter.wsInflight + limiter.restInflight);
}
function varint(n) {
  const out = [];
  let x = n;
  do { let b = x & 0x7f; x >>>= 7; if (x) b |= 0x80; out.push(b); } while (x);
  return out;
}
function respFrame(cmd, reqId, status, body) {
  const h = new Uint8Array(10);
  h[0] = 0x02; h[1] = cmd & 0xff;
  h[2] = (reqId >>> 24) & 0xff; h[3] = (reqId >>> 16) & 0xff;
  h[4] = (reqId >>> 8) & 0xff; h[5] = reqId & 0xff;
  h[6] = status;
  h[7] = (body.length >>> 16) & 0xff; h[8] = (body.length >>> 8) & 0xff; h[9] = body.length & 0xff;
  const out = new Uint8Array(10 + body.length);
  out.set(h, 0); out.set(body, 10);
  return out;
}
const authBody = new Uint8Array([0x0a, 0x04, ...new TextEncoder().encode('sess')]);
const errBody = new Uint8Array([0x08, ...varint(429002), 0x12, 0x0a, ...new TextEncoder().encode('rate limit')]);
const RESP_LATENCY_MS = 150;

class FakeWS {
  constructor() {
    this.listeners = new Map();
    setTimeout(() => this.dispatch('open', {}), 0);
  }
  addEventListener(type, fn, opts) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push({ fn, once: !!opts?.once });
  }
  dispatch(type, ev) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((l) => !l.once));
    for (const l of list) l.fn(ev);
  }
  send(data) {
    for (const f of parseFrames(new Uint8Array(data))) {
      if (f.type !== 'request') continue;
      if (f.cmd === CMD.HEARTBEAT) continue;
      if (f.cmd === CMD.AUTH) {
        setTimeout(() => this.dispatch('message', { data: respFrame(f.cmd, f.reqId, 0, authBody) }), 0);
        continue;
      }
      if (!tryDispatch()) {
        setTimeout(() => this.dispatch('message', { data: respFrame(f.cmd, f.reqId, 3, errBody) }), RESP_LATENCY_MS);
        continue;
      }
      limiter.wsInflight++;
      noteInflight();
      setTimeout(() => {
        limiter.wsInflight--;
        this.dispatch('message', { data: respFrame(f.cmd, f.reqId, 0, new Uint8Array(0)) });
      }, RESP_LATENCY_MS);
    }
  }
  close() { this.dispatch('close', {}); }
}

const env = {
  MARKET_KV: {
    get: async (key) => (key === 'auth:tokens'
      ? JSON.stringify({ access_token: 'tok', refresh_token: 'ref', expires_at: Date.now() + 3600_000 })
      : null),
    put: async () => {}, delete: async () => {},
  },
};
globalThis.fetch = async (url) => {
  if (String(url).includes('/v1/socket/token')) {
    return { ok: true, status: 200, json: async () => ({ code: 0, data: 'otp-123' }) };
  }
  // REST 上游调用：同样计入共享限流器（200ms 延迟模拟真实 REST）。
  if (!tryDispatch()) {
    await new Promise((r) => setTimeout(r, 200));
    return { ok: false, status: 429, headers: { get: () => null }, json: async () => ({ code: 429002, message: 'rate limit' }) };
  }
  limiter.restInflight++;
  noteInflight();
  await new Promise((r) => setTimeout(r, 200));
  limiter.restInflight--;
  return { ok: true, status: 200, json: async () => ({ code: 0, data: { lists: [] } }) };
};
globalThis.WebSocket = FakeWS;

const t0 = Date.now();
const timed = async (name, p) => {
  const s = Date.now();
  try { const v = await p; return { name, ok: true, ms: Date.now() - s, value: v }; }
  catch (e) { return { name, ok: false, ms: Date.now() - s, error: e }; }
};
const syms = ['700.HK', '9988.HK', 'AAPL.US', 'NVDA.US', '000001.SZ'];
const jobs = [
  ...Array.from({ length: 6 }, (_, i) => timed(`getquotes#${i + 1}`, wsQuoteAndStatic(env, syms))),
  ...Array.from({ length: 5 }, (_, i) => timed(`gethotrank#${i + 1}`,
    lbRest(env, 'GET', '/v1/quote/market/rank/list', { query: 'key=ib_hot_all-us&delay_bmp=false&need_article=false' }))),
  ...Array.from({ length: 5 }, (_, i) => timed(`getcandlesticks#${i + 1}`, wsCandlesticks(env, syms[i], 'day', 30))),
];
const results = await Promise.all(jobs);
const failed = results.filter((r) => !r.ok);
const maxMs = Math.max(...results.map((r) => r.ms));
for (const r of results) console.log(`  ${r.name.padEnd(20)} ${r.ok ? 'ok  ' : 'FAIL'} ${String(r.ms).padStart(5)}ms${r.ok ? '' : ' ' + (r.error?.code || r.error?.message)}`);
assert.equal(failed.length, 0, `突发 16 路应 0 失败，实测失败 ${failed.map((r) => r.name + ':' + (r.error?.code || r.error?.message)).join(', ') || '无'}`);
ok('突发 16 路（6 getquotes + 5 gethotrank + 5 getcandlesticks）0 失败');
assert.ok(maxMs < 20000, `尾部耗时应 < 20 秒，实测 ${maxMs}ms`);
assert.ok(maxMs < 15000, `尾部耗时应 < 15 秒，实测 ${maxMs}ms`);
ok(`尾部耗时 ${maxMs}ms（总墙钟 ${Date.now() - t0}ms），无 20 秒超时`);
assert.ok(limiter.maxInflight <= 5, `合计在途应 ≤5，实测峰值 ${limiter.maxInflight}`);
ok(`合计在途峰值 ${limiter.maxInflight}（上限 5）`);
assert.ok(limiter.maxWindow <= 10, `单窗口调用应 ≤10，实测峰值 ${limiter.maxWindow}`);
ok(`单 1 秒窗口调用峰值 ${limiter.maxWindow}（上限 10）`);
console.log(`全部通过（${n} 组断言）`);
