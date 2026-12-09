// V1.3.5: conservative interpretation of the official basic data. No data or live API mutation.
import * as old from './core-v134.mjs';
import {applyVerified,reviewAccess,reviewFee} from './quality-v137d.mjs';
export {clean,validNum,candidates,liveState} from './core-v134.mjs';
const text=v=>String(v??'').normalize('NFKC').trim();
const compact=v=>text(v).replace(/\s+/g,'');
const n=v=>v!==null&&v!==undefined&&text(v)!==''&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
const positive=v=>n(v)!==null&&n(v)>0;
export const coordinates=p=>n(p?.lat)!==null&&n(p?.lon)!==null&&Number(p.lat)>32&&Number(p.lat)<40&&Number(p.lon)>123&&Number(p.lon)<133;
function originalAccessInfo(p){
  const name=compact(p.name), notes=compact(p.notes), type=compact(p.type), all=name+' '+type+' '+notes;
  // Avoid treating a general-purpose lot with a separate bus bay as bus-only.
  const special=/관광버스|대형버스|전세버스|화물차|화물자동차|트럭|버스전용/.test(name+' '+type)||/(?:관광버스|대형버스|전세버스|화물차|화물자동차|트럭|버스)(?:만이용|만주차|전용주차장|전용으로운영|만가능|전용$)/.test(notes);
  if(special)return {kind:'special',label:'특수차량 대상 · 승용차 이용 확인'};
  if(/거주자우선|거주자전용|주민전용|입주민전용|정기권전용|월정기전용|직원전용|관계자전용|고객전용|방문객전용|회원전용|등록차량전용|일반인(?:이용|주차)불가|외부차량(?:출입|주차|이용)불가|(?:거주자|주민|직원|관계자|고객|회원|등록차량)만(?:이용|주차|가능)/.test(all))return {kind:'restricted',label:'이용 대상 제한 · 일반 차량 이용 확인'};
  if(/거주자|입주민|관계자|고객|회원|정기권|예약|사전승인/.test(all))return {kind:'caution',label:'이용 조건 확인'};
  return {kind:'general',label:''};
}
export function accessInfo(p){return reviewAccess(p,originalAccessInfo(p));}
function originalFeeInfo(p){
  const type=compact(p.feeType), notes=compact(p.notes), name=compact(p.name);
  const access=accessInfo(p);
  const paidFields=[p.baseFee,p.extraFee,p.dayPassFee].some(positive);
  const conditional=/혼합|조건부|일부무료|무료시간/.test(type)||/무료(?:시간|개방|이용|주차)?(?:후|이후|초과)|(?:시간|분|요일|주말|공휴일|야간|평일|고객|구매|방문|할인|영수증|정기권|주민|거주자|행사)(?:에만|만|시|에한해|까지|동안|이내|한정)?무료|무료(?:는|인경우|제공조건|적용조건)|무료.*유료|유료.*무료|무료.*(?:까지|이내|한정|조건|초과)|(?:최초|처음)\d+(?:분|시간).*무료|\d+(?:분|시간)(?:무료|까지무료|이내무료)/.test(notes);
  const paidNotes=/(?:유료|요금징수|요금부과|요금발생|주차요금\d|시간당\d|\d+원)/.test(notes)&&!/유료아님|요금없음/.test(notes);
  const conflicting=type==='무료'&&(paidFields||paidNotes||/유료주차장/.test(name));
  if(conflicting)return {kind:'unknown',label:'요금정보 상충 · 확인 필요'};
  if(conditional)return {kind:'conditional',label:'조건부 무료 / 혼합요금'};
  if(type==='무료'&&access.kind==='general')return {kind:'free',label:'무료 (공식 기본정보)'};
  if(type==='무료')return {kind:'conditional',label:'무료 표기 · 이용 조건 확인'};
  if(type==='유료')return {kind:'paid',label:'유료'};
  return {kind:'unknown',label:'요금 미확인'};
}
export function feeInfo(p){return reviewFee(p,originalFeeInfo(p));}
export function fee(p,minutes){
  const kind=feeInfo(p).kind,m=n(minutes);if(m===null||m<=0||m>1440)return null;
  if(kind==='free')return 0;if(kind!=='paid')return null;
  const b=n(p.baseMinutes),bf=n(p.baseFee),e=n(p.extraMinutes),ef=n(p.extraFee);
  // A row marked paid but with all fee fields zero/missing is not a free parking lot.
  if(b===null||bf===null||b<=0||!(bf>0||ef>0))return null;
  if(m<=b)return bf;
  if(e===null||e<=0||ef===null||ef===0)return null;
  const value=bf+Math.ceil((m-b)/e)*ef;return Number.isSafeInteger(value)?value:null;
}
function minute(v){const m=text(v).match(/^(\d{1,2}):?(\d{2})$/);if(!m||+m[1]>24||+m[2]>59||(+m[1]===24&&+m[2]!==0))return null;return +m[1]*60+ +m[2];}
const dayKeys=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
function schedule(p,day){
  const days=compact(p.days);const weekend=day==='Sat'||day==='Sun';
  if(/^(평일|주중)(만)?$/.test(days)&&weekend)return false;
  if(/^(주말|토일)(만)?$/.test(days)&&!weekend)return false;
  const pair=day==='Sat'?p.saturday:day==='Sun'?p.holiday:p.weekday;
  const a=minute(pair?.[0]),b=minute(pair?.[1]);
  if(a===null||b===null||a===b||a===1440)return null;
  return [a,b];
}
export function openState(p,now=new Date()){
  // Calendar holidays on weekdays are not independently verified; display only schedule-based status.
  const dt=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const part=k=>dt.find(v=>v.type===k)?.value;
  const day=part('weekday'),cur=Number(part('hour'))*60+Number(part('minute'));
  if(!dayKeys.includes(day)||!Number.isFinite(cur))return null;
  const today=schedule(p,day),prev=schedule(p,dayKeys[(dayKeys.indexOf(day)+6)%7]);
  if(Array.isArray(today)){const [a,b]=today;if(b>a&&cur>=a&&cur<b||b<a&&cur>=a)return true;}
  if(Array.isArray(prev)&&prev[1]<prev[0]&&cur<prev[1])return true;
  if(today===null||prev===null&&cur<720)return null;
  return false;
}
export function operationLabel(p,now=new Date()){const v=openState(p,now);return v===true?'운영시간표상 운영 중':v===false?'운영시간표상 운영 외':'운영시간 미확인';}
export function priceLabel(p){const f=feeInfo(p);return f.kind==='free'?'무료':p.cost===null||p.cost===undefined?'확인 필요':Number(p.cost).toLocaleString('ko-KR')+'원';}
export function normalize(p){const a=accessInfo(p),f=feeInfo(p);return {...p,lat:coordinates(p)?Number(p.lat):null,lon:coordinates(p)?Number(p.lon):null,accessQuality:a.kind,accessLabel:a.label,feeQuality:f.kind,feeLabel:f.label};}
export function search(rows,options={}){
  const {includeRestricted=false,free=false,opened=false,sort='default',minutes=120,...rest}=options;
  const prepared=rows.map(p=>applyVerified(p)).map(normalize).filter(p=>(includeRestricted||!['special','restricted'].includes(p.accessQuality))&&(!free||p.feeQuality==='free')&&(!opened||openState(p)===true&&!['special','restricted'].includes(p.accessQuality)));
  // Existing distance, text, favorite and live filtering/sorting remain in the V134 engine.
  const result=old.search(prepared,{...rest,free:false,opened:false,minutes,sort:sort==='price'?'default':sort}).map(p=>({...p,cost:fee(p,minutes)}));
  if(sort==='price')result.sort((a,b)=>(a.cost===null?b.cost===null?0:1:b.cost===null?-1:a.cost-b.cost));
  return result;
}
export function maps(p){return old.maps(normalize(p));}
