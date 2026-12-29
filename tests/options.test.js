import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizedIndex, indexChangePct, daysRemaining, birthDays,
  legPrice, pickAtmStraddle, spreadQuotes, percentileOf, levelText,
  generateWeeklySeries, mainSeries, liveSeries, seedBaseline,
  parseMoneylinkChain, parseOptreeChain, parseOptreeItemTypes, parseMisQuoteList,
  moneylinkMonthlyDeputy, moneylinkWeeklyDeputy, optreeLabel, sanitizeOptSpread,
  DEFAULT_OPT_SPREAD, kindOfCode, percentilePool, chainTransition, resolveChainAnchor,
  spreadLegPrice, percentileLevels, movingAvg, trendFromAverages, ivTrend,
  seedDailyHistory, allBirthSeeds, buildBirthLine, birthChainFactor, planDailyAppend,
  openStraddleAtStrike, applyBirthQuote, birthComposite, baselineFromLiveRecord,
  pickBaseline, captureBirthLiveQuote, loadBaseline, birthMomentMs, BIRTHLIVE_KEY,
} from '../api/_options.js';
import { OPT_SEED } from '../api/_optseed.js';
import { OPT_BIRTH_SEED } from '../api/_optbirth.js';
import { OPT_DAILY_HIST } from '../api/_opthist.js';
import { evaluateRecord } from '../api/_push.js';
import { freshState, DEFAULT_CONFIG } from '../public/strategy.js';

// ---- 正規化指數 ----
test('正規化指數 = 跨式 ÷ 標的 ÷ √剩餘天數', () => {
  const v = normalizedIndex(2000, 40000, 14);
  assert.ok(Math.abs(v - 2000 / 40000 / Math.sqrt(14)) < 1e-12);
  // 與種子 202701W1 的 birthIndex 同公式重算應一致（容差來自種子四捨五入）
  const s = OPT_SEED.find(x => x.code === '202701W1');
  const days = birthDays({ listed: s.listed, expiry: s.expiry });
  const bi = normalizedIndex(s.atmStraddle, s.underlyingOpen, days);
  assert.ok(Math.abs(bi - s.birthIndex) < 0.0005, `${bi} vs ${s.birthIndex}`);
  assert.equal(normalizedIndex(0, 40000, 14), null);
  assert.equal(normalizedIndex(2000, 0, 14), null);
  assert.equal(normalizedIndex(2000, 40000, 0), null);
});

test('指數變化 % 以掛牌基準為 0%', () => {
  assert.equal(indexChangePct(0.02, 0.02), 0);
  assert.ok(Math.abs(indexChangePct(0.022, 0.02) - 10) < 1e-9);
  assert.ok(Math.abs(indexChangePct(0.018, 0.02) + 10) < 1e-9);
  assert.equal(indexChangePct(0.02, 0), null);
});

test('剩餘天數用到期日 13:30、可小數、到期後夾最小值', () => {
  const at = Date.UTC(2027, 0, 6, 5, 30) - 1.5 * 86400000; // 到期前 1.5 天
  assert.ok(Math.abs(daysRemaining('2027-01-06', at) - 1.5) < 1e-9);
  assert.equal(daysRemaining('2027-01-06', Date.UTC(2027, 0, 7)), 0.02);
});

// ---- 口徑與滾動價平 ----
test('單腳取價：成交價優先、無成交用買賣中間價、都沒有回 null', () => {
  assert.deepEqual(legPrice({ bid: 90, ask: 110, last: 105 }), { price: 105, basis: '成交價' });
  assert.deepEqual(legPrice({ bid: 90, ask: 110, last: 0 }), { price: 100, basis: '中間價' });
  assert.equal(legPrice({ bid: 0, ask: 110, last: 0 }), null);
  assert.equal(legPrice(null), null);
});

const chainAt = (spot) => [spot - 200, spot - 100, spot, spot + 100, spot + 200].map(k => ({
  strike: k,
  call: { bid: 90, ask: 110, last: 0 },
  put: { bid: 190, ask: 210, last: 0 },
}));

test('價平挑選：挑最接近現價且兩腳都有價的履約價', () => {
  const atm = pickAtmStraddle(chainAt(38000), 38030);
  assert.equal(atm.strike, 38000);
  assert.equal(atm.straddle, 300); // 中間價 100 + 200
  // 最近的一檔缺一腳時跳到次近
  const rows = chainAt(38000);
  rows[2].put = { bid: 0, ask: 0, last: 0 };
  assert.equal(pickAtmStraddle(rows, 38000).strike, 37900);
});

test('現價大跌 2,000 點後自動換檔到新價平', () => {
  const rows = [];
  for (let k = 35000; k <= 39000; k += 100) rows.push({
    strike: k, call: { bid: 90, ask: 110, last: 0 }, put: { bid: 190, ask: 210, last: 0 },
  });
  assert.equal(pickAtmStraddle(rows, 38000).strike, 38000);
  assert.equal(pickAtmStraddle(rows, 36000).strike, 36000); // 大跌後換檔到新價平
});

