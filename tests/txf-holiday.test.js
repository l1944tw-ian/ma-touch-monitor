import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSeries } from '../api/txf.js';
import { isTxfTradingTime, isTxfSessionBucket, isTxfTradingDay } from '../api/_shared.js';

// v86 回歸：2026-12-25（五）只休市一天＋週末，12/28（一）開盤時線上實查
// smaStatus='filled'、filledCount=228，輕量監控對台指整段不判斷（用戶 2026-12-28 指出）。
// 根因：舊 isSessionBucket 只認星期不認假日，把假日日盤 60 根＋假日當晚夜盤
// 168 根（15:00→隔日 04:55）全當交易時段補值，228 > 60 門檻。
// 期交所規則：夜盤屬次一交易日，但開盤當晚是交易日才開——
// 假日前一晚照開（12/24 晚夜盤真的有交易、記在 12/28），假日當晚不開。
// 修法：_shared 加期交所休市曆與交易日模型，排定休市不產生 K 棒、不計補值；
// 盤中真缺段照舊計補值擋下。

const tpe = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh, mm) - 8 * 3600000;

function addDaySession(map, y, m, d, v) {
  for (let mins = 525; mins <= 820; mins += 5)
    map.set(tpe(y, m, d, Math.floor(mins / 60), mins % 60), v++);
  return v;
}
function addNightSession(map, y, m, d, v) {
  // 開盤當晚 (y,m,d) 15:00 → 隔日 04:55
  for (let mins = 900; mins < 1440; mins += 5)
    map.set(tpe(y, m, d, Math.floor(mins / 60), mins % 60), v++);
  const nd = new Date(Date.UTC(y, m - 1, d) + 86400000);
  for (let mins = 0; mins <= 295; mins += 5)
    map.set(tpe(nd.getUTCFullYear(), nd.getUTCMonth() + 1, nd.getUTCDate(), Math.floor(mins / 60), mins % 60), v++);
  return v;
}
// 真實 K 棒：12/23（三）、12/24（四）完整日盤+夜盤（12/24 晚夜盤照開，屬 12/28 交易日），
// 12/25（五）休市無任何 K，12/28（一）日盤 08:45–09:00。收盤價用連續遞增數列，
// 只要有一根假 K 插入，數列就會重複或跳號。
function incidentBars() {
  const byTime = new Map();
  let v = 37000;
  v = addDaySession(byTime, 2026, 12, 23, v);
  v = addNightSession(byTime, 2026, 12, 23, v);
  v = addDaySession(byTime, 2026, 12, 24, v);
  v = addNightSession(byTime, 2026, 12, 24, v);
  for (let mins = 525; mins <= 540; mins += 5)
    byTime.set(tpe(2026, 12, 28, Math.floor(mins / 60), mins % 60), v++);
  return { byTime, next: v };
}
const QUOTE = { price: 37460, quoteTime: '2026-12-28T01:05:00.000Z' }; // 台北 12/28 09:05

test('v86 (a) 只休週五＋週末後重開：無假 K、filled=0、SMA 視窗直接跨過休市日', () => {
  const { byTime, next } = incidentBars();
  assert.equal(QUOTE.price, next, '測試資料接續：報價是數列的下一根');
  const s = buildSeries(byTime, QUOTE, true);
  assert.equal(s.filledBarTimes.length, 0, `不該有補值，實際 filled=${s.filledBarTimes.length}`);
  assert.ok(s.closes.length >= 267, `closes=${s.closes.length} 應 ≥267 才能算 SMA`);
  // 每一根都是真實 K：收盤嚴格 +1 遞增，沒有補值重複值插入
  for (let i = 1; i < s.closes.length; i++)
    assert.equal(s.closes[i] - s.closes[i - 1], 1, `第 ${i} 根不是連續真實 K`);
  // 接縫：四晚夜盤最後一根（台北 12/25 04:55）的下一根直接是週一日盤 08:45
  const seam = s.barTimes.indexOf('2026-12-24T20:55:00.000Z');
  assert.ok(seam > 0, '應找到 12/24 晚夜盤末根');
  assert.equal(s.barTimes[seam + 1], '2026-12-28T00:45:00.000Z', '休市日不該產生任何 K 棒');
  // SMA266 只用真實 K：連續整數數列的均值 = 視窗首尾平均
  const win = s.closes.slice(-266);
  const sma = win.reduce((a, b) => a + b, 0) / 266;
  assert.equal(sma, (win[0] + win.at(-1)) / 2);
});

