import { combineMarketArchives, createSessionReader, DAILY_CANDLES, DAILY_REQUEST_LIMIT, dayOptions, defaults, equalWeightIndices, equalWeightSchema, expectedMarketSlot, hasCompleteClosingSnapshot, historyCoverage, instrumentGroups, intradayMacd, leadingPairs, macd, marketPolling, marketRequest, MINUTES, minuteLabel, parseSnapshot, readLists, readMarketSchedule, sameChartSeries, secondaryCode, sessionWindow, shortDate, showBoardDate, tdxRetryDelay, templateColumns, templates, withMarketHistory } from './session.mjs';
import { amountLabel, bindChartModeToggle, chartSettingKeys, chartSettings, chartsStyle, dailyTurnoverLabel, defaultChartSettings, drawChart, drawDailyChart, drawLabels, formatChartValue as format, fullSession, measurePlot, panWindow, renderComparison, slotAt, slotX, updateChartModeToggle } from './charts.mjs';
import { createChartGestures } from './chart-gestures.mjs';
import { observePriceAlerts, renderAverageAlert, resetPriceAlertQuotes } from './price-alerts.mjs';
import { catalog, retiredInstruments } from './catalog.mjs';
import { browserQuotesFor, fetchDailyQuotes, mergeQuoteSnapshots, normalizeDailyRecord } from './market-quotes.mjs';

const byId = id => document.getElementById(id);
const watchlistPanel = byId('board-watchlist');
const watchlistGrid = byId('cards');
const mobileWatchlist = matchMedia('(max-width: 850px)');
const reduceCardMotion = matchMedia('(prefers-reduced-motion: reduce)');
const storageKey = 'onechart.market-dashboard.lists';
const priceAxisPreference = 'onechart.market-dashboard.symmetric-price-axis';
const priceAxisToggle = byId('price-axis-toggle');
const averageToggle = byId('watchlist-average-toggle');
const turnoverToggle = byId('watchlist-turnover-toggle');
const dailyMacdToggle = byId('daily-macd-toggle');
const subplotPreference = 'onechart.market-dashboard.subplot';
const subplotOverlayPreference = 'onechart.market-dashboard.amount-overlay';
const subplotOverlayToggle = byId('subplot-overlay-toggle');
const subplotButtons = [...document.querySelectorAll('button[data-subplot]')];
const chartMode = byId('watchlist-chart-mode');
const dailyAvailable = document.body.hasAttribute('data-daily-quotes');
const etfAvailable = document.body.hasAttribute('data-etf-quotes');
const parameters = new URL(location.href).searchParams;
for (const button of document.querySelectorAll('button[data-etf-quotes]')) button.hidden = !etfAvailable;
const defaultDailyCandles = 90;
const dailyRetryDelays = [1_000, 2_000, 3_000, 5_000, 8_000, 12_000];
const previewSnapshot = byId('preview-snapshot');
const feedBase = new URL(document.querySelector('meta[name="market-data-base"]')?.content ?? './data/', document.baseURI);
const progressRetryDelays = [1_000, 2_000, 4_000];
const historyRetryDelays = [...progressRetryDelays, 8_000];
const tdxSelection = selection => Boolean(selection) && selection.split(',').every(id => id.startsWith('tdx:'));
const baseInstruments = Object.values(instrumentGroups).flat()
  .filter(({ kind }) => kind !== 'etfs' || etfAvailable);
const quoteInstruments = new Map([...baseInstruments, ...catalog].map(instrument => [instrument.id, instrument]));
const browserQuotes = browserQuotesFor(feedBase);
const state = {
  template: 'indices', lists: readLists(), snapshot: null, pinned: null, hovered: null,
  days: 1, daily: false, columnsByTemplate: {}, expanded: null, baseWindow: fullSession, window: fullSession,
  symmetricPriceAxis: false, showAverage: chartSettings.showAverage, showTurnover: true,
  subplot: 'amount', subplotOverlay: false, amountAxis: 'total',
};
const feeds = Object.fromEntries(Object.keys(instrumentGroups).map(scope => [scope, {
  scope, days: 1, generation: 0, progressRetries: 0,
}]));
const activeFeed = () => feeds.indices.mode === 'legacy' ? feeds.indices : feeds[state.template];
const hiddenLatestRules = new Set();
const secondaryOverrides = new Map();
const showsSecondary = id => secondaryOverrides.get(id) ?? chartSettings.showEqualWeight;
const equalWeights = new Map();
const daily = { records: new Map(), dates: [], request: null, selection: '', nextAt: 0, hovered: null, pinned: null,
  baseWindow: null, defaultWindow: null, window: null, retryTimer: null, retryCount: 0, showMacd: false };
let cards = [];
const overviewForAlerts = byId('market-overview');
const watchlistAlertIds = () => cards.map(card => card.instrument.id).filter(watchlistOwnsAlert);
function watchlistOwnsAlert(id) {
  return id !== 'csi:000985' || !overviewForAlerts || Boolean(overviewForAlerts.closest('[hidden]'));
}
const gestures = createChartGestures({ state, getCards: () => state.daily ? [] : cards, getDates: () => state.snapshot?.dates ?? [],
  hasData: () => Boolean(state.snapshot),
  renderCharts, renderCursor });
const dailyGestures = createChartGestures({ state: daily, getCards: () => state.daily ? cards : [],
  getDates: () => daily.dates, hasData: () => daily.dates.length > 0, sessionMinutes: 1,
  renderCharts: renderDailyCharts, renderCursor: renderDailyCursor });
const activeGestures = () => state.daily ? dailyGestures : gestures;
const clearSelection = refit => activeGestures().clearSelection(refit);
const { setWindow } = gestures;
let gridScroll = 0;
let wakeWatchlist;
let watchlistSchedule;
let cardDrag = null;
const cardMoves = new WeakMap();

try {
  state.symmetricPriceAxis = localStorage.getItem(priceAxisPreference) === 'true';
  state.subplot = localStorage.getItem(subplotPreference) === 'macd' ? 'macd' : 'amount';
  state.subplotOverlay = localStorage.getItem(subplotOverlayPreference) === 'true';
  state.lists = readLists(JSON.parse(localStorage.getItem(storageKey)));
} catch { /* Use defaults when stored settings are unavailable. */ }

function persistList(ids, scope) {
  state.lists[scope] = ids;
  try { localStorage.setItem(storageKey, JSON.stringify({ ...state.lists, version: 1 })); } catch {}
}

function saveList(ids, scope = state.template) {
  persistList(ids, scope);
  const feed = feeds[scope];
  feed.generation++;
  feed.progressRetries = 0;
  clearTimeout(feed.historyRequest?.timer);
}

function liveCatalogAvailable(feed) {
  return state.daily || document.body.hasAttribute('data-live-preview') || feed.today?.selectable === true;
}

function directory(scope = state.template) {
  if (state.daily) return new Map([...quoteInstruments, ...retiredInstruments]);
  const feed = feeds.indices.mode === 'legacy' ? feeds.indices : feeds[scope];
  const live = liveCatalogAvailable(feed);
  const allKinds = live || feed.mode === 'legacy' || document.body.hasAttribute('data-replay') || previewSnapshot;
  const known = (allKinds ? baseInstruments : instrumentGroups[scope])
    .filter(({ id }) => live || id !== 'tdx:880823' || feed.mode !== 'split');
  const result = new Map(known.map(instrument => [instrument.id, instrument]));
  if (live) {
    for (const instrument of catalog) result.set(instrument.id, instrument);
  } else if (document.body.dataset.replayExtra) {
    for (const id of document.body.dataset.replayExtra.split(',')) {
      const instrument = catalog.find(entry => entry.id === id);
      if (instrument) result.set(id, instrument);
    }
  }
  for (const [id, quote] of feed.snapshot?.instruments ?? []) {
    result.set(id, { ...result.get(id), ...quote });
  }
  for (const id of state.lists[scope]) {
    if (retiredInstruments.has(id)) result.set(id, retiredInstruments.get(id));
  }
  return result;
}

const pickerProviderNames = {
  tdx: '通达信', ths: '同花顺', em: '东方财富',
  sse: '腾讯行情', szse: '腾讯行情', csi: '腾讯行情', cnindex: '腾讯行情',
};
const pickerProviderLabels = { 东方财富: 'DC', 同花顺: 'THS', 通达信: 'TDX', 腾讯行情: 'TX', 腾讯: 'TX' };
const pickerIndustryLevels = ['', '一级', '二级', '三级'];

function instrumentClassification({ id, kind, group, source, level }) {
  const catalogEntry = quoteInstruments.get(id);
  const catalogSource = catalogEntry?.source ?? pickerProviderNames[id.split(':', 1)[0]];
  const provider = !source || source === '合成样例' ? catalogSource ?? source : source;
  const providerName = provider === '通达信 · eltdx' ? '通达信' : provider;
  const abbreviation = pickerProviderLabels[providerName];
  if (!abbreviation) return group ?? [providerName, templates[kind]].filter(Boolean).join(' · ');

  const grade = kind === 'industries' && pickerIndustryLevels[level ?? catalogEntry?.level];
  return grade ? `${abbreviation}${grade}` : `${abbreviation} · ${templates[kind]}`;
}

function abbreviatePickerText(value) {
  return value.replace(/东方财富|同花顺|通达信|腾讯行情/g, provider => pickerProviderLabels[provider]);
}

function marketSelection(feed) {
  const ids = new Set(state.lists[feed.scope].filter(id => !retiredInstruments.has(id)));
  const requested = feed.selection?.split(',');
  // Keep the current quote and history request valid when only the layout changes.
  if (requested?.length === ids.size && requested.every(id => ids.has(id))) return feed.selection;
  return [...ids].join(',');
}

function renderSelection() {
  renderCards();
  renderFeedStatus();
  if (state.daily) {
    refreshDaily();
    return;
  }
  const feed = activeFeed();
  if (feed.mode !== 'legacy' && marketSelection(feed) !== (feed.selection ?? '')) refresh(feed);
}

function templateDefaults() {
  const ids = defaults[state.template];
  if (state.daily) return ids;
  const feed = activeFeed();
  return feed.mode === 'split' && !liveCatalogAvailable(feed) && !state.snapshot?.instruments.has('tdx:880823')
    ? ids.filter(id => id !== 'tdx:880823') : ids;
}

function syncResetTemplate(ids) {
  const defaultIds = templateDefaults();
  byId('reset-template').disabled = ids.length === defaultIds.length && ids.every((id, index) => id === defaultIds[index]);
}

function showValue(element, value, unit = '', signed = false, digits = 2) {
  const text = format(value, unit, signed, digits);
  const tone = signed && value > 0 ? 'up' : signed && value < 0 ? 'down' : '';
  if (element.textContent !== text) element.textContent = text;
  if (element.dataset.tone !== tone) element.dataset.tone = tone;
}

// Read the whole grid before changing any canvas sizes, labels or price markers.
function measureCards(visible) {
  for (const card of visible) {
    for (const plot of card.plots) plot.layout = measurePlot(plot.canvas);
  }
}

function syncDailyWindow() {
  const dates = [...new Set(cards.flatMap(({ instrument }) =>
    daily.records.get(instrument.id)?.bars.map(bar => bar.date) ?? []))].sort().slice(-DAILY_CANDLES);
  if (dates.length === daily.dates.length && dates.every((date, slot) => date === daily.dates[slot])) return;
  dailyGestures.clearSelection(false);
  const previous = daily.window;
  const startDate = daily.dates[previous?.start];
  const pinnedDate = daily.dates[daily.pinned];
  const changed = !isDefaultDailyWindow();
  daily.dates = dates;
  daily.baseWindow = dates.length ? { start: 0, end: dates.length - 1 } : null;
  daily.defaultWindow = dates.length ? { start: Math.max(0, dates.length - defaultDailyCandles), end: dates.length - 1 } : null;
  daily.window = daily.defaultWindow;
  if (changed && dates.length) {
    const length = Math.min(dates.length, previous.end - previous.start + 1);
    const first = dates.findIndex(date => date >= startDate);
    if (first >= 0) {
      daily.window = panWindow({ start: 0, end: length - 1 }, -first, length, daily.baseWindow);
    }
  }
  const pin = dates.indexOf(pinnedDate);
  daily.pinned = pin >= daily.window?.start && pin <= daily.window?.end ? pin : null;
  daily.hovered = null;
}

function isDefaultDailyWindow() {
  const { window, defaultWindow } = daily;
  return window?.start === defaultWindow?.start && window?.end === defaultWindow?.end;
}

