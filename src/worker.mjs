// BiteVoyage Parking Navigator — Worker V1.0.3
// Seoul sample diagnostics are independent of the production API secret.
import { seoulRow, joinSeoul } from './providers.mjs';

const allowed = ['https://www.bitevoyage.com', 'https://bitevoyage.com'];
const SEOUL_HOST = 'openapi.seoul.go.kr:8088';
const VERSION = '1.0.3';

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
      placesConfigured: !!env.KAKAO_REST_KEY, ts: 'requires verified provider contract',
      seoulLiveMode: liveMode(env)
    }, 200, origin);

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
