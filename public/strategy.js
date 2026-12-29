// 策略引擎：MA 碰線（做空／做多鏡像）與到價提醒。
// 做空：價格自均線下方反彈碰線，碰線不過或穿越後快速跌回 -> 做空訊號。
// 做多：價格自均線上方回落碰線，碰線不破或跌破後快速拉回 -> 做多訊號。
// 失效後假跌破回測（用戶 2026-12-19 確認加入，源於 2026-12-18 23:40
// 台指型態被原規則漏掉）：失效後拉回均線正確一側 20 點以上、回測到
// 均線 30 點內未明確穿越 20 點、再反彈／跌回 50 點，發訊號，
// 不必等站回 100 點重新武裝；回測明確穿越 20 點則型態取消。做空鏡像。
// 回測完成進場（用戶 2026-12-19 03:28 優化、03:33 確認只用在失效後
// 假跌破／假突破回測）：回測期間一根 5 分 K 盤中曾跌破或等於均線、
// 收盤站回均線之上，視為回測完成，下一根開盤可進場，停損守該根
// 最低價（做空鏡像：曾突破均線、收盤跌回均線下，停損守最高價）。
// 比反彈 50 點更早觸發，50 點規則保留為備援；回測中深跌超過 20 點
// 不再直接取消，等該根收盤判定（收回=完成，收錯邊=取消）。
// 冷卻規則（v93，用戶 2026-12-29 拍板）：訊號被停損結束（stop_broken）
// 後進 cooldown，價格先離開均線到有利側 reset（200 點）之前不重新
// 武裝、不發新的碰線預警，避免貼線來回穿越連環跳通知造成誤判。
// 失效（invalidated）離開門檻同步改為 -reset（原 -resetAbove=100）；
// 失效後回測同一次失效期間只允許一次：回測被取消後 retestUsed=true，
// 不再重入回測流程，留在 invalidated 等 -reset 離開。
// 兩者共用同一套參數，方向只決定正負號與停損參考位置。
export const PARAMS = { touch:30, cross:20, reject:50, back:20, invalidate:100, closeAbove:50, reset:200, resetAbove:100,
  near:80, nearRearm:120, stopNear:30, runaway:150 };
// BTC 百分比參數（v84）：比特幣價位約數萬美元，台指/那指的「點」門檻
// （30/50/100/200）不適用，改以 MA 為基準的百分比等值換算，對照台指
// 約 39,000 點時的比例：碰線 0.08%、訊號 0.13%、失效 0.26%、重置 0.5%；
// 其餘參數照原比例：cross/back（20 點）0.05%、closeAbove＝訊號距離、
// resetAbove＝失效距離、near（80 點）0.21%、nearRearm（120 點）0.31%、
// stopNear＝碰線距離、runaway（150 點）0.4%。
// 以 MA 約 49,000 美元計：碰線 ≈39、訊號 ≈64、失效 ≈127、重置 ≈245 美元。
export function btcStrategyParams(sma){
 const v=Number(sma); if(!Number.isFinite(v)||v<=0) return {...PARAMS};
 const p=pct=>Math.round(v*pct*100)/100;
 return {touch:p(0.0008),cross:p(0.0005),reject:p(0.0013),back:p(0.0005),
  invalidate:p(0.0026),closeAbove:p(0.0013),reset:p(0.005),resetAbove:p(0.0026),
  near:p(0.0021),nearRearm:p(0.0031),stopNear:p(0.0008),runaway:p(0.004)};
}
export const DEFAULT_CONFIG = { type:'sma_touch', direction:'short', enabled:true, target:null, when:'above',
  params:{ touch:30, reject:50, invalidate:100 } };
