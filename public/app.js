import {computeSma,completedBarsFrom,evaluate,freshState,DEFAULT_CONFIG,flipAdams,boundaryLevels,adamOverlap,swingLevels,pivotLevels,pivotExpansion,strategyGuidance,timeScript,btcStrategyParams,srZones,checkZoneFilter,zoneFilterText,longWickEntry,entryHintText,annotateBtcTimeScript,histRangeFilter} from './strategy.js';
const $=id=>document.getElementById(id), symbols=['TXF','NQ','BTC'];
function shortMarket(s,data){const src=data.source||'';const tag=/yahoo/i.test(src)?'Yahoo':/okx/i.test(src)?'OKX':/binance/i.test(src)?'Binance':src.split(' ')[0];
 return (data.contract?data.contract+' · ':'')+tag+(s==='NQ'?' · 延遲約10分':'')}
// BTC（v84）：門檻改 MA 百分比等值、差距單位用美元；其餘商品沿用點數參數。
const unitOf=s=>s==='BTC'?'美元':'點';
function effConfig(s,sma){const c=configs[s];if(s!=='BTC')return c;
 return {...c,unit:'美元',params:btcStrategyParams(sma)};}
const fmt=n=>Number(n).toLocaleString('en-US',{maximumFractionDigits:2});
const key=s=>`sma266_state_${s}`;
function loadState(s){try{const x=JSON.parse(localStorage.getItem(key(s)));return x&&['waiting','touch','signal','invalidated','cooldown','below','above'].includes(x.phase)?x:freshState()}catch{return freshState()}}
function saveState(s,x){localStorage.setItem(key(s),JSON.stringify(x))}
let states={TXF:loadState('TXF'),NQ:loadState('NQ'),BTC:loadState('BTC')}, latest={}, busy=false, audioCtx=null;
const configKey='sma266_strategy_config';
let configs={TXF:structuredClone(DEFAULT_CONFIG),NQ:structuredClone(DEFAULT_CONFIG),BTC:structuredClone(DEFAULT_CONFIG)};
try{const saved=JSON.parse(localStorage.getItem(configKey)||'{}');
 for(const s of symbols)if(saved[s])configs[s]={...structuredClone(DEFAULT_CONFIG),...saved[s],params:{...DEFAULT_CONFIG.params,...(saved[s].params||{})}};}catch{}
// 「到價提醒」策略用戶 2026-12-20 移除（用不到、與警示重複）：
// 舊裝置已存 price_alert 一律切回 MA 碰線並清除目標價，不再觸發到價提醒。
for(const s of symbols){if(configs[s].type!=='time_script')configs[s].type='sma_touch';configs[s].target=null;}
function saveConfigs(){try{localStorage.setItem(configKey,JSON.stringify(configs))}catch{}}
saveConfigs();
function syncControls(s){const c=configs[s];$(`type-${s}`).value=c.type;$(`dir-${s}`).value=c.direction;
 $(`enabled-${s}`).checked=c.enabled!==false;$(`touch-${s}`).value=c.params.touch;
 $(`reject-${s}`).value=c.params.reject;$(`invalidate-${s}`).value=c.params.invalidate;
 if(c.target!=null)$(`target-${s}`).value=c.target;$(`when-${s}`).value=c.when||'above';
 const isPrice=c.type==='price_alert',isTime=c.type==='time_script';
 $(`card-${s}`).classList.toggle('mode-time',isTime);
 $(`timeScript-${s}`)?.classList.toggle('hidden',!isTime); // 公開版無時間劇本區塊，元素不存在時跳過
 $(`paramsWrap-${s}`).classList.add('hidden'); // 參數可調先隱藏，內部仍用預設 30/50/100（或已存設定）
 $(`dirWrap-${s}`).classList.toggle('hidden',isPrice||isTime);
 $(`targetWrap-${s}`).classList.toggle('hidden',!isPrice);
 $(`checksTitle-${s}`).textContent=isPrice?'⚙ 三關卡（均線位置）'
  :c.direction==='long'?'⚙ 三關卡（假跌破做多）':'⚙ 三關卡（假突破做空）';
 // 三關卡說明文字與判斷完全鏡像：做空看線下/上穿/跌破，做多看線上/下穿/突破。
 const long=c.direction==='long'&&!isPrice;
 $(`checkHead2-${s}`).textContent=long?'② 下穿確認':'② 上穿確認';
 $(`checkHead3-${s}`).textContent=long?'③ 假跌破條件':'③ 假突破條件';
 $(`checkText1-${s}`).innerHTML=long?'價格在<strong>均線上方</strong>':'價格在<strong>均線下方</strong>';
 $(`checkText2-${s}`).innerHTML=long?'近 24 根<br>下穿均線':'近 24 根<br>上穿均線';
 $(`checkText3-${s}`).innerHTML=long?'近 12 根突破<br>近 6 根接近均線':'近 12 根跌破<br>近 6 根接近均線';}
function bindControls(s){const onChange=()=>{const c=configs[s];
  c.type=$(`type-${s}`).value;c.direction=$(`dir-${s}`).value;c.enabled=$(`enabled-${s}`).checked;
  c.params={touch:Number($(`touch-${s}`).value)||30,reject:Number($(`reject-${s}`).value)||50,
   invalidate:Number($(`invalidate-${s}`).value)||100};
  const tv=Number($(`target-${s}`).value);c.target=Number.isFinite(tv)&&tv>0?tv:null;
  c.when=$(`when-${s}`).value;saveConfigs();syncControls(s);syncPushSettings([s]);
  states[s]=freshState();saveState(s,states[s]);refreshAll();};
 for(const id of ['type','dir','enabled','touch','reject','invalidate','target','when'])
  $(`${id}-${s}`).addEventListener('change',onChange);}
for(const s of symbols){syncControls(s);bindControls(s);}
// 預警價位提醒用戶 2026-12-20 關閉（與警示提醒重複）；改 true 可重新開啟。
const WARN_PRICE_ENABLED=false;
// 預警價位 TXF／NQ 各一個欄位：儲存時依該商品現價決定方向
// （在上方=漲到提醒、在下方=跌到提醒），清空欄位儲存可取消該商品預警。
// 舊版單一 sma266_warn 自動搬到 TXF，不遺失已設定的台指預警價。
const freshWarn=()=>({price:null,dir:'above',acked:false,lastNotify:null,armed:true});
let warns={TXF:freshWarn(),NQ:freshWarn(),BTC:freshWarn()}; // 公開版預警價預設空白
try{const old=JSON.parse(localStorage.getItem('sma266_warn')||'null');
 if(old&&Number.isFinite(Number(old.price)))warns.TXF={...warns.TXF,...old};
 const saved=JSON.parse(localStorage.getItem('sma266_warns')||'{}');
 for(const sym of symbols)if(saved[sym])warns[sym]={...freshWarn(),...saved[sym]};}catch{}
function saveWarns(){try{localStorage.setItem('sma266_warns',JSON.stringify(warns));
 localStorage.setItem('sma266_warn',JSON.stringify(warns.TXF))}catch{}}
for(const sym of symbols){
 $(`warnPrice-${sym}`).value=warns[sym].price??'';
 $(`saveWarn-${sym}`).addEventListener('click',()=>{
  const raw=$(`warnPrice-${sym}`).value.trim(),v=Number(raw),w=warns[sym];
  if(raw===''||!Number.isFinite(v)||v<=0){Object.assign(w,freshWarn());}
  else{w.price=v;w.dir=latest[sym]&&v<latest[sym].price?'below':'above';
   w.acked=false;w.armed=true;w.lastNotify=null;}
  saveWarns();syncPushSettings([sym]);refreshAll();});}
function renderWarn(sym,data,trading=true){if(!WARN_PRICE_ENABLED)return;const el=$(`warnRow-${sym}`);if(!el)return;
 const w=warns[sym];
 if(!Number.isFinite(w.price)){el.innerHTML='<span>尚未設定</span><b>—</b>';return}
 const cur=data.price,d=w.price-cur,hit=w.dir==='below'?cur<=w.price:cur>=w.price;
 el.innerHTML=`<span>${w.dir==='below'?'跌到':'漲到'} ${fmt(w.price)} 提醒</span><b>${hit?'已到價':`距離 ${fmt(Math.abs(d))} 點`}</b>`;
 if(!trading)return;
 if(!hit){if(!w.armed){w.armed=true;w.acked=false;saveWarns()}return}
 const now=Date.now();
 if(w.armed){
  w.armed=false;w.lastNotify=now;saveWarns();playTone();
  $('alert').classList.remove('hidden');
  $('alertTitle').textContent=sym==='NQ'?'⚠ 那指預警價位到達':sym==='BTC'?'⚠ 比特幣預警價位到達':'⚠ 台指期預警價位到達';
  $('alertText').textContent=`${sym}｜現價 ${fmt(cur)}｜預警價 ${fmt(w.price)}${sym==='NQ'?'｜延遲約10分鐘，請用即時行情確認':''}｜請自行確認行情與風險`;
  $('alert').dataset.symbol=sym;}}
let adam={a:36033,b:42043};try{adam={...adam,...JSON.parse(localStorage.getItem('sma266_adam')||'{}')}}catch{}
$('adamA').value=adam.a;$('adamB').value=adam.b;
$('saveAdam').addEventListener('click',()=>{const a=Number($('adamA').value),b=Number($('adamB').value);
 if(Number.isFinite(a)&&Number.isFinite(b)&&a>0&&b>0&&a!==b){adam={a,b};
  try{localStorage.setItem('sma266_adam',JSON.stringify(adam))}catch{} refreshAll();}});
function levelRow(label,price,cur,note='',unit='點'){const d=price-cur;
 const tag=Math.abs(d)<(unit==='美元'?price*0.002:100)?'接近':d>0?'上方':'下方';
 return `<div><span>${label} ${fmt(price)}${note}</span><b>${tag} ${fmt(Math.abs(d))} ${unit}</b></div>`}
// 兩條線邊界（壓力/支撐）：關鍵價位列與 K 線圖標線共用同一結果，
// 以合約+報價時間+現價快取，避免每分鐘重算兩次。
const boundaryCache={};
function boundaryFor(sym,data){if(!Array.isArray(data?.barTimes))return null;
 const key=`${sym}|${data.contract||''}|${data.quoteTime}|${data.price}`;
 if(boundaryCache[sym]?.key===key)return boundaryCache[sym].bnd;
 const bnd=boundaryLevels(data.closes,data.barTimes,
  {offsetHours:sym==='NQ'?chicagoOffset():8,dayStartHour:sym==='TXF'?15:sym==='BTC'?0:17,price:data.price,
   highs:data.barHighs,lows:data.barLows,opens:data.barOpens});
 boundaryCache[sym]={key,bnd};return bnd}
const tsCache={};
// BTC 專用濾網（v85）：1H/4H 支撐壓力區，快取方式比照 boundaryFor。
const zonesCache={};
function zonesFor(sym,data){if(sym!=='BTC'||!Array.isArray(data?.barTimes))return null;
 const key=`BTC|${data.contract||''}|${data.quoteTime}|${data.price}`;
 if(zonesCache.BTC?.key===key)return zonesCache.BTC.zones;
 const zones=srZones(data.closes,data.barTimes,
  {price:data.price,highs:data.barHighs,lows:data.barLows,opens:data.barOpens});
 zonesCache.BTC={key,zones};return zones}
