// 根因复现测试：并发 4 管不住速率——1 秒 10 次上限仍丢约两成。
// 背景分两段：
// （1）2026-12-10 线上实测：刷新（wsCandlesticksBatchChunked，并发 8）
// 每片随机丢约三分之一（20/50、13/30、25/80、36/79），手动刷新仅 5.8 秒
// （远快于现拉约 10 秒，说明失败是快速拒绝而非超时）；现拉
// （wsCandlesticksBatch，并发 4）50/50 全有线。当时认定并发 8 两条上限
// 全破（8 并发 > 5；约 13 次/秒 > 10），改并发 4、删分片版。
// （2）2026-12-11 线上实测：并发 4 下刷新仍只 cached 62、68（目标 ≥77），
// 两片首轮 27/50、16/30，重拉也只回 19 只（两次皆然）。并发 4 只保证
// 在途 ≤5，管不住速率：单条往返约 0.15 秒时，并发 4 的瞬时吞吐约 27 次/秒，
// 仍超 1 秒 10 次上限。固定 1 秒窗口模型与实测吻合（每片约 2 秒跨 2–3 个
// 窗口，每窗口至多 10 次通过；重拉 37 只约 1.8 秒跨 2 窗口→约 19 只）。
// 修复（src/lb.js）：runBatch 分发每条请求前按 WS_PACE_MS=150ms 节流，
// 持续约 6.7 次/秒，任意 1 秒窗口内至多约 7 次本批量请求；节流器模块级
// 共享，片与片、批量与重拉之间不断档。并发仍默认 4，不得高于 5。
// 本测试用本地假 WS 服务端复现该上游行为：同一连接上同时在途请求超过 5 个
// 时，多余请求立即以错误帧拒绝（status=3，controlError 429002 "rate limit"）；
// 且每 1 秒窗口内超过 10 次的请求同样立即拒绝；其余请求 150ms 后正常成功。
// 窗口按每连接首个计速请求锚定（而非挂钟对齐），使计数确定：线上挂钟对齐
// 会让首轮多拿半个窗口（27–31/50），锚定模型是保守情形（20/50），机制相同。
// 再跑真实 src/lb.js 的 wsCandlesticksBatch，对比无节流与默认节流的丢失率。
// 验证：node test/sparklines-refresh-burst.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { wsCandlesticksBatch } from '../src/lb.js';
import { parseFrames, CMD } from '../src/proto.js';

