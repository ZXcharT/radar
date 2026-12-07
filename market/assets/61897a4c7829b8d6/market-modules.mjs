import { amountLabel, chartsStyle, drawChart, formatChartValue, fullSession, fullSessionTicks, plotBounds,
  renderComparison, slotAt, slotX } from './charts.mjs';
import { createChartGestures } from './chart-gestures.mjs';
import { observePriceAlerts, renderAverageAlert, resetPriceAlertQuotes } from './price-alerts.mjs';
import { foreignMarketWindows, marketPolling, MINUTES, minuteLabel, parseSnapshot, shortDate, showBoardDate } from './session.mjs';
import { bindOverseasMarket } from './overseas-market.mjs';
import { browserQuotesFor } from './market-quotes.mjs';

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
  limits: undefined, pool: 'up', poolSort: {}, basis: undefined, basisMode: 'change',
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
  const url = new URL('metric-' + name + '.json', dataBase);
  if (date) url.searchParams.set('date', date);
  if (previousDate) url.searchParams.set('previousDate', previousDate);
  if (pool) url.searchParams.set('pool', pool);
  if (!pending.has(url.href)) {
    const request = fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(12_000) })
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

function labels(container, ticks, coordinate) {
  container.replaceChildren(...ticks.map(({ label, at }) => {
    const span = element('span', label);
    span.style[coordinate] = at + 'px';
    return span;
  }));
}

function attachPlotCursor(canvas, onHover, { getRange = () => fullSession, getPin = () => null, timeLabel = minuteLabel,
  canHover = () => true } = {}) {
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

  canvas.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return;
    const bounds = canvas.getBoundingClientRect();
    position = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    update();
  });
  function leave() { position = null; update(); }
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
const overviewPrice = overview.querySelector('[data-overview-price]');
const overviewReturn = overview.querySelector('[data-overview-return]');
const overviewAmount = overview.querySelector('[data-overview-amount]');

function marketLatest() {
  return state.marketModel?.findLastIndex(point => point.price != null || point.today != null) ?? -1;
}

