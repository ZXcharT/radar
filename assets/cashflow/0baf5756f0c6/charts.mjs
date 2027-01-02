import { MINUTES, minuteLabel, relativeChange, shortDate } from './session.mjs';

const lunch = MINUTES / 2;
const minimumWindow = 12;
const ticks = ['09:30', '10:30', '11:30 / 13:00', '14:00', '15:00'];
export const fullSession = Object.freeze({ start: 0, end: MINUTES - 1 });

export const defaultChartSettings = Object.freeze({
  turnoverOpacity: 65, amountOpacity: 65, macdOpacity: 65,
  showEqualWeight: true, showAverage: true, showAveragePrice: true,
});

export const chartSettingKeys = Object.freeze({
  turnoverOpacity: 'onechart.market-dashboard.turnover-opacity',
  amountOpacity: 'onechart.market-dashboard.amount-opacity',
  macdOpacity: 'onechart.market-dashboard.macd-opacity',
  showEqualWeight: 'onechart.market-dashboard.show-equal-weight',
  showAverage: 'onechart.market-dashboard.show-average',
  showAveragePrice: 'onechart.market-dashboard.show-average-price',
});

// The overview can draw before the watchlist and its settings controls have loaded.
export function readChartSettings(storage) {
  const settings = { ...defaultChartSettings };
  try {
    storage ??= globalThis.window?.localStorage;
    if (!storage) return settings;
    for (const [name, key] of Object.entries(chartSettingKeys)) {
      const stored = storage.getItem(key);
      if (!stored?.trim()) continue;
      if (typeof settings[name] === 'boolean') {
        if (stored === 'true' || stored === 'false') settings[name] = stored === 'true';
      } else {
        const value = Number(stored);
        if (Number.isInteger(value) && value >= 0 && value <= 100) settings[name] = value;
      }
    }
  } catch { /* Storage can be disabled. Keep the in-memory preferences usable. */ }
  return settings;
}

export const chartSettings = readChartSettings();

export function plotBounds(width, canvas) {
  const style = canvas?.parentElement ? getComputedStyle(canvas) : null;
  const left = parseFloat(style?.getPropertyValue('--plot-left'));
  const axisWidth = parseFloat(style?.getPropertyValue('--axis-width'));
  return { left: Number.isFinite(left) ? left : 12, right: width - (Number.isFinite(axisWidth) ? axisWidth : 66) };
}

export function drawLabels(container, ticks, coordinate) {
  while (container.childElementCount > ticks.length) container.lastElementChild.remove();
  ticks.forEach(({ label, at }, index) => {
    const node = container.children[index] ?? document.createElement('span');
    if (node.textContent !== label) node.textContent = label;
    node.style[coordinate] = `${at}px`;
    if (!node.parentNode) container.append(node);
  });
}

export function measurePlot(canvas) {
  const { clientWidth: width, clientHeight: height } = canvas;
  return { width, height, horizontal: plotBounds(width, canvas) };
}

