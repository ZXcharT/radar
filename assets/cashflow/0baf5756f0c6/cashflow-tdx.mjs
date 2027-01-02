import { fullSession } from './charts.mjs';
import { MINUTES, minuteLabel } from './session.mjs';
import { bindCashflowBoardKeys, bindCashflowPriceShape, bindCashflowChartControls, createCashflowViewport, drawCashflowPlot, flowRankGap,
  assignFlowColors, bindCashflowAxisMode, bindCashflowRankingRows, drawCashflowStock, lastVisibleSlot, lineAtPointer, markRankedBoard, minuteNetChange,
  cashflowSortHeaders, nextCashflowSort, renderMemberNotice, revealRankedBoard } from './cashflow-plot.mjs';
import { createBoardPriceLayer } from './cashflow-board-price.mjs';
export { flowTimeTicks } from './cashflow-plot.mjs';

const rankLimit = 15;
const amountUnit = '亿元';
const metricLabels = { main: '主力', active: '主买', combined: '综合' };
const columns = ['main', 'active', 'combined', 'turnover', 'cap'];
const toAmountUnit = net => net == null ? null : net / 1e8;
const averageNet = (main, active) => Number.isFinite(main) && Number.isFinite(active) ? main / 2 + active / 2 : null;
const memberValue = (main, active, metric) => ({ main, active, combined: averageNet(main, active) })[metric];
const validPrice = price => Number.isFinite(price) && price > 0;
const priceChange = (price, prior) => validPrice(price) && validPrice(prior) ? (price / prior - 1) * 100 : null;
const memberSort = direction => (a, b) =>
  Number(Number.isFinite(b.value)) - Number(Number.isFinite(a.value)) ||
  (Number.isFinite(a.value) ? (a.value - b.value) * direction : 0) || a.code.localeCompare(b.code);

export function rankMembers(members, metric) {
  return rankMemberValues(members.map(([code, main, active]) => ({ code, value: memberValue(main, active, metric) })));
}

function rankMemberValues(rows) {
  const valid = rows.filter(row => Number.isFinite(row.value));
  // The legacy detail shows the full available sample in either order below ten members.
  const limit = valid.length >= 10 ? 5 : valid.length;
  const sorted = order => valid.toSorted(memberSort(order)).slice(0, limit);
  return { size: valid.length, top: sorted(-1), bottom: sorted(1) };
}

const memberColumns = { quotes: ['price', 'change'], funds: ['main', 'active', 'combined'] };
const memberBatchSize = 40;

// Sort the full roster before rendering a window of rows. Missing quotes and
// unpaired net amounts stay unranked, including when sorting ascending.
export function sortedCashflowMembers(roster, sample, { key, order }) {
  const quotes = memberColumns.quotes.includes(key);
  const byCode = new Map();
  if (quotes) {
    for (const [code, , price, prior] of sample?.quotes ?? []) {
      byCode.set(code, { price: validPrice(price) ? price : null, change: priceChange(price, prior) });
    }
  } else {
    for (const [code, main, active] of sample?.members ?? []) {
      byCode.set(code, { main, active, combined: averageNet(main, active) });
    }
  }
  return roster.map(([code, name]) => {
    const values = byCode.get(code) ?? {};
    return { code, name, values, value: values[key] ?? null };
  }).sort(memberSort(order));
}

const minuteSlots = new Map(Array.from({ length: MINUTES }, (_, slot) => [minuteLabel(slot), slot]));

export function memberPricePoints(points, previousClose) {
  const series = Array.from({ length: MINUTES }, () => ({ price: null, percent: null }));
  for (const [time, price] of points) {
    const slot = minuteSlots.get(time);
    if (slot === undefined || !validPrice(price)) continue;
    series[slot] = { price, percent: priceChange(price, previousClose) };
  }
  return series;
}

function observation(values, slot, window) {
  if (window === 'minute') return minuteNetChange(values, slot);
  const current = values?.[slot];
  return Number.isFinite(current) ? current : null;
}

export function flowValues(board, slot, metric, window) {
  const main = observation(board.main, slot, window);
  const active = observation(board.active, slot, window);
  const hasPair = board.paired?.[slot] === true && (window === 'total' || board.paired?.[slot - 1] === true);
  const combined = hasPair ? averageNet(main, active) : null;
  const net = { main, active, combined }[metric];
  const amounts = metric === 'active' ? board.activeAmount : board.mainAmount;
  const turnover = observation(amounts ?? board.amount, slot, window);
  return {
    amount: toAmountUnit(net),
    turnover: net != null && turnover > 0 ? net / turnover * 100 : null,
    cap: net != null && board.priorCap > 0 ? net / board.priorCap * 1000 : null,
    main: toAmountUnit(main),
    active: toAmountUnit(active),
    combined: toAmountUnit(combined),
  };
}

export function createNetSeriesReader() {
  const cache = new WeakMap();
  return (board, through, metric, window) => {
    let entry = cache.get(board);
    if (!entry || entry.metric !== metric || entry.window !== window) {
      entry = { metric, window, values: [] };
      cache.set(board, entry);
    }
    // A single-metric line needs no turnover, market-cap or pairing calculations.
    const series = metric === 'main' || metric === 'active' ? board[metric] : null;
    for (let slot = entry.values.length; slot <= through; slot++) {
      entry.values.push(series ? toAmountUnit(observation(series, slot, window)) : flowValues(board, slot, metric, window).amount);
    }
    return entry.values.slice(0, through + 1);
  };
}

export function sortFlows(rows, key, order) {
  return [...rows].sort((left, right) => {
    const a = left.values[key], b = right.values[key];
    if (Number.isFinite(a) && Number.isFinite(b) && a !== b) return (a - b) * order;
    if (Number.isFinite(a) !== Number.isFinite(b)) return Number.isFinite(a) ? -1 : 1;
    return left.board.code.localeCompare(right.board.code);
  });
}

export function rankFlows(rows, key) {
  const valid = rows.filter(row => Number.isFinite(row.values[key]));
  return {
    in: sortFlows(valid.filter(row => row.values[key] > 0), key, -1).slice(0, rankLimit),
    out: sortFlows(valid.filter(row => row.values[key] < 0), key, 1).slice(0, rankLimit),
  };
}

export function placeFlowMarks(points, top, bottom) {
  const marks = points.map(point => ({ ...point })).sort((a, b) => a.y - b.y);
  const gap = flowRankGap(top, bottom, marks.length);
  let next = top;
  for (const mark of marks) {
    mark.labelY = Math.max(next, mark.y);
    next = mark.labelY + gap;
  }
  next = bottom;
  for (const mark of marks.toReversed()) {
    mark.labelY = Math.max(top, Math.min(next, mark.labelY));
    next = mark.labelY - gap;
  }
  return marks;
}

const midday = MINUTES / 2 - .5;

const element = (tag, label) => Object.assign(document.createElement(tag), { textContent: label });
const display = (value, digits = 2) => {
  if (!Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return (rounded > 0 ? '+' : '') + rounded.toFixed(digits);
};
const tone = value => value > 0 ? 'in' : value < 0 ? 'out' : '';
const digitsFor = key => key === 'cap' ? 3 : 2;

// Only cold opens negotiate two JSON lines. Bytes can split anywhere, including
// inside a board name. Do not parse the replay until the overview is accepted.
async function readPairedOverview(response, signal, onReplay) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  signal.addEventListener('abort', () => reader.cancel().catch(() => {}), { once: true });
  let head = '';
  for (;;) {
    const { value, done } = await reader.read();
    signal.throwIfAborted();
    if (done) throw new Error('Missing funds flow overview');
    const part = decoder.decode(value, { stream: true });
    const end = part.indexOf('\n');
    if (end < 0) {
      head += part;
      continue;
    }
    const overview = JSON.parse(head + part.slice(0, end));
    onReplay(async () => {
      let tail = part.slice(end + 1);
      for (;;) {
        const next = await reader.read();
        signal.throwIfAborted();
        if (next.done) return JSON.parse(tail + decoder.decode());
        tail += decoder.decode(next.value, { stream: true });
      }
    });
    return overview;
  }
}

async function readMetric(metric, pool, params, signal, { onResponse, onReplay, pending, headers, manual } = {}) {
  const url = new URL('/market/data/metric-tdx-' + metric + '.json', location.origin);
  url.searchParams.set('pool', pool);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (manual) {
    pending = null;
    headers = { ...headers, 'X-OneChart-Refresh': '1' };
  }
  const response = await (pending ?? fetch(url, { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) }));
  signal.throwIfAborted();
  if (!response) throw new Error('Initial cashflow request failed');
  onResponse?.();
  const retryableMember = response.status === 503 && params.progress === 1 &&
    (params.roster === '1' || response.headers.has('Retry-After'));
  if (response.status === 202 || response.status === 429 || retryableMember) {
    const seconds = Number(response.headers.get('Retry-After'));
    return { pending: true, retryAfter: seconds > 0 ? Math.min(5, seconds) * 1000 : 2000 };
  }
  if (!response.ok) {
    throw Object.assign(new Error('HTTP ' + response.status), { status: response.status });
  }
  if (onReplay && /^application\/x-ndjson(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
    return readPairedOverview(response, signal, onReplay);
  }
  return response.json();
}

async function readMemberData(kind, { code, date }, signal, params = {}) {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(48_000)]);
  for (;;) {
    budget.throwIfAborted();
    const data = await readMetric(kind, code, { date, progress: 1, ...params }, budget);
    if (!data.pending) {
      if (data?.basis !== 'total-net' || data.date !== date || (params.stock ? data.stock !== params.stock : data.board !== code)) {
        throw new Error('Unexpected detail identity');
      }
      return data;
    }
    await new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(budget.reason); };
      const timer = setTimeout(() => { budget.removeEventListener('abort', abort); resolve(); }, data.retryAfter);
      budget.addEventListener('abort', abort, { once: true });
    });
  }
}

const flowFields = ['main', 'active', 'mainAmount', 'activeAmount', 'paired'];
const historyMetric = { main: 1, active: 2, combined: 7 };
const maxMinuteRequests = 4;
const maxBatchMinutes = 16;
const backendRefreshMs = 2 * 60_000;
const directRefreshMs = 60_000;
const boardRefreshMs = 60_000;