function renderDailyCharts(target) {
  const visible = (target ? [target] : cards).filter(card => !card.node.hidden);
  for (const card of visible) {
    for (const { pane } of card.plots) {
      if (pane) pane.hidden = !daily.showMacd;
    }
    const readout = card.fields['daily-readout'];
    readout.hidden = !daily.records.get(card.instrument.id)?.bars.length;
    if (!readout.hidden && !readout.textContent) readout.textContent = '…';
  }
  measureCards(visible);
  const colors = chartsStyle();
  const { window: range } = daily;
  for (const card of visible) {
    const { plots, instrument } = card;
    const record = daily.records.get(instrument.id);
    if (card.dailyDates !== daily.dates || card.dailyRecord !== record) {
      card.dailyDates = daily.dates;
      card.dailyRecord = record;
      card.bars = daily.dates.map(date => record?.byDate.get(date));
      card.displayPoints = card.bars.map(bar => bar ? { price: bar.close } : null);
      card.indicator = daily.dates.map(date => record?.macdByDate.get(date));
    }
    const { bars } = card;
    const last = range ? bars.findLastIndex((bar, slot) => bar && slot >= range.start && slot <= range.end) : -1;
    card.latest = last;
    for (const [index, plot] of plots.entries()) {
      const pane = plot.pane;
      const turnover = index === 0 && state.showTurnover ? record?.turnover : undefined;
      const indicator = pane && !pane.hidden ? card.indicator : undefined;
      const heldScale = dailyGestures.selection?.scales?.get(plot);
      plot.geometry = range && !pane?.hidden ? drawDailyChart(plot.canvas, bars, daily.dates, {
        range, forming: record?.forming, colors, heldScale, turnover, indicator, valueViewport: plot.valueViewport, layout: plot.layout,
      }) : null;
      plot.syncValueAxis();
      drawLabels(plot.axisTicks, plot.geometry?.axisTicks ?? [], 'top');
      plot.empty.hidden = Boolean(plot.geometry);
      if (!pane) {
        const label = turnover === 'amount' ? '及成交额' : turnover === 'volume' ? '及成交量' : '';
        plot.canvas.setAttribute('aria-label', `${instrument.name}日K${label}`);
      }
    }
    const main = plots[0];
    drawLabels(card.timeTicks, main.geometry?.timeTicks ?? [], 'left');
    if (!main.geometry) main.empty.textContent = instrument.retired ? '来源已停用' :
      (daily.request || daily.retryTimer) && !record?.bars.length ? '正在读取日K…' : record?.bars.length ? '此区间暂无日K' : '暂未取得日K行情';
    const latest = bars[last];
    const previous = latest && record.previousByDate.get(latest.date);
    renderLatestPrice(card, latest?.close, latest && previous ? latest.close - previous.close : 0);
    card.priceAxis.render();
  }
}

function renderDailyCursor() {
  byId('full-daily-range').hidden = isDefaultDailyWindow();
  const pointer = daily.pinned == null ? daily.hovered : null;
  const slot = daily.pinned ?? pointer?.slot;
  const observed = daily.dates[slot];
  for (const card of cards) {
    if (card.node.hidden) continue;
    const { fields, instrument, plots, linked, timeTag } = card;
    const record = daily.records.get(instrument.id);
    const date = observed ?? daily.dates[card.latest];
    const current = record?.byDate.get(date);
    const previous = record?.previousByDate.get(date);
    const etf = instrument.kind === 'etfs';
    const digits = etf ? 3 : 2;
    showValue(fields.price, current?.close, '', false, digits);
    showValue(fields.return, current && previous ? (current.close / previous.close - 1) * 100 : null, '%', true);
    const sample = record?.macdByDate.get(date);
    for (const field of ['dif', 'dea', 'histogram']) {
      const value = sample?.[field];
      showValue(fields[`daily-${field}`], Math.abs(value) < .005 ? 0 : value, '', field === 'histogram');
    }
    const readout = fields['daily-readout'];
    readout.hidden = !record?.bars.length;
    if (!readout.hidden) {
      const forming = current && record.forming === date;
      const price = value => format(value, '', false, digits);
      const turnover = record.turnover;
      const turnoverLabel = turnover === 'amount' ? '额' : '量';
      const parts = current ? [Number.isFinite(current[turnover]) && `${turnoverLabel} ${dailyTurnoverLabel(current[turnover], turnover)}`,
        !etf && shortDate(date), forming && '盘中', `开${price(current.open)}`, `高${price(current.high)}`,
        `低${price(current.low)}`, `${forming ? '最新' : '收'}${price(current.close)}`].filter(Boolean) :
        [etf ? '暂缺日K' : `${observed ? shortDate(observed) : '此区间'} · 暂缺日K`];
      if (record.stale) parts.push('更新暂缺');
      readout.textContent = parts.join(' ');
      readout.title = [record.source, !etf && date, readout.textContent].filter(Boolean).join(' · ');
    }
    const [main] = plots;
    const source = pointer?.id === instrument.id;
    linked.hidden = !observed || !main.geometry;
    timeTag.hidden = linked.hidden || daily.pinned == null && !source;
    if (!linked.hidden) {
      const width = main.layout.width;
      const x = slotX(width, slot, daily.window, main.geometry);
      linked.style.left = `${x}px`;
      if (!timeTag.hidden) {
        timeTag.dateTime = observed;
        timeTag.textContent = shortDate(observed);
        const half = timeTag.offsetWidth / 2;
        timeTag.style.left = `${Math.max(half, Math.min(width - half, x))}px`;
      }
    }
    for (const [index, plot] of plots.entries()) {
      const value = index === 1 ? sample?.histogram : null;
      const y = source && plot.geometry ? pointer.pane === plot.canvas.dataset.chart ? pointer.y :
        Number.isFinite(value) ? plot.geometry.y(value) : null : null;
      renderAxisPointer(plot, y);
    }
  }
}

function pinDailyObservation(slot) {
  daily.pinned = slot;
  daily.hovered = null;
  renderDailyCursor();
}

function bindDailyPlot(plot, id) {
  const { canvas } = plot;
  const observationAt = (event, allowDateBand = false) => {
    const { geometry } = plot;
    if (!geometry) return null;
    const bounds = canvas.getBoundingClientRect();
    const y = event.clientY - bounds.top;
    const slot = slotAt(bounds.width, event.clientX - bounds.left, daily.window, geometry);
    if (slot == null || y < geometry.top || y > (allowDateBand ? bounds.height : geometry.bottom)) return null;
    return { slot, id, pane: canvas.dataset.chart, y };
  };
  canvas.parentElement.addEventListener('pointermove', event => {
    const selection = dailyGestures.selection;
    if (daily.pinned != null || event.pointerType === 'touch' ||
        selection?.pointerId != null && (selection.mode !== 'pan' || selection.scales)) return;
    const hovered = observationAt(event);
    const previous = daily.hovered;
    if (!hovered && !previous) return;
    daily.hovered = hovered;
    if (hovered && previous?.id === id && previous.pane === hovered.pane && previous.slot === hovered.slot) {
      renderAxisPointer(plot, hovered.y);
      return;
    }
    requestCursor();
  });
  let releasedSlot;
  canvas.addEventListener('pointerup', event => {
    if (event.button === 0) releasedSlot = observationAt(event, canvas.dataset.chart === 'price')?.slot ?? null;
  });
  canvas.addEventListener('click', event => {
    if (event.button !== 0 || event.detail === 0) return;
    const slot = releasedSlot === undefined ? observationAt(event, canvas.dataset.chart === 'price')?.slot : releasedSlot;
    releasedSlot = undefined;
    const bar = daily.records.get(id)?.byDate.get(daily.dates[slot]);
    if (event.detail === 2) pinDailyObservation(daily.pinned == null && bar ? slot : null);
    else if (!bar && daily.pinned != null) pinDailyObservation(null);
  });
}

function setChartMode(enabled) {
  if (state.daily === enabled) return;
  clearSelection(false);
  closePicker();
  state.hovered = state.pinned = daily.hovered = daily.pinned = null;
  state.daily = enabled;
  if (!enabled) {
    clearTimeout(daily.retryTimer);
    daily.retryTimer = null;
    daily.retryCount = 0;
    daily.nextAt = 0;
  }
  if (enabled) daily.window = daily.defaultWindow;
  watchlistPanel.toggleAttribute('data-daily-mode', enabled);
  watchlistGrid.toggleAttribute('data-daily-mode', enabled);
  updateChartModeToggle(chartMode, enabled);
  const feed = activeFeed();
  if (!enabled && feed.snapshot && feed.snapshot !== state.snapshot) applySnapshot(feed.snapshot);
  else renderCards();
  renderFeedStatus();
  refresh(feed);
  if (!enabled) {
    refreshEqualWeights();
    if (feed.days > 1) chooseDays(feed.days);
  }
}

const dailyBarFields = ['date', 'open', 'high', 'low', 'close', 'amount', 'volume'];

function rememberDailyRecord(record) {
  const normalized = normalizeDailyRecord(record);
  if (!normalized) return;
  const { id, bars } = normalized;
  const previous = daily.records.get(id);
  // A new fetch timestamp alone does not change the chart. Check all candles for corrections.
  if (previous && previous.source === record.source && previous.stale === record.stale &&
      previous.forming === record.forming && previous.bars.length === bars.length &&
      bars.every((bar, i) => dailyBarFields.every(key => bar[key] === previous.bars[i][key]))) return;
  if (previous?.bars.length && !bars.length) {
    daily.records.set(id, { ...previous, stale: true });
    return;
  }
  const samples = macd(bars.map(bar => bar.close));
  daily.records.set(id, { ...normalized,
    byDate: new Map(bars.map(bar => [bar.date, bar])),
    previousByDate: new Map(bars.map((bar, index) => [bar.date, bars[index - 1]])),
    macdByDate: new Map(bars.map((bar, index) => [bar.date, samples[index]])),
  });
}

async function refreshDaily() {
  if (!state.daily || watchlistPanel.hidden || document.hidden) return;
  const ids = cards.filter(card => !card.instrument.retired).map(card => card.instrument.id).sort();
  const selection = ids.join(',');
  if (!selection || daily.request?.selection === selection || selection === daily.selection && Date.now() < daily.nextAt) return;
  if (selection !== daily.selection) daily.retryCount = 0;
  clearTimeout(daily.retryTimer);
  daily.retryTimer = null;
  const request = { selection };
  daily.request = request;
  daily.selection = selection;
  daily.nextAt = Date.now() + 20_000;
  if (cards.some(card => !daily.records.get(card.instrument.id)?.bars.length)) {
    renderDailyCharts();
    renderDailyCursor();
  }
  renderFeedStatus();
  const batches = [];
  for (let index = 0; index < ids.length; index += DAILY_REQUEST_LIMIT) {
    batches.push(ids.slice(index, index + DAILY_REQUEST_LIMIT));
  }
  const replies = await Promise.allSettled(batches.map(ids => fetchDailyQuotes(feedBase, ids)));
  if (daily.request !== request) return;
  let pending = false;
  for (const [index, reply] of replies.entries()) {
    const batch = batches[index];
    if (reply.status === 'fulfilled') {
      pending ||= reply.value.pending === true;
      for (const record of reply.value.instruments) {
        if (batch.includes(record?.id)) rememberDailyRecord(record);
      }
    } else {
      for (const id of batch) {
        const record = daily.records.get(id);
        if (record) daily.records.set(id, { ...record, stale: true });
      }
    }
  }
  daily.request = null;
  if (!state.daily) return;
  const delay = dailyRetryDelays[daily.retryCount];
  if (pending && delay !== undefined) {
    daily.retryCount++;
    daily.nextAt = Date.now() + delay;
    daily.retryTimer = setTimeout(() => {
      daily.retryTimer = null;
      void refreshDaily();
    }, delay);
  } else daily.retryCount = 0;
  if (cards.some(card => !card.dailyRecord?.bars.length || card.dailyRecord !== daily.records.get(card.instrument.id))) {
    syncDailyWindow();
    renderDailyCharts();
    renderDailyCursor();
  }
  renderFeedStatus();
}

function showTime(element, slot) {
  if (slot == null) {
    element.textContent = '—';
    element.removeAttribute('datetime');
    return;
  }
  const minute = minuteLabel(slot);
  const date = state.snapshot?.dates[Math.floor(slot / MINUTES)];
  element.textContent = state.days > 1 && date ? `${shortDate(date)} ${minute}` : minute;
  element.dateTime = date ? `${date}T${minute}:00+08:00` : minute;
}

function isLatestSessionWindow() {
  const { snapshot, window } = state;
  if (!snapshot?.date || snapshot.sample || previewSnapshot) return false;
  const day = Math.floor(window.start / MINUTES);
  return snapshot.dates[day] === snapshot.date && day === Math.floor(window.end / MINUTES);
}

