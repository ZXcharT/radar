import { formatChartValue as format, panWindow, positionAt, slotX, wheelWindow, zoomWindow } from './charts.mjs';
import { measureRange, MINUTES } from './session.mjs';
import { bindPriceAlert, onAnnotationsChange, priceLinesFor, removePriceLine, renderAverageAlert, savePriceLine } from './price-alerts.mjs';

function alertBell() {
  const bell = document.createElement('button');
  bell.type = 'button';
  bell.className = 'price-level-bell';
  bell.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 11h10l-1.5-2V6a3.5 3.5 0 0 0-7 0v3L3 11Zm4 2h2"/></svg>';
  return bell;
}

function bellPosition(geometry, x, y) {
  return { x: Math.max(10, Math.min(x, geometry.right - 30)), below: y - geometry.top < 23 };
}

function hitsAverage(geometry, x, y) {
  if (!geometry?.averageYAt || y < geometry.top || y > geometry.bottom) return false;
  // A canvas sample can land between the integer coordinates of a click.
  return [0, -1, 1, -2, 2].some(dx => {
    const averageY = geometry.averageYAt(x + dx);
    return Number.isFinite(averageY) && Math.hypot(dx, y - averageY) <= 5;
  });
}

function boundValueRange(center, span, automatic) {
  const baseCenter = (automatic.min + automatic.max) / 2;
  const radius = Math.max(span, automatic.max - automatic.min) * 2;
  const bounded = Math.max(baseCenter - radius, Math.min(baseCenter + radius, center));
  return { min: bounded - span / 2, max: bounded + span / 2 };
}

function panValueRange({ extent, automatic }, fraction) {
  const span = extent.max - extent.min;
  return boundValueRange((extent.min + extent.max) / 2 + fraction * span, span, automatic);
}

function zoomValueRange({ extent, automatic }, fraction, factor) {
  const currentSpan = extent.max - extent.min;
  const baseSpan = automatic.max - automatic.min;
  const anchor = extent.max - fraction * currentSpan;
  const span = Math.max(baseSpan / 100, Math.min(baseSpan * 4, currentSpan * factor));
  return boundValueRange(anchor + (fraction - .5) * span, span, automatic);
}

export function bindValueAxis(surface, redraw, blocked = () => false) {
  const { canvas } = surface;
  const handle = document.createElement('div');
  handle.className = 'value-axis';
  handle.hidden = true;
  handle.setAttribute('role', 'group');
  handle.setAttribute('aria-label', '纵轴');
  handle.title = '滚轮缩放 · 上下拖动 · 双击恢复自动纵轴';
  canvas.parentElement.append(handle);
  let drag;
  let frame;

  function apply(extent) {
    const axis = surface.geometry?.valueAxis;
    if (!axis) return;
    if (extent && extent.min === axis.extent.min && extent.max === axis.extent.max) return;
    surface.valueViewport = extent ? { key: axis.key, extent } : null;
    redraw();
  }

  function stopDrag() {
    const id = drag?.id;
    drag = null;
    if (frame != null) cancelAnimationFrame(frame);
    frame = null;
    delete handle.dataset.dragging;
    if (id != null && handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
  }

  function paintDrag() {
    frame = null;
    if (!handle.isConnected || drag?.axis.key !== surface.geometry?.valueAxis?.key) {
      stopDrag();
      return;
    }
    if (drag) apply(panValueRange(drag.axis, drag.offset / drag.height));
  }

  handle.addEventListener('pointerdown', event => {
    const geometry = surface.geometry;
    if (!geometry?.valueAxis || drag || blocked() || event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    drag = { axis: geometry.valueAxis, id: event.pointerId, start: event.clientY, height: geometry.bottom - geometry.top };
  });
  handle.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    drag.offset = event.clientY - drag.start;
    if (!handle.hasAttribute('data-dragging') && Math.abs(drag.offset) < 2) return;
    handle.dataset.dragging = '';
    if (frame == null) frame = requestAnimationFrame(paintDrag);
  });
  handle.addEventListener('pointerup', event => {
    if (event.pointerId !== drag?.id) return;
    if (frame != null) cancelAnimationFrame(frame);
    if (handle.hasAttribute('data-dragging')) {
      drag.offset = event.clientY - drag.start;
      paintDrag();
    }
    stopDrag();
  });
  for (const type of ['pointercancel', 'lostpointercapture']) handle.addEventListener(type, event => {
    if (event.pointerId === drag?.id) stopDrag();
  });

  canvas.parentElement.addEventListener('wheel', event => {
    const geometry = surface.geometry;
    if (!geometry?.valueAxis || !event.deltaY) return;
    const rect = handle.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
    event.preventDefault();
    if (drag || blocked()) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
    const factor = Math.exp(Math.max(-1, Math.min(1, event.deltaY * unit * .0015)));
    apply(zoomValueRange(geometry.valueAxis, (event.clientY - rect.top) / rect.height, factor));
  }, { passive: false });
  handle.addEventListener('dblclick', event => {
    event.preventDefault();
    stopDrag();
    if (!blocked() && surface.valueViewport) apply(null);
  });
  surface.syncValueAxis = () => {
    const geometry = surface.geometry;
    const axis = geometry?.valueAxis;
    handle.hidden = !axis || geometry.bottom <= geometry.top;
    if (drag && (handle.hidden || drag.axis.key !== axis.key)) stopDrag();
    if (handle.hidden) return;
    if (surface.valueViewport && surface.valueViewport.key !== axis.key) surface.valueViewport = null;
    Object.assign(handle.style, { left: `${geometry.right}px`, top: `${geometry.top}px`, height: `${geometry.bottom - geometry.top}px` });
  };
}