function prepareCanvas(canvas, width, height) {
  const scale = window.devicePixelRatio || 1;
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  // Reset pixels, clipping, paths and transforms even when reusing the backing store.
  if (canvas.width === w && canvas.height === h && ctx.reset) ctx.reset();
  else {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.scale(w / width, h / height);
  return ctx;
}

export function fullSessionTicks(width, { left, right } = plotBounds(width)) {
  const span = right - left;
  let labels = ticks;
  if (span < 80) labels = [ticks[0], ticks[4]];
  else if (span < 126) labels = [ticks[0], '11:30', ticks[4]];
  else if (span < 216) labels = [ticks[0], ticks[2], ticks[4]];
  return labels.map((label, i) => ({ label, at: left + span * i / (labels.length - 1) }));
}

export function slotX(width, slot, range = fullSession, { left, right } = plotBounds(width)) {
  return left + (right - left) * (slot - range.start + .5) / (range.end - range.start + 1);
}

export function positionAt(width, x, range = fullSession, clampToRange = false, { left, right } = plotBounds(width)) {
  const plotWidth = right - left;
  if (plotWidth <= 0 || !Number.isFinite(x)) return null;
  if (!clampToRange && (x < left || x >= right)) return null;
  const position = range.start - .5 + (x - left) / plotWidth * (range.end - range.start + 1);
  return Math.min(range.end + .5, Math.max(range.start - .5, position));
}

export function slotAt(width, x, range = fullSession, bounds) {
  const position = positionAt(width, x, range, false, bounds);
  return position === null ? null : Math.max(range.start, Math.min(range.end, Math.round(position)));
}

export function zoomWindow(a, b, current) {
  const length = Math.min(current.end - current.start + 1,
    Math.max(minimumWindow, Math.floor(Math.max(a, b)) - Math.ceil(Math.min(a, b)) + 1));
  const start = Math.max(current.start,
    Math.min(current.end - length + 1, Math.round((a + b - length + 1) / 2)));
  return { start, end: start + length - 1 };
}

function boundWindow(start, length, bounds) {
  if (length >= bounds.end - bounds.start + 1) return bounds;
  const first = Math.max(bounds.start, Math.min(bounds.end - length + 1, Math.round(start)));
  return { start: first, end: first + length - 1 };
}

export function panWindow(range, offset, plotWidth, bounds) {
  const length = range.end - range.start + 1;
  return boundWindow(range.start - offset * length / plotWidth, length, bounds);
}

export function wheelWindow(range, bounds, anchor, currentSpan, delta) {
  const length = range.end - range.start + 1;
  const span = Math.min(bounds.end - bounds.start + 1, Math.max(minimumWindow,
    currentSpan * Math.exp(Math.max(-1, Math.min(1, delta * .0008)))));
  const fraction = Math.max(0, Math.min(1, (anchor - range.start + .5) / length));
  return { range: boundWindow(range.start + fraction * (length - span), Math.round(span), bounds), span };
}

export function chartsStyle() {
  const css = getComputedStyle(document.documentElement);
  const names = ['muted', 'grid', 'zero', 'price', 'price-fill', 'session-average', 'equal-weight', 'average-price', 'up', 'down'];
  return Object.fromEntries(names.map(name => [name, css.getPropertyValue(`--${name}`).trim()]));
}

export function bindChartModeToggle(control, setMode) {
  for (const option of control.querySelectorAll('button[data-chart-mode]')) {
    option.addEventListener('click', () => setMode(option.dataset.chartMode === 'daily'));
  }
}

export function updateChartModeToggle(control, daily) {
  const mode = daily ? 'daily' : 'intraday';
  for (const option of control.querySelectorAll('button[data-chart-mode]')) {
    option.setAttribute('aria-pressed', String(option.dataset.chartMode === mode));
  }
}

const priceNumber = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const etfPriceNumber = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const comparisonNumber = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatChartValue(value, unit = '', signed = false, digits = 2) {
  if (!Number.isFinite(value)) return '—';
  const formatter = digits === 1 ? comparisonNumber : digits === 3 ? etfPriceNumber : priceNumber;
  return `${signed && value > 0 ? '+' : ''}${formatter.format(value)}${unit}`;
}

export function amountLabel(value, signed = false, digits = 2) {
  if (!Number.isFinite(value)) return '—';
  const absolute = Math.abs(value);
  const [divisor, unit] = absolute >= 1e8 ? [1e8, '亿'] : absolute >= 1e4 ? [1e4, '万'] : [1, '元'];
  return `${signed && value > 0 ? '+' : ''}${(value / divisor).toFixed(digits)}${unit}`;
}

export function renderComparison(fields, point) {
  fields.delta.textContent = amountLabel(point?.delta, true, 1);
  fields.today.textContent = amountLabel(point?.today, false, 1);
  fields.previous.textContent = amountLabel(point?.previous, false, 1);
  fields.ratio.textContent = formatChartValue(point?.ratio, '%', true, 1);
  for (const name of ['delta', 'ratio']) {
    const value = point?.[name];
    fields[name].dataset.tone = value > 0 ? 'up' : value < 0 ? 'down' : '';
  }
}

export function chartRange(values, kind, hasPreviousClose = false, symmetric = false) {
  const available = values.filter(Number.isFinite);
  if (!available.length) return null;
  const price = kind === 'price';
  // The OneView default fits the available range. A known reference and the
  // base of the amount bars must stay visible even when trading is one-sided.
  if (!price || hasPreviousClose) available.push(0);
  const low = Math.min(...available);
  const high = Math.max(...available);
  const span = high - low;
  const pad = price
    ? Math.max(span * .075, hasPreviousClose ? .08 : Math.max(low * .0008, .01))
    : span > 0 ? span * .025 : 1;
  if (price && hasPreviousClose && symmetric) {
    const radius = Math.max(Math.abs(low), Math.abs(high)) + pad;
    return { min: -radius, max: radius };
  }
  return { min: low - pad, max: high + pad };
}

function scaleTicks({ min, max }, count, minimum) {
  const target = Math.max((max - min) / count, minimum);
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 2.5, 5, 10].find(value => value * magnitude >= target * .8) * magnitude;
  const result = [];
  for (let tick = Math.ceil(min / step); tick * step <= max; tick++) {
    const value = tick * step;
    // Keep labels away from the edges. The reference has its own label.
    if (value - min >= (max - min) * .035 && max - value >= (max - min) * .035) result.push(value);
  }
  return result;
}

function resolveValueAxis(automatic, viewport, key, held) {
  const manual = viewport?.key === key;
  const extent = held ?? (manual ? viewport.extent : automatic);
  return extent ? { key, extent, automatic: automatic ?? extent, manual } : null;
}

function tickDigits({ min, max }, count, minimum, unit = 1) {
  return Math.min(8, Math.max(minimum, Math.ceil(-Math.log10((max - min) / count / unit))));
}

function stroke(ctx, x1, y1, x2, y2, color, dash = []) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash(dash);
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawPriceTrace(ctx, values, range, xAt, y, top, bottom, colors, continuous = false) {
  const segments = [];
  let segment = null;
  values.forEach((value, offset) => {
    const slot = range.start + offset;
    if (!Number.isFinite(value)) {
      segment = null;
      return;
    }
    if (!segment || !continuous && slot % lunch === 0) {
      segment = [];
      segments.push(segment);
    }
    segment.push([xAt(slot), y(value)]);
  });

  const shading = ctx.createLinearGradient(0, top, 0, bottom);
  shading.addColorStop(0, colors['price-fill'] ?? 'transparent');
  shading.addColorStop(1, 'transparent');
  ctx.fillStyle = shading;
  ctx.beginPath();
  for (const points of segments) {
    if (points.length < 2) continue;
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
    ctx.lineTo(points.at(-1)[0], bottom);
    ctx.lineTo(points[0][0], bottom);
    ctx.closePath();
  }
  ctx.fill();

  ctx.strokeStyle = colors.price;
  ctx.fillStyle = colors.price;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const points of segments) {
    const [firstX, firstY] = points[0];
    if (points.length === 1) ctx.fillRect(firstX - 1, firstY - 1, 2, 2);
    else {
      ctx.moveTo(firstX, firstY);
      for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
    }
  }
  ctx.stroke();
}

function drawIndicatorTrace(ctx, values, range, xAt, y, color, lineWidth = 1, continuous = false, interval = MINUTES) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash([]);
  values.forEach((value, offset) => {
    if (!Number.isFinite(value)) return;
    const slot = range.start + offset;
    const x = xAt(slot);
    const at = y(value);
    const starts = !Number.isFinite(values[offset - 1]) || !continuous && slot % interval === 0;
    const ends = !Number.isFinite(values[offset + 1]) || !continuous && (slot + 1) % interval === 0;
    if (starts && ends) ctx.fillRect(x - 1, at - 1, 2, 2);
    else if (starts) ctx.moveTo(x, at);
    else ctx.lineTo(x, at);
  });
  ctx.stroke();
}

function indicatorAt(values, start, slot) {
  const offset = slot - start;
  const index = Math.floor(offset);
  const before = values[index];
  const after = values[index + 1];
  if (Number.isFinite(before) && Number.isFinite(after) && (start + index + 1) % MINUTES !== 0) {
    return before + (after - before) * (offset - index);
  }
  const nearest = Math.round(offset);
  return Math.abs(nearest - offset) < .2 && Number.isFinite(values[nearest]) ? values[nearest] : null;
}