// ---- 掛牌曆 vs 種子（22 期逐期核對）----
test('掛牌曆重現 22 期種子的掛牌/到期（F4 颱風順延除外，見註解）', () => {
  for (const s of OPT_SEED) {
    const all = generateWeeklySeries(new Date(`${s.listed}T04:00:00Z`));
    const g = all.find(x => x.code === s.code);
    assert.ok(g, `找不到 ${s.code}`);
    assert.equal(g.listed, s.listed, `${s.code} 掛牌`);
    if (s.code === '202610F4') {
      // 種子檔 expiry 記名義日 10/23，但 10/23 颱風臨時休市；期交所每日檔
      // 實證該期最後交易日為 10/27，產生器依「遇休市順延」得 10/27 才正確。
      assert.equal(g.expiry, '2026-10-27');
    } else {
      assert.equal(g.expiry, s.expiry, `${s.code} 到期`);
    }
  }
});

test('主線選最新掛牌的一期（W/F 誰晚用誰）', () => {
  assert.equal(mainSeries(new Date('2026-12-23T04:00:00Z')).code, '202701W1');
  assert.equal(mainSeries(new Date('2026-12-28T04:00:00Z')).code, '202701F2'); // 12/25 休市順延
  assert.equal(mainSeries(new Date('2026-12-30T04:00:00Z')).code, '202701W2');
  // 每月第一個週三不加掛 W：2027-01-06 是 W1 到期日、當天無新 W
  const live = liveSeries(new Date('2027-01-06T04:00:00Z')).map(s => s.code);
  assert.ok(!live.includes('202702W2'));
});

test('換期接軌：新一期掛牌後主線切換、變化 % 以新基準重算', () => {
  const before = mainSeries(new Date('2026-12-29T04:00:00Z'));
  const after = mainSeries(new Date('2026-12-30T04:00:00Z'));
  assert.equal(before.code, '202701F2');
  assert.equal(after.code, '202701W2');
  const b = seedBaseline(after); // W2 尚無種子（2026-12-30 掛牌）→ null，改用 F2 種子驗接軌數學
  assert.equal(b, null);
  const f2 = seedBaseline(before);
  assert.ok(f2 && f2.index > 0);
  // 正規化後跨期可直接接續：同隱波水準下指數變化 % 連續
  assert.ok(Math.abs(indexChangePct(f2.index, f2.index)) < 1e-12);
});

// ---- 百分位 ----
test('百分位計算與三格白話', () => {
  const pool = [0.01, 0.02, 0.03, 0.04];
  assert.deepEqual(percentileOf(0.005, pool), { pct: 0, n: 4 });
  assert.deepEqual(percentileOf(0.025, pool), { pct: 50, n: 4 });
  assert.deepEqual(percentileOf(0.05, pool), { pct: 100, n: 4 });
  assert.equal(percentileOf(0.02, []), null);
  assert.equal(levelText(80), '很貴');
  assert.equal(levelText(79), '偏貴');
  assert.equal(levelText(60), '偏貴');
  assert.equal(levelText(59), '中性');
  assert.equal(levelText(41), '中性');
  assert.equal(levelText(40), '偏便宜');
  assert.equal(levelText(21), '偏便宜');
  assert.equal(levelText(20), '很便宜');
  // 種子池有 22 筆
  assert.equal(OPT_SEED.length, 22);
});

// ---- 同週期對同週期（lineage 分開）＋鏈式拼接 ----
test('百分位歷史池 W/F 分開：種子 W 9 筆、F 13 筆，不混池', async () => {
  assert.equal(kindOfCode('202701W1'), 'W');
  assert.equal(kindOfCode('202701F2'), 'F');
  const w = await percentilePool('W');
  const f = await percentilePool('F');
  assert.equal(w.length, 9);
  assert.equal(f.length, 13);
  // F 池不含 W 的掛牌指數、W 池不含 F 的
  const wIdx = OPT_SEED.filter(s => s.kind === 'W').map(s => s.birthIndex);
  const fIdx = OPT_SEED.filter(s => s.kind === 'F').map(s => s.birthIndex);
  assert.ok(w.every(v => wIdx.includes(v)));
  assert.ok(f.every(v => fIdx.includes(v)));
});

test('鏈式拼接：換期以當下線值為新錨，線連續不歸零', () => {
  // 舊期相對自己基準 +10% → 新錨 = 1.10
  assert.ok(Math.abs(chainTransition(1, 0.022, 0.02) - 1.1) < 1e-12);
  // 新期再相對自己基準 −5% → 線值 1.1 × 0.95 = 1.045（+4.5%），不是 −5% 也不是 +10%
  const line = chainTransition(1, 0.022, 0.02) * (0.019 / 0.02);
  assert.ok(Math.abs(line - 1.045) < 1e-12);
  assert.ok(Math.abs(indexChangePct(line, 1) - 4.5) < 1e-9);
  // 舊期資料缺失時原地接續，不編數字
  assert.equal(chainTransition(1.1, null, 0.02), 1.1);
  assert.equal(chainTransition(1.1, 0.02, 0), 1.1);
});