export function createChartGestures({ state, getCards, getDates, hasData, renderCharts, renderCursor, sessionMinutes = MINUTES }) {
  let selection = null;
  let wheelSeries = null;
  let selectedPriceLevel = null;
  let selectedAverage = null;

  function selectPriceLevel(card, level = null) {
    const previous = selectedPriceLevel;
    if (previous && previous.card === card && previous.level === level) return;
    selectedPriceLevel = level ? { card, level } : null;
    previous?.card.priceAxis.render();
    if (level && previous?.card !== card) card.priceAxis.render();
  }

  function selectAverage(card) {
    if (selectedAverage === card) return;
    const previous = selectedAverage;
    selectedAverage = card;
    if (card) selectPriceLevel(null);
    previous?.priceAxis.render();
    card?.priceAxis.render();
  }

  function clearSelection(refit = true) {
    if (!selection) return;
    const { card, pointerId, mode, frame, startWindow } = selection;
    selection = null;
    card.overlay.root.hidden = true;
    if (pointerId != null && card.chart.hasPointerCapture(pointerId)) card.chart.releasePointerCapture(pointerId);
    if (mode === 'price-level') card.priceAxis.reset();
    if (mode === 'pan') {
      if (frame != null) cancelAnimationFrame(frame);
      delete card.chart.dataset.panning;
      if (refit && state.window !== startWindow) {
        renderCharts();
        renderCursor();
      }
    }
  }

  function setWindow(range) {
    clearSelection(false);
    state.window = range;
    state.pinned = null;
    state.hovered = null;
    renderCharts();
    renderCursor();
  }

  function paintSelection(gesture) {
    const { card, start, end, mode, surface } = gesture;
    const { root, box, arrow, result, change, count, fromTag, toTag } = card.overlay;
    const horizontal = Math.abs(end.x - start.x);
    const measuring = mode === 'measure';
    root.hidden = false;
    root.dataset.mode = mode;
    [arrow, result, fromTag, toTag].forEach(element => { element.hidden = !measuring; });
    const left = Math.min(start.x, end.x);
    const top = measuring ? Math.min(start.y, end.y) : 4;
    const bottom = measuring ? Math.max(start.y, end.y) : card.chart.clientHeight - 4;
    Object.assign(box.style, {
      left: `${left}px`, top: `${top}px`, width: `${horizontal}px`, height: `${bottom - top}px`,
    });
    root.dataset.tone = '';
    if (!measuring) return;
    const measurement = measureRange(card.displayPoints, start, end);
    const digits = card.priceDigits ?? 2;
    const delta = Number(measurement.change.toFixed(digits));
    root.dataset.tone = delta > 0 ? 'up' : delta < 0 ? 'down' : '';
    const direction = delta > 0 ? '涨' : delta < 0 ? '跌' : '平';
    change.textContent = `${direction} ${format(measurement.percent, '%', true)}  价 ${format(delta, '', true, digits)}`;
    count.textContent = sessionMinutes === 1 ? `${measurement.count} 个交易日` : `${measurement.count}·价格点`;
    Object.assign(arrow.style, {
      left: `${start.x}px`, top: `${start.y}px`, width: `${Math.hypot(end.x - start.x, end.y - start.y)}px`,
      transform: `rotate(${Math.atan2(end.y - start.y, end.x - start.x)}rad)`,
    });
    const { right, bottom: plotBottom } = surface.geometry;
    // Keep the result outside the rectangle when there is space in the drag direction.
    const h = result.offsetHeight;
    const above = top - h - 4;
    const below = bottom + 4;
    const preferAbove = end.y < start.y;
    const resultTop = (preferAbove && above >= 1) || below + h > plotBottom
      ? Math.max(1, above) : below;
    const resultX = (start.x + end.x - result.offsetWidth) / 2;
    result.style.left = `${Math.max(12, Math.min(right - result.offsetWidth, resultX))}px`;
    result.style.top = `${resultTop}px`;
    [fromTag, toTag].forEach((tag, index) => {
      const point = index ? end : start;
      tag.textContent = `${index ? '止' : '起'} ${format(point.price, '', false, digits)}`;
      const tagWidth = tag.offsetWidth;
      const nearEdge = Math.max(start.x, end.x) + 7;
      tag.style.left = `${Math.min(nearEdge, card.chart.clientWidth - tagWidth - 2)}px`;
      const firstY = Math.max(1, Math.min(plotBottom - 38, Math.min(start.y, end.y) - 8));
      const y = Math.abs(end.y - start.y) < 18
        ? firstY + (point.y > Math.min(start.y, end.y) || start.y === end.y && index ? 19 : 0)
        : point.y - 8;
      tag.style.top = `${Math.max(1, Math.min(plotBottom - 18, y))}px`;
    });
  }

  function gesturePoint(surface, event, clamp = false) {
    const { canvas, geometry } = surface;
    if (!geometry) return null;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const slot = positionAt(rect.width, x, state.window, clamp, geometry);
    if (slot == null || !clamp && (y < geometry.top || y > geometry.bottom)) return null;
    const boundedY = Math.max(geometry.top, Math.min(geometry.bottom, y));
    return {
      x: Math.max(geometry.left, Math.min(geometry.right, x)),
      y: boundedY, slot, price: geometry.priceAt?.(boundedY),
    };
  }

  function bindPriceAxis(card) {
    const surface = card.plots[0];
    const plot = surface.canvas.parentElement;
    const add = document.createElement('button');
    add.type = 'button';
    add.disabled = true;
    add.className = 'axis-line-add';
    add.textContent = '+';
    add.title = '点击画价位线，拖动画向右射线';
    add.setAttribute('aria-label', '添加价位线');
    const preview = document.createElement('span');
    preview.className = 'price-level price-level-preview';
    preview.hidden = true;
    const previewTag = document.createElement('span');
    previewTag.className = 'axis-tag';
    preview.append(previewTag);
    const { averageReadout } = card;
    const averageBell = alertBell();
    averageBell.classList.add('average-alert-bell');
    averageBell.hidden = true;
    if (averageReadout) {
      averageReadout.title = '显示分时均线提醒铃铛';
      averageReadout.setAttribute('aria-expanded', 'false');
      averageReadout.addEventListener('click', event => {
        selectAverage(selectedAverage === card ? null : card);
        if (event.detail === 0 && !averageBell.hidden) averageBell.focus({ preventScroll: true });
      });
    }
    const refreshAverage = averageReadout && bindPriceAlert(averageBell, card.axisKey, card.axisName);
    plot.append(preview, add);
    if (averageReadout) plot.append(averageBell);
    const markers = new Map();
    let hover = null;

    function hit(event) {
      for (const [level, { line, tag }] of [...markers].reverse()) {
        if (line.hidden) continue;
        if (event.target === tag) return level;
        if (event.target !== surface.canvas) continue;
        const bounds = line.getBoundingClientRect();
        if (event.clientX >= bounds.left && event.clientX <= bounds.right &&
            Math.abs(event.clientY - bounds.top) <= 6) return level;
      }
      return null;
    }

    function remove(level) {
      selectPriceLevel(card);
      removePriceLine(card.axisKey, level);
      reset();
    }

    function place(node, level) {
      const geometry = surface.geometry;
      const projected = level && geometry?.priceY?.(level.price);
      const dates = getDates();
      const day = level?.anchor ? dates.indexOf(level.anchor.date) : -1;
      const slot = day < 0 ? null : day * sessionMinutes + (sessionMinutes === 1 ? 0 : level.anchor.minute);
      const beforeFirstDay = level?.anchor?.date < dates[0];
      node.hidden = !Number.isFinite(projected) || projected < geometry.top - .5 || projected > geometry.bottom + .5 ||
        level.anchor && !beforeFirstDay && (slot == null || slot > state.window.end);
      if (node.hidden) return;
      const y = Math.max(geometry.top, Math.min(geometry.bottom, projected));
      const left = slot == null || slot < state.window.start ? geometry.left :
        slotX(surface.canvas.clientWidth, slot, state.window, geometry);
      node.style.top = `${y}px`;
      node.style.left = `${left}px`;
      const bell = bellPosition(geometry, left, y);
      node.style.setProperty('--bell-offset', `${bell.x - left}px`);
      node.toggleAttribute('data-bell-below', bell.below);
      node.firstElementChild.textContent = geometry.labelAt(y);
    }

    function renderAverage(geometry) {
      if (!refreshAverage) return;
      refreshAverage();
      const armed = averageBell.hasAttribute('data-armed');
      averageReadout.toggleAttribute('data-armed', armed);
      if (averageReadout.hasAttribute('data-missing')) renderAverageAlert(averageReadout, null);
      const anchor = geometry?.averageAnchor;
      const showing = selectedAverage === card && (Boolean(anchor) || armed);
      averageBell.hidden = !showing;
      averageReadout.setAttribute('aria-expanded', String(showing));
      if (!showing) return;
      averageBell.toggleAttribute('data-inline', !anchor);
      if (!anchor) {
        if (averageBell.parentElement !== averageReadout.parentElement) averageReadout.after(averageBell);
        return;
      }
      if (averageBell.parentElement !== plot) plot.append(averageBell);
      const position = bellPosition(geometry, anchor.x, anchor.y);
      averageBell.style.setProperty('--bell-offset', `${position.x}px`);
      averageBell.style.setProperty('--average-anchor-y', `${anchor.y}px`);
      averageBell.toggleAttribute('data-bell-below', position.below);
    }

    function render() {
      const geometry = surface.geometry;
      add.disabled = !geometry?.priceAt;
      const active = selection?.mode === 'price-level' && selection.card === card;
      const editing = active && selection.original && selection.moved;
      plot.toggleAttribute('data-price-level-moving', Boolean(editing));
      const y = hover ?? (document.activeElement === add && geometry ? (geometry.top + geometry.bottom) / 2 : null);
      const ready = !add.disabled && selection?.pointerId == null && y != null && y >= geometry.top && y <= geometry.bottom;
      add.toggleAttribute('data-ready', ready);
      if (ready) add.style.top = `${y}px`;
      place(preview, active ? selection.level : null);
      renderAverage(geometry);

      const levels = priceLinesFor(card.axisKey);
      for (const [level, marker] of markers) {
        if (levels.includes(level)) continue;
        if (selectedPriceLevel?.card === card && selectedPriceLevel.level === level) selectedPriceLevel = null;
        marker.line.remove();
        markers.delete(level);
      }
      for (const level of levels) {
        if (!markers.has(level)) {
          const line = document.createElement('span');
          line.className = 'price-level';
          const tag = document.createElement('button');
          tag.type = 'button';
          tag.className = 'axis-tag price-level-value';
          tag.addEventListener('click', () => selectPriceLevel(card, level));
          const dismiss = document.createElement('button');
          dismiss.type = 'button';
          dismiss.className = 'price-level-delete';
          dismiss.textContent = '×';
          dismiss.title = '删除价位线';
          dismiss.setAttribute('aria-label', '删除价位线');
          dismiss.addEventListener('click', () => remove(level));
          const bell = alertBell();
          const refreshAlert = bindPriceAlert(bell, card.axisKey, card.axisName, level);
          line.append(tag, dismiss, bell);
          plot.insertBefore(line, preview);
          markers.set(level, { line, tag, dismiss, bell, refreshAlert });
        }
        const { line, tag, dismiss, bell, refreshAlert } = markers.get(level);
        const selected = selectedPriceLevel?.card === card && selectedPriceLevel.level === level;
        line.toggleAttribute('data-selected', selected);
        tag.setAttribute('aria-pressed', String(selected));
        tag.setAttribute('aria-label', `选中价位线 ${format(level.price)}`);
        tag.title = `价位 ${format(level.price)} · 拖动调整，选中后按 Delete 删除`;
        dismiss.hidden = !selected;
        bell.hidden = !selected && !level.alert;
        refreshAlert();
        place(line, editing && selection.original === level ? null : level);
      }
    }

    function commit(level, original) {
      if (!level) return;
      if (original) Object.assign(original, level);
      const saved = original ?? level;
      savePriceLine(card.axisKey, saved);
      selectPriceLevel(card, saved);
      render();
      const marker = markers.get(saved);
      if (!marker.line.hidden) marker.tag.focus({ preventScroll: true });
    }

    function reset() {
      hover = null;
      delete plot.dataset.priceLevelHover;
      delete plot.dataset.averageHover;
      render();
    }

    plot.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch' || selection?.pointerId != null || event.target === add) return;
      const geometry = surface.geometry;
      const rect = surface.canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const over = hit(event);
      if (over && event.target === surface.canvas) plot.dataset.priceLevelHover = over.anchor ? 'ray' : 'horizontal';
      else delete plot.dataset.priceLevelHover;
      plot.toggleAttribute('data-average-hover', !over && event.target === surface.canvas && hitsAverage(geometry, x, y));
      const onControl = Boolean(event.target.closest('.price-level-delete, .price-level-bell'));
      hover = !over && !onControl && geometry?.priceAt && x >= geometry.right - 6 &&
        y >= geometry.top && y <= geometry.bottom ? y : null;
      const ready = hover != null;
      add.toggleAttribute('data-ready', ready);
      if (ready) add.style.top = `${hover}px`;
    });
    plot.addEventListener('pointerleave', () => {
      if (selection?.card !== card) reset();
    });
    add.addEventListener('focus', render);
    add.addEventListener('blur', reset);
    add.addEventListener('click', event => {
      if (event.detail !== 0 || selection?.pointerId != null || !surface.geometry?.priceAt) return;
      clearSelection();
      const { top, bottom, priceAt } = surface.geometry;
      commit({ price: priceAt(hover ?? (top + bottom) / 2) });
    });
    return { add, render, reset, commit, hit, remove, get hover() { return hover; } };
  }

  function translatePriceLevel({ original, surface, card, originY, clientX, clientY, fromAxis }, event) {
    const { top, bottom, right, left, priceAt } = surface.geometry;
    const dy = event.clientY - clientY;
    const price = dy === 0 ? original.price : priceAt(Math.max(top, Math.min(bottom, originY + dy)));
    const span = state.window.end - state.window.start + 1;
    const shift = fromAxis ? 0 : Math.round((event.clientX - clientX) * span / (right - left));
    if (!original.anchor || !shift) return { price, anchor: original.anchor };
    const dates = getDates();
    const day = dates.indexOf(original.anchor.date);
    const start = day < 0 ? state.window.start : day * sessionMinutes + (sessionMinutes === 1 ? 0 : original.anchor.minute);
    const slot = Math.max(0, Math.min(card.latest, start + shift));
    const date = dates[Math.floor(slot / sessionMinutes)];
    const minute = sessionMinutes === 1 ? original.anchor.minute : slot % sessionMinutes;
    return { price, anchor: date ? { date, minute } : original.anchor };
  }

  function movePriceLevel(gesture, event) {
    const moved = Math.hypot(event.clientX - gesture.clientX, event.clientY - gesture.clientY) > 4;
    if (!moved && !gesture.moved) return;
    gesture.moved = true;
    const { card, surface } = gesture;
    if (gesture.original) {
      gesture.level = translatePriceLevel(gesture, event);
      card.priceAxis.render();
      return;
    }
    const point = gesturePoint(surface, event, true);
    if (!Number.isFinite(point?.price)) return;
    const last = Math.max(state.window.start, card.latest);
    const slot = Math.max(state.window.start, Math.min(last, Math.round(point.slot)));
    const date = getDates()[Math.floor(slot / sessionMinutes)];
    if (!date) return;
    const price = card.displayPoints?.[slot]?.price;
    const geometry = surface.geometry;
    const rect = surface.canvas.getBoundingClientRect();
    const inPlot = event.clientX >= rect.left + geometry.left && event.clientX < rect.left + geometry.right;
    const snap = inPlot && Number.isFinite(price) && Math.abs(geometry.priceY(price) - point.y) <= 12;
    gesture.level = { price: snap ? price : point.price, anchor: { date, minute: slot % sessionMinutes } };
    card.priceAxis.render();
  }

  function paintPan(gesture) {
    gesture.frame = null;
    const next = panWindow(gesture.startWindow, gesture.lastX - gesture.startX, gesture.plotWidth, state.baseWindow);
    if (next.start === state.window.start && next.end === state.window.end) return;
    state.window = next;
    state.pinned = null;
    state.hovered = null;
    renderCharts();
    renderCursor();
  }

  window.addEventListener('pointermove', event => {
    const gesture = selection;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (gesture.mode === 'price-level') {
      if (!(event.buttons & 1)) clearSelection();
      else {
        event.preventDefault();
        movePriceLevel(gesture, event);
      }
      return;
    }
    if (gesture.mode === 'pan') {
      if (!(event.buttons & 1)) {
        clearSelection();
        return;
      }
      gesture.lastX = event.clientX;
      if (!gesture.scales) {
        if (Math.abs(gesture.lastX - gesture.startX) < 3) return;
        gesture.scales = new Map(getCards().flatMap(card => card.plots.map(plot => [plot, plot.geometry?.axisScale])));
        // Capture on the chart once dragging starts, so a plain click still reaches the canvas.
        gesture.card.chart.setPointerCapture(event.pointerId);
        gesture.card.chart.dataset.panning = '';
        gesture.card.suppressDragClick = true;
        state.hovered = null;
        renderCursor();
      }
      event.preventDefault();
      if (gesture.frame == null) gesture.frame = requestAnimationFrame(() => paintPan(gesture));
      return;
    }
    if (!(event.buttons & 2)) {
      clearSelection();
      return;
    }
    const end = gesturePoint(gesture.surface, event, true);
    if (!end) return;
    event.preventDefault();
    gesture.end = end;
    paintSelection(gesture);
  }, { capture: true });

  window.addEventListener('pointerup', event => {
    const gesture = selection;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (gesture.mode === 'price-level') {
      if (event.button !== 0) return;
      event.preventDefault();
      movePriceLevel(gesture, event);
      clearSelection();
      gesture.card.priceAxis.commit(gesture.level, gesture.original);
      return;
    }
    if (gesture.mode === 'pan') {
      if (event.button !== 0) return;
      if (gesture.frame != null) cancelAnimationFrame(gesture.frame);
      if (gesture.scales) {
        event.preventDefault();
        gesture.lastX = event.clientX;
        paintPan(gesture);
      }
      clearSelection();
      return;
    }
    if (event.button !== 2) return;
    event.preventDefault();
    const chart = gesture.card.chart;
    gesture.end = gesturePoint(gesture.surface, event, true) ?? gesture.end;
    gesture.pointerId = null;
    if (chart.hasPointerCapture(event.pointerId)) chart.releasePointerCapture(event.pointerId);
    if (gesture.mode === 'measure') {
      paintSelection(gesture);
      return;
    }
    clearSelection();
    if (Math.abs(gesture.end.x - gesture.start.x) < 6) return;
    const range = zoomWindow(gesture.start.slot, gesture.end.slot, state.window);
    if (range.start !== state.window.start || range.end !== state.window.end) setWindow(range);
  }, { capture: true });

  function bindChartGestures(card, { priceLines = true } = {}) {
    const { chart, plots } = card;
    const root = chart.querySelector('.range-overlay');
    card.overlay = { root, box: root.querySelector('.range-box'), arrow: root.querySelector('.range-arrow'),
      result: root.querySelector('.range-result'), change: root.querySelector('.range-result strong'),
      count: root.querySelector('.range-result small'), fromTag: root.querySelector('.range-start'),
      toTag: root.querySelector('.range-end') };
    card.priceAxis = priceLines ? bindPriceAxis(card) : null;
    for (const plot of plots) bindValueAxis(plot, () => {
      clearSelection(false);
      state.hovered = null;
      renderCharts(card);
      renderCursor();
    }, () => selection?.pointerId != null);
    chart.addEventListener('pointerdown', event => {
      if (event.target.closest('.value-axis')) return;
      if (selection?.pointerId != null || event.button !== 0 && event.button !== 2) return;
      wheelSeries = null;
      if (event.button === 0) {
        card.suppressDragClick = false;
        clearSelection();
        const axis = card.priceAxis;
        if (event.target.closest('.price-level-delete, .price-level-bell')) return;
        const original = axis?.hit(event);
        const adding = axis && event.target === axis.add && !axis.add.disabled;
        selectPriceLevel(card, original);
        if (original || adding) {
          selectAverage(null);
          const surface = plots[0];
          const { top, bottom, priceAt, priceY } = surface.geometry;
          event.preventDefault();
          chart.setPointerCapture(event.pointerId);
          card.suppressDragClick = true;
          selection = { mode: 'price-level', card, surface, pointerId: event.pointerId, width: chart.clientWidth,
            clientX: event.clientX, clientY: event.clientY, fromAxis: event.target !== surface.canvas,
            original, originY: original ? priceY(original.price) : null,
            level: original ?? { price: priceAt(axis.hover ?? (top + bottom) / 2) } };
          state.hovered = null;
          renderCursor();
          axis.render();
          return;
        }
      }
      const surface = plots.find(plot => event.target === plot.canvas);
      if (!surface) return;
      const start = gesturePoint(surface, event);
      if (event.button === 0) {
        if (event.pointerType !== 'mouse' || !start || !hasData()) return;
        selection = { mode: 'pan', card, pointerId: event.pointerId, width: chart.clientWidth,
          startWindow: state.window, startX: event.clientX, plotWidth: surface.geometry.right - surface.geometry.left };
        return;
      }
      if (!start || event.shiftKey && (surface !== plots[0] || !Number.isFinite(start.price))) return;
      event.preventDefault();
      clearSelection();
      chart.setPointerCapture(event.pointerId);
      selection = { card, surface, start, end: start, mode: event.shiftKey ? 'measure' : 'zoom',
        pointerId: event.pointerId, width: chart.clientWidth };
      state.hovered = null;
      renderCursor();
      paintSelection(selection);
    }, { capture: true });
    chart.addEventListener('click', event => {
      if (event.detail === 0) return;
      if (card.suppressDragClick) {
        card.suppressDragClick = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const { canvas, geometry } = plots[0];
      if (event.target !== canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (!hitsAverage(geometry, event.clientX - rect.left, event.clientY - rect.top)) {
        selectAverage(null);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (card.averageReadout) selectAverage(card);
    }, { capture: true });
    chart.addEventListener('contextmenu', event => {
      const surface = plots.find(plot => event.target === plot.canvas);
      if (selection?.card === card && selection.mode !== 'pan' || surface && gesturePoint(surface, event) && (!event.shiftKey || surface === plots[0])) {
        event.preventDefault();
        event.stopPropagation();
      }
    }, { capture: true });
    function cancelGesture(event) {
      if (selection?.card === card && selection.pointerId === event.pointerId) clearSelection();
    }
    chart.addEventListener('pointercancel', cancelGesture);
    chart.addEventListener('lostpointercapture', cancelGesture);
    chart.addEventListener('wheel', event => {
      if (selection?.card === card && selection.mode === 'price-level') {
        event.preventDefault();
        return;
      }
      const surface = plots.find(plot => event.target === plot.canvas);
      const point = surface && hasData() && gesturePoint(surface, event);
      if (!point) return;
      const horizontal = event.shiftKey && event.deltaY === 0;
      const wheelDelta = horizontal ? event.deltaX : event.deltaY;
      if (!wheelDelta) return;
      const { top, bottom, left, right } = surface.geometry;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (horizontal ? right - left : bottom - top) : 1;
      event.preventDefault();
      if (selection?.pointerId != null) return;
      clearSelection();

      const current = state.window;
      const anchor = event.shiftKey || card.latest < current.start ? point.slot : card.latest;
      // Accumulate sub-slot wheel movement even when rounding leaves the drawn window unchanged.
      const continuing = wheelSeries?.range === current && event.timeStamp - wheelSeries.time < 250;
      const span = continuing ? wheelSeries.span : current.end - current.start + 1;
      const zoom = wheelWindow(current, state.baseWindow, anchor, span, wheelDelta * unit);
      if (zoom.range.start !== current.start || zoom.range.end !== current.end) setWindow(zoom.range);
      wheelSeries = { range: state.window, span: zoom.span, time: event.timeStamp };
    }, { passive: false });
  }

  window.addEventListener('pointerdown', event => {
    if (selectedPriceLevel && !selectedPriceLevel.card.chart.contains(event.target) &&
        !event.target.closest?.('.price-alert-menu')) selectPriceLevel(null);
    if (selectedAverage && !selectedAverage.chart.contains(event.target) && event.target !== selectedAverage.averageReadout &&
        !event.target.closest?.('.average-alert-bell, .price-alert-menu')) selectAverage(null);
  }, { capture: true });
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      clearSelection();
      selectPriceLevel(null);
      selectAverage(null);
      return;
    }
    if (!['Delete', 'Backspace'].includes(event.key) || event.isComposing || event.repeat || selection?.pointerId != null ||
        document.activeElement?.closest('input, textarea, select, [contenteditable], dialog, #instrument-picker, .price-alert-menu')) return;
    const current = selectedPriceLevel;
    if (!current?.card.chart.getClientRects().length) return;
    event.preventDefault();
    current.card.priceAxis.remove(current.level);
  });
  window.addEventListener('blur', () => clearSelection());
  onAnnotationsChange(symbol => {
    for (const card of getCards()) {
      if (!card.priceAxis || card.axisKey !== symbol) continue;
      if (selection?.card === card && selection.original && !priceLinesFor(symbol).includes(selection.original)) clearSelection();
      card.priceAxis.render();
    }
  });
  return { bind: bindChartGestures, clearSelection, setWindow, get selection() { return selection; } };
}
