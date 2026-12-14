// 标题栏滚动抖动回归测试（2026-12-11）：
// 用户反馈“网上滚动页面到某一位置会上下抖动”，根因是滚动监听按“本次 y 与上次 y 的
// 方向”直接翻转 marquee-hidden，而折叠/展开使文档高 ∓51px；浏览器滚动锚定为补偿
// 位移反向调整 scrollY（∓51px），近底部时还会钳制 scrollY，于是监听收到方向交替
// 的 scroll 事件 -> 类反复翻转 -> 标题栏在 0~51px 间上下抖动。
// 本测试用 vm 跑 public/app.js 里的真实监听代码（非复刻），驱动浏览器模型
// （锚定 + 最大滚动钳制 + 事件队列），断言：切换次数有界、最终收敛到正确状态、
// 输入停止后无残留事件、--header-h 稳定在终值。旧逻辑对照组证明本测试对该 bug 敏感。
// 验证：node test/header-jitter.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const MARQUEE_H = 51; // 2026-12-14 两行版式跑马灯高（项 50 + 边框 1）

// ---------- 源码提取：真实代码，不是复刻 ----------
// 滚动监听块（app.js 内以 == marquee-scroll-block == 标记界定）
const b0 = appSrc.indexOf('// == marquee-scroll-block begin ==');
const b1 = appSrc.indexOf('// == marquee-scroll-block end ==');
assert.ok(b0 >= 0 && b1 > b0, 'app.js 含 marquee-scroll-block 标记');
const scrollBlock = appSrc.slice(b0, b1);
// syncHeaderH + trackHeaderDuringTransition（按花括号配对抽取整函数）
function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `app.js 含 function ${name}`);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`function ${name} 花括号不配对`);
}
const headerCode2 = appSrc.slice(
  appSrc.indexOf('function syncHeaderH()'),
  appSrc.indexOf('function trackHeaderDuringTransition()') +
    extractFunction(appSrc.slice(appSrc.indexOf('function trackHeaderDuringTransition()')), 'trackHeaderDuringTransition').length,
);
assert.ok(headerCode2.includes('let headerSyncRaf = 0;'), '抽取范围含 headerSyncRaf');
assert.ok(headerCode2.includes('requestAnimationFrame(step)'), 'trackHeaderDuringTransition 用 rAF 逐帧同步');

// ---------- 假 DOM ----------
function makeFakeDom() {
  const classSet = new Set();
  const headerValues = [];
  const marquee = { offsetHeight: MARQUEE_H };
  const inner = { offsetHeight: 52 };
  const bar = {
    classList: {
      contains: (c) => classSet.has(c),
      add: (c) => { classSet.add(c); },
      remove: (c) => { classSet.delete(c); },
      toggle: (c, f) => { const v = f === undefined ? !classSet.has(c) : f; v ? classSet.add(c) : classSet.delete(c); return v; },
    },
    querySelector: (s) => (s === '.marquee' ? marquee : s === '.topbar-inner' ? inner : null),
    // #topbar 整体高 = 标题栏 + 跑马灯当前高 + 1px 底边框（syncHeaderH 实测此值）
    get offsetHeight() { return inner.offsetHeight + marquee.offsetHeight + 1; },
  };
  const document = {
    querySelector: (s) => (s === '#topbar' ? bar : null),
    documentElement: { style: { setProperty: (k, v) => { if (k === '--header-h') headerValues.push(v); } } },
  };
  return { classSet, marquee, inner, bar, document, headerValues };
}

