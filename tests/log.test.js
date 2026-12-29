import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEntry, updateOpenSignals, summarize } from '../api/_log.js';

const t0 = new Date('2026-12-16T02:00:00Z');
const data = (price, contract = '202701') => ({
  TXF: { price, quoteTime: t0.toISOString(), sma: 36100, contract },
  NQ: null,
});

test('做空訊號有利走滿 100 點判勝並記 MFE', () => {
  const e = makeEntry('TXF', 'short_signal', data(36000).TXF,
    { signalType: '碰線不過', stopRef: 36120 }, t0);
  assert.equal(e.direction, 'short');
  updateOpenSignals([e], data(35950), t0);
  assert.equal(e.outcome, 'pending');
  assert.equal(e.mfe, 50);
  updateOpenSignals([e], data(35890), t0);
  assert.equal(e.outcome, 'win');
  assert.equal(e.mfe, 110);
});

test('做空訊號先碰停損判敗並記 MAE', () => {
  const e = makeEntry('TXF', 'short_signal', data(36000).TXF, { stopRef: 36120 }, t0);
  updateOpenSignals([e], data(36125), t0);
  assert.equal(e.outcome, 'loss');
  assert.equal(e.mae, 125);
});

test('換月後舊訊號逾期結案，不用新合約價算', () => {
  const e = makeEntry('TXF', 'short_signal', data(36000).TXF, { stopRef: 36120 }, t0);
  updateOpenSignals([e], data(35800, '202702'), t0);
  assert.equal(e.outcome, 'expired');
});

test('勝率統計只計已結案勝敗', () => {
  const mk = (outcome, mfe, mae) => ({ direction: 'short', symbol: 'TXF', outcome, mfe, mae });
  const s = summarize([mk('win', 120, 30), mk('loss', 20, 130), mk('pending', 0, 0), mk('expired', 60, 40),
    { direction: null, symbol: 'NQ', outcome: null }]);
  assert.equal(s.signals, 4);
  assert.equal(s.winRate, 50);
  assert.equal(s.avgMfe, 70);
  assert.equal(s.byKey['TXF-short'].wins, 1);
});

import { makePushEntries, pruneExpired } from '../api/_log.js';
test('最近推播紀錄：多台裝置同一則去重、原樣保留標題內容、分類台指／那指', () => {
  const note = { title: '⚠ 那指做多訊號 26,010｜線上+51', body: '19:31 台灣時間｜NQZ6｜假跌破做多', tag: 'sma266-NQ' };
  const out = makePushEntries([note, { ...note }, { title: '台指Pivot收縮✅ 做多目標 R2 37,100', body: 'x' }], t0);
  assert.equal(out.length, 2);
  assert.equal(out[0].title, note.title);
  assert.equal(out[0].body, note.body);
  assert.equal(out[0].symbol, 'NQ');
  assert.equal(out[1].symbol, 'TXF');
  assert.deepEqual(makePushEntries([], t0), []);
});
test('紀錄只保留最近 7 天，過期自動清空', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  const { keep, expired } = pruneExpired([
    { id: 'a', ts: '2026-12-16T11:00:00Z' },
    { id: 'b', ts: '2026-12-09T12:00:00Z' },
    { id: 'c', ts: '2026-12-09T11:59:59Z' },
    { id: 'd', ts: 'bad' },
  ], now);
  assert.deepEqual(keep.map(e => e.id), ['a', 'b']);
  assert.deepEqual(expired.map(e => e.id), ['c', 'd']);
});
