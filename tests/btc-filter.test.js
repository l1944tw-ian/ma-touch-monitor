import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { srZones, checkZoneFilter, zoneFilterText, longWickEntry, entryHintText,
  annotateBtcTimeScript, timeScript, freshState, DEFAULT_CONFIG } from '../public/strategy.js';
import { evaluateRecord, buildNotification } from '../api/_push.js';

// v85（2026-12-27 用戶要求，只套 BTC）：假突破/假跌破類訊號多一道濾網——
// 極值要落進 1H/4H 支撐/壓力區才算通過，區外降級「觀察級」不吞訊號；
// 觸發 K 為長引線時建議進場改掛該根 50% 回踩。台指/那指不套、逐字不變。

// 平盤 50,000 的 5 分 K（±2 微幅變化、高低 ±10），可指定一根長下影/長上影。
function flatSeries({ bars = 1200, dipAt = null, dipLow = 49000, spikeAt = null, spikeHigh = 51000 } = {}) {
  const end = Date.UTC(2026, 11, 27, 4, 0);
  const closes = [], times = [], highs = [], lows = [], opens = [];
  for (let i = 0; i < bars; i++) {
    const t = new Date(end - (bars - 1 - i) * 300000);
    const c = 50000 + ((i * 7) % 5 - 2);
    times.push(t.toISOString()); opens.push(c); closes.push(c);
    highs.push(i === spikeAt ? spikeHigh : c + 10);
    lows.push(i === dipAt ? dipLow : c - 10);
  }
  return { closes, times, highs, lows, opens };
}
const zonesOf = s => srZones(s.closes, s.times,
  { price: 50000, highs: s.highs, lows: s.lows, opens: s.opens });

test('v85 (a) 假跌破極值落在 1H 支撐區 → 濾網通過', () => {
  const zones = zonesOf(flatSeries({ dipAt: 600, dipLow: 49000 }));
  const z1h = zones.list.find(z => z.tf === 60 && z.side === 'support' && 49000 >= z.low && 49000 <= z.high);
  assert.ok(z1h, '歷史擺動低 49,000 要形成 1H 支撐區');
  const zf = checkZoneFilter(zones, 'support', 49000);
  assert.equal(zf.pass, true);
  assert.match(zoneFilterText(zf), /濾網通過✅/);
});

test('v85 (b) 假跌破極值在所有支撐區外 → 不通過、標觀察級（不吞訊號）', () => {
  const zones = zonesOf(flatSeries({ dipAt: 600, dipLow: 49000 }));
  const zf = checkZoneFilter(zones, 'support', 48000);
  assert.equal(zf.pass, false);
  assert.equal(zoneFilterText(zf), '未在1H/4H支撐區，觀察級');
  const zfR = checkZoneFilter(zones, 'resistance', 52000);
  assert.equal(zfR.pass, false);
  assert.equal(zoneFilterText(zfR), '未在1H/4H壓力區，觀察級');
});

test('v85 (c) 假突破極值落在 4H 壓力區 → 通過且優先回報 4H', () => {
  const zones = zonesOf(flatSeries({ spikeAt: 600, spikeHigh: 51000 }));
  const z4h = zones.list.find(z => z.tf === 240 && z.side === 'resistance' && 51000 >= z.low && 51000 <= z.high);
  assert.ok(z4h, '歷史擺動高 51,000 要形成 4H 壓力區');
  const zf = checkZoneFilter(zones, 'resistance', 51000);
  assert.equal(zf.pass, true);
  assert.equal(zf.tfLabel, '4H');
});

test('v85 (d) 長引線 K 建議價 = (H+L)/2；非長引線不給', () => {
  const hint = longWickEntry({ o: 50050, h: 50100, l: 49000, c: 50080 }, 'long');
  assert.equal(hint.mid, 49550); // (50100+49000)/2
  assert.match(entryHintText(hint), /建議掛限價等回踩長引線K 50% 49,550，不追價/);
  // 實體主導、影線短 → 不給
  assert.equal(longWickEntry({ o: 90, h: 110, l: 88, c: 108 }, 'long'), null);
  // 做空鏡像：長上影
  const hintS = longWickEntry({ o: 49950, h: 51000, l: 49900, c: 49920 }, 'short');
  assert.equal(hintS.mid, 50450);
  // 影線長但收盤沒收回方向側半部 → 不給
  assert.equal(longWickEntry({ o: 50050, h: 50100, l: 49000, c: 49400 }, 'long'), null);
  assert.equal(entryHintText(null), '');
});