function secondaryLineFor(instrument) {
  if (!isLatestSessionWindow()) return null;
  const series = equalWeights.get(instrument.id);
  return series?.date === state.snapshot.date ? series : null;
}

function secondaryLineTooltip(id) {
  const equalWeight = equalWeightIndices[id];
  if (equalWeight) return `TX · ${equalWeight.name} ${equalWeight.code}\n偏重反映指数内较小市值成分股的走势。`;
  const leading = leadingPairs[id];
  if (leading) return `THS · ${leading.name}领先线 ${leading.code}\n可辅助观察样本内相对小市值股票的走势。`;
  return '';
}

async function refreshEqualWeights() {
  const date = state.snapshot?.date;
  if (state.daily || watchlistPanel.hidden || !date || state.snapshot.sample || previewSnapshot || document.hidden) return;
  const now = Date.now();
  const requests = new Map();
  for (const { node, instrument } of cards) {
    const { id, latest } = instrument;
    if (node.hidden || !(latest >= 0) || !secondaryCode(id)) continue;
    // THS provides the white line in the same response as the optional yellow line.
    if (!showsSecondary(id) && !leadingPairs[id]) continue;
    const previous = equalWeights.get(id);
    if (previous?.date === date && (now - previous.at < 30_000 || previous.complete)) continue;
    const entry = { ...(previous?.date === date ? previous : null), date, at: now };
    equalWeights.set(id, entry);
    requests.set(id, entry);
  }
  if (!requests.size) return;

  try {
    const records = browserQuotes ? await browserQuotes.weights([...requests.keys()], date) : [];
    const found = new Set(records.map(record => record.id));
    const missing = [...requests.keys()].filter(id => !found.has(id));
    const url = new URL('equal-weight-v1.json', feedBase);
    url.searchParams.set('date', date);
    if (missing.length) {
      url.searchParams.set('ids', missing.join(','));
      const data = await marketRequest(url, 4_000)
        .then(response => response.ok ? response.json() : null).catch(() => null);
      if (data?.schema === equalWeightSchema && data.date === date && Array.isArray(data.instruments)) records.push(...data.instruments);
    }
    const updated = new Set();
    for (const record of records) {
      const { id, code, prices, previousClose, whitePrices } = record ?? {};
      const entry = requests.get(id);
      if (!entry || equalWeights.get(id) !== entry || code !== secondaryCode(id) ||
          !Array.isArray(prices) || prices.length !== MINUTES || !Number.isFinite(previousClose) || previousClose <= 0) continue;
      if (leadingPairs[id] && (!Array.isArray(whitePrices) || whitePrices.length !== MINUTES)) continue;
      const retained = entry.previousClose === previousClose;
      const validPrices = (values, saved) => values.map((price, slot) => Number.isFinite(price) && price > 0 ? price : saved?.[slot] ?? null);
      const points = validPrices(prices, retained ? entry.prices : null);
      const percent = points.map(price => price == null ? null : (price / previousClose - 1) * 100);
      if (!percent.some(Number.isFinite)) continue;
      entry.prices = points;
      entry.percent = percent;
      entry.previousClose = previousClose;
      entry.whitePrices = leadingPairs[id] ? validPrices(whitePrices, retained ? entry.whitePrices : null) : null;
      entry.complete = percent.every(Number.isFinite);
      updated.add(id);
    }
    if (updated.size && !gestures.selection && state.snapshot?.date === date && isLatestSessionWindow()) {
      renderCharts(null, cards.filter(card => updated.has(card.instrument.id)));
      renderCursor();
    }
  } catch { /* Optional data never affects the market feed or its status. */ }
}

function placeTimeTags(tags) {
  const halves = tags.map(({ timeTag }) => timeTag.offsetWidth / 2);
  tags.forEach(({ timeTag, width, x }, i) => {
    const half = halves[i];
    timeTag.style.left = `${Math.min(width - half, Math.max(half, x))}px`;
  });
}

function renderPointer(card, tags) {
  const { instrument, plots, linked, timeTag } = card;
  const pointer = state.pinned == null ? state.hovered : null;
  const slot = state.pinned ?? pointer?.slot;
  const source = pointer?.id === instrument.id;
  const mainGeometry = plots[0].geometry;
  linked.hidden = slot == null || !mainGeometry;
  timeTag.hidden = linked.hidden || state.pinned == null && !source;
  if (!linked.hidden) {
    const width = plots[0].layout.width;
    const x = slotX(width, slot, state.window, mainGeometry);
    linked.style.left = `${x}px`;
    if (!timeTag.hidden) {
      showTime(timeTag, slot);
      const position = { timeTag, width, x };
      if (tags) tags.push(position);
      else placeTimeTags([position]);
    }
  }
  for (const { canvas, geometry, cursorRule, cursorTag } of plots) {
    let y;
    let label;
    if (source && geometry?.labelAt) {
      if (pointer.pane === canvas.dataset.chart) {
        y = pointer.y;
        label = geometry.labelAt(y);
      } else if (canvas.dataset.chart === 'amount') {
        const point = instrument.points?.[slot];
        const value = state.subplot === 'macd' ? card.macd?.[slot]?.histogram :
          state.amountAxis === 'total' ? point?.today : point?.delta;
        if (Number.isFinite(value)) {
          y = geometry.y(value);
          label = geometry.axisLabel(value);
        }
      }
    }
    renderAxisPointer({ geometry, cursorRule, cursorTag }, y, label);
  }
}

function renderAxisPointer({ geometry, cursorRule, cursorTag }, y, label) {
  const visible = Boolean(geometry) && Number.isFinite(y) && y >= geometry.top && y <= geometry.bottom;
  cursorRule.hidden = cursorTag.hidden = !visible;
  if (!visible) return;
  cursorRule.style.top = cursorTag.style.top = `${y}px`;
  cursorTag.textContent = label ?? geometry.labelAt(y);
}

// Use the most recent hover in each frame. Pinning, leaving, keyboard input
// and changes of instrument or data still update the readouts synchronously.
let cursorFrame;
function requestCursor() {
  if (cursorFrame == null) cursorFrame = requestAnimationFrame(() => {
    cursorFrame = null;
    renderCursor();
  });
}

function renderCursor() {
  if (cursorFrame != null) {
    cancelAnimationFrame(cursorFrame);
    cursorFrame = null;
  }
  if (state.daily) {
    renderDailyCursor();
    return;
  }
  const { start, end } = state.window;
  const through = Math.min(state.snapshot?.throughSlot ?? -1, end);
  const cursor = state.pinned ?? state.hovered?.slot;
  const slot = cursor ?? (through >= start ? through : null);
  const range = byId('minute');
  range.disabled = through < start;
  range.min = start;
  range.max = Math.max(start, through);
  range.value = slot ?? start;
  range.setAttribute('aria-valuetext', slot == null ? '暂无行情' : minuteLabel(slot));
  const restore = byId('full-session');
  restore.hidden = state.window === state.baseWindow;
  restore.textContent = state.days === 1 ? '回到全天' : '恢复区间';
  const expected = state.snapshot ? expectedMarketSlot(state.snapshot) : null;
  const latestSession = isLatestSessionWindow();
  const tags = [];
  for (const card of cards) {
    if (card.node.hidden) continue;
    const { instrument, fields, latest } = card;
    // Explicit observations use the same minute for price and amount, even when one is absent.
    const quoteSlot = cursor ?? (latest >= 0 ? latest : slot);
    const point = card.displayPoints?.[quoteSlot];
    showValue(fields.price, point?.price, '', false, instrument.kind === 'etfs' ? 3 : 2);
    showValue(fields.return, point?.percent, '%', true);
    if (state.subplot === 'macd') {
      const sample = card.macd?.[quoteSlot];
      for (const field of ['dif', 'dea', 'histogram']) {
        const value = sample?.[field];
        showValue(fields[field], Math.abs(value) < .005 ? 0 : value, '', field === 'histogram');
      }
    } else renderComparison(fields, point);
    const turnover = fields['minute-amount'];
    const official = instrument.priceSource === '中证指数官网' && state.snapshot &&
      quoteSlot >= (state.snapshot.dates.length - 1) * MINUTES;
    const missingAmount = official && Number.isFinite(point?.price) && !Number.isFinite(point?.amount);
    fields['price-source'].hidden = !official;
    turnover.hidden = !Number.isFinite(point?.amount) && !missingAmount;
    if (!turnover.hidden) turnover.textContent = missingAmount ? '额待更新' : `额 ${amountLabel(point.amount)}`;
    renderAverageAlert(fields['session-average'], state.showAverage ? instrument.averages?.[quoteSlot] : null);
    const equal = quoteSlot == null ? null : card.secondaryPercent?.[quoteSlot % MINUTES];
    fields['equal-weight'].hidden = !latestSession || !secondaryCode(instrument.id);
    const secondaryValue = fields['equal-weight-value'];
    secondaryValue.hidden = !card.plots[0].geometry?.hasEqualWeight || !Number.isFinite(equal);
    if (!secondaryValue.hidden) secondaryValue.textContent = format(equal, '%', true);
    const quoteTime = fields['quote-time'];
    const lagging = Boolean(instrument.points) && expected != null && expected - (instrument.latest ?? -1) >= 2;
    const delayed = lagging && state.window.end >= (state.snapshot.dates.length - 1) * MINUTES;
    quoteTime.hidden = cursor != null || !delayed && (quoteSlot == null || quoteSlot === through);
    quoteTime.toggleAttribute('data-delayed', delayed);
    if (!quoteTime.hidden) {
      if (delayed) {
        const latest = instrument.latest ?? -1;
        showTime(quoteTime, latest < 0 ? null : (state.snapshot.dates.length - 1) * MINUTES + latest);
        quoteTime.textContent = latest < 0 ? '今日待更新' : `延迟 · ${quoteTime.textContent}`;
      } else showTime(quoteTime, quoteSlot);
    }
    renderPointer(card, tags);
  }
  // All time labels now have their final content. Measure them in a single
  // layout pass even when the cursor is pinned across the entire grid.
  if (tags.length) placeTimeTags(tags);
}

function pinObservation(slot) {
  if (state.pinned === slot && !state.hovered) return;
  state.pinned = slot;
  state.hovered = null;
  renderCursor();
}

const observer = new ResizeObserver(() => {
  const selection = activeGestures().selection;
  if (selection && selection.card.chart.clientWidth !== selection.width) clearSelection();
  renderCharts();
  renderCursor();
});

const quoteObserver = new ResizeObserver(entries => {
  const quotes = new Set(entries.map(({ target }) => target.closest('.quote-line')));
  for (const quote of quotes) quote.removeAttribute('data-hide-code');
  // Try the complete title before deciding which codes fit on the first row.
  const crowded = [...quotes].filter(quote => {
    const name = quote.querySelector('[data-field="name"]');
    return name.scrollWidth > name.clientWidth;
  });
  for (const quote of crowded) quote.setAttribute('data-hide-code', '');
});

function renderPlotStatus(plot, visible, instrument) {
  const feed = activeFeed();
  const isPrice = plot.canvas.dataset.chart === 'price';
  if (instrument.retired) {
    plot.empty.hidden = !isPrice;
    if (isPrice) plot.empty.textContent = '来源已停用';
    return;
  }
  const isMacd = !isPrice && state.subplot === 'macd';
  const field = isPrice || isMacd ? 'price' : 'delta';
  const hasData = visible.some(point => point[field] !== null);
  plot.empty.hidden = hasData;
  if (hasData) return;
  let message = isPrice ? '暂无分时行情' : isMacd ? '暂无分时 MACD' : '该时段暂无同刻成交差';
  const waiting = !instrument.points && (feed.pending || marketSelection(feed) !== feed.selection);
  if (!state.snapshot || waiting) {
    message = feed.failed ? '分时数据暂未更新 · 自动重试' : '正在读取分时数据…';
  } else if (!isPrice && !isMacd && (feed.mode === 'split' || feed.pending)) {
    const firstToday = (state.snapshot.dates.length - 1) * MINUTES;
    const visibleToday = visible.slice(Math.max(0, firstToday - state.window.start));
    if (visibleToday.some(point => point.today !== null && point.previous === null)) {
      const attempt = feed.previousAttempt;
      const reading = attempt?.date !== feed.today?.date || attempt?.generation !== feed.generation ||
        attempt?.previousDate !== feed.today?.previousDate ||
        attempt?.inFlight || attempt?.pending;
      message = reading ? '正在读取上一交易日成交额…' : instrument.historyMode === 'observed' ? '暂缺同源昨日分时' :
        '上一交易日成交额暂缺 · 自动重试';
    } else if (visibleToday.some(point => point.price !== null) && !visibleToday.some(point => point.today !== null)) {
      message = '该时段的今日成交额暂未更新';
    }
  }
  if (plot.empty.textContent !== message) plot.empty.textContent = message;
}