function scriptFor(sym,data){const now=new Date();
 const ts=timeScript(data?.closes||[],data?.barTimes||[],
  {price:data?.price,now,highs:data?.barHighs,lows:data?.barLows,opens:data?.barOpens,
   offsetHours:sym==='NQ'?chicagoOffset():8,sessionOpenMins:sym==='TXF'?525:sym==='BTC'?0:1020,dayStartHour:sym==='TXF'?15:sym==='BTC'?0:17});
 if(sym==='BTC')annotateBtcTimeScript(ts,zonesFor(sym,data));
 tsCache[sym]=ts;return ts}
function renderTimeScript(sym,data){const el=$(`timeScriptBody-${sym}`);if(!el)return null;
 const ts=scriptFor(sym,data),kz=ts.killZone;
 const hm=m=>`${String(Math.floor(m/60)%24).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`;
 const row=(a,b)=>`<div><span>${a}</span><b>${b}</b></div>`;
 let html=row('時段',kz.current?`${kz.current.name} KillZone ${hm(kz.current.start)}–${hm(kz.current.end)} 進行中（剩 ${kz.current.remainMin} 分）`
   :kz.asia?`亞盤吸籌中，下一 ${kz.next.name} ${hm(kz.next.start)}（${kz.next.inMin} 分後）`
   :`下一 ${kz.next.name} KillZone ${hm(kz.next.start)}（${kz.next.inMin} 分後）`);
 html+=row('PO3 階段',ts.po3);
 html+=ts.dayOpen?row('日開盤',`${fmt(Math.round(ts.dayOpen.price))}｜現價${ts.dayOpen.zone}${ts.dayOpen.diff!=null?` ${ts.dayOpen.diff>=0?'+':''}${fmt(Math.round(ts.dayOpen.diff))} 點`:''}`)
   :row('日開盤','—');
 if(ts.asiaBox){const sw=ts.sweep;
  html+=row('亞盤框',`高 ${fmt(Math.round(ts.asiaBox.high))}／低 ${fmt(Math.round(ts.asiaBox.low))}`);
  let swTxt=sw?`${sw.side==='low'?'掃框低收回':'掃框高收回'} ${new Date(sw.time).toLocaleTimeString('zh-TW',{timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})} ✓`:'尚未掃損';
  if(sym==='BTC'&&sw?.zoneFilter)swTxt+=`｜${zoneFilterText(sw.zoneFilter)}`; // v85 BTC 濾網（台指/那指不加）
  html+=row('掃損',swTxt);}
 else html+=row('亞盤框','資料不足');
 const leg=ts.secondLeg;
 if(leg){let txt=leg.label;
  if(leg.formed)txt+=`｜進場參考 ${fmt(Math.round(leg.entryRef))}｜停損 ${fmt(Math.round(leg.stopRef))}｜目標框${leg.direction==='long'?'高':'低'} ${fmt(Math.round(leg.boxTarget))}${leg.flipTarget?`／翻亞當近 ${fmt(Math.round(leg.flipTarget))}`:''}`;
  if(sym==='BTC'&&leg.formed){if(leg.zoneFilter)txt+=`｜${zoneFilterText(leg.zoneFilter)}`;if(leg.entryHint)txt+=`｜${entryHintText(leg.entryHint)}`;}
  html+=row('第二隻腳',txt);}
 const fv=ts.fvg;
 if(fv){let txt=fv.label;
  if(fv.formed)txt+=`｜區 ${fmt(Math.round(fv.low))}–${fmt(Math.round(fv.high))}｜進場參考 ${fmt(Math.round(fv.entryRef))}｜停損 ${fmt(Math.round(fv.stopRef))}${fv.boxTarget?`｜目標框${fv.direction==='long'?'高':'低'} ${fmt(Math.round(fv.boxTarget))}`:''}${fv.flipTarget?`／翻亞當近 ${fmt(Math.round(fv.flipTarget))}`:''}`;
  else if(fv.low!=null)txt+=`｜區 ${fmt(Math.round(fv.low))}–${fmt(Math.round(fv.high))}`;
  if(sym==='BTC'&&fv.formed){if(fv.zoneFilter)txt+=`｜${zoneFilterText(fv.zoneFilter)}`;if(fv.entryHint)txt+=`｜${entryHintText(fv.entryHint)}`;}
  html+=row('FVG反轉',txt);}
 html+=ts.ema?row('EMA20/60',`${fmt(Math.round(ts.ema.e20))}／${fmt(Math.round(ts.ema.e60))}｜${ts.ema.align}`)
   :row('EMA20/60','資料不足');
 el.innerHTML=html;return ts}
function renderAutoLevels(sym,data,calc){const el=$(`autoLevels-${sym}`);if(!el||!Array.isArray(data.closes))return;
 // 只顯示：上方最近壓力、下方最近支撐、翻亞當滿足（15分/60分），避免資訊過載。
 // 2026-12-20 用戶指示刪除 15/60分/日線大根K亞當列，只留翻亞當一套。
 // 翻亞當目標用用戶公式：翻點K收盤 − 前波低/高點 + 翻點K開盤，
 // 近/遠兩階（小/大亞當）：同一翻點K、近前波峰值與更遠波段峰值各一階。
 const cur=data.price,sw=swingLevels(data.closes.slice(-532)),long=configs[sym].direction==='long';
 const flips=Array.isArray(data.barTimes)?flipAdams(data.closes,data.barTimes,
  {long,offsetHours:sym==='NQ'?chicagoOffset():8,dayStartHour:sym==='TXF'?15:sym==='BTC'?0:17,price:cur,
   highs:data.barHighs,lows:data.barLows,opens:data.barOpens}):[];
 const cand=[];
 if(calc){const sign=long?-1:1;
  cand.push({label:'MA碰線',price:Math.round(calc.sma-sign*(sym==='BTC'?btcStrategyParams(calc.sma).touch:30))});}
 if(sw){cand.push({label:'波段高',price:sw.hi},{label:'波段低',price:sw.lo});
  for(const f of sw.fibs)cand.push({label:`波段 ${(f.ratio*100).toFixed(1)}%`,price:f.price});}
 for(const f of flips)for(const t of f.tiers)
  cand.push({label:`翻亞當${f.label}${t.tier==='far'?'遠':'近'}`,price:Math.round(t.target)});
 const above=cand.filter(c=>c.price>cur).sort((x,y)=>x.price-y.price)[0];
 const below=cand.filter(c=>c.price<=cur).sort((x,y)=>y.price-x.price)[0];
 // 兩條線邊界優先：壓力=上方乾淨邊界、支撐=下方乾淨邊界，
 // 找不到合格邊界才 fallback 上面舊候選。
 const bnd=boundaryFor(sym,data);
 const res=bnd?.resistance?{label:`${bnd.resistance.label}・碰${bnd.resistance.touches}次`,price:Math.round(bnd.resistance.price)}:above;
 const sup=bnd?.support?{label:`${bnd.support.label}・碰${bnd.support.touches}次`,price:Math.round(bnd.support.price)}:below;
 let html='';
 html+=res?levelRow(`壓力・${res.label}`,res.price,cur,'',unitOf(sym)):'<div><span>壓力</span><b>—</b></div>';
 html+=sup?levelRow(`支撐・${sup.label}`,sup.price,cur,'',unitOf(sym)):'<div><span>支撐</span><b>—</b></div>';
 const adamFmt=v=>fmt(Math.round(v));
 const flipTime=t=>new Date(t).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 for(const a of flips){const tierName=t=>t.tier==='far'?'遠':'近';
  html+=`<div><span>翻亞當 ${a.label}${a.type==='relay'?'中繼':''} ${a.tiers.map(t=>`${tierName(t)}${adamFmt(t.target)}${t.satisfied?'✓':''}`).join('・')}${a.big?`・大波${adamFmt(a.big.target)}${a.big.satisfied?'✓':''}`:''}</span><b>進度 ${a.tiers.map(t=>t.satisfied?'已滿足':`${t.progress.toFixed(0)}%`).join('・')}${a.big?`・${a.big.satisfied?'已滿足':`${a.big.progress.toFixed(0)}%`}`:''}</b></div>`;
  // v72 雛形：近/遠/大波三階進度條，八成刻度線（出一留一警覺點），已滿足打勾變色。
  const bar=(name,t)=>{const pct=t.satisfied?100:Math.max(0,Math.min(100,t.progress));
   return `<div class="adam-bar"><span class="adam-bar-name">${name} ${adamFmt(t.target)}</span><span class="adam-track"><i class="${t.satisfied?'done':pct>=80?'near80':''}" style="width:${pct.toFixed(0)}%"></i><em class="adam-80"></em></span><b class="${t.satisfied?'done':''}">${t.satisfied?'✓ 已滿足':`${t.progress.toFixed(0)}%`}</b></div>`};
  html+=`<div class="adam-bars">${a.tiers.map(t=>bar(tierName(t),t)).join('')}${a.big?bar('大波',a.big):''}</div>`;}

 const overlaps=adamOverlap(flips.flatMap(a=>a.tiers.map(t=>({label:`${a.label}${t.tier==='far'?'遠':'近'}`,target:t.target}))));
 if(overlaps.length)html+=`<div><span>⚠ 滿足區重疊 ${overlaps.map(o=>`${o.a.label}≈${o.b.label}`).join('、')}</span><b>出一留一</b></div>`;
 // Pivot 通道收縮判斷（非進出場策略）：今日 S1→R1 距離小於昨日與前日，
 // 今日行情多半走出去，目標看 R2（做多）/S2（做空）。
 const px=Array.isArray(data.barTimes)?pivotExpansion(data.closes,data.barTimes,sym==='NQ'?chicagoOffset():8,sym==='TXF'?15:sym==='BTC'?0:17):null;
 if(px)html+=`<div><span>Pivot收縮 ${px.expands?'✅':'❌'}</span><b>${px.expands?(long?`通道上緣 ${fmt(Math.round(px.today.r2))}`:`通道下緣 ${fmt(Math.round(px.today.s2))}`):'未收縮'}</b></div>`;
 el.innerHTML=html;
 const alert80=flips.flatMap(a=>a.tiers.map(t=>({...t,label:a.label+(a.type==='relay'?'中繼':'')})))
  .find(t=>t.nearSatisfied&&!t.satisfied);
 const smartEl=$(`smartText-${sym}`);
 if(smartEl&&(alert80||overlaps.length)){
  const extra=alert80?`｜${alert80.label}${alert80.tier==='far'?'遠':'近'}翻亞當八成 ${adamFmt(alert80.target)}，出一留一`
   :'｜滿足區重疊，出一留一';
  if(!smartEl.textContent.includes('翻亞當八成')&&!smartEl.textContent.includes('滿足區重疊'))
   smartEl.textContent+=extra;
 }
}
function playTone(){if(!$('sound').checked)return;try{audioCtx??=new(window.AudioContext||window.webkitAudioContext)();const o=audioCtx.createOscillator(),g=audioCtx.createGain();o.type='sine';o.frequency.value=880;g.gain.value=.12;o.connect(g);g.connect(audioCtx.destination);o.start();o.stop(audioCtx.currentTime+.22)}catch{}}
function notify(s,r){if(['near_warning','short_signal','long_signal','price_signal','stop_near','stop_broken','signal_runaway'].includes(r.event)){playTone();
 $('alert').classList.remove('hidden');
 $('alertTitle').textContent=r.event==='long_signal'?'⚠ 做多訊號出現':r.event==='short_signal'?'⚠ 做空訊號出現'
  :r.event==='near_warning'?'提早留意，先準備':r.event==='stop_broken'?'⚠ 到達參考停損'
  :r.event==='stop_near'?'⚠ 接近參考停損':r.event==='signal_runaway'?'訊號已跑遠，不要追':'⚠ 提醒觸發';
 if(s==='BTC'&&r.zoneFilter)$('alertTitle').textContent+=(r.zoneFilter.pass?'（濾網✅）':'（觀察級）'); // v85 BTC 濾網標示
 $('alertText').textContent=`${s}｜${r.signalType||r.reason||'提醒觸發'}${r.reason&&r.signalType?`｜${r.reason}`:''}${r.stopRef!=null?`｜參考停損 ${fmt(r.stopRef)}`:''}｜請自行確認行情與風險`;
 $('alert').dataset.symbol=s}}