const lbSrc = readFileSync(new URL('../src/lb.js', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

// ---- 静态：默认并发 4 + 默认节流 150ms，分片增量版（并发 8）已删除 ----
assert.ok(lbSrc.includes('async function runBatch(c, jobs, concurrency = 4, paceMs = WS_PACE_MS)'), 'runBatch 默认并发 4、节流 WS_PACE_MS');
assert.ok(lbSrc.includes('export async function wsCandlesticksBatch(env, symbols, period, count, { concurrency = 4, paceMs = WS_PACE_MS } = {})'), '批量日 K 默认并发 4、节流 WS_PACE_MS');
assert.ok(lbSrc.includes('export const WS_PACE_MS = 150'), '节流间隔 150ms（持续约 6.7 次/秒）');
assert.ok(!lbSrc.includes('wsCandlesticksBatchChunked'), '分片增量版已删除');
assert.ok(!lbSrc.includes('concurrency = 8'), '代码中不再有并发 8');
assert.ok(lbSrc.includes('1 秒内不超过 10 次调用'), '注释记录官方速率上限');
assert.ok(lbSrc.includes('并发请求不超过 5 个'), '注释记录官方并发上限');
ok('静态：批量路径默认并发 4 + 节流 150ms，分片增量版（并发 8）已删除');

// ---- 假 WS 服务端：按官方两条上限执行（同时在途 > 5 即拒；每 1 秒窗口 > 10 次即拒） ----
const MAX_INFLIGHT = 5; // 官方文档：并发请求不超过 5 个
const MAX_PER_SECOND = 10; // 官方文档：1 秒内不超过 10 次调用
const RESP_LATENCY_MS = 150; // 线上实测单条往返约 0.15 秒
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
const authBody = new Uint8Array([0x0a, 0x04, ...new TextEncoder().encode('sess')]); // AuthResponse{session_id:"sess"}
const errBody = new Uint8Array([ // controlError{code:429002, msg:"rate limit"}
  0x08, ...varint(429002),
  0x12, 0x0a, ...new TextEncoder().encode('rate limit'),
]);

class FakeWS {
  constructor(url) {
    this.url = url;
    this.listeners = new Map();
    this.inflight = 0;
    this.rateAnchor = 0; // 首个计速请求的时间戳（窗口锚定，保证计数确定）
    this.rateWindows = new Map(); // 窗口序号 -> 该窗口已计请求数
    this.closed = false;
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
    // 客户端的 request() 在 send() 返回后才把 pending 登记进 Map，故即使
    // 拒绝也必须异步回包，否则响应会在 pending 登记前被丢弃（真服务端同理
    // 是网络异步，不会同步回包）。
    for (const f of parseFrames(new Uint8Array(data))) {
      if (f.type !== 'request') continue;
      if (f.cmd === CMD.HEARTBEAT) continue; // 心跳不回包（客户端不等待）
      if (f.cmd === CMD.AUTH) {
        setTimeout(() => this.dispatch('message', { data: respFrame(f.cmd, f.reqId, 0, authBody) }), 0);
        continue;
      }
      const now = Date.now();
      if (!this.rateAnchor) this.rateAnchor = now;
      const win = Math.floor((now - this.rateAnchor) / 1000);
      const used = this.rateWindows.get(win) || 0;
      if (this.inflight >= MAX_INFLIGHT || used >= MAX_PER_SECOND) {
        // 拒绝也是“快”（相对 30 秒超时），但仍需一次往返才回包：若 0ms 回包，
        // 被拒的整轮会立即开下一轮、全部挤进同一窗口，整批在半秒内坍缩——
        // 线上首轮 27–31 只说明轮次并未坍缩，故拒绝与成功同取 150ms 延迟。
        setTimeout(() => this.dispatch('message', { data: respFrame(f.cmd, f.reqId, 3, errBody) }), RESP_LATENCY_MS);
      } else {
        this.rateWindows.set(win, used + 1);
        this.inflight++;
        setTimeout(() => {
          this.inflight--;
          this.dispatch('message', { data: respFrame(f.cmd, f.reqId, 0, new Uint8Array(0)) });
        }, RESP_LATENCY_MS);
      }
    }
  }
  close() { this.closed = true; this.dispatch('close', {}); }
}

// ---- 桩依赖：KV 里放未过期 token；OTP 走桩 fetch ----
const env = {
  MARKET_KV: {
    get: async (key) => (key === 'auth:tokens'
      ? JSON.stringify({ access_token: 'tok', refresh_token: 'ref', expires_at: Date.now() + 3600_000 })
      : null),
    put: async () => {}, delete: async () => {},
  },
};
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ code: 0, data: 'otp-123' }) });
globalThis.WebSocket = FakeWS;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const symbols50 = Array.from({ length: 50 }, (_, i) => 'T' + String(i + 1).padStart(3, '0'));
const symbols20 = symbols50.slice(0, 20);

// 场景 A：默认（并发 4 + 节流 150ms）——20/20 全过（现拉路径线上实测 50/50 的复现）
{
  const t0 = Date.now();
  const res = await wsCandlesticksBatch(env, symbols20, 'day', 30);
  const failed = res.filter((r) => !r.ok);
  assert.equal(res.length, 20, '返回 20 条');
  assert.equal(failed.length, 0, `默认节流应 0 失败，实测失败 ${failed.map((r) => r.symbol).join(',') || '无'}`);
  assert.ok(Date.now() - t0 < 6000, '快速完成，无 30 秒超时');
  ok('并发 4 + 节流 150ms：20/20 全过（官方两条上限内）');
}

