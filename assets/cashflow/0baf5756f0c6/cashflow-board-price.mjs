import { MINUTES, minuteLabel, relativeChange, validDate } from './session.mjs';

const minutes = new Map(Array.from({ length: MINUTES }, (_, slot) => [minuteLabel(slot), slot]));
const priceTtl = 60_000;
const boardPatterns = { tdx: /^88\d{4}$/, eastmoney: /^BK\d{4}$/ };

export function validBoardPriceIdentity(source, code, date) {
  return Object.hasOwn(boardPatterns, source) && typeof code === 'string' && boardPatterns[source].test(code) && validDate(date);
}

export function boardPricePoints(rows) {
  const points = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!Array.isArray(row) || row.length !== 5) continue;
    const [time, open, high, low, close] = row;
    if (!minutes.has(time) || ![open, high, low, close].every(value => Number.isFinite(value) && value > 0) ||
        high < Math.max(open, close) || low > Math.min(open, close)) continue;
    points.set(time, row);
  }
  return [...points.values()].sort((a, b) => minutes.get(a[0]) - minutes.get(b[0]));
}

export function decodeEastmoneyBoardPrice(payload, code, date) {
  if (!validBoardPriceIdentity('eastmoney', code, date)) throw new Error('Invalid board price identity');
  if (payload?.rc !== 0 || payload.data?.code !== code || String(payload.data.market) !== '90') {
    throw new Error('Unexpected Eastmoney board');
  }
  const rows = payload.data.klines ?? payload.data.trends;
  let hasTurnover = false;
  const points = boardPricePoints(rows?.flatMap(row => {
    if (typeof row !== 'string') return [];
    const [stamp, open, close, high, low, volume, turnover] = row.split(',');
    if (stamp.slice(0, 10) !== date || !minutes.has(stamp.slice(11, 16))) return [];
    hasTurnover ||= +volume > 0 || +turnover > 0;
    return [[stamp.slice(11, 16), +open, +high, +low, +close]];
  }));
  if (!points.length || !hasTurnover && points.every(bar => bar.slice(1).every(value => value === points[0][1]))) {
    throw new Error('Empty Eastmoney board price');
  }
  const close = payload.data.preKPrice ?? payload.data.preClose;
  const previousClose = Number.isFinite(close) && close > 0 ? close : null;
  return { source: 'eastmoney', code, date, previousClose, points };
}

export async function readEastmoneyBoardPrice(code, date, { signal, fetchQuote = fetch, form = 'minute' } = {}) {
  if (!validBoardPriceIdentity('eastmoney', code, date)) throw new Error('Invalid board price identity');
  const compactDate = date.replaceAll('-', '');
  const trends = form === 'trends';
  const url = new URL(trends ? 'https://push2delay2.eastmoney.com/api/qt/stock/trends2/get' :
    'https://push2delay2.eastmoney.com/api/qt/stock/kline/get');
  url.search = new URLSearchParams({ secid: '90.' + code,
    ...(trends ? { ndays: '1', iscr: '0', iscca: '0' } :
      { klt: '1', fqt: '0', beg: compactDate, end: compactDate, lmt: '240' }),
    fields1: trends ? 'f1,f2,f3,f4,f5,f6,f8' : 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57' });
  const response = await fetchQuote(url, { signal, credentials: 'omit', cache: 'no-store', redirect: 'error' });
  if (!response.ok) throw new Error('Unavailable Eastmoney board price');
  return decodeEastmoneyBoardPrice(await response.json(), code, date);
}

async function readBoardPrice(source, code, date, signal) {
  let direct;
  if (source === 'eastmoney') {
    try {
      direct = await readEastmoneyBoardPrice(code, date, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(2200)]),
      });
      if (direct.previousClose) return direct;
    } catch {
      signal.throwIfAborted();
    }
  }
  const query = new URLSearchParams({ source, code, date });
  try {
    const budget = AbortSignal.any([signal, AbortSignal.timeout(9000)]);
    let response;
    do {
      response = await fetch('/market/data/metric-board-price.json?' + query, { signal: budget });
      if (response.status !== 429) break;
      budget.throwIfAborted();
      const seconds = Number(response.headers.get('Retry-After'));
      const delay = seconds > 0 ? seconds * 1000 : 1000;
      await new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(budget.reason); };
        const timer = setTimeout(() => { budget.removeEventListener('abort', abort); resolve(); }, delay);
        budget.addEventListener('abort', abort, { once: true });
      });
    } while (!budget.aborted);
    if (!response.ok) throw new Error('Unavailable board price');
    const data = await response.json();
    if (data?.source !== source || data.code !== code || data.date !== date) throw new Error('Unexpected board price identity');
    data.points = boardPricePoints(data.points);
    if (!data.points.length) throw new Error('Empty board price');
    return data;
  } catch (error) {
    signal.throwIfAborted();
    if (!direct) throw error;
    return direct;
  }
}

function priceSeries(data) {
  const values = Array(MINUTES).fill(null);
  for (const [time, ...bar] of data.points) values[minutes.get(time)] = bar;
  const china = new Date(Date.now() + 8 * 3600_000).toISOString();
  const full = data.previousClose && values.at(-1) &&
    (data.date < china.slice(0, 10) || china.slice(11, 16) >= '15:05');
  return { values, previousClose: data.previousClose, expires: Date.now() + (full ? 3_600_000 : priceTtl) };
}

