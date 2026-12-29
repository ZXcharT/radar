import { MINUTES, validDate } from './session.mjs';
import { slots as times } from './market-quotes.mjs';
import { a500Gate, isA500, passesA500 } from './etf-tracker-a500.mjs';

// Research ETF tracker, shared core and minute catalogue + standard screen (private source).
// catalog.json sha256 1f575a88d4ebfe79c77af9af274b0dea45090131b4f7fabc542630276de60071
// etf-tracker-analysis.mjs sha256 b45e5141e836e5fb8ef6b567e191ab15ae3e982865d6f0aae4a33cf93b306394
// etf-tracker-insights.mjs sha256 4812fd74368435085ba6c5e38aea25b260865b832f1c275e51e52fe5f5857d29
// etf-tracker-a500.mjs sha256 ad8f3e3d008d01a54d5516bdca438aeedcee893a8a9b30c51c332942a512e353
export const coreEtfs = [
  ['sh510050', '上证50ETF华夏', '上证50'],
  ['sh510100', '上证50ETF易方达', '上证50'],
  ['sh588000', '科创50ETF华夏', '科创50'],
  ['sh588080', '科创50ETF易方达', '科创50'],
  ['sh588050', '科创50ETF工银瑞信', '科创50'],
  ['sh588060', '科创50ETF广发', '科创50'],
  ['sz159915', '创业板ETF易方达', '创业板指'],
  ['sz159952', '创业板ETF广发', '创业板指'],
  ['sz159977', '创业板ETF天弘', '创业板指'],
  ['sh510300', '沪深300ETF华泰柏瑞', '沪深300'],
  ['sh510310', '沪深300ETF易方达', '沪深300'],
  ['sh510330', '沪深300ETF华夏', '沪深300'],
  ['sz159919', '沪深300ETF嘉实', '沪深300'],
  ['sh510500', '中证500ETF南方', '中证500'],
  ['sz159922', '中证500ETF嘉实', '中证500'],
  ['sh512500', '中证500ETF华夏', '中证500'],
  ['sh563360', '中证A500ETF华泰柏瑞', '中证A500'],
  ['sz159352', '中证A500ETF南方', '中证A500'],
  ['sh512100', '中证1000ETF南方', '中证1000'],
  ['sh560010', '中证1000ETF广发', '中证1000'],
  ['sz159845', '中证1000ETF华夏', '中证1000'],
  ['sz159629', '中证1000ETF富国', '中证1000'],
  ['sh563300', '中证2000ETF华泰柏瑞', '中证2000'],
].map(([symbol, name, index]) => ({ symbol, name, index, code: symbol.slice(2) }));

const finite = Number.isFinite;
const sum = values => values.reduce((a, b) => a + b, 0);
const nonnegative = x => finite(x) && x >= 0;
const slotByTime = new Map(times.map((key, i) => [key, i]));
// Only the currently referenced day arrays keep their source lines. Match the
// whole prefix so a same-length correction cannot be mistaken for a cache hit.
const sources = new WeakMap();

