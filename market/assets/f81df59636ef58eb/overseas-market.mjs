import { chartsStyle, drawChart, formatChartValue as format, slotAt } from './charts.mjs';
import { createChartGestures } from './chart-gestures.mjs';
import { observePriceAlerts, resetPriceAlertQuotes } from './price-alerts.mjs';
import { MINUTES, minuteLabel, readMarketSchedule, showBoardDate } from './session.mjs';

const dayMinutes = 1440;
const timeLabel = slot => `${String(Math.floor(slot / 60)).padStart(2, '0')}:${String(slot % 60).padStart(2, '0')}`;
const indexes = [
  ['csi:000985', '全A', '#d09a52', '#895719'],
  ['szse:399006', '创业板', '#55aaa1', '#1f716b'],
  ['sse:000688', '科创板', '#9b8ad6', '#62489a'],
  ['sse:000016', '上证50', '#ca829a', '#934d68'],
  ['csi:000300', '沪深300', '#78ae71', '#3e6d35'],
  ['csi:000852', '中证1000', '#72a7db', '#315f91'],
  ['cnindex:399303', '国证2000', '#d58a68', '#9b4c32'],
];
const change = (price, ref) => Number.isFinite(price) && ref > 0 ? (price / ref - 1) * 100 : null;
const tone = value => value > 0 ? 'up' : value < 0 ? 'down' : '';

function dense(data) {
  const points = Array.from({ length: dayMinutes }, () => ({}));
  for (const [minute, price, volume, open] of data?.points ?? []) {
    if (Number.isInteger(minute) && minute >= 0 && minute < dayMinutes && Number.isFinite(price)) {
      points[minute] = { price, percent: change(price, data.reference), amount: volume, open };
    }
  }
  return points;
}

