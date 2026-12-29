// PWA Web Push：訂閱存 Upstash KV，伺服器每分鐘（/api/sample cron）
// 用與前端相同的 strategy.js 判斷 TXF/NQ 策略與預警價，觸發就推播到手機，
// 頁面關著也會收到。自己用的私人版：訂閱數上限 5 台裝置。
//
// VAPID 金鑰第一次使用時自動產生並存 KV，不用手動設定環境變數；
// KV 被清空時舊訂閱會失效，重新按一次「開啟推播」即可。
import { createHash } from 'node:crypto';
import * as webpush from 'web-push';
import { kvHashGetAll, getPubStopped, kvHashSet, kvHashDel, kvAcquireLock, kvReleaseLock, loadBars, loadBarsOhlc, loadSamples, loadSampleBars, storeConfigured } from './_store.js';
import { isTxfTradingTime } from './_shared.js';
import { fetchTxfQuote, buildSeries, nearContract } from './txf.js';
import { fetchNqRows } from './nq.js';
import { fetchBtcRows } from './btc.js';
import { recordEvents, recordPushes } from './_log.js';
import { DEFAULT_OPT_SPREAD, sanitizeOptSpread, fetchMonthlyChain, spreadQuotes } from './_options.js';
import { computeSma, completedBarsFrom, evaluate, freshState, DEFAULT_CONFIG, pivotExpansion, flipAdams, timeScript, btcStrategyParams, srZones, checkZoneFilter, zoneFilterText, longWickEntry, entryHintText, annotateBtcTimeScript } from '../public/strategy.js';

const SUBS_KEY = 'push:subs';
const VAPID_KEY = 'push:vapid';
const LOCK_KEY = 'push:eval-lock';
export const MAX_SUBS = Math.max(1, Math.min(500, Number(process.env.MAX_SUBS) || 20));
const SYMBOLS = ['TXF', 'NQ', 'BTC'];
const shortName = s => s === 'TXF' ? '台指' : s === 'BTC' ? '比特幣' : '那指';

export function subscriptionId(endpoint) {
  return createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 24);
}

export async function ensureVapid() {
  if (!storeConfigured()) return null;
  const saved = await kvHashGetAll(VAPID_KEY);
  if (saved.publicKey && saved.privateKey) return saved;
  const keys = webpush.generateVAPIDKeys();
  await kvHashSet(VAPID_KEY, keys);
  return keys;
}

function sanitizeConfig(c) {
  const base = structuredClone(DEFAULT_CONFIG);
  if (!c || typeof c !== 'object') return base;
  return {
    // 「到價提醒」策略已移除：舊設定遷移為 MA 碰線；時間劇本為合法獨立模式。
    type: 'sma_touch', // 公開版只有 MA 碰線，不提供時間劇本
    direction: c.direction === 'long' ? 'long' : 'short',
    enabled: c.enabled !== false,
    target: null,
    when: 'above',
    params: {
      touch: Number(c.params?.touch) || 30,
      reject: Number(c.params?.reject) || 50,
      invalidate: Number(c.params?.invalidate) || 100,
    },
  };
}
function sanitizeWarn(w) {
  if (!w || !Number.isFinite(Number(w.price)) || Number(w.price) <= 0) return null;
  return { price: Number(w.price), dir: w.dir === 'below' ? 'below' : 'above' };
}
const freshWarnState = () => ({ armed: true, acked: false, lastNotify: null });
function sanitizeWarnState(ws) {
  return {
    armed: ws?.armed !== false,
    acked: !!ws?.acked,
    lastNotify: ws?.lastNotify || null,
  };
}
// 預警價 TXF／NQ 各一份；舊訂閱只有單一 warn／warnState（台指），
// 讀到時自動搬成 warns.TXF，NQ 先空白，等前端同步新設定。
function normalizeWarns(record) {
  if (!record.warns || typeof record.warns !== 'object') {
    record.warns = { TXF: sanitizeWarn(record.warn), NQ: null, BTC: null };
  } else {
    record.warns = { TXF: sanitizeWarn(record.warns.TXF), NQ: sanitizeWarn(record.warns.NQ), BTC: sanitizeWarn(record.warns.BTC) };
  }
  if (!record.warnStates || typeof record.warnStates !== 'object') {
    record.warnStates = { TXF: sanitizeWarnState(record.warnState), NQ: freshWarnState(), BTC: freshWarnState() };
  } else {
    record.warnStates = {
      TXF: sanitizeWarnState(record.warnStates.TXF),
      NQ: sanitizeWarnState(record.warnStates.NQ),
      BTC: sanitizeWarnState(record.warnStates.BTC),
    };
  }
  record.warn = record.warns.TXF;
  record.warnState = record.warnStates.TXF;
  return record;
}
function sanitizeState(s) {
  if (!s || !['waiting', 'touch', 'signal', 'invalidated', 'cooldown', 'below', 'above'].includes(s.phase)) return freshState();
  return { ...freshState(), ...s };
}

function normalizeConfigs(record) {
  record.configs = {
    TXF: sanitizeConfig(record.configs?.TXF),
    NQ: sanitizeConfig(record.configs?.NQ),
    BTC: sanitizeConfig(record.configs?.BTC),
  };
  return record;
}

// 名額釋出（用戶 2026-12-29 定案：7 天）：lastSeenAt 只由裝置端動作更新
//（訂閱／開啟同步／回覆／測試），伺服器判斷存檔不更新，超過 7 天沒開 App 視為沒在用。
export const IDLE_LIMIT_MS = 7 * 86400000;
export function lastSeenMs(record) {
  const t = Date.parse(record?.lastSeenAt || record?.createdAt || '');
  return Number.isFinite(t) ? t : 0;
}
export function idleExpired(record, nowMs = Date.now()) {
  return nowMs - lastSeenMs(record) > IDLE_LIMIT_MS;
}
export async function pruneIdleSubs(subs, nowMs = Date.now()) {
  let removed = 0;
  for (const [id, r] of Object.entries(subs)) {
    if (idleExpired(r, nowMs)) { await kvHashDel(SUBS_KEY, id); delete subs[id]; removed++; }
  }
  return removed;
}
export async function loadSubs() {
  const all = await kvHashGetAll(SUBS_KEY);
  const out = {};
  for (const [id, raw] of Object.entries(all)) {
    try { out[id] = normalizeConfigs(JSON.parse(raw)); } catch {}
  }
  return out;
}
async function saveSub(id, record) {
  record.updatedAt = new Date().toISOString();
  await kvHashSet(SUBS_KEY, { [id]: JSON.stringify(record) });
}

