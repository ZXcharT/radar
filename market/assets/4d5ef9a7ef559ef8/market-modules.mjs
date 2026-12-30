import { amountLabel, bindChartModeToggle, chartSettings, chartsStyle, dailyTurnoverLabel, drawChart, drawDailyChart, drawLabels as labels, drawSmall,
  formatChartValue, fullSession, fullSessionTicks, plotBounds, renderComparison, slotAt, slotX, updateChartModeToggle } from './charts.mjs';
import { bindValueAxis, createChartGestures } from './chart-gestures.mjs';
import { observePriceAlerts, renderAverageAlert, resetPriceAlertQuotes } from './price-alerts.mjs';
import { averageStock, basisDeliveryLabel, basisForRule, basisWindow, foreignMarketWindows, hasBasisMinuteGaps, marketPolling, marketRequest, mergeBasisSnapshots, MINUTES, minuteLabel, parseSnapshot,
  readMarketSchedule, shortDate, showBoardDate } from './session.mjs';
import { bindOverseasMarket } from './overseas-market.mjs';
import { browserQuotesFor, fetchDailyQuotes, normalizeDailyRecord } from './market-quotes.mjs';

const byId = id => document.getElementById(id);
const overview = byId('market-overview');
const summary = byId('market-summary');
const limits = byId('market-limits');
const basis = byId('market-basis');
const flows = byId('market-flows');
const watchlist = byId('data-status');
const mobile = matchMedia('(max-width: 850px)');
let overseas;
let wakeDomestic;
let wasForeignOpen;
let setModuleExpansion;
let overviewDaily;
const marketPlot = overview.querySelector('.overview-plot');
const marketCanvas = marketPlot.querySelector('canvas');
const dataBase = new URL(document.querySelector('meta[name="market-data-base"]').content, document.baseURI);
const browserQuotes = browserQuotesFor(dataBase);
const num = (value, digits = 2) => Number.isFinite(value) ? value.toFixed(digits) : '—';
const signed = (value, digits = 2) => (Number.isFinite(value) && value > 0 ? '+' : '') + num(value, digits);
const valueTone = value => value > 0 ? 'up' : value < 0 ? 'down' : '';
const latestSlot = values => values?.findLastIndex(Number.isFinite) ?? -1;
const exchangeTime = time => Number.isFinite(time) && time > 0 ?
  new Date(time * 1000 + 8 * 3600_000).toISOString().slice(11, 19) : '—';
const poolNames = { up: '涨停', down: '跌停', broken: '炸板' };
const poolColumns = {
  up: [['stock', '股票'], ['boards', '连板信息'], ['first', '首次涨停'], ['last', '最后涨停']],
  down: [['stock', '股票'], ['first', '首次跌停'], ['last', '最后跌停']],
  broken: [['stock', '股票'], ['change', '涨跌幅']],
};
const poolList = byId('pool-list');
const poolHead = poolList.querySelector('thead');
const poolBody = poolList.querySelector('tbody');
const breadthRanges = ['0–3%', '3–5%', '5–7%', '>7%'];
const formatCount = new Intl.NumberFormat('zh-CN');
const formatShare = new Intl.NumberFormat('zh-CN', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const basisNames = { IM: '中证1000', IC: '中证500', IF: '沪深300', IH: '上证50' };
const lineColors = ['#d17c65', '#6da8df', '#c4a05c', '#74af9d', '#bf89c8', '#83a767', '#a29bdb', '#ce7094', '#72a7af', '#9ba0a7'];
const state = {
  view: null, market: null, marketModel: null, marketUpstreamUnavailable: false,
  limits: undefined, pool: 'up', poolSort: {}, basis: {}, basisRule: 'volume', basisMode: 'change',
  basisDays: 1, basisOverlay: false, basisHistory: null,
  scope: 'industry', metric: 'main', window: 'total', normalized: false, slot: null,
  flow: undefined, sample: null, showingSample: false, flowRequest: 0,
};
const pending = new Map();
const minuteField = byId('flow-minute');
const flowHighlights = new Map();
const flowAxisPeaks = new Map();
let playback = null;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
}

function numberLabel(text, value) {
  const node = element('span', text);
  node.dataset.tone = valueTone(value);
  return node;
}

function fetchMetric(name, date, previousDate, pool) {
  const history = name === 'basis-history';
  const url = new URL('metric-' + (history ? 'basis' : name) + '.json', dataBase);
  if (history) url.searchParams.set('history', '1');
  if (date) url.searchParams.set('date', date);
  if (previousDate) url.searchParams.set('previousDate', previousDate);
  if (pool) url.searchParams.set('pool', pool);
  if (!pending.has(url.href)) {
    const request = marketRequest(url, 12_000)
      .then(response => response.ok ? response.json() : null).catch(() => null)
      .finally(() => pending.delete(url.href));
    pending.set(url.href, request);
  }
  return pending.get(url.href);
}

function marketModel(raw) {
  const through = Math.max(latestSlot(raw.prices), latestSlot(raw.amounts));
  if (through < 0) return null;
  const previousDate = raw.previousDate ?? null;
  const model = parseSnapshot({
    schema: 'onechart-market-session-v1', amountUnit: 'CNY', date: raw.date, previousDate, through,
    historyDates: previousDate ? [previousDate] : [],
    instruments: [{
      id: 'csi:000985', name: '中证全指', code: '000985', kind: 'indices', source: '腾讯行情 / 同花顺',
      previousClose: raw.previousClose,
      current: Array.from({ length: through + 1 }, (_, slot) =>
        [raw.prices[slot] ?? null, raw.amounts[slot] ?? null, raw.opens?.[slot] ?? null]),
      previous: raw.previousAmounts.map(value => [null, value]),
    }],
  });
  return model.instruments.get('csi:000985').points.slice(-MINUTES);
}

function attachPlotCursor(canvas, onHover, { getRange = () => fullSession, getPin = () => null, timeLabel = minuteLabel,
  canHover = () => true, coalesceMoves = false } = {}) {
  const vertical = element('span');
  const horizontal = element('span');
  const value = element('span');
  const time = element('time');
  vertical.className = 'linked-cursor';
  horizontal.className = 'cursor-rule';
  value.className = 'axis-tag cursor-tag';
  time.className = 'plot-time';
  const tags = [vertical, horizontal, value, time];
  for (const tag of tags) {
    tag.hidden = true;
    tag.setAttribute('aria-hidden', 'true');
  }
  canvas.after(...tags);

  let position = null;
  let geometry;
  let through = -1;
  let hovered = false;
  function update(force = false) {
    const width = canvas.clientWidth;
    const range = getRange();
    const slot = position && canHover() && geometry?.labelAt && position.y >= geometry.top && position.y <= geometry.bottom ?
      slotAt(width, position.x, range, geometry) : null;
    const visible = slot != null && slot <= through;
    for (const tag of tags) tag.hidden = !visible;
    const pin = getPin();
    const lineSlot = visible ? slot : pin;
    const showLine = geometry && lineSlot != null && lineSlot >= range.start && lineSlot <= Math.min(through, range.end);
    vertical.hidden = !showLine;
    if (showLine) {
      vertical.style.left = `${slotX(width, lineSlot, range, geometry)}px`;
      vertical.style.top = `${geometry.top}px`;
      vertical.style.height = `${geometry.bottom - geometry.top}px`;
    }
    if (visible) {
      horizontal.style.top = value.style.top = `${position.y}px`;
      value.textContent = geometry.labelAt(position.y);
      time.textContent = timeLabel(slot);
      const half = time.offsetWidth / 2;
      const x = slotX(width, slot, range, geometry);
      time.style.left = `${Math.max(half, Math.min(width - half, x))}px`;
    }
    if (force || visible || hovered) onHover(visible ? { slot, y: position.y } : null, geometry);
    hovered = visible;
  }

  let frame, pending;
  function move() {
    frame = null;
    const bounds = canvas.getBoundingClientRect();
    position = { x: pending.clientX - bounds.left, y: pending.clientY - bounds.top };
    pending = null;
    update();
  }
  canvas.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return;
    pending = event;
    if (!coalesceMoves) move();
    else if (frame == null) frame = requestAnimationFrame(move);
  });
  function leave() {
    if (frame != null) cancelAnimationFrame(frame);
    frame = pending = position = null;
    update();
  }
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('pointercancel', leave);
  return (nextGeometry, nextThrough) => {
    geometry = nextGeometry;
    through = nextThrough;
    update(true);
  };
}

const marketWindow = { baseWindow: fullSession, window: fullSession, pinned: null };
const marketSurface = { canvas: marketCanvas };
const overviewAverage = overview.querySelector('[data-overview-average]');
const marketCard = { chart: marketCanvas.closest('.chart'), plots: [marketSurface], latest: -1, displayPoints: [],
  axisKey: 'csi:000985', axisName: '中证全指', averageReadout: overviewAverage };
const cardTemplate = byId('card-template').content;
const marketComparison = cardTemplate.querySelector('.amount-strip').cloneNode(true);
const comparisonFields = Object.fromEntries([...marketComparison.querySelectorAll('[data-field]')]
  .map(field => [field.dataset.field, field]));
