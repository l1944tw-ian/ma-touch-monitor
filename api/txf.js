import { json, fail, smaPayload, isTxfTradingTime, isTxfSessionBucket, isTxfTradingDay, taipeiParts } from './_shared.js';
import { loadSamples, loadSampleBars, saveSample, loadBars, loadBarsOhlc, saveBars, storeConfigured, getPubStopped } from './_store.js';

// 台指期近月合約與 Yahoo 代碼。
// Yahoo 代碼格式：WTX + 月份字母 + 年份末碼，例如 2026/12 = WTXZ6、2027/01 = WTXF7。
// （舊版少了 X，變成 WTZ6，Yahoo 直接回 404，這是取價永遠失敗的主因。）
const MONTH_CODE = ['F', 'G', 'H', 'J', 'K', 'M', 'N', 'Q', 'U', 'V', 'X', 'Z'];

export function thirdWednesday(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (3 - first.getUTCDay() + 7) % 7; // 週三 = 3
  return 1 + offset + 14;
}

export function nearContract(now = new Date()) {
  const envContract = process.env.TXF_CONTRACT;
  if (envContract && /^\d{6}$/.test(envContract)) return envContract;
  const v = taipeiParts(now);
  let { year, month } = v;
  const settleDay = thirdWednesday(year, month);
  const mins = v.hour * 60 + v.minute;
  // 結算日（每月第三個週三）日盤結束後，近月切換到下一個月。
  if (v.day > settleDay || (v.day === settleDay && mins >= 825)) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  return `${year}${String(month).padStart(2, '0')}`;
}

export function yahooSymbol(contract) {
  if (process.env.TXF_YAHOO_SYMBOL) return process.env.TXF_YAHOO_SYMBOL;
  const year = Number(contract.slice(0, 4));
  const month = Number(contract.slice(4, 6));
  return `WTX${MONTH_CODE[month - 1]}${String(year).slice(-1)}`;
}

// Yahoo 奇摩期貨頁是 SSR，報價藏在內嵌 JSON 的 QuoteFundamental.quote.data 裡：
// price.raw（字串）、regularMarketTime（ISO UTC）、symbol 必須等於目標合約。
// 頁面上還有相關商品（其他月份合約）的 price，絕對不能抓頁面上第一個 price。
// （舊版找 regularMarketPrice / 數字型 regularMarketTime，頁面上根本沒有，永遠解析失敗。）
export function parseYahooQuote(html, symbol) {
  const idx = html.indexOf('"QuoteFundamental"');
  if (idx < 0) return null;
  const chunk = html.slice(idx, idx + 30000);
  const sym = chunk.match(/"symbol"\s*:\s*"([^"]+)"/);
  if (!sym || sym[1] !== symbol) return null;
  const priceMatch = chunk.match(/"price"\s*:\s*\{\s*"raw"\s*:\s*"?([0-9.]+)"?/);
  const timeMatch = chunk.match(/"regularMarketTime"\s*:\s*"([^"]+)"/);
  if (!priceMatch || !timeMatch) return null;
  const price = Number(priceMatch[1]);
  const quoteTime = new Date(timeMatch[1]);
  if (!Number.isFinite(price) || price <= 0 || Number.isNaN(quoteTime.getTime())) return null;
  const delayed = chunk.match(/"exchangeDataDelayedBy"\s*:\s*([0-9.]+)/);
  return { price, quoteTime: quoteTime.toISOString(), delayedBy: delayed ? Number(delayed[1]) : null };
}

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  'Accept-Language': 'zh-TW,zh;q=0.9',
};

