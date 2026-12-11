import { fullSession, panWindow, positionAt, slotX, wheelWindow, zoomWindow } from './charts.mjs';
import { MINUTES, minuteLabel, relativeChange } from './session.mjs';
import { formatBoardChange } from './cashflow-board-price.mjs';

const midday = MINUTES / 2 - .5;
const sameWindow = (a, b) => a.start === b.start && a.end === b.end;
export const minuteBarScale = 10;
export const flowSeriesColors = {
  dark: ['#ed9b9b', '#81b6ee', '#d6b76e', '#7dc5ad', '#bd9be5', '#e5a883', '#69c6d1', '#acb4ed',
    '#db9abd', '#aec77c', '#e6c09f', '#8ba4ce', '#71bdb8', '#e38b68', '#b6cbdf'],
  light: ['#a9454e', '#2d69ac', '#86640e', '#23795c', '#7650a8', '#ab612c', '#127884', '#525da8',
    '#96496e', '#547322', '#87603e', '#466393', '#26736d', '#b04b25', '#58667b'],
};

export function flowRankGap(top, bottom, count) {
  return Math.min(18, (bottom - top) / Math.max(1, count - 1));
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

const priceShapeKey = 'onechart-cashflow-price-shape';
const priceShapeControls = [];
let priceShape = 'candlestick';

export function bindCashflowPriceShape(root, redraw) {
  const button = root.querySelector('[data-cashflow-price-shape]');
  if (!priceShapeControls.length) {
    try {
      if (localStorage.getItem(priceShapeKey) === 'line') priceShape = 'line';
    } catch { /* The current session can still switch when storage is unavailable. */ }
  }
  function sync() {
    const label = priceShape === 'candlestick' ? '当前 K 线，切换为折线' : '当前折线，切换为 K 线';
    button.dataset.cashflowPriceShape = priceShape;
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  sync();
  priceShapeControls.push(() => { sync(); redraw(); });
  button.addEventListener('click', () => {
    priceShape = priceShape === 'candlestick' ? 'line' : 'candlestick';
    try { localStorage.setItem(priceShapeKey, priceShape); }
    catch { /* Continue with the in-memory choice. */ }
    for (const update of priceShapeControls) update();
  });
  return () => priceShape;
}

export function minuteFlowColors(style) {
  return {
    up: style.getPropertyValue('--cashflow-minute-in').trim(),
    down: style.getPropertyValue('--cashflow-minute-out').trim(),
  };
}

function cashflowAmount(amount) {
  if (!Number.isFinite(amount)) return '—';
  const rounded = Number(amount.toFixed(2));
  return (rounded > 0 ? '+' : '') + rounded.toFixed(2) + '亿';
}

export function renderCashflowObservation(side, trace, slot, minuteValue) {
  side.querySelector('[data-tdx-readout]').textContent = trace?.name ?? '';
  const net = side.querySelector('[data-tdx-net-readout]');
  net.hidden = !trace;
  const value = trace?.values[slot];
  net.textContent = '累计额 ' + cashflowAmount(value);
  net.dataset.tone = value > 0 ? 'in' : value < 0 ? 'out' : '';
  side.querySelector('[data-tdx-minute-readout]').hidden = !trace;
  const minute = side.querySelector('[data-tdx-minute-value]');
  minute.textContent = cashflowAmount(minuteValue);
  minute.dataset.tone = minuteValue > 0 ? 'in' : minuteValue < 0 ? 'out' : '';
}

export function paintCashflowAmountAxis(axis, marks, geometry) {
  axis.replaceChildren(...(geometry?.axisTicks ?? []).map(({ label, at }) => {
    const tick = document.createElement('span');
    tick.textContent = Number(label) + '亿';
    tick.style.top = at + 'px';
    tick.style.left = geometry.right + 'px';
    return tick;
  }));
  if (geometry) marks.style.setProperty('--flow-right', geometry.right + 'px');
}

export function observeCashflowPriceAxes(charts, redraw) {
  const observer = new MutationObserver(redraw);
  for (const { priceAxis } of charts) observer.observe(priceAxis, { attributeFilter: ['hidden'] });
}

function describeMeasurement({ start, end, trace, ruler, priceAt }) {
  const parts = [trace?.name, minuteLabel(start.slot) + ' → ' + minuteLabel(end.slot)].filter(Boolean);
  if (trace?.prices) {
    const price = slot => trace.prices[slot]?.[3];
    parts.push('区间涨跌 ' + formatBoardChange(relativeChange(price(end.slot), price(start.slot))));
  }
  if (ruler && priceAt) {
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
  let closest;
  let distance = 11;
  for (const line of lines) {
    const value = line.values[point.slot];
    if (!Number.isFinite(value)) continue;
    const y = geometry.y(value);
    if (y < geometry.top || y > geometry.bottom) continue;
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
  const near = (a, b) => b.at - a.at < (a.label.length + b.label.length) * 3.3 + 10;
  if (sameWindow(range, fullSession)) {
    return ticks.slice(1).some((tick, i) => near(ticks[i], tick)) ? [ticks[0], ticks[2], ticks[4]] : ticks;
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
    for (const { canvas, geometry, through, vertical, horizontal, value, price, time, unit, summary, axes } of surfaces) {
      const visible = geometry && slot != null && slot >= range.start && slot <= Math.min(through, range.end);
      const source = visible && pointer?.canvas === canvas && (geometry.labelAt || geometry.priceAt);
      const y = source ? Math.max(geometry.top, Math.min(geometry.bottom, pointer.y)) : null;
      for (const axis of axes) {
        for (const tick of axis.children) {
          tick.toggleAttribute('data-cursor-near', y != null && Math.abs(Number.parseFloat(tick.style.top) - y) < 14);
        }
      }
      vertical.hidden = !visible;
      horizontal.hidden = time.hidden = !source;
      value.hidden = !source || !geometry.labelAt;
      price.hidden = !source || !geometry.percentAt;
      if (!visible) continue;
      const x = slotX(canvas.clientWidth, slot, range, geometry);
      vertical.style.left = x + 'px';
      vertical.style.top = geometry.top + 'px';
      vertical.style.height = geometry.bottom - geometry.top + 'px';
      if (!source) continue;
      horizontal.style.top = value.style.top = y + 'px';
      horizontal.style.left = geometry.left + 'px';
      horizontal.style.right = canvas.clientWidth - geometry.right + 'px';
      if (summary) value.style.left = geometry.right + 'px';
      else value.style.right = canvas.clientWidth - geometry.left + 2 + 'px';
      if (!value.hidden) value.textContent = geometry.labelAt(y) + unit;
      if (!price.hidden) {
        price.style.top = y + 'px';
        price.style.right = canvas.clientWidth - geometry.left + 2 + 'px';
        price.textContent = formatBoardChange(geometry.percentAt(y), 1);
      }
      time.textContent = minuteLabel(slot);
      const half = time.offsetWidth / 2;
      time.style.left = Math.max(half, Math.min(canvas.clientWidth - half, x)) + 'px';
    }
  }

  function movePointer(next, surface) {
    const previous = pointer;
    pointer = next;
    if (previous && previous.canvas !== next?.canvas) surfaces.find(item => item.canvas === previous.canvas)?.onHover(null);
    if (next) surface.onHover(next);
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
    const axes = summary ? canvas.parentElement.querySelectorAll('[data-cashflow-amount-axis], [data-board-price-axis]') : [];
    const surface = { canvas, onHover, unit, through: -1, box: part(canvas, 'box'),
      vertical: part(canvas, 'vertical'), horizontal: part(canvas, 'horizontal'),
      value: part(canvas, 'value'), price: part(canvas, 'price'), time: part(canvas, 'time'),
      rulerLine: part(canvas, 'ruler'), summary, axes };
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
      } else if (end && end.slot <= surface.through) {
        if (!onSelect?.(end)) pinned = pinned === end.slot ? null : end.slot;
        paintPointer();
      }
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
    movePointer(null);
  }
  window.addEventListener('blur', suspend);
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !gesture && !pointer && !measurement) return;
    suspend();
  });
  return { bind, clearMeasurement, reset, suspend, get range() { return range; } };
}