overview.querySelector('[data-overview-comparison]').replaceWith(marketComparison);
marketCard.chart.append(cardTemplate.querySelector('.range-overlay').cloneNode(true));
const overviewReset = overview.querySelector('[data-overview-reset]');
const overviewStatus = overview.querySelector('[data-overview-date]');
const overviewDetails = overview.querySelector('.overview-details');
const overviewPrice = overview.querySelector('[data-overview-price]');
const overviewReturn = overview.querySelector('[data-overview-return]');
const overviewAmount = overview.querySelector('[data-overview-amount]');
const averageStockToggle = overview.querySelector('[data-overview-average-stock]');
const averageStockReadout = averageStockToggle.querySelector('span');
const averageStockId = averageStock.id;
let averageStockSeries;
let averageStockRequest;

function showsAverageStock() {
  return !averageStockToggle.hidden && averageStockToggle.getAttribute('aria-pressed') === 'true';
}

function setAverageStock(enabled) {
  averageStockToggle.setAttribute('aria-pressed', String(enabled));
  averageStockReadout.hidden = !enabled;
}

function averageStockValues() {
  const market = state.market;
  if (!showsAverageStock() || !market || !(market.previousClose > 0) ||
      averageStockSeries?.date !== market.date || averageStockSeries.previousDate !== market.previousDate) return null;
  return averageStockSeries.values;
}

function averageStockVisible() {
  return showsAverageStock() && !overviewDaily?.active && !document.hidden && active('overview');
}

async function readAverageStock(date, route = 'session-today-v1.json') {
  const url = new URL(route, dataBase);
  url.searchParams.set('ids', averageStockId);
  url.searchParams.set('date', date);
  const response = await marketRequest(url, 8_000);
  return response.ok ? response.json() : null;
}

function refreshAverageStock(early) {
  const { date, previousDate } = state.market ?? {};
  if (!date || !previousDate || !averageStockVisible()) return;
  if (averageStockRequest?.date === date && averageStockRequest.previousDate === previousDate) return averageStockRequest.pending;
  const request = { date, previousDate };
  averageStockRequest = request;
  request.pending = (async () => {
    const snapshot = await (early?.date === date ? early.read : readAverageStock(date));
    if (snapshot?.schema !== 'onechart-market-session-v1' || snapshot.date !== date) return;
    const row = snapshot.instruments?.find(item => item.id === averageStockId);
    if (!Array.isArray(row?.current)) return;
    let reference = snapshot.previousDate === previousDate ? row.previousClose : null;
    if (!(reference > 0)) {
      const archive = await readAverageStock(date, `session-previous/${previousDate}.json`);
      if (archive?.schema !== 'onechart-market-history-v1' || archive.sessionDate !== date || archive.asOf !== previousDate) return;
      reference = archive.instruments?.find(item => item.id === averageStockId)?.history?.[previousDate]?.[MINUTES - 1]?.[0];
    }
    if (averageStockRequest !== request || !(reference > 0) || state.market?.date !== date || state.market.previousDate !== previousDate) return;
    const values = row.current.slice(0, MINUTES).map(bar => bar?.[0] > 0 ? (bar[0] / reference - 1) * 100 : null);
    if (!values.some(Number.isFinite)) return;
    averageStockSeries = { date, previousDate, values };
    if (active('overview') && !overviewDaily?.active && marketGestures.selection?.pointerId == null) renderMarket();
  })().catch(() => {}).finally(() => {
    if (averageStockRequest === request) averageStockRequest = null;
  });
  return request.pending;
}

function marketLatest() {
  return state.marketModel?.findLastIndex(point => point.price != null || point.today != null) ?? -1;
}

function renderMarketQuote(price, change) {
  overviewPrice.textContent = formatChartValue(price);
  overviewReturn.textContent = formatChartValue(change, '%', true);
  overviewReturn.dataset.tone = valueTone(change);
}

function renderMarketValues(pointer) {
  if (overviewDaily?.active) return;
  const points = state.marketModel;
  const date = state.market?.date;
  const last = marketLatest();
  const slot = pointer?.slot ?? marketWindow.pinned ?? marketCard.latest;
  const point = points?.[slot];
  const updated = date && last >= 0 ? minuteLabel(last) : '';
  const status = updated ? updated + (state.marketUpstreamUnavailable ? ' · 更新暂缺' : '') :
    date || state.marketUpstreamUnavailable ? '暂无分时' : '读取中';
  if (overviewStatus.textContent !== status) {
    overviewStatus.textContent = status;
    overviewStatus.title = updated ? '更新至 ' + status : status;
  }
  renderMarketQuote(point?.price, point?.percent);
  overviewAmount.hidden = !Number.isFinite(point?.amount);
  if (!overviewAmount.hidden) overviewAmount.textContent = `额 ${amountLabel(point.amount)}`;
  renderAverageAlert(overviewAverage, chartSettings.showAverage ? state.market?.averages?.[slot] : null);
  if (showsAverageStock()) averageStockReadout.textContent = formatChartValue(averageStockValues()?.[slot], '%', true);
  renderComparison(comparisonFields, point);
}

const updateMarketCursor = attachPlotCursor(marketCanvas, renderMarketValues, {
  getRange: () => marketWindow.window,
  getPin: () => marketWindow.pinned,
  canHover: () => marketGestures.selection?.pointerId == null ||
    marketGestures.selection.mode === 'pan' && !marketGestures.selection.scales,
});

function renderMarketCursor() {
  updateMarketCursor(marketSurface.geometry, marketLatest());
  overviewReset.hidden = marketWindow.window === marketWindow.baseWindow;
}

function drawMarket() {
  const points = state.marketModel ?? [];
  const range = marketWindow.window;
  const visible = points.slice(range.start, range.end + 1);
  const last = visible.findLastIndex(point => point.price != null || point.today != null);
  marketCard.latest = last < 0 ? -1 : range.start + last;
  marketCard.displayPoints = points;
  const heldScale = marketGestures.selection?.scales?.get(marketSurface);
  const colors = chartsStyle();
  const values = averageStockValues();
  const comparisons = values ? [{ values, color: colors['average-price'] }] : [];
  const geometry = drawChart(marketCanvas, points, state.market?.previousClose, colors, range,
    state.market ? [state.market.date] : [], false, true, heldScale, {
      averages: chartSettings.showAverage ? state.market?.averages : undefined,
      comparisons, valueViewport: marketSurface.valueViewport, axisContext: state.market?.date,
    });
  marketCanvas.setAttribute('aria-label', values ? '中证全指与平均股价涨跌幅，沪深京全 A 同刻成交差' :
    '中证全指涨跌幅与沪深京全 A 同刻成交差');
  marketSurface.geometry = geometry;
  marketSurface.syncValueAxis();
  marketCard.priceAxis.render();
  labels(marketPlot.querySelector('.axis-ticks'), geometry?.axisTicks ?? [], 'top');
  labels(marketPlot.querySelector('.time-ticks'), geometry?.timeTicks ?? [], 'left');
  const empty = marketPlot.querySelector('[data-overview-empty]');
  empty.hidden = visible.some(point => Number.isFinite(point.price) || Number.isFinite(point.delta));
}

const marketGestures = createChartGestures({ state: marketWindow, getCards: () => [marketCard],
  getDates: () => state.market ? [state.market.date] : [],
  hasData: () => Boolean(state.marketModel), renderCharts: drawMarket, renderCursor: renderMarketCursor });
marketGestures.bind(marketCard);

function renderMarket() {
  if (overviewDaily?.active) {
    overviewDaily.render();
    return;
  }
  drawMarket();
  renderMarketCursor();
}

