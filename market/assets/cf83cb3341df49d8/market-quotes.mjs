import { DAILY_CANDLES, expectedMarketSlot, leadingPairs, mergeMarketMinutes, MINUTES, minuteLabel, parseSnapshot,
  marketRequest, readMarketSchedule, secondaryCode, validDate } from './session.mjs';

export const slots = Array.from({ length: MINUTES }, (_, slot) => minuteLabel(slot).replace(':', ''));
const minuteEnds = new Set([...slots, '0930', '1300']);

export async function fetchDailyQuotes(base, ids) {
  const url = new URL('daily-v1.json', base);
  url.searchParams.set('ids', ids.join(','));
  const response = await marketRequest(url, 8_000);
  if (response.status === 202) return { instruments: [], pending: true };
  if (!response.ok) throw new Error('Daily quotes unavailable');
  const data = await response.json();
  if (data?.schema !== 'onechart-market-daily-v1' || !Array.isArray(data.instruments)) {
    throw new Error('Invalid daily quotes');
  }
  return data;
}

export function normalizeDailyRecord(record) {
  if (!Array.isArray(record?.bars)) return null;
  const bars = record.bars.filter(bar => validDate(bar?.date) && [bar.open, bar.high, bar.low, bar.close]
    .every(value => Number.isFinite(value) && value > 0)).slice(-DAILY_CANDLES);
  const amounts = bars.filter(bar => Number.isFinite(bar.amount)).length;
  const volumes = bars.filter(bar => Number.isFinite(bar.volume)).length;
  return { ...record, bars, turnover: amounts > 0 && amounts >= volumes ? 'amount' : 'volume' };
}

export function tencentSymbol(code) {
  return (code.startsWith('399') ? 'sz' : 'sh') + code;
}

export function number(value, zero = false) {
  if (value == null || String(value).trim() === '') return null;
  const result = Number(value);
  return Number.isFinite(result) && (zero ? result >= 0 : result > 0) ? result : null;
}

