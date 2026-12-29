import { json, fail, smaPayload } from './_shared.js';

// 比特幣永續（v84 新增）：OKX BTC-USDT-SWAP 5 分鐘 K 為主來源（公開 API、
// 即時無延遲、雲端可通）；OKX 失敗時 fallback Binance 現貨公開資料
// （data-api.binance.vision，現貨與永續價差通常只有幾個基點）。
// 注意：Binance 合約 fapi 與 Bybit 自雲端 IP 被地區封鎖，不可用。
// BTC 24/7 交易，沒有休市 closed 狀態；交易所維護等長時間無新 K 時，
// 最後一根 K 會自然變舊，前端以「資料過舊」處理、不判斷訊號（比照既有邏輯）。
// OKX candles 回傳最新在前、欄位 [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]；
// Binance klines 回傳舊到新、欄位 [openTime, o, h, l, c, vol, closeTime, ...]。
// 兩邊都正規化成 rows { t: epoch 秒, v: 收盤, o, h, l }（舊到新）。

export function parseOkxCandles(j) {
  if (j?.code !== '0' || !Array.isArray(j?.data)) throw new Error('OKX 沒有回傳 K 線');
  const rows = j.data.map(r => ({
    t: Math.floor(Number(r[0]) / 1000),
    o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), v: Number(r[4]),
  })).filter(x => Number.isFinite(x.t) && Number.isFinite(x.v) && x.v > 0);
  rows.sort((a, b) => a.t - b.t);
  if (!rows.length) throw new Error('OKX K 線沒有有效資料');
  return rows;
}

export function parseBinanceKlines(j) {
  if (!Array.isArray(j)) throw new Error('Binance 沒有回傳 K 線');
  const rows = j.map(r => ({
    t: Math.floor(Number(r[0]) / 1000),
    o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), v: Number(r[4]),
  })).filter(x => Number.isFinite(x.t) && Number.isFinite(x.v) && x.v > 0);
  rows.sort((a, b) => a.t - b.t);
  if (!rows.length) throw new Error('Binance K 線沒有有效資料');
  return rows;
}

async function fetchOkxPage(path, params) {
  const r = await fetch(`https://www.okx.com/api/v5/market/${path}?${params}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 SMA266Monitor/1.0' },
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`OKX HTTP ${r.status}`);
  return parseOkxCandles(await r.json());
}

async function fetchOkx() {
  // 最新 300 根（即時）＋ history-candles 分頁往回補到約 1200 根（4 天以上），
  // Pivot 收縮（需 4 個交易日）與翻亞當長回望才算得出來；分頁失敗就用已抓到的，
  // 至少 300 根時 SMA266 與時間劇本（亞盤框/EMA/FVG）照常運作。
  let rows = await fetchOkxPage('candles', 'instId=BTC-USDT-SWAP&bar=5m&limit=300');
  const seen = new Set(rows.map(x => x.t));
  for (let page = 0; page < 3 && rows.length < 1200; page++) {
    const oldestMs = Math.min(...rows.map(x => x.t)) * 1000;
    let older;
    try {
      older = await fetchOkxPage('history-candles',
        `instId=BTC-USDT-SWAP&bar=5m&limit=300&after=${oldestMs}`);
    } catch { break; }
    const fresh = older.filter(x => !seen.has(x.t));
    if (!fresh.length) break;
    for (const x of fresh) seen.add(x.t);
    rows = [...fresh, ...rows].sort((a, b) => a.t - b.t);
  }
  return { rows, source: 'OKX BTC-USDT-SWAP（即時）' };
}

async function fetchBinanceSpot() {
  const url = 'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=5m&limit=1000';
  const r = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 SMA266Monitor/1.0' },
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`Binance HTTP ${r.status}`);
  return { rows: parseBinanceKlines(await r.json()), source: 'Binance 現貨 BTCUSDT（即時，OKX 備援）' };
}

// 缺段守門（比照那指 findBarGap）：最近 267 根內相鄰 K 間隔 >15 分鐘
// 又不是整點小時邊界的正常連續（5 分 K 正常間隔 300 秒），視為資料缺段。
// BTC 24/7 連續交易，沒有排定休市缺口可放行，任何大缺口都是真缺段。
export function findBtcBarGap(rows) {
  const window = (rows || []).slice(-267);
  for (let i = 1; i < window.length; i++) {
    const gapSec = window[i].t - window[i - 1].t;
    if (gapSec > 900) {
      return { from: window[i - 1].t, to: window[i].t, minutes: Math.round(gapSec / 60) };
    }
  }
  return null;
}

// 推播伺服器共用：抓 BTC 5 分 K 列與來源資訊。
export async function fetchBtcRows() {
  const attempts = [];
  for (const [name, fn] of [['OKX', fetchOkx], ['BinanceVision', fetchBinanceSpot]]) {
    try {
      const { rows, source } = await fn();
      attempts.push({ source: name, ok: true, bars: rows.length });
      const gap = findBtcBarGap(rows);
      return { rows, attempts, source, dataQuality: gap ? 'gap' : 'ok', gap };
    } catch (e) {
      attempts.push({ source: name, ok: false, error: e.message });
    }
  }
  return { rows: null, attempts, source: null, dataQuality: 'error', gap: null };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: '僅支援 GET' });
  const debug = /[?&]debug=1/.test(req.url || '');
  const { rows, attempts, source, dataQuality, gap } = await fetchBtcRows();
  if (!rows) {
    return fail(res, `BTC 報價取得失敗：${attempts.map(a => `${a.source}：${a.error}`).join('；')}`,
      debug ? { debug: attempts } : {});
  }
  const sliced = rows.slice(-1200);
  const last = sliced.at(-1);
  const quoteTime = new Date(last.t * 1000).toISOString();
  const status = dataQuality === 'gap' ? 'gap' : sliced.length < 267 ? 'insufficient' : 'ok';
  const extra = {
    smaStatus: status, marketClosed: false,
    contract: 'BTCUSDT 永續', source,
    barTimes: sliced.map(x => new Date(x.t * 1000).toISOString()),
    barHighs: sliced.map(x => x.h ?? null),
    barLows: sliced.map(x => x.l ?? null),
    barOpens: sliced.map(x => x.o ?? null),
    filledBarTimes: [], filledCount: dataQuality === 'gap' ? 999 : 0,
    dataQuality, dataGap: gap,
    sourceNote: dataQuality === 'gap' ? '5分K缺段，暫停判斷' : null,
    ...(debug ? { debug: attempts } : {}),
  };
  if (sliced.length < 267 || dataQuality === 'gap') {
    return json(res, 200, {
      symbol: 'BTC', price: Number(last.v), quoteTime,
      closes: sliced.map(x => Number(x.v)),
      smaStatus: status,
      delayMin: Math.max(0, (Date.now() - new Date(quoteTime).getTime()) / 60000), ...extra,
    });
  }
  return json(res, 200, smaPayload('BTC', sliced.map(x => Number(x.v)), quoteTime, Number(last.v), extra));
}
