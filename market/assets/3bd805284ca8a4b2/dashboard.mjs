import { combineMarketArchives, dayOptions, defaults, equalWeightSchema, expectedMarketSlot, historyCoverage, instrumentGroups, leadingPairs, marketPolling, MINUTES, minuteLabel, parseSnapshot, readLists, secondaryCode, sessionWindow, shortDate, showBoardDate, templateColumns, templates, withMarketHistory } from './session.mjs';
import { amountLabel, chartsStyle, drawChart, formatChartValue as format, fullSession, renderComparison, slotAt, slotX } from './charts.mjs';
import { createChartGestures } from './chart-gestures.mjs';
import { observePriceAlerts, renderAverageAlert, resetPriceAlertQuotes } from './price-alerts.mjs';
import { catalog, retiredInstruments } from './catalog.mjs';
import { browserQuotesFor, mergeQuoteSnapshots } from './market-quotes.mjs';

const byId = id => document.getElementById(id);
const watchlistPanel = byId('board-watchlist');
const mobileWatchlist = matchMedia('(max-width: 850px)');
const storageKey = 'onechart.market-dashboard.lists';
const priceAxisPreference = 'onechart.market-dashboard.symmetric-price-axis';
const priceAxisToggle = byId('price-axis-toggle');
const equalWeightPreference = 'onechart.market-dashboard.show-equal-weight';
const equalWeightToggle = byId('equal-weight-toggle');
const amountOverlayPreference = 'onechart.market-dashboard.amount-overlay';
const amountOverlayToggle = byId('amount-overlay-toggle');
const previewSnapshot = byId('preview-snapshot');
const feedBase = new URL(document.querySelector('meta[name="market-data-base"]')?.content ?? './data/', document.baseURI);
const progressRetryDelays = [1_000, 2_000, 4_000];
const historyRetryDelays = [...progressRetryDelays, 8_000];
const baseInstruments = Object.values(instrumentGroups).flat();
const quoteInstruments = new Map([...baseInstruments, ...catalog].map(instrument => [instrument.id, instrument]));
const browserQuotes = browserQuotesFor(feedBase);
const state = {
  template: 'indices', lists: readLists(), snapshot: null, pinned: null, hovered: null,
  days: 1, columnsByTemplate: {}, expanded: null, baseWindow: fullSession, window: fullSession,
  symmetricPriceAxis: false, showEqualWeight: true, amountOverlay: false,
};
const feeds = Object.fromEntries(Object.keys(instrumentGroups).map(scope => [scope, {
  scope, days: 1, generation: 0, progressRetries: 0,
}]));
const activeFeed = () => feeds.indices.mode === 'legacy' ? feeds.indices : feeds[state.template];
const hiddenLatestRules = new Set();
const equalWeights = new Map();
let cards = [];
const overviewForAlerts = byId('market-overview');
const watchlistAlertIds = () => cards.map(card => card.instrument.id).filter(watchlistOwnsAlert);
function watchlistOwnsAlert(id) {
  return id !== 'csi:000985' || !overviewForAlerts || Boolean(overviewForAlerts.closest('[hidden]'));
}
const gestures = createChartGestures({ state, getCards: () => cards, getDates: () => state.snapshot?.dates ?? [],
  hasData: () => Boolean(state.snapshot),
  renderCharts, renderCursor });
const { bind: bindChartGestures, clearSelection, setWindow } = gestures;
let gridScroll = 0;
let wakeWatchlist;

try {
  state.symmetricPriceAxis = localStorage.getItem(priceAxisPreference) === 'true';
  state.showEqualWeight = localStorage.getItem(equalWeightPreference) !== 'false';
  state.amountOverlay = localStorage.getItem(amountOverlayPreference) === 'true';
  state.lists = readLists(JSON.parse(localStorage.getItem(storageKey)));
} catch { /* Use defaults when stored settings are unavailable. */ }

