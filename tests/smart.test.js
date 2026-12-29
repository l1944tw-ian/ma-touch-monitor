import test from 'node:test';
import assert from 'node:assert/strict';
import { freshState, evaluate, strategyGuidance } from '../public/strategy.js';
import { evaluateRecord, buildNotification } from '../api/_push.js';
import { findBarGap, aggregate1mTo5m } from '../api/nq.js';
import { DEFAULT_CONFIG } from '../public/strategy.js';

const now = new Date('2026-12-18T02:00:00Z');
const long = (st, mins, diff, price = 20000) =>
  evaluate(st, new Date(now.getTime() + mins * 60000), price, price - diff, [], { direction: 'long' });

test('聰明版：80點提早留意已移除，只剩30點碰線準備', () => {
  const s = freshState();
  assert.equal(long(s, 0, 100).event, 'none');
  assert.equal(long(s, 1, 70).event, 'none');
  assert.equal(long(s, 2, 31).event, 'none');
  assert.equal(long(s, 3, 30).event, 'touch_warning');
});

test('聰明版：碰線提示同時給訊號價、失效價與預估停損', () => {
  const s = freshState();
  long(s, 0, 20, 20000);
  s.touchLow = 19980;
  const g = strategyGuidance(s, now, 19990, 19970, { direction: 'long' });
  assert.equal(g.signalTarget, 20020);
  assert.equal(g.invalidateTarget, 19870);
  assert.equal(g.stopRef, 19980); // A版守低點本身
  assert.match(g.detail, /訊號價/);
  assert.match(g.detail, /失效價/);
});

test('聰明版：訊號跑遠只提醒一次，未進場不要追', () => {
  const s = freshState();
  long(s, 0, 20, 20000);
  assert.equal(long(s, 1, 55, 20035).event, 'long_signal');
  assert.equal(s.signalPrice, 20035);
  assert.equal(long(s, 2, 160, 20140).event, 'signal_runaway');
  assert.equal(long(s, 3, 170, 20150).event, 'none');
});

test('聰明版：已進場不提醒跑遠，接近與到達停損各一次', () => {
  const s = freshState();
  long(s, 0, 20, 20000);
  long(s, 1, 55, 20035);
  s.entered = true;
  assert.equal(long(s, 2, 220, 20200).event, 'none');
  assert.equal(s.phase, 'signal');
  // A版 stopRef = touchLow 20000 本身
  assert.equal(long(s, 3, 10, 20020).event, 'stop_near');
  assert.equal(long(s, 4, 0, 20010).event, 'none');
  assert.equal(long(s, 5, -10, 19990).event, 'stop_broken');
  assert.equal(long(s, 6, -20, 19980).event, 'none');
});

test('聰明版：提早留意推播講清還不是進場訊號', () => {
  const note = buildNotification('TXF',
    { event: 'near_warning', reason: '價格回落接近 MA，先準備等碰線' },
    { price: 38900, sma: 38830, quoteTime: now.toISOString(), contract: '202701' });
  assert.match(note.title, /提早留意/);
  assert.match(note.body, /不是進場訊號/);
});

test('聰明版：伺服器判斷80點內不推播', () => {
  const r = {
    configs: { TXF: { ...structuredClone(DEFAULT_CONFIG), direction: 'long' }, NQ: structuredClone(DEFAULT_CONFIG) },
    states: { TXF: freshState(), NQ: freshState() },
    warns: { TXF: null, NQ: null },
    warnStates: { TXF: { armed: true }, NQ: { armed: true } },
  };
  const data = price => ({ TXF: { price, quoteTime: now.toISOString(), sma: 38830, completedDiffs: [], filledCount: 0, contract: '202701' }, NQ: null });
  assert.equal(evaluateRecord(r, data(38900), now).length, 0);
  assert.equal(evaluateRecord(r, data(38895), now).length, 0);
});

