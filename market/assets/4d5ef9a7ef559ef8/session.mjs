export const MINUTES = 240;
export const DAILY_CANDLES = 240;
export const DAILY_REQUEST_LIMIT = 48;
export const dayOptions = [1, 2, 3, 5];
export const templates = { indices: '宽基', industries: '行业', concepts: '概念', etfs: 'ETF' };
export const templateColumns = { indices: 3, industries: 4, concepts: 4, etfs: 4 };
export const equalWeightIndices = Object.freeze({
  'sse:000010': { code: '000051', name: '上证180等权重指数' },
  'sse:000016': { code: '000050', name: '上证50等权重指数' },
  'csi:000300': { code: '000984', name: '沪深300等权重指数' },
  'csi:000905': { code: '000982', name: '中证500等权指数' },
  'szse:399001': { code: '399659', name: '深证成份等权重指数' },
  'szse:399006': { code: '399635', name: '创业板等权重指数' },
  'szse:399330': { code: '399632', name: '深证100等权重指数' },
});
export const equalWeightPairs = Object.freeze(Object.fromEntries(
  Object.entries(equalWeightIndices).map(([id, { code }]) => [id, code])));
export const leadingPairs = Object.freeze({
  'sse:000001': { code: '16_1A0001', name: '上证指数' },
  'sse:000688': { code: '16_1B0688', name: '科创50' },
  'sse:000680': { code: '16_1B0680', name: '科创综指' },
});
export const secondaryCode = id => leadingPairs[id]?.code ?? equalWeightPairs[id];
export const equalWeightSchema = 'onechart-market-equal-weight-v1';
const microcapName = '微盘股';
export const averageStock = { id: 'tdx:880003', code: '880003', name: '平均股价', kind: 'indices' };

export const indices = [
  ['上证指数', '000001', 'sse'], ['科创50', '000688', 'sse'],
  ['创业板指', '399006', 'szse'], ['上证50', '000016', 'sse'],
  ['沪深300', '000300', 'csi'], ['中证500', '000905', 'csi'],
  ['中证1000', '000852', 'csi'], ['国证2000', '399303', 'cnindex'],
  [microcapName, '880823', 'tdx'],
].map(([name, code, scope]) => ({ id: `${scope}:${code}`, name, code, kind: 'indices' }));

const etfs = [
  ['上证50ETF华夏', 'sh510050'],
  ['上证50ETF易方达', 'sh510100'],
  ['沪深300ETF华泰柏瑞', 'sh510300'],
  ['沪深300ETF易方达', 'sh510310'],
  ['科创50ETF华夏', 'sh588000'],
  ['科创50ETF易方达', 'sh588080'],
  ['创业板ETF易方达', 'sz159915'],
  ['创业板ETF广发', 'sz159952'],
  ['中证500ETF南方', 'sh510500'],
  ['中证500ETF嘉实', 'sz159922'],
  ['中证A500ETF华泰柏瑞', 'sh563360'],
  ['中证A500ETF南方', 'sz159352'],
  ['中证1000ETF南方', 'sh512100'],
  ['中证1000ETF广发', 'sh560010'],
  ['中证2000ETF华泰柏瑞', 'sh563300'],
  ['沪深300ETF华夏', 'sh510330'],
  ['沪深300ETF嘉实', 'sz159919'],
  ['中证500ETF华夏', 'sh512500'],
  ['中证1000ETF华夏', 'sz159845'],
  ['中证1000ETF富国', 'sz159629'],
  ['创业板ETF天弘', 'sz159977'],
  ['科创50ETF工银瑞信', 'sh588050'],
  ['科创50ETF广发', 'sh588060'],
].map(([name, marketSymbol]) => {
  const code = marketSymbol.slice(2);
  return { id: `etf:${code}`, code, name, kind: 'etfs', marketSymbol, source: '腾讯行情' };
});

