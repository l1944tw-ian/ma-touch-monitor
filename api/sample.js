import { json, isTxfTradingTime } from './_shared.js';
import { fetchTxfQuote, nextContract } from './txf.js';
import { saveSample, storeConfigured } from './_store.js';
import { runPushEvaluation } from './_push.js';
import { sampleOptions } from './_options.js';

// 每分鐘取樣端點：由外部排程（例如 cron-job.org 免費版）每分鐘 GET 一次。
// 只在台指期交易時段取價存檔；休盤直接回 skipped，不取價（用戶要求中間休盤不取價）。
// 取樣存進 Vercel KV（Upstash Redis），/api/txf 會把取樣併入 5 分 K 序列，
// 這樣夜盤關著頁面也會累積，隔天白天打開網站就有 SMA266，不再整天「補值中」。
//
// 可選保護：設定環境變數 SAMPLE_TOKEN 後，請求必須帶 ?token=同值 或 x-sample-token header。
export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: '僅支援 GET' });
  const token = process.env.SAMPLE_TOKEN;
  if (token) {
    const given = new URL(req.url || '/', 'http://localhost').searchParams.get('token')
      || req.headers?.['x-sample-token'];
    if (given !== token) return json(res, 401, { error: 'token 不正確' });
  }
  if (!isTxfTradingTime()) {
    // 台指休盤不取台指價；但那指可能還在交易，推播判斷照跑（內部只抓 NQ）。
    let push = null;
    try { push = await runPushEvaluation(); } catch (e) { push = { error: e.message }; }
    return json(res, 200, { ok: true, skipped: 'market-closed', storeConfigured: storeConfigured(), push });
  }
  const { contract, symbol, quote, attempts } = await fetchTxfQuote();
  if (!quote) {
    // 台指取價失敗不擋那指推播判斷。
    try { await runPushEvaluation({ skipTxf: true }); } catch {}
    return json(res, 502, { ok: false, contract, yahooSymbol: symbol, attempts });
  }
  const quoteMs = new Date(quote.quoteTime).getTime();
  const ageMin = (Date.now() - quoteMs) / 60000;
  const bucket = Math.floor(quoteMs / 300000) * 300000;
  // 報價太舊（例如延遲備援或休市殘留）就不存，避免把舊價寫進歷史 K 棒。
  if (ageMin > 30) {
    try { await runPushEvaluation({ txfQuote: quote }); } catch {}
    return json(res, 200, {
      ok: true, skipped: 'stale-quote', contract, price: quote.price,
      quoteTime: quote.quoteTime, ageMin: Math.round(ageMin * 10) / 10,
      storeConfigured: storeConfigured(),
    });
  }
  let stored = false;
  let storeError = null;
  try {
    stored = await saveSample(contract, bucket, quote.price);
  } catch (e) {
    storeError = e.message;
  }
  // 次月合約同步取樣存雲端：換月當天新合約已有自己的 5 分 K，
  // 不必等逐筆檔 16:35 公布才補齊。失敗不擋近月取樣與推播。
  let next = null;
  try {
    const nc = nextContract(contract);
    const nq = await fetchTxfQuote(nc);
    if (nq.quote) {
      const nMs = new Date(nq.quote.quoteTime).getTime();
      if ((Date.now() - nMs) / 60000 <= 30) {
        const nBucket = Math.floor(nMs / 300000) * 300000;
        const nStored = await saveSample(nc, nBucket, nq.quote.price);
        next = { contract: nc, price: nq.quote.price, stored: nStored };
      }
    }
  } catch (e) {
    next = { error: e.message };
  }
  // 取樣後順便跑推播判斷（TXF 用剛取的報價，不重抓）。
  let push = null;
  try { push = await runPushEvaluation({ txfQuote: quote }); } catch (e) { push = { error: e.message }; }
  // v88：選擇權隱波取樣（價平跨式正規化指數存 opt: 前綴；失敗不擋期貨取樣）。
  let opt = null;
  try { opt = await sampleOptions({ txfQuote: quote }); } catch (e) { opt = { error: e.message }; }
  return json(res, 200, {
    ok: true, contract, yahooSymbol: symbol, price: quote.price, push, next, opt,
    quoteTime: quote.quoteTime, bucket: new Date(bucket).toISOString(),
    source: quote.source, stored, storeConfigured: storeConfigured(),
    ...(storeError ? { storeError } : {}),
    ...(!stored && !storeError ? { hint: '尚未設定 Vercel KV，取樣沒有存下來；請依 README 建立 KV 並連結專案' } : {}),
  });
}
