import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseOkxCandles, parseBinanceKlines, findBtcBarGap } from '../api/btc.js';
import { btcStrategyParams, evaluate, freshState, strategyGuidance, timeScript, DEFAULT_CONFIG } from '../public/strategy.js';
import { evaluateRecord, buildNotification } from '../api/_push.js';
import { updateOpenSignals, makePushEntries, makeEntry } from '../api/_log.js';

// v84：比特幣寫進個人版 App（用戶 2026-12-26「我不需要你監控，請幫我寫進app」）。
// 報價 OKX 永續即時為主、Binance 現貨備援；策略門檻改 MA 百分比等值；
// 時間劇本比照既有（台灣時間框/KillZone、日開盤改台灣 00:00）。

const T0 = Date.UTC(2026, 11, 26, 12, 0) / 1000; // 2026-12-26 12:00 UTC

function okxMock(n = 300, base = 49000) {
  // OKX 最新在前
  const data = [];
  for (let i = n - 1; i >= 0; i--) {
    const t = (T0 - (n - 1 - i) * 300) * 1000;
    const c = base + i;
    data.push([String(t), String(c - 1), String(c + 5), String(c - 5), String(c), '1', '1', '1', '1']);
  }
  return { code: '0', data };
}

test('v84 OKX candles 解析：最新在前轉舊到新、OHLC 欄位正確', () => {
  const rows = parseOkxCandles(okxMock(10, 49000));
  assert.equal(rows.length, 10);
  assert.ok(rows[0].t < rows.at(-1).t, '要排序成舊到新');
  assert.equal(rows.at(-1).v, 49009);
  assert.equal(rows.at(-1).h, 49014);
  assert.equal(rows.at(-1).o, 49008);
  assert.throws(() => parseOkxCandles({ code: '50011', data: [] }), /OKX/);
});

test('v84 Binance klines 解析（備援形狀）', () => {
  const rows = parseBinanceKlines([[T0 * 1000, '100', '105', '95', '102', '1', 0, '0', 0, '0', '0', '0']]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].v, 102);
  assert.equal(rows[0].t, T0);
});

test('v84 BTC 缺段守門：連續 K 無缺口、>15 分鐘缺口擋下', () => {
  const rows = parseOkxCandles(okxMock(300));
  assert.equal(findBtcBarGap(rows), null);
  const gapped = rows.slice();
  gapped.splice(150, 10); // 拔掉 50 分鐘
  const gap = findBtcBarGap(gapped);
  assert.ok(gap && gap.minutes >= 45, '缺段要被抓到');
});

function fakeRes() {
  return { statusCode: 0, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
}

test('v84 /api/btc handler：OKX mock 回 ok、SMA 可算、合約標示', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => okxMock(300) });
  try {
    const { default: handler } = await import('../api/btc.js');
    const res = fakeRes();
    await handler({ method: 'GET', url: '/api/btc' }, res);
    const j = JSON.parse(res.body);
    assert.equal(j.symbol, 'BTC');
    assert.equal(j.smaStatus, 'ok');
    assert.equal(j.contract, 'BTCUSDT 永續');
    assert.match(j.source, /OKX/);
    assert.equal(j.closes.length, 300);
    assert.equal(j.price, 49000 + 299);
    assert.equal(j.barHighs.length, 300);
  } finally { globalThis.fetch = origFetch; }
});

test('v84 /api/btc handler：OKX 失敗 fallback Binance 現貨並註明 source', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes('okx.com')) throw new Error('OKX down');
    const klines = [];
    for (let i = 0; i < 300; i++) {
      const t = (T0 - (299 - i) * 300) * 1000, c = 48000 + i;
      klines.push([t, String(c), String(c + 3), String(c - 3), String(c), '1', 0, '0', 0, '0', '0', '0']);
    }
    return { ok: true, json: async () => klines };
  };
  try {
    const { default: handler } = await import('../api/btc.js');
    const res = fakeRes();
    await handler({ method: 'GET', url: '/api/btc' }, res);
    const j = JSON.parse(res.body);
    assert.equal(j.smaStatus, 'ok');
    assert.match(j.source, /Binance 現貨/);
    assert.equal(j.price, 48299);
  } finally { globalThis.fetch = origFetch; }
});

test('v84 /api/btc handler：根數不足回 insufficient、缺段回 gap（不秀假均線）', async () => {
  const origFetch = globalThis.fetch;
  try {
    const { default: handler } = await import('../api/btc.js');
    globalThis.fetch = async () => ({ ok: true, json: async () => okxMock(100) });
    let res = fakeRes();
    await handler({ method: 'GET', url: '/api/btc' }, res);
    assert.equal(JSON.parse(res.body).smaStatus, 'insufficient');
    const gapped = okxMock(300);
    gapped.data.splice(100, 20); // 製造約 100 分鐘缺口（OKX 最新在前，拔中段）
    globalThis.fetch = async () => ({ ok: true, json: async () => gapped });
    res = fakeRes();
    await handler({ method: 'GET', url: '/api/btc' }, res);
    const j = JSON.parse(res.body);
    assert.equal(j.smaStatus, 'gap');
    assert.equal(j.filledCount, 999);
  } finally { globalThis.fetch = origFetch; }
});

