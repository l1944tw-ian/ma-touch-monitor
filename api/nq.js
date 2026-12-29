import { json, fail, smaPayload, chicagoParts, isNqSessionBucket, isCmeTradingDay, cmeDayType } from './_shared.js';

export { isCmeTradingDay, isNqSessionBucket, cmeDayType };

// 那指期貨季月合約（3/6/9/12 月）自動換月：明確指定月份合約（Yahoo 代碼如 NQZ26.CME），
// 不用連續合約 NQ=F——它結算前就提前換月，價格與近月差約 270 點（2026-12-15 假訊號教訓）。
// 結算日為合約月第三個週五；到期合約結算日芝加哥時間 08:30 停止交易
// （2026-12-18 NQZ6 實測，台灣時間 22:30），故 08:30 起切換到下一季月，
// 例如 NQZ6 於 2026-12-18 結算，之後自動改盯 NQH7（2027/03，Yahoo NQH27.CME）。
// 免費 CME 行情約延遲 10 分鐘，須標示。
const QUARTER = [[3, 'H'], [6, 'M'], [9, 'U'], [12, 'Z']];

function thirdFriday(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=日
  return 1 + ((5 - first + 7) % 7) + 14;
}

// 回傳 { code: 'NQZ6', yahoo: 'NQZ26.CME', settle: '2026-12-18' }
export function nqContract(now = new Date()) {
  const env = process.env.NQ_CONTRACT; // 手動覆寫，如 NQH27
  if (env && /^NQ[HMUZ]\d{2}$/.test(env)) {
    return { code: env.slice(0, 4) + env.slice(-1), yahoo: `${env}.CME`, settle: null };
  }
  const v = chicagoParts(now);
  const key = (y, m, d, h, mi) => (((y * 100 + m) * 100 + d) * 100 + h) * 100 + mi;
  const nowKey = key(v.year, v.month, v.day, v.hour, v.minute);
  for (let year = v.year - 1; year <= v.year + 1; year++) {
    for (const [month, letter] of QUARTER) {
      const day = thirdFriday(year, month);
      // 結算日 08:30 芝加哥時間（到期合約停止交易）起切換下一季月
      if (nowKey < key(year, month, day, 8, 30)) {
        const yy = String(year).slice(-2);
        return {
          code: `NQ${letter}${yy.slice(-1)}`,
          yahoo: `NQ${letter}${yy}.CME`,
          settle: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        };
      }
    }
  }
  throw new Error('無法判斷那指合約月份');
}

async function fetchNq(host, yahooSymbol, interval = '5m') {
  const url = `https://${host}/v8/finance/chart/${yahooSymbol}?interval=${interval}&range=5d`;
  const r = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 SMA266Monitor/1.0' },
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`${host} HTTP ${r.status}`);
  const j = await r.json();
  const q = j?.chart?.result?.[0];
  if (!q) throw new Error(j?.chart?.error?.description || 'Yahoo 沒有回傳 NQ 行情');
  const ts = q.timestamp || [], quote = q.indicators?.quote?.[0] || {};
  const vals = quote.close || [];
  const rows = ts.map((t, i) => ({ t, v: vals[i],
      o: quote.open?.[i] ?? vals[i], h: quote.high?.[i] ?? vals[i],
      l: quote.low?.[i] ?? vals[i] }))
    .filter(x => x.v != null && Number.isFinite(Number(x.v)));
  if (rows.length === 0) throw new Error('Yahoo NQ 沒有有效 5 分 K');
  return rows;
}