function drawTurnover(ctx, values, range, xAt, plotWidth, top, bottom, peak, colorAt, opacity = 42) {
  const barWidth = Math.min(plotWidth / (range.end - range.start + 1) * .74, 64, plotWidth * .055);
  const maxHeight = (bottom - top) * .30;
  ctx.save();
  ctx.globalAlpha = opacity / 100;
  values.forEach((value, offset) => {
    if (!Number.isFinite(value) || value <= 0) return;
    ctx.fillStyle = colorAt(offset);
    const barHeight = Math.max(.5, maxHeight * Math.min(1, value / peak));
    ctx.fillRect(xAt(range.start + offset) - barWidth / 2, bottom - barHeight, barWidth, barHeight);
  });
  ctx.restore();
}

function drawAmountBars(ctx, values, range, xAt, plotWidth, y, colors) {
  const barWidth = plotWidth / (range.end - range.start + 1) * .78;
  const base = y(0);
  values.forEach((value, offset) => {
    if (!Number.isFinite(value)) return;
    ctx.fillStyle = value === 0 ? colors.muted : value > 0 ? colors.up : colors.down;
    const barHeight = Math.max(.7, Math.abs(y(value) - base));
    ctx.fillRect(xAt(range.start + offset) - barWidth / 2, value > 0 ? base - barHeight : base,
      barWidth, barHeight);
  });
}

function drawBarOverlay(ctx, values, range, xAt, { left, right, top, bottom }, colors, peak, opacity) {
  const zero = (top + bottom) / 2;
  const radius = peak || 1;
  // Leave the bottom 30% of the main pane to the per-minute turnover bars.
  const scale = (bottom - top) * .18 / radius;
  ctx.save();
  ctx.globalAlpha = opacity / 100;
  stroke(ctx, left, zero, right, zero, colors.zero, [2, 3]);
  drawAmountBars(ctx, values, range, xAt, right - left, value => zero - Math.max(-radius, Math.min(radius, value)) * scale, colors);
  ctx.restore();
  return zero;
}

export function dailyTurnoverLabel(value, field) {
  return field === 'amount' ? amountLabel(value) : amountLabel(value).replace(/元$/, '');
}

export function drawDailyChart(canvas, bars, dates, { range, forming, colors, heldScale, turnover, indicator, valueViewport, layout }) {
  const { width, height, horizontal } = layout ?? measurePlot(canvas);
  const { left, right } = horizontal;
  const price = canvas.dataset.chart === 'price';
  const top = price ? 8 : 5;
  const bottom = height - (price ? 17 : 6);
  if (right <= left || bottom <= top) return;
  const ctx = prepareCanvas(canvas, width, height);
  if (!dates.length) return;
  const visible = bars.slice(range.start, range.end + 1);
  const macd = indicator?.slice(range.start, range.end + 1);
  const values = macd?.map(point => point?.histogram) ?? [];
  const scaleValues = price ? visible.flatMap(bar => bar ? [bar.low, bar.high] : []) :
    macd?.flatMap(point => point ? [point.dif, point.dea, point.histogram] : []) ?? [];
  const valueAxis = resolveValueAxis(chartRange(scaleValues, price ? 'price' : 'amount'), valueViewport,
    price ? 'daily-price' : 'daily-macd', heldScale);
  if (!valueAxis) return;
  const { extent, manual } = valueAxis;
  const { min, max } = extent;
  const x = slot => slotX(width, slot, range, horizontal);
  const y = value => bottom - (bottom - top) * (value - min) / (max - min);
  const valueAt = pixel => max - (pixel - top) * (max - min) / (bottom - top);
  const tickCount = Math.max(2, Math.round((bottom - top) / 54));
  const digits = manual ? tickDigits(extent, tickCount, 2) : 2;
  const axisLabel = manual ? value => Number(value.toFixed(digits)) === 0 ? '0' : value.toFixed(digits) : formatChartValue;
  const levels = scaleTicks(extent, tickCount, manual ? Number.EPSILON : .01);
  if (!price && min <= 0 && max >= 0 && !levels.includes(0)) levels.push(0);
  const axisTicks = levels.map(value => {
    const at = y(value);
    if (price || value === 0) stroke(ctx, left, at, right, at, price ? colors.grid : colors.zero, price ? [] : [2, 3]);
    return { label: axisLabel(value === 0 ? 0 : value), at };
  });
  const count = Math.min(visible.length, Math.max(2, Math.floor((right - left) / 72)));
  const timeTicks = price ? Array.from({ length: count }, (_, i) => {
    const slot = range.start + (count === 1 ? 0 : Math.round(i * (range.end - range.start) / (count - 1)));
    return { label: shortDate(dates[slot]), at: x(slot) };
  }) : [];
  const geometry = { left, right, top, bottom, range, axisTicks, timeTicks, axisScale: extent, valueAxis, y, axisLabel,
    labelAt: pixel => axisLabel(valueAt(pixel)) };
  const candleColor = bar => bar.close > bar.open ? colors.up : bar.close < bar.open ? colors.down : colors.muted;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, right - left, bottom - top);
  ctx.clip();
  if (!price) {
    drawAmountBars(ctx, values, range, x, right - left, y, colors);
    if (macd) {
      drawIndicatorTrace(ctx, macd.map(point => point?.dif), range, x, y, colors['session-average'], 1.2, true);
      drawIndicatorTrace(ctx, macd.map(point => point?.dea), range, x, y, colors['equal-weight'], 1.2, true);
    }
    ctx.restore();
    return geometry;
  }
  if (turnover) {
    const values = visible.map(bar => bar?.[turnover]);
    const peak = values.reduce((largest, value) => Number.isFinite(value) ? Math.max(largest, value) : largest, 0);
    if (peak > 0) drawTurnover(ctx, values, range, x, right - left, top, bottom, peak, offset => candleColor(visible[offset]));
  }
  const candleWidth = Math.min(16, (right - left) / visible.length * .72);
  visible.forEach((bar, offset) => {
    if (!bar) return;
    const at = x(range.start + offset);
    const color = candleColor(bar);
    stroke(ctx, at, y(bar.high), at, y(bar.low), color);
    const bodyTop = Math.min(y(bar.open), y(bar.close));
    const bodyHeight = Math.max(1.2, Math.abs(y(bar.close) - y(bar.open)));
    const bodyLeft = at - candleWidth / 2;
    if (bar.date === forming && candleWidth >= 3 && bodyHeight >= 3) {
      ctx.fillStyle = color;
      ctx.globalAlpha = .25;
      ctx.fillRect(bodyLeft, bodyTop, candleWidth, bodyHeight);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.strokeRect(bodyLeft, bodyTop, candleWidth, bodyHeight);
    } else {
      ctx.fillStyle = color;
      ctx.fillRect(bodyLeft, bodyTop, candleWidth, bodyHeight);
    }
  });
  ctx.restore();
  return { ...geometry, priceAt: valueAt, priceY: y };
}