function renderError(s,msg){$(`status-${s}`).textContent='資料錯誤';$(`market-${s}`).textContent='資料錯誤';$(`reason-${s}`).textContent=msg||'資料取得失敗，本次不判斷訊號。';}
function calcSeries(closes){const out=[];let sum=0;for(let i=0;i<closes.length;i++){sum+=Number(closes[i]);if(i>=266)sum-=Number(closes[i-266]);if(i>=265){const sma=sum/266;out.push({index:i,price:Number(closes[i]),sma,diff:Number(closes[i])-sma})}}return out}
function getChecks(series,direction='short'){const sign=direction==='long'?-1:1;
 const ds=series.map(d=>sign*d.diff),last=ds.at(-1);
 const upWindow=ds.slice(-24);let crossedUp=false;for(let i=1;i<upWindow.length;i++){if(upWindow[i-1]<=0&&upWindow[i]>0)crossedUp=true}
 const downWindow=ds.slice(-12);let crossedDown=false;for(let i=1;i<downWindow.length;i++){if(downWindow[i-1]>0&&downWindow[i]<=0)crossedDown=true}
 const near=ds.slice(-6);const approaching=near.length===6&&Math.abs(near.at(-1))<Math.abs(near[0]);
 return [last<0,crossedUp,crossedDown&&approaching];}
function tinyDiagram(s,index,series){const count=index===0?12:index===1?24:12;
 const data=series.slice(-count); // 縮圖照實際行情畫，不鏡像
 if(data.length<3)return '<span class="tiny-empty">資料不足</span>';const w=180,h=62,p=7;const vals=data.map(d=>d.diff),max=Math.max(...vals,0),min=Math.min(...vals,0),span=Math.max(max-min,1),x=i=>p+i*(w-p*2)/(data.length-1),y=v=>p+(max-v)*(h-p*2)/span,zero=y(0);let bars='';for(let i=1;i<data.length;i++){const d=data[i],prev=data[i-1],xx=x(i),yy=y(d.diff),py=y(prev.diff);bars+=`<line x1="${xx}" y1="${Math.min(yy,py)}" x2="${xx}" y2="${Math.max(yy,py)}" class="${d.price>=prev.price?'mini-up':'mini-down'}" stroke-width="5" stroke-linecap="round"/>`}
 return `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true"><line x1="${p}" y1="${zero}" x2="${w-p}" y2="${zero}" class="mini-ma"/>${bars}<circle cx="${x(data.length-1)}" cy="${y(data.at(-1).diff)}" r="3.5" class="mini-last"/></svg>`}
function rollingSma(closes,period=266){const out=[];let sum=0;for(let i=0;i<closes.length;i++){sum+=Number(closes[i]);if(i>=period)sum-=Number(closes[i-period]);if(i>=period-1)out.push(sum/period)}return out}
function chicagoOffset(){try{const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(new Date());const o={};for(const p of parts)o[p.type]=p.value;const asUtc=Date.UTC(+o.year,+o.month-1,+o.day,+o.hour%24,+o.minute,+o.second);return Math.round((asUtc-Date.now())/3600000)}catch{return -6}}
function pivotsFor(s,data){return s==='TXF'?pivotLevels(data.closes,data.barTimes,8,15):s==='BTC'?pivotLevels(data.closes,data.barTimes,8,0):pivotLevels(data.closes,data.barTimes,chicagoOffset(),17)}
function timeAxisTicks(barTimes,count,x,h,B){
 // 每 6 小時一個時間軸刻度，皆以台灣時間（Asia/Taipei）標示：00/06/12/18 時。
 // 休盤時段沒有該時刻的 K 棒時，刻度落在邊界後第一根 K 棒（圖面以 K 棒序號為 x 軸，休盤被壓縮）。
 if(!Array.isArray(barTimes)||barTimes.length<count)return'';
 const times=barTimes.slice(-count).map(t=>new Date(t).getTime());
 if(times.some(t=>!Number.isFinite(t)))return'';
 const fmt=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
 const parts=t=>{const o={};for(const q of fmt.formatToParts(new Date(t)))o[q.type]=q.value;return o};
 const SIX=6*3600000,OFF=8*3600000;
 let boundary=Math.ceil((times[0]+OFF)/SIX)*SIX-OFF;
 let out='',lastLabelX=-999;
 for(;boundary<=times[times.length-1];boundary+=SIX){
  const i=times.findIndex(t=>t>=boundary);
  if(i<0)continue;
  const xx=x(i),o=parts(boundary),hour=+o.hour%24;
  out+=`<line x1="${xx}" y1="18" x2="${xx}" y2="${h-B}" class="time-gridline"/><line x1="${xx}" y1="${h-B}" x2="${xx}" y2="${h-B+6}" class="time-tick"/>`;
  if(xx-lastLabelX>=92){ // 標籤太擠時只畫刻度線，避免重疊
   const anchor=xx<70?'start':xx>760?'end':'middle';
   const label=`${String(hour).padStart(2,'0')}:00`;
   out+=`<text x="${xx}" y="${h-8}" text-anchor="${anchor}" class="time-label">${label}</text>`;
   lastLabelX=xx;
  }
 }
 return out;
}
function tsLines(ts,min,max,y,h,B,w,R,step){if(!ts)return'';
 // v81：標籤改放左側並做防重疊排版——原右側標籤（亞盤框高／日開盤／FVG 區間）
 // 價位接近時全擠在現價泡泡旁互相重疊，手機上看不清楚（用戶 2026-12-21 截圖）。
 // 作法：線照舊畫；標籤統一收集後依 y 排序、最小間距 17 強制錯開、整體夾回圖內，
 // 文字放左側（x=14）避開右側現價泡泡；FVG 標籤跟著區帶起點但同樣參與錯開。
 const lineItems=[];
 const addLine=(price,label,cls)=>{if(!Number.isFinite(price))return;
  const clamped=price<min||price>max,yy=clamped?(price>max?30:h-B-4):y(price);
  lineItems.push({price,label,cls,yy,ly:price>max?26:Math.min(h-B-4,yy+17)})};
 addLine(ts.dayOpen?.price,'日開盤','ts-dayopen');
 addLine(ts.asiaBox?.high,'亞盤框高','ts-box');
 addLine(ts.asiaBox?.low,'亞盤框低','ts-box');
 const linesSvg=lineItems.map(o=>`<line x1="10" y1="${o.yy}" x2="${w-R}" y2="${o.yy}" class="${o.cls}"/>`).join('');
 const labels=lineItems.map(o=>({y:o.ly,x:14,anchor:'start',text:`${o.label} ${fmt(Math.round(o.price))}${o.price<min?' ↓':o.price>max?' ↑':''}`,cls:`${o.cls}-label`}));
 // FVG 區帶：自形成根畫到右緣，做多綠、做空紅半透明；超出縱軸夾圖邊不撐範圍
 // v82：FVG 標籤若從區帶起點往右寫會超出圖右緣被裁（用戶 2026-12-21 v81 截圖），
 // 先估文字寬，塞不下就改右對齊收在圖內；防重疊錯開超過 42 的 FVG 標籤寧可不寫
 // （區帶還在、數值在 FVG 面板行有），不要把標籤推到離區帶很遠的位置誤導。
 const bands=(ts.fvgZones||[]).map(z=>{
  const yTop=Math.max(18,Math.min(h-B,y(Math.min(z.high,max)))),yBot=Math.max(18,Math.min(h-B,y(Math.max(z.low,min))));
  if(yBot-yTop<1)return'';
  const x0=step?Math.max(10,w-R-z.barsAgo*step):10;
  const cls=z.direction==='long'?'ts-fvg-long':'ts-fvg-short';
  const text=`FVG ${fmt(Math.round(z.low))}–${fmt(Math.round(z.high))}`;
  const estW=text.length*8.2;
  const fit=x0+4+estW<=w-R-2;
  labels.push({y:Math.max(28,yTop+14),wantY:Math.max(28,yTop+14),fvg:true,x:fit?x0+4:w-R-4,anchor:fit?'start':'end',text,cls:`${cls}-label`});
  return `<rect x="${x0}" y="${yTop}" width="${Math.max(0,w-R-x0)}" height="${yBot-yTop}" class="${cls}"/>`}).join('');
 labels.sort((a,b)=>a.y-b.y);
 for(let i=1;i<labels.length;i++){if(labels[i].y<labels[i-1].y+17)labels[i].y=labels[i-1].y+17}
 if(labels.length){const over=labels[labels.length-1].y-(h-B-2);if(over>0)labels.forEach(l=>l.y-=over);
  if(labels[0].y<26)labels.forEach(l=>l.y+=26-labels[0].y)}
 const labelsSvg=labels.filter(l=>!l.fvg||Math.abs(l.y-l.wantY)<=42)
  .map(l=>`<text x="${l.x}" y="${l.y}" text-anchor="${l.anchor}" class="${l.cls}">${l.text}</text>`).join('');
 return bands+linesSvg+labelsSvg}