// Yahoo 偶爾整段漏掉 5 分 K，均線會被錯誤的 K 棒算歪並發假訊號。
// ---- v87：缺口判定改用 CME 日曆模型（_shared.js 的 isNqSessionBucket）----
// v79 的「17:00 重開形狀放行」與 v83 的「節日形狀缺口放行＋聖誕/新年 closed
// 視窗」都是看缺口長相猜休市，遇到沒見過的形狀就誤判（中午 halt 日的
// 12:00→17:00 缺口、Good Friday 短時段、2027 補休形狀），已全數移除，
// 改由日曆模型單一判定（模型細節與 feed 實測依據見 _shared.js）：
// 缺口兩端之間若不存在「本應有 K 棒」的 session bucket，就是排定休市放行；
// 盤中真缺段因為中間塞滿 session bucket，照舊擋下，門檻沒有放寬。
// 容忍額度（feed 實測）：提早收盤日 feed 最後一根常比官方收盤早約 15 分鐘
// （12:15 收盤只到 12:00 那根）→ 同一段尾端缺 ≤2 根放行；重開首根 Yahoo
// 常標 17:05/17:10 → 下一段開頭缺 ≤3 根放行；兩段之間還夾著其他 session
// 段落、或同段缺超過容忍，就是真缺段。
function lastSessionBucketAtOrBefore(tSec) {
  let t = tSec;
  for (let i = 0; i < 400 && !isNqSessionBucket(t * 1000); i++) t -= 300;
  return t;
}
function segmentEndExclusive(tSec) {
  let t = lastSessionBucketAtOrBefore(tSec);
  while (isNqSessionBucket((t + 300) * 1000)) t += 300;
  return t + 300;
}
function segmentStart(tSec) {
  let t = tSec;
  while (isNqSessionBucket((t - 300) * 1000)) t -= 300;
  return t;
}
export function isScheduledClosureGap(fromT, toT) {
  const mid = [];
  for (let t = fromT + 300; t < toT; t += 300) {
    if (isNqSessionBucket(t * 1000)) mid.push(t);
  }
  if (!mid.length) return true;
  const endFrom = segmentEndExclusive(fromT);
  const tail = mid.filter(t => t < endFrom);
  if (tail.length > 2) return false; // 同一段內缺超過尾端容忍 = 盤中真缺段
  const rest = mid.filter(t => t >= endFrom);
  if (!rest.length) return true;
  if (rest[0] < segmentStart(toT)) return false; // 中間還夾著另一整段交易時段
  return rest.length <= 3; // 重開首根標示較晚的容忍
}
export function findBarGap(rows) {
  const window = (rows || []).slice(-267);
  for (let i = 1; i < window.length; i++) {
    const gapSec = window[i].t - window[i - 1].t;
    if (gapSec <= 900) continue;
    if (!isScheduledClosureGap(window[i - 1].t, window[i].t)) {
      return { from: window[i - 1].t, to: window[i].t, minutes: Math.round(gapSec / 60) };
    }
  }
  return null;
}
// 休市判定同樣改由日曆模型：目前這根 5 分桶不在交易時段內就是休市
//（含每日 16:00–17:00 休市、週末、全日休市、節日視窗外）。
export function isNqMarketClosed(now = new Date()) {
  const bucket = Math.floor(now.getTime() / 300000) * 300000;
  return !isNqSessionBucket(bucket);
}
// 狀態優先序：真缺段（gap）永遠先擋，不會因為休市就放行假均線；
// 資料不足次之；其餘在 CME 交易時段外回 closed（顯示上一盤收盤），時段內 ok。
// 例外：日曆說休市、但最新 K 棒 ≤20 分鐘新（feed 實際仍在出 K，例如中午
// halt 日清晨 CME 照常連續交易時），以資料新鮮度為準回 ok，不要把活著的
// 盤面標成休市；真正的休市期間最後一根 K 都是數小時前，不受影響。
export function resolveNqSmaStatus({ dataQuality, rowsCount, now = new Date(), quoteTime = null } = {}) {
  if (dataQuality === 'gap') return 'gap';
  if (!rowsCount || rowsCount < 267) return 'insufficient';
  if (!isNqMarketClosed(now)) return 'ok';
  if (quoteTime && now.getTime() - new Date(quoteTime).getTime() <= 20 * 60000) return 'ok';
  return 'closed';
}

export function aggregate1mTo5m(rows) {
  const byBucket = new Map();
  for (const r of rows || []) {
    const b = Math.floor(r.t / 300) * 300;
    const prev = byBucket.get(b);
    if (prev) {
      prev.v = r.v;
      prev.h = Math.max(prev.h ?? r.v, r.h ?? r.v);
      prev.l = Math.min(prev.l ?? r.v, r.l ?? r.v);
    } else byBucket.set(b, { t: b, v: r.v, o: r.o ?? r.v, h: r.h ?? r.v, l: r.l ?? r.v });
  }
  return [...byBucket.values()].sort((a, b) => a.t - b.t);
}