function parseDay(lines, symbol, previous, old) {
  const source = sources.get(old);
  const samePrefix = source && source.symbol === symbol && source.previous === previous &&
    lines.length >= source.lines.length && source.lines.every((line, i) => line === lines[i]);
  if (samePrefix && lines.length === source.lines.length) return old;
  const append = samePrefix && source.ordered;
  const bars = append ? old.slice() : Array(MINUTES).fill(null);
  const points = new Map();
  let lastKey = append ? source.lastKey : '', ordered = true;
  let lastSlot = append ? source.lastSlot : -1;
  if (append) points.set(lastSlot, source.lastPoint);
  const seen = new Set();
  for (let i = append ? source.lines.length : 0; i < lines.length; i++) {
    const str = lines[i];
    if (typeof str !== 'string') continue;
    const [key, price, lots, amount] = str.trim().split(/\s+/);
    // An out-of-order insert needs both neighbours recomputed, including
    // the first afternoon minute when the morning close is corrected.
    if (append && key <= source.lastKey) return parseDay(lines, symbol, previous);
    if (seen.has(key)) throw Error('重复分钟');
    seen.add(key);
    if (key <= lastKey || !/^\d{4}$/.test(key)) ordered = false;
    lastKey = key;
    const slot = slotByTime.get(key);
    if (slot == null) continue;
    points.set(slot, {price: Number(price), lots: Number(lots), amount: Number(amount)});
    lastSlot = Math.max(lastSlot, slot);
  }
  for (const [i, now] of points) {
    if (append && i === source.lastSlot) continue;
    const prev = i ? points.get(i - 1) : {lots: 0, amount: 0};
    if (!prev || ![now.lots, now.amount, prev.lots, prev.amount].every(nonnegative) ||
        now.lots < prev.lots || now.amount < prev.amount) continue;
    const price = finite(now.price) && now.price > 0 ? now.price : null;
    bars[i] = {price, previous, volume: (now.lots - prev.lots) * 100, amount: now.amount - prev.amount};
  }
  sources.set(bars, {symbol, previous, lines: lines.slice(), ordered, lastKey, lastSlot, lastPoint: points.get(lastSlot)});
  return bars;
}

// Tencent's third and fourth columns are cumulative lots and yuan. As on
// the market dashboard, the first regular bar includes the opening auction.
export function minuteDays(payload, symbol, prior, asOf) {
  const entry = payload?.data?.[symbol];
  if (payload?.code !== 0 || entry?.qt?.[symbol]?.[2] !== symbol.slice(2) ||
      !Array.isArray(entry?.data)) throw Error('分钟行情与代码不匹配');
  const days = new Map();
  for (const day of entry.data) {
    if (typeof day?.date !== 'string' || !/^\d{8}$/.test(day.date) || !Array.isArray(day.data)) continue;
    const date = day.date.replace(/^(....)(..)(..)$/, '$1-$2-$3');
    if (!validDate(date) || days.has(date))
      throw Error('分钟日期异常');
    const reference = Number(day.prec);
    const previous = finite(reference) && reference > 0 ? reference : null;
    // Live packets can contain the next minute's unfinished cumulative row.
    // Use one Shanghai cutoff for the entire batch, including slow responses.
    const cutoff = asOf && date === asOf.slice(0, 10) ? asOf.slice(11, 16).replace(':', '') : null;
    const lines = cutoff
      ? day.data.filter(line => typeof line === 'string' && line.trimStart().slice(0, 4) <= cutoff)
      : day.data;
    const bars = parseDay(lines, symbol, previous, prior?.get(date));
    if (bars.some(Boolean)) days.set(date, bars);
  }
  return days;
}

const median = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  const n = sorted.length;
  return n ? (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2 : null;
};

// Research "常规放量". The dashboard has no alternative presets.
const standardAmount = 2e7;
const multiple = 4;
const length = 2;
const localFactor = 3;

// At most four strictly earlier sessions. Require two days with at least
// three observations each near this very minute. Never cross the lunch break.
function historyFor(days, date) {
  return [...days.keys()].filter(d => d < date).sort().slice(-4).map(d => days.get(d));
}

function minuteBaseline(history) {
  const typical = [];
  for (const day of history) {
    const amounts = [];
    for (const bar of day) if (nonnegative(bar?.amount)) amounts.push(bar.amount);
    if (amounts.length >= 120) typical.push(median(amounts));
  }
  const amountBase = typical.length >= 2 ? median(typical) : null;
  const samples = [];
  return times.map((_, i) => {
    const half = i < 120 ? 0 : 120;
    const low = Math.max(i-2,half), high = Math.min(i+3,half+120);
    samples.length = 0;
    let days = 0;
    for (const day of history) {
      const start = samples.length;
      for (let j=low; j<high; j++) {
        const value = day[j]?.volume;
        if (nonnegative(value)) samples.push(value);
      }
      if (samples.length-start < 3) samples.length = start;
      else days++;
    }
    return {base: days >= 2 ? median(samples) : null, amountBase, days};
  });
}

