import test from 'node:test';
import assert from 'node:assert/strict';
import { findBarGap, isNqMarketClosed, resolveNqSmaStatus, isCmeTradingDay, isNqSessionBucket, cmeDayType } from '../api/nq.js';

// v87 回歸：那指休市處理改 CME 日曆模型（用戶 2026-12-28 指示「那指也要同樣修正」，
// 比照台指 v86）。v79/v83 的形狀放行盲點：中午 halt 日 12:00→17:00 缺口、
// Good Friday 短時段、沒見過的補休形狀都會被誤判真缺段、把 MA/差距藏起來。
// 日曆模型的事實基礎（2026-12-28 以 Yahoo 5m/60m 歷史實測）：
// - 聖誕 2026（近月合約）：12/23 22:55 CT 停、12/24 08:30 CT 續、12/24 12:00 CT
//   最後一根、12/27 17:00 CT 重開。
// - 感恩節 2026（近月＋次月＋NQ=F 60m）：11/25 22:50 CT 停、11/27 08:30 CT 續，
//   感恩節當日整日無 K（CME 官方是中午 halt，feed 形狀不同，以 feed 為準）。

// 芝加哥牆鐘時間 -> epoch 秒。off：CST=6、CDT=5（2026/2027 夏令自 3 月第二個週日起）。
const ctSec = (y, m, d, h, mi, off = 6) => Date.UTC(y, m - 1, d, h + off, mi) / 1000;
const seg = (endT, n, step = 300) =>
  Array.from({ length: n }, (_, i) => ({ t: endT - (n - 1 - i) * step, v: 28000 + i }));
const segFwd = (startT, n, step = 300) =>
  Array.from({ length: n }, (_, i) => ({ t: startT + i * step, v: 28200 + i }));

test('v87 日曆健全性：交易日與假日類型（日期/星期逐一核對 CME 官方表）', () => {
  assert.equal(isCmeTradingDay(2026, 12, 25), false, '聖誕全日休市');
  assert.equal(isCmeTradingDay(2026, 12, 24), true, '聖誕夜是交易日（提早收盤）');
  assert.equal(isCmeTradingDay(2026, 11, 26), true, '感恩節在 CME 是交易日（中午 halt）');
  assert.equal(isCmeTradingDay(2027, 3, 26), false, 'Good Friday 2027 全日休市');
  assert.equal(isCmeTradingDay(2026, 4, 3), true, 'Good Friday 2026 是交易日（08:15 提早收盤）');
  assert.equal(isCmeTradingDay(2027, 1, 1), false, '元旦 2027 全日休市');
  assert.equal(isCmeTradingDay(2026, 12, 26), false, '週六');
  assert.equal(cmeDayType(2026, 12, 24), 'earlyclose');
  assert.equal(cmeDayType(2026, 11, 26), 'feedclosed');
  assert.equal(cmeDayType(2027, 11, 25), 'feedclosed');
  assert.equal(cmeDayType(2027, 7, 5), 'halt');
  assert.equal(cmeDayType(2026, 12, 25), 'closed');
  assert.equal(cmeDayType(2026, 12, 28), null);
});