export function freshState(){return {phase:'waiting',episodeStart:null,touchHigh:null,touchLow:null,maxDiff:null,crossTime:null,signalType:null,signalTime:null,signalPrice:null,stopRef:null,entered:null,nearNotified:false,stopNearWarned:false,stopBrokenWarned:false,runawayWarned:false,lastNotify:null,acked:false,reclaimStage:null,reclaimTime:null,retestBarDone:null,retestUsed:false};}
export function computeSma(closes){
  if(!Array.isArray(closes)||closes.length<267||closes.some(x=>!Number.isFinite(Number(x)))) throw new Error('有效 5 分 K 不足 267 根');
  const sma=closes.slice(-266).reduce((a,b)=>a+b,0)/266; const completedDiffs=[];
  for(let i=closes.length-3;i<closes.length-1;i++){if(i>=265){const s=closes.slice(i-265,i+1).reduce((a,b)=>a+b,0)/266;completedDiffs.push(closes[i]-s);}}
  return {sma,diff:closes[closes.length-1]-sma,completedDiffs};
}
// 最近完成 K 棒（不含最後一根形成中）的高低收與該根 MA，供回測完成判斷。
// highs/lows 缺值（null）時該根不回傳，寧可不判斷也不用收盤價假裝高低點。
export function completedBarsFrom(closes,barTimes,highs,lows){
 if(!Array.isArray(closes)||closes.length<267)return[];
 const out=[];
 for(let i=Math.max(265,closes.length-4);i<closes.length-1;i++){
  const high=Number(highs?.[i]),low=Number(lows?.[i]);
  if(!Number.isFinite(high)||!Number.isFinite(low)||!barTimes?.[i])continue;
  out.push({time:barTimes[i],open:i>0?closes[i-1]:closes[i],high,low,close:closes[i],
   sma:closes.slice(i-265,i+1).reduce((a,b)=>a+b,0)/266});
 }
 return out;
}
function migrate(state){
  // 舊版 phase 名稱（below/above）轉成方向中立的 waiting/invalidated。
  if(state.phase==='below')state.phase='waiting';
  if(state.phase==='above')state.phase='invalidated';
  return state;
}
export function evaluate(state,now,price,sma,completedDiffs,config={},completedBars=null){
 migrate(state);
 const direction=config.direction==='long'?'long':'short';
 const P={...PARAMS,...(config.params||{})};
 const sign=direction==='short'?1:-1;
 const unit=config.unit||'點'; // BTC 傳 '美元'，差距以美元計不用點
 const diff=price-sma, d=sign*diff;
 const completed=(completedDiffs||[]).map(x=>sign*x);
 let event='none',signalType=null,stopRef=null,reason=null,entryRef=null,riskPts=null,barInfo=null;
 // A版停損（用戶 2026-12-19 拍板）：守碰線低點本身（做空守高點本身），
 // 不再加 30 點緩衝；回測顯示緩衝是純成本。與聊天室通知一致。
 const stop=()=>direction==='short'
   ? Math.round(state.touchHigh??price)
   : Math.round(state.touchLow??price);
 if(state.phase==='waiting'){
  if(d>=P.invalidate){state.phase='invalidated';state.reclaimStage=null;state.reclaimTime=null;event='invalidated';
    reason=direction==='short'?`價格直接站上均線${Math.round(P.invalidate)}${unit}以上`:`價格直接跌破均線${Math.round(P.invalidate)}${unit}以上`;}
  else if(d>=-P.touch){Object.assign(state,{phase:'touch',episodeStart:now.toISOString(),
    touchHigh:price,touchLow:price,maxDiff:d,crossTime:d>P.cross?now.toISOString():null,
    signalType:null,signalTime:null,signalPrice:null,stopRef:null,entered:null,
    stopNearWarned:false,stopBrokenWarned:false,runawayWarned:false,acked:false});event='touch_warning';}
 }else if(state.phase==='touch'){
  state.touchHigh=Math.max(state.touchHigh??price,price);
  state.touchLow=Math.min(state.touchLow??price,price);
  state.maxDiff=Math.max(state.maxDiff??d,d);
  if(d>P.cross&&!state.crossTime)state.crossTime=now.toISOString();
  const twoCloses=completed.length>=2&&completed.slice(-2).every(x=>x>P.closeAbove);
  if(d>=P.invalidate||twoCloses){state.phase='invalidated';state.reclaimStage=null;state.reclaimTime=null;event='invalidated';
    reason=d>=P.invalidate
      ?(direction==='short'?`價格站上均線${Math.round(P.invalidate)}${unit}以上`:`價格跌破均線${Math.round(P.invalidate)}${unit}以上`)
      :(direction==='short'?`5分K連續2根收盤站上均線${Math.round(P.closeAbove)}${unit}以上`:`5分K連續2根收盤跌破均線${Math.round(P.closeAbove)}${unit}以上`);}
  else if(state.crossTime){const mins=(now-new Date(state.crossTime))/60000;
    if(d<=-P.back&&mins<=15){event='signal';signalType=direction==='short'?'穿越後快速跌破均線':'跌破後快速拉回均線';}
    else if(d<=-P.reject){event='signal';signalType=direction==='short'?`穿越後跌回均線下方${Math.round(P.reject)}${unit}`:`跌破後拉回均線上方${Math.round(P.reject)}${unit}`;}}
  else if(d<=-P.reject){event='signal';signalType=direction==='short'?'碰線不過、反彈受阻':'碰線不破、回落有撐';}
  if(event==='signal'){stopRef=stop();Object.assign(state,{phase:'signal',signalType,signalTime:now.toISOString(),
    signalPrice:price,stopRef,entered:null,stopNearWarned:false,stopBrokenWarned:false,runawayWarned:false,
    lastNotify:now.toISOString(),acked:false});
    event=direction==='short'?'short_signal':'long_signal';}
 }else if(state.phase==='signal'){
  // 訊號後只在狀態真的改變時各提醒一次：接近停損、跌破／站上停損、
  // 或價格已跑太遠（未進場就不要追）。不做每 15 分鐘重複提醒。
  const stopPrice=Number.isFinite(state.stopRef)?state.stopRef:stop();
  stopRef=stopPrice;
  const stopDistance=direction==='long'?price-stopPrice:stopPrice-price;
  if(stopDistance<=0&&!state.stopBrokenWarned){
    state.stopBrokenWarned=true;state.stopNearWarned=true;event='stop_broken';state.phase='cooldown';
    signalType=direction==='long'?'跌破參考停損':'站上參考停損';
    reason=state.entered===true?'已進場部位到達停損參考，請自行確認是否出場':'訊號已失效，不要再追進場';
  }else if(stopDistance>0&&stopDistance<=P.stopNear&&!state.stopNearWarned){
    state.stopNearWarned=true;event='stop_near';
    signalType='接近參考停損';
    reason=`距離參考停損只剩 ${Math.round(stopDistance)} ${unit}`;
  }else if(state.entered!==true&&d<=-P.runaway&&!state.runawayWarned){
    state.runawayWarned=true;event='signal_runaway';
    signalType='訊號已跑遠';
    reason='價格已離均線太遠，未進場不要追';
  }
  if(event==='none'&&state.entered!==true&&d<=-P.reset)Object.assign(state,freshState());
 }else if(state.phase==='cooldown'){
  // 冷卻中不產生任何事件；價格離開均線到有利側 reset 才回 waiting 重新武裝。
  if(d<=-P.reset)Object.assign(state,freshState());
 }else if(state.phase==='invalidated'){
  if(d<=-P.reset)Object.assign(state,freshState());
  else if(!state.reclaimStage){
   if(d<=-P.back&&!state.retestUsed){state.reclaimStage='reclaimed';state.reclaimTime=now.toISOString();}
  }else{
   // 回測完成判斷：一根完成 K 盤中碰到／穿越均線、收盤回到正確一側。
   const bar=completedBars?.length?completedBars[completedBars.length-1]:null;
   if(bar&&bar.time!==state.retestBarDone){
    const barEnd=new Date(bar.time).getTime()+300000;
    const reclaimMs=state.reclaimTime?new Date(state.reclaimTime).getTime():0;
    if(barEnd>reclaimMs&&now.getTime()-barEnd<=10*60000){
     state.retestBarDone=bar.time;
     const touched=direction==='long'?bar.low<=bar.sma:bar.high>=bar.sma;
     const closedOk=direction==='long'?bar.close>bar.sma:bar.close<bar.sma;
     const extreme=direction==='long'?bar.low:bar.high;
     if(touched&&closedOk){
      signalType=direction==='short'?'假突破回測完成做空':'假跌破回測完成做多';
      stopRef=Math.round(extreme);entryRef=Math.round(price);
      riskPts=Math.round(Math.abs(price-extreme));barInfo=bar;
      reason=direction==='short'
       ?'回測K棒盤中曾突破均線、收盤跌回均線下，回測完成，下一根開盤可進場，停損守該根最高價'
       :'回測K棒盤中曾跌破均線、收盤站回均線上，回測完成，下一根開盤可進場，停損守該根最低價';
      Object.assign(state,{phase:'signal',signalType,signalTime:now.toISOString(),
       signalPrice:price,stopRef,entered:null,stopNearWarned:false,stopBrokenWarned:false,
       runawayWarned:false,lastNotify:now.toISOString(),acked:false,reclaimStage:null,reclaimTime:null});
      event=direction==='short'?'short_signal':'long_signal';
     }else if(touched&&!closedOk&&(state.reclaimStage==='retest'||state.reclaimStage==='retest_deep')){
      // 回測被取消：同一次失效期間不再重入回測流程（v93 防重複）。
      Object.assign(state,{reclaimStage:null,reclaimTime:null,touchHigh:null,touchLow:null,retestUsed:true});
     }
    }
   }
   if(event==='none'&&state.reclaimStage==='reclaimed'){
    if(d>P.cross){state.reclaimStage=null;state.reclaimTime=null;}
    else if(d>=-P.touch){Object.assign(state,{reclaimStage:'retest',touchHigh:price,touchLow:price});
     event='touch_warning';
     reason=direction==='short'?`失效後拉回、回測均線中（假突破回測），回測K收盤跌回均線下（回測完成）或跌回${Math.round(P.reject)}${unit}才算訊號`
       :`失效後拉回、回測均線中（假跌破回測），回測K收盤站回均線上（回測完成）或反彈${Math.round(P.reject)}${unit}才算訊號`;}
   }else if(event==='none'&&(state.reclaimStage==='retest'||state.reclaimStage==='retest_deep')){
    state.touchHigh=Math.max(state.touchHigh??price,price);
    state.touchLow=Math.min(state.touchLow??price,price);
    if(d>P.cross){
     if(completedBars?.length)state.reclaimStage='retest_deep';
     else Object.assign(state,{reclaimStage:null,reclaimTime:null,touchHigh:null,touchLow:null,retestUsed:true});
    }
    else if(d<=-P.reject){signalType=direction==='short'?'假突破回測做空':'假跌破回測做多';
     stopRef=stop();Object.assign(state,{phase:'signal',signalType,signalTime:now.toISOString(),
      signalPrice:price,stopRef,entered:null,stopNearWarned:false,stopBrokenWarned:false,
      runawayWarned:false,lastNotify:now.toISOString(),acked:false,reclaimStage:null,reclaimTime:null});
     event=direction==='short'?'short_signal':'long_signal';}
   }
  }
 }
 return {event,signalType,stopRef,reason,direction,entryRef,riskPts,bar:barInfo};
}
// 聰明版畫面提示：一次講清目前階段、下一個訊號價、失效價與停損距離。
// 純函式，前端與測試共用；不改變策略狀態。
export function strategyGuidance(state,now,price,sma,config={}){
 const direction=config.direction==='long'?'long':'short';
 const P={...PARAMS,...(config.params||{})};
 const sign=direction==='short'?1:-1;
 const unit=config.unit||'點';
 const phase=state?.phase==='below'?'waiting':state?.phase==='above'?'invalidated':(state?.phase||'waiting');
 const at=off=>Math.round(sma+sign*off);
 const dist=target=>Math.round(Math.abs(target-price));
 if(phase==='waiting'){
  const touch=at(-P.touch);
  return {phase,headline:'等待價格接近 MA',
   detail:`接近均線・準備 ${touch.toLocaleString('en-US')}（距離 ${dist(touch)} ${unit}）`,
   signalTarget:touch,invalidateTarget:at(P.invalidate),stopRef:null};
 }
 if(phase==='touch'){
  const crossed=state.crossTime&&(now-new Date(state.crossTime))/60000<=15;
  const signalTarget=at(crossed?-P.back:-P.reject),invalidateTarget=at(P.invalidate);
  const extreme=direction==='long'?state.touchLow:state.touchHigh;
  const stopRef=Number.isFinite(extreme)?Math.round(extreme):null; // A版守低點/高點本身
  const remain=state.crossTime?Math.max(0,Math.ceil(15-(now-new Date(state.crossTime))/60000)):null;
  return {phase,headline:crossed?(direction==='long'?'假跌破觀察中':'假突破觀察中'):'碰線中，雙邊一起看',
   detail:`訊號價 ${signalTarget.toLocaleString('en-US')}（距離 ${dist(signalTarget)} ${unit}）｜失效價 ${invalidateTarget.toLocaleString('en-US')}（距離 ${dist(invalidateTarget)} ${unit}）`
     +(remain!=null&&crossed?`｜假突破剩約 ${remain} 分鐘`:'')
     +(stopRef!=null?`｜預估停損 ${stopRef.toLocaleString('en-US')}`:''),
   signalTarget,invalidateTarget,stopRef,crossMinutesLeft:remain};
 }
 if(phase==='signal'){
  const stopRef=Number.isFinite(state.stopRef)?state.stopRef:null;
  const stopDistance=stopRef==null?null:Math.round(direction==='long'?price-stopRef:stopRef-price);
  const entered=state.entered===true?'已進場追蹤中':state.entered===false?'未進場，等下一次機會':'訊號出現，請確認有沒有進場';
  return {phase,headline:entered,
   detail:(state.signalPrice!=null?`訊號價 ${Number(state.signalPrice).toLocaleString('en-US')}｜`:'')
     +(stopRef!=null?`參考停損 ${stopRef.toLocaleString('en-US')}（距離 ${stopDistance} ${unit}）`:'參考停損 —')
     +(state.entered!==true&&sign*(price-sma)<=-P.runaway?'｜已跑遠，不要追':''),
   signalTarget:null,invalidateTarget:null,stopRef,stopDistance};
 }
 const rearm=at(-P.reset);
 if(phase==='cooldown'){
  return {phase,headline:'上一輪已結束，冷卻中',
   detail:`等價格離開均線 ${Math.round(P.reset)} ${unit}才重新武裝｜重新武裝價 ${rearm.toLocaleString('en-US')}（距離 ${dist(rearm)} ${unit}）`,
   signalTarget:null,invalidateTarget:null,stopRef:null};
 }
 if(state?.reclaimStage==='retest'||state?.reclaimStage==='retest_deep'){
  const signalTarget=at(-P.reject),cancelTarget=at(P.cross);
  const extreme=direction==='long'?state.touchLow:state.touchHigh;
  const stopRef=Number.isFinite(extreme)?Math.round(direction==='long'?extreme:extreme):null;
  return {phase,headline:direction==='long'?'失效後假跌破回測中，先準備':'失效後假突破回測中，先準備',
   detail:(direction==='long'
     ?'回測K收盤站回均線上=回測完成（下一根開盤進場，停損守該根最低價）'
     :'回測K收盤跌回均線下=回測完成（下一根開盤進場，停損守該根最高價）')
     +`｜備援訊號價 ${signalTarget.toLocaleString('en-US')}（距離 ${dist(signalTarget)} ${unit}）`
     +(stopRef!=null?`｜回測極值 ${stopRef.toLocaleString('en-US')}`:''),
   signalTarget,invalidateTarget:cancelTarget,stopRef};
 }
 if(state?.reclaimStage==='reclaimed'){
  const retest=at(-P.touch);
  return {phase,headline:direction==='long'?'失效後已拉回均線上，等回測':'失效後已跌回均線下，等回測',
   detail:`回測預警價 ${retest.toLocaleString('en-US')}（距離 ${dist(retest)} ${unit}）｜重新武裝價 ${rearm.toLocaleString('en-US')}（距離 ${dist(rearm)} ${unit}）`,
   signalTarget:retest,invalidateTarget:null,stopRef:null};
 }
 return {phase,headline:'這次已失效，等待重新武裝',
  detail:`重新武裝價 ${rearm.toLocaleString('en-US')}（距離 ${dist(rearm)} ${unit}）`
    +(direction==='long'?'｜或拉回線上+20後回測K收盤站回均線上發回測完成訊號'
      :'｜或跌回線下-20後回測K收盤跌回均線下發回測完成訊號'),
  signalTarget:null,invalidateTarget:null,stopRef:null};
}
// 到價提醒：價格到達目標價（漲到／跌到）只通知一次，不重複提醒，
// 價格回到目標另一側後重新武裝。
export function evaluatePriceAlert(state,now,price,target,when='above'){
 migrate(state);
 let event='none',signalType=null,reason=null;
 const hit=Number.isFinite(target)&&(when==='below'?price<=target:price>=target);
 if(state.phase!=='signal'){
  if(hit){Object.assign(state,{phase:'signal',signalType:when==='below'?'跌到目標價':'漲到目標價',
    signalTime:now.toISOString(),lastNotify:now.toISOString(),acked:false});
    event='price_signal';signalType=state.signalType;}
 }else if(!hit){Object.assign(state,freshState());}
 return {event,signalType,stopRef:null,reason};
}
// 亞當理論對稱目標：波段 A->B，振幅 amp=|B-A|。
// 上漲波段後的第一下跌目標 = B-amp（=A），滿足後下一目標 = A-amp。
// 下跌波段鏡像：第一上漲目標 = B+amp（=A），下一目標 = A+amp。
export function adamTargets(a,b,price){
  const amp=Math.abs(b-a); if(!amp||!Number.isFinite(price))return null;
  const up=b>a, dir=up?-1:1;
  const target1=b+dir*amp, target2=a+dir*amp;
  const satisfied=up?price<=target1:price>=target1;
  const progress=Math.max(0,Math.min(100,(up?(target1-price):(price-target1))/amp*100));
  return {amp,target1,target2,satisfied,progress,
    dist1:Math.abs(price-target1),dist2:Math.abs(price-target2),up};
}
// 做多亞當（反轉往上、逐步計算）：價格跌到反轉低點 low 後反彈，
// 以低點到頸線 neckline（原支撐／亞當第一目標）的距離為一階振幅 amp，
// 目標逐步往上：low+amp（=頸線）、low+2amp、low+3amp……
// 回傳目前所在階梯：prevTarget 已滿足的上一階、target 下一目標、
// progress 本階進度%。例：low=34,882、neckline=36,033、amp=1,151，
// 現價 36,002 時第 1 目標 36,033 進度 97.3%；站上後下一目標 37,184。
export function adamLongFromReversal(neckline, low, price){
  const amp=neckline-low;
  if(!Number.isFinite(amp)||amp<=0||!Number.isFinite(price))return null;
  const step=Math.max(1,Math.floor((price-low)/amp)+1);
  const prevTarget=low+(step-1)*amp, target=low+step*amp;
  const progress=Math.max(0,Math.min(100,(price-prevTarget)/amp*100));
  return {amp,low,neckline,step,prevTarget,target,nextTarget:target+amp,progress};
}
// 做空亞當（反轉往下、逐步計算）：價格漲到反轉高點 high 後回落，
// 以高點到頸線 neckline（原支撐）的距離為一階振幅 amp，
// 目標逐步往下：high-amp（=頸線）、high-2amp、high-3amp……
export function adamShortFromReversal(neckline, high, price){
  const amp=high-neckline;
  if(!Number.isFinite(amp)||amp<=0||!Number.isFinite(price))return null;
  const step=Math.max(1,Math.floor((high-price)/amp)+1);
  const prevTarget=high-(step-1)*amp, target=high-step*amp;
  const progress=Math.max(0,Math.min(100,(prevTarget-price)/amp*100));
  return {amp,high,neckline,step,prevTarget,target,nextTarget:target-amp,progress};
}
// 由收盤序列自動判斷波段與回檔／反彈關鍵價位（費波納契 38.2/50/61.8%）。
export function swingLevels(closes){
  const vals=closes.map(Number).filter(Number.isFinite);
  if(vals.length<10)return null;
  let hi=-Infinity,lo=Infinity,hiIdx=0,loIdx=0;
  vals.forEach((v,i)=>{if(v>hi){hi=v;hiIdx=i}if(v<lo){lo=v;loIdx=i}});
  const range=hi-lo, down=hiIdx<loIdx; // 高點在前 = 下跌波段，反彈壓力在上方
  const fibs=[0.382,0.5,0.618].map(f=>({
    ratio:f, price:Math.round(down?lo+f*range:hi-f*range)}));
  return {hi,lo,range,down,fibs};
}
// 無手動亞當錨點（那指）自動起算：頸線取近 532 根波段 50%（高低點中點），
// 做多由低點往上、做空由高點往下逐步計算（用戶 2026-12-16 選定）。
// 例：hi=26,687.25、lo=25,576.25，頸線 26,131.75、振幅 555.5；
// 現價 26,010.25 做多第 1 目標 26,131.75、進度約 78.1%，第 2 目標 26,687.25。
// 不可拿波段高點當頸線：振幅會變整段波 1,111 點，第 1 目標只是舊高點。
export function adamFromSwing(sw, price, long){
  if(!sw||!Number.isFinite(sw.hi)||!Number.isFinite(sw.lo)||sw.hi<=sw.lo)return null;
  const neckline=(sw.hi+sw.lo)/2;
  return long?adamLongFromReversal(neckline,sw.lo,price)
             :adamShortFromReversal(neckline,sw.hi,price);
}