function bindOverviewDailyChart() {
  const chart = overview.querySelector('[data-overview-daily]');
  const plot = chart.querySelector('.overview-plot');
  const canvas = plot.querySelector('canvas');
  const axes = plot.querySelector('.axis-ticks');
  const times = plot.querySelector('.time-ticks');
  const readout = plot.querySelector('[data-overview-daily-readout]');
  const empty = plot.querySelector('[data-overview-daily-empty]');
  const modeToggle = overview.querySelector('[data-overview-mode-toggle]');
  const surface = { canvas };
  const card = { chart, plots: [surface], latest: -1, displayPoints: [],
    axisKey: marketCard.axisKey, axisName: marketCard.axisName };
  const viewport = { window: null, baseWindow: null, pinned: null };
  let defaultWindow = null;
  let dates = [];
  let record;
  let loading = true;
  const isActive = () => !chart.hidden && active('overview');

  function renderValues(pointer) {
    if (chart.hidden) return;
    const slot = pointer?.slot ?? viewport.pinned ?? card.latest;
    const current = record?.bars[slot];
    const previous = record?.bars[slot - 1];
    renderMarketQuote(current?.close, current && previous ? (current.close / previous.close - 1) * 100 : null);
    readout.hidden = !current;
    if (!current) return;
    const { turnover } = record;
    const forming = record.forming === current.date;
    const trade = Number.isFinite(current[turnover]) &&
      `${turnover === 'amount' ? '额' : '量'} ${dailyTurnoverLabel(current[turnover], turnover)}`;
    const parts = [trade, forming && '盘中', `开${formatChartValue(current.open)}`, `高${formatChartValue(current.high)}`,
      `低${formatChartValue(current.low)}`, `${forming ? '最新' : '收'}${formatChartValue(current.close)}`,
      record.stale && '更新暂缺'].filter(Boolean);
    readout.textContent = parts.join(' ');
    readout.title = [record.source, readout.textContent].filter(Boolean).join(' · ');
  }

  const updateCursor = attachPlotCursor(canvas, renderValues, {
    getRange: () => viewport.window, getPin: () => viewport.pinned,
    timeLabel: slot => dates[slot],
    canHover: () => gestures.selection?.pointerId == null ||
      gestures.selection.mode === 'pan' && !gestures.selection.scales,
  });

  function renderCursor() {
    if (chart.hidden) return;
    updateCursor(surface.geometry, dates.length - 1);
    overviewReset.hidden = viewport.window?.start === defaultWindow?.start && viewport.window?.end === defaultWindow?.end;
  }

  function draw() {
    card.latest = viewport.window?.end ?? -1;
    surface.geometry = viewport.window && drawDailyChart(canvas, record.bars, dates, {
      range: viewport.window, forming: record.forming, colors: chartsStyle(), turnover: record.turnover,
      heldScale: gestures.selection?.scales?.get(surface), valueViewport: surface.valueViewport,
    });
    surface.syncValueAxis();
    card.priceAxis.render();
    labels(axes, surface.geometry?.axisTicks ?? [], 'top');
    labels(times, surface.geometry?.timeTicks ?? [], 'left');
    empty.hidden = Boolean(surface.geometry);
    const message = loading ? '正在读取日K…' : '暂未取得日K行情';
    if (empty.textContent !== message) empty.textContent = message;
  }

  function render() {
    draw();
    renderCursor();
  }

  const gestures = createChartGestures({ state: viewport, getCards: () => chart.hidden ? [] : [card],
    getDates: () => dates, hasData: () => dates.length > 0, sessionMinutes: 1, renderCharts: draw, renderCursor });
  chart.append(cardTemplate.querySelector('.range-overlay').cloneNode(true));
  gestures.bind(card);

  async function refresh() {
    let result;
    for (const delay of [0, 1_000, 2_000, 4_000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (document.hidden || !isActive()) return false;
      result = await fetchDailyQuotes(dataBase, [card.axisKey]).catch(() => null);
      if (!result?.pending || result.instruments.length) break;
    }
    loading = false;
    const next = normalizeDailyRecord(result?.instruments.find(item => item?.id === card.axisKey));
    if (next?.bars.length) {
      record = next;
      const nextDates = record.bars.map(bar => bar.date);
      if (dates.length !== nextDates.length || dates.some((date, slot) => date !== nextDates[slot])) {
        gestures.clearSelection(false);
        const oldRange = viewport.window;
        const customRange = oldRange && (oldRange.start !== defaultWindow.start || oldRange.end !== defaultWindow.end);
        const from = nextDates.indexOf(dates[oldRange?.start]);
        const end = nextDates.length - 1;
        const pin = nextDates.indexOf(dates[viewport.pinned]);
        dates = nextDates;
        viewport.baseWindow = { start: 0, end };
        defaultWindow = { start: Math.max(0, end - 89), end };
        viewport.window = customRange && from >= 0 ? { start: from, end: Math.min(end, from + oldRange.end - oldRange.start) } : defaultWindow;
        viewport.pinned = pin >= viewport.window.start && pin <= viewport.window.end ? pin : null;
      }
      card.displayPoints = record.bars.map(bar => ({ price: bar.close }));
      const turnoverLabel = record.turnover === 'amount' ? '成交额' : '成交量';
      canvas.setAttribute('aria-label', `中证全指日K及${turnoverLabel}`);
    } else if (record) record = { ...record, stale: true };
    if (isActive() && gestures.selection?.pointerId == null) render();
    return !record || record.stale;
  }

  const wake = marketPolling(dataBase, refresh, () => 30_000, isActive);
  function setMode(daily) {
    if (daily === !chart.hidden) return;
    marketGestures.clearSelection(false);
    gestures.clearSelection(false);
    chart.hidden = !daily;
    marketCard.chart.hidden = marketComparison.hidden = overviewDetails.hidden = daily;
    overviewReset.textContent = daily ? '恢复区间' : '回到全天';
    updateChartModeToggle(modeToggle, daily);
    renderMarket();
    if (daily) wake();
    else void refreshAverageStock();
  }

  updateChartModeToggle(modeToggle, !chart.hidden);
  modeToggle.hidden = false;
  overview.tabIndex = -1;
  overview.setAttribute('aria-keyshortcuts', 'Enter');
  bindChartModeToggle(modeToggle, setMode);
  overview.addEventListener('click', event => {
    if (event.button === 0 && event.target.matches('.overview-chart canvas')) overview.focus({ preventScroll: true });
  });
  overview.addEventListener('keydown', event => {
    if (event.target !== overview || event.key !== 'Enter' || event.defaultPrevented || event.repeat ||
        event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    setMode(chart.hidden);
  });
  canvas.addEventListener('click', event => {
    const geometry = surface.geometry;
    if (!geometry || event.detail !== 2) return;
    const bounds = canvas.getBoundingClientRect();
    const y = event.clientY - bounds.top;
    if (y < geometry.top || y > geometry.bottom) return;
    const slot = slotAt(bounds.width, event.clientX - bounds.left, viewport.window, geometry);
    viewport.pinned = viewport.pinned == null ? slot : null;
    renderCursor();
  });
  return { get active() { return !chart.hidden; }, canvas, gestures, render, wake,
    reset: () => gestures.setWindow(defaultWindow) };
}

function renderBreadth() {
  const counts = state.market?.breadth;
  const total = counts ? counts.up + counts.flat + counts.down : 0;
  for (const card of limits.querySelectorAll('[data-breadth-count]')) {
    const value = counts?.[card.dataset.breadthCount];
    card.querySelector('strong').textContent = value == null ? '—' : formatCount.format(value);
    card.querySelector('small').textContent = total > 0 ? formatShare.format(value / total) : '—';
  }

  const time = limits.querySelector('[data-breadth-time]');
  time.hidden = !counts?.stamp;
  if (!time.hidden) {
    time.dateTime = counts.stamp.replace(' ', 'T') + '+08:00';
    time.textContent = ' · ' + counts.stamp.slice(11, 16);
  }

  const distribution = limits.querySelector('[data-breadth-distribution]');
  const status = limits.querySelector('[data-breadth-status]');
  const bins = counts?.distribution;
  distribution.hidden = bins?.length !== breadthRanges.length;
  status.hidden = !distribution.hidden;
  if (distribution.hidden) {
    distribution.replaceChildren();
    status.textContent = '涨跌幅分布暂不可用';
    return;
  }
  const peak = Math.max(1, ...bins.flatMap(({ up, down }) => [up, down]));
  distribution.replaceChildren(...bins.map((bin, i) => {
    const row = element('li');
    const range = element('span', breadthRanges[i]);
    range.className = 'breadth-range';
    row.append(range);
    for (const [side, name] of [['up', '上涨'], ['down', '下跌']]) {
      const count = element('span', formatCount.format(bin[side]));
      count.className = `breadth-value breadth-${side}`;
      count.dataset.tone = side;
      const direction = element('span', name);
      direction.className = 'sr-only';
      count.prepend(direction);
      const bar = element('span');
      bar.className = `breadth-bar breadth-${side}`;
      bar.dataset.tone = side;
      bar.style.inlineSize = `${100 * bin[side] / peak}%`;
      bar.setAttribute('aria-hidden', 'true');
      row.append(count, bar);
    }
    return row;
  }));
}

function sortDirection(sort, column) {
  return sort?.column !== column ? 1 : sort.direction > 0 ? -1 : 0;
}

function comparePoolValues(a, b, column, direction) {
  const time = column === 'first' || column === 'last';
  const first = a[column], second = b[column];
  const hasFirst = Number.isFinite(first) && (!time || first > 0);
  const hasSecond = Number.isFinite(second) && (!time || second > 0);
  return hasFirst && hasSecond ? (first - second) * direction : Number(hasSecond) - Number(hasFirst);
}

function renderPoolHead(key, sort) {
  if (poolHead.dataset.limitPool !== key) {
    const head = element('tr');
    for (const [column, label] of poolColumns[key]) {
      const cell = element('th');
      cell.scope = 'col';
      if (column === 'stock') cell.textContent = label;
      else {
        const button = element('button', label);
        button.type = 'button';
        button.dataset.limitSort = column;
        button.dataset.label = label;
        const arrow = element('span', '↑');
        arrow.className = 'pool-sort-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        button.append(arrow);
        cell.append(button);
      }
      head.append(cell);
    }
    poolHead.replaceChildren(head);
    poolHead.dataset.limitPool = key;
  }
  for (const button of poolHead.querySelectorAll('[data-limit-sort]')) {
    const { limitSort: column, label } = button.dataset;
    const direction = sort?.column === column ? sort.direction : 0;
    const natural = !sort && column === 'last';
    const order = direction > 0 ? 'ascending' : direction < 0 || natural ? 'descending' : 'none';
    button.parentElement.setAttribute('aria-sort', order);
    button.dataset.order = String(direction);
    const next = sortDirection(sort, column);
    button.setAttribute('aria-label', `${label}，${next > 0 ? '按正序排序' : next < 0 ? '按倒序排序' : '恢复默认顺序'}`);
    button.title = '依次切换正序、倒序和默认顺序';
  }
}

function renderLimits(countsOnly = false) {
  const data = state.limits;
  for (const button of limits.querySelectorAll('[data-pool]')) {
    const key = button.dataset.pool;
    const pool = data?.pools?.[key];
    const change = pool?.count != null && pool.previous != null ? pool.count - pool.previous : null;
    button.setAttribute('aria-pressed', String(key === state.pool));
    const number = button.querySelector('strong');
    number.textContent = pool?.count ?? '—';
    number.dataset.tone = valueTone(key === 'up' ? 1 : key === 'down' ? -1 : 0);
    button.querySelector('small').textContent = '较昨收 ' + signed(change, 0);
  }
  if (countsOnly) return;
  const key = state.pool;
  const pool = data?.pools?.[key];
  limits.querySelector('[data-pool-heading]').textContent = poolNames[key] + '名单';
  const sort = state.poolSort[key];
  renderPoolHead(key, sort);
  const rows = pool?.rows.slice() ?? [];
  if (key !== 'broken') rows.sort((a, b) => {
    return comparePoolValues(a, b, 'last', -1) || a.code.localeCompare(b.code);
  });
  if (sort) rows.sort((a, b) => comparePoolValues(a, b, sort.column, sort.direction));
  const top = poolList.scrollTop;
  poolBody.replaceChildren(...rows.map(row => {
    const tr = element('tr');
    const stock = element('td', row.name);
    stock.append(element('small', row.code));
    tr.append(stock);
    if (key === 'broken') {
      const change = element('td', Number.isFinite(row.change) ? signed(row.change) + '%' : '—');
      change.dataset.tone = valueTone(row.change);
      tr.append(change);
    } else {
      if (key === 'up') tr.append(element('td', row.streak ?? '—'));
      tr.append(element('td', exchangeTime(row.first)), element('td', exchangeTime(row.last)));
    }
    return tr;
  }));
  poolList.scrollTop = top;
  const time = limits.querySelector('[data-pool-time]');
  time.hidden = !pool?.closed;
  if (!time.hidden) {
    time.dateTime = `${data.date}T15:00:00+08:00`;
    time.textContent = ' · 15:00';
  }
  const status = limits.querySelector('[data-pool-status]');
  status.textContent = data === undefined || (data && !Object.hasOwn(data.pools, key)) ? '正在读取名单' :
    !pool ? '该股池暂无可用数据' :
    !pool.complete ? `名单部分返回 ${rows.length}/${pool.count}` : pool.count === 0 ? '本池 0 只' : '';
  status.hidden = !status.textContent;
}

function smallPlot(canvas, onHover) {
  const root = element('div');
  root.className = 'plot module-plot';
  const axis = element('div');
  axis.className = 'axis-ticks';
  axis.setAttribute('aria-hidden', 'true');
  const time = element('div');
  time.className = 'time-ticks';
  time.setAttribute('aria-hidden', 'true');
  canvas.replaceWith(root);
  root.append(canvas, axis, time);
  let range, dates;
  const updateCursor = attachPlotCursor(canvas, onHover, {
    coalesceMoves: true,
    getRange: () => range,
    timeLabel: slot => (dates.length > 1 ? shortDate(dates[Math.floor(slot / MINUTES)]) + ' ' : '') + minuteLabel(slot),
  });
  const surface = { canvas };
  let current;
  function render() {
    const { series, settings, through } = current;
    range = settings.range ?? fullSession;
    dates = settings.sessionDates ?? [];
    root.toggleAttribute('data-multi', dates.length > 1);
    const geometry = drawSmall(canvas, series, { ...settings, valueViewport: surface.valueViewport });
    surface.geometry = geometry;
    surface.syncValueAxis();
    labels(axis, geometry?.axisTicks ?? [], 'top');
    labels(time, geometry ? geometry.timeTicks ?? fullSessionTicks(canvas.clientWidth, geometry) : [], 'left');
    updateCursor(geometry, through);
  }
  bindValueAxis(surface, render);
  return { root, draw(series, settings, through) {
    current = { series, settings, through };
    render();
  } };
}

const basisModes = { change: '较昨变化', values: '当日基差' };
const basisPicker = basis.querySelector('.basis-rule');
const basisRules = Object.fromEntries([...basisPicker.querySelectorAll('[data-basis-rule]')]
  .map(button => [button.dataset.basisRule, button.querySelector('strong').textContent]));

const basisCards = Object.entries(basisNames).map(([code, name]) => {
  const card = element('article');
  const heading = element('header');
  heading.className = 'basis-card-heading';
  const title = element('h3');
  const contractName = element('strong', code);
  contractName.className = 'basis-contract';
  const flag = element('small');
  flag.className = 'basis-flag';
  title.append(contractName, ' ', element('span', name), flag);
  const quote = element('div');
  quote.className = 'basis-quote';
  const quoteLabel = element('span', '基差');
  quoteLabel.className = 'sr-only';
  const points = element('span');
  const rate = element('span');
  quote.append(quoteLabel, points, rate);
  heading.append(title, quote);
  const stats = element('dl');
  stats.className = 'basis-card-details';
  const notice = element('small');
  notice.className = 'module-status';
  notice.hidden = true;
  const canvas = element('canvas');
  canvas.setAttribute('role', 'img');
  const dot = element('span');
  dot.className = 'basis-spot-dot';
  dot.hidden = true;
  dot.setAttribute('aria-hidden', 'true');
  const [change, future, spot] = ['较昨', '期', '现'].map(label => {
    const item = element('div');
    const value = element('dd');
    item.append(element('dt', label + ' '), value);
    stats.append(item);
    return value;
  });
  const entry = { code, title, contractName, flag, quote, points, rate, change, future, spot, canvas, notice };
  entry.chart = smallPlot(canvas, (pointer, geometry) => {
    renderBasisValues(entry, pointer?.slot);
    const mark = pointer && geometry?.spotPoint?.(pointer.slot);
    dot.hidden = !mark;
    if (mark) {
      dot.style.left = mark.x + 'px';
      dot.style.top = mark.y + 'px';
    }
  });
  entry.chart.root.append(dot);
  card.append(heading, stats, notice, entry.chart.root);
  basis.querySelector('[data-basis-cards]').append(card);
  return entry;
});

function renderBasisValues(card, pointerSlot) {
  const sessions = card.view.sessions;
  const day = pointerSlot == null ? sessions.length - 1 : Math.floor(pointerSlot / MINUTES);
  const { row } = sessions[day];
  const slot = pointerSlot == null ? latestSlot(row?.values) : pointerSlot % MINUTES;
  if (card.readoutView === card.view && card.readoutSlot === pointerSlot) return;
  card.readoutView = card.view;
  card.readoutSlot = pointerSlot;
  card.contractName.textContent = row?.contract ?? card.code;
  card.flag.hidden = !row || row.confirmed;
  card.flag.textContent = row?.pendingMinutes ? '换月 ' + row.pendingMinutes + '/3' :
    state.basisRule === 'near' ? '行情未齐' : '主力待确认';
  const current = row?.values?.[slot];
  const cash = row?.cash?.[slot];
  const percent = Number.isFinite(current) && cash > 0 ? current / cash * 100 : null;
  card.quote.dataset.tone = valueTone(current);
  card.points.textContent = signed(current);
  card.rate.hidden = !Number.isFinite(percent);
  card.rate.textContent = card.rate.hidden ? '' : signed(percent) + '%';
  card.change.textContent = signed(row?.change?.[slot]);
  card.change.parentElement.title = '同合约前收基差 ' + signed(row?.previous);
  card.change.dataset.tone = valueTone(row?.change?.[slot]);
  card.future.textContent = num(row?.futures?.[slot]);
  const overlay = state.basisOverlay && Number.isFinite(cash);
  const move = overlay ? card.view.spotReturns[day * MINUTES + slot] : null;
  card.spot.classList.toggle('basis-spot', overlay);
  card.spot.textContent = num(cash) + (Number.isFinite(move) ? ' ' + signed(move) + '%' : '');
}

function renderBasisTime(data) {
  const stamp = basis.querySelector('[data-basis-time]');
  const rows = Object.keys(basisNames).map(code => data?.products?.[code]);
  const slots = rows.map(row => latestSlot(row?.values)).filter(slot => slot >= 0);
  stamp.hidden = !slots.length;
  if (stamp.hidden) return;
  const first = Math.min(...slots), last = Math.max(...slots);
  const range = first === last ? minuteLabel(last) : minuteLabel(first) + '–' + minuteLabel(last);
  const status = slots.length < rows.length ? ' 部分缺报' : first !== last ? ' 部分延迟' :
    last === MINUTES - 1 ? (rows.every(row => row.close?.source) ? ' 收盘' : ' 收盘待确认') : '';
  stamp.textContent = shortDate(data.date) + ' ' + range + status;
}

async function loadBasisHistory() {
  const current = state.basis.volume;
  if (!current || state.basisDays === 1) return;
  const saved = state.basisHistory;
  const sameDay = saved?.date === current.date;
  if (sameDay && (saved.loading || saved.until > Date.now())) return;
  clearTimeout(saved?.timer);
  // Regular polls and the history timer share the same retry count.
  const history = { date: current.date, loading: true, sessions: sameDay ? saved.sessions : [],
    retries: sameDay ? saved.retries + 1 : 0 };
  state.basisHistory = history;
  const result = await fetchMetric('basis-history', current.date, current.previousDate);
  if (state.basisHistory !== history || state.basis.volume?.date !== current.date) return;
  history.loading = false;
  if (result?.date === current.date && Array.isArray(result.sessions) && result.sessions.length &&
      result.sessions.length <= 4 && (!current.previousDate || result.sessions.at(-1).date === current.previousDate) &&
      result.sessions.every((row, i) => row.date < current.date && (!i || row.date > result.sessions[i - 1].date))) {
    const savedByDay = new Map(history.sessions.map(day => [day.date, day]));
    history.sessions = result.sessions.map(snapshot => {
      const savedDay = savedByDay.get(snapshot.date);
      const day = { date: snapshot.date };
      for (const rule of Object.keys(basisRules)) {
        day[rule] = mergeBasisSnapshots(savedDay?.[rule], basisForRule(snapshot, rule));
      }
      return day;
    });
  }
  const complete = history.sessions.length === 4 && history.sessions.every(day => Object.keys(basisRules).every(rule =>
    Object.keys(basisNames).every(code => {
      const row = day[rule]?.products?.[code];
      return row?.confirmed && row.close?.source && row.previousCash > 0 && Number.isFinite(row.previous) && !hasBasisMinuteGaps(row);
    })));
  // The origin keeps partial histories for 12 seconds. Back off after a miss
  // and keep the same three-attempt limit while the market is closed.
  const retryDelay = [15_000, 30_000, 60_000][history.retries];
  history.until = complete ? Infinity : Date.now() + (retryDelay ?? 120_000);
  // Closed-session polling may already be asleep when the user opens a multi-day chart.
  if (!complete && retryDelay) {
    history.timer = setTimeout(() => {
      if (state.basisHistory !== history || state.basis.volume?.date !== history.date ||
          document.hidden || !active('basis') || state.basisDays === 1) return;
      loadBasisHistory();
    }, retryDelay);
  }
  if (state.basisDays > 1 && active('basis')) renderBasis();
}

let deliveryTimer;
function renderDelivery() {
  const delivery = state.basis[state.basisRule]?.delivery;
  const notice = basis.querySelector('[data-basis-delivery]');
  const now = Date.now() + 8 * 3600_000;
  const today = new Date(now).toISOString().slice(0, 10);
  notice.textContent = basisDeliveryLabel(delivery, today);
  notice.hidden = !notice.textContent;
  // Closed sessions can sleep through midnight. Advance the calendar without a quote request.
  clearTimeout(deliveryTimer);
  if (delivery?.expiry >= today) deliveryTimer = setTimeout(renderDelivery, 86400000 - now % 86400000);
}

function renderBasis() {
  const data = state.basis[state.basisRule];
  const rule = basisRules[state.basisRule];
  basisPicker.querySelector('[data-rule-label]').textContent = rule;
  for (const button of basisPicker.querySelectorAll('[data-basis-rule]')) {
    button.setAttribute('aria-pressed', String(button.dataset.basisRule === state.basisRule));
  }
  renderDelivery();
  renderBasisTime(data);
  const mode = state.basisMode;
  const days = state.basisDays;
  for (const button of basis.querySelectorAll('[data-basis-days]')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.basisDays) === days));
  }
  basis.querySelector('[data-basis-overlay]').setAttribute('aria-pressed', String(state.basisOverlay));
  const history = data && state.basisHistory?.date === data.date ? state.basisHistory : null;
  const snapshots = days > 1 && history ?
    history.sessions.slice(1 - days).map(day => day[state.basisRule]) : [];
  snapshots.push(data);
  const sessionDates = snapshots.map(snapshot => snapshot?.date);
  const range = { start: 0, end: snapshots.length * MINUTES - 1 };
  for (const button of basis.querySelectorAll('[data-basis-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.basisMode === mode));
  }
  let ready = false, missing = false, missingSpot = false;
  const colors = chartsStyle();
  for (const card of basisCards) {
    const row = data?.products?.[card.code];
    card.view = basisWindow(snapshots, card.code, mode, state.basisOverlay);
    const { values, spotReturns, field, fallback } = card.view;
    missing ||= card.view.missing;
    missingSpot ||= card.view.missingSpot;
    let reason = row?.from && row.from + ' → ' + row.contract;
    if (row && !row.confirmed) {
      if (row.pendingMinutes) reason = row.leader + ' 连续领先 ' + row.pendingMinutes + '/3 分钟';
      else if (row.held) reason = '行情未齐，沿用原合约';
      else reason = row.contract && state.basisRule !== 'near' ? '已知领先，待确认' : '行情待确认';
    }
    card.title.title = [rule, row?.contract, reason,
      row?.expiry && (row.estimated ? '预计交割 ' : '交割日 ') + row.expiry].filter(Boolean).join(' · ');
    const notices = [];
    if (fallback) notices.push('显示当日基差（前收暂缺）');
    if (row?.contract && hasBasisMinuteGaps(row)) {
      const intraday = (row.close ? row.values.slice(0, -1) : row.values).some(Number.isFinite);
      notices.push(intraday ? '分时有缺档' : row.close?.source ? '分时暂缺，仅显示收盘' : '分时暂缺');
    }
    card.notice.textContent = notices.join(' · ');
    card.notice.hidden = notices.length === 0;
    if (values.some(Number.isFinite)) ready = true;
    const overlay = spotReturns.some(Number.isFinite);
    card.canvas.setAttribute('aria-label', [row?.contract ?? card.code, rule, basisModes[field],
      snapshots.length + '日', overlay && '叠加现货指数涨跌幅'].filter(Boolean).join(' '));
    card.chart.draw([{ values, opacity: overlay ? .8 : 1 }], { bars: true, colors, sessionDates, range, spotReturns,
      axisContext: [data?.date, row?.contract, field, state.basisRule, snapshots.length, overlay].join(':'),
      symmetry: field === 'change' || overlay ? Math.max(1, ...values.filter(Number.isFinite).map(Math.abs)) : undefined },
    (snapshots.length - 1) * MINUTES + Math.max(latestSlot(row?.cash), latestSlot(row?.futures)));
  }
  const status = basis.querySelector('[data-basis-status]');
  const notes = [];
  if (data === undefined) notes.push('正在读取基差');
  else if (!ready) notes.push('暂无' + basisModes[mode] + '数据');
  if (days > snapshots.length && data) notes.push(history?.loading ? '正在读取历史分时' :
    '历史数据不足，仅显示 ' + snapshots.length + ' 个交易日');
  if (missing) {
    const historical = snapshots.slice(0, -1);
    const codes = Object.keys(basisNames);
    const unselected = codes.filter(code => historical.some(day => !day?.products?.[code]?.contract));
    const noClose = codes.filter(code => mode === 'change' && snapshots.some(day => {
      const row = day?.products?.[code];
      return row?.contract && !Number.isFinite(row.previous);
    }));
    const noMinutes = codes.filter(code => historical.some(day => {
      const row = day?.products?.[code];
      return row?.contract && (row.values?.length !== MINUTES || hasBasisMinuteGaps(row));
    }));
    if (unselected.length) notes.push(unselected.join('、') + ' 部分日期的' + rule + '待确认，已留空');
    if (noClose.length) notes.push(noClose.join('、') + ' 部分日期缺少同合约昨收，较昨变化已留空');
    if (noMinutes.length) notes.push(noMinutes.join('、') + ' 部分日期缺少分时，已留空');
  }
  if (missingSpot) notes.push('部分指数缺少昨收，未叠加');
  status.textContent = notes.join(' · ');
  status.hidden = !notes.length;
}

