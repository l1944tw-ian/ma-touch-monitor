import test from 'node:test';
import assert from 'node:assert/strict';
import { flipAdam, adamOverlap } from '../public/strategy.js';

// 合成 5 分 K：盤整 39000-39200（15分聚合高低近似），後突破站上。
function series({ breakoutClose = 39300, after = [39450, 39550, 39600] } = {}) {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); // 台北 09:00
  let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  // 40 根 15 分 K 盤整（每根 3 筆 5 分 K），高低交替 39200/39000
  for (let b = 0; b < 40; b++) { push(39100); push(b % 2 ? 39000 : 39200); push(39100); }
  // 突破根：無真開盤時開盤取第一筆取樣 39250，收 39300 站上邊界 39200
  push(39250); push(39280); push(breakoutClose);
  for (const v of after) { push(v - 20); push(v - 10); push(v); }
  return { closes, times };
}
test('翻亞當做多：用戶公式 收盤−前波低點+開盤，進度與八成警覺', () => {
  const { closes, times } = series();
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39400 });
  assert.ok(f, '應偵測到突破');
  assert.equal(Math.round(f.boundary), 39200);
  assert.equal(Math.round(f.height), 200);
  // 用戶公式：翻點收39300 − 前波低點39000 + 翻點開39250（第一筆取樣）= 39550
  assert.equal(Math.round(f.open), 39250);
  assert.equal(Math.round(f.close), 39300);
  assert.equal(Math.round(f.priorPrice), 39000);
  assert.equal(Math.round(f.target), 39550);
  assert.equal(f.satisfied, false); // 現價39400 尚未到 39550
});
test('翻亞當：突破後收回盤整內＝該翻不翻，不顯示', () => {
  const { closes, times } = series({ after: [39150, 39100] });
  assert.equal(flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39100 }), null);
});
test('翻亞當做空鏡像：收盤−前波高點+開盤', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  for (let b = 0; b < 40; b++) { push(39100); push(b % 2 ? 39000 : 39200); push(39100); }
  push(38950); push(38920); push(38900);
  push(38750); push(38720); push(38700);
  const f = flipAdam(closes, times, { tfMinutes: 15, long: false, price: 38700 });
  assert.ok(f); assert.equal(Math.round(f.priorPrice), 39200); assert.equal(Math.round(f.target), 38650); assert.equal(f.satisfied, false); // 38900−39200+38950（第一筆取樣）
});
test('翻亞當多視窗：乾淨盤整被選中，附視窗/觸碰/評分', () => {
  const { closes, times } = series();
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39350 });
  assert.ok(f);
  assert.equal(f.window, 40); // 最長且邊界反覆驗證的乾淨段勝出，非固定32根
  assert.ok(f.touchesHi >= 2 && f.touchesLo >= 2);
  assert.ok(Number.isFinite(f.score) && f.score > 0);
});
test('翻亞當v60：單根尖刺不設定邊界，邊界取次高真極值', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  for (let b = 0; b < 38; b++) { push(39050); push(b % 2 ? 39000 : 39100); push(39050); }
  push(39200); push(39400); push(39500); // 尖刺根：上邊界只被碰一次
  push(39100); push(39050); push(39100);
  push(39400); push(39550); push(39600); // 突破尖刺高點
  push(39650); push(39680); push(39700);
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39700 });
  assert.ok(f, '尖刺影線不擋翻點，實心收上邊界線即翻');
  assert.ok(f.boundary <= 39500);
});
test('翻亞當：趨勢段不硬湊盤整，改判中繼加速型', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  for (let b = 0; b < 40; b++) { const v = 38000 + b * 25; push(v); push(v + 10); push(v + 20); }
  push(39150); push(39250); push(39350);
  push(39400); push(39450); push(39500);
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39500 });
  assert.ok(f); assert.equal(f.type, 'relay'); // v67 中繼加速納入，非盤整型
});
test('v80中繼趨勢段改波段低點起漲：12/21 10:00 V型起漲15分近40,062', () => {
  // 型態重建（取樣值）：夜盤高位緩跌→09:15急跌收39,136→小停頓2根
  // （09:30–09:45，區間39,181–39,550）→10:00大實心K收39,700突破。
  // 舊定義「停頓首收−16根前收盤」起點落在夜盤高位、move為負必漏抓；
  // v80 改停頓末收 − 回望窗內最低收盤 = 39,522−39,136 = +386 通過。
  const closes = [], times = [], opens = [], highs = [], lows = [];
  const t0 = Date.UTC(2026, 11, 20, 19, 30); // 台北 12/21 03:30 起
  let i = 0;
  const bar = (o, h, l, c) => {
    for (const cc of [o, (o + c) / 2, c]) {
      opens.push(o); highs.push(h); lows.push(l); closes.push(cc);
      times.push(new Date(t0 + i++ * 300000).toISOString());
    }
  };
  for (let j = 0; j < 22; j++) { const c = 39710 - 9 * j; bar(c, c + 10, c - 10, c); } // 夜盤緩跌
  bar(39232, 39300, 39136, 39136); // 09:15 急跌低點
  bar(39181, 39350, 39181, 39312); // 09:30 停頓
  bar(39398, 39550, 39398, 39522); // 09:45 停頓
  bar(39543, 39700, 39540, 39700); // 10:00 翻點K
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39700, highs, lows, opens });
  assert.ok(f, '應偵測到中繼翻');
  assert.equal(f.type, 'relay');
  assert.equal(f.window, 2); // 停頓2根，非把整個早上當停頓
  assert.equal(Math.round(f.priorPrice), 39181); // 近峰值＝停頓區最低
  assert.equal(Math.round(f.target), 40062); // 39,700−39,181+39,543
});
test('滿足區重疊：差距<=100點標示', () => {
  const pairs = adamOverlap([
    { label: '15分翻亞當', target: 40153 }, { label: '60分翻亞當', target: 40200 }]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].gap, 47);
});
test('翻亞當遠階：同一翻點K找更遠波段低點，近/遠兩階目標', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  const bar = (a, b, c) => { push(a); push(b); push(c); };
  // 前一波：跌到遠低 38800 後反彈，再進盤整
  bar(39050, 38950, 39050); bar(38950, 38800, 38950);
  bar(39000, 38950, 39000); bar(39100, 39050, 39100);
  for (let b = 0; b < 40; b++) bar(39100, b % 2 ? 39000 : 39200, 39100);
  bar(39250, 39280, 39300); // 翻點K：開39250（第一筆取樣）收39300
  bar(39430, 39440, 39450);
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39450 });
  assert.ok(f);
  assert.equal(f.tiers.length, 2);
  assert.equal(Math.round(f.tiers[0].priorPrice), 39000);
  assert.equal(Math.round(f.tiers[0].target), 39550); // 近：39300−39000+39250
  assert.equal(Math.round(f.tiers[1].priorPrice), 38800);
  assert.equal(Math.round(f.tiers[1].target), 39750); // 遠：39300−38800+39250
  assert.equal(Math.round(f.farTarget), 39750);
  assert.ok(f.tiers[1].progress < f.tiers[0].progress);
});
test('翻亞當遠階做空鏡像：更遠波段高點', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  const bar = (a, b, c) => { push(a); push(b); push(c); };
  bar(39150, 39250, 39150); bar(39250, 39400, 39250);
  bar(39200, 39250, 39200); bar(39100, 39150, 39100);
  for (let b = 0; b < 40; b++) bar(39100, b % 2 ? 39000 : 39200, 39100);
  bar(38950, 38920, 38900); // 翻點K：開38950（第一筆取樣）收38900
  bar(38770, 38760, 38750);
  const f = flipAdam(closes, times, { tfMinutes: 15, long: false, price: 38750 });
  assert.ok(f);
  assert.equal(f.tiers.length, 2);
  assert.equal(Math.round(f.tiers[0].priorPrice), 39200);
  assert.equal(Math.round(f.tiers[0].target), 38650); // 近：38900−39200+38950
  assert.equal(Math.round(f.tiers[1].priorPrice), 39400);
  assert.equal(Math.round(f.tiers[1].target), 38450); // 遠：38900−39400+38950
});
test('翻亞當：無合格遠峰值只顯示近階，不硬湊', () => {
  const { closes, times } = series();
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39350 });
  assert.ok(f);
  assert.equal(f.tiers.length, 1);
  assert.equal(f.farTarget, null);
});