function saveList(ids, scope = state.template) {
  state.lists[scope] = ids;
  const feed = feeds[scope];
  feed.generation++;
  feed.progressRetries = 0;
  clearTimeout(feed.historyRequest?.timer);
  try { localStorage.setItem(storageKey, JSON.stringify(state.lists)); } catch {}
}

function liveCatalogAvailable(feed) {
  return document.body.hasAttribute('data-live-preview') || feed.today?.selectable === true;
}

function directory(scope = state.template) {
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

function instrumentClassification({ kind, group, source }) {
  return group ?? [source, templates[kind]].filter(Boolean).join(' · ');
}

function marketSelection(feed) {
  return state.lists[feed.scope].filter(id => !retiredInstruments.has(id)).join(',');
}

function renderSelection() {
  renderCards();
  renderFeedStatus();
  const feed = activeFeed();
  if (feed.mode !== 'legacy' && marketSelection(feed) !== (feed.selection ?? '')) refresh(feed);
}

function templateDefaults() {
  const ids = defaults[state.template];
  const feed = activeFeed();
  return feed.mode === 'split' && !liveCatalogAvailable(feed) && !state.snapshot?.instruments.has('tdx:880823')
    ? ids.filter(id => id !== 'tdx:880823') : ids;
}

function showValue(element, value, unit = '', signed = false) {
  element.textContent = format(value, unit, signed);
  element.dataset.tone = signed && value > 0 ? 'up' : signed && value < 0 ? 'down' : '';
}

function drawLabels(container, ticks, coordinate) {
  container.replaceChildren(...ticks.map(({ label, at }) => {
    const node = document.createElement('span');
    node.textContent = label;
    node.style[coordinate] = `${at}px`;
    return node;
  }));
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

function secondaryLineFor(instrument) {
  if (!state.showEqualWeight) return null;
  const day = Math.floor(state.window.start / MINUTES);
  const date = state.snapshot?.date;
  if (!date || state.snapshot.dates[day] !== date || day !== Math.floor(state.window.end / MINUTES)) return null;
  const series = equalWeights.get(instrument.id);
  return series?.date === date ? series : null;
}

async function refreshEqualWeights() {
  const date = state.snapshot?.date;
  if (watchlistPanel.hidden || !state.showEqualWeight || !date || previewSnapshot || document.hidden) return;
  const now = Date.now();
  const requests = new Map();
  for (const { node, instrument } of cards) {
    const { id, latest } = instrument;
    if (node.hidden || !(latest >= 0) || !secondaryCode(id)) continue;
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
      const data = await fetch(url, { signal: AbortSignal.timeout(4_000), cache: 'no-cache' })
        .then(response => response.ok ? response.json() : null).catch(() => null);
      if (data?.schema === equalWeightSchema && data.date === date && Array.isArray(data.instruments)) records.push(...data.instruments);
    }
    let updated = false;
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
      updated = true;
    }
    if (updated && !gestures.selection && state.snapshot?.date === date && cards.some(card => secondaryLineFor(card.instrument))) {
      renderCharts();
      renderCursor();
    }
  } catch { /* Optional data never affects the market feed or its status. */ }
}

function renderPointer(card) {
  const { instrument, plots, linked, timeTag } = card;
  const pointer = state.hovered;
  const slot = pointer?.slot ?? state.pinned;
  const source = pointer?.id === instrument.id;
  const width = plots[0].canvas.clientWidth;
  const mainGeometry = plots[0].geometry;
  linked.hidden = slot == null || !mainGeometry;
  timeTag.hidden = linked.hidden || !source;
  if (!linked.hidden) {
    const x = slotX(width, slot, state.window, mainGeometry);
    linked.style.left = `${x}px`;
    if (!timeTag.hidden) {
      showTime(timeTag, slot);
      timeTag.style.left = `${Math.max(timeTag.offsetWidth / 2, x)}px`;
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
        const delta = instrument.points?.[slot]?.delta;
        if (Number.isFinite(delta)) {
          y = geometry.y(delta);
          label = geometry.axisLabel(delta);
        }
      }
    }
    const visible = Number.isFinite(y) && y >= geometry.top && y <= geometry.bottom;
    cursorRule.hidden = !visible;
    cursorTag.hidden = !visible;
    if (!visible) continue;
    cursorRule.style.top = cursorTag.style.top = `${y}px`;
    cursorTag.textContent = label;
  }
}