test('鏈錨初始化與換期（無 KV 時走記憶體狀態）', async () => {
  const f2 = { code: '202701F2', kind: 'F', listed: '2026-12-28', expiry: '2027-01-08' };
  const w2 = { code: '202701W2', kind: 'W', listed: '2026-12-30', expiry: '2027-01-13' };
  assert.equal(await resolveChainAnchor(f2), 1); // 首次：錨 = 1（線從本期自身變化起算）
  assert.equal(await resolveChainAnchor(f2), 1); // 同期不動
  // 換到 W2：F2 無取樣（測試環境無 KV）→ 線值原地接續仍為 1，不跳值
  assert.equal(await resolveChainAnchor(w2), 1);
  assert.equal(await resolveChainAnchor(w2), 1);
});

// ---- 價差淨支出 ----
const spreadRows = [
  { strike: 35000, call: { bid: 1, ask: 2, last: 0 }, put: { bid: 530, ask: 575, last: 550 } },
  { strike: 36000, call: { bid: 1, ask: 2, last: 0 }, put: { bid: 755, ask: 800, last: 780 } },
];
test('價差兩種口徑：立即成交=買腳賣價−賣腳買價；中間價=兩腳中間價差', () => {
  const q = spreadQuotes(spreadRows, 36000, 35000);
  assert.equal(q.immediate, 800 - 530); // 270
  assert.equal(q.mid, (755 + 800) / 2 - (530 + 575) / 2); // 225
  assert.equal(spreadQuotes(spreadRows, 37000, 35000), null);
  assert.deepEqual(sanitizeOptSpread(null), DEFAULT_OPT_SPREAD);
  assert.deepEqual(sanitizeOptSpread({ month: 'bad', longStrike: -1 }),
    { ...DEFAULT_OPT_SPREAD });
});

test('sanitizeOptSpread：Call 三欄齊全才保留、任一缺漏整組 null；qty 已移除一律忽略', () => {
  const base = sanitizeOptSpread({});
  assert.equal(base.callLongStrike, null);
  assert.equal(base.callShortStrike, null);
  assert.equal(base.callTarget, null);
  assert.equal('qty' in base, false);
  assert.equal('qty' in DEFAULT_OPT_SPREAD, false);
  const full = sanitizeOptSpread({ callLongStrike: 40000, callShortStrike: 41000, callTarget: 200, qty: 9 });
  assert.equal(full.callLongStrike, 40000);
  assert.equal(full.callShortStrike, 41000);
  assert.equal(full.callTarget, 200);
  assert.equal('qty' in full, false);
  const partial = sanitizeOptSpread({ callLongStrike: 40000, callTarget: 200 }); // 缺賣腳
  assert.equal(partial.callLongStrike, null);
  assert.equal(partial.callShortStrike, null);
  assert.equal(partial.callTarget, null);
  const bad = sanitizeOptSpread({ callLongStrike: -5, callShortStrike: 41000, callTarget: 200 });
  assert.equal(bad.callLongStrike, null);
  // Put 預設不受 Call 影響
  assert.equal(full.longStrike, 36000);
  assert.equal(full.target, 260);
});

test('Call 價差報價：買 Call−賣 Call 的立即／中間淨支出，口徑同 Put 版', () => {
  const rows = [
    { strike: 40000, call: { bid: 300, ask: 340, last: 0 }, put: { bid: 1, ask: 2, last: 0 } },
    { strike: 41000, call: { bid: 120, ask: 150, last: 0 }, put: { bid: 1, ask: 2, last: 0 } },
  ];
  const q = spreadQuotes(rows, 40000, 41000, 'call');
  assert.equal(q.immediate, 340 - 120); // 220
  assert.equal(q.mid, 320 - 135); // 185
  assert.equal(q.longCall.ask, 340);
  assert.equal(q.shortCall.bid, 120);
  assert.equal(q.longWide, false);
  assert.equal(spreadQuotes(rows, 42000, 41000, 'call'), null); // 履約價不存在
  // 寬盤口：買腳改用成交價並標記
  const wide = [
    { strike: 40000, call: { bid: 700, ask: 1150, last: 750 }, put: { bid: 1, ask: 2, last: 0 } },
    { strike: 41000, call: { bid: 120, ask: 150, last: 0 }, put: { bid: 1, ask: 2, last: 0 } },
  ];
  const qw = spreadQuotes(wide, 40000, 41000, 'call');
  assert.equal(qw.longWide, true);
  assert.equal(qw.immediate, 750 - 120);
  assert.equal(qw.mid, 750 - 135);
});

// ---- 來源解析器（fixture 依實抓頁面結構）----
test('富聯網解析：標題驗證＋11 欄列', () => {
  const html = `<span id="ContentPlaceHolder1_div_name">TXO-台指202701</span>
  <table><tr class='R' ><td>730</td><td>800</td><td>780</td><td>10</td><td>5</td><td>36000</td><td>530</td><td>575</td><td>550</td><td>-5</td><td>7</td></tr></table>`;
  const got = parseMoneylinkChain(html, '台指202701');
  assert.equal(got.rows.length, 1);
  assert.equal(got.rows[0].strike, 36000);
  assert.equal(got.rows[0].put.ask, 575);
  assert.equal(parseMoneylinkChain(html, '台指202702'), null); // 標題不符不採用
  assert.equal(moneylinkMonthlyDeputy('202701'), 'WTXOF7');
  assert.equal(moneylinkWeeklyDeputy({ code: '202701W1', expiry: '2027-01-06' }), 'WTX1F7');
});