// ---------- 新监听 harness：跑 app.js 真实代码 ----------
// env 接口：y（读写 window.scrollY）、isHidden()、onScroll()、advance(ms)
function makeScrollHarness({ startY, startHidden }) {
  const fake = makeFakeDom();
  if (startHidden) fake.classSet.add('marquee-hidden');
  let nowMs = 0;
  let scrollCb = null;
  let syncCalls = 0, trackCalls = 0;
  const sb = {
    window: {
      scrollY: startY,
      addEventListener: (t, cb) => { if (t === 'scroll') scrollCb = cb; },
    },
    document: fake.document,
    performance: { now: () => nowMs },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    syncHeaderH: () => { syncCalls++; },
    trackHeaderDuringTransition: () => { trackCalls++; },
    $: (s) => fake.document.querySelector(s),
    console,
  };
  vm.createContext(sb);
  vm.runInContext(scrollBlock, sb);
  assert.ok(typeof scrollCb === 'function', '滚动监听已注册');
  return {
    fake,
    get y() { return sb.window.scrollY; },
    set y(v) { sb.window.scrollY = v; },
    isHidden: () => fake.classSet.has('marquee-hidden'),
    onScroll: () => scrollCb(),
    advance: (ms) => { nowMs += ms; },
    get syncCalls() { return syncCalls; },
    get trackCalls() { return trackCalls; },
  };
}

// ---------- 旧监听 harness：修复前代码的逐字复现，仅作对照 ----------
// 原 app.js：bar.classList.toggle('marquee-hidden', y > lastY && y > 120); lastY = y;
function makeOldHarness({ startY, startHidden }) {
  const fake = makeFakeDom();
  if (startHidden) fake.classSet.add('marquee-hidden');
  let lastY = startY;
  let y = startY;
  return {
    fake,
    get y() { return y; },
    set y(v) { y = v; },
    isHidden: () => fake.classSet.has('marquee-hidden'),
    onScroll: () => {
      fake.bar.classList.toggle('marquee-hidden', y > lastY && y > 120);
      lastY = y;
    },
    advance: () => {},
  };
}

// ---------- 浏览器模型：锚定 + 钳制 + 事件队列 ----------
// 布局变化（类翻转 -> 文档高 ±51px）后浏览器调整 scrollY；任何 scrollY 变化都
// 产生新 scroll 事件。MAX_EVENTS 命中即自持震荡（无用户输入下仍翻转）。
const MAX_EVENTS = 400;
function runModel(env, { viewportH, baseDocH, anchoring, deltas, tickMs = 50 }) {
  let events = 0, flips = 0;
  const queue = [];
  const drain = () => {
    while (queue.length && events < MAX_EVENTS) {
      queue.shift(); events++;
      const wasHidden = env.isHidden();
      env.onScroll();
      const nowHidden = env.isHidden();
      if (nowHidden !== wasHidden) {
        flips++;
        const dDoc = nowHidden ? -MARQUEE_H : MARQUEE_H;
        let ny = env.y + (anchoring ? dDoc : 0);
        const maxScroll = Math.max(0, baseDocH + (nowHidden ? 0 : MARQUEE_H) - viewportH);
        ny = Math.max(0, Math.min(ny, maxScroll));
        if (ny !== env.y) { env.y = ny; queue.push(1); }
      }
    }
  };
  for (const dy of deltas) {
    env.advance(tickMs);
    const maxScroll = Math.max(0, baseDocH + (env.isHidden() ? 0 : MARQUEE_H) - viewportH);
    const ny = Math.max(0, Math.min(env.y + dy, maxScroll));
    if (ny !== env.y) { env.y = ny; queue.push(1); }
    drain();
    if (events >= MAX_EVENTS) break;
  }
  drain();
  return { flips, events, finalY: env.y, finalHidden: env.isHidden(), selfSustained: events >= MAX_EVENTS };
}

