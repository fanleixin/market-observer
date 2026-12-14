// 布局优化回归测试（2026-12-11）：标题栏/跑马灯换位、底部快讯标签防遮挡、
// 指数卡与行业篮子间距、自选筛选标签单行滚动、统一细滚动条；以及自选
// “ETF”双标签的 key/ label 分离（分组 'g:ETF' 与派生类型 'cat:ETF' 是两个
// 不同筛选，旧代码共用同一 filter 值会让派生筛选永远不可达）。
// 验证：node test/layout-polish.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

// ---------- A 组：标题栏与跑马灯换位（纯 CSS，JS 收起逻辑不动） ----------
// 2026-12-11 修回归：向下滚动只折叠跑马灯本身，标题栏始终 sticky 可见；
// 旧的 #topbar.hidden-bar 整体 translateY 会把标题栏一起藏掉，已废弃。
assert.ok(css.includes('#topbar{position:sticky;top:0;z-index:50;'), '顶栏仍为 sticky');
assert.ok(css.includes('display:flex;flex-direction:column'), '#topbar 改为纵向 flex 以调换子项顺序');
assert.ok(css.includes('.marquee{order:1;'), '跑马灯 order:1（在标题栏上方）');
assert.ok(css.includes('.topbar-inner{order:2;'), '标题栏 order:2（在跑马灯下方）');
assert.ok(css.includes('.marquee{order:1;width:100%;max-height:var(--marquee-h);overflow:hidden;border-bottom:1px solid var(--border);'), '跑马灯分隔线改到底部（与标题栏之间），带 max-height 折叠过渡');
assert.ok(!css.includes('#topbar.hidden-bar{transform:translateY(-100%)}'), '不得再用 #topbar.hidden-bar 整体平移（会把标题栏一起藏掉）');
assert.ok(css.includes('#topbar.marquee-hidden .marquee{max-height:0;border-bottom-color:transparent}'), '收起只折叠跑马灯本身（max-height -> 0，分隔线随之透明）');
assert.ok(css.includes('--marquee-h:51px'), '跑马灯高度变量 51px（2026-12-14 两行版式：项高 50px + 底边框 1px）');
assert.ok(css.includes('.market-switch{position:sticky;top:var(--header-h,'), '市场切换条 sticky 顶距用实测 --header-h（不再写死 103px）');
assert.ok(!css.includes('.market-switch{top:0}'), '手机端不得再写死切换条 top:0（标题栏换行两行时会被盖住）');
assert.ok(css.includes('.marquee-track{display:flex;width:max-content;animation:marquee 55s linear infinite}'), '跑马灯 55 秒无缝循环未动');
assert.ok(appSrc.includes("bar.classList.add('marquee-hidden')") && appSrc.includes("bar.classList.remove('marquee-hidden')"), '滚动方向判定：向下收起 / 向上展开跑马灯（2026-12-11 抖动修复：死区 + 锁定，阈值 120 未动，见 header-jitter.mjs）');
assert.ok(!appSrc.includes("bar.classList.toggle('marquee-hidden', y > lastY && y > 120)"), '旧的逐事件方向翻转逻辑已删除（抖动根因）');
assert.ok(appSrc.includes('function syncHeaderH()'), '新增 syncHeaderH 实测 #topbar 高度写入 --header-h');
ok('标题栏/跑马灯换位：跑马灯在上、标题栏在下，sticky 与 55s 循环未动；向下滚动只折叠跑马灯');

// ---------- B 组：底部 7×24 快讯标签不被滚动文字遮挡 ----------
// 各页面共用同一条 #flashBanner 横幅（index.html 内唯一固定横幅）。
assert.ok(css.includes('.flash-banner-label{flex:0 0 auto;flex-shrink:0;position:relative;z-index:2;'), '标签 flex-shrink:0、实底、z-index:2 兜底');
assert.ok(css.includes('border-right:1px solid rgba(255,255,255,.45)'), '标签与滚动区之间有分隔线');
assert.ok(css.includes('.flash-banner-viewport{flex:1 1 auto;min-width:0;overflow:hidden;display:flex;align-items:center;height:28px}'), '滚动文字装进独立 flex 项视口（flex:1 + overflow:hidden）');
assert.ok(css.includes('.flash-banner-track{flex:0 0 auto;'), '滚动轨道自身不收缩，动画宽度不变');
assert.ok(appSrc.includes("if (!track.parentElement.classList.contains('flash-banner-viewport'))"), 'renderFlashBanner 幂等地把轨道包进视口');
assert.ok(appSrc.includes("vp.className = 'flash-banner-viewport';"), '视口由 JS 一次性创建');
assert.ok(appSrc.includes('bar.insertBefore(vp, track);') && appSrc.includes('vp.appendChild(track);'), '轨道移入视口内，标签仍为横幅第一个子项');
assert.ok(css.includes('.flash-banner-track span{padding:0 28px;'), '滚动文字间距未动');
ok('底部快讯：标签固定专属位置 + 轨道进 overflow:hidden 视口，滚动文字画不到标签上方');

