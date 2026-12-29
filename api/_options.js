// 選擇權隱波（v88）：用戶的方法自動化——每週三/週五新掛牌的兩週到期週選，
// 掛牌日記下「價平跨式（同履約價 Call＋Put 合計）」當基準，之後同口徑追蹤
// 變貴/變便宜＝隱波升/降。主線只留最新掛牌那一期（用戶 2026-12-28 拍板）。
//
// 正規化指數 = 跨式 ÷ 台指點位 ÷ √剩餘天數：把台指漲跌與時間流失兩個雜訊除掉，
// 剩下的近似純隱波；取樣永遠抓當下價平那一檔（滾動價平），台指大跌換檔自動接軌。
//
// 同週期對同週期（用戶 2026-12-28 21:20 定）：
// - 掛牌錨與百分位歷史分母，W 系列只跟 W 比、F 系列只跟 F 比（兩套 lineage 分開維護）。
// - 顯示主線只有一條：鏈式拼接——新一期掛牌時，以當下線值為起點接續
//   （新錨 = 舊線值，之後乘上新一期相對自己掛牌基準的漲跌），不把 W 的值
//   直接跟 F 的基準硬比、也不畫兩條分開的線。
//
// 報價來源（期交所延遲報價的公開轉載，本環境逐一實測）：
// - 週選 W 系列：選擇權搖錢樹 optree.tw（T 字報價，夜盤也有資料）→ 富聯網備援。
// - 202701 月選（價差面板）：富聯網 moneylink T 字報價 → optree 備援。
// - 週選 F 系列：期交所 MIS getQuoteList 嘗試（best-effort）；抓不到時主線
//   自動以最新 W 系列為準並在回應標示，F 系列基準種子仍在、來源通了即亮。
// 期交所 MIS 在部分雲端出口被 Cloudflare 擋（本開發環境實測 520），故不作主來源。
import { taipeiParts, isTxfTradingDay, isTxfTradingTime } from './_shared.js';
import { kvHashGetAll, kvHashSet, kvHashDelFields, kvStringGet, kvStringSet, storeConfigured } from './_store.js';
import { fetchTxfQuote } from './txf.js';
import { OPT_SEED, OPT_SEED_BY_CODE } from './_optseed.js';
import { OPT_BIRTH_SEED } from './_optbirth.js';
import { OPT_DAILY_HIST } from './_opthist.js';

