// 回归测试：WS 响应帧解码（合成帧，按官方 proto 形状构造）。
// 官方依据：longbridge 0.3.0 protos/api.proto / control.proto
// （vendored from longbridge/openapi-protobufs gen/go/v0.7.0）。
// 用法：node test/proto-decode.mjs
// 覆盖：cmd 2 鉴权、4 用户行情信息、10 基础信息、11 行情、17 成交、
// 18 分时、19/27 K 线、24/25 资金流、26 指标数据；多帧拼接；gzip 体。
// 注意：本文件只用合成数据，不含任何真实令牌/会话。
import { gzipSync } from "node:zlib";
import {
  CMD, parseFrames, maybeGunzip, decodeResponseBody,
} from "../src/proto.js";

// ---- 独立的最小 protobuf 编码器（与 src/proto.js 的 Writer 无关，
//      避免“自己编自己解”掩盖 bug） ----
function varint(v) {
  let n = BigInt(v);
  const out = [];
  do {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}
const tag = (f, w) => varint((f << 3) | w);
const str = (f, s) => {
  const b = new TextEncoder().encode(s);
  return [...tag(f, 2), ...varint(b.length), ...b];
};
const vint = (f, v) => [...tag(f, 0), ...varint(v)];
const msg = (f, bytes) => [...tag(f, 2), ...varint(bytes.length), ...bytes];
const bytes = (arr) => new Uint8Array(arr);

// ---- v1 响应帧：[type=2][cmd][reqId BE32][status][bodyLen BE24] + body ----
function responseFrame(cmd, reqId, body, status = 0, gzip = false) {
  const h = new Uint8Array(10);
  h[0] = gzip ? 0x22 : 0x02; // type=2, gzip 位在 bit5
  h[1] = cmd & 0xff;
  h[2] = (reqId >>> 24) & 0xff; h[3] = (reqId >>> 16) & 0xff;
  h[4] = (reqId >>> 8) & 0xff; h[5] = reqId & 0xff;
  h[6] = status;
  h[7] = (body.length >>> 16) & 0xff; h[8] = (body.length >>> 8) & 0xff; h[9] = body.length & 0xff;
  const out = new Uint8Array(10 + body.length);
  out.set(h, 0); out.set(body, 10);
  return out;
}

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// 对一帧做“线上 onMessage 成功分支”的完整步骤：parseFrames -> maybeGunzip -> decode
async function decodeFrame(frameBytes, schemaName) {
  const [f] = parseFrames(frameBytes);
  const body = await maybeGunzip(f.body, f.gzip);
  return decodeResponseBody({ body }, schemaName);
}

async function main() {
  console.log("== cmd 2 AuthResponse（control.proto: session_id=1, expires=2, limit=3, online=4） ==");
  const authBody = bytes([
    ...str(1, "sess-9f31ab"), ...vint(2, 1790000000), ...vint(3, 100), ...vint(4, 1),
  ]);
  try {
    const auth = await decodeFrame(responseFrame(CMD.AUTH, 1, authBody), "authResponse");
    check("auth session_id", auth.session_id === "sess-9f31ab", JSON.stringify(auth));
    check("auth expires", auth.expires === 1790000000, JSON.stringify(auth));
    check("auth limit/online", auth.limit === 100 && auth.online === 1, JSON.stringify(auth));
  } catch (e) {
    fail++;
    console.log(`  FAIL auth decode threw: ${e.constructor.name}: ${e.message}`);
  }

  console.log("== cmd 11 SecurityQuoteResponse（两标的，含 pre/post/overnight 嵌套） ==");
  const prePost = bytes([...str(1, "350.500"), ...vint(2, 1765344000), ...vint(3, 1200),
    ...str(4, "420600.00"), ...str(5, "352.000"), ...str(6, "349.000"), ...str(7, "348.000")]);
  const q700 = bytes([
    ...str(1, "700.HK"), ...str(2, "351.600"), ...str(3, "348.000"), ...str(4, "349.200"),
    ...str(5, "353.000"), ...str(6, "348.400"), ...vint(7, 1765344000), ...vint(8, 12345678),
    ...str(9, "4335123456.00"), ...vint(10, 0),
    ...msg(11, prePost), ...msg(12, prePost), ...msg(13, prePost),
  ]);
  const qSpcx = bytes([
    ...str(1, "SPCX.US"), ...str(2, "137.980"), ...str(3, "137.500"), ...str(4, "137.600"),
    ...str(5, "138.200"), ...str(6, "137.400"), ...vint(7, 1765344000), ...vint(8, 987654),
    ...str(9, "136123456.00"), ...vint(10, 0),
  ]);
  const quoteBody = bytes([...msg(1, q700), ...msg(1, qSpcx)]);
  const quotes = await decodeFrame(responseFrame(CMD.QUOTE, 2, quoteBody), "securityQuoteResponse");
  check("quote count", quotes.secu_quote?.length === 2, JSON.stringify(quotes).slice(0, 200));
  check("700.HK last_done", quotes.secu_quote?.[0]?.last_done === "351.600");
  check("700.HK pre_market nested", quotes.secu_quote?.[0]?.pre_market_quote?.last_done === "350.500"
    && quotes.secu_quote?.[0]?.over_night_quote?.prev_close === "348.000");
  check("SPCX.US last_done", quotes.secu_quote?.[1]?.last_done === "137.980");

  console.log("== cmd 10 StaticInfo / cmd 4 UserQuoteProfile ==");
  const staticBody = bytes([...msg(1, bytes([
    ...str(1, "700.HK"), ...str(2, "腾讯控股"), ...str(3, "TENCENT"), ...str(6, "SEHK"),
    ...str(7, "HKD"), ...vint(8, 1), ...vint(9, 9594049000), ...vint(16, 1), ...vint(16, 2), ...str(17, "主板"),
  ]))]);
  const st = await decodeFrame(responseFrame(CMD.STATIC_INFO, 3, staticBody), "securityStaticInfoResponse");
  check("static name_cn/board", st.secu_static_info?.[0]?.name_cn === "腾讯控股" && st.secu_static_info?.[0]?.board === "主板");
  check("static repeated derivatives", eq(st.secu_static_info?.[0]?.stock_derivatives, [1, 2]));
  const profileBody = bytes([
    ...vint(1, 123456789), ...str(2, "LV1"), ...vint(3, 500), ...vint(4, 1000),
    ...msg(5, bytes([...vint(1, 11), ...vint(2, 10), ...vint(3, 5)])),
    ...msg(5, bytes([...vint(1, 18), ...vint(2, 10), ...vint(3, 5)])),
  ]);
  const prof = await decodeFrame(responseFrame(CMD.USER_QUOTE_PROFILE, 4, profileBody), "userQuoteProfileResponse");
  check("profile member/level", prof.member_id === 123456789 && prof.quote_level === "LV1");
  check("profile rate_limit repeated", prof.rate_limit?.length === 2 && prof.rate_limit[0].command === 11);

  console.log("== cmd 18 Intraday / cmd 19 Candlestick / cmd 17 Trade ==");
  const intraBody = bytes([...str(1, "700.HK"),
    ...msg(2, bytes([...str(1, "351.600"), ...vint(2, 1765344000), ...vint(3, 1000), ...str(4, "351600.00"), ...str(5, "350.900")])),
    ...msg(2, bytes([...str(1, "351.800"), ...vint(2, 1765344060), ...vint(3, 1500), ...str(4, "527700.00"), ...str(5, "350.950")]))]);
  const intra = await decodeFrame(responseFrame(CMD.INTRADAY, 5, intraBody), "securityIntradayResponse");
  check("intraday lines", intra.lines?.length === 2 && intra.lines[1].avg_price === "350.950");
  const candleBody = bytes([...str(1, "AAPL.US"),
    ...msg(2, bytes([...str(1, "260.10"), ...str(2, "258.00"), ...str(3, "257.50"), ...str(4, "261.00"),
      ...vint(5, 50000000), ...str(6, "13000000000"), ...vint(7, 1765344000), ...vint(8, 0)]))]);
  const candles = await decodeFrame(responseFrame(CMD.CANDLESTICK, 6, candleBody), "securityCandlestickResponse");
  check("candlestick fields", candles.candlesticks?.[0]?.close === "260.10" && candles.candlesticks?.[0]?.trade_session === 0);
  const tradeBody = bytes([...str(1, "AAPL.US"),
    ...msg(2, bytes([...str(1, "260.10"), ...vint(2, 100), ...vint(3, 1765344000), ...str(4, "I"), ...vint(5, 1), ...vint(6, 0)]))]);
  const trades = await decodeFrame(responseFrame(CMD.TRADE, 7, tradeBody), "securityTradeResponse");
  check("trade fields", trades.trades?.[0]?.price === "260.10" && trades.trades?.[0]?.direction === 1);

  console.log("== cmd 24/25 资金流 / cmd 26 指标 ==");
  const flowBody = bytes([...str(1, "700.HK"),
    ...msg(2, bytes([...str(1, "123456.78"), ...vint(2, 1765344000)])),
    ...msg(2, bytes([...str(1, "-23456.78"), ...vint(2, 1765344060)]))]);
  const flow = await decodeFrame(responseFrame(CMD.CAPITAL_FLOW_INTRADAY, 8, flowBody), "capitalFlowIntradayResponse");
  check("capital flow lines", flow.capital_flow_lines?.length === 2 && flow.capital_flow_lines[1].inflow === "-23456.78");
  const distBody = bytes([...str(1, "700.HK"), ...vint(2, 1765344000),
    ...msg(3, bytes([...str(1, "100.00"), ...str(2, "200.00"), ...str(3, "300.00")])),
    ...msg(4, bytes([...str(1, "50.00"), ...str(2, "60.00"), ...str(3, "70.00")]))]);
  const dist = await decodeFrame(responseFrame(CMD.CAPITAL_FLOW_DISTRIBUTION, 9, distBody), "capitalDistributionResponse");
  check("capital distribution", dist.capital_in?.large === "100.00" && dist.capital_out?.small === "70.00");
  const calcBody = bytes([...msg(1, bytes([
    ...str(1, "700.HK"), ...str(2, "351.600"), ...str(3, "3.600"), ...str(4, "1.03"),
    ...vint(5, 12345678), ...str(13, "15.20"), ...str(14, "3.10"), ...str(41, "0.05"),
  ]))]);
  const calc = await decodeFrame(responseFrame(CMD.CALC_INDEX, 10, calcBody), "securityCalcQuoteResponse");
  check("calc index", calc.security_calc_index?.[0]?.pe_ttm_ratio === "15.20" && calc.security_calc_index?.[0]?.rho === "0.05");

  console.log("== 多帧拼接 + gzip 体 ==");
  const two = new Uint8Array([...responseFrame(CMD.AUTH, 11, authBody), ...responseFrame(CMD.QUOTE, 12, quoteBody)]);
  const frames = parseFrames(two);
  check("two frames in one message", frames.length === 2 && frames[0].cmd === 2 && frames[1].cmd === 11);
  const gz = gzipSync(Buffer.from(quoteBody));
  const gzAuth = await decodeFrame(responseFrame(CMD.QUOTE, 13, gz, 0, true), "securityQuoteResponse");
  check("gzip body decodes", gzAuth.secu_quote?.length === 2);

  console.log(`\n结果：${pass} 通过，${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("测试脚本异常：", e); process.exit(2); });
