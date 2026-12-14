// 最小 protobuf 编解码 + Longbridge 私有协议 v1 帧编解码。
// 依据：
//  - proto 定义：longbridge 0.3.0（hex.pm）protos/api.proto / control.proto
//  - 帧格式：longbridge/openapi-protocol go/v1/header.go（官方 Go 实现）
//    请求头 11 字节：[type=1|verify|gzip|reserve][cmd][request_id BE32]
//                   [timeout BE16 ms][body_len BE24]
//    响应头 10 字节：[type=2|...][cmd][request_id BE32][status][body_len BE24]
//    推送头  5 字节：[type=3|...][cmd][body_len BE24]
//  - 握手：WS URL query ?version=1&codec=1&platform=9
//  - control.Error 的字段号（code=1, msg=2）未在公开 proto 中核实，
//    按 openapi-protobufs 的常规形状假设；解码失败时回退到状态码文案。

// ---------- varint / wire ----------
function encVarint(v) {
  let n = typeof v === "bigint" ? v : BigInt(v);
  const out = [];
  do {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}

class Writer {
  constructor() { this.bytes = []; }
  tag(field, wire) { this.bytes.push(...encVarint((field << 3) | wire)); return this; }
  varint(field, v) {
    if (v === undefined || v === null) return this;
    this.tag(field, 0); this.bytes.push(...encVarint(v)); return this;
  }
  i64(field, v) { return this.varint(field, v); }
  str(field, v) {
    if (v === undefined || v === null) return this;
    const b = new TextEncoder().encode(String(v));
    this.tag(field, 2); this.bytes.push(...encVarint(b.length), ...b); return this;
  }
  bytes(field, v) {
    if (!v || v.length === 0) return this;
    this.tag(field, 2); this.bytes.push(...encVarint(v.length), ...v); return this;
  }
  msg(field, w) { return this.bytes(field, w ? w.finish() : null); }
  repStr(field, arr) { for (const s of arr || []) this.str(field, s); return this; }
  repVarint(field, arr) { for (const v of arr || []) this.varint(field, v); return this; }
  finish() { return new Uint8Array(this.bytes); }
}

function readVarint(buf, pos) {
  let result = 0n, shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7n;
  }
  return [result, pos];
}

// schema: { fieldNo: { name, kind: 'string'|'varint'|'i64'|'bool'|'message'|'raw',
//                      schema?, repeated? } }
// int64 一律返回 Number（时间戳/成交量在安全整数内）；超限则返回字符串。
function decodeMessage(buf, schema) {
  if (!schema) throw new Error("decodeMessage: missing schema");
  const out = {};
  let pos = 0;
  while (pos < buf.length) {
    const [tag, p1] = readVarint(buf, pos); pos = p1;
    const field = Number(tag >> 3n), wire = Number(tag & 7n);
    const def = schema[field];
    if (wire === 0) {
      const [v, p2] = readVarint(buf, pos); pos = p2;
      if (!def) continue;
      const val = def.kind === "bool" ? v !== 0n
        : def.kind === "i64" ? (v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString())
        : Number(v);
      pushVal(out, def, val);
    } else if (wire === 2) {
      const [len, p2] = readVarint(buf, pos); pos = p2;
      const slice = buf.slice(pos, pos + Number(len)); pos += Number(len);
      if (!def) continue;
      let val;
      if (def.kind === "message") val = decodeMessage(slice, def.schema);
      else if (def.kind === "raw") val = slice;
      else val = new TextDecoder().decode(slice);
      pushVal(out, def, val);
    } else if (wire === 5) { pos += 4; } // 32-bit，未用到
    else if (wire === 1) { pos += 8; } // 64-bit，未用到
    else throw new Error(`unsupported protobuf wire type ${wire}`);
  }
  return out;
}
function pushVal(out, def, val) {
  if (def.repeated) { (out[def.name] ??= []).push(val); }
  else out[def.name] = val;
}