// ---------- A 组：旧逻辑对照——本测试对抖动 bug 敏感 ----------
// A1. 中部向下越过 120，锚定开：用户 20 步 ×12px 到 240 后停手
{
  const r = runModel(makeOldHarness({ startY: 0, startHidden: false }),
    { viewportH: 800, baseDocH: 3000, anchoring: true, deltas: Array(20).fill(12) });
  assert.ok(r.selfSustained && r.flips >= 100, `旧逻辑中部越过 120 应自持震荡（实测翻转 ${r.flips} 次、事件 ${r.events} 次触顶）`);
  ok(`旧逻辑对照 A1：中部向下越过 120、锚定开 -> 翻转 ${r.flips} 次、事件触顶 ${r.events}、标题栏跳 ${r.flips} 次（自持震荡已复现）`);
}
// A2. 近底部大步进顶到底，锚定关：8 步 ×120px
{
  const r = runModel(makeOldHarness({ startY: 180, startHidden: false }),
    { viewportH: 800, baseDocH: 1000, anchoring: false, deltas: Array(8).fill(120) });
  assert.equal(r.flips, 16, `旧逻辑近底部每滚轮翻转 2 次（实测 ${r.flips} 次）`);
  assert.equal(r.finalHidden, false, '旧逻辑近底部终态跑马灯被钳制回跳展开（应为收起）');
  ok(`旧逻辑对照 A2：近底部大步进顶到底、锚定关 -> 每滚轮翻转 2 次、共 ${r.flips} 次、终态 hidden=${r.finalHidden}（错误）`);
}
// A3. 中部向上恢复，锚定开：从 y=300 收起态向上 10 步
{
  const r = runModel(makeOldHarness({ startY: 300, startHidden: true }),
    { viewportH: 800, baseDocH: 3000, anchoring: true, deltas: Array(10).fill(-12) });
  assert.ok(r.selfSustained && r.flips >= 100, `旧逻辑向上恢复应自持震荡（实测翻转 ${r.flips} 次）`);
  ok(`旧逻辑对照 A3：中部向上恢复、锚定开 -> 翻转 ${r.flips} 次、事件触顶 ${r.events}（自持震荡已复现）`);
}

// ---------- B 组：修复后——各触发位置收敛 ----------
// B1. 中部向下越过 120，锚定开（= 截图用户最可能遇到的位置）
{
  const env = makeScrollHarness({ startY: 0, startHidden: false });
  const r = runModel(env, { viewportH: 800, baseDocH: 3000, anchoring: true, deltas: Array(20).fill(12) });
  assert.equal(r.flips, 1, `中部越过 120 只翻转 1 次（实测 ${r.flips}）`);
  assert.equal(r.events, 21, `事件 20 用户 + 1 锚定调整（实测 ${r.events}）`);
  assert.equal(r.selfSustained, false, '输入停止后无残留事件');
  assert.equal(r.finalHidden, true, '终态跑马灯收起');
  assert.equal(r.finalY, 189, '终态 y=240-51（锚定补偿，两行版式高 51），标题栏停在 0 不跳');
  assert.equal(env.syncCalls, 1, 'syncHeaderH 只在切换时调 1 次，不在每次滚动读 offsetHeight');
  assert.equal(env.trackCalls, 1, 'trackHeaderDuringTransition 只在切换时调 1 次');
  ok(`B1 中部向下越过 120、锚定开 -> 翻转 1 次、事件 21、终态 hidden=true y=189、输入停后静止`);
}
// B2. 近底部大步进顶到底，锚定关 / 开
for (const anchoring of [false, true]) {
  const env = makeScrollHarness({ startY: 180, startHidden: false });
  const r = runModel(env, { viewportH: 800, baseDocH: 1000, anchoring, deltas: Array(8).fill(120) });
  assert.equal(r.flips, 1, `近底部只翻转 1 次（锚定=${anchoring}，实测 ${r.flips}）`);
  assert.equal(r.finalHidden, true, '终态跑马灯收起');
  assert.equal(r.finalY, 200, '终态 y=200（底部钳制位）');
  ok(`B2 近底部大步进顶到底、锚定${anchoring ? '开' : '关'} -> 翻转 1 次、终态 hidden=true y=200`);
}
// B3. 中部向上恢复，锚定开
{
  const env = makeScrollHarness({ startY: 300, startHidden: true });
  const r = runModel(env, { viewportH: 800, baseDocH: 3000, anchoring: true, deltas: Array(10).fill(-12) });
  assert.equal(r.flips, 1, `向上恢复只翻转 1 次（实测 ${r.flips}）`);
  assert.equal(r.finalHidden, false, '终态跑马灯展开');
  assert.equal(r.finalY, 231, '终态 y=180+51（锚定补偿，两行版式高 51）');
  ok(`B3 中部向上恢复、锚定开 -> 翻转 1 次、事件 ${r.events}、终态 hidden=false y=231`);
}
// B4. 快速方向反复（下 6 / 上 6 / 下 6 / 上 6，触控板来回搓），锚定开
{
  const env = makeScrollHarness({ startY: 0, startHidden: false });
  const deltas = [...Array(6).fill(12), ...Array(6).fill(-12), ...Array(6).fill(12), ...Array(6).fill(-12)];
  const r = runModel(env, { viewportH: 800, baseDocH: 3000, anchoring: true, deltas });
  assert.equal(r.flips, 0, `方向反复未越过 120 不翻转（实测 ${r.flips}）`);
  assert.equal(r.finalHidden, false, '终态跑马灯仍展开');
  ok(`B4 快速方向反复、锚定开 -> 翻转 0 次、终态 hidden=false y=${r.finalY}`);
}
// B5. 慢速滚动（2px/步 ×80 步，单步小于 8px 死区）：净位移累积仍能触发收起
{
  const env = makeScrollHarness({ startY: 0, startHidden: false });
  const r = runModel(env, { viewportH: 800, baseDocH: 3000, anchoring: true, deltas: Array(80).fill(2) });
  assert.equal(r.flips, 1, `慢速滚动只翻转 1 次（实测 ${r.flips}）`);
  assert.equal(r.finalHidden, true, '慢速越过 120 后跑马灯收起');
  ok(`B5 慢速滚动 2px/步越过 120、锚定开 -> 翻转 1 次、终态 hidden=true y=${r.finalY}`);
}

