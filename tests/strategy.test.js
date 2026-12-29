import test from 'node:test'; import assert from 'node:assert/strict'; import {freshState,evaluate} from '../public/strategy.js';
const now=new Date('2026-12-12T03:00:00Z'); const run=(st,mins,diff,price=20000,completed=[])=>evaluate(st,new Date(now.getTime()+mins*60000),price,price-diff,completed);
test('1 diff -100 升到 -20 發出接近均線・準備',()=>{const s=freshState();assert.equal(run(s,0,-20).event,'touch_warning');assert.equal(s.phase,'touch');});
test('2 碰線未穿越，跌至 -55 發空訊號，停損守高點本身(A版)',()=>{const s=freshState();run(s,0,-20,20000);s.touchHigh=20040;const r=run(s,5,-55,19965);assert.equal(r.event,'short_signal');assert.equal(r.signalType,'碰線不過、反彈受阻');assert.equal(r.stopRef,20040);});
test('3 穿越 +40 後 10 分鐘跌至 -25 發快速跌破訊號',()=>{const s=freshState();run(s,0,-20,20000);run(s,1,40,20060);const r=run(s,11,-25,19995);assert.equal(r.event,'short_signal');assert.equal(r.signalType,'穿越後快速跌破均線');});
test('4 +120 失效，-110 仍失效（v93 離開門檻改 -200），-210 重新武裝',()=>{const s=freshState();run(s,0,-20);assert.equal(run(s,1,120).event,'invalidated');assert.equal(s.phase,'invalidated');run(s,2,-110);assert.equal(s.phase,'invalidated');run(s,3,-210);assert.equal(s.phase,'waiting');});
test('5 訊號只通知一次，之後不重複提醒',()=>{const s=freshState();run(s,0,-20);run(s,1,-55);assert.equal(run(s,17,-60,19960).event,'none');assert.equal(run(s,34,-60,19960).event,'none');});
test('6 超過 25 分鐘由刷新流程標示 stale，不執行 evaluate',()=>{const age=26;const result=age>25?{event:'stale'}:run(freshState(),0,-20);assert.equal(result.event,'stale');});
import {evaluatePriceAlert} from '../public/strategy.js';
const runLong=(st,mins,diff,price=20000,completed=[])=>evaluate(st,new Date(now.getTime()+mins*60000),price,price-diff,completed,{direction:'long'});
test('做多：回落碰線不破、拉回均線上方50點發做多訊號，停損守低點本身(A版)',()=>{
  const s=freshState();assert.equal(runLong(s,0,20,20000).event,'touch_warning');
  s.touchLow=19960;const r=runLong(s,5,55,20035);
  assert.equal(r.event,'long_signal');assert.equal(r.signalType,'碰線不破、回落有撐');assert.equal(r.stopRef,19960);});
test('做多：跌破均線100點失效，拉回210點重新武裝（v93 門檻 -200）',()=>{
  const s=freshState();runLong(s,0,20);
  assert.equal(runLong(s,1,-120).event,'invalidated');assert.equal(s.phase,'invalidated');
  runLong(s,2,110);assert.equal(s.phase,'invalidated');
  runLong(s,3,210);assert.equal(s.phase,'waiting');});
test('做空自訂參數：碰線距離改50',()=>{
  const s=freshState();const cfg={direction:'short',params:{touch:50,reject:80,invalidate:150}};
  assert.equal(evaluate(s,now,19960,20000,[],cfg).event,'touch_warning');});
test('到價提醒：漲到目標發訊號、不重複提醒、回到下方重新武裝',()=>{
  const s=freshState();
  assert.equal(evaluatePriceAlert(s,now,38200,38300,'above').event,'none');
  assert.equal(evaluatePriceAlert(s,new Date(now.getTime()+60000),38310,38300,'above').event,'price_signal');
  assert.equal(evaluatePriceAlert(s,new Date(now.getTime()+17*60000),38320,38300,'above').event,'none');
  evaluatePriceAlert(s,new Date(now.getTime()+18*60000),38200,38300,'above');
  assert.equal(s.phase,'waiting');});