// ---------- C 组：指数卡收紧 + 行业篮子铺满 ----------
// 指数卡：内边距 16px -> 12px 14px；迷你线 36px 高、220px 宽 -> 28px 高、100% 宽；
// 价/区间行 margin 收紧；指数行与行业卡之间 margin-bottom:12px。
assert.ok(css.includes('.idx-cards{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:12px}'), '指数行与行业卡之间 margin-bottom:12px');
assert.ok(css.includes('padding:12px 14px;cursor:pointer;text-align:left'), '指数卡内边距 16px -> 12px 14px');
assert.ok(css.includes('.idx-card .ic-price{font-size:24px;font-weight:700;margin:2px 0 0;'), '价格行 margin 4px 0 2px -> 2px 0 0');
assert.ok(css.includes('.idx-card .ic-range{font-size:12px;color:var(--muted);margin-top:4px;'), '日内区间行 margin-top 6px -> 4px');
// 2026-12-14 改版：底部全宽迷你线取消，趋势图移到卡片右侧全天分时轴
// （详见 test/index-trend.mjs）；此处只守旧结构不再出现。
assert.ok(!css.includes('.ic-spark'), '旧底部迷你线样式已移除');
assert.ok(!appSrc.includes('ic-spark'), '旧底部迷你线结构已移除');
assert.ok(css.includes('.ic-trend{flex:0 0 48%'), '趋势图在右侧约占卡宽 48%');
// 行业篮子：≤2 个用两列铺满，≥3 个恢复三列（grid-2/grid-3 均已定义，≤768px 时都变单列）。
assert.ok(appSrc.includes("grid.classList.toggle('grid-2', entries.length <= 2);"), '篮子 ≤2 个时切两列');
assert.ok(appSrc.includes("grid.classList.toggle('grid-3', entries.length > 2);"), '篮子 ≥3 个时恢复三列');
assert.ok(css.includes('.grid-2{display:grid;grid-template-columns:1fr 1fr;gap:16px}'), 'grid-2 为等宽两列');
ok('指数卡/行业篮子：卡片收紧（12px 内边距、右侧趋势图），两篮子时两列铺满不留死白');

// ---------- D 组：自选筛选标签改小、单行横向滚动 ----------
// 标签：17px/8px 16px -> 13px/4px 11px；行：flex-wrap:nowrap + overflow-x:auto；
// 刷新按钮同款小药丸（4px 12px、13px、999px 圆角），常驻可见。
assert.ok(css.includes('#wlFilters{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:thin;min-width:0;gap:6px;padding-bottom:2px}'), '筛选行单行不换行、横向滚动、gap 6px');
assert.ok(css.includes('#wlFilters .chip{flex:0 0 auto;font-size:13px;padding:4px 11px}'), '筛选标签 17px/8px 16px -> 13px/4px 11px，不可压缩');
assert.ok(!css.includes('#wlFilters .chip{font-size:17px;padding:8px 16px}'), '大号药丸样式须删干净');
assert.ok(css.includes('#wlRefresh{flex:0 0 auto;padding:4px 12px;font-size:13px;border-radius:999px}'), '刷新按钮同款小药丸、常驻可见');
assert.ok(appSrc.includes("'<button class=\"btn\" id=\"wlRefresh\" title=\"刷新\">↻ 刷新</button></div>'"), '刷新按钮仍在筛选行内');
ok('自选筛选：标签 13px/4px 11px 单行横向滚动，刷新按钮同款小药丸');

// ---------- E 组：统一细滚动条 ----------
// 纵向区（热度排行、异动、资讯时间线、日历、自选事件、个股页签、搜索结果）+
// 横向区（标签行、地图降级行）共用 6px 细滚动条，Firefox 与 WebKit 双份规则。
for (const sel of ['.hot-list', '.timeline', '.cal-scroll', '.event-list', '.tab-scroll', '.search-results', '#wlFilters', '.map-cards-row']) {
  assert.ok(css.includes(sel), '滚动条规则须覆盖 ' + sel);
}
assert.ok(css.includes('scrollbar-width:thin;scrollbar-color:var(--border) transparent'), 'Firefox 细滚动条 + 主题色');
assert.ok(css.includes('::-webkit-scrollbar{width:6px;height:6px}'), 'WebKit 滚动条 6px');
assert.ok(css.includes('::-webkit-scrollbar-thumb{background:var(--border);border-radius:3px}'), '滚动条滑块与主题一致');
assert.ok(css.includes('::-webkit-scrollbar-thumb:hover'), '滑块 hover 加深');
assert.ok(css.includes('.hot-list{overflow-y:auto;max-height:480px;'), '热度排行仍为纵向滚动（max-height 480px）');
assert.ok(css.includes('.timeline{height:800px;overflow-y:auto;'), '资讯时间线仍为纵向滚动（800px）');
assert.ok(css.includes('.cal-scroll{max-height:560px;overflow-y:auto;'), '日历详情仍为纵向滚动（max-height 560px，格子化后详情区内滚动）');
ok('统一细滚动条：6px 可见滚动条覆盖全部纵向/横向滚动区，内容放得下的地方不加');

