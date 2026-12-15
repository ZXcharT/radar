const delayedOrigin = 'https://push2delay2.eastmoney.com';
const quoteOrigin = 'https://push2.eastmoney.com';
const alternateOrigin = 'https://push2test.eastmoney.com';
const origins = [delayedOrigin, alternateOrigin, quoteOrigin];
const memberId = /^(?:1\.6|0\.[03])/;
const boardCode = /^BK\d{4}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const stampPattern = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::00)?$/;
const chinaOffset = 8 * 60 * 60_000;
const morningStart = 9 * 60 + 31;
const morningEnd = 11 * 60 + 30;
const afternoonStart = 13 * 60 + 1;
const afternoonEnd = 15 * 60;
const morningSlots = morningEnd - morningStart + 1;
const curveConcurrency = 6;
const cache = new WeakMap();
// Older day shards still include these manually hidden Eastmoney boards.
const hiddenBoardCodes = new Set(['BK1680', 'BK1681', 'BK1682', 'BK1749', 'BK1750', 'BK1751', 'BK1752']);

export const eastmoneyLiveTtlMs = 60_000;
export const eastmoneyRankLimit = 15;
export const eastmoneyPoolTypes = Object.freeze({
  'industry-two': '二级行业',
  'industry-three': '三级行业',
  concept: '概念板块',
  style: '风格板块',
});

export function eastmoneyBoardVisible(code) {
  return typeof code !== 'string' || !hiddenBoardCodes.has(code.replace(/\.DC$/, ''));
}

export function eastmoneyPoolCodes(records, pool) {
  const type = eastmoneyPoolTypes[pool];
  return [...new Set(records.filter(row => row?.type === type && /^BK\d{4}\.DC$/.test(row.ts_code) &&
      eastmoneyBoardVisible(row.ts_code))
    .map(row => row.ts_code.slice(0, -3)))].sort();
}

function amount(value) {
  if (typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    value = Number(value);
  }
  return Number.isFinite(value) ? value : null;
}

export function parseEastmoneyRank(payload) {
  const { diff } = payload?.data ?? {};
  if (payload?.rc !== 0 || !diff || typeof diff !== 'object') return null;
  return Object.values(diff).flatMap(row => {
    const code = row?.f12;
    const name = typeof row?.f14 === 'string' ? row.f14.trim() : '';
    const netIn = amount(row?.f62);
    return typeof code === 'string' && boardCode.test(code) && eastmoneyBoardVisible(code) && name && netIn !== null ?
      [{ code, name, netIn }] : [];
  });
}

function sessionSlot(time) {
  if (!time) return -1;
  const [hour, minute] = time.split(':').map(Number);
  if (minute > 59) return -1;
  const index = hour * 60 + minute;
  if (index >= morningStart && index <= morningEnd) return index - morningStart;
  if (index >= afternoonStart && index <= afternoonEnd) return index - afternoonStart + morningSlots;
  return -1;
}

export function parseEastmoneyCurve(payload, code, date, latestMinute = '15:00') {
  const data = payload?.data;
  if (payload?.rc !== 0 || typeof code !== 'string' || !boardCode.test(code) || data?.code !== code ||
      String(data.market) !== '90' || !Array.isArray(data.klines)) return [];
  const points = new Map();
  for (const row of data.klines) {
    if (typeof row !== 'string') continue;
    const [stamp, raw] = row.split(',');
    const parts = stampPattern.exec(stamp);
    const value = amount(raw);
    if (!parts || parts[1] !== date || value === null) continue;
    const time = parts[2];
    if (time > latestMinute || sessionSlot(time) < 0) continue;
    // A conflicting duplicate leaves that minute unavailable.
    points.set(time, points.has(time) && points.get(time) !== value ? null : value);
  }
  return [...points].filter(([, value]) => value !== null).sort(([left], [right]) => left.localeCompare(right));
}

function latestTradingMinute(date, clock) {
  if (date < clock.slice(0, 10)) return '15:00';
  const time = clock.slice(11, 16);
  if (time < '09:31') return null;
  if (time > '11:30' && time < '13:01') return '11:30';
  return time > '15:00' ? '15:00' : time;
}

export function eastmoneyDelayMinutes(date, observed, now = Date.now()) {
  const clock = new Date(now + chinaOffset).toISOString();
  if (date !== clock.slice(0, 10)) return null;
  const expected = sessionSlot(latestTradingMinute(date, clock));
  const actual = sessionSlot(observed);
  return expected < 0 || actual < 0 ? null : Math.max(0, expected - actual);
}