test('v87 session bucket 抽查：截斷、視窗、全日休市前一晚無夜盤', () => {
  const B = (y, m, d, h, mi, off = 6) => isNqSessionBucket(ctSec(y, m, d, h, mi, off) * 1000);
  // 平常日
  assert.equal(B(2026, 12, 16, 3, 0), true, '週三凌晨夜盤');
  assert.equal(B(2026, 12, 16, 16, 30), false, '每日休市');
  assert.equal(B(2026, 12, 20, 17, 0), true, '週日 17:00 重開');
  assert.equal(B(2026, 12, 19, 12, 0), false, '週六');
  // 聖誕 2026：前晚 23:00 截斷、當日 08:30–12:15 視窗
  assert.equal(B(2026, 12, 23, 22, 55), true);
  assert.equal(B(2026, 12, 23, 23, 30), false, '受影響交易日前晚 23:00 截斷');
  assert.equal(B(2026, 12, 24, 3, 0), false, '提早收盤日凌晨無 K');
  assert.equal(B(2026, 12, 24, 8, 30), true);
  assert.equal(B(2026, 12, 24, 12, 10), true);
  assert.equal(B(2026, 12, 24, 12, 15), false, '12:15 提早收盤');
  assert.equal(B(2026, 12, 24, 19, 0), false, '聖誕夜當晚無夜盤');
  assert.equal(B(2026, 12, 25, 10, 0), false, '聖誕全日休市');
  // 全日休市前一晚無夜盤；重開看次一交易日
  assert.equal(B(2026, 12, 31, 19, 0), false, '元旦休市前一晚（12/31）無夜盤');
  assert.equal(B(2027, 1, 1, 12, 0), false, '元旦當日休市');
  assert.equal(B(2027, 1, 1, 17, 5), false, '1/2 是週六，元旦當晚不重開');
  assert.equal(B(2027, 1, 3, 17, 5), true, '週日 17:00 重開（1/4 交易日）');
  assert.equal(B(2026, 1, 1, 17, 5), true, '2026 元旦（四）當晚重開給 1/2（五）交易日');
  assert.equal(B(2027, 3, 25, 19, 0, 5), false, 'Good Friday 2027 前一晚無夜盤（CDT）');
  // Good Friday 2026（CDT）：08:15 提早收盤，feed 視窗為空、前晚截斷
  assert.equal(B(2026, 4, 3, 10, 0, 5), false);
  assert.equal(B(2026, 4, 2, 23, 30, 5), false, 'GF 前晚 23:00 截斷');
  // MLK halt 日視窗 08:30–12:00、17:00 重開
  assert.equal(B(2027, 1, 18, 11, 55), true);
  assert.equal(B(2027, 1, 18, 12, 0), false, '12:00 halt');
  assert.equal(B(2027, 1, 18, 17, 0), true, '17:00 重開');
});

test('v87 (a) 聖誕 2026 事故原樣重播：缺口放行、MA 不被藏、重開後可判斷', () => {
  const wedLast = ctSec(2026, 12, 23, 22, 55);
  const thuStart = ctSec(2026, 12, 24, 8, 30);
  const sunStart = ctSec(2026, 12, 27, 17, 0);
  const rows = [...seg(wedLast, 150), ...segFwd(thuStart, 43), ...segFwd(sunStart, 120)];
  assert.equal(rows.length, 313);
  assert.equal(findBarGap(rows), null, '聖誕整段排定休市不可判資料缺段');
  const at = (y, m, d, h, mi) => new Date(ctSec(y, m, d, h, mi) * 1000);
  assert.equal(resolveNqSmaStatus({ dataQuality: 'ok', rowsCount: rows.length, now: at(2026, 12, 26, 12, 0) }), 'closed', '週六休市顯示上一盤');
  assert.equal(resolveNqSmaStatus({ dataQuality: 'ok', rowsCount: rows.length, now: at(2026, 12, 28, 9, 0) }), 'ok', '週一重開後恢復判斷');
  assert.equal(isNqMarketClosed(at(2026, 12, 25, 10, 0)), true);
  assert.equal(isNqMarketClosed(at(2026, 12, 27, 16, 30)), true, '週日重開前');
  assert.equal(isNqMarketClosed(at(2026, 12, 27, 17, 5)), false, '週日 17:00 已重開');
});

test('v87 (b) 盤中真缺段照舊擋：halt 日視窗內挖洞、節日前平日中午停到隔日', () => {
  // MLK 週一視窗內 09:00–09:45 資料缺失（45 分鐘）→ 真缺段
  const sunStart = ctSec(2027, 1, 17, 17, 0);
  const monRows = segFwd(sunStart, 228); // 週日 17:00 → 週一 11:55 連續
  const holeStart = ctSec(2027, 1, 18, 9, 0), holeEnd = ctSec(2027, 1, 18, 9, 45);
  const holed = monRows.filter(r => r.t < holeStart || r.t >= holeEnd);
  assert.ok(findBarGap(holed), 'halt 日視窗內的真缺段要擋下');
  // 聖誕前一週三中午就停、隔天 08:30 才續：中間有整個下午時段 → 真缺段
  const wedNoon = ctSec(2026, 12, 23, 12, 0);
  const rows2 = [...seg(wedNoon, 200), ...segFwd(ctSec(2026, 12, 24, 8, 30), 100)];
  assert.ok(findBarGap(rows2), '平日盤中長停頓不可被節日視窗放行');
});