const flowCharts = [...flows.querySelectorAll('[data-flow-side]')].map(pane => {
  const entry = { pane, ranked: [], denomination: '' };
  const readout = pane.querySelector('[data-flow-hover]');
  entry.chart = smallPlot(pane.querySelector('canvas'), (pointer, geometry) => {
    const board = pointer && entry.ranked.filter(item => Number.isFinite(item.values[pointer.slot]))
      .sort((a, b) => Math.abs(geometry.y(a.values[pointer.slot]) - pointer.y) -
        Math.abs(geometry.y(b.values[pointer.slot]) - pointer.y))[0];
    readout.hidden = !board;
    if (board) readout.textContent = board.name + ' ' +
      signed(board.values[pointer.slot], state.normalized ? 3 : 2) + entry.denomination;
  });
  return entry;
});

function flowSeries(board, slot) {
  const values = board[state.metric] ?? [];
  const scale = state.normalized ? (board.priorCap > 0 ? 1000 / board.priorCap : null) : 1e-8;
  return Array.from({ length: Math.min(values.length, slot + 1) }, (_, index) => {
    const current = values[index];
    const prior = values[index - 1];
    if (scale == null || !Number.isFinite(current)) return null;
    if (state.window === 'total') return current * scale;
    return Number.isFinite(prior) ? (current - prior) * scale : null;
  });
}

