// 回归测试：个股页分时图隔夜/盘前崩溃（2026-12-10 NVDA.US 浏览器复核）。
// 根因：美股分时用 count=1000 的 1 分钟 K 线（横跨多日），而 X 轴映射以“浏览器今天”为基准日；
// 00:00–09:30（美东）最新一根仍是上一交易日收盘，全部点落在轴段之外 → priceLine 为空 →
// 面积填充路径读 lastP.x 抛 "Cannot read properties of undefined (reading 'x')"，图表区空白。
// 修复（public/app.js）：分时基准日取最新一根落在显示时段内的 K 线的交易日（intradayRefDate）；
// priceLine 为空时直接留空、不抛错；最高/最低只在已映射的点里取；美股 VWAP 按自然日重置。
// 2026-12-14 压缩轴（口径：“当日分时只显示和预留出交易时间段，非交易时间段不显示”）：
// 港/A 午休拼接不占宽（总长 330/240）；美股只拼有数据的交易时段。
// 2026-12-14 晚真机复核：美股个股轴标签 04:00/09:30/16:00 但线只在常规段——
// 实测 getintraday 有盘前+常规+盘后 960 点、1 分钟 K 只有常规段 390 点/日，
// 旧数据源（1 分钟 K）是根因。现统一走 getintraday；隔夜段数据驱动纳入
// （前置/后置，见 marketSegments 注释），指数盘前/盘后无数据不预留，
// 断档 >30 交易分钟断线（与指数卡同口径）。
// 用法：node test/intraday-render.mjs
// 注意：本文件只用合成数据；从 public/app.js 原文提取被测函数（非复制粘贴），避免测试与实现脱节。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function extract(name) {
  const m = src.match(new RegExp('function ' + name + '\\('));
  assert.ok(m, 'public/app.js 中找不到函数 ' + name);
  let i = src.indexOf('{', m.index), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) break; }
  }
  return src.slice(m.index, i + 1);
}
const FN_NAMES = ['marketOf', 'tsToDate', 'requestSymbol', 'marketParts', 'marketMinutes', 'relMinutes', 'marketHHMM', 'marketDateStr', 'intradayVolCap', 'avgSessionKey', 'intradayRefDate', 'marketSegments', 'segX', 'totalSegMins', 'intradayRuns', 'renderIntradayChart'];
const code = FN_NAMES.map(extract).join('\n');

// 每个用例一个 vm 上下文：把无参 new Date() 固定在用例的“现在”，其余逻辑用 app.js 原函数。
function loadFns(nowIsoUtc) {
  const RealDate = Date;
  const fixed = new RealDate(nowIsoUtc);
  class MockDate extends RealDate {
    constructor(...a) { super(...(a.length ? a : [fixed.getTime()])); }
    static now() { return fixed.getTime(); }
  }
  const sandbox = { Date: MockDate, Intl, Math, console };
  // renderIntradayChart 的外部依赖桩：api 记录调用并返回用例注入的 lines
  sandbox.__apiCalls = []; sandbox.__lines = [];
  sandbox.api = async (action, body) => { sandbox.__apiCalls.push({ action, body }); return { lines: sandbox.__lines }; };
  sandbox.stockState = { quote: { prevClose: '100' } };
  sandbox.esc = (v) => String(v == null ? '' : v);
  sandbox.hhmm = () => '00:00';
  sandbox.fmtNum = (v) => String(v == null ? '' : v);
  sandbox.fmtInt = (v) => String(v == null ? '' : v);
  sandbox.bindCrosshair = () => {};
  sandbox.num = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
  vm.createContext(sandbox);
  vm.runInContext(code + '\nthis.F = { marketOf, marketParts, marketMinutes, relMinutes, intradayRefDate, marketSegments, segX, totalSegMins, intradayRuns, renderIntradayChart };', sandbox);
  sandbox.F.__sandbox = sandbox;
  return sandbox.F;
}

// 按市场本地时间构造 1 分钟 K 线（2026-12：美东 EST=UTC-5，上海 CST=UTC+8）。
function candle(localDate, hhmm, close, volume = 1000, utcOffsetHours = -5) {
  const [y, mo, d] = localDate.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const ts = Date.UTC(y, mo - 1, d, h - utcOffsetHours, mi) / 1000;
  return { timestamp: ts, close: String(close), volume };
}