function renderChart(s,closes,sma,price,piv,barTimes,bnd,ts=null,optBand=null){const all=closes.slice(-532).map(Number),vals=all.slice(-266),smas=rollingSma(all).slice(-266),L=10,R=68,T=18,B=42;
 // v74：桌面變形原因——viewBox 原固定 920x264 且 preserveAspectRatio=none，桌面 CSS 寬=半欄寬、高固定 300/340，
 // 長寬比與 viewBox 不一致造成非等比拉伸（K棒/文字/圓圈變形）；手機高 auto 等比縮放故正常。
 // 修法限 >=1024px：依容器實際寬高重算 viewBox（1:1），K棒寬隨欄寬走；<1024px 維持原 920x264 完全不動。
 let w=920,h=264;
 if(window.innerWidth>=1024){const box=$(`chart-${s}`);
  w=Math.max(480,Math.round(box?.clientWidth||880));
  h=document.body.classList.contains('compact')?Math.max(180,Math.round(box?.clientHeight||300)):(window.innerWidth>=1600?340:300);}
 // v73：縱軸只以近期K棒+MA+現價為主範圍（適度留白），邊界與 Pivot R1/S1 不再撐大縱軸，
 // 避免K棒被壓扁；範圍內畫實際位置，範圍外夾圖邊標箭頭、保留標籤。
 const lo=Math.min(...vals,...smas,price),hi=Math.max(...vals,...smas,price);
 const pad=Math.max((hi-lo)*.08,1),min=lo-pad,max=hi+pad;
 const bndLines=[];
 for(const [kind,b] of [['resistance',bnd?.resistance],['support',bnd?.support]]){
  if(!b||!Number.isFinite(b.price))continue;
  bndLines.push({kind,price:b.price,clamped:b.price<min||b.price>max});}
 const x=i=>L+i*(w-L-R)/(vals.length-1),y=v=>T+(max-v)*(h-T-B)/(max-min);
 const clampY=v=>Math.max(T+2,Math.min(h-B-2,y(v)));
 let pivSvg='';
 if(piv&&Number.isFinite(piv.r1)&&Number.isFinite(piv.s1)){
  const r1y=clampY(piv.r1),s1y=clampY(piv.s1);
  const r1Label=piv.r1>max?'R1 ↑':piv.r1<min?'R1 ↓':'R1';
  const s1Label=piv.s1>max?'S1 ↑':piv.s1<min?'S1 ↓':'S1';
  pivSvg=`<rect x="${L}" y="${r1y}" width="${w-L-R}" height="${Math.max(0,s1y-r1y)}" class="pivot-band"/><line x1="${L}" y1="${r1y}" x2="${w-R}" y2="${r1y}" class="pivot-r"/><line x1="${L}" y1="${s1y}" x2="${w-R}" y2="${s1y}" class="pivot-s"/><text x="${L+4}" y="${Math.max(13,r1y-6)}" class="pivot-label-r">${r1Label}</text><text x="${L+4}" y="${Math.min(h-6,s1y+16)}" class="pivot-label-s">${s1Label}</text>`;}
 // v88 預期區間帶：最新掛牌週選的掛牌跨式＝市場預期波動，掛牌台指價 ±跨式，
 // 只疊在台指圖上，超出縱軸夾圖邊標箭頭（比照 Pivot/邊界作法，不撐大範圍）。
 let bandSvg='';
 if(optBand&&Number.isFinite(optBand.high)&&Number.isFinite(optBand.low)){
  const hy=clampY(optBand.high),ly=clampY(optBand.low);
  const hLabel=optBand.high>max?'預期上緣 ↑':optBand.high<min?'預期上緣 ↓':'預期上緣';
  const lLabel=optBand.low>max?'預期下緣 ↑':optBand.low<min?'預期下緣 ↓':'預期下緣';
  bandSvg=`<rect x="${L}" y="${hy}" width="${w-L-R}" height="${Math.max(0,ly-hy)}" class="opt-band-fill"/><line x1="${L}" y1="${hy}" x2="${w-R}" y2="${hy}" class="opt-band"/><line x1="${L}" y1="${ly}" x2="${w-R}" y2="${ly}" class="opt-band"/><text x="${L+4}" y="${Math.max(13,hy-6)}" class="opt-band-label">${hLabel}</text><text x="${L+4}" y="${Math.min(h-6,ly+16)}" class="opt-band-label">${lLabel}</text>`;}
 let candles='';const cw=Math.max(1.2,Math.min(5,(w-L-R)/(vals.length-1)*.68));for(let i=1;i<vals.length;i++){const a=vals[i-1],b=vals[i],up=b>=a,yy=Math.min(y(a),y(b)),hh=Math.max(1.4,Math.abs(y(a)-y(b)));candles+=`<rect x="${x(i)-cw/2}" y="${yy}" width="${cw}" height="${hh}" rx=".5" class="${up?'candle-up':'candle-down'}"/>`}
 const smaOffset=vals.length-smas.length;const smaPoints=smas.map((v,i)=>`${x(i+smaOffset)},${y(v)}`).join(' '),smaY=y(sma),py=y(price),cx=w-R+3;const svg=`<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="近期五分鐘K，綠色上漲紅色下跌，黃色為逐根計算的MA，白心藍光圈為現價"><defs><filter id="glow-${s}"><feGaussianBlur stdDeviation="5" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs><line x1="${L}" y1="${T+10}" x2="${w-R}" y2="${T+10}" class="gridline"/><line x1="${L}" y1="${h/2}" x2="${w-R}" y2="${h/2}" class="gridline"/><line x1="${L}" y1="${h-B}" x2="${w-R}" y2="${h-B}" class="gridline"/>${pivSvg}${bandSvg}${bndLines.map(bl=>{const yy=bl.clamped?(bl.price>max?T+12:h-B-4):y(bl.price);
   const label=`${bl.kind==='resistance'?'壓力':'支撐'} ${fmt(Math.round(bl.price))}${bl.clamped?(bl.price>max?' ↑':' ↓'):''}`;
   const ly=bl.kind==='resistance'?Math.max(13,yy-6):Math.min(h-B-4,yy+16);
   return `<line x1="${L}" y1="${yy}" x2="${w-R}" y2="${yy}" class="bnd-${bl.kind}"/><text x="${w-R-4}" y="${ly}" text-anchor="end" class="bnd-label-${bl.kind}">${label}</text>`}).join('')}${tsLines(ts,min,max,y,h,B,w,R,(w-L-R)/(vals.length-1))}${timeAxisTicks(barTimes,vals.length,x,h,B)}${candles}<polyline points="${smaPoints}" class="smaline" fill="none" stroke-linecap="round" stroke-linejoin="round"/><line x1="${w-R}" y1="${py}" x2="${cx-8}" y2="${py}" class="price-guide"/><circle cx="${cx}" cy="${py}" r="13" class="price-halo" filter="url(#glow-${s})"/><circle cx="${cx}" cy="${py}" r="6" class="price-core"/><rect x="${w-R+10}" y="${Math.max(5,py-12)}" width="58" height="24" rx="8" class="price-pill"/><text x="${w-R+39}" y="${Math.max(21,py+4)}" text-anchor="middle" class="pill-text">${fmt(price)}</text><text x="${L+4}" y="${Math.max(13,smaY-8)}" class="sma-label">MA ${fmt(sma)}</text></svg>`;$(`chart-${s}`).innerHTML=svg}
function renderInsights(s,closes,calc,series,price){const sample=closes.slice(-532).map(Number),lo=Math.min(...sample),hi=Math.max(...sample),span=Math.max(hi-lo,1),pct=Math.max(0,Math.min(100,(price-lo)/span*100)),offset=(pct-50);$(`low-${s}`).textContent=fmt(lo);$(`high-${s}`).textContent=fmt(hi);$(`rangeMarker-${s}`).style.left=`${pct}%`;$(`rangePosition-${s}`).textContent=`目前位置：${offset>=0?'+':''}${offset.toFixed(0)}%（區間中點為 0%）`;
 const checks=getChecks(series,configs[s].direction);checks.forEach((ok,i)=>{$(`checkIcon${i+1}-${s}`).textContent=ok?'✓':'✕';$(`checkIcon${i+1}-${s}`).className=`check-icon ${ok?'pass':'fail'}`;$(`checkDrawing${i+1}-${s}`).innerHTML=tinyDiagram(s,i,series)})}
function triggerInfo(s,sma,state,price,quoteTime){const c=configs[s],sign=c.direction==='long'?-1:1,P=s==='BTC'?btcStrategyParams(sma):c.params;
 if(c.type==='price_alert'&&c.target!=null)return{target:c.target,label:c.when==='below'?'跌到目標價':'漲到目標價',distance:Math.abs(c.target-price)};
 let off,label;const phase=state.phase==='below'?'waiting':state.phase==='above'?'invalidated':state.phase;
 if(phase==='waiting'){off=-P.touch;label='接近均線・準備'}
 else if(phase==='touch'){const crossed=state.crossTime&&(new Date(quoteTime)-new Date(state.crossTime))/60000<=15;
  off=-(crossed?20:P.reject);label=crossed?(c.direction==='long'?'快速拉回訊號':'快速跌破訊號'):(c.direction==='long'?'碰線不破訊號':'反彈受阻訊號')}
 else if(phase==='signal'){off=-200;label='策略重置'}else{off=-(P.reset??200);label='重新武裝'}
 const target=sma+sign*off;return{target,label,distance:Math.abs(target-price)}}
function render(s,data,calc,result,age,series){const st=states[s];$(`price-${s}`).textContent=fmt(data.price);$(`sma-${s}`).textContent=fmt(calc.sma);const pdiff=data.price-calc.sma;$(`diff-${s}`).textContent=`${pdiff>=0?'+':''}${fmt(pdiff)} ${unitOf(s)}（${pdiff>=0?'線上':'線下'}）`;$(`time-${s}`).textContent=new Date(data.quoteTime).toLocaleTimeString('zh-TW',{hour12:false});
 const dir=configs[s].direction,phase=st.phase==='below'?'waiting':st.phase==='above'?'invalidated':st.phase;
 const names=configs[s].type==='price_alert'
  ?{waiting:'等待到價',touch:'等待到價',signal:'到價提醒',invalidated:'等待到價'}
  :{waiting:dir==='long'?'線上等待':'線下等待',touch:'接近均線・準備',
    signal:dir==='long'?'做多訊號':'做空訊號',invalidated:dir==='long'?'失效／線下等待':'失效／線上等待'};
 const isTime=configs[s].type==='time_script';
 const ts=isTime?renderTimeScript(s,data):null;
 const guide=isTime||configs[s].type==='price_alert'?null:strategyGuidance(st,new Date(data.quoteTime),data.price,calc.sma,effConfig(s,calc.sma));
 $(`status-${s}`).textContent=configs[s].enabled===false?'策略已關閉':age>25?'資料過舊':isTime?ts.po3:guide?.headline||names[phase];$(`market-${s}`).textContent=age>25?'休市／資料過舊':shortMarket(s,data);$(`reason-${s}`).textContent=configs[s].enabled===false?'提醒已關閉，只顯示價格與均線，不判斷訊號。'
  :age>25?'報價超過 25 分鐘，本次不判斷訊號。':isTime?(ts.killZone.current?`${ts.killZone.current.name} KillZone 進行中，剩 ${ts.killZone.current.remainMin} 分鐘`:`下一 ${ts.killZone.next.name} KillZone ${ts.killZone.next.inMin} 分鐘後`):result.reason||guide?.detail||names[phase];
 const t=triggerInfo(s,calc.sma,st,data.price,data.quoteTime);$(`next-${s}`).textContent=`${t.label} ${fmt(t.target)}`;$(`distance-${s}`).textContent=`距離 ${fmt(t.distance)} ${unitOf(s)}`;$(`stop-${s}`).textContent=guide?.stopRef!=null?fmt(guide.stopRef):'—';
 if($(`smartHead-${s}`)){$(`smartHead-${s}`).textContent=guide?`🧠 ${guide.headline}`:'🧠 到價提醒';
  $(`smartText-${s}`).textContent=guide?guide.detail:'到價提醒一次，回另一側重新武裝。';
  const answered=st.acked===true&&st.entered!==null;
  const showPos=phase==='signal'&&configs[s].type!=='price_alert';
  $(`positionActions-${s}`).classList.toggle('hidden',!showPos);
  const ansBtn=$(`posAnswered-${s}`);
  if(ansBtn){const reopen=!!reopenPos[s];
   ansBtn.classList.toggle('hidden',!(showPos&&answered&&!reopen));
   ansBtn.textContent=st.entered===true?'已回覆：已進場 · 更改':'已回覆：未進場 · 更改';
   $(`entered-${s}`).classList.toggle('hidden',answered&&!reopen);
   $(`notEntered-${s}`).classList.toggle('hidden',answered&&!reopen);}
  $(`entered-${s}`).textContent=st.entered===true?'✓ 已進場追蹤中':'我進場了';
  $(`notEntered-${s}`).textContent=st.entered===false?'✓ 未進場':'我沒進場';}renderChart(s,data.closes,calc.sma,data.price,isTime?null:pivotsFor(s,data),data.barTimes,isTime?null:boundaryFor(s,data),ts,s==='TXF'?optBandFor():null);
 if(!isTime){renderInsights(s,data.closes,calc,series,data.price);renderAutoLevels(s,data,calc)}
 renderWarn(s,data,age<=25)}