// 翻亞當把 5 分 K 聚合成 15 分／60 分 K（2026-12-20 用戶要求貼近手算）：
// 開盤優先用 5 分 K 真開盤（台指官方逐筆檔第一筆 tick／取樣第一筆價、
// 那指 Yahoo OHLC 的 open，經 barOpens 傳入）；無真開盤的歷史舊 K 退而
// 取該根第一筆收盤（第一筆取樣價），不再用前一根收盤——實測台指翻點
// 12/19 00:00 真開 39,388、前收近似 39,370、第一筆取樣 39,385，
// 第一筆明顯較貼近。收盤＝最後一根 5 分 K 收盤（官方檔公布後為真收盤）。
// 邊界/評分高低維持收盤極值；thi/tlo 為真高低供前波峰值取真低/真高。
//
// 60分時段對齊切分（v66，2026-12-20 用戶拍板）：台指日盤 08:45 開盤，
// 整點桶會把開盤切成 08:00 殘根、翻點K拆成兩根（12/11 08:45 用戶
// 看盤60分K開37,589收36,987實體85%，整點切法只剩殘根實體23%）。
// 台指（offsetHours=8、dayStartHour=15）60分日盤桶改以 08:45 起算
// （08:45/09:45/10:45/11:45/12:45），夜盤 15:00 開盤維持整點；
// 那指 CME 17:00 芝加哥開盤整點桶本來就對齊，不變。15分本來就
// 對齊（08:45 是15分整數倍），不變。app 與推播共用此函式，一處改
// 兩邊同步；邊界壓力支撐的60分聚合同步變準。
export function aggregateBars(closes, barTimes, tfMinutes, offsetHours, dayStartHour, highs = null, lows = null, opens = null) {
  if (!Array.isArray(closes) || !Array.isArray(barTimes) || closes.length !== barTimes.length) return [];
  const bars = new Map();
  let prevT = null, prevV = null;
  for (let i = 0; i < closes.length; i++) {
    const t = new Date(barTimes[i]).getTime(), v = Number(closes[i]);
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    let key;
    if (tfMinutes === 'day') {
      const shift = (offsetHours - dayStartHour) * 3600000;
      key = new Date(t + shift).toISOString().slice(0, 10);
    } else if (tfMinutes === 60 && offsetHours === 8 && dayStartHour === 15) {
      // 台指60分：日盤 08:45–13:45 以 08:45 為桶起點，其餘（夜盤）整點
      const local = t + offsetHours * 3600000;
      const mins = Math.floor(local / 60000) % 1440;
      key = mins >= 525 && mins < 825
        ? 'txf60-' + (Math.floor(local / 86400000) * 86400000 + (525 + Math.floor((mins - 525) / 60) * 60) * 60000)
        : Math.floor(local / 3600000);
    } else {
      const local = t + offsetHours * 3600000;
      key = Math.floor(local / (tfMinutes * 60000));
    }
    // hi/lo 為收盤極值聚合（實體/一般用途）；thi/tlo 為 5 分 K 真實高低
    // （barHighs/barLows）聚合。v60 起翻亞當盤整邊界/觸碰/尖刺改用 thi/tlo
    // 真影線判定（眼睛畫的兩條線本來就看影線；12/17 22:30 案例收盤觸碰
    // 差 1 點被淘汰、真低其實已碰邊界），缺值退回收盤。
    const hv = Number(highs?.[i]), lv = Number(lows?.[i]), ov = Number(opens?.[i]);
    const hiV = Number.isFinite(hv) ? Math.max(hv, v) : v;
    const loV = Number.isFinite(lv) ? Math.min(lv, v) : v;
    let b = bars.get(key);
    if (!b) {
      b = { key, start: t, open: Number.isFinite(ov) && ov > 0 ? ov : v, hi: v, lo: v, thi: hiV, tlo: loV, close: v, count: 0 };
      bars.set(key, b);
    }
    b.hi = Math.max(b.hi, v); b.lo = Math.min(b.lo, v);
    b.thi = Math.max(b.thi, hiV); b.tlo = Math.min(b.tlo, loV);
    b.close = v; b.count++; b.end = t;
    prevT = t; prevV = v;
  }
  return [...bars.values()];
}
// 翻亞當（裸K手法程式近似，2026-12-19 用戶要求學習後加入）：
// 盤整段被第一根明確突破K收盤站上邊界（做空跌破）即為翻點，
// 只判方向與距離、做出場規劃，不拿來進場；到滿足八九成考慮出一留一。
// 滿足目標用用戶公式（2026-12-20 親授並拍板，取代原邊界±盤整高度）：
//   做多 target = 翻點K收盤 − 前波低點 + 翻點K開盤
//   做空 target = 翻點K收盤 − 前波高點 + 翻點K開盤（鏡像）
// 前波低/高點＝盤整段內翻點前最近的局部峰值（低點不高於左右鄰根、
// 且低於翻點開盤；做空鏡像），與原大根K亞當找回測峰值同一定義；
// 段內找不到局部峰值時取段內極值根。例：台指15分翻 12/19 00:00 那根，
// 前波低點為 23:00 那根。2026-12-20 用戶指示刪除 15/60分/日線大根K
// 亞當列，只保留翻亞當一套，避免重複。
// 進度% = (現價−邊界)/(目標−邊界)（做空鏡像），八成警覺沿用。
// 突破後收盤又回到盤整內＝該翻不翻，失效不顯示。
//
// 近/遠兩階滿足（2026-12-20 用戶追加「翻更遠的亞當」，小/大亞當概念）：
// 同一翻點K找兩個前波峰值各算一階目標。近峰值＝上述最近局部峰值；
// 遠峰值＝再往前更明顯的波段峰值，客觀門檻（做多，做空鏡像）：
//  - 回望範圍（v60 放寬）：翻點前 max(盤整段長×4, 64) 根內（上限 192 根），
//    要能抓到前一波的波段低點（如 12/17 22:30 翻點的遠區低是當天
//    10:30 的 38,053，距翻點 48 根 15分K、比近低再低約 713 點，
//    舊回望/差距上限都抓不到）；仍設上限不抓太古早的趨勢起點；
//  - 遠低點須是局部低點（不高於左右鄰根），且比近低點再低至少
//    0.25×盤整高度、至多現價 2%（太近是同一波重複；上限改用價格
//    比例而非盤整高度倍數，小盤整的前一波低點常遠超過 1.5×高度）；
//  - 與近低點至少相隔 4 根，且兩低點之間有反彈高點分隔波段結構
//    （反彈高點 ≥ 近低點 + 0.25×兩低點差距）；
//  - 合格者取最低者（最明顯的大波低點）。例：台指15分翻 12/19 00:00，
//    近低 12/18 23:00、遠低 12/18 12:00 的 38,400，用戶手算遠滿足
//    39,490−38,400+39,388=40,478（程式開收聚合近似，數字差幾十點）。
// 找不到合格遠峰值就只顯示近階，不硬湊。近階八成提醒出一留一，
// 遠階八成再提醒一次（各只一次）。
//
// 第三階「大波滿足」（2026-12-20 用戶拍板加，近/遠不動）：再往前一波
// （前前波）峰值各算一階，只顯示、不推播、不進聰明提示/重疊判定/
// 壓力支撐候選，當大方向天花板參考。歷史測試（90翻點）這一階到滿足
// 只有約7%，不適合當出場依據。定義（做多，做空鏡像）：同回望範圍內
// 局部低點、與近低差距 0.25×盤整高度～現價7%（遠階上限2%放寬到7%）、
// 反彈分隔改看「兩低之間反彈高點高出大波低多少」須 ≥0.5×差距（差距
// 很大時舊算法要求反彈高出近低0.25×差距幾乎不可能成立）；合格者取
// 最低者，且須比遠低再低（無遠階時比近低低即可），否則不顯示不硬湊。
// 例：12/17 02:45 翻點大波低 12/16 09:45 的 34,815（用戶手算大波
// 滿足40,002），近/遠仍為原兩階。
//
// 盤整偵測（2026-12-20 用戶指出固定32根不夠客觀，改多視窗掃描）：
// 掃 12/16/20/24/32/40/48/64 根聚合K 視窗，依「兩條線」定義
// 評分選最乾淨者，不合格就不顯示（不硬湊）。合格門檻：
//  - 高度在現價 0.15%–2.5%（太窄沒空間、太寬不是盤整）；
//  - 上/下邊界各至少 2 次分開的觸碰（兩點一線；v60 起觸碰與邊界改用
//    真高低 thi/tlo 影線判定，觸碰＝真高/真低落在邊界內側 12% 高度
//    容忍帶，相鄰根算同一次），且觸碰時間跨度各至少佔段長 15%
//    （擠在段尾的只是趨勢尾巴，不算邊界）；
//  - 邊緣尖刺（真高最高與次高、真低最低與次低的落差和）<=50% 高度
//    （v60 放寬：影線本來就比收盤極值尖，舊 35% 會淘汰眼睛成立的邊界；
//    評分尖刺懲罰同步減半重新平衡，避免那指乾淨橫盤被淘汰）；
//  - 段內趨勢漂移（收盤迴歸斜率×段長）<=90% 高度，趨勢段淘汰。
// 乾淨度評分（越高越乾淨，選最高分候選）：
//  score = 4×(min(上觸碰,4)+min(下觸碰,4))        // 邊界被驗證次數
//        + 1.5×min(中軸穿越次數,8)                  // 震盪品質
//        + 2×log2(段長)                              // 長盤整較可信
//        + 6×(min(上觸碰跨度,0.8)+min(下觸碰跨度,0.8))
//        - 15×尖刺比 - 12×漂移比                    // 邊緣髒/有趨勢扣分
//        - 0.1×突破後經過根數                        // 太舊的投影降權
// 進度已超過 150% 的舊投影直接淘汰。老師靠眼睛畫邊界（邊緣乾淨、
// 刻度選擇），程式評分仍是近似，數字當警覺參考。
const FLIP_WINDOWS = [12, 16, 20, 24, 32, 40, 48, 64];
function flipSegment(seg, cur) {
  const W = seg.length;
  // v60：邊界/高度/觸碰用真高低影線（thi/tlo），缺真高低時 thi/tlo 已退回收盤。
  // 邊界取次高/次低真極值（兩點一線：邊界要被至少兩根驗證，單根尖刺
  // 影線不設定邊界；突破判定收盤站上這條線即可，不必站上最高影線）。
  const his0 = seg.map(x => x.thi).sort((a, b) => b - a);
  const los0 = seg.map(x => x.tlo).sort((a, b) => a - b);
  const hi = his0[1], lo = los0[1];
  const height = hi - lo;
  if (!(height > 0) || height < cur * 0.0015 || height > cur * 0.025) return null;
  const tol = height * 0.12;
  const idxHi = seg.map((x, i) => x.thi >= hi - tol ? i : -1).filter(i => i >= 0);
  const idxLo = seg.map((x, i) => x.tlo <= lo + tol ? i : -1).filter(i => i >= 0);
  const episodes = idx => idx.filter((v, k) => k === 0 || v - idx[k - 1] >= 2).length;
  const touchesHi = episodes(idxHi), touchesLo = episodes(idxLo);
  if (touchesHi < 2 || touchesLo < 2) return null; // 兩點一線，邊界要被驗證
  const spreadHi = (idxHi.at(-1) - idxHi[0]) / W, spreadLo = (idxLo.at(-1) - idxLo[0]) / W;
  if (spreadHi < 0.15 || spreadLo < 0.15) return null; // 觸碰擠在段尾不算邊界
  const his = seg.map(x => x.thi).sort((a, b) => b - a);
  const los = seg.map(x => x.tlo).sort((a, b) => a - b);
  const spike = ((his[0] - his[1]) + (los[1] - los[0])) / height;
  if (spike > 0.5) return null; // 單根尖刺撐起的邊界不乾淨（影線門檻 v60 放寬）
  const mid = (hi + lo) / 2;
  let crosses = 0;
  for (let i = 1; i < W; i++) if ((seg[i - 1].close - mid) * (seg[i].close - mid) < 0) crosses++;
  const mx = (W - 1) / 2, my = seg.reduce((s, x) => s + x.close, 0) / W;
  let num = 0, den = 0;
  seg.forEach((x, i) => { num += (i - mx) * (x.close - my); den += (i - mx) ** 2; });
  const drift = Math.abs(num / den * W) / height;
  if (drift > 0.9) return null; // 段內有明顯趨勢，不是盤整
  const score = 4 * (Math.min(touchesHi, 4) + Math.min(touchesLo, 4))
    + 1.5 * Math.min(crosses, 8) + 2 * Math.log2(W)
    + 6 * (Math.min(spreadHi, 0.8) + Math.min(spreadLo, 0.8))
    - 15 * spike - 12 * drift; // v60 尖刺懲罰減半（影線尖刺比天然較大）
  return { hi, lo, thi: his0[0], tlo: los0[0], height, window: W, touchesHi, touchesLo, crosses, spike, drift, score };
}
export function flipAdam(closes, barTimes, { tfMinutes = 15, long = true, offsetHours = 8, dayStartHour = 15, price = null, highs = null, lows = null, opens = null } = {}) {
  const bars = aggregateBars(closes, barTimes, tfMinutes, offsetHours, dayStartHour, highs, lows, opens);
  const expected = tfMinutes / 5;
  const done = bars.filter((b, i) => i < bars.length - 1 || b.count >= expected);
  if (done.length < 14) return null;
  const cur = Number.isFinite(price) ? price : done.at(-1).close;
  let best = null;
  for (let i = Math.max(12, done.length - 96); i < done.length; i++) { // 只翻第一根突破K
    const b = done[i], prev = done[i - 1];
    const body = Math.abs(b.close - b.open), rng = b.thi - b.tlo; // 實體佔真實全幅
    const solid = (long ? b.close > b.open : b.close < b.open)
      && (rng === 0 || body >= 0.55 * rng); // 實心突破，長影線尖尖不算
    if (!solid) continue;
    for (const win of FLIP_WINDOWS) {
      if (i - win < 0) continue;
      const s = flipSegment(done.slice(i - win, i), cur);
      if (!s) continue;
      const { hi, lo, height } = s;
      const boundary = long ? hi : lo;
      // 突破：收盤站上邊界線，且前一根收盤還在段內真極值之內（前根影線
      // 尖到邊界上方不算已突破，第一根實心收上邊界的才是翻點）。
      const broke = long ? (b.close > hi && prev.close <= s.thi) : (b.close < lo && prev.close >= s.tlo);
      if (!broke) continue;
      // 突破後收盤回到盤整內＝該翻不翻，型態失效，不顯示此投影。
      if (done.slice(i + 1).some(x => long ? x.close <= hi : x.close >= lo)) continue;
      // 前波低/高點：盤整段內翻點前最近的局部峰值（用戶公式的距離起點），
      // 找不到就取段內極值根。
      let prior = null;
      for (let j = i - 1; j >= i - win; j--) {
        const x = done[j], before = done[j - 1], after = done[j + 1];
        if (!before || !after) continue;
        const isPeak = long
          ? x.tlo <= before.tlo && x.tlo <= after.tlo && x.tlo < b.open
          : x.thi >= before.thi && x.thi >= after.thi && x.thi > b.open;
        if (isPeak) { prior = { price: long ? x.tlo : x.thi, start: x.start, idx: j }; break; }
      }
      if (!prior) {
        const segBars = done.slice(i - win, i);
        let exIdx = i - win;
        segBars.forEach((x, k) => {
          if (long ? x.tlo < done[exIdx].tlo : x.thi > done[exIdx].thi) exIdx = i - win + k;
        });
        const ex = done[exIdx];
        prior = { price: long ? ex.tlo : ex.thi, start: ex.start, idx: exIdx };
      }
      // 用戶公式：收盤 − 前波峰值 + 開盤（做空同式，峰值為前波高點）。
      const target = b.close - prior.price + b.open;
      if (long ? target <= boundary : target >= boundary) continue;
      const rawProgress = (long ? (cur - boundary) / (target - boundary)
        : (boundary - cur) / (boundary - target)) * 100;
      if (rawProgress > 150) continue; // 早已走完的舊投影不顯示
      const age = done.length - 1 - i;
      const adjScore = s.score - 0.1 * age;
      if (best && adjScore <= best.adjScore) continue;
      // 遠階峰值：同一翻點K再往前找更明顯的波段峰值（門檻見上方註解），
      // 合格者取最極端者；找不到就只有近階。
      let far = null;
      const lookback = Math.min(192, Math.max(win * 4, 64)); // v60 拉長抓前一波峰值
      for (let j = prior.idx - 4; j >= Math.max(1, i - lookback); j--) {
        const x = done[j], before = done[j - 1], after = done[j + 1];
        if (!before || !after) continue;
        const isPeak = long
          ? x.tlo <= before.tlo && x.tlo <= after.tlo
          : x.thi >= before.thi && x.thi >= after.thi;
        if (!isPeak) continue;
        const p = long ? x.tlo : x.thi;
        const gap = long ? prior.price - p : p - prior.price;
        if (gap < height * 0.25 || gap > cur * 0.02) continue; // 同一波重複不要；上限現價2%（v60，避免抓到更古早波段）
        // 兩峰值之間要有反彈（做空回落）分隔，確認是兩個波段不是同一段滑坡。
        const between = done.slice(j + 1, prior.idx);
        if (!between.length) continue;
        const rebound = long
          ? Math.max(...between.map(y => y.thi)) - prior.price
          : prior.price - Math.min(...between.map(y => y.tlo));
        if (rebound < gap * 0.25) continue;
        if (!far || (long ? p < far.price : p > far.price)) far = { price: p, start: x.start, idx: j };
      }
      const mkTier = (tier, priorPeak) => {
        const t = b.close - priorPeak.price + b.open;
        const raw = (long ? (cur - boundary) / (t - boundary)
          : (boundary - cur) / (boundary - t)) * 100;
        const prog = Math.max(0, Math.min(100, raw));
        return { tier, target: t, priorPrice: priorPeak.price, priorStart: priorPeak.start,
          progress: prog, satisfied: long ? cur >= t : cur <= t,
          nearSatisfied: prog >= 80, dist: Math.abs(t - cur) };
      };
      const tiers = [mkTier('near', prior)];
      if (far) {
        const farTier = mkTier('far', far);
        // 遠階也早已走完（進度>150%）就不顯示，避免舊投影佔畫面。
        const farRaw = (long ? (cur - boundary) / (farTier.target - boundary)
          : (boundary - cur) / (boundary - farTier.target)) * 100;
        if (farRaw <= 150) tiers.push(farTier);
      }
      // 第三階大波峰值：放寬差距上限7%＋反彈分隔改算法（見上方註解），
      // 只放獨立 big 欄位、不進 tiers，推播/聰明提示/重疊/壓力支撐
      // 候選都只讀 tiers，自然排除大波階。
      let big = null;
      for (let j = prior.idx - 4; j >= Math.max(1, i - lookback); j--) {
        const x = done[j], before = done[j - 1], after = done[j + 1];
        if (!before || !after) continue;
        const isPeak = long
          ? x.tlo <= before.tlo && x.tlo <= after.tlo
          : x.thi >= before.thi && x.thi >= after.thi;
        if (!isPeak) continue;
        const p = long ? x.tlo : x.thi;
        const gap = long ? prior.price - p : p - prior.price;
        if (gap < height * 0.25 || gap > cur * 0.07) continue;
        if (far && (long ? p >= far.price - 1 : p <= far.price + 1)) continue; // 須比遠階再遠一波
        const between = done.slice(j + 1, prior.idx);
        if (!between.length) continue;
        const rebound = long
          ? Math.max(...between.map(y => y.thi)) - p
          : p - Math.min(...between.map(y => y.tlo));
        if (rebound < gap * 0.5) continue;
        if (!big || (long ? p < big.price : p > big.price)) big = { price: p, start: x.start, idx: j };
      }
      let bigTier = null;
      if (big) {
        const bt = mkTier('big', big);
        const bigRaw = (long ? (cur - boundary) / (bt.target - boundary)
          : (boundary - cur) / (boundary - bt.target)) * 100;
        if (bigRaw <= 150) bigTier = bt; // 早已走完的舊投影不顯示
      }
      const near = tiers[0], farT = tiers[1] || null;
      best = { type: 'consolidation', tfMinutes, label: `${tfMinutes}分`, boundary, height, target: near.target,
        window: s.window, touchesHi: s.touchesHi, touchesLo: s.touchesLo,
        crosses: s.crosses, score: Math.round(s.score * 10) / 10, adjScore,
        barStart: b.start, open: b.open, close: b.close, long,
        priorPrice: prior.price, priorStart: prior.start,
        progress: near.progress, satisfied: near.satisfied,
        nearSatisfied: near.nearSatisfied, dist: near.dist,
        tiers,
        farTarget: farT ? farT.target : null,
        farPriorPrice: farT ? farT.priorPrice : null,
        farPriorStart: farT ? farT.priorStart : null,
        farProgress: farT ? farT.progress : null,
        farSatisfied: farT ? farT.satisfied : null,
        farNearSatisfied: farT ? farT.nearSatisfied : null,
        big: bigTier,
        bigTarget: bigTier ? bigTier.target : null,
        bigPriorPrice: bigTier ? bigTier.priorPrice : null,
        bigPriorStart: bigTier ? bigTier.priorStart : null,
        bigProgress: bigTier ? bigTier.progress : null,
        bigSatisfied: bigTier ? bigTier.satisfied : null };
    }
  }

  // ── 中繼加速翻亞當（v67，2026-12-20 用戶拍板納入：他常翻15分K這種）──
  // 型態：趨勢已在走、短暫小區停頓後，大實心K順趨勢突破小區邊界加速，
  // 不是盤整突破（翻點前無乾淨盤整，盤整型優先、找不到才判中繼型）。
  // 客觀定義（做多，做空鏡像）：
  //  - 翻點K實心：實體>=45%真實全幅（容納12/11 09:00的46.9%與
  //    11/16 10:45的52.5%）且實體>=現價0.2%，順趨勢方向；
  //  - 小區停頓：翻點前 K 根（15分<=8、60分<=6）真高低高度在現價
  //    0.15%–1.25%，取最長合格 K；收盤漂移<=0.6×高度（停頓不是滑坡）；
  //    前根收盤還在小區內、翻點收盤突破小區邊界至少現價0.1%；
  //  - 趨勢段：停頓末收盤自回望窗（小區前 16根／60分8根）內波段
  //    低點起漲>=現價0.8%（v80 改，舊固定起點算法漏抓 V 型起漲）；
  //  - 近峰值＝小區反方向極值（做空小區最高），遠峰值＝往前最近的
  //    波段峰值（右側分形：極值不輸後2根、突出度>=現價0.75%、與近峰
  //    差距 max(0.25×小區高度,現價0.6%)–現價3%、時間間隔>=1小時），
  //    大波峰值＝128根內最極端合格波段峰值（差距<=現價7%、反彈分隔
  //    >=0.5×差距），三階皆用用戶公式；大波只顯示不推播同盤整型；
  //  - 突破後收盤回到小區內＝失效不顯示；進度>150%舊投影淘汰；
  //  - 多個候選以評分選取（實體強度+趨勢強度+停頓長度-年齡衰減），
  //    避免趨勢中每根加速K都換翻點、推播洗版。
  // 歷史回測（2026-11-09至12-18同段資料、顯示模擬）：中繼型133事件
  // 近八成68%/近滿足59%/遠八成45%/遠滿足40%/先失效32%，與盤整型
  // （92事件60%/54%/36%/29%/40%）接近甚至略好，推播八成同盤整型跟進。
  // 案例：11/16 10:45 15分空方近42,101遠41,127大波40,073；
  // 12/11 09:00 15分空方近37,186遠36,792；12/11 08:45 60分近36,509。
  if (!best) {
    const maxK = tfMinutes === 15 ? 8 : 6;
    const trendBars = tfMinutes === 15 ? 16 : 8;
    const sep = Math.ceil(60 / tfMinutes); // 波段峰值間隔至少1小時（15分4根、60分1根）
    let relay = null;
    for (let i = Math.max(trendBars + maxK, done.length - 96); i < done.length; i++) {
      const b = done[i], prev = done[i - 1];
      const body = Math.abs(b.close - b.open), rng = b.thi - b.tlo;
      const solid = (long ? b.close > b.open : b.close < b.open)
        && rng > 0 && body >= 0.45 * rng && body >= cur * 0.002;
      if (!solid) continue;
      let seg = null;
      for (let K = maxK; K >= 1; K--) {
        const sgm = done.slice(i - K, i);
        const hi = Math.max(...sgm.map(x => x.thi)), lo = Math.min(...sgm.map(x => x.tlo));
        const height = hi - lo;
        if (height > cur * 0.0125 || height < cur * 0.0015) continue;
        const boundary = long ? hi : lo;
        const broke = long
          ? (b.close > hi + cur * 0.001 && prev.close <= hi)
          : (b.close < lo - cur * 0.001 && prev.close >= lo);
        if (!broke) continue;
        if (Math.abs(sgm.at(-1).close - sgm[0].close) > height * 0.6) continue;
        // 趨勢段（v80 改）：回望窗（停頓前 trendBars 根）內波段低點起漲。
        // 舊定義用「停頓首根收盤 − trendBars 根前收盤」，若那根落在
        // 前一段高位（如 12/21 早盤：16根前是夜盤 39,574–39,710），
        // 今早自 39,136 的 V 型起漲（+386）永遠算不到、整組中繼漏抓。
        // 改為停頓末收盤 − 窗內最低收盤（做空鏡像最高收盤），>=0.8%。
        const wStart = i - K - trendBars;
        if (wStart < 0) continue;
        const winCloses = done.slice(wStart, i - K).map(x => x.close);
        const swing = long ? Math.min(...winCloses) : Math.max(...winCloses);
        const move = (sgm.at(-1).close - swing) * (long ? 1 : -1);
        if (move < cur * 0.008) continue;
        seg = { K, hi, lo, height, boundary, move };
        break;
      }
      if (!seg) continue;
      const { K, height, boundary } = seg;
      let nearIdx = i - K;
      for (let j = i - K; j < i; j++)
        if (long ? done[j].tlo < done[nearIdx].tlo : done[j].thi > done[nearIdx].thi) nearIdx = j;
      const nearPrice = long ? done[nearIdx].tlo : done[nearIdx].thi;
      if (long ? nearPrice >= b.open : nearPrice <= b.open) continue;
      if (done.slice(i + 1).some(x => long ? x.close <= boundary : x.close >= boundary)) continue;
      const target = b.close - nearPrice + b.open;
      if (long ? target <= boundary : target >= boundary) continue;
      const rawProgress = (long ? (cur - boundary) / (target - boundary)
        : (boundary - cur) / (boundary - target)) * 100;
      if (rawProgress > 150) continue;
      const peakAt = j => long ? done[j].tlo : done[j].thi;
      const isWavePeak = j => {
        const pk = peakAt(j);
        for (let k = j + 1; k <= Math.min(j + 2, done.length - 1); k++)
          if (long ? done[k].tlo < pk : done[k].thi > pk) return false;
        const between = done.slice(j + 1, nearIdx);
        if (!between.length) return false;
        const extreme = long
          ? Math.max(...between.map(y => y.thi))
          : Math.min(...between.map(y => y.tlo));
        return Math.abs(pk - extreme) >= cur * 0.0075;
      };
      let far = null;
      for (let j = nearIdx - sep; j >= Math.max(1, i - 192); j--) {
        if (!isWavePeak(j)) continue;
        const pk = peakAt(j);
        const gap = long ? nearPrice - pk : pk - nearPrice;
        if (gap < Math.max(height * 0.25, cur * 0.006) || gap > cur * 0.03) continue;
        far = { price: pk, start: done[j].start, idx: j };
        break; // 最近的合格波段峰值＝前一波
      }
      let big = null;
      for (let j = nearIdx - sep; j >= Math.max(1, i - 128); j--) {
        if (!isWavePeak(j)) continue;
        const pk = peakAt(j);
        const gap = long ? nearPrice - pk : pk - nearPrice;
        if (gap < height * 0.25 || gap > cur * 0.07) continue;
        if (far && (long ? pk >= far.price - 1 : pk <= far.price + 1)) continue;
        const between = done.slice(j + 1, nearIdx);
        if (!between.length) continue;
        const extreme = long
          ? Math.max(...between.map(y => y.thi))
          : Math.min(...between.map(y => y.tlo));
        if (Math.abs(pk - extreme) < gap * 0.5) continue;
        if (!big || (long ? pk < big.price : pk > big.price)) big = { price: pk, start: done[j].start, idx: j };
      }
      const mkTier = (tier, priorPeak) => {
        const t = b.close - priorPeak.price + b.open;
        const raw = (long ? (cur - boundary) / (t - boundary)
          : (boundary - cur) / (boundary - t)) * 100;
        const prog = Math.max(0, Math.min(100, raw));
        return { tier, target: t, priorPrice: priorPeak.price, priorStart: priorPeak.start,
          progress: prog, satisfied: long ? cur >= t : cur <= t,
          nearSatisfied: prog >= 80, dist: Math.abs(t - cur), raw };
      };
      const tiers = [mkTier('near', { price: nearPrice, start: done[nearIdx].start })];
      if (far) { const ft = mkTier('far', far); if (ft.raw <= 150) tiers.push(ft); }
      let bigTier = null;
      if (big) { const bt = mkTier('big', big); if (bt.raw <= 150) bigTier = bt; }
      for (const t of tiers) delete t.raw;
      if (bigTier) delete bigTier.raw;
      const age = done.length - 1 - i;
      const bodyPct = body / cur * 100, trendPct = seg.move / cur * 100;
      const score = bodyPct * 2 + trendPct + K * 0.2 - age * 0.15;
      if (relay && score <= relay.score) continue;
      const near = tiers[0], farT = tiers[1] || null;
      relay = { type: 'relay', tfMinutes, label: `${tfMinutes}分`, boundary, height,
        target: near.target, window: K, pauseBars: K, touchesHi: 0, touchesLo: 0,
        crosses: 0, score: Math.round(score * 10) / 10, bodyPct, trendPct,
        barStart: b.start, open: b.open, close: b.close, long,
        priorPrice: nearPrice, priorStart: done[nearIdx].start,
        progress: near.progress, satisfied: near.satisfied,
        nearSatisfied: near.nearSatisfied, dist: near.dist, tiers,
        farTarget: farT ? farT.target : null,
        farPriorPrice: farT ? farT.priorPrice : null,
        farPriorStart: farT ? farT.priorStart : null,
        farProgress: farT ? farT.progress : null,
        farSatisfied: farT ? farT.satisfied : null,
        farNearSatisfied: farT ? farT.nearSatisfied : null,
        big: bigTier, bigTarget: bigTier ? bigTier.target : null,
        bigPriorPrice: bigTier ? bigTier.priorPrice : null,
        bigPriorStart: bigTier ? bigTier.priorStart : null,
        bigProgress: bigTier ? bigTier.progress : null,
        bigSatisfied: bigTier ? bigTier.satisfied : null };
    }
    best = relay;
  }
  if (best) delete best.adjScore;
  return best;
}
export function flipAdams(closes, barTimes, opts = {}) {
  return [15, 60].map(tfMinutes => flipAdam(closes, barTimes, { ...opts, tfMinutes })).filter(Boolean);
}
// 兩條線邊界（壓力/支撐定義）：
// 壓力＝上方乾淨水平邊界、支撐＝下方乾淨水平邊界。邊界是水平小區域
// 不是精準價：兩點一線（至少兩個停頓/轉折點）、邊緣乾淨少反覆穿越、
// 先大刻度後小刻度、大小刻度重疊品質更高、邊界隨行情更新。
// 程式近似：15分/60分聚合真高低找局部轉折點（影線極值），同價位
// 容忍帶（現價 0.15%）內群聚，觸碰至少 2 次且時間分散（相隔數根），
// 邊界價取群聚中位；乾淨度＝首次觸碰後收盤穿越邊界帶的次數，
// 反覆穿越（>3 次）淘汰，單次有效穿越（互換）保留。回傳現價上方
// 最近壓力邊界與下方最近支撐邊界，附刻度與觸碰次數；大小刻度邊界
// 重疊（容忍帶內）合併、標大刻度、觸碰次數相加。找不到回 null，
// 畫面 fallback 舊候選（MA碰線/波段/翻亞當滿足）。
export function boundaryLevels(closes, barTimes, { offsetHours = 8, dayStartHour = 15, price = null, highs = null, lows = null, opens = null } = {}) {
  const cur = Number(price) || Number(closes?.at(-1));
  if (!Number.isFinite(cur) || cur <= 0) return { resistance: null, support: null };
  const tol = cur * 0.0015;
  const found = [];
  for (const tf of [60, 15]) {
    const barsAll = aggregateBars(closes, barTimes, tf, offsetHours, dayStartHour, highs, lows, opens);
    const bars = barsAll.slice(tf === 60 ? -80 : -160);
    if (bars.length < 12) continue;
    const wing = tf === 60 ? 1 : 2, minGap = tf === 60 ? 2 : 4;
    for (const side of ['hi', 'lo']) {
      const pivots = [];
      for (let i = wing; i < bars.length - wing; i++) {
        const v = side === 'hi' ? bars[i].thi : bars[i].tlo;
        let ok = true;
        for (let j = i - wing; j <= i + wing; j++) {
          if (j === i) continue;
          const w = side === 'hi' ? bars[j].thi : bars[j].tlo;
          if (side === 'hi' ? w > v : w < v) { ok = false; break; }
        }
        if (ok) pivots.push({ i, v });
      }
      // 同價位群聚：以每個轉折點為種子，收容忍帶內、時間分散的觸碰
      const used = new Set();
      for (const seed of pivots) {
        if (used.has(seed.i)) continue;
        const cluster = [];
        for (const pv of pivots) {
          if (Math.abs(pv.v - seed.v) > tol) continue;
          if (cluster.length && pv.i - cluster.at(-1).i < minGap) continue;
          cluster.push(pv);
        }
        if (cluster.length < 2) continue;
        const vals = cluster.map(c => c.v).sort((a, b) => a - b);
        const level = vals[Math.floor(vals.length / 2)];
        // 乾淨度：首次觸碰後收盤穿越邊界帶（±tol/2）次數
        let crossings = 0, state = 0;
        for (let i = cluster[0].i; i < bars.length; i++) {
          const c = bars[i].close;
          const st = c > level + tol / 2 ? 1 : c < level - tol / 2 ? -1 : 0;
          if (st && state && st !== state) crossings++;
          if (st) state = st;
        }
        if (crossings > 3) continue;
        // 兩次觸碰之間價格須離開邊界一段（波的端點，不是平盤雜訊群聚）
        let excursion = 0;
        for (let i = cluster[0].i; i <= cluster.at(-1).i; i++)
          excursion = Math.max(excursion, side === 'hi' ? level - bars[i].tlo : bars[i].thi - level);
        if (excursion < tol * 1.5) continue;
        // 髒邊緣：兩次觸碰之間影線反覆戳破邊界帶（反覆穿越
        // 戳破的邊緣不是好邊界）；突破後互換不算，只看觸碰區間內。
        let pokes = 0;
        for (let i = cluster[0].i; i <= cluster.at(-1).i; i++)
          if (side === 'hi' ? bars[i].thi > level + tol : bars[i].tlo < level - tol) pokes++;
        if (pokes > cluster.length) continue;
        cluster.forEach(c => used.add(c.i));
        found.push({ price: level, tf, label: `${tf}分邊界`, touches: cluster.length, crossings, side });
      }
    }
  }
  // 大小刻度重疊合併：同側容忍帶內保留大刻度標籤、觸碰相加
  const merged = [];
  for (const b of found.sort((a, b) => b.tf - a.tf)) {
    const m = merged.find(x => Math.abs(x.price - b.price) <= tol);
    if (m) { m.touches += b.touches; m.crossings = Math.min(m.crossings, b.crossings); }
    else merged.push({ ...b });
  }
  const near = merged.filter(b => Math.abs(b.price - cur) <= cur * 0.04);
  // 選邊界先看品質再看距離（先大刻度、邊緣乾淨）：觸碰多、大刻度、
  // 穿越少加分，離現價遠扣分，避免趨勢中瑣碎小群聚搶走真正邊界。
  const score = b => b.touches * 2 + (b.tf === 60 ? 3 : 0) - b.crossings * 2
    - Math.abs(b.price - cur) / cur * 80;
  const pick = list => list.sort((a, b) => score(b) - score(a))[0] || null;
  const resistance = pick(near.filter(b => b.price > cur + tol * 0.3));
  const support = pick(near.filter(b => b.price <= cur + tol * 0.3));
  return { resistance, support };
}
// ── BTC 專用濾網（v85，2026-12-27 用戶要求，只套比特幣）──
// 假突破／假跌破類訊號（時間劇本掃損收回、第二隻腳、FVG 回踩反轉、
// MA 碰線失效後回測）多一道濾網：掃損/反轉 K 的極值必須落進 1H 或 4H
// 的支撐區（假跌破/做多側）或壓力區（假突破/做空側）才算通過；
// 沒落進區不吞掉訊號，比照既有「非KillZone」降級標示「觀察級」。
// 台指/那指不呼叫這一組函式，行為逐字不變。
//
// 1H/4H 支撐壓力區定義（客觀、可回歸）：
//  - 5 分 K 以 aggregateBars 合成 1H（取近 60 根）/4H（取近 25 根），
//    最後一根未完成不計；該時框完成根數 <10 不產出（不秀假區）。
//  - 擺動高/低點：真高 thi／真低 tlo 前後各 2 根確認（不輸鄰根）。
//  - 同側擺動點聚區：由小到大貪婪合併，與群聚均價距離 <=0.4×ATR
//    （ATR＝該時框近 14 根真高低均幅）併入同一區。
//  - 區間＝群聚極值 ±0.15×ATR；寬度上限 min(1.2×ATR, 現價 1.2%)，
//    超寬以群聚中位價為中心收縮到上限。
//  - 壓力區來自擺動高群聚、支撐區來自擺動低群聚；nearest 為現價
//    同側（壓力在上/支撐在下）距離最近的區。
export function srZones(closes, barTimes, { offsetHours = 8, dayStartHour = 0, price = null, highs = null, lows = null, opens = null } = {}) {
  const cur = Number.isFinite(Number(price)) ? Number(price) : Number(closes?.at(-1));
  const out = { list: [], nearest: { 60: { resistance: null, support: null }, 240: { resistance: null, support: null } } };
  if (!Array.isArray(closes) || !Array.isArray(barTimes) || !(cur > 0)) return out;
  for (const tf of [60, 240]) {
    const all = aggregateBars(closes, barTimes, tf, offsetHours, dayStartHour, highs, lows, opens);
    const doneBars = all.filter((b, i) => i < all.length - 1 || b.count >= tf / 5);
    const bars = doneBars.slice(tf === 60 ? -60 : -25);
    if (bars.length < 10) continue;
    const atrBars = bars.slice(-14);
    const atr = atrBars.reduce((s, b) => s + (b.thi - b.tlo), 0) / atrBars.length;
    if (!(atr > 0)) continue;
    const swings = { hi: [], lo: [] };
    for (let i = 2; i < bars.length - 2; i++) {
      const b = bars[i];
      let isHi = true, isLo = true;
      for (let j = i - 2; j <= i + 2; j++) {
        if (j === i) continue;
        if (bars[j].thi > b.thi) isHi = false;
        if (bars[j].tlo < b.tlo) isLo = false;
      }
      if (isHi) swings.hi.push(b.thi);
      if (isLo) swings.lo.push(b.tlo);
    }
    const tol = atr * 0.4, pad = atr * 0.15;
    const widthCap = Math.min(atr * 1.2, cur * 0.012);
    for (const [side, pts] of [['resistance', swings.hi], ['support', swings.lo]]) {
      const sorted = [...pts].sort((a, b) => a - b);
      const clusters = [];
      for (const p of sorted) {
        const last = clusters.at(-1);
        if (last && p - last.reduce((s, x) => s + x, 0) / last.length <= tol) last.push(p);
        else clusters.push([p]);
      }
      for (const cl of clusters) {
        const med = cl[Math.floor(cl.length / 2)];
        let low = Math.min(...cl) - pad, high = Math.max(...cl) + pad;
        if (high - low > widthCap) { low = med - widthCap / 2; high = med + widthCap / 2; }
        const zone = { side, tf, tfLabel: tf === 60 ? '1H' : '4H',
          low, high, mid: (low + high) / 2, touches: cl.length, swings: cl };
        out.list.push(zone);
        const valid = side === 'resistance' ? high > cur : low < cur;
        if (!valid) continue;
        const dist = side === 'resistance' ? Math.max(0, low - cur) : Math.max(0, cur - high);
        const prev = out.nearest[tf][side];
        const prevDist = prev ? (side === 'resistance' ? Math.max(0, prev.low - cur) : Math.max(0, cur - prev.high)) : Infinity;
        if (dist < prevDist || (dist === prevDist && zone.touches > (prev?.touches || 0)))
          out.nearest[tf][side] = zone;
      }
    }
  }
  return out;
}
// 濾網判定：極值落進任一 1H/4H 對應區（邊界容差＝極值 0.1%）即通過；
// 兩時框都命中時優先回報 4H（大時框的區優先）。
export function checkZoneFilter(zones, kind, extreme) {
  const v = Number(extreme);
  if (!zones || !Number.isFinite(v)) return { pass: false, kind, tfLabel: null, zone: null };
  const tol = Math.abs(v) * 0.001;
  const list = (zones.list || []).filter(z => z.side === kind).sort((a, b) => b.tf - a.tf);
  for (const z of list) if (v >= z.low - tol && v <= z.high + tol)
    return { pass: true, kind, tfLabel: z.tfLabel, zone: z };
  return { pass: false, kind, tfLabel: null, zone: null };
}
const fmtZonePrice = n => Math.round(n).toLocaleString('en-US');
export function zoneFilterText(zf) {
  if (!zf) return '';
  const kindName = zf.kind === 'support' ? '支撐區' : '壓力區';
  return zf.pass
    ? `濾網通過✅（${zf.tfLabel}${kindName} ${fmtZonePrice(zf.zone.low)}–${fmtZonePrice(zf.zone.high)}）`
    : `未在1H/4H${kindName}，觀察級`;
}
// 長引線 K 的 50% 建議進場（v85，只套 BTC 假突破/假跌破類訊號）：
// 觸發 K 影線佔全幅 >=50% 且收盤收回方向側半部（沿用既有反轉 K 的
// 長影線判定）才算長引線；建議價＝該根 (最高+最低)/2（1 位小數），
// 掛限價等回踩、不追價。不是長引線回 null，不硬算 50%。
export function longWickEntry(bar, direction) {
  if (!bar) return null;
  const o = Number(bar.o ?? bar.open), h = Number(bar.h ?? bar.high),
    l = Number(bar.l ?? bar.low), c = Number(bar.c ?? bar.close);
  if (![o, h, l, c].every(Number.isFinite)) return null;
  const range = h - l;
  if (!(range > 0)) return null;
  const long = direction === 'long';
  const wick = long ? Math.min(o, c) - l : h - Math.max(o, c);
  const mid = (h + l) / 2;
  if (wick < 0.5 * range || (c - mid) * (long ? 1 : -1) < 0) return null;
  return { mid: Math.round(mid * 10) / 10, wickRatio: wick / range };
}
export function entryHintText(hint) {
  return hint ? `建議掛限價等回踩長引線K 50% ${hint.mid.toLocaleString('en-US', { maximumFractionDigits: 1 })}，不追價` : '';
}
// 把濾網結果與 50% 建議價標到時間劇本物件上（只供 BTC 呼叫端）：
// 掃損看掃損極值、第二隻腳看掃損極值＋回踩極值 K、FVG 看反轉 K 極值。
export function annotateBtcTimeScript(ts, zones) {
  if (!ts || !zones) return ts;
  for (const sw of ts.sweeps || [])
    sw.zoneFilter = checkZoneFilter(zones, sw.side === 'low' ? 'support' : 'resistance', sw.extreme);
  const leg = ts.secondLeg;
  if (leg?.formed) {
    leg.zoneFilter = checkZoneFilter(zones, leg.direction === 'long' ? 'support' : 'resistance', leg.sweepExtreme);
    const hint = longWickEntry(leg.triggerBar, leg.direction);
    if (hint) leg.entryHint = hint;
  }
  const fv = ts.fvg;
  if (fv?.formed) {
    fv.zoneFilter = checkZoneFilter(zones, fv.direction === 'long' ? 'support' : 'resistance', fv.triggerExtreme);
    const hint = longWickEntry(fv.bar, fv.direction);
    if (hint) fv.entryHint = hint;
  }
  return ts;
}

