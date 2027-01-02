import { drawLabels, drawSmall, fullSession, panWindow, positionAt, slotX, wheelWindow, zoomWindow } from './charts.mjs';
import { MINUTES, minuteLabel, relativeChange } from './session.mjs';
import { formatBoardChange, renderBoardPrice, renderBoardPriceAxis } from './cashflow-board-price.mjs';

const midday = MINUTES / 2 - .5;
const sameWindow = (a, b) => a.start === b.start && a.end === b.end;
export const flowSeriesColors = {
  dark: ['#ed9b9b', '#81b6ee', '#d6b76e', '#7dc5ad', '#bd9be5', '#e5a883', '#69c6d1', '#acb4ed',
    '#db9abd', '#aec77c', '#e6c09f', '#8ba4ce', '#71bdb8', '#e38b68', '#b6cbdf', '#90c9d7'],
  light: ['#a9454e', '#2d69ac', '#86640e', '#23795c', '#7650a8', '#ab612c', '#127884', '#525da8',
    '#96496e', '#547322', '#87603e', '#466393', '#26736d', '#b04b25', '#58667b', '#23667a'],
};

// Keep a palette slot for each board still on screen, including a board
// opened from the table outside the top 15. A theme change only changes the ink.
export function assignFlowColors(slots, codes, theme, extra) {
  const palette = flowSeriesColors[theme === 'light' ? 'light' : 'dark'];
  const visible = new Set(codes);
  if (extra) visible.add(extra);
  for (const code of slots.keys()) if (!visible.has(code)) slots.delete(code);
  const used = new Set(slots.values());
  for (const code of visible) {
    if (slots.has(code)) continue;
    const slot = palette.findIndex((_, index) => !used.has(index));
    slots.set(code, slot);
    used.add(slot);
  }
  return code => palette[slots.get(code)];
}

export function flowRankGap(top, bottom, count) {
  return Math.min(18, (bottom - top) / Math.max(1, count - 1));
}

export function bindCashflowChartControls(chart, redraw) {
  chart.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  // A new gesture should immediately use the final scale for hit testing.
  chart.canvas.addEventListener('pointerdown', () => chart.motion?.finish(), { capture: true });
  chart.strip = chart.side.querySelector('.cashflow-observation');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'cashflow-scale';
  button.hidden = true;
  button.setAttribute('aria-label', '资金副图使用本分钟净额刻度');
  button.addEventListener('click', () => {
    chart.minuteAxis = !chart.minuteAxis;
    redraw();
  });
  chart.strip.append(button);
  chart.scaleButton = button;
}

export function markRankedBoard(chart, button) {
  if (chart.rankedButton === button) return;
  chart.rankedButton?.removeAttribute('aria-current');
  chart.rankedButton = button;
  button?.setAttribute('aria-current', 'true');
}

// Expanding the members reduces the board list's viewport. Only scroll
// that list, and only if the newly selected row would be out of view.
export function revealRankedBoard(chart) {
  chart.revealFrame ??= requestAnimationFrame(() => {
    chart.revealFrame = null;
    const row = chart.rankedButton?.closest('tr');
    const list = row?.closest('.tdx-flow-scroll');
    if (!list?.clientHeight) return;
    const top = list.getBoundingClientRect().top + list.clientTop;
    const header = list.querySelector('thead').offsetHeight;
    const bounds = row.getBoundingClientRect();
    if (bounds.top < top + header) list.scrollTop += bounds.top - top - header;
    else if (bounds.bottom > top + list.clientHeight) list.scrollTop += bounds.bottom - top - list.clientHeight;
  });
}

export function bindCashflowBoardKeys(list, selector, select) {
  list.addEventListener('click', event => {
    event.target.closest(selector)?.focus({ preventScroll: true });
  });
  list.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step || !event.target.matches(selector)) return;
    const buttons = [...list.querySelectorAll(selector)].filter(button =>
      !button.disabled && button.tabIndex >= 0 && button.getClientRects().length);
    if (list.hasAttribute('data-tdx-marks')) buttons.sort((a, b) => a.offsetTop - b.offsetTop);
    const index = buttons.indexOf(event.target);
    if (index < 0) return;
    event.preventDefault();
    const next = buttons[index + step];
    if (!next) return;
    next.focus({ preventScroll: true });
    select(next);
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}