function sampleKey(s){return `sma266_samples_${s}`}
function mergeSamples(s,data){if(s!=='TXF'||!Array.isArray(data.barTimes))return data;let store={};try{store=JSON.parse(localStorage.getItem(sampleKey(s))||'{}')}catch{}if(store.contract!==data.contract||!store.buckets)store={contract:data.contract,buckets:{}};const bucket=Math.floor(new Date(data.quoteTime).getTime()/300000)*300000;store.buckets[bucket]=data.price;const cutoff=Date.now()-4*864e5;for(const k of Object.keys(store.buckets))if(+k<cutoff)delete store.buckets[k];try{localStorage.setItem(sampleKey(s),JSON.stringify(store))}catch{}if(Array.isArray(data.filledBarTimes)){let filled=0;for(const t of data.filledBarTimes){const idx=data.barTimes.indexOf(t);const v=store.buckets[new Date(t).getTime()];if(idx>=0&&Number.isFinite(v))data.closes[idx]=v;else filled++}data.filledCount=filled}return data}
function setLevelsPlaceholder(s,text){const el=$(`autoLevels-${s}`);if(el)el.innerHTML=`<span>${text}</span><b>—</b>`}
// 補值太多時算出的 SMA 會偏掉（例如夜盤逐筆檔未公布，整段夜盤被同一個價補齊），
// 顯示出來只會誤導，所以只秀即時價、均線與圖表一律不顯示、不判斷訊號。
function renderFilled(s,data,age,filled){$(`price-${s}`).textContent=fmt(data.price);$(`sma-${s}`).textContent='補值中';$(`diff-${s}`).textContent='—';$(`time-${s}`).textContent=new Date(data.quoteTime).toLocaleTimeString('zh-TW',{hour12:false});$(`status-${s}`).textContent='均線補值中';$(`market-${s}`).textContent=shortMarket(s,data);$(`reason-${s}`).textContent=`當盤逐筆檔尚未公布，K 棒裡有 ${filled} 根是補值，算出的均線會偏掉，所以不顯示、不判斷訊號。價格是即時的；均線與進場判斷請以券商即時看盤為準，逐筆檔公布後（約 16:35）網站會自動恢復。`;$(`next-${s}`).textContent='—';$(`distance-${s}`).textContent='—';$(`stop-${s}`).textContent='—';$(`chart-${s}`).innerHTML='<div class="tiny-empty">均線補值中，圖表暫不顯示</div>';$(`low-${s}`).textContent='—';$(`high-${s}`).textContent='—';$(`rangePosition-${s}`).textContent='';for(let i=1;i<=3;i++){$(`checkIcon${i}-${s}`).textContent='—';$(`checkIcon${i}-${s}`).className='check-icon';$(`checkDrawing${i}-${s}`).innerHTML=''}setLevelsPlaceholder(s,'均線補值中，關鍵價位暫不顯示');if(configs[s].type==='time_script')renderTimeScript(s,data);renderWarn(s,data,true)}
function renderPriceOnly(s,data,age,msg){$(`price-${s}`).textContent=fmt(data.price);$(`sma-${s}`).textContent=data.smaStatus==='gap'?'資料缺段':'資料不足';$(`diff-${s}`).textContent='—';$(`time-${s}`).textContent=new Date(data.quoteTime).toLocaleTimeString('zh-TW',{hour12:false});$(`status-${s}`).textContent=data.smaStatus==='gap'?'資料缺段，暫停判斷':'價格已取得';$(`market-${s}`).textContent=shortMarket(s,data);$(`reason-${s}`).textContent=msg||'5分K資料不足，暫不計算 MA、不判斷訊號。';if($(`smartHead-${s}`)){$(`smartHead-${s}`).textContent='🧠 資料防呆';$(`smartText-${s}`).textContent=$(`reason-${s}`).textContent;$(`positionActions-${s}`).classList.add('hidden')}setLevelsPlaceholder(s,data.smaStatus==='gap'?'資料缺段，關鍵價位暫不顯示':'資料不足，關鍵價位暫不顯示');if(configs[s].type==='time_script')renderTimeScript(s,data);renderWarn(s,data,age<=25)}
// 台指期交易時段（台北時間）：週一至週五日盤 08:45-13:45、夜盤 15:00-隔日 05:00。
// 中間休盤不取價：只在休盤開始後抓一次，顯示上一盤收盤的價格、圖表與均線，之後暫停自動更新，開盤自動恢復。
function taipeiPartsNow(){const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());const v=Object.fromEntries(p.map(x=>[x.type,x.value]));return{weekday:v.weekday,mins:Number(v.hour)*60+Number(v.minute)}}
const TXF_HOLIDAYS=new Set(['2026-01-01','2026-02-12','2026-02-13','2026-02-16','2026-02-17','2026-02-18','2026-02-19','2026-02-20','2026-02-27','2026-04-03','2026-04-06','2026-05-01','2026-06-19','2026-07-10','2026-09-25','2026-09-28','2026-10-09','2026-10-23','2026-10-26','2026-12-25','2027-01-01','2027-02-02','2027-02-03','2027-02-04','2027-02-05','2027-02-08','2027-02-09','2027-02-10','2027-03-01','2027-04-05','2027-04-06','2027-04-30','2027-06-09','2027-09-15','2027-09-28','2027-10-11','2027-10-25','2027-12-24','2027-12-31']);
function txfTradingDay(y,m,d){const dow=new Date(Date.UTC(y,m-1,d)).getUTCDay();return dow>=1&&dow<=5&&!TXF_HOLIDAYS.has(`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`)}
function isTxfTrading(){const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());const v=Object.fromEntries(p.map(x=>[x.type,x.value]));const y=+v.year,m=+v.month,d=+v.day,mins=+v.hour*60+(+v.minute);if((mins>=525&&mins<825)||mins>=900)return txfTradingDay(y,m,d);if(mins<300){const pd=new Date(Date.UTC(y,m-1,d)-864e5);return txfTradingDay(pd.getUTCFullYear(),pd.getUTCMonth()+1,pd.getUTCDate())}return false}
function nextOpenText(){const{weekday,mins}=taipeiPartsNow();const wd=['Mon','Tue','Wed','Thu','Fri'].includes(weekday);if(wd&&mins<525)return'今天 08:45';if(wd&&mins>=825&&mins<900)return'今天 15:00';if(weekday==='Sat')return'週一 08:45';if(weekday==='Sun')return'週一 08:45';return'下一盤'}
function renderClosed(s,data){const timeText=new Date(data.quoteTime).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})+'（台北時間）';const filled=data.filledCount||0;
 // v83：那指也走休市畫面（伺服器 smaStatus='closed'）；重開文案分開，那指是 CME 週日 17:00 芝加哥時間重開，不套台指的台北開盤時刻。
 const reopenText=s==='NQ'?'CME 重新開盤':`${nextOpenText()}開盤`;const reopenNote=s==='NQ'?'CME 重新開盤後自動恢復':`${nextOpenText()}（台北時間）開盤後自動恢復`;
 // 休盤不取新價、不判斷訊號，但上一盤的圖表、均線與差距照常顯示，
 // 不能因為沒取價就把昨晚的結果藏起來。補值太多時均線會偏掉，仍不顯示假數字。
 // 換月當天新合約逐筆檔未公布時，K 棒停在前一交易日、與現價差一大段，
 // 這種舊序列也不能拿來配新合約價格顯示（2026-12-16 實例）。
 const lastBar=Array.isArray(data.barTimes)?data.barTimes.at(-1):null;
 const staleSeries=!!lastBar&&(new Date(data.quoteTime)-new Date(lastBar)>90*60000);
 if(Array.isArray(data.closes)&&data.closes.length>=267&&filled<=60&&!staleSeries){const calc=computeSma(data.closes),series=calcSeries(data.closes),pdiff=data.price-calc.sma;
  $(`price-${s}`).textContent=fmt(data.price);$(`sma-${s}`).textContent=fmt(calc.sma);$(`diff-${s}`).textContent=`${pdiff>=0?'+':''}${fmt(pdiff)} 點（${pdiff>=0?'線上':'線下'}）`;$(`time-${s}`).textContent=timeText;$(`delay-${s}`).textContent='休市';$(`status-${s}`).textContent='休市中';$(`market-${s}`).textContent=(data.contract?data.contract+' · ':'')+'休市';
  $(`reason-${s}`).textContent=`休盤不取價；圖表與均線為上一盤收盤。${reopenText}恢復。`;
  const t=triggerInfo(s,calc.sma,states[s],data.price,data.quoteTime);$(`next-${s}`).textContent=`${t.label} ${fmt(t.target)}`;$(`distance-${s}`).textContent=`距離 ${fmt(t.distance)} 點`;$(`stop-${s}`).textContent=states[s].phase==='signal'&&configs[s].type!=='price_alert'
   ?fmt(Math.round(configs[s].direction==='long'?(states[s].touchLow??data.price):(states[s].touchHigh??data.price))):'—';
  if($(`smartHead-${s}`)){const guide=configs[s].type==='price_alert'?null:strategyGuidance(states[s],new Date(data.quoteTime),data.price,calc.sma,configs[s]);$(`smartHead-${s}`).textContent=guide?`🧠 ${guide.headline}`:'🧠 休市中';$(`smartText-${s}`).textContent=(guide?guide.detail+' ':'')+`休市，${reopenText}恢復。`;$(`positionActions-${s}`).classList.add('hidden')}
  const isTimeC=configs[s].type==='time_script';const tsC=isTimeC?renderTimeScript(s,data):null;
  renderChart(s,data.closes,calc.sma,data.price,isTimeC?null:pivotsFor(s,data),data.barTimes,isTimeC?null:boundaryFor(s,data),tsC,s==='TXF'?optBandFor():null);
  if(!isTimeC){renderInsights(s,data.closes,calc,series,data.price);renderAutoLevels(s,data,calc)}
 }else{$(`price-${s}`).textContent=fmt(data.price);$(`sma-${s}`).textContent=(filled>60||staleSeries)?'補值中':'—';$(`diff-${s}`).textContent='休市中';$(`time-${s}`).textContent=timeText;$(`delay-${s}`).textContent='休市';$(`status-${s}`).textContent='休市中';$(`market-${s}`).textContent=(data.contract?data.contract+' · ':'')+'休市';$(`chart-${s}`).innerHTML='<div class="tiny-empty">均線補值中，圖表暫不顯示</div>';setLevelsPlaceholder(s,'補值中，關鍵價位開盤後恢復');$(`reason-${s}`).textContent=staleSeries?`換月後新合約的逐筆檔尚未公布（約台灣時間 16:35），K 棒缺最近一段，先不顯示舊圖表與舊均線；價格是新合約的收盤價，逐筆檔公布後自動補齊。`:filled>60?`中間休盤，不取價、不判斷訊號。上一盤均線含 ${filled} 根補值，算出來會偏掉，所以不顯示假均線；${reopenNote}。`:`中間休盤，不取價、不判斷訊號。${reopenNote}。`}
 if($(`smartHead-${s}`)&&$(`smartHead-${s}`).textContent==='聰明提示'){$(`smartHead-${s}`).textContent='🧠 休市中';$(`smartText-${s}`).textContent=`休市，${reopenText}恢復。`;$(`positionActions-${s}`).classList.add('hidden')}
 renderWarn(s,data,false)}