function flowData() {
  return state.showingSample ? state.sample : state.flow;
}

function flowSlots(data) {
  const slots = new Set();
  for (const board of data?.boards ?? []) {
    for (const field of [board.main, board.active]) field?.forEach((value, slot) => {
      if (Number.isFinite(value)) slots.add(slot);
    });
  }
  return { first: slots.size ? Math.min(...slots) : -1, last: slots.size ? Math.max(...slots) : -1, count: slots.size };
}

function stopPlayback() {
  if (playback == null) return;
  clearInterval(playback);
  playback = null;
}

function renderFlows() {
  const data = flowData();
  const complete = data?.boards ?? [];
  const { first, last: timeRange, count } = flowSlots(data);
  const slot = Math.min(state.slot ?? timeRange, timeRange);
  minuteField.disabled = timeRange < 0;
  minuteField.max = Math.max(0, timeRange);
  minuteField.value = Math.max(0, slot);
  byId('flow-time').textContent = slot < 0 ? '—' : minuteLabel(slot);
  flows.querySelector('[data-flow-latest]').disabled = state.slot == null;
  const playButton = flows.querySelector('[data-flow-play]');
  playButton.disabled = timeRange <= first;
  playButton.setAttribute('aria-pressed', String(playback != null));
  playButton.textContent = playback == null ? '播放' : '暂停';
  for (const button of flows.querySelectorAll('[data-flow-scope],[data-flow-metric],[data-flow-window]')) {
    const { flowScope, flowMetric, flowWindow } = button.dataset;
    button.setAttribute('aria-pressed', String(flowScope ? state.scope === flowScope : flowMetric ?
      state.metric === flowMetric : state.window === flowWindow));
  }
  const sampleToggle = flows.querySelector('[data-flow-sample]');
  sampleToggle.hidden = state.scope !== 'industry' || !(state.sample || state.flow?.sampleAvailable);
  sampleToggle.textContent = state.showingSample ? '返回在线榜单' : '查看分时样本';
  const series = complete.map(board => ({ ...board, values: flowSeries(board, slot) }));
  const available = series.filter(board => Number.isFinite(board.values[slot]));
  let symmetry;
  if (state.window === 'minute' && data?.date) {
    const key = [data.date, state.scope, state.metric, state.normalized, state.showingSample].join(':');
    symmetry = complete.reduce((maximum, board) =>
      Math.max(maximum, ...flowSeries(board, timeRange).filter(Number.isFinite).map(Math.abs)),
    flowAxisPeaks.get(key) ?? (state.normalized ? .001 : .01));
    flowAxisPeaks.set(key, symmetry);
  }
  const denomination = state.normalized ? '‰' : '亿';
  for (const entry of flowCharts) {
    const { pane, chart } = entry;
    const side = pane.dataset.flowSide;
    const direction = side === 'high' ? 1 : -1;
    const ranked = available.filter(board => board.values[slot] * direction > 0)
      .sort((a, b) => (b.values[slot] - a.values[slot]) * direction || a.code.localeCompare(b.code)).slice(0, 10);
    if (!ranked.some(board => board.code === flowHighlights.get(side))) flowHighlights.delete(side);
    const highlighted = flowHighlights.get(side);
    const lines = ranked.map((board, index) => ({
      values: board.values, color: lineColors[index], emphasized: board.code === highlighted,
      opacity: highlighted && highlighted !== board.code ? .22 : 1,
    }));
    pane.querySelector('[data-flow-empty]').hidden = ranked.length > 0;
    pane.querySelector('ol').replaceChildren(...ranked.map((board, index) => {
      const entry = element('li');
      const button = element('button');
      button.type = 'button';
      button.dataset.flowBoard = board.code;
      button.setAttribute('aria-pressed', String(board.code === highlighted));
      const name = element('span', board.name);
      name.style.color = lineColors[index];
      const rank = element('span', String(index + 1));
      rank.className = 'flow-rank';
      button.append(rank, name, numberLabel(signed(board.values[slot], state.normalized ? 3 : 2) + denomination, board.values[slot]));
      entry.append(button);
      return entry;
    }));
    entry.ranked = ranked;
    entry.denomination = denomination;
    chart.draw(lines, { symmetry, cursor: state.slot == null ? null : slot,
      axisContext: [data?.date, state.scope, state.metric, state.window, state.normalized, state.showingSample].join(':'),
      unit: denomination, decimals: state.normalized ? 3 : 1 }, slot);
  }
  flows.querySelector('[data-flow-source]').textContent = data?.sample ? '东方财富 · 超大单 · 历史样本' : '通达信 · ELTDX · 超大单';
  const prefix = data?.sample ? '已验证样本 · ' + shortDate(data.date) + ' · 基础化工' :
    data?.stale && data.boards.length ? '已保存快照 · ' + shortDate(data.date) + ' · 在线更新暂缺' :
    data?.boards?.length ? (first === timeRange && timeRange === MINUTES - 1 ? '收盘快照' : '累计快照') +
      ' · ' + shortDate(data.date) + (data.observedAt ? ' · 取数于 ' + data.observedAt.slice(11, 16) : '') :
    data === undefined || data?.loading ? '正在读取板块数据' : '暂无可用在线快照';
  const coverage = data?.total && slot >= 0 ? ' · 已采 ' + count + '/' + MINUTES + ' 分钟 · 所选时刻 ' +
    available.length + '/' + data.total + ' 个板块' : '';
  const detail = state.metric === 'active' && data?.sample ? ' · 该样本只有主力数据' :
    state.normalized && !available.length ? ' · 所选时刻缺少同源昨收总市值或行情' :
    state.window === 'minute' && !available.length ? ' · 所选时刻缺少相邻分钟' :
    slot >= 0 && !available.length ? ' · 所选时刻无记录' : '';
  flows.querySelector('[data-flow-status]').textContent = prefix + coverage + detail +
    (data?.persistFailed ? ' · 分钟记录暂无法保存' : '');
}