test('v84 BTC 百分比參數：MA 50,000 時碰線40/訊號65/失效130/重置250 美元', () => {
  const P = btcStrategyParams(50000);
  assert.equal(P.touch, 40);
  assert.equal(P.reject, 65);
  assert.equal(P.invalidate, 130);
  assert.equal(P.reset, 250);
  assert.equal(P.cross, 25);
  assert.equal(P.closeAbove, 65);
  assert.deepEqual(btcStrategyParams(NaN).touch, 30, '無效 MA 退回預設點數參數');
});

test('v84 BTC 策略：同套碰線邏輯、門檻百分比、文案用美元', () => {
  const cfg = { direction: 'short', unit: '美元', params: btcStrategyParams(50000) };
  const now = new Date('2026-12-26T12:00:00Z');
  const st = freshState();
  // diff -30 在碰線帶（40）內 → 碰線預警
  let r = evaluate(st, now, 49970, 50000, [0, 0], cfg);
  assert.equal(r.event, 'touch_warning');
  // 回落到 -70（超過訊號 65）→ 做空訊號、停損守碰線高點
  r = evaluate(st, new Date(now.getTime() + 60000), 49930, 50000, [0, 0], cfg);
  assert.equal(r.event, 'short_signal');
  assert.equal(r.stopRef, 49970);
  // 直接站上 +140（超過失效 130）→ 失效，理由用百分比換算值與美元
  const st2 = freshState();
  r = evaluate(st2, now, 50140, 50000, [0, 0], cfg);
  assert.equal(r.event, 'invalidated');
  assert.match(r.reason, /130美元/);
  // guidance 文案用美元
  const g = strategyGuidance(freshState(), now, 49900, 50000, cfg);
  assert.match(g.detail, /美元/);
  assert.ok(!g.detail.includes('點'), 'BTC guidance 不可出現點');
});

test('v84 BTC 時間劇本：台灣時間亞盤框/KillZone/EMA 都算得出（日開盤=台灣00:00）', () => {
  const end = new Date('2026-12-26T06:00:00Z'); // 台灣 14:00，亞盤框已結束
  const closes = [], times = [], highs = [], lows = [], opens = [];
  for (let i = 599; i >= 0; i--) {
    const t = new Date(end.getTime() - i * 300000);
    const c = 50000 + (i % 24) * 10 - 100;
    closes.push(c); times.push(t.toISOString());
    highs.push(c + 5); lows.push(c - 5); opens.push(c - 2);
  }
  const ts = timeScript(closes, times, { price: closes.at(-1), now: end,
    highs, lows, opens, offsetHours: 8, sessionOpenMins: 0, dayStartHour: 0 });
  assert.ok(ts.asiaBox, '亞盤框（台灣 08:00–12:00）要有');
  assert.ok(ts.asiaBox.high > ts.asiaBox.low);
  assert.ok(ts.dayOpen, '日開盤（台灣 00:00）要有');
  assert.ok(ts.ema, 'EMA20/60 要算得出');
  assert.ok(ts.killZone && ts.po3, 'KillZone/PO3 要有');
  assert.ok(Array.isArray(ts.fvgZones), 'FVG 區帶陣列要有（可為空）');
});

function btcRecord(over = {}) {
  return {
    subscription: { endpoint: 'https://push.example/btc', keys: { p256dh: 'x', auth: 'y' } },
    configs: { TXF: structuredClone(DEFAULT_CONFIG), NQ: structuredClone(DEFAULT_CONFIG), BTC: structuredClone(DEFAULT_CONFIG) },
    warns: { TXF: null, NQ: null, BTC: null },
    states: { TXF: freshState(), NQ: freshState(), BTC: freshState() },
    warnStates: { TXF: { armed: true, acked: false, lastNotify: null }, NQ: { armed: true, acked: false, lastNotify: null }, BTC: { armed: true, acked: false, lastNotify: null } },
    ...over,
  };
}
const btcNow = new Date('2026-12-26T12:00:00Z');
const btcData = (price, sma = 50000) => ({
  price, quoteTime: btcNow.toISOString(), sma, completedDiffs: [0, 0], filledCount: 0,
  contract: 'BTCUSDT 永續',
});

test('v84 推播：BTC 碰線→做空訊號，標題辨識比特幣、內文用美元、無延遲註記', () => {
  const r = btcRecord();
  let notes = evaluateRecord(r, { TXF: null, NQ: null, BTC: btcData(49970) }, btcNow);
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /比特幣接近均線・準備/);
  notes = evaluateRecord(r, { TXF: null, NQ: null, BTC: btcData(49930) }, new Date(btcNow.getTime() + 60000));
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /比特幣做空訊號/);
  assert.match(notes[0].body, /美元/);
  assert.ok(!notes[0].body.includes('延遲約10分鐘'), 'BTC 即時行情不加那指延遲註記');
  assert.equal(notes.events?.[0]?.symbol ?? 'BTC', 'BTC');
});