function uniqueBoards(rows) {
  const seen = new Set();
  return rows.filter(({ code }) => {
    if (seen.has(code)) return false;
    seen.add(code);
    return true;
  });
}

async function readPayload(origin, path, query, { fetchQuote, signal }) {
  const url = new URL(path, origin);
  url.search = new URLSearchParams(query);
  const response = await fetchQuote(url, {
    credentials: 'omit', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
  });
  if (!response.ok) throw new Error('Eastmoney request failed');
  return response.json();
}

async function readRows(path, query, { fetchQuote, signal, useAlternateHosts }, parse) {
  const candidates = useAlternateHosts ? origins : origins.slice(0, 1);
  for (const origin of candidates) {
    signal.throwIfAborted();
    try {
      const rows = parse(await readPayload(origin, path, query, { fetchQuote, signal }));
      if (rows?.length) return rows;
    } catch {
      signal.throwIfAborted();
    }
  }
  throw new Error('No valid Eastmoney response for ' + path);
}

// Fetch the board's own roster and quotes together. Stable code order avoids
// skipping or repeating stocks when their performance changes between pages.
async function memberPages(origin, code, options) {
  const members = new Map();
  const size = 100;
  let total;
  for (let page = 1; ; page++) {
    options.signal.throwIfAborted();
    const payload = await readPayload(origin, '/api/qt/clist/get', {
      fs: 'b:' + code + ' f:!50', fid: 'f12', po: '0', pn: String(page), pz: String(size),
      np: '1', fltt: '2', invt: '2', fields: 'f12,f13,f14,f2,f3,f5,f62,f124',
    }, options);
    const data = payload?.data;
    total ??= data?.total;
    if (payload?.rc !== 0 || !Number.isInteger(total) || total < 1 || total > 6000 ||
        data.total !== total || !Array.isArray(data.diff) || data.diff.length !== Math.min(size, total - members.size)) {
      throw new Error('Incomplete Eastmoney membership');
    }
    for (const row of data.diff) {
      const id = row?.f13 + '.' + row?.f12;
      if (typeof row?.f12 !== 'string' || !/^\d+\.\d{6}$/.test(id) || members.has(id)) {
        throw new Error('Invalid Eastmoney member identity');
      }
      members.set(id, row);
    }
    if (members.size === total) return members;
  }
}

// The alternate feed has a different board taxonomy. Request only the exact
// Shanghai/Shenzhen A shares from the official roster, never its board list.
async function currentMemberQuotes(members, options) {
  const ids = [...members.keys()].filter(id => memberId.test(id));
  const result = new Map();
  for (let start = 0; start < ids.length; start += 100) {
    const batch = ids.slice(start, start + 100);
    const payload = await readPayload(alternateOrigin, '/api/qt/ulist.np/get', {
      secids: batch.join(','), fields: 'f12,f13,f14,f2,f3,f5,f62,f124', fltt: '2', np: '1',
    }, options);
    const rows = payload?.data?.diff;
    if (payload?.rc !== 0 || !Array.isArray(rows) || rows.length !== batch.length) {
      throw new Error('Incomplete member quotes');
    }
    for (const row of rows) {
      const id = row?.f13 + '.' + row?.f12;
      if (!batch.includes(id) || result.has(id) || members.get(id).f14 !== row.f14) {
        throw new Error('Unexpected member quote');
      }
      result.set(id, row);
    }
  }
  return result;
}