// 复刻 renderIntradayChart 的映射管线（public/app.js）：排序 → VWAP（按日重置）→
// 基准日 → X 映射 → priceLine。useRef=false 时为修复前的行为（基准日=今天）。
function simulate(F, sym, candles, useRef = true) {
  const points = candles.slice().sort((a, b) => a.timestamp - b.timestamp).map(c => ({
    t: new Date(c.timestamp * 1000), price: Number(c.close), volume: Number(c.volume) || 0,
  })).filter(p => p.t && p.price != null);
  let cumPV = 0, cumV = 0, curYmd = null; // VWAP 按自然日重置（与 app.js 美股分支一致）
  points.forEach(p => {
    const ymd = F.marketParts(p.t, sym).ymd;
    if (ymd !== curYmd) { curYmd = ymd; cumPV = 0; cumV = 0; }
    cumPV += p.price * p.volume; cumV += p.volume;
    p.avg = cumV ? cumPV / cumV : null;
  });
  const refDate = useRef ? F.intradayRefDate(points, sym) : undefined;
  const segs = useRef ? F.marketSegments(sym, points, refDate) : F.marketSegments(sym);
  const X = (d) => {
    const v = F.segX(useRef ? F.relMinutes(d, sym, refDate) : F.relMinutes(d, sym), segs, 760 - 64);
    return v == null ? null : 44 + v;
  };
  const line = (pts, key) => pts.map(p => {
    const x = X(p.t);
    const off = useRef ? F.segX(F.relMinutes(p.t, sym, refDate), segs, F.totalSegMins(segs)) : null;
    return x == null ? null : { x, off, v: p[key], t: p.t, vol: p.volume };
  }).filter(Boolean);
  const priceLine = line(points, 'price');
  const lastP = priceLine[priceLine.length - 1];
  const hiP = priceLine.length ? priceLine.reduce((a, b) => b.v > a.v ? b : a, priceLine[0]) : null;
  return { points, refDate, segs, priceLine, lastP, hiP, X };
}

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

// ---- A. 本次故障原样：2026-12-10 04:40 美东，最新一根为 12-09 15:59 收盘 ----
{
  const F = loadFns('2026-12-10T09:40:00Z'); // 04:40 EST
  const candles = [
    candle('2026-12-08', '09:30', 130.5), candle('2026-12-08', '12:00', 131.0), candle('2026-12-08', '15:59', 131.2),
    candle('2026-12-09', '09:30', 130.0), candle('2026-12-09', '12:00', 131.0), candle('2026-12-09', '15:59', 132.82),
  ];
  const oldR = simulate(F, 'NVDA.US', candles, false);
  assert.equal(oldR.priceLine.length, 0, '旧逻辑：全部点落在轴段之外');
  assert.equal(oldR.lastP, undefined);
  assert.throws(() => oldR.lastP.x, /Cannot read properties of undefined \(reading 'x'\)/,
    '旧逻辑复现原报错');
  ok('A1 旧逻辑在盘前复现原报错（priceLine 为空，lastP.x 抛错）');

  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(F.marketParts(r.refDate, 'NVDA.US').ymd, '2026-12-09', '基准日取最新一根的交易日');
  assert.equal(r.priceLine.length, 3, '只画最新交易日的点');
  assert.equal(r.lastP.v, 132.82);
  assert.equal(typeof r.lastP.x, 'number');
  assert.equal(r.lastP.x.toFixed(1), r.lastP.x.toFixed(1), '面积路径读 lastP.x 不抛错');
  ok('A2 修复后盘前显示上一交易日分时（3 点，最新 132.82）');
}

// ---- B. 常规交易时段：当天已有新 K 线，只画当天 ----
{
  const F = loadFns('2026-12-10T15:00:00Z'); // 10:00 EST
  const candles = [
    candle('2026-12-09', '09:30', 130.0), candle('2026-12-09', '15:59', 132.82),
    candle('2026-12-10', '09:30', 133.0), candle('2026-12-10', '10:00', 133.5),
  ];
  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(r.priceLine.length, 2, '只画当天的点');
  assert.equal(r.lastP.v, 133.5);
  ok('B 交易时段只画当天分时');
}