const freshOptSpreadState = () => ({ armed: true, lastNotify: null });
function normalizeOptSpread(record) {
  record.optSpread = sanitizeOptSpread(record.optSpread);
  const st = record.optSpreadState;
  record.optSpreadState = { armed: st?.armed !== false, lastNotify: st?.lastNotify || null };
  const cst = record.optSpreadCallState;
  record.optSpreadCallState = { armed: cst?.armed !== false, lastNotify: cst?.lastNotify || null };
  return record;
}

export async function subscribeDevice({ subscription, configs, warn, warns, states, warnState, warnStates, optSpread }) {
  if (await getPubStopped()) throw new Error('本站目前暫停服務，暫時無法訂閱推播');
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    throw new Error('訂閱資料不完整');
  }
  const id = subscriptionId(subscription.endpoint);
  const subs = await loadSubs();
  if (!subs[id]) await pruneIdleSubs(subs);
  if (!subs[id] && Object.keys(subs).length >= MAX_SUBS) {
    throw new Error(`推播名額已滿（${MAX_SUBS} 台），請稍後再試`);
  }
  if (subs[id]) {
    // 已訂閱裝置重新開啟 App 時，以伺服器狀態為準，不讓舊畫面覆蓋
    // 另一台裝置已改的方向／策略狀態。
    const existing = subs[id];
    existing.subscription = subscription;
    existing.lastSeenAt = new Date().toISOString();
    normalizeWarns(existing);
    normalizeOptSpread(existing);
    await saveSub(id, existing);
    return { id, count: Object.keys(subs).length, configs: existing.configs,
      states: existing.states, warns: existing.warns, optSpread: existing.optSpread };
  }
  const record = {
    subscription,
    configs: { TXF: sanitizeConfig(configs?.TXF), NQ: sanitizeConfig(configs?.NQ), BTC: sanitizeConfig(configs?.BTC) },
    warns: {
      TXF: sanitizeWarn(warns?.TXF ?? warn),
      NQ: sanitizeWarn(warns?.NQ),
      BTC: sanitizeWarn(warns?.BTC),
    },
    states: { TXF: sanitizeState(states?.TXF), NQ: sanitizeState(states?.NQ), BTC: sanitizeState(states?.BTC) },
    warnStates: {
      TXF: sanitizeWarnState(warnStates?.TXF ?? warnState),
      NQ: sanitizeWarnState(warnStates?.NQ),
      BTC: sanitizeWarnState(warnStates?.BTC),
    },
    optSpread: sanitizeOptSpread(optSpread),
    optSpreadState: freshOptSpreadState(),
    optSpreadCallState: freshOptSpreadState(),
    lastTestAt: subs[id]?.lastTestAt || null,
    createdAt: subs[id]?.createdAt || new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };
  normalizeWarns(record);
  normalizeOptSpread(record);
  await saveSub(id, record);
  return { id, count: Object.keys(subs).length + 1, configs: record.configs, states: record.states, warns: record.warns, optSpread: record.optSpread };
}

// 前端改設定時同步：設定有變的商品重置伺服器策略狀態，避免舊狀態套新策略。
export async function syncDevice({ endpoint, configs, warn, warns, forceSymbols = [], optSpread }) {
  const id = subscriptionId(endpoint || '');
  const subs = await loadSubs();
  const record = subs[id];
  if (!record) return { ok: false, reason: 'not-subscribed' };
  normalizeWarns(record);
  // 只有使用者真的在這台裝置改設定（forceSymbols）才覆蓋伺服器；
  // App 開啟時的例行同步以伺服器為準，避免舊裝置把方向改回去。
  const force = new Set(Array.isArray(forceSymbols) ? forceSymbols : []);
  for (const s of SYMBOLS) {
    if (!force.has(s)) continue;
    const next = sanitizeConfig(configs?.[s]);
    if (JSON.stringify(next) !== JSON.stringify(record.configs[s])) {
      record.configs[s] = next;
      record.states[s] = freshState();
    }
    const nextWarn = warns && typeof warns === 'object'
      ? sanitizeWarn(warns[s])
      : (s === 'TXF' ? sanitizeWarn(warn) : record.warns[s]);
    if (JSON.stringify(nextWarn) !== JSON.stringify(record.warns[s])) {
      record.warns[s] = nextWarn;
      record.warnStates[s] = freshWarnState();
    }
  }
  // 選擇權價差設定：前端有帶才更新。Put／Call 各自比對、各自重置武裝狀態，
  // 改一邊不重置另一邊（月份與 enabled 為共用欄位，變動時兩邊都重置）。
  normalizeOptSpread(record);
  if (optSpread && typeof optSpread === 'object') {
    const nextOpt = sanitizeOptSpread(optSpread);
    const prevOpt = record.optSpread;
    const putKey = o => JSON.stringify([o.month, o.longStrike, o.shortStrike, o.target, o.enabled]);
    const callKey = o => JSON.stringify([o.month, o.callLongStrike, o.callShortStrike, o.callTarget, o.enabled]);
    if (JSON.stringify(nextOpt) !== JSON.stringify(prevOpt)) record.optSpread = nextOpt;
    if (putKey(nextOpt) !== putKey(prevOpt)) record.optSpreadState = freshOptSpreadState();
    if (callKey(nextOpt) !== callKey(prevOpt)) record.optSpreadCallState = freshOptSpreadState();
  }
  normalizeWarns(record);
  record.lastSeenAt = new Date().toISOString();
  await saveSub(id, record);
  return { ok: true, configs: record.configs, states: record.states, warns: record.warns, optSpread: record.optSpread };
}

export async function unsubscribeDevice(endpoint) {
  await kvHashDel(SUBS_KEY, subscriptionId(endpoint || ''));
  return { ok: true };
}

export async function ackDevice({ endpoint, symbol }) {
  const id = subscriptionId(endpoint || '');
  const subs = await loadSubs();
  const record = subs[id];
  if (!record) return { ok: false };
  normalizeWarns(record);
  if (SYMBOLS.includes(symbol)) {
    record.states[symbol].acked = true;
    record.warnStates[symbol].acked = true;
  } else {
    for (const s of SYMBOLS) record.warnStates[s].acked = true;
  }
  normalizeWarns(record);
  record.lastSeenAt = new Date().toISOString();
  await saveSub(id, record);
  return { ok: true, states: record.states };
}