// ---------- F 组：执行真实的筛选 key/ label 分离逻辑 ----------
// 旧 bug：分组“ETF”（用户长桥分组）与派生类型筛选“ETF”（cat:ETF）渲染成同一
// label、共用同一 filter 值，watchFilteredSymbols 先查分组，派生筛选不可达。
// 新逻辑：分组 key 'g:<名>'，派生沿用 mkt:*/cat:*，label 只做显示。
function extractFn(name) {
  const m = appSrc.match(new RegExp('function ' + name + '\\('));
  assert.ok(m, 'public/app.js 中找不到函数 ' + name);
  let i = appSrc.indexOf('{', m.index), depth = 0;
  for (; i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') { depth--; if (!depth) break; }
  }
  return appSrc.slice(m.index, i + 1);
}
const harness = `
let watchState = { groups: [], symbols: [], quotes: {}, sparks: {}, sparkErrors: new Set(), sort: { key: null, dir: 1 }, filter: '全部标的', selected: null };
let quotesNoData = new Set();
${extractFn('marketOf')}
${extractFn('watchDerivedFilters')}
${extractFn('watchFilteredSymbols')}
this.__set = (s, q, g) => { watchState.symbols = s; watchState.quotes = q; watchState.groups = g; };
this.__filter = (f) => { watchState.filter = f; return watchFilteredSymbols(); };
this.__derived = () => watchDerivedFilters();
`;
const sandbox = { Set, JSON };
vm.createContext(sandbox);
vm.runInContext(harness, sandbox);
const set = sandbox.__set, filter = sandbox.__filter, derived = sandbox.__derived;
const plain = (v) => JSON.parse(JSON.stringify(v));
const syms = ['700.HK', '9988.HK', 'USO.US', '.HSI.HK', '600519.SH'];
const quotes = {
  '700.HK': { nameCn: '腾讯控股' }, '9988.HK': { nameCn: '阿里巴巴' },
  'USO.US': { nameCn: '美国 WTI 原油 ETF' }, '.HSI.HK': { nameCn: '恒生指数' },
  '600519.SH': { nameCn: '贵州茅台' },
};
set(syms, quotes, [{ name: 'ETF', symbols: ['700.HK', '9988.HK'] }]);
const dKeys = plain(derived().map(d => d.key));
assert.ok(dKeys.includes('mkt:HK') && dKeys.includes('mkt:US') && dKeys.includes('mkt:A'), '派生筛选含 mkt:HK/US/A');
assert.ok(dKeys.includes('cat:IDX') && dKeys.includes('cat:ETF'), '派生筛选含 cat:IDX/cat:ETF');
assert.deepEqual(plain(filter('全部标的')), syms, '全部标的返回全部');
assert.deepEqual(plain(filter('g:ETF')), ['700.HK', '9988.HK'], '分组 ETF（g:ETF）返回该分组的 2 只');
assert.deepEqual(plain(filter('cat:ETF')), ['USO.US', '.HSI.HK'], '类型 ETF（cat:ETF）按名称含 ETF/指数/基金返回 2 只，与分组不同');
assert.notDeepEqual(plain(filter('cat:ETF')), plain(filter('g:ETF')), '两个 ETF 筛选结果不同：分组与派生不再互相抢占');
assert.deepEqual(plain(filter('mkt:HK')), ['700.HK', '9988.HK', '.HSI.HK'], 'mkt:HK 返回港股 3 只');
assert.deepEqual(plain(filter('cat:IDX')), ['.HSI.HK'], 'cat:IDX 返回指数 1 只');
assert.deepEqual(plain(filter('不存在的筛选')), syms, '未知 filter 回落全部标的');
ok('ETF 双标签：分组 g:ETF 与派生 cat:ETF 各自可达、结果不同（旧 bug：派生被分组抢占）');

// ---------- G 组：渲染接线（源码级） ----------
assert.ok(appSrc.includes("watchState.groups.map(g => ({ key: 'g:' + g.name, label: g.name, title: '分组' }))"), '渲染用 g:<名> 做分组 key');
assert.ok(appSrc.includes("data-f=\"' + esc(c.key) + '\""), '芯片 data-f 取 key 而非 label');
assert.ok(appSrc.includes("watchState.filter === c.key"), '高亮比较用 key');
assert.ok(!appSrc.includes("const chips = ['全部标的'].concat(groupNames, derived.map(d => d.label));"), '旧的 label 拼接须删干净');
assert.ok(!appSrc.includes("if (f === '港股')") && !appSrc.includes("if (f === 'ETF')"), '旧的 label 分支须删干净');
assert.ok(appSrc.includes("if (f === 'mkt:HK')") && appSrc.includes("if (f === 'cat:ETF')"), '新分支按 key（mkt:*/cat:*）');
ok('渲染接线：芯片身份用 key，label 只做显示，title 区分“分组/市场/类型”');

console.log(`\n全部通过（${n} 项）：跑马灯置顶、快讯标签防遮挡、指数卡收紧、篮子两列铺满、自选标签单行滚动、统一 6px 细滚动条、ETF 分组/派生分离。`);
