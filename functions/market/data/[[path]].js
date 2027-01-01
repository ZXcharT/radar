const prefix = '/market/data/';
const route = /^(?:(?:(?:industries|concepts)\/)?session-(?:today-v1|(?:previous|history)\/(?:\d{4}-\d{2}-\d{2}|latest))|equal-weight-v1|daily-v1|metric-(?:etf-penetration|market|basis|limits|overseas|board-price|eastmoney-flow|tdx-flow(?:-index|-minute)?|tdx-member(?:s|-quotes|-minute)))\.json$/;
const responseHeaders = ['Content-Type', 'Content-Encoding', 'Cache-Control', 'ETag', 'Vary'];
const pooled = /^(?:industry-two|industry-three|concept)$/;
const versioned = /^(?:legacy|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const pairedAccept = 'application/x-ndjson, application/json';
const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
const openUtcMs = 90 * minuteMs; // Shanghai 09:30
const firstMorning = 9 * 60 + 31;
const firstAfternoon = 13 * 60 + 1;

function tradingSlot(time) {
  for (const [start, offset] of [[firstMorning, 0], [firstAfternoon, 120]]) {
    if (time >= start && time < start + 120) return time - start + offset;
  }
  return -1;
}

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

// Share just the fixed public dashboard aggregates. Never cache arbitrary ticker lists,
// progress probes, accounts, user preferences, exports or incomplete snapshots.
function dashboardKey(url) {
  const route = url.pathname.slice(prefix.length);
  const q = url.searchParams;
  const day = q.get('date');
  const validDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '');
  if (!validDay(day)) return null;
  if (route === 'session-today-v1.json') {
    if (q.size !== 2 || q.get('ids') !== 'tdx:880003') return null;
  } else if (route === 'metric-limits.json') {
    if (q.size !== 2 || !['up','down','broken'].includes(q.get('pool'))) return null;
  } else if (route === 'metric-basis.json') {
    if (q.size !== 2 || !validDay(q.get('previousDate')) || q.get('previousDate') >= day) return null;
  } else return null;
  const key = new URL(url);
  key.searchParams.sort();
  // Epoch in the internal key keeps a late write out of the next window, even at midnight.
  key.searchParams.set('_window', String(Math.floor(Date.now() / 2000)));
  return { request: new Request(key), ttl: 2, accepts(data) {
    if (data?.date !== day || data.pending || data.stale || data.sample || data.refreshing) return false;
    if (route === 'metric-limits.json') return data.pools?.[q.get('pool')]?.complete === true;
    if (route === 'metric-basis.json') return data.previousDate === q.get('previousDate') &&
      ['IF', 'IH', 'IC', 'IM'].every(id => data.products?.[id]?.values?.some(Number.isFinite));
    return data.schema === 'onechart-market-session-v1' && data.instruments?.length === 1 &&
      data.instruments[0]?.id === 'tdx:880003' && data.instruments[0].current?.length > 0;
  } };
}

function validPacket(packet, scope, date, slot, version) {
  return packet?.basis === 'total-net' && packet.scope === scope && packet.date === date &&
    !packet.stale && !packet.persistFailed && !packet.pending && !packet.loading && !packet.sample && !packet.refreshing &&
    packet.slot === slot && versioned.test(version) && packet.version === version &&
    Array.isArray(packet.rows) && packet.rows.length > 0 &&
    packet.rows.every(row => Array.isArray(row) && row.length === 8);
}

// Only a scheduled poll may reuse an advancing same-minute reply. A manual
// refresh or a poll before collection completes must still reach the origin.
function cashflowPollKey(url) {
  const scope = url.searchParams.get('pool');
  const cursor = /^(\d{4}-\d{2}-\d{2})\.(0|[1-9]\d{0,2})$/.exec(url.searchParams.get('since'));
  const now = Date.now();
  const minute = new Date(now + 8 * 3600_000).toISOString().slice(0, 16);
  if (url.searchParams.size !== 2 || !cursor || cursor[1] !== minute.slice(0, 10) || Number(cursor[2]) >= 239) return null;
  const last = Number(cursor[2]);
  const time = Math.floor(now / minuteMs + 8 * 60) % 1440;
  const current = tradingSlot(time);
  if (current <= last) return null;
  const key = new URL(url);
  key.searchParams.sort();
  const window = Math.floor(now / minuteMs);
  key.searchParams.set('_minute', String(window));
  return { request: new Request(key), ttl: 60, expiresAt: (window + 1) * minuteMs, accepts(data) {
    if (data?.basis !== 'total-net' || data.scope !== scope || data.date !== cursor[1] ||
        typeof data.observedAt !== 'string' || !data.observedAt.startsWith(minute + ':') ||
        data.pending || data.sample || data.stale || data.persistFailed || data.refreshing || data.loading ||
        !Array.isArray(data.versions) || data.versions.length > 240 || !versioned.test(data.versions[last]) ||
        !Array.isArray(data.packets) || !data.packets.length || data.packets.length > 16) return false;
    const slots = data.versions.flatMap((v, slot) => slot > last && v ? [slot] : []);
    return slots.at(-1) === current && slots.length === data.packets.length &&
      data.packets.every((p, i) => validPacket(p, scope, data.date, slots[i], data.versions[slots[i]]));
  } };
}