function dateContext() {
  const date = state.market?.date || watchlist.dataset.date || new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  return [date, state.market?.previousDate];
}

function mergeOverview(fallback, current) {
  if (!fallback || !current || fallback.date !== current.date) {
    return fallback && (!current || fallback.date > current.date) ? fallback : current;
  }
  const numeric = (old = [], fresh = []) => Array.from({ length: Math.max(old.length, fresh.length) },
    (_, slot) => fresh[slot] ?? old[slot] ?? null);
  const previousDate = current.previousDate ?? fallback.previousDate;
  const sameReference = current.previousClose == null || fallback.previousClose == null ||
    current.previousClose === fallback.previousClose;
  const keepPrevious = !current.previousDate || current.previousDate === fallback.previousDate;
  const breadth = current.breadth?.stamp >= (fallback.breadth?.stamp ?? '') ? current.breadth : fallback.breadth;
  return { ...current, previousDate, previousClose: current.previousClose ?? fallback.previousClose, breadth,
    prices: sameReference ? numeric(fallback.prices, current.prices) : current.prices,
    opens: sameReference ? numeric(fallback.opens, current.opens) : current.opens,
    averages: sameReference ? numeric(fallback.averages, current.averages) : current.averages,
    amounts: numeric(fallback.amounts, current.amounts),
    previousAmounts: keepPrevious ? numeric(fallback.previousAmounts, current.previousAmounts) : current.previousAmounts };
}

async function refreshFlow() {
  if (state.view !== 'flows' || state.showingSample) return;
  const request = ++state.flowRequest;
  const [date, previousDate] = dateContext();
  const data = await fetchMetric(state.scope, date, previousDate);
  if (request !== state.flowRequest || date !== dateContext()[0] || state.view !== 'flows') return;
  if (data?.date === date || state.flow?.date !== date) state.flow = data;
  else if (!data) state.flow = { ...state.flow, stale: true };
  renderFlows();
}

function active(view) {
  return state.view === 'all' || state.view === view;
}