function renderPlotStatuses() {
  if (state.daily) return;
  const { start, end } = state.window;
  for (const { node, instrument, plots } of cards) {
    if (node.hidden) continue;
    const visible = instrument.points?.slice(start, end + 1) ?? [];
    for (const plot of plots) renderPlotStatus(plot, visible, instrument);
  }
}

const historyFields = { price: '分时', amount: '成交额', delta: '对比' };

function renderHistoryCoverage(card) {
  const label = card.fields['history-coverage'];
  const { snapshot, days } = state;
  if (card.coverageSnapshot === snapshot && card.coverageDays === days) return;
  card.coverageSnapshot = snapshot;
  card.coverageDays = days;
  if (!snapshot || days === 1 || card.instrument.retired) {
    label.hidden = true;
    return;
  }
  const { complete, missing } = historyCoverage(snapshot, card.instrument, days);
  label.hidden = Object.values(complete).every(count => count === days);
  if (label.hidden) return;
  label.textContent = Object.entries(historyFields).map(([field, name]) => `${name} ${complete[field]}/${days} 日`).join(' · ');
  const gaps = Object.entries(historyFields).flatMap(([field, name]) =>
    missing[field].length ? [`${name}缺档 ${missing[field].map(shortDate).join('、')}`] : []);
  label.title = [label.textContent, ...gaps].join(' · ');
}

function renderCharts(target, subset = cards) {
  if (state.daily) {
    renderDailyCharts(target);
    return;
  }
  const colors = chartsStyle();
  const firstDay = Math.floor(state.window.start / MINUTES);
  const singleDay = firstDay === Math.floor(state.window.end / MINUTES);
  const symmetric = singleDay && state.symmetricPriceAxis;
  const mainOverlay = state.subplotOverlay;
  const isMacd = state.subplot === 'macd';
  priceAxisToggle.disabled = !singleDay;
  priceAxisToggle.setAttribute('aria-pressed', String(symmetric));
  priceAxisToggle.title = '单日分时可用';
  if (singleDay) {
    priceAxisToggle.title = symmetric
      ? '自动范围以昨收 0% 为中点 · 切换为普通坐标'
      : '普通坐标 · 切换为零轴对称（昨收为 0%）';
  }
  const visible = (target ? [target] : subset).filter(card => !card.node.hidden);
  for (const card of visible) renderHistoryCoverage(card);
  measureCards(visible);
  for (const card of visible) {
    const { instrument, plots } = card;
    const previousClose = singleDay ? instrument.references?.[firstDay] : null;
    const turnoverPoints = instrument.points ?? [];
    let points = turnoverPoints;
    const series = secondaryLineFor(instrument);
    const nativeWhite = series?.whitePrices;
    const comparable = !nativeWhite || series.previousClose === previousClose;
    const equalWeight = comparable ? series?.percent?.slice(0, instrument.latest + 1) : null;
    if (nativeWhite && equalWeight) {
      const start = firstDay * MINUTES;
      points = points.map((point, index) => {
        const slot = index - start;
        if (slot < 0 || slot >= equalWeight.length) return point;
        const price = nativeWhite[slot];
        if (point.price === null || price === null || equalWeight[slot] === null) {
          equalWeight[slot] = null;
          return point;
        }
        return { ...point, price, percent: (price / previousClose - 1) * 100 };
      });
    }
    if (!isMacd) card.macd = undefined;
    else if (!card.macd || card.displayPoints !== points) card.macd = intradayMacd(points);
    card.displayPoints = points;
    card.secondaryPercent = showsSecondary(instrument.id) ? equalWeight : null;
    const visible = points.slice(state.window.start, state.window.end + 1);
    const latest = visible.findLastIndex(point => point.price !== null || point.today !== null);
    card.latest = latest < 0 ? -1 : state.window.start + latest;
    const latestPrice = visible.findLast(point => point.price !== null);
    for (const plot of plots) {
      const heldScale = gestures.selection?.scales?.get(plot);
      const isMain = plot === plots[0];
      plot.geometry = drawChart(plot.canvas, points, previousClose, colors, state.window, state.snapshot?.dates,
        symmetric, mainOverlay && !isMacd, heldScale, {
          averages: state.showAverage ? instrument.averages : undefined, equalWeight: card.secondaryPercent,
          sessionCloses: instrument.references, turnoverPoints, showTurnover: state.showTurnover,
          cumulativeAmounts: !isMain && !isMacd, amountAxis: state.amountAxis,
          macd: !isMain || mainOverlay ? card.macd : undefined,
          macdOverlay: mainOverlay && isMacd, layout: plot.layout,
          valueViewport: plot.valueViewport, axisContext: state.snapshot?.dates.at(-1),
        });
      plot.syncValueAxis();
      drawLabels(plot.axisTicks, plot.geometry?.axisTicks ?? [], 'top');
      renderPlotStatus(plot, visible, instrument);
    }
    const main = plots[0];
    const { geometry } = main;
    drawLabels(card.timeTicks, geometry?.timeTicks ?? [], 'left');
    const axisLabel = previousClose ? `较昨收涨跌幅${symmetric && !geometry?.valueAxis?.manual ? '，零轴对称' : ''}` : '价格';
    const comparison = mainOverlay ? (isMacd ? '，叠加 MACD 柱，以图表中线为零' : '，成交差以图表中线为零') : '';
    const secondary = leadingPairs[instrument.id] ? 'THS 领先线' : 'TX 官方等权指数';
    const indicators = `${geometry?.hasAverage ? '，分时均线' : ''}${geometry?.hasEqualWeight ? `，黄线（${secondary}）` : ''}`;
    const turnover = geometry?.turnover ? '与单分钟成交额' : '';
    main.canvas.setAttribute('aria-label', `${instrument.name}分时行情${turnover}${comparison}${indicators}，右轴显示${axisLabel}`);
    renderLatestPrice(card, latestPrice && geometry?.pointValue?.(latestPrice), latestPrice?.percent);
    card.priceAxis.render();
  }
}

function renderLatestPrice(card, value, change) {
  const { geometry, latestRule, latestTag } = card.plots[0];
  const y = geometry && Number.isFinite(value) ? geometry.y(value) : null;
  latestTag.hidden = y == null || y < geometry.top || y > geometry.bottom;
  latestRule.hidden = latestTag.hidden || hiddenLatestRules.has(card.instrument.id);
  if (latestTag.hidden) return;
  latestTag.textContent = geometry.axisLabel(value);
  latestTag.dataset.tone = latestRule.dataset.tone = change > 0 ? 'up' : change < 0 ? 'down' : '';
  latestTag.style.top = latestRule.style.top = `${y}px`;
}

function syncDayOptions() {
  const available = state.snapshot?.dates.length ?? 1;
  const feed = activeFeed();
  if (feed.mode !== 'split') state.days = dayOptions.filter(days => days <= Math.min(state.days, available)).at(-1);
  for (const button of document.querySelectorAll('[data-days]')) {
    const days = Number(button.dataset.days);
    button.disabled = days > available && feed.mode !== 'split';
    button.title = button.disabled ? `当前快照覆盖 ${available} 个交易日` : '';
    button.setAttribute('aria-pressed', String(days === state.days));
  }
  return available;
}

function applyGrid() {
  finishCardDrag();
  const grid = watchlistGrid;
  const mobile = mobileWatchlist.matches;
  const chosenColumns = mobile ? state.mobileColumns : state.columnsByTemplate[state.template];
  const columns = chosenColumns ?? (mobile ? (innerWidth < 530 ? 1 : 2) : templateColumns[state.template]);
  grid.dataset.columns = columns;
  grid.toggleAttribute('data-mobile', mobile);
  grid.toggleAttribute('data-columns-fixed', chosenColumns !== undefined);
  for (const option of document.querySelectorAll('button[data-columns]')) {
    option.setAttribute('aria-pressed', String(Number(option.dataset.columns) === columns));
  }
  if (state.expanded && cards.some(card => card.instrument.id === state.expanded)) grid.dataset.expanded = state.expanded;
  else {
    state.expanded = null;
    delete grid.dataset.expanded;
  }
  for (const { node, instrument } of cards) {
    const expanded = state.expanded === instrument.id;
    node.hidden = state.expanded !== null && !expanded;
    const toggle = node.querySelector('[data-expand]');
    toggle.setAttribute('aria-pressed', String(expanded));
    toggle.setAttribute('aria-label', expanded ? '还原图格' : `放大${instrument.name}图表`);
    toggle.title = expanded ? '还原图格' : '放大图表';
  }
}

function applySubplotLayout() {
  if (state.daily) {
    delete watchlistGrid.dataset.subplot;
    watchlistGrid.removeAttribute('data-subplot-overlay');
    return;
  }
  const isMacd = state.subplot === 'macd';
  const label = isMacd ? 'MACD' : '成交对比';
  const showAmountAxis = !isMacd && !state.subplotOverlay;
  const showDelta = state.amountAxis === 'delta';
  watchlistGrid.dataset.subplot = state.subplot;
  watchlistGrid.toggleAttribute('data-subplot-overlay', state.subplotOverlay);
  for (const button of subplotButtons) button.setAttribute('aria-pressed', String(button.dataset.subplot === state.subplot));
  subplotOverlayToggle.setAttribute('aria-pressed', String(state.subplotOverlay));
  subplotOverlayToggle.setAttribute('aria-label', `叠加${label}`);
  subplotOverlayToggle.title = state.subplotOverlay ? `将${label}还原为副图` : `在分时主图中叠加${isMacd ? ' MACD 柱' : label}`;
  for (const { amountStrip, amountAxisToggle, plots, instrument } of cards) {
    const { canvas, empty } = plots[1];
    amountStrip.firstElementChild.textContent = label;
    amountStrip.setAttribute('aria-label', `${label}读数`);
    amountStrip.querySelector('[data-amount-summary]').hidden = isMacd;
    amountStrip.querySelector('[data-macd-summary]').hidden = !isMacd;
    amountAxisToggle.hidden = !showAmountAxis;
    amountAxisToggle.textContent = showDelta ? '差额' : '总额';
    amountAxisToggle.setAttribute('aria-pressed', String(showDelta));
    amountAxisToggle.title = showDelta ? '切换为总额刻度' : '切换为差额刻度';
    canvas.setAttribute('aria-label', isMacd ? `${instrument.name}分时 MACD 12、26、9` :
      `${instrument.name}当日和上一交易日累计成交额及同刻差额，当前显示${showDelta ? '差额' : '总额'}刻度`);
    if (state.subplotOverlay) amountStrip.firstElementChild.after(empty);
    else canvas.parentElement.append(empty);
  }
}

function updateSubplot() {
  clearSelection();
  state.hovered = null;
  applySubplotLayout();
  renderCharts();
  renderCursor();
}

function toggleExpanded(card) {
  clearSelection();
  (state.daily ? daily : state).hovered = null;
  const expanding = state.expanded !== card.instrument.id;
  if (expanding) gridScroll = window.scrollY;
  state.expanded = expanding ? card.instrument.id : null;
  applyGrid();
  renderCharts();
  renderCursor();
  if (expanding) card.node.scrollIntoView({ block: 'nearest' });
  else window.scrollTo({ top: gridScroll });
}

function moveCardSlot(drag, index, swap = false) {
  const swapping = swap && index !== drag.start;
  if (index === drag.index && swapping === drag.swapping) return;
  const order = [...cards];
  if (swapping) {
    order[drag.start] = cards[index];
    order[index] = cards[drag.start];
  } else {
    const [card] = order.splice(drag.start, 1);
    order.splice(index, 0, card);
  }

  const siblings = cards.filter(({ node }) => node !== drag.node).map(({ node }) => node);
  const before = reduceCardMotion.matches ? [] : siblings.map(node => node.getBoundingClientRect());
  for (const node of siblings) cardMoves.get(node)?.cancel();
  const focused = document.activeElement;
  order.forEach(({ node }, slot) => {
    const current = watchlistGrid.children[slot];
    if (node !== current) watchlistGrid.insertBefore(node, current);
  });
  if (focused !== document.activeElement && watchlistGrid.contains(focused)) focused.focus({ preventScroll: true });
  drag.index = index;
  drag.swapping = swapping;
  drag.order = order;
  drag.partner?.removeAttribute('data-swap-partner');
  drag.partner = swapping ? cards[index].node : null;
  drag.partner?.setAttribute('data-swap-partner', '');

  const offsets = before.map(({ left, top }, i) => {
    const bounds = siblings[i].getBoundingClientRect();
    return [left - bounds.left, top - bounds.top];
  });
  offsets.forEach(([x, y], i) => {
    if (!x && !y) return;
    const node = siblings[i];
    cardMoves.set(node, node.animate(
      [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }],
      { duration: 265, easing: 'cubic-bezier(.35, 0, .25, 1)' },
    ));
  });
}