// 翻亞當大小滿足區重疊警覺：近/遠兩階與 15分/60分所有目標兩兩比較，
// 差距 <=100 點視為重疊，該區容易亂掃，考慮提前出場／出一留一
// （大小滿足重疊警覺）。
export function adamOverlap(targets, threshold = 100) {
  const list = (targets || []).filter(t => t && Number.isFinite(t.target));
  const pairs = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const gap = Math.abs(list[i].target - list[j].target);
    if (gap <= threshold) pairs.push({ a: list[i], b: list[j], gap: Math.round(gap) });
  }
  return pairs;
}

// 當日 Pivot 通道：以前一交易日 5 分 K 收盤的最高/最低/最後收盤近似
// 前日 H/L/C，PP=(H+L+C)/3，R1=2PP-L，S1=2PP-H。
// 交易日切分：offsetHours 為當地時區偏移，dayStartHour 為交易日起始時刻
// （台指期台北時間 15:00 夜盤起算次一交易日；那指芝加哥時間 17:00 起算）。
export function pivotLevels(closes, barTimes, offsetHours, dayStartHour) {
  if (!Array.isArray(closes) || !Array.isArray(barTimes) || closes.length !== barTimes.length) return null;
  const shift = (offsetHours - dayStartHour) * 3600000;
  const days = new Map();
  for (let i = 0; i < closes.length; i++) {
    const t = new Date(barTimes[i]).getTime();
    const v = Number(closes[i]);
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    const key = new Date(t + shift).toISOString().slice(0, 10);
    const d = days.get(key) || { hi: v, lo: v, close: v, count: 0 };
    d.hi = Math.max(d.hi, v); d.lo = Math.min(d.lo, v); d.close = v; d.count++;
    days.set(key, d);
  }
  const keys = [...days.keys()].sort();
  if (keys.length < 2) return null;
  const prev = days.get(keys[keys.length - 2]);
  if (!prev || prev.count < 20 || prev.hi <= prev.lo) return null;
  const pp = (prev.hi + prev.lo + prev.close) / 3;
  return { pp, r1: 2 * pp - prev.lo, s1: 2 * pp - prev.hi, r2: pp + (prev.hi - prev.lo), s2: pp - (prev.hi - prev.lo) };
}

