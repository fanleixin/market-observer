// Longbridge 接入层：REST（Bearer）+ 行情 WebSocket（Protobuf 私有协议）。
// 官方 Node SDK 为 NAPI 原生模块，无法在 Workers 运行，故手写协议实现
// （见 src/proto.js）。行情直连 wss://openapi-quote.longbridge.com/v2，不走代理。
import { CMD, PERIOD_ENUM, enc, packRequest, parseFrames, maybeGunzip, decodeResponseBody, decodeErrorBody } from "./proto.js";

export const LB_HTTP = "https://openapi.longbridge.com";
export const LB_QUOTE_WS = "wss://openapi-quote.longbridge.com/v2?version=1&codec=1&platform=9";
export const LB_OAUTH = "https://openapi.longbridge.com/oauth2";

export class LbError extends Error {
  constructor(code, message, status = 502) {
    super(message || String(code));
    this.code = code; this.status = status;
  }
}
export const ERR_UNAUTHORIZED = (msg = "未授权：请先在设置页完成 Longbridge 授权") =>
  new LbError("unauthorized", msg, 401);

// ---------- 小工具 ----------
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 超时常量（B1）：单次上游 fetch 不超过 30 秒（与 WS 请求超时对齐），
// 令牌刷新更短（15 秒）；单个队列任务总计不超过 180 秒。
export const LB_REST_TIMEOUT_MS = 30000;
export const LB_TOKEN_TIMEOUT_MS = 15000;
export const ENQUEUE_TASK_TIMEOUT_MS = 180000;
// AbortSignal.timeout 触发时 fetch 以 TimeoutError（AbortError）拒绝；
// 统一识别，映射进 LbError/errJson 约定，不吞掉。
export function isTimeoutError(e) {
  return !!e && (e.name === "TimeoutError" || e.name === "AbortError");
}