async function fetchYahooQuote(symbol) {
  const r = await fetch(`https://tw.stock.yahoo.com/future/${symbol}`, {
    headers: HEADERS, signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`Yahoo 報價頁 HTTP ${r.status}`);
  const quote = parseYahooQuote(await r.text(), symbol);
  if (!quote) throw new Error(`Yahoo 頁面找不到 ${symbol} 的 QuoteFundamental 報價`);
  return { ...quote, source: 'Yahoo奇摩股市' };
}

// TradingView 明確月份合約代碼：TAIFEX:TXF + 月份字母 + 西元年，
// 例如 2027/01 = TAIFEX:TXFF2027。連續合約 TXF1! 在結算換月後
// 曾回傳舊值 36,114（2026-12-16 休盤實查，1 月實際收 36,915），不可用。
export function tradingViewSymbol(contract) {
  const year = contract.slice(0, 4);
  const month = Number(contract.slice(4, 6));
  return `TAIFEX:TXF${MONTH_CODE[month - 1]}${year}`;
}

// TradingView scanner 免費行情約延遲 15 分鐘，且不提供 quoteTime。
// 只能當備援並標示延遲，不能拒絕它、也不能假裝即時。
async function fetchTradingViewQuote(contract) {
  const url = 'https://scanner.tradingview.com/symbol?symbol='
    + encodeURIComponent(tradingViewSymbol(contract)) + '&fields=close%2Cchange%2Cvolume';
  const r = await fetch(url, {
    headers: { ...HEADERS, Origin: 'https://www.tradingview.com' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`TradingView HTTP ${r.status}`);
  const j = await r.json();
  const price = Number(j?.close);
  if (!Number.isFinite(price) || price <= 0) throw new Error('TradingView 沒有回傳 close');
  return { price, quoteTime: new Date().toISOString(), source: 'TradingView（延遲行情）', delayMin: 15 };
}

// ---- 期交所逐筆檔 -> 5 分 K ----
// Daily_YYYY_MM_DD.zip 含前一交易日夜盤 + 當日日盤，約當日 16:35 後公布。
// 注意：未公布的檔案（今天還沒公布、週末、假日）請求會長時間無回應而不是快速 404，
// 所以必須跳過週末與未公布的今天、平行下載、設短 timeout，並快取已解析結果。
// （舊版依序下載最近 7 天含週末，每個 timeout 15 秒，必然超過 Vercel 30 秒上限。）
const fileCache = new Map(); // `${contract}:${fileDate}` -> { bars, at, ok }
const sampleCache = new Map(); // bucketEpochMs -> price（warm instance 內累積的當盤取樣）

function candidateFileDates(now = new Date()) {
  const v = taipeiParts(now);
  const out = [];
  // 往回找 21 天湊滿 4 個交易日檔案：春節連假長達 9 天以上，只看 14 天會湊不滿。
  for (let back = 0; back < 21 && out.length < 4; back++) {
    const d = new Date(Date.UTC(v.year, v.month - 1, v.day - back));
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, dd = d.getUTCDate();
    if (!isTxfTradingDay(y, m, dd)) continue; // 週末/休市日沒有檔案，不要浪費下載額度與 timeout
    if (back === 0 && v.hour * 60 + v.minute < 16 * 60 + 30) continue; // 今天的檔案尚未公布
    out.push(`${y}_${String(m).padStart(2, '0')}_${String(dd).padStart(2, '0')}`);
  }
  return out;
}

async function fetchTickFile(fileDate, contract) {
  const key = `${contract}:${fileDate}`;
  const cached = fileCache.get(key);
  if (cached && (cached.ok || Date.now() - cached.at < 2 * 60000)) return cached.bars;
  try {
    const url = `https://www.taifex.com.tw/file/taifex/Dailydownload/DailydownloadCSV/Daily_${fileDate}.zip`;
    const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(7000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 10000) throw new Error('檔案過小，可能尚未公布');
    const { unzipSync } = await import('fflate');
    const files = unzipSync(new Uint8Array(buf));
    const csv = Object.values(files).find(x => x.length > 0);
    if (!csv) throw new Error('ZIP 內沒有 CSV');
    // 需要的欄位（日期/商品/月份/時間/價格）都是 ASCII，用 latin1 解碼即可，
    // 不必載入 iconv-lite 處理 Big5 表頭。
    const content = Buffer.from(csv).toString('latin1');
    const bars = new Map();
    for (const line of content.split('\n')) {
      if (!line.includes(',TX')) continue;
      const a = line.split(',');
      if (a.length < 5 || a[1].trim() !== 'TX' || a[2].trim() !== contract) continue; // 精確月份，排除價差單
      const date = a[0].trim(), time = a[3].trim().padStart(6, '0'), price = Number(a[4]);
      if (!/^\d{8}$/.test(date) || !Number.isFinite(price)) continue;
      let mins = Number(time.slice(0, 2)) * 60 + Number(time.slice(2, 4));
      if (mins === 825 || mins === 300) mins -= 5; // 13:45 / 05:00 收盤 tick 併入最後一根
      const bucket = Math.floor(mins / 5) * 5;
      const inSession = (bucket >= 525 && bucket <= 820) || bucket >= 900 || bucket <= 295;
      if (!inSession) continue;
      const t = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)),
        Math.floor(bucket / 60), bucket % 60) - 8 * 3600000; // 台北時間 -> epoch
      const prev = bars.get(t);
      bars.set(t, prev
        ? { ...prev, v: price, h: Math.max(prev.h, price), l: Math.min(prev.l, price) }
        : { v: price, o: price, h: price, l: price }); // 第一筆 tick＝真開盤，後續覆寫收盤、高低取極值
    }
    const sorted = [...bars.entries()].sort((x, y) => x[0] - y[0]).map(([t, b]) => ({ t, v: b.v, o: b.o, h: b.h, l: b.l }));
    fileCache.set(key, { bars: sorted, at: Date.now(), ok: true });
    return sorted;
  } catch (e) {
    fileCache.set(key, { bars: [], at: Date.now(), ok: false });
    throw new Error(`期交所 ${fileDate} 逐筆檔：${e.message}`);
  }
}