function cashflowCacheKey(url, scheduled, paired) {
  const { pathname, searchParams: query } = url;
  const scope = query.get('pool');
  if (!pooled.test(scope ?? '')) return null;
  const key = new URL(url);
  key.searchParams.sort();
  let revision;
  if (pathname === `${prefix}metric-tdx-flow.json` || pathname === `${prefix}metric-tdx-flow-index.json`) {
    const full = pathname === `${prefix}metric-tdx-flow.json`;
    if (!full && scheduled && query.has('since')) return cashflowPollKey(url);
    if (full && query.has('after')) {
      revision = query.get('after');
      if (query.size !== 3 || !/^[0-9a-f]{24}$/.test(revision) || !['1', '2', '3'].includes(query.get('wire'))) return null;
    } else {
      const variant = full && (['1', '3'].includes(query.get('wire')) || ['1', 'compact'].includes(query.get('view')));
      if (query.size !== (variant ? 2 : 1)) return null;
    }
    // A daily key also fences delayed writes across the open and isolates
    // long-lived entries from older deployments using the plain URL.
    const session = Math.floor((Date.now() - openUtcMs) / dayMs);
    key.searchParams.set('_session', String(session));
    if (paired) key.searchParams.set('_pair', '3');
    return { request: new Request(key), ttl: 8, revision, snapshot: true,
      expiresAt: (session + 1) * dayMs + openUtcMs };
  } else if (pathname === `${prefix}metric-tdx-flow-minute.json`) {
    const slot = query.get('slot');
    const date = query.get('date');
    const version = query.get('version');
    if (query.size !== 4 || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ||
        !/^(?:0|[1-9]\d{0,2})$/.test(slot ?? '') || Number(slot) > 239 ||
        !versioned.test(version ?? '')) return null;
    // A legacy journal has no unique revision for corrections.
    return { request: new Request(key), ttl: version === 'legacy' ? 60 : 3600,
      accepts: data => validPacket(data, scope, date, Number(slot), version) };
  }
  return null;
}