// 三 lane ticket 队列 + 全局上游槽位信号量（2026-12-11 问题 1 修复）：
// 根因（实测，见 /tmp/measure-queue.mjs）：旧严格串行队列（在途恒为 1）+
// 300ms 间隔下，首页冷加载突发约 11 个任务总耗时 58.4 秒（快照命中仍 40 秒），
// 等待 p50 31.9 秒、尾部 48 秒，8/11 超出前端 20 秒超时；09:00 cron 刷新片
// 在队头再占约 10 秒。B2 的片间插队属实（片 2 的号晚于实时请求），但在途的
// 片 1 仍会堵住整条队列一个片长（约 10 秒），故 cron 会加重 09:00 窗口。
// 修复：任务级放宽到 4 lane（FIFO 按票号准入，并行跑建连/解析/KV 等待时间，
// 上游调用本身另受下述信号量与 150ms 节流约束）；另加全局上游槽位信号量，
// 任意时刻在途上游调用（REST fetch 或 WS 请求）不超过 4 条——单 lane 的 WS
// 批量已可在途 4 条，3 lane 无信号量合计可达 12 条，远超官方并发 5 上限。
// 两层约束叠加后：并发 ≤4（<5），分发速率 ≤ WS 节流 6.7 次/秒 + REST
// 任务启动间隔 300ms（≤3.3 次/秒），合计 ≤10 次/秒。inQueue bypass 仍删除，
// 不恢复。等待者只 await 自有 sleep(25) 定时器（hung 安全，同 ticket 队列
// 原设计）；看门狗：队首票据心跳停滞超 60 秒即跳过，在途 lane 心跳停滞超
// 60 秒即回收（单次上游调用超时至多 30 秒，60 秒不可能是活任务）。
const QUEUE_CONCURRENCY = 4;
const QUEUE_POLL_MS = 25;
const QUEUE_TICKET_STALE_MS = 60000;
let nextTicket = 0;
let admitCursor = 0; // 下一个可准入的票号（FIFO，片 2 的号晚于实时请求，故实时先行）
let running = 0; // 在途 lane 数
let lastCallAt = 0;
const ticketHeartbeat = new Map(); // ticket -> 最后心跳 ms
const ticketSkipped = new Set(); // 被看门狗跳过的票号
const runningTickets = new Map(); // 在途 ticket -> 最后心跳 ms
async function waitTurn(myTicket) {
  for (;;) {
    ticketHeartbeat.set(myTicket, Date.now());
    if (ticketSkipped.has(myTicket)) {
      ticketSkipped.delete(myTicket);
      // 本票已被看门狗跳过（心跳停滞超 60 秒才可能发生）：不再空等，直接拒绝，
      // 调用方按普通上游错误处理（JSON 错误而非挂起）。
      throw new LbError("queue_skipped", "队列票据已被看门狗跳过，请重试", 503);
    }
    // 看门狗：跳过已死队首票据（活票据心跳新鲜，不会被误跳）；回收已死 lane。
    // 本轮循环除 sleep 外全同步，检查与递增之间无交错，不会多跳一票。
    const headHb = ticketHeartbeat.get(admitCursor);
    if (headHb !== undefined && Date.now() - headHb > QUEUE_TICKET_STALE_MS) {
      ticketSkipped.add(admitCursor);
      ticketHeartbeat.delete(admitCursor);
      admitCursor++;
      continue;
    }
    const now = Date.now();
    for (const [t, hb] of runningTickets) {
      if (now - hb > QUEUE_TICKET_STALE_MS) {
        if (runningTickets.delete(t)) { ticketHeartbeat.delete(t); running--; }
      }
    }
    if (myTicket === admitCursor && running < QUEUE_CONCURRENCY) {
      admitCursor++;
      running++;
      runningTickets.set(myTicket, Date.now());
      return;
    }
    await sleep(QUEUE_POLL_MS);
  }
}
export function enqueue(fn, { timeoutMs = ENQUEUE_TASK_TIMEOUT_MS } = {}) {
  const myTicket = nextTicket++;
  return (async () => {
    try {
      await waitTurn(myTicket);
      const gap = 300 - (Date.now() - lastCallAt);
      if (gap > 0) await sleep(gap);
      lastCallAt = Date.now();
      const hb = setInterval(() => {
        ticketHeartbeat.set(myTicket, Date.now());
        runningTickets.set(myTicket, Date.now());
      }, 5000);
      try {
        return await runTaskWithTimeout({ fn, timeoutMs });
      } finally {
        clearInterval(hb);
      }
    } finally {
      ticketHeartbeat.delete(myTicket);
      if (runningTickets.delete(myTicket)) running--;
    }
  })();
}
async function runOnce(fn) {
  try { return await fn(); }
  catch (e) {
    // 限流退避：服务端提示 0.2 秒后重试，取 1 秒后重试一次。
    if (isRateLimit(e)) { await sleep(1000); lastCallAt = Date.now(); return await fn(); }
    throw e;
  }
}
// 单个任务总超时：与 runOnce 竞速；超时即拒绝并释放队列（clearTimeout 避免
// 任务正常完成后定时器再抛一次未处理拒绝）。
async function runTaskWithTimeout(task) {
  let timer;
  try {
    return await Promise.race([
      runOnce(task.fn),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new LbError("queue_timeout", `上游调用总超时（${task.timeoutMs}ms），队列已释放`, 504));
        }, task.timeoutMs);
      }),
    ]);
  } finally { clearTimeout(timer); }
}
function isRateLimit(e) {
  if (!e) return false;
  const c = String(e.code || "");
  // 429002 为 1 秒窗口限流（数字码，中文 message）；429 系一并覆盖。
  return c.startsWith("429") || c === "301606" ||
    /rate limit|too many|调用上限|限流/i.test(e.message || "");
}

// snake_case -> camelCase（深层），已是 camelCase 的键保持不变。
export function toCamel(v) {
  if (Array.isArray(v)) return v.map(toCamel);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      const ck = k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
      out[ck] = toCamel(val);
    }
    return out;
  }
  return v;
}