// 時段判斷已移到 _shared.js 的 isTxfSessionBucket（v86 起含期交所休市曆）：
// 排定休市不產生 K 棒、不計補值；盤中真缺段照舊計補值。

async function buildCloses(contract, quote, trading = true) {
  const dates = candidateFileDates();
  const errors = [];
  const byTime = new Map();
  const hlByTime = new Map();
  const openByTime = new Map();
  // 先墊上次成功的真實 K 棒快取：冷啟動 instance 下載逐筆檔逾時/被限流時，
  // 歷史不會突然縮水成「資料不足」。官方檔下載成功後覆蓋同 bucket。
  const cutoffBars = Date.now() - 5 * 86400000;
  for (const [t, b] of await loadBarsOhlc(contract)) if (t >= cutoffBars) {
    byTime.set(t, b.close);
    if (b.open != null) openByTime.set(t, b.open);
    if (b.high != null) hlByTime.set(t, { high: b.high, low: b.low });
  }
  // 依序由新到舊下載（平行下載大檔容易被期交所限流到全部 timeout），
  // 官方檔湊滿約 450 根就停（快取墊底不算，避免永遠不更新官方檔）；
  // warm instance 會快取已解析的檔案，之後的請求很快。
  const deadline = Date.now() + 20000;
  let official = 0;
  for (const d of dates) {
    if (official >= 450 || Date.now() > deadline) break;
    try {
      for (const b of await fetchTickFile(d, contract)) {
        byTime.set(b.t, b.v);
        if (b.o != null) openByTime.set(b.t, b.o);
        if (b.h != null) hlByTime.set(b.t, { high: b.h, low: b.l });
        official++;
      }
    } catch (e) {
      errors.push(e.message);
    }
  }
  // 當盤取樣補逐筆檔尚未公布的時段：先用持久儲存（/api/sample 每分鐘累積，
  // 夜盤關著頁面也照樣累積），再用本 instance 的暫存取樣。
  const cutoff = Date.now() - 5 * 86400000;
  for (const [t, b] of await loadSampleBars(contract)) {
    if (t >= cutoff && !byTime.has(t)) byTime.set(t, b.close);
    if (t >= cutoff && !hlByTime.has(t)) hlByTime.set(t, { high: b.high, low: b.low });
    if (t >= cutoff && !openByTime.has(t) && b.open != null) openByTime.set(t, b.open);
  }
  for (const [t, v] of sampleCache) {
    if (t < cutoff) { sampleCache.delete(t); continue; }
    if (!byTime.has(t)) byTime.set(t, v);
  }
  const quoteMs = new Date(quote.quoteTime).getTime();
  const currentBucket = Math.floor(quoteMs / 300000) * 300000;
  const live = isTxfTradingTime(new Date(quoteMs)) && Date.now() - quoteMs < 30 * 60000;
  if (live) {
    sampleCache.set(currentBucket, quote.price);
    // 順手把這根存進持久儲存；失敗不擋報價回應。
    saveSample(contract, currentBucket, quote.price).catch(() => {});
  }
  const series = buildSeries(byTime, quote, trading, hlByTime, openByTime);
  // 組得出完整均線（補值不多）就把這批真實 K 棒存回持久快取，
  // 下次冷啟動直接墊底。存失敗不擋報價回應。
  if (series.closes.length >= 267 && series.filledBarTimes.length <= 60) {
    const ohlc = new Map();
    for (const [t, o] of openByTime) {
      const hl = hlByTime.get(t);
      ohlc.set(t, { open: o, high: hl?.high, low: hl?.low });
    }
    saveBars(contract, byTime, ohlc).catch(() => {});
  }
  return { ...series, errors };
}

