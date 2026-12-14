// 回归测试：长列表容器内滚动（2026-12-14：“自选列表包括类似列表
// 的地方适当加入上下滚动的功能，不要一个列表列很长需要上下翻网页查看”）。
// 自选约 78 行改 .watch-scroll 限高内滚 + 表头 sticky，筛选 chips 与
// “共 X 只”页脚在容器外常驻；逐笔/同行/行业表 .list-scroll；财务/股东
// tab 用已有 .tab-scroll。热榜/异动（.hot-list 480px）、搜索（60vh）、
// 新闻/讨论（.tab-scroll）、资讯时间线/日历详情/关键事件本已内滚，不动。
// 验证：node test/list-scroll.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
let n = 0;
const ok = (msg) => { n++; console.log(`ok ${n} - ${msg}`); };

// ---- CSS：限高内滚 + 表头吸顶 + 6px 细滚动条 ----
assert.match(css, /\.watch-scroll\{overflow-y:auto;flex:1 1 auto;min-height:0/,
  '自选容器 flex 撑满等高行剩余高度，筛选后不塌陷');
assert.ok(css.includes('.watch-layout{display:grid;grid-template-columns:1fr 340px;gap:16px;align-items:stretch;height:clamp(480px,'),
  '自选/事件整行定高 stretch 等高下端对齐');
assert.match(css, /\.watch-table thead th\{position:sticky;top:0;background:var\(--surface\)/,
  '自选表头吸顶固定且不透底');
assert.match(css, /\.list-scroll\{overflow-y:auto;max-height:340px/, '通用长表限高内滚');
assert.match(css, /\.list-scroll \.trades-table thead th\{position:sticky;top:0/, '长表表头吸顶');
assert.ok(css.includes('.watch-scroll::-webkit-scrollbar') && css.includes('.list-scroll::-webkit-scrollbar'),
  '新滚动区纳入全站 6px 细滚动条');
assert.match(css, /\.watch-scroll\{height:clamp\(300px,calc\(100vh[^}]*height:clamp\(300px,calc\(100dvh/,
  '窄屏自选滚动区用 dvh 限高仍可用');
ok('CSS：自选/长表限高内滚、表头 sticky、细滚动条、窄屏 dvh');

// ---- 已内滚列表保持（审计不改项） ----
assert.match(css, /\.hot-list\{overflow-y:auto;max-height:480px/, '热榜/异动已内滚 480px');
assert.match(css, /\.search-results\{[^}]*max-height:60vh;overflow:auto/, '搜索结果已内滚 60vh');
assert.match(css, /\.tab-scroll\{max-height:560px;overflow-y:auto/, '新闻/讨论 tab 已内滚');
assert.match(css, /\.timeline\{height:800px;overflow-y:auto/, '资讯时间线已内滚');
assert.match(css, /\.cal-scroll\{max-height:560px;overflow-y:auto/, '日历详情已内滚');
assert.match(css, /\.event-list\{flex:1 1 auto;min-height:0;overflow-y:auto/, '自选关键事件 flex 填充内滚');
ok('审计：热榜/异动/搜索/新闻/讨论/资讯/日历/关键事件本已内滚，保持不动');

// ---- 被改列表的包裹结构 ----
assert.ok(appSrc.includes("'<div class=\"watch-scroll\" data-filter=\"'"), '自选表包进 .watch-scroll');
assert.ok((appSrc.match(/class="list-scroll"/g) || []).length >= 3, '逐笔/同行/行业表包进 .list-scroll');
assert.ok(appSrc.includes("'<div class=\"tab-scroll\">' + sections.join('')"), '财务 tab 内滚');
assert.ok(appSrc.includes("body.innerHTML = '<div class=\"tab-scroll\">' + periods.map"), '股东 tab 内滚');
ok('结构：自选/逐笔/同行/行业/财务/股东均有滚动容器');

// ---- 行为：抽真实 renderWatchTable，78 行与筛选后少行都不塌陷 ----
function extract(name) {
  const m = appSrc.match(new RegExp('function ' + name + '\\('));
  assert.ok(m, '找不到 ' + name);
  let i = appSrc.indexOf('{', m.index), depth = 0;
  for (; i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') { depth--; if (!depth) break; }
  }
  return appSrc.slice(m.index, i + 1);
}
class FakeBody {
  constructor() { this._html = ''; this._top = 0; }
  set innerHTML(v) { this._html = v; this._top = 0; }
  get innerHTML() { return this._html; }
  querySelector(sel) {
    if (sel !== '.watch-scroll' || !this._html.includes('watch-scroll')) return null;
    const filter = (this._html.match(/data-filter="([^"]*)"/) || [])[1];
    const self = this;
    return { dataset: { filter }, get scrollTop() { return self._top; }, set scrollTop(v) { self._top = v; } };
  }
}
const body = new FakeBody();
const note = { textContent: '' };
const symbols = Array.from({ length: 78 }, (_, i) => (i < 10 ? `700${i}.HK` : `S${i}.US`));
const sandbox = {
  console,
  $: (sel) => sel === '#wlBody' ? body : sel === '#wlNote' ? note : null,
  $$: () => [],
  esc: (v) => String(v == null ? '' : v),
  num: (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; },
  fmtNum: (v) => String(v == null ? '' : v),
  marketClass: () => '', marketLabel: () => '美股',
  spark30SVG: () => '<svg></svg>', chgClass: () => '',
  quotesNoData: new Set(),
  renderWatchEvents: async () => {},
  watchState: {
    groups: [], symbols, quotes: {}, sparks: {}, sparkErrors: new Set(),
    sort: { key: null, dir: 1 }, filter: '全部标的', selected: symbols[0],
  },
};
vm.createContext(sandbox);
vm.runInContext([extract('marketOf'), extract('watchFilteredSymbols'), extract('renderWatchTable'),
  'this.renderWatchTable = renderWatchTable;'].join('\n'), sandbox);

sandbox.renderWatchTable();
assert.ok(body.innerHTML.includes('class="watch-scroll"'), '78 行渲染在滚动容器内');
assert.equal((body.innerHTML.match(/<tr data-sym=/g) || []).length, 78, '78 行全在容器内');
assert.ok(body.innerHTML.includes('<th>名称 / 代码</th>') && body.innerHTML.includes('迷你走势图'),
  '表头在容器内（sticky 吸顶）');
assert.match(note.textContent, /^共 78 只/, '页脚计数在容器外常驻');

// 同筛选重渲染（刷新/排序）保留滚动位置
body._top = 1200;
sandbox.renderWatchTable();
assert.equal(body._top, 1200, '同筛选重渲染保留滚动位置，不跳回顶部');

// 筛选到 10 只：容器仍在（固定 height 不塌陷）、计数更新、滚动回顶部
sandbox.watchState.filter = 'mkt:HK';
sandbox.renderWatchTable();
assert.ok(body.innerHTML.includes('class="watch-scroll"'), '筛选后滚动容器仍在，不塌陷');
assert.equal((body.innerHTML.match(/<tr data-sym=/g) || []).length, 10, '筛选后 10 行');
assert.match(note.textContent, /^共 10 只（筛选后）· 全部 78 只/, '筛选后页脚计数正确');
assert.equal(body._top, 0, '切换筛选滚动回顶部');
ok('行为：78 行内滚、表头/页脚常驻、同筛选保滚动位、筛选后不塌陷');

console.log(`\nlist-scroll: ${n} 个断言组全部通过`);