function rankMemberQuotes(members, date, now) {
  const localNow = new Date(now + chinaOffset).toISOString();
  if (localNow.slice(0, 10) !== date) throw new Error('Eastmoney trading date changed');
  const rows = [];
  let expected = 0;
  for (const [id, row] of members) {
    // The radar ranks Shanghai and Shenzhen A shares only.
    if (!memberId.test(id)) continue;
    expected++;
    const stamp = amount(row.f124);
    if (!Number.isInteger(stamp) || stamp <= 0 || stamp * 1000 > now ||
        !(amount(row.f2) > 0 && amount(row.f5) > 0) || typeof row.f14 !== 'string' || !row.f14.trim()) continue;
    const local = new Date(stamp * 1000 + chinaOffset).toISOString();
    const time = local.slice(11, 16);
    if (local.slice(0, 10) !== date || time < '09:30') continue;
    const net = amount(row.f62);
    const slot = sessionSlot(latestTradingMinute(date, local) ?? '09:31');
    rows.push({ stock_code: row.f12 + (id.startsWith('1.') ? '.SH' : '.SZ'), stock_name: row.f14.trim(),
      time, slot, pct_change: amount(row.f3), main_net_amount: net === null ? null : net / 1e8 });
  }
  // Use the same two-trading-minute tolerance as the stock quote reader.
  // A delayed feed has its own timestamp, not the board chart's clock.
  const newest = Math.max(...rows.map(row => row.slot));
  const metrics = {};
  for (const key of ['pct_change', 'main_net_amount']) {
    const valid = rows.filter(row => row[key] !== null && row.slot >= newest - 2);
    if (!valid.length) continue;
    const times = valid.map(row => row.time).sort();
    const limit = valid.length >= 10 ? 5 : valid.length;
    const sorted = direction => valid.toSorted((a, b) =>
      direction * (a[key] - b[key]) || a.stock_code.localeCompare(b.stock_code))
      .slice(0, limit).map(({ stock_code, stock_name, [key]: value }) => ({ stock_code, stock_name, value }));
    const last = times.at(-1);
    metrics[key] = { status: valid.length < 10 ? 'available_limited_sample' : 'available',
      sample_size: valid.length, expected, first: times[0], last, delay: eastmoneyDelayMinutes(date, last, now),
      top: sorted(-1), bottom: sorted(1) };
  }
  if (!Object.keys(metrics).length) throw new Error('No dated Eastmoney member quotes');
  return metrics;
}

export async function readEastmoneyMembers({ code, date, signal, fetchQuote = globalThis.fetch, now }) {
  const clock = () => now ?? Date.now();
  if (!boardCode.test(code) || !eastmoneyBoardVisible(code) ||
      date !== new Date(clock() + chinaOffset).toISOString().slice(0, 10)) {
    throw new Error('No current Eastmoney membership');
  }
  const budget = AbortSignal.timeout(10_000);
  const request = signal ? AbortSignal.any([signal, budget]) : budget;
  // Never splice two feeds, a published daily list, or a prior day into a ranking.
  for (const origin of [quoteOrigin, delayedOrigin]) {
    try {
      const members = await memberPages(origin, code, { fetchQuote, signal: request });
      request.throwIfAborted();
      const metrics = rankMemberQuotes(members, date, clock());
      if (origin === delayedOrigin) {
        try {
          const quotes = await currentMemberQuotes(members, { fetchQuote, signal: request });
          request.throwIfAborted();
          const current = rankMemberQuotes(quotes, date, clock());
          if (Object.keys(metrics).every(key => current[key]?.last >= metrics[key].last)) return current;
        } catch {
          // A timed-out supplement must not discard the complete, dated fallback.
          signal?.throwIfAborted();
        }
      }
      return metrics;
    } catch {
      request.throwIfAborted();
    }
  }
  throw new Error('Eastmoney member quotes unavailable');
}

async function readRank(sign, options) {
  const rows = await readRows('/api/qt/clist/get', {
    fid: 'f62', po: sign > 0 ? '1' : '0', pz: String(eastmoneyRankLimit), pn: '1', np: '1', fltt: '2', invt: '2',
    fs: 'm:90+t:2', fields: 'f12,f14,f62',
  }, options, parseEastmoneyRank);
  const sorted = rows.filter(row => row.netIn * sign > 0)
    .sort((a, b) => (b.netIn - a.netIn) * sign || a.code.localeCompare(b.code));
  return uniqueBoards(sorted).slice(0, eastmoneyRankLimit);
}

async function readPoolRank(codes, options) {
  const allowed = new Set(codes.filter(eastmoneyBoardVisible));
  if (!allowed.size) throw new Error('No visible Eastmoney board pool');
  const rows = uniqueBoards(await readRows('/api/qt/ulist.np/get', {
    secids: [...allowed].map(code => '90.' + code).join(','), fields: 'f12,f14,f62', fltt: '2', np: '1',
  }, options, payload => parseEastmoneyRank(payload)?.filter(row => allowed.has(row.code))));
  const ranked = sign => rows.filter(row => row.netIn * sign > 0)
    .sort((a, b) => (b.netIn - a.netIn) * sign || a.code.localeCompare(b.code)).slice(0, eastmoneyRankLimit);
  return { candidates: [...ranked(1), ...ranked(-1)], partial: rows.length < allowed.size };
}

