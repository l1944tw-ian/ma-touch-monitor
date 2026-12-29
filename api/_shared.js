export const TZ = 'Asia/Taipei';

export function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(body));
}

export function fail(res, message, extra = {}) {
  return json(res, 502, { error: String(message || '上游報價來源無法取得資料'), ...extra });
}

export function taipeiParts(date = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const v = Object.fromEntries(p.map(x => [x.type, x.value]));
  return {
    weekday: v.weekday, year: Number(v.year), month: Number(v.month), day: Number(v.day),
    hour: Number(v.hour), minute: Number(v.minute), second: Number(v.second),
  };
}

// ---- 台指期交易日曆（v86）----
// 2026-12-25（五）只休市一天，舊版 isSessionBucket/isTxfTradingTime 只認星期、
// 不認國定假日，把假日的日盤 60 根＋假日當晚夜盤 168 根全當交易時段補值，
// filledCount 正好 228 根 > 60 門檻，smaStatus='filled'、輕量監控整段不判斷
// （用戶 2026-12-28 指出）。那指 v83 已用「排定休市」概念修過同類問題，台指這次跟上。
//
// 期交所時段歸屬（據期交所規則與每日行情實查）：
// - 日盤屬當日：當日是交易日才有。
// - 夜盤 15:00–隔日 05:00 屬「次一交易日」，但開不開看開盤當晚的日期：
//   當晚是交易日才開——假日前一晚照開（記在連假後第一個交易日，如春節封關日
//   2/11 夜盤記在開紅盤 2/23），假日當晚不開（2026-12-25 當晚即無夜盤，
//   但 12/24 晚的夜盤照開到 12/25 清晨 05:00）。
// 交易日 = 週一至週五且不在休市表。休市表含國定假日、補假與春節封關後
// 僅結算交割日（不交易）；颱風臨時休市為期交所當次公告（2026 年 7/10、10/23），
// 之後年度公告發布後要再補新的一年。
const TXF_HOLIDAYS = new Set([
  // 2026（民國 115 年）
  '2026-01-01',
  '2026-02-12', '2026-02-13', // 春節封關後僅結算交割，不交易
  '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', // 春節
  '2026-02-27', // 和平紀念日補假
  '2026-04-03', '2026-04-06', // 兒童節補假、清明補假
  '2026-05-01', // 勞動節
  '2026-06-19', // 端午節
  '2026-07-10', // 颱風臨時休市（期交所公告）
  '2026-09-25', '2026-09-28', // 中秋節、教師節
  '2026-10-09', // 國慶日補假
  '2026-10-23', // 颱風臨時休市（期交所公告）
  '2026-10-26', // 光復節補假
  '2026-12-25', // 行憲紀念日
  // 2027（民國 116 年）
  '2027-01-01',
  '2027-02-02', '2027-02-03', // 春節封關後僅結算交割，不交易
  '2027-02-04', '2027-02-05', '2027-02-08', '2027-02-09', '2027-02-10', // 春節
  '2027-03-01', // 和平紀念日補假
  '2027-04-05', '2027-04-06', // 清明節、兒童節補假
  '2027-04-30', // 勞動節補假
  '2027-06-09', // 端午節
  '2027-09-15', // 中秋節
  '2027-09-28', // 教師節
  '2027-10-11', // 國慶日補假
  '2027-10-25', // 光復節
  '2027-12-24', // 行憲紀念日補假
  '2027-12-31', // 開國紀念日補假
]);

const pad2 = n => String(n).padStart(2, '0');
export function isTxfHoliday(year, month, day) {
  return TXF_HOLIDAYS.has(`${year}-${pad2(month)}-${pad2(day)}`);
}
// dow 以 UTC getter 讀（呼叫端傳入的年月日須為台北日期）。
export function isTxfTradingDay(year, month, day) {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return dow >= 1 && dow <= 5 && !isTxfHoliday(year, month, day);
}
function prevCalendarDay(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day) - 86400000);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

// 台指期交易時段（台灣時間）：交易日日盤 08:45-13:45、夜盤 15:00-隔日 05:00。
// 凌晨 00:00-05:00 屬前一晚的夜盤，前一晚是交易日才有（週一凌晨、假日清晨無盤）。
export function isTxfTradingTime(date = new Date()) {
  const v = taipeiParts(date);
  const mins = v.hour * 60 + v.minute;
  if (mins >= 525 && mins < 825) return isTxfTradingDay(v.year, v.month, v.day);
  if (mins >= 900) return isTxfTradingDay(v.year, v.month, v.day);
  if (mins < 300) {
    const [y, m, d] = prevCalendarDay(v.year, v.month, v.day);
    return isTxfTradingDay(y, m, d);
  }
  return false;
}