// Pass a per-feed Map only for immutable, closed sessions. Replacing a
// historical array invalidates its baseline. The current bar is always live.
export function relativeBars(days, date, cache) {
  const bars = days.get(date);
  if (!bars) return [];
  const history = historyFor(days,date);
  const prior = cache?.get(date);
  const same = prior && prior.history.length === history.length &&
    history.every((session,i) => session === prior.history[i]);
  const baseline = same ? prior.baseline : minuteBaseline(history);
  if (cache && !same) cache.set(date,{history,baseline});
  return bars.map((bar,i) => {
    if (!bar) return null;
    const {base,amountBase,days} = baseline[i];
    return {...bar,base,amountBase,days,multiple:base > 0 ? bar.volume/base : null};
  });
}

// Check the *whole* historical candidate against a fixed pre-run reference.
// Exclude only previously confirmed bursts, so an extended burst cannot
// raise its own baseline. Never borrow a later minute or cross the recess.
function confirmedLimit(bars, start, end, excluded) {
  const sample = [];
  const left = Math.max(start < 120 ? 0 : 120, start - 60);
  for (let i = start - 1; i >= left && sample.length < 20; i--) {
    if (!excluded[i] && nonnegative(bars[i]?.volume)) sample.push(bars[i].volume);
  }
  if (sample.length < 5) return null;
  sample.sort((a,b) => a-b);
  const typical = median(sample), upper = sample[Math.ceil(sample.length*.8)-1];
  if (!(typical > 0)) return null;
  const volumes = bars.slice(start,end+1).map(b => b.volume);
  const middle = median(volumes);
  const limit = Math.max(localFactor * typical, localFactor / 2 * upper);
  const sustained = volumes.some((v,i) => i > 0 && v >= limit && volumes[i-1] >= limit);
  return middle >= limit && sustained ? limit : null;
}

// A multiple can offset modest turnover up to a factor of four. Use this
// only for screening and heat intensity, never as a reported cash amount.
function combinedStrength(bar) {
  if (!finite(bar?.multiple) || !nonnegative(bar.amount)) return null;
  return bar.amount * Math.min(4, bar.multiple / multiple);
}

function runs(mask, length) {
  const result = [];
  let start = 0;
  for (let i=0; i<=mask.length; i++) {
    if (mask[i]) continue;
    if (i-start >= length) result.push({start,end:i-1});
    start = i+1;
  }
  return result;
}

function candidates(bars) {
  // The fixed pass defines the original boundaries and has priority.
  const common = bars.map((b,i) => i >= 5 && (i < 120 || i >= 122) && i < 237 &&
    b?.multiple >= multiple);
  const fixed = runs(bars.map((b,i) => common[i] && b.amount >= standardAmount),length);
  const typical = bars.find(Boolean)?.amountBase;
  if (!(typical > 0) || 2*typical >= standardAmount) return {fixed, extra:[]};

  // Keep a real amount floor on *each* minute. More than half of each
  // rolling window must clear the joint hurdle, not just one large print.
  const lower = Math.max(3e6,2*typical);
  const eligible = bars.map((b,i) => common[i] && b.amount >= lower);
  const support = bars.map((b,i) => eligible[i] && combinedStrength(b) >= standardAmount);
  const mask = Array(bars.length).fill(false);
  for (const {start,end} of runs(eligible,length)) {
    for (let i=start; i+length-1<=end; i++) {
      if (support.slice(i,i+length).filter(Boolean).length > length/2)
        mask.fill(true, i, i+length);
    }
  }
  // A looser boundary must not swallow, split or re-label a fixed run.
  const extra = runs(mask,length).filter(e =>
    !fixed.some(p => p.start <= e.end && p.end >= e.start));
  return {fixed,extra};
}