// 訊號後由使用者回報有沒有進場；伺服器據此決定要不要提醒跑遠／停損。
export async function positionDevice({ endpoint, symbol, entered }) {
  const id = subscriptionId(endpoint || '');
  const subs = await loadSubs();
  const record = subs[id];
  if (!record || !SYMBOLS.includes(symbol)) return { ok: false };
  record.states[symbol] = { ...freshState(), ...record.states[symbol],
    entered: entered === true, acked: true };
  record.lastSeenAt = new Date().toISOString();
  await saveSub(id, record);
  return { ok: true, states: record.states };
}

async function sendTo(record, payload) {
  const vapid = await ensureVapid();
  if (!vapid) throw new Error('KV 未設定，推播無法使用');
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'https://example.com/',
    vapid.publicKey, vapid.privateKey);
  await webpush.sendNotification(record.subscription, JSON.stringify(payload), { TTL: 900 });
}

export async function sendTestPush(endpoint) {
  const id = subscriptionId(endpoint || '');
  const subs = await loadSubs();
  const record = subs[id];
  if (!record) throw new Error('這台裝置尚未訂閱推播');
  if (record.lastTestAt && Date.now() - record.lastTestAt < 60000) {
    throw new Error('測試推播 1 分鐘只能送一次');
  }
  await sendTo(record, {
    title: 'MA 推播測試',
    body: '推播已開通。之後接近均線・準備與策略訊號會直接推到這台手機。',
    tag: 'sma266-test', url: '/',
  });
  record.lastTestAt = Date.now();
  record.lastSeenAt = new Date().toISOString();
  await saveSub(id, record);
  return { ok: true };
}

const fmt = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
// 推播內容開頭標台灣時間與合約，鎖定畫面只看到一小段也知道是哪一則。
const twTime = iso => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false })
    : '';
};

// 由策略事件組推播內容（純函式，方便測試）。
export function buildNotification(symbol, result, data) {
  const name = symbol === 'TXF' ? '台指期' : symbol === 'BTC' ? '比特幣永續' : '那斯達克期貨';
  const unit = symbol === 'BTC' ? '美元' : '點'; // BTC 差距以美元計，不用「點」
  const diff = data.sma != null ? data.price - data.sma : null;
  const line = `現價 ${fmt(data.price)}`
    + (data.sma != null ? `｜MA ${fmt(data.sma)}｜${diff >= 0 ? '+' : ''}${fmt(diff)} ${unit}（${diff >= 0 ? '線上' : '線下'}）` : '')
    + (result.stopRef != null ? `｜參考停損 ${fmt(result.stopRef)}` : '')
    + (symbol === 'NQ' ? '｜延遲約10分鐘，請用即時行情確認' : '');
  // 標題直接帶現價與線上／線下差距：手機橫幅常只看得到標題。
  const short = shortName(symbol);
  const pos = data.sma != null ? `｜${diff >= 0 ? '線上+' : '線下'}${fmt(diff)}` : '';
  const titles = {
    near_warning: `${short}提早留意 ${fmt(data.price)}${pos}`,
    touch_warning: `⚠ ${short}接近均線・準備 ${fmt(data.price)}${pos}`,
    short_signal: `⚠ ${short}做空訊號 ${fmt(data.price)}${pos}`,
    long_signal: `⚠ ${short}做多訊號 ${fmt(data.price)}${pos}`,
    price_signal: `⚠ ${short}到價提醒 ${fmt(data.price)}`,
    signal_repeat: `⚠ ${short}訊號未確認 ${fmt(data.price)}${pos}`,
    invalidated: `${short}策略失效 ${fmt(data.price)}${pos}`,
    stop_near: `⚠ ${short}接近停損 ${fmt(data.price)}${pos}`,
    stop_broken: `⚠ ${short}到達停損 ${fmt(data.price)}${pos}`,
    signal_runaway: `${short}訊號已跑遠 ${fmt(data.price)}${pos}`,
  };
  const head = `${twTime(data.quoteTime)} 台灣時間${data.contract ? `｜${data.contract}` : ''}｜`;
  const body = head + (result.event === 'near_warning'
    ? `${result.reason || '價格接近 MA'}，還不是碰線、更不是進場訊號。${line}`
    : result.event === 'touch_warning'
      ? `${result.reason || '價格進入 MA 碰線區'}，先準備、還不是進場訊號。${line}`
      : result.event === 'invalidated'
        ? `${result.reason || '這次碰線取消'}。${line}`
        : ['stop_near', 'stop_broken', 'signal_runaway'].includes(result.event)
          ? `${result.signalType || '訊號狀態改變'}。${result.reason || ''}。${line}｜只是通知，不會自動下單`
          : `${result.signalType || '提醒觸發'}。${result.reason ? `${result.reason}。` : ''}${line}`
            + (result.riskPts != null ? `｜風險距離 ${fmt(result.riskPts)} ${unit}${result.riskPts > (symbol === 'BTC' ? data.price * 0.005 : 100) ? '（停損太遠，依 SOP 可放棄）' : ''}` : '')
            + '｜只是通知，不會自動下單');
  // v85：BTC 假突破/假跌破類訊號標題直接帶濾網結果（zoneFilter 只會在 BTC 標註時出現）。
  const title = (titles[result.event] || `${name}提醒`)
    + (symbol === 'BTC' && result.zoneFilter ? (result.zoneFilter.pass ? '（濾網✅）' : '（觀察級）') : '');
  return { title, body, tag: `sma266-${symbol}`, url: '/' };
}

export function buildWarnNotification(symbol, warn, price, quoteTime = null, contract = null) {
  // 相容舊呼叫 buildWarnNotification(warn, price)：視為台指期。
  if (symbol && typeof symbol === 'object') { price = warn; warn = symbol; symbol = 'TXF'; }
  const name = symbol === 'NQ' ? '那斯達克期貨' : '台指期';
  return {
    title: `⚠ ${symbol === 'NQ' ? '那指' : '台指'}預警價 ${fmt(warn.price)} 到達（現價 ${fmt(price)}）`,
    body: `${quoteTime ? `${twTime(quoteTime)} 台灣時間${contract ? `｜${contract}` : ''}｜` : ''}${name}現價 ${fmt(price)}｜預警價 ${fmt(warn.price)}（${warn.dir === 'below' ? '跌到' : '漲到'}提醒）`
      + (symbol === 'NQ' ? '｜延遲約10分鐘，請用即時行情確認' : '')
      + '｜請自行確認行情與風險',
    tag: `sma266-warn-${symbol}`, url: '/',
  };
}