export function drawChart(canvas, points, previousClose, colors, range = fullSession, dates = [], symmetric = false,
  amountOverlay = false, heldScale = null, { averages, equalWeight, sessionCloses, turnoverPoints = points, timeline,
    comparisons = [], showTurnover = true, cumulativeAmounts = false, amountAxis = 'total', macd, macdOverlay = false,
    valueViewport, axisContext = '', layout, turnoverColor, timeBands = [], settings = chartSettings } = {}) {
  const { width, height, horizontal } = layout ?? measurePlot(canvas);
  const { left, right: edge } = horizontal;
  if (edge <= left || height === 0) return;
  const xAt = slot => slotX(width, slot, range, horizontal);
  const ctx = prepareCanvas(canvas, width, height);
  const kind = canvas.dataset.chart;
  const isPrice = kind === 'price';
  const isMacd = !isPrice && Boolean(macd);
  const dualAmountScale = !isPrice && !isMacd && cumulativeAmounts;
  const totalAxis = dualAmountScale && amountAxis === 'total';
  const firstDay = Math.floor(range.start / MINUTES);
  const lastDay = Math.floor(range.end / MINUTES);
  const singleDay = firstDay === lastDay;
  const usesPercent = isPrice && (singleDay || timeline) && Number.isFinite(previousClose) && previousClose > 0;
  const reference = usesPercent ? previousClose : null;
  const held = heldScale?.reference === reference ? heldScale : null;
  const top = 3;
  const bottom = height - (isPrice ? 18 : 4);
  const pointValue = point => isPrice ? (usesPercent ? point.percent : point.price) : point.delta;
  const visible = points.slice(range.start, range.end + 1);
  const visibleMacd = macd?.slice(range.start, range.end + 1);
  const histogram = visibleMacd?.map(point => point?.histogram);
  const values = isMacd ? histogram : visible.map(pointValue);
  const subplotLines = isMacd ? [
    { values: visibleMacd.map(point => point?.dif), color: colors['session-average'] },
    { values: visibleMacd.map(point => point?.dea), color: colors['equal-weight'] },
  ] : dualAmountScale ? [
    { values: visible.map(point => point.today), color: colors['session-average'] },
    { values: visible.map(point => point.previous), color: colors['equal-weight'] },
  ] : [];
  const visibleAverage = isPrice ? (averages?.slice(range.start, range.end + 1) ?? []).map(value =>
    value === null || !usesPercent ? value : (value / previousClose - 1) * 100) : [];
  const visibleEqual = usesPercent ? equalWeight?.slice(range.start % MINUTES, range.end % MINUTES + 1) ?? [] : [];
  const comparisonLines = comparisons.map(({ values, color }) => ({ values: values.slice(range.start, range.end + 1), color }));
  const subplotValues = subplotLines.flatMap(line => line.values);
  const key = isPrice ? usesPercent ? `return:${reference}:${symmetric}` : 'price' : isMacd ? 'macd' : 'delta';
  const primary = resolveValueAxis(chartRange([...values, ...visibleAverage, ...visibleEqual,
    ...comparisonLines.flatMap(line => line.values), ...(dualAmountScale ? [] : subplotValues)], kind, usesPercent, symmetric),
  totalAxis ? null : valueViewport, `${axisContext}:${key}`, held?.extent);
  const cumulative = dualAmountScale ? resolveValueAxis(chartRange(subplotValues, 'amount'),
    totalAxis ? valueViewport : null, `${axisContext}:total`, held?.cumulativeExtent) : null;
  const extent = primary?.extent ?? null;
  const cumulativeExtent = cumulative?.extent ?? null;
  const valueAxis = totalAxis ? cumulative : primary;
  const visibleTurnover = showTurnover && isPrice ? visible.reduce((peak, point) => Math.max(peak, point.amount ?? 0), 0) : 0;
  const turnoverPeak = held?.turnoverPeak || visibleTurnover;
  const overlayBars = isPrice && macdOverlay ? histogram ?? [] :
    isPrice && amountOverlay ? visible.map(point => point.delta) : [];
  const overlayPeak = overlayBars.reduce((peak, value) => Number.isFinite(value) ? Math.max(peak ?? 0, Math.abs(value)) : peak, null);
  const comparisonPeak = held?.comparisonPeak || overlayPeak;

  for (const band of timeBands) {
    const start = Math.max(range.start, band.start), end = Math.min(range.end, band.end);
    if (start > end) continue;
    const x = xAt(start - .5);
    ctx.fillStyle = band.color;
    ctx.fillRect(x, top, xAt(end + .5) - x, bottom - top);
  }
  if (!timeline && isPrice && singleDay) {
    const noon = xAt(firstDay * MINUTES + lunch - .5);
    if (noon > left && noon < edge) stroke(ctx, noon, top, noon, bottom, colors.zero, [2, 3]);
  }
  for (let day = firstDay + 1; !timeline && day <= lastDay; day++) {
    const boundary = xAt(day * MINUTES - .5);
    stroke(ctx, boundary, top, boundary, bottom, colors.zero, [2, 3]);
  }
  const timeTicks = [];
  if (isPrice && timeline) {
    const sections = Math.min(4, Math.max(2, Math.floor((edge - left) / 72)));
    for (let i = 0; i <= sections; i++) {
      const slot = Math.round(range.start + (range.end - range.start) * i / sections);
      timeTicks.push({ label: timeline(slot), at: i === 0 ? left : i === sections ? edge : xAt(slot) });
    }
  } else if (isPrice && singleDay && range.end - range.start === MINUTES - 1) {
    timeTicks.push(...fullSessionTicks(width, horizontal));
  } else if (isPrice && singleDay) {
    timeTicks.push({ label: minuteLabel(range.start), at: left });
    ticks.slice(1, -1).forEach((label, i) => {
      const at = xAt(firstDay * MINUTES + (i + 1) * 60 - .5);
      const clearance = i === 1 ? 58 : 37;
      if (at > left + clearance && at < edge - clearance) timeTicks.push({ label, at });
    });
    timeTicks.push({ label: minuteLabel(range.end), at: edge });
  } else if (isPrice) {
    timeTicks.push({ label: shortDate(dates[firstDay]), at: left });
    for (let day = firstDay + 1; day < lastDay; day++) {
      const at = xAt(day * MINUTES + (MINUTES - 1) / 2);
      if (at - timeTicks.at(-1).at >= 44 && edge - at >= 44) timeTicks.push({ label: shortDate(dates[day]), at });
    }
    timeTicks.push({ label: shortDate(dates[lastDay]), at: edge });
  }
  const comparisonZero = overlayPeak == null ? null :
    drawBarOverlay(ctx, overlayBars, range, xAt, { ...horizontal, top, bottom }, colors, comparisonPeak,
      macdOverlay ? settings.macdOpacity : settings.amountOpacity);
  const axisScale = { reference, extent, cumulativeExtent, turnoverPeak, comparisonPeak };
  const hasAverage = visibleAverage.some(Number.isFinite);
  const hasEqualWeight = visibleEqual.some(Number.isFinite);
  const bounds = { top, bottom, left, right: edge, timeTicks, axisTicks: [], comparisonZero, axisScale, valueAxis, hasAverage, hasEqualWeight };
  if (!extent && !cumulativeExtent) return bounds;

  const { min, max } = extent ?? cumulativeExtent;
  const y = value => bottom - (bottom - top) * (value - min) / (max - min);
  const cumulativeY = cumulativeExtent ? value => bottom - (bottom - top) * (value - cumulativeExtent.min) /
    (cumulativeExtent.max - cumulativeExtent.min) : y;
  const displayExtent = totalAxis ? cumulativeExtent : extent;
  const displayY = totalAxis ? cumulativeY : y;
  const manual = valueAxis?.manual;
  const tickCount = isPrice ? Math.max(3, Math.round((bottom - top) / 58)) :
    dualAmountScale ? Math.max(3, Math.round((bottom - top) / 22)) : 2;
  const digits = manual ? tickDigits(displayExtent, tickCount, 2) : 2;
  const axisLabel = value => {
    if (!isPrice && !isMacd) {
      const absolute = Math.abs(value);
      const unit = absolute >= 1e8 ? 1e8 : absolute >= 1e4 ? 1e4 : 1;
      const places = manual ? tickDigits(displayExtent, tickCount, 0, unit) : 0;
      return absolute < .5 * 10 ** -places ? '0' : amountLabel(value, false, places);
    }
    const rounded = Math.abs(value) < .5 * 10 ** -digits ? 0 : value;
    if (isMacd && !manual) return formatChartValue(rounded);
    return `${usesPercent && rounded > 0 ? '+' : ''}${rounded.toFixed(digits)}${usesPercent ? '%' : ''}`;
  };
  const hasReference = !isPrice || usesPercent;
  const tickY = value => Math.max(top + 2, Math.min(bottom, displayY(value)));
  const zeroVisible = displayExtent?.min <= 0 && displayExtent?.max >= 0;
  let levels = displayExtent ? scaleTicks(displayExtent, tickCount, manual ? Number.EPSILON : isPrice || isMacd ? .01 : 1) : [];
  if (displayExtent && hasReference && zeroVisible) {
    // Reserve room for the reference label when the axis is fitted close to zero.
    const referenceY = dualAmountScale ? tickY : displayY;
    levels = levels.filter(value => (!totalAxis || value > 0) && Math.abs(referenceY(value) - referenceY(0)) >= 13);
    if (dualAmountScale) {
      let lastTick = Infinity;
      levels = levels.filter(value => {
        const at = tickY(value);
        if (lastTick - at < 12) return false;
        lastTick = at;
        return true;
      });
    }
    levels.push(0);
  }
  if (dualAmountScale && extent?.min <= 0 && extent?.max >= 0) stroke(ctx, left, y(0), edge, y(0), colors.zero, [2, 3]);
  const axisTicks = levels.map(value => {
    const at = displayY(value);
    if (value === 0 && hasReference && !dualAmountScale) stroke(ctx, left, at, edge, at, colors.zero, isPrice ? [] : [2, 3]);
    else if (isPrice) stroke(ctx, left, at, edge, at, colors.grid);
    const label = axisLabel(value);
    return { label: isPrice && !usesPercent && label.length > 8 ? value.toExponential(1) : label, at: tickY(value) };
  });

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, edge - left, bottom - top);
  ctx.clip();
  const turnover = visibleTurnover > 0;
  if (isPrice) {
    if (turnover) {
      const samples = turnoverPoints.slice(range.start, range.end + 1);
      const closes = sessionCloses ?? { [firstDay]: reference };
      drawTurnover(ctx, samples.map(point => point.amount), range, xAt, edge - left, top, bottom, turnoverPeak, offset => {
        const slot = range.start + offset;
        if (turnoverColor) return turnoverColor(slot);
        const point = samples[offset];
        const previousClose = slot % MINUTES === 0 ? closes[slot / MINUTES] : null;
        const reference = point.open ?? previousClose ?? turnoverPoints[slot - 1]?.price;
        if (!Number.isFinite(reference) || !Number.isFinite(point.price)) return colors.muted;
        return point.price >= reference ? colors.up : colors.down;
      }, settings.turnoverOpacity);
    }
    drawPriceTrace(ctx, values, range, xAt, y, top, bottom, colors, Boolean(timeline));
    for (const line of comparisonLines) drawIndicatorTrace(ctx, line.values, range, xAt, y, line.color, 1.1, true);
    if (hasAverage) drawIndicatorTrace(ctx, visibleAverage, range, xAt, y, colors['session-average']);
    if (hasEqualWeight) drawIndicatorTrace(ctx, visibleEqual, range, xAt, y, colors['equal-weight'], .9);
  } else {
    if (extent) drawAmountBars(ctx, values, range, xAt, edge - left, y, colors);
    for (const line of subplotLines) drawIndicatorTrace(ctx, line.values, range, xAt, cumulativeY, line.color, 1.2);
  }
  ctx.restore();
  const valueAt = pixel => {
    const { min, max } = displayExtent;
    return max - (pixel - top) * (max - min) / (bottom - top);
  };
  const priceScale = isPrice ? {
    priceAt: pixel => usesPercent ? previousClose * (1 + valueAt(pixel) / 100) : valueAt(pixel),
    priceY: price => y(usesPercent ? (price / previousClose - 1) * 100 : price),
  } : {};
  const averageStart = visibleAverage.findIndex(value => Number.isFinite(value) && y(value) >= top && y(value) <= bottom);
  const averageGeometry = hasAverage ? {
    averageAnchor: averageStart < 0 ? null : { x: xAt(range.start + averageStart), y: y(visibleAverage[averageStart]) },
    averageYAt(x) {
      const slot = positionAt(width, x, range, false, horizontal);
      const value = slot == null ? null : indicatorAt(visibleAverage, range.start, slot);
      return value == null ? null : y(value);
    },
  } : {};
  return { ...bounds, y: displayY, pointValue, axisLabel, axisTicks, turnover,
    labelAt: displayExtent && (pixel => axisLabel(valueAt(pixel))),
    ...priceScale, ...averageGeometry };
}

