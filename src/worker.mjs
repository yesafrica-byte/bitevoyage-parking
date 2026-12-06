// BiteVoyage Parking Navigator — Worker V1.1.0 r12 (isolated 65-site review)
// Seoul sample diagnostics are independent of the production API secret.
import { seoulRow, joinSeoul } from './providers.mjs';

const allowed = ['https://www.bitevoyage.com', 'https://bitevoyage.com'];
const SEOUL_HOST = 'openapi.seoul.go.kr:8088';
const VERSION = '1.1.0';

function json(data, status = 200, origin = '') {
  return new Response(JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
    'Vary': 'Origin', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }});
}

class UpstreamError extends Error {
  constructor(code, detail = {}) { super(code); this.code = code; this.detail = detail; }
}

async function fetchJson(url, opts = {}) {
  let r;
  try {
    r = await fetch(url, { ...opts, redirect: 'manual', signal: AbortSignal.timeout(10000) });
  } catch (e) {
    throw new UpstreamError(['TimeoutError', 'AbortError'].includes(e?.name)
      ? 'timeout' : 'network_or_tls_error');
  }
  if (!r.ok) throw new UpstreamError('http_error', { httpStatus: r.status });
  try { return await r.json(); }
  catch { throw new UpstreamError('invalid_json'); }
}

async function cached(request, ctx, key, load, ttl) {
  const cache = caches.default, u = new URL(request.url);
  u.pathname = '/__cache/' + key; u.search = '';
  const req = new Request(u.toString());
  try { const hit = await cache.match(req); if (hit) return await hit.json(); } catch {}
  const data = await load();
  ctx.waitUntil(cache.put(req, new Response(JSON.stringify(data), { headers: {
    'Content-Type': 'application/json', 'Cache-Control': `public,max-age=${ttl}`
  }})).catch(() => {}));
  return data;
}

function liveMode(env) {
  const m = String(env.SEOUL_LIVE_MODE || '').trim().toLowerCase();
  return m === 'https' || m === 'http' ? m : 'disabled';
}

async function seoulPage(protocol, key, start, end) {
  const body = await fetchJson(`${protocol}://${SEOUL_HOST}/${encodeURIComponent(key)}/json/GetParkingInfo/${start}/${end}/`);
  const data = body?.GetParkingInfo;
  const rawCode = data?.RESULT?.CODE ?? body?.RESULT?.CODE;
  const providerCode = typeof rawCode === 'string' && /^(?:INFO|ERROR)-\d{3}$/.test(rawCode) ? rawCode : 'UNKNOWN';
  if (providerCode !== 'INFO-000') {
    throw new UpstreamError(providerCode === 'INFO-100' ? 'invalid_api_key' : 'provider_response_error', { providerCode });
  }
  const total = Number(data?.list_total_count);
  if (!Array.isArray(data?.row) || !Number.isSafeInteger(total) || total < 0) {
    throw new UpstreamError('invalid_schema');
  }
  return { rows: data.row, total, providerCode };
}

async function seoul(env, mode) {
  const key = String(env.SEOUL_API_KEY || '').trim();
  const rows = [];
  for (let start = 1; start <= 5000; start += 1000) {
    const page = await seoulPage(mode, key, start, start + 999);
    rows.push(...page.rows.map(seoulRow));
    if (rows.length >= page.total || page.rows.length < 1000) break;
  }
  return rows;
}