const volumeLimits = new WeakMap();
function findEvents(fund) {
  const { symbol, bars } = fund;
  const excluded = Array(MINUTES).fill(false);
  const { fixed, extra } = candidates(bars);
  const events = [];
  for (const { start, end } of [...fixed, ...extra]) {
    const limit = confirmedLimit(bars, start, end, excluded);
    if (!limit) continue;
    excluded.fill(true, start, end + 1);
    const segment = bars.slice(start, end + 1);
    events.push({ symbol, start, end, amount: sum(segment.map(b => b.amount)),
      peak: Math.max(...segment.map(b => b.multiple)) });
    if (isA500(symbol)) volumeLimits.set(events.at(-1), limit);
  }
  return events.sort((a, b) => a.start - b.start);
}

const stops = ramp => ramp.map(hex => [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)));
function interpolate(colors,t) {
  const i = Math.min(colors.length-2,Math.floor(t)), u = t-i;
  const a = colors[Math.max(i-1,0)], b = colors[i], c = colors[i+1];
  const d = colors[Math.min(i+2,colors.length-1)];
  return b.map((v,j) => v + .5*u*((c[j]-a[j]) +
    u*((2*a[j]-5*v+4*c[j]-d[j]) + u*(3*(v-c[j])+d[j]-a[j]))));
}

// Only screened minutes use warm colours. Strength varies within each family
// on a fixed scale so that selecting a fund or zooming never recolours a bar.
export function minutePalette(light = document.documentElement.dataset.theme === 'light') {
  const ordinary = stops(light ?
    ['#d8e4f1','#b9cfe6','#8ab1d6','#6191bc','#3e709f'] :
    ['#2a3b50','#344e6c','#426a92','#5585b0','#70a3cf']);
  const surge = stops(light ?
    ['#dba428','#df922c','#dc7630','#cf502f','#bf343d'] :
    ['#ebca68','#efb353','#ed9148','#e76d46','#e45159']);
  function ramp(colors,unit,limit) {
    const last = colors.length-1, scale = last / Math.asinh(limit/unit);
    return strength => {
      const rgb = interpolate(colors,Math.min(last,Math.asinh(strength/unit)*scale));
      return 'rgb(' + rgb.map(Math.round).join(',') + ')';
    };
  }
  const cool = ramp(ordinary,6e5,1.2e8), warm = ramp(surge,2e7,2.5e9);
  return (bar,hit) => {
    const strength = combinedStrength(bar);
    if (finite(strength)) return (hit ? warm : cool)(strength);
    // A cold start still has real turnover, but cannot confirm a surge.
    return finite(bar?.amount) && bar.amount>=0 ? cool(bar.amount) : 'transparent';
  };
}

// Compare exactly the same funds and completed minutes on both dates.
// Without the market calendar, only accept the immediately preceding weekday
// if that date actually has quotes. Never reach farther back across missing days.
function turnoverSummary(funds, date, through, calendar) {
  const prior = new Date(date);
  do { prior.setUTCDate(prior.getUTCDate() - 1); } while ([0, 6].includes(prior.getUTCDay()));
  const previousDate = calendar?.date === date && validDate(calendar.previousDate) && calendar.previousDate < date
    ? calendar.previousDate : prior.toISOString().slice(0, 10);
  function cumulative(bars) {
    if (!bars || bars.length <= through) return null;
    let total = 0;
    for (let i = 0; i <= through; i++) {
      if (!nonnegative(bars[i]?.amount)) return null;
      total += bars[i].amount;
    }
    return total;
  }
  let total = 0, complete = 0, paired = 0, current = 0, previous = 0;
  for (const fund of funds) {
    const amount = cumulative(fund.bars);
    if (amount == null) continue;
    total += amount;
    complete++;
    const reference = cumulative(fund.days.get(previousDate));
    if (reference == null) continue;
    paired++;
    current += amount;
    previous += reference;
  }
  const change = paired ? current - previous : null;
  return { date, amount: complete ? total : null, complete, paired, previousDate, change,
    percent: previous > 0 ? 100 * change / previous : null };
}