function chartContext(canvas, range) {
  const { clientWidth: width, clientHeight: height } = canvas;
  if (width <= 0 || height < 40) return null;
  const bounds = plotBounds(width, canvas);
  if (bounds.right <= bounds.left) return null;
  const ctx = prepareCanvas(canvas, width, height);
  return { ctx, ...bounds, top: 5, bottom: height - 18, x: slot => slotX(width, slot, range, bounds) };
}

// Like the market dashboard, put the clock under the price chart and
// reserve a line for the indicator readings immediately above the subplot.
function cashflowPanes({ top, bottom }, price, flow, stripHeight) {
  if (!price || !flow) return {
    price: price ? { top, bottom } : null,
    flow: flow ? { top: top + stripHeight, bottom } : null,
    timeTop: bottom, stripTop: 0,
  };
  const flowBottom = bottom + 10;
  const height = flowBottom - top - 24 - stripHeight;
  const timeTop = top + Math.round(height * .6);
  const stripTop = timeTop + 20;
  return {
    price: { top, bottom: timeTop },
    flow: { top: stripTop + stripHeight + 4, bottom: flowBottom },
    timeTop, stripTop,
  };
}

// The two series have different magnitudes, but a single zero. Changing
// which scale is labelled must never shift either series or the baseline.
function minuteNetScale({ top, bottom }, values, zero) {
  const peak = Math.max(...values.filter(Number.isFinite).map(Math.abs));
  const scale = .93 * Math.min(zero - top, bottom - zero) / (peak || 1);
  return { peak, zero, y: value => zero - value * scale, at: pixel => peak ? (zero - pixel) / scale : 0 };
}