const tdxBoards = (kind, boards) => boards.map(([name, code]) => ({ id: `tdx:${code}`, name, code, kind }));
export const instrumentGroups = {
  indices,
  etfs,
  industries: tdxBoards('industries', [
    ['元器件', '880492'], ['半导体', '880491'], ['通信设备', '880490'], ['消费电子', '881326'],
    ['证券', '880472'], ['银行', '880471'], ['白酒', '880381'], ['医药', '880400'],
    ['汽车零部件', '881218'], ['传媒', '881368'], ['软件服务', '880493'], ['云服务', '881359'],
    ['有色', '880324'], ['贵金属', '881075'], ['通用设备', '881294'], ['电池', '881262'],
  ]),
  concepts: tdxBoards('concepts', [
    ['华为算力', '880689'], ['CPO概念', '880656'], ['存储芯片', '880672'], ['信息安全', '880901'],
    ['人形机器人', '880703'], ['商业航天', '880548'], ['5G概念', '880506'], ['量子科技', '880943'],
    ['固态电池', '880742'], ['智能电网', '880520'], ['储能', '880730'], ['稀土永磁', '880535'],
    ['创新药', '880652'], ['磷概念', '880715'], ['PCB概念', '880550'], ['算力租赁', '880669'],
  ]),
};
export const defaults = Object.fromEntries(Object.entries(instrumentGroups).map(([kind, instruments]) =>
  [kind, (kind === 'etfs' ? instruments.slice(0, 16) : instruments).map(({ id }) => id)]));
const formerDefaultIndices = [
  'sse:000001', 'csi:000300', 'sse:000016', 'csi:000905', 'csi:000852',
  'csi:932000', 'tdx:880823', 'sse:000688', 'szse:399006',
];
const previousDefaults = {
  indices: [
    [
      'sse:000001', 'sse:000688', 'szse:399006', 'sse:000016', 'csi:000300',
      'csi:000905', 'csi:000852', 'csi:932000', 'tdx:880823',
    ],
  ],
  industries: [
    [
      'tdx:880491', 'tdx:880472', 'tdx:880471', 'tdx:880390', 'tdx:880324',
      'tdx:880490', 'tdx:880305', 'tdx:880400', 'tdx:880492',
    ],
    [
      'tdx:880492', 'tdx:880491', 'tdx:880490', 'tdx:881262',
      'tdx:880472', 'tdx:880471', 'tdx:880381', 'tdx:880400',
      'tdx:880305', 'tdx:880324', 'tdx:881368', 'tdx:881218',
      'tdx:880493', 'tdx:881359', 'tdx:881294', 'tdx:881326',
    ],
  ],
  concepts: [
    [
      'tdx:880948', 'tdx:880904', 'tdx:880545', 'tdx:880607', 'tdx:880799',
      'tdx:880742', 'tdx:880703', 'tdx:880656', 'tdx:880652',
    ],
    [
      'tdx:880689', 'tdx:880656', 'tdx:880672', 'tdx:880901',
      'tdx:880703', 'tdx:880548', 'tdx:880944', 'tdx:880943',
      'tdx:880742', 'tdx:880520', 'tdx:880544', 'tdx:880535',
      'tdx:880652', 'tdx:880714', 'tdx:880609', 'tdx:880651',
    ],
  ],
};
const validId = id => typeof id === 'string' && /^[a-z0-9-]+:[a-z0-9.-]+$/i.test(id);
const validNumber = (value, allowZero = false) => Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
const validSlot = slot => Number.isInteger(slot) && slot >= 0 && slot < MINUTES;
const fieldAt = (slots, slot, field) => Array.isArray(slots[slot]) ? slots[slot][field] : null;

export function minuteLabel(slot) {
  slot %= MINUTES;
  const minute = slot < 120 ? 9 * 60 + 31 + slot : 13 * 60 + 1 + slot - 120;
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

export function intradayMacd(points) {
  return macd(points.map(({ price }) => price), MINUTES);
}

export function macd(prices, resetInterval = Infinity) {
  let fast, slow, signal;
  return prices.map((price, slot) => {
    if (slot % resetInterval === 0) fast = slow = signal = undefined;
    if (!Number.isFinite(price)) return null;
    fast = fast === undefined ? price : fast + (price - fast) * (2 / 13);
    slow = slow === undefined ? price : slow + (price - slow) * (2 / 27);
    const dif = fast - slow;
    signal = signal === undefined ? dif : signal + (dif - signal) * (2 / 10);
    return { dif, dea: signal, histogram: 2 * (dif - signal) };
  });
}

export function shortDate(date) {
  return date ? date.slice(5, 10).replace('-', '/') : '';
}

export function showBoardDate(date, scope = 'domestic') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return;
  const time = document.getElementById('board-date');
  if (time.dataset.scope === 'domestic' && (scope !== 'domestic' || date < time.dateTime)) return;
  time.dateTime = date;
  time.textContent = date;
  time.dataset.scope = scope;
  time.hidden = false;
}