// 推播伺服器判斷共用：抓 NQ 5 分 K 列（t=epoch 秒, v=收盤）。
// 5 分 K 有異常缺段時，自動改用 1 分 K 合成 5 分 K；兩邊都有缺段就標記 gap，
// 上層只顯示價格、不判斷訊號，絕不拿歪掉的均線發假訊號。
export async function fetchNqRows(now = new Date()) {
  const contract = nqContract(now);
  const attempts = [];
  let gapRows = null, gap = null;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const rows = await fetchNq(host, contract.yahoo, '5m');
      attempts.push({ source: host, ok: true, bars: rows.length });
      gap = findBarGap(rows);
      if (!gap) return { rows, attempts, contract, dataQuality: 'ok', gap: null };
      gapRows = rows;
      break;
    } catch (e) {
      attempts.push({ source: host, ok: false, error: e.message });
    }
  }
  if (!gapRows) return { rows: null, attempts, contract, dataQuality: 'error', gap: null };
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const oneMin = await fetchNq(host, contract.yahoo, '1m');
      const agg = aggregate1mTo5m(oneMin);
      attempts.push({ source: `${host}:1m`, ok: true, bars: agg.length });
      if (agg.length >= 267 && !findBarGap(agg)) {
        return { rows: agg, attempts, contract, dataQuality: 'fallback_1m', gap,
          quoteTime: new Date(oneMin.at(-1).t * 1000).toISOString() };
      }
    } catch (e) {
      attempts.push({ source: `${host}:1m`, ok: false, error: e.message });
    }
  }
  return { rows: gapRows, attempts, contract, dataQuality: 'gap', gap };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: '僅支援 GET' });
  const debug = /[?&]debug=1/.test(req.url || '');
  const { rows, attempts, contract, dataQuality, gap, quoteTime: fallbackQuoteTime } = await fetchNqRows();
  if (!rows) {
    return fail(res, `NQ 報價取得失敗：${attempts.map(a => `${a.source}：${a.error}`).join('；')}`,
      debug ? { debug: attempts } : {});
  }
  const sliced = rows.slice(-1200); // 1200 根供 Pivot 收縮判斷需 4 個交易日
  const last = sliced.at(-1);
  const quoteTime = fallbackQuoteTime || new Date(last.t * 1000).toISOString();
  const status = resolveNqSmaStatus({ dataQuality, rowsCount: sliced.length, quoteTime });
  const extra = {
    smaStatus: status, marketClosed: status === 'closed',
    contract: contract.code, settleDate: contract.settle, source: 'Yahoo Finance（CME 免費行情，約延遲 10 分鐘）',
    barTimes: sliced.map(x => new Date(x.t * 1000).toISOString()),
    barHighs: sliced.map(x => x.h ?? null),
    barLows: sliced.map(x => x.l ?? null),
    barOpens: sliced.map(x => x.o ?? null), // Yahoo 真 OHLC 開盤，供翻亞當貼近手算
    filledBarTimes: [], filledCount: dataQuality === 'gap' ? 999 : 0,
    dataQuality, dataGap: gap,
    sourceNote: dataQuality === 'fallback_1m' ? '5分K缺段，已用1分K合成' : dataQuality === 'gap' ? '5分K缺段，暫停判斷' : null,
    ...(debug ? { debug: attempts } : {}),
  };
  if (sliced.length < 267 || dataQuality === 'gap') {
    return json(res, 200, {
      symbol: 'NQ', price: Number(last.v), quoteTime,
      closes: sliced.map(x => Number(x.v)),
      smaStatus: status,
      delayMin: Math.max(0, (Date.now() - new Date(quoteTime).getTime()) / 60000), ...extra,
    });
  }
  return json(res, 200, smaPayload('NQ', sliced.map(x => Number(x.v)), quoteTime, Number(last.v), extra));
}