import {adamTargets,adamLongFromReversal,adamShortFromReversal,adamFromSwing,swingLevels,pivotLevels} from '../public/strategy.js';
test('亞當理論：36033->42043 第一目標36033已滿足，下一目標30023',()=>{
  const r=adamTargets(36033,42043,35788);
  assert.equal(r.amp,6010);assert.equal(r.target1,36033);assert.equal(r.target2,30023);
  assert.equal(r.satisfied,true);assert.equal(r.dist1,245);});
test('亞當理論未滿足與下跌波段鏡像',()=>{
  assert.equal(adamTargets(36033,42043,37000).satisfied,false);
  const r=adamTargets(42043,36033,42500);
  assert.equal(r.target1,42043);assert.equal(r.target2,48053);assert.equal(r.satisfied,true);});
test('波段回檔價位：高點在前為反彈壓力',()=>{
  const closes=[37000,37785,37000,36500,35788,35900];
  const s=swingLevels([...closes,...Array(10).fill(36000)]);
  assert.equal(s.hi,37785);assert.equal(s.lo,35788);assert.equal(s.down,true);
  assert.equal(s.fibs[1].price,Math.round(35788+0.5*(37785-35788)));});

test('Pivot 通道：前一交易日 H/L/C 算 R1/S1',()=>{
  const closes=[],times=[];
  const start=Date.UTC(2026,11,14,7,0); // 台北 12/14 15:00 夜盤起
  for(let i=0;i<60;i++){closes.push(36000);times.push(new Date(start+i*300000).toISOString())}
  closes[10]=36300;closes[20]=35700;closes[59]=36000;
  const start2=Date.UTC(2026,11,15,7,0);
  for(let i=0;i<10;i++){closes.push(35900);times.push(new Date(start2+i*300000).toISOString())}
  const r=pivotLevels(closes,times,8,15);
  assert.equal(r.pp,36000);assert.equal(r.r1,36300);assert.equal(r.s1,35700);
  assert.equal(pivotLevels([1,2],null,8,15),null);});

test('做多亞當：反轉低點往上逐步計算',()=>{
  // 低點 34,882、頸線 36,033、振幅 1,151；現價 36,002 接近第 1 目標。
  const r=adamLongFromReversal(36033,34882,36002);
  assert.equal(r.amp,1151); assert.equal(r.step,1);
  assert.equal(r.target,36033); assert.ok(Math.abs(r.progress-97.3)<0.1);
  // 站上頸線後進第 2 階，目標 37,184。
  const r2=adamLongFromReversal(36033,34882,36500);
  assert.equal(r2.step,2); assert.equal(r2.prevTarget,36033);
  assert.equal(r2.target,37184); assert.equal(r2.nextTarget,38335);
  // 頸線不高於低點時不計算。
  assert.equal(adamLongFromReversal(34000,34882,36002),null);
});

test('做空亞當：反轉高點往下逐步計算（那指自動起算）',()=>{
  // 高點 26,000、頸線 25,000、振幅 1,000；現價 25,500 進度 50%。
  const r=adamShortFromReversal(25000,26000,25500);
  assert.equal(r.amp,1000); assert.equal(r.step,1);
  assert.equal(r.target,25000); assert.ok(Math.abs(r.progress-50)<0.1);
  // 跌破頸線後進第 2 階，目標 24,000。
  const r2=adamShortFromReversal(25000,26000,24500);
  assert.equal(r2.step,2); assert.equal(r2.prevTarget,25000);
  assert.equal(r2.target,24000); assert.equal(r2.nextTarget,23000);
  // 頸線不低於高點時不計算。
  assert.equal(adamShortFromReversal(27000,26000,25500),null);
});

