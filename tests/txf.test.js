import test from 'node:test';
import assert from 'node:assert/strict';
import { nearContract, yahooSymbol, tradingViewSymbol, parseYahooQuote, thirdWednesday, buildSeries } from '../api/txf.js';
import { isTxfTradingTime } from '../api/_shared.js';

// 台北時間 = UTC+8；以下 Date 都用 UTC 表示對應的台北時刻。
test('2026/12 近月合約與 Yahoo 代碼 WTXZ6（不能少 X）', () => {
  const now = new Date('2026-12-14T15:49:00Z'); // 台北 12/14 23:49
  assert.equal(nearContract(now), '202612');
  assert.equal(yahooSymbol('202612'), 'WTXZ6');
  assert.equal(yahooSymbol('202701'), 'WTXF7');
  // TradingView 備援必須用明確月份，不能用連續合約 TXF1!（換月後會回舊值）。
  assert.equal(tradingViewSymbol('202612'), 'TAIFEX:TXFZ2026');
  assert.equal(tradingViewSymbol('202701'), 'TAIFEX:TXFF2027');
});

test('結算日（第三個週三）日盤結束後切換下一個月', () => {
  assert.equal(thirdWednesday(2026, 12), 16);
  assert.equal(nearContract(new Date('2026-12-16T04:00:00Z')), '202612'); // 台北 12/16 12:00
  assert.equal(nearContract(new Date('2026-12-16T06:00:00Z')), '202701'); // 台北 12/16 14:00
  assert.equal(nearContract(new Date('2026-12-31T06:00:00Z')), '202701');
});

test('解析 Yahoo QuoteFundamental 內嵌 JSON，且驗證 symbol', () => {
  const html = '<script>{"QuoteFundamental":{"fundamental":{"data":{}},"quote":{"data":'
    + '{"ask":{"raw":"37501"},"price":{"raw":"37496","fmt":"37,496.00"},'
    + '"regularMarketTime":"2026-12-14T15:46:37Z","symbol":"WTXZ6","exchangeDataDelayedBy":0}}}}'
    + '"related":{"price":{"raw":"37445"},"symbol":"WTXF7"}</script>';
  const q = parseYahooQuote(html, 'WTXZ6');
  assert.equal(q.price, 37496);
  assert.equal(q.quoteTime, '2026-12-14T15:46:37.000Z');
  assert.equal(parseYahooQuote(html, 'WTXF7'), null); // 不能抓到相關商品的價格
  assert.equal(parseYahooQuote('<html>no data</html>', 'WTXZ6'), null);
});

test('交易時段：週一凌晨與週日休市，週六凌晨夜盤有盤', () => {
  assert.equal(isTxfTradingTime(new Date('2026-12-13T16:30:00Z')), false); // 台北週一 00:30
  assert.equal(isTxfTradingTime(new Date('2026-12-11T16:30:00Z')), true);  // 台北週六 00:30
  assert.equal(isTxfTradingTime(new Date('2026-12-13T02:00:00Z')), false); // 台北週日 10:00
  assert.equal(isTxfTradingTime(new Date('2026-12-14T01:00:00Z')), true);  // 台北週一 09:00
  assert.equal(isTxfTradingTime(new Date('2026-12-14T06:00:00Z')), false); // 台北週一 14:00
  assert.equal(isTxfTradingTime(new Date('2026-12-14T15:49:00Z')), true);  // 台北週一 23:49
});

test('休市時序列延伸到夜盤收盤報價，未公布時段計為補值', () => {
  // 歷史 bars 只到台北 12/14 13:40（逐筆檔未含 12/14 夜盤），
  // 報價是台北 12/15 04:59 夜盤收盤 36,630。
  const byTime = new Map();
  const start = Date.UTC(2026, 11, 14, 1, 0); // 台北 12/14 09:00
  for (let i = 0; i < 57; i++) byTime.set(start + i * 300000, 37000 + i);
  const s = buildSeries(byTime, { price: 36630, quoteTime: '2026-12-14T20:59:58.000Z' });
  assert.equal(s.barTimes.at(-1), '2026-12-14T20:55:00.000Z'); // 台北 12/15 04:55
  assert.equal(s.closes.at(-1), 36630);
  assert.ok(s.filledBarTimes.length > 60, `filled=${s.filledBarTimes.length}`);
});

test('中間休盤不延伸序列、不補值', () => {
  const byTime = new Map();
  const start = Date.UTC(2026, 11, 14, 1, 0); // 台北 12/14 09:00
  for (let i = 0; i < 57; i++) byTime.set(start + i * 300000, 37000 + i);
  const s = buildSeries(byTime, { price: 36630, quoteTime: '2026-12-14T20:59:58.000Z' }, false);
  assert.equal(s.barTimes.at(-1), '2026-12-14T05:40:00.000Z'); // 台北 12/14 13:40
  assert.equal(s.filledBarTimes.length, 0);
});

test('休盤時收盤報價覆寫已存在的最後一根 K，圖表均線顯示上一盤結果', () => {
  const byTime = new Map();
  const start = Date.UTC(2026, 11, 15, 12, 0); // 台北 12/15 20:00
  for (let i = 0; i < 108; i++) byTime.set(start + i * 300000, 36000 + i); // 到台北 12/16 04:55
  // 夜盤收盤報價台北 12/16 04:59:59 = 35,788，覆寫 04:55 那根，不延伸到休盤時段。
  const s = buildSeries(byTime, { price: 35788, quoteTime: '2026-12-15T20:59:59.000Z' }, false);
  assert.equal(s.barTimes.at(-1), '2026-12-15T20:55:00.000Z');
  assert.equal(s.closes.at(-1), 35788);
  assert.equal(s.filledBarTimes.length, 0);
  // 收盤 tick 台北 05:00:00 一樣併入 04:55 那根。
  const s2 = buildSeries(byTime, { price: 35790, quoteTime: '2026-12-15T21:00:00.000Z' }, false);
  assert.equal(s2.barTimes.at(-1), '2026-12-15T20:55:00.000Z');
  assert.equal(s2.closes.at(-1), 35790);
});

test('孤立壞取樣尖峰被清掉，不拉歪圖表與均線', () => {
  const byTime = new Map();
  const start = Date.UTC(2026, 11, 15, 17, 0); // 台北 12/16 01:00
  for (let i = 0; i < 20; i++) byTime.set(start + i * 300000, 36000 + i);
  byTime.set(start + 6 * 300000, 37345); // 01:30 壞取樣，前後都在 36,00x
  const s = buildSeries(byTime, { price: 36019, quoteTime: '2026-12-15T18:39:00.000Z' }, false);
  assert.equal(s.closes[6], s.closes[5]);
  assert.ok(s.filledBarTimes.includes(s.barTimes[6]));
  assert.ok(Math.max(...s.closes) < 36100);
});
