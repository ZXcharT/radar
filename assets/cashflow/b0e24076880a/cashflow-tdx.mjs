import { drawChart as drawPriceChart, drawSmall, fullSession, slotX } from './charts.mjs';
import { MINUTES, minuteLabel } from './session.mjs';
import { bindCashflowBoardKeys, bindCashflowPriceShape, createCashflowViewport, flowRankGap, flowSeriesColors, flowTimeTicks, lastVisibleSlot, lineAtPointer, minuteBarScale, minuteFlowColors, minuteNetChange,
  observeCashflowPriceAxes, paintCashflowAmountAxis, renderCashflowObservation } from './cashflow-plot.mjs';
import { createBoardPriceLayer, renderBoardPrice } from './cashflow-board-price.mjs';
export { flowTimeTicks } from './cashflow-plot.mjs';

const rankLimit = 15;
const amountUnit = '亿元';
const metricLabels = { main: '主力', active: '主买', combined: '综合' };
const columns = ['main', 'active', 'combined', 'turnover', 'cap'];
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
    amount: net == null ? null : net / 1e8,
    turnover: net != null && turnover > 0 ? net / turnover * 100 : null,
    cap: net != null && board.priorCap > 0 ? net / board.priorCap * 1000 : null,
    main: main == null ? null : main / 1e8,
    active: active == null ? null : active / 1e8,
    combined: combined == null ? null : combined / 1e8,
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
    for (let slot = entry.values.length; slot <= through; slot++) {
      entry.values.push(flowValues(board, slot, metric, window).amount);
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

function nextSortOrder(sort, key) {
  if (sort?.key !== key) return -1;
  return sort.order < 0 ? 1 : 0;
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

async function readMetric(metric, pool, params, signal, onResponse) {
  const url = new URL('/market/data/metric-tdx-' + metric + '.json', location.origin);
  url.searchParams.set('pool', pool);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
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
const historyFields = { main: 1, active: 2, paired: 4 };
const historyMetric = { main: 1, active: 2, combined: 7 };
const maxMinuteRequests = 4;
const maxBatchMinutes = 16;
const backendRefreshMs = 2 * 60_000;
const directRefreshMs = 60_000;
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

export function unpackCashflowSnapshot({ packed, ...summary }) {
  if (!packed) return summary;
  const { version, boards, paired } = packed;
  if (version !== 1 || !Array.isArray(boards) || boards.length > summary.total ||
      typeof paired !== 'string' || paired.length !== boards.length * MINUTES || /[^01-]/.test(paired)) {
    throw new Error('Invalid packed funds flow snapshot');
  }
  const count = boards.length * MINUTES;
  function column(encoded) {
    const bytes = atob(encoded);
    if (bytes.length !== count * 8) throw new Error('Invalid packed funds flow column');
    const data = new DataView(new ArrayBuffer(count * 8));
    for (let byte = 0; byte < 8; byte++) {
      for (let at = 0; at < count; at++) data.setUint8(at * 8 + byte, bytes.charCodeAt(byte * count + at));
    }
    return Array.from({ length: count }, (_, at) => {
      const value = data.getFloat64(at * 8, true);
      return Number.isFinite(value) ? value : null;
    });
  }
  const main = column(packed.main), active = column(packed.active);
  const mainAmount = column(packed.mainAmount);
  const activeAmount = packed.activeAmount === undefined ? mainAmount : column(packed.activeAmount);
  return { ...summary, boards: boards.map(([code, name, priorCap], index) => {
    const start = index * MINUTES, end = start + MINUTES;
    return { code, name, priorCap, main: main.slice(start, end), active: active.slice(start, end),
      mainAmount: mainAmount.slice(start, end), activeAmount: activeAmount.slice(start, end),
      paired: Array.from(paired.slice(start, end), value => value === '-' ? null : value === '1') };
  }) };
}

export function completeCashflowSnapshot(first, rest) {
  if (!rest.remainder) return rest;
  const { overview } = first;
  if (rest.remainder !== overview.revision || rest.date !== first.date || rest.scope !== first.scope ||
      rest.boards.length !== first.boards.length) throw new Error('Unexpected funds flow continuation');
  const { remainder, ...summary } = rest;
  const boards = rest.boards.map((board, index) => {
    const head = first.boards[index];
    if (head.code !== board.code) throw new Error('Unexpected funds flow continuation board');
    const fields = Object.fromEntries(flowFields.map(field => {
      const alreadyRead = Boolean(overview.history[head.code] & historyFields[field]);
      if (alreadyRead) return [field, head[field]];
      const values = board[field].slice();
      for (const slot of [overview.end - 1, overview.end]) if (slot >= 0) values[slot] = head[field][slot];
      return [field, values];
    }));
    return { ...board, ...fields };
  });
  return { ...summary, boards };
}

function validCashflow(data, scope) {
  return data?.basis === 'total-net' && data.scope === scope;
}

async function readCashflowOverview(scope, signal, onResponse) {
  try {
    const data = unpackCashflowSnapshot(await readMetric('flow', scope, { view: '1' }, signal, onResponse));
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

async function readColdCashflow(scope, signal, showOverview) {
  const overview = new AbortController();
  const continuation = new AbortController();
  let timer, full;
  const startFull = first => full ??= syncCashflow(scope, null, AbortSignal.any([signal, continuation.signal]), first);
  const slow = new Promise(resolve => {
    timer = setTimeout(() => { void startFull().then(resolve, () => {}); }, 800);
  });
  const first = readCashflowOverview(scope, AbortSignal.any([signal, overview.signal]), () => clearTimeout(timer))
    .then(data => {
      signal.throwIfAborted();
      if (!data) return startFull();
      if (!data.overview) return data;
      return startFull(showOverview(data) ? data : undefined);
    });
  try {
    return await Promise.race([first, slow]);
  } finally {
    clearTimeout(timer);
    overview.abort();
    continuation.abort();
  }
}

async function syncCashflow(scope, saved, signal, first) {
  const valid = data => validCashflow(data, scope);
  if (saved && Array.isArray(saved.versions)) {
    try {
      const index = await readMetric('flow-index', scope, {}, signal);
      if (!valid(index)) throw new Error('Unexpected funds flow index');
      if (olderFlow(index, saved)) return saved;
      const slots = cashflowMinuteChanges(saved, index);
      if (slots && slots.length <= maxBatchMinutes) {
        const validPacket = (packet, slot) => valid(packet) && packet.date === index.date && packet.slot === slot &&
          packet.version === index.versions[slot] && Array.isArray(packet.rows) &&
          packet.rows.every(row => Array.isArray(row) && row.length === 8);
        let packets;
        if (slots.length > maxMinuteRequests) {
          const batch = slots.map(slot => slot + ':' + index.versions[slot]).join(',');
          const result = await readMetric('flow-minute', scope, { date: index.date, batch }, signal);
          if (!valid(result) || result.date !== index.date || !Array.isArray(result.packets) ||
              result.packets.length !== slots.length || !result.packets.every((packet, n) => validPacket(packet, slots[n]))) {
            throw new Error('Unexpected funds flow minute batch');
          }
          packets = result.packets;
        } else packets = await Promise.all(slots.map(async slot => {
          const version = index.versions[slot];
          const packet = await readMetric('flow-minute', scope, { date: index.date, slot, version }, signal);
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
  const params = { wire: '1', ...(first ? { after: first.overview.revision } : {}) };
  const payload = await readMetric('flow', scope, params, signal).catch(error => {
    if (error.status !== 404) throw error;
    return readMetric('flow', scope, {}, signal);
  });
  let data;
  try {
    data = unpackCashflowSnapshot(payload);
    if (!valid(data) || !Array.isArray(data.boards)) throw new Error('Unexpected packed funds flow snapshot');
    if (data.remainder) data = completeCashflowSnapshot(first, data);
    if (data.overview) throw new Error('Full funds flow snapshot required');
  } catch {
    signal.throwIfAborted();
    data = await readMetric('flow', scope, {}, signal);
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

function openCashflowCache() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('onechart-tdx-flow', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('latest');
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(new Error('Cashflow cache unavailable'));
  }).catch(() => null);
}

async function cachedCashflow(database, scope) {
  const db = await database;
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const request = db.transaction('latest').objectStore('latest').get(scope);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(() => null);
}

function quickCache(database, scope) {
  return Promise.race([cachedCashflow(database, scope), new Promise(resolve => setTimeout(resolve, 150))]);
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
    title: side.querySelector('h2'), heading: side.querySelector('h2').textContent,
    tableReset: side.querySelector('[data-cashflow-reset-table]'),
    axisReset: side.querySelector('[data-tdx-axis-reset]'),
    priceAxis: side.querySelector('[data-board-price-axis]'), priceReadout: side.querySelector('[data-board-price-readout]'),
    marks: side.querySelector('[data-tdx-marks]'), lines: [], colors: new Map(), markButtons: new Map(),
  }));
  const compactLabels = matchMedia('(max-width: 700px)');
  const dialog = panel.querySelector('dialog');
  const stockChart = get('stock-chart'), stockPlot = get('stock-plot'), stockCanvas = stockPlot.querySelector('canvas');
  function redrawCharts() {
    if (panel.hidden || document.hidden) return;
    for (const chart of charts) drawChart(chart);
  }
  const viewport = createCashflowViewport(redrawCharts, panel.querySelector('[data-cashflow-full-session]'));
  observeCashflowPriceAxes(charts, redrawCharts);
  const boardPrices = new Map();
  for (const chart of charts) chart.prices = createBoardPriceLayer('tdx', () => {
    if (!panel.hidden && !document.hidden) drawChart(chart);
  }, boardPrices);
  const priceShape = bindCashflowPriceShape(panel, redrawCharts);
  const stockViewport = createCashflowViewport(drawMemberStock, stockChart.querySelector('[data-stock-full-session]'));
  const updateStockPointer = stockViewport.bind(stockCanvas, { unit: '' });
  const sorting = [...panel.querySelectorAll('[data-tdx-sort]')].map(button => {
    const label = button.textContent;
    const icon = element('span', '↕');
    icon.className = 'tdx-sort-icon';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    return { button, label, icon, key: button.dataset.tdxSort };
  });
  const options = { scope: 'industry-two', metric: 'main' };
  const database = openCashflowCache();
  let snapshot, request, memberRequest, nextPoll, failed = false, publishedDate = '';
  const recent = new Map();
  const cachedSeries = new Map();
  const coverageBySnapshot = new WeakMap();
  const overviewBoards = new Map();
  let overviewLookup, pendingReplay;
  const readNetSeries = createNetSeriesReader();
  const readMinuteSeries = createNetSeriesReader();
  const boardRows = new Map();
  let slot = null, playback = null, tableSort = null;
  let memberData, memberMetric, memberDirection, memberTimer, stockRequest, fundsRequest;

  function stop() {
    clearInterval(playback);
    playback = null;
  }

  function clearSelection() {
    viewport.clearMeasurement();
    for (const chart of charts) {
      chart.selectedId = null;
      chart.tableBoard = null;
      chart.hoverId = null;
      chart.axisId = null;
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
    const { side, canvas, legend, marks, markButtons, through, selectedId } = chart;
    const { range } = viewport;
    let lines = chart.lines;
    const focused = selectedId ?? chart.hoverId;
    const tableBoard = chart.tableBoard && !markButtons.has(chart.tableBoard) &&
      (overviewBoards.get(chart.tableBoard) ?? snapshot?.boards.find(board => board.code === chart.tableBoard));
    if (tableBoard) {
      const palette = flowSeriesColors[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
      lines = [...lines, { id: tableBoard.code, name: tableBoard.name, board: tableBoard, color: palette[0],
        values: hasOverviewHistory(tableBoard.code) ? readNetSeries(tableBoard, through, options.metric, 'total') : [] }];
    }
    const heading = tableBoard ? '板块分时' : chart.heading;
    if (chart.title.textContent !== heading) chart.title.textContent = heading;
    chart.tableReset.hidden = !tableBoard;
    const traced = lines.find(line => line.id === focused);
    chart.selectedTrace = selectedId ? traced : null;
    const axisBoard = selectedId && selectedId === chart.axisId ? traced : null;
    const lastFlow = traced ? lastVisibleSlot(traced.values, range) : -1;
    const at = chart.cursorSlot ?? (lastFlow >= 0 ? lastFlow : Math.min(through, range.end));
    const minuteValues = traced && hasOverviewHistory(traced.id) ? readMinuteSeries(traced.board, through, options.metric, 'minute') : null;
    const pinnedPrice = chart.prices.read(selectedId, snapshot?.date);
    const boardPrice = traced?.id === selectedId ? pinnedPrice : null;
    chart.measurePrices = boardPrice?.values?.slice(0, through + 1);
    const palette = getComputedStyle(side);
    const colors = {
      grid: palette.getPropertyValue('--oc-line').trim(),
      zero: palette.getPropertyValue('--oc-muted').trim(),
      muted: palette.getPropertyValue('--oc-muted').trim(),
      up: palette.getPropertyValue('--oc-attack').trim(),
      down: palette.getPropertyValue('--oc-weak').trim(),
      quote: palette.getPropertyValue('--oc-accent').trim(),
    };
    const priceOnly = Boolean(tableBoard && lastFlow < 0);
    const visible = (priceOnly ? [traced] : lines).map(line => ({
      ...line, emphasized: line.id === focused,
      hidden: Boolean(selectedId && line.id !== selectedId),
      opacity: traced && line.id !== focused ? .23 : 1,
    }));
    const geometry = drawSmall(canvas, visible, {
      range, cursor: slot == null ? null : through, decimals: 2, tickCount: 4,
      colors, amountOverlay: minuteValues, amountScale: minuteBarScale, amountColors: minuteFlowColors(palette),
      axisSeries: (axisBoard ?? (tableBoard ? traced : null))?.values,
      boardPrices: chart.measurePrices, previousClose: boardPrice?.previousClose, boardPriceShape: priceShape(), priceOnly,
    });
    renderBoardPrice(chart, boardPrice, geometry, at, traced?.name);
    chart.axisReset.hidden = !axisBoard;
    chart.axisReset.title = axisBoard ? '当前按' + axisBoard.name + '缩放，点击恢复纵轴' : '';
    chart.geometry = geometry;
    const axis = side.querySelector('[data-tdx-axis]');
    const ticks = side.querySelector('[data-tdx-ticks]');
    marks.hidden = !geometry;
    marks.setAttribute('aria-hidden', String(compactLabels.matches));
    paintCashflowAmountAxis(axis, marks, geometry);
    chart.updatePointer(geometry, through);
    ticks.replaceChildren();
    if (geometry) {
      for (const { label, at } of flowTimeTicks(canvas.clientWidth, geometry, range)) {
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
        const context = canvas.getContext('2d');
        const ends = placeFlowMarks(visibleEnds, geometry.top + 7, geometry.bottom - 7);
        marks.style.setProperty('--rank-step', flowRankGap(geometry.top + 7, geometry.bottom - 7, ends.length) + 'px');
        context.save();
        for (const { id, rank, name, color, labelY, last, values } of ends) {
          const y = geometry.y(values[last]);
          const inside = y >= geometry.top && y <= geometry.bottom;
          const x = slotX(canvas.clientWidth, last, range, geometry);
          const dimmed = Boolean(traced && id !== focused);
          if (inside && (!selectedId || id === selectedId) && !chart.measurePrices?.[last]) {
            context.globalAlpha = dimmed ? .23 : .84;
            context.fillStyle = color;
            context.beginPath();
            context.arc(x, y, id === focused ? 3 : 2, 0, Math.PI * 2);
            context.fill();
          }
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
        context.restore();
      }
    }
    const empty = side.querySelector('[data-tdx-empty]');
    empty.hidden = Boolean(geometry?.labelAt || geometry?.priceAt || boardPrice?.loading);
    empty.textContent = lines.length ? '该区间暂无分时数据' :
      side.dataset.tdxSide === 'in' ? '该时刻暂无净流入板块' : '该时刻暂无净流出板块';

    for (const button of legend.querySelectorAll('button')) {
      const id = button.dataset.tdxLine;
      button.setAttribute('aria-pressed', String(id === selectedId));
      button.classList.toggle('is-focused', id === focused);
    }
    renderCashflowObservation(side, traced, at, minuteValues?.[at]);
  }

  function showHover(chart, id) {
    if (chart.hoverId === id) return;
    chart.hoverId = id;
    drawChart(chart);
  }

  function renderChart(chart, visible, through) {
    const { side, legend, marks, markButtons } = chart;
    const palette = flowSeriesColors[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
    const active = document.activeElement?.dataset ?? {};
    const ids = new Set(visible.map(({ board }) => board.code));
    // Preserve the color of any line that stays in the visible ranking as the time cursor moves.
    for (const id of chart.colors.keys()) if (!ids.has(id)) chart.colors.delete(id);
    const usedColors = new Set(chart.colors.values());
    chart.lines = visible.map(({ board }, index) => {
      if (!chart.colors.has(board.code)) {
        const color = palette.findIndex((_, i) => !usedColors.has(i));
        chart.colors.set(board.code, color);
        usedColors.add(color);
      }
      return { id: board.code, board, name: board.name, rank: index + 1, color: palette[chart.colors.get(board.code)],
        values: readNetSeries(board, through, options.metric, 'total') };
    });
    chart.through = through;
    if (!ids.has(chart.hoverId)) chart.hoverId = null;
    if (!ids.has(chart.selectedId) && chart.selectedId !== chart.tableBoard) chart.selectedId = null;
    if (!ids.has(chart.axisId)) chart.axisId = null;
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

  function render() {
    sessionDate.hidden = panel.hidden || !snapshot?.date;
    if (snapshot?.date) {
      sessionDate.dateTime = snapshot.date;
      sessionDate.textContent = '交易日 ' + snapshot.date.slice(5);
    }
    const boards = snapshot?.boards ?? [];
    let sessionCoverage = coverageBySnapshot.get(snapshot);
    if (snapshot?.overview) {
      sessionCoverage = { end: snapshot.overview.end, observed: new Set(snapshot.overview.slots) };
    } else if (!sessionCoverage) {
      let end = -1;
      const observed = new Set();
      for (const board of boards) {
        for (let n = 0; n < MINUTES; n++) {
          if (!Number.isFinite(board.main[n]) && !Number.isFinite(board.active[n])) continue;
          observed.add(n);
          end = Math.max(end, n);
        }
      }
      sessionCoverage = { end, observed };
      if (snapshot) coverageBySnapshot.set(snapshot, sessionCoverage);
    }
    const { end, observed } = sessionCoverage;
    const through = Math.min(slot ?? end, end);
    const time = through >= 0 ? minuteLabel(through) : '—';
    const updatedThrough = end >= 0 ? '更新至' + minuteLabel(end) : '';
    renderTimeline(through, end, time);
    play.disabled = observed.size < 2;
    play.title = playback == null ? '播放' : '暂停';
    if (playLabel.textContent !== play.title) playLabel.textContent = play.title;
    play.setAttribute('aria-label', play.title);
    play.classList.toggle('is-playing', playback != null);
    latest.disabled = through < 0 || (slot == null && !pendingReplay);
    const rows = boards.map(board => ({ board, values: flowValues(board, through, options.metric, 'total') }));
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
      const partial = count < snapshot.total || observed.size < end + 1 || snapshot.closed && observed.size < MINUTES;
      coverageText = (partial ? '部分覆盖 · ' : '') + '板块 ' + count + '/' + snapshot.total + ' · 分钟 ' + observed.size + '/' + MINUTES;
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

    const rankBy = tableSort?.key ?? options.metric;
    const rankOrder = tableSort?.order ?? -1;
    const metricName = metricLabels[options.metric];
    get('ranking-context').textContent = through < end ? '回放至' + time : updatedThrough;
    for (const { button, label, icon, key } of sorting) {
      const sorted = key === rankBy;
      const head = button.parentElement;
      if (sorted) head.setAttribute('aria-sort', rankOrder < 0 ? 'descending' : 'ascending');
      else head.removeAttribute('aria-sort');
      button.classList.toggle('is-explicit-sort', tableSort?.key === key);
      icon.textContent = sorted ? (rankOrder < 0 ? '▼' : '▲') : '↕';
      const name = key === 'turnover' || key === 'cap' ? metricName + label : label + '，单位' + amountUnit;
      const next = nextSortOrder(tableSort, key);
      const action = next < 0 ? '从大到小排序' : next > 0 ? '从小到大排序' : '恢复默认排序';
      button.setAttribute('aria-label', name + '，' + action);
    }
    const stockFocus = document.activeElement?.dataset?.tdxBoard;
    const sortedRows = sortFlows(rows, rankBy, rankOrder).map(({ board, values }) => {
      let row = boardRows.get(board.code);
      if (!row) {
        const tr = element('tr', '');
        const name = element('th', '');
        name.scope = 'row';
        const button = element('button', '');
        button.type = 'button';
        button.dataset.tdxBoard = board.code;
        button.title = '查看分时，↑ / ↓ 切换板块';
        button.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
        const code = element('span', board.code);
        code.className = 'tdx-board-code';
        button.append(element('span', board.name), code);
        const members = element('button', '成分');
        members.type = 'button';
        members.className = 'cashflow-board-members';
        members.dataset.tdxBoardMembers = board.code;
        members.setAttribute('aria-label', '查看' + board.name + '成分股');
        name.append(button, members);
        const cells = columns.map(() => element('td', ''));
        tr.append(name, ...cells);
        row = { tr, members, cells };
        boardRows.set(board.code, row);
      }
      row.members.disabled = !snapshot.allowMembers;
      columns.forEach((key, index) => {
        const cell = row.cells[index];
        const label = display(values[key], digitsFor(key));
        const color = tone(values[key]);
        if (cell.textContent !== label) cell.textContent = label;
        if (cell.dataset.tone !== color) cell.dataset.tone = color;
      });
      return row.tr;
    });
    if (table.children.length !== sortedRows.length || sortedRows.some((row, index) => table.children[index] !== row)) {
      table.replaceChildren(...sortedRows);
    }
    if (stockFocus) table.querySelector('[data-tdx-board="' + CSS.escape(stockFocus) + '"]')?.focus({ preventScroll: true });
  }

  function scheduleRefresh() {
    clearTimeout(nextPoll);
    if (panel.hidden || document.hidden) return;
    const wait = snapshot?.nextCheckAt - Date.now();
    const delay = wait >= 0 ? Math.max(wait + 1500, 2000) : backendRefreshMs;
    nextPoll = setTimeout(refresh, Math.min(delay, 2_147_483_647));
  }

  function setRefreshRequest(controller) {
    request = controller;
    refreshButton.setAttribute('aria-disabled', String(Boolean(controller)));
    refreshButton.textContent = controller ? '刷新中…' : '刷新数据';
  }

  async function refresh(reset = false) {
    if (panel.hidden || document.hidden || request && !reset) return;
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
    const current = new AbortController();
    setRefreshRequest(current);
    const wasFailed = failed;
    let redraw = reset || !snapshot;
    if (redraw) render();
    try {
      const cached = snapshot ?? await quickCache(database, scope);
      current.signal.throwIfAborted();
      if (!snapshot && cached?.basis === 'total-net' && cached.scope === scope && cached.date >= publishedDate) {
        snapshot = cached;
        render();
      }
      const retained = snapshot?.overview ? snapshot : null;
      const data = snapshot ? await syncCashflow(scope, retained ? null : snapshot, current.signal, retained) :
        await readColdCashflow(scope, current.signal, first => {
          if (first.date < publishedDate) return false;
          snapshot = first;
          publishedDate = first.date;
          overviewBoards.clear();
          render();
          return true;
        });
      current.signal.throwIfAborted();
      if (data.date < publishedDate || snapshot?.overview && olderFlow(data, snapshot)) throw new Error('Unexpected earlier trading date');
      if (snapshot && data.date !== snapshot.date) {
        stop();
        if (dialog.open) dialog.close();
        slot = null;
        pendingReplay = null;
        clearSelection();
      }
      if (data !== snapshot) void saveCashflow(database, data);
      redraw ||= data !== snapshot;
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
      if (request === current) {
        setRefreshRequest(null);
        if (redraw || failed !== wasFailed) render();
        scheduleRefresh();
      }
    }
  }

  function openTabs(showTdx) {
    panel.hidden = !showTdx;
    eastmoney.hidden = showTdx;
    eastmoneySearch.hidden = showTdx;
    sessionDate.hidden = !showTdx || !snapshot?.date;
    for (const [button, selected] of [[tdx, showTdx], [dc, !showTdx]]) {
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    if (showTdx) refresh();
    else {
      viewport.suspend();
      for (const chart of charts) chart.prices.clear();
      clearTimeout(nextPoll);
      request?.abort();
      setRefreshRequest(null);
      stop();
      pendingReplay = null;
      for (const chart of charts) chart.hoverId = null;
    }
  }

  function renderMembers() {
    const quotes = new Map((memberData.quotes?.quotes ?? []).map(([code, , price, prior]) => [code, [price, prior]]));
    const funds = new Map((memberData.funds?.members ?? []).map(([code, main, active]) => [code, [main, active]]));
    const change = memberMetric === 'change';
    const rows = (memberData.roster ?? []).map(([code, name]) => {
      const [price, prior] = quotes.get(code) ?? [];
      const [main, active] = funds.get(code) ?? [];
      return { code, name, price, value: change ? priceChange(price, prior) : memberValue(main, active, memberMetric) };
    });
    const rank = rankMemberValues(rows);
    const limited = rank.size < 10;
    const label = change ? '涨跌幅' : metricLabels[memberMetric] + '净额';
    get('member-controls').hidden = !rows.length;
    for (const button of dialog.querySelectorAll('[data-tdx-member-metric]')) {
      button.setAttribute('aria-pressed', String(button.dataset.tdxMemberMetric === memberMetric));
    }
    for (const button of dialog.querySelectorAll('[data-tdx-member-direction]')) {
      const direction = button.dataset.tdxMemberDirection;
      button.setAttribute('aria-pressed', String(direction === memberDirection));
      button.disabled = direction !== 'all' && rank.size === 0;
      if (direction !== 'all') button.textContent = direction === 'top' ? (limited ? '降序' : '前五') : (limited ? '升序' : '后五');
    }
    const { quotes: quoteData, funds: fundData, failures } = memberData;
    const sample = change ? quoteData : fundData;
    const stamp = sample?.observedAt?.slice(11, 16);
    const notices = [memberData.date];
    if (memberData.date < sessionClock().date) notices.push('通达信当前成分名单');
    if (!rows.length) notices.push(failures.has('roster') ? '暂未取得通达信成分股' : '正在读取成分股');
    else if (!sample) notices.push(change ? (failures.has('quotes') ? '暂未取得报价' : '正在读取报价') :
      (failures.has('funds') ? '暂未取得资金数据' : '正在读取资金数据'));
    else {
      if (stamp) notices.push((change ? '行情 ' : '资金 ') + stamp);
      notices.push(`${label} ${rank.size}/${rows.length} 只`);
      if (change && memberData.supplementing) notices.push('补充报价中…');
      if (sample.stale || failures.has(change ? 'quotes' : 'funds')) notices.push('更新暂缺');
      if (!rank.size) notices.push('暂无可排名数据');
    }
    const message = notices.join(' · ');
    const status = get('member-status');
    if (status.textContent !== message) status.textContent = message;
    status.title = sample?.source ?? '';
    get('member-value').textContent = change ? label : label + '（亿）';
    const visible = memberDirection === 'all' || rank.size === 0 ? rows.toSorted(memberSort(-1)) : rank[memberDirection];
    get('member-list').hidden = !visible.length;
    const active = document.activeElement?.dataset.tdxStock;
    get('members').replaceChildren(...visible.map(({ code, name, price, value }, index) => {
      const row = element('tr', '');
      const indexCell = element('td', Number.isFinite(value) ? String(index + 1) : '—');
      indexCell.className = 'tdx-member-rank';
      const security = element('th', '');
      security.scope = 'row';
      const stock = element('button', '');
      stock.type = 'button';
      stock.dataset.tdxStock = code;
      stock.setAttribute('aria-pressed', String(code === memberData.stock));
      const codeLabel = element('span', code.slice(2));
      codeLabel.className = 'tdx-board-code';
      stock.append(element('span', name), codeLabel);
      security.append(stock);
      const lastPrice = element('td', validPrice(price) ? price.toFixed(2) : '—');
      const amount = element('td', Number.isFinite(value) ? display(change ? value : value / 1e8) + (change ? '%' : '') : '—');
      amount.dataset.tone = tone(value);
      row.append(indexCell, security, lastPrice, amount);
      return row;
    }));
    if (active) dialog.querySelector(`[data-tdx-stock="${CSS.escape(active)}"]`)?.focus({ preventScroll: true });
  }

  function drawMemberStock() {
    if (!dialog.open || !memberData?.series || stockPlot.hidden) return;
    const { chartPoints, previousClose } = memberData.series;
    const { range } = stockViewport;
    const palette = getComputedStyle(panel);
    const geometry = drawPriceChart(stockCanvas, chartPoints, previousClose, {
      price: palette.getPropertyValue('--oc-accent').trim(), grid: palette.getPropertyValue('--oc-line').trim(),
      zero: palette.getPropertyValue('--oc-muted').trim(),
    }, range);
    updateStockPointer(geometry, memberData.series.latest);
    if (!geometry) return;
    stockPlot.querySelector('[data-tdx-axis]').replaceChildren(...geometry.axisTicks.map(({ label, at }) => {
      const tick = element('span', label);
      tick.style.top = `${at}px`;
      return tick;
    }));
    stockPlot.querySelector('[data-tdx-ticks]').replaceChildren(...flowTimeTicks(stockCanvas.clientWidth, geometry, range).map(({ label, at }) => {
      const tick = element('span', label);
      tick.style.left = `${at}px`;
      return tick;
    }));
  }

  async function loadMemberStock(state, code) {
    stockRequest?.abort();
    const current = new AbortController();
    stockRequest = current;
    const status = get('stock-status');
    const key = state.date + ':' + code;
    const active = () => !current.signal.aborted && memberData === state && state.stock === code && dialog.open;
    const show = series => {
      if (!active()) return false;
      const chartPoints = series.chartPoints ?? memberPricePoints(series.points ?? [], series.previousClose);
      const latest = chartPoints.findLastIndex(point => point.price !== null);
      if (latest < 0) return false;
      const count = chartPoints.filter(point => point.price !== null).length;
      if (state.series && (state.series.latest > latest ||
          state.series.latest === latest && state.series.count > count)) return false;
      state.series = { ...series, chartPoints, latest, count };
      cachedSeries.delete(key);
      cachedSeries.set(key, state.series);
      if (cachedSeries.size > 50) cachedSeries.delete(cachedSeries.keys().next().value);
      stockPlot.hidden = false;
      status.textContent = (series.stale ? '分时更新暂缺 · ' : '') + '更新至' + minuteLabel(latest);
      status.title = series.source ?? '';
      drawMemberStock();
      return true;
    };
    const saved = cachedSeries.get(key);
    if (!state.series && saved) show(saved);
    if (!state.series) status.textContent = '正在读取当日分时';
    try {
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
      if (active()) status.textContent = state.series ? '分时更新暂缺 · 更新至' + minuteLabel(state.series.latest) : '暂未取得当日分时';
    } finally {
      if (stockRequest === current) stockRequest = null;
    }
  }

  function selectMemberStock(code) {
    if (memberData.stock === code && (stockRequest || memberData.series)) return;
    const stock = memberData.roster?.find(row => row[0] === code);
    if (!stock) return;
    memberData.stock = code;
    memberData.series = null;
    memberData.stockFallbackAt = null;
    stockPlot.hidden = true;
    stockViewport.reset();
    stockChart.hidden = false;
    get('stock-title').textContent = `${stock[1]} ${code.slice(2)} · ${memberData.date.slice(5)} 分时`;
    renderMembers();
    void loadMemberStock(memberData, code);
  }

  async function loadMemberFunds(state) {
    if (fundsRequest || !state.roster || document.hidden || !dialog.open) return;
    const current = new AbortController();
    fundsRequest = current;
    state.fundsRequestedAt = Date.now();
    const active = () => !current.signal.aborted && memberData === state && dialog.open;
    try {
      const data = await readMemberData('members', state, current.signal);
      if (active()) {
        state.funds = data;
        state.failures.delete('funds');
      }
    } catch {
      if (active()) state.failures.add('funds');
    } finally {
      if (fundsRequest === current) fundsRequest = null;
      if (active()) renderMembers();
    }
  }

  async function refreshMembers() {
    const state = memberData;
    if (!dialog.open || document.hidden || memberRequest || state.date !== snapshot?.date) return;
    clearTimeout(memberTimer);
    const current = new AbortController();
    memberRequest = current;
    const active = () => !current.signal.aborted && memberData === state && dialog.open;
    let directCount = 0;
    if (state.stock && !stockRequest) void loadMemberStock(state, state.stock);
    try {
      if (!state.roster) {
        const key = 'verified-roster:' + state.code;
        const cached = await quickCache(database, key);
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
      if (memberMetric !== 'change' && Date.now() - (state.fundsRequestedAt ?? 0) >= backendRefreshMs) {
        void loadMemberFunds(state);
      }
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
        renderMembers();
      };
      state.supplementing = directCount < state.roster.length && Date.now() - (state.quoteFallbackAt ?? 0) >= backendRefreshMs;
      if (directCount) {
        state.failures.delete('quotes');
        updateQuotes(null);
      }
      try {
        if (state.supplementing) {
          state.quoteFallbackAt = Date.now();
          const fallback = await readMemberData('member-quotes', state, current.signal);
          if (!active()) return;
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
          directCount ? directRefreshMs : backendRefreshMs);
      }
    }
  }

  function openMembers(board) {
    if (!snapshot?.allowMembers) return;
    memberData = { code: board.code, date: snapshot.date, failures: new Set() };
    memberMetric = 'change';
    memberDirection = 'top';
    panel.querySelector('#cashflow-tdx-members-title').textContent = board.name + ' · 成分股';
    stockChart.hidden = true;
    renderMembers();
    dialog.showModal();
    void refreshMembers();
  }

  nav.hidden = false;
  refreshButton.addEventListener('click', () => refresh());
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
    viewport.clearMeasurement();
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
  latest.addEventListener('click', () => { viewport.clearMeasurement(); stop(); pendingReplay = null; slot = null; render(); });
  function startReplay() {
    if (slot == null || slot >= Number(minute.max)) slot = 0;
    playback = setInterval(() => {
      if (++slot >= Number(minute.max)) stop();
      render();
    }, 300);
  }
  play.addEventListener('click', () => {
    viewport.clearMeasurement();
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
  }

  function selectRankedBoard(code, scrollToChart = true) {
    const board = snapshot?.boards.find(row => row.code === code);
    if (!board) return;
    viewport.clearMeasurement();
    const amount = flowValues(board, charts[0].through, options.metric, 'total').amount;
    const chart = charts.find(chart => chart.markButtons.has(code)) ?? charts[amount < 0 ? 1 : 0];
    chart.tableBoard = chart.selectedId = code;
    chart.hoverId = chart.cursorSlot = null;
    loadOverviewBoard(code);
    drawChart(chart);
    if (scrollToChart) chart.side.scrollIntoView({ block: 'nearest' });
  }

  for (const chart of charts) {
    const { legend, marks, canvas } = chart;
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
      group.addEventListener('dblclick', event => {
        const button = event.target.closest('button');
        const id = button?.dataset.tdxLine ?? button?.dataset.tdxMark;
        if (!id) return;
        chart.tableBoard = null;
        chart.axisId = chart.axisId === id ? null : id;
        chart.selectedId = id;
        drawChart(chart);
      });
    }
    chart.axisReset.addEventListener('click', () => {
      viewport.clearMeasurement();
      chart.axisId = null;
      drawChart(chart);
    });
    chart.tableReset.addEventListener('click', () => {
      viewport.clearMeasurement();
      chart.tableBoard = chart.selectedId = null;
      drawChart(chart);
    });
    chart.updatePointer = viewport.bind(canvas, {
      readTrace(point) {
        const selected = chart.selectedTrace;
        return selected ? { ...selected, prices: chart.measurePrices } : lineAtPointer(chart.lines, chart.geometry, point);
      },
      onHover(point) {
        const next = point?.slot ?? null;
        if (chart.cursorSlot === next) return;
        chart.cursorSlot = next;
        if (chart.selectedId || chart.hoverId) drawChart(chart);
      },
      onSelect(point) {
        const selectable = chart.selectedId ? chart.lines.filter(line => line.id === chart.selectedId) : chart.lines;
        const line = lineAtPointer(selectable, chart.geometry, point);
        if (!line) return false;
        chart.selectedId = line.id;
        drawChart(chart);
        return true;
      },
    });
  }

  bindCashflowBoardKeys(table, '[data-tdx-board]', button => selectRankedBoard(button.dataset.tdxBoard, false));
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const chosen = button.dataset;
    if (chosen.tdxMemberMetric && memberData) {
      memberMetric = chosen.tdxMemberMetric;
      renderMembers();
      if (memberMetric !== 'change' && !memberData.funds) void loadMemberFunds(memberData);
    } else if (chosen.tdxMemberDirection && memberData) {
      memberDirection = chosen.tdxMemberDirection;
      renderMembers();
    } else if (chosen.tdxStock && memberData) {
      selectMemberStock(chosen.tdxStock);
    } else if (chosen.tdxOption && options[chosen.tdxOption] !== button.value) {
      options[chosen.tdxOption] = button.value;
      if (chosen.tdxOption === 'metric') {
        clearSelection();
        tableSort = null;
        rankingScroll.scrollTop = 0;
      }
      if (chosen.tdxOption === 'scope') refresh(true);
      else {
        for (const chart of charts) loadOverviewBoard(chart.tableBoard);
        render();
      }
    } else if (chosen.tdxSort) {
      const order = nextSortOrder(tableSort, chosen.tdxSort);
      tableSort = order ? { key: chosen.tdxSort, order } : null;
      rankingScroll.scrollTop = 0;
      render();
    } else if (chosen.tdxLine || chosen.tdxMark) {
      const id = chosen.tdxLine ?? chosen.tdxMark;
      const chart = charts.find(item => item.side === button.closest('[data-tdx-side]'));
      selectFlowLine(chart, id, true);
    } else if (chosen.tdxBoard) {
      selectRankedBoard(chosen.tdxBoard);
    } else if (chosen.tdxBoardMembers) {
      const board = snapshot?.boards.find(row => row.code === chosen.tdxBoardMembers);
      if (board) openMembers(board);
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
  dialog.addEventListener('close', pauseDetails);
  new ResizeObserver(drawMemberStock).observe(stockCanvas);
  const resizeFlow = new ResizeObserver(() => { if (!panel.hidden) render(); });
  resizeFlow.observe(panel);
  for (const { canvas } of charts) resizeFlow.observe(canvas);
  new MutationObserver(() => { if (!panel.hidden) { render(); drawMemberStock(); } })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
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
      if (dialog.open) refreshMembers();
    }
  });
}

if (typeof document !== 'undefined') start();