export function dateKey(value) {
  if (!/^\d{8}$/.test(value ?? '')) throw new Error('Invalid market day');
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

export function minuteRows(rows, cumulative) {
  const values = new Map(rows);
  return slots.map((minute, index) => {
    const row = values.get(minute);
    if (!row) return null;
    const [price, value, openingPrice] = row;
    if (value == null) return [price, null];
    const boundary = index === 0 ? '0930' : index === 120 ? '1300' : null;
    const opening = boundary && values.get(boundary);
    const open = openingPrice ?? opening?.[0];
    let amount;
    if (cumulative) {
      const before = index === 0 ? 0 : values.get(slots[index - 1])?.[1];
      amount = before != null && value >= before ? value - before : null;
    } else {
      amount = opening ? (opening[1] == null ? null : value + opening[1]) : value;
    }
    return open == null ? [price, amount] : [price, amount, open];
  });
}

export function readTencent(payload, code, history = false) {
  const entry = payload?.data?.[code];
  const quote = entry?.qt?.[code];
  if (payload?.code !== 0 || quote?.[2] !== code.slice(2)) throw new Error('Invalid Tencent symbol');
  const input = history ? entry.data : [entry.data];
  if (!Array.isArray(input) || !input.length) throw new Error('Tencent minutes unavailable');
  const days = new Map(input.map(day => {
    const rows = (Array.isArray(day?.data) ? day.data : []).map(text => {
      const [minute, price, , amount] = text.split(/\s+/);
      return [minute, [number(price), number(amount, true)]];
    });
    return [dateKey(day?.date), minuteRows(rows, true)];
  }));
  return { days, referenceDate: dateKey(quote[30]?.slice(0, 8)), previousClose: number(quote[4]) };
}
function readThsPacket(payload, symbol) {
  const wrapped = /^[\w.$]+\s*\((\{[\s\S]*\})\)\s*;?\s*$/.exec(payload);
  const entry = wrapped && JSON.parse(wrapped[1])[symbol];
  if (!entry || typeof entry.data !== 'string' || !entry.data) throw new Error('Invalid Tonghuashun minutes');
  return entry;
}

export function readThsBoard(payload, code) {
  const entry = readThsPacket(payload, `bk_${code}`);
  const date = dateKey(String(entry.date));
  const rows = minuteRows(entry.data.split(';').map(text => {
    const [minute, price, amount] = text.split(',');
    return [minute, [number(price), number(amount, true)]];
  }), false);
  if (!rows.some(row => row?.[0] != null)) throw new Error('Tonghuashun board minutes unavailable');
  return { days: new Map([[date, rows]]), referenceDate: date, previousClose: number(entry.pre) };
}
export function readThsBoardHistory(payload, code) {
  const days = new Map();
  if (payload?.status_code !== 0 || !Array.isArray(payload.data?.quote_data)) return { days };
  const entry = payload.data.quote_data.find(row => row?.code === code && String(row.market) === '48');
  if (!Array.isArray(entry?.data_fields) || !Array.isArray(entry.value)) return { days };
  const time = entry.data_fields.indexOf('1');
  const price = entry.data_fields.indexOf('11');
  const amount = entry.data_fields.indexOf('19');
  if (time < 0 || amount < 0) return { days };
  for (const row of entry.value) {
    if (!Array.isArray(row) || !Number.isFinite(row[time])) continue;
    const local = new Date(row[time] + 8 * 3600_000);
    if (local.getTime() % 60_000 !== 0) continue;
    const stamp = local.toISOString();
    const minute = stamp.slice(11, 16).replace(':', '');
    const point = [number(row[price]), number(row[amount], true)];
    if (!minuteEnds.has(minute) || point.every(value => value === null)) continue;
    const date = stamp.slice(0, 10);
    if (!days.has(date)) days.set(date, []);
    days.get(date).push([minute, point]);
  }
  for (const [date, rows] of days) days.set(date, minuteRows(rows, false));
  return { days };
}

export function readThsLeading(payload, { code, name }) {
  const entry = readThsPacket(payload, code);
  const date = dateKey(String(entry.date));
  const previousClose = number(entry.pre);
  if (entry.name !== name || !previousClose) throw new Error('Invalid Tonghuashun index');
  const rows = new Map(entry.data.split(';').flatMap(text => {
    const [minute, close, , indicator] = text.split(',');
    const white = number(close);
    const leading = number(indicator);
    return white && leading && leading < 0xFFFFFFFF ? [[minute, [leading, white]]] : [];
  }));
  // Some index packets use yesterday's close as a constant placeholder.
  const bars = slots.map(slot => rows.get(slot) ?? null);
  if (!bars.some(row => row && row[0] !== previousClose)) throw new Error('Tonghuashun leading minutes unavailable');
  return { days: new Map([[date, bars]]), referenceDate: date, previousClose };
}

export function thsMinuteHistoryOptions(code, depth = 1) {
  // At 1,000 rows the public endpoint can report success with no quotes.
  const count = Math.min(999, Math.max(600, (depth + 1) * (MINUTES + 2)));
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code_list: [{ codes: [code], market: '48' }], trade_class: 'intraday',
      time_period: 'min_1', trade_date: -1, begin_time: -count, end_time: 0, adjust_type: 'forward', gpid: 1 }),
  };
}

const times = Array.from({ length: MINUTES }, (_, slot) => minuteLabel(slot));
const shanghai = ms => new Date(ms + 8 * 3600_000).toISOString();
const breadthKeys = ['>10%', '10~7', '7~5', '5~3', '3~0', '0', '0~3', '3~5', '5~7', '7~10', '>10%'];
const asNumber = value => value == null || String(value).trim() === '' ? null :
  Number.isFinite(Number(value)) ? Number(value) : null;
const count = value => Number.isInteger(value) && value >= 0 ? value : null;