async function refreshLimits(date) {
  if (!active('overview') || document.hidden) return;
  await Promise.all(Object.keys(poolNames).map(async key => {
    if (state.limits?.date === date && state.limits?.pools[key]?.closed) return;
    const result = await fetchMetric('limits', date, undefined, key);
    if (!active('overview') || document.hidden) return;
    const resultDate = result?.date ?? date;
    const knownDate = state.market?.date || watchlist.dataset.date || state.limits?.date;
    if (!resultDate || (knownDate && resultDate < knownDate) || (state.limits?.date && resultDate < state.limits.date)) return;
    const changedDate = state.limits?.date !== resultDate;
    if (changedDate) state.limits = { date: resultDate, pools: {} };
    const current = result?.pools?.[key];
    const saved = state.limits.pools[key];
    if (!saved?.closed && (current?.complete || !saved?.complete)) state.limits.pools[key] = current ?? null;
    if (result) showBoardDate(resultDate);
    renderLimits(!changedDate && state.pool !== key);
  }));
  if (state.limits === undefined && active('overview') && !document.hidden) {
    state.limits = null;
    renderLimits();
  }
}

function refreshOverseas(explicit = false) {
  if (!active('overseas') || document.hidden) return;
  const open = Object.values(foreignMarketWindows(Date.now())).some(Boolean);
  if (explicit || open || wasForeignOpen !== open) {
    overseas.refresh(undefined, () => active('overseas') && !document.hidden);
  }
  wasForeignOpen = open;
}

function showCurrentMarket(data) {
  if (state.market || document.hidden || !active('overview') || marketGestures.selection?.pointerId != null) return;
  const model = marketModel(data);
  if (!model) return;
  state.market = data;
  state.marketModel = model;
  showBoardDate(data.date);
  renderMarket();
}

// The dated index read is shared with the watchlist and overview. Its trading
// dates are sufficient for basis, which does not need turnover, breadth or history.
function startBasisRead() {
  let request;
  let resolved = false;
  function load(date, previousDate, deadline = Infinity) {
    const current = { date, previousDate };
    request = current;
    current.done = fetchMetric('basis', date, previousDate).then(result => {
      if (request !== current) return;
      const known = state.market?.date || watchlist.dataset.date;
      if (!active('basis') || document.hidden || state.basis.volume?.date > date ||
          (result && result.date !== date) || (resolved && date !== dateContext()[0]) ||
          (!resolved && (!result || deadline <= Date.now() || (known && date !== known) ||
            result.previousDate !== previousDate))) {
        request = null;
        return;
      }
      if (!result && state.basis[state.basisRule]?.date === date) return;
      for (const rule of Object.keys(basisRules)) {
        state.basis[rule] = mergeBasisSnapshots(state.basis[rule], basisForRule(result, rule));
      }
      loadBasisHistory();
      showBoardDate(result?.date);
      renderBasis();
    });
    return current.done;
  }
  if (active('basis') && browserQuotes) {
    void Promise.all([browserQuotes.calendar(), readMarketSchedule(dataBase)]).then(([calendar, schedule]) => {
      if (resolved || !active('basis') || document.hidden || !calendar?.previousDate ||
          !schedule || schedule.nextAt <= Date.now()) return;
      const date = schedule.phase === 'closed' ? schedule.lastClosedDate :
        new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const known = state.market?.date || watchlist.dataset.date;
      if (date !== calendar.date || (known && known !== date)) return;
      return load(date, calendar.previousDate, schedule.nextAt);
    }).catch(() => { /* The normal dated read remains available. */ });
  }
  return (date, previousDate) => {
    resolved = true;
    if (!date || !active('basis') || document.hidden) { request = null; return; }
    if (request?.date === date && (!previousDate || previousDate === request.previousDate)) return request.done;
    return load(date, previousDate);
  };
}

async function refreshDomestic() {
  if (document.hidden || state.view === 'watchlist') return;
  if (!active('overview') && !active('basis')) return;
  const limitDate = state.market?.date || watchlist.dataset.date || state.limits?.date;
  const finishBasis = startBasisRead();
  const limitRequest = refreshLimits(limitDate);
  let earlyAverage;
  const direct = active('overview') ? await browserQuotes?.overview(current => {
    // Read the visible average price alongside the historical reference check.
    // Application still requires the final session and its verified previous date.
    if (!state.market && averageStockVisible() && !averageStockRequest) {
      earlyAverage = { date: current.date, read: readAverageStock(current.date).catch(() => null) };
    }
    showCurrentMarket(current);
  }).catch(() => null) : null;
  const fallback = direct?.complete ? null : await fetchMetric('market');
  const data = direct ? mergeOverview(fallback, direct.data) : fallback;
  if (document.hidden) {
    finishBasis();
    return;
  }
  state.marketUpstreamUnavailable = !data || Boolean(direct && !direct.complete && fallback?.date !== direct.data.date);
  if (data && (!state.market || data.date >= state.market.date)) {
    if (state.market?.date !== data.date && marketGestures.selection?.pointerId == null) {
      marketGestures.clearSelection(false);
      marketWindow.baseWindow = marketWindow.window = fullSession;
      marketWindow.pinned = null;
    }
    state.market = browserQuotes ? mergeOverview(state.market, data) : data;
    showBoardDate(data.date);
    try { state.marketModel = marketModel(state.market); } catch { state.marketModel = null; }
  }
  const [date, previousDate] = dateContext();
  if (active('overview')) {
    renderBreadth();
    if (data?.date === state.market?.date && state.marketModel) {
      observePriceAlerts(marketCard.axisKey, marketCard.axisName, { date: data.date, through: latestSlot(data.prices), offset: 0,
        points: state.marketModel, averages: data.averages ?? [], source: '腾讯行情' });
    } else if (!data || !state.marketModel) resetPriceAlertQuotes([marketCard.axisKey]);
    if (marketGestures.selection?.pointerId == null) renderMarket();
  }
  await Promise.all([
    refreshAverageStock(earlyAverage),
    limitRequest.then(() => {
      if (data?.date && data.date !== limitDate && state.limits?.date !== data.date) return refreshLimits(data.date);
    }),
    finishBasis(date, previousDate),
  ]);
  const afterClose = new Date(Date.now() + 8 * 3600_000).toISOString().slice(11, 16) >= '15:05';
  return state.marketUpstreamUnavailable || active('overview') && Object.keys(poolNames).some(key => {
    const pool = state.limits?.date === date && state.limits.pools[key];
    return !pool?.complete || afterClose && !pool.closed;
  }) || active('basis') && Object.keys(basisNames).some(key => {
    const snapshot = state.basis[state.basisRule];
    const row = snapshot?.date === date && snapshot.products?.[key];
    return !row?.confirmed || hasBasisMinuteGaps(row) || !Number.isFinite(row.previous) || Boolean(row.close && !row.close.source);
  });
}

function renderActiveView() {
  if (active('overview')) renderMarket();
  if (active('basis')) renderBasis();
  if (active('overseas')) overseas.render();
}

function bindModuleExpansion() {
  const original = cardTemplate.querySelector('[data-expand]');
  const modules = [
    ['overview', '中证全指', overview.querySelector('.overview-head'), overview.querySelector('.overview-quote')],
    ['overseas', '外盘联动', byId('market-overseas').querySelector('.overseas-head'), byId('market-overseas').querySelector('.overseas-quotes')],
  ].map(([key, name, head, title]) => {
    const button = original.cloneNode(true);
    button.removeAttribute('data-expand');
    button.classList.add('module-expand');
    button.dataset.moduleExpand = key;
    head.append(button);
    return { key, name, button, title };
  });

  function set(key) {
    if (key) summary.dataset.expanded = key;
    else delete summary.dataset.expanded;
    for (const module of modules) {
      const selected = module.key === key;
      const label = `${selected ? '还原' : '放大'}${module.name}图表`;
      module.button.setAttribute('aria-pressed', String(selected));
      module.button.setAttribute('aria-label', label);
      module.button.title = label;
    }
  }

  for (const module of modules) {
    const toggle = () => set(summary.dataset.expanded === module.key ? null : module.key);
    module.button.addEventListener('click', toggle);
    module.title.addEventListener('dblclick', event => {
      if (event.target.closest('.average-alert-control')) return;
      toggle();
    });
  }
  set(null);
  return set;
}