// Keep the same offset for the life of this page. Anchor to the clock so that
// even a slow response doesn't add its duration to every subsequent minute.
export function cashflowPollDelay(snapshot, now, phase, failed = false) {
  const offset = 10_000 + Math.floor(phase * 20_000);
  const wait = snapshot?.nextCheckAt - now;
  if (wait >= 0) return Math.min(wait + offset, 2_147_483_647);
  if (failed) return backendRefreshMs;
  const delay = offset - now % boardRefreshMs;
  const currentMinute = new Date(now + 8 * 3600_000).toISOString().slice(0, 16);
  // Opening the page or clicking refresh may already have fetched this minute.
  if (delay <= 0 || (typeof snapshot?.observedAt === 'string' && snapshot.observedAt.startsWith(currentMinute))) {
    return delay + boardRefreshMs;
  }
  return Math.max(delay, 2000);
}

const olderFlow = (data, saved) => data.date < saved.date || data.date === saved.date &&
  (data.observedAt ?? '') < (saved.observedAt ?? '');

export function readTencentMemberQuotes(text, symbols, date, earliest) {
  const allowed = new Set(symbols);
  const quotes = new Map();
  for (const match of text.matchAll(/(?:^|[;\n])\s*v_((?:sh|sz|bj)\d{6})="([^"\r\n]*)"/g)) {
    const [, stock, payload] = match;
    const fields = payload.split('~');
    const clock = fields[30];
    const price = Number(fields[3]);
    const prior = Number(fields[4]);
    if (allowed.has(stock) && fields[2] === stock.slice(2) && /^\d{14}$/.test(clock ?? '') &&
        clock.slice(0, 8) === date.replaceAll('-', '') && clock.slice(8, 12) >= earliest &&
        validPrice(price) && validPrice(prior)) {
      quotes.set(stock, { price, prior, at: date + 'T' + clock.slice(8, 10) + ':' + clock.slice(10, 12) + ':' + clock.slice(12) });
    }
  }
  return quotes;
}

export function readTencentMemberMinute(payload, stock, date, latest) {
  const entry = payload?.data?.[stock];
  const quote = entry?.qt?.[stock];
  const previousClose = Number(quote?.[4]);
  if (payload?.code !== 0 || entry?.data?.date !== date.replaceAll('-', '') ||
      quote?.[2] !== stock.slice(2) || !validPrice(previousClose) || !Array.isArray(entry.data.data)) {
    throw new Error('Unexpected Tencent minute identity');
  }
  const points = new Map();
  for (const row of entry.data.data) {
    const [tick, raw] = typeof row === 'string' ? row.split(/\s+/) : [];
    if (!/^\d{4}$/.test(tick ?? '')) continue;
    const label = tick.slice(0, 2) + ':' + tick.slice(2);
    const price = Number(raw);
    if (minuteSlots.has(label) && label <= latest && validPrice(price)) points.set(label, price);
  }
  return { date, stock, previousClose, points: [...points].sort(([left], [right]) => left.localeCompare(right)), source: '腾讯行情' };
}

function sessionClock() {
  const local = new Date(Date.now() + 8 * 3600_000).toISOString();
  const date = local.slice(0, 10);
  const latest = [...minuteSlots.keys()].findLast(time => time <= local.slice(11, 16)) ?? '09:31';
  const earliest = minuteLabel(Math.max(0, minuteSlots.get(latest) - 2)).replace(':', '');
  return { date, latest, earliest };
}

async function tencentQuotes(symbols, date, signal) {
  const time = sessionClock();
  if (date > time.date || !symbols.length) return new Map();
  const earliest = date < time.date ? '1458' : time.earliest;
  const budget = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
  const responses = await Promise.allSettled(Array.from({ length: Math.ceil(symbols.length / 80) }, async (_, index) => {
    const batch = symbols.slice(index * 80, (index + 1) * 80);
    const response = await fetch('https://qt.gtimg.cn/q=' + batch.join(','), { signal: budget, cache: 'no-store' });
    if (!response.ok) return new Map();
    return readTencentMemberQuotes(new TextDecoder('gbk').decode(await response.arrayBuffer()), batch, date, earliest);
  }));
  return new Map(responses.flatMap(result => result.status === 'fulfilled' ? [...result.value] : []));
}

export function cashflowMinuteChanges(snapshot, index) {
  if (index.date !== snapshot.date || !Array.isArray(index.versions) || !Array.isArray(snapshot.versions) ||
      snapshot.versions.some((version, slot) => version && !index.versions[slot])) return null;
  return index.versions.flatMap((version, slot) => version && version !== snapshot.versions[slot] ? [slot] : []);
}

export function mergeCashflowMinutes(snapshot, index, packets) {
  const byCode = new Map(snapshot.boards.map(board => [board.code, board]));
  const changed = new Set();
  for (const { slot, rows } of packets) {
    for (const [code, name, priorCap, ...values] of rows) {
      let board = byCode.get(code);
      if (!changed.has(code)) {
        const fields = Object.fromEntries(flowFields.map(field => [field, board?.[field]?.slice() ?? Array(MINUTES).fill(null)]));
        board = { ...(board ?? { code, name, priorCap }), ...fields };
        byCode.set(code, board);
        changed.add(code);
      }
      if (priorCap > 0) board.priorCap = priorCap;
      flowFields.forEach((field, column) => { board[field][slot] = values[column]; });
    }
  }
  return { ...snapshot, ...index, boards: [...byCode.values()] };
}

function readCompactColumn(column, count) {
  const { present, order, width, values } = column ?? {};
  if (![0, 1, 2].includes(order) || ![4, 8].includes(width) ||
      typeof present !== 'string' || typeof values !== 'string' ||
      present.length !== 4 * Math.ceil(count / 24) || values.length > 4 * Math.ceil(count * width / 3)) {
    throw new Error('Invalid compact funds flow column');
  }
  const mask = atob(present), bytes = atob(values);
  const size = bytes.length / width;
  if (mask.length !== count / 8 || !Number.isInteger(size) || size > count) throw new Error('Invalid compact column length');
  const data = new DataView(new ArrayBuffer(bytes.length));
  for (let byte = 0; byte < width; byte++) {
    for (let i = 0; i < size; i++) data.setUint8(i * width + byte, bytes.charCodeAt(byte * size + i));
  }
  // The packed boards are read in wire order. Reset the accumulators at each
  // board boundary, carrying them across gaps without filling missing minutes.
  let index = 0;
  return start => {
    let previous = 0, step = 0;
    const series = new Array(MINUTES).fill(null);
    for (let i = 0; i < MINUTES; i++) {
      const pos = start + i;
      if (!(mask.charCodeAt(pos >> 3) & (1 << (pos & 7)))) continue;
      if (index >= size) throw new Error('Truncated compact column');
      const n = width === 4 ? data.getInt32(index * 4, true) : data.getFloat64(index * 8, true);
      index++;
      step = order === 2 ? step + n : n;
      previous = order ? previous + step : step;
      if (!Number.isFinite(previous) || order === 2 && (!Number.isSafeInteger(previous) || !Number.isSafeInteger(step))) {
        throw new Error('Invalid compact observation');
      }
      series[i] = previous;
    }
    if (start + MINUTES === count && index !== size) throw new Error('Unexpected compact observations');
    return series;
  };
}

export function unpackCashflowSnapshot({ packed, ...summary }) {
  if (!packed) return summary;
  const { version, boards, paired } = packed;
  const deltaFields = version === 2 ? packed.deltas : [];
  if (version === 2 && (!summary.remainder || !Array.isArray(deltaFields) || deltaFields.length > 4 ||
      new Set(deltaFields).size !== deltaFields.length || deltaFields.some(field =>
        !['main', 'active', 'mainAmount', 'activeAmount'].includes(field) || typeof packed[field] !== 'string'))) {
    throw new Error('Invalid funds flow delta columns');
  }
  if (![1, 2, 3].includes(version) || !Array.isArray(boards) || boards.length > summary.total ||
      typeof paired !== 'string' || paired.length !== boards.length * MINUTES || /[^01-]/.test(paired)) {
    throw new Error('Invalid packed funds flow snapshot');
  }
  const count = boards.length * MINUTES;
  // Transpose the wire bytes one board at a time. Reuse one session
  // buffer instead of copying each full column into a second set of arrays.
  const data = new DataView(new ArrayBuffer(MINUTES * 8));
  function column(field) {
    if (version === 3) return readCompactColumn(packed[field], count);
    const bytes = atob(packed[field]);
    const delta = deltaFields.includes(field);
    if (bytes.length !== count * 8) throw new Error('Invalid packed funds flow column');
    return start => {
      for (let byte = 0; byte < 8; byte++) {
        const offset = byte * count + start;
        for (let slot = 0; slot < MINUTES; slot++) data.setUint8(slot * 8 + byte, bytes.charCodeAt(offset + slot));
      }
      const values = new Array(MINUTES);
      let previous = 0;
      for (let slot = 0; slot < MINUTES; slot++) {
        const value = data.getFloat64(slot * 8, true);
        if (delta && !Number.isNaN(value)) {
          previous += value;
          if (!Number.isFinite(previous)) throw new Error('Invalid funds flow delta');
          values[slot] = previous;
        } else values[slot] = Number.isFinite(value) ? value : null;
      }
      return values;
    };
  }
  const main = column('main'), active = column('active');
  const mainAmount = column('mainAmount');
  const activeAmount = packed.activeAmount === undefined ? null : column('activeAmount');
  return { ...summary, boards: boards.map(([code, name, priorCap], index) => {
    const start = index * MINUTES;
    const flags = new Array(MINUTES);
    for (let slot = 0; slot < MINUTES; slot++) {
      const flag = paired[start + slot];
      flags[slot] = flag === '-' ? null : flag === '1';
    }
    const amount = mainAmount(start);
    return { code, name, priorCap, main: main(start), active: active(start),
      mainAmount: amount, activeAmount: activeAmount ? activeAmount(start) : amount.slice(), paired: flags };
  }) };
}