// TS official guide 2026-10-01, v1.5. Fixed, bounded diagnostics only.
const TS_TIMEOUT_MS = 25000;
const TS_ROWS = 10;
const TS_BASE = 'https://apis.data.go.kr/B553881/Parking_v1/';
const TS_OPS = Object.freeze({
  facility: ['PrkSttusInfo_v1', 'PrkSttusInfo'],
  operation: ['PrkOprInfo_v1', 'PrkOprInfo'],
  realtime: ['PrkRealtimeInfo_v1', 'PrkRealtimeInfo']
});
function tsCode(v) {
  const s = String(v ?? '');
  return /^\d{1,2}$/.test(s) ? s : 'UNKNOWN';
}
function tsInt(v) {
  if ((typeof v !== 'number' && typeof v !== 'string') || !/^\d+$/.test(String(v).trim())) return null;
  const n = Number(v); return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function tsSample(row, kind) {
  const id = String(row?.prk_center_id ?? '');
  const result = { providerId: /^[\w-]{1,64}$/.test(id) ? id : null };
  if (kind === 'realtime') {
    const total = tsInt(row?.pkfc_ParkingLots_total), available = tsInt(row?.pkfc_Available_ParkingLots_total);
    Object.assign(result, {capacity: total, available: total !== null && total > 0 && available !== null && available <= total ? available : null, observedAt: null});
  }
  return result;
}
// Parse the documented TS XML envelope only; no DTD/entity expansion.
function tsXmlTag(xml, name) {
  const match = xml.match(new RegExp('<'+name+'(?:\\s[^>]*)?>\\s*([^<>]*?)\\s*</'+name+'\\s*>','i'));
  return match ? match[1].trim() : null;
}
function tsParseXml(raw, listKey) {
  if (raw.length > 1000000 || /<!DOCTYPE|<!ENTITY/i.test(raw) || !/^\s*(?:<\?xml[^?]*\?>\s*)?<response(?:\s[^>]*)?>[\s\S]*<\/response>\s*$/i.test(raw)) {
    throw new UpstreamError('invalid_xml');
  }
  const code = tsCode(tsXmlTag(raw,'resultCode'));
  if (!['0','00'].includes(code)) throw new UpstreamError('provider_response_error',{providerCode:code});
  const total = tsInt(tsXmlTag(raw,'totalCount'));
  const list = raw.match(new RegExp('<'+listKey+'(?:\\s[^>]*)?>([\\s\\S]*?)</'+listKey+'\\s*>','i'));
  const emptyList = new RegExp('<'+listKey+'\\s*/>','i').test(raw);
  if (total === null || (!list && !(total === 0 && (emptyList || !new RegExp('<'+listKey+'(?:\\s|>)','i').test(raw))))) throw new UpstreamError('invalid_schema');
  const items = [];
  if (list) {
    const remainder = list[1].replace(/<Prk(?:\s[^>]*)?>([\s\S]*?)<\/Prk\s*>/gi, (_, block) => {
      const row = {};
      for (const field of ['prk_center_id','pkfc_ParkingLots_total','pkfc_Available_ParkingLots_total']) row[field] = tsXmlTag(block,field);
      if (!/^[\w-]{1,64}$/.test(row.prk_center_id || '')) throw new UpstreamError('invalid_schema');
      items.push(row);
      return '';
    });
    if (remainder.trim()) throw new UpstreamError('invalid_schema');
  }
  return {code,total,items};
}
async function tsDiagnostic(env, kind) {
  const [operation, listKey] = TS_OPS[kind];
  let key = String(env.TS_API_KEY || '').trim();
  // Accept decoded key or a once URL-encoded key; URLSearchParams encodes it once.
  if (/%[0-9a-f]{2}/i.test(key)) {
    try { key = decodeURIComponent(key); } catch { throw new UpstreamError('invalid_key_encoding'); }
  }
  if (!key) throw new UpstreamError('missing_api_key');
  const url = new URL(TS_BASE + operation);
  for (const [k,v] of Object.entries({serviceKey:key,numOfRows:String(TS_ROWS),pageNo:'1',format:'1',sidoCd:'11'})) url.searchParams.set(k,v);
  let res, raw, stage = 'headers';
  const signal = AbortSignal.timeout(TS_TIMEOUT_MS);
  try {
    res = await fetch(url.toString(), {redirect:'manual',signal,headers:{Accept:'application/xml, text/xml;q=0.9'}});
    stage = 'body';
    raw = await res.text();
  } catch (e) {
    const timeout = signal.aborted || ['TimeoutError','AbortError'].includes(e?.name);
    throw new UpstreamError(timeout?'timeout':stage==='body'?'body_read_error':'network_or_tls_error',{stage});
  }
  // Portal error envelopes are XML. Never echo raw text.
  const xmlCode = raw.match(/<returnReasonCode>\s*(\d{1,2})\s*<\/returnReasonCode>/i)?.[1];
  if (xmlCode) throw new UpstreamError('provider_response_error',{providerCode:tsCode(xmlCode),httpStatus:res.status});
  if (!res.ok) throw new UpstreamError('http_error',{httpStatus:res.status});
  const {code,total,items} = tsParseXml(raw,listKey);
  if (items.length > TS_ROWS || items.length > total || (total > 0 && items.length === 0)) throw new UpstreamError('invalid_schema');
  return {status:'ok',mode:'authenticated_diagnostic',protocol:'https',format:'xml',operation,providerCode:code,total,received:items.length,
    scope:{sidoCd:'11'},sample:items.map(r=>tsSample(r,kind)),retrievedAt:new Date().toISOString(),observedAt:null};
}

function errorFields(e) {
  return e instanceof UpstreamError ? { code: e.code, ...e.detail } : { code: 'internal_error' };
}

// r8: Seoul stage review only; never returns occupancy or writes to KV.
const SEOUL_STAGE_MAP = [{"providerId":"171721","baseId":"100-2-000006:03b58a29be85c8233374","name":"세종로","baseAddress":"서울특별시 종로구 세종로 80-1(지하)","capacity":1260,"type":"노외","lat":37.573403,"lon":126.9759604},{"providerId":"171900","baseId":"101-2-000005:f49558b9b98f6d0c3205","name":"훈련원공원","baseAddress":"서울특별시 중구 을지로5가 40-3","capacity":873,"type":"노외","lat":37.56692913,"lon":127.0043893},{"providerId":"172935","baseId":"114-2-000001:2bb4a453dff42d873502","name":"웃우물","baseAddress":"서울특별시 양천구 신정동 943-25","capacity":79,"type":"노외","lat":37.52379115,"lon":126.8514218},{"providerId":"172937","baseId":"114-2-000002:79adb29f18c583e2e3d6","name":"목동체비지","baseAddress":"서울특별시 양천구 목동 908-26","capacity":55,"type":"노외","lat":37.536794,"lon":126.880647},{"providerId":"172970","baseId":"115-2-000007:eb139279807b60810733","name":"방화역(서)","baseAddress":"서울특별시 강서구 방화동 829-1","capacity":69,"type":"노외","lat":37.577574,"lon":126.812175},{"providerId":"173005","baseId":"115-2-000004:28071181a1ac27ad60e4","name":"가양3동","baseAddress":"서울특별시 강서구 가양동 1488-12","capacity":56,"type":"노외","lat":37.560338,"lon":126.859775},{"providerId":"173047","baseId":"115-2-000009:5539c84f55f634ae7b46","name":"가양역","baseAddress":"서울특별시 강서구 가양동 1480-10","capacity":79,"type":"노외","lat":37.56333,"lon":126.853082},{"providerId":"173452","baseId":"121-2-000001:746c6c455d0c76f3135d","name":"사당노외","baseAddress":"서울특별시 서초구 방배동 507-1","capacity":183,"type":"노외","lat":37.4752427,"lon":126.9839861},{"providerId":"173646","baseId":"123-2-000003:d60c92497dd0a79804a7","name":"신천유수지","baseAddress":"서울특별시 송파구 신천동 14","capacity":192,"type":"노외","lat":37.522315,"lon":127.102903},{"providerId":"173831","baseId":"109-2-000003:c8efebafd79693c97406","name":"도봉산","baseAddress":"서울특별시 도봉구 도봉동 282-26","capacity":142,"type":"노외","lat":37.68749583,"lon":127.0405739},{"providerId":"173867","baseId":"124-2-000001:eb009ebdc86b232c7175","name":"천호역","baseAddress":"서울특별시 강동구 천호동 455","capacity":1431,"type":"노외","lat":37.53850411,"lon":127.125129},{"providerId":"1037932","baseId":"116-2-000001:62ae0304c7b585c4c723","name":"구로디지털단지역","baseAddress":"서울특별시 구로구 구로동 810-3","capacity":91,"type":"노외","lat":37.48531492,"lon":126.9014944},{"providerId":"1167546","baseId":"117-1-000002:d7330129a7e563d41c13","name":"독산동 금천교","baseAddress":"서울특별시 금천구 독산동 1081-4","capacity":21,"type":"노상","lat":37.46681389,"lon":126.8894033},{"providerId":"1208601","baseId":"100-1-000029:cf430afd892a814942b0","name":"청계2(북2)","baseAddress":"서울특별시 종로구 관수동 91-4","capacity":9,"type":"노상","lat":37.56843336,"lon":126.9911997},{"providerId":"1234305","baseId":"116-1-000002:2447b8992f3da9fd0e57","name":"가마산고가밑","baseAddress":"서울특별시 구로구 구로동 414-13","capacity":18,"type":"노상","lat":37.49266454,"lon":126.8824865},{"providerId":"1247636","baseId":"105-2-000002:2cb665b86d71f48e7e15","name":"신설동","baseAddress":"서울특별시 동대문구 신설동 114-29","capacity":79,"type":"노외","lat":37.57267066,"lon":127.0241924},{"providerId":"1277144","baseId":"118-2-000001:88e39a1c2f8f58a6b9f1","name":"영등포구청역","baseAddress":"서울특별시 영등포구 당산동3가 370-3","capacity":137,"type":"노외","lat":37.524327,"lon":126.8955585},{"providerId":"1277145","baseId":"123-2-000001:4a9a2067384ffd9abef6","name":"잠실역","baseAddress":"서울특별시 송파구 신천동 27(지하)","capacity":357,"type":"노외","lat":37.514277,"lon":127.103294},{"providerId":"1277146","baseId":"105-2-000001:e70bdde5bcf20ed1cc76","name":"장안2동","baseAddress":"서울특별시 동대문구 장안동 286-9","capacity":80,"type":"노외","lat":37.57826388,"lon":127.0706008},{"providerId":"1277160","baseId":"118-2-000004:ce5423d003b5025ad7f0","name":"당산노외","baseAddress":"서울특별시 영등포구 당산동3가 2-1","capacity":236,"type":"노외","lat":37.526251,"lon":126.899559},{"providerId":"1366590","baseId":"120-2-000001:249d6e20683ac0102285","name":"신대방역","baseAddress":"서울특별시 관악구 신림동 498","capacity":60,"type":"노외","lat":37.48829247,"lon":126.914523},{"providerId":"1366903","baseId":"110-2-000002:0ebbaa4417578c7fbd11","name":"석계역","baseAddress":"서울특별시 노원구 월계동 50-9","capacity":70,"type":"노외","lat":37.61581538,"lon":127.0610792},{"providerId":"1367564","baseId":"118-1-000008:86748a8b7ef1888b0b3b","name":"해군본부앞","baseAddress":"서울특별시 영등포구 신길동 812","capacity":20,"type":"노상","lat":37.504395,"lon":126.921133},{"providerId":"1367792","baseId":"118-1-000001:4d755a902e39d26655a7","name":"당산고가밑","baseAddress":"서울특별시 영등포구 당산동5가 9-15","capacity":23,"type":"노상","lat":37.53258726,"lon":126.90071},{"providerId":"1372873","baseId":"109-2-000002:280f9f1a50e042069367","name":"도봉산역","baseAddress":"서울특별시 도봉구 도봉동 288-19","capacity":358,"type":"노외","lat":37.689721,"lon":127.0449195},{"providerId":"1386536","baseId":"100-2-000007:f2d9cf5bf7e647054f0f","name":"서울글로벌센터","baseAddress":"서울특별시 종로구 서린동 63","capacity":44,"type":"노외","lat":37.569834,"lon":126.9814806},{"providerId":"1437917","baseId":"118-2-000003:c2fa61e907e7992e8501","name":"영남","baseAddress":"서울특별시 영등포구 영등포동4가 123","capacity":570,"type":"노외","lat":37.519471,"lon":126.9025865},{"providerId":"1451938","baseId":"100-1-000012:51b3b0eee3d6bfabe293","name":"청계1(북)","baseAddress":"서울특별시 종로구 관철동 13-14","capacity":12,"type":"노상","lat":37.56900318,"lon":126.9875127},{"providerId":"1452024","baseId":"100-1-000026:edbc06f43c750db1a8b1","name":"청계5(동호로_북)","baseAddress":"서울특별시 종로구 종로5가 458-2","capacity":6,"type":"노상","lat":37.56967102,"lon":127.002583},{"providerId":"1452721","baseId":"100-1-000028:2bc383d1a3f1e9697c72","name":"청계2(북1)","baseAddress":"서울특별시 종로구 관수동 91-4","capacity":12,"type":"노상","lat":37.56843336,"lon":126.9911997},{"providerId":"1499707","baseId":"116-1-000001:34af4f704c3abde5de07","name":"대림역2","baseAddress":"서울특별시 구로구 구로동 73-9","capacity":31,"type":"노상","lat":37.49497371,"lon":126.8938632},{"providerId":"1545252","baseId":"118-1-000003:a62d49920f258fb48adc","name":"문래1동","baseAddress":"서울특별시 영등포구 문래동3가 54-12","capacity":11,"type":"노상","lat":37.51340449,"lon":126.8973225},{"providerId":"1562029","baseId":"118-1-000002:75da671a5fb57c11b1cb","name":"대림역","baseAddress":"서울특별시 영등포구 대림동 808-24","capacity":18,"type":"노상","lat":37.4927353,"lon":126.8955124},{"providerId":"1576126","baseId":"111-1-000002:8068ea966c739bcd837c","name":"진흥로","baseAddress":"서울특별시 은평구 역촌동 41-8","capacity":14,"type":"노상","lat":37.60176568,"lon":126.9206117},{"providerId":"1576514","baseId":"108-1-000001:8265cb1ca7fffc126b2b","name":"도봉로 15길","baseAddress":"서울특별시 강북구 미아동 458-7","capacity":16,"type":"노상","lat":37.61674547,"lon":127.0282393},{"providerId":"1576530","baseId":"118-1-000004:983c61fe3263c3a15cef","name":"원효대교 남단","baseAddress":"서울특별시 영등포구 여의도동 5","capacity":13,"type":"노상","lat":37.52063683,"lon":126.9344042},{"providerId":"1576703","baseId":"115-2-000003:98bce8d806e25a2b4185","name":"가양라이품","baseAddress":"서울특별시 강서구 가양동 1457-1","capacity":38,"type":"노외","lat":37.57170967,"lon":126.841653},{"providerId":"1583447","baseId":"105-1-000022:5eac8cebde063bb6fc19","name":"청계8(북)","baseAddress":"서울특별시 동대문구 신설동 109-2","capacity":38,"type":"노상","lat":37.57142462,"lon":127.0251495},{"providerId":"1588341","baseId":"114-2-000003:d9b4f8083e481b59bbeb","name":"신월4동","baseAddress":"서울특별시 양천구 신월동 411-1","capacity":46,"type":"노외","lat":37.52569689,"lon":126.8380819}];
async function seoulStageReview(env,u,now=Date.now()) {
  const base={revision:'r9',mode:'staging_review_only',candidateCount:SEOUL_STAGE_MAP.length,productionReady:false,productionWrite:false,displayAllowed:false};
  const out=(status,extra={},http=200)=>({body:{...base,status,...extra},http});
  if(typeof env.SEOUL_STAGE_KV?.get!=='function')return out('not_configured',{},503);
  let snapshot;try{snapshot=await env.SEOUL_STAGE_KV.get('seoul-parking-snapshot:staging','json');}catch{return out('kv_read_error',{},503);}
  if(snapshot===null)return out('no_full_snapshot');
  const m=snapshot?.metadata,rows=snapshot?.rows;
  const categories=['eligible','not_linked','vehicle_type_review','invalid_counts','stale_or_invalid_timestamp','invalid_identity'];
  const n=x=>Number.isSafeInteger(x)&&x>=0;
  if(m?.status!=='ok'||m.revision!=='seoul-collector-v1.1.0'||m.providerCode!=='INFO-000'||m.completeSnapshot!==true||m.productionReady!==false||m.productionWrite!==false||m.displayAllowed!==false||!['full_https','full_http'].includes(m.mode)||m.providerTotal!==122||m.received!==122||m.uniqueIds!==122||m.candidateCount!==39||m.candidateIdentityMatches!==39||!Array.isArray(rows)||rows.length<1||rows.length>39||m.eligibleCandidateCount!==rows.length||!categories.every(k=>n(m.counts?.[k]))||categories.reduce((s,k)=>s+m.counts[k],0)!==122||m.counts.eligible<rows.length)return out('invalid_snapshot',{},503);
  const at=Date.parse(m.retrievedAt);if(!Number.isFinite(at)||at>now)return out('invalid_timestamp',{},503);
  const map=new Map(SEOUL_STAGE_MAP.map(x=>[x.providerId,x]));const seen=new Set();let fresh=0,stale=0;
  for(const r of rows){const c=map.get(r?.seoulId),t=Date.parse(r?.sourceUpdatedAt);if(!c||seen.has(r.seoulId)||!n(r.total)||r.total!==c.capacity||!n(r.occupied)||r.occupied>r.total||!n(r.available)||r.available!==r.total-r.occupied||!Number.isFinite(t)||t>at||at-t>=1200000)return out('invalid_row',{},503);seen.add(r.seoulId);if(now-t<1200000&&now-at<1200000)fresh++;else stale++;}
  let records;try{const manifestRes=await env.ASSETS.fetch(new Request(u.origin+'/data/manifest.json'));if(!manifestRes.ok)throw Error();const manifest=await manifestRes.json();const shard=manifest.shards.find(s=>s.region==='서울');if(!shard||!/^part-[a-f0-9]+\.json$/.test(shard.file))throw Error();const res=await env.ASSETS.fetch(new Request(u.origin+'/data/'+shard.file));if(!res.ok)throw Error();records=await res.json();if(!Array.isArray(records))throw Error();}catch{return out('base_read_error',{},503);}
  const ids=new Map(),dupes=new Set();for(const b of records){if(ids.has(b.id))dupes.add(b.id);ids.set(b.id,b);}
  const matched=SEOUL_STAGE_MAP.filter(c=>{const b=ids.get(c.baseId);return b&&!dupes.has(c.baseId)&&b.region==='서울'&&b.kind==='공영'&&b.name===c.name&&b.address===c.baseAddress&&b.capacity===c.capacity&&b.type===c.type&&b.lat===c.lat&&b.lon===c.lon;}).length;
  const info={providerTotal:122,received:122,baseMatchedCount:matched,eligibleCandidateCount:rows.length,freshCandidateCount:fresh,staleCandidateCount:stale,retrievedAt:m.retrievedAt,sourceMode:m.mode};
  if(matched!==39)return out('base_changed',info,409);
  if(!fresh)return out('stale_data',info,503);
  const live={};
  for(const r of rows){const t=Date.parse(r.sourceUpdatedAt);if(now-t>=1200000||now-at>=1200000)continue;const c=map.get(r.seoulId);live[c.baseId]={provider:'서울 열린데이터광장',providerId:r.seoulId,capacity:r.total,available:r.available,observedAt:r.sourceUpdatedAt};}
  return {...out('ok',{...info,readyForReview:true}),live};
}

// r10: separate, read-only expanded snapshot review. Existing public r9 contract stays unchanged.
const SEOUL_EXPANDED_MAP = [...SEOUL_STAGE_MAP,...[{"providerId":"171730","baseId":"100-2-000004:0b3413b16ccc6fc5d3b9","name":"종묘","baseAddress":"서울특별시 종로구 훈정동 2","capacity":1312,"baseCapacity":1317,"type":"노외","lat":37.57313353,"lon":126.9948635},{"providerId":"172065","baseId":"102-2-000003:c8e69ca9668d85995599","name":"용산주차빌딩","baseAddress":"서울특별시 용산구 한강로2가 12-9","capacity":559,"baseCapacity":561,"type":"노외","lat":37.5342877,"lon":126.9653156},{"providerId":"172971","baseId":"115-2-000006:263169624fc67495c682","name":"방화역(동)","baseAddress":"서울특별시 강서구 방화동 830-4","capacity":67,"baseCapacity":66,"type":"노외","lat":37.57729223,"lon":126.813315},{"providerId":"172979","baseId":"115-2-000001:9985a81520415895ea11","name":"개화산역","baseAddress":"서울특별시 강서구 방화동 845","capacity":320,"baseCapacity":321,"type":"노외","lat":37.57213001,"lon":126.80519},{"providerId":"173553","baseId":"122-2-000001:250bcf4041ed3ff6dfc4","name":"수서역","baseAddress":"서울특별시 강남구 수서동 735","capacity":561,"baseCapacity":568,"type":"노외","lat":37.48785438,"lon":127.0999519},{"providerId":"173752","baseId":"123-2-000002:20aff10132cb7d36e31c","name":"복정역","baseAddress":"서울특별시 송파구 장지동 600-2","capacity":362,"baseCapacity":329,"type":"노외","lat":37.47014985,"lon":127.127733},{"providerId":"1575751","baseId":"115-2-000010:b9f23f43358b4b4ef5c5","name":"신방화역","baseAddress":"서울특별시 강서구 마곡동 739","capacity":198,"baseCapacity":199,"type":"노외","lat":37.5667867,"lon":126.8177876},{"providerId":"2877728","baseId":"121-2-000003:dbc8f0331365bef6cafa","name":"양재역","baseAddress":"서울특별시 서초구 양재동 23","capacity":885,"baseCapacity":894,"type":"노외","lat":37.4836851,"lon":127.0341178},{"providerId":"1366527","baseId":"102-2-000002:04b360efeec00352f413","name":"동작대교","baseAddress":"서울특별시 용산구 용산동6가 69-11(금강아산병원측 이촌지하차도 상부)","capacity":88,"baseCapacity":88,"type":"노외","lat":37.518016,"lon":126.9843841},{"providerId":"1372454","baseId":"116-2-000003:ee1bcd62220d4a9365f7","name":"대림노외","baseAddress":"서울특별시 구로구 구로동 120-3 외 8필지","capacity":93,"baseCapacity":93,"type":"노외","lat":37.492847,"lon":126.894332},{"providerId":"1451364","baseId":"100-1-000016:450d84dafb2a7eea995f","name":"청계7","baseAddress":"서울특별시 종로구 창신동 436-87","capacity":39,"baseCapacity":39,"type":"노상","lat":37.57000804,"lon":127.016534},{"providerId":"1496216","baseId":"122-1-000002:dac21e794717ad8e36c6","name":"압구정고가1","baseAddress":"서울특별시 강남구 신사동 668(압구정고가하부)","capacity":19,"baseCapacity":19,"type":"노상","lat":37.52643082,"lon":127.028448},{"providerId":"1496233","baseId":"122-1-000004:ed51d058d5a8a6138f85","name":"동호대교(남)","baseAddress":"서울특별시 강남구 압구정동 435(동호대교하부 올림픽대로 진입부)","capacity":18,"baseCapacity":18,"type":"노상","lat":37.52923653,"lon":127.0262531},{"providerId":"1496449","baseId":"122-1-000003:0952bfc5b8324ca48092","name":"압구정고가2","baseAddress":"서울특별시 강남구 신사동 668(압구정고가하부)","capacity":19,"baseCapacity":19,"type":"노상","lat":37.52643082,"lon":127.0284809},{"providerId":"1576313","baseId":"103-1-000002:14c853c0537a27e3fae7","name":"옥수역","baseAddress":"서울특별시 성동구 옥수동 401-1(옥수역7번출구 부근)","capacity":31,"baseCapacity":31,"type":"노상","lat":37.54219225,"lon":127.0170773},{"providerId":"1585237","baseId":"122-1-000001:ffff4494b20595cee906","name":"영동6교밑","baseAddress":"서울특별시 강남구 대치동 512-1(극동교회앞)","capacity":39,"baseCapacity":39,"type":"노상","lat":37.49509713,"lon":127.0703164}]];
async function seoulExpandedReview(env,u,now=Date.now()) {
  const base={revision:'r10',mode:'expanded_review_only',candidateCount:SEOUL_EXPANDED_MAP.length,productionReady:false,productionWrite:false,displayAllowed:false};
  const out=(status,extra={},http=200)=>({body:{...base,status,...extra},http});
  if(typeof env.SEOUL_STAGE_KV?.get!=='function')return out('not_configured',{},503);
  let snapshot;try{snapshot=await env.SEOUL_STAGE_KV.get('seoul-parking-snapshot:expanded-v1','json');}catch{return out('kv_read_error',{},503);}
  if(snapshot===null)return out('no_full_snapshot');
  const m=snapshot?.metadata,rows=snapshot?.rows;
  const categories=['eligible','not_linked','vehicle_type_review','invalid_counts','stale_or_invalid_timestamp','invalid_identity'];
  const n=x=>Number.isSafeInteger(x)&&x>=0;
  if(m?.status!=='ok'||m.revision!=='seoul-collector-v1.2.0'||m.providerCode!=='INFO-000'||m.completeSnapshot!==true||m.productionReady!==false||m.productionWrite!==false||m.displayAllowed!==false||!['full_https','full_http'].includes(m.mode)||m.providerTotal!==122||m.received!==122||m.uniqueIds!==122||m.candidateCount!==55||m.candidateIdentityMatches!==55||!Array.isArray(rows)||rows.length<1||rows.length>55||m.eligibleCandidateCount!==rows.length||!categories.every(k=>n(m.counts?.[k]))||categories.reduce((s,k)=>s+m.counts[k],0)!==122||m.counts.eligible<rows.length)return out('invalid_snapshot',{},503);
  const at=Date.parse(m.retrievedAt);if(!Number.isFinite(at)||at>now)return out('invalid_timestamp',{},503);
  const map=new Map(SEOUL_EXPANDED_MAP.map(x=>[x.providerId,x]));const seen=new Set();let fresh=0,stale=0;
  for(const r of rows){const c=map.get(r?.seoulId),t=Date.parse(r?.sourceUpdatedAt);if(!c||seen.has(r.seoulId)||!n(r.total)||r.total!==c.capacity||!n(r.occupied)||r.occupied>r.total||!n(r.available)||r.available!==r.total-r.occupied||!Number.isFinite(t)||t>at||at-t>=1200000)return out('invalid_row',{},503);seen.add(r.seoulId);if(now-t<1200000&&now-at<1200000)fresh++;else stale++;}
  let records;try{const manifestRes=await env.ASSETS.fetch(new Request(u.origin+'/data/manifest.json'));if(!manifestRes.ok)throw Error();const manifest=await manifestRes.json();const shard=manifest.shards.find(s=>s.region==='서울');if(!shard||!/^part-[a-f0-9]+\.json$/.test(shard.file))throw Error();const res=await env.ASSETS.fetch(new Request(u.origin+'/data/'+shard.file));if(!res.ok)throw Error();records=await res.json();if(!Array.isArray(records))throw Error();}catch{return out('base_read_error',{},503);}
  const ids=new Map(),dupes=new Set();for(const b of records){if(ids.has(b.id))dupes.add(b.id);ids.set(b.id,b);}
  const matched=SEOUL_EXPANDED_MAP.filter(c=>{const b=ids.get(c.baseId);return b&&!dupes.has(c.baseId)&&b.region==='서울'&&b.kind==='공영'&&b.name===c.name&&b.address===c.baseAddress&&b.capacity===(c.baseCapacity??c.capacity)&&b.type===c.type&&b.lat===c.lat&&b.lon===c.lon;}).length;
  const info={providerTotal:122,received:122,baseMatchedCount:matched,eligibleCandidateCount:rows.length,freshCandidateCount:fresh,staleCandidateCount:stale,retrievedAt:m.retrievedAt,sourceMode:m.mode};
  if(matched!==55)return out('base_changed',info,409);
  if(!fresh)return out('stale_data',info,503);
  const live={};
  for(const r of rows){const t=Date.parse(r.sourceUpdatedAt);if(now-t>=1200000||now-at>=1200000)continue;const c=map.get(r.seoulId);live[c.baseId]={provider:'서울 열린데이터광장',providerId:r.seoulId,capacity:r.total,baseCapacity:c.baseCapacity??c.capacity,available:r.available,observedAt:r.sourceUpdatedAt};}
  return {...out('ok',{...info,readyForReview:true}),live};
}

// r12: isolated 65-site review. Existing 39/55 public routes are unchanged.
const SEOUL_BATCH2_MAP = [...SEOUL_EXPANDED_MAP,...[{"providerId":"173424","baseId":"122-2-000004:426e49b8c0e8ae6818b1","name":"일원역","baseAddress":"서울특별시 강남구 일원본동 716-2","capacity":67,"baseCapacity":67,"type":"노외","lat":37.484686,"lon":127.08409},{"providerId":"173840","baseId":"124-2-000003:6b45ff0c20ed02864155","name":"볕우물","baseAddress":"서울특별시 강동구 암사1동 473-3","capacity":96,"baseCapacity":96,"type":"노외","lat":37.552364,"lon":127.135091},{"providerId":"1367120","baseId":"116-2-000002:199345fdfc3f98714207","name":"동구로","baseAddress":"서울특별시 구로구 구로4동 94-1","capacity":70,"baseCapacity":70,"type":"노외","lat":37.49157,"lon":126.8917},{"providerId":"1583862","baseId":"119-2-000003:b864aac7b001b148312d","name":"보라매상업","baseAddress":"서울특별시 동작구 신대방동 431-3","capacity":61,"baseCapacity":64,"type":"노외","lat":37.49044046,"lon":126.9229741},{"providerId":"1475224","baseId":"123-1-000001:30ddba77a93eec1eb6a5","name":"성내역(잠실나루역)","baseAddress":"서울특별시 송파구 신천동 11-1(잠실나루역 교차로부근)","capacity":27,"baseCapacity":28,"type":"노상","lat":37.517102,"lon":127.104999},{"providerId":"1563914","baseId":"118-1-000006:6974191f5d1d3e7ca965","name":"여의서로","baseAddress":"서울특별시 영등포구 여의도동 8-1","capacity":82,"baseCapacity":84,"type":"노상","lat":37.52866136,"lon":126.9301289},{"providerId":"1577094","baseId":"101-1-000024:2a1266dcd871935322f2","name":"마른내로","baseAddress":"서울특별시 중구 오장동 69-3","capacity":12,"baseCapacity":14,"type":"노상","lat":37.56461446,"lon":127.0002701},{"providerId":"1366600","baseId":"122-2-000002:e11c29334b09847d1def","name":"학여울역","baseAddress":"서울특별시 강남구 대치동 514","capacity":180,"baseCapacity":180,"type":"노외","lat":37.49567866,"lon":127.071912},{"providerId":"1576208","baseId":"116-1-000007:7ab59626357347415e1c","name":"온수역(남)","baseAddress":"서울특별시 구로구 온수동 51-26","capacity":41,"baseCapacity":42,"type":"노상","lat":37.49215028,"lon":126.8233807},{"providerId":"1576347","baseId":"101-1-000018:0d01659da5f7191a297a","name":"돈화문로","baseAddress":"서울특별시 중구 을지로3가 296-24(도로양쪽)","capacity":47,"baseCapacity":49,"type":"노상","lat":37.56523043,"lon":126.9926255}]];
async function seoulBatch2Review(env,u,now=Date.now()) {
  const base={revision:'r12',mode:'batch2_review_only',candidateCount:SEOUL_BATCH2_MAP.length,productionReady:false,productionWrite:false,displayAllowed:false};
  const out=(status,extra={},http=200)=>({body:{...base,status,...extra},http});
  if(typeof env.SEOUL_STAGE_KV?.get!=='function')return out('not_configured',{},503);
  let snapshot;try{snapshot=await env.SEOUL_STAGE_KV.get('seoul-parking-snapshot:expanded-v2','json');}catch{return out('kv_read_error',{},503);}
  if(snapshot===null)return out('no_full_snapshot');
  const m=snapshot?.metadata,rows=snapshot?.rows;
  const categories=['eligible','not_linked','vehicle_type_review','invalid_counts','stale_or_invalid_timestamp','invalid_identity'];
  const n=x=>Number.isSafeInteger(x)&&x>=0;
  if(m?.status!=='ok'||m.revision!=='seoul-collector-v1.3.0'||m.providerCode!=='INFO-000'||m.completeSnapshot!==true||m.productionReady!==false||m.productionWrite!==false||m.displayAllowed!==false||!['full_https','full_http'].includes(m.mode)||m.providerTotal!==122||m.received!==122||m.uniqueIds!==122||m.candidateCount!==65||m.candidateIdentityMatches!==65||!Array.isArray(rows)||rows.length<1||rows.length>65||m.eligibleCandidateCount!==rows.length||!categories.every(k=>n(m.counts?.[k]))||categories.reduce((s,k)=>s+m.counts[k],0)!==122||m.counts.eligible<rows.length)return out('invalid_snapshot',{},503);
  const at=Date.parse(m.retrievedAt);if(!Number.isFinite(at)||at>now)return out('invalid_timestamp',{},503);
  const map=new Map(SEOUL_BATCH2_MAP.map(x=>[x.providerId,x]));const seen=new Set();let fresh=0,stale=0;
  for(const r of rows){const c=map.get(r?.seoulId),t=Date.parse(r?.sourceUpdatedAt);if(!c||seen.has(r.seoulId)||!n(r.total)||r.total!==c.capacity||!n(r.occupied)||r.occupied>r.total||!n(r.available)||r.available!==r.total-r.occupied||!Number.isFinite(t)||t>at||at-t>=1200000)return out('invalid_row',{},503);seen.add(r.seoulId);if(now-t<1200000&&now-at<1200000)fresh++;else stale++;}
  let records;try{const manifestRes=await env.ASSETS.fetch(new Request(u.origin+'/data/manifest.json'));if(!manifestRes.ok)throw Error();const manifest=await manifestRes.json();const shard=manifest.shards.find(s=>s.region==='서울');if(!shard||!/^part-[a-f0-9]+\.json$/.test(shard.file))throw Error();const res=await env.ASSETS.fetch(new Request(u.origin+'/data/'+shard.file));if(!res.ok)throw Error();records=await res.json();if(!Array.isArray(records))throw Error();}catch{return out('base_read_error',{},503);}
  const ids=new Map(),dupes=new Set();for(const b of records){if(ids.has(b.id))dupes.add(b.id);ids.set(b.id,b);}
  const matched=SEOUL_BATCH2_MAP.filter(c=>{const b=ids.get(c.baseId);return b&&!dupes.has(c.baseId)&&b.region==='서울'&&b.kind==='공영'&&b.name===c.name&&b.address===c.baseAddress&&b.capacity===(c.baseCapacity??c.capacity)&&b.type===c.type&&b.lat===c.lat&&b.lon===c.lon;}).length;
  const info={providerTotal:122,received:122,baseMatchedCount:matched,eligibleCandidateCount:rows.length,freshCandidateCount:fresh,staleCandidateCount:stale,retrievedAt:m.retrievedAt,sourceMode:m.mode};
  if(matched!==65)return out('base_changed',info,409);
  if(!fresh)return out('stale_data',info,503);
  const live={};
  for(const r of rows){const t=Date.parse(r.sourceUpdatedAt);if(now-t>=1200000||now-at>=1200000)continue;const c=map.get(r.seoulId);live[c.baseId]={provider:'서울 열린데이터광장',providerId:r.seoulId,capacity:r.total,baseCapacity:c.baseCapacity??c.capacity,available:r.available,observedAt:r.sourceUpdatedAt};}
  return {...out('ok',{...info,readyForReview:true}),live};
}


export default { async fetch(req, env, ctx) {
  const u = new URL(req.url), origin = req.headers.get('Origin') || '';
  if (!u.pathname.startsWith('/api/')) {
    if (u.pathname.startsWith('/__cache/')) return new Response('Not found', { status: 404 });
    const res = await env.ASSETS.fetch(req);
    if (u.pathname.startsWith('/data/') || /\.(mjs|css)$/.test(u.pathname)) {
      const h = new Headers(res.headers);
      h.set('Access-Control-Allow-Origin', '*');
      h.set('Cache-Control', u.pathname.endsWith('manifest.json') ? 'no-cache' : 'public,max-age=3600');
      return new Response(res.body, { status: res.status, headers: h });
    }
    return res;
  }
  if (origin && !allowed.includes(origin) && origin !== u.origin) return json({ error: 'origin' }, 403, origin);
  if (req.method !== 'GET') return json({ error: 'method' }, 405, origin);

  try {
    if (u.pathname === '/api/diagnostics/seoul-batch2') { const result=await seoulBatch2Review(env,u); return json(result.body,result.http,origin); }
    if (u.pathname === '/api/diagnostics/seoul-expanded') { const result=await seoulExpandedReview(env,u); return json(result.body,result.http,origin); }
    if (u.pathname === '/api/diagnostics/seoul-stage') { const result=await seoulStageReview(env,u); return json(result.body,result.http,origin); }
    if (u.pathname === '/api/health') return json({
      version: VERSION, seoulConfigured: !!env.SEOUL_API_KEY,
      placesConfigured: !!env.KAKAO_REST_KEY, tsConfigured: !!env.TS_API_KEY, ts: 'diagnostics_only',
      seoulLiveMode: env.SEOUL_STAGE_PUBLIC==='enabled'?'staging_kv':'disabled', seoulStagePublic: env.SEOUL_STAGE_PUBLIC==='enabled', revision:'r13', seoulBatch2Mode: env.SEOUL_STAGE_PUBLIC==='enabled'&&env.SEOUL_EXPANDED_PUBLIC==='enabled'&&env.SEOUL_BATCH2_PUBLIC==='enabled'?'batch2_kv':'review_only', seoulExpandedMode: env.SEOUL_STAGE_PUBLIC==='enabled'&&env.SEOUL_EXPANDED_PUBLIC==='enabled'?'expanded_kv':'review_only'
    }, 200, origin);

    // V1.1.0 r1: read-only staging diagnostics; never publish parking counts.
    if (u.pathname === '/api/diagnostics/ts-kv') {
      const report = (status, extra = {}, http = 200) => json({
        status, workerVersion: VERSION, mode: 'staging_only',
        productionReady: false, ...extra
      }, http, origin);
      if (!env.PARKING_LIVE_KV) return report('not_configured', {}, 503);
      let snapshot;
      try {
        snapshot = await env.PARKING_LIVE_KV.get('ts-seoul-snapshot:staging', 'json');
      } catch { return report('kv_read_error', {}, 503); }
      if (snapshot === null) return report('no_data');
      const m = snapshot?.metadata, rows = snapshot?.rows;
      const valid = Array.isArray(rows) && rows.length > 0 && rows.length <= 400 &&
        m?.status === 'ok' && m.source === 'TS' && m.sidoCd === '11' &&
        m.format === 'xml' && m.productionReady === false &&
        m.providerTotal === rows.length && m.received === rows.length &&
        m.validUniqueRows === rows.length && m.duplicateRows === 0 &&
        m.invalidRows === 0 && m.sourceUpdatedAt === null;
      if (!valid) return report('invalid_snapshot', {}, 503);
      const now = Date.now();
      const start = Date.parse(m.startedAt), end = Date.parse(m.completedAt);
      const received = Date.parse(m.receivedAt);
      if (![start, end, received].every(Number.isFinite) ||
          start > end || end > now + 60000 || received > now + 60000 ||
          received < end - 60000) return report('invalid_timestamp', {}, 503);
      const ids = new Set();
      let oldest = end;
      for (const r of rows) {
        const t = Date.parse(r?.retrievedAt);
        if (typeof r?.tsId !== 'string' || !/^[0-9A-Za-z-]{1,80}$/.test(r.tsId) ||
            ids.has(r.tsId) || !Number.isSafeInteger(r.total) || r.total <= 0 ||
            !Number.isSafeInteger(r.available) || r.available < 0 || r.available > r.total ||
            r.sourceUpdatedAt !== null || !Number.isFinite(t) || t < start || t > end) {
          return report('invalid_row', {}, 503);
        }
        ids.add(r.tsId);
        oldest = Math.min(oldest, t);
      }
      const ageSeconds = Math.max(0, Math.floor((now - oldest) / 1000));
      const freshness = now - oldest > 1800000 ? 'expired' :
                        now - oldest > 1200000 ? 'delayed' : 'recently_collected';
      return report('ok', {
        received: rows.length, validUniqueRows: ids.size,
        completedAt: m.completedAt, receivedAt: m.receivedAt,
        oldestRetrievedAt: new Date(oldest).toISOString(), ageSeconds,
        freshness, sourceUpdatedAt: null, displayAllowed: false
      });
    }
    // V1.1.0 r4: opt-in public pilot, shared fail-closed validation; r2/r3 unchanged.
    if (u.pathname === '/api/diagnostics/ts-pilot' || u.pathname === '/api/preview/ts-pilot' || u.pathname === '/api/live/ts-pilot' || u.pathname === '/api/diagnostics/ts-mapping' || u.pathname === '/api/preview/ts-pilot-expanded' || u.pathname === '/api/live/ts-pilot-expanded' || u.pathname === '/api/diagnostics/ts-mapping-review-v3') {
      const reviewV3 = u.pathname === '/api/diagnostics/ts-mapping-review-v3';
      const mappingReview = u.pathname === '/api/diagnostics/ts-mapping' || reviewV3;
      const expanded = u.pathname.endsWith('/ts-pilot-expanded');
      const preview = u.pathname === '/api/preview/ts-pilot' || (expanded && u.pathname.startsWith('/api/preview/'));
      const publicPilot = u.pathname === '/api/live/ts-pilot' || (expanded && u.pathname.startsWith('/api/live/'));
      const revision = expanded ? 'r6' : publicPilot ? 'r4' : preview ? 'r3' : 'r2';
      // Explicit operator opt-in, independent from the protected preview token.
      if (publicPilot && env.PARKING_TS_PILOT_PUBLIC !== 'enabled') {
        return json({status:'pilot_disabled', pilotRevision:revision, displayAllowed:false}, 403, origin);
      }
      if (publicPilot && expanded && env.PARKING_TS_PILOT_EXPANDED !== 'enabled') {
        return json({status:'expansion_disabled', pilotRevision:'r6', displayAllowed:false}, 403, origin);
      }
      if (preview) {
        const secret = env.PARKING_PILOT_PREVIEW_TOKEN;
        if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{48,128}$/.test(secret)) {
          return json({status:'preview_disabled', displayAllowed:false}, 404, origin);
        }
        const auth = req.headers.get('Authorization') || '';
        const supplied = /^Bearer ([A-Za-z0-9_-]{48,128})$/.exec(auth)?.[1];
        if (!supplied) return json({status:'unauthorized', displayAllowed:false}, 401, origin);
        const enc = new TextEncoder();
        const a = await crypto.subtle.digest('SHA-256', enc.encode(secret));
        const b = await crypto.subtle.digest('SHA-256', enc.encode(supplied));
        // Workers provides timingSafeEqual; Web Crypto digest fallback supports local tests.
        let same;
        if (typeof crypto.subtle.timingSafeEqual === 'function') same = crypto.subtle.timingSafeEqual(a,b);
        else { let diff=0; const x=new Uint8Array(a), y=new Uint8Array(b);
          for (let i=0;i<x.length;i++) diff |= x[i]^y[i]; same=diff===0; }
        if (!same) return json({status:'unauthorized', displayAllowed:false}, 401, origin);
      }
      const report = (status, extra = {}, http = 200) => json({
        status, workerVersion: VERSION, pilotRevision: revision,
        ...(mappingReview ? {mappingRevision:reviewV3 ? 'r7' : 'r5', reviewOnly:true, publicDisplay:false, facilityMatched:132, facilityMissing:105} : {}),
        mode: publicPilot ? 'pilot_public' : 'staging_only',
        ...(publicPilot ? {source:'TS', freshnessBasis:'retrievedAt', publicDisplay:false} : {}),
        ...(preview ? {previewOnly:true, source:'TS', sourceUpdatedAt:null} : {}),
        productionReady: false, displayAllowed: false, sourceUpdatedAt: null,
        ...extra
      }, http, origin);
      const pilot = [
        {"baseId":"101-1-000021:67db8a349189d1bd3770","tsId":"04513-11191-00002-00-1","name":"서소문올리브타워옆 공영주차장","address":"서울특별시 중구 세종대로9길 41","distanceM":0.16,"capacity":16,"lat":37.56135823,"lon":126.9729963,"kind":"공영"},
        {"baseId":"101-1-000008:096cb6582d622deff971","tsId":"04527-11191-00001-00-1","name":"국제화재빌딩옆 공영주차장","address":"서울특별시 중구 소월로 16","distanceM":0.18,"capacity":12,"lat":37.55825725,"lon":126.9758167,"kind":"공영"},
        {"baseId":"123-2-000003:f728ee9fed1e52c7ccad","tsId":"05757-11291-00001-00-1","name":"마천동3","address":"서울특별시 송파구 마천로 301-1","distanceM":3.86,"capacity":47,"lat":37.4960533,"lon":127.149782,"kind":"공영"},
        {"baseId":"122-2-000004:7d85aef6aded0dab2880","tsId":"06244-11291-00001-00-1","name":"역삼1동문화센터","address":"서울특별시 강남구 역삼로 7길 16","distanceM":3.61,"capacity":118,"lat":37.4953545,"lon":127.0332497,"kind":"공영"},
        {"baseId":"122-2-000009:128045c73987239b1a4f","tsId":"06296-11291-00001-00-1","name":"논현로32길15","address":"서울특별시 강남구 논현로 32길15","distanceM":3.28,"capacity":16,"lat":37.48425157,"lon":127.0434027,"kind":"공영"},
        {"baseId":"121-2-000010:6228c449ce4124472cae","tsId":"06542-11291-00001-00-1","name":"언구비","address":"서울특별시 서초구 강남대로83길 55","distanceM":1.55,"capacity":51,"lat":37.5047241,"lon":127.0209708,"kind":"공영"},
        {"baseId":"121-2-000004:e781e969e59010b29023","tsId":"06576-11291-00001-00-1","name":"반포서래","address":"서울특별시 서초구 사평대로22길31","distanceM":4.67,"capacity":7,"lat":37.4981599,"lon":126.9978271,"kind":"공영"},
        {"baseId":"114-2-000018:9ca94da6a59c6ce11e95","tsId":"07922-11191-00001-00-1","name":"신영시장","address":"서울특별시 양천구 신월동 114-16","distanceM":0.0,"capacity":23,"lat":37.533088,"lon":126.836284,"kind":"공영"},
        {"baseId":"117-2-000009:c6554db2f7e6de8d4220","tsId":"08564-11291-00001-00-1","name":"시흥4동 효봉 주차장","address":"서울특별시 금천구 독산로50마길 6","distanceM":0.17,"capacity":69,"lat":37.46074109,"lon":126.9109725,"kind":"공영"}
      ];
      // r6: expanded routes are separate; legacy nine-site routes remain unchanged.
      if (mappingReview || expanded) pilot.push(
        {"baseId":"108-2-000009:6ba44a694da27193eae5","name":"우이동","address":"서울특별시 강북구 삼양로155길 33","capacity":82,"kind":"공영","lat":37.6567143,"lon":127.0115891,"distanceM":0.19,"tsId":"01006-11291-00002-00-1"},
        {"baseId":"108-2-000021:f05a6a1d76eacf105ba6","name":"가오리","address":"서울특별시 강북구 삼양로107길 30","capacity":120,"kind":"공영","lat":37.6416051,"lon":127.0149889,"distanceM":9.41,"tsId":"01034-11291-00001-00-1"},
        {"baseId":"108-2-000017:282350c4be7dc6a48e7a","name":"수유일공원","address":"서울특별시 강북구 삼양로79길 5","capacity":91,"kind":"공영","lat":37.6306612,"lon":127.0174444,"distanceM":4.84,"tsId":"01102-11291-00002-00-1"},
        {"baseId":"108-2-000016:03c9e7526f764858d56f","name":"오패산","address":"서울특별시 강북구 도봉로34길 54","capacity":76,"kind":"공영","lat":37.6220897,"lon":127.0311622,"distanceM":4.09,"tsId":"01162-11291-00001-00-1"},
        {"baseId":"108-2-000019:b9b18b544c66da92dbf1","name":"삼양마을공원","address":"서울특별시 강북구 삼양로47길 15","capacity":95,"kind":"공영","lat":37.622899,"lon":127.0182175,"distanceM":0.74,"tsId":"01184-11291-00001-00-1"},
        {"baseId":"108-2-000018:c3c0dbd679d2e08e60be","name":"대지시장길","address":"서울특별시 강북구 솔샘로 243-8","capacity":47,"kind":"공영","lat":37.6201434,"lon":127.0202413,"distanceM":4.56,"tsId":"01189-11291-00001-00-1"},
        {"baseId":"118-2-000001:726d85bb45af75202f9c","name":"영등포본동제1 공영주차장","address":"서울특별시 영등포구 영신로10길 15","capacity":194,"kind":"공영","lat":37.514358,"lon":126.909151,"distanceM":0.0,"tsId":"07307-11291-00001-00-1"},
        {"baseId":"118-2-000009:1bbbad0f872a25c8b7db","name":"영등포본동제2공영주차장","address":"서울특별시 영등포구 신길로60길 34","capacity":61,"kind":"공영","lat":37.51332414,"lon":126.914068,"distanceM":0.0,"tsId":"07315-11291-00001-00-1"},
        {"baseId":"118-2-000012:0476400afcab83b4d411","name":"대림1동공영주차장","address":"서울특별시 영등포구 대림로22길 2","capacity":155,"kind":"공영","lat":37.49314271,"lon":126.901609,"distanceM":0.0,"tsId":"07429-11291-00001-00-1"}
      );
      // r7: reviewed address/name aliases; diagnostic only, never on live/preview routes.
      if (reviewV3) pilot.push(
        {"baseId":"118-2-000004:41cdf46b9330fe42be62","name":"당산1동 공영주차장","address":"서울특별시 영등포구 양산로 147","kind":"공영","lat":37.523768,"lon":126.9000061,"distanceM":0.0,"capacity":91,"tsId":"07258-11291-00001-00-1"},
        {"baseId":"118-2-000026:ceaec301758dbb4a9c5d","name":"문래근린공원공영주차장","address":"서울특별시 영등포구 당산로1","kind":"공영","lat":37.51512033,"lon":126.8936472,"distanceM":0.0,"capacity":41,"tsId":"07296-11291-00001-00-1"},
        {"baseId":"114-1-000012:56e3e0145c772671a26a","name":"부영그린","address":"서울특별시 양천구 목동 908-35","kind":"공영","lat":37.536811,"lon":126.881493,"distanceM":0.0,"capacity":17,"tsId":"07984-11191-00001-00-1"}
      );
      if (!env.PARKING_LIVE_KV) return report('not_configured', {}, 503);
      let snapshot;
      try { snapshot = await env.PARKING_LIVE_KV.get('ts-seoul-snapshot:staging', 'json'); }
      catch { return report('kv_read_error', {}, 503); }
      if (snapshot === null) return report('no_data', {}, publicPilot ? 503 : 200);
      const m = snapshot?.metadata, rows = snapshot?.rows;
      if (!Array.isArray(rows) || rows.length < 1 || rows.length > 400 ||
          m?.status !== 'ok' || m.source !== 'TS' || m.sidoCd !== '11' ||
          m.format !== 'xml' || m.productionReady !== false ||
          m.providerTotal !== rows.length || m.received !== rows.length ||
          m.validUniqueRows !== rows.length || m.duplicateRows !== 0 ||
          m.invalidRows !== 0 || m.sourceUpdatedAt !== null) {
        return report('invalid_snapshot', {}, 503);
      }
      const now = Date.now(), start = Date.parse(m.startedAt), end = Date.parse(m.completedAt);
      const received = Date.parse(m.receivedAt);
      if (![start,end,received].every(Number.isFinite) || start > end ||
          end > now + 60000 || received > now + 60000 || received < end - 60000) {
        return report('invalid_timestamp', {}, 503);
      }
      const ts = new Map();
      let oldest = end;
      for (const r of rows) {
        const t = Date.parse(r?.retrievedAt);
        if (typeof r?.tsId !== 'string' || !/^[0-9A-Za-z-]{1,80}$/.test(r.tsId) ||
            ts.has(r.tsId) || !Number.isSafeInteger(r.total) || r.total <= 0 ||
            !Number.isSafeInteger(r.available) || r.available < 0 || r.available > r.total ||
            r.sourceUpdatedAt !== null || !Number.isFinite(t) || t < start || t > end) {
          return report('invalid_row', {}, 503);
        }
        ts.set(r.tsId, r);
        oldest = Math.min(oldest, t);
      }
      if (publicPilot && (end > now || received > now)) return report('invalid_timestamp', {}, 503);
      const ageMs = Math.max(0, now - oldest);
      const freshness = ageMs > 1800000 ? 'expired' : ageMs > 1200000 ? 'delayed' : 'recently_collected';
      const timing = {freshness, ageSeconds: Math.floor(ageMs / 1000),
        completedAt: m.completedAt, receivedAt: m.receivedAt};
      let base;
      try {
        const manifestResponse = await env.ASSETS.fetch(new Request(u.origin + '/data/manifest.json'));
        if (!manifestResponse.ok) throw new Error('manifest');
        const manifest = await manifestResponse.json();
        const shards = manifest.shards?.filter(s => s.region === '서울');
        if (shards?.length !== 1 || typeof shards[0].file !== 'string' ||
            !/^part-[0-9a-f]+\.json$/.test(shards[0].file)) throw new Error('shard');
        const baseResponse = await env.ASSETS.fetch(new Request(u.origin + '/data/' + shards[0].file));
        if (!baseResponse.ok) throw new Error('base');
        base = await baseResponse.json();
        if (!Array.isArray(base) || base.length !== shards[0].count) throw new Error('base_schema');
      } catch { return report('base_read_error', timing, 503); }
      const byId = new Map();
      const duplicates = new Set();
      for (const b of base) {
        if (byId.has(b?.id)) duplicates.add(b.id);
        byId.set(b?.id,b);
      }
      const sites = pilot.map(p => {
        const b = byId.get(p.baseId), r = ts.get(p.tsId);
        let state = 'matched';
        if (!b || duplicates.has(p.baseId) || b.region !== '서울' || b.kind !== p.kind ||
            b.name !== p.name || b.address !== p.address || b.capacity !== p.capacity ||
            b.lat !== p.lat || b.lon !== p.lon) state = 'base_changed';
        else if (!r) state = 'ts_missing';
        else if (r.total !== p.capacity) state = 'capacity_changed';
        return {name:p.name, state};
      });
      const matched = sites.filter(s => s.state === 'matched').length;
      if (preview || publicPilot) {
        // Fail closed on any mismatch or old data. Never promote staging to production.
        const finalAgeMs = Math.max(0, Date.now() - oldest);
        const finalFreshness = finalAgeMs > 1800000 ? 'expired' : finalAgeMs > 1200000 ? 'delayed' : 'recently_collected';
        const info = {...timing, freshness:finalFreshness, ageSeconds:Math.floor(finalAgeMs/1000),
          pilotCount:pilot.length, matchedCount:matched, reviewCount:pilot.length-matched, snapshotRows:rows.length};
        if (matched !== pilot.length) return report('review_required', info, 409);
        if (finalFreshness !== 'recently_collected') return report('stale_data', info, 503);
        const values = pilot.map(p => {
          const r = ts.get(p.tsId), ratio = r.available / r.total;
          return {baseId:p.baseId, name:p.name, total:r.total, available:r.available,
            occupancyPercent:Math.round((1-ratio)*100),
            availabilityState:r.available===0 ? 'full' : ratio<=0.2 ? 'busy' : ratio<=0.5 ? 'moderate' : 'available',
            retrievedAt:r.retrievedAt, sourceUpdatedAt:null};
        });
        if (publicPilot) return report('ok', {...info,
          displayAllowed:true, publicDisplay:true,
          oldestRetrievedAt:new Date(oldest).toISOString(),
          validUntil:new Date(oldest + 1200000).toISOString(),
          sites:values});
        return report('ok', {...info, readyForReview:true, sites:values});
      }
      return report(matched === pilot.length ? 'ok' : 'review_required', {
        ...timing, pilotCount: pilot.length, matchedCount: matched,
        reviewCount: pilot.length - matched, snapshotRows: rows.length,
        readyForReview: matched === pilot.length && freshness === 'recently_collected', sites
      });
    }
    // Fixed public sample only: no user-supplied URL or key, no production key, no raw rows returned.
    if (u.pathname === '/api/diagnostics/seoul') {
      const protocol = u.searchParams.get('protocol') || 'http';
      if (protocol !== 'http' && protocol !== 'https') return json({ error: 'protocol' }, 400, origin);
      const result = await cached(req, ctx, 'seoul-sample-v103-' + protocol, async () => {
        const page = await seoulPage(protocol, 'sample', 1, 5);
        return { status: 'ok', mode: 'public_sample', protocol,
          providerCode: page.providerCode, total: page.total, received: page.rows.length,
          retrievedAt: new Date().toISOString() };
      }, 60);
      return json(result, 200, origin);
    }


    // Fixed region/page and three allowed operations. Cache success AND failure to reduce quota use.
    if (u.pathname === '/api/diagnostics/ts') {
      const kind = u.searchParams.get('kind') || 'realtime';
      if (!Object.hasOwn(TS_OPS,kind)) return json({error:'kind'},400,origin);
      if (!env.TS_API_KEY) return json({status:'not_configured',code:'ts_key_missing'},200,origin);
      const result = await cached(req,ctx,'ts-diagnostic-v106-xml-'+kind,async()=>{
        const started = Date.now();
        let data;
        try { data = await tsDiagnostic(env,kind); }
        catch(e) { data = {status:'upstream_error',protocol:'https',format:'xml',operation:TS_OPS[kind][0],...errorFields(e)}; }
        return {...data, workerVersion:VERSION, timeoutMs:TS_TIMEOUT_MS, elapsedMs:Date.now()-started, testedAt:new Date().toISOString()};
      },300);
      return json(result,result.status==='ok'?200:502,origin);
    }

    if (u.pathname === '/api/places') {
      if (!env.KAKAO_REST_KEY) return json({ status: 'not_configured', places: [] }, 200, origin);
      const q = (u.searchParams.get('q') || '').trim();
      if (q.length < 2 || q.length > 80) return json({ error: 'query' }, 400, origin);
      const data = await fetchJson('https://dapi.kakao.com/v2/local/search/keyword.json?size=10&query=' + encodeURIComponent(q), {
        headers: { Authorization: 'KakaoAK ' + env.KAKAO_REST_KEY }
      });
      return json({ status: 'ok', places: (data.documents || []).map(x => ({
        name: x.place_name, address: x.road_address_name || x.address_name,
        lat: Number(x.y), lon: Number(x.x)
      })).filter(x => Number.isFinite(x.lat) && Number.isFinite(x.lon)) }, 200, origin);
    }

    // r13: opt-in 65-site endpoint; require fresh coverage of all prior 55 sites.
    if (u.pathname === '/api/live/seoul-batch2') {
      const off=(status)=>json({status,revision:'r13',live:{},displayAllowed:false,productionWrite:false},200,origin);
      if(env.SEOUL_STAGE_PUBLIC!=='enabled'||env.SEOUL_EXPANDED_PUBLIC!=='enabled'||env.SEOUL_BATCH2_PUBLIC!=='enabled') return off('not_configured');
      const checked=await seoulBatch2Review(env,u);
      if(checked.body.status!=='ok') return off(checked.body.status);
      if(!SEOUL_EXPANDED_MAP.every(c=>Object.hasOwn(checked.live,c.baseId)))return off('prior_coverage_incomplete');
      return json({status:'ok',revision:'r13',mode:'batch2_kv',source:'Seoul',live:checked.live,retrievedAt:checked.body.retrievedAt,providerRows:checked.body.received,matchedCount:Object.keys(checked.live).length,displayAllowed:true,productionWrite:false},200,origin);
    }
    // r11: opt-in 55-site endpoint, legacy r9 public contract is unchanged.
    if (u.pathname === '/api/live/seoul-expanded') {
      const off=(status)=>json({status,revision:'r11',live:{},displayAllowed:false,productionWrite:false},200,origin);
      if(env.SEOUL_STAGE_PUBLIC!=='enabled'||env.SEOUL_EXPANDED_PUBLIC!=='enabled') return off('not_configured');
      const checked=await seoulExpandedReview(env,u);
      if(checked.body.status!=='ok') return off(checked.body.status);
      // Do not replace the legacy feed with an expanded feed that lost a legacy site.
      if(!SEOUL_STAGE_MAP.every(c=>Object.hasOwn(checked.live,c.baseId)))return off('legacy_coverage_incomplete');
      return json({status:'ok',revision:'r11',mode:'expanded_kv',source:'Seoul',live:checked.live,retrievedAt:checked.body.retrievedAt,providerRows:checked.body.received,matchedCount:Object.keys(checked.live).length,displayAllowed:true,productionWrite:false},200,origin);
    }
    if (u.pathname === '/api/live/seoul') {
      if(env.SEOUL_STAGE_PUBLIC!=='enabled') return json({status:'not_configured',code:'seoul_stage_public_disabled',live:{},revision:'r9',displayAllowed:false},200,origin);
      // Only validated staging snapshots; no direct provider calls or writes.
      const checked=await seoulStageReview(env,u);
      if(checked.body.status!=='ok') return json({status:checked.body.status,live:{},revision:'r9',displayAllowed:false},200,origin);
      return json({status:'ok',revision:'r9',mode:'staging_kv',source:'Seoul',live:checked.live,retrievedAt:checked.body.retrievedAt,providerRows:checked.body.received,matchedCount:Object.keys(checked.live).length,displayAllowed:true,productionWrite:false},200,origin);
    }
    return json({ error: 'not found' }, 404, origin);
  } catch (e) {
    // Never return or log upstream URL, headers, raw exception or API key.
    return json({ status: 'upstream_error', error: '공급기관 조회 실패', ...errorFields(e) }, 502, origin);
  }
}};