// 字符串十进制运算（价格以字符串传输，保持精度，不转浮点）。
function toScaled(s, scale = 6) {
  if (s === null || s === undefined || s === "") return null;
  const neg = String(s).startsWith("-");
  const [i, f = ""] = String(s).replace("-", "").split(".");
  const frac = (f + "000000").slice(0, scale);
  const v = BigInt(i || "0") * 10n ** BigInt(scale) + BigInt(frac || "0");
  return neg ? -v : v;
}
function fromScaled(v, scale = 6, decimals = 3) {
  const neg = v < 0n; const a = neg ? -v : v;
  const div = 10n ** BigInt(scale);
  const int = a / div, frac = a % div;
  let f = frac.toString().padStart(scale, "0").slice(0, decimals).replace(/0+$/, "");
  return (neg ? "-" : "") + int.toString() + (f ? "." + f : "");
}
export function decSub(a, b) { // a - b，保留 3 位小数
  const x = toScaled(a), y = toScaled(b);
  if (x === null || y === null) return "";
  return fromScaled(x - y, 6, 3);
}
export function decChangeRate(last, prev) { // (last-prev)/prev*100，保留 2 位小数
  const x = toScaled(last), y = toScaled(prev);
  if (x === null || y === null || y === 0n) return "";
  const pct = ((x - y) * 100n * 100n) / y; // 放大 100 倍再取整 -> 2 位小数
  return fromScaled(pct, 2, 2);
}

// ---------- KV token 存储 ----------
// 键：auth:client / auth:tokens / auth:pkce:<state>
export async function kvGet(env, key) {
  const raw = await env.MARKET_KV.get(key);
  return raw ? JSON.parse(raw) : null;
}
export async function kvPut(env, key, value, ttlSeconds) {
  const opt = ttlSeconds ? { expirationTtl: ttlSeconds } : undefined;
  await env.MARKET_KV.put(key, JSON.stringify(value), opt);
}
export async function kvDel(env, key) { await env.MARKET_KV.delete(key); }

export async function getTokens(env) { return kvGet(env, "auth:tokens"); }
export async function saveTokens(env, t) {
  await kvPut(env, "auth:tokens", {
    access_token: t.access_token, refresh_token: t.refresh_token,
    expires_at: Date.now() + (t.expires_in || 2592000) * 1000,
    token_type: t.token_type || "Bearer",
    updated_at: new Date().toISOString(),
  });
}
export async function getClient(env) { return kvGet(env, "auth:client"); }