// ---- C. 周末：最新一根为周五收盘，仍能画出周五分时 ----
{
  const F = loadFns('2026-12-12T15:00:00Z'); // 周六 10:00 EST
  const candles = [
    candle('2026-12-10', '15:59', 133.0),
    candle('2026-12-11', '09:30', 134.0), candle('2026-12-11', '15:59', 135.0),
  ];
  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(F.marketParts(r.refDate, 'NVDA.US').ymd, '2026-12-11');
  assert.equal(r.priceLine.length, 2);
  assert.equal(r.lastP.v, 135.0);
  ok('C 周末显示周五分时，不崩溃');
}

// ---- D. 最高价在旧交易日：最高/最低须取自已映射的点，否则 X 为 null ----
{
  const F = loadFns('2026-12-10T09:40:00Z'); // 04:40 EST
  const candles = [
    candle('2026-12-08', '12:00', 140.0), // 当日最高在旧交易日
    candle('2026-12-09', '09:30', 130.0), candle('2026-12-09', '15:59', 132.82),
  ];
  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(r.hiP.v, 132.82, '最高取自已映射的点，不取旧交易日的 140');
  assert.equal(typeof r.hiP.x, 'number');
  const oldHi = r.points.reduce((a, b) => b.price > a.price ? b : a, r.points[0]);
  assert.equal(r.X(oldHi.t), null, '旧取法的高点确实落在轴外（会使 X(...).toFixed 抛错）');
  ok('D 最高/最低标签不再引用轴外旧点');
}

// ---- E. VWAP 按自然日重置，不把前日带入当日均价 ----
{
  const F = loadFns('2026-12-10T09:40:00Z');
  const candles = [
    candle('2026-12-08', '15:59', 100, 1000),
    candle('2026-12-09', '15:59', 200, 1000),
  ];
  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(r.points[1].avg, 200, '当日 VWAP 只含当日成交');
  ok('E VWAP 跨日重置');
}

// ---- F. 后置隔夜：当日全天 + 21:00 隔夜点同轴连续，隔夜段数据驱动纳入 ----
{
  const F = loadFns('2026-12-10T03:00:00Z'); // 12-09 22:00 EST
  const candles = [
    candle('2026-12-09', '04:00', 129.0), candle('2026-12-09', '09:30', 130.0),
    candle('2026-12-09', '15:59', 132.82), candle('2026-12-09', '19:59', 132.9),
    candle('2026-12-09', '21:00', 133.1), // 隔夜轴外点（长桥实际无此数据）
  ];
  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(F.marketParts(r.refDate, 'NVDA.US').ymd, '2026-12-09', '当日已有全天点，基准日为当日、隔夜作后置段');
  assert.equal(F.totalSegMins(r.segs), 1440, '有隔夜点时轴含后置隔夜段（960+480）');
  assert.equal(r.priceLine.length, 5, '隔夜点被绘制，不静默丢弃');
  assert.equal(r.lastP.v, 133.1);
  assert.equal(r.priceLine[0].x, 44, '盘前 04:00 在轴左缘（无前置隔夜点不占宽）');
  assert.ok(Math.abs(r.lastP.x - (44 + (960 + 60) / 1440 * 696)) < 0.1, '21:00 落在后置隔夜段 60/480 处');
  ok('F 后置隔夜：当日全天+隔夜同轴，点不丢弃');
}

// ---- G. 港股对照：当日分时正常映射 ----
{
  const F = loadFns('2026-12-10T09:45:00Z'); // 17:45 CST
  const candles = [
    candle('2026-12-10', '09:30', 347.8, 1000, 8),
    candle('2026-12-10', '12:00', 348.0, 1000, 8),
    candle('2026-12-10', '15:59', 349.4, 1000, 8),
  ];
  const r = simulate(F, '700.HK', candles, true);
  assert.equal(r.priceLine.length, 3);
  assert.equal(r.lastP.v, 349.4);
  ok('G 港股当日分时正常');
}