// 交易中把歷史 bars 延伸到報價所在的那根 K，未公布逐筆檔的時段
// 以補值呈現並計入 filledCount，不能停在舊 bars 假裝均線是新的。
// 中間休盤（extend=false）不取新值、不補值，序列停在最後一根真實 K。
export function buildSeries(byTimeInput, quote, extend = true, hlByTime = new Map(), openByTime = new Map()) {
  const byTime = new Map(byTimeInput);
  const quoteMs = new Date(quote.quoteTime).getTime();
  let currentBucket = Math.floor(quoteMs / 300000) * 300000;
  // 收盤 tick（13:45 / 05:00 台北時間）併入最後一根 K，與逐筆檔切法一致。
  const qd = new Date(currentBucket + 8 * 3600000);
  const qMins = qd.getUTCHours() * 60 + qd.getUTCMinutes();
  if (qMins === 825 || qMins === 300) currentBucket -= 300000;
  if (extend && isTxfSessionBucket(currentBucket)) byTime.set(currentBucket, quote.price);
  // 休盤時不延伸、不補值，但上一盤最後一根 K 已存在時，
  // 用收盤報價覆寫它（例如夜盤 04:55 那根的收盤價），
  // 休盤畫面顯示的圖表與均線才會是上一盤的最終結果。
  else if (!extend && byTime.has(currentBucket)) byTime.set(currentBucket, quote.price);
  if (byTime.size === 0) return { closes: [], barTimes: [], filledBarTimes: [], barHighs: [], barLows: [], barOpens: [] };
  const times = [...byTime.keys()].sort((a, b) => a - b);
  const end = extend ? Math.max(times.at(-1), currentBucket) : times.at(-1);
  // 視窗放寬到 16 天：春節連假可長達 9 天以上，只看 5 天會把連假前的真實 K 棒
  // 全部切掉、重開日湊不滿 267 根。逐筆檔本來就抓最近 4 個交易日（橫跨連假），
  // 視窗只需涵蓋它們；排定休市不產生 K 棒，視窗拉長不會灌進假 K。
  const start = Math.max(times[0], end - 16 * 86400000);
  // 只在實際交易時段內補值（週末/排定休市不產生假 K 棒），補值根數如實回報。
  const closes = [], barTimes = [], filledBarTimes = [], barHighs = [], barLows = [], barOpens = [];
  let last = null;
  for (const t of times) { if (t > start) break; last = byTime.get(t); }
  for (let t = start; t <= end; t += 300000) {
    if (byTime.has(t)) last = byTime.get(t);
    if (!isTxfSessionBucket(t)) continue;
    if (last == null) continue;
    closes.push(last);
    const hl = byTime.has(t) ? hlByTime.get(t) : null;
    barHighs.push(hl ? hl.high : null);
    barLows.push(hl ? hl.low : null);
    barOpens.push(byTime.has(t) && openByTime.has(t) ? openByTime.get(t) : null);
    barTimes.push(new Date(t).toISOString());
    if (!byTime.has(t)) filledBarTimes.push(new Date(t).toISOString());
  }
  // 清掉孤立的壞取樣：單根 K 暴衝 >400 點、下一根又回到原水準附近，
  // 是取價來源偶爾回傳舊價/錯價（2026-12-16 夜盤 01:30、03:30 出現 37,345
  // 假尖峰，把圖表拉歪、SMA 墊高約 10 點），不是真行情。
  // 以前一根收盤代替並計入補值；真的大跳空會延續到下一根，不受影響。
  for (let i = 1; i + 1 < closes.length; i++) {
    const prev = closes[i - 1], v = closes[i], next = closes[i + 1];
    if (Math.abs(v - prev) > 400 && Math.abs(v - next) > 400 && Math.abs(next - prev) <= 200) {
      closes[i] = prev;
      if (!filledBarTimes.includes(barTimes[i])) filledBarTimes.push(barTimes[i]);
    }
  }
  // 回傳 1200 根供 Pivot 收縮判斷（需 4 個交易日）；補值數仍只算最近 532 根，
  // 避免舊缺段讓均線判斷被誤擋。
  const slicedCloses = closes.slice(-1200);
  const slicedTimes = barTimes.slice(-1200);
  const timeSet = new Set(slicedTimes.slice(-532));
  return {
    closes: slicedCloses,
    barTimes: slicedTimes,
    barHighs: barHighs.slice(-1200),
    barLows: barLows.slice(-1200),
    barOpens: barOpens.slice(-1200),
    filledBarTimes: filledBarTimes.filter(t => timeSet.has(t)),
  };
}

