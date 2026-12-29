import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findBarGap, isNqMarketClosed, resolveNqSmaStatus } from '../api/nq.js';
import { isTxfTradingTime } from '../api/_shared.js';

// v83 回歸：2026 聖誕長假那指被誤判 gap（用戶 2026-12-26 指出那指沒更新）。
// 實查根因有二：
//  1) Yahoo CME 資料在節日受影響交易日是前晚 ~22:55 CT 停住、08:30 CT 才續上
//     （聖誕 2026-12-23 22:55 CT → 12-24 08:30 CT），v79/v82 只放行 17:00 重開的缺口。
//  2) 那指 API 沒有 closed 狀態，長假期間就算資料沒缺口也只會顯示資料過舊。

const seg = (endT, n, step = 300) =>
  Array.from({ length: n }, (_, i) => ({ t: endT - (n - 1 - i) * step, v: 28000 + i }));
const segFwd = (startT, n, step = 300) =>
  Array.from({ length: n }, (_, i) => ({ t: startT + i * step, v: 28200 + i }));

test('v83 (a) 聖誕長假案例：節日缺口放行 + 週末查詢為 closed 且可算 MA', () => {
  const gapFrom = Date.UTC(2026, 11, 24, 4, 55) / 1000;  // 12-23 22:55 CT
  const gapTo = Date.UTC(2026, 11, 24, 14, 30) / 1000;   // 12-24 08:30 CT
  const lastBar = Date.UTC(2026, 11, 24, 18, 0) / 1000;  // 12-24 12:00 CT 提早收盤最後一根
  const rows = [...seg(gapFrom, 257), ...segFwd(gapTo, 43)];
  assert.equal(rows.at(-1).t, lastBar);
  assert.equal(findBarGap(rows), null, '聖誕節日缺口不可再判資料缺段');
  // 12-26 週六（台灣）查詢：休市中，應回 closed，前端才會顯示上一盤圖表/MA/差距
  assert.equal(resolveNqSmaStatus({ dataQuality: 'ok', rowsCount: rows.length, now: new Date('2026-12-26T08:00:00Z') }), 'closed');
  assert.equal(isNqMarketClosed(new Date('2026-12-25T16:00:00Z')), true, '12-25 週五白天（芝加哥 10:00）是聖誕休市，不是交易中');
  assert.equal(isNqMarketClosed(new Date('2026-12-24T19:00:00Z')), true, '12-24 13:00 CT 已過 12:15 提早收盤');
  assert.equal(isNqMarketClosed(new Date('2026-12-24T14:35:00Z')), false, '12-24 08:35 CT 仍在提早收盤前的交易時段');
  assert.equal(isNqMarketClosed(new Date('2026-12-28T14:00:00Z')), false, '12-28 週一 08:00 CT 已重開');
});

test('v83 (a2) 感恩節長缺口同形狀也放行（2026-11-25 22:50 CT → 11-27 08:30 CT）', () => {
  const gapFrom = Date.UTC(2026, 10, 26, 4, 50) / 1000;
  const gapTo = Date.UTC(2026, 10, 27, 14, 30) / 1000;
  const rows = [...seg(gapFrom, 257), ...segFwd(gapTo, 43)];
  assert.equal(findBarGap(rows), null);
});

test('v83 (b) 一般週末休市：週六/週日重開前 closed、週日 17:00 CT 後 open', () => {
  assert.equal(isNqMarketClosed(new Date('2026-12-19T15:00:00Z')), true, '週六');
  assert.equal(isNqMarketClosed(new Date('2026-12-20T15:00:00Z')), true, '週日 09:00 CT 未重開');
  assert.equal(isNqMarketClosed(new Date('2026-12-20T23:30:00Z')), false, '週日 17:30 CT 已重開');
  assert.equal(isNqMarketClosed(new Date('2026-12-16T22:30:00Z')), true, '週三 16:30 CT 每日休市');
  assert.equal(isNqMarketClosed(new Date('2026-12-16T23:30:00Z')), false, '週三 17:30 CT 交易中');
});

test('v83 (c) 盤中真缺段仍擋：同形狀但非節日日期的 08:30 續上不放行、gap 優先於 closed', () => {
  // 一般週三：前晚 22:55 CT 停住、隔天 08:30 CT 才續上 — 不是節日，屬真缺段
  const gapFrom = Date.UTC(2026, 11, 16, 4, 55) / 1000; // 12-15 22:55 CT
  const gapTo = Date.UTC(2026, 11, 16, 14, 30) / 1000;   // 12-16 08:30 CT（非節日）
  const rows = [...seg(gapFrom, 257), ...segFwd(gapTo, 43)];
  assert.ok(findBarGap(rows), '非節日的隔夜大缺口要擋下');
  // 就算查詢當下休市，真缺段仍回 gap，不會被 closed 蓋掉變成顯示假均線
  assert.equal(resolveNqSmaStatus({ dataQuality: 'gap', rowsCount: 300, now: new Date('2026-12-26T08:00:00Z') }), 'gap');
  assert.equal(resolveNqSmaStatus({ dataQuality: 'ok', rowsCount: 100, now: new Date('2026-12-26T08:00:00Z') }), 'insufficient');
});

test('v83 (d) 台指行為不受影響', () => {
  assert.equal(isTxfTradingTime(new Date('2026-12-24T02:00:00Z')), true, '台指週四日盤（台北 10:00）');
  assert.equal(isTxfTradingTime(new Date('2026-12-26T04:00:00Z')), false, '台指週六休市（台北 12:00）');
  const txf = readFileSync(new URL('../api/txf.js', import.meta.url), 'utf8');
  assert.ok(txf.includes("smaStatus: !trading ? 'closed'"), '台指 closed 邏輯原樣保留');
});
