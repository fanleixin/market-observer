// 头部吸顶与小修补回归测试（2026-12-11）：上一轮布局优化后真实浏览器复核
// （10:39–10:44，1920×967）发现的回归 + 小问题：
// ① 标题栏吸顶回归：#topbar.hidden-bar 的 translateY 藏起整个顶栏（含标题栏）；
// ② 切换条吸顶顶距写死旧值，跑马灯收起/为空或手机端标题栏换行时错位；
// ③ 热度排行卡默认热门页签只有 4 条时下半部约 350px 死白（跟异动卡等高拉伸）；
// ④ 自选页脚计数筛选后仍显示总数“共 78 只”；
// ⑤ 行业篮子内部三行股票下方约 40px 死白（网格行拉伸）。
// 验证：node test/header-sticky-fix.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

// ---------- A 组：标题栏吸顶——收起只作用于跑马灯 ----------
// 旧根因不得复活：整栏平移的规则与 JS class 名都必须消失（注释提及除外）。
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const appNoComments = appSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
assert.ok(!cssNoComments.includes('hidden-bar'), 'CSS 不得再有 hidden-bar 规则');
assert.ok(!appNoComments.includes("'hidden-bar'"), 'JS 不得再切换 hidden-bar class');
assert.ok(!/#topbar\{[^}]*transform/.test(cssNoComments), '#topbar 本身不得再有 transform 收起');
assert.ok(css.includes('#topbar{position:sticky;top:0;z-index:50;'), '标题栏仍为 sticky、top:0');
assert.ok(css.includes('#topbar.marquee-hidden .marquee{max-height:0;border-bottom-color:transparent}'), '收起规则只折叠跑马灯（max-height -> 0）');
assert.ok(css.includes('transition:max-height .25s ease,border-color .25s ease'), '跑马灯折叠有 .25s 过渡');
assert.ok(css.includes('.marquee{order:1;'), '跑马灯仍在标题栏上方（order:1）');
assert.ok(css.includes('.marquee-track{display:flex;width:max-content;animation:marquee 55s linear infinite}'), '跑马灯 55 秒循环、可点击（.mq-item cursor:pointer）未动');
assert.ok(css.includes('.mq-item{display:flex;align-items:center;gap:12px;height:50px;padding:7px 18px;white-space:nowrap;cursor:pointer;'), '跑马灯项仍可点击（2026-12-14 两行版式项高 50px）');
assert.ok(appSrc.includes("bar.classList.add('marquee-hidden')"), '向下滚动收起跑马灯（add marquee-hidden）');
assert.ok(appSrc.includes("bar.classList.remove('marquee-hidden')"), '向上滚动展开跑马灯（remove marquee-hidden）');
assert.ok(appSrc.includes('y > 120 && dy >= MARQUEE_DEADZONE'), '收起判定：过 120 且自上次决策起净下移 ≥ 死区');
assert.ok(appSrc.includes('marqueeLockUntil = now + MARQUEE_LOCK_MS'), '切换后锁定，覆盖折叠过渡 + 锚定沉降');
assert.ok(!appSrc.includes("bar.classList.toggle('marquee-hidden', y > lastY && y > 120)"), '旧的逐事件方向翻转逻辑已删除（抖动根因，见 header-jitter.mjs）');
ok('标题栏吸顶：向下滚动只折叠跑马灯，标题栏 sticky 始终可见；向上滚动恢复');

// ---------- B 组：切换条吸顶顶距用实测 --header-h ----------
// 三种状态（跑马灯可见/收起/为空）与手机端标题栏换行都由同一实测值覆盖。
assert.ok(css.includes('--header-h:104px;'), ':root 有 --header-h 兜底值 104px（标题栏 52 + 两行跑马灯 51 + 顶栏底边框 1，JS 同步前）');
assert.ok(css.includes('.market-switch{position:sticky;top:var(--header-h,'), '切换条 top 用 --header-h，不再写死 104px');
assert.ok(!cssNoComments.includes('top:calc(var(--topbar-h) + var(--marquee-h))'), '不得再写死 标题栏+跑马灯 的 calc 顶距');
assert.ok(!cssNoComments.includes('.market-switch{top:0}'), '手机端不得再写死切换条 top:0');
assert.ok(appSrc.includes("document.documentElement.style.setProperty('--header-h', h + 'px')"), 'syncHeaderH 把实测高度写入 --header-h');
assert.ok(appSrc.includes('const h = bar.offsetHeight;'), 'syncHeaderH 读 #topbar 整体实测高（含 1px 底边框，过渡中为插值，切换条贴紧顶栏底边不重叠）');
assert.ok(appSrc.includes('function trackHeaderDuringTransition()'), '收起切换后逐帧同步 --header-h，过渡结束再同步一次终值');
assert.ok(appSrc.includes('} finally { syncHeaderH(); }'), '跑马灯渲染后（含未授权留空）同步一次高度');
assert.ok(appSrc.includes("window.addEventListener('resize', syncHeaderH);"), '窗口 resize 时重新实测（手机端换行高度变化）');
assert.ok(appSrc.includes('if (toggled) {'), '仅收起状态切换时同步，不在每次滚动读 offsetHeight');
ok('切换条吸顶：实测 #topbar 高度写入 --header-h，覆盖可见/收起/为空与手机换行');

// ---------- C 组：热度/异动并排卡等高下端对齐（2026-12-14 截图需求） ----------
assert.ok(!css.includes('#hotCard{align-self:start}'), '热度卡不再收缩，与异动卡等高');
assert.ok(css.includes('.dual .card{height:clamp(480px,'), 'dual 行高视口钳制两卡同高');
assert.ok(css.includes('.dual .hot-list{flex:1 1 auto;min-height:0;max-height:none}'), '列表区 flex 撑满剩余高度');
assert.ok(css.includes('.hot-list{overflow-y:auto;max-height:480px;min-height:120px;'), '热度列表自身 max-height/min-height 未动（20 条仍可滚动）');
ok('热度/异动卡：等高下端对齐，列表 flex 填充、汇总钉底');

// ---------- D 组：自选页脚计数随筛选变化 ----------
// 断言渲染逻辑用过滤后长度，并用 vm 实跑该表达式验证三种计数。
assert.ok(!appSrc.includes("'共 ' + watchState.symbols.length + ' 只 · 行情每 20 秒自动刷新"), '旧的“只显示总数”页脚文案已删除');
assert.ok(appSrc.includes("'共 ' + syms.length + ' 只（筛选后）· 全部 ' + total + ' 只 · '"), '有筛选时显示筛选后数量 + 全部总数');
assert.ok(appSrc.includes("syms.length === total ? '共 ' + total + ' 只 · '"), '无筛选时只显示总数');
assert.ok(appSrc.includes('watchState.countReady === false'), '骨架阶段不显示未确认计数（2026-12-14 防 80→78 跳变）');
{
  const noteExpr = `(syms.length === total ? '共 ' + total + ' 只' : '共 ' + syms.length + ' 只（筛选后）· 全部 ' + total + ' 只')`;
  const run = (symsLen, total) => vm.runInNewContext(noteExpr, { syms: { length: symsLen }, total });
  assert.equal(run(78, 78), '共 78 只', '无筛选：共 78 只');
  assert.equal(run(4, 78), '共 4 只（筛选后）· 全部 78 只', '港股筛选：共 4 只（筛选后）· 全部 78 只');
  assert.equal(run(0, 78), '共 0 只（筛选后）· 全部 78 只', '筛选为空：共 0 只（筛选后）');
}
ok('自选页脚：无筛选显示总数，有筛选显示筛选后数量 + 全部总数');

// ---------- E 组：行业篮子内部留白 ----------
// 篮子卡片不再随网格行拉伸；篮子分组/两列铺满逻辑未动（layout-polish.mjs 覆盖）。
assert.ok(css.includes('#themeGrid{align-items:stretch}'), '篮子网格同行等高下端对齐');
assert.ok(css.includes('.theme-card{padding:12px 14px}'), '篮子卡片内边距未动');
assert.ok(appSrc.includes("grid.classList.toggle('grid-2', entries.length <= 2);"), '篮子 ≤2 个两列铺满未动');
ok('行业篮子：卡片贴合内容，三行股票下方不再留死白');

console.log(`\n全部 ${n} 项通过`);