export function sessionWindow(days, available) {
  const count = Math.max(1, available);
  return { start: Math.max(0, count - days) * MINUTES, end: count * MINUTES - 1 };
}

export function relativeChange(value, base) {
  return Number.isFinite(value) && Number.isFinite(base) && base > 0 ? (value - base) / base * 100 : null;
}

export function measureRange(points, start, end) {
  const low = Math.max(0, Math.ceil(Math.min(start.slot, end.slot) - 1e-7));
  const high = Math.min(points.length - 1, Math.floor(Math.max(start.slot, end.slot) + 1e-7));
  const count = points.slice(low, Math.max(low, high + 1)).filter(point => Number.isFinite(point?.price)).length;
  const change = end.price - start.price;
  return { change, percent: relativeChange(end.price, start.price), count };
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function readLists(saved) {
  return Object.fromEntries(Object.entries(defaults).map(([key, ids]) => {
    const savedList = saved?.[key];
    if (!Array.isArray(savedList)) return [key, [...ids]];
    // Arrays saved by the current UI may intentionally match a former template order.
    const migrated = saved.version === 1;
    if (!migrated && previousDefaults[key]?.some(list => list.length === savedList.length &&
        list.every((id, index) => id === savedList[index]))) return [key, [...ids]];
    if (!migrated && key === 'indices' && formerDefaultIndices.every((id, index) => id === savedList[index])) {
      const additions = savedList.slice(formerDefaultIndices.length).filter(validId);
      return [key, [...new Set([...ids, ...additions])]];
    }
    return [key, [...new Set(savedList.filter(validId))]];
  }));
}

// A follow-up already waited on the source. Count that wait toward the next
// poll, but leave time for another user action and never retry in a busy loop.
export function tdxRetryDelay(kind, elapsed) {
  const interval = kind === 'previous' ? 1_100 : 1_600;
  return Math.max(150, interval - Math.max(0, elapsed));
}

export function mergeMarketMinutes(fallback, preferred) {
  if (!Array.isArray(fallback)) return preferred;
  if (!Array.isArray(preferred)) return fallback;
  return Array.from({ length: Math.max(fallback.length, preferred.length) }, (_, slot) => {
    const prior = fallback[slot];
    const next = preferred[slot];
    if (!prior || !next) return next ?? prior ?? null;
    return [next[0] ?? prior[0], next[1] ?? prior[1], next[2] ?? prior[2]];
  });
}

// Keep each rule's confirmation state separate, even when the charts share a contract.
export function basisForRule(snapshot, rule) {
  if (!snapshot || rule === 'volume') return snapshot;
  const selections = snapshot.selections?.[rule];
  if (!selections) return null;
  const products = Object.fromEntries(Object.entries(selections).map(([name, selection]) => {
    const primary = snapshot.products[name];
    const series = selection.contract === primary?.contract ? primary : snapshot.alternatives?.[selection.contract];
    const { previous, previousCash, reference, close, values = [], change = [], cash, futures } = series ?? {};
    return [name, { ...selection, previous, previousCash, reference, close, values, change, cash, futures }];
  }));
  return { date: snapshot.date, previousDate: snapshot.previousDate, delivery: snapshot.delivery, products };
}

// Every date owns 240 slots, even when the provider truncates the oldest
// session. Index returns reset to that day's own previous close.
export function basisWindow(snapshots, product, mode, overlay) {
  const sessions = snapshots.map(snapshot => ({ date: snapshot?.date, row: snapshot?.products?.[product] }));
  const current = sessions.at(-1)?.row;
  const fallback = sessions.length === 1 && mode === 'change' &&
    current?.values?.some(Number.isFinite) && !Number.isFinite(current.previous);
  const field = fallback ? 'values' : mode;
  const values = [], spotReturns = [];
  let missing = false, missingSpot = false;
  for (const [index, { row }] of sessions.entries()) {
    const history = index < sessions.length - 1;
    if (history && (!row?.contract || row.values?.length !== MINUTES || hasBasisMinuteGaps(row)) ||
        sessions.length > 1 && field === 'change' && !Number.isFinite(row?.previous)) missing = true;
    if (overlay && !(row?.previousCash > 0)) missingSpot = true;
    for (let slot = 0; slot < MINUTES; slot++) {
      values.push(row?.[field]?.[slot] ?? null);
      if (overlay) spotReturns.push(relativeChange(row?.cash?.[slot], row?.previousCash));
    }
  }
  return { sessions, values, spotReturns, missing, missingSpot, field, fallback };
}

export function basisDeliveryLabel(delivery, today) {
  if (!delivery) return '';
  const days = (Date.parse(delivery.expiry) - Date.parse(today)) / 86400000;
  if (!Number.isInteger(days) || days < 0 || days > 5) return '';
  const date = shortDate(delivery.expiry);
  const prefix = delivery.month + ' 合约' + (delivery.estimated ? '预计' : '');
  return days === 0 ? prefix + '今日交割（' + date + '）' :
    prefix + ' ' + date + ' 交割 · 还剩 ' + days + ' 天';
}

export function mergeBasisSnapshots(previous, current) {
  if (!previous || !current || previous.date !== current.date) return current;
  const previousDate = current.previousDate ?? previous.previousDate;
  const products = Object.fromEntries(Object.entries(current.products).map(([name, incoming]) => {
    const saved = previous.products[name];
    const row = !incoming.contract && !incoming.confirmed && saved?.contract ?
      { ...incoming, contract: saved.contract } : incoming;
    if (!row.contract || row.contract !== saved?.contract) return [name, row];

    const currentReference = Number.isFinite(row.previous);
    const savedReference = previousDate === previous.previousDate && Number.isFinite(saved.previous);
    const prior = currentReference ? row.previous : savedReference ? saved.previous : null;
    const previousCash = row.previousCash ?? (previousDate === previous.previousDate ? saved.previousCash : null);
    const reference = currentReference ? row.reference : savedReference ? saved.reference : null;
    const hasPair = (source, slot) => Number.isFinite(source.cash?.[slot]) && Number.isFinite(source.futures?.[slot]);
    const last = MINUTES - 1;
    const official = [row, saved].find(source => source.close?.source && hasPair(source, last));
    const length = Math.max(row.values.length, saved.values.length);
    const cash = [], futures = [], values = [], change = [];
    for (let slot = 0; slot < length; slot++) {
      const active = (slot === last && official) ||
        (hasPair(row, slot) || !hasPair(saved, slot) ? row : saved);
      cash[slot] = active.cash?.[slot] ?? null;
      futures[slot] = active.futures?.[slot] ?? null;
      values[slot] = hasPair(active, slot) ? futures[slot] - cash[slot] : null;
      change[slot] = values[slot] != null && prior != null ? values[slot] - prior : null;
    }
    return [name, { ...row, cash, futures, values, change, previous: prior, previousCash, reference,
      close: official?.close ?? row.close ?? saved.close }];
  }));
  return { ...current, previousDate, products };
}

export function hasBasisMinuteGaps(row) {
  // The closing minute can be valid even when the source omits the 14:59 minute.
  return !row?.values?.length || row.values.some((value, slot) =>
    !Number.isFinite(value) && !(row.close && slot === MINUTES - 2));
}

function mergeHistoryRows(fallback, preferred) {
  const dates = new Set([...Object.keys(fallback ?? {}), ...Object.keys(preferred ?? {})]);
  return Object.fromEntries([...dates].map(date => [date, mergeMarketMinutes(fallback?.[date], preferred?.[date])]));
}

export function combineMarketArchives(earlier, incoming) {
  if (!earlier) return incoming;
  const records = new Map(earlier.instruments.map(record => [record.id, record]));
  for (const record of incoming.instruments) {
    const prior = records.get(record.id);
    records.set(record.id, prior && prior.source === record.source
      ? { ...record, history: mergeHistoryRows(prior.history, record.history) } : record);
  }
  return { ...incoming, instruments: [...records.values()] };
}

export function withMarketHistory(today, archive) {
  if (archive?.schema !== 'onechart-market-history-v1' || archive.amountUnit !== today.amountUnit ||
      !(archive.asOf === today.previousDate || today.previousDate === null && archive.sessionDate === today.date &&
        validDate(archive.asOf) && archive.asOf < today.date) ||
      (archive.sample === true) !== (today.sample === true) ||
      !Array.isArray(archive.historyDates) || !Array.isArray(archive.instruments)) {
    throw new Error('Invalid market archive');
  }
  const records = new Map(archive.instruments.map(record => [record.id, record]));
  return {
    ...today,
    previousDate: archive.asOf,
    historyDates: archive.historyDates,
    instruments: today.instruments.map(instrument => {
      const record = records.get(instrument.id);
      const history = record?.source === instrument.source ? record.history : {};
      const previous = Array.isArray(instrument.previous) ? { [today.previousDate]: instrument.previous } : {};
      return { ...instrument, history: mergeHistoryRows(history, { ...previous, ...instrument.history }) };
    }),
  };
}

export function expectedMarketSlot(snapshot, now = new Date()) {
  const shanghai = new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString();
  if (snapshot.sample) return validSlot(snapshot.expectedThrough) ? snapshot.expectedThrough : null;
  if (snapshot.date !== shanghai.slice(0, 10)) return null;
  const minute = Number(shanghai.slice(11, 13)) * 60 + Number(shanghai.slice(14, 16));
  if (minute < 571) return null;
  if (minute <= 690) return minute - 571;
  if (minute < 781) return 119;
  return Math.min(MINUTES - 1, 120 + minute - 781);
}

export function hasCompleteClosingSnapshot(snapshot, ids, schedule, now = Date.now()) {
  if (!snapshot || snapshot.sample || snapshot.through !== MINUTES - 1 || !ids.length) return false;
  const currentSchedule = schedule?.nextAt > now ? schedule : null;
  if (currentSchedule && currentSchedule.phase !== 'closed') return false;
  let lastClosedDate = currentSchedule?.lastClosedDate;
  if (!lastClosedDate) {
    const local = new Date(now + 8 * 3600_000);
    const weekend = () => local.getUTCDay() === 0 || local.getUTCDay() === 6;
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
    const afterClose = minute >= 15 * 60 + 5;
    if (!currentSchedule && !weekend() && minute >= 9 * 60 + 30 && !afterClose) return false;
    // Without a dated schedule, accept only the most recent possible weekday close.
    if (!afterClose) local.setUTCDate(local.getUTCDate() - 1);
    while (weekend()) local.setUTCDate(local.getUTCDate() - 1);
    lastClosedDate = local.toISOString().slice(0, 10);
  }
  if (snapshot.date !== lastClosedDate) return false;
  return ids.every(id => {
    const { complete } = historyCoverage(snapshot, snapshot.instruments.get(id), 1);
    return complete.price === 1 && complete.amount === 1;
  });
}

// Hold at most one partial response for each of today and previous. Capture
// the exact base for this request even if another selection finishes first.
export function createSessionReader() {
  const partial = new Map();
  return async function read(url, request) {
    const route = new URL(url);
    route.searchParams.delete('follow');
    const key = route.href;
    const kind = route.pathname.endsWith('/session-today-v1.json') ? 'today' : 'previous';
    const saved = partial.get(kind);
    const base = saved?.key === key ? saved : null;
    const query = new URL(url);
    query.searchParams.set('resume', base?.token ?? '1');
    const response = await request(query);
    if (!response.ok || response.status === 202) return response;
    const { resume, reuse, ...snapshot } = await response.json();
    if (reuse) {
      if (!base || reuse !== base.token || !Array.isArray(snapshot.instruments)) return request(url);
      snapshot.instruments = snapshot.instruments.map(row => typeof row === 'string' ? base.rows.get(row) : row);
      if (snapshot.instruments.some(row => !row)) return request(url);
    }
    if (snapshot.pending && resume && Array.isArray(snapshot.instruments)) {
      partial.set(kind, { key, token: resume, rows: new Map(snapshot.instruments.map(row => [row.id, row])) });
    } else if (base && partial.get(kind) === base) partial.delete(kind);
    return { status: response.status, ok: response.ok, headers: response.headers, json: async () => snapshot };
  };
}

// Only simultaneous page reads share a response. A new completed minute must revalidate.
const marketReads = new Map();
const coolDowns = new Map();

export function marketRequest(url, timeout, cache = 'no-cache') {
  const route = new URL(url);
  const key = cache + ':' + route.href;
  const active = marketReads.get(key);
  if (active) return active.then(response => response.clone());
  const scope = route.origin + route.pathname;
  const until = coolDowns.get(scope);
  if (until > Date.now()) {
    return Promise.resolve(new Response(null, { status: 429,
      headers: { 'Retry-After': String(Math.ceil((until - Date.now()) / 1000)) } }));
  }
  coolDowns.delete(scope);
  const read = fetch(url, { cache, signal: AbortSignal.timeout(timeout) }).then(response => {
    if (response.status === 429 || response.status === 503 && response.headers.has('Retry-After')) {
      const delay = response.headers.get('Retry-After')?.trim();
      const now = Date.now();
      const deadline = /^\d+$/.test(delay) ? now + Number(delay) * 1000 : Date.parse(delay);
      coolDowns.set(scope, Math.max(coolDowns.get(scope) || 0,
        Number.isFinite(deadline) && deadline > now ? deadline : now + 1000));
    }
    return response;
  }).finally(() => marketReads.delete(key));
  marketReads.set(key, read);
  // Clone for all joined callers before the owner can start consuming the body.
  return read.then(response => response);
}

// First paint and explicit clicks run immediately. Spread automatic wakes, especially
// open, lunch and close when every user's schedule has the same nextAt.
export function pollDelay(wait, boundary = Infinity, random = Math.random()) {
  if (wait >= boundary - 1200) return boundary + Math.floor(2000 * random);
  const spread = Math.min(1200, wait * 0.05);
  return Math.max(250, Math.min(boundary, Math.round(wait + spread * (2 * random - 1))));
}

const schedulesByBase = new Map();
const refreshPhases = ['closed', 'morning', 'lunch', 'afternoon'];
const chicagoClock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function foreignMarketWindows(now) {
  const china = new Date(now + 8 * 3600_000);
  const asianDate = china.getUTCDay();
  const asiaWeekday = asianDate >= 1 && asianDate <= 5;
  const beijingMinute = china.getUTCHours() * 60 + china.getUTCMinutes();
  const window = (start, end) => beijingMinute >= start && beijingMinute < end;
  const chicago = Object.fromEntries(chicagoClock.formatToParts(now).map(({ type, value }) => [type, value]));
  const cmeMinute = Number(chicago.hour) * 60 + Number(chicago.minute);
  const afterOpen = cmeMinute >= 17 * 60;
  // Leave a short tail for cash-market closing prints and the delayed NQ feed.
  const beforeClose = cmeMinute < 16 * 60 + 20;
  return {
    kospi: asiaWeekday && window(480, 873),
    nikkei: asiaWeekday && (window(480, 632) || window(690, 873)),
    nq: chicago.weekday === 'Sun' ? afterOpen : chicago.weekday === 'Fri' ? beforeClose :
      chicago.weekday !== 'Sat' && (beforeClose || afterOpen),
  };
}

export function readMarketSchedule(base) {
  const url = new URL('metric-market.json?schedule=1', base).href;
  const saved = schedulesByBase.get(url);
  if (saved?.until > Date.now()) return saved.result;
  const request = { until: Infinity };
  request.result = fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(3_000) })
    .then(response => response.ok ? response.json() : null).catch(() => null)
    .then(value => {
      const valid = refreshPhases.includes(value?.phase) && Number.isFinite(value.nextAt) && value.nextAt > Date.now();
      request.until = valid ? Math.min(value.nextAt, Date.now() + 3_600_000) : Date.now() + 60_000;
      return valid ? value : null;
    });
  schedulesByBase.set(url, request);
  return request.result;
}