export function readMarketBreadth(payload) {
  const row = payload?.data;
  const stamp = row?.last_update_time;
  if (payload?.status_code !== 0 || typeof stamp !== 'string' ||
      !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(stamp) ||
      [row.up, row.flat, row.down].some(value => count(value) == null)) return null;
  const summary = { stamp, up: row.up, flat: row.flat, down: row.down };
  const table = row.table;
  // Both tails use the same key. The source order identifies the falling and rising buckets.
  if (!Array.isArray(table) || table.length !== breadthKeys.length ||
      breadthKeys.some((key, i) => table[i]?.key !== key || count(table[i].value) == null)) return summary;
  const values = table.map(({ value }) => value);
  const distribution = [
    { up: values[6], down: values[4] },
    { up: values[7], down: values[3] },
    { up: values[8], down: values[2] },
    { up: values[9] + values[10], down: values[0] + values[1] },
  ];
  if (values[5] !== row.flat || ['up', 'down'].some(side =>
    distribution.reduce((sum, bin) => sum + bin[side], 0) !== row[side])) return summary;
  return { ...summary, distribution };
}

export function readMarketTurnoverArchive(payload) {
  const entry = payload?.data?.quote_data?.find(row => row.code === '883957' && String(row.market) === '48');
  if (payload.status_code !== 0 || !Array.isArray(entry?.data_fields) || !Array.isArray(entry.value)) return new Map();
  const time = entry.data_fields.indexOf('1');
  const amount = entry.data_fields.indexOf('19');
  if (time < 0 || amount < 0) return new Map();
  const days = new Map();
  for (const row of entry.value) {
    if (!Number.isFinite(row[time])) continue;
    const stamp = shanghai(row[time]);
    const date = stamp.slice(0, 10);
    const value = asNumber(row[amount]);
    if (value == null || value < 0) continue;
    if (!days.has(date)) days.set(date, new Map());
    days.get(date).set(stamp.slice(11, 16), value);
  }
  return new Map([...days].map(([date, bars]) => [date, times.map((minute, slot) => {
    const value = bars.get(minute);
    if (value == null) return null;
    return slot === 0 ? value + (bars.get('09:30') ?? 0) : value;
  })]));
}

const tencent = 'https://ifzq.gtimg.cn/appstock/app';
const thsBoards = 'https://d.10jqka.com.cn/v6/time/';
export const thsMinuteHistoryUrl = 'https://quota-h.10jqka.com.cn/fuyao/common_hq_aggr/quote/v1/single_kline';
const breadthUrl = 'https://dq.10jqka.com.cn/fuyao/up_down_distribution/distribution/v2/realtime';
const directOrigin = 'https://onechartlab.com';
const price = value => Number.isFinite(value) && value > 0;
const amount = value => Number.isFinite(value) && value >= 0;
const seriesThrough = rows => rows?.findLastIndex(row => price(row?.[0])) ?? -1;

export function directQuotesEnabled(base) {
  return base.origin === directOrigin && base.pathname === '/market/data/';
}

const readers = new Map();
export function browserQuotesFor(base) {
  if (!directQuotesEnabled(base)) return null;
  if (!readers.has(base.href)) readers.set(base.href, createBrowserQuotes(base));
  return readers.get(base.href);
}

function directSource(instrument) {
  if (instrument.id.startsWith('ths:')) return '同花顺';
  if (/^(?:csi|cnindex|sse|szse):\d{6}$/.test(instrument.id) && instrument.id !== 'csi:932000') return '腾讯行情';
  return null;
}

function complete(rows, through, fields) {
  if (!rows || through < 0 || rows.length <= through) return false;
  return rows.slice(0, through + 1).every(row => fields.every((valid, field) => valid(row?.[field])));
}

function marketThrough(date, now) {
  return expectedMarketSlot({ date }, new Date(now)) ?? (date < shanghai(now).slice(0, 10) ? MINUTES - 1 : -1);
}

function requiredThrough(through, now) {
  // At the minute boundary the just-completed bar can still be in flight.
  return shanghai(now).slice(11, 16) >= '15:05' ? through : Math.max(0, through - 1);
}