export function createBoardPriceLayer(source, redraw, cache = new Map()) {
  const failures = new Map();
  let activeKey, request;
  function clear() {
    request?.abort();
    request = null;
    activeKey = null;
  }
  function read(code, date) {
    if (!validBoardPriceIdentity(source, code, date)) {
      clear();
      return null;
    }
    const key = date + ':' + code;
    if (activeKey !== key) {
      clear();
      activeKey = key;
    }
    const saved = cache.get(key);
    const cached = saved?.expires > Date.now() ? saved : failures.get(key) ?? saved;
    if (!request && (!cached || cached.expires < Date.now())) {
      const controller = new AbortController();
      request = controller;
      readBoardPrice(source, code, date, controller.signal).then(data => {
        if (controller.signal.aborted) return;
        failures.delete(key);
        cache.delete(key);
        if (cache.size >= 20) cache.delete(cache.keys().next().value);
        cache.set(key, priceSeries(data));
      }).catch(() => {
        if (controller.signal.aborted) return;
        if (failures.size >= 20) failures.delete(failures.keys().next().value);
        failures.set(key, { ...cached, failed: true, expires: Date.now() + 30_000 });
      }).finally(() => {
        if (request !== controller) return;
        request = null;
        redraw();
      });
    }
    return cached ?? { loading: true };
  }
  return { read, clear };
}

export function createBoardPriceRanking(source, redraw) {
  const cache = new Map();
  const pending = new Set();
  const waiting = new Map();
  let controller = new AbortController();

  const keyFor = (code, date) => date + ':' + code;
  function pump() {
    const { signal } = controller;
    while (waiting.size) {
      const [key, { code, date, priority }] = waiting.entries().next().value;
      if (pending.size >= (priority ? 5 : 4)) return;
      waiting.delete(key);
      pending.add(key);
      readBoardPrice(source, code, date, signal).then(priceSeries).catch(() => ({
        ...cache.get(key), failed: true, expires: Date.now() + 30_000,
      })).then(series => {
        if (signal.aborted) return;
        cache.delete(key);
        cache.set(key, series);
        if (cache.size > 96) cache.delete(cache.keys().next().value);
      }).finally(() => {
        if (signal.aborted) return;
        pending.delete(key);
        pump();
        redraw(code);
      });
    }
  }

  function enqueue(code, date, priority = false) {
    if (!validBoardPriceIdentity(source, code, date)) return null;
    const key = keyFor(code, date);
    const saved = cache.get(key);
    if (!pending.has(key) && !(saved?.expires > Date.now())) {
      if (priority) {
        waiting.delete(key);
        const rest = [...waiting];
        waiting.clear();
        waiting.set(key, { code, date, priority });
        for (const [queuedKey, item] of rest) waiting.set(queuedKey, item);
      } else if (!waiting.has(key)) {
        waiting.set(key, { code, date });
      }
    }
    return saved ?? { loading: true };
  }

  return {
    read(code, date) {
      const quote = enqueue(code, date, true);
      pump();
      return quote;
    },
    get: (code, date) => cache.get(keyFor(code, date)),
    prefetch(codes, date) {
      for (const code of codes) enqueue(code, date);
      pump();
    },
    clear() {
      waiting.clear();
      pending.clear();
      controller.abort();
      controller = new AbortController();
    },
  };
}

export function boardChangeAt(quote, slot) {
  return relativeChange(quote?.values?.[slot]?.[3], quote?.previousClose);
}

export function renderBoardPriceAxis(priceAxis, geometry) {
  const ticks = geometry?.priceTicks ?? [];
  if (priceAxis.hidden !== !ticks.length) priceAxis.hidden = !ticks.length;
  priceAxis.replaceChildren(...ticks.map(({ label, y, reference }) => {
    const tick = document.createElement('span');
    tick.textContent = label;
    if (reference) tick.dataset.previousClose = '';
    tick.style.top = y + 'px';
    tick.style.left = geometry.right + 'px';
    return tick;
  }));
}

export function renderBoardPrice(priceReadout, quote, at, name) {
  priceReadout.hidden = !quote;
  if (!quote) return;
  const change = boardChangeAt(quote, at);
  const close = quote.values?.[at]?.[3];
  const level = priceReadout.firstElementChild;
  const movement = priceReadout.lastElementChild;
  level.textContent = Number.isFinite(close) ? close.toFixed(2) : quote.loading ? '读取中…' :
    quote.failed && !quote.values ? '行情暂缺' : '—';
  movement.textContent = formatBoardChange(change);
  movement.hidden = !Number.isFinite(change);
  movement.dataset.tone = change > 0 ? 'in' : change < 0 ? 'out' : '';
  const detail = Number.isFinite(change) ? '分钟收盘点位及相对昨收涨跌幅' :
    Number.isFinite(close) ? '分钟收盘点位，昨收暂缺' : '价格';
  priceReadout.title = [name, detail, quote.failed && quote.values ? '更新暂缺' : ''].filter(Boolean).join(' · ');
}

export function formatBoardChange(value, digits = 2) {
  if (!Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return (rounded > 0 ? '+' : '') + rounded.toFixed(digits) + '%';
}