test('v84 推播：BTC 時間劇本模式不混 MA 碰線訊號、且不崩潰', () => {
  const r = btcRecord();
  r.configs.BTC = { ...structuredClone(DEFAULT_CONFIG), type: 'time_script' };
  const end = new Date('2026-12-26T06:00:00Z');
  const closes = [], times = [], highs = [], lows = [], opens = [];
  for (let i = 599; i >= 0; i--) {
    const t = new Date(end.getTime() - i * 300000);
    const c = 50000 + (i % 24) * 10 - 100;
    closes.push(c); times.push(t.toISOString());
    highs.push(c + 5); lows.push(c - 5); opens.push(c - 2);
  }
  const d = { price: closes.at(-1), quoteTime: end.toISOString(), sma: 50000,
    completedDiffs: [0, 0], filledCount: 0, contract: 'BTCUSDT 永續',
    closes, barTimes: times, barHighs: highs, barLows: lows, barOpens: opens };
  const notes = evaluateRecord(r, { TXF: null, NQ: null, BTC: d }, end);
  assert.ok(Array.isArray(notes), '時間劇本判斷要回陣列');
  for (const n of notes) assert.ok(!/接近均線・準備|做空訊號|做多訊號/.test(n.title),
    '時間劇本模式不可混 MA 碰線推播');
});

test('v84 紀錄：BTC 勝負門檻改 0.5%（訊號價 50,000 → 走 250 美元為勝）', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  const e = makeEntry('BTC', 'short_signal',
    { contract: 'BTCUSDT 永續', price: 50000, sma: 50100 }, { stopRef: 50100 }, now);
  assert.equal(e.outcome, 'pending');
  const changed = updateOpenSignals([e],
    { BTC: { price: 49740, quoteTime: new Date(now.getTime() + 3600000).toISOString(), contract: 'BTCUSDT 永續' } },
    new Date(now.getTime() + 3600000));
  assert.equal(changed.length, 1);
  assert.equal(e.outcome, 'win', '有利 260 美元 ≥ 250（0.5%）應判勝');
  assert.equal(e.mfe, 260);
  // 對照 TXF：有利 99 點未達 100 仍追蹤中
  const e2 = makeEntry('TXF', 'short_signal',
    { contract: '202701', price: 39000, sma: 39100 }, { stopRef: 39100 }, now);
  updateOpenSignals([e2],
    { TXF: { price: 38901, quoteTime: new Date(now.getTime() + 3600000).toISOString(), contract: '202701' } },
    new Date(now.getTime() + 3600000));
  assert.equal(e2.outcome, 'pending');
});

test('v84 推播紀錄分類認 BTC', () => {
  const entries = makePushEntries([{ title: '⚠ 比特幣做空訊號 49,930', body: 'x', tag: 'sma266-BTC' }]);
  assert.equal(entries[0].symbol, 'BTC');
  const note = buildNotification('BTC',
    { event: 'short_signal', signalType: '碰線不過、反彈受阻', stopRef: 49970 },
    { price: 49930, sma: 50000, contract: 'BTCUSDT 永續', quoteTime: btcNow.toISOString() });
  assert.match(note.title, /比特幣做空訊號/);
  assert.match(note.body, /-70 美元/);
});

test('v84 前端靜態：BTC 卡片/時間劇本/紀錄分類/百分比串接齊全', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.ok(index.includes('id="card-BTC"'), 'BTC 卡片');
  assert.ok(!index.includes('id="timeScript-BTC"'), '公開版無時間劇本面板');
  assert.ok(index.includes('data-log-filter="BTC"'), '紀錄分類加 BTC');
  assert.equal((index.match(/id="(price|sma|chart|autoLevels)-BTC"/g) || []).length, 4, 'BTC 主要顯示元素齊全');
  assert.ok(app.includes("symbols=['TXF','NQ','BTC']"), 'app symbols 加 BTC');
  assert.ok(app.includes('btcStrategyParams'), '前端用百分比參數');
  assert.ok(app.includes("sym==='BTC'?0:1020") || app.includes("s==='BTC'?0:17"), 'BTC 時間劇本台灣時間參數');
  assert.ok(sw.includes('os-shell-v1'), 'SW 升 v88');
  for (const id of ['warnPrice-BTC', 'saveWarn-BTC', 'entered-BTC', 'notEntered-BTC', 'type-BTC', 'dir-BTC', 'enabled-BTC'])
    assert.ok(index.includes(`id="${id}"`), `BTC 元素 ${id} 不可缺（app.js 會直接取用）`);
});