// 換月偵測：合約變了重置策略狀態並清除舊合約預警價（價差大，沿用會誤觸發），
// 用戶在新合約重新設定預警價。第一次記錄合約不清除任何設定。
function checkContractRoll(s,data){if(!data.contract)return;let seen={};try{seen=JSON.parse(localStorage.getItem('sma266_contracts')||'{}')}catch{}
 if(seen[s]&&seen[s]!==data.contract){states[s]=freshState();saveState(s,states[s]);
  Object.assign(warns[s],freshWarn());saveWarns();const inp=$(`warnPrice-${s}`);if(inp)inp.value='';syncPushSettings([s])}
 seen[s]=data.contract;try{localStorage.setItem('sma266_contracts',JSON.stringify(seen))}catch{}}
async function refresh(s){try{if(s==='TXF'&&!isTxfTrading()){if(latest.TXF&&latest.TXF._closedFetched){renderClosed(s,latest.TXF);return}}else if(s==='TXF'&&latest.TXF)latest.TXF._closedFetched=false;const r=await fetch(`/api/${s.toLowerCase()}`,{cache:'no-store'});let data;try{data=await r.json()}catch{throw Error(`API 回應格式錯誤（HTTP ${r.status}）`)}if(!r.ok)throw Error(data.error||`HTTP ${r.status}`);if(!Number.isFinite(data.price)||!data.quoteTime)throw Error('報價資料欄位不完整');data=mergeSamples(s,data);const age=(Date.now()-new Date(data.quoteTime).getTime())/60000;if(!Number.isFinite(age))throw Error('報價時間格式錯誤');latest[s]=data;if(s==='TXF'){const ov=$('stoppedOverlay');if(ov)ov.classList.toggle('hidden',!data.pubStopped)}checkContractRoll(s,data);if(s==='TXF'&&!isTxfTrading()){data._closedFetched=true;renderClosed(s,data);return}if(s==='NQ'&&data.smaStatus==='closed'){renderClosed(s,data);return}if(!Array.isArray(data.closes)||data.closes.length<267||data.smaStatus==='insufficient'||data.smaStatus==='gap'){renderPriceOnly(s,data,age,data.smaStatus==='gap'?(s==='BTC'?'比特幣 5 分 K 出現缺段；先只顯示價格，不計算 MA、不判斷訊號，避免假訊號。':'那指 5 分 K 出現缺段，1 分 K 也補不齊；先只顯示延遲價格，不計算 MA、不判斷訊號，避免假訊號。'):null);return}const calc=computeSma(data.closes);const filled=data.filledCount||0;let result={event:'none'};
 if(configs[s].enabled===false){result={event:'disabled'}}
 else if(configs[s].type==='time_script'){result={event:'none'}}
 else if(age<=25&&filled<=60){const sign=configs[s].direction==='long'?-1:1;
  const ecfg=effConfig(s,calc.sma);
  if(!localStorage.getItem(key(s))&&sign*(data.price-calc.sma)>=ecfg.params.invalidate)states[s].phase='invalidated';
  result=evaluate(states[s],new Date(data.quoteTime),data.price,calc.sma,calc.completedDiffs,ecfg,completedBarsFrom(data.closes,data.barTimes,data.barHighs,data.barLows));
  // v85 BTC 濾網：MA 碰線只有失效後假突破/假跌破回測類訊號要過 1H/4H 區濾網，
  // 一般碰線訊號不套；台指/那指不進這個分支。
  if(s==='BTC'&&(result.event==='long_signal'||result.event==='short_signal')&&/假突破|假跌破/.test(result.signalType||'')){
   const dir=result.direction;
   const extreme=result.bar?(dir==='long'?result.bar.low:result.bar.high):result.stopRef;
   const zf=checkZoneFilter(zonesFor(s,data),dir==='long'?'support':'resistance',extreme);
   const hint=result.bar?longWickEntry(result.bar,dir):null;
   result={...result,zoneFilter:zf,reason:[result.reason,zoneFilterText(zf),hint?entryHintText(hint):''].filter(Boolean).join('｜')};}
  saveState(s,states[s]);notify(s,result)}else if(age<=25){result={event:'filled',reason:`均線含 ${filled} 根補值K（當盤逐筆檔尚未公布），MA 僅供參考，本次不判斷訊號。保持頁面開啟會累積取樣逐步補齊；進場判斷請以券商即時看盤為準。`}}else result={event:'stale'};if(age<=25&&filled>60){renderFilled(s,data,age,filled);return}const series=calcSeries(data.closes);render(s,data,calc,result,age,series)}catch(e){renderError(s,e.message)}}
async function refreshAll(){if(busy)return;busy=true;$('refresh').disabled=true;$('updated').textContent='正在更新…';await Promise.all([...symbols.map(refresh),refreshOpt()]);$('updated').textContent=`最後更新 ${new Date().toLocaleTimeString('zh-TW')}`;$('refresh').disabled=false;busy=false}
$('refresh').addEventListener('click',refreshAll);$('ack').addEventListener('click',()=>{const s=$('alert').dataset.symbol;if(s){states[s].acked=true;saveState(s,states[s])}if(warns[s])warns[s].acked=true;else for(const sym of symbols)warns[sym].acked=true;saveWarns();ackPush(s);$('alert').classList.add('hidden')});$('reset').addEventListener('click',()=>{if(!confirm('確定重置 TXF、NQ 與 BTC 的策略狀態？'))return;for(const s of symbols){states[s]=freshState();saveState(s,states[s])}refreshAll()});

// ---- v88 選擇權隱波 ----
// 價差設定存 localStorage（比照既有設定模式），預設＝用戶 2026-12-28 拍板的
// 202701 買 36,000 Put＋賣 35,000 Put、2 組、目標淨支出 260。
let optSpread={month:'202701',longStrike:36000,shortStrike:35000,target:260,callLongStrike:null,callShortStrike:null,callTarget:null};
try{optSpread={...optSpread,...JSON.parse(localStorage.getItem('sma266_opt_spread')||'{}')}}catch{}
delete optSpread.qty; // v98：組數已移除，舊存量忽略
let latestOpt=null;
// 歷史隱波圖顯示範圍（v95）：'3m' 近三個月（預設）／'1y' 近一年；存 localStorage。
let optHistRange='3m';
try{const r=localStorage.getItem('sma266_opt_hist_range');optHistRange=['1m','3m','1y'].includes(r)?r:'3m'}catch{}
function syncOptRangeBtns(){for(const [id,m] of [['optRange1m','1m'],['optRange3m','3m'],['optRange1y','1y']]){const b=$(id);if(b)b.classList.toggle('active',optHistRange===m)}}
function setOptHistRange(m){optHistRange=m;try{localStorage.setItem('sma266_opt_hist_range',m)}catch{}
 syncOptRangeBtns();if(latestOpt)renderOptHist(latestOpt)}
function saveOptSpreadLocal(){try{localStorage.setItem('sma266_opt_spread',JSON.stringify(optSpread))}catch{}}
function syncOptInputs(){const m=$('optMonth');if(!m)return;m.value=optSpread.month;$('optLong').value=optSpread.longStrike;$('optShort').value=optSpread.shortStrike;$('optTarget').value=optSpread.target;
 const cl=$('optCallLong');if(cl){cl.value=optSpread.callLongStrike??'';$('optCallShort').value=optSpread.callShortStrike??'';$('optCallTarget').value=optSpread.callTarget??''}}
// 預期區間帶只在該期存續期間（到期日含當天）疊在台指圖上。
function optBandFor(){const b=latestOpt?.band;if(!b)return null;
 return new Date(`${b.expiry}T23:59:59+08:00`)>=new Date()?{high:b.high,low:b.low}:null}
function renderOpt(d){latestOpt=d;const cur=d.current,base=d.baseline;
 $('market-OPT').textContent=`${d.series.code}（${d.series.kind==='W'?'週三系列':'週五系列'}）掛牌 ${d.series.listed}・到期 ${d.series.expiry}${d.fallbackFrom?`・主線暫代（${d.fallbackFrom.slice(-2)} 報價未通）`:''}`;
 if(cur){$('optChg').textContent=cur.changePct==null?'—':Math.abs(cur.changePct)<1?'幾乎不變':cur.changePct<0?`下降 ${Math.round(Math.abs(cur.changePct))}%`:`上升 ${Math.round(cur.changePct)}%`;
  $('optChgNote').textContent=cur.stale?'最後取樣值':`價平 ${fmt(cur.strike)}・剩 ${cur.days??'—'} 天`;
  $('optStraddleNow').textContent=fmt(Math.round(cur.straddle*10)/10);
  $('optStrikeNow').textContent=`履約價 ${fmt(cur.strike)}（Call ${cur.callBasis||'—'}／Put ${cur.putBasis||'—'}）`;}
 if(base){$('optStraddleBirth').textContent=fmt(Math.round(base.straddle*10)/10);
  $('optStrikeBirth').textContent=`履約價 ${fmt(base.strike)}・台指 ${fmt(base.spot)}（${base.source}）`;
  const tag=$('optBaseTag');
  if(tag)tag.textContent=base.sourceKind==='live'?`基準：即時掛牌快照${base.catchUp?'（當日補抓）':''}${base.provisional?'（暫定・待第二筆）':''}`
   :base.sourceKind==='open'?'基準：開盤價基準':base.sourceKind==='sample'?'基準：掛牌日取樣':'基準：結算價基準';}
 if(d.percentile){$('optPct').textContent=`${d.percentile.value} 分・${d.percentile.level}`;
  const livePct=d.dailyHist?.live?`・即時約第 ${d.dailyHist.live.pct} 百分位`:'';
  $('optPctN').textContent=(d.percentile.basis==='daily'?`${d.percentile.samples} 筆（每日收盤）`:`${d.percentile.samples} 筆${d.percentile.kind?`（${d.percentile.kind==='W'?'週三':'週五'}系列）`:''}`)+livePct;
  $('optLevelNote').textContent=d.percentile.level.includes('貴')?'買價差成本偏高':d.percentile.level.includes('便宜')?'買價差成本偏低':'成本在中間';}
 const sp=d.spread,body=$('optSpreadBody');
 const spreadRow=(o,label)=>{const midTxt=o.mid==null?'—':fmt(Math.round(o.mid*10)/10);
  const immTxt=o.immediate==null?'—':fmt(Math.round(o.immediate*10)/10);
  const ok=o.mid!=null&&o.mid<=o.target;
  const wideTxt=(o.longWide||o.shortWide)?`｜${[o.longWide?'買腳':null,o.shortWide?'賣腳':null].filter(Boolean).join('、')}盤口過寬・改用成交價`:'';
  return `<div class="spread-row"><span>${o.month} 買 ${fmt(o.longStrike)} ${label}＋賣 ${fmt(o.shortStrike)} ${label}｜立即成交 ${immTxt}・中間價 ${midTxt} 點｜目標 ${o.target} 點${wideTxt}</span><b>${o.mid==null?'—':ok?'✅ 已到目標價':'未到目標價'}</b></div>`};
 if(sp){let html=spreadRow(sp,'Put');
  if(d.spreadCall)html+=spreadRow(d.spreadCall,'Call'); // 未設定 Call 時 spreadCall 為 null，不顯示
  body.innerHTML=html;
 }else body.innerHTML='<span>價差報價暫時抓不到（休盤或來源忙碌），下一分鐘自動重試</span><b>—</b>';
 if(d.sourceNote)$('optSourceNote').textContent=`${d.sourceNote} 選擇權為期交所延遲報價，實際成交以券商 App 為準；本頁只顯示、不下單。`;
 renderOptHist(d)}