test('optree 解析：label 對照與 T 字列（- 視為無價）', () => {
  const sel = `<select name="item_type"><option value="0">請選擇</option><option value="3">台指1W2701</option><option value="1">台指2701</option></select>`;
  const map = parseOptreeItemTypes(sel);
  assert.equal(map.get('台指1W2701'), '3');
  assert.equal(optreeLabel({ code: '202701W1', expiry: '2027-01-06' }), '台指1W2701');
  assert.equal(optreeLabel('202701'), '台指2701');
  const html = `<div>資料時間：2026/12/28 21:13:07</div><table><tr>
   <td class="call_deal_time">21:12</td><td class="call_buy">100</td><td class="call_sell">120</td><td class="call_deal">-</td>
   <td><p>38000</p></td>
   <td class="put_buy">200</td><td class="put_sell">240</td><td class="put_deal">230</td></tr></table>`;
  const got = parseOptreeChain(html);
  assert.equal(got.rows.length, 1);
  assert.deepEqual(got.rows[0].call, { bid: 100, ask: 120, last: 0 });
  assert.deepEqual(got.rows[0].put, { bid: 200, ask: 240, last: 230 });
  assert.equal(got.quoteTimeText, '2026/12/28 21:13:07');
});

test('MIS 解析（best-effort 欄位容忍）', () => {
  const j = { RtData: { QuoteList: [
    { SymbolID: 'TXO202701C36000', CLPrice: '780', BidPrice1: '755', AskPrice1: '800' },
    { SymbolID: 'TXO202701P36000', CLPrice: '550', BidPrice1: '530', AskPrice1: '575' },
  ] } };
  const rows = parseMisQuoteList(j, { code: '202701' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].call.last, 780);
  assert.equal(parseMisQuoteList({}, {}), null);
});

// ---- 推播武裝/解除（只推一次、回到目標上方重新武裝）----
function optRecord() {
  return {
    subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'x', auth: 'y' } },
    configs: { TXF: { ...structuredClone(DEFAULT_CONFIG), enabled: false },
               NQ: { ...structuredClone(DEFAULT_CONFIG), enabled: false },
               BTC: { ...structuredClone(DEFAULT_CONFIG), enabled: false } },
    states: { TXF: freshState(), NQ: freshState(), BTC: freshState() },
    warns: { TXF: null, NQ: null, BTC: null },
    warnStates: { TXF: { armed: true, acked: false, lastNotify: null },
                  NQ: { armed: true, acked: false, lastNotify: null },
                  BTC: { armed: true, acked: false, lastNotify: null } },
    optSpread: { ...DEFAULT_OPT_SPREAD },
    optSpreadState: { armed: true, lastNotify: null },
  };
}
const now = new Date('2026-12-28T13:00:00Z');
const optData = mid => {
  // 由目標 mid 反推兩腳：long put 中間價 = mid + 552.5、short put 中間價 552.5
  const longMid = mid + 552.5;
  return { TXF: null, NQ: null, BTC: null, OPT: { chains: { '202701': [
    { strike: 35000, call: { bid: 0, ask: 0, last: 0 }, put: { bid: 530, ask: 575, last: 0 } },
    { strike: 36000, call: { bid: 0, ask: 0, last: 0 }, put: { bid: longMid - 22.5, ask: longMid + 22.5, last: 0 } },
  ] } } };
};
test('價差推播：≤目標推一次、續低不重推、回到上方重新武裝後再推', () => {
  const r = optRecord();
  // 高於目標：不推、保持武裝
  assert.equal(evaluateRecord(r, optData(300), now).filter(n => n.tag === 'sma266-optspread').length, 0);
  assert.equal(r.optSpreadState.armed, true);
  // 掉到目標內：推一次
  const notes = evaluateRecord(r, optData(250), now).filter(n => n.tag === 'sma266-optspread');
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /選擇權價差淨支出/);
  assert.equal(r.optSpreadState.armed, false);
  // 續低：不重推
  assert.equal(evaluateRecord(r, optData(240), now).filter(n => n.tag === 'sma266-optspread').length, 0);
  // 回到目標上方：重新武裝（不推）
  assert.equal(evaluateRecord(r, optData(280), now).filter(n => n.tag === 'sma266-optspread').length, 0);
  assert.equal(r.optSpreadState.armed, true);
  // 再掉下來：再推一次
  assert.equal(evaluateRecord(r, optData(255), now).filter(n => n.tag === 'sma266-optspread').length, 1);
  // 停用時不推
  const r2 = optRecord();
  r2.optSpread.enabled = false;
  assert.equal(evaluateRecord(r2, optData(200), now).filter(n => n.tag === 'sma266-optspread').length, 0);
});

