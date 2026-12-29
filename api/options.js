// 選擇權隱波端點（v88）：前端每分鐘讀取主線指數、水位百分位、預期區間帶
// 與價差淨支出。價差設定由前端帶 query（localStorage 為準）：
// ?month=202701&long=36000&short=35000&target=260（+選填 callLong/callShort/callTarget），缺值用預設組合。
import { json, fail } from './_shared.js';
import { liveOptSnapshot, sanitizeOptSpread } from './_options.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: '僅支援 GET' });
  const q = new URL(req.url || '/', 'http://localhost').searchParams;
  const spread = sanitizeOptSpread({
    month: q.get('month') || undefined,
    longStrike: q.get('long') ? Number(q.get('long')) : undefined,
    shortStrike: q.get('short') ? Number(q.get('short')) : undefined,
    target: q.get('target') ? Number(q.get('target')) : undefined,
    callLongStrike: q.get('callLong') ? Number(q.get('callLong')) : undefined,
    callShortStrike: q.get('callShort') ? Number(q.get('callShort')) : undefined,
    callTarget: q.get('callTarget') ? Number(q.get('callTarget')) : undefined,
  });
  try {
    const snap = await liveOptSnapshot({ spread });
    if (!snap.ok) return fail(res, snap.error || '選擇權資料取得失敗');
    return json(res, 200, snap);
  } catch (e) {
    return fail(res, `選擇權資料取得失敗：${e.message}`);
  }
}