test('v86 (b) 盤中真缺段照舊計補值擋下（小缺段如實計數、大缺段超過門檻）', () => {
  const { byTime } = incidentBars();
  // 12/24 日盤 10:00–11:55 真缺段（24 根）
  const small = new Map(byTime);
  for (let mins = 600; mins <= 715; mins += 5) small.delete(tpe(2026, 12, 24, Math.floor(mins / 60), mins % 60));
  const s1 = buildSeries(small, QUOTE, true);
  assert.equal(s1.filledBarTimes.length, 24, `真缺段應計 24 根補值，實際 ${s1.filledBarTimes.length}`);
  assert.ok(s1.filledBarTimes.every(t => t >= '2026-12-24T02:00:00.000Z' && t <= '2026-12-24T03:55:00.000Z'),
    '補值只能落在真缺段範圍內');
  // 12/24 日盤整段＋夜盤前段共 100 根真缺段 → 超過 60 根門檻，handler 會回 filled 擋判斷
  const big = new Map(byTime);
  for (let mins = 525; mins <= 820; mins += 5) big.delete(tpe(2026, 12, 24, Math.floor(mins / 60), mins % 60));
  for (let mins = 900; mins <= 1095; mins += 5) big.delete(tpe(2026, 12, 24, Math.floor(mins / 60), mins % 60));
  const s2 = buildSeries(big, QUOTE, true);
  assert.equal(s2.filledBarTimes.length, 100, `大缺段應計 100 根補值，實際 ${s2.filledBarTimes.length}`);
  assert.ok(s2.filledBarTimes.length > 60);
});

test('v86 (c) 交易日/時段判定：假日前一晚照開、假日當晚不開、春節封關與開紅盤', () => {
  assert.equal(isTxfTradingDay(2026, 12, 24), true);
  assert.equal(isTxfTradingDay(2026, 12, 25), false, '行憲紀念日休市');
  assert.equal(isTxfTradingDay(2026, 12, 26), false, '週六');
  assert.equal(isTxfTradingDay(2026, 12, 31), true, '12/31 照常交易');
  assert.equal(isTxfTradingDay(2027, 1, 1), false, '元旦休市');
  assert.equal(isTxfTradingDay(2027, 2, 11), true, '2027 開紅盤');

  assert.equal(isTxfSessionBucket(tpe(2026, 12, 25, 10, 0)), false, '假日日盤無 K');
  assert.equal(isTxfSessionBucket(tpe(2026, 12, 25, 16, 0)), false, '假日當晚夜盤不開');
  assert.equal(isTxfSessionBucket(tpe(2026, 12, 26, 2, 0)), false, '前一晚是假日，凌晨無盤');
  assert.equal(isTxfSessionBucket(tpe(2026, 12, 24, 16, 0)), true, '假日前一晚夜盤照開');
  assert.equal(isTxfSessionBucket(tpe(2026, 12, 25, 2, 0)), true, '凌晨屬 12/24 晚夜盤');
  assert.equal(isTxfSessionBucket(tpe(2026, 12, 28, 9, 0)), true, '週一重開');
  assert.equal(isTxfSessionBucket(tpe(2027, 2, 1, 20, 0)), true, '封關日晚夜盤照開（記在開紅盤）');
  assert.equal(isTxfSessionBucket(tpe(2027, 2, 5, 10, 0)), false, '除夕休市');
  assert.equal(isTxfSessionBucket(tpe(2027, 2, 10, 20, 0)), false, '假日當晚不開');
  assert.equal(isTxfSessionBucket(tpe(2027, 2, 11, 9, 0)), true, '開紅盤日盤');

  assert.equal(isTxfTradingTime(new Date('2026-12-25T02:00:00Z')), false, '假日台北 10:00');
  assert.equal(isTxfTradingTime(new Date('2026-12-25T12:00:00Z')), false, '假日台北 20:00 當晚不開');
  assert.equal(isTxfTradingTime(new Date('2026-12-24T12:00:00Z')), true, '假日前一晚台北 20:00');
  assert.equal(isTxfTradingTime(new Date('2026-12-24T18:00:00Z')), true, '台北 12/25 02:00 屬四晚夜盤');
  assert.equal(isTxfTradingTime(new Date('2026-12-25T18:00:00Z')), false, '台北 12/26 02:00 屬假日晚夜盤，不存在');
  assert.equal(isTxfTradingTime(new Date('2026-12-31T02:00:00Z')), true, '12/31 台北 10:00 照常交易');
  assert.equal(isTxfTradingTime(new Date('2027-01-01T02:00:00Z')), false, '元旦台北 10:00 休市');
});