function renderCursor() {
  const { start, end } = state.window;
  const through = Math.min(state.snapshot?.throughSlot ?? -1, end);
  const cursor = state.hovered?.slot ?? state.pinned;
  const slot = cursor ?? (through >= start ? through : null);
  const clock = byId('cursor-time');
  showTime(clock, state.pinned);
  clock.hidden = state.pinned == null;
  const range = byId('minute');
  range.disabled = through < start;
  range.min = start;
  range.max = Math.max(start, through);
  range.value = slot ?? start;
  range.setAttribute('aria-valuetext', slot == null ? '暂无行情' : minuteLabel(slot));
  byId('latest').hidden = state.pinned == null;
  const restore = byId('full-session');
  restore.hidden = state.window === state.baseWindow;
  restore.textContent = state.days === 1 ? '回到全天' : '恢复区间';
  const expected = state.snapshot ? expectedMarketSlot(state.snapshot) : null;
  for (const card of cards) {
    if (card.node.hidden) continue;
    const { instrument, fields, latest } = card;
    // Explicit observations use the same minute for price and amount, even when one is absent.
    const quoteSlot = cursor ?? (latest >= 0 ? latest : slot);
    const point = card.displayPoints?.[quoteSlot];
    showValue(fields.price, point?.price);
    showValue(fields.return, point?.percent, '%', true);
    renderComparison(fields, point);
    const turnover = fields['minute-amount'];
    const official = instrument.priceSource === '中证指数官网' && state.snapshot &&
      quoteSlot >= (state.snapshot.dates.length - 1) * MINUTES;
    const missingAmount = official && Number.isFinite(point?.price) && !Number.isFinite(point?.amount);
    fields['price-source'].hidden = !official;
    turnover.hidden = !Number.isFinite(point?.amount) && !missingAmount;
    if (!turnover.hidden) turnover.textContent = missingAmount ? '额待更新' : `额 ${amountLabel(point.amount)}`;
    renderAverageAlert(fields['session-average'], instrument.averages?.[quoteSlot]);
    const equal = quoteSlot == null ? null : card.secondaryPercent?.[quoteSlot % MINUTES];
    fields['equal-weight'].hidden = !card.plots[0].geometry?.hasEqualWeight || !Number.isFinite(equal);
    if (!fields['equal-weight'].hidden) fields['equal-weight'].textContent = `黄线 ${format(equal, '%', true)}`;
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
    renderPointer(card);
  }
}

const observer = new ResizeObserver(() => {
  const selection = gestures.selection;
  if (selection && selection.card.chart.clientWidth !== selection.width) clearSelection();
  renderCharts();
  renderCursor();
});

