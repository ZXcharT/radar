const prefix = '/market/data/';
const route = /^(?:(?:(?:industries|concepts)\/)?session-(?:today-v1|(?:previous|history)\/(?:\d{4}-\d{2}-\d{2}|latest))|equal-weight-v1|metric-(?:market|basis|limits|overseas))\.json$/;
const responseHeaders = ['Content-Type', 'Content-Encoding', 'Cache-Control', 'ETag', 'Vary'];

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

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') return status(405, { Allow: 'GET' });
  const url = new URL(request.url);
  if (!url.pathname.startsWith(prefix) || !route.test(url.pathname.slice(prefix.length))) return status(404);
  const origin = originFor(env.MARKET_DATA_ORIGIN);
  if (!origin) return status(503);
  const headers = new Headers({ Accept: 'application/json' });
  const ifNoneMatch = request.headers.get('If-None-Match');
  if (ifNoneMatch) headers.set('If-None-Match', ifNoneMatch);
  if (env.MARKET_DATA_ACCESS_ID || env.MARKET_DATA_ACCESS_SECRET) {
    if (!env.MARKET_DATA_ACCESS_ID || !env.MARKET_DATA_ACCESS_SECRET || !origin.startsWith('https:')) return status(503);
    headers.set('CF-Access-Client-Id', env.MARKET_DATA_ACCESS_ID);
    headers.set('CF-Access-Client-Secret', env.MARKET_DATA_ACCESS_SECRET);
  }
  try {
    const response = await fetch(origin + url.pathname + url.search, {
      headers, redirect: 'manual', signal: AbortSignal.timeout(7_500),
    });
    if (response.status === 202 || response.status === 404) return status(response.status);
    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      return status(429, retryAfter ? { 'Retry-After': retryAfter } : {});
    }
    const isJson = /^application\/json\b/i.test(response.headers.get('Content-Type') ?? '');
    if (response.status !== 304 && (response.status !== 200 || !isJson)) return status(503);
    const outputHeaders = new Headers();
    for (const name of responseHeaders) {
      if (response.headers.has(name)) outputHeaders.set(name, response.headers.get(name));
    }
    return new Response(response.body, { status: response.status, headers: outputHeaders });
  } catch {
    return status(503);
  }
}