test('聰明版：那指異常缺段可偵測，正常休市缺口不誤判', () => {
  const base = Date.UTC(2026, 11, 17, 12, 0) / 1000; // 芝加哥清晨
  const rows = Array.from({ length: 270 }, (_, i) => ({ t: base + i * 300, v: 26000 + i }));
  assert.equal(findBarGap(rows), null);
  const gapped = rows.filter((_, i) => i < 260 || i > 265);
  assert.ok(findBarGap(gapped));
  // 缺口結束在芝加哥 17:00 是正常重開（Globex，18:00 是美東）
  const reopen = Date.UTC(2026, 11, 17, 23, 0) / 1000; // 17:00 CST
  const sessionRows = Array.from({ length: 270 }, (_, i) => ({
    t: i < 260 ? reopen - (270 - i) * 300 : reopen + (i - 260) * 300,
    v: 26000,
  }));
  assert.equal(findBarGap(sessionRows), null);
  // 週末缺口實例（2026-12-18 週五 15:55 CT 最後一根 → 週日 17:10 CT 重開首根，
  // Yahoo 重開首根標 17:10 不是 17:00）：排定休市，不可誤判資料缺段
  const friClose = Date.UTC(2026, 11, 18, 21, 55) / 1000; // 15:55 CST
  const sunReopen = Date.UTC(2026, 11, 20, 23, 10) / 1000; // 17:10 CST
  const weekendRows = Array.from({ length: 270 }, (_, i) => ({
    t: i < 260 ? friClose - (259 - i) * 300 : sunReopen + (i - 260) * 300,
    v: 26000,
  }));
  assert.equal(findBarGap(weekendRows), null);
  // 同樣結束在 17:10、但缺口起點在當日盤中 13:55（14:00–16:00 應有 K 棒）仍是異常缺段
  const wedLast = Date.UTC(2026, 11, 16, 19, 55) / 1000; // 週三 13:55 CST
  const wedReopen = Date.UTC(2026, 11, 16, 23, 10) / 1000; // 同日 17:10 CST
  const intradayRows = Array.from({ length: 270 }, (_, i) => ({
    t: i < 260 ? wedLast - (259 - i) * 300 : wedReopen + (i - 260) * 300,
    v: 26000,
  }));
  assert.ok(findBarGap(intradayRows));
});

test('聰明版：1 分 K 合成 5 分 K 取每桶最後收盤', () => {
  const rows = [
    { t: 0, v: 1 }, { t: 60, v: 2 }, { t: 240, v: 5 },
    { t: 300, v: 6 }, { t: 540, v: 10 },
  ];
  assert.deepEqual(aggregate1mTo5m(rows), [
    { t: 0, v: 5, o: 1, h: 5, l: 1 }, { t: 300, v: 10, o: 6, h: 10, l: 6 }]);
});

test('失效後假跌破回測：拉回、回測不破、反彈50發做多訊號（2026-12-18 23:40 型態）', () => {
  const s = freshState();
  const sma = 39185;
  const at = (mins, diff) => evaluate(s, new Date(now.getTime() + mins * 60000),
    sma + diff, sma, [], { direction: 'long' });
  s.phase = 'invalidated';
  assert.equal(at(0, -195).event, 'none');
  assert.equal(at(1, 85).event, 'none');
  assert.equal(s.reclaimStage, 'reclaimed');
  const warn = at(2, 27);
  assert.equal(warn.event, 'touch_warning');
  assert.match(warn.reason, /假跌破回測/);
  assert.equal(at(3, 49).event, 'none');
  const sig = at(4, 56);
  assert.equal(sig.event, 'long_signal');
  assert.equal(sig.signalType, '假跌破回測做多');
  assert.equal(sig.stopRef, sma + 27); // A版
  assert.equal(s.phase, 'signal');
});