// 單根 5 分 K（epoch ms）是否落在台指期交易時段：排定休市（週末/假日）不算時段、
// 不產生 K 棒也不計補值；盤中真缺段（交易時段內缺 K）仍會被呼叫端計為補值。
export function isTxfSessionBucket(epochMs) {
  const d = new Date(epochMs + 8 * 3600000); // 以 UTC getter 讀台北時間
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (mins >= 525 && mins <= 820) return isTxfTradingDay(y, m, day); // 日盤（含 13:40 末根）
  if (mins >= 900) return isTxfTradingDay(y, m, day); // 夜盤前半：看開盤當晚
  if (mins <= 295) { // 夜盤後半（凌晨）：看前一晚
    const [py, pm, pd] = prevCalendarDay(y, m, day);
    return isTxfTradingDay(py, pm, pd);
  }
  return false;
}

export function chicagoParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const v = {};
  for (const x of parts) v[x.type] = x.type === 'weekday' ? x.value : Number(x.value);
  return v;
}

// ---- 那指 CME 交易日曆（v87）----
// v79 的「17:00 重開形狀放行」＋v83 的「節日形狀缺口放行」都是看缺口長相猜休市，
// 盲點：中午 halt 日（MLK 等）的 12:00→17:00 缺口結束在 17:00 但起點 11:55、
// 長度只有 5 小時，兩種形狀都不認 → 誤判真缺段；Good Friday 2026 的 08:15
// 短時段、2027 補休形狀同理。v87 比照台指 v86 改成正式日曆模型：排定休市
// 不產生 session bucket，nq.js 的 findBarGap 改以「缺口之間不存在本應有 K 的
// 桶」判定放行，盤中真缺段照舊擋（見 nq.js）。
//
// 模型跟的是 Yahoo feed 的實際出 K 形狀，與 CME 官方時段在節日有已知差異
// （2026-12-28 以 Yahoo 5m/60m 歷史實測核對）：
// - 平常：週日 17:00 CT 開到週五 16:00 CT，每日 16:00–17:00 休市。
// - 受節日影響交易日（halt/提早收盤/感恩節）的前一晚：feed 23:00 CT 截斷
//   （最後一根 22:55），當日 08:30 CT 才續上（聖誕 2026：12/23 22:55 →
//   12/24 08:30，近月合約 5m 實測）。
// - 感恩節當日：CME 官方中午 halt，但 feed 整日無 K（2026：11/25 22:50 →
//   11/27 08:30，近月/次月合約與 NQ=F 60m 三方實測一致），故列 feedclosed。
// - 提早收盤日：feed 視窗 08:30 CT → 收盤（最後一根常比官方收盤早約 15 分，
//   12:15 收盤只到 12:00 那根；缺口判定有尾端容忍），當晚無夜盤。
// - 全日休市（元旦/聖誕/Good Friday 2027/聖誕補休）：當日無 K，且前一晚
//   無夜盤（CME 官方：前一日正常收盤、無 evening session）；重開為次一週日
//   17:00，或休市日當晚 17:00（次日是正常交易日時，如元旦 → 1/2）。
// - 中午 halt 日比照受影響形狀建模（08:30–12:00 視窗、17:00 重開）；若 feed
//   在 halt 日清晨照常連續出 K，多出的 K 不會製造缺口，不影響判定（缺口只
//   量測相鄰 K 之間），且 resolveNqSmaStatus 有資料新鮮度覆寫，不會把活著
//   的盤面標成休市。
// 日曆來源：CME Group 官方 holiday calendar（2026/2027 股指期貨），日期與
// 星期已逐一核對；CME 通常於節日前約兩週定版，之後年度公告後要再補新一年。
const CME_CLOSED = new Set([ // 全日休市：當日無 K、前一晚無夜盤
  '2026-01-01', // 元旦（四）
  '2026-12-25', // 聖誕節（五）
  '2027-01-01', // 元旦（五）
  '2027-03-26', // Good Friday（五；2027 全日休市，2026 為 08:15 提早收盤）
  '2027-12-24', // 聖誕補休（五；12/25 適逢週六）
]);
const CME_FEED_CLOSED = new Set([ // 感恩節（四）：CME 中午 halt，但 feed 整日無 K
  '2026-11-26', '2027-11-25',
]);
const CME_HALT = new Map([ // 中午 halt（CT 分鐘數），17:00 CT 重開
  ['2026-01-19', 720], // MLK Day（一）
  ['2026-02-16', 720], // Presidents' Day（一）
  ['2026-05-25', 720], // Memorial Day（一）
  ['2026-09-07', 720], // Labor Day（一）
  ['2027-01-18', 720], // MLK Day（一）
  ['2027-02-15', 720], // Presidents' Day（一）
  ['2027-05-31', 720], // Memorial Day（一）
  ['2027-07-05', 720], // 獨立日補休（一）
  ['2027-09-06', 720], // Labor Day（一）
]);
const CME_EARLY_CLOSE = new Map([ // 提早收盤（CT 分鐘數），當晚無夜盤
  ['2026-04-03', 495], // Good Friday 08:15（五；feed 視窗自 08:30 起算故為空：前晚截斷、當日無 K、週日重開）
  ['2026-06-19', 720], // Juneteenth（五）12:00
  ['2026-07-03', 720], // 獨立日補休（五；7/4 適逢週六）12:00
  ['2026-11-27', 735], // 感恩節隔日（五）12:15
  ['2026-12-24', 735], // 聖誕夜（四）12:15
  ['2027-06-18', 720], // Juneteenth 補休（五；6/19 適逢週六）12:00
  ['2027-11-26', 735], // 感恩節隔日（五）12:15
]);