// 對一台裝置的設定跑一次判斷，回傳要推播的通知清單（純函式）。
// data: { TXF: {price, quoteTime, sma, completedDiffs, filledCount} | null, NQ: {...} | null }
// 預警價位提醒用戶 2026-12-20 關閉（與警示提醒重複）；改 true 可重新開啟。
const WARN_PRICE_ENABLED = false;

export function evaluateRecord(record, data, now = new Date()) {
  normalizeConfigs(record);
  const notes = [];
  const events = []; // 供訊號紀錄用（notes.events），不影響推播內容
  // 換月偵測：合約變了就重置該商品策略狀態，並清除舊合約的預警價
  // （新舊合約價差可達數百點，舊預警價直接沿用會誤觸發；用戶在新合約重新設定）。
  normalizeWarns(record);
  record.contracts = record.contracts || {};
  for (const s of SYMBOLS) {
    const c = data[s]?.contract;
    if (!c) continue;
    if (record.contracts[s] && record.contracts[s] !== c) {
      record.states[s] = freshState();
      record.warns[s] = null;
      record.warnStates[s] = freshWarnState();
    }
    record.contracts[s] = c;
  }
  for (const s of SYMBOLS) {
    const d = data[s];
    const c = record.configs[s];
    if (!d || !c || c.enabled === false) continue;
    const ageMin = (now - new Date(d.quoteTime)) / 60000;
    if (!Number.isFinite(ageMin) || ageMin > 25 || ageMin < -5) continue;
    if (c.type === 'time_script') {
      // 時間劇本（蛋仔）：亞盤框掃損收回推播一次（每側每日一次），
      // 與 MA 碰線互斥——此模式不發碰線/訊號/Pivot/翻亞當推播。
      if (d.closes?.length && d.barTimes?.length && (d.filledCount || 0) <= 60) {
        const ts = timeScript(d.closes, d.barTimes, { price: d.price, now,
          highs: d.barHighs, lows: d.barLows, opens: d.barOpens,
          offsetHours: s === 'NQ' ? chicagoOffsetHours(now) : 8,
          sessionOpenMins: s === 'TXF' ? 525 : s === 'BTC' ? 0 : 1020,
          dayStartHour: s === 'TXF' ? 15 : s === 'BTC' ? 0 : 17 });
        // v85：BTC 時間劇本訊號多一道 1H/4H 支撐壓力區濾網（只標註 BTC）。
        if (s === 'BTC') annotateBtcTimeScript(ts, srZones(d.closes, d.barTimes,
          { price: d.price, highs: d.barHighs, lows: d.barLows, opens: d.barOpens }));
        record.sweepNotified = record.sweepNotified || {};
        for (const sw of ts.sweeps) {
          const key = `${sw.day}-${sw.side}`;
          const doneAt = new Date(sw.time).getTime() + 5 * 60000; // 該根 5 分 K 收盤才算數
          if (now.getTime() < doneAt) continue; // 形成中不推，避免盤中假收回
          const seen = record.sweepNotified[s] || {};
          if (seen[key]) continue;
          seen[key] = true;
          // 只保留最近兩天的 key，避免紀錄無限長
          for (const k of Object.keys(seen)) if (Number(k.split('-')[0]) < sw.day - 1) delete seen[k];
          record.sweepNotified[s] = seen;
          if (now.getTime() - doneAt > 90 * 60000) continue; // 太舊的掃損不補推
          const short = shortName(s);
          notes.push({
            title: `⚠ ${short}亞盤${sw.side === 'low' ? '掃框低收回' : '掃框高收回'} ${fmt(d.price)}${s === 'BTC' && sw.zoneFilter ? (sw.zoneFilter.pass ? '（濾網✅）' : '（觀察級）') : ''}`,
            body: `${twTime(d.quoteTime)} 台灣時間${d.contract ? `｜${d.contract}` : ''}｜亞盤框${sw.side === 'low' ? '低' : '高'} ${fmt(sw.boxPrice)} 被掃到 ${fmt(sw.extreme)} 後收回框內（收 ${fmt(sw.price)}），現價 ${fmt(d.price)}`
              + (ts.dayOpen ? `｜日開盤 ${fmt(ts.dayOpen.price)}，現價${ts.dayOpen.zone}` : '')
              + (ts.ema ? `｜EMA20/60 ${ts.ema.align}` : '')
              + `｜PO3：${ts.po3}。時間劇本位置提醒，不是進場訊號。`
              + (s === 'BTC' && sw.zoneFilter ? `${zoneFilterText(sw.zoneFilter)}。` : '')
              + (s === 'NQ' ? '延遲約10分鐘，請用即時行情確認。' : ''),
            tag: `sma266-sweep-${s}-${sw.side}`, url: '/',
          });
          events.push({ symbol: s, event: 'asia_sweep', data: d,
            result: { signalType: `亞盤${sw.side === 'low' ? '掃框低' : '掃框高'}收回（框 ${fmt(sw.boxPrice)}、極值 ${fmt(sw.extreme)}）${s === 'BTC' && sw.zoneFilter ? `｜${zoneFilterText(sw.zoneFilter)}` : ''}` } });
        }
        // 第二隻腳成立推播一次（每側每日一次），記訊號紀錄。
        const leg = ts.secondLeg;
        if (leg?.formed) {
          record.secondLegNotified = record.secondLegNotified || {};
          const key = `${leg.day}-${leg.side}`;
          const doneAt = new Date(leg.time).getTime() + 5 * 60000;
          const seen = record.secondLegNotified[s] || {};
          if (now.getTime() >= doneAt && !seen[key]) {
            seen[key] = true;
            for (const k of Object.keys(seen)) if (Number(k.split('-')[0]) < leg.day - 1) delete seen[k];
            record.secondLegNotified[s] = seen;
            if (now.getTime() - doneAt <= 90 * 60000) {
              const short = shortName(s);
              const long = leg.direction === 'long';
              notes.push({
                title: `${short}第二隻腳${long ? '做多' : '做空'} ${fmt(d.price)}${leg.inKillZone ? '' : '（非KillZone）'}${s === 'BTC' && leg.zoneFilter ? (leg.zoneFilter.pass ? '（濾網✅）' : '（觀察級）') : ''}`,
                body: `${twTime(d.quoteTime)} 台灣時間${d.contract ? `｜${d.contract}` : ''}｜亞盤框掃損收回後結構破壞、第二次回踩${long ? '低點抬高' : '高點降低'}確認`
                  + `｜進場參考 ${fmt(leg.entryRef)}｜停損守回踩${long ? '低點' : '高點'} ${fmt(leg.stopRef)}（掃損極值 ${fmt(leg.sweepExtreme)}）`
                  + `｜目標框${long ? '高' : '低'} ${fmt(leg.boxTarget)}${leg.flipTarget ? `／翻亞當近階 ${fmt(leg.flipTarget)}` : ''}`
                  + `｜${leg.inKillZone ? `${leg.killZoneName} KillZone 進行中` : '非KillZone 時段，謹慎'}。只是通知、不會自動下單，進場與停損由你決定。`
                  + (s === 'BTC' && leg.zoneFilter ? `${zoneFilterText(leg.zoneFilter)}。` : '')
                  + (s === 'BTC' && leg.entryHint ? `${entryHintText(leg.entryHint)}。` : '')
                  + (s === 'NQ' ? '延遲約10分鐘，請用即時行情確認。' : ''),
                tag: `sma266-secondleg-${s}-${leg.side}`, url: '/',
              });
              events.push({ symbol: s, event: 'second_leg', data: d,
                result: { signalType: `第二隻腳${long ? '做多' : '做空'}（進場參考 ${fmt(leg.entryRef)}、停損 ${fmt(leg.stopRef)}、目標框${long ? '高' : '低'} ${fmt(leg.boxTarget)}${leg.flipTarget ? `／翻亞當近 ${fmt(leg.flipTarget)}` : ''}${leg.inKillZone ? '' : '、非KillZone'}）${s === 'BTC' && leg.zoneFilter ? `｜${zoneFilterText(leg.zoneFilter)}` : ''}${s === 'BTC' && leg.entryHint ? `｜${entryHintText(leg.entryHint)}` : ''}`,
                  direction: leg.direction, stopRef: leg.stopRef } });
            }
          }
        }
        // FVG 反轉成立推播一次（同一 FVG 區只推一次），記訊號紀錄。
        const fv = ts.fvg;
        if (fv?.formed) {
          record.fvgNotified = record.fvgNotified || {};
          const key = `${fv.formedTime}-${fv.direction}`;
          const doneAt = new Date(fv.time).getTime() + 5 * 60000;
          const seen = record.fvgNotified[s] || {};
          if (now.getTime() >= doneAt && !seen[key]) {
            seen[key] = true;
            for (const k of Object.keys(seen)) {
              if (now.getTime() - new Date(k.slice(0, 24)).getTime() > 2 * 86400000) delete seen[k];
            }
            record.fvgNotified[s] = seen;
            if (now.getTime() - doneAt <= 90 * 60000) {
              const short = shortName(s);
              const long = fv.direction === 'long';
              notes.push({
                title: `${short}FVG反轉${long ? '做多' : '做空'} ${fmt(d.price)}${fv.inKillZone ? '' : '（非KillZone）'}${s === 'BTC' && fv.zoneFilter ? (fv.zoneFilter.pass ? '（濾網✅）' : '（觀察級）') : ''}`,
                body: `${twTime(d.quoteTime)} 台灣時間${d.contract ? `｜${d.contract}` : ''}｜價格回踩${long ? '做多' : '做空'} FVG 區 ${fmt(fv.low)}–${fmt(fv.high)} 出現${fv.pattern}，EMA20/60 同向`
                  + `｜進場參考 ${fmt(fv.entryRef)}｜停損守 FVG 外緣／反轉K${long ? '低點' : '高點'} ${fmt(fv.stopRef)}`
                  + `${fv.boxTarget ? `｜目標框${long ? '高' : '低'} ${fmt(fv.boxTarget)}` : ''}${fv.flipTarget ? `／翻亞當近階 ${fmt(fv.flipTarget)}` : ''}`
                  + `｜${fv.inKillZone ? `${fv.killZoneName} KillZone 進行中` : '非KillZone 時段，謹慎'}。只是通知、不會自動下單，進場與停損由你決定。`
                  + (s === 'BTC' && fv.zoneFilter ? `${zoneFilterText(fv.zoneFilter)}。` : '')
                  + (s === 'BTC' && fv.entryHint ? `${entryHintText(fv.entryHint)}。` : '')
                  + (s === 'NQ' ? '延遲約10分鐘，請用即時行情確認。' : ''),
                tag: `sma266-fvg-${s}-${fv.direction}`, url: '/',
              });
              events.push({ symbol: s, event: 'fvg_reversal', data: d,
                result: { signalType: `FVG反轉${long ? '做多' : '做空'}（${fv.pattern}、區 ${fmt(fv.low)}–${fmt(fv.high)}、進場參考 ${fmt(fv.entryRef)}、停損 ${fmt(fv.stopRef)}${fv.boxTarget ? `、目標框${long ? '高' : '低'} ${fmt(fv.boxTarget)}` : ''}${fv.flipTarget ? `／翻亞當近 ${fmt(fv.flipTarget)}` : ''}${fv.inKillZone ? '' : '、非KillZone'}）${s === 'BTC' && fv.zoneFilter ? `｜${zoneFilterText(fv.zoneFilter)}` : ''}${s === 'BTC' && fv.entryHint ? `｜${entryHintText(fv.entryHint)}` : ''}`,
                  direction: fv.direction, stopRef: fv.stopRef } });
            }
          }
        }
      }
      continue;
    }
    let result = { event: 'none' };
    if (d.sma != null && (d.filledCount || 0) <= 60) {
      // BTC 門檻改百分比等值（以當下 MA 換算），其餘商品用設定裡的點數參數。
      const ec = s === 'BTC' ? { ...c, params: btcStrategyParams(d.sma) } : c;
      result = evaluate(record.states[s], new Date(d.quoteTime), d.price, d.sma, d.completedDiffs, ec, d.completedBars || null);
      // v85 BTC 濾網：只有失效後假突破/假跌破回測類訊號套 1H/4H 區濾網＋
      // 長引線 50% 建議價，一般碰線訊號不套；台指/那指不進這個分支。
      if (s === 'BTC' && ['long_signal', 'short_signal'].includes(result.event)
        && /假突破|假跌破/.test(result.signalType || '') && d.closes?.length && d.barTimes?.length) {
        const dir = result.direction;
        const extreme = result.bar ? (dir === 'long' ? result.bar.low : result.bar.high) : result.stopRef;
        const zf = checkZoneFilter(
          srZones(d.closes, d.barTimes, { price: d.price, highs: d.barHighs, lows: d.barLows, opens: d.barOpens }),
          dir === 'long' ? 'support' : 'resistance', extreme);
        const hint = result.bar ? longWickEntry(result.bar, dir) : null;
        result = { ...result, zoneFilter: zf,
          reason: [result.reason, zoneFilterText(zf), hint ? entryHintText(hint) : ''].filter(Boolean).join('｜') };
      }
    }
    if (['near_warning', 'touch_warning', 'short_signal', 'long_signal', 'signal_repeat', 'invalidated', 'stop_near', 'stop_broken', 'signal_runaway'].includes(result.event)) {
      notes.push(buildNotification(s, result, d));
      events.push({ symbol: s, event: result.event, data: d, result });
    }
  }
  // 預警價位 TXF／NQ 各一份，獨立武裝、重複提醒與確認。
  normalizeWarns(record);
  for (const s of WARN_PRICE_ENABLED ? SYMBOLS : []) {
    const warn = record.warns[s], d = data[s];
    if (!warn || !d) continue;
    const ageMin = (now - new Date(d.quoteTime)) / 60000;
    if (!Number.isFinite(ageMin) || ageMin > 25 || ageMin < -5) continue;
    const hit = warn.dir === 'below' ? d.price <= warn.price : d.price >= warn.price;
    const ws = record.warnStates[s];
    if (!hit) { ws.armed = true; ws.acked = false; }
    // 預警價只通知一次，不再每 15 分鐘重複（用戶 2026-12-17：一直提醒太吵）；
    // 價格回到預警價另一側才重新武裝，下次再到才會再通知。
    else if (ws.armed) {
      ws.armed = false; ws.lastNotify = now.getTime();
      notes.push(buildWarnNotification(s, warn, d.price, d.quoteTime, d.contract));
      events.push({ symbol: s, event: 'warn_hit', data: d, result: { warnPrice: warn.price } });
    }
  }
  // v88 選擇權價差淨支出到價推播：中間價淨支出 <= 目標只推一次，
  // 回到目標上方才重新武裝（比照預警價 once 慣例）。其他隱波事件不推播。
  normalizeOptSpread(record);
  {
    const os = record.optSpread;
    const chainRows = data.OPT?.chains?.[os.month];
    if (os.enabled && chainRows) {
      const q = spreadQuotes(chainRows, os.longStrike, os.shortStrike);
      if (q && q.mid != null) {
        if (q.mid > os.target) {
          record.optSpreadState.armed = true;
        } else if (record.optSpreadState.armed) {
          record.optSpreadState.armed = false;
          record.optSpreadState.lastNotify = now.getTime();
          notes.push({
            title: `⚠ 選擇權價差淨支出 ${fmt(Math.round(q.mid * 10) / 10)} ≤ 目標 ${os.target}`,
            body: `${os.month} 買 ${fmt(os.longStrike)} Put＋賣 ${fmt(os.shortStrike)} Put 組合中間價淨支出 ${fmt(Math.round(q.mid * 10) / 10)} 點`
              + (q.immediate != null ? `｜立即成交約 ${fmt(Math.round(q.immediate * 10) / 10)} 點` : '')
              + `，已回到目標 ${os.target} 點以內。只是通知，不會自動下單，成交與否以你的券商 App 為準。`,
            tag: 'sma266-optspread', url: '/',
          });
          events.push({ symbol: 'OPT', event: 'opt_spread_hit',
            data: { price: Math.round(q.mid * 10) / 10, contract: `${os.month} Put價差` },
            result: { signalType: `價差淨支出 ${fmt(Math.round(q.mid * 10) / 10)} ≤ 目標 ${os.target}（買 ${fmt(os.longStrike)}P＋賣 ${fmt(os.shortStrike)}P）` } });
        }
      }
    }
  }
  // v98 Call 組合價差到價推播：與 Put 版各自獨立武裝／重新武裝，未設定
  // （callLongStrike 為 null）完全不動作。事件名與 tag 共用 opt_spread_hit，
  // 標題與內文標明 Call 組合以便分辨。
  {
    const os = record.optSpread;
    const chainRows = data.OPT?.chains?.[os.month];
    if (os.enabled && os.callLongStrike != null && chainRows) {
      const q = spreadQuotes(chainRows, os.callLongStrike, os.callShortStrike, 'call');
      if (q && q.mid != null) {
        if (q.mid > os.callTarget) {
          record.optSpreadCallState.armed = true;
        } else if (record.optSpreadCallState.armed) {
          record.optSpreadCallState.armed = false;
          record.optSpreadCallState.lastNotify = now.getTime();
          notes.push({
            title: `⚠ 選擇權價差到價（Call 組合）淨支出 ${fmt(Math.round(q.mid * 10) / 10)} ≤ 目標 ${os.callTarget}`,
            body: `${os.month} 買 ${fmt(os.callLongStrike)} Call＋賣 ${fmt(os.callShortStrike)} Call 組合中間價淨支出 ${fmt(Math.round(q.mid * 10) / 10)} 點`
              + (q.immediate != null ? `｜立即成交約 ${fmt(Math.round(q.immediate * 10) / 10)} 點` : '')
              + `，已回到目標 ${os.callTarget} 點以內。只是通知，不會自動下單，成交與否以你的券商 App 為準。`,
            tag: 'sma266-optspread', url: '/',
          });
          events.push({ symbol: 'OPT', event: 'opt_spread_hit',
            data: { price: Math.round(q.mid * 10) / 10, contract: `${os.month} Call價差` },
            result: { signalType: `價差到價（Call 組合）淨支出 ${fmt(Math.round(q.mid * 10) / 10)} ≤ 目標 ${os.callTarget}（買 ${fmt(os.callLongStrike)}C＋賣 ${fmt(os.callShortStrike)}C）` } });
        }
      }
    }
  }
  // Pivot 通道收縮判斷（非進出場策略）：今日 S1→R1 距離小於昨日與前日，
  // 今日行情多半會走出去，做多目標 R2、做空目標 S2。成立當天只通知一次。
  record.pivotNotified = record.pivotNotified || {};
  for (const s of SYMBOLS) {
    const d = data[s], c = record.configs[s];
    if (!d?.closes?.length || !d.barTimes?.length || c?.enabled === false) continue;
    if (c.type === 'time_script') continue; // 時間劇本不混 Pivot/翻亞當推播
    const ageMin = (now - new Date(d.quoteTime)) / 60000;
    if (!Number.isFinite(ageMin) || ageMin > 25 || ageMin < -5) continue;
    const name = s === 'TXF' ? '台指期' : s === 'BTC' ? '比特幣永續' : '那斯達克期貨';
    const offset = s === 'NQ' ? chicagoOffsetHours(now) : 8;
    const dayStart = s === 'TXF' ? 15 : s === 'BTC' ? 0 : 17;
    const px = pivotExpansion(d.closes, d.barTimes, offset, dayStart);
    if (px?.expands && record.pivotNotified[s] !== px.day) {
      record.pivotNotified[s] = px.day;
      notes.push({
        title: `${shortName(s)} Pivot收縮✅ ${c.direction === 'long' ? `做多通道上緣 ${fmt(px.today.r2)}` : `做空通道下緣 ${fmt(px.today.s2)}`}`,
        body: `${twTime(d.quoteTime)} 台灣時間${d.contract ? `｜${d.contract}` : ''}｜現價 ${fmt(d.price)}｜今日 S1→R1 距離 ${fmt(px.widths[0])} 點，小於昨日 ${fmt(px.widths[1])} 與前日 ${fmt(px.widths[2])}，通道收縮成立。${c.direction === 'long' ? `做多通道上緣 ${fmt(px.today.r2)}` : `做空通道下緣 ${fmt(px.today.s2)}`}。這是行情噴發判斷，不是進出場訊號。`
          + (s === 'NQ' ? '延遲約10分鐘，請用即時行情確認。' : ''),
        tag: `sma266-pivot-${s}`, url: '/',
      });
      events.push({ symbol: s, event: 'pivot_expand', data: d,
        result: { signalType: `寬度 ${fmt(px.widths[0])}<${fmt(px.widths[1])}/${fmt(px.widths[2])}，${c.direction === 'long' ? `通道上緣 ${fmt(px.today.r2)}` : `通道下緣 ${fmt(px.today.s2)}`}` } });
    }
    // 翻亞當接近滿足八成警覺（到八九成出、出一留一），
    // 近階八成提醒一次、遠階八成再提醒一次（同一翻點K各階只一次），
    // 沿用 no-repeat 機制；近階 key 與 v55 相同，升級不重複提醒。
    // 2026-12-20 用戶指示刪除大根K亞當到達推播，只留翻亞當。
    if ((d.filledCount || 0) <= 60) {
      const long = c.direction === 'long';
      const flips = flipAdams(d.closes, d.barTimes,
        { long, offsetHours: offset, dayStartHour: dayStart, price: d.price,
          highs: d.barHighs, lows: d.barLows, opens: d.barOpens });
      record.flipStates = record.flipStates || {};
      const fprev = (record.flipStates[s] && record.flipStates[s].hits) || {};
      const fhits = {};
      for (const f of flips) for (const t of f.tiers) {
        const tierName = t.tier === 'far' ? '遠' : '近';
        const key = `${long ? 'long' : 'short'}-${f.label}-${f.barStart}-${Math.round(t.target)}`
          + (t.tier === 'far' ? '-far' : '');
        fhits[key] = fprev[key] || false;
        if (t.nearSatisfied && !t.satisfied && !fhits[key]) {
          fhits[key] = true;
          notes.push({
            title: `${shortName(s)}接近${f.label}${f.type === 'relay' ? '中繼' : ''}${tierName}翻亞當滿足八成 ${fmt(t.target)}`,
            body: `${twTime(d.quoteTime)} 台灣時間${d.contract ? `｜${d.contract}` : ''}｜現價 ${fmt(d.price)} 已走完${tierName}階翻亞當距離約 ${t.progress.toFixed(0)}%（邊界 ${fmt(f.boundary)}、${tierName}${long ? '前低' : '前高'} ${fmt(t.priorPrice)}、滿足區 ${fmt(t.target)}，用戶公式：翻點收盤−前波峰值+開盤）。翻亞當提醒：到八九成考慮出一留一，不是進場訊號。`
              + (s === 'NQ' ? '延遲約10分鐘，請用即時行情確認。' : ''),
            tag: `sma266-flip-${s}-${f.label}-${t.tier}`, url: '/',
          });
          events.push({ symbol: s, event: 'flip_adam_near', data: d,
            result: { signalType: `${f.label}${f.type === 'relay' ? '中繼' : ''}${tierName}翻亞當接近滿足八成 ${fmt(t.target)}` } });
        }
      }
      record.flipStates[s] = { hits: fhits };
    }
  }
  normalizeWarns(record);
  notes.events = events;
  return notes;
}