test('失效後假突破回測做空鏡像；回測穿越20點取消型態', () => {
  const s = freshState(); s.phase = 'invalidated';
  const sma = 20000;
  const at = (mins, diff) => evaluate(s, new Date(now.getTime() + mins * 60000),
    sma + diff, sma, [], { direction: 'short' });
  at(0, 195); at(1, -85);
  assert.equal(at(2, -27).event, 'touch_warning');
  const sig = at(3, -56);
  assert.equal(sig.event, 'short_signal');
  assert.equal(sig.signalType, '假突破回測做空');
  assert.equal(sig.stopRef, sma - 27); // A版

  const s2 = freshState(); s2.phase = 'invalidated';
  const at2 = (mins, diff) => evaluate(s2, new Date(now.getTime() + mins * 60000),
    sma + diff, sma, [], { direction: 'long' });
  at2(0, -195); at2(1, 85);
  assert.equal(at2(2, 27).event, 'touch_warning');
  assert.equal(at2(3, -30).event, 'none');
  assert.equal(s2.reclaimStage, null);
  assert.equal(at2(4, 56).event, 'none'); // 型態已取消，單靠反彈不發訊號
});

test('失效後回測畫面提示給訊號價、取消價與預估停損', () => {
  const s = freshState();
  Object.assign(s, { phase: 'invalidated', reclaimStage: 'retest', touchLow: 39212, touchHigh: 39245 });
  const g = strategyGuidance(s, now, 39230, 39185, { direction: 'long' });
  assert.match(g.headline, /假跌破回測/);
  assert.equal(g.signalTarget, 39185 + 50);
  assert.equal(g.invalidateTarget, 39185 - 20);
  assert.equal(g.stopRef, 39212); // 回測完成停損守極值本身
});

test('回測完成進場：回測K曾跌破均線、收盤站回均線上，下一根開盤進場停損守低點', () => {
  const sma = 39188, t0 = new Date('2026-12-18T15:25:00Z'); // 台北 23:25
  const prev = { time: '2026-12-18T15:30:00Z', open: 39230, high: 39271, low: 39195, close: 39213, sma };
  const bar = { time: '2026-12-18T15:35:00Z', open: 39200, high: 39245, low: 39150, close: 39237, sma };
  const s = freshState(); s.phase = 'invalidated';
  const at = (mins, price, bars) => evaluate(s, new Date(t0.getTime() + mins * 60000),
    price, sma, [], { direction: 'long' }, bars);
  assert.equal(at(0, 39273, [prev]).event, 'none'); // 拉回 +85
  assert.equal(at(4, 39215, [prev]).event, 'touch_warning'); // 回測 +27
  assert.equal(at(8, 39158, [prev]).event, 'none'); // 深跌 -30，等收盤不取消
  const r = at(16, 39240, [prev, bar]);
  assert.equal(r.event, 'long_signal');
  assert.equal(r.signalType, '假跌破回測完成做多');
  assert.equal(r.stopRef, 39150);
  assert.equal(r.riskPts, 90);
});

test('回測完成進場做空鏡像：曾突破均線、收盤跌回均線下，停損守高點', () => {
  const sma = 39188, t0 = new Date('2026-12-18T15:25:00Z');
  const bar = { time: '2026-12-18T15:35:00Z', open: 39180, high: 39230, low: 39140, close: 39150, sma };
  const s = freshState(); s.phase = 'invalidated';
  const at = (mins, price, bars) => evaluate(s, new Date(t0.getTime() + mins * 60000),
    price, sma, [], { direction: 'short' }, bars);
  at(0, sma - 85, []); assert.equal(at(4, sma - 27, []).event, 'touch_warning');
  const r = at(16, 39145, [bar]);
  assert.equal(r.event, 'short_signal');
  assert.equal(r.signalType, '假突破回測完成做空');
  assert.equal(r.stopRef, 39230);
});

test('回測K收盤站錯邊：型態取消，之後反彈不發訊號', () => {
  const sma = 39188, t0 = new Date('2026-12-18T15:25:00Z');
  const bar = { time: '2026-12-18T15:35:00Z', open: 39200, high: 39245, low: 39150, close: 39170, sma };
  const s = freshState(); s.phase = 'invalidated';
  const at = (mins, price, bars) => evaluate(s, new Date(t0.getTime() + mins * 60000),
    price, sma, [], { direction: 'long' }, bars);
  at(0, 39273, []); at(4, 39215, []);
  assert.equal(at(16, 39170, [bar]).event, 'none');
  assert.equal(s.reclaimStage, null);
});
