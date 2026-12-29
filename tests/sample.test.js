import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHashSamples, sampleKey, barsKey, storeConfigured } from '../api/_store.js';

test('取樣儲存 key 依合約分開，換月不混用', () => {
  assert.equal(sampleKey('202612'), 'txf:samples:202612');
  assert.notEqual(sampleKey('202612'), sampleKey('202701'));
});

test('真實 K 棒快取 key 依合約分開，與取樣 key 不同', () => {
  assert.equal(barsKey('202612'), 'txf:bars:202612');
  assert.notEqual(barsKey('202612'), sampleKey('202612'));
  assert.notEqual(barsKey('202612'), barsKey('202701'));
});

test('HGETALL 扁平陣列解析成 bucket->price，壞資料略過', () => {
  const m = parseHashSamples(['1765762200000', '36247', 'bad', '1', '1765762500000', '36260']);
  assert.equal(m.size, 2);
  assert.equal(m.get(1765762200000), 36247);
  assert.equal(m.get(1765762500000), 36260);
  assert.equal(parseHashSamples(null).size, 0);
  assert.equal(parseHashSamples([]).size, 0);
});

test('未設定 KV 環境變數時 storeConfigured 為 false（網站維持舊行為）', () => {
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  assert.equal(storeConfigured(), false);
});

import { parseHashSampleBars, parseHashBars } from '../api/_store.js';
test('取樣新格式含開盤，舊格式缺欄退回收盤（向後相容）', () => {
  const m = parseHashSampleBars(['1000', '39385,39400,39380,39388', '2000', '39000,39050,38950', '3000', '39100']);
  assert.deepEqual(m.get(1000), { close: 39385, high: 39400, low: 39380, open: 39388 });
  assert.equal(m.get(2000).open, 39000);
  assert.deepEqual(m.get(3000), { close: 39100, high: 39100, low: 39100, open: 39100 });
});
test('K棒快取新格式含真OHLC，舊格式只有收盤不爆', () => {
  const m = parseHashBars(['1000', '39490,39388,39500,38888', '2000', '39100']);
  assert.deepEqual(m.get(1000), { close: 39490, open: 39388, high: 39500, low: 38888 });
  assert.deepEqual(m.get(2000), { close: 39100, open: null, high: null, low: null });
});