// v89 歷史隱波長線圖：掛牌點連線（主線）＋每日指數（淡線）＋20/50/80 水位線。
function renderOptHist(d){const dh=d.dailyHist,el=$('chart-OPT-HIST');if(!el)return;
  const t=dh?.trend; $('optTrend').textContent=t?t.text:'—';
 syncOptRangeBtns();
 const rng=histRangeFilter(dh?.points||[],dh?.birthLine||[],optHistRange);
 const pts=rng.points,births=rng.births.filter(p=>pts.length&&p.date>=pts[0].date),lv=dh?.levels;
 if(pts.length<2||!lv){el.innerHTML='<div class="tiny-empty">歷史資料累積中</div>';return}
 const w=920,h=264,L=10,R=68,T=18,B=42;
 const t0=new Date(`${pts[0].date}T00:00:00+08:00`).getTime(),t1=new Date(`${pts.at(-1).date}T00:00:00+08:00`).getTime();
 const tx=ds=>L+(new Date(`${ds}T00:00:00+08:00`).getTime()-t0)/Math.max(t1-t0,1)*(w-L-R);
 const vals=[...pts.map(p=>p.index),...births.map(p=>p.index),lv.p20,lv.p80];
 let lo=Math.min(...vals),hi=Math.max(...vals);const padV=(hi-lo)*.12||0.001;lo-=padV;hi+=padV;
 const y=v=>T+(hi-v)*(h-T-B)/(hi-lo);
 const dailyLine=pts.map(p=>`${tx(p.date)},${y(p.index)}`).join(' ');
 const birthPts=births.map(p=>`${tx(p.date)},${y(p.index)}`).join(' ');
 const dots=births.map(p=>`<circle cx="${tx(p.date)}" cy="${y(p.index)}" r="4.5" class="${p.kind==='W'?'opt-dot-w':'opt-dot-f'}"><title>${p.code} 掛牌 ${p.date}・指數 ${p.birthIndex.toFixed(4)}</title></circle>`).join('');
 const lvl=(v,lab)=>`<line x1="${L}" y1="${y(v)}" x2="${w-R}" y2="${y(v)}" class="opt-lvl"/><text x="${L+4}" y="${Math.max(13,y(v)-5)}" class="opt-lvl-label">${lab} 搶買意願線 ${v.toFixed(4)}</text>`;
 const seen=new Set(),axis=[];
 if(optHistRange==='1m'){
  pts.forEach((p,i)=>{if(i%5===0)axis.push(`<text x="${tx(p.date)}" y="${h-24}" class="opt-axis">${Number(p.date.slice(5,7))}/${Number(p.date.slice(8,10))}</text>`)});
 }else{
  for(const p of pts){const m=p.date.slice(0,7);if(!seen.has(m)){seen.add(m);axis.push(`<text x="${tx(p.date)}" y="${h-24}" class="opt-axis">${Number(p.date.slice(5,7))}月</text>`)}}
 }
 const last=pts.at(-1);
 el.innerHTML=`<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="歷史隱波掛牌點連線">${lvl(lv.p80,'80')}${lvl(lv.p50,'50')}${lvl(lv.p20,'20')}<polyline points="${dailyLine}" class="opt-hist-daily" fill="none"/><polyline points="${birthPts}" class="opt-birthline" fill="none" stroke-linecap="round" stroke-linejoin="round"/>${dots}<circle cx="${tx(last.date)}" cy="${y(last.index)}" r="6" class="opt-cur"/>${axis.join('')}</svg>`}
async function refreshOpt(){try{const q=new URLSearchParams({month:optSpread.month,long:optSpread.longStrike,short:optSpread.shortStrike,target:optSpread.target});
 if(optSpread.callLongStrike!=null){q.set('callLong',optSpread.callLongStrike);q.set('callShort',optSpread.callShortStrike);q.set('callTarget',optSpread.callTarget)}
 const r=await fetch(`/api/options?${q}`,{cache:'no-store'});const d=await r.json().catch(()=>({}));if(!r.ok||!d.ok)throw Error(d.error||`HTTP ${r.status}`);renderOpt(d);
}catch(e){const el=$('market-OPT');if(el)el.textContent='資料錯誤'}}
$('optRange1m')?.addEventListener('click',()=>setOptHistRange('1m'));
$('optRange3m')?.addEventListener('click',()=>setOptHistRange('3m'));
$('optRange1y')?.addEventListener('click',()=>setOptHistRange('1y'));
$('optSave').addEventListener('click',()=>{const month=$('optMonth').value.trim();
 if(/^\d{6}$/.test(month))optSpread.month=month;
 const pos=(id,fb)=>{const v=Number($(id).value);return Number.isFinite(v)&&v>0?v:fb};
 optSpread.longStrike=pos('optLong',optSpread.longStrike);optSpread.shortStrike=pos('optShort',optSpread.shortStrike);
 optSpread.target=pos('optTarget',optSpread.target);
 const posOrNull=id=>{const raw=$(id).value.trim();if(raw==='')return null;const v=Number(raw);return Number.isFinite(v)&&v>0?v:null};
 const cl=posOrNull('optCallLong'),cs=posOrNull('optCallShort'),ct=posOrNull('optCallTarget');
 if(cl!=null&&cs!=null&&ct!=null){optSpread.callLongStrike=cl;optSpread.callShortStrike=cs;optSpread.callTarget=ct}
 else{optSpread.callLongStrike=null;optSpread.callShortStrike=null;optSpread.callTarget=null}
 saveOptSpreadLocal();syncOptInputs();syncPushSettings();refreshOpt()});
syncOptInputs();

// ---- PWA 手機推播（自己用）----
// iPhone 必須先「加入主畫面」，再從主畫面圖示開啟，才能開啟推播。
let pushSub=null;
function isStandalone(){return window.matchMedia('(display-mode: standalone)').matches||navigator.standalone===true}
function setPushUI(mode,msg){const st=$('pushStatus');if(!st)return;st.textContent=msg;
 $('pushEnable').classList.toggle('hidden',mode!=='off');
 $('pushTest').classList.toggle('hidden',mode!=='on');
 $('pushDisable').classList.toggle('hidden',mode!=='on');}
async function pushApi(body){const r=await fetch('/api/push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||`HTTP ${r.status}`);return j}
function adoptServerState(j){if(!j)return;
 if(j.configs)for(const sym of symbols)if(j.configs[sym]){configs[sym]={...structuredClone(DEFAULT_CONFIG),...j.configs[sym],type:'sma_touch',target:null,params:{...DEFAULT_CONFIG.params,...(j.configs[sym].params||{})}};syncControls(sym)}
 if(j.states)for(const sym of symbols)if(j.states[sym]){states[sym]={...freshState(),...j.states[sym]};saveState(sym,states[sym])}
 if(j.warns)for(const sym of symbols){const w=j.warns[sym],old=warns[sym];
  warns[sym]=w?{...freshWarn(),...(old.price===w.price&&old.dir===w.dir?old:{}),price:w.price,dir:w.dir}:freshWarn();
  const inp=$(`warnPrice-${sym}`);if(inp)inp.value=warns[sym].price??''}
 if(j.optSpread){optSpread={month:j.optSpread.month||optSpread.month,longStrike:j.optSpread.longStrike||optSpread.longStrike,shortStrike:j.optSpread.shortStrike||optSpread.shortStrike,target:j.optSpread.target||optSpread.target,callLongStrike:j.optSpread.callLongStrike??null,callShortStrike:j.optSpread.callShortStrike??null,callTarget:j.optSpread.callTarget??null};saveOptSpreadLocal();syncOptInputs()}
 saveConfigs();saveWarns()}
function syncPushSettings(forceSymbols=[]){if(!pushSub)return;
 pushApi({action:'sync',endpoint:pushSub.endpoint,configs,forceSymbols,warn:{price:warns.TXF.price,dir:warns.TXF.dir},warns:Object.fromEntries(symbols.map(sym=>[sym,{price:warns[sym].price,dir:warns[sym].dir}])),optSpread:{...optSpread,enabled:true}})
  .then(handleSyncResult).catch(()=>{})}
function ackPush(s){if(pushSub)pushApi({action:'ack',endpoint:pushSub.endpoint,symbol:s}).then(adoptServerState).catch(()=>{})}
function handleSyncResult(j){if(j&&j.ok===false&&j.reason==='not-subscribed'&&pushSub){const p=pushSub;pushSub=null;
  p.unsubscribe().catch(()=>{});setPushUI('off','📲 推播名額已釋出（超過 7 天未使用），要繼續使用請重新開啟推播');return}
 adoptServerState(j)}
const reopenPos={};
async function setPosition(sym,entered){reopenPos[sym]=false;states[sym].entered=entered;states[sym].acked=true;saveState(sym,states[sym]);
 if(pushSub){try{adoptServerState(await pushApi({action:'position',endpoint:pushSub.endpoint,symbol:sym,entered}))}catch{}}
 refreshAll()}
for(const sym of symbols){$(`entered-${sym}`).addEventListener('click',()=>setPosition(sym,true));
 $(`notEntered-${sym}`).addEventListener('click',()=>setPosition(sym,false));
 const ab=$(`posAnswered-${sym}`);if(ab)ab.addEventListener('click',()=>{reopenPos[sym]=true;refreshAll()});}
function urlB64ToUint8Array(base64){const pad='='.repeat((4-base64.length%4)%4);
 const raw=atob((base64+pad).replace(/-/g,'+').replace(/_/g,'/'));
 return Uint8Array.from(raw,c=>c.charCodeAt(0))}
async function initPush(){try{
 if(!('serviceWorker'in navigator)||!('PushManager'in window)||!('Notification'in window)){
  setPushUI('none',isStandalone()?'📲 手機推播：此裝置不支援':'📲 手機推播：iPhone 請先用 Safari「加入主畫面」，再從主畫面圖示開啟');return}
 const reg=await navigator.serviceWorker.ready;
 pushSub=await reg.pushManager.getSubscription();
 if(pushSub&&Notification.permission==='granted'){setPushUI('on','📲 手機推播：已開啟（頁面關著也會收到）');syncPushSettings()}
 else if(Notification.permission==='denied')setPushUI('none','📲 手機推播：通知已被封鎖，請到手機設定允許通知');
 else setPushUI('off',isStandalone()?'📲 手機推播：未開啟':'📲 手機推播：未開啟（iPhone 請先加入主畫面再開啟）');
}catch(e){setPushUI('none',`📲 手機推播：檢查失敗（${e.message}）`)}}
async function enablePush(){try{setPushUI('none','📲 手機推播：開啟中…');
 const perm=await Notification.requestPermission();
 if(perm!=='granted'){setPushUI('none','📲 手機推播：未允許通知，請到手機設定允許後再試');return}
 const r=await fetch('/api/push',{cache:'no-store'});const j=await r.json();
 if(!j.configured||!j.publicKey)throw Error('伺服器推播尚未設定完成');
 const reg=await navigator.serviceWorker.ready;
 pushSub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlB64ToUint8Array(j.publicKey)});
 await pushApi({action:'subscribe',subscription:pushSub.toJSON(),configs,
  warn:{price:warns.TXF.price,dir:warns.TXF.dir},
  warns:Object.fromEntries(symbols.map(sym=>[sym,{price:warns[sym].price,dir:warns[sym].dir}])),
  states,
  optSpread:{...optSpread,enabled:true},
  warnState:{armed:warns.TXF.armed,acked:warns.TXF.acked,lastNotify:warns.TXF.lastNotify},
  warnStates:Object.fromEntries(symbols.map(sym=>[sym,{armed:warns[sym].armed,acked:warns[sym].acked,lastNotify:warns[sym].lastNotify}]))}).then(adoptServerState);
 setPushUI('on','📲 手機推播：已開啟（頁面關著也會收到）');
}catch(e){setPushUI('off',`📲 手機推播：開啟失敗（${e.message}）`)}}
$('pushEnable').addEventListener('click',enablePush);
$('pushTest').addEventListener('click',async()=>{if(!pushSub)return;
 try{await pushApi({action:'test',endpoint:pushSub.endpoint});
  setPushUI('on','📲 手機推播：已開啟，測試推播已送出，請看手機通知');
 }catch(e){setPushUI('on',`📲 手機推播：已開啟，測試失敗（${e.message}）`)}});