// ---------- 消息 schema（字段号来自 api.proto） ----------
const S = {
  prePostQuote: {
    1: { name: "last_done", kind: "string" }, 2: { name: "timestamp", kind: "i64" },
    3: { name: "volume", kind: "i64" }, 4: { name: "turnover", kind: "string" },
    5: { name: "high", kind: "string" }, 6: { name: "low", kind: "string" },
    7: { name: "prev_close", kind: "string" },
  },
  securityQuote: {
    1: { name: "symbol", kind: "string" }, 2: { name: "last_done", kind: "string" },
    3: { name: "prev_close", kind: "string" }, 4: { name: "open", kind: "string" },
    5: { name: "high", kind: "string" }, 6: { name: "low", kind: "string" },
    7: { name: "timestamp", kind: "i64" }, 8: { name: "volume", kind: "i64" },
    9: { name: "turnover", kind: "string" }, 10: { name: "trade_status", kind: "varint" },
    11: { name: "pre_market_quote", kind: "message", schema: null }, // 下面回填
    12: { name: "post_market_quote", kind: "message", schema: null },
    13: { name: "over_night_quote", kind: "message", schema: null },
  },
  staticInfo: {
    1: { name: "symbol", kind: "string" }, 2: { name: "name_cn", kind: "string" },
    3: { name: "name_en", kind: "string" }, 4: { name: "name_hk", kind: "string" },
    5: { name: "listing_date", kind: "string" }, 6: { name: "exchange", kind: "string" },
    7: { name: "currency", kind: "string" }, 8: { name: "lot_size", kind: "varint" },
    9: { name: "total_shares", kind: "i64" }, 10: { name: "circulating_shares", kind: "i64" },
    11: { name: "hk_shares", kind: "i64" }, 12: { name: "eps", kind: "string" },
    13: { name: "eps_ttm", kind: "string" }, 14: { name: "bps", kind: "string" },
    15: { name: "dividend_yield", kind: "string" },
    16: { name: "stock_derivatives", kind: "varint", repeated: true },
    17: { name: "board", kind: "string" },
  },
  line: {
    1: { name: "price", kind: "string" }, 2: { name: "timestamp", kind: "i64" },
    3: { name: "volume", kind: "i64" }, 4: { name: "turnover", kind: "string" },
    5: { name: "avg_price", kind: "string" },
  },
  candlestick: {
    1: { name: "close", kind: "string" }, 2: { name: "open", kind: "string" },
    3: { name: "low", kind: "string" }, 4: { name: "high", kind: "string" },
    5: { name: "volume", kind: "i64" }, 6: { name: "turnover", kind: "string" },
    7: { name: "timestamp", kind: "i64" }, 8: { name: "trade_session", kind: "varint" },
  },
  trade: {
    1: { name: "price", kind: "string" }, 2: { name: "volume", kind: "i64" },
    3: { name: "timestamp", kind: "i64" }, 4: { name: "trade_type", kind: "string" },
    5: { name: "direction", kind: "varint" }, 6: { name: "trade_session", kind: "varint" },
  },
  capitalFlowLine: {
    1: { name: "inflow", kind: "string" }, 2: { name: "timestamp", kind: "i64" },
  },
  capitalDistribution: {
    1: { name: "large", kind: "string" }, 2: { name: "medium", kind: "string" },
    3: { name: "small", kind: "string" },
  },
  calcIndex: {
    1: { name: "symbol", kind: "string" }, 2: { name: "last_done", kind: "string" },
    3: { name: "change_val", kind: "string" }, 4: { name: "change_rate", kind: "string" },
    5: { name: "volume", kind: "i64" }, 6: { name: "turnover", kind: "string" },
    7: { name: "ytd_change_rate", kind: "string" }, 8: { name: "turnover_rate", kind: "string" },
    9: { name: "total_market_value", kind: "string" }, 10: { name: "capital_flow", kind: "string" },
    11: { name: "amplitude", kind: "string" }, 12: { name: "volume_ratio", kind: "string" },
    13: { name: "pe_ttm_ratio", kind: "string" }, 14: { name: "pb_ratio", kind: "string" },
    15: { name: "dividend_ratio_ttm", kind: "string" }, 16: { name: "five_day_change_rate", kind: "string" },
    17: { name: "ten_day_change_rate", kind: "string" }, 18: { name: "half_year_change_rate", kind: "string" },
    19: { name: "five_minutes_change_rate", kind: "string" }, 20: { name: "expiry_date", kind: "string" },
    21: { name: "strike_price", kind: "string" }, 22: { name: "upper_strike_price", kind: "string" },
    23: { name: "lower_strike_price", kind: "string" }, 24: { name: "outstanding_qty", kind: "i64" },
    25: { name: "outstanding_ratio", kind: "string" }, 26: { name: "premium", kind: "string" },
    27: { name: "itm_otm", kind: "string" }, 28: { name: "implied_volatility", kind: "string" },
    29: { name: "warrant_delta", kind: "string" }, 30: { name: "call_price", kind: "string" },
    31: { name: "to_call_price", kind: "string" }, 32: { name: "effective_leverage", kind: "string" },
    33: { name: "leverage_ratio", kind: "string" }, 34: { name: "conversion_ratio", kind: "string" },
    35: { name: "balance_point", kind: "string" }, 36: { name: "open_interest", kind: "i64" },
    37: { name: "delta", kind: "string" }, 38: { name: "gamma", kind: "string" },
    39: { name: "theta", kind: "string" }, 40: { name: "vega", kind: "string" },
    41: { name: "rho", kind: "string" },
  },
  rateLimit: {
    1: { name: "command", kind: "varint" }, 2: { name: "limit", kind: "varint" },
    3: { name: "burst", kind: "varint" },
  },
  authResponse: {
    1: { name: "session_id", kind: "string" }, 2: { name: "expires", kind: "i64" },
    3: { name: "limit", kind: "varint" }, 4: { name: "online", kind: "varint" },
  },
  controlError: {
    1: { name: "code", kind: "varint" }, 2: { name: "msg", kind: "string" },
  },
};
S.securityQuote[11].schema = S.prePostQuote;
S.securityQuote[12].schema = S.prePostQuote;
S.securityQuote[13].schema = S.prePostQuote;