export function marketPolling(base, refresh, interval, enabled) {
  let timer;
  let running = false;
  let sessionKey;
  let retries = 0;
  async function wake() {
    clearTimeout(timer);
    if (running || document.hidden || !enabled()) return;
    running = true;
    let wait = interval(), boundary = Infinity;
    try {
      const schedule = readMarketSchedule(base);
      const missing = await refresh();
      const context = await schedule;
      wait = interval();
      if (context) {
        const key = context.phase + ':' + context.nextAt;
        if (key !== sessionKey) {
          sessionKey = key;
          retries = 0;
        }
        const until = Math.max(250, context.nextAt - Date.now());
        boundary = until;
        if (context.phase === 'morning' || context.phase === 'afternoon') wait = Math.min(wait, until);
        else if (missing && retries < 3) {
          retries++;
          wait = Math.min(120_000, until);
        } else wait = until;
      }
    } finally {
      running = false;
      if (!document.hidden && enabled()) timer = setTimeout(wake, pollDelay(wait, boundary));
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(timer);
    else wake();
  });
  return wake;
}

function cumulative(slots, through) {
  const totals = Array(MINUTES).fill(null);
  let total = 0;
  // An absent completed minute invalidates every later open-to-minute total.
  for (let slot = 0; slot <= through; slot++) {
    const amount = fieldAt(slots, slot, 1);
    if (!validNumber(amount, true)) break;
    total += amount;
    if (!Number.isFinite(total)) break;
    totals[slot] = total;
  }
  return totals;
}