test('翻亞當真開盤：barOpens 有值時用真開盤而非第一筆取樣（貼近手算）', () => {
  const { closes, times } = series();
  const opens = closes.map(() => null);
  // 翻點K 第一根 5 分 K 的真開盤 39210（第一筆收盤取樣為 39250）
  opens[120] = 39210;
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39400, opens });
  assert.ok(f);
  assert.equal(Math.round(f.open), 39210);
  assert.equal(Math.round(f.target), 39510); // 39300−39000+39210
});
test('翻亞當真高低：前波低點取 barLows 真低而非收盤極值', () => {
  const { closes, times } = series();
  const lows = closes.map(c => c - 25); // 下影線真低比收盤低 25 點
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39400, lows });
  assert.ok(f);
  assert.equal(Math.round(f.priorPrice), 38975); // 39000−25
  assert.equal(Math.round(f.target), 39575); // 39300−38975+39250
});
test('翻亞當v60：邊界觸碰用真影線判定，收盤沒碰到也算兩點一線', () => {
  const closes = [], times = [], highs = [], lows = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = (c, h, l) => { closes.push(c); highs.push(h); lows.push(l); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  // 收盤只在 39080-39120 震盪（收盤極值碰不到邊界），影線反覆碰 39200/39000
  for (let b = 0; b < 40; b++) { push(39100, 39120, 39080); push(b % 2 ? 39080 : 39120, b % 2 ? 39100 : 39200, b % 2 ? 39000 : 39100); push(39100, 39120, 39080); }
  push(39250, 39260, 39240); push(39280, 39290, 39260); push(39300, 39310, 39280);
  push(39430, 39460, 39420); push(39440, 39460, 39430); push(39450, 39460, 39440);
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39450, highs, lows });
  assert.ok(f, '影線觸碰成立應偵測到翻點');
  assert.equal(Math.round(f.boundary), 39200);
  assert.equal(Math.round(f.priorPrice), 39000);
});
test('翻亞當v60遠階：回望拉長抓前一波低點（差距超過1.5倍盤整高度）', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  const bar = (a, b, c) => { push(a); push(b); push(c); };
  bar(38800, 38400, 38800); bar(38600, 38250, 38600); // 前一波低點 38250
  bar(38900, 38700, 38900); bar(39100, 39000, 39100);
  for (let b = 0; b < 40; b++) bar(39100, b % 2 ? 39000 : 39200, 39100);
  bar(39250, 39280, 39300);
  bar(39430, 39440, 39450);
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39450 });
  assert.ok(f);
  assert.equal(f.tiers.length, 2);
  assert.equal(Math.round(f.tiers[1].priorPrice), 38250);
  assert.equal(Math.round(f.tiers[1].target), 40300); // 39300−38250+39250
});
test('翻亞當v61大波階：前前波低點第三階，近/遠不動、不進tiers', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  const bar = (a, b, c) => { push(a); push(b); push(c); };
  bar(37800, 37600, 37800); bar(37500, 37000, 37500); bar(38000, 37800, 38500); // 前前波大波低 37000 後大反彈
  bar(39050, 38950, 39050); bar(38950, 38800, 38950); // 前一波遠低 38800
  bar(39000, 38950, 39000); bar(39100, 39050, 39100);
  for (let b = 0; b < 40; b++) bar(39100, b % 2 ? 39000 : 39200, 39100);
  bar(39250, 39280, 39300);
  bar(39430, 39440, 39450);
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39450 });
  assert.ok(f);
  assert.equal(f.tiers.length, 2); // 大波不進 tiers，推播/重疊/候選自然排除
  assert.equal(Math.round(f.tiers[0].target), 39550);
  assert.equal(Math.round(f.tiers[1].target), 39750);
  assert.ok(f.big, '應有大波階');
  assert.equal(Math.round(f.big.priorPrice), 37000);
  assert.equal(Math.round(f.bigTarget), 41550); // 39300−37000+39250
  assert.ok(f.big.progress < f.tiers[1].progress);
});
test('翻亞當v61大波階做空鏡像：前前波高點', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  const bar = (a, b, c) => { push(a); push(b); push(c); };
  bar(40400, 40600, 40400); bar(40700, 41200, 40700); bar(40200, 40400, 39700); // 前前波大波高 41200
  bar(39150, 39250, 39150); bar(39250, 39400, 39250); // 遠高 39400
  bar(39200, 39250, 39200); bar(39100, 39150, 39100);
  for (let b = 0; b < 40; b++) bar(39100, b % 2 ? 39000 : 39200, 39100);
  bar(38950, 38920, 38900);
  bar(38770, 38760, 38750);
  const f = flipAdam(closes, times, { tfMinutes: 15, long: false, price: 38750 });
  assert.ok(f);
  assert.equal(f.tiers.length, 2);
  assert.ok(f.big);
  assert.equal(Math.round(f.big.priorPrice), 41200);
  assert.equal(Math.round(f.bigTarget), 36650); // 38900−41200+38950
});
test('翻亞當v61：無合格大波峰值不顯示大波階', () => {
  const { closes, times } = series();
  const f = flipAdam(closes, times, { tfMinutes: 15, long: true, price: 39350 });
  assert.ok(f);
  assert.equal(f.big, null);
  assert.equal(f.bigTarget, null);
});