// ---- H. 压缩轴构造：总长=交易分钟、拼接同 x、美股无隔夜空段、标签只标交易段 ----
{
  const F = loadFns('2026-12-14T06:15:00Z');
  const hk = F.marketSegments('700.HK'), a = F.marketSegments('600519.SH'), us = F.marketSegments('NVDA.US');
  assert.equal(F.totalSegMins(hk), 330, '港股轴总长 330 交易分钟');
  assert.equal(F.totalSegMins(a), 240, 'A股轴总长 240 交易分钟');
  assert.equal(F.totalSegMins(us), 960, '美股轴总长 960（盘前 330+常规 390+盘后 240）');
  assert.equal(hk.map(s => s.label).join(','), '09:30,13:00', '港股标签只标交易段起点，不标午休');
  assert.equal(us.map(s => s.label).join(','), '04:00,09:30,16:00', '无隔夜点时标签 04:00/09:30/16:00，不标隔夜时刻');
  const W = 664; // PLOT_W
  assert.equal(F.segX(720, hk, W), F.segX(780, hk, W), '港 12:00 与 13:00 同 x 拼接');
  assert.ok(Math.abs(F.segX(780, hk, W) - 150 / 330 * W) < 0.01, '港 13:00 在 150/330 处');
  assert.equal(F.segX(690, a, W), F.segX(780, a, W), 'A 11:30 与 13:00 同 x 拼接');
  assert.ok(Math.abs(F.segX(780, a, W) - W / 2) < 0.01, 'A 13:00 在轴中点');
  assert.equal(F.segX(240, us, W), 0, '美盘前 04:00 在轴左缘');
  assert.ok(Math.abs(F.segX(570, us, W) - 330 / 960 * W) < 0.01, '美 09:30 在 330/960 处（盘前真实数据保留）');
  assert.ok(Math.abs(F.segX(960, us, W) - 720 / 960 * W) < 0.01, '美 16:00 在 720/960 处');
  assert.equal(F.segX(1200, us, W), W, '美盘后 20:00 在轴右缘');
  assert.equal(F.segX(-180, us, W), null, '无隔夜点时前日 21:00 不占宽');
  assert.equal(F.segX(0, us, W), null, '无隔夜点时 00:00 不占宽');
  assert.equal(F.segX(180, us, W), null, '无隔夜点时 03:00 不占宽');
  ok('H1 轴构造：总长=交易分钟、午休拼接同 x、美股无隔夜空段、标签对齐压缩轴');

  // 上一交易日盘后不拼入当日轴；当日盘前点保留且从左缘起
  const candles = [
    candle('2026-12-09', '17:00', 131.0), candle('2026-12-09', '19:59', 131.5),
    candle('2026-12-10', '04:00', 132.0), candle('2026-12-10', '05:00', 132.4),
    candle('2026-12-10', '09:30', 133.0),
  ];
  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(F.marketParts(r.refDate, 'NVDA.US').ymd, '2026-12-10', '盘前点出现后基准日切到当日');
  assert.equal(r.priceLine.length, 3, '上一交易日盘后不拼入，当日盘前+常规保留');
  assert.equal(r.priceLine[0].x, 44, '当日盘前 04:00 从轴左缘起（无隔夜前缀空段）');
  // 逐段数据驱动（2026-12-14 14:33 定口径）：显示 12-10 周期时盘后段
  // 已过去且零点，不占宽，轴=盘前330+常规390=720，09:30 在 330/720。
  assert.equal(F.totalSegMins(r.segs), 720, '过去零点盘后段不预留（330+390）');
  assert.ok(Math.abs(r.lastP.x - (44 + 330 / 720 * 696)) < 0.1, '09:30 在盘前段末（330/720）');
  ok('H2 美股衔接：昨盘后不拼入、今盘前保留拼接、过去零点段不占宽');

  // 港股个股页拼接连续：12:00 与 13:00 同 x，16:00 占满右缘
  const hkCandles = [
    candle('2026-12-14', '09:30', 100, 1000, 8), candle('2026-12-14', '12:00', 101, 1000, 8),
    candle('2026-12-14', '13:00', 101.2, 1000, 8), candle('2026-12-14', '16:00', 102, 1000, 8),
  ];
  const hr = simulate(F, '700.HK', hkCandles, true);
  assert.equal(hr.priceLine.length, 4);
  assert.equal(hr.priceLine[1].x, hr.priceLine[2].x, '港个股页 12:00/13:00 同 x 直连');
  assert.equal(hr.lastP.x, 44 + 696, '收盘后全轴填满');
  ok('H3 港个股页午休拼接连续、收盘占满全轴');
}