function drawBoardPrice({ ctx, left, right, x }, { top, bottom }, visible, previousClose, range, colors, shape) {
  const bars = visible.filter(Boolean);
  if (!bars.length) return null;
  // Constituents supply one price per minute. Use those observations directly,
  // without inferring the open, high or low of a candle.
  const closeOnly = Number.isFinite(bars[0]);
  const hasClose = Number.isFinite(previousClose) && previousClose > 0;
  const level = price => hasClose ? relativeChange(price, previousClose) : price;
  const levelsInView = closeOnly ? bars.map(level) : bars.flatMap(bar => [level(bar[2]), level(bar[1])]);
  const extent = chartRange(levelsInView, 'price', hasClose);
  const span = extent.max - extent.min;
  const height = bottom - top;
  const at = value => bottom - (value - extent.min) * height / span;
  const y = price => at(level(price));
  const valueAt = pixel => pixel < top || pixel > bottom ? null : extent.min + (bottom - pixel) * span / height;
  const priceAt = pixel => {
    const value = valueAt(pixel);
    return hasClose && value != null ? previousClose * (1 + value / 100) : value;
  };
  // Reserve the reference first, including on entirely positive/negative days.
  const levels = scaleTicks(extent, Math.max(4, Math.round(height / 42)), .01);
  if (hasClose) levels.unshift(0);
  const ticks = [];
  for (const value of levels) {
    const position = at(value);
    if (ticks.some(tick => Math.abs(tick.y - position) < 17)) continue;
    const reference = hasClose && value === 0;
    const label = !hasClose ? value.toFixed(2) : reference ? '0%' : (value > 0 ? '+' : '') + value.toFixed(2) + '%';
    ticks.push({ label, y: position, reference });
    stroke(ctx, left, position, right, position, reference ? colors.zero : colors.grid);
  }
  ticks.sort((a, b) => a.y - b.y);
  const width = Math.min(12, (right - left) / (range.end - range.start + 1) * .64);
  ctx.save();
  if (closeOnly || shape === 'line') {
    drawPriceTrace(ctx, closeOnly ? visible : visible.map(bar => bar?.[3]), range, x, y, top, bottom,
      { price: colors.quote, 'price-fill': colors.quoteFill });
  } else {
    for (const [offset, bar] of visible.entries()) {
      if (!bar) continue;
      const [open, high, low, close] = bar;
      const at = x(range.start + offset);
      const color = close >= open ? colors.up : colors.down;
      stroke(ctx, at, y(high), at, y(low), color);
      ctx.fillStyle = color;
      ctx.fillRect(at - width / 2, y(Math.max(open, close)), width, Math.max(1, Math.abs(y(close) - y(open))));
    }
  }
  ctx.restore();
  return { ticks, priceAt, percentAt: hasClose ? valueAt : null };
}