function cardSlotAt(drag, clientX, clientY) {
  const bounds = watchlistGrid.getBoundingClientRect();
  const x = clientX - bounds.left;
  const y = clientY - bounds.top;
  if (x < 0 || y < 0 || x >= watchlistGrid.clientWidth || y >= watchlistGrid.clientHeight) return -1;
  const top = drag.slots.find(slot => y <= slot.bottom)?.top;
  return drag.slots.findIndex((slot, index) => slot.top === top &&
    (x + watchlistGrid.scrollLeft <= slot.right || drag.slots[index + 1]?.top !== top));
}

function previewCardSlot(drag, swap = drag.swap) {
  const index = cardSlotAt(drag, drag.x, drag.y);
  moveCardSlot(drag, index < 0 ? drag.start : index, swap);
  drag.node.toggleAttribute('data-drop-slot', index >= 0);
  if (drag.swap !== swap) {
    drag.swap = swap;
    drag.modeHint.textContent = swap ? '交换 · 松开 Shift 插入' : '插入 · 按住 Shift 交换';
  }
  const { offsetWidth: width, offsetHeight: height } = drag.ghost;
  const x = drag.x + width + 14 <= innerWidth ? drag.x + 14 : Math.max(0, drag.x - width - 14);
  const y = drag.y + height + 12 <= innerHeight ? drag.y + 12 : Math.max(0, drag.y - height - 12);
  drag.ghost.style.transform = `translate(${x}px, ${y}px)`;
}

function finishCardDrag(dropIndex = -1, swap = false) {
  const drag = cardDrag;
  if (!drag) return;
  cardDrag = null;
  if (!drag.ghost) return;
  moveCardSlot(drag, dropIndex < 0 ? drag.start : dropIndex, swap);
  drag.ghost.remove();
  drag.node.removeAttribute('data-drop-slot');
  drag.partner?.removeAttribute('data-swap-partner');
  delete watchlistGrid.dataset.sorting;
  if (watchlistGrid.hasPointerCapture(drag.pointerId)) watchlistGrid.releasePointerCapture(drag.pointerId);
  if (drag.index === drag.start) return;

  cards = drag.order;
  const visibleIds = cards.map(({ instrument }) => instrument.id);
  const visible = new Set(visibleIds);
  let next = 0;
  // Retain the positions of saved instruments that the current directory cannot display.
  const ids = state.lists[state.template].map(id => visible.has(id) ? visibleIds[next++] : id);
  persistList(ids, state.template);
  syncResetTemplate(visibleIds);
}

watchlistGrid.addEventListener('pointerdown', event => {
  if (event.pointerType !== 'mouse' || event.button !== 0 || state.expanded || cards.length < 2 ||
      event.target.closest('button, input, a, [role="button"]')) return;
  const node = event.target.closest('.card-heading')?.parentElement;
  const start = cards.findIndex(card => card.node === node);
  if (start < 0) return;
  cardDrag = { node, start, index: start, swapping: false, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
});

window.addEventListener('pointermove', event => {
  const drag = cardDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (!drag.ghost) {
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    watchlistGrid.setPointerCapture(drag.pointerId);
    watchlistGrid.dataset.sorting = '';
    cardMoves.get(drag.node)?.cancel();
    const { rowGap, columnGap } = getComputedStyle(watchlistGrid);
    // Grid coordinates stay fixed while the cards animate between slots.
    drag.slots = cards.map(({ node }) => ({
      top: node.offsetTop,
      bottom: node.offsetTop + node.offsetHeight + parseFloat(rowGap) / 2,
      right: node.offsetLeft + node.offsetWidth + parseFloat(columnGap) / 2,
    }));
    drag.ghost = document.createElement('div');
    drag.ghost.className = 'card-drag-title';
    drag.ghost.setAttribute('aria-hidden', 'true');
    drag.modeHint = document.createElement('span');
    drag.ghost.append(cards[drag.start].instrument.name, drag.modeHint);
    document.body.append(drag.ghost);
    clearSelection();
    state.hovered = null;
    renderCursor();
  }
  drag.x = event.clientX;
  drag.y = event.clientY;
  previewCardSlot(drag, event.shiftKey);
});

window.addEventListener('pointerup', event => {
  const drag = cardDrag;
  if (event.pointerId === drag?.pointerId) {
    finishCardDrag(drag.ghost ? cardSlotAt(drag, event.clientX, event.clientY) : -1, event.shiftKey);
  }
});
function cancelCardPointer(event) {
  if (event.pointerId === cardDrag?.pointerId) finishCardDrag();
}
window.addEventListener('pointercancel', cancelCardPointer);
watchlistGrid.addEventListener('lostpointercapture', cancelCardPointer);
window.addEventListener('scroll', () => { if (cardDrag?.ghost) previewCardSlot(cardDrag); }, true);
window.addEventListener('blur', () => finishCardDrag());
function handleCardDragKey(event) {
  if (event.key === 'Escape' && event.type === 'keydown') finishCardDrag();
  if (event.key === 'Shift' && cardDrag?.ghost) previewCardSlot(cardDrag, event.shiftKey);
}
window.addEventListener('keydown', handleCardDragKey);
window.addEventListener('keyup', handleCardDragKey);

function renderCards() {
  finishCardDrag();
  clearSelection();
  const instruments = directory();
  const selected = state.lists[state.template].filter(id => instruments.has(id));
  syncResetTemplate(selected);
  observer.disconnect();
  quoteObserver.disconnect();
  cards = selected.map(id => {
    const instrument = instruments.get(id);
    const node = byId('card-template').content.firstElementChild.cloneNode(true);
    const fields = Object.fromEntries([...node.querySelectorAll('[data-field]')].map(field => [field.dataset.field, field]));
    const quote = node.querySelector('.quote-line');
    quote.title = [instrument.name, instrument.code].filter(Boolean).join(' ');
    if (dailyAvailable) quote.setAttribute('aria-keyshortcuts', 'Enter');
    fields.name.textContent = instrument.kind === 'etfs'
      ? instrument.name.replace('ETF', '').replace(/易方达$/, '易').replace(/华泰柏瑞$/, '华泰').replace(/工银瑞信$/, '工银')
      : instrument.name;
    fields.code.textContent = instrument.code;
    const amountStrip = node.querySelector('.amount-strip');
    const amountAxisToggle = node.querySelector('[data-amount-axis-toggle]');
    const remove = node.querySelector('[data-remove]');
    remove.setAttribute('aria-label', `移除${instrument.name}`);
    remove.addEventListener('click', () => {
      const position = state.lists[state.template].indexOf(id);
      saveList(state.lists[state.template].filter(item => item !== id));
      state.hovered = null;
      renderSelection();
      const next = cards[position] ?? cards.at(-1);
      (next?.node.querySelector('[data-remove]') ?? byId('empty-add')).focus();
    });
    const plots = [...node.querySelectorAll(state.daily ? '.price-plot, .daily-subplot .plot' :
      '.price-plot, .amount-pane .plot')].map(plot => {
      const canvas = plot.querySelector('canvas');
      const isPrice = canvas.dataset.chart === 'price';
      const chartLabel = isPrice ? state.daily ? '日K' : '分时行情' :
        state.daily ? '日K MACD 12、26、9' : '成交额较上一交易日同刻差额';
      canvas.setAttribute('aria-label', `${instrument.name}${chartLabel}`);
      const pane = canvas.dataset.chart;
      const surface = {
        canvas,
        empty: plot.querySelector('.plot-empty'),
        axisTicks: plot.querySelector('.axis-ticks'),
        cursorRule: plot.querySelector('.cursor-rule'),
        cursorTag: plot.querySelector('.cursor-tag'),
        latestRule: plot.querySelector('.latest-rule'),
        latestTag: plot.querySelector('.latest-tag'),
      };
      if (surface.latestTag) {
        surface.latestTag.setAttribute('aria-pressed', String(!hiddenLatestRules.has(id)));
        surface.latestTag.addEventListener('click', () => {
          const visible = hiddenLatestRules.delete(id);
          if (!visible) hiddenLatestRules.add(id);
          surface.latestRule.hidden = !visible;
          surface.latestTag.setAttribute('aria-pressed', String(visible));
        });
      }
      if (state.daily) {
        surface.pane = plot.closest('[data-daily-pane]');
        bindDailyPlot(surface, id);
        return surface;
      }
      function observationAt(event, allowTimeBand = false) {
        if (!state.snapshot || !surface.geometry) return null;
        const bounds = canvas.getBoundingClientRect();
        const slot = slotAt(bounds.width, event.clientX - bounds.left, state.window, surface.geometry);
        const y = event.clientY - bounds.top;
        const { top, bottom } = surface.geometry;
        if (slot == null || slot > state.snapshot.throughSlot || y < top ||
            y > (allowTimeBand && isPrice ? bounds.height : bottom)) return null;
        return { slot, id, pane, y };
      }
      plot.addEventListener('pointermove', event => {
        const selection = gestures.selection;
        if (state.pinned != null || event.pointerType === 'touch' ||
            selection?.pointerId != null && (selection.mode !== 'pan' || selection.scales)) return;
        const previous = state.hovered;
        const hovered = observationAt(event);
        if (!previous && !hovered) return;
        state.hovered = hovered;
        if (previous && hovered && previous.id === id && previous.slot === hovered.slot && cursorFrame == null) {
          renderPointer(card);
        } else {
          requestCursor();
        }
      });
      let releasedSlot;
      canvas.addEventListener('pointerup', event => {
        // Preserve the minute under the pointer when a browser rounds click coordinates.
        if (event.button === 0) releasedSlot = observationAt(event, true)?.slot ?? null;
      });
      canvas.addEventListener('click', event => {
        const slot = event.detail && releasedSlot !== undefined ? releasedSlot : observationAt(event, true)?.slot;
        releasedSlot = undefined;
        if (event.button !== 0 || event.detail === 0) return;
        const point = card.displayPoints?.[slot];
        const available = isPrice ? Number.isFinite(point?.price) || Number.isFinite(point?.amount) :
          state.subplot === 'macd' ? Number.isFinite(card.macd?.[slot]?.histogram) :
            Number.isFinite(point?.today) || Number.isFinite(point?.previous);
        // The canvas receives the second click only after the chart's gesture and annotation checks.
        if (event.detail === 2) pinObservation(state.pinned == null && available ? slot : null);
        else if (!available && state.pinned != null) pinObservation(null);
      });
      return surface;
    });
    const chart = node.querySelector('.chart');
    const card = { node, instrument, fields, plots, latest: -1, chart, amountStrip, amountAxisToggle, axisKey: id, axisName: instrument.name,
      dailyMode: state.daily,
      averageReadout: state.daily ? null : fields['session-average'],
      linked: node.querySelector('.linked-cursor'), timeTag: node.querySelector('.plot-time'),
      timeTicks: node.querySelector('.time-ticks') };
    const secondaryTooltip = state.daily ? '' : secondaryLineTooltip(id);
    if (secondaryTooltip) {
      const button = fields['equal-weight'];
      button.title = secondaryTooltip;
      button.setAttribute('aria-pressed', String(showsSecondary(id)));
      button.addEventListener('click', () => {
        const visible = !showsSecondary(id);
        secondaryOverrides.set(id, visible);
        button.setAttribute('aria-pressed', String(visible));
        clearSelection(false);
        renderCharts(card);
        renderCursor();
        if (visible) refreshEqualWeights();
      });
    }
    const heading = node.querySelector('.card-heading');
    heading.title = '拖动插入，按住 Shift 拖动交换，双击放大或还原图表';
    heading.addEventListener('dblclick', event => {
      if (event.target.closest('button, input, a, [role="button"]')) return;
      event.preventDefault();
      toggleExpanded(card);
    });
    node.querySelector('[data-expand]').addEventListener('click', () => toggleExpanded(card));
    if (state.daily) quote.setAttribute('aria-label', '标的和日K读数');
    for (const element of [quote, ...quote.querySelectorAll('.price-readout, .quote-metrics')]) quoteObserver.observe(element);
    activeGestures().bind(card);
    function clearHover() {
      const view = state.daily ? daily : state;
      if (view.hovered?.id === id) {
        view.hovered = null;
        renderCursor();
      }
    }
    chart.addEventListener('pointerleave', clearHover);
    amountStrip.addEventListener('pointerenter', clearHover);
    return card;
  });
  watchlistGrid.replaceChildren(...cards.map(card => card.node));
  applyGrid();
  applySubplotLayout();
  byId('empty-list').hidden = cards.length > 0;
  for (const { node } of cards) observer.observe(node);
  if (state.daily) {
    syncDailyWindow();
    renderDailyCharts();
  }
  renderPlotStatuses();
  renderCursor();
}

const picker = byId('instrument-picker');
const search = byId('instrument-search');
const searchControl = search.closest('.watchlist-search');
const pickerResults = byId('instrument-results');
const levelFilter = byId('instrument-level');
const pickerFilters = [...picker.querySelectorAll('[data-picker-kind]')];
let pickerKind = 'all';
let pickerLimit = 60;

// Static catalog records keep their identity. Live metadata gets a fresh object in directory().
const searchIndex = new WeakMap();
const normalizeSearch = value => value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, '');
function searchFields(instrument) {
  if (!searchIndex.has(instrument)) {
    const { id, name, code, group, source, ancestors } = instrument;
    const entry = quoteInstruments.get(id);
    const fields = [name, code, source, group, entry?.source, entry?.group,
      instrumentClassification(instrument), ...(ancestors ?? [])]
      .filter(Boolean).flatMap(value => [normalizeSearch(value), normalizeSearch(abbreviatePickerText(value))]);
    searchIndex.set(instrument, { name: normalizeSearch(name), code: normalizeSearch(code), fields: [...new Set(fields)] });
  }
  return searchIndex.get(instrument);
}

