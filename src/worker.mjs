// BiteVoyage Parking Navigator — Worker V1.1.0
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
    if (u.pathname === '/api/health') return json({
      version: VERSION, seoulConfigured: !!env.SEOUL_API_KEY,
      placesConfigured: !!env.KAKAO_REST_KEY, tsConfigured: !!env.TS_API_KEY, ts: 'diagnostics_only',
      seoulLiveMode: liveMode(env)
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

    if (u.pathname === '/api/live/seoul') {
      if (!env.SEOUL_API_KEY) return json({ status: 'not_configured', live: {} }, 200, origin);
      const mode = liveMode(env);
      // Explicit operator opt-in only after provider terms and transport risk are reviewed.
      if (mode === 'disabled') return json({ status: 'not_configured', code: 'seoul_live_disabled', live: {} }, 200, origin);
      const rows = await cached(req, ctx, 'seoul-live-v102-' + mode, () => seoul(env, mode), 60);
      const m = await (await env.ASSETS.fetch(new Request(u.origin + '/data/manifest.json'))).json();
      const shard = m.shards.find(s => s.region === '서울');
      if (!shard) return json({ status: 'no_base_data', live: {} }, 200, origin);
      const ps = await (await env.ASSETS.fetch(new Request(u.origin + '/data/' + shard.file))).json();
      let cross = {};
      try { cross = await (await env.ASSETS.fetch(new Request(u.origin + '/data/seoul-crosswalk.json'))).json(); } catch {}
      const live = joinSeoul(ps, rows, cross);
      return json({ status: 'ok', live, retrievedAt: new Date().toISOString(),
        providerRows: rows.length, matchedCount: Object.keys(live).length }, 200, origin);
    }
    return json({ error: 'not found' }, 404, origin);
  } catch (e) {
    // Never return or log upstream URL, headers, raw exception or API key.
    return json({ status: 'upstream_error', error: '공급기관 조회 실패', ...errorFields(e) }, 502, origin);
  }
}};