export function nextContract(contract) {
  let year = Number(contract.slice(0, 4));
  let month = Number(contract.slice(4, 6)) + 1;
  if (month > 12) { month = 1; year += 1; }
  return `${year}${String(month).padStart(2, '0')}`;
}

// 取指定合約即時價（預設近月；Yahoo 為主、TradingView 明確月份延遲備援）。
// /api/sample 共用：近月與次月都取樣，換月當天新合約才有自己的 K 棒，
// 不必等逐筆檔公布（2026-12-16 換月缺段教訓：只取樣 12 月，1 月整段空白）。
export async function fetchTxfQuote(contract = nearContract()) {
  const symbol = yahooSymbol(contract);
  const attempts = [];
  let quote = null;
  for (const [name, fn] of [['Yahoo奇摩股市', () => fetchYahooQuote(symbol)], ['TradingView（延遲行情）', () => fetchTradingViewQuote(contract)]]) {
    try {
      quote = await fn();
      attempts.push({ source: name, ok: true, price: quote.price, quoteTime: quote.quoteTime });
      break;
    } catch (e) {
      attempts.push({ source: name, ok: false, error: e.message });
    }
  }
  return { contract, symbol, quote, attempts };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: '僅支援 GET' });
  const debug = /[?&]debug=1/.test(req.url || '');
  const { contract, symbol, quote, attempts } = await fetchTxfQuote();
  if (!quote) {
    return fail(res, `TXF 報價取得失敗：${attempts.map(a => `${a.source}：${a.error}`).join('；')}`,
      debug ? { contract, yahooSymbol: symbol, debug: attempts } : { contract, yahooSymbol: symbol });
  }
  const trading = isTxfTradingTime();
  const extra = {
    pubStopped: await getPubStopped().catch(() => false),
    contract, yahooSymbol: symbol, source: quote.source, marketClosed: !trading,
    ...(quote.delayMin != null ? { delayMin: quote.delayMin } : {}),
    ...(debug ? { debug: attempts, sampleStoreConfigured: storeConfigured() } : {}),
  };
  try {
    const { closes, barTimes, barHighs, barLows, barOpens, filledBarTimes, errors } = await buildCloses(contract, quote, trading);
    const filledCount = filledBarTimes.length;
    if (closes.length < 267) {
      // 價格拿到了就回價格，SMA 資料不足另外標示，不要整卡錯誤。
      return json(res, 200, {
        symbol: 'TXF', price: quote.price, quoteTime: quote.quoteTime,
        closes, barTimes, barHighs, barLows, barOpens, filledBarTimes, filledCount, smaStatus: trading ? 'insufficient' : 'closed',
        delayMin: quote.delayMin ?? Math.max(0, (Date.now() - new Date(quote.quoteTime).getTime()) / 60000),
        ...extra, ...(debug ? { historyErrors: errors } : {}),
      });
    }
    return json(res, 200, smaPayload('TXF', closes, quote.quoteTime, quote.price, {
      ...extra, barTimes, barHighs, barLows, barOpens, filledBarTimes, filledCount,
      // 補值超過約一盤半（>240 根）代表歷史檔缺口太大，均線已不可參考，只回價格。
      smaStatus: !trading ? 'closed' : filledCount > 240 ? 'insufficient' : filledCount > 60 ? 'filled' : 'ok',
      ...(debug ? { historyErrors: errors } : {}),
    }));
  } catch (e) {
    return json(res, 200, {
      symbol: 'TXF', price: quote.price, quoteTime: quote.quoteTime,
      closes: [], barTimes: [], filledBarTimes: [], filledCount: 0, smaStatus: 'insufficient',
      delayMin: quote.delayMin ?? Math.max(0, (Date.now() - new Date(quote.quoteTime).getTime()) / 60000),
      ...extra, ...(debug ? { historyErrors: [e.message] } : {}),
    });
  }
}