// ---- I. 盘前/盘后点实际绘制铺满对应段（真机故障回归：线只在常规段） ----
{
  const F = loadFns('2026-12-14T06:15:00Z');
  const candles = [
    candle('2026-12-11', '04:00', 123.4), candle('2026-12-11', '06:00', 124.0),
    candle('2026-12-11', '09:29', 125.3), candle('2026-12-11', '09:30', 125.7),
    candle('2026-12-11', '15:59', 127.5), candle('2026-12-11', '16:00', 127.4),
    candle('2026-12-11', '19:59', 128.3),
  ];
  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(F.totalSegMins(r.segs), 960, '无隔夜点轴 960');
  assert.equal(r.priceLine.length, 7, '盘前/常规/盘后点全部映射绘制');
  assert.equal(r.priceLine[0].x, 44, '盘前首点在轴左缘');
  assert.ok(r.priceLine[1].x > 44 && r.priceLine[1].x < 44 + 330 / 960 * 696, '盘前 06:00 点落在盘前段内');
  assert.ok(r.lastP.x > 44 + 695 * 0.99, '盘后 19:59 接近轴右缘');
  ok('I 盘前/盘后点绘制铺满对应段（不再只有常规段有线）');
}

// ---- J. 前置隔夜：前晚 20:00–凌晨 04:00 归属基准日周期拼在盘前之前 ----
{
  const F = loadFns('2026-12-14T15:00:00Z'); // 周一 10:00 EST
  const candles = [
    candle('2026-12-13', '21:00', 120.0), candle('2026-12-13', '23:30', 120.5),
    candle('2026-12-14', '01:00', 121.0), candle('2026-12-14', '03:59', 121.4),
    candle('2026-12-14', '04:00', 121.5), candle('2026-12-14', '09:30', 122.0),
    candle('2026-12-11', '21:00', 119.0), // 更早周期隔夜点不得误拼入
  ];
  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(F.marketParts(r.refDate, 'NVDA.US').ymd, '2026-12-14', '基准日为周一');
  assert.equal(F.totalSegMins(r.segs), 1440, '有隔夜点轴含前置隔夜段（480+960）');
  assert.equal(r.segs[0].label, '20:00'); assert.equal(r.segs[0].midLabel, '00:00', '隔夜段带 20:00/00:00 标签');
  assert.equal(r.priceLine.length, 6, '隔夜+盘前+常规点全绘制，更早周期点不串入');
  assert.ok(Math.abs(r.priceLine[0].x - (44 + 60 / 1440 * 696)) < 0.1, '前晚 21:00 在隔夜段 60/480 处');
  assert.ok(Math.abs(r.priceLine[4].x - (44 + 480 / 1440 * 696)) < 0.1, '04:00 在隔夜段末/盘前段首');
  ok('J 前置隔夜纳入轴并绘制，归属基准日周期');
}

// ---- K. 周日晚隔夜先行：基准日切次日，隔夜作前置段 ----
{
  const F = loadFns('2026-12-14T03:00:00Z'); // 周日 22:00 EST
  const candles = [
    candle('2026-12-11', '09:30', 125.7), candle('2026-12-11', '19:59', 128.3),
    candle('2026-12-13', '21:00', 129.0),
  ];
  const r = simulate(F, 'NVDA.US', candles, true);
  assert.equal(F.marketParts(r.refDate, 'NVDA.US').ymd, '2026-12-14', '周日晚无当日盘前/常规/盘后点，基准日切周一');
  assert.equal(r.priceLine.length, 1, '只画新周期隔夜点，周五点不串入');
  assert.ok(r.priceLine[0].x < 44 + 480 / 1440 * 696, '隔夜点落在前置隔夜段，其后预留周一全天');
  ok('K 周日晚隔夜先行归属次日周期');
}

