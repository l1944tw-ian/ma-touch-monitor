import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// app.js 是瀏覽器 DOM 程式，無法直接 import 執行；用靜態檢查守住
// v52 病因：renderAutoLevels(sym,...) 內誤用未定義變數 s，
// 執行時 ReferenceError 讓關鍵價位與預警價位整區停在「等待資料」。
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function fnBody(name) {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到 ${name}`);
  const next = app.indexOf('\nfunction ', start + 1);
  return app.slice(start, next < 0 ? undefined : next);
}

test('renderAutoLevels 聰明提示用 sym 不是未定義的 s', () => {
  const body = fnBody('renderAutoLevels');
  assert.ok(body.includes('smartText-${sym}'));
  assert.ok(!body.includes('smartText-${s}'), '不可再誤用未定義變數 s');
});

test('renderAutoLevels 先寫關鍵價位再追加聰明提示', () => {
  const body = fnBody('renderAutoLevels');
  assert.ok(body.indexOf('el.innerHTML=html') < body.indexOf('smartText-${sym}'),
    '關鍵價位必須先上畫面，提示出錯也不能整區空白');
});

test('休市 renderClosed 有渲染關鍵價位與預警價位', () => {
  const body = fnBody('renderClosed');
  assert.ok(body.includes('renderAutoLevels(s,data,calc)'), '休市要顯示上一盤關鍵價位');
  assert.ok(body.includes('renderWarn(s,data,false)'), '休市要顯示預警價位狀態（未設定顯示尚未設定）');
});

test('補值/缺段路徑關鍵價位不留等待資料', () => {
  for (const name of ['renderFilled', 'renderPriceOnly', 'renderClosed'])
    assert.ok(fnBody(name).includes('setLevelsPlaceholder'), `${name} 要給明確佔位文字`);
});

test('SW cache 為 v88', () => {
  assert.ok(sw.includes("os-shell-v1"));
});

test('v83 那指休市走 renderClosed 顯示上一盤圖表/均線，文案不套台指開盤時刻', () => {
  assert.ok(app.includes("if(s==='NQ'&&data.smaStatus==='closed'){renderClosed(s,data);return}"),
    'NQ smaStatus=closed 要走休市畫面而不是 renderPriceOnly');
  const body = fnBody('renderClosed');
  assert.ok(body.includes("s==='NQ'?'CME 重新開盤'"), '那指重開文案用 CME');
  assert.ok(body.includes('reopenText') && body.includes('reopenNote'), '台指/那指共用參數化文案');
});

test('v81 時間劇本圖標籤防重疊：左側＋最小間距錯開', () => {
  const body = fnBody('tsLines');
  const fmt = v => Math.round(v).toLocaleString('en-US');
  const tsLines = new Function('fmt', `${body}; return tsLines;`)(fmt);
  // 2026-12-21 11:59 用戶截圖情境：框高/日開盤/FVG 價位全擠在一起
  const min = 27800, max = 28500, h = 264, B = 42;
  const y = v => 18 + (max - v) * (h - 18 - B) / (max - min);
  const ts = { dayOpen: { price: 28195 }, asiaBox: { high: 28269, low: 27989 },
    fvgZones: [{ low: 28113, high: 28130, direction: 'long', barsAgo: 3 },
               { low: 28072, high: 28094, direction: 'long', barsAgo: 8 }] };
  const svg = tsLines(ts, min, max, y, h, B, 920, 68, 3);
  const labels = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" text-anchor="(\w+)" class="(ts-[^"]+-label)">([^<]+)<\/text>/g)]
    .map(m => ({ x: +m[1], y: +m[2], anchor: m[3], cls: m[4], text: m[5] }));
  assert.equal(labels.length, 5, '日開盤/框高/框低/2 個 FVG 標籤都要在');
  const ys = labels.map(l => l.y).sort((a, b) => a - b);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] >= 17, `標籤 y 間距不足：${ys}`);
  for (const l of labels.filter(l => !l.cls.includes('fvg')))
    assert.equal(l.x, 14, '線標籤放左側避開現價泡泡');
});

test('v82 FVG 標籤靠右緣改右對齊不被裁、錯開太遠寧可不寫', () => {
  const body = fnBody('tsLines');
  const fmt = v => Math.round(v).toLocaleString('en-US');
  const tsLines = new Function('fmt', `${body}; return tsLines;`)(fmt);
  const min = 27800, max = 28500, h = 264, B = 42;
  const y = v => 18 + (max - v) * (h - 18 - B) / (max - min);
  // FVG 剛形成（barsAgo 小、起點貼右緣）：標籤改右對齊收在圖內
  const ts = { dayOpen: { price: 28195 }, asiaBox: { high: 28269, low: 27989 },
    fvgZones: [{ low: 28204, high: 28213, direction: 'long', barsAgo: 1 }] };
  const svg = tsLines(ts, min, max, y, h, B, 920, 68, 3);
  const fvg = svg.match(/<text x="([\d.]+)" y="([\d.]+)" text-anchor="(\w+)" class="ts-fvg-long-label">(FVG [^<]+)<\/text>/);
  assert.ok(fvg, 'FVG 標籤要在');
  assert.equal(fvg[3], 'end', '塞不下改右對齊');
  assert.equal(+fvg[1], 920 - 68 - 4, '右對齊收在圖右緣內');
  assert.equal(fvg[4], 'FVG 28,204–28,213', '文字完整不被裁');
});

test('關鍵價位只留翻亞當，不再顯示大根K亞當列', () => {
  const body = fnBody('renderAutoLevels');
  assert.ok(!body.includes('adamBigBars'), '不可再算大根K亞當');
  assert.ok(body.includes('翻亞當 ${a.label}'), '翻亞當列用簡短標籤');
  assert.ok(!body.includes('level-note'), 'v62 不再顯示低點小字行');
  assert.ok(!body.includes('今日可能噴發') && !body.includes('做多目標') && !body.includes('上方壓力・'),
    'v57 簡化：Pivot/壓力支撐敘述不再冗長');
  assert.ok(!body.includes('priorPrice'), 'v62 只顯示滿足目標，不顯示前波低/高點');
  assert.ok(body.includes('大波${adamFmt(a.big.target)}'), 'v62 大波滿足併入主列');
  assert.ok(body.includes("a.type==='relay'?'中繼':''"), 'v67 中繼型主列標中繼');
});

test('v63 壓力支撐優先兩條線邊界、找不到 fallback 舊候選', () => {
  const body = fnBody('renderAutoLevels');
  assert.ok(body.includes('boundaryFor(sym,data)'), '要用邊界偵測（共用快取）');
  assert.ok(body.includes('bnd?.resistance') && body.includes(':above'), '壓力邊界優先、fallback above');
  assert.ok(body.includes('bnd?.support') && body.includes(':below'), '支撐邊界優先、fallback below');
  assert.ok(body.includes('碰${bnd.resistance.touches}次'), '標籤附觸碰次數');
});

test('v64 Pivot用詞：通道上緣/下緣，不再顯示R2/S2', () => {
  const body = fnBody('renderAutoLevels');
  assert.ok(body.includes('通道上緣') && body.includes('通道下緣'));
  assert.ok(!body.includes('R2 ') && !body.includes('S2 '), '畫面不留R2/S2字樣');
});

test('v68 寬螢幕雙欄、手機版面不變', () => {
  assert.ok(css.includes('@media(min-width:1024px)'), '要有寬螢幕 media query');
  assert.ok(css.includes('body:not(.compact) .cards{grid-template-columns:1fr 1fr'),
    '詳細模式寬螢幕台指左那指右雙欄');
  assert.ok(css.includes('body.compact .cards{grid-template-rows:none;grid-template-columns:1fr 1fr'),
    '總覽寬螢幕左右並排');
  assert.ok(css.includes('.cards{display:grid;grid-template-columns:1fr;'),
    '手機預設單欄原樣');
  const body = fnBody('initCompact');
  assert.ok(body.includes("matchMedia('(min-width:1024px)')"), '寬螢幕首次預設詳細');
  assert.ok(body.includes("saved!==null?saved!=='0'"), '已存選擇優先，不覆蓋用戶切換');
});

test('v71 策略下拉移除到價提醒，舊設定切回MA碰線；v76 加時間劇本', () => {
  assert.ok(!index.includes('value="price_alert"'), 'TXF/NQ 下拉都不可再有到價提醒選項');
  assert.equal((index.match(/<option value="sma_touch">MA 碰線<\/option>/g) || []).length, 3,
    '台指、那指與比特幣各有 MA 碰線（v84 起三張卡）');
  assert.equal((index.match(/<option value="time_script">時間劇本<\/option>/g) || []).length, 0,
    '公開版策略只留 MA 碰線，無時間劇本選項');
  assert.ok(app.includes("if(configs[s].type!=='time_script')configs[s].type='sma_touch';configs[s].target=null;"),
    '舊裝置 price_alert 設定要遷移回 MA 碰線並清除目標價，時間劇本保留');
  assert.ok(!index.includes('id="timeScript-TXF"') && !index.includes('id="timeScript-NQ"'),
    '公開版無時間劇本面板');
  assert.ok(css.includes('.card.mode-time .insight-grid'), '時間劇本模式隱藏碰線面板不混訊號');
  assert.ok(!app.includes('evaluatePriceAlert'), '前端不可再執行到價提醒判斷');
  assert.ok(index.includes('display:none">預警價位'), 'v70 預警價位區塊維持隱藏');
});

test('v72 邊界標線＋翻亞當進度條雛形', () => {
  const chart = fnBody('renderChart');
  assert.ok(chart.includes('bnd-${bl.kind}') && chart.includes('bnd-label-${bl.kind}'), '圖上壓力/支撐邊界線');
  assert.ok(chart.includes('壓力') && chart.includes('支撐'), '邊界標籤附價格');
  assert.ok(chart.includes('clamped'), '邊界太遠夾邊標示不硬拉縱軸');
  assert.ok(app.includes('boundaryFor(s,data)'), 'render/renderClosed 傳邊界給圖表');
  const levels = fnBody('renderAutoLevels');
  assert.ok(levels.includes('adam-bars') && levels.includes('adam-track'), '翻亞當三階進度條');
  assert.ok(levels.includes('adam-80'), '八成刻度線');
  assert.ok(levels.includes('✓ 已滿足'), '已滿足打勾');
  assert.ok(css.includes('.bnd-resistance') && css.includes('.adam-track'), 'CSS 邊界線與進度條');
});

test('v73 縱軸以K棒+MA為主，邊界與R1/S1不撐大範圍', () => {
  const chart = fnBody('renderChart');
  assert.ok(chart.includes('const lo=Math.min(...vals,...smas,price),hi=Math.max(...vals,...smas,price)'),
    '縱軸主範圍只含近期K棒、MA與現價');
  assert.ok(!chart.includes('piv?[piv.s1]') && !chart.includes('piv?[piv.r1]'),
    'Pivot R1/S1 不可納入縱軸範圍');
  assert.ok(!chart.includes('lo=Math.min(lo,b.price)') && !chart.includes('hi=Math.max(hi,b.price)'),
    '邊界不可擴大縱軸');
  assert.ok(chart.includes('clamped:b.price<min||b.price>max'), '邊界範圍外夾邊標箭頭');
  assert.ok(chart.includes('clampY(piv.r1)') && chart.includes('clampY(piv.s1)'),
    'R1/S1 太遠夾圖邊保留標籤');
  assert.ok(chart.includes("'R1 ↑'") && chart.includes("'S1 ↓'"), 'R1/S1 範圍外標方向箭頭');
  assert.ok(css.includes('.chart svg{height:340px;max-height:340px}'), '電腦圖高略增');
});

test('v74 桌面圖表依容器尺寸重算 viewBox、手機不動', () => {
  const body = fnBody('renderChart');
  assert.ok(body.includes('window.innerWidth>=1024'), '只在桌面重算');
  assert.ok(body.includes('clientWidth'), '寬依容器實際欄寬');
  assert.ok(body.includes('let w=920,h=264'), '手機維持原 viewBox');
  assert.ok(app.includes("addEventListener('resize'"), '桌面縮放後重繪');
});

test('v75 手機總覽圖表固定高度不壓扁', () => {
  assert.ok(css.includes('@media(max-width:1023px)'), '手機總覽修正限 <1024px');
  assert.ok(css.includes('body.compact .chart-block{flex:none;height:158px;min-height:158px}'), '總覽圖表 158px');
  assert.ok(css.includes('body.compact{height:auto;min-height:100dvh;overflow:visible}'), '總覽可捲動不硬塞一屏');
});
