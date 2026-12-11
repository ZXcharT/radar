const prefix = '/market/data/';
const route = /^(?:(?:(?:industries|concepts)\/)?session-(?:today-v1|(?:previous|history)\/(?:\d{4}-\d{2}-\d{2}|latest))|equal-weight-v1|daily-v1|metric-(?:market|basis|limits|overseas|board-price|eastmoney-flow|tdx-flow(?:-index|-minute)?|tdx-member(?:s|-quotes|-minute)))\.json$/;
const responseHeaders = ['Content-Type', 'Content-Encoding', 'Cache-Control', 'ETag', 'Vary'];
const pooled = /^(?:industry-two|industry-three|concept)$/;
const versioned = /^(?:legacy|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

function status(code, headers = {}) {
  return new Response(null, { status: code, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function originFor(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    if (url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === '127.0.0.1') return url.origin;
  } catch {
    // Configuration errors are returned to the browser as a temporary data outage.
  }
  return null;
}

function cashflowCacheKey(url) {
  const { pathname, searchParams: query } = url;
  if (!pooled.test(query.get('pool') ?? '')) return null;
  let ttl;
  if (pathname === `${prefix}metric-tdx-flow.json` || pathname === `${prefix}metric-tdx-flow-index.json`) {
    const full = pathname === `${prefix}metric-tdx-flow.json`;
    const variant = full && (query.get('wire') === '1' || query.get('view') === '1');
    if (query.size !== (variant ? 2 : 1)) return null;
    ttl = 8;
  } else if (pathname === `${prefix}metric-tdx-flow-minute.json`) {
    const slot = query.get('slot');
    if (query.size !== 4 || !/^\d{4}-\d{2}-\d{2}$/.test(query.get('date') ?? '') ||
        !/^(?:0|[1-9]\d{0,2})$/.test(slot ?? '') || Number(slot) > 239 ||
        !versioned.test(query.get('version') ?? '')) return null;
    ttl = 60;
  } else return null;
  const key = new URL(url);
  key.searchParams.sort();
  return { request: new Request(key), ttl };
}

function cashflowClientResponse(body, headers, ifNoneMatch) {
  const output = new Headers(headers);
  output.set('Cache-Control', 'private, max-age=0, must-revalidate');
  if (ifNoneMatch && ifNoneMatch === output.get('ETag')) {
    output.delete('Content-Encoding');
    return new Response(null, { status: 304, headers: output });
  }
  return new Response(body, { headers: output });
}

export async function onRequest({ request, env, waitUntil }) {
  if (request.method !== 'GET') return status(405, { Allow: 'GET' });
  const url = new URL(request.url);
  if (!url.pathname.startsWith(prefix) || !route.test(url.pathname.slice(prefix.length))) return status(404);
  const origin = originFor(env.MARKET_DATA_ORIGIN);
  if (!origin) return status(503);
  const headers = new Headers({ Accept: 'application/json' });
  const ifNoneMatch = request.headers.get('If-None-Match');
  if (env.MARKET_DATA_ACCESS_ID || env.MARKET_DATA_ACCESS_SECRET) {
    if (!env.MARKET_DATA_ACCESS_ID || !env.MARKET_DATA_ACCESS_SECRET || !origin.startsWith('https:')) return status(503);
    headers.set('CF-Access-Client-Id', env.MARKET_DATA_ACCESS_ID);
    headers.set('CF-Access-Client-Secret', env.MARKET_DATA_ACCESS_SECRET);
  }
  // Only explicitly public board aggregates may bypass origin on an edge hit.
  const cache = env.MARKET_CASHFLOW_EDGE_CACHE === '1' && globalThis.caches?.default;
  const key = cache && cashflowCacheKey(url);
  if (key) {
    const hit = await cache.match(key.request).catch(() => undefined);
    if (hit) return cashflowClientResponse(hit.body, hit.headers, ifNoneMatch);
  } else if (ifNoneMatch) headers.set('If-None-Match', ifNoneMatch);
  try {
    const response = await fetch(origin + url.pathname + url.search, {
      headers, redirect: 'manual', signal: AbortSignal.timeout(7_500),
    });
    if (response.status === 404) return status(response.status);
    const retryAfter = response.headers.get('Retry-After');
    if (response.status === 202 || response.status === 429 || response.status === 503 && retryAfter &&
        url.pathname.startsWith(prefix + 'metric-tdx-member')) {
      return status(response.status, retryAfter ? { 'Retry-After': retryAfter } : {});
    }
    const isJson = /^application\/json\b/i.test(response.headers.get('Content-Type') ?? '');
    if (response.status !== 304 && (response.status !== 200 || !isJson)) return status(503);
    const outputHeaders = new Headers();
    for (const name of responseHeaders) {
      if (response.headers.has(name)) outputHeaders.set(name, response.headers.get(name));
    }
    if (key && response.status === 200) {
      const sharedHeaders = new Headers(outputHeaders);
      sharedHeaders.set('Cache-Control', `public, max-age=${key.ttl}`);
      const store = cache.put(key.request, new Response(response.clone().body, { headers: sharedHeaders })).catch(() => {});
      if (waitUntil) waitUntil(store);
      else await store;
      return cashflowClientResponse(response.body, outputHeaders, ifNoneMatch);
    }
    return new Response(response.body, { status: response.status, headers: outputHeaders });
  } catch {
    return status(503);
  }
}