// 场景 B：无节流（paceMs: 0）、并发 4、50 只——首轮只剩约 20 只，且 1.2 秒后
// 的重拉也被限流，最终仍远低于 48/50（刷新目标 ≥77/80 折算到 50 只即 ≥48）。
// 50 只分 13 轮（每轮 150ms）：窗口 0 取前 7 轮 28 发中的 10 次，窗口 1 取
// 后 6 轮 22 发中的 10 次 → 首轮 20 只；重拉 30 只分 8 轮：窗口 0 取 10 次，
// 窗口 1 取余下 2 次 → 只回 12 只，最终 32 只。定时抖动可让某轮跨过窗口
// 边界，故断言用区间而非精确值；但无论如何对齐，最终都到不了 48。
{
  const t0 = Date.now();
  const res = await wsCandlesticksBatch(env, symbols50, 'day', 30, { concurrency: 4, paceMs: 0 });
  const succeeded = res.filter((r) => r.ok);
  const failed = res.filter((r) => !r.ok);
  assert.ok(succeeded.length >= 16 && succeeded.length <= 24,
    `无节流首轮应只剩约 20 只，实测 ${succeeded.length}`);
  for (const r of failed) {
    assert.equal(r.error?.code, 'ws_status_3', '拒绝码为 ws_status_3');
    assert.match(r.error?.message || '', /rate limit/, '拒绝原因为 rate limit');
    assert.deepEqual(r.candlesticks, [], '被拒的记为空线');
  }
  assert.ok(Date.now() - t0 < 5000, `无节流也快速完成（${Date.now() - t0}ms），拒绝是即时的，不是超时`);
  ok(`无节流并发 4：首轮 ${succeeded.length}/50，丢的均为 rate limit 快速拒绝（速率上限证实）`);

  // 重拉：与刷新同款——延迟 1.2 秒后只对仍空的符号重拉一次（新连接、新窗口锚定）
  await sleep(1200);
  const stillEmpty = res.filter((r) => !r.ok).map((r) => r.symbol);
  const retry = await wsCandlesticksBatch(env, stillEmpty, 'day', 30, { concurrency: 4, paceMs: 0 });
  const recovered = retry.filter((r) => r.ok).length;
  const final = succeeded.length + recovered;
  assert.ok(recovered >= 10 && recovered <= 16, `重拉应只回约 12 只，实测 ${recovered}`);
  assert.ok(final >= 28 && final <= 40, `一次重拉后最终应约 32 只，实测 ${final}`);
  assert.ok(final < 48, `一次重拉后最终 ${final}/50 仍到不了 48（即线上 cached 62–68/80 的形状）`);
  ok(`无节流并发 4：重拉只回 ${recovered} 只，最终 ${final}/50——重拉也被限流，到不了 48`);
}

// 场景 C：默认节流、刷新规模（50 + 30 两片连续调用，共用模块级节流器）——80/80 全过
// 第二片紧接第一片：片尾 + 下一片头若不限流会撞进同一窗口；共享节流器保证不断档。
{
  const t0 = Date.now();
  const res1 = await wsCandlesticksBatch(env, symbols50, 'day', 30);
  assert.equal(res1.filter((r) => r.ok).length, 50, '第一片 50/50');
  assert.ok(Date.now() - t0 < 15000, '第一片快速完成');
  const t1 = Date.now();
  const res2 = await wsCandlesticksBatch(env, symbols50.slice(0, 30), 'day', 30);
  assert.equal(res2.filter((r) => r.ok).length, 30, '第二片 30/30');
  assert.ok(Date.now() - t1 < 8000, '第二片快速完成');
  ok('默认节流：刷新规模 50+30 两片连续调用，80/80 全过');
}

console.log(`全部通过（${n} 组断言）`);