// 兩條線邊界：壓力=上方乾淨邊界、支撐=下方乾淨邊界
import { boundaryLevels } from '../public/strategy.js';
test('邊界：盤整上下緣兩點一線，現價在中間抓壓力39200/支撐39000', () => {
  const { closes, times } = series({ after: [] });
  const b = boundaryLevels(closes, times, { price: 39100 });
  assert.ok(b.resistance && Math.abs(b.resistance.price - 39200) <= 60, JSON.stringify(b));
  assert.ok(b.support && Math.abs(b.support.price - 39000) <= 60, JSON.stringify(b));
  assert.ok(b.resistance.touches >= 2 && b.support.touches >= 2);
});
test('邊界：突破後原上邊界互換成支撐', () => {
  const { closes, times } = series();
  const b = boundaryLevels(closes, times, { price: 39600 });
  assert.ok(b.support && b.support.price <= 39260, JSON.stringify(b));
});
test('邊界：單邊趨勢無兩次觸碰回 null（畫面 fallback 舊候選）', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0);
  for (let i = 0; i < 200; i++) { closes.push(39000 + i * 10); times.push(new Date(t0 + i * 300000).toISOString()); }
  const b = boundaryLevels(closes, times, { price: closes.at(-1) });
  assert.equal(b.resistance, null);
});
test('邊界：反覆穿越的髒邊緣淘汰', () => {
  const closes = [], times = [];
  const t0 = Date.UTC(2026, 11, 14, 1, 0); let i = 0;
  const push = v => { closes.push(v); times.push(new Date(t0 + i++ * 300000).toISOString()); };
  // 在 39200 上下反覆穿越多次（髒邊緣），高點群聚 39300
  for (let b = 0; b < 30; b++) { push(39100); push(b % 2 ? 39500 : 39300); push(b % 2 ? 39400 : 39150); }
  const b = boundaryLevels(closes, times, { price: 39100 });
  assert.ok(!b.resistance || Math.abs(b.resistance.price - 39300) > 60, JSON.stringify(b));
});