// ---- v89 每日歷史種子與水位線 ----
test('每日種子：238 筆、2026-01-02 至 12-28、日期遞增、值皆有效', () => {
  assert.equal(OPT_DAILY_HIST.length, 238);
  assert.equal(OPT_DAILY_HIST[0].d, '2026-01-02');
  assert.equal(OPT_DAILY_HIST.at(-1).d, '2026-12-28');
  for (let i = 0; i < OPT_DAILY_HIST.length; i++) {
    const r = OPT_DAILY_HIST[i];
    assert.ok(Number.isFinite(r.i) && r.i > 0 && Number.isFinite(r.r) && r.r > 0, r.d);
    if (i) assert.ok(OPT_DAILY_HIST[i - 1].d < r.d, '日期嚴格遞增');
  }
  const rows = seedDailyHistory();
  assert.equal(rows.length, 238);
  assert.equal(rows[0].date, '2026-01-02');
  assert.equal(rows[137].date, '2026-07-31'); // H1 段最後一日
  assert.equal(rows[138].date, '2026-08-03'); // 既有 8–12 月段起點，值與 v89 種子逐字一致
  assert.equal(rows[138].index, 0.016878);
  assert.equal(rows.at(-1).basis, 'settlement');
  assert.equal(rows.at(-1).code, '202701F2');
});

test('水位線 20/50/80 百分位（線性插值）與每日百分位', () => {
  const seq = Array.from({ length: 100 }, (_, i) => i + 1);
  const lv = percentileLevels(seq);
  assert.equal(lv.n, 100);
  assert.ok(Math.abs(lv.p50 - 50.5) < 1e-9);
  assert.ok(Math.abs(lv.p20 - 20.8) < 1e-9);
  assert.ok(Math.abs(lv.p80 - 80.2) < 1e-9);
  assert.equal(percentileLevels([1, 2, 3]), null); // 樣本不足不編水位
  const vals = seedDailyHistory().map(x => x.index);
  const lv2 = percentileLevels(vals);
  assert.ok(lv2.p20 < lv2.p50 && lv2.p50 < lv2.p80);
  // 目前水位＝最後一日在全樣本中的百分位
  const cur = percentileOf(vals.at(-1), vals);
  assert.equal(cur.n, 238);
  const le = vals.filter(v => v <= vals.at(-1)).length;
  assert.equal(cur.pct, Math.round(le / vals.length * 100));
  assert.equal(cur.pct, 44); // 2026-12-28 收盤值在 2026 全年分母下的水位（舊 100 筆分母為 69）
});

// ---- v89 趨勢判讀（5 日均 vs 20 日均、±2% 盤整）----
test('趨勢判讀：上行/下行/盤整與樣本不足', () => {
  assert.equal(trendFromAverages(0.021, 0.02).state, 'up');
  assert.equal(trendFromAverages(0.021, 0.02).text, '隱波上行中');
  assert.equal(trendFromAverages(0.019, 0.02).state, 'down');
  assert.equal(trendFromAverages(0.0202, 0.02).state, 'flat'); // +1% 在 ±2% 內
  assert.equal(trendFromAverages(0.0198, 0.02).state, 'flat');
  assert.equal(trendFromAverages(null, 0.02), null);
  const rising = Array.from({ length: 25 }, (_, i) => 0.01 + i * 0.0004);
  assert.equal(ivTrend(rising).state, 'up');
  const falling = [...rising].reverse();
  assert.equal(ivTrend(falling).state, 'down');
  assert.equal(ivTrend(rising.slice(0, 10)), null); // 不滿 20 筆不判讀
  assert.ok(Math.abs(movingAvg([1, 2, 3, 4, 5], 5) - 3) < 1e-12);
  assert.equal(movingAvg([1, 2], 5), null);
});

// ---- v89 掛牌種子（37 期）與掛牌點連線 ----
test('掛牌種子合併 89 期（1–9 月 67＋Q4 22），公式與 v88 種子一致', () => {
  const all = allBirthSeeds();
  assert.equal(OPT_BIRTH_SEED.length, 67);
  assert.equal(all.length, 89);
  assert.equal(all.filter(s => s.kind === 'W').length, 39);
  assert.equal(all.filter(s => s.kind === 'F').length, 50);
  assert.equal(all[0].code, '202601F3');
  assert.equal(all[0].listed, '2026-01-02');
  assert.equal(all.at(-1).code, '202701F2');
  for (const s of all) {
    const days = birthDays({ listed: s.listed, expiry: s.expiry });
    const bi = normalizedIndex(s.atmStraddle, s.underlyingOpen, days);
    assert.ok(Math.abs(bi - s.birthIndex) < 1e-5, `${s.code} ${bi} vs ${s.birthIndex}`);
  }
});

