import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('公開版隔離：pub前綴/上限20/無清空/回饋/首次選方向/預警空白',()=>{
  assert.ok(read('api/_store.js').includes("KEY_PREFIX = 'pub:'"));
  assert.ok(read('api/_store.js').includes('prefixCommands(commands)'));
  assert.ok(read('api/_push.js').includes('|| 20'));
  assert.ok(read('api/push.js').includes('此版本不開放清空紀錄'));
  assert.ok(read('api/push.js').includes("case 'feedback'"));
  assert.ok(read('api/push.js').includes('pushes: []'));
  assert.ok(read('public/index.html').includes('id="onboard"'));
  assert.ok(read('public/index.html').includes('id="feedbackSend"'));
  assert.ok(!read('public/index.html').includes('id="logClear"'));
  assert.ok(!read('public/index.html').includes('37500'));
  assert.ok(!read('public/app.js').includes('price:37500'));
});

test('名額釋出：7 天沒開自動釋出/關閉推播鈕/被釋出提示', async () => {
  const push = read('api/_push.js');
  assert.ok(push.includes('IDLE_LIMIT_MS = 7 * 86400000'));
  assert.ok(push.includes('pruneIdleSubs'));
  assert.ok(push.includes('lastSeenAt'));
  const html = read('public/index.html');
  assert.ok(html.includes('id="pushDisable">關閉推播</button>'));
  assert.ok(html.includes('超過 7 天沒打開 App'));
  const app = read('public/app.js');
  assert.ok(app.includes('handleSyncResult'));
  assert.ok(app.includes('名額已釋出（超過 7 天未使用）'));
  const { idleExpired, lastSeenMs } = await import('../api/_push.js');
  const now = Date.parse('2026-12-29T00:00:00Z');
  assert.equal(idleExpired({ lastSeenAt: '2026-12-21T00:00:00Z' }, now), true, '8 天前 → 過期');
  assert.equal(idleExpired({ lastSeenAt: '2026-12-23T00:00:00Z' }, now), false, '6 天前 → 未過期');
  assert.equal(idleExpired({ createdAt: '2026-12-20T00:00:00Z' }, now), true, '舊資料用 createdAt');
  assert.equal(lastSeenMs({}), 0);
});

test('緊急停止：旗標在 store、判斷/訂閱先擋、TXF 回應帶旗標、遮罩存在', () => {
  assert.ok(read('api/_store.js').includes('getPubStopped'));
  assert.ok(read('api/_push.js').includes('if (await getPubStopped()) return { stopped: true }'));
  assert.ok(read('api/_push.js').includes('本站目前暫停服務，暫時無法訂閱推播'));
  assert.ok(read('api/txf.js').includes('pubStopped: await getPubStopped()'));
  assert.ok(read('public/index.html').includes('id="stoppedOverlay"'));
  assert.ok(read('public/index.html').includes('本站目前暫停服務'));
  assert.ok(read('public/app.js').includes("ov.classList.toggle('hidden',!data.pubStopped)"));
});