function renderSearch() {
  const query = search.value.normalize('NFKC').toLocaleLowerCase().trim();
  const terms = query ? query.split(/\s+/) : [];
  const selected = new Set(state.lists[state.template]);
  const level = pickerKind === 'industries' ? Number(levelFilter.value) : 0;
  const matches = [...directory().values()].filter(instrument => {
    const { id, kind, retired } = instrument;
    if (retired || selected.has(id) || pickerKind !== 'all' && pickerKind !== kind ||
        level && instrument.level !== level) return false;
    if (!terms.length) return true;
    const { fields } = searchFields(instrument);
    return terms.every(term => fields.some(value => value.includes(term)));
  });
  const exact = instrument => query && (searchFields(instrument).name === query || searchFields(instrument).code === query);
  matches.sort((a, b) => Number(exact(b)) - Number(exact(a)) ||
    Number(b.kind === state.template) - Number(a.kind === state.template));
  pickerResults.replaceChildren(...matches.slice(0, pickerLimit).map(instrument => {
    const item = document.createElement('li');
    const add = document.createElement('button');
    add.type = 'button';
    add.dataset.instrumentResult = '';
    const name = document.createElement('span');
    name.className = 'instrument-result-name';
    name.textContent = abbreviatePickerText(instrument.name);
    if (instrument.ancestors?.length) {
      const ancestors = document.createElement('small');
      ancestors.textContent = abbreviatePickerText(instrument.ancestors.join(' / '));
      name.append(ancestors);
    }
    const detail = document.createElement('small');
    detail.textContent = [instrument.code, abbreviatePickerText(instrumentClassification(instrument))].join(' · ');
    add.append(name, detail);
    add.addEventListener('click', () => {
      saveList([...state.lists[state.template], instrument.id]);
      search.focus({ preventScroll: true });
      closePicker();
      renderSelection();
    });
    item.append(add);
    return item;
  }));
  if (matches.length > pickerLimit) {
    const item = document.createElement('li');
    const more = document.createElement('button');
    more.type = 'button';
    more.textContent = `显示更多 · 共 ${matches.length} 项`;
    more.addEventListener('click', () => {
      const position = pickerLimit;
      pickerLimit += 60;
      renderSearch();
      pickerResults.children[position]?.firstElementChild?.focus();
    });
    item.append(more);
    pickerResults.append(item);
  } else if (!matches.length) {
    const item = document.createElement('li');
    item.textContent = query || level ? '未找到可添加的标的' : '当前目录内的标的已全部添加';
    pickerResults.append(item);
  }
}

function setPickerKind(kind) {
  pickerKind = kind;
  pickerLimit = 60;
  byId('picker-level').hidden = kind !== 'industries' || !liveCatalogAvailable(activeFeed());
  for (const button of pickerFilters) button.setAttribute('aria-pressed', String(button.dataset.pickerKind === kind));
  renderSearch();
  pickerResults.scrollTop = 0;
}

function openPicker() {
  if (!picker.hidden) return;
  picker.hidden = false;
  setPickerKind(pickerKind);
}

function closePicker() {
  if (picker.hidden) return;
  picker.hidden = true;
  search.value = '';
  levelFilter.value = '';
  pickerKind = 'all';
}

function activateTemplate(scope) {
  if (state.template === scope) return;
  closePicker();
  resetPriceAlertQuotes(watchlistAlertIds());
  document.querySelector('[data-template][aria-pressed="true"]').setAttribute('aria-pressed', 'false');
  document.querySelector(`[data-template="${scope}"]`).setAttribute('aria-pressed', 'true');
  state.template = scope;
  state.hovered = null;
  state.expanded = null;
  applyGrid();
  const feed = activeFeed();
  if (state.daily) {
    state.snapshot = null;
    state.days = feed.days;
    state.baseWindow = state.window = fullSession;
    daily.hovered = daily.pinned = null;
    daily.window = daily.defaultWindow;
    renderSelection();
    return;
  }
  if (feed.mode === 'legacy') {
    renderCards();
    return;
  }
  state.snapshot = null;
  state.pinned = null;
  state.days = feed.days;
  byId('history-status').textContent = '';
  if (feed.snapshot) applySnapshot(feed.snapshot);
  else {
    state.baseWindow = state.window = fullSession;
    syncDayOptions();
    renderFeedStatus();
    renderCards();
  }
  refresh(feed);
  if (feed.days > 1 && feed.selection === marketSelection(feed)) chooseDays(feed.days);
}
for (const button of document.querySelectorAll('[data-template]')) {
  button.addEventListener('click', () => activateTemplate(button.dataset.template));
}
for (const button of pickerFilters) {
  button.addEventListener('click', () => setPickerKind(button.dataset.pickerKind));
}
for (const button of document.querySelectorAll('[data-days]')) {
  button.addEventListener('click', () => chooseDays(Number(button.dataset.days)));
}
priceAxisToggle.addEventListener('click', () => {
  clearSelection();
  state.hovered = null;
  state.symmetricPriceAxis = !state.symmetricPriceAxis;
  try { localStorage.setItem(priceAxisPreference, String(state.symmetricPriceAxis)); } catch {}
  renderCharts();
  renderCursor();
});
function bindChartSettings() {
  const toggle = byId('chart-settings-toggle');
  const panel = byId('chart-settings');
  const control = toggle.parentElement;
  const inputs = [...panel.querySelectorAll('input')];
  const warning = byId('chart-settings-warning');

  function syncControls() {
    for (const input of inputs) {
      const value = chartSettings[input.name];
      if (input.type === 'checkbox') input.checked = value;
      else {
        input.value = value;
        input.nextElementSibling.value = value + '%';
        input.setAttribute('aria-valuetext', value + '%');
      }
    }
  }
  function save({ name }) {
    try { localStorage.setItem(chartSettingKeys[name], String(chartSettings[name])); }
    catch { warning.hidden = false; }
  }
  let frame;
  let pending = {};
  function update(changes) {
    Object.assign(chartSettings, changes);
    Object.assign(pending, changes);
    syncControls();
    if ('showAverage' in changes) {
      state.showAverage = changes.showAverage;
      averageToggle.setAttribute('aria-pressed', String(state.showAverage));
    }
    if ('showEqualWeight' in changes) {
      secondaryOverrides.clear();
      for (const { fields } of cards) fields['equal-weight'].setAttribute('aria-pressed', String(changes.showEqualWeight));
      if (changes.showEqualWeight) refreshEqualWeights();
    }
    if (frame != null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const detail = pending;
      pending = {};
      if (!watchlistPanel.hidden && !state.daily && Object.keys(detail).some(key => key !== 'showAveragePrice')) {
        renderCharts();
        renderCursor();
      }
      window.dispatchEvent(new CustomEvent('onechart-chart-settings', { detail }));
    });
  }
  for (const input of inputs) {
    input.addEventListener('input', () => {
      const value = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
      update({ [input.name]: value });
    });
    input.addEventListener('change', () => save(input));
  }
  byId('reset-chart-settings').addEventListener('click', () => {
    update(defaultChartSettings);
    inputs.forEach(save);
  });

  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !control.contains(event.target)) setOpen(false);
  });
  control.addEventListener('focusout', event => {
    if (event.relatedTarget && !control.contains(event.relatedTarget)) setOpen(false);
  });
  control.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return;
    event.preventDefault();
    setOpen(false);
    toggle.focus({ preventScroll: true });
  });
  syncControls();
  averageToggle.setAttribute('aria-pressed', String(state.showAverage));
  control.hidden = false;
}
bindChartSettings();
for (const [button, setting] of [[averageToggle, 'showAverage'], [turnoverToggle, 'showTurnover']]) {
  button.addEventListener('click', () => {
    clearSelection(false);
    state[setting] = !state[setting];
    button.setAttribute('aria-pressed', String(state[setting]));
    renderCharts();
    renderCursor();
  });
}
for (const button of subplotButtons) {
  button.addEventListener('click', () => {
    if (state.subplot === button.dataset.subplot) return;
    state.subplot = button.dataset.subplot;
    try { localStorage.setItem(subplotPreference, state.subplot); } catch {}
    updateSubplot();
  });
}
subplotOverlayToggle.addEventListener('click', () => {
  state.subplotOverlay = !state.subplotOverlay;
  try { localStorage.setItem(subplotOverlayPreference, String(state.subplotOverlay)); } catch {}
  updateSubplot();
});
watchlistGrid.addEventListener('click', event => {
  if (!event.target.closest('button[data-amount-axis-toggle]')) return;
  state.amountAxis = state.amountAxis === 'total' ? 'delta' : 'total';
  updateSubplot();
});
for (const button of document.querySelectorAll('button[data-columns]')) {
  button.addEventListener('click', () => {
    clearSelection();
    const columns = Number(button.dataset.columns);
    if (mobileWatchlist.matches) state.mobileColumns = Math.min(2, columns);
    else state.columnsByTemplate[state.template] = columns;
    applyGrid();
    renderCharts();
    renderCursor();
  });
}
byId('empty-add').addEventListener('click', () => {
  search.focus();
  openPicker();
});
search.addEventListener('focus', openPicker);
search.addEventListener('click', openPicker);
search.addEventListener('input', () => {
  picker.hidden = false;
  setPickerKind(pickerKind);
});
searchControl.addEventListener('focusout', event => {
  if (event.relatedTarget && !searchControl.contains(event.relatedTarget)) closePicker();
});
searchControl.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape' && !picker.hidden) {
    event.preventDefault();
    search.focus({ preventScroll: true });
    closePicker();
    return;
  }
  if (event.target !== search) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    openPicker();
    pickerResults.querySelector('button[data-instrument-result]')?.focus();
  } else if (event.key === 'Enter' && !picker.hidden && search.value.trim()) {
    const results = pickerResults.querySelectorAll('button[data-instrument-result]');
    if (results.length === 1) {
      event.preventDefault();
      results[0].click();
    }
  }
});
levelFilter.addEventListener('change', () => setPickerKind(pickerKind));
byId('reset-template').addEventListener('click', () => {
  saveList([...templateDefaults()]);
  renderSelection();
  document.querySelector('[data-template][aria-pressed="true"]').focus();
});
byId('minute').addEventListener('input', event => {
  clearSelection();
  pinObservation(Number(event.target.value));
});
document.addEventListener('pointerdown', event => {
  if (!searchControl.contains(event.target)) closePicker();
  if (watchlistPanel.hidden || event.button !== 0 ||
      event.target.closest('canvas, .card-heading, button, a, input, select, textarea, [role="button"], #instrument-picker')) return;
  if (state.daily ? daily.pinned != null : state.pinned != null) {
    if (state.daily) pinDailyObservation(null);
    else pinObservation(null);
  }
});
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || watchlistPanel.hidden) return;
  if (state.daily && daily.pinned != null) pinDailyObservation(null);
  else if (state.pinned != null) pinObservation(null);
});
byId('full-session').addEventListener('click', () => setWindow(state.baseWindow));
byId('full-daily-range').addEventListener('click', () => dailyGestures.setWindow(daily.defaultWindow));
dailyMacdToggle.addEventListener('click', () => {
  clearSelection(false);
  daily.hovered = null;
  daily.showMacd = !daily.showMacd;
  dailyMacdToggle.setAttribute('aria-pressed', String(daily.showMacd));
  renderDailyCharts();
  renderDailyCursor();
});
addEventListener('onechart-theme-change', () => {
  renderCharts();
  renderCursor();
});