export function bindCashflowRankingRows(rows, selector, select) {
  bindCashflowBoardKeys(rows, selector, button => select(button, false, false));
  rows.addEventListener('click', event => {
    const row = event.target.closest('tr');
    if (!row || event.defaultPrevented) return;
    // A drag to copy a number must not also select the row.
    const control = event.target.closest('button, a');
    const button = control ?? row.querySelector(selector);
    if (!button?.matches(selector) || button.disabled) return;
    if (!control) {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && row.contains(selection.anchorNode)) return;
      button.focus({ preventScroll: true });
    }
    // Only the stacked layout needs to bring the chart back into view.
    select(button, !window.matchMedia('(min-width: 1024px)').matches, true);
  });
}

export function nextCashflowSort(current, key) {
  if (current?.key !== key) return { key, order: 1 };
  return current.order > 0 ? { key, order: -1 } : null;
}

// As on the market dashboard, only a manual sort shows an arrow. The table
// and aria-sort still follow the current ranking when that override is cleared.
export function cashflowSortHeaders(root, attribute) {
  const columns = [...root.querySelectorAll('[' + attribute + ']')].map(button => {
    const label = button.textContent;
    const icon = document.createElement('span');
    icon.className = 'tdx-sort-icon';
    icon.textContent = '↑';
    icon.setAttribute('aria-hidden', 'true');
    button.title = '依次切换正序、倒序和默认顺序';
    button.append(icon);
    return { button, label, icon, key: button.getAttribute(attribute) };
  });
  return (selection, defaults, keys, describe = (_, label) => label) => {
    const sort = selection ?? defaults;
    for (const { button, label, icon, key } of columns) {
      const head = button.parentElement;
      head.hidden = Boolean(keys && !keys.includes(key));
      const active = sort.key === key;
      if (active) head.setAttribute('aria-sort', sort.order < 0 ? 'descending' : 'ascending');
      else head.removeAttribute('aria-sort');
      icon.dataset.order = selection?.key === key ? String(selection.order) : '0';
      const next = nextCashflowSort(selection, key);
      const action = !next ? '恢复默认顺序' : next.order > 0 ? '从小到大排序' : '从大到小排序';
      button.setAttribute('aria-label', describe(key, label) + '，' + action);
    }
    return sort;
  };
}

export function renderMemberNotice(panel, context, notices, loading, chart) {
  // The ranking below the detail must stay under the pointer between two selections.
  if (!loading) panel.style.height = '';
  else if (!panel.style.height && !panel.querySelector('.tdx-flow-scroll').hidden) {
    const height = panel.getBoundingClientRect().height;
    if (height) panel.style.height = height + 'px';
  }
  // A partial-sample warning can take up another line after the first response.
  if (!loading && panel.getAttribute('aria-busy') === 'true') revealRankedBoard(chart);
  panel.setAttribute('aria-busy', String(loading));
  const heading = panel.querySelector('h2');
  const summary = context.filter(Boolean).join(' · ');
  heading.title = [heading.textContent, summary].filter(Boolean).join('\n');
  heading.setAttribute('aria-description', summary);
  const status = panel.querySelector(':scope > [role="status"]');
  const message = notices.filter(Boolean).join(' · ');
  if (status.textContent !== message) status.textContent = message;
}

// Both sources share display preferences. Binding the hidden toolbar must not
// activate its feed or overwrite a choice already made in the visible one.
function sharedChartOption(attribute, storageKey, initial) {
  let value = initial;
  const updates = [];
  return (root, redraw) => {
    const controls = [...root.querySelectorAll('[' + attribute + ']')];
    if (!updates.length) {
      try {
        const saved = localStorage.getItem(storageKey);
        if (controls.some(control => control.getAttribute(attribute) === saved)) value = saved;
      } catch { /* The page can keep its own choice without storage. */ }
    }
    function sync() {
      for (const control of controls) {
        const active = control.getAttribute(attribute) === value;
        if (control.type === 'checkbox') control.checked = active;
        else control.setAttribute('aria-pressed', String(active));
      }
    }
    sync();
    updates.push(() => { sync(); redraw(); });
    for (const control of controls) {
      const toggle = control.type === 'checkbox';
      control.addEventListener(toggle ? 'change' : 'click', () => {
        const next = toggle && !control.checked ? initial : control.getAttribute(attribute);
        if (next === value) return;
        value = next;
        try { localStorage.setItem(storageKey, value); }
        catch { /* Continue with the in-memory choice. */ }
        for (const update of updates) update();
      });
    }
    return () => value;
  };
}