const DAY = 86400000;
const pad2 = n => String(n).padStart(2, '0');
export const dateStr = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
export function taipeiDateStr(now = new Date()) {
  const v = taipeiParts(now);
  return dateStr(v.year, v.month, v.day);
}
function parseDateStr(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function addDaysStr(s, n) {
  const t = new Date(parseDateStr(s) + n * DAY);
  return dateStr(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
function dowOfStr(s) { return new Date(parseDateStr(s)).getUTCDay(); } // 0=日…6=六

// ---- 週選掛牌曆（期交所規則，與 iv-baselines REPORT 逐期核對）----
// W：每週三加掛次二週三到期；若名義到期日＝該月第三個週三（月選結算日）不加掛
// （等價於每月第一個週三不加掛）。F：每週五加掛次二週五到期，無跳過。
// 掛牌日/到期日遇期交所休市順延至次一交易日（代號仍依名義日期的週序）。
export function thirdWednesdayOf(y, m) {
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return 1 + ((3 - firstDow + 7) % 7) + 14;
}
function weekdayDatesInMonth(y, m, dow) {
  const out = [];
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  let d = 1 + ((dow - firstDow + 7) % 7);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (; d <= daysInMonth; d += 7) out.push(d);
  return out;
}
function nextTradingDayStr(s) {
  let cur = s;
  for (let i = 0; i < 7; i++) {
    const [y, m, d] = cur.split('-').map(Number);
    if (isTxfTradingDay(y, m, d)) return cur;
    cur = addDaysStr(cur, 1);
  }
  return cur;
}
function buildSeries(kind, nominalListed) {
  const nominalExpiry = addDaysStr(nominalListed, 14);
  const [ey, em, ed] = nominalExpiry.split('-').map(Number);
  const ordinal = Math.floor((ed - 1) / 7) + 1; // 名義到期日是當月第幾個週三/週五
  return {
    code: `${ey}${pad2(em)}${kind}${ordinal}`,
    kind,
    listed: nextTradingDayStr(nominalListed),
    expiry: nextTradingDayStr(nominalExpiry),
    nominalListed, nominalExpiry,
  };
}
export function generateWeeklySeries(now = new Date()) {
  const today = taipeiDateStr(now);
  const out = [];
  // 名義掛牌日視窗：今天往前 50 天（涵蓋存續中與剛結算）到往後 10 天。
  const start = addDaysStr(today, -50), end = addDaysStr(today, 10);
  let cur = start;
  while (cur <= end) {
    const dow = dowOfStr(cur);
    if (dow === 3) {
      const nominalExpiry = addDaysStr(cur, 14);
      const [ey, em, ed] = nominalExpiry.split('-').map(Number);
      if (!(ed === thirdWednesdayOf(ey, em))) out.push(buildSeries('W', cur));
    }
    if (dow === 5) out.push(buildSeries('F', cur));
    cur = addDaysStr(cur, 1);
  }
  return out.sort((a, b) => a.listed < b.listed ? -1 : a.listed > b.listed ? 1 : a.code < b.code ? -1 : 1);
}
// 某日存續中的週選（掛牌 <= 當日 <= 到期）。
export function liveSeries(now = new Date()) {
  const today = taipeiDateStr(now);
  return generateWeeklySeries(now).filter(s => s.listed <= today && today <= s.expiry);
}
// 主線 = 最新掛牌的一期（W/F 誰晚掛牌用誰）。
export function mainSeries(now = new Date()) {
  const live = liveSeries(now);
  if (!live.length) return null;
  return live.sort((a, b) => a.listed > b.listed ? -1 : a.listed < b.listed ? 1
    : a.expiry > b.expiry ? -1 : 1)[0];
}

// ---- 時間與正規化（純函式，可測）----
// 到期日 13:30 台北結算（05:30 UTC）；掛牌基準時間點＝掛牌日 08:45 台北（00:45 UTC）。
export function expiryMomentMs(expiryStr) {
  const [y, m, d] = expiryStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 5, 30);
}
export function birthMomentMs(listedStr) {
  const [y, m, d] = listedStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 0, 45);
}
export function daysRemaining(expiryStr, atMs) {
  return Math.max((expiryMomentMs(expiryStr) - atMs) / DAY, 0.02);
}
export function birthDays(series) {
  return (expiryMomentMs(series.expiry) - birthMomentMs(series.listed)) / DAY;
}
export function normalizedIndex(straddle, spot, days) {
  if (!Number.isFinite(straddle) || !Number.isFinite(spot) || !Number.isFinite(days)
    || straddle <= 0 || spot <= 0 || days <= 0) return null;
  return straddle / spot / Math.sqrt(days);
}
export function indexChangePct(index, birthIndex) {
  if (!Number.isFinite(index) || !Number.isFinite(birthIndex) || birthIndex <= 0) return null;
  return (index / birthIndex - 1) * 100;
}
export function percentileOf(value, samples) {
  const pool = (samples || []).filter(Number.isFinite);
  if (!pool.length || !Number.isFinite(value)) return null;
  const le = pool.filter(x => x <= value).length;
  return { pct: Math.round(le / pool.length * 100), n: pool.length };
}
export function levelText(pct) {
  if (pct == null) return '—';
  if (pct >= 80) return '很貴';
  if (pct >= 60) return '偏貴';
  if (pct <= 20) return '很便宜';
  if (pct <= 40) return '偏便宜';
  return '中性';
}

// ---- 報價鏈正規化與挑價平（純函式，可測）----
// leg = {bid, ask, last}，0 或 null 視為無價。
// 口徑（用戶定）：成交價優先，沒有成交價才用買賣中間價；兩者都沒有＝無效。
export function legPrice(leg) {
  if (!leg) return null;
  const last = Number(leg.last), bid = Number(leg.bid), ask = Number(leg.ask);
  if (Number.isFinite(last) && last > 0) return { price: last, basis: '成交價' };
  if (Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0) {
    return { price: (bid + ask) / 2, basis: '中間價' };
  }
  return null;
}
// 滾動價平：每個取樣時點挑最接近當時台指價的履約價（現價大跌自動換檔）。
export function pickAtmStraddle(rows, spot) {
  let best = null;
  for (const r of rows || []) {
    const c = legPrice(r.call), p = legPrice(r.put);
    if (!c || !p) continue;
    const dist = Math.abs(r.strike - spot);
    if (!best || dist < best.dist || (dist === best.dist && r.strike < best.strike)) {
      best = { strike: r.strike, straddle: c.price + p.price, dist,
        callPrice: c.price, putPrice: p.price, callBasis: c.basis, putBasis: p.basis };
    }
  }
  return best;
}
// Put 價差（買高履約 Put、賣低履約 Put）：
// 立即成交 = 買腳賣價 − 賣腳買價；中間價 = 兩腳買賣中間價之差。缺價回 null 不編造。
// v89 寬盤口修正：單腳買賣價差 >100 點且有成交價時，該腳買/賣/中間價一律改用
// 成交價（夜盤薄盤口常出現離譜賣價，會把立即成交與中間價灌水），並標 wide。
export const WIDE_SPREAD_THRESHOLD = 100;
export function spreadLegPrice(leg) {
  const bid = Number(leg?.bid), ask = Number(leg?.ask), last = Number(leg?.last);
  const hasBA = Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0;
  if (hasBA && ask - bid > WIDE_SPREAD_THRESHOLD && Number.isFinite(last) && last > 0) {
    return { bid: last, ask: last, mid: last, wide: true };
  }
  if (hasBA) return { bid, ask, mid: (bid + ask) / 2, wide: false };
  const lp = legPrice(leg);
  return lp ? { bid: lp.price, ask: lp.price, mid: lp.price, wide: false } : null;
}
export function spreadQuotes(rows, longStrike, shortStrike, side = 'put') {
  const long = (rows || []).find(r => r.strike === Number(longStrike));
  const short = (rows || []).find(r => r.strike === Number(shortStrike));
  if (!long || !short) return null;
  const key = side === 'call' ? 'call' : 'put';
  const L = spreadLegPrice(long[key]), S = spreadLegPrice(short[key]);
  if (!L || !S) return null;
  const legOut = row => ({ bid: Number(row[key]?.bid) || 0, ask: Number(row[key]?.ask) || 0, last: Number(row[key]?.last) || 0 });
  return {
    immediate: L.ask - S.bid, mid: L.mid - S.mid,
    longWide: L.wide, shortWide: S.wide,
    ...(key === 'call'
      ? { longCall: legOut(long), shortCall: legOut(short) }
      : { longPut: legOut(long), shortPut: legOut(short) }),
  };
}

// ---- 富聯網 moneylink T 字報價（月選主來源；實測頁面伺服器渲染、欄位齊全）----
const MONTH_LETTER = ['F', 'G', 'H', 'J', 'K', 'M', 'N', 'Q', 'U', 'V', 'X', 'Z'];
export function moneylinkMonthlyDeputy(monthStr) { // '202701' -> 'WTXOF7'
  const y = Number(monthStr.slice(0, 4)), m = Number(monthStr.slice(4, 6));
  return `WTXO${MONTH_LETTER[m - 1]}${y % 10}`;
}
export function moneylinkWeeklyDeputy(series) { // 202701W1 -> 'WTX1F7'
  const n = series.code.match(/[WF](\d)$/)?.[1];
  const y = Number(series.expiry.slice(0, 4)), m = Number(series.expiry.slice(5, 7));
  return `WTX${n}${MONTH_LETTER[m - 1]}${y % 10}`;
}
const num = v => {
  const n = Number(String(v ?? '').replace(/[,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
export function parseMoneylinkChain(html, expectTitle = '') {
  if (!html) return null;
  const title = html.match(/ContentPlaceHolder1_div_name[^>]*>([^<]+)/)?.[1]?.trim() || '';
  if (expectTitle && !title.includes(expectTitle)) return null;
  const rows = [];
  for (const m of html.matchAll(/<tr class='R' >(.*?)<\/tr>/gs)) {
    const cells = [...m[1].matchAll(/<td[^>]*>(.*?)<\/td>/gs)]
      .map(x => x[1].replace(/<[^>]+>/g, '').trim());
    if (cells.length !== 11) continue;
    const strike = num(cells[5]);
    if (!(strike > 0)) continue;
    rows.push({
      strike,
      call: { bid: num(cells[0]), ask: num(cells[1]), last: num(cells[2]) },
      put: { bid: num(cells[6]), ask: num(cells[7]), last: num(cells[8]) },
    });
  }
  return rows.length ? { title, rows } : null;
}

// ---- optree T 字報價（週選主來源；label 對照 item_type，夜盤有資料）----
export function optreeLabel(seriesOrMonth) {
  if (typeof seriesOrMonth === 'string') { // '202701' 月選 -> 台指2701
    return `台指${seriesOrMonth.slice(2, 4)}${seriesOrMonth.slice(4, 6)}`;
  }
  const s = seriesOrMonth;
  const n = s.code.match(/[WF](\d)$/)?.[1];
  return `台指${n}W${s.expiry.slice(2, 4)}${s.expiry.slice(5, 7)}`;
}
export function parseOptreeItemTypes(html) {
  const sel = html?.match(/name="item_type">(.*?)<\/select>/s)?.[1] || '';
  const map = new Map();
  for (const m of sel.matchAll(/value="([^"]*)"[^>]*>([^<]*)</g)) {
    if (m[1]) map.set(m[2].trim(), m[1]);
  }
  return map;
}
export function parseOptreeChain(html) {
  if (!html) return null;
  const rows = [];
  for (const m of html.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)) {
    const row = m[1];
    if (!row.includes('call_buy')) continue;
    const strike = num(row.match(/<td[^>]*>\s*<p>\s*([\d,]+)\s*<\/p>/)?.[1]);
    if (!(strike > 0)) continue;
    const cell = cls => {
      const mm = row.match(new RegExp(`<td[^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>(.*?)</td>`, 's'));
      if (!mm) return 0;
      const t = mm[1].replace(/<[^>]+>/g, '').trim();
      return t === '-' || t === '' ? 0 : num(t.split(/\s+/)[0]);
    };
    rows.push({
      strike,
      call: { bid: cell('call_buy'), ask: cell('call_sell'), last: cell('call_deal') },
      put: { bid: cell('put_buy'), ask: cell('put_sell'), last: cell('put_deal') },
    });
  }
  const timeMatch = html.match(/資料時間：\s*([\d/]+)\s+([\d:]+)/);
  return rows.length ? { rows, quoteTimeText: timeMatch ? `${timeMatch[1]} ${timeMatch[2]}` : null } : null;
}

// ---- 期交所 MIS（F 系列 best-effort；欄位容忍多種命名，抓不到回 null 不擋其他功能）----
export function parseMisQuoteList(j, series) {
  const list = j?.RtData?.QuoteList || j?.RtData?.quoteList || null;
  if (!Array.isArray(list)) return null;
  const byStrike = new Map();
  for (const it of list) {
    const sym = String(it.SymbolID || it.symbolID || '');
    const m = sym.replace(/\s/g, '').match(/([CP])(\d{4,6})$/);
    if (!m) continue;
    const strike = Number(m[2]);
    const leg = {
      bid: num(it.BidPrice1 ?? it.Bid1Price ?? it.BestBidPrice),
      ask: num(it.AskPrice1 ?? it.Ask1Price ?? it.BestAskPrice),
      last: num(it.CLPrice ?? it.LastPrice ?? it.ClosePrice),
    };
    const row = byStrike.get(strike) || { strike, call: null, put: null };
    if (m[1] === 'C') row.call = leg; else row.put = leg;
    byStrike.set(strike, row);
  }
  const rows = [...byStrike.values()].filter(r => r.call && r.put);
  return rows.length ? rows : null;
}

// ---- 抓取（短快取，避免同分鐘多端點重複抓同一頁）----
const fetchCache = new Map(); // url -> {at, promise}
function fetchText(url, ms = 12000) {
  const hit = fetchCache.get(url);
  if (hit && Date.now() - hit.at < 40000) return hit.promise;
  const promise = (async () => {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Accept-Language': 'zh-TW,zh;q=0.9' },
      signal: AbortSignal.timeout(ms),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  })();
  fetchCache.set(url, { at: Date.now(), promise });
  promise.catch(() => fetchCache.delete(url));
  return promise;
}
async function fetchMoneylink(deputy, expectTitle) {
  const url = `https://moneylink.com.tw/FutOpt/TWChoose.aspx?optionType=1&main=WTXO&deputy=${deputy}`;
  const parsed = parseMoneylinkChain(await fetchText(url), expectTitle);
  return parsed ? { rows: parsed.rows, source: '富聯網 T 字報價（期交所延遲報價）' } : null;
}
async function fetchOptree(seriesOrMonth, now = new Date()) {
  const base = await fetchText('https://www.optree.tw/home/tools/option_t');
  const label = optreeLabel(seriesOrMonth);
  const itemType = parseOptreeItemTypes(base).get(label);
  if (!itemType) return null;
  const url = `https://www.optree.tw/home/tools/option_t?date=${taipeiDateStr(now)}&item_type=${itemType}`;
  const parsed = parseOptreeChain(await fetchText(url));
  return parsed ? { rows: parsed.rows, source: '選擇權搖錢樹 T 字報價（期交所延遲報價）' } : null;
}
async function fetchMis(series) {
  const r = await fetch('https://mis.taifex.com.tw/futures/api/getQuoteList', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=UTF-8', 'Referer': 'https://mis.taifex.com.tw/futures/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
    body: JSON.stringify({ MarketType: '0', SymbolType: 'O', KindID: '1', CID: 'TXO',
      ExpireMonth: series.code, RowSize: '999', PageNo: '', SortColumn: '', AscDesc: 'A' }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`MIS HTTP ${r.status}`);
  const rows = parseMisQuoteList(await r.json(), series);
  return rows ? { rows, source: '期交所 MIS 延遲報價' } : null;
}
// 週選鏈：W 走 optree→富聯網；F 走 MIS→optree（optree 無 F 對照會自然落空）。
export async function fetchWeeklyChain(series, now = new Date()) {
  const attempts = series.kind === 'F'
    ? [() => fetchMis(series), () => fetchOptree(series, now)]
    : [() => fetchOptree(series, now),
       () => fetchMoneylink(moneylinkWeeklyDeputy(series),
           `台指${series.code.match(/[WF](\d)$/)?.[1]}W${series.expiry.slice(0, 4)}${series.expiry.slice(5, 7)}`)];
  for (const fn of attempts) {
    try { const got = await fn(); if (got?.rows?.length) return got; } catch {}
  }
  return null;
}
export async function fetchMonthlyChain(monthStr, now = new Date()) {
  for (const fn of [() => fetchMoneylink(moneylinkMonthlyDeputy(monthStr), `台指${monthStr}`),
                    () => fetchOptree(monthStr, now)]) {
    try { const got = await fn(); if (got?.rows?.length) return got; } catch {}
  }
  return null;
}

// ---- 掛牌基準：種子（≤2026-12-28）優先，其後新一期由取樣器掛牌日擷取存 KV ----
export const BASELINE_KEY = 'opt:baseline';
export const SAMPLES_KEY = code => `opt:samples:${code}`;
export const DAILY_KEY = 'opt:daily';
export function seedBaseline(series) {
  const s = OPT_SEED_BY_CODE[series.code];
  if (!s) return null;
  return { straddle: s.atmStraddle, spot: s.underlyingOpen, strike: s.atmStrike,
    index: s.birthIndex, source: s.atmSource === 'open' ? '種子・掛牌開盤價' : '種子・掛牌結算價',
    sourceKind: s.atmSource === 'open' ? 'open' : 'settlement' };
}

// ---- v102 掛牌即時快照（用戶 2026-12-29 定案）----
// 之後每個新系列掛牌當下，把取樣最初抓到的前兩筆報價存下來當該系列的主要
// 計算基準，再配合開盤價做綜合計算，取代歷史的結算價種子作法（種子不動）。
// 快照只對「無種子」的新系列啟動；有種子的舊系列（含 F 系列）行為完全不變。
// 報價口徑與一般取樣相同（pickAtmStraddle／legPrice：成交價優先、無成交用
// 中間價、寬盤口規則在價差面板那條線，這裡沿用跨式同一口徑）。
// 開盤價：現行三個報價來源（optree／富聯網／MIS）都沒有每腳開盤價欄位，
// 故 openStraddle 現階段恆為 null；解析器日後若帶 leg.open，本節自動採用。
export const BIRTHLIVE_KEY = code => `opt:birthlive:${code}`;
// 掛牌後超過這個時間才抓到第一筆，標記為補抓（catchUp）。
export const BIRTH_CATCHUP_MS = 60 * 60000;

// 同履約價兩腳開盤價組成的跨式；任一腳無開盤價（欄位缺或 ≤0）回 null，不假造。
export function openStraddleAtStrike(rows, strike) {
  const row = (rows || []).find(r => r.strike === Number(strike));
  if (!row) return null;
  const co = Number(row.call?.open), po = Number(row.put?.open);
  if (!Number.isFinite(co) || co <= 0 || !Number.isFinite(po) || po <= 0) return null;
  return co + po;
}
// 綜合基準（純函式）：材料＝quote1 跨式、quote2 跨式、openStraddle。
// 3 筆取中位數（代表筆的 spot/strike 隨中位筆）；2 筆取平均（spot/strike 用
// quote1，離掛牌最近）；1 筆先用該筆並標 provisional，抓滿兩筆才 final。
// 指數與種子 birthIndex 同公式：跨式 ÷ 掛牌台指 ÷ √birthDays。
export function birthComposite(record, series) {
  if (!record?.quote1) return null;
  const q1 = record.quote1;
  const entries = [{ straddle: q1.straddle, spot: q1.spot, strike: q1.strike, tag: 'quote1' }];
  if (record.quote2) entries.push({ straddle: record.quote2.straddle,
    spot: record.quote2.spot, strike: record.quote2.strike, tag: 'quote2' });
  if (Number.isFinite(record.openStraddle) && record.openStraddle > 0) {
    entries.push({ straddle: record.openStraddle, spot: q1.spot,
      strike: record.openStrike ?? q1.strike, tag: 'open' });
  }
  const valid = entries.filter(e => Number.isFinite(e.straddle) && e.straddle > 0
    && Number.isFinite(e.spot) && e.spot > 0);
  if (!valid.length) return null;
  let straddle, rep;
  if (valid.length >= 3) {
    const sorted = [...valid].sort((a, b) => a.straddle - b.straddle);
    rep = sorted[Math.floor(sorted.length / 2)];
    straddle = rep.straddle;
  } else if (valid.length === 2) {
    straddle = (valid[0].straddle + valid[1].straddle) / 2;
    rep = valid.find(e => e.tag === 'quote1') || valid[0];
  } else {
    rep = valid[0];
    straddle = rep.straddle;
  }
  const index = normalizedIndex(straddle, rep.spot, birthDays(series));
  if (index == null) return null;
  return { straddle, spot: rep.spot, strike: rep.strike, index,
    provisional: !record.quote2, final: !!record.quote2,
    catchUp: !!record.catchUp, parts: valid.map(e => e.tag) };
}
// 把一筆取樣報價併入快照紀錄（純函式）：
// 無紀錄→建 quote1；已有 quote1 且新筆分鐘 bucket 較晚→填 quote2 並定案；
// 已定案（quote2 存在）→原樣回傳、永不覆蓋；同 bucket 重複→不算第二筆。
// quote = { atMs, spot, strike, straddle, callPrice, callBasis, putPrice,
//           putBasis, openStraddle, source }
export function applyBirthQuote(record, series, quote) {
  if (!quote || !Number.isFinite(quote.straddle) || quote.straddle <= 0) return record || null;
  if (record?.quote2) return record; // 已定案，凍結
  const bucket = Math.floor(quote.atMs / 60000);
  const q = { at: new Date(quote.atMs).toISOString(), bucket,
    spot: quote.spot, strike: quote.strike, straddle: quote.straddle,
    callPrice: quote.callPrice ?? null, callBasis: quote.callBasis ?? null,
    putPrice: quote.putPrice ?? null, putBasis: quote.putBasis ?? null,
    source: quote.source ?? null };
  if (!record) {
    const rec = { code: series.code, kind: series.kind, listed: series.listed,
      expiry: series.expiry, quote1: q, quote2: null,
      openStraddle: Number.isFinite(quote.openStraddle) && quote.openStraddle > 0
        ? quote.openStraddle : null,
      openStrike: Number.isFinite(quote.openStraddle) && quote.openStraddle > 0
        ? quote.strike : null,
      catchUp: quote.atMs - birthMomentMs(series.listed) > BIRTH_CATCHUP_MS,
      createdAt: q.at, updatedAt: q.at };
    rec.composite = birthComposite(rec, series);
    return rec;
  }
  const rec = { ...record };
  let changed = false;
  if (rec.openStraddle == null && Number.isFinite(quote.openStraddle) && quote.openStraddle > 0) {
    rec.openStraddle = quote.openStraddle;
    rec.openStrike = quote.strike;
    changed = true;
  }
  if (bucket > record.quote1.bucket) {
    rec.quote2 = q;
    changed = true;
  }
  if (!changed) return record; // 同分鐘重複取樣且無新資訊 → 不動、不覆蓋
  rec.updatedAt = q.at;
  rec.composite = birthComposite(rec, series);
  return rec;
}
// 快照紀錄 → 與 seedBaseline 同形的基準物件（供 loadBaseline／畫面共用）。
export function baselineFromLiveRecord(record, series) {
  const c = record?.composite || (record ? birthComposite(record, series) : null);
  if (!c) return null;
  return { straddle: c.straddle, spot: c.spot, strike: c.strike, index: c.index,
    source: `即時掛牌快照${c.catchUp ? '・當日補抓' : ''}${c.provisional ? '・暫定' : ''}`,
    sourceKind: 'live', provisional: c.provisional, catchUp: c.catchUp };
}
// 基準優先序（純函式）：即時快照 > 種子 > 舊版 KV 擷取。
export function pickBaseline({ live, seed, kv }) {
  return live || seed || kv || null;
}
export async function loadBirthLive(series) {
  if (!storeConfigured()) return null;
  try {
    const raw = await kvStringGet(BIRTHLIVE_KEY(series.code));
    if (!raw) return null;
    const rec = JSON.parse(raw);
    return rec && rec.code === series.code && rec.quote1 ? rec : null;
  } catch { return null; }
}
// 取樣時呼叫：僅對無種子的新系列動作（有種子＝歷史作法，完全不碰）。
// 回傳最新快照紀錄；不適用／未設定 KV／失敗回 null，不擋取樣主流程。
export async function captureBirthLiveQuote(series, { now = new Date(), spot, atm, rows = null, source = null } = {}) {
  if (!series || seedBaseline(series)) return null;
  if (!storeConfigured() || !atm) return null;
  try {
    const existing = await loadBirthLive(series);
    if (existing?.quote2) return existing; // 已定案，不再寫入
    const quote = { atMs: now.getTime(), spot, strike: atm.strike, straddle: atm.straddle,
      callPrice: atm.callPrice ?? null, callBasis: atm.callBasis ?? null,
      putPrice: atm.putPrice ?? null, putBasis: atm.putBasis ?? null,
      openStraddle: openStraddleAtStrike(rows, atm.strike), source };
    const next = applyBirthQuote(existing, series, quote);
    if (next && next !== existing) {
      await kvStringSet(BIRTHLIVE_KEY(series.code), JSON.stringify(next));
    }
    return next || existing;
  } catch { return null; }
}

export async function loadBaseline(series) {
  let live = null;
  const rec = await loadBirthLive(series);
  if (rec) live = baselineFromLiveRecord(rec, series);
  const seed = seedBaseline(series);
  let kv = null;
  if (!live && !seed && storeConfigured()) {
    try {
      const all = await kvHashGetAll(BASELINE_KEY);
      const raw = all[series.code];
      if (raw) {
        const b = JSON.parse(raw);
        if (Number.isFinite(b.index)) kv = { ...b, sourceKind: b.sourceKind || 'sample' };
      }
    } catch {}
  }
  return pickBaseline({ live, seed, kv });
}
async function captureBaseline(series, sample) {
  const b = { straddle: sample.straddle, spot: sample.spot, strike: sample.strike,
    index: sample.index, source: '掛牌日取樣擷取', sourceKind: 'sample',
    capturedAt: new Date().toISOString() };
  if (storeConfigured()) {
    try { await kvHashSet(BASELINE_KEY, { [series.code]: JSON.stringify(b) }); } catch {}
  }
  return b;
}

// ---- 取樣儲存 ----
function parseSampleHash(all) {
  const out = [];
  if (!all) return out;
  for (const [k, v] of Object.entries(all)) {
    try {
      const x = JSON.parse(v);
      if (Number.isFinite(x.i)) out.push({ t: Number(k), ...x });
    } catch {}
  }
  return out.sort((a, b) => a.t - b.t);
}
export async function loadSeriesSamples(series) {
  if (!storeConfigured()) return [];
  try { return parseSampleHash(await kvHashGetAll(SAMPLES_KEY(series.code))); }
  catch { return []; }
}
async function saveSamplePoint(series, now, point) {
  if (!storeConfigured()) return false;
  const key = SAMPLES_KEY(series.code);
  const bucket = Math.floor(now.getTime() / 60000) * 60000;
  await kvHashSet(key, { [String(bucket)]: JSON.stringify(point) });
  // 順手清掉到期後 2 天的舊取樣，避免 hash 無限長。
  try {
    const all = await kvHashGetAll(key);
    const cutoff = expiryMomentMs(series.expiry) + 2 * DAY;
    const stale = Object.keys(all || {}).filter(k => Number(k) > cutoff || Number(k) < birthMomentMs(series.listed) - DAY);
    if (stale.length) await kvHashDelFields(key, stale);
  } catch {}
  // 每日收盤指數（當日最後一筆覆寫），供百分位歷史池累積（依 code 的 W/F 分 lineage）。
  try {
    await kvHashSet(DAILY_KEY, { [taipeiDateStr(now)]: JSON.stringify({ i: point.i, code: series.code, l: point.l }) });
  } catch {}
  return true;
}
// 系列代號格式 YYYYMM + W/F + 週序，kind 取第 7 碼。
export function kindOfCode(code) {
  const k = String(code || '').charAt(6);
  return k === 'W' || k === 'F' ? k : null;
}
// 百分位歷史池依 lineage 分開：W 只跟 W 比、F 只跟 F 比。
// 種子＝該系列歷次掛牌基準指數；日收盤＝上線後該系列每日最後一筆正規化指數
//（原始指數入池——同 lineage 內口徑一致，不需再正規化一次）。
export async function percentilePool(kind) {
  const pool = Object.values(OPT_SEED_BY_CODE)
    .filter(s => s.kind === kind).map(s => s.birthIndex).filter(Number.isFinite);
  if (storeConfigured()) {
    try {
      const all = await kvHashGetAll(DAILY_KEY);
      for (const v of Object.values(all || {})) {
        try {
          const x = JSON.parse(v);
          if (Number.isFinite(x.i) && kindOfCode(x.code) === kind) pool.push(x.i);
        } catch {}
      }
    } catch {}
  }
  return pool;
}

// ---- v89 歷史隱波：每日指數長線（種子 2026-01-02–12-28＋上線後 append）----
// 口徑分清楚：種子＝期交所每日檔結算價、鏈式拼接；append＝取樣器當日最後一筆
//（intraday_close，成交/中間價口徑估計）。兩者不可混稱，API 逐筆帶 basis。
export const DAILYHIST_KEY = 'opt:dailyhist';
export function seedDailyHistory() {
  return OPT_DAILY_HIST.map(r => ({ date: r.d, index: r.i, indexRaw: r.r, code: r.c, basis: 'settlement' }));
}
export async function loadDailyHistory() {
  const byDate = new Map(seedDailyHistory().map(x => [x.date, x]));
  if (storeConfigured()) {
    try {
      const all = await kvHashGetAll(DAILYHIST_KEY);
      for (const [date, raw] of Object.entries(all || {})) {
        try {
          const x = JSON.parse(raw);
          if (Number.isFinite(x.i)) byDate.set(date, { date, index: x.i,
            indexRaw: Number.isFinite(x.r) ? x.r : null, code: x.code || null,
            basis: x.basis || 'intraday_close' });
        } catch {}
      }
    } catch {}
  }
  return [...byDate.values()].sort((a, b) => a.date < b.date ? -1 : 1);
}
// 水位線：每日指數全樣本的 20/50/80 百分位值（線性插值）。
export function percentileLevels(values) {
  const pool = (values || []).filter(Number.isFinite).sort((a, b) => a - b);
  if (pool.length < 4) return null;
  const at = p => {
    const idx = p / 100 * (pool.length - 1), lo = Math.floor(idx), hi = Math.ceil(idx);
    return lo === hi ? pool[lo] : pool[lo] + (pool[hi] - pool[lo]) * (idx - lo);
  };
  return { p20: at(20), p50: at(50), p80: at(80), n: pool.length };
}
export function movingAvg(values, n) {
  const v = (values || []).filter(Number.isFinite);
  if (v.length < n) return null;
  return v.slice(-n).reduce((a, b) => a + b, 0) / n;
}
// 趨勢判讀（只顯示狀態、不給進出場指令）：5 日均 vs 20 日均，±2% 內算盤整。
export function trendFromAverages(ma5, ma20) {
  if (!Number.isFinite(ma5) || !Number.isFinite(ma20) || ma20 <= 0) return null;
  const ratio = ma5 / ma20;
  const base = { ma5, ma20 };
  if (ratio > 1.02) return { ...base, state: 'up', text: '隱波上行中' };
  if (ratio < 0.98) return { ...base, state: 'down', text: '隱波下行中' };
  return { ...base, state: 'flat', text: '隱波盤整' };
}
export function ivTrend(dailyValues) {
  return trendFromAverages(movingAvg(dailyValues, 5), movingAvg(dailyValues, 20));
}
// v88 鏈線值 l（倍數）與每日鏈值（指數水位）的同尺校正因子：
// S = 種子最後一日鏈值 ÷ opt:daily 該日最後一筆的 l。取不到回 null（即時估計不顯示）。
export async function dailyScaleFactor() {
  const seed = seedDailyHistory();
  const last = seed.at(-1);
  if (!last || !storeConfigured()) return null;
  try {
    const all = await kvHashGetAll(DAILY_KEY);
    const raw = all?.[last.date];
    if (!raw) return null;
    const x = JSON.parse(raw);
    if (Number.isFinite(x.l) && x.l > 0) return last.index / x.l;
  } catch {}
  return null;
}
export function prevTradingDayStr(dateStr) {
  let cur = addDaysStr(dateStr, -1);
  for (let i = 0; i < 10; i++) {
    const [y, m, d] = cur.split('-').map(Number);
    if (isTxfTradingDay(y, m, d)) return cur;
    cur = addDaysStr(cur, -1);
  }
  return cur;
}
// 純函式：決定某一缺日要 append 的內容（有來源才補、缺日留空不編值）。
export function planDailyAppend({ targetDate, haveDates, dailyEntry, scale }) {
  if (!targetDate || haveDates?.has(targetDate)) return null;
  if (!dailyEntry || !Number.isFinite(dailyEntry.i)) return null;
  const scaled = Number.isFinite(dailyEntry.l) && Number.isFinite(scale) && scale > 0;
  return { date: targetDate, index: scaled ? dailyEntry.l * scale : dailyEntry.i,
    indexRaw: dailyEntry.i, code: dailyEntry.code || null,
    basis: 'intraday_close', scaled };
}
// 把 opt:daily 中「種子之後、昨日以前」尚缺的日期逐筆 append 進 opt:dailyhist。
// 只補有實際取樣的日期；取樣器沒跑的日子就留空，不補假值。
export async function appendDailyHistory(now = new Date()) {
  if (!storeConfigured()) return { skipped: 'kv-not-configured' };
  // 凌晨夜盤（<06:00 台北）仍屬前一交易日盤中，該日尚未收盤，不結算。
  if (taipeiParts(now).hour < 6) return { skipped: 'night-session' };
  const target = prevTradingDayStr(taipeiDateStr(now));
  const hist = await loadDailyHistory();
  const have = new Set(hist.map(x => x.date));
  const seedLast = seedDailyHistory().at(-1)?.date;
  let dailyAll = null;
  try { dailyAll = await kvHashGetAll(DAILY_KEY); } catch {}
  if (!dailyAll) return { skipped: 'no-source' };
  const scale = await dailyScaleFactor();
  const appended = [];
  const fields = {};
  for (const date of Object.keys(dailyAll).sort()) {
    if (date <= seedLast || date > target) continue;
    let entry = null;
    try { entry = JSON.parse(dailyAll[date]); } catch {}
    const plan = planDailyAppend({ targetDate: date, haveDates: have, dailyEntry: entry, scale });
    if (!plan) continue;
    fields[date] = JSON.stringify({ i: plan.index, r: plan.indexRaw, code: plan.code, basis: plan.basis });
    appended.push(plan);
  }
  if (Object.keys(fields).length) {
    try { await kvHashSet(DAILYHIST_KEY, fields); } catch {}
  }
  return { appended };
}

// ---- 掛牌點連線（v89 長線圖主線）：每期掛牌一個點，鏈式拼接連成一條 ----
// 全部掛牌種子：1–9 月（_optbirth）＋10 月起（_optseed），共 89 期（2026-01 起）。
export function allBirthSeeds() {
  const map = new Map();
  for (const s of [...OPT_BIRTH_SEED, ...OPT_SEED]) map.set(s.code, s);
  return [...map.values()].sort((a, b) => a.listed < b.listed ? -1
    : a.listed > b.listed ? 1 : a.code < b.code ? -1 : 1);
}
// 拼接因子 F(date) = 每日鏈值 ÷ 每日原始值（取 ≤ date 的最近一筆）。
// 掛牌點的鏈值 = 該期掛牌指數 × F(掛牌日)：與每日鏈同尺、換期不假跳。
export function birthChainFactor(dailyHist, dateStr) {
  let f = null;
  for (const x of dailyHist || []) {
    if (x.date > dateStr) break;
    if (Number.isFinite(x.indexRaw) && x.indexRaw > 0) f = x.index / x.indexRaw;
  }
  return f;
}
export function buildBirthLine(dailyHist, extraSeeds = []) {
  const map = new Map();
  for (const s of [...allBirthSeeds(), ...extraSeeds]) if (s) map.set(s.code, s);
  return [...map.values()]
    .sort((a, b) => a.listed < b.listed ? -1 : a.listed > b.listed ? 1 : 0)
    .map(s => {
      const f = birthChainFactor(dailyHist, s.listed);
      return { date: s.listed, code: s.code, kind: s.kind, expiry: s.expiry,
        birthIndex: s.birthIndex, index: f ? s.birthIndex * f : s.birthIndex, factor: f };
    });
}

// ---- 鏈式拼接（主線只有一條，跨期連續）----
// chain 狀態 {code, anchorLine}：anchorLine = 目前這期成為主線那一刻的線值（倍數，1=0%）。
// 本期線值 = anchorLine ×（本期指數 ÷ 本期掛牌基準）。換期時新錨 = 舊期最後線值，
// 線不跳、不歸零；W/F 交替掛牌也照此接續（同週期對同週期的比較留在百分位與掛牌錨）。
export const CHAIN_KEY = 'opt:chain';
let chainStateMem = null;
export function chainTransition(anchorLine, oldLastIndex, oldBirthIndex) {
  if (!Number.isFinite(anchorLine) || !Number.isFinite(oldLastIndex)
    || !Number.isFinite(oldBirthIndex) || oldBirthIndex <= 0) return anchorLine;
  return anchorLine * (oldLastIndex / oldBirthIndex);
}
async function loadChainState() {
  if (storeConfigured()) {
    try {
      const all = await kvHashGetAll(CHAIN_KEY);
      const raw = all.state;
      if (raw) { const s = JSON.parse(raw); if (s && Number.isFinite(s.anchorLine)) return s; }
    } catch {}
  }
  return chainStateMem;
}
async function saveChainState(s) {
  chainStateMem = s;
  if (storeConfigured()) {
    try { await kvHashSet(CHAIN_KEY, { state: JSON.stringify(s) }); } catch {}
  }
}
// 回傳目前主線這一期的 anchorLine；若主線已換期，先用舊期最後一筆取樣把線接上。
export async function resolveChainAnchor(series) {
  let st = await loadChainState();
  if (!st || !st.code) {
    st = { code: series.code, anchorLine: 1 };
    await saveChainState(st);
    return st.anchorLine;
  }
  if (st.code === series.code) return st.anchorLine;
  const oldSeries = generateWeeklySeries(new Date()).find(x => x.code === st.code)
    || { code: st.code, kind: kindOfCode(st.code), listed: series.listed, expiry: series.expiry };
  const oldBaseline = await loadBaseline(oldSeries);
  const oldSamples = await loadSeriesSamples(oldSeries);
  const lastOld = oldSamples.at(-1);
  const anchorLine = oldBaseline && lastOld
    ? chainTransition(st.anchorLine, lastOld.i, oldBaseline.index)
    : st.anchorLine; // 舊期完全沒取樣到：線值原地接續，不編數字
  st = { code: series.code, anchorLine };
  await saveChainState(st);
  return anchorLine;
}

// 主線優先最新掛牌的一期；其報價來源抓不到時退回次新的一期（例如 F 系列
// 來源未通時先用 W 系列），並以 fallbackFrom 標示，不讓整個功能空白。
export async function resolveChainSeries(now = new Date()) {
  const live = liveSeries(now)
    .sort((a, b) => a.listed > b.listed ? -1 : a.listed < b.listed ? 1 : a.expiry > b.expiry ? -1 : 1);
  let main = null;
  for (const s of live) {
    const chain = await fetchWeeklyChain(s, now).catch(() => null);
    if (chain?.rows?.length) { main = { series: s, chain }; break; }
    if (!main) main = { series: s, chain: null };
  }
  if (!main) return null;
  const requested = live[0];
  return { ...main, fallbackFrom: main.series.code !== requested.code ? requested.code : null };
}

// 一次取樣：算主線指數並存檔（/api/sample 每分鐘呼叫；休盤不取，沿用台指時段）。
export async function sampleOptions({ now = new Date(), txfQuote = null } = {}) {
  if (!storeConfigured()) return { skipped: 'kv-not-configured' };
  // v89：先把已收盤但尚缺的每日指數 append 進長線歷史（失敗不擋取樣）。
  let histAppend = null;
  try { histAppend = await appendDailyHistory(now); } catch (e) { histAppend = { error: e.message }; }
  if (!isTxfTradingTime(now)) return { skipped: 'market-closed', histAppend };
  const resolved = await resolveChainSeries(now);
  if (!resolved) return { skipped: 'no-live-series' };
  const { series, chain } = resolved;
  let spot = txfQuote?.price;
  if (!Number.isFinite(spot)) {
    const r = await fetchTxfQuote().catch(() => null);
    spot = r?.quote?.price;
  }
  if (!Number.isFinite(spot) || spot <= 0) return { skipped: 'no-spot', series: series.code };
  if (!chain) return { skipped: 'no-chain', series: series.code };
  const atm = pickAtmStraddle(chain.rows, spot);
  if (!atm) return { skipped: 'no-atm-quotes', series: series.code, source: chain.source };
  const days = daysRemaining(series.expiry, now.getTime());
  const index = normalizedIndex(atm.straddle, spot, days);
  // v102：無種子的新系列先併入掛牌即時快照（前兩筆＋開盤），loadBaseline 會優先採用。
  let birthLiveRec = null;
  try {
    birthLiveRec = await captureBirthLiveQuote(series,
      { now, spot, atm, rows: chain.rows, source: chain.source });
  } catch {}
  let baseline = await loadBaseline(series);
  if (!baseline) baseline = await captureBaseline(series, { straddle: atm.straddle, spot, strike: atm.strike, index });
  // 鏈式拼接：本筆線值 = 換期錨 × 本期相對自己掛牌基準的倍數。
  const anchorLine = await resolveChainAnchor(series);
  const lineRatio = anchorLine * (index / baseline.index);
  const point = { i: index, s: atm.straddle, k: atm.strike, p: spot, cb: atm.callBasis, pb: atm.putBasis, l: lineRatio };
  await saveSamplePoint(series, now, point);
  return { series: series.code, index, changePct: indexChangePct(lineRatio, 1), histAppend,
    strike: atm.strike, straddle: atm.straddle, source: chain.source, baselineSource: baseline.source,
    ...(birthLiveRec ? { birthLive: { quotes: birthLiveRec.quote2 ? 2 : 1,
      final: !!birthLiveRec.quote2, catchUp: !!birthLiveRec.catchUp,
      hasOpen: birthLiveRec.openStraddle != null } } : {}),
    ...(resolved.fallbackFrom ? { fallbackFrom: resolved.fallbackFrom } : {}) };
}

// ---- 價差設定（推播與面板共用預設；裝置同步後以裝置設定為準）----
export const DEFAULT_OPT_SPREAD = { month: '202701', longStrike: 36000, shortStrike: 35000, target: 260,
  callLongStrike: null, callShortStrike: null, callTarget: null, enabled: true };
export function sanitizeOptSpread(c) {
  const d = DEFAULT_OPT_SPREAD;
  if (!c || typeof c !== 'object') return { ...d };
  const month = /^\d{6}$/.test(String(c.month || '')) ? String(c.month) : d.month;
  const pos = (v, fb) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fb;
  const posOrNull = v => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
  // v98：組數已移除（舊存量 qty 一律忽略）。Call 組合三欄齊全且合法才算有設定，
  // 任一空白／不合法整組視為未設定（null），不影響 Put 組合。
  const cl = posOrNull(c.callLongStrike), cs = posOrNull(c.callShortStrike), ct = posOrNull(c.callTarget);
  const callSet = cl != null && cs != null && ct != null;
  return {
    month,
    longStrike: pos(c.longStrike, d.longStrike),
    shortStrike: pos(c.shortStrike, d.shortStrike),
    target: pos(c.target, d.target),
    callLongStrike: callSet ? cl : null,
    callShortStrike: callSet ? cs : null,
    callTarget: callSet ? ct : null,
    enabled: c.enabled !== false,
  };
}

// ---- /api/options 快照：主線現況＋歷史＋百分位＋預期區間帶＋價差 ----
export async function liveOptSnapshot({ now = new Date(), spread = DEFAULT_OPT_SPREAD } = {}) {
  const cfg = sanitizeOptSpread(spread);
  const resolved = await resolveChainSeries(now);
  if (!resolved) return { ok: false, error: '目前沒有存續中的週選' };
  const { series, chain, fallbackFrom } = resolved;
  let spot = null;
  const rq = await fetchTxfQuote().catch(() => null);
  spot = rq?.quote?.price ?? null;
  const baseline = await loadBaseline(series);
  const anchorLine = await resolveChainAnchor(series);
  let current = null;
  if (chain && Number.isFinite(spot)) {
    const atm = pickAtmStraddle(chain.rows, spot);
    if (atm) {
      const days = daysRemaining(series.expiry, now.getTime());
      const index = normalizedIndex(atm.straddle, spot, days);
      current = { index, straddle: atm.straddle, strike: atm.strike, spot,
        callBasis: atm.callBasis, putBasis: atm.putBasis, days: Math.round(days * 100) / 100,
        // 主線顯示鏈式拼接後的連續變化 %（換期不歸零、不跳值）。
        changePct: baseline ? indexChangePct(anchorLine * (index / baseline.index), 1) : null };
    }
  }
  if (!current) {
    // 即時抓不到（休盤/夜盤無報價）退回最後一筆取樣，不編數字。
    const samples = await loadSeriesSamples(series);
    const last = samples.at(-1);
    if (last) current = { index: last.i, straddle: last.s, strike: last.k, spot: last.p,
      changePct: last.l != null ? indexChangePct(last.l, 1)
        : baseline ? indexChangePct(last.i, baseline.index) : null,
      stale: true, at: new Date(last.t).toISOString() };
  }
  // 主線歷史：合併近 21 天內各期取樣（取樣當下誰是主線就記誰），
  // 每筆已存鏈式線值 l，跨期直接連成一條連續線；舊筆無 l 時退回該期自身變化 %。
  const history = [];
  {
    const today = taipeiDateStr(now);
    const recent = generateWeeklySeries(now)
      .filter(s => s.listed <= today && s.listed >= addDaysStr(today, -21));
    for (const s of recent) {
      const b = await loadBaseline(s);
      const ss = await loadSeriesSamples(s);
      for (const x of ss) {
        const ratio = x.l != null ? x.l : (b ? x.i / b.index : null);
        if (ratio == null) continue;
        history.push({ t: new Date(x.t).toISOString(),
          changePct: Math.round(indexChangePct(ratio, 1) * 100) / 100 });
      }
    }
    history.sort((a, b) => a.t < b.t ? -1 : 1);
    // 同一分鐘若有兩期取樣（換期交界），只留較晚掛牌的那筆，線不重疊。
    for (let i = history.length - 1; i > 0; i--) {
      if (history[i].t === history[i - 1].t) history.splice(i - 1, 1);
    }
  }
  // v88 的 lineage 百分位保留為小字參考（percentileLegacy）：只跟同系列掛牌
  // 樣本比（W 對 W、F 對 F）。卡片大數字改用每日歷史版（見下方 dailyHist）。
  const pool = await percentilePool(series.kind);
  const pct = current ? percentileOf(current.index, pool) : null;
  // ---- v89 每日歷史長線：水位百分位（每日分母）＋趨勢＋掛牌點連線 ----
  const dailyHistRows = await loadDailyHistory();
  const dailyVals = dailyHistRows.map(x => x.index);
  const levels = percentileLevels(dailyVals);
  const lastDaily = dailyHistRows.at(-1) || null;
  const dailyPct = lastDaily ? percentileOf(lastDaily.index, dailyVals) : null;
  const trend = ivTrend(dailyVals);
  // 即時估計：目前主線鏈值 × 同尺校正因子 → 每日鏈尺度，再對每日池算百分位。
  // 口徑是成交/中間價估計，不混進收盤分母，只另外小字顯示。
  let liveEst = null;
  if (current && !current.stale && baseline) {
    const scale = await dailyScaleFactor();
    if (scale) {
      const lv = anchorLine * (current.index / baseline.index) * scale;
      const lp = percentileOf(lv, dailyVals);
      if (lp) liveEst = { index: lv, pct: lp.pct };
    }
  }
  // 掛牌點連線：種子 89 期；種子之後的新一期若已有 KV 掛牌基準也補上。
  const extraSeeds = [];
  if (!OPT_SEED_BY_CODE[series.code] && !OPT_BIRTH_SEED.some(s => s.code === series.code) && baseline) {
    extraSeeds.push({ code: series.code, kind: series.kind, listed: series.listed,
      expiry: series.expiry, birthIndex: baseline.index });
  }
  const birthLine = buildBirthLine(dailyHistRows, extraSeeds);
  const dailyHist = {
    points: dailyHistRows, // v95：全量回傳，前端以近三個月／近一年切換顯示範圍
    levels,
    current: lastDaily && dailyPct ? { date: lastDaily.date, index: lastDaily.index,
      pct: dailyPct.pct, samples: dailyVals.length, basis: lastDaily.basis } : null,
    live: liveEst,
    trend,
    birthLine,
  };
  let spreadOut = null, spreadCallOut = null;
  const mChain = await fetchMonthlyChain(cfg.month, now).catch(() => null);
  if (mChain) {
    const q = spreadQuotes(mChain.rows, cfg.longStrike, cfg.shortStrike);
    if (q) spreadOut = { ...cfg, ...q, source: mChain.source,
      inRange: q.mid != null ? q.mid <= cfg.target : null };
    // v98 Call 組合：有設定才算報價，未設定回 null（前端不顯示）。
    if (cfg.callLongStrike != null) {
      const qc = spreadQuotes(mChain.rows, cfg.callLongStrike, cfg.callShortStrike, 'call');
      if (qc) spreadCallOut = { month: cfg.month, longStrike: cfg.callLongStrike,
        shortStrike: cfg.callShortStrike, target: cfg.callTarget, ...qc, source: mChain.source,
        inRange: qc.mid != null ? qc.mid <= cfg.callTarget : null };
    }
  }
  return {
    ok: true, updatedAt: now.toISOString(),
    series: { code: series.code, kind: series.kind, listed: series.listed, expiry: series.expiry },
    baseline: baseline ? { straddle: baseline.straddle, spot: baseline.spot, strike: baseline.strike,
      index: baseline.index, source: baseline.source, sourceKind: baseline.sourceKind || null,
      ...(baseline.sourceKind === 'live'
        ? { provisional: !!baseline.provisional, catchUp: !!baseline.catchUp } : {}) } : null,
    current, history,
    // 大數字百分位＝每日歷史版（分母 238 筆每日收盤，2026-01 起）；取不到每日版才退回 lineage 版。
    percentile: dailyPct ? { value: dailyPct.pct, samples: dailyVals.length,
        level: levelText(dailyPct.pct), kind: null, basis: 'daily' }
      : pct ? { value: pct.pct, samples: pct.n, level: levelText(pct.pct), kind: series.kind } : null,
    percentileLegacy: pct ? { value: pct.pct, samples: pct.n, kind: series.kind } : null,
    dailyHist,
    band: baseline ? { high: baseline.spot + baseline.straddle, low: baseline.spot - baseline.straddle,
      expiry: series.expiry, listed: series.listed } : null,
    spread: spreadOut,
    spreadCall: spreadCallOut,
    source: chain?.source || null,
    fallbackFrom,
    sourceNote: fallbackFrom
      ? `${/W/.test(fallbackFrom) ? '週三' : '週五'}系列 ${fallbackFrom.slice(-2)} 報價未通，主線暫用${series.kind === 'W' ? '週三' : '週五'}系列。`
      : null,
  };
}