// Fade the outgoing grid and traces in place, leaving the selected curve
// for the foreground pass so there is never a second copy of it.
function drawOutgoingFlow(box, visible, range, colors, shape, { outgoing, code, fade, entering }) {
  const { ctx, left, right, x } = box;
  const { geometry, prices, previousClose, minutes, opacity } = outgoing;
  ctx.save();
  ctx.globalAlpha = fade;
  for (const { at } of geometry.axisTicks) {
    stroke(ctx, left, at, right, at, at === geometry.y(0) ? colors.zero : colors.grid);
  }
  if (geometry.priceAt) {
    drawBoardPrice(box, geometry.panes.price, prices.slice(range.start, range.end + 1), previousClose, range, colors, shape);
  }
  if (geometry.minute) {
    ctx.globalAlpha = fade * (geometry.minuteAxis ? .92 : .58);
    drawAmountBars(ctx, minutes.slice(range.start, range.end + 1), range, x, right - left, geometry.minute.y, colors);
  }
  if (entering) {
    for (const line of visible) {
      if (line.code === code || !opacity.has(line.code)) continue;
      ctx.globalAlpha = fade * opacity.get(line.code);
      drawIndicatorTrace(ctx, line.values, range, x, geometry.y, line.color, 1.1, false, lunch);
    }
  }
  ctx.restore();
}

function smallChartBounds(values, symmetry, cashflow) {
  const floor = symmetry == null ? Math.min(0, ...values) : -symmetry;
  const ceiling = symmetry == null ? Math.max(0, ...values) : symmetry;
  const edgeRoom = cashflow ? (ceiling - floor) * .08 : 0;
  return {
    low: floor === ceiling ? -1 : floor === 0 ? -edgeRoom : floor,
    high: floor === ceiling ? 1 : ceiling === 0 ? edgeRoom : ceiling,
  };
}