const RESP = {
  // 鉴权响应：control.proto AuthResponse（session_id=1, expires=2, limit=3,
  // online=4），已按官方 proto 核实。ReconnectResponse 字段完全相同。
  authResponse: S.authResponse,
  reconnectResponse: S.authResponse,
  securityQuoteResponse: { 1: { name: "secu_quote", kind: "message", schema: S.securityQuote, repeated: true } },
  securityStaticInfoResponse: { 1: { name: "secu_static_info", kind: "message", schema: S.staticInfo, repeated: true } },
  securityIntradayResponse: {
    1: { name: "symbol", kind: "string" },
    2: { name: "lines", kind: "message", schema: S.line, repeated: true },
  },
  securityCandlestickResponse: {
    1: { name: "symbol", kind: "string" },
    2: { name: "candlesticks", kind: "message", schema: S.candlestick, repeated: true },
  },
  securityTradeResponse: {
    1: { name: "symbol", kind: "string" },
    2: { name: "trades", kind: "message", schema: S.trade, repeated: true },
  },
  capitalFlowIntradayResponse: {
    1: { name: "symbol", kind: "string" },
    2: { name: "capital_flow_lines", kind: "message", schema: S.capitalFlowLine, repeated: true },
  },
  capitalDistributionResponse: {
    1: { name: "symbol", kind: "string" }, 2: { name: "timestamp", kind: "i64" },
    3: { name: "capital_in", kind: "message", schema: S.capitalDistribution },
    4: { name: "capital_out", kind: "message", schema: S.capitalDistribution },
  },
  securityCalcQuoteResponse: {
    1: { name: "security_calc_index", kind: "message", schema: S.calcIndex, repeated: true },
  },
  userQuoteProfileResponse: {
    1: { name: "member_id", kind: "i64" }, 2: { name: "quote_level", kind: "string" },
    3: { name: "subscribe_limit", kind: "varint" }, 4: { name: "history_candlestick_limit", kind: "varint" },
    5: { name: "rate_limit", kind: "message", schema: S.rateLimit, repeated: true },
    6: { name: "quote_level_detail", kind: "raw" },
  },
};

// ---------- 请求编码 ----------
const CMD = {
  HEARTBEAT: 1, AUTH: 2, RECONNECT: 3,
  USER_QUOTE_PROFILE: 4, SUBSCRIPTION: 5, SUBSCRIBE: 6, UNSUBSCRIBE: 7,
  MARKET_TRADE_PERIOD: 8, MARKET_TRADE_DAY: 9, STATIC_INFO: 10, QUOTE: 11,
  TRADE: 17, INTRADAY: 18, CANDLESTICK: 19,
  CAPITAL_FLOW_INTRADAY: 24, CAPITAL_FLOW_DISTRIBUTION: 25,
  CALC_INDEX: 26, HISTORY_CANDLESTICK: 27,
};
// 前端 period 字符串 -> proto Period 枚举（api.proto）
export const PERIOD_ENUM = {
  "1m": 1, "5m": 5, "15m": 15, "30m": 30, "60m": 60,
  day: 1000, week: 2000, month: 3000, year: 4000,
};