// ---- L. 美股指数详情轴：盘前/盘后无数据不预留，有点才纳入；个股过去零点段同样不预留 ----
{
  const F = loadFns('2026-12-14T06:15:00Z');
  const reg = [candle('2026-12-11', '09:30', 6800), candle('2026-12-11', '15:59', 6850)];
  const ri = simulate(F, '.SPX.US', reg, true);
  assert.equal(F.totalSegMins(ri.segs), 390, '指数只有常规数据时轴 390，盘前/盘后不占宽');
  assert.equal(ri.priceLine[0].x, 44, '指数常规首点在轴左缘');
  const withPrePost = [candle('2026-12-11', '05:00', 6790), ...reg, candle('2026-12-11', '17:00', 6860)];
  const rp = simulate(F, '.SPX.US', withPrePost, true);
  assert.equal(F.totalSegMins(rp.segs), 960, '指数出现盘前/盘后点时纳入预留');
  assert.equal(rp.priceLine.length, 4, '指数盘前/盘后点被绘制');
  const rs = simulate(F, 'NVDA.US', reg, true);
  assert.equal(F.totalSegMins(rs.segs), 390, '个股只回常规段且盘前/盘后已过去零点：轴只剩常规 390（2026-12-14 定口径）');
  assert.equal(rs.segs.map(x => x.label).join(','), '09:30', '无盘前/盘后空宽与标签');
  ok('L 指数与个股统一逐段数据驱动：过去零点段不预留');
}

// ---- M. 断档断线：>30 交易分钟另起一段，段界连续不断 ----
{
  const F = loadFns('2026-12-14T20:00:00Z');
  const gap = simulate(F, 'NVDA.US', [
    candle('2026-12-14', '09:30', 100), candle('2026-12-14', '09:31', 101),
    candle('2026-12-14', '12:00', 102), candle('2026-12-14', '12:01', 103),
  ], true);
  assert.equal(F.intradayRuns(gap.priceLine).length, 2, '停牌类断档 >30 分钟断线，不斜线假连接');
  const cont = simulate(F, 'NVDA.US', [
    candle('2026-12-14', '09:28', 100), candle('2026-12-14', '09:29', 100.5),
    candle('2026-12-14', '09:30', 101), candle('2026-12-14', '15:59', 102),
    candle('2026-12-14', '16:00', 102.5),
  ], true);
  const runs = F.intradayRuns(cont.priceLine);
  assert.equal(runs.length, 2, '盘前→常规连续同段；常规内长断档断开');
  assert.equal(runs[0].length, 3, '09:28/09:29/09:30 同一段');
  ok('M 断线口径与指数卡一致（>30 交易分钟）');
}

// ---- N. renderIntradayChart 全管线：走 getintraday，盘前/盘后/隔夜线与量柱齐绘 ----
{
  const F = loadFns('2026-12-14T15:00:00Z');
  const mk = (d, hhmm, price) => { const c = candle(d, hhmm, price); return { timestamp: c.timestamp, price: String(price), volume: 1000, avgPrice: String(price) }; };
  // 每 30 分钟一点（间隔不超断线阈值）铺满隔夜→盘后，价格缓升
  F.__sandbox.__lines = [];
  for (let mins = -240; mins <= 1170; mins += 30) {
    const day = mins < 0 ? '2026-12-13' : '2026-12-14';
    const mm = ((mins % 1440) + 1440) % 1440;
    const hhmm = String(Math.floor(mm / 60)).padStart(2, '0') + ':' + String(mm % 60).padStart(2, '0');
    F.__sandbox.__lines.push(mk(day, hhmm, 99 + (mins + 240) / 300));
  }
  F.__sandbox.__lines.push(mk('2026-12-14', '19:59', 104));
  const wrap = { innerHTML: '' };
  await F.renderIntradayChart(wrap, 'NVDA.US');
  assert.equal(F.__sandbox.__apiCalls.length, 1, '只发一次请求');
  assert.equal(F.__sandbox.__apiCalls[0].action, 'getintraday', '美股个股分时走 getintraday（非只有常规段的 1 分钟 K）');
  const html = wrap.innerHTML;
  for (const label of ['20:00', '00:00', '04:00', '09:30', '16:00'])
    assert.ok(html.includes('>' + label + '<'), '轴标签含 ' + label);
  assert.equal((html.match(/<rect /g) || []).length, F.__sandbox.__lines.length, '量柱与点数等量（隔夜/盘前/常规/盘后全绘）');
  const xs = [...html.matchAll(/[ML]([\d.]+) [\d.]+/g)].map(m => parseFloat(m[1]));
  assert.ok(Math.min(...xs) < 44 + 480 / 1440 * 664, '线含前置隔夜段点');
  assert.ok(Math.max(...xs) > 44 + 664 * 0.99, '线绘到盘后段右缘');
  ok('N 全管线：getintraday 数据源 + 隔夜/盘前/盘后线与量柱实际绘制');
}

console.log(`\nintraday-render: ${n} 个断言组全部通过`);