// Each fund owns a single session's baseline, released with its last snapshot.
const baselines = new WeakMap();
// Retain both independent candidates even if only one packet has arrived.
// A later peer can promote a previously suppressed run without reparsing.
const candidatesByBars = new WeakMap();
function confirmPair(funds) {
  const pair = funds.filter(f => isA500(f.symbol)).flatMap(f => candidatesByBars.get(f.bars));
  return funds.map(f => {
    if (!isA500(f.symbol)) return f;
    const raw = candidatesByBars.get(f.bars);
    const events = raw.filter(e => passesA500(e, pair, f.bars, f.gate, volumeLimits.get(e)));
    if (events.length === f.events.length && events.every((e,i) => e === f.events[i])) return f;
    const at = Array(MINUTES).fill(null);
    for (const e of events) at.fill(e, e.start, e.end+1);
    const row = { ...f, events, at };
    baselines.set(row, baselines.get(f));
    return row;
  });
}

// A refresh can lose one fund or arrive before the rest of the universe rolls.
// Keep observations only for the same symbol, session, and minute.
function analyzeFund(fund, incoming, date, old) {
  const days = new Map(incoming);
  if (old?.last >= 0) {
    for (const [day, rows] of old.days) {
      const next = days.get(day);
      if (!next) days.set(day, rows);
      else if (next !== rows && rows.some((bar, i) => bar && !next[i]))
        days.set(day, next.map((bar, slot) => bar ?? rows[slot]));
    }
  }
  // Unchanged source lines preserve each day array. A missing response can
  // also reuse the last chart while snapshot() reports it as delayed.
  if (old && days.size === old.days.size &&
      [...days].every(([day, rows]) => rows === old.days.get(day))) return old;
  const cache = baselines.get(old) ?? new Map();
  const bars = relativeBars(days, date, cache);
  const events = findEvents({ ...fund, bars });
  const at = Array(MINUTES).fill(null);
  for (const hit of events) at.fill(hit, hit.start, hit.end + 1);
  const row = { ...fund, days, bars, events, at, last: bars.findLastIndex(Boolean) };
  if (isA500(fund.symbol)) {
    candidatesByBars.set(bars, events);
    row.gate = a500Gate(days,date);
  }
  baselines.set(row, cache);
  return row;
}

// The quote schedule already knows the next exchange opening, even across
// long holidays. Advancing the selector never advances the underlying quotes.
export function etfTradingDays(dates, calendar, schedule, now = Date.now()) {
  const local = ms => new Date(ms + 8 * 3600_000).toISOString();
  const today = local(now).slice(0, 10);
  const time = local(now).slice(11, 16);
  const known = [...new Set([...dates, calendar?.date, calendar?.previousDate])]
    .filter(d => validDate(d) && (d < today || d === today && time >= '09:15')).sort();
  let latest = known.at(-1), previous, wakeAt;
  if (schedule?.phase === 'closed' && Number.isFinite(schedule.nextAt)) {
    const next = local(schedule.nextAt);
    if (next.slice(11, 16) === '09:30') {
      const opens = next.slice(0, 10);
      const rollover = schedule.nextAt - 15 * 60_000;
      const closed = validDate(schedule.lastClosedDate) && schedule.lastClosedDate < opens
        ? schedule.lastClosedDate : known.findLast(d => d < opens);
      if (now < rollover) {
        latest = closed;
        wakeAt = rollover;
      } else if (opens === today) {
        latest = opens;
        previous = closed;
      }
    }
  } else if (schedule?.nextAt > now && ['morning', 'lunch', 'afternoon'].includes(schedule.phase)
      && local(schedule.nextAt).startsWith(today) && time >= '09:15') {
    latest = today;
  }
  if (!latest) return { wakeAt };
  if (!previous) previous = calendar?.date === latest && validDate(calendar.previousDate) && calendar.previousDate < latest
    ? calendar.previousDate : known.findLast(d => d < latest);
  let waiting;
  if (latest === today && time < '09:31') {
    const beforeOpen = time < '09:30';
    waiting = beforeOpen ? '等待开盘' : '等待首分钟';
    wakeAt = Date.parse(today + (beforeOpen ? 'T09:30:00+08:00' : 'T09:31:00+08:00'));
  }
  return { latest, previous, waiting, wakeAt };
}