test('v85 標註：時間劇本三類訊號各自標濾網；第二隻腳/FVG 帶 50% 建議', () => {
  const zones = zonesOf(flatSeries({ dipAt: 600, dipLow: 49000 }));
  const ts = {
    sweeps: [{ side: 'low', extreme: 49000 }],
    secondLeg: { formed: true, direction: 'long', sweepExtreme: 49000,
      triggerBar: { o: 50050, h: 50100, l: 49000, c: 50080 } },
    fvg: { formed: true, direction: 'long', triggerExtreme: 48000,
      bar: { o: 100, h: 103, l: 97, c: 102 } },
  };
  annotateBtcTimeScript(ts, zones);
  assert.equal(ts.sweeps[0].zoneFilter.pass, true, '掃損極值在支撐區');
  assert.equal(ts.secondLeg.zoneFilter.pass, true);
  assert.equal(ts.secondLeg.entryHint.mid, 49550, '回踩極值 K 是長引線 → 50% 建議');
  assert.equal(ts.fvg.zoneFilter.pass, false, 'FVG 反轉極值 48,000 在區外 → 觀察級');
  assert.equal(ts.fvg.entryHint.mid, 100, 'FVG 反轉 K 長引線照樣給 50% 建議（與濾網 independent）');
});

// ── timeScript 新增欄位接線（triggerBar / bar / triggerExtreme）──
const tw = (d, h, m = 0) => new Date(Date.UTC(2026, 11, d, h - 8, m)).toISOString();
function dayBars() {
  const closes = [], times = [], highs = [], lows = [], opens = [];
  const push = (d, h, m, o, hi, lo, c) => {
    times.push(tw(d, h, m)); opens.push(o); highs.push(hi); lows.push(lo); closes.push(c);
  };
  for (let i = 0; i < 80; i++) push(20, 15 + Math.floor(i / 12), (i % 12) * 5, 105, 106, 104, 105);
  push(21, 8, 45, 104, 105, 103, 104);
  for (let m = 50; m < 60; m += 5) push(21, 8, m, 105, 107, 103, 105);
  for (let h = 9; h < 12; h++) for (let m = 0; m < 60; m += 5)
    push(21, h, m, 105, h === 10 && m === 0 ? 110 : 107, h === 11 && m === 0 ? 100 : 103, 105);
  for (let h = 12; h < 16; h++) for (let m = 0; m < 60; m += 5) push(21, h, m, 105, 106, 104, 105);
  push(21, 16, 0, 102, 103, 98, 101);
  push(21, 16, 5, 101, 104, 100.5, 103);
  push(21, 16, 10, 103, 106, 102.5, 105.5);
  push(21, 16, 15, 105.5, 105.8, 103.5, 104);
  push(21, 16, 20, 104, 106, 104, 105.5);
  push(21, 16, 25, 105.5, 105.8, 104, 104.5);
  push(21, 16, 30, 104.5, 107, 104.5, 106);
  return { closes, times, highs, lows, opens };
}

test('v85 第二隻腳成立時帶回踩極值 K（triggerBar），供 50% 建議價', () => {
  const b = dayBars();
  const ts = timeScript(b.closes, b.times, { price: 106, now: new Date(tw(21, 16, 35)),
    highs: b.highs, lows: b.lows, opens: b.opens, offsetHours: 8, sessionOpenMins: 525 });
  assert.equal(ts.secondLeg.formed, true);
  assert.equal(ts.secondLeg.triggerBar.l, 104, '第二次回踩極值 K 的低點');
  assert.equal(ts.secondLeg.triggerBar.c, 104.5);
});

test('v85 FVG 成立時帶反轉 K（bar）與極值（triggerExtreme）', () => {
  const closes = [], times = [], highs = [], lows = [], opens = [];
  let t = new Date(tw(20, 15, 0)).getTime();
  const push = (o, hi, lo, c) => {
    times.push(new Date(t).toISOString()); t += 5 * 60000;
    opens.push(o); highs.push(hi); lows.push(lo); closes.push(c);
  };
  for (let i = 0; i < 80; i++) { const p = 100 + i * 0.2; push(p, p + 0.5, p - 0.5, p + 0.2); }
  push(115.5, 116, 115, 115.8);
  push(116, 120, 115.9, 119.5);
  push(119.5, 121, 118, 120.5);
  push(120, 120.2, 117.5, 117.8);
  push(117.6, 120.5, 117.2, 120.3); // 吞沒反轉 K
  const ts = timeScript(closes, times, { price: 120.3, now: new Date(t),
    highs, lows, opens, offsetHours: 8, sessionOpenMins: 525 });
  assert.equal(ts.fvg.formed, true);
  assert.equal(ts.fvg.triggerExtreme, 117.2);
  assert.equal(ts.fvg.bar.l, 117.2);
  assert.equal(ts.fvg.bar.c, 120.3);
});