function renderPlotStatus(plot, visible, instrument) {
  const feed = activeFeed();
  const isPrice = plot.canvas.dataset.chart === 'price';
  if (instrument.retired) {
    plot.empty.hidden = !isPrice;
    if (isPrice) plot.empty.textContent = '来源已停用';
    return;
  }
  const field = isPrice ? 'price' : 'delta';
  const hasData = visible.some(point => point[field] !== null);
  plot.empty.hidden = hasData;
  if (hasData) return;
  let message = isPrice ? '暂无分时行情' : '该时段暂无同刻成交差';
  const waiting = !instrument.points && (feed.pending || marketSelection(feed) !== feed.selection);
  if (!state.snapshot || waiting) {
    message = feed.failed ? '分时数据暂未更新 · 自动重试' : '正在读取分时数据…';
  } else if (!isPrice && feed.mode === 'split') {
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
  label.title = Object.entries(historyFields).flatMap(([field, name]) =>
    missing[field].length ? [`${name}缺档 ${missing[field].map(shortDate).join('、')}`] : []).join(' · ');
}

function renderCharts() {
  const colors = chartsStyle();
  const firstDay = Math.floor(state.window.start / MINUTES);
  const singleDay = firstDay === Math.floor(state.window.end / MINUTES);
  const symmetric = singleDay && state.symmetricPriceAxis;
  priceAxisToggle.disabled = !singleDay;
  priceAxisToggle.setAttribute('aria-pressed', String(symmetric));
  priceAxisToggle.title = '单日分时可用';
  if (singleDay) {
    priceAxisToggle.title = symmetric
      ? '零轴对称 · 切换为普通坐标'
      : '普通坐标 · 切换为零轴对称（昨收为 0%）';
  }
  for (const card of cards) {
    if (card.node.hidden) continue;
    const { instrument, plots } = card;
    renderHistoryCoverage(card);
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
    card.displayPoints = points;
    card.secondaryPercent = equalWeight;
    const visible = points.slice(state.window.start, state.window.end + 1);
    const latest = visible.findLastIndex(point => point.price !== null || point.today !== null);
    card.latest = latest < 0 ? -1 : state.window.start + latest;
    const latestPrice = visible.findLast(point => point.price !== null);
    for (const plot of plots) {
      const heldScale = gestures.selection?.scales?.get(plot);
      plot.geometry = drawChart(plot.canvas, points, previousClose, colors, state.window, state.snapshot?.dates,
        symmetric, state.amountOverlay, heldScale,
        { averages: instrument.averages, equalWeight, sessionCloses: instrument.references, turnoverPoints });
      drawLabels(plot.axisTicks, plot.geometry?.axisTicks ?? [], 'top');
      renderPlotStatus(plot, visible, instrument);
    }
    const main = plots[0];
    const { geometry, latestRule, latestTag } = main;
    drawLabels(card.timeTicks, geometry?.timeTicks ?? [], 'left');
    const axisLabel = previousClose ? `较昨收涨跌幅${symmetric ? '，零轴对称' : ''}` : '价格';
    const comparison = state.amountOverlay ? '，成交差以图表中线为零' : '';
    const secondary = leadingPairs[instrument.id] ? '同花顺领先指标' : '官方等权指数';
    const indicators = `${geometry?.hasAverage ? '，分时均线' : ''}${geometry?.hasEqualWeight ? `，黄线（${secondary}）` : ''}`;
    main.canvas.setAttribute('aria-label', `${instrument.name}分时行情与单分钟成交额${comparison}${indicators}，右轴显示${axisLabel}`);
    const value = latestPrice && geometry?.pointValue?.(latestPrice);
    const latestY = Number.isFinite(value) ? geometry.y(value) : null;
    latestTag.hidden = latestY == null || latestY < geometry.top || latestY > geometry.bottom;
    latestRule.hidden = latestTag.hidden || hiddenLatestRules.has(instrument.id);
    if (!latestTag.hidden) {
      latestTag.textContent = geometry.axisLabel(value);
      latestTag.dataset.tone = latestRule.dataset.tone = latestPrice.percent > 0 ? 'up' : latestPrice.percent < 0 ? 'down' : '';
      latestTag.style.top = latestRule.style.top = `${latestY}px`;
    }
    card.priceAxis.render();
  }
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
  const grid = byId('cards');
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

function applyAmountLayout() {
  byId('cards').toggleAttribute('data-amount-overlay', state.amountOverlay);
  amountOverlayToggle.setAttribute('aria-pressed', String(state.amountOverlay));
  amountOverlayToggle.title = state.amountOverlay ? '将成交对比还原为副图' : '在分时主图中叠加成交对比，以图表中线为成交差零轴';
  for (const { amountStrip, plots } of cards) {
    const { canvas, empty } = plots[1];
    if (state.amountOverlay) amountStrip.firstElementChild.after(empty);
    else canvas.parentElement.append(empty);
  }
}

function toggleExpanded(card) {
  clearSelection();
  state.hovered = null;
  const expanding = state.expanded !== card.instrument.id;
  if (expanding) gridScroll = window.scrollY;
  state.expanded = expanding ? card.instrument.id : null;
  applyGrid();
  renderCharts();
  renderCursor();
  if (expanding) card.node.scrollIntoView({ block: 'nearest' });
  else window.scrollTo({ top: gridScroll });
}

function renderCards() {
  clearSelection();
  const instruments = directory();
  const selected = state.lists[state.template];
  byId('reset-template').disabled = JSON.stringify(selected.filter(id => instruments.has(id))) ===
    JSON.stringify(templateDefaults());
  observer.disconnect();
  cards = selected.filter(id => instruments.has(id)).map(id => {
    const instrument = instruments.get(id);
    const node = byId('card-template').content.firstElementChild.cloneNode(true);
    const fields = Object.fromEntries([...node.querySelectorAll('[data-field]')].map(field => [field.dataset.field, field]));
    fields.name.textContent = instrument.name;
    fields.name.title = instrument.name;
    fields.code.textContent = instrument.code;
    const amountStrip = node.querySelector('.amount-strip');
    const remove = node.querySelector('[data-remove]');
    remove.setAttribute('aria-label', `移除${instrument.name}`);
    remove.addEventListener('click', () => {
      const position = state.lists[state.template].indexOf(id);
      saveList(state.lists[state.template].filter(item => item !== id));
      state.hovered = null;
      renderSelection();
      const next = cards[position] ?? cards.at(-1);
      (next?.node.querySelector('[data-remove]') ?? byId('add-instrument')).focus();
    });
    const plots = [...node.querySelectorAll('.plot')].map(plot => {
      const canvas = plot.querySelector('canvas');
      const isPrice = canvas.dataset.chart === 'price';
      canvas.setAttribute('aria-label', isPrice ? `${instrument.name}分时行情` : `${instrument.name}成交额较上一交易日同刻差额`);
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
        if (event.pointerType === 'touch' || selection?.pointerId != null && (selection.mode !== 'pan' || selection.scales)) return;
        const previous = state.hovered;
        const hovered = observationAt(event);
        if (!previous && !hovered) return;
        state.hovered = hovered;
        if (previous && hovered && previous.id === id && previous.slot === hovered.slot) {
          renderPointer(card);
        } else {
          renderCursor();
        }
      });
      canvas.addEventListener('click', event => {
        const observation = observationAt(event, true);
        if (!observation) return;
        state.pinned = state.pinned === observation.slot ? null : observation.slot;
        renderCursor();
      });
      return surface;
    });
    const chart = node.querySelector('.chart');
    const card = { node, instrument, fields, plots, latest: -1, chart, amountStrip, axisKey: id, axisName: instrument.name,
      averageReadout: fields['session-average'],
      linked: node.querySelector('.linked-cursor'), timeTag: node.querySelector('.plot-time'),
      timeTicks: node.querySelector('.time-ticks') };
    const heading = node.querySelector('.card-heading');
    heading.title = '双击放大或还原图表';
    heading.addEventListener('dblclick', event => {
      if (event.target.closest('button, input, a, [role="button"]')) return;
      event.preventDefault();
      toggleExpanded(card);
    });
    node.querySelector('[data-expand]').addEventListener('click', () => toggleExpanded(card));
    bindChartGestures(card);
    function clearHover() {
      if (state.hovered?.id === id) {
        state.hovered = null;
        renderCursor();
      }
    }
    chart.addEventListener('pointerleave', clearHover);
    amountStrip.addEventListener('pointerenter', clearHover);
    return card;
  });
  byId('cards').replaceChildren(...cards.map(card => card.node));
  applyGrid();
  applyAmountLayout();
  byId('empty-list').hidden = cards.length > 0;
  for (const { node } of cards) observer.observe(node);
  renderPlotStatuses();
  renderCursor();
}