test('掛牌點連線：鏈式拼接與每日鏈同尺、錨日（08-03）因子為 1', () => {
  const hist = seedDailyHistory();
  const line = buildBirthLine(hist);
  assert.equal(line.length, 89);
  // 假日順延會同日掛牌多期（如 2026-02-23 春節後 3 期），只要求非遞減
  for (let i = 1; i < line.length; i++) assert.ok(line[i - 1].date <= line[i].date, '依掛牌日排序');
  for (const p of line) assert.ok(Number.isFinite(p.index) && p.index > 0, p.code);
  // 第一個掛牌點＝2026-01-02 的 202601F3，F = 首日鏈值÷原始值
  assert.equal(line[0].code, '202601F3');
  assert.ok(Math.abs(line[0].factor - 0.007434 / 0.007263) < 0.001, `${line[0].factor}`);
  assert.ok(Math.abs(line[0].index - line[0].birthIndex * line[0].factor) < 1e-12);
  // 2026-08-07 本身就是換期點（F2→F3），F = 當日鏈值÷原始值 ≈ 0.956（與 v89 相同）
  const f3 = line.find(p => p.code === '202608F3');
  assert.ok(Math.abs(f3.factor - 0.013423 / 0.014041) < 0.001, `${f3.factor}`);
  // 種子第一天（08-03）尚未換期，F=1
  assert.equal(birthChainFactor(hist, '2026-08-03'), 1);
  // 12-28 的 F ＝ 鏈值 0.012365 ÷ 原始 0.016155 ≈ 0.765，最後一點被因子縮放
  const last = line.at(-1);
  assert.equal(last.code, '202701F2');
  assert.ok(Math.abs(last.factor - 0.012365 / 0.016155) < 0.01, `${last.factor}`);
  assert.ok(last.index < last.birthIndex);
});

// ---- v89 寬盤口修正（>100 點改用成交價）----
test('寬盤口：單腳價差 >100 改用成交價、=100 不觸發、無成交價不亂改', () => {
  assert.deepEqual(spreadLegPrice({ bid: 700, ask: 1150, last: 750 }),
    { bid: 750, ask: 750, mid: 750, wide: true });
  assert.deepEqual(spreadLegPrice({ bid: 700, ask: 800, last: 750 }),
    { bid: 700, ask: 800, mid: 750, wide: false }); // 價差剛好 100 不算寬
  assert.deepEqual(spreadLegPrice({ bid: 700, ask: 1150, last: 0 }),
    { bid: 700, ask: 1150, mid: 925, wide: false }); // 無成交價可改用 → 維持原口徑
  const rows = [
    { strike: 35000, call: { bid: 1, ask: 2, last: 0 }, put: { bid: 530, ask: 575, last: 550 } },
    { strike: 36000, call: { bid: 1, ask: 2, last: 0 }, put: { bid: 700, ask: 1150, last: 750 } },
  ];
  const q = spreadQuotes(rows, 36000, 35000);
  assert.equal(q.longWide, true);
  assert.equal(q.shortWide, false);
  assert.equal(q.immediate, 750 - 530); // 買腳改用成交價 750，不再被 1150 灌水
  assert.equal(q.mid, 750 - (530 + 575) / 2); // 197.5
  // 兩腳都正常時旗標皆 false、數字與 v88 相同
  const q2 = spreadQuotes(spreadRows, 36000, 35000);
  assert.equal(q2.longWide, false);
  assert.equal(q2.shortWide, false);
});

test('Call 價差推播：未設定不推；設定後 ≤目標推一次、與 Put 武裝獨立（v98）', () => {
  // Call：賣腳 41000 中間價固定 135，買腳 40000 中間價 = 目標 mid + 135。
  // Put：中間價 925 - 552.5 = 372.5 恆高於目標 260，Put 不推、保持武裝，用來驗證互不影響。
  const callData = mid => { const longMid = mid + 135; return { TXF: null, NQ: null, BTC: null, OPT: { chains: { '202701': [
    { strike: 40000, call: { bid: longMid - 20, ask: longMid + 20, last: 0 }, put: { bid: 0, ask: 0, last: 0 } },
    { strike: 41000, call: { bid: 115, ask: 155, last: 0 }, put: { bid: 0, ask: 0, last: 0 } },
    { strike: 35000, call: { bid: 0, ask: 0, last: 0 }, put: { bid: 530, ask: 575, last: 0 } },
    { strike: 36000, call: { bid: 0, ask: 0, last: 0 }, put: { bid: 900, ask: 950, last: 0 } },
  ] } } } };
  const isCall = n => /Call 組合/.test(n.title);
  const r = optRecord();
  // 未設定 Call：價再低也不推任何 Call 通知
  assert.equal(evaluateRecord(r, callData(100), now).filter(isCall).length, 0);
  assert.deepEqual(r.optSpreadCallState, { armed: true, lastNotify: null }); // 舊紀錄經 normalize 自動補上 Call 狀態
  r.optSpread = { ...r.optSpread, callLongStrike: 40000, callShortStrike: 41000, callTarget: 200 };
  // 高於目標：不推、保持武裝
  assert.equal(evaluateRecord(r, callData(300), now).filter(isCall).length, 0);
  assert.equal(r.optSpreadCallState.armed, true);
  // 到價：推一次，標題標明 Call 組合
  const notes = evaluateRecord(r, callData(150), now).filter(n => n.tag === 'sma266-optspread');
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /Call 組合/);
  assert.match(notes[0].body, /買 40,000 Call＋賣 41,000 Call/);
  assert.equal(r.optSpreadCallState.armed, false);
  assert.equal(r.optSpreadState.armed, true); // Put 武裝不受影響
  // 續低：不重推
  assert.equal(evaluateRecord(r, callData(140), now).filter(isCall).length, 0);
  // 回到目標上方：重新武裝；再跌回：再推一次
  evaluateRecord(r, callData(300), now);
  assert.equal(r.optSpreadCallState.armed, true);
  assert.equal(evaluateRecord(r, callData(180), now).filter(isCall).length, 1);
});

