// PWA 推播訂閱端點：前端開啟推播、同步策略設定、測試、取消、確認訊號。
import { json } from './_shared.js';
import { storeConfigured } from './_store.js';
import { loadLog, summarize, RETENTION_DAYS } from './_log.js';
import { kvHashSet, kvHashGetAll } from './_store.js';
import {
  ensureVapid, subscribeDevice, syncDevice, unsubscribeDevice, ackDevice, positionDevice, sendTestPush,
} from './_push.js';

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET' && /[?&]action=log/.test(req.url || '')) {
      // 只回傳策略訊號，不回傳推播紀錄與個人預警事件。
      const entries = (await loadLog()).filter(e => !['warn_hit', 'price_signal'].includes(e.event));
      return json(res, 200, { entries: entries.slice(0, 100), summary: summarize(entries), pushes: [], retentionDays: RETENTION_DAYS });
    }
    if (req.method === 'GET') {
      const vapid = await ensureVapid();
      return json(res, 200, {
        configured: storeConfigured() && !!vapid,
        publicKey: vapid?.publicKey || null,
      });
    }
    if (req.method !== 'POST') return json(res, 405, { error: '僅支援 GET/POST' });
    if (!storeConfigured()) return json(res, 503, { error: 'KV 尚未設定，推播無法使用' });
    const body = await readBody(req);
    switch (body.action) {
      case 'subscribe': return json(res, 200, { ok: true, ...(await subscribeDevice(body)) });
      case 'sync': return json(res, 200, await syncDevice(body));
      case 'unsubscribe': return json(res, 200, await unsubscribeDevice(body.endpoint));
      case 'ack': return json(res, 200, await ackDevice(body));
      case 'position': return json(res, 200, await positionDevice(body));
      case 'test': return json(res, 200, await sendTestPush(body.endpoint));
      case 'clearLog': return json(res, 403, { error: '此版本不開放清空紀錄' });
      case 'feedback': {
        const text = String(body.text || '').trim().slice(0, 500);
        if (!text) return json(res, 400, { error: '請先寫回饋內容' });
        const all = await kvHashGetAll('feedback');
        if (Object.keys(all).length >= 500) return json(res, 429, { error: '回饋暫時額滿' });
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        await kvHashSet('feedback', { [id]: JSON.stringify({ text, at: new Date().toISOString() }) });
        return json(res, 200, { ok: true });
      }
      default: return json(res, 400, { error: '未知 action' });
    }
  } catch (e) {
    return json(res, 400, { error: e.message || '推播端點錯誤' });
  }
}