// Pivot 通道收縮判斷（用戶定義，非進出場策略）：
// 今日 S1→R1 距離（用戶稱 P1 即 R1）若小於昨日與前日當日的 S1→R1 距離，代表通道收縮，
// 今日行情有九成以上會走出去：做多獲利目標看 R2、做空看 S2。
// 每日 Pivot 由前一交易日高／低／收計算，需最近 4 個交易日資料。
export function pivotExpansion(closes, barTimes, offsetHours, dayStartHour) {
  if (!Array.isArray(closes) || !Array.isArray(barTimes) || closes.length !== barTimes.length) return null;
  const shift = (offsetHours - dayStartHour) * 3600000;
  const days = new Map();
  for (let i = 0; i < closes.length; i++) {
    const t = new Date(barTimes[i]).getTime();
    const v = Number(closes[i]);
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    const key = new Date(t + shift).toISOString().slice(0, 10);
    const d = days.get(key) || { hi: v, lo: v, close: v, count: 0 };
    d.hi = Math.max(d.hi, v); d.lo = Math.min(d.lo, v); d.close = v; d.count++;
    days.set(key, d);
  }
  const keys = [...days.keys()].sort();
  if (keys.length < 4) return null;
  const piv = (d) => {
    if (!d || d.count < 20 || d.hi <= d.lo) return null;
    const pp = (d.hi + d.lo + d.close) / 3;
    return { pp, r1: 2 * pp - d.lo, s1: 2 * pp - d.hi,
      r2: pp + (d.hi - d.lo), s2: pp - (d.hi - d.lo), width: (2 * pp - d.lo) - (2 * pp - d.hi) }; // S1→R1 通道寬度
  };
  const today = piv(days.get(keys.at(-2)));
  const yday = piv(days.get(keys.at(-3)));
  const dayBefore = piv(days.get(keys.at(-4)));
  if (!today || !yday || !dayBefore) return null;
  return {
    day: keys.at(-1), today,
    widths: [today.width, yday.width, dayBefore.width],
    expands: today.width < yday.width && today.width < dayBefore.width,
  };
}

