// 訊號紀錄與勝率統計：推播伺服器每分鐘判斷時順便記錄事件，
// 頁面關著也會累積。存 Upstash KV hash signal:log，最多保留 200 筆。
// 勝負定義（訊號後追蹤 24 小時）：有利方向先走滿 100 點 = 勝；
// 先碰到參考停損 = 敗；24 小時都沒到 = 逾期（不計勝率）。
// BTC（v84）價位以美元計，勝的門檻改訊號價的 0.5%（與策略重置距離同比例）。
// 同時記錄最大有利（MFE）／最大不利（MAE）供覆盤（BTC 為美元）。
import { kvHashGetAll, kvHashSet, kvHashDel, storeConfigured } from './_store.js';

const LOG_KEY = 'signal:log';
export const WIN_POINTS = 100;
const MAX_ENTRIES = 200;
const TRACK_MS = 24 * 3600 * 1000;
// 紀錄只保留最近 7 天（2026-12-16 用戶要求一段時間自動清空，訊息太多）：
// 讀取／寫入時順手刪掉過期紀錄，勝率統計也只算這 7 天。
export const RETENTION_DAYS = 7;
const RETENTION_MS = RETENTION_DAYS * 24 * 3600 * 1000;
export function pruneExpired(entries, now = new Date()) {
  const cutoff = now.getTime() - RETENTION_MS;
  const keep = [], expired = [];
  for (const e of entries || []) {
    const t = new Date(e?.ts).getTime();
    (Number.isFinite(t) && t >= cutoff ? keep : expired).push(e);
  }
  return { keep, expired };
}

let seq = 0;
export function makeEntry(symbol, event, data, result = {}, now = new Date()) {
  const direction = event === 'short_signal' ? 'short'
    : event === 'long_signal' ? 'long'
    : (event === 'second_leg' || event === 'fvg_reversal')
        && (result.direction === 'long' || result.direction === 'short')
      ? result.direction : null;
  return {
    id: `${now.getTime()}-${symbol}-${event}-${seq++}`,
    ts: now.toISOString(),
    symbol,
    contract: data?.contract || null,
    event,
    direction,
    signalType: result.signalType || null,
    price: data?.price ?? null,
    sma: data?.sma ?? null,
    diff: data?.sma != null && data?.price != null
      ? Math.round((data.price - data.sma) * 100) / 100 : null,
    stopRef: result.stopRef ?? null,
    warnPrice: result.warnPrice ?? null,
    mfe: direction ? 0 : null,
    mae: direction ? 0 : null,
    outcome: direction ? 'pending' : null,
    closedAt: null,
  };
}

// 用最新價更新未結案訊號的 MFE/MAE 與勝負。回傳有變動的 entry 陣列。
export function updateOpenSignals(entries, data, now = new Date()) {
  const changed = [];
  for (const e of entries) {
    if (e.outcome !== 'pending' || !e.direction) continue;
    const d = data[e.symbol];
    if (!d || !Number.isFinite(d.price)) continue;
    const ageMin = (now - new Date(d.quoteTime)) / 60000;
    if (!Number.isFinite(ageMin) || ageMin > 25) continue;
    // 換月後價格基準不同，舊訊號直接逾期結案，不拿新合約價算損益。
    if (e.contract && d.contract && e.contract !== d.contract) {
      e.outcome = 'expired'; e.closedAt = now.toISOString(); changed.push(e); continue;
    }
    const fav = e.direction === 'short' ? e.price - d.price : d.price - e.price;
    const adv = -fav;
    e.mfe = Math.max(e.mfe || 0, Math.round(fav * 100) / 100);
    e.mae = Math.max(e.mae || 0, Math.round(adv * 100) / 100);
    const stopHit = e.stopRef != null && (e.direction === 'short'
      ? d.price >= e.stopRef : d.price <= e.stopRef);
    const winTarget = e.symbol === 'BTC' ? (e.price || 0) * 0.005 : WIN_POINTS;
    if (fav >= winTarget) e.outcome = 'win';
    else if (stopHit) e.outcome = 'loss';
    else if (now - new Date(e.ts) > TRACK_MS) e.outcome = 'expired';
    if (e.outcome !== 'pending') e.closedAt = now.toISOString();
    changed.push(e);
  }
  return changed;
}