function cacheLifetime(key, headers) {
  const now = Date.now();
  let ttl = key.ttl;
  if (key.snapshot) {
    const reopen = Number(headers.get('X-OneChart-Flow-Reopen'));
    if (Number.isSafeInteger(reopen) && reopen % dayMs === openUtcMs && reopen > now) {
      ttl = reopen - now > dayMs ? 2 * 3600 : 30 * 60;
    }
  }
  // Use the remaining time at insertion, not the duration at request start.
  return key.expiresAt ? Math.min(ttl, Math.floor((key.expiresAt - now) / 1000)) : ttl;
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
  if (url.pathname === prefix + 'metric-etf-penetration.json' && url.search) return status(404);
  const origin = originFor(env.MARKET_DATA_ORIGIN);
  if (!origin) return status(503);
  const paired = url.pathname === prefix + 'metric-tdx-flow.json' && url.searchParams.size === 2 &&
    pooled.test(url.searchParams.get('pool') ?? '') && url.searchParams.get('view') === 'compact' &&
    request.headers.get('Accept') === pairedAccept;
  const headers = new Headers({ Accept: paired ? pairedAccept : 'application/json' });
  const ifNoneMatch = request.headers.get('If-None-Match');
  if (env.MARKET_DATA_ACCESS_ID || env.MARKET_DATA_ACCESS_SECRET) {
    if (!env.MARKET_DATA_ACCESS_ID || !env.MARKET_DATA_ACCESS_SECRET || !origin.startsWith('https:')) return status(503);
    headers.set('CF-Access-Client-Id', env.MARKET_DATA_ACCESS_ID);
    headers.set('CF-Access-Client-Secret', env.MARKET_DATA_ACCESS_SECRET);
  }
  const cache = globalThis.caches?.default;
  const scheduled = request.headers.get('X-OneChart-Poll') === '1';
  const flow = /^metric-(?:tdx-flow(?:-index|-minute)?|eastmoney-flow)\.json$/.test(url.pathname.slice(prefix.length));
  const manual = request.headers.get('X-OneChart-Refresh') === '1';
  const key = cache && ((!manual && env.MARKET_CASHFLOW_EDGE_CACHE === '1' && cashflowCacheKey(url, scheduled, paired)) ||
    (env.MARKET_DASHBOARD_EDGE_CACHE === '1' && dashboardKey(url)));
  let outcome = key ? 'MISS' : 'BYPASS';
  if (flow && url.pathname.includes('metric-tdx-flow') && !key) {
    if (env.MARKET_CASHFLOW_EDGE_CACHE !== '1') outcome = 'OFF';
    else if (!cache) outcome = 'UNAVAILABLE';
  }
  // Timings belong to this request only, never to the cached object. Do not
  // forward arbitrary origin headers, query strings or user identifiers.
  const timings = [];
  function measured(reply) {
    if (flow) reply.headers.set('Server-Timing', ['flow-cache;desc=' + outcome, ...timings].join(', '));
    return reply;
  }
  if (key) {
    const start = Date.now();
    let hit;
    try { hit = await cache.match(key.request); }
    catch { outcome = 'ERROR'; }
    timings.push('flow-lookup;dur=' + (Date.now() - start));
    if (hit?.status === 200 && (!key.expiresAt || Date.now() < key.expiresAt)) {
      outcome = 'HIT';
      return measured(cashflowClientResponse(hit.body, hit.headers, ifNoneMatch));
    }
  } else if (ifNoneMatch) headers.set('If-None-Match', ifNoneMatch);
  const start = Date.now();
  try {
    const response = await fetch(origin + url.pathname + url.search, {
      headers, redirect: 'manual', signal: AbortSignal.timeout(7_500),
    });
    if (flow) {
      timings.push('flow-upstream;dur=' + (Date.now() - start));
      const prepare = response.headers.get('Server-Timing');
      if (/^flow-prepare;dur=\d{1,6}\.\d$/.test(prepare ?? '')) timings.push(prepare);
    }
    if (response.status === 404) return measured(status(response.status));
    const retryAfter = response.headers.get('Retry-After');
    if (response.status === 202 || response.status === 429 || response.status === 503 && retryAfter) {
      return measured(status(response.status, retryAfter ? { 'Retry-After': retryAfter } : {}));
    }
    const type = response.headers.get('Content-Type') ?? '';
    const allowed = /^application\/json\b/i.test(type) || paired && /^application\/x-ndjson(?:;|$)/i.test(type);
    if (response.status !== 304 && (response.status !== 200 || !allowed)) return measured(status(503));
    const outputHeaders = new Headers();
    for (const name of responseHeaders) {
      if (response.headers.has(name)) outputHeaders.set(name, response.headers.get(name));
    }
    if (key && response.status === 200) {
      // A revision miss legitimately returns the *current full snapshot*.
      // Never store that fallback under a client-supplied revision.
      if (!outputHeaders.has('ETag') || response.headers.has('Set-Cookie') ||
          /no-store/i.test(outputHeaders.get('Cache-Control') ?? '') ||
          key.revision && response.headers.get('X-OneChart-Flow-Revision') !== key.revision) {
        return measured(new Response(response.body, { headers: outputHeaders }));
      }
      const store = (async () => {
        const copy = response.clone();
        let body = copy.body;
        if (key.accepts) {
          body = await copy.arrayBuffer();
          if (!key.accepts(JSON.parse(new TextDecoder().decode(body)))) return;
        }
        const ttl = cacheLifetime(key, response.headers);
        if (ttl < 1) return;
        const sharedHeaders = new Headers(outputHeaders);
        sharedHeaders.set('Cache-Control', `public, max-age=${ttl}`);
        await cache.put(key.request, new Response(body, { headers: sharedHeaders }));
      })().catch(() => {});
      if (waitUntil) waitUntil(store);
      else await store;
      return measured(cashflowClientResponse(response.body, outputHeaders, ifNoneMatch));
    }
    return measured(new Response(response.body, { status: response.status, headers: outputHeaders }));
  } catch {
    return measured(status(503));
  }
}