function summarize(rows, date, calendar, retained = 0) {
  const funds = confirmPair(rows);
  const through = Math.max(...funds.map(f => f.last));
  const events = funds.flatMap(f => f.events).sort((a, b) => b.start - a.start || b.amount - a.amount);
  const covered = funds.filter(f => f.bars.some(b => finite(b?.multiple))).length;
  const turnover = turnoverSummary(funds, date, through, calendar);
  return { date, through, funds, events, covered, complete: turnover.complete, retained, turnover };
}

// Project the previous session from the already decoded history. Exclude
// later days entirely, including from the baseline and turnover comparison.
export function etfBoardForDay(board, date, calendar, prior) {
  if (!board || !validDate(date) || date > board.date) return null;
  if (date === board.date) return board;
  const cached = prior?.date === date ? prior : null;
  const funds = coreEtfs.map((fund, i) => {
    const history = [...board.funds[i].days].filter(([d]) => d <= date);
    return analyzeFund(fund, history, date, cached?.funds[i]);
  });
  if (!funds.some(f => f.last >= 0)) return null;
  const context = calendar?.date === date ? calendar : cached?.turnover;
  if (cached && funds.every((f, i) => f === cached.funds[i]) &&
      context?.previousDate === cached.turnover.previousDate) return cached;
  return summarize(funds, date, context);
}


// Parse each response once as it arrives. A later session invalidates all rows
// prepared for an earlier date, even if the earlier request finished first.
export function createMinuteBatch(prior, started) {
  const readings = new Map(), prepared = new Map();
  let date;
  function row(fund, i) {
    const cached = prepared.get(fund.symbol);
    if (cached?.date === date) return cached.row;
    const old = prior?.date === date ? prior.funds[i] : null;
    const row = analyzeFund(fund, readings.get(fund.symbol), date, old);
    prepared.set(fund.symbol, {date, row});
    return row;
  }
  function addDays(i, days) {
    if (!days?.size) return;
    const {symbol} = coreEtfs[i];
    readings.set(symbol, days);
    prepared.delete(symbol);
    for (const day of days.keys()) if (!date || day > date) date = day;
    row(coreEtfs[i], i);
  }
  function add(symbol, packet) {
    const i = coreEtfs.findIndex(f => f.symbol === symbol);
    if (i < 0) return;
    let days;
    try { days = minuteDays(packet, symbol, prior?.funds[i].days); } catch { return; }
    addDays(i, days);
  }
  async function read(symbol, quotes) {
    const i = coreEtfs.findIndex(f => f.symbol === symbol);
    if (i < 0) return false;
    const days = await quotes.etfMinutes(symbol, minuteDays, prior?.funds[i].days, started);
    if (!days?.size) return false;
    addDays(i, days);
    return true;
  }
  function snapshot(calendar) {
    if (!date || (prior && date < prior.date)) throw Error('分时行情未更新');
    const funds = coreEtfs.map(row);
    const retained = prior?.date === date ? prior.funds.filter(f => {
      const fresh = readings.get(f.symbol)?.get(date);
      return f.last >= 0 && (!fresh || f.bars.some((bar, slot) => bar && !fresh[slot]));
    }).length : 0;
    return summarize(funds, date, calendar ?? (prior?.date === date ? prior.turnover : null), retained);
  }
  return { add, read, snapshot, get size() { return readings.size; } };
}

export function minuteBoard(packets, prior, calendar) {
  const batch = createMinuteBatch(prior);
  for (const { symbol } of coreEtfs) batch.add(symbol, packets?.[symbol]);
  return batch.snapshot(calendar);
}

// Group nearby starts only for hit targets. Every underlying interval remains selectable.
export function timelineGroups(events, spacing) {
  const groups = [];
  for (const event of [...events].sort((a, b) => a.start - b.start)) {
    const last = groups.at(-1);
    if (last && event.start - last.start < spacing && (last.start < 120) === (event.start < 120)) {
      last.events.push(event);
    } else groups.push({ start: event.start, events: [event] });
  }
  return groups;
}