// ── 時間劇本（蛋仔 CryptoEGG ICT/SMC，2026-12-20 用戶拍板獨立模式）──
// 與 MA 碰線互斥切換、不混訊號：只取時間/位置層（KillZone 時段、
// 日開盤溢價/打折、亞盤震盪框掃損、EMA20/60 排列、PO3 階段粗判），
// 不做 1 分 K 剝頭皮進場訊號（那指延遲 10 分鐘會失真、訊號過密）。
// KillZone 台灣時間冬令：倫敦 16–19（操縱）、紐約 22–24（派發）；
// 夏令自動提早一小時（依倫敦/紐約當地時區偏移推算，不寫死日期）。
function tzOffsetHours(timeZone, date) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(date);
    const o = {}; for (const p of parts) o[p.type] = p.value;
    const asUtc = Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour % 24, +o.minute, +o.second);
    return Math.round((asUtc - date.getTime()) / 3600000);
  } catch { return null; }
}
export function killZoneInfo(now = new Date()) {
  const t = now instanceof Date ? now : new Date(now);
  const twMs = t.getTime() + 8 * 3600000;
  const mins = Math.floor(twMs / 60000) % 1440;
  const londonOff = tzOffsetHours('Europe/London', t) ?? 0;   // 冬令 0、夏令 +1
  const nyOff = tzOffsetHours('America/New_York', t) ?? -5;   // 冬令 -5、夏令 -4
  const windows = [
    { name: '倫敦', role: '操縱', start: (16 - londonOff) * 60, end: (19 - londonOff) * 60 },
    { name: '紐約', role: '派發', start: (22 - (nyOff + 5)) * 60, end: (24 - (nyOff + 5)) * 60 },
  ];
  const current = windows.find(w => mins >= w.start && mins < w.end) || null;
  let next = windows.find(w => w.start > mins) || null;
  let inMin;
  if (next) inMin = next.start - mins;
  else { next = windows[0]; inMin = 1440 - mins + next.start; }
  return {
    mins, windows,
    current: current ? { ...current, remainMin: current.end - mins } : null,
    next: { ...next, inMin },
    asia: mins >= 480 && mins < 720,
    summer: londonOff > 0 || nyOff > -5,
  };
}
export function emaValue(closes, period) {
  if (!Array.isArray(closes) || closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + Number(b), 0) / period;
  for (let i = period; i < closes.length; i++) ema = Number(closes[i]) * k + ema * (1 - k);
  return ema;
}
// 時間劇本一次算齊（純函式，前端顯示與推播共用）。
// offsetHours/sessionOpenMins：日開盤取最近一個交易時段開盤那根 5 分 K
// 的開盤價（台指台北 08:45 日盤開盤；那指芝加哥 17:00 CME 開盤，
// 由呼叫端傳 offsetHours=芝加哥偏移、sessionOpenMins=1020）。
// 亞盤框＝台灣時間 08:00–12:00 高低（最近一個有資料的亞盤，週末/假日
// 往前找）；掃損＝框後價格曾穿越框緣、收盤又站回框內（假跌破/假突破
// 收回），每側只認第一次收回那根。
export function timeScript(closes, barTimes, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const price = Number.isFinite(Number(opts.price)) ? Number(opts.price)
    : (Array.isArray(closes) && closes.length ? Number(closes.at(-1)) : null);
  const kz = killZoneInfo(now);
  const out = { killZone: kz, dayOpen: null, asiaBox: null, sweeps: [], sweep: null,
    ema: null, po3: '', secondLeg: { stage: 'waiting_sweep', label: '等待掃損' },
    fvg: { stage: 'none', label: '無未回補 FVG' }, fvgZones: [] };
  const bars = [];
  if (Array.isArray(closes) && Array.isArray(barTimes)) {
    for (let i = 0; i < closes.length; i++) {
      const t = new Date(barTimes[i]).getTime(), c = Number(closes[i]);
      if (!Number.isFinite(t) || !Number.isFinite(c)) continue;
      const h = Number(opts.highs?.[i]), l = Number(opts.lows?.[i]), o = Number(opts.opens?.[i]);
      bars.push({ t, c, h: Number.isFinite(h) ? Math.max(h, c) : c,
        l: Number.isFinite(l) ? Math.min(l, c) : c,
        o: Number.isFinite(o) && o > 0 ? o : null, prevC: i > 0 ? Number(closes[i - 1]) : null });
    }
  }
  // 日開盤線
  const off = Number.isFinite(opts.offsetHours) ? opts.offsetHours : 8;
  const openMins = Number.isFinite(opts.sessionOpenMins) ? opts.sessionOpenMins : 525;
  // 最近一個時段開盤日，取該日開盤後最早一根（容忍缺第一根、15 分內）
  let openBar = null, openDay = null;
  for (let i = bars.length - 1; i >= 0; i--) {
    const local = bars[i].t + off * 3600000;
    const localMins = Math.floor(local / 60000) % 1440;
    const localDay = Math.floor(local / 86400000);
    if (openDay !== null && localDay !== openDay) break;
    if (localMins >= openMins && localMins < openMins + 15) { openBar = bars[i]; openDay = localDay; }
    else if (openDay !== null && localMins < openMins) break;
  }
  if (openBar) {
    const open = openBar.o ?? (Number.isFinite(openBar.prevC) ? openBar.prevC : openBar.c);
    out.dayOpen = { price: open, time: new Date(openBar.t).toISOString(),
      diff: price != null ? price - open : null,
      zone: price == null ? null : price > open ? '溢價區' : price < open ? '打折區' : '開盤價上' };
  }
  // 翻亞當近階目標（同方向、有才顯示；第二隻腳與 FVG 共用快取）
  const flipCache = {};
  const flipNearTarget = long => {
    if (long in flipCache) return flipCache[long];
    let near = null;
    try {
      const flips = flipAdams(closes, barTimes, { long, price,
        offsetHours: off, dayStartHour: Number.isFinite(opts.dayStartHour) ? opts.dayStartHour : 15,
        highs: opts.highs, lows: opts.lows, opens: opts.opens });
      near = flips[0]?.tiers?.[0]?.target ?? null;
    } catch { near = null; }
    flipCache[long] = near;
    return near;
  };
  // 亞盤震盪框（台灣 08:00–12:00）
  const twDay = t => Math.floor((t + 8 * 3600000) / 86400000);
  const twMins = t => Math.floor((t + 8 * 3600000) / 60000) % 1440;
  const today = twDay(now.getTime());
  for (let back = 0; back <= 4 && !out.asiaBox; back++) {
    const day = today - back;
    const inBox = bars.filter(b => twDay(b.t) === day && twMins(b.t) >= 480 && twMins(b.t) < 720);
    if (inBox.length < 6) continue;
    const high = Math.max(...inBox.map(b => b.h)), low = Math.min(...inBox.map(b => b.l));
    if (!(high > low)) continue;
    const boxEnd = day * 86400000 - 8 * 3600000 + 720 * 60000; // 該日台灣 12:00 的 UTC ms
    out.asiaBox = { high, low, day, endTime: new Date(boxEnd).toISOString() };
    // 掃損：框後（至隔日亞盤前）曾穿越框緣、收盤站回框內，每側第一次
    let wentBelow = null, wentAbove = null;
    const got = {};
    for (const b of bars) {
      if (b.t < boxEnd || b.t >= boxEnd + 20 * 3600000) continue;
      if (b.l < low) wentBelow = wentBelow ? { t: wentBelow.t, l: Math.min(wentBelow.l, b.l) } : b;
      if (b.h > high) wentAbove = wentAbove ? { t: wentAbove.t, h: Math.max(wentAbove.h, b.h) } : b;
      if (wentBelow && !got.low && b.c >= low && b.t >= wentBelow.t) {
        got.low = { side: 'low', time: new Date(b.t).toISOString(), price: b.c,
          extreme: wentBelow.l, boxPrice: low, day };
      }
      if (wentAbove && !got.high && b.c <= high && b.t >= wentAbove.t) {
        got.high = { side: 'high', time: new Date(b.t).toISOString(), price: b.c,
          extreme: wentAbove.h, boxPrice: high, day };
      }
      if (got.low && got.high) break;
    }
    out.sweeps = Object.values(got).sort((a, b) => a.time < b.time ? -1 : 1);
    out.sweep = out.sweeps.at(-1) || null;
    // 第二隻腳（蛋仔，2026-12-20 用戶拍板）：掃損收回後結構破壞
    // （收盤站上/跌破框中線）→ 回踩低/高點抬高/降低（不破掃損極值）
    // 再站回中線，第二次回踩確認成立。做多/做空完全鏡像。
    // 進場參考＝確認根收盤，停損守回踩低/高點（掃損極值為結構底線），
    // 目標＝框另一邊＋翻亞當近階（有才顯示）。
    const mid = (high + low) / 2;
    const legs = out.sweeps.map(sw => {
      const long = sw.side === 'low';
      const dir = long ? 1 : -1;
      const leg = { stage: 'swept', side: sw.side, direction: long ? 'long' : 'short',
        day, mid, sweepExtreme: sw.extreme, boxTarget: long ? high : low,
        pullbacks: 0, pullbackExtreme: null, formed: false };
      let bos = false, inPullback = false, pbExtreme = null, pbBar = null;
      const barOf = b => ({ o: b.o ?? b.prevC ?? b.c, h: b.h, l: b.l, c: b.c });
      for (const b of bars) {
        if (b.t <= new Date(sw.time).getTime() || b.t >= boxEnd + 20 * 3600000) continue;
        // 跌破掃損極值（收盤）＝型態失效
        if ((b.c - sw.extreme) * dir < 0) { leg.stage = 'invalidated'; break; }
        if (!bos) {
          if ((b.c - mid) * dir >= 0) { bos = true; leg.stage = 'structure_broken'; }
          continue;
        }
        const dipped = long ? b.l < mid : b.h > mid;
        if (dipped && !inPullback) { inPullback = true; pbExtreme = long ? b.l : b.h; pbBar = barOf(b); }
        else if (inPullback) {
          const ex = long ? b.l : b.h;
          if (long ? ex < pbExtreme : ex > pbExtreme) { pbExtreme = ex; pbBar = barOf(b); }
        }
        if (inPullback && (b.c - mid) * dir >= 0) {
          // 回踩極值必須高於掃損低點（做多）/低於掃損高點（做空）
          if ((pbExtreme - sw.extreme) * dir > 0) {
            leg.pullbacks += 1;
            leg.pullbackExtreme = pbExtreme;
            leg.stage = 'pullback';
            if (leg.pullbacks >= 2) {
              leg.stage = 'formed'; leg.formed = true;
              leg.time = new Date(b.t).toISOString();
              leg.entryRef = b.c;
              leg.stopRef = pbExtreme;
              leg.triggerBar = pbBar; // v85：回踩極值 K（BTC 濾網 50% 建議價用，新增欄位不影響既有文案）
              const kzAt = killZoneInfo(new Date(b.t));
              leg.inKillZone = !!kzAt.current;
              leg.killZoneName = kzAt.current?.name || null;
              break;
            }
          } else { leg.stage = 'invalidated'; break; }
          inPullback = false; pbExtreme = null; pbBar = null;
        }
      }
      if (leg.formed) {
        const near = flipNearTarget(long);
        if (Number.isFinite(near) && (near - leg.entryRef) * dir > 0) leg.flipTarget = near;
      }
      leg.label = leg.stage === 'formed'
        ? `第二隻腳${long ? '做多' : '做空'}成立${leg.inKillZone ? `（${leg.killZoneName} KillZone）` : '（非KillZone）'}`
        : leg.stage === 'invalidated' ? '第二隻腳失效（破掃損極值）'
        : leg.stage === 'pullback' ? `已掃損・回踩 ${leg.pullbacks}/2，等第二次回踩確認`
        : leg.stage === 'structure_broken' ? '已掃損・結構破壞，等回踩低點抬高'
        : '已掃損，等結構破壞（站上框中線）';
      if (!long && leg.stage === 'structure_broken') leg.label = '已掃損・結構破壞，等回踩高點降低';
      if (!long && leg.stage === 'swept') leg.label = '已掃損，等結構破壞（跌破框中線）';
      return leg;
    });
    if (legs.length) {
      out.secondLeg = legs.filter(l => l.formed).at(-1) || legs.at(-1);
    }
  }
  // FVG＋反轉 K（蛋仔 EMA+SMC，2026-12-20 用戶拍板）：
  // 5 分 K 三根失衡缺口（做多：第1根高<第3根低；做空鏡像），
  // 未回補保留（收盤穿越遠緣＝回補失效，盤中戳穿收回不算）；
  // 價格回踩進 FVG 區後出現反轉 K（吞沒／長影線≥50%全幅收回上半／
  // 晨星鏡像／實體縮小後確認）且 EMA20/60 排列同方向，成立訊號。
  // 停損守 FVG 外緣與反轉 K 極值較遠者，目標框另一邊／翻亞當近階。
  {
    const openOf = b => b.o ?? (Number.isFinite(b.prevC) ? b.prevC : b.c);
    const bodyOf = b => Math.abs(b.c - openOf(b));
    // EMA20/60 逐根序列（與 emaValue 同算法：前 period 根 SMA 種子）
    const emaSeries = period => {
      const arr = new Array(bars.length).fill(null);
      if (bars.length < period) return arr;
      const k = 2 / (period + 1);
      let ema = bars.slice(0, period).reduce((a, b) => a + b.c, 0) / period;
      arr[period - 1] = ema;
      for (let i = period; i < bars.length; i++) { ema = bars[i].c * k + ema * (1 - k); arr[i] = ema; }
      return arr;
    };
    const e20s = emaSeries(20), e60s = emaSeries(60);
    const emaAligned = (i, long) => {
      if (e20s[i] == null || e60s[i] == null) return false;
      const rel = (e20s[i] - e60s[i]) / e60s[i];
      return long ? rel > 0.0002 : rel < -0.0002;
    };
    // 反轉 K 判斷（回傳型態名或 null），做空完全鏡像
    const reversalPattern = (j, long) => {
      const b = bars[j], o = openOf(b), range = b.h - b.l;
      if (!(range > 0)) return null;
      const dir = long ? 1 : -1;
      const bullish = (b.c - o) * dir > 0;
      const prev = bars[j - 1], prev2 = bars[j - 2];
      // 吞沒：反轉 K 實體完全包住前一根反向實體
      if (prev && bullish && (prev.c - openOf(prev)) * dir < 0
        && (o - prev.c) * dir <= 0 && (b.c - openOf(prev)) * dir >= 0 && bodyOf(b) > 0)
        return '吞沒';
      // 晨星／暮星：大反向實體→小實體→同向實體收過第一根實體中點
      if (prev && prev2 && bullish) {
        const o2 = openOf(prev2), body2 = bodyOf(prev2);
        if ((prev2.c - o2) * dir < 0 && body2 >= 0.5 * (prev2.h - prev2.l)
          && bodyOf(prev) <= 0.3 * body2
          && (b.c - (o2 + prev2.c) / 2) * dir >= 0)
          return long ? '晨星' : '暮星';
      }
      // 長影線：影線≥50%全幅、收盤收回上半（做空下半）
      const shadow = long ? Math.min(o, b.c) - b.l : b.h - Math.max(o, b.c);
      if (shadow >= 0.5 * range && (b.c - (b.h + b.l) / 2) * dir >= 0)
        return long ? '長下影線' : '長上影線';
      // 實體縮小後確認：前兩根反向實體遞減，本根同向收過前一根開盤
      if (prev && prev2 && bullish
        && (prev.c - openOf(prev)) * dir < 0 && (prev2.c - openOf(prev2)) * dir < 0
        && bodyOf(prev) < bodyOf(prev2) && bodyOf(b) >= bodyOf(prev)
        && (b.c - openOf(prev)) * dir >= 0)
        return '實體縮小確認';
      return null;
    };
    const zones = [];
    const MAX_AGE_BARS = 144; // 12 小時內的 FVG 才算數，太舊不追
    for (let i = 2; i < bars.length; i++) {
      if (bars.length - 1 - i > MAX_AGE_BARS) continue;
      const a = bars[i - 2], cBar = bars[i];
      let zone = null;
      if (a.h < cBar.l) zone = { direction: 'long', low: a.h, high: cBar.l };
      else if (a.l > cBar.h) zone = { direction: 'short', low: cBar.h, high: a.l };
      if (!zone) continue;
      const midZone = (zone.low + zone.high) / 2;
      if (zone.high - zone.low < Math.max(midZone * 0.0002, 1e-9)) continue; // 太小是雜訊
      const long = zone.direction === 'long', dir = long ? 1 : -1;
      zone.formedIndex = i;
      zone.formedTime = new Date(cBar.t).toISOString();
      zone.barsAgo = bars.length - 1 - i;
      zone.touched = false;
      zone.stage = 'waiting';
      // 形成後逐根檢查：回補失效／回踩觸區／反轉 K 成立
      for (let j = i + 1; j < bars.length; j++) {
        const b = bars[j];
        // 收盤穿越遠緣＝缺口回補完成，型態失效
        if ((b.c - (long ? zone.low : zone.high)) * dir < 0) { zone.stage = 'filled'; break; }
        const intersects = b.l <= zone.high && b.h >= zone.low;
        if (intersects) zone.touched = true;
        if (!zone.touched || !intersects) continue;
        const pattern = reversalPattern(j, long);
        if (pattern && emaAligned(j, long)) {
          zone.stage = 'formed'; zone.formed = true; zone.pattern = pattern;
          zone.time = new Date(b.t).toISOString();
          zone.triggerExtreme = long ? b.l : b.h; // v85：反轉 K 極值（BTC 濾網判定用，新增欄位）
          zone.bar = { o: openOf(b), h: b.h, l: b.l, c: b.c }; // v85：反轉 K 本身（BTC 50% 建議價用）
          zone.entryRef = b.c;
          zone.stopRef = long ? Math.min(zone.low, b.l) : Math.max(zone.high, b.h);
          const kzAt = killZoneInfo(new Date(b.t));
          zone.inKillZone = !!kzAt.current;
          zone.killZoneName = kzAt.current?.name || null;
          if (out.asiaBox) {
            const boxTarget = long ? out.asiaBox.high : out.asiaBox.low;
            if ((boxTarget - zone.entryRef) * dir > 0) zone.boxTarget = boxTarget;
          }
          const near = flipNearTarget(long);
          if (Number.isFinite(near) && (near - zone.entryRef) * dir > 0) zone.flipTarget = near;
          break;
        }
      }
      zones.push(zone);
    }
    const active = zones.filter(z => z.stage === 'waiting');
    // 圖上標最近 3 個未回補 FVG 區帶（含已成立那個）
    out.fvgZones = zones.filter(z => z.stage !== 'filled').slice(-3)
      .map(z => ({ direction: z.direction, low: z.low, high: z.high,
        barsAgo: z.barsAgo, touched: z.touched, formed: !!z.formed }));
    const formedZones = zones.filter(z => z.formed);
    const latestFormed = formedZones.at(-1);
    const formedFresh = latestFormed
      && now.getTime() - new Date(latestFormed.time).getTime() <= 4 * 3600000;
    if (formedFresh) {
      const z = latestFormed, long = z.direction === 'long';
      out.fvg = { ...z, label: `FVG反轉${long ? '做多' : '做空'}成立（${z.pattern}）${z.inKillZone ? `（${z.killZoneName} KillZone）` : '（非KillZone）'}` };
    } else if (active.length) {
      // 離現價最近的未回補 FVG
      const z = active.slice().sort((x, y) => {
        const dx = price == null ? 0 : price < x.low ? x.low - price : price > x.high ? price - x.high : 0;
        const dy = price == null ? 0 : price < y.low ? y.low - price : price > y.high ? price - y.high : 0;
        return dx - dy;
      })[0];
      const long = z.direction === 'long';
      out.fvg = { ...z, stage: z.touched ? 'touched' : 'waiting',
        label: z.touched
          ? `${long ? '做多' : '做空'} FVG 已回踩，等反轉 K＋EMA 同向`
          : `未回補${long ? '做多' : '做空'} FVG，等回踩` };
    }
  }
  // EMA20/60 排列（5 分 K）
  const e20 = emaValue(closes, 20), e60 = emaValue(closes, 60);
  if (e20 != null && e60 != null) {
    const rel = (e20 - e60) / e60;
    out.ema = { e20, e60, align: rel > 0.0002 ? '多頭排列' : rel < -0.0002 ? '空頭排列' : '糾結' };
  }
  // PO3 階段粗判（一行文字）
  const swept = !!out.sweep;
  if (kz.asia) out.po3 = '吸籌（亞盤框高低）';
  else if (kz.current?.name === '倫敦') out.po3 = swept ? '操縱後收回（掃損完成）' : '操縱（倫敦掃損時段）';
  else if (kz.current?.name === '紐約') out.po3 = '派發（紐約時段）';
  else if (kz.mins < 480) out.po3 = swept ? '派發後，等亞盤吸籌' : '等待亞盤吸籌';
  else if (kz.mins < kz.windows[0].start) out.po3 = '吸籌完成，等倫敦操縱';
  else if (kz.mins < kz.windows[1].start) out.po3 = '操縱後，等紐約派發';
  else out.po3 = '派發後';
  return out;
}

