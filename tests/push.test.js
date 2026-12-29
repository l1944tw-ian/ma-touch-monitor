import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRecord, buildNotification, subscriptionId } from '../api/_push.js';
import { freshState, DEFAULT_CONFIG } from '../public/strategy.js';

function record(over = {}) {
  return {
    subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'x', auth: 'y' } },
    configs: { TXF: structuredClone(DEFAULT_CONFIG), NQ: structuredClone(DEFAULT_CONFIG) },
    warn: { price: 37500, dir: 'above' },
    states: { TXF: freshState(), NQ: freshState() },
    warnState: { armed: true, acked: false, lastNotify: null },
    ...over,
  };
}
const now = new Date('2026-12-16T02:00:00Z');
const txf = (price, sma = 36000) => ({
  price, quoteTime: now.toISOString(), sma, completedDiffs: [-100, -100], filledCount: 0,
});

test('subscriptionId 穩定且不洩漏 endpoint', () => {
  const id = subscriptionId('https://push.example/secret-endpoint');
  assert.equal(id.length, 24);
  assert.ok(!id.includes('secret'));
  assert.equal(id, subscriptionId('https://push.example/secret-endpoint'));
});

test('接近均線・準備產生推播，遠離均線不推', () => {
  const r = record();
  assert.equal(evaluateRecord(r, { TXF: txf(35000), NQ: null }, now).length, 0);
  const notes = evaluateRecord(r, { TXF: txf(35980), NQ: null }, now);
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /接近均線・準備/);
  assert.match(notes[0].body, /還不是進場訊號/);
  assert.equal(r.states.TXF.phase, 'touch');
});

test('碰線不過發做空訊號推播，含停損參考', () => {
  const r = record();
  evaluateRecord(r, { TXF: txf(35990), NQ: null }, now);
  const notes = evaluateRecord(r, { TXF: txf(35940), NQ: null }, new Date(now.getTime() + 60000));
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /做空訊號/);
  assert.match(notes[0].body, /碰線不過/);
  assert.match(notes[0].body, /參考停損 35,990/);
});

test('預警價位提醒已關閉，舊設定殘留不觸發（2026-12-20）', () => {
  const r = record();
  const d = { ...txf(37600, 37650), filledCount: 100 };
  assert.equal(evaluateRecord(r, { TXF: d, NQ: null }, now).length, 0);
});

test('預警價到價不推播（已關閉）', () => {
  const r = record();
  assert.equal(evaluateRecord(r, { TXF: txf(37600, 38000), NQ: null }, now).length, 0);
});

test('提醒關閉的商品不推播', () => {
  const r = record();
  r.configs.TXF.enabled = false;
  r.warn = null;
  assert.equal(evaluateRecord(r, { TXF: txf(35990), NQ: null }, now).length, 0);
});

test('NQ 推播標明延遲', () => {
  const note = buildNotification('NQ',
    { event: 'short_signal', signalType: '碰線不過、反彈受阻', stopRef: 26163 },
    { price: 26077.5, sma: 26131.2 });
  assert.match(note.body, /延遲約10分鐘/);
  assert.match(note.body, /不會自動下單/);
});

test('過舊報價不推播', () => {
  const r = record();
  const old = { ...txf(35990), quoteTime: new Date(now.getTime() - 60 * 60000).toISOString() };
  assert.equal(evaluateRecord(r, { TXF: old, NQ: null }, now).length, 0);
});

test('那指預警價也不推播（已關閉）', () => {
  const r = record({ warns: { TXF: null, NQ: { price: 26000, dir: 'below' } }, warnStates: { TXF: { armed: true, acked: false, lastNotify: null }, NQ: { armed: true, acked: false, lastNotify: null } } });
  r.configs.TXF.enabled = false; r.configs.NQ.enabled = false;
  const nq = { price: 25990, quoteTime: now.toISOString(), sma: 26100, completedDiffs: [], filledCount: 0 };
  assert.equal(evaluateRecord(r, { TXF: null, NQ: nq }, now).length, 0);
});

test('舊訂閱預警設定保留但不觸發', () => {
  const r = record();
  assert.equal(evaluateRecord(r, { TXF: txf(37600, 38000), NQ: null }, now).length, 0);
  assert.deepEqual(r.warns.TXF, { price: 37500, dir: 'above' });
});

test('那指換月重置策略狀態並清除舊合約預警價', async () => {
  const { nqContract } = await import('../api/nq.js');
  // NQZ6 2026-12-18 結算：到期合約結算日芝加哥 08:30 停止交易（實測），
  // 08:30 前仍盯 12 月，之後自動切 NQH7。
  assert.equal(nqContract(new Date('2026-12-18T14:00:00Z')).code, 'NQZ6'); // 芝加哥 08:00
  assert.equal(nqContract(new Date('2026-12-18T14:30:00Z')).code, 'NQH7'); // 芝加哥 08:30
  assert.equal(nqContract(new Date('2026-12-18T20:00:00Z')).code, 'NQH7');
  assert.equal(nqContract(new Date('2026-12-18T23:30:00Z')).code, 'NQH7');
  assert.equal(nqContract(new Date('2026-12-18T23:30:00Z')).yahoo, 'NQH27.CME');
  assert.equal(nqContract(new Date('2027-03-19T22:30:00Z')).code, 'NQM7');
  const r = record({
    warns: { TXF: null, NQ: { price: 26000, dir: 'below' } },
    warnStates: {
      TXF: { armed: true, acked: false, lastNotify: null },
      NQ: { armed: true, acked: false, lastNotify: null },
    },
    contracts: { NQ: 'NQZ6' },
  });
  r.states.NQ.phase = 'touch';
  const nq = { price: 25800, quoteTime: now.toISOString(), sma: 26300, completedDiffs: [], filledCount: 0, contract: 'NQH7' };
  const notes = evaluateRecord(r, { TXF: null, NQ: nq }, now);
  assert.equal(r.contracts.NQ, 'NQH7');
  assert.equal(r.states.NQ.phase, 'waiting');
  assert.equal(r.warns.NQ, null);
  assert.equal(notes.length, 0);
});

test('舊到價提醒策略自動切回MA碰線且不推播（2026-12-20移除）', () => {
  const r = record();
  r.configs.TXF = { ...structuredClone(DEFAULT_CONFIG), type: 'price_alert', target: 37500, when: 'above' };
  r.configs.NQ = { ...structuredClone(DEFAULT_CONFIG), type: 'price_alert', target: 26000, when: 'below' };
  // 價格已越過舊目標價，但 MA 補值過多不判斷；不可再發到價推播。
  const d = { ...txf(37600, 38000), filledCount: 100 };
  assert.equal(evaluateRecord(r, { TXF: d, NQ: null }, now).length, 0);
  assert.equal(r.configs.TXF.type, 'sma_touch');
  assert.equal(r.configs.TXF.target, null);
  assert.equal(r.configs.NQ.type, 'sma_touch');
  assert.equal(r.configs.NQ.target, null);
});