const picker = byId('instrument-picker');
const search = byId('instrument-search');
const levelFilter = byId('instrument-level');
const pickerFilters = [...picker.querySelectorAll('[data-picker-kind]')];
let pickerKind = 'all';
let pickerLimit = 60;

function renderSearch() {
  const result = byId('instrument-results');
  const normalize = value => value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, '');
  const query = search.value.normalize('NFKC').toLocaleLowerCase().trim();
  const terms = query ? query.split(/\s+/) : [];
  const selected = new Set(state.lists[state.template]);
  const level = pickerKind === 'industries' ? Number(levelFilter.value) : 0;
  const matches = [...directory().values()].filter(instrument => {
    const { id, kind, name, code, source, ancestors, retired } = instrument;
    if (retired || selected.has(id) || pickerKind !== 'all' && pickerKind !== kind ||
        level && instrument.level !== level) return false;
    const fields = [name, code, source, instrumentClassification(instrument), ...(ancestors ?? [])].filter(Boolean).map(normalize);
    return terms.every(term => fields.some(value => value.includes(term)));
  });
  const exact = ({ name, code }) => query && (normalize(name) === query || normalize(code) === query);
  matches.sort((a, b) => Number(exact(b)) - Number(exact(a)) ||
    Number(b.kind === state.template) - Number(a.kind === state.template));
  result.replaceChildren(...matches.slice(0, pickerLimit).map(instrument => {
    const item = document.createElement('li');
    const add = document.createElement('button');
    add.type = 'button';
    const name = document.createElement('span');
    name.className = 'instrument-result-name';
    name.textContent = instrument.name;
    if (instrument.ancestors?.length) {
      const ancestors = document.createElement('small');
      ancestors.textContent = instrument.ancestors.join(' / ');
      name.append(ancestors);
    }
    const detail = document.createElement('small');
    detail.textContent = [instrument.code, instrumentClassification(instrument)].join(' · ');
    add.append(name, detail);
    add.addEventListener('click', () => {
      saveList([...state.lists[state.template], instrument.id]);
      picker.close();
      renderSelection();
      byId('add-instrument').focus();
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
      result.children[position]?.firstElementChild?.focus();
    });
    item.append(more);
    result.append(item);
  } else if (!matches.length) {
    const item = document.createElement('li');
    item.textContent = query || level ? '未找到可添加的标的' : '当前目录内的标的已全部添加';
    result.append(item);
  }
}

function setPickerKind(kind) {
  pickerKind = kind;
  pickerLimit = 60;
  byId('picker-level').hidden = kind !== 'industries' || !liveCatalogAvailable(activeFeed());
  for (const button of pickerFilters) button.setAttribute('aria-pressed', String(button.dataset.pickerKind === kind));
  renderSearch();
  byId('instrument-results').scrollTop = 0;
}

function openPicker() {
  search.value = '';
  levelFilter.value = '';
  setPickerKind('all');
  picker.showModal();
  search.focus();
}

function activateTemplate(scope) {
  if (state.template === scope) return;
  resetPriceAlertQuotes(watchlistAlertIds());
  document.querySelector('[data-template][aria-pressed="true"]').setAttribute('aria-pressed', 'false');
  document.querySelector(`[data-template="${scope}"]`).setAttribute('aria-pressed', 'true');
  state.template = scope;
  state.hovered = null;
  state.expanded = null;
  applyGrid();
  const feed = activeFeed();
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
equalWeightToggle.setAttribute('aria-pressed', String(state.showEqualWeight));
equalWeightToggle.addEventListener('click', () => {
  clearSelection();
  state.hovered = null;
  state.showEqualWeight = !state.showEqualWeight;
  equalWeightToggle.setAttribute('aria-pressed', String(state.showEqualWeight));
  try { localStorage.setItem(equalWeightPreference, String(state.showEqualWeight)); } catch {}
  renderCharts();
  renderCursor();
  if (state.showEqualWeight) refreshEqualWeights();
});
amountOverlayToggle.addEventListener('click', () => {
  clearSelection();
  state.hovered = null;
  state.amountOverlay = !state.amountOverlay;
  try { localStorage.setItem(amountOverlayPreference, String(state.amountOverlay)); } catch {}
  applyAmountLayout();
  renderCharts();
  renderCursor();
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
byId('add-instrument').addEventListener('click', openPicker);
byId('empty-add').addEventListener('click', openPicker);
byId('close-picker').addEventListener('click', () => picker.close());
search.addEventListener('input', () => setPickerKind(pickerKind));
levelFilter.addEventListener('change', () => setPickerKind(pickerKind));
byId('reset-template').addEventListener('click', () => {
  saveList([...templateDefaults()]);
  renderSelection();
  document.querySelector('[data-template][aria-pressed="true"]').focus();
});
byId('minute').addEventListener('input', event => {
  clearSelection();
  state.pinned = Number(event.target.value);
  state.hovered = null;
  renderCursor();
});
byId('latest').addEventListener('click', event => {
  clearSelection();
  state.pinned = null;
  state.hovered = null;
  renderCursor();
  if (event.detail === 0) byId('minute').focus();
});
byId('full-session').addEventListener('click', () => setWindow(state.baseWindow));
addEventListener('onechart-theme-change', () => {
  renderCharts();
  renderCursor();
});

function fetchMarketFile(feed, path, cache = 'default', selection = marketSelection(feed), params = {}) {
  const route = feed.scope === 'indices' ? path : `${feed.scope}/${path}`;
  const url = new URL(route, feedBase);
  if (selection) url.searchParams.set('ids', selection);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return fetch(url, { cache, signal: AbortSignal.timeout(8000) });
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
  const direct = await browserQuotes.today(selectedQuotes(selection)).catch(() => null);
  if (feed.generation !== generation || !direct) return feed.generation === generation ? proxy(selection) : null;
  const { snapshot, missing } = direct;
  if (!missing.length) return Response.json(snapshot);
  const response = await proxy(missing.join(',')).catch(() => null);
  const fallback = response?.ok ? await response.json().catch(() => null) : null;
  if (fallback?.schema === snapshot.schema && Array.isArray(fallback.instruments) && fallback.date > snapshot.date) return Response.json(fallback);
  const combined = fallback?.schema === snapshot.schema && Array.isArray(fallback.instruments) && fallback.date === snapshot.date ?
    mergeQuoteSnapshots(fallback, { ...snapshot, previousDate: fallback.previousDate ?? snapshot.previousDate,
      historyDates: fallback.previousDate ? [fallback.previousDate] : snapshot.historyDates }, selection.split(',')) : snapshot;
  return Response.json({ ...combined, pending: response?.status === 202 || fallback?.pending === true });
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

async function loadPrevious(feed, current) {
  if (watchlistPanel.hidden) return;
  if (!current.previousDate && current.instruments.every(({ historyMode }) => historyMode === 'observed')) return;
  const selection = feed.selection;
  const generation = feed.generation;
  const last = feed.previousAttempt?.date === current.date && feed.previousAttempt?.generation === generation &&
    feed.previousAttempt?.previousDate === current.previousDate ? feed.previousAttempt : null;
  const now = Date.now();
  if (last && (last.inFlight || now - last.started < 1_000)) return;
  const haveFile = matchesSession(feed.previous, current) || matchesSession(feed.archive, current);
  const haveEmbedded = current.instruments.every(instrument =>
    instrument?.previous?.length || instrument?.history?.[current.previousDate]?.length);
  const missingComparison = [...feed.snapshot.instruments.values()].some(({ points }) =>
    points.slice(-MINUTES).some(point => point.today !== null && point.previous === null));
  if ((haveFile || haveEmbedded) && !missingComparison) return;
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
      attempt.timer = setTimeout(() => {
        if (!document.hidden && activeFeed() === feed && feed.previousAttempt === attempt &&
            feed.generation === generation && feed.today?.date === current.date &&
            feed.today?.previousDate === current.previousDate) loadPrevious(feed, feed.today);
      }, 1_100);
    }
    renderPlotStatuses();
  }
}

function chooseDays(days) {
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
  const current = () => activeFeed() === feed && feed.historyRequest === request && feed.today?.date === request.date &&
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
  const active = state.snapshot;
  if (active) {
    status.dataset.date = active.date;
    showBoardDate(active.date);
  } else delete status.dataset.date;
  const failed = activeFeed().failed;
  if (!marketSelection(activeFeed()) && !previewSnapshot) {
    delete status.dataset.sample;
    status.removeAttribute('data-delayed');
    status.textContent = '暂无待更新标的';
    return;
  }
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
  if (activeFeed() === feed) applySnapshot(next);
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
  const updateCards = cards.length === selected.length && cards.every(({ instrument }, index) => {
    const current = instruments.get(selected[index]);
    return current.id === instrument.id && current.name === instrument.name && current.code === instrument.code;
  });
  if (updateCards) {
    for (const card of cards) card.instrument = instruments.get(card.instrument.id);
    renderCharts();
    renderCursor();
  } else {
    const focusedId = cards.find(card => card.node.contains(document.activeElement))?.instrument.id;
    renderCards();
    cards.find(card => card.instrument.id === focusedId)?.node.querySelector('[data-remove]').focus();
  }
}

async function refresh(feed = activeFeed()) {
  if (watchlistPanel.hidden || feed.loading || gestures.selection?.pointerId != null) return;
  const selected = marketSelection(feed);
  const generation = feed.generation;
  if (!selected && !previewSnapshot && feed.mode !== 'legacy' && !document.body.hasAttribute('data-replay')) return;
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
        const response = browserQuotes ? await fetchToday(feed, selected, params, generation) :
          await fetchMarketFile(feed, 'session-today-v1.json', 'no-cache', selected, params);
        if (feed.generation !== generation || !response) return;
        if (response.status === 202) {
          feed.pending = true;
          feed.failed = false;
          if (activeFeed() === feed) renderPlotStatuses();
          return;
        }
        if (response.status !== 404 || mode === 'split' || feed.scope !== 'indices') {
          tag = response.headers.get('ETag');
          if (tag && tag === feed.todayTag && feed.selection === selected && !feed.failed) {
            const pending = feed.today.pending === true;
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
    if (mode === 'split' && activeFeed() === feed && !watchlistPanel.hidden) {
      loadPrevious(feed, raw);
      if (feed.days > 1 && (changedSelection || previousSnapshot?.previousDate !== next.previousDate)) chooseDays(feed.days);
    }
  } catch {
    if (feed.generation !== generation) return;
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
    const retryDelay = progressRetryDelays[feed.progressRetries];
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

renderCards();
window.addEventListener('onechart-board-view', ({ detail }) => {
  resetPriceAlertQuotes(watchlistAlertIds());
  if (detail !== 'watchlist' && detail !== 'all') {
    clearSelection(false);
    state.hovered = null;
    return;
  }
  applyGrid();
  renderCharts();
  renderCursor();
  if (wakeWatchlist) wakeWatchlist();
  else refresh();
  if (activeFeed().days > 1) chooseDays(activeFeed().days);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !watchlistPanel.hidden && activeFeed().days > 1) chooseDays(activeFeed().days);
});
window.addEventListener('resize', () => {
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
  wakeWatchlist = marketPolling(feedBase, async () => {
    await refresh();
    const feed = activeFeed();
    return !feed.snapshot || feed.failed || feed.pending;
  }, () => activeFeed().mode === 'legacy' ? 60_000 : 20_000, () => !watchlistPanel.hidden);
  wakeWatchlist();
}