$('pushDisable').addEventListener('click',async()=>{if(!pushSub)return;
 try{await pushApi({action:'unsubscribe',endpoint:pushSub.endpoint});await pushSub.unsubscribe()}catch{}
 pushSub=null;setPushUI('off','📲 已關閉推播，名額已釋出')});
// 螢幕常亮：頁面開著時不讓手機自動待機鎖屏（Wake Lock）；切到背景會自動釋放，回到頁面自動重新取得。
let wakeLock=null,keepAwakeOn=true;
try{keepAwakeOn=localStorage.getItem('sma266_keep_awake')!=='0'}catch{}
function setKeepAwakeLabel(t){const el=$('keepAwakeLabel');if(el)el.textContent=t}
async function requestWakeLock(){
 if(!keepAwakeOn||document.visibilityState!=='visible'||wakeLock)return;
 if(!('wakeLock'in navigator)){setKeepAwakeLabel('☀️ 螢幕常亮：此裝置不支援');return}
 try{wakeLock=await navigator.wakeLock.request('screen');
  setKeepAwakeLabel('☀️ 螢幕常亮：開啟');
  wakeLock.addEventListener('release',()=>{wakeLock=null;
   if(keepAwakeOn&&document.visibilityState==='visible')setTimeout(requestWakeLock,1000)});
 }catch{setKeepAwakeLabel('☀️ 螢幕常亮：點一下畫面啟用')}}
async function releaseWakeLock(){try{await wakeLock?.release()}catch{}wakeLock=null}
function initKeepAwake(){const box=$('keepAwake');if(!box)return;
 box.checked=keepAwakeOn;
 if(!keepAwakeOn)setKeepAwakeLabel('☀️ 螢幕常亮：關閉');
 box.addEventListener('change',async()=>{keepAwakeOn=box.checked;
  try{localStorage.setItem('sma266_keep_awake',keepAwakeOn?'1':'0')}catch{}
  if(keepAwakeOn)requestWakeLock();
  else{await releaseWakeLock();setKeepAwakeLabel('☀️ 螢幕常亮：關閉')}});
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')requestWakeLock()});
 window.addEventListener('pageshow',requestWakeLock);
 document.addEventListener('pointerdown',()=>{if(keepAwakeOn&&!wakeLock)requestWakeLock()});
 requestWakeLock()}
initKeepAwake();
initPush();
// 總覽模式：台指＋那指一屏看完，不用上下滑（用戶 2026-12-19 要求）。
// 預設開啟，選擇存 localStorage；詳細模式顯示全部面板。
function initCompact(){const btn=$('compactToggle');let on=true;
 // v68: 寬螢幕（電腦）首次開啟預設詳細雙欄；手機預設總覽。已存選擇優先。
 try{const saved=localStorage.getItem('ma_compact');
  on=saved!==null?saved!=='0':!(window.matchMedia&&matchMedia('(min-width:1024px)').matches)}catch{}
 const apply=()=>{document.body.classList.toggle('compact',on);
  if(btn)btn.textContent=on?'☰ 詳細':'▦ 總覽';};
 apply();
 if(btn)btn.addEventListener('click',()=>{on=!on;
  try{localStorage.setItem('ma_compact',on?'1':'0')}catch{}apply();});}
initCompact();
refreshAll();setInterval(refreshAll,60000);
// v74：桌面視窗縮放後依新欄寬重算圖表 viewBox，避免拉伸變形（手機不觸發）
let resizeTimer;window.addEventListener('resize',()=>{if(window.innerWidth<1024)return;clearTimeout(resizeTimer);resizeTimer=setTimeout(refreshAll,300)});

// 訊號紀錄與勝率（伺服器記錄，展開時才抓，避免畫面太雜）
const logNames={near_warning:'提早留意',touch_warning:'接近均線・準備',stop_near:'接近停損',stop_broken:'到達停損',signal_runaway:'訊號跑遠',short_signal:'做空訊號',long_signal:'做多訊號',invalidated:'失效取消',price_signal:'到價提醒',warn_hit:'預警價到達',pivot_expand:'Pivot收縮成立',adam_hit:'亞當目標到達',flip_adam_near:'翻亞當接近滿足',asia_sweep:'亞盤掃損收回',second_leg:'第二隻腳訊號',fvg_reversal:'FVG反轉訊號',opt_spread_hit:'價差淨支出到目標'};
const logOutcome={win:'<span class="log-win">勝</span>',loss:'<span class="log-loss">敗</span>',pending:'追蹤中',expired:'逾期'};
let logData=null,logFilter='ALL';
const pushSymbol=e=>e.symbol||(/台指/.test(e.title||'')?'TXF':/那指/.test(e.title||'')?'NQ':/比特幣|BTC/.test(e.title||'')?'BTC':null);
function renderSignalLog(){const sum=$('logSummary'),list=$('logList');if(!sum||!logData)return;
 const entries=(logData.entries||[]).filter(e=>logFilter==='ALL'||e.symbol===logFilter);
 const pushes=(logData.pushes||[]).filter(e=>logFilter==='ALL'||pushSymbol(e)===logFilter);
 const sig=entries.filter(e=>e.direction);
 const wins=sig.filter(e=>e.outcome==='win').length,losses=sig.filter(e=>e.outcome==='loss').length;
 const pending=sig.filter(e=>e.outcome==='pending').length,expired=sig.filter(e=>e.outcome==='expired').length;
 const closed=sig.filter(e=>e.outcome==='win'||e.outcome==='loss');
 const avg=k=>closed.length?Math.round(closed.reduce((a,e)=>a+(e[k]||0),0)/closed.length*10)/10:null;
 const scope=logFilter==='ALL'?'近7天':(logFilter==='TXF'?'台指近7天':logFilter==='BTC'?'比特幣近7天':'那指近7天');
 sum.innerHTML=sig.length?`${scope}訊號共 <b>${sig.length}</b> 次｜勝 <b>${wins}</b>／敗 <b>${losses}</b>／追蹤中 ${pending}／逾期 ${expired}`
  +(wins+losses?`｜勝率 <b>${Math.round(wins/(wins+losses)*1000)/10}%</b>`:'')
  +(closed.length?`<br>已結案平均最大有利 ${avg('mfe')} 點、平均最大不利 ${avg('mae')} 點`:'')
  :`${scope}尚無訊號紀錄，之後出現碰線／訊號會自動記錄在這裡。`;
 const pl=$('pushList');
 if(pl)pl.innerHTML=pushes.map(e=>{const t=new Date(e.ts).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  return `<div class="log-row"><span>${t}｜${e.title}</span><span>${e.body||''}</span></div>`}).join('')
  ||'<div class="log-row"><span>這個分類尚無推播紀錄。</span></div>';
 list.innerHTML=entries.map(e=>{const t=new Date(e.ts).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const name=(e.symbol==='TXF'?'台指':e.symbol==='BTC'?'比特幣':'那指')+(e.contract?' '+e.contract:'');
  const extra=e.direction?`停損 ${e.stopRef!=null?fmt(e.stopRef):'—'}｜有利 ${fmt(e.mfe)}／不利 ${fmt(e.mae)}｜${logOutcome[e.outcome]||''}`
   :e.event==='warn_hit'?`預警價 ${fmt(e.warnPrice)}`:(e.signalType||'');
  return `<div class="log-row"><span>${t}｜${name}｜${logNames[e.event]||e.event}</span><b>${fmt(e.price)}</b><span>${extra}</span></div>`}).join('')
  ||'<div class="log-row"><span>這個分類尚無紀錄</span></div>'}
async function loadSignalLog(){const sum=$('logSummary');if(!sum)return;
 try{const r=await fetch('/api/push?action=log',{cache:'no-store'});logData=await r.json();renderSignalLog();
 }catch(err){sum.textContent='紀錄載入失敗：'+err.message}}
document.querySelectorAll('[data-log-filter]').forEach(b=>b.addEventListener('click',()=>{
 logFilter=b.dataset.logFilter;
 document.querySelectorAll('[data-log-filter]').forEach(x=>x.classList.toggle('active',x===b));
 renderSignalLog()}));
const logClear=$('logClear');
if(logClear)logClear.addEventListener('click',async()=>{
 if(!confirm('確定要清空訊號紀錄與最近推播嗎？勝率統計也會一起歸零。'))return;
 try{await pushApi({action:'clearLog'});await loadSignalLog()}catch(err){alert('清空失敗：'+err.message)}});
const logToggle=$('logToggle');
if(logToggle)logToggle.addEventListener('click',()=>{const body=$('logBody');const open=body.classList.toggle('hidden')===false;
 logToggle.textContent=open?'收合':'展開';if(open)loadSignalLog()});

// ---- 卡片縮小／展開（v100）：專注單一市場時把其他卡縮成只剩標題列（價格照常更新），狀態存 localStorage ----
let collapsedCards={};
try{collapsedCards=JSON.parse(localStorage.getItem('sma266_collapsed')||'{}')}catch{}
function applyCollapsed(sym){
 const card=$(`card-${sym}`);if(!card)return;
 const on=!!collapsedCards[sym];
 card.classList.toggle('is-collapsed',on);
 const btn=card.querySelector('[data-collapse]');
 if(btn)btn.textContent=on?'+':'−';
}
for(const sym of ['TXF','OPT','NQ','BTC']){
 applyCollapsed(sym);
 const btn=document.querySelector(`[data-collapse="${sym}"]`);
 if(btn)btn.addEventListener('click',()=>{
  collapsedCards[sym]=!collapsedCards[sym];
  try{localStorage.setItem('sma266_collapsed',JSON.stringify(collapsedCards))}catch{}
  applyCollapsed(sym);
 });
}

// 公開版：首次開啟選方向
try{
  if(!localStorage.getItem('ma_onboarded')) document.querySelector('#onboard')?.classList.remove('hidden');
  const choose=dir=>{for(const s of symbols){configs[s].direction=dir;syncControls(s)}saveConfigs();localStorage.setItem('ma_onboarded','1');document.querySelector('#onboard')?.classList.add('hidden');refreshAll();syncPushSettings()};
  document.querySelector('#onboardLong')?.addEventListener('click',()=>choose('long'));
  document.querySelector('#onboardShort')?.addEventListener('click',()=>choose('short'));
}catch{}
// 公開版回饋（只寫入，不公開顯示）
document.querySelector('#feedbackSend')?.addEventListener('click',async()=>{
  const box=document.querySelector('#feedbackText'),st=document.querySelector('#feedbackStatus');
  const text=box?.value.trim(); if(!text){if(st)st.textContent=' 請先寫回饋內容';return}
  try{await pushApi({action:'feedback',text});box.value='';st.textContent=' 已收到，謝謝你！'}
  catch(err){if(st)st.textContent=' 送出失敗：'+err.message}
});