// historyDates optionally lists consecutive trading dates ending at previousDate.
// One extra preceding session can supply the oldest displayed session's comparison.
// Each instrument's history[date] uses the same minute tuple and source as current.
export function parseSnapshot(raw) {
  const pendingCalendar = raw?.previousDate === null && Array.isArray(raw.historyDates) && !raw.historyDates.length;
  if (raw?.schema !== 'onechart-market-session-v1' || raw.amountUnit !== 'CNY' ||
      !validDate(raw.date) || !pendingCalendar && (!validDate(raw.previousDate) || raw.previousDate >= raw.date) ||
      !validSlot(raw.through) || !Array.isArray(raw.instruments)) {
    throw new Error('Invalid market session');
  }
  const hasHistory = raw.historyDates !== undefined;
  const history = hasHistory ? raw.historyDates : [raw.previousDate];
  if (!Array.isArray(history) || history.length > 10 ||
      !pendingCalendar && history.at(-1) !== raw.previousDate ||
      history.some((date, index) => !validDate(date) || (index > 0 && date <= history[index - 1]))) {
    throw new Error('Invalid market session history');
  }
  const calendar = [...history, raw.date];
  const dates = hasHistory ? calendar.slice(-dayOptions.at(-1)) : [raw.date];
  const offset = calendar.length - dates.length;
  const instruments = new Map();
  for (const instrument of raw.instruments) {
    if (!validId(instrument?.id) || !Object.hasOwn(templates, instrument.kind) ||
        instruments.has(instrument.id) || typeof instrument.name !== 'string' || !instrument.name.trim() ||
        typeof instrument.code !== 'string' || !instrument.code.trim() ||
        typeof instrument.source !== 'string' || !instrument.source.trim()) continue;
    const sessionRows = calendar.map(date => {
      const rows = date === raw.date ? instrument.current : instrument.history?.[date] ??
        (date === raw.previousDate ? instrument.previous : undefined);
      return Array.isArray(rows) ? rows : [];
    });
    const previousClose = validNumber(instrument.previousClose) ? instrument.previousClose : null;
    const references = [];
    const averages = [];
    const fallbackSlots = new Set(Array.isArray(instrument.priceSourceSlots) ? instrument.priceSourceSlots.filter(validSlot) : []);
    let previousTotals = [];
    const points = sessionRows.flatMap((rows, index) => {
      const isToday = index === calendar.length - 1;
      const through = isToday ? raw.through : MINUTES - 1;
      const totals = cumulative(rows, through);
      const previous = previousTotals;
      previousTotals = totals;
      if (index < offset) return [];
      const priorClose = index ? fieldAt(sessionRows[index - 1], MINUTES - 1, 0) : null;
      const closeReference = (isToday ? previousClose : null) ?? (validNumber(priorClose) ? priorClose : null);
      references.push(closeReference);
      let weightedPrice = 0;
      let averageAvailable = !isToday || !instrument.priceSource || fallbackSlots.size > 0;
      return totals.map((amount, slot) => {
        const close = slot <= through ? fieldAt(rows, slot, 0) : null;
        const price = validNumber(close) ? close : null;
        const traded = slot <= through ? fieldAt(rows, slot, 1) : null;
        if (averageAvailable && amount !== null && (traded === 0 || price !== null && !(isToday && fallbackSlots.has(slot)))) {
          if (traded > 0) weightedPrice += price * traded;
          averageAvailable = Number.isFinite(weightedPrice);
        } else {
          averageAvailable = false;
        }
        averages.push(averageAvailable && amount > 0 ? weightedPrice / amount : null);
        const opening = slot <= through ? fieldAt(rows, slot, 2) : null;
        const percent = price !== null && closeReference !== null ? (price / closeReference - 1) * 100 : null;
        const previousAmount = slot <= through ? previous[slot] ?? null : null;
        const delta = amount !== null && previousAmount !== null ? amount - previousAmount : null;
        const ratio = delta !== null && previousAmount > 0 ? delta / previousAmount * 100 : null;
        return {
          price, open: validNumber(opening) ? opening : null, amount: validNumber(traded, true) ? traded : null,
          percent: Number.isFinite(percent) ? percent : null, today: amount,
          previous: previousAmount, delta, ratio: Number.isFinite(ratio) ? ratio : null,
        };
      });
    });
    const { id, name, code, kind, source, historyMode, priceSource } = instrument;
    const latest = points.slice(-MINUTES).findLastIndex(point => point.price !== null);
    instruments.set(id, { id, name: id === 'tdx:880823' ? microcapName : name, code, kind, source,
      historyMode, priceSource, references, points, averages, latest });
  }
  if (!instruments.size) throw new Error('Invalid instrument directory');
  const availableDates = dates.filter((_, index) => [...instruments.values()].some(({ points }) => {
    const start = index * MINUTES;
    return points.slice(start, start + MINUTES).some(point => point.price !== null || point.amount !== null);
  }));
  return { date: raw.date, previousDate: raw.previousDate, through: raw.through, dates, availableDates, sample: raw.sample === true,
    expectedThrough: raw.expectedThrough,
    throughSlot: (dates.length - 1) * MINUTES + raw.through, instruments };
}