function openNavigation() {
  const navigation = byId('board-tabs');
  const tabs = [...navigation.querySelectorAll('[data-board-view]')];
  function applyLocation() {
    const fragment = location.hash.slice(1);
    const tab = tabs.find(button => button.dataset.boardView === fragment || button.getAttribute('aria-controls') === fragment) ?? tabs[0];
    const view = mobile.matches ? tab.dataset.boardView : 'all';
    if (state.view === view) return;
    if (view !== 'all' && summary.dataset.expanded !== view) setModuleExpansion(null);
    if (view !== 'all' && view !== 'overview') {
      marketGestures.clearSelection(false);
      overviewDaily?.gestures.clearSelection(false);
      resetPriceAlertQuotes([marketCard.axisKey]);
    }
    state.view = view;
    for (const button of tabs) {
      const panel = byId(button.getAttribute('aria-controls'));
      const selected = button === tab;
      panel.hidden = !active(button.dataset.boardView);
      if (panel.hidden && panel.contains(document.activeElement)) tab.focus();
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    limits.hidden = !active('overview');
    summary.hidden = !active('overview') && !active('overseas');
    window.dispatchEvent(new CustomEvent('onechart-board-view', { detail: view }));
    renderActiveView();
    wakeDomestic();
    overviewDaily?.wake();
    refreshOverseas(true);
  }
  function navigate(tab) {
    const hash = '#' + tab.dataset.boardView;
    if (location.hash !== hash) history.pushState(null, '', hash);
    applyLocation();
  }
  navigation.addEventListener('click', event => {
    const tab = event.target.closest('[data-board-view]');
    if (tab) navigate(tab);
  });
  navigation.addEventListener('keydown', event => {
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length :
      event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length :
      event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    tabs[next].focus();
    navigate(tabs[next]);
  });
  window.addEventListener('popstate', applyLocation);
  window.addEventListener('hashchange', applyLocation);
  mobile.addEventListener('change', applyLocation);
  navigation.hidden = false;
  applyLocation();
}

function openMetrics() {
  overseas = bindOverseasMarket({ root: byId('market-overseas'), template: cardTemplate, fetchMetric, dataBase,
    attachCursor: attachPlotCursor, labels });
  setModuleExpansion = bindModuleExpansion();
  if (document.body.hasAttribute('data-daily-quotes')) overviewDaily = bindOverviewDailyChart();
  if (document.body.hasAttribute('data-average-stock')) {
    averageStockToggle.hidden = false;
    setAverageStock(chartSettings.showAveragePrice);
    averageStockToggle.addEventListener('click', () => {
      const enabled = !showsAverageStock();
      setAverageStock(enabled);
      marketGestures.clearSelection(false);
      renderMarket();
      if (enabled) void refreshAverageStock();
    });
  }
  window.addEventListener('onechart-chart-settings', ({ detail }) => {
    if ('showAveragePrice' in detail) {
      setAverageStock(detail.showAveragePrice);
      if (detail.showAveragePrice) void refreshAverageStock();
    }
    if (active('overview') && !overviewDaily?.active) renderMarket();
    if (active('overseas') && 'turnoverOpacity' in detail) overseas.render();
  });
  const resize = new ResizeObserver(() => {
    const gestures = overviewDaily?.active ? overviewDaily.gestures : marketGestures;
    if (gestures.selection && gestures.selection.width !== gestures.selection.card.chart.clientWidth) {
      gestures.clearSelection(false);
    }
    renderActiveView();
  });
  resize.observe(marketCanvas);
  if (overviewDaily) resize.observe(overviewDaily.canvas);
  for (const canvas of document.querySelectorAll('.basis-cards canvas')) resize.observe(canvas);
  new MutationObserver(renderActiveView)
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  overviewReset.addEventListener('click', () => {
    if (overviewDaily?.active) overviewDaily.reset();
    else marketGestures.setWindow(fullSession);
  });
  marketCanvas.addEventListener('click', event => {
    const geometry = marketSurface.geometry;
    if (!geometry?.labelAt) return;
    const bounds = marketCanvas.getBoundingClientRect();
    const y = event.clientY - bounds.top;
    const slot = slotAt(bounds.width, event.clientX - bounds.left, marketWindow.window, geometry);
    if (slot == null || slot > marketLatest() || y < geometry.top || y > bounds.height) return;
    marketWindow.pinned = marketWindow.pinned === slot ? null : slot;
    renderMarketCursor();
  });
  function closeBasisPicker() {
    basisPicker.open = false;
    basisPicker.querySelector('summary').focus({ preventScroll: true });
  }
  document.addEventListener('click', event => {
    if (basisPicker.open && !basisPicker.contains(event.target)) basisPicker.open = false;
  });
  basisPicker.addEventListener('keydown', event => {
    if (event.key === 'Escape' && basisPicker.open) closeBasisPicker();
  });
  basisPicker.addEventListener('focusout', event => {
    if (event.relatedTarget && !basisPicker.contains(event.relatedTarget)) basisPicker.open = false;
  });
  basis.addEventListener('click', event => {
    const days = event.target.closest('[data-basis-days]')?.dataset.basisDays;
    if (days) {
      state.basisDays = Number(days);
      loadBasisHistory();
      renderBasis();
      return;
    }
    if (event.target.closest('[data-basis-overlay]')) {
      state.basisOverlay = !state.basisOverlay;
      renderBasis();
      return;
    }
    const rule = event.target.closest('[data-basis-rule]')?.dataset.basisRule;
    if (rule) {
      state.basisRule = rule;
      closeBasisPicker();
      renderBasis();
      return;
    }
    const mode = event.target.closest('[data-basis-mode]')?.dataset.basisMode;
    if (!mode || mode === state.basisMode) return;
    state.basisMode = mode;
    renderBasis();
  });
  limits.addEventListener('click', event => {
    const button = event.target.closest('[data-pool]');
    if (button && state.pool !== button.dataset.pool) {
      state.pool = button.dataset.pool;
      poolList.scrollTop = 0;
      renderLimits();
    }
    const column = event.target.closest('[data-limit-sort]')?.dataset.limitSort;
    if (column) {
      const direction = sortDirection(state.poolSort[state.pool], column);
      state.poolSort[state.pool] = direction ? { column, direction } : null;
      poolList.scrollTop = 0;
      renderLimits();
    }
  });
  flows.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const { flowScope, flowMetric, flowWindow, flowBoard } = button.dataset;
    if (flowScope && flowScope !== state.scope) {
      stopPlayback();
      state.scope = flowScope;
      state.flow = undefined;
      state.slot = null;
      flowHighlights.clear();
      state.showingSample = false;
      refreshFlow();
    }
    if (flowMetric) state.metric = flowMetric;
    if (flowWindow) state.window = flowWindow;
    if (flowBoard) {
      const side = button.closest('[data-flow-side]').dataset.flowSide;
      if (flowHighlights.get(side) === flowBoard) flowHighlights.delete(side);
      else flowHighlights.set(side, flowBoard);
    }
    if (button.hasAttribute('data-flow-latest')) { stopPlayback(); state.slot = null; }
    if (button.hasAttribute('data-flow-play')) {
      if (playback != null) stopPlayback();
      else {
        const { first, last } = flowSlots(flowData());
        if (first >= 0 && first < last) {
          if (state.slot == null || state.slot < first || state.slot >= last) state.slot = first;
          playback = setInterval(() => {
            state.slot += 1;
            if (state.slot >= flowSlots(flowData()).last) stopPlayback();
            renderFlows();
          }, 250);
        }
      }
    }
    if (button.hasAttribute('data-flow-sample')) {
      stopPlayback();
      state.showingSample = !state.showingSample;
      state.slot = null;
      flowHighlights.clear();
      if (state.showingSample && !state.sample) state.sample = await fetchMetric('flow-sample');
      if (!state.showingSample) refreshFlow();
    }
    renderFlows();
  });
  flows.querySelector('[data-flow-normalized]').addEventListener('change', event => {
    state.normalized = event.target.checked;
    renderFlows();
  });
  minuteField.addEventListener('input', () => { stopPlayback(); state.slot = Number(minuteField.value); renderFlows(); });
  wakeDomestic = marketPolling(dataBase, refreshDomestic, () => 30_000, () => active('overview') || active('basis'));
  openNavigation();
  window.setInterval(refreshOverseas, 30_000);
  document.addEventListener('visibilitychange', () => refreshOverseas(true));
}

if (!document.body.hasAttribute('data-replay')) openMetrics();

// ETF downloads must not gate navigation, the overview or the watchlist.
const etfPanel = byId('market-etf');
const etfPreview = byId('preview-etf');
async function startEtf() {
  try {
    const [{ bindEtfInsights }] = await Promise.all([import('./etf-insights.mjs'), import('./etf-model.mjs'), import('./etf-tracker-a500.mjs'), import('./etf-penetration.mjs')]);
    return bindEtfInsights(etfPanel, dataBase, etfPreview, attachPlotCursor);
  } catch {
    etfPanel.querySelector('[data-etf-status]').textContent = '分时加载失败，请刷新重试';
    etfPanel.querySelector('[data-etf-empty]').textContent = '分时暂缺';
    etfPanel.querySelector('[data-etf-daily]').textContent = '穿透率暂缺';
  }
}
if (etfPreview) startEtf();
else if (!document.body.hasAttribute('data-replay') && !byId('preview-snapshot')) {
  let loading = false, visible = false, updateVisibility;
  async function setEtfVisibility(inView) {
    if (inView === visible) return;
    visible = inView;
    if (visible && !loading && !updateVisibility) {
      loading = true;
      updateVisibility = await startEtf();
      loading = false;
    }
    updateVisibility?.(visible);
  }
  const observer = new IntersectionObserver(entries => setEtfVisibility(entries.at(-1).isIntersecting),
    { rootMargin: '160px 0px' });
  observer.observe(etfPanel);
  // On a desktop landing page or a deep link, start alongside the other charts.
  if (!etfPanel.hidden && !document.hidden) {
    const rect = etfPanel.getBoundingClientRect();
    if (rect.top < innerHeight + 160 && rect.bottom > -160) setEtfVisibility(true);
  }
}