test('v87 (c1) 非聖誕全日休市重播：感恩節 2027（feed 整日無 K）', () => {
  const wedLast = ctSec(2027, 11, 24, 22, 50);
  const friStart = ctSec(2027, 11, 26, 8, 30);
  const sunStart = ctSec(2027, 11, 28, 17, 5);
  const rows = [...seg(wedLast, 150), ...segFwd(friStart, 43), ...segFwd(sunStart, 120)];
  assert.equal(findBarGap(rows), null, '感恩節整段排定休市不可判資料缺段');
  const at = (y, m, d, h, mi) => new Date(ctSec(y, m, d, h, mi) * 1000);
  assert.equal(isNqMarketClosed(at(2027, 11, 25, 10, 0)), true, '感恩節當日 feed 休市');
  assert.equal(isNqMarketClosed(at(2027, 11, 25, 19, 0)), true, '感恩節當晚無夜盤');
  assert.equal(isNqMarketClosed(at(2027, 11, 26, 10, 0)), false, '隔日提早收盤日視窗內');
  assert.equal(isNqMarketClosed(at(2027, 11, 26, 13, 0)), true, '12:15 提早收盤後');
});

test('v87 (c2) 非聖誕全日休市重播：Good Friday 2027（前一晚無夜盤、週日重開）', () => {
  const thuLast = ctSec(2027, 3, 25, 15, 55, 5); // CDT
  const sunStart = ctSec(2027, 3, 28, 17, 0, 5);
  const rows = [...seg(thuLast, 200), ...segFwd(sunStart, 120)];
  assert.equal(findBarGap(rows), null, 'Good Friday 連假缺口不可判資料缺段');
  const at = (y, m, d, h, mi) => new Date(ctSec(y, m, d, h, mi, 5) * 1000);
  assert.equal(isNqMarketClosed(at(2027, 3, 26, 10, 0)), true, 'Good Friday 全日休市');
  assert.equal(isNqMarketClosed(at(2027, 3, 25, 19, 0)), true, '前一晚無夜盤');
  assert.equal(isNqMarketClosed(at(2027, 3, 28, 17, 5)), false, '週日重開');
});

test('v87 (c3) 非聖誕 halt 重播：獨立日補休 2027（週一中午 halt、17:00 重開）', () => {
  const sunStart = ctSec(2027, 7, 4, 17, 0, 5); // CDT
  const monResume = ctSec(2027, 7, 5, 17, 0, 5);
  const rows = [...segFwd(sunStart, 228), ...segFwd(monResume, 80)]; // 週日 17:00 → 週一 11:55，17:00 續
  assert.equal(findBarGap(rows), null, '中午 halt 的 12:00→17:00 缺口是排定休市');
  const at = (y, m, d, h, mi) => new Date(ctSec(y, m, d, h, mi, 5) * 1000);
  assert.equal(isNqMarketClosed(at(2027, 7, 5, 11, 0)), false);
  assert.equal(isNqMarketClosed(at(2027, 7, 5, 13, 0)), true, 'halt 中');
  assert.equal(isNqMarketClosed(at(2027, 7, 5, 17, 5)), false, '17:00 重開');
});

test('v87 新鮮度覆寫：日曆休市但 K 棒仍新鮮時不標 closed（halt 日清晨連續出 K 的世界）', () => {
  const now = new Date(ctSec(2026, 1, 19, 3, 0) * 1000); // MLK 週一 03:00 CT，日曆模型視窗外
  const fresh = new Date(now.getTime() - 10 * 60000).toISOString();
  const stale = new Date(now.getTime() - 3 * 3600000).toISOString();
  assert.equal(resolveNqSmaStatus({ dataQuality: 'ok', rowsCount: 300, now, quoteTime: fresh }), 'ok');
  assert.equal(resolveNqSmaStatus({ dataQuality: 'ok', rowsCount: 300, now, quoteTime: stale }), 'closed');
  assert.equal(resolveNqSmaStatus({ dataQuality: 'gap', rowsCount: 300, now, quoteTime: fresh }), 'gap', '真缺段優先序不變');
});