function chicagoOffsetHours(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(now);
    const o = {}; for (const p of parts) o[p.type] = p.value;
    const asUtc = Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour % 24, +o.minute, +o.second);
    return Math.round((asUtc - now.getTime()) / 3600000);
  } catch { return -6; }
}

async function txfData(providedQuote) {
  if (!isTxfTradingTime()) return null; // 休盤不取價、不判斷（用戶要求）
  let quote = providedQuote;
  let contract = nearContract();
  if (!quote) {
    const r = await fetchTxfQuote();
    quote = r.quote; contract = r.contract;
  }
  if (!quote) return null;
  const ageMin = (Date.now() - new Date(quote.quoteTime).getTime()) / 60000;
  if (ageMin > 25) return null;
  // 用 KV 的真實 K 棒快取＋每分鐘取樣組均線，不在每分鐘 cron 下載逐筆檔。
  const byTime = new Map();
  const cutoff = Date.now() - 5 * 86400000;
  const hlByTime = new Map();
  const openByTime = new Map();
  for (const [t, b] of await loadBarsOhlc(contract)) if (t >= cutoff) {
    byTime.set(t, b.close);
    if (b.open != null) openByTime.set(t, b.open);
    if (b.high != null) hlByTime.set(t, { high: b.high, low: b.low });
  }
  for (const [t, b] of await loadSampleBars(contract)) {
    if (t < cutoff) continue;
    if (!byTime.has(t)) byTime.set(t, b.close);
    if (!hlByTime.has(t)) hlByTime.set(t, { high: b.high, low: b.low });
    if (!openByTime.has(t) && b.open != null) openByTime.set(t, b.open);
  }
  const series = buildSeries(byTime, quote, true, hlByTime, openByTime);
  let sma = null, completedDiffs = [];
  if (series.closes.length >= 267) {
    try { ({ sma, completedDiffs } = computeSma(series.closes)); } catch {}
  }
  return {
    price: quote.price, quoteTime: quote.quoteTime, sma, completedDiffs,
    filledCount: series.filledBarTimes.length, contract,
    completedBars: completedBarsFrom(series.closes, series.barTimes, series.barHighs, series.barLows),
    closes: series.closes, barTimes: series.barTimes,
    barHighs: series.barHighs, barLows: series.barLows, barOpens: series.barOpens,
  };
}