// 歷史隱波圖顯示範圍（v95；v98 加 '1m'）：'1m' 近一個月／'3m' 近三個月／'1y' 近一年（全部）。
// 純函式：只過濾顯示用的每日點與掛牌點；20/50/80 水位線與百分位分數
// 一律以全部歷史在伺服器端計算，不經此函式、不隨切換變動。
export function histRangeCutoff(lastDateStr,months=3){
 const [y,m,d]=String(lastDateStr||'').split('-').map(Number);
 if(!y||!m||!d) return null;
 let ty=y,tm=m-months;
 while(tm<1){tm+=12;ty--;}
 const dim=new Date(Date.UTC(ty,tm,0)).getUTCDate();
 const dd=Math.min(d,dim);
 return `${ty}-${String(tm).padStart(2,'0')}-${String(dd).padStart(2,'0')}`;
}
export function histRangeFilter(points,births,mode){
 const pts=Array.isArray(points)?points:[],brs=Array.isArray(births)?births:[];
 const months=mode==='1m'?1:mode==='3m'?3:0;
 if(!months||pts.length<2) return {points:pts,births:brs};
 const cut=histRangeCutoff(pts[pts.length-1].date,months);
 if(!cut) return {points:pts,births:brs};
 const fp=pts.filter(p=>p.date>=cut);
 if(fp.length<2) return {points:pts,births:brs};
 const start=fp[0].date;
 return {points:fp,births:brs.filter(p=>p.date>=start)};
}