// ---------- C 组：--header-h 过渡内跟踪、终值稳定 ----------
// 跑真实 syncHeaderH + trackHeaderDuringTransition；假 rAF 每帧 16ms，
// marquee offsetHeight 在 250ms 过渡内线性插值。
function makeHeaderHarness() {
  const fake = makeFakeDom();
  let nowMs = 0;
  const rafQueue = [];
  let rafId = 0;
  const cancelled = new Set();
  const sb = {
    document: fake.document,
    performance: { now: () => nowMs },
    requestAnimationFrame: (cb) => { const id = ++rafId; rafQueue.push({ id, cb }); return id; },
    cancelAnimationFrame: (id) => { cancelled.add(id); },
    $: (s) => fake.document.querySelector(s),
    console,
  };
  vm.createContext(sb);
  vm.runInContext(headerCode2, sb);
  const stepFrames = (frames, animate) => {
    for (let f = 0; f < frames; f++) {
      nowMs += 16;
      if (animate) animate(nowMs);
      const batch = rafQueue.splice(0);
      for (const { id, cb } of batch) if (!cancelled.has(id)) cb();
    }
  };
  return {
    fake, sb,
    sync: () => vm.runInContext('syncHeaderH()', sb),
    track: () => vm.runInContext('trackHeaderDuringTransition()', sb),
    stepFrames,
    get headerH() { return fake.headerValues[fake.headerValues.length - 1]; },
    get values() { return fake.headerValues; },
  };
}
const headerNum = (v) => parseInt(v, 10);
// C1. 收起：104 -> 53（含顶栏 1px 底边框），过渡内插值、终值 53
{
  const h = makeHeaderHarness();
  h.fake.marquee.offsetHeight = 51;
  h.sync();
  assert.equal(h.headerH, '104px', '收起前 --header-h=104px（52+51+1 边框）');
  h.fake.classSet.add('marquee-hidden');
  h.sync(); // toggle 瞬间 offsetHeight 仍为 51，读到旧值（rAF 随后纠正）
  assert.equal(h.headerH, '104px', 'toggle 瞬间仍读旧值 104px（过渡未走）');
  const t0 = 0;
  h.track();
  const before = h.values.length;
  h.stepFrames(30, (now) => {
    const p = Math.min(1, now / 250); // 250ms 线性折叠
    h.fake.marquee.offsetHeight = 51 * (1 - p);
  });
  const seq = h.values.slice(before).map(headerNum);
  assert.ok(seq.some((v) => v > 53 && v < 104), `过渡内 --header-h 应取中间值（实测 ${[...new Set(seq)].join(',')}）`);
  assert.ok(seq.every((v, i) => i === 0 || v <= seq[i - 1]), '收起过程 --header-h 单调递减、无跳变');
  assert.equal(h.headerH, '53px', '收起终值 --header-h=53px（52+0+1 边框）');
  ok(`C1 收起 --header-h：104 ->（过渡内插值 ${[...new Set(seq)].join('>')}）-> 53px 终值稳定`);
}
// C2. 展开：53 -> 104；toggle 瞬间旧值 53（若不同步终值会一直错），过渡结束纠正为 104
{
  const h = makeHeaderHarness();
  h.fake.classSet.add('marquee-hidden');
  h.fake.marquee.offsetHeight = 0;
  h.sync();
  assert.equal(h.headerH, '53px', '收起稳态 --header-h=53px');
  h.fake.classSet.delete('marquee-hidden');
  h.sync(); // toggle 瞬间跑马灯高仍为 0：旧 syncHeaderH 逻辑到此为止，终值会错停 53px
  assert.equal(h.headerH, '53px', '展开 toggle 瞬间仍读 53px（过渡未走）——这就是旧逻辑错停的值');
  h.track();
  const before = h.values.length;
  h.stepFrames(30, (now) => {
    const p = Math.min(1, now / 250); // 250ms 线性展开
    h.fake.marquee.offsetHeight = 51 * p;
  });
  const seq = h.values.slice(before).map(headerNum);
  assert.ok(seq.some((v) => v > 53 && v < 104), `过渡内 --header-h 应取中间值（实测 ${[...new Set(seq)].join(',')}）`);
  assert.ok(seq.every((v, i) => i === 0 || v >= seq[i - 1]), '展开过程 --header-h 单调递增、无跳变');
  assert.equal(h.headerH, '104px', '展开终值 --header-h=104px（旧逻辑会错停 53px）');
  ok(`C2 展开 --header-h：53 ->（过渡内插值 ${[...new Set(seq)].join('>')}）-> 104px 终值稳定`);
}

// ---------- D 组：静态守卫——旧翻转逻辑不得复活 ----------
assert.ok(!appSrc.includes("bar.classList.toggle('marquee-hidden', y > lastY && y > 120)"), '旧的逐事件方向翻转逻辑已删除');
assert.ok(appSrc.includes('const MARQUEE_DEADZONE = 8;'), '方向死区 8px');
assert.ok(appSrc.includes('const MARQUEE_LOCK_MS = 300;'), '切换锁定 300ms（覆盖 250ms 过渡）');
assert.ok(appSrc.includes('if (now < marqueeLockUntil) { marqueeBaseY = y; return; }'), '锁定期间吸收 scrollY 进决策基线');
assert.ok(css.includes('#topbar{position:sticky;top:0;z-index:50;'), '标题栏仍为 sticky、top:0');
assert.ok(css.includes('#topbar.marquee-hidden .marquee{max-height:0;border-bottom-color:transparent}'), '收起仍只折叠跑马灯');
ok('静态守卫：旧逻辑已删、死区/锁定/基线吸收就位、标题栏 sticky 未动');

console.log(`\n全部 ${n} 项通过`);