export const enc = {
  multiSecurity: (symbols) => new Writer().repStr(1, symbols).finish(),
  security: (symbol) => new Writer().str(1, symbol).finish(),
  trade: (symbol, count) => new Writer().str(1, symbol).varint(2, count).finish(),
  intraday: (symbol, tradeSession) => new Writer().str(1, symbol).varint(2, tradeSession ?? 100).finish(),
  candlestick: (symbol, period, count, tradeSession) =>
    new Writer().str(1, symbol).varint(2, period).varint(3, count).varint(4, 0).varint(5, tradeSession ?? 0).finish(),
  capitalFlow: (symbol) => new Writer().str(1, symbol).finish(),
  calcIndex: (symbols, indexes) => new Writer().repStr(1, symbols).repVarint(2, indexes).finish(),
  historyCandlestick: (symbol, period, date, count, tradeSession) => {
    const offset = new Writer().varint(1, 0).str(2, date).varint(4, count);
    return new Writer().str(1, symbol).varint(2, period).varint(3, 0).varint(4, 1)
      .msg(5, offset).varint(7, tradeSession ?? 0).finish();
  },
  userQuoteProfile: (language) => new Writer().str(1, language || "en").finish(),
  auth: (token) => new Writer().str(1, token).finish(),
  heartbeat: (ts) => new Writer().i64(1, BigInt(ts)).finish(),
};

// ---------- v1 帧 ----------
export function packRequest(cmd, reqId, body, timeoutMs = 30000) {
  const h = new Uint8Array(11);
  h[0] = 0x01; // type=1 request, verify=0, gzip=0
  h[1] = cmd & 0xff;
  h[2] = (reqId >>> 24) & 0xff; h[3] = (reqId >>> 16) & 0xff;
  h[4] = (reqId >>> 8) & 0xff; h[5] = reqId & 0xff;
  const t = Math.min(timeoutMs, 60000);
  h[6] = (t >>> 8) & 0xff; h[7] = t & 0xff;
  h[8] = (body.length >>> 16) & 0xff; h[9] = (body.length >>> 8) & 0xff; h[10] = body.length & 0xff;
  const out = new Uint8Array(11 + body.length);
  out.set(h, 0); out.set(body, 11);
  return out;
}

// 解析一段 WS 二进制消息内的一或多个帧。返回帧数组。
export function parseFrames(data) {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  const frames = [];
  let pos = 0;
  while (pos < buf.length) {
    const b0 = buf[pos];
    const type = b0 & 0x0f, gzip = (b0 >> 5) & 0x1;
    const cmd = buf[pos + 1];
    if (type === 2) { // response，10 字节头
      const reqId = (buf[pos + 2] << 24) | (buf[pos + 3] << 16) | (buf[pos + 4] << 8) | buf[pos + 5];
      const status = buf[pos + 6];
      const len = (buf[pos + 7] << 16) | (buf[pos + 8] << 8) | buf[pos + 9];
      frames.push({ type: "response", cmd, reqId: reqId >>> 0, status, gzip: !!gzip, body: buf.slice(pos + 10, pos + 10 + len) });
      pos += 10 + len;
    } else if (type === 3) { // push，5 字节头
      const len = (buf[pos + 2] << 16) | (buf[pos + 3] << 8) | buf[pos + 4];
      frames.push({ type: "push", cmd, gzip: !!gzip, body: buf.slice(pos + 5, pos + 5 + len) });
      pos += 5 + len;
    } else if (type === 1) { // request（服务端一般不发；防御性处理）
      const reqId = (buf[pos + 2] << 24) | (buf[pos + 3] << 16) | (buf[pos + 4] << 8) | buf[pos + 5];
      const len = (buf[pos + 8] << 16) | (buf[pos + 9] << 8) | buf[pos + 10];
      frames.push({ type: "request", cmd, reqId: reqId >>> 0, gzip: !!gzip, body: buf.slice(pos + 11, pos + 11 + len) });
      pos += 11 + len;
    } else {
      throw new Error(`unknown packet type ${type}`);
    }
  }
  return frames;
}

export async function maybeGunzip(body, gzip) {
  if (!gzip || body.length === 0) return body;
  const ds = new DecompressionStream("gzip");
  const out = await new Response(new Blob([body]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(out);
}

export function decodeResponseBody(frame, schemaName) {
  const schema = RESP[schemaName];
  if (!schema) throw new Error(`unknown response schema: ${schemaName}`);
  return decodeMessage(frame.body, schema);
}

export function decodeErrorBody(body) {
  try { return decodeMessage(body, S.controlError); } catch { return null; }
}

export { CMD, decodeMessage, S };
