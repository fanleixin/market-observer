// 后端超时与解耦测试（B1–B3）：fetch 超时、enqueue 总超时、刷新与实时解耦、5xx 结构化日志。
// 背景（2026-12-10 线上实测）：自选页静默空白 59 秒以上、个股图表 HTTP 503，
// 根因是后端 fetch 与队列无总超时、cron 刷新占队列约 40 秒、5xx 无结构化日志。
// 风格与 test/sparklines-diagnostics.mjs 一致：node:assert/strict + 源码切片 +
// new Function 抽真实函数跑 stub 依赖，直跑。
// 验证：node test/backend-timeouts.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const lbSrc = readFileSync(new URL('../src/lb.js', import.meta.url), 'utf8');
const actionsSrc = readFileSync(new URL('../src/actions.js', import.meta.url), 'utf8');
const indexSrc = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
const oauthSrc = readFileSync(new URL('../src/oauth.js', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };
const sliceFn = (src, startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, '找不到 ' + startMarker);
  const e = src.indexOf(endMarker, s);
  assert.ok(e > s, '找不到 ' + endMarker);
  return src.slice(s, e);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// LbError 同款 stub（src/lb.js）：code/message/status 原样透传用。
class LbError extends Error {
  constructor(code, message, status = 502) {
    super(message || String(code));
    this.code = code; this.status = status;
  }
}
const isTimeoutError = (e) => !!e && (e.name === 'TimeoutError' || e.name === 'AbortError');

// 桩 fetch：挂起不响应，但遵守 signal（abort 时以 signal.reason 拒绝，
// 与 AbortSignal.timeout 的行为一致）；另有成功 / 5xx / 4xx 三档可切换。
const realFetch = globalThis.fetch;
let fetchMode = 'hang';
let lastFetchOpts = null;
globalThis.fetch = async (url, opts = {}) => {
  lastFetchOpts = opts;
  const signal = opts.signal;
  if (fetchMode === 'hang') {
    await new Promise((_, reject) => {
      // 兜底定时器（ref 计时）：Node 的 AbortSignal.timeout 内部定时器不保活
      // 事件循环，无其他句柄时进程会在 abort 触发前退出；兜底定时器让循环
      // 存活到 abort 触发（Workers 运行时无此问题，pending fetch 本身保活）。
      const guard = setTimeout(() => reject(new Error('stub fetch: 兜底超时，未收到 abort')), 5000);
      const onAbort = () => { clearTimeout(guard); reject(signal.reason); };
      if (!signal) return; // 无 signal 则一直挂起，兜底 5 秒后拒绝（测试失败而非卡死）
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    return new Promise(() => {}); // 不可达：abort 即拒绝
  }
  if (fetchMode === 'ok') {
    return { ok: true, status: 200, json: async () => ({ code: 0, data: { x: 1 } }) };
  }
  if (fetchMode === '5xx') {
    return {
      ok: false, status: 503,
      headers: { get: (name) => (name === 'cf-ray' ? 'ray-abc-123' : null) },
      json: async () => ({ code: 503, message: 'Service Unavailable', detail: 'x'.repeat(500) }),
    };
  }
  // 4xx
  return {
    ok: false, status: 404,
    headers: { get: () => null },
    json: async () => ({ code: 404, message: '未找到城市' }),
  };
};

// ---- 1. lbRest：挂起的 fetch 在 timeoutMs 后以 upstream_timeout/504 拒绝，不无限等 ----
// 切片起点为 lbRestFetch：lbRest 本体是 token + enqueue 的薄壳，真实 fetch 在 lbRestFetch 里。
const lbRestSrc = sliceFn(lbSrc, 'async function lbRestFetch', '// ---------- 行情 WebSocket ----------')
  .replace(/^export /gm, '');
function buildLbRest(consoleStub) {
  const factory = new Function('getValidAccessToken', 'enqueue', 'LbError', 'LB_HTTP',
    'LB_REST_TIMEOUT_MS', 'isTimeoutError', 'console',
    lbRestSrc + '\nreturn { lbRest };');
  return factory(
    async () => 'tok-123',
    async (fn) => fn(), // 队列桩：直接执行，只测 fetch 超时本身
    LbError, 'https://openapi.longbridge.com', 30000, isTimeoutError, consoleStub,
  ).lbRest;
}
{
  const logs = [];
  const lbRest = buildLbRest({ error: (...a) => logs.push(a.join(' ')), log: () => {} });
  fetchMode = 'hang';
  const t0 = Date.now();
  await assert.rejects(() => lbRest({}, 'GET', '/v1/quote/market-status', { timeoutMs: 50 }), (e) => {
    assert.ok(e instanceof LbError, '超时映射进 LbError');
    assert.equal(e.code, 'upstream_timeout', 'code 为 upstream_timeout');
    assert.equal(e.status, 504, 'status 504');
    assert.match(e.message, /上游请求超时/, '消息说明是上游请求超时');
    return true;
  }, '挂起 fetch 应以 upstream_timeout 拒绝');
  assert.ok(Date.now() - t0 < 2000, `50ms 超时应快速拒绝，实测 ${Date.now() - t0}ms`);
  assert.ok(lastFetchOpts?.signal instanceof AbortSignal, 'fetch 带了 AbortSignal');
  ok('lbRest：挂起 fetch 50ms 后以 upstream_timeout/504 拒绝（AbortSignal.timeout）');
}

// ---- 2. lbRest：成功路与 4xx 路不受超时改动影响；5xx 记结构化日志，4xx 不记 ----
{
  const logs = [];
  const lbRest = buildLbRest({ error: (...a) => logs.push(a.join(' ')), log: () => {} });
  fetchMode = 'ok';
  assert.deepEqual(await lbRest({}, 'GET', '/v1/quote/market-status'), { x: 1 }, '成功返回 data');
  assert.equal(logs.length, 0, '成功不记 5xx 日志');

  fetchMode = '5xx';
  await assert.rejects(() => lbRest({}, 'GET', '/v1/quote/market-status'), (e) => {
    assert.equal(e.code, 503, '上游 5xx code 原样');
    assert.equal(e.status, 503, '上游 5xx status 原样');
    return true;
  }, '上游 5xx 仍原样抛错');
  assert.equal(logs.length, 1, '5xx 记一行日志');
  const entry = JSON.parse(logs[0]);
  assert.equal(entry.event, 'lb_upstream_5xx', '事件名 lb_upstream_5xx');
  assert.equal(entry.method, 'GET', '方法 GET');
  assert.equal(entry.path, '/v1/quote/market-status', '路径为上游路径');
  assert.equal(entry.status, 503, '状态 503');
  assert.equal(entry.cfRay, 'ray-abc-123', 'cf-ray 取自响应头');
  assert.ok(typeof entry.body === 'string' && entry.body.length <= 200, `响应体摘要截断 200 字，实测 ${entry.body.length}`);
  assert.ok(entry.body.includes('Service Unavailable'), '摘要含上游错误信息');
  assert.ok(!logs[0].includes('tok-123'), '日志不含令牌');

  fetchMode = '4xx';
  logs.length = 0;
  await assert.rejects(() => lbRest({}, 'GET', '/v1/quote/market-status'), (e) => {
    assert.equal(e.status, 404, '4xx 仍原样 404');
    return true;
  }, '上游 4xx 仍原样抛错');
  assert.equal(logs.length, 0, '4xx 不记 5xx 日志');
  ok('lbRest：成功路不变；5xx 记结构化日志（动作/状态/cf-ray/截断摘要，无令牌），4xx 不记');
}

// ---- 3. getValidAccessToken：令牌刷新 fetch 挂起时 15 秒档超时映射为 upstream_timeout/504 ----
const tokenSrc = sliceFn(lbSrc, 'export async function getValidAccessToken', '// ---------- REST ----------')
  .replace(/^export /, '');
{
  const factory = new Function('getTokens', 'getClient', 'saveTokens', 'ERR_UNAUTHORIZED',
    'LB_OAUTH', 'LB_TOKEN_TIMEOUT_MS', 'LbError', 'isTimeoutError',
    tokenSrc + '\nreturn { getValidAccessToken };');
  const { getValidAccessToken } = factory(
    async () => ({ access_token: 'old', refresh_token: 'r1', expires_at: 1 }), // 已过期，走刷新
    async () => ({ client_id: 'c1' }),
    async () => {},
    (msg) => new LbError('unauthorized', msg || '未授权', 401),
    'https://openapi.longbridge.com/oauth2', 50, LbError, isTimeoutError,
  );
  fetchMode = 'hang';
  const t0 = Date.now();
  await assert.rejects(() => getValidAccessToken({}), (e) => {
    assert.ok(e instanceof LbError, '超时映射进 LbError');
    assert.equal(e.code, 'upstream_timeout', 'code 为 upstream_timeout，不是 token_refresh_failed');
    assert.equal(e.status, 504, 'status 504，不是 401');
    return true;
  }, '令牌刷新挂起应以 upstream_timeout/504 拒绝');
  assert.ok(Date.now() - t0 < 2000, `刷新超时应快速拒绝，实测 ${Date.now() - t0}ms`);
  ok('getValidAccessToken：刷新 fetch 挂起时以 upstream_timeout/504 拒绝（15 秒档）');
}

// ---- 4. enqueue：挂起任务在总超时后拒绝并释放队列，后续任务照常执行 ----
const queueSrc = sliceFn(lbSrc, '// 超时常量（B1）', '\n// snake_case -> camelCase')
  .replace(/^export /gm, '');
function buildQueue() {
  const factory = new Function('LbError', 'sleep',
    queueSrc + '\nreturn { enqueue, ENQUEUE_TASK_TIMEOUT_MS, LB_REST_TIMEOUT_MS, LB_TOKEN_TIMEOUT_MS };');
  return factory(LbError, sleep);
}
{
  const { enqueue, ENQUEUE_TASK_TIMEOUT_MS } = buildQueue();
  assert.equal(ENQUEUE_TASK_TIMEOUT_MS, 180000, '队列任务总超时默认 180 秒');
  const t0 = Date.now();
  await assert.rejects(
    () => enqueue(() => new Promise(() => {}), { timeoutMs: 50 }),
    (e) => {
      assert.ok(e instanceof LbError, '总超时映射进 LbError');
      assert.equal(e.code, 'queue_timeout', 'code 为 queue_timeout');
      assert.equal(e.status, 504, 'status 504');
      return true;
    }, '挂起任务应以 queue_timeout 拒绝');
  assert.ok(Date.now() - t0 < 2000, `总超时应快速拒绝，实测 ${Date.now() - t0}ms`);
  // 队列已释放：后续任务立即执行，不再被挂起的孤儿任务 wedge
  assert.equal(await enqueue(async () => 'ok-after-timeout'), 'ok-after-timeout', '超时后队列可用');
  assert.equal(await enqueue(async () => 'ok-again'), 'ok-again', '队列持续可用');
  ok('enqueue：挂起任务 50ms 后以 queue_timeout/504 拒绝，队列释放，后续任务正常');
}

// ---- 5. enqueue：真串行——重叠到达的任务排队执行，不再绕过队列并发 ----
// 旧实现用全局 inQueue 标志“队列内调用直接执行”，但它无法区分嵌套调用与
// 并发到达的顶层调用，后者也会绕过队列并发执行（串行与上游并发上限名存实亡）。
// 现已删除该 bypass：唯一的嵌套调用（WS 取 OTP）改走 lbRestDirect 直调，
// 其不死锁由 test/sparklines-refresh-burst.mjs 的真实建连场景覆盖。
{
  const { enqueue } = buildQueue();
  const order = [];
  const p1 = enqueue(async () => { order.push('a-start'); await sleep(30); order.push('a-end'); return 'a'; });
  const p2 = enqueue(async () => { order.push('b-start'); return 'b'; });
  assert.deepEqual(await Promise.all([p1, p2]), ['a', 'b'], '返回值按提交顺序');
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start'], '重叠任务串行执行，不并发');
  ok('enqueue：重叠到达的任务真串行，inQueue bypass 已删除');
}

// ---- 6. B2 解耦：刷新片（慢任务）执行期间到达的实时请求，先于下一刷新片执行 ----
// 模拟 cron 刷新：片 1（150ms）→ 片 2（150ms）；实时请求在片 1 执行期间入队。
// 旧 promise 链实现里，片 2 会在片 1 的 await 续延（微任务）里先入队，实时请求
// （宏任务）只能排在片 2 之后；ticket 队列按取号顺序服务，片 2 的号晚于实时
// 请求，实时请求必然先被服务。
{
  const { enqueue } = buildQueue();
  const starts = {}, ends = {};
  const slow = (name, ms) => enqueue(async () => {
    starts[name] = Date.now(); await sleep(ms); ends[name] = Date.now(); return name;
  });
  const t0 = Date.now();
  const pChunk1 = slow('chunk1', 150);
  const pFast = enqueue(async () => { starts.fast = Date.now(); ends.fast = Date.now(); return 'fast'; });
  const pChunk2 = slow('chunk2', 150);
  const results = await Promise.all([pChunk1, pFast, pChunk2]);
  assert.deepEqual(results, ['chunk1', 'fast', 'chunk2'], '完成顺序：片1 → 实时 → 片2');
  assert.ok(ends.fast <= starts.chunk2, `实时请求在片 2 开始前完成（fast 结束 ${ends.fast - t0}ms，片 2 开始 ${starts.chunk2 - t0}ms）`);
  assert.ok(ends.fast - t0 < 2000, `实时请求不等完整刷新，实测 ${ends.fast - t0}ms`);
  ok('B2：实时请求在刷新片之间插队，先于下一片执行，不被 40 秒刷新饿死');
}

// ---- 7. 静态：旧 promise 链与旧抽取循环已删除；刷新函数本身一字未动；5xx 日志与 fetch 超时已接线 ----
// 2026-12-11：抽取循环改为 ticket + 轮询——等待者只 await 自有 sleep 定时器，
// 绝不 await 他请求创建的 promise（workerd 会取消“只等他人 promise、自身无 I/O”
// 的请求，线上 6 路并发 2× HTTP 500 "error code: 1101"，本地复现为 hung 取消）。
{
  assert.ok(!lbSrc.includes('queueTail'), 'promise 链 queueTail 已删除');
  assert.ok(!lbSrc.includes('if (inQueue)'), 'inQueue bypass 语句已删除（嵌套 OTP 改走直调）');
  assert.ok(!lbSrc.includes('pendingQueue'), '待处理任务表 pendingQueue 已删除（ticket 队列无任务表）');
  assert.ok(!lbSrc.includes('pumpQueue'), '抽取循环 pumpQueue 已删除（无浮动 pump promise）');
  assert.ok(lbSrc.includes('async function waitTurn(myTicket)'), '轮询等轮 waitTurn');
  assert.ok(lbSrc.includes('ticketHeartbeat'), '票据心跳（看门狗跳过已死票据）');
  assert.ok(lbSrc.includes('QUEUE_TICKET_STALE_MS'), '票据过期阈值常量');
  assert.ok(lbSrc.includes('await sleep(QUEUE_POLL_MS)'), '等待用自有 sleep 轮询，不 await 他人 promise');
  assert.ok(lbSrc.includes('async function lbRestFetch'), 'REST 原始调用 lbRestFetch');
  assert.ok(lbSrc.includes('async function lbRestDirect'), '队列内直调 lbRestDirect（OTP 用）');
  assert.ok(lbSrc.includes('lbRestDirect(env, token, "GET", "/v1/socket/token")'), 'WS 建连取 OTP 改走直调');
  assert.ok(lbSrc.includes('export const LB_REST_TIMEOUT_MS = 30000;'), 'REST 超时 30 秒');
  assert.ok(lbSrc.includes('export const LB_TOKEN_TIMEOUT_MS = 15000;'), '令牌刷新超时 15 秒');
  assert.ok(lbSrc.includes('export const ENQUEUE_TASK_TIMEOUT_MS = 180000;'), '队列任务总超时 180 秒');
  assert.ok(lbSrc.includes('signal: AbortSignal.timeout(timeoutMs)'), 'fetch 带 AbortSignal.timeout');
  assert.ok(lbSrc.includes('event: "lb_upstream_5xx"'), '上游 5xx 结构化日志');
  assert.ok(lbSrc.includes('event: "lb_ws_error"'), 'WS 错误帧结构化日志');
  // 刷新函数本身未动：仍用原调用字面量，未引入队列标记参数（问题 B 测试的断言仍成立）
  const refreshSrc = sliceFn(actionsSrc, 'export async function refreshSparklinesSnapshot', '\nasync function getnews');
  assert.ok(refreshSrc.includes('wsCandlesticksBatch(env, chunk, "day", 30)'), '刷新仍每片复用现拉批量');
  assert.ok(refreshSrc.includes('wsCandlesticksBatch(env, stillEmpty, "day", 30)'), '刷新仍空的重拉一次');
  assert.ok(!refreshSrc.includes('queue'), '刷新函数未引入队列参数');
  // index.js：5xx 返回日志已接线；oauth.js：两处 fetch 均带超时
  assert.ok(indexSrc.includes('event: "api_5xx"'), 'API 5xx 结构化日志');
  assert.ok(indexSrc.includes('return errJson(e, path);'), 'errJson 收到动作名（路径）');
  assert.ok(oauthSrc.includes('AbortSignal.timeout(LB_TOKEN_TIMEOUT_MS)'), 'OAuth 注册/换 token 均带超时（用常量）');
  ok('静态：promise 链与旧抽取循环已删、ticket 队列与三档超时常量就位；刷新函数未动；5xx 日志接线完成');
}

globalThis.fetch = realFetch;
console.log(`全部通过（${n} 组断言）`);