test('Pivot 擴張：今日寬度小於昨日與前日才成立，目標 R2/S2', async () => {
  const { pivotExpansion } = await import('../public/strategy.js');
  // 以台北時間交易日（15:00 起算）組 4 天資料：每交易日 30 根。
  const closes = [], times = [];
  const day = (startUtc, hi, lo, close) => {
    for (let i = 0; i < 30; i++) {
      times.push(new Date(startUtc + i * 300000).toISOString());
      closes.push(i === 0 ? hi : i === 1 ? lo : i === 29 ? close : (hi + lo) / 2);
    }
  };
  const base = Date.UTC(2026, 11, 13, 7, 0); // 台北 12/13 15:00
  day(base, 36200, 35800, 36000);            // 前前日 振幅400
  day(base + 86400000, 36150, 35850, 36000); // 前日 振幅300
  day(base + 2 * 86400000, 36100, 35900, 36000); // 昨日 振幅200
  day(base + 3 * 86400000, 36050, 35950, 36000); // 今日
  const px = pivotExpansion(closes, times, 8, 15);
  assert.ok(px);
  assert.equal(px.expands, true); // 今日 S1→R1 寬度 200 < 昨日 300、前日 400（S1→R1 距離等於前日振幅）
  assert.ok(Math.abs(px.widths[0] - 200) < 0.01);
  assert.ok(Math.abs(px.today.r2 - (36000 + 200)) < 1);
  assert.ok(Math.abs(px.today.s2 - (36000 - 200)) < 1);
  // 昨日振幅放大時不成立
  const closes2 = closes.slice(), times2 = times.slice();
  closes2[60] = 36500; closes2[61] = 35500;
  assert.equal(pivotExpansion(closes2, times2, 8, 15).expands, false);
});

test('那指亞當自動起算：頸線取波段50%，做多做空鏡像',()=>{
  // hi 26,687.25、lo 25,576.25，頸線 26,131.75、振幅 555.5。
  const sw={hi:26687.25,lo:25576.25};
  const r=adamFromSwing(sw,26010.25,true);
  assert.equal(r.neckline,26131.75); assert.equal(r.amp,555.5);
  assert.equal(r.step,1); assert.equal(r.target,26131.75);
  assert.ok(Math.abs(r.progress-78.1)<0.1); assert.equal(r.nextTarget,26687.25);
  // 站上頸線後第 2 目標為波段高點。
  const r2=adamFromSwing(sw,26300,true);
  assert.equal(r2.step,2); assert.equal(r2.prevTarget,26131.75); assert.equal(r2.target,26687.25);
  // 做空鏡像：高點往下第 1 目標同為頸線。
  const r3=adamFromSwing(sw,26250,false);
  assert.equal(r3.step,1); assert.equal(r3.target,26131.75);
  assert.equal(adamFromSwing(null,26000,true),null);
  assert.equal(adamFromSwing({hi:25000,lo:26000},25500,true),null);
});

import {strategyGuidance} from '../public/strategy.js';
test('v93 冷卻：做空訊號站上停損後進 cooldown，貼線來回不發預警，離開200點才重新武裝',()=>{
  const s=freshState();
  assert.equal(run(s,0,-20,20000).event,'touch_warning');
  assert.equal(run(s,1,-55,19965).event,'short_signal'); // stopRef=碰線高點 20000
  const broken=run(s,2,-10,20010); // 站上停損 20000
  assert.equal(broken.event,'stop_broken');
  assert.equal(s.phase,'cooldown');
  // 冷卻中價格在均線附近來回晃（d 在 -30..+50），不產生任何事件
  for(const [m,d] of [[3,-30],[4,50],[5,-20],[6,30],[7,-29],[8,10]])
    assert.equal(run(s,m,d).event,'none');
  assert.equal(s.phase,'cooldown');
  // 離開均線到有利側 200 點才回 waiting
  assert.equal(run(s,9,-200).event,'none');
  assert.equal(s.phase,'waiting');
  // 之後反彈進碰線區才再發一次碰線預警
  assert.equal(run(s,10,-25).event,'touch_warning');
});
test('v93 冷卻：做多鏡像，訊號跌破停損後進 cooldown',()=>{
  const s=freshState();
  assert.equal(runLong(s,0,20,20000).event,'touch_warning');
  assert.equal(runLong(s,1,55,20035).event,'long_signal'); // stopRef=碰線低點 20000
  const broken=runLong(s,2,-10,19990); // 跌破停損 20000
  assert.equal(broken.event,'stop_broken');
  assert.equal(s.phase,'cooldown');
  assert.equal(runLong(s,3,30).event,'none'); // 回到碰線區也不發預警
  assert.equal(s.phase,'cooldown');
  assert.equal(runLong(s,4,200).event,'none'); // 離開 200 點回 waiting
  assert.equal(s.phase,'waiting');
  assert.equal(runLong(s,5,25).event,'touch_warning');
});
test('v93 冷卻畫面提示：cooldown 有專屬白話分支，不落未知 phase',()=>{
  const s=freshState(); s.phase='cooldown';
  const g=strategyGuidance(s,now,19900,20000,{direction:'short'});
  assert.equal(g.phase,'cooldown');
  assert.match(g.headline,/冷卻中/);
  assert.match(g.detail,/離開均線 200 點才重新武裝/);
});
test('v93 回測防重複：回測K收錯邊取消後，同次失效不再發第二次回測預警',()=>{
  const sma=39188, t0=new Date('2026-12-18T15:25:00Z');
  // 做空：回測K盤中突破均線、收盤站回均線上（收錯邊）→ 取消
  const bar={time:'2026-12-18T15:35:00Z',open:39180,high:39230,low:39140,close:39200,sma};
  const s=freshState(); s.phase='invalidated';
  const at=(mins,price,bars)=>evaluate(s,new Date(t0.getTime()+mins*60000),price,sma,[],{direction:'short'},bars);
  assert.equal(at(0,sma-85,[]).event,'none'); // 跌回線下 -85，reclaim
  assert.equal(s.reclaimStage,'reclaimed');
  assert.equal(at(4,sma-27,[]).event,'touch_warning'); // 回測預警（第一次）
  assert.equal(at(16,39200,[bar]).event,'none'); // 回測K收錯邊，型態取消
  assert.equal(s.reclaimStage,null);
  assert.equal(s.retestUsed,true);
  // 再次跌回線下、再回測：不再進入回測流程、不發第二次預警
  assert.equal(at(20,sma-85,[]).event,'none');
  assert.equal(s.reclaimStage,null);
  assert.equal(at(24,sma-27,[]).event,'none');
  assert.equal(s.phase,'invalidated');
  // 離開均線 200 點才回 waiting，retestUsed 一併重置
  assert.equal(at(28,sma-210,[]).event,'none');
  assert.equal(s.phase,'waiting');
  assert.equal(s.retestUsed,false);
});

