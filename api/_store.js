// 每分鐘取樣的持久儲存（Upstash Redis / Vercel KV，REST API，免加相依套件）。
//
// 為什麼需要它：期交所逐筆檔約當日 16:35 才公布，當盤（尤其夜盤）的
// 5 分 K 歷史在免費來源裡不存在，只能靠伺服器每分鐘取樣累積。
// Vercel function 的記憶體是暫時的（instance 回收就沒了），
// 取樣必須存到外部儲存，隔天白天打開網站才有均線。
//
// 設定：在 Vercel 專案的 Storage 建立 KV（Upstash Redis）並連結專案，
// 環境變數 KV_REST_API_URL / KV_REST_API_TOKEN 會自動注入。
// 沒設定時所有函式都安全地回傳「未設定」，網站行為與舊版相同（補值中）。

function storeEnv() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

export function storeConfigured() {
  return storeEnv() !== null;
}

export function sampleKey(contract) {
  return `txf:samples:${contract}`;
}

// 上次成功組出的真實 5 分 K（官方逐筆檔 + 取樣）的持久快取。
// Vercel 冷啟動 instance 沒有記憶體快取，逐筆檔下載逾時/被限流時
// 歷史會突然只剩幾十根，畫面就變「資料不足」；有這份快取墊底，
// 冷啟動也組得出完整均線，官方檔下載成功後再覆蓋同 bucket。
export function barsKey(contract) {
  return `txf:bars:${contract}`;
}

// HGETALL 回傳扁平陣列 [field, value, field, value, ...]，
// field 是 5 分 K bucket 的 epoch ms，value 是該 bucket 最後取樣價。
export function parseHashSamples(result) {
  const out = new Map();
  if (!Array.isArray(result)) return out;
  for (let i = 0; i + 1 < result.length; i += 2) {
    const t = Number(result[i]);
    const v = Number(String(result[i + 1]).split(',')[0]);
    if (Number.isFinite(t) && Number.isFinite(v) && v > 0) out.set(t, v);
  }
  return out;
}

// 取樣值格式 "收盤,最高,最低,開盤"（舊資料只有收盤或收高低，缺欄以收盤代替）。
// 開盤＝該 5 分 K 第一筆取樣價（2026-12-20 加，供翻亞當貼近手算真開盤）；
// 每分鐘取樣的最高／最低是取樣極值近似，官方逐筆檔公布後由真高低覆蓋。
export function parseHashSampleBars(result) {
  const out = new Map();
  if (!Array.isArray(result)) return out;
  for (let i = 0; i + 1 < result.length; i += 2) {
    const t = Number(result[i]);
    const [c, h, l, o] = String(result[i + 1]).split(',').map(Number);
    if (Number.isFinite(t) && Number.isFinite(c) && c > 0) {
      out.set(t, { close: c, high: Number.isFinite(h) && h > 0 ? h : c,
                   low: Number.isFinite(l) && l > 0 ? l : c,
                   open: Number.isFinite(o) && o > 0 ? o : c });
    }
  }
  return out;
}