// Snapshot timestamps and the last price alone cannot detect a correction to
// an earlier minute. Compare the normalized series used by every chart layer.
export function sameChartSeries(a, b) {
  if (!a?.points || !b?.points || a.points.length !== b.points.length || a.latest !== b.latest ||
      a.id !== b.id || a.source !== b.source || a.priceSource !== b.priceSource ||
      a.references.length !== b.references.length || a.references.some((v, i) => v !== b.references[i])) return false;
  return a.points.every((p, i) => {
    const q = b.points[i];
    return p.price === q.price && p.open === q.open && p.amount === q.amount && p.percent === q.percent &&
      p.today === q.today && p.previous === q.previous && p.delta === q.delta && p.ratio === q.ratio &&
      a.averages[i] === b.averages[i];
  });
}

export function historyCoverage(snapshot, instrument, days) {
  const dates = snapshot.dates.slice(-days);
  const offset = snapshot.dates.length - dates.length;
  const missing = { price: [], amount: [], delta: [] };
  const fields = Object.keys(missing);
  for (const [index, date] of dates.entries()) {
    const start = (offset + index) * MINUTES;
    const length = date === snapshot.date ? snapshot.through + 1 : MINUTES;
    const points = instrument?.points?.slice(start, start + length) ?? [];
    for (const field of fields) {
      if (points.length !== length || !points.every(point => Number.isFinite(point?.[field]))) missing[field].push(date);
    }
  }
  return {
    missing,
    complete: Object.fromEntries(fields.map(field => [field, dates.length - missing[field].length])),
    // Today's chart can still be forming or unavailable independently of the historical archive.
    archiveComplete: dates.length === days && fields.every(field => missing[field].every(date => date === snapshot.date)),
  };
}