const cmeKey = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
export function cmeDayType(y, m, d) {
  const k = cmeKey(y, m, d);
  if (CME_CLOSED.has(k)) return 'closed';
  if (CME_FEED_CLOSED.has(k)) return 'feedclosed';
  if (CME_HALT.has(k)) return 'halt';
  if (CME_EARLY_CLOSE.has(k)) return 'earlyclose';
  return null;
}
// 交易日 = 週一至週五且非全日休市（感恩節在 CME 是有交易的 halt 日，仍算交易日）。
export function isCmeTradingDay(y, m, d) {
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow >= 1 && dow <= 5 && !CME_CLOSED.has(cmeKey(y, m, d));
}
function nextCalendarDay(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d) + 86400000);
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
}

// 單根 5 分 K（epoch ms）是否落在那指 CME 交易時段（芝加哥時間）：
// 排定休市不算時段、不產生 K 棒；盤中真缺段（時段內缺 K）仍會被 findBarGap 擋下。
// 夏冬令由 Intl America/Chicago 自動處理。
export function isNqSessionBucket(epochMs) {
  const v = chicagoParts(new Date(epochMs));
  const mins = v.hour * 60 + v.minute;
  if (mins >= 960 && mins < 1020) return false; // 每日休市 16:00–17:00 CT
  if (mins >= 1020) {
    // 夜盤屬次一交易日：次日不是交易日（週末/全日休市）就不開。
    const [ny, nm, nd] = nextCalendarDay(v.year, v.month, v.day);
    if (!isCmeTradingDay(ny, nm, nd)) return false;
    // 提早收盤日與感恩節當晚沒有夜盤（市場已收，下一盤是次一交易日自己的時段）。
    const eveType = cmeDayType(v.year, v.month, v.day);
    if (eveType === 'earlyclose' || eveType === 'feedclosed') return false;
    // 受節日影響的交易日，前一晚 feed 於 23:00 CT 截斷（最後一根 22:55）。
    const t = cmeDayType(ny, nm, nd);
    if (t === 'halt' || t === 'earlyclose' || t === 'feedclosed') return mins < 1380;
    return true;
  }
  // 日盤與凌晨：屬當日交易日。
  const t = cmeDayType(v.year, v.month, v.day);
  if (t === 'closed' || t === 'feedclosed') return false;
  if (t === 'halt') return mins >= 510 && mins < CME_HALT.get(cmeKey(v.year, v.month, v.day));
  if (t === 'earlyclose') return mins >= 510 && mins < CME_EARLY_CLOSE.get(cmeKey(v.year, v.month, v.day));
  return isCmeTradingDay(v.year, v.month, v.day);
}

export function smaPayload(symbol, closes, quoteTime, price, extra = {}) {
  if (!Array.isArray(closes) || closes.length < 267) {
    throw new Error(`5 分 K 根數不足（${closes?.length ?? 0}/267）`);
  }
  if (!Number.isFinite(price) || !quoteTime) throw new Error('報價欄位不完整');
  const clean = closes.map(Number);
  if (clean.some(x => !Number.isFinite(x))) throw new Error('K 線收盤價含無效資料');
  // 不覆寫最後一根 close：呼叫端必須保證最後一根就是目前這根 5 分 K
  // （或休市時的最後一根已收 K）。舊版直接覆寫會把歷史收盤改成現價，扭曲均線。
  return {
    symbol,
    price,
    quoteTime: new Date(quoteTime).toISOString(),
    closes: clean,
    delayMin: Math.max(0, (Date.now() - new Date(quoteTime).getTime()) / 60000),
    smaStatus: 'ok',
    filledCount: 0,
    ...extra,
  };
}