export function summarize(entries) {
  const signals = entries.filter(e => e.direction);
  const wins = signals.filter(e => e.outcome === 'win').length;
  const losses = signals.filter(e => e.outcome === 'loss').length;
  const pending = signals.filter(e => e.outcome === 'pending').length;
  const expired = signals.filter(e => e.outcome === 'expired').length;
  const closed = signals.filter(e => e.outcome === 'win' || e.outcome === 'loss');
  const avg = (arr, k) => arr.length
    ? Math.round(arr.reduce((a, e) => a + (e[k] || 0), 0) / arr.length * 10) / 10 : null;
  const byKey = {};
  for (const e of signals) {
    const k = `${e.symbol}-${e.direction}`;
    byKey[k] = byKey[k] || { signals: 0, wins: 0, losses: 0 };
    byKey[k].signals++;
    if (e.outcome === 'win') byKey[k].wins++;
    if (e.outcome === 'loss') byKey[k].losses++;
  }
  return {
    total: entries.length,
    signals: signals.length, wins, losses, pending, expired,
    winRate: wins + losses ? Math.round(wins / (wins + losses) * 1000) / 10 : null,
    avgMfe: avg(closed, 'mfe'), avgMae: avg(closed, 'mae'),
    byKey,
  };
}

async function loadHash(key, now) {
  if (!storeConfigured()) return [];
  const all = await kvHashGetAll(key);
  const entries = Object.values(all)
    .map(v => { try { return JSON.parse(v); } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => a.ts < b.ts ? 1 : -1);
  const { keep, expired } = pruneExpired(entries, now);
  for (const old of expired) await kvHashDel(key, old.id);
  return keep;
}
export async function loadLog(now = new Date()) {
  return loadHash(LOG_KEY, now);
}
// 手動清空：訊號紀錄與最近推播一起刪（前端按鈕有確認對話框）。
export async function clearLog() {
  if (!storeConfigured()) return { ok: false };
  let removed = 0;
  for (const key of [LOG_KEY, PUSH_KEY]) {
    const all = await kvHashGetAll(key);
    for (const id of Object.keys(all)) { await kvHashDel(key, id); removed++; }
  }
  return { ok: true, removed };
}

async function saveEntries(entries) {
  if (!entries.length) return;
  const fields = {};
  for (const e of entries) fields[e.id] = JSON.stringify(e);
  await kvHashSet(LOG_KEY, fields);
}

// 每分鐘推播判斷後呼叫：記錄新事件、更新未結案訊號、修剪舊紀錄。
export async function recordEvents(events, data, now = new Date()) {
  if (!storeConfigured()) return { skipped: 'kv-not-configured' };
  const entries = await loadLog();
  const fresh = (events || [])
    .filter(ev => ev.event !== 'signal_repeat')
    .map(ev => makeEntry(ev.symbol, ev.event, ev.data, ev.result, now));
  const changed = updateOpenSignals(entries, data, now);
  await saveEntries([...fresh, ...changed]);
  const all = [...fresh, ...entries].sort((a, b) => a.ts < b.ts ? 1 : -1);
  for (const old of all.slice(MAX_ENTRIES)) await kvHashDel(LOG_KEY, old.id);
  return { logged: fresh.length, updated: changed.length, total: Math.min(all.length, MAX_ENTRIES) };
}

// 最近推播紀錄：把實際送出的推播標題／內容原樣存下來（最多 50 筆），
// 手機收到通知卻看不到內容時，開 App 展開訊號紀錄就能對照是哪一則。
// 重複提醒（未確認每 15 分鐘）也會記，訊號紀錄本身不記重複、只記首次。
const PUSH_KEY = 'push:log';
const MAX_PUSH = 50;
let pushSeq = 0;
export function makePushEntries(notes, now = new Date()) {
  const seen = new Set(); const out = [];
  for (const n of notes || []) {
    if (!n?.title) continue;
    const k = `${n.title}|${n.body || ''}`;
    if (seen.has(k)) continue; // 多台裝置同一則只記一份
    seen.add(k);
    // 分類台指／那指：優先看 tag，其次標題文字（舊紀錄沒有 symbol 欄位，
    // 前端也會用標題 fallback 分類）。
    const symbol = /BTC/.test(n.tag || '') || /比特幣/.test(n.title) ? 'BTC'
      : /TXF/.test(n.tag || '') || /台指/.test(n.title) ? 'TXF'
      : /NQ/.test(n.tag || '') || /那指/.test(n.title) ? 'NQ' : null;
    out.push({ id: `${now.getTime()}-push-${pushSeq++}`, ts: now.toISOString(),
      symbol, title: n.title, body: n.body || '', tag: n.tag || null });
  }
  return out;
}
export async function loadPushLog(now = new Date()) {
  return loadHash(PUSH_KEY, now);
}
export async function recordPushes(notes, now = new Date()) {
  if (!storeConfigured()) return { skipped: 'kv-not-configured' };
  const fresh = makePushEntries(notes, now);
  if (!fresh.length) return { logged: 0 };
  const fields = {};
  for (const e of fresh) fields[e.id] = JSON.stringify(e);
  await kvHashSet(PUSH_KEY, fields);
  const all = [...fresh, ...await loadPushLog()]
    .sort((a, b) => a.ts < b.ts ? 1 : -1);
  for (const old of all.slice(MAX_PUSH)) await kvHashDel(PUSH_KEY, old.id);
  return { logged: fresh.length, total: Math.min(all.length, MAX_PUSH) };
}
