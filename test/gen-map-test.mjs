// 生成 /tmp/map-test.html：用 public/app.js 里抽出的真实 drawWorldMap /
// mapCardPositions / MAP_DOTS / MAP_CARDS + 真实 public/styles.css，
// 以假报价渲染地图，供 Playwright 按视口截图目视验收。
import { readFileSync, writeFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const sliceFn = (startMarker, endMarker) => {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a);
  if (a < 0 || b < 0) throw new Error('未找到 ' + startMarker);
  return src.slice(a, b + endMarker.length);
};
const code = [
  "const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };",
  "const esc = (v) => String(v == null ? '' : v).replace(/[&<>\"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' }[c]));",
  "const fmtNum = (v) => v == null ? '' : String(v);",
  "const chgClass = (c) => c == null ? '' : (c > 0 ? 'up' : c < 0 ? 'down' : '');",
  sliceFn('const MAP_CARDS = [', '];'),
  sliceFn('const MAP_DOTS = [', '];'),
  sliceFn('const MAP_CARD_MARGIN = 10, MAP_CARD_GAP = 6;', ';'),
  sliceFn('function drawWorldMap(canvas, quoteMap) {', '\n}'),
  sliceFn('function mapCardPositions(containerW, containerH) {', '\n}'),
].join('\n');

const quotes = {
  '.DJI.US': { lastDone: 47432.10, changeRate: 0.32 },
  '.IXIC.US': { lastDone: 21567.89, changeRate: -0.45 },
  '000001.SH': { lastDone: 3876.54, changeRate: 0.18 },
  '399006.SZ': { lastDone: 2987.65, changeRate: 1.02 },
  '.HSI.HK': { lastDone: 25432.10, changeRate: -0.23 },
};

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>
<body><div class="app"><section class="card"><div class="card-head"><h2 style="font-size:20px">全球纵览</h2></div>
<div class="map-wrap" id="mapWrap"><canvas id="worldMap"></canvas><div class="map-legend">● <span class="up">上涨</span> &nbsp;● <span class="down">下跌</span></div><div id="mapCards"></div></div><div class="map-cards-row" id="mapCardsRow" hidden></div></section></div>
<script>
${code}
const quoteMap = ${JSON.stringify(quotes)};
function paint() {
  const wrap = document.getElementById('mapWrap');
  const canvas = document.getElementById('worldMap');
  drawWorldMap(canvas, quoteMap);
  const W = wrap.clientWidth, H = wrap.clientHeight || 300;
  const row = document.getElementById('mapCardsRow');
  const cardHTML = (p, floating) => {
    const q = quoteMap[p.symbol];
    const style = floating ? ' style="left:' + p.px + 'px;top:' + p.py + 'px"' : '';
    const chg = num(q.changeRate);
    return '<button class="map-card ' + (chg < 0 ? 'down' : 'up') + '"' + style + ' data-symbol="' + esc(p.symbol) + '">' +
      '<div class="mc-name">' + esc(p.name) + '</div>' +
      '<div class="mc-price num">' + esc(fmtNum(q.lastDone) || '') + '</div>' +
      '<div class="mc-chg num ' + chgClass(chg) + '">' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%' + '</div></button>';
  };
  if (W < 480) {
    document.getElementById('mapCards').innerHTML = '';
    row.hidden = false;
    row.innerHTML = MAP_CARDS.map(c => cardHTML(c, false)).join('');
    return;
  }
  row.hidden = true; row.innerHTML = '';
  const pos = mapCardPositions(W, H);
  document.getElementById('mapCards').innerHTML = pos.map(p => cardHTML(p, true)).join('');
}
window.addEventListener('resize', paint);
paint();
</script></body></html>`;
writeFileSync('/tmp/map-test.html', html);
console.log('map-test.html 已生成');