export function drawSmall(canvas, series, {
  symmetry, decimals = 1, cursor, bars = false, unit = '', tickCount, colors = chartsStyle(),
  range = fullSession, cashflow, axisSeries, valueViewport, axisContext = '', sessionDates = [], spotReturns,
} = {}) {
  const box = chartContext(canvas, range);
  if (!box) return;
  const { ctx, left, right, x } = box;
  const visible = series.map(line => ({ ...line, values: line.values.slice(range.start, range.end + 1) }));
  const prices = cashflow?.prices?.slice(range.start, range.end + 1);
  const minutes = cashflow?.minutes?.slice(range.start, range.end + 1);
  const hasNet = cashflow && visible.some(line => !line.hidden && line.values.some(Number.isFinite));
  const withMinutes = hasNet && minutes?.some(Number.isFinite);
  // Reserve the final plot bounds while the first quote is in flight.
  const hasPrices = prices?.some(Boolean);
  const panes = cashflow && cashflowPanes(box, hasPrices || (hasNet && cashflow.pending), hasNet, cashflow.stripHeight ?? 0);
  const motion = cashflow?.motion;
  const reveal = motion?.reveal ?? 1;
  if (motion?.fade > 0) drawOutgoingFlow(box, visible, range, colors, cashflow.shape, motion);
  ctx.globalAlpha = reveal;
  const timeTicks = sessionDates.length > 1 ? sessionDates.map((date, i) =>
    ({ at: x((i + .5) * MINUTES - .5), label: shortDate(date) })) : cashflow?.timeTicks?.(canvas.clientWidth, box, range) ?? null;
  const { top, bottom } = panes?.flow ?? box;
  const plotBottom = panes?.flow?.bottom ?? box.bottom;
  const focused = axisSeries?.slice(range.start, range.end + 1).filter(Number.isFinite);
  // An extra board opened from the full table may extend beyond the top 15.
  // Include it in the plot extent, but not in the anchors of the ranked labels.
  const all = visible.flatMap(line => line.values).filter(Number.isFinite);
  const ranked = cashflow && visible.some(line => line.supplemental) ?
    visible.flatMap(line => line.supplemental ? [] : line.values).filter(Number.isFinite) : all;
  const values = focused?.length ? focused : all;
  const bounds = smallChartBounds(values, symmetry, cashflow);
  const { low: baseLow, high: baseHigh } = bounds;
  const padding = cashflow ? (baseHigh - baseLow) * .04 : 0;
  const automatic = {
    min: (withMinutes ? Math.min(baseLow, -baseHigh * .38) : baseLow) - padding,
    max: (withMinutes ? Math.max(baseHigh, -baseLow * .38) : baseHigh) + padding,
  };
  const valueAxis = values.length && (!cashflow || hasNet) ? resolveValueAxis(automatic, valueViewport, axisContext) : null;
  const { min: low, max: high } = valueAxis?.extent ?? automatic;
  const manual = valueAxis?.manual;
  const y = value => bottom - (value - low) / (high - low) * (bottom - top);
  const minute = withMinutes ? minuteNetScale(panes.flow, minutes, y(0)) : null;
  const minuteAxis = Boolean(minute?.peak && cashflow.minuteAxis);
  const axisY = minuteAxis ? minute.y : y;
  const scale = minuteAxis ? { min: -minute.peak, max: minute.peak } : { min: low, max: high };
  // Anchor the board buttons to the overview, even on a focused scale or split chart.
  const marks = cashflow && values !== ranked ? smallChartBounds(ranked, symmetry, cashflow) : bounds;
  const baseY = value => box.bottom - (value - marks.low) / (marks.high - marks.low) * (box.bottom - box.top);
  const count = minute ? Math.max(3, Math.min(7, Math.ceil((axisY(scale.min) - axisY(scale.max)) / 23))) :
    cashflow ? Math.max(2, Math.min(tickCount ?? 4, Math.floor((bottom - top) / 26))) : tickCount ?? 4;
  const places = manual ? tickDigits(valueAxis.extent, count, decimals) : decimals;
  const levels = tickCount || manual ? [
    ...scaleTicks(scale, count, manual ? Number.EPSILON : 10 ** -decimals)
      .filter(value => Math.abs(axisY(value) - axisY(0)) >= (cashflow ? 15 : 13)), ...(low <= 0 && high >= 0 ? [0] : []),
  ] : [...new Set([high, 0, low])];
  if (minuteAxis && levels.length === 1 && minute.zero - minute.y(minute.peak) >= 15) {
    levels.push(-minute.peak, minute.peak);
  }
  const axisTicks = (cashflow && !hasNet ? [] : levels).map(value => {
    const at = axisY(value);
    ctx.strokeStyle = value === 0 ? colors.zero : colors.grid;
    ctx.beginPath(); ctx.moveTo(left, at); ctx.lineTo(right, at); ctx.stroke();
    return { label: value.toFixed(places) + unit, at };
  });
  if (sessionDates.length > 1) {
    for (let i = 1; i < sessionDates.length; i++) {
      const at = x(i * MINUTES - .5);
      stroke(ctx, at, top, at, bottom, colors.zero, [2, 3]);
    }
  } else if (range.start < lunch && range.end >= lunch) {
    const noon = x(lunch - .5);
    if (panes?.price) stroke(ctx, noon, box.top, noon, panes.price.bottom, colors.zero, [2, 3]);
    if (!panes?.price || panes.flow) stroke(ctx, noon, top, noon, bottom, colors.zero, [2, 3]);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top - 1, right - left, bottom - top + 2);
  ctx.clip();
  if (minute) {
    ctx.globalAlpha = reveal * (minuteAxis ? .92 : .58);
    drawAmountBars(ctx, minutes, range, x, right - left, minute.y, colors);
  }
  for (const line of visible) {
    if (line.hidden || motion && line.code === motion.code) continue;
    ctx.globalAlpha = reveal * (line.opacity ?? 1);
    if (bars) {
      const width = Math.max(sessionDates.length > 1 ? 1 / (window.devicePixelRatio || 1) : 1,
        (right - left) / (range.end - range.start + 1) * .82);
      line.values.forEach((value, index) => {
        if (!Number.isFinite(value)) return;
        ctx.fillStyle = value >= 0 ? colors.up : colors.down;
        const bar = y(value);
        ctx.fillRect(x(range.start + index) - width / 2, Math.min(y(0), bar), width, Math.max(.8, Math.abs(bar - y(0))));
      });
    } else {
      ctx.strokeStyle = ctx.fillStyle = line.color ?? colors.price;
      ctx.lineWidth = line.emphasized ? (minuteAxis ? 1.25 : 1.7) : 1.1;
      ctx.setLineDash(line.dash ?? []);
      ctx.beginPath();
      line.values.forEach((value, index) => {
        if (!Number.isFinite(value)) return;
        const slot = range.start + index;
        const before = line.values[index - 1];
        if (slot !== MINUTES / 2 && Number.isFinite(before)) {
          ctx.lineTo(x(slot), y(value));
        } else {
          ctx.moveTo(x(slot), y(value));
          ctx.fillRect(x(slot) - 1, y(value) - 1, 2, 2);
        }
      });
      if (minute && line.emphasized && colors.subplot) {
        ctx.save();
        ctx.strokeStyle = colors.subplot;
        ctx.lineWidth += 1.7;
        ctx.stroke();
        ctx.restore();
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  let spotPoint;
  if (spotReturns?.some(Number.isFinite) && values.length) {
    // A single linear scale across the window, anchored at the basis zero.
    // Do not feed index returns to the point-axis domain or cursor.
    const peak = Math.max(...spotReturns.filter(Number.isFinite).map(Math.abs), .01);
    const factor = .85 * Math.min(automatic.max, -automatic.min) / peak;
    const position = value => y(value * factor);
    spotPoint = slot => {
      if (!Number.isFinite(spotReturns[slot])) return null;
      const at = position(spotReturns[slot]);
      return at >= top && at <= bottom ? { x: x(slot), y: at } : null;
    };
    ctx.lineJoin = 'round';
    ctx.globalAlpha = .55;
    drawIndicatorTrace(ctx, spotReturns, range, x, position, colors.zero, 2.4, false, lunch);
    ctx.globalAlpha = 1;
    drawIndicatorTrace(ctx, spotReturns, range, x, position, colors['equal-weight'], 1.25, false, lunch);
  }
  ctx.restore();
  const boardPrice = hasPrices && drawBoardPrice(box, panes.price, prices, cashflow.previousClose, range, colors, cashflow.shape);
  if (Number.isInteger(cursor) && cursor >= range.start && cursor <= range.end) {
    if (panes?.price) stroke(ctx, x(cursor), box.top, x(cursor), panes.price.bottom, colors.zero);
    if (!panes?.price || panes.flow) stroke(ctx, x(cursor), top, x(cursor), bottom, colors.zero);
  }
  ctx.globalAlpha = 1;
  if (motion) {
    // Project the original minute samples into the moving viewport. Neither
    // the amounts nor the gaps (including lunch) are interpolated.
    const { code, from, progress } = motion;
    ctx.globalAlpha = motion.alpha;
    const trace = visible.find(line => line.code === code);
    const project = amount => from(amount) * (1 - progress) + y(amount) * progress;
    const width = 1.1 + (minuteAxis ? .15 : .6) * motion.weight;
    drawIndicatorTrace(ctx, trace.values, range, x, project, trace.color, width, false, lunch);
    ctx.globalAlpha = 1;
  }
  const cursorDigits = Math.max(2, places);
  const labelAt = valueAxis ? pixel => {
    const value = minuteAxis ? minute.at(pixel) : low + (bottom - pixel) / (bottom - top) * (high - low);
    return (Math.abs(value) < .5 * 10 ** -cursorDigits ? 0 : value).toFixed(cursorDigits) + unit;
  } : null;
  return { left, right, top: box.top, bottom: plotBottom, markBottom: box.bottom, panes, minute, minuteAxis, y, baseY, axisTicks, timeTicks, spotPoint, valueAxis, priceTicks: boardPrice?.ticks ?? [],
    priceAt: boardPrice?.priceAt, percentAt: boardPrice?.percentAt, labelAt };
}