export const bindCashflowPriceShape = sharedChartOption('data-cashflow-price-shape', 'onechart-cashflow-price-shape', 'candlestick');
export const bindCashflowAxisMode = sharedChartOption('data-cashflow-axis-mode', 'onechart-cashflow-axis-mode', 'ranking');

function cashflowAmount(amount) {
  if (!Number.isFinite(amount)) return '—';
  const rounded = Number(amount.toFixed(2));
  return (rounded > 0 ? '+' : '') + rounded.toFixed(2) + '亿';
}

function renderCashflowObservation(side, trace, slot, minuteValue) {
  side.querySelector('[data-tdx-readout]').textContent = trace?.name ?? '';
  const net = side.querySelector('[data-tdx-net-readout]');
  net.hidden = !trace;
  const value = trace?.values[slot];
  net.lastElementChild.textContent = cashflowAmount(value);
  side.querySelector('[data-tdx-minute-readout]').hidden = !trace;
  const minute = side.querySelector('[data-tdx-minute-value]');
  minute.textContent = cashflowAmount(minuteValue);
  minute.dataset.tone = minuteValue > 0 ? 'in' : minuteValue < 0 ? 'out' : '';
}

function paintCashflowAmountAxis(chart, geometry) {
  const { axis, marks, side, scaleButton, strip } = chart;
  if (!geometry) return axis.replaceChildren();
  const { panes, minute, minuteAxis, right } = geometry;
  side.style.setProperty('--flow-time-top', panes.timeTop + 'px');
  side.style.setProperty('--flow-strip-top', panes.stripTop + 'px');
  side.style.setProperty('--flow-top', geometry.top + 'px');
  side.toggleAttribute('data-flow-split', Boolean(panes.price && panes.flow));
  side.toggleAttribute('data-minute-axis', minuteAxis);
  strip.hidden = Boolean(panes.price && !panes.flow);
  scaleButton.hidden = !minute?.peak;
  scaleButton.textContent = minuteAxis ? '分钟净额' : '日内净额';
  scaleButton.title = minuteAxis ? '右轴显示本分钟净额，点击切换为日内净额' : '右轴显示日内净额，点击切换为本分钟净额';
  scaleButton.setAttribute('aria-pressed', String(minuteAxis));
  axis.replaceChildren(...geometry.axisTicks.map(({ label, at }) => {
    const tick = document.createElement('span');
    tick.textContent = Number(label) ? Number(label) + '亿' : '0';
    tick.style.top = at + 'px';
    tick.style.left = right + 'px';
    return tick;
  }));
  marks.style.setProperty('--flow-right', right + 'px');
}