function fetchMarketFile(feed, path, cache = 'default', selection = marketSelection(feed), params = {}) {
  const category = feed.scope === 'industries' || feed.scope === 'concepts';
  const route = category ? `${feed.scope}/${path}` : path;
  const url = new URL(route, feedBase);
  if (selection) url.searchParams.set('ids', selection);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const request = route => marketRequest(route, 8_000, cache);
  if (params.progress && tdxSelection(selection) && selection.split(',').length <= 16 &&
      (path === 'session-today-v1.json' || path.startsWith('session-previous/'))) {
    feed.sessionReader ??= createSessionReader();
    return feed.sessionReader(url, request);
  }
  return request(url);
}

async function jsonResponse(response) {
  if (!response.ok) throw new Error('Market session unavailable');
  return response.json();
}

function selectedQuotes(selection) {
  return selection?.split(',').map(id => quoteInstruments.get(id)).filter(Boolean) ?? [];
}

async function fetchToday(feed, selection, params, generation) {
  const proxy = ids => fetchMarketFile(feed, 'session-today-v1.json', 'no-cache', ids, params);
  const direct = await browserQuotes?.today(selectedQuotes(selection)).catch(() => null);
  if (feed.generation !== generation) return {};
  if (!direct) return { response: await proxy(selection) };
  const { snapshot, missing } = direct;
  if (!missing.length) return { raw: snapshot };
  const pending = proxy(missing.join(',')).catch(() => null);
  // Cold start only. Alerts, history and secondary quotes run once after the merge.
  if (!feed.snapshot && !state.snapshot && activeFeed() === feed && !state.daily &&
      !watchlistPanel.hidden && !document.hidden && snapshot.previousDate) {
    feed.pending = true;
    showFeedSnapshot(feed, parseSnapshot(snapshot));
  }
  const response = await pending;
  const fallback = response?.ok ? await response.json().catch(() => null) : null;
  if (fallback?.schema === snapshot.schema && Array.isArray(fallback.instruments) && fallback.date > snapshot.date) return { raw: fallback };
  const combined = fallback?.schema === snapshot.schema && Array.isArray(fallback.instruments) && fallback.date === snapshot.date ?
    mergeQuoteSnapshots(fallback, { ...snapshot, previousDate: fallback.previousDate ?? snapshot.previousDate,
      historyDates: fallback.previousDate ? [fallback.previousDate] : snapshot.historyDates }, selection.split(',')) : snapshot;
  return { raw: { ...combined, pending: response?.status === 202 || fallback?.pending === true } };
}

function matchesSession(history, current) {
  return Boolean(history && current && (!history.sessionDate || history.sessionDate === current.date) &&
    (current.previousDate === null ? history.sessionDate === current.date && history.asOf < current.date :
      history.asOf === current.previousDate) &&
    (history.sample === true) === (current.sample === true));
}

function parseMarketSnapshot(current, previousFile, historyFile) {
  const prior = matchesSession(previousFile, current) ? previousFile : null;
  const full = matchesSession(historyFile, current) ? historyFile : null;
  const loaded = prior && full ? combineMarketArchives(full, { ...prior, historyDates: full.historyDates }) : prior ?? full;
  return parseSnapshot(loaded ? withMarketHistory(current, loaded) : current);
}

async function loadPrevious(feed, current, follow = false) {
  if (state.daily || watchlistPanel.hidden) return;
  if (!current.previousDate && current.instruments.every(({ historyMode }) => historyMode === 'observed')) return;
  const selection = feed.selection;
  const generation = feed.generation;
  const last = feed.previousAttempt?.date === current.date && feed.previousAttempt?.generation === generation &&
    feed.previousAttempt?.previousDate === current.previousDate ? feed.previousAttempt : null;
  const now = Date.now();
  if (last && (last.inFlight || !follow && now - last.started < 1_000)) return;
  const haveFile = matchesSession(feed.previous, current) || matchesSession(feed.archive, current);
  const haveEmbedded = current.instruments.every(instrument =>
    instrument?.previous?.length || instrument?.history?.[current.previousDate]?.length);
  const missingComparison = [...feed.snapshot.instruments.values()].some(({ points }) =>
    points.slice(-MINUTES).some(point => point.today !== null && point.previous === null));
  if ((haveFile || haveEmbedded) && !missingComparison) {
    // A partial today packet can look complete when its two late instruments
    // are still missing. Follow only if some selected prices are not here yet.
    if (!follow || selection.split(',').every(id => feed.snapshot.instruments.get(id)?.latest >= 0)) return;
  }
  if (last?.timer) clearTimeout(last.timer);
  const attempt = { date: current.date, previousDate: current.previousDate, generation, inFlight: true,
    pending: false, started: now, firstStarted: last?.firstStarted ?? now };
  feed.previousAttempt = attempt;
  if (activeFeed() === feed) renderPlotStatuses();
  try {
    const path = `session-previous/${current.previousDate ?? 'latest'}.json`;
    const params = { date: current.date };
    const hasThsBoard = selection?.split(',').some(id => id.startsWith('ths:'));
    if ((feed.scope !== 'indices' || hasThsBoard) && !document.body.hasAttribute('data-replay')) params.progress = 1;
    if (follow) params.follow = 1;
    const direct = await browserQuotes?.previous(selectedQuotes(selection), current).catch(() => null);
    if (feed.today?.date !== current.date || feed.generation !== generation) return;
    let history = direct?.archive;
    if (!direct || direct.missing.length) {
      const response = await fetchMarketFile(feed, path, 'no-cache', direct ? direct.missing.join(',') : selection, params)
        .catch(() => null);
      attempt.pending = response?.status === 202;
      const fallback = response?.ok ? await response.json().catch(() => null) : null;
      if (matchesSession(fallback, current) && fallback.historyDates?.length === 1) {
        history = history ? combineMarketArchives(fallback, history) : fallback;
        attempt.pending ||= fallback.pending === true;
      }
    }
    if (!history) return;
    if (feed.today?.date !== current.date || feed.generation !== generation) return;
    if (!matchesSession(history, feed.today) || history.historyDates?.length !== 1) throw new Error('Invalid previous session');
    const combined = combineMarketArchives(matchesSession(feed.previous, feed.today) ? feed.previous : null, history);
    if (browserQuotes && feed.today.previousDate === null) {
      feed.today = { ...feed.today, previousDate: history.asOf, historyDates: [history.asOf] };
    }
    const next = parseMarketSnapshot(feed.today, combined, feed.archive);
    feed.previous = combined;
    showFeedSnapshot(feed, next);
  } catch {
    // The next quote poll will also retry an incomplete comparison.
  } finally {
    attempt.inFlight = false;
    if (activeFeed() !== feed || feed.previousAttempt !== attempt || feed.generation !== generation) return;
    const remaining = 24_000 - (Date.now() - attempt.firstStarted);
    if (attempt.pending && remaining >= 1_100) {
      const join = !last && feed.scope !== 'indices' && tdxSelection(selection) && !document.body.hasAttribute('data-replay');
      attempt.timer = setTimeout(() => {
        if (!document.hidden && activeFeed() === feed && feed.previousAttempt === attempt &&
            feed.generation === generation && feed.today?.date === current.date &&
            feed.today?.previousDate === current.previousDate) loadPrevious(feed, feed.today, join);
      }, join ? 0 : follow ? tdxRetryDelay('previous', Date.now() - attempt.started) : 1_100);
    }
    renderPlotStatuses();
  }
}

function chooseDays(days) {
  if (state.daily) return;
  const feed = activeFeed();
  clearTimeout(feed.historyRequest?.timer);
  feed.historyRequest = null;
  const message = byId('history-status');
  message.textContent = '';
  if (days > 1 && feed.today && !feed.today.previousDate &&
      feed.today.instruments.every(({ historyMode }) => historyMode === 'observed')) {
    message.textContent = '所选标的暂只有当日分时';
    return;
  }
  state.days = days;
  feed.days = days;
  state.baseWindow = sessionWindow(days, syncDayOptions());
  setWindow(state.baseWindow);
  if (days > 1 && feed.mode === 'split' && feed.today && feed.selection === marketSelection(feed)) {
    const request = { date: feed.today.date, days, generation: feed.generation, selection: feed.selection, retries: 0 };
    feed.historyRequest = request;
    loadHistory(feed, request);
  }
}

function missingHistory(feed, request) {
  return request.selection.split(',').filter(id => id &&
    !historyCoverage(feed.snapshot, feed.snapshot.instruments.get(id), request.days).archiveComplete);
}

async function loadHistory(feed, request) {
  const current = () => !state.daily && activeFeed() === feed && feed.historyRequest === request && feed.today?.date === request.date &&
    feed.generation === request.generation && feed.selection === request.selection && !watchlistPanel.hidden && !document.hidden;
  if (!current()) return;
  const ids = missingHistory(feed, request);
  const message = byId('history-status');
  if (!ids.length) {
    message.textContent = '';
    return;
  }
  message.textContent = '正在读取历史分时';
  let pending = false;
  let failed = false;
  try {
    const path = `session-history/${feed.today.previousDate ?? 'latest'}.json`;
    const params = { date: request.date, days: request.days };
    if (!document.body.hasAttribute('data-replay')) params.progress = 1;
    const response = await fetchMarketFile(feed, path, 'no-cache', ids.join(','), params);
    if (!current()) return;
    pending = response.status === 202;
    if (!pending) {
      const history = await jsonResponse(response);
      if (!current()) return;
      if (!matchesSession(history, feed.today)) throw new Error('Wrong market archive');
      const prior = matchesSession(feed.archive, feed.today) ? feed.archive : null;
      const historyDates = [...new Set([...(prior?.historyDates ?? []), ...history.historyDates])].sort();
      const archive = combineMarketArchives(prior, { ...history, historyDates });
      const next = parseMarketSnapshot(feed.today, feed.previous, archive);
      feed.archive = archive;
      showFeedSnapshot(feed, next);
      // Older origins can return a partial archive without saying the request is still in progress.
      pending = history.pending !== false;
    }
  } catch {
    failed = true;
  }
  if (!current()) return;
  if (!missingHistory(feed, request).length) {
    message.textContent = '';
    return;
  }
  const retryDelay = historyRetryDelays[request.retries];
  if ((pending || failed) && retryDelay !== undefined) {
    request.retries++;
    request.timer = setTimeout(() => loadHistory(feed, request), retryDelay);
    return;
  }
  message.textContent = failed ? '历史分时暂未取齐 · 可重试' : '部分标的历史缺档';
}

function renderFeedStatus() {
  const status = byId('data-status');
  if (state.daily) {
    const available = cards.filter(card => !card.instrument.retired);
    const latest = daily.dates.at(-1);
    const records = available.map(card => daily.records.get(card.instrument.id));
    const covered = records.filter(record => record?.bars.length).length;
    delete status.dataset.sample;
    delete status.dataset.date;
    const loading = Boolean(daily.request || daily.retryTimer);
    status.toggleAttribute('data-delayed', !loading && covered < available.length || records.some(record => record?.stale));
    status.textContent = latest ? `真实行情 · 截至 ${latest}${records.some(record => record?.forming === latest) ? ' · 盘中' : ''}${
      covered < available.length ? ` · ${covered}/${available.length} 已取得` : ''}` : loading ? '正在读取真实日K…' :
      available.length ? '真实日K暂未取得 · 自动重试' : '暂无待更新标的';
    return;
  }
  const active = state.snapshot;
  if (active) {
    status.dataset.date = active.date;
    showBoardDate(active.date);
  } else delete status.dataset.date;
  const feed = activeFeed();
  const selected = marketSelection(feed);
  if (!selected && !previewSnapshot) {
    delete status.dataset.sample;
    status.removeAttribute('data-delayed');
    status.textContent = '暂无待更新标的';
    return;
  }
  const failed = feed.failed && !hasCompleteClosingSnapshot(active, selected.split(','), watchlistSchedule);
  if (!active) {
    delete status.dataset.sample;
    status.toggleAttribute('data-delayed', failed);
    status.textContent = failed ? '分时数据暂不可用' : '正在读取分时数据';
    return;
  }
  const expected = expectedMarketSlot(active);
  const delayed = expected != null && expected - active.through >= 2;
  const mode = active.sample ? (document.body.hasAttribute('data-replay') ? '模拟回放 · ' : '合成样例 · ') : '';
  status.dataset.sample = active.sample;
  status.toggleAttribute('data-delayed', delayed || failed);
  const warning = failed ? ' · 更新暂不可用' : delayed ? ' · 更新延迟' : '';
  const message = `${mode}更新至 ${minuteLabel(active.through)}${warning}`;
  if (status.textContent !== message) status.textContent = message;
}

