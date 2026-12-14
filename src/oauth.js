// OAuth 2.0：动态注册公开客户端（无 secret）+ 授权码 + PKCE S256。
// redirect_uri 按请求 origin 推导为 <origin>/oauth/callback，部署到任意域名
// （Cloudflare 默认域名或自定义域名）均零配置可用；如需固定回调地址，可设置环境变量
// OAUTH_REDIRECT_URI 覆盖（须与实际可达的回调地址一致）。动态注册的
// redirect_uris、授权请求与换 token 三处始终使用同一推导值，保证一致。
// 令牌只存 KV，永不返回给前端；状态接口只给掩码信息。
import { LB_OAUTH, LB_TOKEN_TIMEOUT_MS, isTimeoutError, kvGet, kvPut, kvDel, saveTokens, getClient, getTokens, getValidAccessToken, wsQuote, LbError, ERR_UNAUTHORIZED } from "./lb.js";

export function redirectUriFor(env, origin) {
  if (env?.OAUTH_REDIRECT_URI) return env.OAUTH_REDIRECT_URI;
  return origin ? `${origin}/oauth/callback` : null;
}
const CLIENT_NAME = "市场观察";
const PKCE_TTL = 600; // state/verifier 有效 10 分钟

function b64url(bytes) {
  let s = "";
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function randHex(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function pkcePair() {
  const v = new Uint8Array(64);
  crypto.getRandomValues(v);
  const verifier = b64url(v); // 86 字符，43-128 范围内
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(digest) };
}
const tail = (id) => (id ? id.slice(-4) : "");

// 向 Longbridge 动态注册一个公开客户端（无 secret），并保存到 KV。
// B1：注册 fetch 带 15 秒超时，超时映射为 upstream_timeout/504。
async function doRegister(env, redirectUri) {
  let res;
  try {
    res = await fetch(`${LB_OAUTH}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: CLIENT_NAME,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
      signal: AbortSignal.timeout(LB_TOKEN_TIMEOUT_MS),
    });
  } catch (e) {
    if (isTimeoutError(e)) throw new LbError("upstream_timeout", "注册 OAuth 客户端超时（15 秒），请稍后重试", 504);
    throw e;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.client_id) {
    throw new LbError("register_failed", `注册 OAuth 客户端失败（${data.error || data.error_description || res.status}）`, 502);
  }
  const client = { client_id: data.client_id, redirect_uri: redirectUri, created_at: new Date().toISOString() };
  await kvPut(env, "auth:client", client);
  return { client, autoRegistered: true };
}

// 注册客户端：KV 中已有且其 redirect_uri 与当前推导值一致时直接复用；
// 换域名后旧客户端的 redirect_uris 不含新回调，必须重新注册，且旧令牌绑定
// 旧 client_id 一并清除（即换域名需重新授权，建议固定用一个域名访问）。
async function ensureClient(env, redirectUri) {
  const existing = await getClient(env);
  if (existing?.client_id && existing.redirect_uri === redirectUri) {
    return { client: existing, autoRegistered: false };
  }
  const r = await doRegister(env, redirectUri);
  if (existing?.client_id) {
    await kvDel(env, "auth:tokens");
    await clearPendingPkce(env);
  }
  return r;
}

// 清除全部待处理的 PKCE state（换客户端/清除授权时调用）。
async function clearPendingPkce(env) {
  const list = await env.MARKET_KV.list({ prefix: "auth:pkce:" });
  for (const k of list.keys) await kvDel(env, k.name);
}

// POST /api/auth/prepare —— 生成授权链接（必要时先动态注册客户端）。
export async function prepare(env, origin) {
  const redirectUri = redirectUriFor(env, origin);
  if (!redirectUri) throw new LbError("bad_request", "无法推导 OAuth 回调地址", 400);
  const { client, autoRegistered } = await ensureClient(env, redirectUri);
  const state = randHex(16); // 32 hex
  const { verifier, challenge } = await pkcePair();
  await kvPut(env, `auth:pkce:${state}`, { code_verifier: verifier, redirect_uri: redirectUri, created_at: Date.now() }, PKCE_TTL);
  const q = new URLSearchParams({
    response_type: "code", client_id: client.client_id, redirect_uri: redirectUri,
    scope: "3", state, code_challenge: challenge, code_challenge_method: "S256",
  });
  return {
    authorizeUrl: `https://openapi.longbridge.com/oauth2/authorize?${q}`,
    autoRegistered,
    clientIdTail: tail(client.client_id),
  };
}

// 用 code + verifier 换 token 并存 KV。返回 {expiresAt}。
// B1：换 token fetch 带 15 秒超时，超时映射为 upstream_timeout/504。
async function exchangeCode(env, client, code, verifier, redirectUri) {
  let res;
  try {
    res = await fetch(`${LB_OAUTH}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code", client_id: client.client_id,
        redirect_uri: redirectUri, code, code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(LB_TOKEN_TIMEOUT_MS),
    });
  } catch (e) {
    if (isTimeoutError(e)) throw new LbError("upstream_timeout", "换取令牌超时（15 秒），请稍后重试", 504);
    throw e;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new LbError(data.error || "token_exchange_failed", `换取令牌失败：${data.error_description || data.error || res.status}`, 502);
  }
  await saveTokens(env, data);
  return { expiresAt: new Date(Date.now() + (data.expires_in || 2592000) * 1000).toISOString() };
}

// GET /oauth/callback?code&state —— 严格校验 state 后换 token，重定向回设置页。
export async function handleCallback(env, url) {
  const err = url.searchParams.get("error");
  const fail = (code) => Response.redirect(`${url.origin}/#/settings?authorized=0&error=${encodeURIComponent(code)}`, 302);
  if (err) return fail(err);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return fail("missing_code_or_state");
  const pkce = await kvGet(env, `auth:pkce:${state}`);
  if (!pkce?.code_verifier) return fail("invalid_state");
  await kvDel(env, `auth:pkce:${state}`);
  const client = await getClient(env);
  if (!client?.client_id) return fail("no_client");
  try {
    await exchangeCode(env, client, code, pkce.code_verifier, pkce.redirect_uri || `${url.origin}/oauth/callback`);
  } catch (e) {
    return fail(e.code || "exchange_failed");
  }
  return Response.redirect(`${url.origin}/#/settings?authorized=1`, 302);
}

// POST /api/auth/complete —— 粘贴回调备用：{code, state?}。
export async function complete(env, body) {
  const code = body?.code;
  if (!code) throw new LbError("bad_request", "缺少 code", 400);
  let state = body?.state;
  let pkce = null;
  if (state) {
    pkce = await kvGet(env, `auth:pkce:${state}`);
    if (!pkce?.code_verifier) throw new LbError("invalid_state", "state 无效或已过期", 400);
  } else {
    const list = await env.MARKET_KV.list({ prefix: "auth:pkce:" });
    if (list.keys.length === 0) throw new LbError("no_pending_auth", "没有待完成的授权，请先调用 /api/auth/prepare", 400);
    if (list.keys.length > 1) throw new LbError("ambiguous_state", "存在多个待完成授权，请提供 state", 400);
    state = list.keys[0].name.slice("auth:pkce:".length);
    pkce = await kvGet(env, `auth:pkce:${state}`);
  }
  await kvDel(env, `auth:pkce:${state}`);
  const client = await getClient(env);
  if (!client?.client_id) throw new LbError("no_client", "未注册 OAuth 客户端", 400);
  const r = await exchangeCode(env, client, code, pkce.code_verifier, pkce.redirect_uri || client.redirect_uri);
  return { ok: true, clientIdTail: tail(client.client_id), expiresAt: r.expiresAt };
}

// POST /api/auth/clear —— 清除授权：删客户端、令牌与待处理 PKCE。
export async function clearAuth(env) {
  await kvDel(env, "auth:client");
  await kvDel(env, "auth:tokens");
  await clearPendingPkce(env);
  return { ok: true };
}

// POST /api/auth/client —— 高级：手动保存已有 Client ID（替换旧客户端）。
// 公开客户端没有密钥，传入的 clientSecret 会被忽略、不保存。
export async function saveClient(env, body, origin) {
  const cid = typeof body?.clientId === "string" ? body.clientId.trim() : "";
  if (!cid || /\s/.test(cid) || cid.length < 8) throw new LbError("bad_request", "Client ID 无效", 400);
  await kvPut(env, "auth:client", { client_id: cid, redirect_uri: redirectUriFor(env, origin), created_at: new Date().toISOString(), manual: true });
  await kvDel(env, "auth:tokens");
  await clearPendingPkce(env);
  return { ok: true, clientIdTail: tail(cid) };
}

// POST /api/auth/register —— 高级：强制注册一个新客户端并替换旧客户端。
export async function registerNew(env, origin) {
  const redirectUri = redirectUriFor(env, origin);
  if (!redirectUri) throw new LbError("bad_request", "无法推导 OAuth 回调地址", 400);
  const { client } = await doRegister(env, redirectUri);
  await kvDel(env, "auth:tokens");
  await clearPendingPkce(env);
  return { ok: true, clientIdTail: tail(client.client_id), autoRegistered: true };
}

// GET /api/auth/status —— 只返回掩码状态。
export async function status(env, origin) {
  const client = await getClient(env);
  const tokens = await getTokens(env);
  const list = await env.MARKET_KV.list({ prefix: "auth:pkce:" });
  return {
    clientIdTail: tail(client?.client_id),
    configured: !!tokens?.access_token,
    expiresAt: tokens?.expires_at ? new Date(tokens.expires_at).toISOString() : null,
    hasClient: !!client?.client_id,
    pendingAuth: list.keys.length > 0,
    redirectUri: redirectUriFor(env, origin) || client?.redirect_uri || null,
    updatedAt: tokens?.updated_at || client?.created_at || null,
  };
}

// 两阶段连接测试：① token 有效；② WS 拉取真实报价。
export async function testConnection(env) {
  await getValidAccessToken(env); // 未授权/刷新失败时抛错
  const res = await wsQuote(env, ["700.HK", "SPCX.US"]);
  const quotes = res.secu_quote || [];
  const price = (sym) => quotes.find((q) => q.symbol === sym)?.last_done;
  const hk = price("700.HK"), us = price("SPCX.US");
  if (!hk && !us) throw new LbError("quote_failed", "行情通道拉取失败：未返回报价", 502);
  return {
    connected: true,
    message: `连接成功：OAuth 令牌有效，行情通道（WebSocket）拉取正常（700.HK 最新价 ${hk ?? "—"}；SPCX.US 最新价 ${us ?? "—"}）`,
  };
}
