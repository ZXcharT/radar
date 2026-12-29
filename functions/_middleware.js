// Only these four mutable pointers and their content-addressed shards leave the site.
const POINTER = /^\/(?:macro\/state|radar_manifest|radar_data_latest|sector_rankings\/manifest)\.json$/;
const SHARD = /^\/(?:macro\/batches\/batch-\d{8}-r\d+-[a-f0-9]{10}\/(?:manifest|series|summary)|macro\/dispersion\/builds\/dispersion-\d{8}-[a-f0-9]{12}\/(?:manifest|latest180|years\/\d{4})|radar_data\/(?:(?:dates|members)\/\d{4}-\d{2}-\d{2}|rank_history|constituents)\.[a-f0-9]{12}|sector_rankings\/(?:macro|radar)\/dates\/\d{8}\.[a-f0-9]{12})\.json$/;
const DIRECT = 'https://amv.onechartlab.com/public-data';
const SECONDARY = 'https://into.onechartlab.com/public-data';

// Use static constants only. No incoming URL, user input or server config enters the page.
const BOOT = String.raw`<script id="onechart-public-data">
(() => {
  const pointer = ${POINTER}, shard = ${SHARD};
  const origins = ['${DIRECT}', '${SECONDARY}'];
  const original = window.fetch.bind(window);
  if (!window.AbortController) return;
  let preferred = 0;

  async function read(url, options, budget) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, budget);
    options.signal?.addEventListener('abort', cancel, { once: true });
    try {
      const response = await original(url, {
        signal: controller.signal, credentials: 'omit', mode: 'cors',
        redirect: 'error', referrerPolicy: 'no-referrer', cache: options.cache,
        priority: options.priority
      });
      if ([401,403,429].includes(response.status) || response.headers.has('Retry-After')) return response;
      if (response.status !== 200 || !/^application\/json\b/i.test(response.headers.get('Content-Type') || '')) {
        throw Error('unavailable snapshot');
      }
      // A stalled body must trigger failover even after a successful HTTP status.
      const body = await response.arrayBuffer();
      if (!body.byteLength) throw Error('empty snapshot');
      return new Response(body, { headers: { 'Content-Type': 'application/json' } });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
    }
  }

  window.fetch = async (input, options = {}) => {
    if ((typeof input !== 'string' && !(input instanceof URL)) ||
        options?.method && options.method !== 'GET' || options?.headers || options?.body ||
        options?.credentials === 'include' || options?.integrity) return original(input, options);
    const url = new URL(input, document.baseURI);
    const path = url.pathname;
    const mutable = pointer.test(path);
    if (url.origin !== location.origin || url.username || url.password || url.search ||
        !(mutable || shard.test(path))) return original(input, options);
    const settings = { ...options, cache: mutable ? 'no-store' : options?.cache };
    const small = mutable && path !== '/radar_data_latest.json';
    for (const index of [preferred, 1 - preferred]) {
      if (settings.signal?.aborted) throw settings.signal.reason || new DOMException('Aborted','AbortError');
      try {
        const response = await read(origins[index] + path, settings, small ? 2600 : 12000);
        if (response.ok) preferred = index;
        return response;
      } catch (error) {
        if (settings.signal?.aborted) throw settings.signal.reason || error;
      }
    }
    // The same-origin compatibility handler never substitutes an old build's pointer.
    return original(input, settings);
  };
})();
</script>`;

async function proxy(request, path, next) {
  const mutable = POINTER.test(path);
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), 10000);
  try {
    const response = await fetch(DIRECT + path, {
      method: request.method, redirect: 'manual', signal: timer.signal,
      headers: { 'Accept': 'application/json' }
    });
    // Old immutable links may predate the mirror's retained snapshots.
    if (!mutable && response.status === 404) return next();
    if (response.status === 200 && /^application\/json\b/i.test(response.headers.get('content-type') || '')) {
      const headers = new Headers({
        'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': mutable ? 'no-store' : 'public, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*'
      });
      const revision = response.headers.get('X-OneChart-Revision');
      if (/^[0-9a-f]{40}$/.test(revision || '')) headers.set('X-OneChart-Revision', revision);
      return new Response(request.method === 'HEAD' ? null : response.body, { headers });
    }
  } catch {
    // Fail closed for a missing or unavailable current manifest.
  } finally {
    clearTimeout(timeout);
  }
  return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
}

export async function onRequest({ request, next }) {
  const path = new URL(request.url).pathname;
  if (!['GET','HEAD'].includes(request.method)) return next();
  if (POINTER.test(path) || SHARD.test(path)) return proxy(request, path, next);
  if (!['/macro/', '/macro/index.html', '/cashflow', '/cashflow/'].includes(path)) return next();
  const page = await next();
  if (page.status !== 200 || !/^text\/html\b/i.test(page.headers.get('Content-Type') || '')) return page;
  const headers = new Headers(page.headers);
  for (const key of ['ETag', 'Last-Modified', 'Content-Length']) headers.delete(key);
  headers.set('Cache-Control', 'no-store');
  const response = new Response(page.body, { headers });
  if (request.method === 'HEAD') return response;
  return new HTMLRewriter().on('head', {
    element(head) { head.prepend(BOOT, { html: true }); }
  }).transform(response);
}