export function completeCashflowSnapshot(first, rest) {
  if (!rest.remainder) return rest;
  const { overview } = first;
  if (rest.remainder !== overview.revision || rest.date !== first.date || rest.scope !== first.scope ||
      rest.boards.length !== first.boards.length) throw new Error('Unexpected funds flow continuation');
  const { remainder, ...summary } = rest;
  const { end, history } = overview;
  function joinSeries(head, tail, complete) {
    if (complete) return head;
    const values = tail.slice();
    if (end >= 0) values[end] = head[end];
    if (end > 0) values[end - 1] = head[end - 1];
    return values;
  }
  const boards = rest.boards.map((board, index) => {
    const head = first.boards[index];
    if (head.code !== board.code) throw new Error('Unexpected funds flow continuation board');
    const mask = history[head.code];
    return { ...board,
      main: joinSeries(head.main, board.main, mask & 1),
      active: joinSeries(head.active, board.active, mask & 2),
      mainAmount: joinSeries(head.mainAmount, board.mainAmount),
      activeAmount: joinSeries(head.activeAmount, board.activeAmount),
      paired: joinSeries(head.paired, board.paired, mask & 4),
    };
  });
  return { ...summary, boards };
}

// A minute is covered as soon as any board has either observation. The first
// complete board is enough on a normal day. Gaps still check every other board.
export function cashflowCoverage(boards) {
  let end = -1, count = 0;
  for (let slot = 0; slot < MINUTES; slot++) {
    for (const board of boards) {
      if (!Number.isFinite(board.main[slot]) && !Number.isFinite(board.active[slot])) continue;
      count++;
      end = slot;
      break;
    }
  }
  return { end, count };
}

// The overview already contains all five ranking columns at the latest minute.
// A full response can also be a correction, a different session or a recovery.
export function sameCashflowRanking(first, full) {
  if (!first?.overview || full.overview || first.boards.length !== full.boards.length ||
      first.date !== full.date || first.scope !== full.scope || first.basis !== full.basis ||
      first.observedAt !== full.observedAt || first.total !== full.total || first.closed !== full.closed ||
      first.stale !== full.stale || first.persistFailed !== full.persistFailed || first.allowMembers !== full.allowMembers ||
      !Array.isArray(first.versions) || first.versions.length !== full.versions?.length ||
      !first.versions.every((version, i) => version === full.versions[i])) return false;
  const { end } = first.overview;
  for (let i = 0; i < first.boards.length; i++) {
    const a = first.boards[i], b = full.boards[i];
    if (a.code !== b.code || a.name !== b.name || a.priorCap !== b.priorCap ||
        a.main[end] !== b.main[end] || a.active[end] !== b.active[end] || a.paired?.[end] !== b.paired?.[end] ||
        (a.mainAmount ?? a.amount)?.[end] !== (b.mainAmount ?? b.amount)?.[end] ||
        (a.activeAmount ?? a.amount)?.[end] !== (b.activeAmount ?? b.amount)?.[end]) return false;
  }
  return true;
}

function validCashflow(data, scope) {
  return data?.basis === 'total-net' && data.scope === scope;
}