test('價差推播用修正後口徑：寬盤口灌水的假高價不擋推播', () => {
  const r = optRecord();
  // 買腳盤口 700/1400（寬 700）灌水中間價至 497.5；成交價 760 修正後 = 207.5 ≤ 260
  const data = { TXF: null, NQ: null, BTC: null, OPT: { chains: { '202701': [
    { strike: 35000, call: { bid: 0, ask: 0, last: 0 }, put: { bid: 530, ask: 575, last: 0 } },
    { strike: 36000, call: { bid: 0, ask: 0, last: 0 }, put: { bid: 700, ask: 1400, last: 760 } },
  ] } } };
  const notes = evaluateRecord(r, data, now).filter(n => n.tag === 'sma266-optspread');
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /207\.5/);
});

// ---- v89 每日 append 決策（純函式）----
test('每日 append：已有不補、無來源不補、有 l 用校正因子換算鏈尺度', () => {
  const have = new Set(['2026-12-28']);
  assert.equal(planDailyAppend({ targetDate: '2026-12-28', haveDates: have,
    dailyEntry: { i: 0.02, code: '202701F2', l: 1 }, scale: 0.01 }), null);
  assert.equal(planDailyAppend({ targetDate: '2026-12-29', haveDates: have,
    dailyEntry: null, scale: 0.01 }), null);
  const p = planDailyAppend({ targetDate: '2026-12-29', haveDates: have,
    dailyEntry: { i: 0.016, code: '202701F2', l: 2 }, scale: 0.006 });
  assert.equal(p.index, 0.012); // l × S 換到每日鏈尺度
  assert.equal(p.indexRaw, 0.016);
  assert.equal(p.scaled, true);
  assert.equal(p.basis, 'intraday_close');
  const p2 = planDailyAppend({ targetDate: '2026-12-29', haveDates: have,
    dailyEntry: { i: 0.016, code: '202701F2' }, scale: null });
  assert.equal(p2.index, 0.016); // 無校正因子退回原始指數並標 scaled=false
  assert.equal(p2.scaled, false);
});

// ---- v102 掛牌即時快照 ----
const W2 = { code: '202701W2', kind: 'W', listed: '2026-12-30', expiry: '2027-01-13' };
const bq = (atMs, straddle, extra = {}) => ({ atMs, spot: 39000, strike: 39000,
  straddle, callPrice: straddle / 2, callBasis: '成交價',
  putPrice: straddle / 2, putBasis: '成交價', openStraddle: null, source: 'test', ...extra });

test('開盤跨式：兩腳都有開盤價才組得成，缺一腳回 null 不假造', () => {
  const rows = [
    { strike: 39000, call: { bid: 1, ask: 2, last: 3, open: 1000 }, put: { bid: 1, ask: 2, last: 3, open: 1100 } },
    { strike: 39100, call: { bid: 1, ask: 2, last: 3 }, put: { bid: 1, ask: 2, last: 3, open: 900 } },
  ];
  assert.equal(openStraddleAtStrike(rows, 39000), 2100);
  assert.equal(openStraddleAtStrike(rows, 39100), null); // Call 無 open 欄位
  assert.equal(openStraddleAtStrike(rows, 39200), null); // 履約價不存在
  // 現行三來源的列沒有 open 欄位 → 恆 null（與 pickAtmStraddle 用的列同形）
  assert.equal(openStraddleAtStrike(chainAt(38000), 38000), null);
});

test('掛牌快照存取：第一筆建檔、第二筆定案、定案後與同分鐘重複都不覆蓋', () => {
  const t0 = birthMomentMs(W2.listed);
  const rec1 = applyBirthQuote(null, W2, bq(t0 + 5 * 60000, 2000));
  assert.equal(rec1.quote1.straddle, 2000);
  assert.equal(rec1.quote2, null);
  assert.equal(rec1.catchUp, false); // 掛牌 5 分鐘內抓到，不算補抓
  assert.equal(rec1.composite.provisional, true);
  assert.equal(rec1.composite.final, false);
  assert.equal(rec1.composite.straddle, 2000); // 只一筆先用該筆
  // 同一分鐘 bucket 再來一筆：不算第二筆、原紀錄不動
  const same = applyBirthQuote(rec1, W2, bq(t0 + 5 * 60000 + 30000, 9999));
  assert.equal(same, rec1);
  assert.equal(same.quote2, null);
  // 下一分鐘：填 quote2 並定案；無 open 時綜合值＝兩筆平均
  const rec2 = applyBirthQuote(rec1, W2, bq(t0 + 6 * 60000, 2200));
  assert.equal(rec2.quote2.straddle, 2200);
  assert.equal(rec2.composite.final, true);
  assert.equal(rec2.composite.provisional, false);
  assert.equal(rec2.composite.straddle, 2100);
  // 定案後再多取樣：原樣回傳、永不覆蓋
  const rec3 = applyBirthQuote(rec2, W2, bq(t0 + 7 * 60000, 500));
  assert.equal(rec3, rec2);
  assert.equal(rec3.composite.straddle, 2100);
  // 無效報價（跨式 ≤0）不建檔
  assert.equal(applyBirthQuote(null, W2, bq(t0, 0)), null);
});