export function bindOverseasMarket({ root, template, fetchMetric, dataBase, attachCursor, labels }) {
  const quotes = [...root.querySelectorAll('[data-overseas-market]')];
  const tabs = root.querySelector('.overseas-benchmarks');
  const volume = root.querySelector('[data-overseas-volume]');
  const volumeValue = volume.querySelector('[data-volume-value]');
  const chart = root.querySelector('[data-overseas-chart]');
  const plot = chart.querySelector('.plot');
  const canvas = chart.querySelector('canvas');
  const empty = chart.querySelector('[data-overseas-status]');
  const cursorValues = chart.querySelector('.overseas-values');
  const quoteDetails = document.createElement('div');
  quoteDetails.className = 'overseas-details';
  plot.insertBefore(quoteDetails, cursorValues);
  chart.append(template.querySelector('.range-overlay').cloneNode(true));
  const state = { baseWindow: { start: 480, end: 870 }, window: null, pinned: null };
  state.window = state.baseWindow;
  const surface = { canvas };
  const card = { chart, plots: [surface], latest: -1, displayPoints: [], axisKey: '', axisName: '' };
  const selected = new Set();
  let marketKey = 'kospi';
  let markets = null;
  let current = null;
  let latestVolume = -1;
  let benchmarks = new Map();
  let request = 0;
  let benchmarkAttempt;
  let quoteRequest = 0;
  let comparisons = [];

  for (const [code, name, darkColor, lightColor] of indexes) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.setAttribute('aria-pressed', 'false');
    button.style.setProperty('--benchmark-color', darkColor);
    button.style.setProperty('--benchmark-light-color', lightColor);
    button.addEventListener('click', () => {
      if (selected.has(code)) selected.delete(code);
      else selected.add(code);
      button.setAttribute('aria-pressed', String(selected.has(code)));
      render();
      refreshBenchmarks();
    });
    tabs.append(button);
  }

  const quoteFields = quotes.map(button => {
    const key = button.dataset.overseasMarket;
    const name = document.createElement('span');
    name.className = 'overseas-quote-name';
    name.textContent = button.textContent.trim();
    const percent = document.createElement('strong');
    percent.className = 'overseas-quote-change';
    const price = document.createElement('data');
    price.className = 'overseas-quote-price';
    const clock = document.createElement('span');
    clock.className = 'overseas-quote-clock';
    const delay = document.createElement('span');
    delay.className = 'overseas-delay';
    delay.textContent = '延迟';
    delay.hidden = true;
    const time = document.createElement('time');
    clock.append(delay, time);
    const detail = document.createElement('div');
    detail.id = `overseas-quote-${key}`;
    detail.append(price, clock);
    quoteDetails.append(detail);
    button.replaceChildren(name, percent);
    button.title = name.textContent;
    button.setAttribute('aria-describedby', detail.id);
    button.addEventListener('click', () => {
      if (marketKey === key) return;
      marketKey = key;
      selectMarket(true);
      if (current?.date) refreshBenchmarks();
    });
    return { button, key, name: name.textContent, percent, price, delay, time };
  });

  function selectMarket(reset = false) {
    const data = markets?.[marketKey] ?? null;
    if (reset || data?.date !== current?.date) {
      gestures.clearSelection(false);
      state.window = state.baseWindow;
      state.pinned = null;
    }
    current = data;
    showBoardDate(data?.date, 'overseas');
    const { name } = quoteFields.find(quote => quote.key === marketKey);
    card.axisKey = `overseas:${marketKey}`;
    card.axisName = name;
    card.displayPoints = dense(data);
    const first = card.displayPoints.findIndex(point => Number.isFinite(point.price));
    card.latest = card.displayPoints.findLastIndex(point => Number.isFinite(point.price));
    latestVolume = card.displayPoints.findLastIndex(point => Number.isFinite(point.amount));
    volume.hidden = !data?.volumeUnit || latestVolume < 0;
    if (first >= 0) {
      const full = state.window === state.baseWindow;
      state.baseWindow = { start: first, end: Math.min(dayMinutes - 1, Math.max(card.latest, first + 11)) };
      if (full || reset) state.window = state.baseWindow;
    }
    render();
  }

  async function refreshBenchmarks(explicit = true) {
    const date = current?.date;
    if (!selected.size || !date) return;
    const selection = [...selected].join(',');
    const key = date + ':' + selection;
    if (!explicit) {
      const schedule = await readMarketSchedule(dataBase);
      if (date !== current?.date || selection !== [...selected].join(',')) return;
      const domesticDate = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      if (date < domesticDate || schedule && ['closed', 'lunch'].includes(schedule.phase)) {
        if (benchmarkAttempt?.key === key && (benchmarkAttempt.complete || Date.now() - benchmarkAttempt.at < 120_000)) return;
      }
    }
    const generation = ++request;
    const attempt = { key, at: Date.now(), complete: false };
    benchmarkAttempt = attempt;
    const url = new URL('session-today-v1.json', dataBase);
    url.searchParams.set('ids', selection);
    url.searchParams.set('date', date);
    url.searchParams.set('progress', '1');
    try {
      const response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(6_000) });
      if (!response.ok || response.status === 202) return;
      const data = await response.json();
      if (generation !== request || date !== current?.date || data.date !== date) return;
      const fresh = new Map();
      for (const row of data.instruments ?? []) {
        const values = Array(dayMinutes).fill(null);
        row.current?.slice(0, MINUTES).forEach((bar, slot) => {
          const [h, m] = minuteLabel(slot).split(':').map(Number);
          values[h * 60 + m] = change(bar?.[0], row.previousClose);
        });
        fresh.set(row.id, { date, values });
      }
      benchmarks = fresh;
      attempt.complete = [...selected].every(id => fresh.get(id)?.values.some(Number.isFinite));
      render();
    } catch { /* A missing benchmark leaves the other lines available. */ }
  }

  function draw() {
    const isLight = document.documentElement.dataset.theme === 'light';
    comparisons = indexes.flatMap(([code, name, darkColor, lightColor]) => {
      const series = benchmarks.get(code);
      return selected.has(code) && series && series.date === current?.date ?
        [{ name, color: isLight ? lightColor : darkColor, values: series.values }] : [];
    });
    surface.geometry = drawChart(canvas, card.displayPoints, current?.reference, chartsStyle(), state.window,
      current ? [current.date] : [], false, false, gestures.selection?.scales?.get(surface), {
        timeline: timeLabel, comparisons, valueViewport: surface.valueViewport, axisContext: `${marketKey}:${current?.date}`,
      });
    surface.syncValueAxis();
    labels(plot.querySelector('.axis-ticks'), surface.geometry?.axisTicks ?? [], 'top');
    labels(plot.querySelector('.time-ticks'), surface.geometry?.timeTicks ?? [], 'left');
    canvas.setAttribute('aria-label', `${card.axisName}分时行情，右轴涨跌幅，北京时间`);
    card.priceAxis.render();
    empty.hidden = Boolean(current);
    empty.textContent = markets ? '暂无可用分时' : '正在读取分时行情';
  }

  const updateCursor = attachCursor(canvas, pointer => {
    if (!volume.hidden) {
      const slot = pointer?.slot ?? latestVolume;
      const amount = card.displayPoints[slot]?.amount;
      volumeValue.textContent = !Number.isFinite(amount) ? '—' : current.volumeUnit === '手' ?
        `${amount.toLocaleString('zh-CN')}手` : format(amount, current.volumeUnit);
      volumeValue.title = timeLabel(slot);
    }
    cursorValues.hidden = !pointer;
    if (!pointer) return;
    const point = card.displayPoints[pointer.slot];
    const lines = [];
    if (Number.isFinite(point?.price)) lines.push({ label: `${format(point.price)} ${format(point.percent, '%', true)}` });
    for (const line of comparisons) if (Number.isFinite(line.values[pointer.slot])) lines.push({
      label: `${line.name} ${format(line.values[pointer.slot], '%', true)}`, color: line.color,
    });
    cursorValues.replaceChildren(...lines.map(({ label, color }) => {
      const span = document.createElement('span');
      span.textContent = label;
      if (color) span.style.color = color;
      return span;
    }));
  }, { getRange: () => state.window, getPin: () => state.pinned, timeLabel,
    canHover: () => gestures.selection?.pointerId == null });
  const renderCursor = () => updateCursor(surface.geometry, card.latest);
  const gestures = createChartGestures({ state, getCards: () => [card], getDates: () => current ? [current.date] : [],
    hasData: () => Boolean(current), renderCharts: draw, renderCursor, sessionMinutes: dayMinutes });
  gestures.bind(card);

  function render() {
    if (!card.axisKey) return;
    for (const { button, key, percent, price, delay, time } of quoteFields) {
      const data = markets?.[key];
      const value = change(data?.price, data?.reference);
      button.setAttribute('aria-pressed', String(marketKey === key));
      percent.textContent = format(value, '%', true);
      percent.dataset.tone = tone(value);
      price.value = Number.isFinite(data?.price) ? String(data.price) : '';
      price.textContent = format(data?.price);
      time.textContent = data?.stamp?.slice(11, 16) ?? '—';
      delay.hidden = !data?.stamp || data.delayed !== true;
      if (data?.stamp) {
        time.dateTime = data.stamp + '+08:00';
        time.title = `${data.stamp.slice(0, 10)} · 北京时间`;
      } else {
        time.removeAttribute('datetime');
        time.removeAttribute('title');
      }
    }
    draw();
    renderCursor();
  }

  canvas.addEventListener('click', event => {
    if (!surface.geometry?.priceAt) return;
    const rect = canvas.getBoundingClientRect();
    const slot = slotAt(rect.width, event.clientX - rect.left, state.window, surface.geometry);
    if (!Number.isFinite(card.displayPoints[slot]?.price)) return;
    state.pinned = state.pinned === slot ? null : slot;
    renderCursor();
  });
  new ResizeObserver(render).observe(canvas);
  selectMarket(true);

  return { render, async refresh(date, isVisible) {
    if (gestures.selection?.pointerId != null) return;
    const generation = ++quoteRequest;
    const model = await fetchMetric('overseas', date);
    if (generation !== quoteRequest || !isVisible()) return;
    if (model?.markets) {
      markets = Object.fromEntries(quotes.map(({ dataset: { overseasMarket: key } }) => [key, model.markets[key] ?? markets?.[key] ?? null]));
      for (const button of quotes) {
        const key = button.dataset.overseasMarket;
        const symbol = `overseas:${key}`;
        const data = model.markets[key];
        if (!data) { resetPriceAlertQuotes([symbol]); continue; }
        const points = dense(data);
        observePriceAlerts(symbol, button.firstChild.textContent.trim(), { date: data.date, through: points.findLastIndex(point => Number.isFinite(point.price)),
          offset: 0, points, averages: [], source: data.source, sessionBreak: -1, timeLabel });
      }
    } else if (!markets) markets = {};
    else resetPriceAlertQuotes(quotes.map(button => `overseas:${button.dataset.overseasMarket}`));
    selectMarket();
    refreshBenchmarks(false);
  } };
}