// ── 已驗證案例回歸（2026-12-20 用戶逐根核對拍板，照此邏輯）──
// 資料：tests/fixtures/flip-cases.json，台指 5 分 K 真 OHLC、價差調整拼接
// （202612 合約 +89 點，減 89 為當時看盤價），每案例截止時點往前 900 根。
import { readFileSync } from 'node:fs';
const flipCases = JSON.parse(readFileSync(new URL('./fixtures/flip-cases.json', import.meta.url))).cases;
function caseFlip(name, long, tfMinutes = 15) {
  const bars = flipCases[name].bars;
  return flipAdam(bars.map(b => b[4]), bars.map(b => b[0]),
    { tfMinutes, long, price: bars.at(-1)[4], opens: bars.map(b => b[1]), highs: bars.map(b => b[2]), lows: bars.map(b => b[3]) });
}
const twHM = ms => new Date(ms).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(/\s/g, ' ');
test('案例12/17 22:30做多15分：近39,417遠40,130大波41,404', () => {
  const f = caseFlip('txf-20261217-2230-long', true);
  assert.ok(f); assert.equal(f.type, 'consolidation'); assert.equal(twHM(f.barStart), '12/17 22:30');
  assert.equal(Math.round(f.open), 38911); assert.equal(Math.round(f.close), 39272);
  assert.deepEqual(f.tiers.map(t => Math.round(t.target)), [39417, 40130]);
  assert.deepEqual(f.tiers.map(t => Math.round(t.priorPrice)), [38766, 38053]); // 遠低=用戶指的12/17 10:30低點
  assert.equal(Math.round(f.bigTarget), 41404); assert.equal(Math.round(f.big.priorPrice), 36779);
});
test('案例12/17 02:45做多15分：近37,698遠38,213大波39,913', () => {
  const f = caseFlip('txf-20261217-0245-long', true);
  assert.ok(f); assert.equal(twHM(f.barStart), '12/17 02:45');
  assert.deepEqual(f.tiers.map(t => Math.round(t.target)), [37698, 38213]);
  assert.equal(Math.round(f.bigTarget), 39913); assert.equal(Math.round(f.big.priorPrice), 34904); // 用戶遠低34,815+89價差
});
test('案例12/15 08:45做空15分：近36,468遠35,798大波35,629', () => {
  const f = caseFlip('txf-20261215-0845-short', false);
  assert.ok(f); assert.equal(twHM(f.barStart), '12/15 08:45');
  assert.deepEqual(f.tiers.map(t => Math.round(t.target)), [36468, 35798]);
  assert.deepEqual(f.tiers.map(t => Math.round(t.priorPrice)), [36969, 37639]);
  assert.equal(Math.round(f.bigTarget), 35629); assert.equal(Math.round(f.big.priorPrice), 37808);
});
test('案例12/11 09:00下跌中繼加速15分：近37,186遠36,792', () => {
  const f = caseFlip('txf-20261211-0900-continuation', false, 15);
  assert.ok(f); assert.equal(f.type, 'relay'); assert.equal(twHM(f.barStart), '12/11 09:00');
  assert.deepEqual(f.tiers.map(t => Math.round(t.target)), [37186, 36792]);
  assert.deepEqual(f.tiers.map(t => Math.round(t.priorPrice)), [37673, 38067]);
  // 截止時點60分翻點K（08:45）尚未完成，不顯示
  assert.equal(caseFlip('txf-20261211-0900-continuation', false, 60), null);
});
test('案例11/16 10:45中繼加速15分空方：近42,101遠41,127大波40,073', () => {
  const f = caseFlip('txf-20261116-1045-relay-short', false, 15);
  assert.ok(f); assert.equal(f.type, 'relay'); assert.equal(twHM(f.barStart), '11/16 10:45');
  assert.equal(Math.round(f.open), 42715); assert.equal(Math.round(f.close), 42558);
  assert.deepEqual(f.tiers.map(t => Math.round(t.target)), [42101, 41127]);
  assert.deepEqual(f.tiers.map(t => Math.round(t.priorPrice)), [43172, 44146]);
  assert.equal(Math.round(f.bigTarget), 40073); assert.equal(Math.round(f.big.priorPrice), 45200);
});
test('案例12/11 08:45中繼加速60分空方：近36,509遠36,226', () => {
  const f = caseFlip('txf-20261211-0845-relay60-short', false, 60);
  assert.ok(f); assert.equal(f.type, 'relay'); assert.equal(twHM(f.barStart), '12/11 08:45');
  assert.equal(Math.round(f.open), 37589); assert.equal(Math.round(f.close), 36987);
  assert.deepEqual(f.tiers.map(t => Math.round(t.target)), [36509, 36226]);
  assert.deepEqual(f.tiers.map(t => Math.round(t.priorPrice)), [38067, 38350]);
});
test('v66 60分時段對齊：12/11 08:45聚合成一根開37,589收36,987', async () => {
  const { aggregateBars } = await import('../public/strategy.js');
  // 12/11 日盤 08:45–09:40 十二根5分K真OHLC（價差調整值，202612合約+89）
  const rows = [
    ['08:45', 37589, 37629, 37410, 37540], ['08:50', 37537, 37673, 37517, 37649],
    ['08:55', 37650, 37673, 37442, 37528], ['09:00', 37531, 37639, 37313, 37322],
    ['09:05', 37317, 37364, 37211, 37217], ['09:10', 37216, 37439, 37206, 37328],
    ['09:15', 37327, 37415, 37227, 37251], ['09:20', 37255, 37322, 37177, 37197],
    ['09:25', 37192, 37225, 37115, 37121], ['09:30', 37124, 37206, 37062, 37063],
    ['09:35', 37065, 37130, 37021, 37100], ['09:40', 37097, 37106, 36967, 36987],
    ['09:45', 36989, 37006, 36853, 36860]];
  const times = rows.map(r => `2026-12-11T${r[0]}:00+08:00`);
  const bars = aggregateBars(rows.map(r => r[4]), times, 60, 8, 15,
    rows.map(r => r[2]), rows.map(r => r[3]), rows.map(r => r[1]));
  assert.equal(bars.length, 2); // 08:45桶 + 09:45桶，不再有08:00殘根
  assert.equal(twHM(bars[0].start), '12/11 08:45');
  assert.equal(bars[0].count, 12);
  assert.equal(bars[0].open, 37589); assert.equal(bars[0].close, 36987);
  assert.equal(bars[0].thi, 37673); assert.equal(bars[0].tlo, 36967);
  assert.equal(twHM(bars[1].start), '12/11 09:45');
  // 夜盤維持整點桶：15:00起一根
  const night = aggregateBars([100, 101], ['2026-12-11T15:00:00+08:00', '2026-12-11T15:55:00+08:00'], 60, 8, 15);
  assert.equal(night.length, 1); assert.equal(night[0].count, 2);
  // 那指（芝加哥offset、dayStart17）整點桶不變：17:00與17:55同桶、18:00新桶
  const nq = aggregateBars([100, 101, 102],
    ['2026-12-11T17:00:00-06:00', '2026-12-11T17:55:00-06:00', '2026-12-11T18:00:00-06:00'], 60, -6, 17);
  assert.equal(nq.length, 2); assert.equal(nq[0].count, 2);
});