async function readCashflowOverview(scope, signal, options) {
  try {
    const cache = globalThis.window?.cashflowTdxCache;
    const view = cache?.view ?? 'compact';
    const headers = view === 'compact' ? cache?.pairHeaders : undefined;
    const payload = await readMetric('flow', scope, { view }, signal, { ...options, headers }).catch(error => {
      if (error.status !== 404 || view === '1') throw error;
      // During a rolling upgrade an older origin may only understand view=1.
      if (cache) cache.view = '1';
      return readMetric('flow', scope, { view: '1' }, signal, { manual: options.manual });
    });
    const data = unpackCashflowSnapshot(payload);
    if (!validCashflow(data, scope) || !Array.isArray(data.boards)) return null;
    if (data.overview) {
      const { revision, end, slots, history } = data.overview;
      if (!/^[0-9a-f]{24}$/.test(revision) || !Number.isInteger(end) || end < -1 || end >= MINUTES ||
          !Array.isArray(slots) || slots.some((slot, index) => !Number.isInteger(slot) || slot < 0 || slot > end ||
            index > 0 && slot <= slots[index - 1]) || (slots.at(-1) ?? -1) !== end ||
          !history || typeof history !== 'object') return null;
    }
    return data;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

export async function readColdCashflow(scope, signal, acceptOverview, pending, paintOverview, manual = false) {
  const overview = new AbortController();
  const continuation = new AbortController();
  let timer, full, replay;
  const remaining = AbortSignal.any([signal, continuation.signal]);
  async function startFull(first) {
    // A slow connection may already have triggered the fallback. The replay
    // carried by the original request can still finish first in that case.
    if (first && replay) {
      try {
        const tail = unpackCashflowSnapshot(await replay());
        if (!validCashflow(tail, scope) || !tail.remainder || tail.overview) throw new Error('Missing funds flow replay');
        return completeCashflowSnapshot(first, tail);
      } catch {
        remaining.throwIfAborted();
        // An interrupted or mismatched second line can still be resumed
        // by the versioned endpoint, including across an origin rollback.
      }
    }
    return full ??= syncCashflow(scope, null, remaining, first, undefined, false, manual);
  }
  const slow = new Promise(resolve => {
    timer = setTimeout(() => { void startFull().then(resolve, () => {}); }, 800);
  });
  const first = readCashflowOverview(scope, AbortSignal.any([signal, overview.signal]), {
    pending, manual, onResponse: () => clearTimeout(timer), onReplay: read => { replay = read; },
  })
    .then(data => {
      signal.throwIfAborted();
      if (!data) return startFull();
      if (!data.overview) return data;
      const accepted = acceptOverview(data);
      // Put the history request on the wire before building the two charts
      // and ranking. Observe both promises even if the first paint fails.
      const complete = startFull(accepted ? data : undefined);
      if (!accepted || !paintOverview) return complete;
      return Promise.all([complete, Promise.resolve().then(() => {
        signal.throwIfAborted();
        paintOverview();
      })]).then(([snapshot]) => snapshot);
    });
  try {
    return await Promise.race([first, slow]);
  } finally {
    clearTimeout(timer);
    overview.abort();
    continuation.abort();
  }
}

export async function syncCashflow(scope, saved, signal, first, pendingIndex, automatic = false, manual = false) {
  const valid = data => validCashflow(data, scope);
  const read = (metric, params, options) => readMetric(metric, scope, params, signal, { ...options, manual });
  if (saved && Array.isArray(saved.versions)) {
    try {
      const params = window.cashflowTdxCache.indexParams(saved);
      const headers = automatic && params.since ? { 'X-OneChart-Poll': '1' } : undefined;
      const response = await read('flow-index', params, { pending: pendingIndex, headers }).catch(error => {
        if (error.status !== 404 || !params.since) throw error;
        return read('flow-index', {});
      });
      const { packets: included, ...index } = response;
      if (!valid(index)) throw new Error('Unexpected funds flow index');
      if (olderFlow(index, saved)) return saved;
      const slots = cashflowMinuteChanges(saved, index);
      if (slots && slots.length <= maxBatchMinutes) {
        const validPacket = (packet, slot) => valid(packet) && packet.date === index.date && packet.slot === slot &&
          packet.version === index.versions[slot] && Array.isArray(packet.rows) &&
          packet.rows.every(row => Array.isArray(row) && row.length === 8);
        let packets;
        // A plain index is also valid. Require the exact requested revision
        // for every changed slot before skipping the separate minute reads.
        if (Array.isArray(included) && included.length === slots.length &&
            included.every((packet, n) => validPacket(packet, slots[n]))) {
          packets = included;
        } else if (slots.length > maxMinuteRequests) {
          const batch = slots.map(slot => slot + ':' + index.versions[slot]).join(',');
          const result = await read('flow-minute', { date: index.date, batch });
          if (!valid(result) || result.date !== index.date || !Array.isArray(result.packets) ||
              result.packets.length !== slots.length || !result.packets.every((packet, n) => validPacket(packet, slots[n]))) {
            throw new Error('Unexpected funds flow minute batch');
          }
          packets = result.packets;
        } else packets = await Promise.all(slots.map(async slot => {
          const version = index.versions[slot];
          const packet = await read('flow-minute', { date: index.date, slot, version });
          if (!validPacket(packet, slot)) throw new Error('Unexpected funds flow minute');
          return packet;
        }));
        signal.throwIfAborted();
        if (!slots.length && Object.entries(index).every(([key, value]) => key === 'versions' || saved[key] === value)) return saved;
        return mergeCashflowMinutes(saved, index, packets);
      }
    } catch {
      signal.throwIfAborted();
      // Refresh from the snapshot if the index or a referenced minute is temporarily unavailable.
    }
  }
  // A timeout or a long gap needs a whole snapshot. Use the same lossless
  // encoding as the staged view unless the origin already negotiated v1.
  const wire = first ? first.overview.wire : globalThis.window?.cashflowTdxCache?.view === '1' ? 1 : 3;
  const params = { wire: wire === 3 || wire === 2 ? String(wire) : '1', ...(first ? { after: first.overview.revision } : {}) };
  const payload = await read('flow', params).catch(async error => {
    if (error.status !== 404) throw error;
    // A cached overview can outlive an origin rollback.
    if (params.wire !== '1') {
      try { return await read('flow', { ...params, wire: '1' }); }
      catch (retry) { if (retry.status !== 404) throw retry; }
    }
    return read('flow', {});
  });
  let data;
  try {
    data = unpackCashflowSnapshot(payload);
    if (!valid(data) || !Array.isArray(data.boards)) throw new Error('Unexpected packed funds flow snapshot');
    if (data.remainder) data = completeCashflowSnapshot(first, data);
    if (data.overview) throw new Error('Full funds flow snapshot required');
  } catch {
    signal.throwIfAborted();
    data = await read('flow', {});
  }
  if (!valid(data) || !Array.isArray(data.boards) || saved && olderFlow(data, saved)) {
    throw new Error('Unexpected funds flow snapshot');
  }
  if (saved?.date !== data.date || !Array.isArray(data.versions) || !Array.isArray(saved.versions)) return data;
  const missing = saved.versions.flatMap((version, slot) => version && !data.versions[slot] ? [slot] : []);
  if (!missing.length) return data;
  const versions = [...data.versions];
  const packets = missing.map(slot => {
    versions[slot] = saved.versions[slot];
    const rows = saved.boards.flatMap(board => {
      const values = flowFields.map(field => board[field][slot]);
      return values[0] != null || values[1] != null ? [[board.code, board.name, board.priorCap, ...values]] : [];
    });
    return { slot, rows };
  });
  return mergeCashflowMinutes(data, { versions }, packets);
}

async function saveCashflow(database, snapshot) {
  const db = await database;
  if (!db || !Array.isArray(snapshot.versions) || !snapshot.observedAt) return;
  try {
    const store = db.transaction('latest', 'readwrite').objectStore('latest');
    const read = store.get(snapshot.scope);
    read.onsuccess = () => {
      if (!read.result || read.result.observedAt <= snapshot.observedAt) store.put(snapshot, snapshot.scope);
    };
  } catch {
    // Storage may be unavailable; the in-memory series can still resume.
  }
}

function start() {
  const panel = document.querySelector('#cashflow-tdx');
  const eastmoney = document.querySelector('#cashflow-eastmoney');
  const eastmoneySearch = document.querySelector('#cashflow-eastmoney-search');
  const nav = document.querySelector('.cashflow-source-tabs');
  const [tdx, dc] = nav.querySelectorAll('button');
  const get = key => panel.querySelector('[data-tdx-' + key + ']');
  const sessionDate = document.querySelector('[data-tdx-session-date]');
  const optionButtons = [...panel.querySelectorAll('[data-tdx-option]')];
  const refreshButton = get('refresh');
  const minute = panel.querySelector('input[type="range"]');
  const play = get('play'), latest = get('latest'), status = get('status'), table = get('rows');
  const rankingScroll = table.closest('.tdx-flow-scroll');
  const playLabel = get('play-label'), timeline = get('timeline'), timelineTime = get('time');
  const updated = get('updated'), coverage = get('coverage'), observationDetails = get('observation');
  const updateDetails = updated.closest('details');
  const charts = [...panel.querySelectorAll('[data-tdx-side]')].map(side => ({
    side, canvas: side.querySelector('.tdx-flow-plot canvas'), legend: side.querySelector('[data-tdx-legend]'),
    axis: side.querySelector('[data-tdx-axis]'), title: side.querySelector('h2'), heading: side.querySelector('h2').textContent,
    tableReset: side.querySelector('[data-cashflow-reset-table]'),
    priceAxis: side.querySelector('[data-board-price-axis]'), priceReadout: side.querySelector('[data-board-price-readout]'),
    marks: side.querySelector('[data-tdx-marks]'), lines: [], colors: new Map(), markButtons: new Map(),
  }));
  const compactLabels = matchMedia('(max-width: 700px)');
  const membersPanel = panel.querySelector('#tdx-board-detail');
  const stockChart = get('stock-chart'), stockPlot = get('stock-plot'), stockCanvas = stockPlot.querySelector('canvas');
  function redrawCharts() {
    if (panel.hidden || document.hidden) return;
    for (const chart of charts) drawChart(chart);
  }
  const viewport = createCashflowViewport(redrawCharts, panel.querySelector('[data-cashflow-full-session]'));
  const boardPrices = new Map();
  for (const chart of charts) chart.prices = createBoardPriceLayer('tdx', () => {
    if (!panel.hidden && !document.hidden) drawChart(chart);
  }, boardPrices);
  const priceShape = bindCashflowPriceShape(panel, redrawCharts);
  const axisMode = bindCashflowAxisMode(panel, () => { viewport.clearMeasurement(); redrawCharts(); });
  const stockViewport = createCashflowViewport(drawMemberStock, stockChart.querySelector('[data-stock-full-session]'));
  const stockReadout = get('stock-readout');
  const updateStockPointer = stockViewport.bind(stockCanvas, {
    onHover(_, slot) {
      if (!memberData?.series) return;
      memberData.stockCursor = slot;
      showStockPrice();
    },
  });
  const updateBoardHeaders = cashflowSortHeaders(panel, 'data-tdx-sort');
  const updateMemberHeaders = cashflowSortHeaders(membersPanel, 'data-tdx-member-sort');
  const memberList = get('member-list');
  const memberRows = get('members');
  const memberCache = new Map();
  const options = { scope: 'industry-two', metric: 'main' };
  const { database, read: quickCache, prepare } = window.cashflowTdxCache;
  const pollPhase = Math.random();
  let preload = window.cashflowTdxCache.first, intentTimer, intentButton;
  window.cashflowTdxCache.first = null;
  let snapshot, request, memberRequest, nextPoll, failed = false, publishedDate = '';
  const recent = new Map();
  const cachedSeries = new Map();
  const coverageBySnapshot = new WeakMap();
  const overviewBoards = new Map();
  let overviewLookup, pendingReplay;
  const readNetSeries = createNetSeriesReader();
  const readMinuteSeries = createNetSeriesReader();
  const boardRows = new Map();
  let rankingRows = [];
  let slot = null, playback = null, tableSort = null;
  let memberData, memberTimer, stockRequest, fundsRequest;
  let memberView, memberSorts;

  function stop() {
    clearInterval(playback);
    playback = null;
  }

  function clearSelection() {
    viewport.suspend();
    closeMembers();
    for (const chart of charts) {
      chart.selectedId = null;
      chart.tableBoard = null;
      chart.hoverId = null;
      chart.cursorSlot = null;
    }
  }

  function hasOverviewHistory(code) {
    if (!snapshot?.overview || overviewBoards.has(code)) return true;
    const needed = historyMetric[options.metric];
    return (snapshot.overview.history[code] & needed) === needed;
  }

  function loadOverviewBoard(code) {
    if (!snapshot?.overview || !request || !code || hasOverviewHistory(code) || overviewLookup?.code === code) return;
    overviewLookup?.controller.abort();
    const controller = new AbortController();
    const first = snapshot;
    const signal = AbortSignal.any([controller.signal, request.signal]);
    const lookup = { code, controller };
    overviewLookup = lookup;
    void readMetric('flow', first.scope, { view: 'board', board: code, date: first.date }, signal).then(data => {
      if (signal.aborted || snapshot !== first || !validCashflow(data, first.scope) || data.date !== first.date ||
          data.observedAt !== first.observedAt || data.versions?.length !== first.versions?.length ||
          !data.versions?.every((version, slot) => first.versions[slot] === version) ||
          data.boards?.length !== 1 || data.boards[0].code !== code) return;
      overviewBoards.set(code, data.boards[0]);
      redrawCharts();
    }).catch(() => {
      // The full snapshot also hydrates the selected chart.
    }).finally(() => {
      if (overviewLookup === lookup) overviewLookup = null;
    });
  }

  function drawChart(chart) {
    const { side, legend, marks, markButtons, through, selectedId } = chart;
    const { range } = viewport;
    let lines = chart.lines;
    const focused = selectedId ?? chart.hoverId;
    const tableBoard = chart.tableBoard && !markButtons.has(chart.tableBoard) &&
      (overviewBoards.get(chart.tableBoard) ?? snapshot?.boards.find(board => board.code === chart.tableBoard));
    if (tableBoard) {
      const colorFor = assignFlowColors(chart.colors, markButtons.keys(), document.documentElement.dataset.theme, tableBoard.code);
      lines = [...lines, { id: tableBoard.code, name: tableBoard.name, board: tableBoard, supplemental: true, color: colorFor(tableBoard.code),
        values: hasOverviewHistory(tableBoard.code) ? readNetSeries(tableBoard, through, options.metric, 'total') : [] }];
    }
    const heading = tableBoard ? '板块分时' : chart.heading;
    if (chart.title.textContent !== heading) chart.title.textContent = heading;
    const traced = lines.find(line => line.id === focused);
    chart.selectedTrace = selectedId ? traced : null;
    markRankedBoard(chart, boardRows.get(selectedId)?.button);
    const lastFlow = traced ? lastVisibleSlot(traced.values, range) : -1;
    const at = lastFlow >= 0 ? lastFlow : Math.min(through, range.end);
    const minuteValues = traced && hasOverviewHistory(traced.id) ? readMinuteSeries(traced.board, through, options.metric, 'minute') : null;
    const pinnedPrice = chart.prices.read(selectedId, snapshot?.date);
    const boardPrice = traced?.id === selectedId ? pinnedPrice : null;
    chart.measurePrices = boardPrice?.values?.slice(0, through + 1);
    const geometry = drawCashflowPlot(chart, lines, {
      trace: traced, selected: Boolean(chart.selectedTrace), at, minutes: minuteValues, quote: boardPrice,
      shape: priceShape(), axisMode: axisMode(), range, cursor: slot == null ? null : through,
      context: [options.scope, options.metric, snapshot?.date, through].join(':'),
    });
    const ticks = side.querySelector('[data-tdx-ticks]');
    marks.hidden = !geometry;
    marks.setAttribute('aria-hidden', String(compactLabels.matches));
    ticks.replaceChildren();
    if (geometry) {
      for (const { label, at } of geometry.timeTicks) {
        const tick = element('span', label);
        tick.style.left = at + 'px';
        ticks.append(tick);
      }
      if (lines.length) {
        const visibleEnds = chart.lines.flatMap(line => {
          const last = lastVisibleSlot(line.values, range);
          markButtons.get(line.id).hidden = last < 0;
          return last < 0 ? [] : [{ ...line, last, y: geometry.baseY(line.values[last]) }];
        });
        const ends = placeFlowMarks(visibleEnds, geometry.top + 7, geometry.markBottom - 7);
        marks.style.setProperty('--rank-step', flowRankGap(geometry.top + 7, geometry.markBottom - 7, ends.length) + 'px');
        for (const { id, rank, name, labelY, last, values } of ends) {
          const dimmed = Boolean(traced && id !== focused);
          const label = markButtons.get(id);
          label.lastElementChild.textContent = display(values[last]);
          label.lastElementChild.dataset.tone = tone(values[last]);
          label.setAttribute('aria-label', rank + ' ' + name + ' ' + display(values[last]) + amountUnit);
          label.classList.toggle('is-dimmed', dimmed);
          label.classList.toggle('is-focused', id === focused);
          label.setAttribute('aria-pressed', String(id === selectedId));
          label.tabIndex = compactLabels.matches ? -1 : 0;
          label.style.top = labelY + 'px';
        }
      }
    }
    chart.updatePointer(geometry, through);
    const empty = side.querySelector('[data-tdx-empty]');
    empty.hidden = Boolean(geometry?.labelAt || geometry?.priceAt || boardPrice?.loading);
    empty.textContent = lines.length ? '该区间暂无分时数据' :
      side.dataset.tdxSide === 'in' ? '该时刻暂无净流入板块' : '该时刻暂无净流出板块';

    for (const button of legend.querySelectorAll('button')) {
      const id = button.dataset.tdxLine;
      button.setAttribute('aria-pressed', String(id === selectedId));
      button.classList.toggle('is-focused', id === focused);
    }
  }

  function showHover(chart, id) {
    if (chart.hoverId === id) return;
    chart.hoverId = id;
    drawChart(chart);
  }

  function renderChart(chart, visible, through) {
    const { side, legend, marks, markButtons } = chart;
    const active = document.activeElement?.dataset ?? {};
    const ids = new Set(visible.map(({ board }) => board.code));
    const colorFor = assignFlowColors(chart.colors, ids, document.documentElement.dataset.theme, chart.tableBoard);
    chart.lines = visible.map(({ board, boardIndex }, index) => {
      return { id: board.code, board, boardIndex, name: board.name, rank: index + 1, color: colorFor(board.code),
        values: readNetSeries(board, through, options.metric, 'total') };
    });
    chart.through = through;
    if (!ids.has(chart.hoverId)) chart.hoverId = null;
    if (!ids.has(chart.selectedId) && chart.selectedId !== chart.tableBoard) chart.selectedId = null;
    const orderedKeys = [...legend.children].map(item => item.firstElementChild.dataset.tdxLine);
    if (orderedKeys.join(',') !== [...ids].join(',')) {
      markButtons.clear();
      legend.replaceChildren(...chart.lines.map(line => {
        const item = element('li', '');
        const button = element('button', '');
        button.type = 'button';
        button.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
        button.dataset.tdxLine = line.id;
        const name = element('span', line.name);
        name.className = 'tdx-trace-name';
        button.append(element('span', ''), name, element('span', ''));
        const label = button.cloneNode(true);
        delete label.dataset.tdxLine;
        label.dataset.tdxMark = line.id;
        markButtons.set(line.id, label);
        item.append(button);
        return item;
      }));
      marks.replaceChildren(...markButtons.values());
    }
    legend.style.setProperty('--legend-rows', Math.ceil(visible.length / 2));
    for (const [index, { values }] of visible.entries()) {
      const line = chart.lines[index];
      const button = legend.children[index].firstElementChild;
      const label = markButtons.get(line.id);
      const value = display(values.amount);
      for (const item of [button, label]) {
        item.style.setProperty('--series-color', line.color);
        const [badge, name, amount] = item.children;
        badge.textContent = line.rank;
        name.title = line.name;
        name.textContent = line.name;
        amount.dataset.tone = tone(values.amount);
        amount.textContent = value;
        item.setAttribute('aria-label', line.rank + ' ' + line.name + ' ' + value + amountUnit);
      }
    }
    drawChart(chart);
    const activeId = active.tdxMark ?? active.tdxLine;
    if (activeId) {
      const target = compactLabels.matches ?
        [...legend.querySelectorAll('button')].find(button => button.dataset.tdxLine === activeId) :
        markButtons.get(activeId);
      if (target && target !== document.activeElement) target.focus({ preventScroll: true });
    }
  }

  function renderTimeline(through, end, time) {
    minute.disabled = end < 1;
    minute.max = Math.max(end, 0);
    minute.value = pendingReplay?.slot ?? Math.max(through, 0);
    minute.setAttribute('aria-valuetext', pendingReplay?.slot == null ? time : minuteLabel(pendingReplay.slot));
    timelineTime.textContent = time;
    const percent = ratio => Math.max(0, Math.min(1, ratio)) * 100 + '%';
    timeline.dataset.observing = through < 0 ? '' : through < midday ? 'morning' : 'afternoon';
    // The rail follows the chart's full day, while the native slider spans only observed time.
    timeline.style.setProperty('--replay-inset', percent(0.5 / MINUTES));
    timeline.style.setProperty('--tdx-available-span', percent(end / MINUTES));
    timeline.style.setProperty('--tdx-progress', percent(through / fullSession.end));
    timeline.style.setProperty('--tdx-morning-progress', percent(through / midday));
    timeline.style.setProperty('--tdx-afternoon-progress', percent((through - midday) / (fullSession.end - midday)));
  }

  function coverageFor(data) {
    if (!data) return { end: -1, count: 0 };
    let coverage = coverageBySnapshot.get(data);
    if (!coverage) {
      coverage = data.overview ? { end: data.overview.end, count: data.overview.slots.length } : cashflowCoverage(data.boards);
      coverageBySnapshot.set(data, coverage);
    }
    return coverage;
  }

  function keepOverview(next) {
    if (!snapshot?.overview || pendingReplay || slot != null || playback != null ||
        charts.some(chart => chart.selectedId || chart.tableBoard || chart.hoverId) ||
        !sameCashflowRanking(snapshot, next)) return false;
    const { end, count } = coverageFor(next);
    if (end !== snapshot.overview.end || count !== snapshot.overview.slots.length) return false;

    // Only a matching continuation reuses the original arrays for complete
    // plot histories. A fallback response with new arrays must redraw.
    const required = historyMetric[options.metric];
    for (const chart of charts) {
      for (const line of chart.lines) {
        const board = next.boards[line.boardIndex];
        if (!board || (required & 1 && board.main !== line.board.main) ||
            (required & 2 && board.active !== line.board.active) ||
            (required & 4 && board.paired !== line.board.paired)) return false;
      }
    }
    // Release the partial boards, including the references used by hover and sort.
    for (const chart of charts) for (const line of chart.lines) line.board = next.boards[line.boardIndex];
    for (const row of rankingRows) row.board = next.boards[row.boardIndex];
    return true;
  }

  function render() {
    sessionDate.hidden = panel.hidden || !snapshot?.date;
    if (snapshot?.date) {
      sessionDate.dateTime = snapshot.date;
      sessionDate.textContent = '交易日 ' + snapshot.date.slice(5);
    }
    const boards = snapshot?.boards ?? [];
    const { end, count: observed } = coverageFor(snapshot);
    const through = Math.min(slot ?? end, end);
    const time = through >= 0 ? minuteLabel(through) : '—';
    const updatedThrough = end >= 0 ? '更新至' + minuteLabel(end) : '';
    renderTimeline(through, end, time);
    play.disabled = observed < 2;
    play.title = playback == null ? '播放' : '暂停';
    if (playLabel.textContent !== play.title) playLabel.textContent = play.title;
    play.setAttribute('aria-label', play.title);
    play.classList.toggle('is-playing', playback != null);
    latest.disabled = through < 0 || (slot == null && !pendingReplay);
    const rows = boards.map((board, boardIndex) => ({ board, boardIndex, values: flowValues(board, through, options.metric, 'total') }));
    const notices = [];
    let stamp = updatedThrough;
    let coverageText = '';
    let observationText = '';
    if (snapshot) {
      const count = rows.filter(row => Number.isFinite(row.values.amount)).length;
      if (!stamp) {
        if (snapshot.observedAt) stamp = '数据说明';
        notices.push('暂无通达信资金数据');
      }
      if (snapshot.observedAt) observationText = '取数' + snapshot.observedAt.slice(11, 16);
      if (snapshot.closed) observationText = observationText ? observationText + ' · 收盘' : '收盘';
      if (snapshot.persistFailed) notices.push('回放归档暂不可写');
      if (failed || snapshot.stale) notices.push('更新暂缺');
      if (pendingReplay && request) notices.push('正在读取回放数据');
      const partial = count < snapshot.total || observed < end + 1 || snapshot.closed && observed < MINUTES;
      coverageText = (partial ? '部分覆盖 · ' : '') + '板块 ' + count + '/' + snapshot.total + ' · 分钟 ' + observed + '/' + MINUTES;
    } else {
      notices.push(request ? '正在读取通达信数据' : '暂无通达信资金数据');
    }
    const notice = notices.join(' · ');
    if (status.textContent !== notice) status.textContent = notice;
    if (updated.textContent !== stamp) updated.textContent = stamp;
    if (coverage.textContent !== coverageText) coverage.textContent = coverageText;
    if (observationDetails.textContent !== observationText) observationDetails.textContent = observationText;
    observationDetails.hidden = !observationText;
    updateDetails.hidden = !stamp;
    if (!stamp) updateDetails.open = false;
    for (const button of optionButtons) {
      button.setAttribute('aria-pressed', String(options[button.dataset.tdxOption] === button.value));
    }
    const ranked = rankFlows(rows, 'amount');
    for (const chart of charts) renderChart(chart, ranked[chart.side.dataset.tdxSide], through);
    if (memberData) {
      if (memberData.chart.selectedId !== memberData.code || !memberData.chart.selectedTrace) closeMembers();
      else if (memberData.available !== Boolean(snapshot?.allowMembers)) openMembers(memberData.chart);
      else if (memberData.replay !== (through < end)) renderMembers();
    }

    get('ranking-context').textContent = through < end ? '回放至' + time : updatedThrough;
    rankingRows = rows;
    for (const { board, values } of rows) {
      let row = boardRows.get(board.code);
      if (!row) {
        const tr = element('tr', '');
        const name = element('th', '');
        name.scope = 'row';
        const button = element('button', '');
        button.type = 'button';
        button.dataset.tdxBoard = board.code;
        tr.title = '查看分时和成分股，↑ / ↓ 切换板块';
        button.setAttribute('aria-controls', membersPanel.id);
        button.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
        const code = element('span', board.code);
        code.className = 'tdx-board-code';
        button.append(element('span', board.name), code);
        name.append(button);
        const cells = columns.map(() => element('td', ''));
        tr.append(name, ...cells);
        row = { tr, button, cells };
        boardRows.set(board.code, row);
      }
      columns.forEach((key, index) => {
        const cell = row.cells[index];
        const label = display(values[key], digitsFor(key));
        const color = tone(values[key]);
        if (cell.textContent !== label) cell.textContent = label;
        if (cell.dataset.tone !== color) cell.dataset.tone = color;
      });
    }
    orderRanking();
  }

  // The header only changes table order. Keep both charts and the current
  // replay sample intact, including a selected board outside the top 15.
  function orderRanking() {
    const metricName = metricLabels[options.metric];
    const { key, order } = updateBoardHeaders(tableSort, { key: options.metric, order: -1 }, null, (key, label) =>
      key === 'turnover' || key === 'cap' ? metricName + label : label + '，单位' + amountUnit);
    const stockFocus = document.activeElement?.dataset?.tdxBoard;
    const sortedRows = sortFlows(rankingRows, key, order).map(({ board }) => boardRows.get(board.code).tr);
    if (table.children.length !== sortedRows.length || sortedRows.some((row, index) => table.children[index] !== row)) {
      table.replaceChildren(...sortedRows);
    }
    if (stockFocus) table.querySelector('[data-tdx-board="' + CSS.escape(stockFocus) + '"]')?.focus({ preventScroll: true });
  }

  function scheduleRefresh() {
    clearTimeout(nextPoll);
    if (panel.hidden || document.hidden) return;
    const delay = cashflowPollDelay(snapshot, Date.now(), pollPhase, failed);
    nextPoll = setTimeout(() => refresh(false, 'poll'), delay);
  }

  function setRefreshRequest(controller) {
    request = controller;
    refreshButton.setAttribute('aria-disabled', String(Boolean(controller)));
    refreshButton.textContent = controller ? '刷新中…' : '刷新数据';
  }

  // Keep at most one unconsumed lookup. It never paints or writes to storage
  // until the user actually selects the matching pool.
  function cancelPreload() {
    clearTimeout(intentTimer);
    intentButton = null;
    preload?.controller.abort();
    preload = null;
  }

  for (const button of optionButtons) {
    if (button.dataset.tdxOption !== 'scope') continue;
    const plan = () => {
      const scope = button.value;
      if (scope === options.scope || recent.has(scope) || request || navigator.connection?.saveData ||
          intentButton === button) return;
      cancelPreload();
      intentButton = button;
      intentTimer = setTimeout(() => {
        if (panel.hidden || document.hidden || request || scope === options.scope) return;
        preload = prepare(scope, 'low');
        intentTimer = setTimeout(cancelPreload, 2000);
      }, 70);
    };
    const leave = () => { if (intentButton === button) cancelPreload(); };
    button.addEventListener('pointerenter', plan);
    button.addEventListener('focus', plan);
    button.addEventListener('pointerleave', leave);
    button.addEventListener('blur', leave);
  }

  async function refresh(reset = false, reason) {
    if (panel.hidden || document.hidden || request && !reset) return;
    const manual = reason === 'manual';
    if (manual) cancelPreload();
    clearTimeout(nextPoll);
    request?.abort();
    const scope = options.scope;
    if (reset) {
      stop();
      snapshot = recent.get(scope) ?? null;
      if (snapshot?.date < publishedDate) snapshot = null;
      slot = null;
      pendingReplay = null;
      overviewBoards.clear();
      clearSelection();
    }
    clearTimeout(intentTimer);
    intentButton = null;
    if (preload && (preload.scope !== scope || preload.signal?.aborted)) cancelPreload();
    const initial = preload?.controller.signal.aborted ? null : preload;
    preload = null;
    const current = initial?.controller ?? new AbortController();
    setRefreshRequest(current);
    const wasFailed = failed;
    let redraw = reset || !snapshot;
    if (redraw) render();
    try {
      const cached = snapshot ?? await (initial?.cached ?? quickCache(scope));
      current.signal.throwIfAborted();
      if (!snapshot && cached?.basis === 'total-net' && cached.scope === scope && cached.date >= publishedDate) {
        snapshot = cached;
        render();
      }
      const retained = snapshot?.overview ? snapshot : null;
      const data = snapshot ? await syncCashflow(scope, retained ? null : snapshot, current.signal, retained,
        initial?.index, reason === 'poll', manual) :
        await readColdCashflow(scope, current.signal, first => {
          if (first.date < publishedDate) return false;
          snapshot = first;
          publishedDate = first.date;
          overviewBoards.clear();
          return true;
        }, initial?.response, render, manual);
      current.signal.throwIfAborted();
      if (data.date < publishedDate || snapshot?.overview && olderFlow(data, snapshot)) throw new Error('Unexpected earlier trading date');
      if (snapshot && data.date !== snapshot.date) {
        stop();
        slot = null;
        pendingReplay = null;
        clearSelection();
      }
      if (data !== snapshot) void saveCashflow(database, data);
      // A resumed overview may have pending UI from before an interruption.
      redraw = data !== snapshot && (retained !== null || !keepOverview(data));
      snapshot = data;
      overviewBoards.clear();
      publishedDate = data.date;
      recent.set(scope, data);
      failed = false;
      if (pendingReplay) {
        const intended = pendingReplay;
        pendingReplay = null;
        if (intended.play) startReplay();
        else slot = intended.slot;
      }
    } catch {
      if (request === current) failed = true;
    } finally {
      initial?.controller.abort();
      if (request === current) {
        setRefreshRequest(null);
        if (redraw || failed !== wasFailed) render();
        scheduleRefresh();
      }
    }
  }

  function openTabs(showTdx) {
    if (!showTdx && eastmoney.hidden) window.dispatchEvent(new Event('cashflow-eastmoney-open'));
    const returning = showTdx && panel.hidden;
    panel.hidden = !showTdx;
    eastmoney.hidden = showTdx;
    eastmoneySearch.hidden = showTdx;
    sessionDate.hidden = !showTdx || !snapshot?.date;
    for (const [button, selected] of [[tdx, showTdx], [dc, !showTdx]]) {
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    if (showTdx) {
      // The theme or playback state may have changed while this tab was hidden.
      if (returning && snapshot) render();
      refresh();
      if (memberData) void refreshMembers();
    }
    else {
      viewport.suspend();
      cancelPreload();
      pauseDetails();
      for (const chart of charts) chart.prices.clear();
      clearTimeout(nextPoll);
      request?.abort();
      setRefreshRequest(null);
      stop();
      pendingReplay = null;
      for (const chart of charts) chart.hoverId = null;
    }
  }

  function appendMembers() {
    const rows = memberData.rows;
    const start = memberRows.childElementCount;
    if (start >= rows.length) return;
    const end = Math.min(rows.length, memberData.limit);
    const batch = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const { code, name, value, values } = rows[index];
      const row = element('tr', '');
      const rank = element('td', Number.isFinite(value) ? String(index + 1) : '—');
      rank.className = 'tdx-member-rank';
      const security = element('th', '');
      security.scope = 'row';
      const stock = element('button', '');
      stock.type = 'button';
      stock.dataset.tdxStock = code;
      row.title = '查看个股分时，↑ / ↓ 切换个股';
      stock.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
      stock.setAttribute('aria-pressed', String(code === memberData.stock));
      const codeLabel = element('span', code.slice(2));
      codeLabel.className = 'tdx-board-code';
      stock.append(element('span', name), codeLabel);
      security.append(stock);
      row.append(rank, security);
      for (const key of memberColumns[memberView]) {
        const amount = values[key];
        const label = !Number.isFinite(amount) ? '—' : key === 'price' ? amount.toFixed(2) :
          key === 'change' ? display(amount) + '%' : display(amount / 1e8) + '亿';
        const cell = element('td', label);
        if (key !== 'price') cell.dataset.tone = tone(amount);
        row.append(cell);
      }
      batch.append(row);
    }
    memberRows.append(batch);
  }

  memberList.addEventListener('scroll', () => {
    if (!memberData || memberList.hidden || memberData.limit >= memberData.rows.length) return;
    if (memberList.scrollHeight - memberList.scrollTop < memberList.clientHeight * 2) {
      memberData.limit += memberBatchSize;
      appendMembers();
    }
  });

  function renderMembers() {
    const { roster = [], failures } = memberData;
    const sample = memberData[memberView];
    const quotes = memberView === 'quotes';
    const sort = updateMemberHeaders(memberSorts[memberView], {
      key: quotes ? 'change' : options.metric,
      order: memberData.chart.side.dataset.tdxSide === 'out' ? 1 : -1,
    }, memberColumns[memberView], (_, label) => quotes ? label : label + '，单位亿元');
    const label = quotes ? sort.key === 'price' ? '最新价' : '涨跌幅' : metricLabels[sort.key] + '净额';
    const rows = sample || failures.has(memberView) ? sortedCashflowMembers(roster, sample, sort) : [];
    const size = rows.reduce((total, row) => total + Number.isFinite(row.value), 0);
    const stamp = sample?.observedAt?.slice(11, 16);
    const context = [memberData.date];
    if (roster.length && memberData.date < sessionClock().date) context.push('通达信当前成分名单');
    if (stamp) context.push((quotes ? '行情 ' : '资金 ') + stamp);
    if (sample) context.push(`${label} ${size}/${roster.length} 只`, sample.source);
    const notices = [];
    memberData.replay = memberData.chart.through < Number(minute.max);
    if (memberData.replay) notices.push('个股数据不随回放变化');
    const loading = memberData.available && !sample && !failures.has(roster.length ? memberView : 'roster');
    if (!memberData.available) notices.push('当前暂无成分股数据');
    else if (!roster.length) notices.push(loading ? '正在读取成分股…' : '暂未取得通达信成分股');
    else if (!sample) notices.push((loading ? '正在读取' : '暂未取得') + (quotes ? '报价' : '资金数据'));
    else {
      if (quotes && memberData.supplementing) notices.push('补充报价中…');
      if (sample.stale || failures.has(memberView)) notices.push('更新暂缺');
      if (!size) notices.push('暂无可排名数据');
      else if (size < rows.length) notices.push(`部分样本 · ${label} ${size}/${rows.length} 只`);
    }
    renderMemberNotice(membersPanel, context, notices, loading, memberData.chart);
    get('member-controls').hidden = !roster.length && !loading;
    for (const button of membersPanel.querySelectorAll('[data-tdx-member-view]')) {
      button.setAttribute('aria-pressed', String(button.dataset.tdxMemberView === memberView));
    }
    get('member-count').textContent = roster.length + ' 只';
    memberList.hidden = !rows.length;
    const active = document.activeElement?.dataset.tdxStock;
    memberData.rows = rows;
    memberRows.replaceChildren();
    appendMembers();
    if (active) memberRows.querySelector(`[data-tdx-stock="${CSS.escape(active)}"]`)?.focus({ preventScroll: true });
  }

  function showStockPrice() {
    const { stockCursor, series } = memberData;
    const slot = stockCursor ?? lastVisibleSlot(series.prices, stockViewport.range);
    const point = series.chartPoints[slot];
    const movement = stockReadout.lastElementChild;
    stockReadout.hidden = false;
    stockReadout.firstElementChild.textContent = point?.price?.toFixed(2) ?? '—';
    movement.hidden = !Number.isFinite(point?.percent);
    movement.textContent = movement.hidden ? '' : display(point.percent) + '%';
    movement.dataset.tone = tone(point?.percent);
  }

  function drawMemberStock() {
    if (panel.hidden || !memberData?.series || stockPlot.hidden) return;
    const { prices, previousClose, latest } = memberData.series;
    const geometry = drawCashflowStock(stockCanvas, prices, previousClose, stockViewport.range);
    updateStockPointer(geometry, latest);
    showStockPrice();
  }

  async function loadMemberStock(state, code) {
    stockRequest?.abort();
    const current = new AbortController();
    stockRequest = current;
    const status = get('stock-status');
    const key = state.date + ':' + code;
    const active = () => !current.signal.aborted && memberData === state && state.stock === code && !panel.hidden;
    const show = series => {
      if (!active()) return false;
      const chartPoints = series.chartPoints ?? memberPricePoints(series.points ?? [], series.previousClose);
      const latest = chartPoints.findLastIndex(point => point.price !== null);
      if (latest < 0) return false;
      const count = chartPoints.filter(point => point.price !== null).length;
      if (state.series && (state.series.latest > latest ||
          state.series.latest === latest && state.series.count > count)) return false;
      const prices = series.prices ?? chartPoints.map(point => point.price);
      state.series = { receivedAt: Date.now(), ...series, chartPoints, prices, latest, count };
      cachedSeries.delete(key);
      cachedSeries.set(key, state.series);
      if (cachedSeries.size > 50) cachedSeries.delete(cachedSeries.keys().next().value);
      stockPlot.hidden = false;
      status.textContent = series.stale ? '分时更新暂缺 · 截至' + minuteLabel(latest) : '';
      get('stock-title').title = [state.date, minuteLabel(latest), series.source].filter(Boolean).join(' · ');
      drawMemberStock();
      return true;
    };
    const saved = cachedSeries.get(key);
    if (!state.series && saved) show(saved);
    try {
      if (state.series && !state.series.stale && Date.now() - state.series.receivedAt < directRefreshMs) return;
      if (!state.series) {
        status.textContent = '正在读取当日分时';
        await new Promise(resolve => setTimeout(resolve, 100));
        if (!active()) return;
      }
      const time = sessionClock();
      const latest = state.date < time.date ? '15:00' : time.latest;
      const direct = await (async () => {
        if (state.date > time.date) return null;
        const url = 'https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=' + code;
        const response = await fetch(url, { cache: 'no-store',
          signal: AbortSignal.any([current.signal, AbortSignal.timeout(2500)]) });
        if (!response.ok) return null;
        return readTencentMemberMinute(await response.json(), code, state.date, latest);
      })().catch(() => null);
      if (!active()) return;
      if (direct?.points.length) {
        show(direct);
        const slot = minuteSlots.get(direct.points.at(-1)[0]);
        if (slot >= minuteSlots.get(latest) - 1 && direct.points.length === slot + 1) return;
      }
      if (state.series && Date.now() - (state.stockFallbackAt ?? 0) < backendRefreshMs) return;
      state.stockFallbackAt = Date.now();
      const series = await readMemberData('member-minute', state, current.signal, { stock: code });
      if (!show(series) && active() && !state.series) throw new Error('Empty minute series');
    } catch {
      if (active()) status.textContent = state.series ? '分时更新暂缺 · 截至' + minuteLabel(state.series.latest) : '暂未取得当日分时';
    } finally {
      if (stockRequest === current) stockRequest = null;
    }
  }

  function closeMemberStock() {
    stockRequest?.abort();
    stockRequest = null;
    stockViewport.suspend();
    memberData.stock = memberData.series = null;
    const selected = memberRows.querySelector('[aria-pressed=true]');
    selected?.setAttribute('aria-pressed', 'false');
    if (stockChart.contains(document.activeElement)) (selected ?? memberList).focus({ preventScroll: true });
    stockChart.hidden = true;
  }

  function selectMemberStock(button, scroll, toggle) {
    const code = button.dataset.tdxStock;
    if (memberData.stock === code) {
      if (toggle) closeMemberStock();
      return;
    }
    const stock = memberData.roster?.find(row => row[0] === code);
    if (!stock) return;
    memberData.stock = code;
    memberData.series = memberData.stockCursor = null;
    stockReadout.hidden = true;
    memberData.stockFallbackAt = null;
    stockPlot.hidden = true;
    stockViewport.reset();
    stockChart.hidden = false;
    get('stock-name').textContent = stock[1];
    get('stock-code').textContent = code.slice(2);
    get('stock-title').title = memberData.date;
    stockCanvas.setAttribute('aria-label', stock[1] + '当日价格分时');
    memberRows.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    void loadMemberStock(memberData, code);
    if (scroll) stockChart.scrollIntoView({ block: 'nearest' });
  }

  async function loadMemberFunds(state) {
    if (fundsRequest || !state.roster || document.hidden || panel.hidden || state !== memberData) return;
    if (state.funds && Date.now() - state.fundsAt < backendRefreshMs) return;
    const current = new AbortController();
    fundsRequest = current;
    const active = () => !current.signal.aborted && memberData === state && !panel.hidden;
    try {
      const data = await readMemberData('members', state, current.signal);
      if (active()) {
        state.funds = data;
        state.fundsAt = Date.now();
        state.failures.delete('funds');
      }
    } catch {
      if (active()) state.failures.add('funds');
    } finally {
      if (fundsRequest === current) fundsRequest = null;
      if (active() && memberView === 'funds') renderMembers();
    }
  }

  async function refreshMembers() {
    const state = memberData;
    if (!state || !snapshot?.allowMembers || panel.hidden || document.hidden || memberRequest || state.date !== snapshot.date) return;
    clearTimeout(memberTimer);
    const current = new AbortController();
    memberRequest = current;
    const active = () => !current.signal.aborted && memberData === state && !panel.hidden;
    let directCount = 0;
    if (state.stock && !stockRequest) void loadMemberStock(state, state.stock);
    try {
      if (!state.roster) {
        const key = 'verified-roster:' + state.code;
        const cached = await quickCache(key);
        current.signal.throwIfAborted();
        const data = cached?.date === state.date ? cached :
          await readMemberData('member-quotes', state, current.signal, { roster: '1' });
        const roster = data.members;
        if (!roster?.length || !roster.every(row => /^(?:sh|sz|bj)\d{6}$/.test(row[0]) && typeof row[1] === 'string')) {
          throw new Error('Invalid member roster');
        }
        if (!active()) return;
        state.roster = roster;
        state.failures.delete('roster');
        renderMembers();
        if (cached !== data) {
          void database.then(db => {
            if (!active() || snapshot?.date !== state.date) return;
            try { db?.transaction('latest', 'readwrite').objectStore('latest').put({ date: state.date, members: roster }, key); }
            catch { /* Same-day in-memory roster can still be used. */ }
          });
        }
      }
      if (memberView === 'funds') {
        void loadMemberFunds(state);
        return;
      }
      if (state.quotes && Date.now() - state.quotesAt < directRefreshMs) return;
      const direct = await tencentQuotes(state.roster.map(([code]) => code), state.date, current.signal);
      if (!active()) return;
      directCount = direct.size;
      const combinedQuotes = new Map(direct);
      const updateQuotes = (fallback, stale = false) => {
        const existing = new Map((state.quotes?.quotes ?? []).map(row => [row[0], row]));
        state.quotes = { observedAt: [...combinedQuotes.values()].map(row => row.at).filter(Boolean).sort()[0] ??
          fallback?.observedAt ?? state.quotes?.observedAt, stale,
        source: directCount ? (fallback ? '腾讯行情 · 通达信补充' : '腾讯行情') : '通达信',
        quotes: state.roster.map(([symbol, name]) => {
          const quote = combinedQuotes.get(symbol);
          return quote ? [symbol, name, quote.price, quote.prior] : existing.get(symbol) ?? [symbol, name, null, null];
        }) };
        state.quotesAt = Date.now();
        if (memberView === 'quotes') renderMembers();
      };
      state.supplementing = directCount < state.roster.length && Date.now() - (state.quoteFallbackAt ?? 0) >= backendRefreshMs;
      if (directCount) {
        state.failures.delete('quotes');
        updateQuotes(null);
      }
      try {
        if (state.supplementing) {
          const fallback = await readMemberData('member-quotes', state, current.signal);
          if (!active()) return;
          state.quoteFallbackAt = Date.now();
          for (const [symbol, , price, prior] of fallback.quotes ?? []) {
            if (!combinedQuotes.has(symbol) && validPrice(price) && validPrice(prior)) {
              combinedQuotes.set(symbol, { price, prior, at: fallback.observedAt });
            }
          }
          state.failures.delete('quotes');
          state.supplementing = false;
          updateQuotes(fallback, fallback.stale);
        }
      } catch {
        if (active()) {
          state.supplementing = false;
          state.failures.add('quotes');
          renderMembers();
        }
      }
    } catch {
      if (active()) {
        state.failures.add(state.roster ? 'quotes' : 'roster');
        renderMembers();
      }
    } finally {
      if (memberRequest === current) memberRequest = null;
      if (active() && !snapshot?.closed && !document.hidden) {
        const delay = snapshot?.nextCheckAt - Date.now();
        memberTimer = setTimeout(refreshMembers, delay >= 0 ? Math.max(delay + 1500, 2000) :
          memberView === 'quotes' && (directCount || state.quotesAt) ? directRefreshMs : backendRefreshMs);
      }
    }
  }

  // Keep only successful samples for quick back-and-forth navigation. Never
  // reuse a board across trading dates or carry over selection/request state.
  function rememberMembers() {
    if (!memberData?.roster) return;
    const { date, code, roster, quotes, quotesAt, quoteFallbackAt, funds, fundsAt, failures } = memberData;
    const key = date + ':' + code;
    memberCache.delete(key);
    const entry = { roster };
    if (quotes && !quotes.stale && !failures.has('quotes') && !memberData.supplementing) {
      Object.assign(entry, { quotes, quotesAt, quoteFallbackAt });
    }
    if (funds && !funds.stale && !failures.has('funds')) Object.assign(entry, { funds, fundsAt });
    memberCache.set(key, entry);
    if (memberCache.size > 8) memberCache.delete(memberCache.keys().next().value);
  }

  function closeMembers() {
    if (!memberData) return;
    rememberMembers();
    pauseDetails();
    memberData = null;
    membersPanel.hidden = true;
  }

  function openMembers(chart) {
    const board = chart.selectedTrace?.board;
    if (!board || !snapshot) {
      if (memberData?.chart === chart) closeMembers();
      return;
    }
    const available = Boolean(snapshot.allowMembers);
    if (memberData?.code === board.code && memberData.date === snapshot.date && memberData.available === available &&
        !memberData.failures.size) return;
    rememberMembers();
    pauseDetails();
    if (!memberData) {
      memberView = 'quotes';
      memberSorts = { quotes: null, funds: null };
    }
    const cached = available && memberCache.get(snapshot.date + ':' + board.code);
    memberData = { chart, code: board.code, date: snapshot.date, available, failures: new Set(), limit: memberBatchSize };
    if (cached) {
      memberData.roster = cached.roster;
      if (Date.now() - cached.quotesAt < directRefreshMs) {
        memberData.quotes = cached.quotes;
        memberData.quotesAt = cached.quotesAt;
        memberData.quoteFallbackAt = cached.quoteFallbackAt;
      }
      if (Date.now() - cached.fundsAt < backendRefreshMs) {
        memberData.funds = cached.funds;
        memberData.fundsAt = cached.fundsAt;
      }
    }
    get('member-name').textContent = board.name;
    get('member-code').textContent = board.code;
    memberList.scrollTop = 0;
    stockChart.hidden = true;
    membersPanel.hidden = false;
    renderMembers();
    revealRankedBoard(chart);
    // Move the chart and highlight immediately, coalesce rapid keyboard navigation.
    if (available) memberTimer = setTimeout(refreshMembers, 120);
  }

  nav.hidden = false;
  refreshButton.addEventListener('click', () => refresh(false, 'manual'));
  nav.addEventListener('click', event => {
    const target = event.target.closest('[role=tab]');
    if (target) openTabs(target === tdx);
  });
  nav.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const target = event.key === 'Home' ? tdx : event.key === 'End' ? dc : event.target === tdx ? dc : tdx;
    target.focus();
    openTabs(target === tdx);
  });
  updateDetails.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') updateDetails.open = true;
  });
  updateDetails.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') updateDetails.open = false;
  });
  updateDetails.addEventListener('keydown', event => {
    if (event.key === 'Escape') updateDetails.open = false;
  });
  let renderFrame;
  minute.addEventListener('input', () => {
    viewport.suspend();
    stop();
    if (snapshot?.overview) {
      pendingReplay = { slot: Number(minute.value) };
      minute.setAttribute('aria-valuetext', minuteLabel(pendingReplay.slot));
      latest.disabled = false;
      void refresh();
      return;
    }
    slot = Number(minute.value);
    if (!renderFrame) renderFrame = requestAnimationFrame(() => { renderFrame = null; render(); });
  });
  latest.addEventListener('click', () => { viewport.suspend(); stop(); pendingReplay = null; slot = null; render(); });
  function startReplay() {
    if (slot == null || slot >= Number(minute.max)) slot = 0;
    playback = setInterval(() => {
      if (++slot >= Number(minute.max)) stop();
      render();
    }, 300);
  }
  play.addEventListener('click', () => {
    viewport.suspend();
    if (snapshot?.overview) {
      pendingReplay = pendingReplay?.play ? null : { play: true };
      void refresh();
      render();
      return;
    }
    if (playback != null) stop();
    else startReplay();
    render();
  });

  function selectFlowLine(chart, id, toggle = false) {
    viewport.clearMeasurement();
    chart.tableBoard = null;
    chart.selectedId = toggle && chart.selectedId === id ? null : id;
    drawChart(chart);
    openMembers(chart);
  }

  function selectRankedBoard(code, scrollToChart, toggle) {
    const board = snapshot?.boards.find(row => row.code === code);
    if (!board) return;
    viewport.clearMeasurement();
    const amount = flowValues(board, charts[0].through, options.metric, 'total').amount;
    const chart = charts.find(chart => chart.selectedId === code) ??
      charts.find(chart => chart.markButtons.has(code)) ?? charts[amount < 0 ? 1 : 0];
    if (toggle && chart.selectedId === code && memberData?.chart === chart) {
      selectFlowLine(chart, null);
      return;
    }
    chart.tableBoard = chart.selectedId = code;
    chart.hoverId = chart.cursorSlot = null;
    loadOverviewBoard(code);
    drawChart(chart);
    openMembers(chart);
    if (scrollToChart) chart.side.scrollIntoView({ block: 'nearest' });
  }

  for (const chart of charts) {
    const { legend, marks, canvas } = chart;
    bindCashflowChartControls(chart, () => { viewport.clearMeasurement(); render(); });
    for (const group of [legend, marks]) {
      bindCashflowBoardKeys(group, '[data-tdx-line], [data-tdx-mark]',
        button => selectFlowLine(chart, button.dataset.tdxLine ?? button.dataset.tdxMark));
      group.addEventListener('pointerover', event => {
        const button = event.target.closest('button');
        if (event.pointerType === 'mouse' && button) showHover(chart, button.dataset.tdxLine ?? button.dataset.tdxMark);
      });
      group.addEventListener('pointerout', event => {
        if (event.target.closest('button') !== event.relatedTarget?.closest?.('button')) showHover(chart, null);
      });
      group.addEventListener('focusin', event => {
        if (event.target.matches(':focus-visible')) showHover(chart, event.target.dataset.tdxLine ?? event.target.dataset.tdxMark);
      });
      group.addEventListener('focusout', () => showHover(chart, null));
    }
    chart.tableReset.addEventListener('click', () => {
      chart.hoverId = null;
      selectFlowLine(chart, null);
    });
    chart.updatePointer = viewport.bind(canvas, {
      readTrace(point) {
        const selected = chart.selectedTrace;
        return selected ? { ...selected, prices: chart.measurePrices } : lineAtPointer(chart.lines, chart.geometry, point);
      },
      onHover(point, slot) {
        const next = chart.selectedId ? slot : point?.slot ?? null;
        const hover = chart.selectedId ? null : lineAtPointer(chart.lines, chart.geometry, point)?.id;
        const changed = chart.hoverId !== hover;
        if (!changed && chart.cursorSlot === next) return;
        chart.cursorSlot = next;
        chart.hoverId = hover;
        if (changed && !chart.selectedId) drawChart(chart);
        else if (chart.selectedId || hover) chart.observeSlot?.(next);
      },
      onSelect(point) {
        if (chart.selectedId) return false;
        const line = lineAtPointer(chart.lines, chart.geometry, point);
        if (!line) return false;
        selectFlowLine(chart, line.id);
        return true;
      },
    });
  }

  bindCashflowRankingRows(table, '[data-tdx-board]',
    (button, scroll, toggle) => selectRankedBoard(button.dataset.tdxBoard, scroll, toggle));
  bindCashflowRankingRows(memberRows, '[data-tdx-stock]', selectMemberStock);
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const chosen = button.dataset;
    if (chosen.tdxMemberView && memberData) {
      if (memberView === chosen.tdxMemberView) return;
      memberView = chosen.tdxMemberView;
      memberList.scrollTop = 0;
      memberData.limit = memberBatchSize;
      renderMembers();
      if (memberData.roster) {
        if (memberView === 'funds') void loadMemberFunds(memberData);
        else void refreshMembers();
      }
    } else if (chosen.tdxMemberSort && memberData) {
      memberSorts[memberView] = nextCashflowSort(memberSorts[memberView], chosen.tdxMemberSort);
      memberList.scrollTop = 0;
      memberData.limit = memberBatchSize;
      renderMembers();
    } else if (chosen.tdxOption && options[chosen.tdxOption] !== button.value) {
      options[chosen.tdxOption] = button.value;
      if (chosen.tdxOption === 'scope') refresh(true);
      else if (chosen.tdxOption === 'metric') {
        viewport.suspend();
        tableSort = null;
        // Keep each selection in its chart even if the new ranking changes sides or drops it from the top 15.
        for (const chart of charts) {
          chart.tableBoard = chart.selectedId;
          loadOverviewBoard(chart.tableBoard);
        }
        render();
        if (memberData) {
          if (memberView === 'funds' && !memberSorts.funds) renderMembers();
          revealRankedBoard(memberData.chart);
        } else rankingScroll.scrollTop = 0;
      }
    } else if (chosen.tdxSort) {
      tableSort = nextCashflowSort(tableSort, chosen.tdxSort);
      rankingScroll.scrollTop = 0;
      orderRanking();
    } else if (chosen.tdxLine || chosen.tdxMark) {
      const id = chosen.tdxLine ?? chosen.tdxMark;
      const chart = charts.find(item => item.side === button.closest('[data-tdx-side]'));
      selectFlowLine(chart, id, true);
    }
  });
  function pauseDetails() {
    stockViewport.suspend();
    clearTimeout(memberTimer);
    memberRequest?.abort();
    memberRequest = null;
    fundsRequest?.abort();
    fundsRequest = null;
    stockRequest?.abort();
    stockRequest = null;
  }
  get('stock-close').addEventListener('click', closeMemberStock);
  new ResizeObserver(drawMemberStock).observe(stockCanvas);
  const resizeFlow = new ResizeObserver(redrawCharts);
  resizeFlow.observe(panel);
  for (const { canvas } of charts) resizeFlow.observe(canvas);
  new MutationObserver(() => { if (!panel.hidden) { render(); drawMemberStock(); } })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelPreload();
      viewport.suspend();
      for (const chart of charts) chart.prices.clear();
      clearTimeout(nextPoll);
      stop();
      pendingReplay = null;
      pauseDetails();
      request?.abort();
      setRefreshRequest(null);
    } else {
      refresh();
      if (memberData) void refreshMembers();
    }
  });
  openTabs(true);
}

if (typeof document !== 'undefined') start();