// 取有效 access_token：过期前 5 分钟自动刷新；刷新失败抛未授权（不删除旧 token）。
// B1：刷新 fetch 带 15 秒超时；超时映射为 upstream_timeout/504（上游慢不是授权失效，
// 不应按“请重新授权”处理），进现有 LbError/errJson 约定。
export async function getValidAccessToken(env, { timeoutMs = LB_TOKEN_TIMEOUT_MS } = {}) {
  const t = await getTokens(env);
  if (!t || !t.access_token) throw ERR_UNAUTHORIZED();
  if (t.expires_at && Date.now() < t.expires_at - 300_000) return t.access_token;
  const client = await getClient(env);
  if (!client?.client_id || !t.refresh_token) throw ERR_UNAUTHORIZED("授权已过期，请重新授权");
  let res;
  try {
    res = await fetch(`${LB_OAUTH}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token", client_id: client.client_id, refresh_token: t.refresh_token,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (isTimeoutError(e)) {
      throw new LbError("upstream_timeout", `令牌刷新超时（${timeoutMs / 1000} 秒），请稍后重试`, 504);
    }
    throw e;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new LbError("token_refresh_failed", `令牌刷新失败（${data.error || data.error_description || res.status}），请重新授权`, 401);
  }
  await saveTokens(env, data);
  return data.access_token;
}

// ---------- REST ----------
// B1：单次 fetch 带 30 秒超时（与 WS 请求超时对齐），超时映射为
// upstream_timeout/504，进现有 LbError/errJson 约定。
// B3：上游返回 5xx 时记一行结构化日志（方法 + 路径 + 状态 + cf-ray + 响应体摘要，
// 截断 200 字；不含令牌/密钥），便于下次 503 定性。
// 原始单次调用（不排队、不重试）：lbRest 与 lbRestDirect 共用。
async function lbRestFetch(env, token, method, path, { query = "", body = null, timeoutMs = LB_REST_TIMEOUT_MS } = {}) {
  const url = LB_HTTP + path + (query ? `?${query}` : "");
  let res;
  const slotId = await acquireUpstreamSlot();
  try {
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (isTimeoutError(e)) {
      throw new LbError("upstream_timeout", `上游请求超时：${method} ${path}（${timeoutMs / 1000} 秒）`, 504);
    }
    throw e;
  }
  } finally { releaseUpstreamSlot(slotId); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status >= 500) {
      console.error(JSON.stringify({
        event: "lb_upstream_5xx", method, path, status: res.status,
        cfRay: res.headers?.get?.("cf-ray") ?? null,
        body: JSON.stringify(json).slice(0, 200),
      }));
    }
    throw new LbError(json.code ?? res.status, json.message || `HTTP ${res.status}`, res.status);
  }
  if (json.code !== 0 && json.code !== undefined) {
    throw new LbError(json.code, json.message || "Longbridge 返回错误", 502);
  }
  return json.data !== undefined ? json.data : json;
}
export async function lbRest(env, method, path, opts = {}) {
  const token = await getValidAccessToken(env);
  return enqueue(() => lbRestFetch(env, token, method, path, opts));
}
// ---------- 全局上游槽位信号量 ----------
// Longbridge 官方上限：并发请求不超过 5 个，1 秒内不超过 10 次调用。
// 任务级 lane 放宽到 3 后必须另有全局在途上限，否则 3 lane × 批量并发 4
// 合计 12 条在途 WS 请求会撞上限被快速拒绝。槽位上限取 4（留 1 条余量），
// REST fetch 与 WS 请求共用同一信号量；在途只在单次调用期间持有，
// 不跨调用、不嵌套（OTP 直调时外层任务未持有槽位），故无死锁。
// 等待只 await 自有 sleep(25) 定时器（与 ticket 队列同款 hung 安全）；
// 槽位持有超 60 秒视为已死上下文遗留（单次调用超时至多 30 秒），直接回收。
const MAX_UPSTREAM_INFLIGHT = 4;
const UPSTREAM_SLOT_STALE_MS = 60000;
const upstreamSlots = new Map(); // slotId -> 占用开始 ms
let nextSlotId = 0;
async function acquireUpstreamSlot() {
  const id = nextSlotId++;
  for (;;) {
    const now = Date.now();
    for (const [sid, at] of upstreamSlots) {
      if (now - at > UPSTREAM_SLOT_STALE_MS) upstreamSlots.delete(sid);
    }
    if (upstreamSlots.size < MAX_UPSTREAM_INFLIGHT) {
      upstreamSlots.set(id, Date.now());
      return id;
    }
    await sleep(25);
  }
}
function releaseUpstreamSlot(id) { upstreamSlots.delete(id); }
// 队列内直调：供 withQuoteWS 取 OTP 用——已在队列任务内，再排队会死锁，
// 故不经 enqueue；仍有限流重试一次与 fetch 超时，外层任务总超时兜底。
async function lbRestDirect(env, token, method, path, opts = {}) {
  return runOnce(() => lbRestFetch(env, token, method, path, opts));
}

// ---------- 行情 WebSocket ----------
const STATUS_TEXT = { 0: "成功", 1: "服务端超时", 3: "请求错误", 5: "鉴权失败", 7: "服务端内部错误" };

function packResponse(reqId, cmd, body, status = 0) {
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

class QuoteWS {
  constructor() { this.ws = null; this.reqId = 0; this.pending = new Map(); this.hbTimer = null; }
  async connect(env) {
    const token = await getValidAccessToken(env);
    // OTP：GET /v1/socket/token（Elixir SDK Config.with_socket_token 已核实）。
    // 已在队列任务内，改走 lbRestDirect 直调（不经 enqueue，否则死锁）。
    const otpData = await lbRestDirect(env, token, "GET", "/v1/socket/token");
    const otp = typeof otpData === "string" ? otpData : otpData?.token || otpData?.otp;
    if (!otp) throw new LbError("otp_failed", "获取行情通道 OTP 失败", 502);
    const ws = new WebSocket(LB_QUOTE_WS);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new LbError("ws_timeout", "行情 WebSocket 连接超时", 504)), 15000);
      ws.addEventListener("open", () => { clearTimeout(to); resolve(); }, { once: true });
      ws.addEventListener("error", () => { clearTimeout(to); reject(new LbError("ws_error", "行情 WebSocket 连接失败", 502)); }, { once: true });
    });
    ws.addEventListener("message", (ev) => this.onMessage(ev));
    ws.addEventListener("close", () => this.onClose());
    // 鉴权 cmd=2：AuthRequest{token: otp}
    const auth = await this.request(CMD.AUTH, enc.auth(otp), "authResponse", 15000);
    this.sessionId = auth.session_id;
    // 心跳：每 20s 发 cmd=1
    this.hbTimer = setInterval(() => {
      try { this.send(CMD.HEARTBEAT, enc.heartbeat(Date.now())); } catch { /* 下次重连 */ }
    }, 20000);
  }
  send(cmd, body, reqId) {
    const id = reqId ?? ++this.reqId;
    this.ws.send(packRequest(cmd, id, body));
    return id;
  }
  request(cmd, body, schemaName, timeoutMs = 30000) {
    // 单条 WS 请求占一个全局上游槽位（上限 4，见 acquireUpstreamSlot 注释），
    // 从发包持有到响应/超时/断连结算；send 抛错时立即释放，不占槽位。
    return (async () => {
      const slotId = await acquireUpstreamSlot();
      return new Promise((resolve, reject) => {
        let id;
        try { id = this.send(cmd, body); }
        catch (e) { releaseUpstreamSlot(slotId); reject(e); return; }
        const to = setTimeout(() => {
          this.pending.delete(id);
          releaseUpstreamSlot(slotId);
          reject(new LbError("ws_timeout", `行情请求超时（cmd ${cmd}）`, 504));
        }, timeoutMs);
        this.pending.set(id, { resolve, reject, schemaName, timeout: to, release: () => releaseUpstreamSlot(slotId) });
      });
    })();
  }
  async onMessage(ev) {
    let frames;
    try { frames = parseFrames(ev.data); } catch { return; }
    for (const f of frames) {
      if (f.type === "request" && f.cmd === CMD.HEARTBEAT) {
        // 服务端心跳请求：回响应包
        try { this.ws.send(packResponse(f.reqId, CMD.HEARTBEAT, enc.heartbeat(Date.now()))); } catch { /* ignore */ }
        continue;
      }
      if (f.type !== "response") continue; // push（101-104）本次不订阅，忽略
      const p = this.pending.get(f.reqId);
      if (!p) continue;
      this.pending.delete(f.reqId);
      clearTimeout(p.timeout);
      p.release?.();
      if (f.status !== 0) {
        let msg = STATUS_TEXT[f.status] || `上游错误 status=${f.status}`;
        try {
          const body = await maybeGunzip(f.body, f.gzip);
          const err = decodeErrorBody(body);
          if (err?.msg) msg = `${msg}：${err.msg}`;
          else if (err?.code) msg = `${msg}（code ${err.code}）`;
        } catch { /* 保持默认文案 */ }
        // B3：上游 WS 错误帧结构化日志（命令 + 状态 + 摘要，截断 200 字），
        // 含限流拒绝（status=3）与服务端内部错误（status=7）。
        console.error(JSON.stringify({
          event: "lb_ws_error", cmd: f.cmd, status: f.status, msg: String(msg).slice(0, 200),
        }));
        p.reject(new LbError(`ws_status_${f.status}`, msg, 502));
        continue;
      }
      try {
        const body = await maybeGunzip(f.body, f.gzip);
        p.resolve(p.schemaName ? decodeResponseBody({ body }, p.schemaName) : body);
      } catch (e) { p.reject(new LbError("ws_decode", `响应解码失败：${e.message}`, 502)); }
    }
  }
  onClose() {
    if (this.hbTimer) clearInterval(this.hbTimer);
    for (const [, p] of this.pending) { clearTimeout(p.timeout); p.release?.(); p.reject(new LbError("ws_closed", "行情连接已关闭", 502)); }
    this.pending.clear();
  }
  close() { try { this.ws?.close(); } catch { /* ignore */ } if (this.hbTimer) clearInterval(this.hbTimer); }
}

// 打开一次 WS、执行 fn(client)、关闭。整个过程串行排队。
export async function withQuoteWS(env, fn) {
  return enqueue(async () => {
    const c = new QuoteWS();
    try { await c.connect(env); return await fn(c); }
    finally { c.close(); }
  });
}

// ---------- WS 便捷调用 ----------
export async function wsQuote(env, symbols) {
  return withQuoteWS(env, (c) => c.request(CMD.QUOTE, enc.multiSecurity(symbols), "securityQuoteResponse"));
}
export async function wsStaticInfo(env, symbols) {
  return withQuoteWS(env, (c) => c.request(CMD.STATIC_INFO, enc.multiSecurity(symbols), "securityStaticInfoResponse"));
}
export async function wsIntraday(env, symbol) {
  return withQuoteWS(env, (c) => c.request(CMD.INTRADAY, enc.intraday(symbol, 100), "securityIntradayResponse"));
}
export async function wsCandlesticks(env, symbol, period, count) {
  const p = PERIOD_ENUM[period];
  if (p === undefined) throw new LbError("bad_period", `不支持的 K 线周期：${period}`, 400);
  return withQuoteWS(env, async (c) => {
    if (count <= 1000) {
      return c.request(CMD.CANDLESTICK, enc.candlestick(symbol, p, count, 0), "securityCandlestickResponse");
    }
    // 超 1000 根：先取最新 1000，再用 cmd 27 按日期向历史分页回溯。
    const first = await c.request(CMD.CANDLESTICK, enc.candlestick(symbol, p, 1000, 0), "securityCandlestickResponse");
    let all = [...(first.candlesticks || [])];
    let guard = 0;
    while (all.length < count && all.length > 0 && guard++ < 20) {
      const oldest = all[0];
      const d = new Date((typeof oldest.timestamp === "number" ? oldest.timestamp : 0) * 1000);
      const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
      const want = Math.min(1000, count - all.length);
      const page = await c.request(CMD.HISTORY_CANDLESTICK,
        enc.historyCandlestick(symbol, p, date, want, 0),
        "securityCandlestickResponse");
      const got = page.candlesticks || [];
      if (!got.length) break;
      all = [...got, ...all];
      if (got.length < want) break; // 上游已无更多历史数据
    }
    return { symbol, candlesticks: all.slice(-count) };
  });
}
export async function wsTrades(env, symbol, count = 20) {
  return withQuoteWS(env, (c) => c.request(CMD.TRADE, enc.trade(symbol, count), "securityTradeResponse"));
}

// ---------- 单连接批量请求 ----------
// 背景：每次 withQuoteWS 都要新建连接（OTP + 握手 + 鉴权约 2 秒），且全部调用
// 经 enqueue 全局串行。逐符号建连时，50 符号的迷你线要 ~123 秒，且连续建连
// 过多会被上游限流，后半段请求失败后被静默吞成空线（实测前 25 个有数据、
// 后 25 个全空）。以下助手只建一次连接，在其上分批并发跑完同类请求。
// 每批 Promise.allSettled 且全部 await，不留孤儿 promise；单条失败只影响该条。
// 并发与速率上限：Longbridge 官方文档（open.longbridge.com/docs）规定 Quote API
// “1 秒内不超过 10 次调用，且并发请求不超过 5 个”。并发 4 只保证在途 ≤5，
// 管不住速率：单条往返约 0.15 秒时，并发 4 的瞬时吞吐约 27 次/秒，仍超
// 1 秒 10 次上限，超出的请求被上游快速拒绝——2026-12-11 刷新快照实测：
// 两片首轮 27/50、16/30，重拉也只回 19 只（两次皆然）；固定 1 秒窗口模型
// 与实测吻合（每片约 2 秒跨 2–3 个窗口，每窗口至多 10 次通过）。故分发
// 每条请求前再按 WS_PACE_MS 节流：150ms 间隔 → 持续约 6.7 次/秒，任意
// 1 秒窗口内至多约 7 次本批量请求，余量留给同窗口的鉴权等零星请求。
// 节流器是模块级单例：各批量调用经 enqueue 串行执行，但片与片、批量与
// 重拉之间无停顿，片尾 + 下一片头仍可撞进同一窗口，故必须跨调用共享
// 同一个节流状态。paceMs 仅供测试复现无节流的上游拒绝（传 0 关闭节流），
// 生产调用一律用默认值。
export const WS_PACE_MS = 150;
let wsPaceChain = Promise.resolve();
let wsLastDispatchAt = 0;
async function paceWsSend(paceMs) {
  if (!paceMs) return;
  const slot = wsPaceChain.then(async () => {
    const wait = paceMs - (Date.now() - wsLastDispatchAt);
    if (wait > 0) await sleep(wait);
    wsLastDispatchAt = Date.now();
  });
  wsPaceChain = slot.catch(() => {});
  await slot;
}
async function runBatch(c, jobs, concurrency = 4, paceMs = WS_PACE_MS) {
  const out = new Array(jobs.length);
  for (let i = 0; i < jobs.length; i += concurrency) {
    const chunk = jobs.slice(i, i + concurrency);
    const results = await Promise.allSettled(chunk.map(async (j) => {
      await paceWsSend(paceMs);
      return j(c);
    }));
    results.forEach((r, k) => {
      out[i + k] = r.status === "fulfilled" ? { ok: true, value: r.value } : { ok: false, error: r.reason };
    });
  }
  return out;
}
// 报价 + 静态信息共用一条连接（原先两次建连串行，约 4.5 秒，现约一次建连）。
export async function wsQuoteAndStatic(env, symbols) {
  return withQuoteWS(env, async (c) => {
    const q = await c.request(CMD.QUOTE, enc.multiSecurity(symbols), "securityQuoteResponse");
    const s = await c.request(CMD.STATIC_INFO, enc.multiSecurity(symbols), "securityStaticInfoResponse");
    return { quote: q, staticInfo: s };
  });
}
// 批量日 K（count <= 1000，不走历史分页；迷你线只要 30 根）。
// concurrency 默认 4：官方上限为并发 5 个（见 runBatch 上方注释），4 留有余量；
// paceMs 默认 150：官方另有 1 秒 10 次上限，见 runBatch 上方注释——并发 4
// 管不住速率，必须再节流。显式传参仅供测试复现上游拒绝，生产调用一律用默认值。
export async function wsCandlesticksBatch(env, symbols, period, count, { concurrency = 4, paceMs = WS_PACE_MS } = {}) {
  const p = PERIOD_ENUM[period];
  if (p === undefined) throw new LbError("bad_period", `不支持的 K 线周期：${period}`, 400);
  if (count > 1000) throw new LbError("bad_request", "批量 K 线单次最多 1000 根", 400);
  return withQuoteWS(env, async (c) => {
    const results = await runBatch(c, symbols.map((s) => (cc) =>
      cc.request(CMD.CANDLESTICK, enc.candlestick(s, p, count, 0), "securityCandlestickResponse")), concurrency, paceMs);
    return results.map((r, i) => ({
      symbol: symbols[i], ok: r.ok, error: r.ok ? null : r.error,
      candlesticks: r.ok ? (r.value.candlesticks || []) : [],
    }));
  });
}
// 批量当日分时线。
// 与日 K 共用同一速率上限与节流，见 runBatch 上方注释。
export async function wsIntradayBatch(env, symbols, { paceMs = WS_PACE_MS } = {}) {
  return withQuoteWS(env, async (c) => {
    const results = await runBatch(c, symbols.map((s) => (cc) =>
      cc.request(CMD.INTRADAY, enc.intraday(s, 100), "securityIntradayResponse")), 4, paceMs);
    return results.map((r, i) => ({
      symbol: symbols[i], ok: r.ok, error: r.ok ? null : r.error,
      lines: r.ok ? (r.value.lines || []) : [],
    }));
  });
}
export async function wsCapitalFlow(env, symbol) {
  return withQuoteWS(env, async (c) => {
    const flow = await c.request(CMD.CAPITAL_FLOW_INTRADAY, enc.capitalFlow(symbol), "capitalFlowIntradayResponse");
    const dist = await c.request(CMD.CAPITAL_FLOW_DISTRIBUTION, enc.capitalFlow(symbol), "capitalDistributionResponse");
    return { flow, dist };
  });
}
export async function wsCalcIndex(env, symbols, indexes) {
  return withQuoteWS(env, (c) => c.request(CMD.CALC_INDEX, enc.calcIndex(symbols, indexes), "securityCalcQuoteResponse"));
}
export async function wsUserQuoteProfile(env) {
  return withQuoteWS(env, (c) => c.request(CMD.USER_QUOTE_PROFILE, enc.userQuoteProfile("zh-CN"), "userQuoteProfileResponse"));
}