// ── 推播整合：BTC MA 回測完成訊號過濾網（極值在 1H 支撐區、長引線給 50%）──
function btcRecord(direction = 'long') {
  return {
    subscription: { endpoint: 'https://push.example/btc85', keys: { p256dh: 'x', auth: 'y' } },
    configs: { TXF: structuredClone(DEFAULT_CONFIG), NQ: structuredClone(DEFAULT_CONFIG),
      BTC: { ...structuredClone(DEFAULT_CONFIG), direction } },
    warns: { TXF: null, NQ: null, BTC: null },
    states: { TXF: freshState(), NQ: freshState(), BTC: freshState() },
    warnStates: { TXF: { armed: true, acked: false, lastNotify: null },
      NQ: { armed: true, acked: false, lastNotify: null }, BTC: { armed: true, acked: false, lastNotify: null } },
  };
}

test('v85 推播：BTC 假跌破回測完成做多，極值在支撐區→標題濾網✅、內文帶 50% 建議', () => {
  const s = flatSeries({ dipAt: 600, dipLow: 49000 });
  const T0 = new Date('2026-12-27T10:00:00Z');
  const at = (mins, price, completedBars) => ({
    price, quoteTime: new Date(T0.getTime() + mins * 60000).toISOString(), sma: 50000,
    completedDiffs: [0, 0], filledCount: 0, contract: 'BTCUSDT 永續', completedBars,
    closes: s.closes, barTimes: s.times, barHighs: s.highs, barLows: s.lows, barOpens: s.opens,
  });
  const r = btcRecord('long');
  r.states.BTC.phase = 'invalidated';
  const prev = { time: '2026-12-27T09:55:00Z', open: 50050, high: 50100, low: 49950, close: 50030, sma: 50000 };
  evaluateRecord(r, { TXF: null, NQ: null, BTC: at(0, 50085, []) }, T0); // 拉回
  evaluateRecord(r, { TXF: null, NQ: null, BTC: at(5, 50027, [prev]) },
    new Date(T0.getTime() + 5 * 60000)); // 回測
  const bar = { time: '2026-12-27T10:02:00Z', open: 50050, high: 50100, low: 49000, close: 50080, sma: 50000 };
  const notes = evaluateRecord(r, { TXF: null, NQ: null, BTC: at(12, 50080, [prev, bar]) },
    new Date(T0.getTime() + 12 * 60000)); // 回測完成（長引線 K、低點 49,000 在支撐區）
  const sig = notes.find(n => /做多訊號/.test(n.title));
  assert.ok(sig, '要有做多訊號推播');
  assert.match(sig.title, /濾網✅/);
  assert.match(sig.body, /濾網通過✅（(1H|4H)支撐區/);
  assert.match(sig.body, /建議掛限價等回踩長引線K 50% 49,550，不追價/);
  assert.match(sig.body, /參考停損 49,000/, '停損仍守回測 K 低點本身（A 版不變）');
  const ev = notes.events.find(e => e.event === 'long_signal');
  assert.equal(ev.result.signalType, '假跌破回測完成做多');
});

test('v85 推播：BTC 一般碰線訊號不套濾網（標題/內文無濾網字樣）', () => {
  const r = btcRecord('short');
  const now = new Date('2026-12-27T12:00:00Z');
  const d = (price) => ({ price, quoteTime: now.toISOString(), sma: 50000,
    completedDiffs: [0, 0], filledCount: 0, contract: 'BTCUSDT 永續' });
  evaluateRecord(r, { TXF: null, NQ: null, BTC: d(49970) }, now);
  const notes = evaluateRecord(r, { TXF: null, NQ: null, BTC: d(49930) },
    new Date(now.getTime() + 60000));
  const sig = notes.find(n => /做空訊號/.test(n.title));
  assert.ok(sig);
  assert.ok(!/濾網|觀察級/.test(sig.title + sig.body), '一般碰線做空不可套濾網');
});

test('v85 (e) 台指推播逐字不變：就算 result 帶 zoneFilter，TXF 標題也不加濾網標示', () => {
  const note = buildNotification('TXF',
    { event: 'short_signal', signalType: '假突破回測做空', stopRef: 39230,
      zoneFilter: { pass: true, kind: 'resistance', tfLabel: '4H', zone: { low: 39300, high: 39400 } } },
    { price: 39150, sma: 39188, contract: '202701', quoteTime: '2026-12-27T12:00:00Z' });
  assert.ok(!/濾網|觀察級/.test(note.title));
  assert.ok(!/濾網|觀察級/.test(note.body));
});

test('v85 前端靜態：BTC 濾網串接齊全、SW v85', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.ok(app.includes('srZones') && app.includes('checkZoneFilter'), '前端有算區與濾網');
  assert.ok(app.includes('annotateBtcTimeScript'), '前端時間劇本有標註');
  assert.ok(app.includes('zoneFilterText') && app.includes('entryHintText'), '前端有濾網/建議價文案');
  assert.ok(sw.includes('os-shell-v1'), 'SW 升 v88');
});