export async function readEastmoneyLive({ date, pool, codes, signal, fetchQuote = globalThis.fetch, now,
  useAlternateHosts = false, force = false, onProgress } = {}) {
  signal?.throwIfAborted();
  const time = () => now ?? Date.now();
  const chinaTime = () => new Date(time() + chinaOffset).toISOString();
  const clock = chinaTime();
  const today = clock.slice(0, 10);
  date ??= today;
  const requested = new Date(date + 'T00:00:00Z');
  if (typeof date !== 'string' || !datePattern.test(date) || !Number.isFinite(requested.getTime()) ||
      requested.toISOString().slice(0, 10) !== date || date > today || !latestTradingMinute(date, clock)) {
    throw new Error('No current Eastmoney trading minutes');
  }
  if (pool && (!Object.hasOwn(eastmoneyPoolTypes, pool) || !Array.isArray(codes) || !codes.length ||
      codes.some(code => !boardCode.test(code)))) throw new Error('No Eastmoney board pool');
  const cacheId = pool ? pool + ':' + codes.join(',') : '';
  let savedReports = cache.get(fetchQuote);
  if (!savedReports) cache.set(fetchQuote, savedReports = new Map());
  const saved = savedReports.get(pool);
  if (!force && saved?.data.date === date && saved.useAlternateHosts === useAlternateHosts &&
      saved.cacheId === cacheId && time() >= saved.at && time() - saved.at < eastmoneyLiveTtlMs) return saved.data;

  const deadline = AbortSignal.timeout(12_000);
  const request = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const options = { fetchQuote, signal: request, useAlternateHosts };
  let candidates, rankPartial;
  if (pool) {
    ({ candidates, partial: rankPartial } = await readPoolRank(codes, options));
  } else {
    const ranks = await Promise.allSettled([readRank(1, options), readRank(-1, options)]);
    candidates = uniqueBoards(ranks.flatMap(rank => rank.value ?? []));
    rankPartial = ranks.some(rank => rank.status === 'rejected');
  }
  signal?.throwIfAborted();
  // On a cold browser read, start a few from both sides. Keep final rank order unchanged.
  const positives = candidates.filter(row => row.netIn > 0);
  const negatives = candidates.filter(row => row.netIn < 0);
  const schedule = onProgress && positives.length + negatives.length === candidates.length
    ? Array.from({length: Math.max(positives.length, negatives.length)}, (_, i) =>
        [positives[i], negatives[i]]).flat().filter(Boolean)
    : candidates;
  const remaining = schedule.values();
  const curves = new Map();
  await Promise.all(Array.from({ length: Math.min(curveConcurrency, candidates.length) }, async () => {
    while (!request.aborted) {
      const board = remaining.next().value;
      if (!board) return;
      try {
        const points = await readRows('/api/qt/stock/fflow/kline/get', {
          secid: '90.' + board.code, klt: '1', lmt: '0', fields1: 'f1,f2,f3,f7', fields2: 'f51,f52',
        }, options, payload => parseEastmoneyCurve(payload, board.code, date, latestTradingMinute(date, chinaTime())));
        curves.set(board.code, points);
        if (onProgress && curves.size === curveConcurrency && curves.size < candidates.length && !request.aborted) {
          const boards = candidates.filter(row => curves.has(row.code))
            .map(row => ({ ...row, points: curves.get(row.code) }));
          onProgress({ date, pool, boards, partial: true, refreshing: true });
        }
      } catch {
        // Validated curves from the other boards remain available.
      }
    }
  }));
  signal?.throwIfAborted();

  const boards = candidates.flatMap(board => {
    const points = curves.get(board.code);
    return points ? [{ ...board, points }] : [];
  });
  const observed = boards.map(board => board.points.at(-1)[0]).sort().at(-1);
  if (!observed) throw new Error('No current Eastmoney board curves');
  const expectedPoints = sessionSlot(observed) + 1;
  const partial = rankPartial || boards.length < candidates.length ||
    boards.some(board => board.points.length !== expectedPoints);
  const data = { date, observedAt: date + 'T' + observed + ':00+08:00', boards, partial };
  if (pool) data.pool = pool;
  savedReports.set(pool, { at: time(), data, useAlternateHosts, cacheId });
  return data;
}