export function mergeQuoteSnapshots(previous, incoming, selected = incoming.instruments.map(row => row.id)) {
  if (previous?.date !== incoming.date || previous.sample !== incoming.sample) return incoming;
  const saved = new Map(previous.instruments.map(row => [row.id, row]));
  const fresh = new Map(incoming.instruments.map(row => [row.id, row]));
  const instruments = selected.map(id => {
    const old = saved.get(id);
    const row = fresh.get(id);
    if (!row) return old;
    if (old?.source !== row.source || old.previousClose !== row.previousClose || row.priceSource || old.priceSource) return row;
    return { ...row, current: mergeMarketMinutes(old.current, row.current) };
  }).filter(Boolean);
  const previousDate = incoming.previousDate ?? previous.previousDate;
  return { ...incoming, previousDate, historyDates: previousDate === incoming.previousDate ? incoming.historyDates : [previousDate],
    instruments, through: Math.max(incoming.through, ...instruments.map(row => seriesThrough(row.current))) };
}

export function createBrowserQuotes(base, { fetchQuote = fetch, clock = Date.now,
  schedule = () => readMarketSchedule(base) } = {}) {
  const cache = new Map();
  function cached(key, ttl, load, expires = Infinity) {
    const saved = cache.get(key);
    if (saved && saved.until > clock()) return saved.result;
    const entry = { until: Infinity };
    entry.result = Promise.resolve().then(load).catch(() => null).then(result => {
      const duration = result == null ? 12_000 : typeof ttl === 'function' ? ttl(result) : ttl;
      entry.until = Math.min(expires, clock() + duration);
      return result;
    });
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > 256) cache.delete(cache.keys().next().value);
    return entry.result;
  }

  async function request(url, options, read = response => response.json()) {
    const response = await fetchQuote(url, { cache: 'no-cache', credentials: 'omit',
      signal: AbortSignal.timeout(1_800), ...options });
    if (!response.ok) throw new Error('Quote unavailable');
    return read(response);
  }

  function calendar(now) {
    const china = shanghai(now);
    const day = china.slice(0, 10);
    const key = day + (china.slice(11, 16) < '09:31' ? ':before' : ':after');
    return cached('calendar:' + key, 3_600_000, async () => {
      // Reuse the existing dated session contract without pulling the whole watchlist or market summary.
      const url = new URL('session-today-v1.json?ids=csi%3A000985', base);
      const [raw, timing] = await Promise.all([request(url), schedule()]);
      if (raw?.schema !== 'onechart-market-session-v1' || raw.sample || !validDate(raw.date) || raw.date > day ||
          timing && timing.phase !== 'closed' && china.slice(11, 16) >= '09:31' && raw.date !== day) return null;
      return { date: raw.date, previousDate: validDate(raw.previousDate) && raw.previousDate < raw.date ? raw.previousDate : null };
    });
  }

  function tencentPacket(symbol, path, options) {
    return request(`${tencent}/${path}/query?code=${symbol}`, options);
  }

  function readIndex(code, historical = false) {
    const symbol = tencentSymbol(code);
    const path = historical ? 'day' : 'minute';
    return cached(`${path}:${symbol}`, historical ? 55_000 : 12_000, async () =>
      readTencent(await tencentPacket(symbol, path), symbol, historical));
  }

  // Keep ETF lots and per-session closes. The ordinary index tuple discards
  // both. Cache the decoded days, including the in-flight read, once per fund.
  function etfMinutes(symbol, decode, prior, now = clock()) {
    if (!/^(?:sh5|sz1)\d{5}$/.test(symbol)) return null;
    const asOf = shanghai(now), date = asOf.slice(0, 10);
    const fetchPacket = path => tencentPacket(symbol, path, {
      cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error', priority: 'low', signal: AbortSignal.timeout(10_000),
    });
    // Allow the existing half-minute retry to reach late symbols. Complete
    // symbols stay cached through the minute boundary.
    const expected = marketThrough(date, now);
    const lifetime = days => expected >= 0 && !days.get(date)?.[expected] ? 25_000 : 60_000;
    return cached('etf:' + symbol, lifetime, async () => {
      // The first five-day packet already contains today. Subsequent reads
      // only need today's cumulative rows until the Shanghai date changes.
      if (prior?.has(date) && prior.size >= 3) {
        const raw = await fetchPacket('minute');
        const entry = raw?.data?.[symbol], quote = entry?.qt?.[symbol], day = entry?.data;
        if (raw?.code === 0 && quote?.[2] === symbol.slice(2) && day?.date === date.replaceAll('-', '') &&
            quote[30]?.slice(0, 8) === day.date && number(quote[4]) && Array.isArray(day.data)) {
          const adapted = { ...entry, data: [{ ...day, prec: quote[4] }] };
          const today = decode({ code: 0, data: { [symbol]: adapted } }, symbol, prior, asOf).get(date);
          if (today) return new Map(prior).set(date, today);
        }
        // A stale or incompatible single-day reply cannot advance this fund.
        // Recover from a verified history packet instead.
      }
      const days = decode(await fetchPacket('day'), symbol, prior, asOf);
      return days.size ? days : null;
    }, now - now % 60_000 + 60_000);
  }

  function readBoard(code, leading) {
    return cached('board:' + code, 12_000, async () => {
      const symbol = leading ? code : 'bk_' + code;
      const text = await request(`${thsBoards}${symbol}/last.js`, undefined, response => response.text());
      return leading ? readThsLeading(text, leading) : readThsBoard(text, code);
    });
  }

  function readBoardArchive(code, date) {
    return cached(`archive:${code}:${date}`, 300_000, async () => {
      const raw = await request(thsMinuteHistoryUrl, thsMinuteHistoryOptions(code));
      return raw?.data?.quote_data?.length ? raw : null;
    });
  }

  async function today(selection) {
    const now = clock();
    const eligible = selection.filter(directSource);
    if (!eligible.length) return null;
    const [readings, context, timing] = await Promise.all([
      Promise.all(eligible.map(async instrument => ({ instrument, source: directSource(instrument),
        quote: instrument.id.startsWith('ths:') ? await readBoard(instrument.code) : await readIndex(instrument.code) }))),
      calendar(now),
      schedule(),
    ]);
    const chinaDate = shanghai(now).slice(0, 10);
    const dates = readings.map(({ quote }) => quote?.referenceDate).filter(date => validDate(date) && date <= chinaDate);
    const date = [...dates, ...(context ? [context.date] : [])].sort().at(-1);
    if (!date || timing && timing.phase !== 'closed' && date !== chinaDate) return null;
    const through = marketThrough(date, now);
    if (through < 0) return null;
    const needed = requiredThrough(through, now);
    const records = readings.flatMap(({ instrument, source, quote }) => {
      const rows = quote?.referenceDate === date ? quote.days.get(date) : null;
      if (seriesThrough(rows) < 0 || !price(quote?.previousClose)) return [];
      return [{ ...instrument, source, previousClose: quote.previousClose, current: rows.slice(0, through + 1) }];
    });
    const latest = Math.max(...records.map(row => seriesThrough(row.current)));
    if (latest < 0) return null;
    const previousDate = context?.date === date ? context.previousDate : null;
    const covered = new Set(records.filter(row => complete(row.current, needed, [price, amount])).map(row => row.id));
    return {
      snapshot: { schema: 'onechart-market-session-v1', amountUnit: 'CNY', date, previousDate,
        historyDates: previousDate ? [previousDate] : [], through: latest, instruments: records, selectable: true },
      missing: selection.map(row => row.id).filter(id => !covered.has(id)),
    };
  }

  async function previous(selection, { date, previousDate }) {
    if (!validDate(previousDate) || previousDate >= date) return null;
    const records = (await Promise.all(selection.filter(directSource).map(async instrument => {
      const { id, code } = instrument;
      const source = directSource(instrument);
      const days = id.startsWith('ths:') ? readThsBoardHistory(await readBoardArchive(code, date), code).days :
        (await readIndex(code, true))?.days;
      const rows = days?.get(previousDate);
      return rows?.some(row => amount(row?.[1])) ? { id, source, history: { [previousDate]: rows } } : null;
    }))).filter(Boolean);
    if (!records.length) return null;
    const covered = new Set(records.filter(row => complete(row.history[previousDate], MINUTES - 1, [price, amount])).map(row => row.id));
    return {
      archive: { schema: 'onechart-market-history-v1', amountUnit: 'CNY', asOf: previousDate,
        sessionDate: date, historyDates: [previousDate], instruments: records },
      missing: selection.map(row => row.id).filter(id => !covered.has(id)),
    };
  }

  async function weights(ids, date) {
    const now = clock();
    const through = marketThrough(date, now);
    if (through < 0) return [];
    const needed = requiredThrough(through, now);
    return (await Promise.all(ids.map(async id => {
      const code = secondaryCode(id);
      const leading = leadingPairs[id];
      const quote = leading ? await readBoard(code, leading) : await readIndex(code);
      const rows = quote?.referenceDate === date ? quote.days.get(date) : null;
      if (!price(quote?.previousClose) || !complete(rows, needed, leading ? [price, price] : [price])) return null;
      const field = column => rows.map((row, slot) => slot <= through ? row?.[column] ?? null : null);
      return { id, code, previousClose: quote.previousClose, prices: field(0), ...(leading ? { whitePrices: field(1) } : {}) };
    }))).filter(Boolean);
  }

  async function overview(onCurrent) {
    const now = clock();
    const breadthRequest = cached('breadth', 20_000, async () => readMarketBreadth(await request(breadthUrl)));
    const [index, turnover, context, timing] = await Promise.all([
      readIndex('000985'), readBoard('883957'), calendar(now), schedule(),
    ]);
    const chinaDate = shanghai(now).slice(0, 10);
    const dates = [index?.referenceDate, turnover?.referenceDate, context?.date].filter(date => validDate(date) && date <= chinaDate);
    const date = dates.sort().at(-1);
    if (!date || timing && timing.phase !== 'closed' && date !== chinaDate) return null;
    const through = marketThrough(date, now);
    if (through < 0) return null;
    const needed = requiredThrough(through, now);
    const bars = index?.referenceDate === date ? index.days.get(date) ?? [] : [];
    const totals = turnover?.referenceDate === date ? turnover.days.get(date) ?? [] : [];
    if (!bars.some(row => price(row?.[0])) && !totals.some(row => amount(row?.[1]))) return null;
    const previousDate = context?.date === date ? context.previousDate : null;
    const archives = previousDate ? [readIndex('000985', true), readBoardArchive('883957', date)] : [];
    const field = (rows, column) => rows.slice(0, through + 1).map(row => row?.[column] ?? null);
    const averages = bars.some(row => price(row?.[0])) ? parseSnapshot({
      schema: 'onechart-market-session-v1', amountUnit: 'CNY', date, previousDate: null, historyDates: [], through,
      instruments: [{ id: 'csi:000985', name: '中证全指', code: '000985', kind: 'indices', source: '腾讯行情', current: bars }],
    }).instruments.get('csi:000985').averages : [];
    const current = { date, previousDate: null, previousClose: bars.length ? index.previousClose : null,
      prices: field(bars, 0), opens: field(bars, 2), averages, amounts: field(totals, 1), previousAmounts: [] };
    // Show this session while the historical close and breadth are still being checked.
    if (context?.date === date) onCurrent?.(current);
    const [breadth, indexArchive, turnoverArchive] = await Promise.all([breadthRequest, ...archives]);
    const lastClose = indexArchive?.days.get(previousDate)?.at(-1)?.[0];
    const verified = indexArchive?.referenceDate === date && indexArchive?.days.has(date) && price(index?.previousClose) &&
      price(lastClose) && Math.abs(lastClose - index.previousClose) < .01;
    const previousAmounts = verified && turnoverArchive ? readMarketTurnoverArchive(turnoverArchive).get(previousDate) ?? [] : [];
    const width = breadth?.stamp.startsWith(date + ' ') ? breadth : null;
    return {
      data: { ...current, previousDate: verified ? previousDate : null, previousAmounts, breadth: width },
      complete: Boolean(complete(bars, needed, [price, amount]) && complete(totals, needed, [price, amount]) &&
        previousAmounts.length === MINUTES && previousAmounts.every(amount) && width?.distribution),
    };
  }

  return { today, previous, weights, overview, etfMinutes, calendar: () => calendar(clock()) };
}