// 所有 key 統一加 pub: 前綴（與其他專案共用同一個 Upstash 資料庫時可隔離）。
export const KEY_PREFIX = 'pub:';
export function prefixCommands(commands) {
  return commands.map(c => (Array.isArray(c) && c.length > 1 ? [c[0], KEY_PREFIX + c[1], ...c.slice(2)] : c));
}
async function redis(commands) {
  const env = storeEnv();
  if (!env) return null;
  const r = await fetch(`${env.url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(prefixCommands(commands)),
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`KV HTTP ${r.status}`);
  const j = await r.json();
  return Array.isArray(j) ? j.map(x => x?.result) : [];
}

// 存一根 5 分 K 取樣（同 bucket 後寫覆寫 = 該根收盤價），順便清掉 5 天前的舊資料。
export async function saveSample(contract, bucketMs, price) {
  if (!storeConfigured()) return false;
  const key = sampleKey(contract);
  const cutoff = bucketMs - 5 * 86400000;
  const [all] = await redis([['HGETALL', key]]);
  const existing = parseHashSampleBars(all);
  const stale = [...existing.keys()].filter(t => t < cutoff);
  const prev = existing.get(bucketMs);
  const high = prev ? Math.max(prev.high, price) : price;
  const low = prev ? Math.min(prev.low, price) : price;
  const open = prev ? prev.open : price; // 第一筆取樣價＝近似開盤，之後不覆寫
  const commands = [['HSET', key, String(bucketMs), `${price},${high},${low},${open}`]];
  if (stale.length) commands.push(['HDEL', key, ...stale.map(String)]);
  commands.push(['EXPIRE', key, String(7 * 86400)]);
  await redis(commands);
  return true;
}

// 讀回某合約全部取樣（Map: bucketEpochMs -> price）。未設定或失敗回空 Map，不擋報價。
export async function loadSamples(contract) {
  if (!storeConfigured()) return new Map();
  try {
    const [all] = await redis([['HGETALL', sampleKey(contract)]]);
    return parseHashSamples(all);
  } catch {
    return new Map();
  }
}

export async function loadSampleBars(contract) {
  if (!storeConfigured()) return new Map();
  try {
    const [all] = await redis([['HGETALL', sampleKey(contract)]]);
    return parseHashSampleBars(all);
  } catch {
    return new Map();
  }
}

// K 棒快取值格式 "收盤,開盤,最高,最低"（舊資料只有收盤，缺欄以收盤代替）。
// 開盤/高低來自官方逐筆檔真 OHLC（2026-12-20 加，供翻亞當貼近手算），
// 同 key 同 field 數，只多幾個字元，Upstash 額度影響可忽略。
export function parseHashBars(result) {
  const out = new Map();
  if (!Array.isArray(result)) return out;
  for (let i = 0; i + 1 < result.length; i += 2) {
    const t = Number(result[i]);
    const [c, o, h, l] = String(result[i + 1]).split(',').map(Number);
    if (Number.isFinite(t) && Number.isFinite(c) && c > 0) {
      out.set(t, { close: c, open: Number.isFinite(o) && o > 0 ? o : null,
                   high: Number.isFinite(h) && h > 0 ? h : null,
                   low: Number.isFinite(l) && l > 0 ? l : null });
    }
  }
  return out;
}

// 存上次成功組出的真實 K 棒（bars: Map bucket->收盤；ohlc: Map bucket->{open,high,low} 可選），
// 清掉 5 天前的。
export async function saveBars(contract, bars, ohlc = null) {
  if (!storeConfigured() || !bars || bars.size === 0) return false;
  const key = barsKey(contract);
  const cutoff = Date.now() - 5 * 86400000;
  const fields = [];
  for (const [t, v] of bars) if (t >= cutoff && Number.isFinite(v) && v > 0) {
    const x = ohlc?.get(t);
    fields.push(String(t), x && Number.isFinite(x.open)
      ? `${v},${x.open},${x.high ?? v},${x.low ?? v}` : String(v));
  }
  if (!fields.length) return false;
  const [all] = await redis([['HGETALL', key]]);
  const stale = [...parseHashSamples(all).keys()].filter(t => t < cutoff);
  const commands = [['HSET', key, ...fields]];
  if (stale.length) commands.push(['HDEL', key, ...stale.map(String)]);
  commands.push(['EXPIRE', key, String(7 * 86400)]);
  await redis(commands);
  return true;
}

// 讀回上次成功的真實 K 棒快取。未設定或失敗回空 Map，不擋報價。
export async function loadBars(contract) {
  if (!storeConfigured()) return new Map();
  try {
    const [all] = await redis([['HGETALL', barsKey(contract)]]);
    return parseHashSamples(all);
  } catch {
    return new Map();
  }
}

// 同上但含開盤/高低（Map: bucket -> {close,open,high,low}，舊資料 open/high/low 為 null）。
export async function loadBarsOhlc(contract) {
  if (!storeConfigured()) return new Map();
  try {
    const [all] = await redis([['HGETALL', barsKey(contract)]]);
    return parseHashBars(all);
  } catch {
    return new Map();
  }
}

// ---- 通用 KV 操作（推播訂閱、VAPID 金鑰、推播鎖共用）----
// 緊急停止旗標：部署者在 Upstash 後台把 pub:control 的 stopped 欄位設為 '1' 即可全站暫停（本模組讀 control，store 會加 pub: 前綴）；設回 '0' 或刪除即恢復。
export function parsePubStopped(all) { return !!all && all.stopped === '1'; }
export async function getPubStopped() {
  try { return parsePubStopped(await kvHashGetAll('control')); } catch { return false; }
}
export async function kvHashGetAll(key) {
  if (!storeConfigured()) return {};
  const [all] = await redis([['HGETALL', key]]);
  const out = {};
  if (Array.isArray(all)) for (let i = 0; i + 1 < all.length; i += 2) out[all[i]] = all[i + 1];
  return out;
}
export async function kvHashSet(key, fields) {
  if (!storeConfigured()) return false;
  const flat = [];
  for (const [f, v] of Object.entries(fields)) flat.push(f, String(v));
  if (!flat.length) return false;
  await redis([['HSET', key, ...flat]]);
  return true;
}
export async function kvHashDel(key, field) {
  if (!storeConfigured()) return false;
  await redis([['HDEL', key, field]]);
  return true;
}
// ---- 通用字串 KV（v88 選擇權取樣/狀態用，前綴 opt: 與既有資料隔離）----
export async function kvStringGet(key) {
  if (!storeConfigured()) return null;
  try {
    const [r] = await redis([['GET', key]]);
    return r == null ? null : String(r);
  } catch { return null; }
}
export async function kvStringSet(key, value, ttlSec = 0) {
  if (!storeConfigured()) return false;
  const cmd = ['SET', key, String(value)];
  if (ttlSec > 0) cmd.push('EX', String(ttlSec));
  await redis([cmd]);
  return true;
}
export async function kvHashDelFields(key, fields) {
  if (!storeConfigured() || !fields?.length) return false;
  await redis([['HDEL', key, ...fields.map(String)]]);
  return true;
}

// 分散式鎖：每分鐘 cron 可能重疊執行，避免同一訊號推播兩次。
export async function kvAcquireLock(key, ttlSec = 50) {
  if (!storeConfigured()) return true;
  const [r] = await redis([['SET', key, String(Date.now()), 'NX', 'EX', String(ttlSec)]]);
  return r === 'OK';
}
export async function kvReleaseLock(key) {
  if (!storeConfigured()) return;
  try { await redis([['DEL', key]]); } catch {}
}
