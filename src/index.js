// 市场观察 Worker 入口：/api/* 后端 + /oauth/callback + 静态前端 + cron。
import { ACTIONS, refreshDaily, refreshSparklinesSnapshot, sparklinesSnapshotStatus, SPARKS_SNAP_KEY } from "./actions.js";
import { prepare, complete, status, testConnection, handleCallback, clearAuth, saveClient, registerNew } from "./oauth.js";
import { LbError } from "./lb.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
// B3：返回 5xx 时记一行结构化日志（动作名 + 错误码 + 状态 + 摘要，截断 200 字），
// 不含令牌/密钥；4xx 及以下不记，避免正常错误刷屏。
function logApi5xx(action, code, status, message) {
  if (status < 500) return;
  console.error(JSON.stringify({
    event: "api_5xx", action: action ?? null, code, status,
    message: String(message ?? "").slice(0, 200),
  }));
}
function errJson(e, action) {
  const code = e instanceof LbError ? e.code : "internal_error";
  const status = e instanceof LbError ? e.status : 500;
  const message = e?.message || "服务器内部错误";
  if (!(e instanceof LbError)) console.error(e);
  logApi5xx(action, code, status, message);
  return json({ error: { code, message } }, status);
}

async function readBody(request) {
  if (request.method !== "POST") return {};
  const text = await request.text();
  if (!text.trim()) return {};
  try { return JSON.parse(text); }
  catch { throw new LbError("bad_request", "请求体不是合法 JSON", 400); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      // OAuth 生产回调
      if (path === "/oauth/callback" && request.method === "GET") {
        return await handleCallback(env, url);
      }
      // 授权类接口
      if (path === "/api/auth/prepare" && request.method === "POST") return json(await prepare(env, url.origin));
      if (path === "/api/auth/complete" && request.method === "POST") return json(await complete(env, await readBody(request)));
      if (path === "/api/auth/status" && request.method === "GET") return json(await status(env, url.origin));
      if (path === "/api/auth/test" && request.method === "POST") return json(await testConnection(env));
      if (path === "/api/auth/clear" && request.method === "POST") return json(await clearAuth(env));
      if (path === "/api/auth/client" && request.method === "POST") return json(await saveClient(env, await readBody(request), url.origin));
      if (path === "/api/auth/register" && request.method === "POST") return json(await registerNew(env, url.origin));
      // 诊断接口（显式路由，不进 ACTIONS 表，避免动作名歧义）：
      // POST /api/refresh-sparklines 手动触发一次自选迷你线快照刷新——cron 未命中时
      // 定位用：区分“cron 没触发”和“刷新在 cron 上下文里失败”。失败时按项目现有
      // 错误约定（errJson 同款：LbError 原样透传 code/message/status，非 LbError
      // 记 internal_error/500），另附 durationMs 与已收集的 chunks，不返回假成功。
      if (path === "/api/refresh-sparklines" && request.method === "POST") {
        const started = Date.now();
        const chunks = [];
        try {
          const r = await refreshSparklinesSnapshot(env, (c) => { chunks.push(c); });
          return json({
            ok: true, cached: r.cached, symbols: r.symbols, writes: r.writes,
            chunks, key: SPARKS_SNAP_KEY, at: r.at, durationMs: Date.now() - started,
          });
        } catch (e) {
          const code = e instanceof LbError ? e.code : "internal_error";
          const status = e instanceof LbError ? e.status : 500;
          const message = e?.message || "服务器内部错误";
          if (!(e instanceof LbError)) console.error(e);
          logApi5xx("refresh-sparklines", code, status, message);
          return json({
            ok: false, error: { code, message },
            durationMs: Date.now() - started, chunks, key: SPARKS_SNAP_KEY,
          }, status);
        }
      }
      // GET /api/sparklines-snapshot-status：快照状态查询（放 405 默认分支之前）。
      if (path === "/api/sparklines-snapshot-status" && request.method === "GET") {
        return json(await sparklinesSnapshotStatus(env));
      }
      // 动作接口：POST /api/<动作名>
      if (path.startsWith("/api/") && request.method === "POST") {
        const action = path.slice("/api/".length).replace(/\/$/, "");
        const fn = ACTIONS[action];
        if (!fn) return json({ error: { code: "unknown_action", message: `未知动作：${action}` } }, 404);
        return json(await fn(env, await readBody(request)));
      }
      if (path.startsWith("/api/")) {
        return json({ error: { code: "method_not_allowed", message: "接口仅支持 POST" } }, 405);
      }
      // 其余请求：静态前端（public/）
      if (env.ASSETS) return await env.ASSETS.fetch(request);
      return new Response(
        "<!doctype html><meta charset=utf-8><title>市场观察</title><h1>市场观察后端已启动</h1><p>前端静态资源尚未部署（public/）。API 见 /api/*。</p>",
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    } catch (e) {
      return errJson(e, path);
    }
  },

  // cron：每天 02:00 预热财经日历与市场温度快照；每 10 分钟预热自选迷你线快照。
  // event.cron 区分触发来源：迷你线快照每次触发都刷新（日 K 日内几乎不变，
  // 10 分钟粒度足够），日历/市场温度只在每天 02:00 的触发里刷新。
  async scheduled(event, env) {
    try {
      const r = await refreshSparklinesSnapshot(env);
      console.log(`refresh-sparklines done: cached=${r.cached}/${r.symbols} writes=${r.writes ?? 0} at=${r.at}`);
    } catch (e) {
      console.error(`refresh-sparklines failed: ${e.message}`);
    }
    if (event.cron === "0 2 * * *") {
      try {
        const r = await refreshDaily(env);
        console.log(`refreshdaily done: cached=${r.cached} date=${r.date}`);
      } catch (e) {
        console.error(`refreshdaily failed: ${e.message}`);
      }
    }
  },
};