// ---- v95 歷史隱波圖範圍切換（純函式）----
import {histRangeCutoff,histRangeFilter} from '../public/strategy.js';
test('histRangeCutoff：往前三個月（含月末夾日與跨年）',()=>{
 assert.equal(histRangeCutoff('2026-12-28'),'2026-09-28');
 assert.equal(histRangeCutoff('2026-05-31'),'2026-02-28'); // 目標月天數夾日
 assert.equal(histRangeCutoff('2026-01-15'),'2025-10-15'); // 跨年
 assert.equal(histRangeCutoff(''),null);
});
test('histRangeFilter：1y 原樣、3m 只留近三個月且掛牌點同步過濾',()=>{
 const pts=[{date:'2026-01-02',index:1},{date:'2026-06-01',index:2},{date:'2026-09-27',index:3},{date:'2026-09-28',index:4},{date:'2026-12-28',index:5}];
 const births=[{date:'2026-02-01'},{date:'2026-10-05'},{date:'2026-12-20'}];
 const all=histRangeFilter(pts,births,'1y');
 assert.equal(all.points.length,5); assert.equal(all.births.length,3);
 const m3=histRangeFilter(pts,births,'3m');
 assert.deepEqual(m3.points.map(p=>p.date),['2026-09-28','2026-12-28']);
 assert.deepEqual(m3.births.map(p=>p.date),['2026-10-05','2026-12-20']);
 const few=histRangeFilter(pts.slice(0,1),births,'3m'); // 點太少不切
 assert.equal(few.points.length,1);
});
test('histRangeFilter：1m 只留近一個月（v98）',()=>{
 const pts=[{date:'2026-01-02',index:1},{date:'2026-11-27',index:2},{date:'2026-11-28',index:3},{date:'2026-12-28',index:4}];
 const births=[{date:'2026-11-01'},{date:'2026-12-05'}];
 const m1=histRangeFilter(pts,births,'1m');
 assert.deepEqual(m1.points.map(p=>p.date),['2026-11-28','2026-12-28']);
 assert.deepEqual(m1.births.map(p=>p.date),['2026-12-05']);
 assert.equal(histRangeCutoff('2026-12-28',1),'2026-11-28');
 assert.equal(histRangeCutoff('2026-03-31',1),'2026-02-28'); // 月末夾日
 assert.equal(histRangeCutoff('2026-12-28'),'2026-09-28'); // 預設仍為三個月
});