async function nqData() {
  const { rows, contract, dataQuality, gap, quoteTime } = await fetchNqRows();
  if (!rows?.length) return null;
  const sliced = rows.slice(-1200);
  const last = sliced.at(-1);
  const closes = sliced.map(x => Number(x.v));
  let sma = null, completedDiffs = [];
  if (dataQuality !== 'gap' && closes.length >= 267) {
    try { ({ sma, completedDiffs } = computeSma(closes)); } catch {}
  }
  return {
    price: Number(last.v), quoteTime: quoteTime || new Date(last.t * 1000).toISOString(),
    sma, completedDiffs, filledCount: dataQuality === 'gap' ? 999 : 0,
    contract: contract.code, dataQuality, dataGap: gap,
    completedBars: completedBarsFrom(closes,
      sliced.map(x => new Date(x.t * 1000).toISOString()),
      sliced.map(x => x.h ?? null), sliced.map(x => x.l ?? null)),
    closes, barTimes: sliced.map(x => new Date(x.t * 1000).toISOString()),
    barHighs: sliced.map(x => x.h ?? null), barLows: sliced.map(x => x.l ?? null),
    barOpens: sliced.map(x => x.o ?? null),
  };
}

async function btcData() {
  const { rows, dataQuality, gap, source } = await fetchBtcRows();
  if (!rows?.length) return null;
  const sliced = rows.slice(-1200);
  const last = sliced.at(-1);
  const closes = sliced.map(x => Number(x.v));
  let sma = null, completedDiffs = [];
  if (dataQuality !== 'gap' && closes.length >= 267) {
    try { ({ sma, completedDiffs } = computeSma(closes)); } catch {}
  }
  const barTimes = sliced.map(x => new Date(x.t * 1000).toISOString());
  return {
    price: Number(last.v), quoteTime: new Date(last.t * 1000).toISOString(),
    sma, completedDiffs, filledCount: dataQuality === 'gap' ? 999 : 0,
    contract: 'BTCUSDT 永續', dataQuality, dataGap: gap, source,
    completedBars: completedBarsFrom(closes, barTimes,
      sliced.map(x => x.h ?? null), sliced.map(x => x.l ?? null)),
    closes, barTimes,
    barHighs: sliced.map(x => x.h ?? null), barLows: sliced.map(x => x.l ?? null),
    barOpens: sliced.map(x => x.o ?? null),
  };
}