function showFeedSnapshot(feed, next) {
  feed.snapshot = next;
  if (activeFeed() === feed && !state.daily) applySnapshot(next);
}

function applySnapshot(next) {
  const active = state.snapshot;
  const datesChanged = !active || next.dates.length !== active.dates.length ||
    next.dates.some((date, index) => date !== active.dates[index]);
  state.snapshot = next;
  const available = syncDayOptions();
  if (datesChanged && ['pan', 'price-level'].includes(gestures.selection?.mode)) clearSelection(false);
  if (datesChanged && active?.date === next.date && state.days === 1 && state.window.end >= active.dates.length * MINUTES - MINUTES) {
    const shift = (next.dates.length - active.dates.length) * MINUTES;
    const anchored = state.window === state.baseWindow;
    state.baseWindow = sessionWindow(1, available);
    state.window = anchored ? state.baseWindow : { start: state.window.start + shift, end: state.window.end + shift };
    if (state.pinned != null) state.pinned += shift;
    if (state.hovered) state.hovered.slot += shift;
    const selection = gestures.selection;
    if (selection) {
      selection.start.slot += shift;
      if (selection.end !== selection.start) selection.end.slot += shift;
    }
  } else if (datesChanged) {
    clearSelection();
    state.pinned = null;
    state.hovered = null;
    state.baseWindow = sessionWindow(state.days, available);
    state.window = state.baseWindow;
  }
  renderFeedStatus();
  const instruments = directory();
  const selected = state.lists[state.template].filter(id => instruments.has(id));
  const updateCards = cards.length === selected.length && cards.every(({ instrument, dailyMode }, index) => {
    const current = instruments.get(selected[index]);
    return dailyMode === state.daily && current.id === instrument.id && current.name === instrument.name && current.code === instrument.code;
  });
  if (updateCards) {
    // A delayed board, history packet or identical quote refresh must not
    // repaint all the other canvases. Range/theme/resize changes still draw all.
    const incremental = !datesChanged && state.days === 1 && active.sample === next.sample &&
      active.through === next.through && !gestures.selection;
    const changed = cards.filter(card => {
      const prior = card.instrument;
      card.instrument = instruments.get(prior.id);
      return !incremental || !card.plots[0].geometry || !sameChartSeries(prior, card.instrument);
    });
    if (changed.length) renderCharts(null, changed);
    if (changed.length < cards.length) renderPlotStatuses();
    renderCursor();
  } else {
    const focusedId = cards.find(card => card.node.contains(document.activeElement))?.instrument.id;
    renderCards();
    cards.find(card => card.instrument.id === focusedId)?.node.querySelector('[data-remove]').focus();
  }
}

async function refresh(feed = activeFeed()) {
  if (state.daily) return refreshDaily();
  if (watchlistPanel.hidden || feed.loading || gestures.selection?.pointerId != null) return;
  const selected = marketSelection(feed);
  const generation = feed.generation;
  if (!selected && !previewSnapshot && feed.mode !== 'legacy' && !document.body.hasAttribute('data-replay')) return;
  const started = Date.now();
  feed.loading = true;
  clearTimeout(feed.progressTimer);
  try {
    let raw;
    let tag;
    let mode = feed.mode;
    if (previewSnapshot) {
      raw = JSON.parse(previewSnapshot.textContent);
      if (raw.sample !== true) throw new Error('Invalid preview snapshot');
      mode = 'legacy';
    } else {
      if (mode !== 'legacy') {
        const params = document.body.hasAttribute('data-replay') ? {} : { progress: 1 };
        if (params.progress && feed.pending && feed.progressRetries === 1 && tdxSelection(selected)) params.follow = 1;
        const { response, raw: direct } = await fetchToday(feed, selected, params, generation);
        if (feed.generation !== generation) return;
        if (direct) {
          raw = direct;
          mode = 'split';
        } else if (response.status === 202) {
          feed.pending = true;
          feed.failed = false;
          if (activeFeed() === feed) renderPlotStatuses();
          return;
        } else if (response.status !== 404 || mode === 'split' || feed.scope !== 'indices') {
          tag = response.headers.get('ETag');
          if (tag && tag === feed.todayTag && feed.selection === selected && !feed.failed) {
            const pending = feed.today.pending === true;
            if (!pending) feed.checkedAt = started;
            if (feed.pending !== pending) {
              feed.pending = pending;
              if (activeFeed() === feed) renderPlotStatuses();
            }
            if (activeFeed() === feed) loadPrevious(feed, feed.today);
            return;
          }
          raw = await jsonResponse(response);
          mode = 'split';
        }
      }
      if (mode !== 'split') {
        raw = await fetchMarketFile(feed, 'session-v1.json', 'no-cache').then(jsonResponse);
        mode = 'legacy';
      }
    }
    if (mode !== 'legacy' && feed.generation !== generation) return;
    if (browserQuotes && mode === 'split' && feed.today) {
      raw = mergeQuoteSnapshots(feed.today, raw, selected.split(','));
    }
    const next = parseMarketSnapshot(raw, feed.previous, feed.archive);
    const previousSnapshot = feed.snapshot;
    const changedSelection = selected !== feed.selection;
    if (previousSnapshot && (next.date < previousSnapshot.date ||
        !changedSelection && next.date === previousSnapshot.date && next.through < previousSnapshot.through)) return;
    feed.pending = raw.pending === true;
    feed.mode = mode;
    feed.checkedAt = started;
    feed.todayTag = tag;
    feed.selection = selected;
    feed.today = raw;
    if (!matchesSession(feed.archive, raw)) feed.archive = null;
    if (!matchesSession(feed.previous, raw)) feed.previous = null;
    feed.failed = false;
    if (!next.sample && activeFeed() === feed && !watchlistPanel.hidden && !document.hidden) {
      if (changedSelection) resetPriceAlertQuotes([...watchlistAlertIds(), ...[...next.instruments.keys()].filter(watchlistOwnsAlert)]);
      const sources = new Map(raw.instruments.map(({ id, priceSourceSlots }) => [id, priceSourceSlots]));
      const offset = (next.dates.length - 1) * MINUTES;
      for (const item of next.instruments.values()) {
        if (!watchlistOwnsAlert(item.id)) continue;
        const fallback = sources.get(item.id);
        observePriceAlerts(item.id, item.name, { date: next.date, through: item.latest, offset,
          points: item.points, averages: item.averages, source: `${item.source}|${item.priceSource ?? ''}`,
          fallback: Array.isArray(fallback) ? new Set(fallback) : null });
      }
    }
    showFeedSnapshot(feed, next);
    if (mode === 'split' && activeFeed() === feed && !watchlistPanel.hidden && !state.daily) {
      loadPrevious(feed, raw);
      if (feed.days > 1 && (changedSelection || previousSnapshot?.previousDate !== next.previousDate)) chooseDays(feed.days);
    }
  } catch {
    if (feed.generation !== generation) return;
    if (!state.daily && activeFeed() === feed && feed.snapshot && !feed.snapshot.sample) {
      const schedule = await readMarketSchedule(feedBase);
      if (feed.generation !== generation) return;
      if (schedule) watchlistSchedule = schedule;
    }
    feed.pending = false;
    feed.failed = true;
    if (activeFeed() === feed && feed.failed) {
      if (!watchlistPanel.hidden) resetPriceAlertQuotes(watchlistAlertIds());
      renderFeedStatus();
      renderPlotStatuses();
      renderCursor();
    }
  } finally {
    feed.loading = false;
    if (activeFeed() === feed) refreshEqualWeights();
    if (!feed.pending && !feed.failed) feed.progressRetries = 0;
    // Join the running batch once. Slow replies and older servers still use
    // the regular backoff, with the same number of attempts as before.
    let retryDelay = progressRetryDelays[feed.progressRetries];
    if (tdxSelection(selected) && !document.body.hasAttribute('data-replay')) {
      if (feed.progressRetries === 0) retryDelay = 0;
      if (feed.progressRetries === 1) retryDelay = tdxRetryDelay('today', Date.now() - started);
    }
    if (activeFeed() === feed && feed.generation !== generation) refresh(feed);
    else if (activeFeed() === feed && feed.pending && !document.hidden && !watchlistPanel.hidden && retryDelay !== undefined) {
      feed.progressTimer = setTimeout(() => {
        if (activeFeed() !== feed || feed.generation !== generation || document.hidden || watchlistPanel.hidden) return;
        feed.progressRetries++;
        refresh(feed);
      }, retryDelay);
    }
  }
}

chartMode.hidden = !dailyAvailable;
if (dailyAvailable) {
  updateChartModeToggle(chartMode, state.daily);
  bindChartModeToggle(chartMode, setChartMode);
  watchlistGrid.tabIndex = -1;
  watchlistGrid.addEventListener('click', event => {
    if (event.button !== 0 || !event.target.matches('.chart canvas')) return;
    watchlistGrid.focus({ preventScroll: true });
  });
  watchlistGrid.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || watchlistPanel.hidden || !picker.hidden) return;
    const quoteFocused = event.target.matches('.quote-line');
    if (!quoteFocused && event.target !== watchlistGrid) return;
    const id = quoteFocused ? cards.find(({ node }) => node.contains(event.target))?.instrument.id : null;
    event.preventDefault();
    setChartMode(!state.daily);
    if (id) cards.find(({ instrument }) => instrument.id === id)?.node.querySelector('.quote-line')?.focus({ preventScroll: true });
  });
}
if (etfAvailable && parameters.get('template') === 'etfs') activateTemplate('etfs');
if (dailyAvailable && parameters.get('view') === 'daily') setChartMode(true);
else if (!watchlistPanel.hidden) renderCards();
window.addEventListener('onechart-board-view', ({ detail }) => {
  resetPriceAlertQuotes(watchlistAlertIds());
  if (detail !== 'watchlist' && detail !== 'all') {
    finishCardDrag();
    closePicker();
    clearSelection(false);
    state.hovered = null;
    return;
  }
  if (!cards.length) renderCards();
  else applyGrid();
  // Revealing the grid triggers the canvas ResizeObserver before paint.
  if (wakeWatchlist) wakeWatchlist();
  else refresh();
  if (activeFeed().days > 1) chooseDays(activeFeed().days);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !watchlistPanel.hidden && activeFeed().days > 1) chooseDays(activeFeed().days);
});
window.addEventListener('resize', () => {
  finishCardDrag();
  if (mobileWatchlist.matches && state.mobileColumns == null) applyGrid();
});
if (previewSnapshot) refresh();
else if (document.body.hasAttribute('data-replay')) {
  async function poll() {
    if (!document.hidden) await refresh();
    setTimeout(poll, 4_000);
  }
  poll();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
} else {
  function remainingPollTime(feed) {
    if (state.daily || feed.mode !== 'split' || !feed.snapshot || feed.pending || feed.failed ||
        !feed.checkedAt || feed.selection !== marketSelection(feed) ||
        !feed.selection?.split(',').every(id => feed.snapshot.instruments.has(id))) return 0;
    const now = Date.now();
    if (Math.floor(now / 60_000) !== Math.floor(feed.checkedAt / 60_000)) return 0;
    return Math.max(0, feed.checkedAt + 20_000 - now);
  }
  wakeWatchlist = marketPolling(feedBase, async () => {
    if (!state.daily && activeFeed().failed) renderFeedStatus();
    // A rapid tab switch should neither start another quote batch nor
    // postpone the existing poll. Incomplete comparisons may still recover.
    const current = activeFeed();
    if (remainingPollTime(current)) {
      loadPrevious(current, current.today);
      return false;
    }
    await refresh();
    if (state.daily) return cards.some(({ instrument }) => !instrument.retired &&
      (!daily.records.get(instrument.id)?.bars.length || daily.records.get(instrument.id).stale));
    const feed = activeFeed();
    return !feed.snapshot || feed.failed || feed.pending;
  }, () => remainingPollTime(activeFeed()) || (activeFeed().mode === 'legacy' ? 60_000 : 20_000),
  () => !watchlistPanel.hidden);
  wakeWatchlist();
}