test('掛牌快照補抓標記：掛牌逾 1 小時才抓到第一筆標 catchUp', () => {
  const t0 = birthMomentMs(W2.listed);
  const late = applyBirthQuote(null, W2, bq(t0 + 3 * 3600000, 2000)); // 盤中才上線
  assert.equal(late.catchUp, true);
  const nextDay = applyBirthQuote(null, W2, bq(t0 + 26 * 3600000, 2000)); // 隔天才補到
  assert.equal(nextDay.catchUp, true);
});

test('綜合值：三筆取中位數、指數公式與種子 birthIndex 相同', () => {
  const t0 = birthMomentMs(W2.listed);
  let rec = applyBirthQuote(null, W2, bq(t0 + 60000, 2000, { openStraddle: 2100 }));
  rec = applyBirthQuote(rec, W2, bq(t0 + 120000, 2200));
  assert.equal(rec.openStraddle, 2100);
  assert.equal(rec.composite.straddle, 2100); // 2000/2100/2200 的中位數
  assert.equal(rec.composite.spot, 39000); // 中位筆（open）沿用 quote1 的台指
  const expect = normalizedIndex(2100, 39000, birthDays(W2));
  assert.ok(Math.abs(rec.composite.index - expect) < 1e-12);
  assert.deepEqual(rec.composite.parts, ['quote1', 'quote2', 'open']);
  // 只有 quote1＋open（未滿兩筆）：平均、仍是暫定
  const recP = applyBirthQuote(null, W2, bq(t0 + 60000, 2000, { openStraddle: 2200 }));
  assert.equal(recP.composite.straddle, 2100);
  assert.equal(recP.composite.provisional, true);
});

test('基準來源優先序：即時快照 > 種子 > 舊 KV 擷取；即時基準標示來源', () => {
  const live = { straddle: 1, index: 0.01, sourceKind: 'live' };
  const seed = { straddle: 2, index: 0.02, sourceKind: 'settlement' };
  const kv = { straddle: 3, index: 0.03, sourceKind: 'sample' };
  assert.equal(pickBaseline({ live, seed, kv }), live);
  assert.equal(pickBaseline({ live: null, seed, kv }), seed);
  assert.equal(pickBaseline({ live: null, seed: null, kv }), kv);
  assert.equal(pickBaseline({ live: null, seed: null, kv: null }), null);
  const t0 = birthMomentMs(W2.listed);
  const rec = applyBirthQuote(null, W2, bq(t0 + 3 * 3600000, 2000));
  const base = baselineFromLiveRecord(rec, W2);
  assert.equal(base.sourceKind, 'live');
  assert.match(base.source, /即時掛牌快照/);
  assert.match(base.source, /當日補抓/);
  assert.match(base.source, /暫定/);
  assert.equal(base.index, rec.composite.index);
  assert.equal(BIRTHLIVE_KEY('202701W2'), 'opt:birthlive:202701W2');
});

test('快照啟動條件：有種子的系列不碰；無種子且無 KV 時安全回 null', async () => {
  const w1 = { code: '202701W1', kind: 'W', listed: '2026-12-23', expiry: '2027-01-06' };
  const atm = { strike: 39000, straddle: 2000, callPrice: 900, putPrice: 1100, callBasis: '成交價', putBasis: '成交價' };
  // 有種子（歷史結算價作法）→ 不啟動即時快照
  assert.equal(await captureBirthLiveQuote(w1, { now: new Date(), spot: 39000, atm, rows: [] }), null);
  // 無種子新系列但測試環境未設定 KV → 回 null 不丟錯（取樣主流程不擋）
  assert.equal(await captureBirthLiveQuote(W2, { now: new Date(), spot: 39000, atm, rows: [] }), null);
});

test('loadBaseline：種子系列維持結算價/開盤價基準；F 無種子無報價退回 null', async () => {
  const w1 = await loadBaseline({ code: '202701W1', kind: 'W', listed: '2026-12-23', expiry: '2027-01-06' });
  assert.equal(w1.index, OPT_SEED.find(s => s.code === '202701W1').birthIndex);
  assert.equal(w1.sourceKind, 'settlement'); // W1 種子 atmSource=settlement_fallback
  const f3 = await loadBaseline({ code: '202612F3', kind: 'F', listed: '2026-12-04', expiry: '2026-12-18' });
  assert.equal(f3.sourceKind, 'open'); // F3 種子 atmSource=open
  // 未來 F 系列：無種子、測試環境無 KV（等同抓不到即時報價）→ null，行為同舊版
  const futureF = { code: '202701F3', kind: 'F', listed: '2027-01-08', expiry: '2027-01-22' };
  assert.equal(seedBaseline(futureF), null);
  assert.equal(await loadBaseline(futureF), null);
  assert.equal(await loadBaseline(W2), null); // W2 無 KV 時也尚無基準，不編數字
});