// 每分鐘 cron 呼叫：判斷所有訂閱裝置並推播。回傳摘要供 /api/sample 回應除錯。
export async function runPushEvaluation({ txfQuote = null, skipTxf = false } = {}) {
  if (!storeConfigured()) return { skipped: 'kv-not-configured' };
  if (await getPubStopped()) return { stopped: true };
  const subs = await loadSubs();
  const ids = Object.keys(subs);
  if (!(await kvAcquireLock(LOCK_KEY))) return { skipped: 'locked' };
  try {
    // v88：選擇權價差鏈（推播判斷用）。只在台指交易時段抓（休盤報價不動、
    // 避免舊價誤觸發）；月份集合＝預設＋各裝置設定，通常只有 202701 一個月。
    const optData = (async () => {
      if (!isTxfTradingTime()) return null;
      const months = new Set([DEFAULT_OPT_SPREAD.month]);
      for (const r of Object.values(subs)) {
        try { months.add(sanitizeOptSpread(r.optSpread).month); } catch {}
      }
      const chains = {};
      for (const m of months) {
        const got = await fetchMonthlyChain(m).catch(() => null);
        if (got?.rows?.length) chains[m] = got.rows;
      }
      return Object.keys(chains).length ? { chains } : null;
    })().catch(() => null);
    const [txf, nq, btc, opt] = await Promise.all([
      skipTxf ? Promise.resolve(null) : txfData(txfQuote).catch(() => null),
      nqData().catch(() => null),
      btcData().catch(() => null),
      optData,
    ]);
    const data = { TXF: txf, NQ: nq, BTC: btc, OPT: opt };
    let sent = 0;
    const sentNotes = [];
    // 訊號紀錄只記第一台裝置的判斷結果，避免多台裝置重複記錄；
    // 沒有訂閱裝置時用預設設定判斷，紀錄不中斷。
    const logRecord = ids.length ? subs[ids[0]] : {
      configs: { TXF: structuredClone(DEFAULT_CONFIG), NQ: structuredClone(DEFAULT_CONFIG), BTC: structuredClone(DEFAULT_CONFIG) },
      states: { TXF: freshState(), NQ: freshState(), BTC: freshState() },
      warns: { TXF: null, NQ: null, BTC: null },
      warnStates: { TXF: freshWarnState(), NQ: freshWarnState(), BTC: freshWarnState() },
      optSpread: { ...DEFAULT_OPT_SPREAD },
      optSpreadState: freshOptSpreadState(),
      optSpreadCallState: freshOptSpreadState(),
    };
    const logNotes = evaluateRecord(logRecord, data);
    const log = await recordEvents(logNotes.events, data).catch(() => null);
    for (const id of ids) {
      const record = subs[id];
      const notes = id === ids[0] ? logNotes : evaluateRecord(record, data);
      let dead = false;
      for (const note of notes) {
        try { await sendTo(record, note); sent++; sentNotes.push(note); }
        catch (e) {
          if (e.statusCode === 404 || e.statusCode === 410) dead = true;
        }
      }
      if (dead) await kvHashDel(SUBS_KEY, id);
      else await saveSub(id, record);
    }
    const pushLog = await recordPushes(sentNotes).catch(() => null);
    return { subs: ids.length, sent, txf: !!txf, nq: !!nq, btc: !!btc, log, pushLog };
  } finally {
    await kvReleaseLock(LOCK_KEY);
  }
}