function drawFlowEndpoints(canvas, series, range, geometry) {
  const ctx = canvas.getContext('2d');
  const focused = series.some(line => line.emphasized);
  ctx.save();
  for (const line of series) {
    const last = lastVisibleSlot(line.values, range);
    if (last < 0) continue;
    const y = geometry.y(line.values[last]);
    if (y < geometry.top || y > geometry.bottom) continue;
    ctx.globalAlpha = focused && !line.emphasized ? .23 : .84;
    ctx.fillStyle = line.color;
    ctx.beginPath();
    ctx.arc(slotX(canvas.clientWidth, last, range, geometry), y, line.emphasized ? 3 : 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// Keep the chosen trace visible while the two layouts exchange scales. Only
// animate a board already on screen, never a replay step or refreshed dataset.
function paintFlowScene(chart, series, selectedCode, context, settings) {
  const { side, canvas, scene: previous, geometry, motion: active, reducedMotion } = chart;
  const { range, cursor, cashflow } = settings;
  const scope = [context, range.start, range.end, cursor, cashflow.shape, cashflow.minuteAxis,
    document.documentElement.dataset.theme, canvas.clientWidth].join(':');
  const opacity = new Map();
  for (const line of series) {
    if (!line.hidden && lastVisibleSlot(line.values, range) >= 0) opacity.set(line.code, line.opacity ?? 1);
  }
  const focused = series.find(line => line.emphasized)?.code;
  const { prices, previousClose, minutes } = cashflow;
  chart.scene = { code: selectedCode, scope, opacity, focused, prices, previousClose, minutes };
  if (active) cancelAnimationFrame(active.frame);
  const entering = Boolean(selectedCode);
  const code = selectedCode ?? previous?.code;
  let motion = null;
  if (!document.hidden && !reducedMotion.matches && previous?.scope === scope && geometry?.panes.flow) {
    if (code && Boolean(previous.code) !== entering && previous.opacity.has(code) && opacity.has(code)) {
      const reverse = active?.code === code;
      const target = geometry.y;
      const from = reverse ? amount => active.from(amount) * (1 - active.progress) + target(amount) * active.progress : target;
      motion = { code, entering, from, outgoing: { ...previous, geometry }, started: performance.now(),
        startFade: reverse ? active.reveal : 1, startReveal: reverse ? active.fade : 0,
        startAlpha: reverse ? active.alpha : previous.opacity.get(code),
        startWeight: reverse ? active.weight : Number(previous.focused === code),
        duration: (entering ? 185 : 135) * (reverse ? Math.max(.35, active.progress) : 1) };
    } else if (active && previous.code === selectedCode && opacity.has(active.code)) {
      // A price response or hover redraw must not restart the transition.
      motion = active;
    }
  }
  chart.motion = motion;
  function paint(finish = false) {
    if (chart.motion !== motion) return;
    const t = motion && !finish ? (performance.now() - motion.started) / motion.duration : 1;
    if (t < 1 && !reducedMotion.matches && !document.hidden && canvas.clientWidth) {
      motion.progress = 1 - (1 - t) ** 2.5;
      motion.fade = motion.startFade * Math.max(0, 1 - motion.progress / .85);
      motion.reveal = motion.startReveal + (1 - motion.startReveal) * t * t * (3 - 2 * t);
      motion.alpha = motion.startAlpha + (opacity.get(motion.code) - motion.startAlpha) * motion.progress;
      motion.weight = motion.startWeight + (Number(focused === motion.code) - motion.startWeight) * motion.progress;
      side.style.setProperty('--flow-reveal', motion.reveal);
      motion.frame = requestAnimationFrame(() => paint());
    } else {
      chart.motion = null;
      side.style.removeProperty('--flow-reveal');
    }
    cashflow.motion = chart.motion;
    const result = drawSmall(canvas, series, settings);
    if (result && !chart.motion && !entering) drawFlowEndpoints(canvas, series, range, result);
    return result;
  }
  if (motion) motion.finish = () => {
    cancelAnimationFrame(motion.frame);
    paint(true);
  };
  return paint();
}

function cashflowColors(style) {
  const css = key => style.getPropertyValue(key).trim();
  return {
    grid: css('--cashflow-grid'), zero: css('--cashflow-zero'), muted: css('--oc-muted'),
    up: css('--oc-attack'), down: css('--oc-weak'), subplot: css('--cashflow-subplot'),
    quote: css('--cashflow-price'), quoteFill: css('--cashflow-price-fill'),
  };
}

export function drawCashflowStock(canvas, prices, previousClose, range) {
  const geometry = drawSmall(canvas, [], {
    range, colors: cashflowColors(getComputedStyle(canvas)),
    cashflow: { prices, previousClose, shape: 'line', timeTicks: flowTimeTicks },
  });
  const plot = canvas.parentElement;
  renderBoardPriceAxis(plot.querySelector('[data-board-price-axis]'), geometry);
  drawLabels(plot.querySelector('[data-tdx-ticks]'), geometry?.timeTicks ?? [], 'left');
  if (geometry) plot.style.setProperty('--flow-time-top', geometry.panes.timeTop + 'px');
  return geometry;
}

export function drawCashflowPlot(chart, lines, { trace, selected, at, minutes, quote, shape, range, cursor, axisMode, context }) {
  const { side, canvas, strip } = chart;
  // In the ranking the funds are the only plot. In detail they get their
  // own readout at the top of the subplot, as in the market dashboard.
  if (selected && strip.parentElement !== canvas.parentElement) canvas.after(strip);
  if (!selected && strip.parentElement !== chart.priceReadout.parentElement) chart.priceReadout.after(strip);
  side.toggleAttribute('data-flow-detail', selected);
  const style = getComputedStyle(side);
  const colors = cashflowColors(style);
  if (trace) side.style.setProperty('--trace-color', trace.color);
  chart.tableReset.hidden = !selected;
  const series = lines.map((line, index) => {
    const code = line.code ?? line.id;
    if (line === trace) return { ...line, code, emphasized: true };
    const secondary = lines.length > 5 && index >= 3;
    return { ...line, code, hidden: selected, opacity: trace ? .2 : secondary ? .67 : 1 };
  });
  // Paint the highlighted line last so an intersection cannot cover it.
  if (trace) series.sort((a, b) => Number(a.emphasized) - Number(b.emphasized));
  const selectedCode = selected ? trace.code ?? trace.id : null;
  const geometry = paintFlowScene(chart, series, selectedCode, context, {
    range, cursor, decimals: 2, tickCount: 4, colors,
    axisSeries: selected && axisMode === 'board' ? trace.values : undefined,
    cashflow: { timeTicks: flowTimeTicks, prices: chart.measurePrices, previousClose: quote?.previousClose, shape,
      stripHeight: selected ? parseFloat(style.getPropertyValue('--flow-strip-height')) : 0, minuteAxis: chart.minuteAxis,
      pending: quote?.loading, minutes: selected ? minutes : null },
  });
  chart.geometry = geometry;
  const priceName = geometry?.priceAt ? (shape === 'line' ? '分时价格' : '分钟 K 线') + '，' : '';
  const scaleName = geometry?.minuteAxis ? '本分钟净额' : '日内净额';
  canvas.setAttribute('aria-label', selected ? trace.name + priceName + '资金曲线为日内净额，红绿柱为本分钟净额，资金右轴显示' + scaleName :
    chart.heading + (lines.length ? '前' + lines.length + '名' : '') + '累计净额走势');
  renderBoardPriceAxis(chart.priceAxis, geometry);
  chart.observeSlot = slot => {
    const sample = slot ?? at;
    renderBoardPrice(chart.priceReadout, quote, sample, trace?.name);
    renderCashflowObservation(side, trace, sample, minutes?.[sample]);
  };
  chart.observeSlot(chart.cursorSlot);
  paintCashflowAmountAxis(chart, geometry);
  return geometry;
}

function describeMeasurement({ start, end, trace, ruler, priceAt }) {
  const parts = [trace?.name, minuteLabel(start.slot) + ' → ' + minuteLabel(end.slot)].filter(Boolean);
  if (trace?.prices) {
    const price = slot => trace.prices[slot]?.[3];
    parts.push('区间涨跌 ' + formatBoardChange(relativeChange(price(end.slot), price(start.slot))));
  }
  if (ruler && priceAt && priceAt(start.y) != null && priceAt(end.y) != null) {
    parts.push('量尺 ' + formatBoardChange(relativeChange(priceAt(end.y), priceAt(start.y))));
  }
  if (trace) {
    const first = trace.values[start.slot], last = trace.values[end.slot];
    parts.push('净额变化 ' + cashflowAmount(Number.isFinite(first) && Number.isFinite(last) ? last - first : null));
  } else {
    parts.push('点选板块查看区间净额');
  }
  return parts.join(' · ');
}

export function minuteNetChange(values, slot) {
  const current = values?.[slot], previous = values?.[slot - 1];
  return slot > 0 && slot !== MINUTES / 2 && Number.isFinite(current) && Number.isFinite(previous) ?
    current - previous : null;
}

export function lastVisibleSlot(values, range) {
  for (let slot = Math.min(range.end, values.length - 1); slot >= range.start; slot--) {
    if (Number.isFinite(values[slot])) return slot;
  }
  return -1;
}

export function lineAtPointer(lines, geometry, point) {
  if (!geometry || !point) return null;
  const flow = geometry.panes?.flow ?? geometry;
  if (point.y < flow.top || point.y > flow.bottom) return null;
  let closest;
  let distance = 11;
  for (const line of lines) {
    const value = line.values[point.slot];
    if (!Number.isFinite(value)) continue;
    const y = geometry.y(value);
    if (y < flow.top || y > flow.bottom) continue;
    const delta = Math.abs(y - point.y);
    if (delta < distance) {
      closest = line;
      distance = delta;
    }
  }
  return closest;
}

export function flowTimeTicks(width, bounds, range = fullSession) {
  const slots = sameWindow(range, fullSession) ? [0, 59, midday, 179, fullSession.end] : [range.start, range.end];
  if (!sameWindow(range, fullSession)) {
    const slotsPerTick = (range.end - range.start) / Math.max(1, (bounds.right - bounds.left) / 92);
    const step = [5, 10, 15, 30, 60].find(value => value >= slotsPerTick) ?? 60;
    for (let slot = Math.ceil((range.start + 2) / step) * step - 1; slot < range.end; slot += step) {
      slots.push(slot === Math.floor(midday) ? midday : slot);
    }
    slots.sort((a, b) => a - b);
  }
  const ticks = slots.map(slot => ({
    label: slot === midday ? '11:30 / 13:01' : minuteLabel(slot),
    at: slotX(width, slot, range, bounds),
  }));
  // The endpoint labels extend inward, while intermediate labels are centered.
  // Budget 7.5px per character for the 12px monospace clock.
  const near = (a, b) => {
    const right = a.label.length * (a === ticks[0] ? 1 : .5);
    const left = b.label.length * (b === ticks.at(-1) ? 1 : .5);
    return b.at - a.at < (right + left) * 7.5 + 8;
  };
  if (sameWindow(range, fullSession)) {
    if (!ticks.slice(1).some((tick, i) => near(ticks[i], tick))) return ticks;
    if (near(ticks[0], ticks[2]) || near(ticks[2], ticks[4])) return [ticks[0], ticks[4]];
    return [ticks[0], ticks[2], ticks[4]];
  }
  const shown = [ticks[0]];
  for (const tick of ticks.slice(1, -1)) {
    if (!near(shown.at(-1), tick) && !near(tick, ticks.at(-1))) shown.push(tick);
  }
  return [...shown, ticks.at(-1)];
}

function part(canvas, name) {
  const node = document.createElement('span');
  node.dataset.flowGuide = name;
  node.hidden = true;
  node.setAttribute('aria-hidden', 'true');
  canvas.parentElement.append(node);
  return node;
}

export function createCashflowViewport(redraw, resetButton) {
  const surfaces = [];
  let range = fullSession;
  let pointer, pinned, gesture, wheelSeries, measurement;

  function paintPointer() {
    const slot = pointer?.slot ?? pinned;
    for (const { canvas, geometry, through, vertical, horizontal, value, price, time, unit, axes, ticks } of surfaces) {
      const visible = geometry && slot != null && slot >= range.start && slot <= Math.min(through, range.end);
      const source = visible && pointer?.canvas === canvas && (geometry.labelAt || geometry.priceAt);
      const y = source ? Math.max(geometry.top, Math.min(geometry.bottom, pointer.y)) : null;
      const within = pane => source && pane && y >= pane.top && y <= pane.bottom;
      const onPrice = Boolean(geometry?.priceAt && within(geometry.panes?.price));
      const onFlow = source && geometry.labelAt && (!geometry.panes || within(geometry.panes.flow));
      for (const axis of axes) {
        for (const tick of axis.children) {
          tick.toggleAttribute('data-cursor-near', (onPrice || onFlow) && Math.abs(parseFloat(tick.style.top) - y) < 15);
        }
      }
      vertical.hidden = !visible;
      horizontal.hidden = !onPrice && !onFlow;
      time.hidden = !visible || !source && pinned == null;
      value.hidden = !onFlow;
      price.hidden = !onPrice;
      if (time.hidden && ticks) {
        for (const tick of ticks.children) tick.removeAttribute('data-cursor-near');
      }
      if (!visible) continue;
      const x = slotX(canvas.clientWidth, slot, range, geometry);
      vertical.style.left = x + 'px';
      vertical.style.top = geometry.top + 'px';
      vertical.style.height = geometry.bottom - geometry.top + 'px';
      if (!time.hidden) {
        time.textContent = minuteLabel(slot);
        const half = time.offsetWidth / 2;
        const left = Math.max(half, Math.min(geometry.right - half, x));
        time.style.left = left + 'px';
        for (const tick of ticks?.children ?? []) {
          let center = parseFloat(tick.style.left);
          if (tick === ticks.firstElementChild) center += tick.offsetWidth / 2;
          if (tick === ticks.lastElementChild) center -= tick.offsetWidth / 2;
          tick.toggleAttribute('data-cursor-near', Math.abs(center - left) < half + tick.offsetWidth / 2 + 2);
        }
      }
      if (!source) continue;
      horizontal.style.top = value.style.top = y + 'px';
      horizontal.style.left = geometry.left + 'px';
      horizontal.style.right = canvas.clientWidth - geometry.right + 'px';
      value.style.left = geometry.right + 'px';
      if (!value.hidden) value.textContent = geometry.labelAt(y) + unit;
      if (!price.hidden) {
        price.style.top = y + 'px';
        price.style.left = geometry.right + 'px';
        price.textContent = geometry.percentAt ? formatBoardChange(geometry.percentAt(y)) : geometry.priceAt(y).toFixed(2);
      }
    }
  }

  function movePointer(next, surface) {
    pointer = next;
    const slot = next?.slot ?? pinned;
    for (const item of surfaces) {
      item.onHover(item === surface ? next : null, slot != null && slot <= item.through ? slot : null);
    }
    paintPointer();
  }

  function clearMeasurement() {
    if (!measurement) return;
    measurement.summary.hidden = measurement.box.hidden = measurement.rulerLine.hidden = true;
    measurement = null;
  }

  function setRange(next, preserveMeasurement = false) {
    if (!preserveMeasurement) clearMeasurement();
    if (sameWindow(range, next)) return;
    range = next;
    pinned = null;
    movePointer(null);
    if (resetButton) resetButton.hidden = sameWindow(range, fullSession);
    redraw();
  }

  function clearGesture() {
    if (!gesture) return;
    const { surface, id, frame } = gesture;
    gesture = null;
    if (frame != null) cancelAnimationFrame(frame);
    surface.box.hidden = surface.rulerLine.hidden = true;
    delete surface.canvas.dataset.flowPanning;
    if (surface.canvas.hasPointerCapture(id)) surface.canvas.releasePointerCapture(id);
  }

  function reset() {
    clearGesture();
    clearMeasurement();
    wheelSeries = null;
    pinned = null;
    movePointer(null);
    setRange(fullSession);
  }
  resetButton?.addEventListener('click', reset);

  function bind(canvas, { onHover = () => {}, onSelect, readTrace, unit = '亿' } = {}) {
    const summary = readTrace && canvas.closest('[data-tdx-side]').querySelector('[data-flow-measure]');
    const axes = canvas.parentElement.querySelectorAll('[data-cashflow-amount-axis], [data-board-price-axis]');
    const surface = { canvas, onHover, unit, through: -1, box: part(canvas, 'box'),
      vertical: part(canvas, 'vertical'), horizontal: part(canvas, 'horizontal'),
      value: part(canvas, 'value'), price: part(canvas, 'price'), time: part(canvas, 'time'),
      rulerLine: part(canvas, 'ruler'), summary, axes, ticks: canvas.parentElement.querySelector('[data-tdx-ticks]') };
    surfaces.push(surface);
    function point(event, clamp = false) {
      const { geometry, through } = surface;
      if (!geometry || through < 0) return null;
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left, y = event.clientY - rect.top;
      const position = positionAt(rect.width, x, range, clamp, geometry);
      if (position == null || !clamp && (y < geometry.top || y > geometry.bottom)) return null;
      return { x: Math.min(geometry.right, Math.max(geometry.left, x)),
        y: Math.max(geometry.top, Math.min(geometry.bottom, y)), position,
        slot: Math.max(range.start, Math.min(range.end, Math.round(position))), canvas };
    }

    function paintBox(start, end, ruler) {
      const { top, bottom } = surface.geometry;
      const dx = end.x - start.x, dy = end.y - start.y;
      surface.box.classList.toggle('is-ruler', ruler);
      Object.assign(surface.box.style, { left: Math.min(start.x, end.x) + 'px',
        top: (ruler ? Math.min(start.y, end.y) : top) + 'px', width: Math.abs(dx) + 'px',
        height: (ruler ? Math.abs(dy) : bottom - top) + 'px' });
      surface.box.hidden = false;
      if (ruler) {
        const line = surface.rulerLine;
        Object.assign(line.style, { left: start.x + 'px', top: start.y + 'px',
          width: Math.hypot(dx, dy) + 'px', transform: 'rotate(' + Math.atan2(dy, dx) + 'rad)' });
        line.hidden = false;
      }
    }

    function paintMeasurement(active, end) {
      if (!summary) return;
      const { start, trace, ruler, priceAt } = active;
      const text = describeMeasurement({ start, end, trace, ruler, priceAt });
      if (summary.textContent !== text) summary.textContent = text;
      summary.hidden = false;
      measurement = surface;
    }

    canvas.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch' || gesture || ![0, 2].includes(event.button)) return;
      const start = point(event);
      if (!start) return;
      clearMeasurement();
      wheelSeries = null;
      const ruler = Boolean(summary && event.shiftKey);
      gesture = { surface, start, button: event.button, id: event.pointerId, range, clientX: event.clientX,
        ruler, trace: event.button === 2 ? readTrace?.(start) : null, priceAt: surface.geometry.priceAt };
      if (event.button === 2) {
        event.preventDefault();
        canvas.setPointerCapture(event.pointerId);
        movePointer(null);
        paintBox(start, start, ruler);
      }
    });

    canvas.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      if (!gesture) {
        const next = point(event);
        const { geometry } = surface;
        movePointer((geometry?.labelAt || geometry?.priceAt) && next?.slot <= surface.through ? next : null, surface);
        return;
      }
      if (gesture.surface !== surface || gesture.id !== event.pointerId) return;
      const { button, start, clientX } = gesture;
      if (!(event.buttons & (button === 2 ? 2 : 1))) {
        clearGesture();
        clearMeasurement();
        return;
      }
      if (button === 2) {
        const end = point(event, true);
        if (end) {
          paintBox(start, end, gesture.ruler);
          if (Math.hypot(end.x - start.x, end.y - start.y) >= 6) paintMeasurement(gesture, end);
        }
      } else if (gesture.moved || Math.abs(event.clientX - clientX) >= 3) {
        if (!gesture.moved) {
          gesture.moved = true;
          canvas.setPointerCapture(event.pointerId);
          canvas.dataset.flowPanning = '';
          movePointer(null);
        }
        const active = gesture;
        active.offset = event.clientX - clientX;
        active.frame ??= requestAnimationFrame(() => {
          active.frame = null;
          setRange(panWindow(active.range, active.offset, surface.geometry.right - surface.geometry.left, fullSession));
        });
      }
    });

    function select(end) {
      if (!end || end.slot > surface.through) return;
      if (!onSelect?.(end)) pinned = pinned === end.slot ? null : end.slot;
      movePointer(pointer, pointer ? surface : null);
    }
    canvas.addEventListener('click', event => {
      if (event.pointerType === 'touch') select(point(event));
    });
    canvas.addEventListener('pointerup', event => {
      if (gesture?.id !== event.pointerId || gesture.surface !== surface || gesture.button !== event.button) return;
      const active = gesture;
      const { button, start, moved, range: startWindow, clientX, ruler } = active;
      const end = point(event, button === 2);
      clearGesture();
      if (button === 2) {
        if (!end) return clearMeasurement();
        if (ruler && Math.hypot(end.x - start.x, end.y - start.y) >= 6) {
          paintMeasurement(active, end);
          paintBox(start, end, true);
        } else if (!ruler && Math.abs(end.x - start.x) >= 6) {
          paintMeasurement(active, end);
          setRange(zoomWindow(start.position, end.position, range), Boolean(summary));
        } else clearMeasurement();
      } else if (moved) {
        setRange(panWindow(startWindow, event.clientX - clientX, surface.geometry.right - surface.geometry.left, fullSession));
      } else select(end);
    });

    canvas.addEventListener('wheel', event => {
      const anchor = point(event);
      const horizontal = event.shiftKey && !event.deltaY;
      const delta = horizontal ? event.deltaX : event.deltaY;
      if (!anchor || !delta) return;
      event.preventDefault();
      if (gesture) return;
      const { left, right, top, bottom } = surface.geometry;
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (horizontal ? right - left : bottom - top) : 1;
      const continuing = wheelSeries?.range === range && event.timeStamp - wheelSeries.time < 250;
      const span = continuing ? wheelSeries.span : range.end - range.start + 1;
      const around = event.shiftKey || surface.through < range.start ? anchor.position : surface.through;
      const zoom = wheelWindow(range, fullSession, around, span, delta * factor);
      setRange(zoom.range);
      wheelSeries = { range, span: zoom.span, time: event.timeStamp };
    }, { passive: false });

    canvas.addEventListener('contextmenu', event => {
      if (gesture?.surface === surface || point(event)) event.preventDefault();
    });
    canvas.addEventListener('dblclick', reset);
    function leave() {
      if (pointer?.canvas === canvas) movePointer(null);
      if (gesture?.surface === surface && !canvas.hasPointerCapture(gesture.id)) clearGesture();
    }
    canvas.addEventListener('pointerleave', leave);
    for (const name of ['pointercancel', 'lostpointercapture']) canvas.addEventListener(name, event => {
      if (gesture?.id === event.pointerId && gesture.surface === surface) {
        clearGesture();
        clearMeasurement();
      }
      if (pointer?.canvas === canvas) movePointer(null);
    });
    return (geometry, through) => {
      surface.geometry = geometry;
      surface.through = through;
      paintPointer();
    };
  }

  function suspend() {
    clearGesture();
    clearMeasurement();
    pinned = null;
    movePointer(null);
  }
  window.addEventListener('blur', suspend);
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !gesture && !pointer && !measurement && pinned == null) return;
    suspend();
  });
  return { bind, clearMeasurement, reset, suspend, get range() { return range; } };
}