function renderMarketValues(pointer) {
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
  overviewPrice.textContent = formatChartValue(point?.price);
  overviewReturn.textContent = formatChartValue(point?.percent, '%', true);
  overviewReturn.dataset.tone = valueTone(point?.percent);
  overviewAmount.hidden = !Number.isFinite(point?.amount);
  if (!overviewAmount.hidden) overviewAmount.textContent = `额 ${amountLabel(point.amount)}`;
  renderAverageAlert(overviewAverage, state.market?.averages?.[slot]);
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
  const geometry = drawChart(marketCanvas, points, state.market?.previousClose, chartsStyle(), range,
    state.market ? [state.market.date] : [], false, true, heldScale, { averages: state.market?.averages });
  marketSurface.geometry = geometry;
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
  drawMarket();
  renderMarketCursor();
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

function renderLimits() {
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

function chartContext(canvas) {
  const { clientWidth: width, clientHeight: height } = canvas;
  if (width <= 0 || height < 40) return null;
  const bounds = plotBounds(width, canvas);
  if (bounds.right <= bounds.left) return null;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  return { ctx, ...bounds, top: 5, bottom: height - 18, x: slot => slotX(width, slot, fullSession, bounds) };
}

function drawSmall(canvas, series, { symmetry, decimals = 1, cursor, bars = false, unit = '' } = {}) {
  const box = chartContext(canvas);
  if (!box) return;
  const { ctx, left, right, top, bottom, x } = box;
  const colors = chartsStyle();
  const values = series.flatMap(line => line.values.filter(Number.isFinite));
  const floor = symmetry == null ? Math.min(0, ...values) : -symmetry;
  const ceiling = symmetry == null ? Math.max(0, ...values) : symmetry;
  const low = floor === ceiling ? -1 : floor;
  const high = floor === ceiling ? 1 : ceiling;
  const y = value => bottom - (value - low) / (high - low) * (bottom - top);
  const axisTicks = [...new Set([high, 0, low])].map(value => {
    const at = y(value);
    ctx.strokeStyle = value === 0 ? colors.zero : colors.grid;
    ctx.beginPath(); ctx.moveTo(left, at); ctx.lineTo(right, at); ctx.stroke();
    return { label: num(value, decimals) + unit, at };
  });
  ctx.strokeStyle = colors.zero;
  ctx.setLineDash([2, 3]);
  const noon = x(MINUTES / 2 - .5);
  ctx.beginPath(); ctx.moveTo(noon, top); ctx.lineTo(noon, bottom); ctx.stroke();
  ctx.setLineDash([]);
  for (const line of series) {
    ctx.globalAlpha = line.opacity ?? 1;
    if (bars) {
      const width = Math.max(1, (right - left) / MINUTES * .82);
      line.values.forEach((value, slot) => {
        if (!Number.isFinite(value)) return;
        ctx.fillStyle = value >= 0 ? colors.up : colors.down;
        const bar = y(value);
        ctx.fillRect(x(slot) - width / 2, Math.min(y(0), bar), width, Math.max(.8, Math.abs(bar - y(0))));
      });
    } else {
      ctx.strokeStyle = ctx.fillStyle = line.color ?? colors.price;
      ctx.lineWidth = line.emphasized ? 2 : 1.1;
      line.values.forEach((value, slot) => {
        if (!Number.isFinite(value)) return;
        const before = line.values[slot - 1];
        if (slot !== MINUTES / 2 && Number.isFinite(before)) {
          ctx.beginPath(); ctx.moveTo(x(slot - 1), y(before)); ctx.lineTo(x(slot), y(value)); ctx.stroke();
        } else {
          ctx.fillRect(x(slot) - 1, y(value) - 1, 2, 2);
        }
      });
    }
  }
  ctx.globalAlpha = 1;
  if (Number.isInteger(cursor)) {
    ctx.strokeStyle = colors.zero;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x(cursor), top); ctx.lineTo(x(cursor), bottom); ctx.stroke();
  }
  const cursorDigits = Math.max(2, decimals);
  const labelAt = values.length ? pixel => {
    const value = low + (bottom - pixel) / (bottom - top) * (high - low);
    return num(Math.abs(value) < .5 * 10 ** -cursorDigits ? 0 : value, cursorDigits) + unit;
  } : null;
  return { left, right, top, bottom, y, axisTicks, labelAt };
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
  const updateCursor = attachPlotCursor(canvas, onHover);
  return { root, draw(series, settings, through) {
    const geometry = drawSmall(canvas, series, settings);
    labels(axis, geometry?.axisTicks ?? [], 'top');
    labels(time, geometry ? fullSessionTicks(canvas.clientWidth, geometry) : [], 'left');
    updateCursor(geometry, through);
  } };
}

const basisModes = { change: '较昨变化', values: '当日基差' };

const basisCards = Object.entries(basisNames).map(([code, name]) => {
  const card = element('article');
  const heading = element('header');
  heading.className = 'basis-card-heading';
  const title = element('h3');
  const contractName = element('strong', code);
  contractName.className = 'basis-contract';
  title.append(contractName, ' ', element('span', name));
  const quote = element('div');
  quote.className = 'basis-quote';
  const quoteLabel = element('span', '基差');
  quoteLabel.className = 'sr-only';
  const points = element('span');
  const rate = element('span');
  quote.append(quoteLabel, points, rate);
  heading.append(title, quote);
  const details = element('div');
  details.className = 'basis-card-details';
  const stats = element('dl');
  const closeStatus = element('small');
  closeStatus.className = 'basis-close-status';
  closeStatus.hidden = true;
  details.append(stats, closeStatus);
  const notice = element('small', '显示当日基差（前收暂缺）');
  notice.className = 'module-status';
  notice.hidden = true;
  const canvas = element('canvas');
  canvas.setAttribute('role', 'img');
  const entry = { code, title, contractName, quote, points, rate, stats, closeStatus, canvas, notice };
  entry.chart = smallPlot(canvas, pointer => renderBasisValues(entry, pointer?.slot));
  card.append(heading, details, notice, entry.chart.root);
  basis.querySelector('[data-basis-cards]').append(card);
  return entry;
});

function renderBasisValues(card, pointerSlot) {
  const row = state.basis?.products?.[card.code];
  const slot = pointerSlot ?? latestSlot(row?.values);
  const current = row?.values?.[slot];
  const cash = row?.cash?.[slot];
  const percent = Number.isFinite(current) && cash > 0 ? current / cash * 100 : null;
  const definition = (label, value) => {
    const item = element('div');
    item.append(element('dt', label + ' '), element('dd', value));
    return item;
  };
  card.quote.dataset.tone = valueTone(current);
  card.points.textContent = signed(current, 1);
  card.rate.hidden = !Number.isFinite(percent);
  card.rate.textContent = card.rate.hidden ? '' : signed(percent) + '%';
  card.stats.replaceChildren(definition('前收', signed(row?.previous)),
    definition('期', num(row?.futures?.[slot])), definition('现', num(cash)));
  const close = row?.close;
  const showClose = close && (pointerSlot == null || slot === MINUTES - 1);
  card.closeStatus.hidden = !showClose;
  card.closeStatus.textContent = showClose ? (close.source ? '15:00 收盘' : '待收盘') : '';
}

function renderBasis() {
  const data = state.basis;
  const mode = state.basisMode;
  for (const button of basis.querySelectorAll('[data-basis-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.basisMode === mode));
  }
  let ready = false;
  for (const card of basisCards) {
    const row = data?.products?.[card.code];
    card.contractName.textContent = row?.contract ?? card.code;
    card.title.title = row?.contract && row.confirmed ? '' : row?.contract ? '已知领先合约' :
      row?.confirmed ? '暂无成交主力' : '主力待确认';
    const fallback = mode === 'change' && row?.values?.some(Number.isFinite) && !Number.isFinite(row.previous);
    card.notice.hidden = !fallback;
    const cardMode = fallback ? 'values' : mode;
    const values = row?.[cardMode] ?? [];
    if (values.some(Number.isFinite)) ready = true;
    card.canvas.setAttribute('aria-label', card.code + ' ' + basisModes[cardMode]);
    card.chart.draw([{ values }], { bars: true,
      symmetry: cardMode === 'change' ? Math.max(1, ...values.filter(Number.isFinite).map(Math.abs)) : undefined },
    Math.max(latestSlot(row?.cash), latestSlot(row?.futures)));
  }
  const status = basis.querySelector('[data-basis-status]');
  status.textContent = data === undefined ? '正在读取基差' : ready ? '' : '暂无' + basisModes[mode] + '数据';
  status.hidden = ready;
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
    if (state.limits?.date !== resultDate) state.limits = { date: resultDate, pools: {} };
    const current = result?.pools?.[key];
    const saved = state.limits.pools[key];
    if (!saved?.closed && (current?.complete || !saved?.complete)) state.limits.pools[key] = current ?? null;
    if (result) showBoardDate(resultDate);
    renderLimits();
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

async function refreshDomestic() {
  if (document.hidden || state.view === 'watchlist') return;
  if (!active('overview') && !active('basis')) return;
  const limitDate = state.market?.date || watchlist.dataset.date || state.limits?.date;
  const limitRequest = refreshLimits(limitDate);
  const direct = active('overview') ? await browserQuotes?.overview().catch(() => null) : null;
  const fallback = direct?.complete ? null : await fetchMetric('market');
  const data = direct ? mergeOverview(fallback, direct.data) : fallback;
  if (document.hidden) return;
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
    limitRequest.then(() => {
      if (data?.date && data.date !== limitDate && state.limits?.date !== data.date) return refreshLimits(data.date);
    }),
    active('basis') && fetchMetric('basis', date, previousDate).then(result => {
      if (!active('basis') || date !== dateContext()[0]) return;
      if (!result && state.basis?.date === date) return;
      state.basis = result;
      showBoardDate(result?.date);
      renderBasis();
    }),
  ]);
  const afterClose = new Date(Date.now() + 8 * 3600_000).toISOString().slice(11, 16) >= '15:05';
  return state.marketUpstreamUnavailable || active('overview') && Object.keys(poolNames).some(key => {
    const pool = state.limits?.date === date && state.limits.pools[key];
    return !pool?.complete || afterClose && !pool.closed;
  }) || active('basis') && Object.keys(basisNames).some(key => {
    const row = state.basis?.date === date && state.basis.products?.[key];
    if (!row?.values?.some(Number.isFinite) || !Number.isFinite(row.previous)) return true;
    return Boolean(row.close && (!row.close.source || !row.values.slice(0, -1).some(Number.isFinite)));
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
    const picker = byId('instrument-picker');
    if (view !== 'all' && view !== 'watchlist' && picker.open) picker.close();
    if (view !== 'all' && view !== 'overview') {
      marketGestures.clearSelection(false);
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
  const resize = new ResizeObserver(() => {
    if (marketGestures.selection && marketGestures.selection.width !== marketCard.chart.clientWidth) {
      marketGestures.clearSelection(false);
    }
    renderActiveView();
  });
  resize.observe(marketCanvas);
  for (const canvas of document.querySelectorAll('.basis-cards canvas')) resize.observe(canvas);
  new MutationObserver(renderActiveView)
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  overviewReset.addEventListener('click', () => marketGestures.setWindow(fullSession));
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
  basis.addEventListener('click', event => {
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
