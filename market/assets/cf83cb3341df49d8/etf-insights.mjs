import { amountLabel, chartsStyle, drawChart, drawLabels, fullSession, slotAt } from './charts.mjs';
import { createChartGestures } from './chart-gestures.mjs';
import { expectedMarketSlot, marketPolling, MINUTES, minuteLabel, readMarketSchedule, relativeChange } from './session.mjs';
import { browserQuotesFor, createBrowserQuotes } from './market-quotes.mjs';
import { coreEtfs, createMinuteBatch, etfBoardForDay, etfTradingDays, minutePalette, timelineGroups } from './etf-model.mjs';
import { readPenetrationSummary } from './etf-penetration.mjs';

const num = (v, digits = 2, unit = '') => Number.isFinite(v) ? v.toFixed(digits) + unit : '—';
const ratio = v => num(v, 1, '×');
const period = hit => minuteLabel(hit.start) + '–' + minuteLabel(hit.end);
function heatSlot(event) {
  const { left, width } = event.target.getBoundingClientRect();
  return Math.max(0, Math.min(MINUTES - 1, Math.floor((event.clientX - left) * MINUTES / width)));
}

function makeMatrix(matrix, funds) {
  const groups = new Map();
  for (const fund of funds) {
    if (!groups.has(fund.index)) groups.set(fund.index, []);
    groups.get(fund.index).push(fund);
  }
  // All labels and symbols below come from the fixed local catalogue.
  matrix.innerHTML = [...groups].map(([name, group]) =>
    `<div class="etf-group"><span>${name}</span><div>${group.map(f =>
      `<button type="button" data-fund="${f.symbol}" aria-label="${f.name} ${f.code}">
        <canvas width="240" height="1" aria-hidden="true"></canvas>
      </button>`).join('')}</div></div>`).join('');
}

const rowColors = new WeakMap();
function colorsFor(fund, previous) {
  const theme = document.documentElement.dataset.theme;
  const saved = rowColors.get(fund);
  if (saved && saved.theme === theme) return saved.colors;
  const paint = minutePalette();
  const old = previous?.theme === theme ? previous?.fund : null;
  // A second qualifying minute can turn the preceding column warm too.
  const colors = fund.bars.map((b, slot) => {
    if (!b) return null;
    const prior = old?.bars[slot];
    if (prior && prior.amount === b.amount && prior.multiple === b.multiple &&
        Boolean(old.at[slot]) === Boolean(fund.at[slot])) return previous.colors[slot];
    return paint(b, fund.at[slot]);
  });
  rowColors.set(fund, { theme, colors, fund });
  return colors;
}

const painted = new WeakMap();
function paintMatrix(matrix, funds) {
  for (const [i, button] of [...matrix.querySelectorAll('button')].entries()) {
    const previous = painted.get(button);
    const f = funds[i], colors = colorsFor(f, previous);
    if (previous?.colors === colors) continue;
    painted.set(button, rowColors.get(f));
    const ctx = button.querySelector('canvas').getContext('2d');
    for (let slot = 0; slot < MINUTES; slot++) {
      const prior = previous?.colors[slot], color = colors[slot];
      if (prior === color) continue;
      if (!color) {
        if (prior) ctx.clearRect(slot, 0, 1, 1);
        continue;
      }
      ctx.fillStyle = color;
      ctx.fillRect(slot, 0, 1, 1);
    }
    button.disabled = f.last < 0;
    button.setAttribute('aria-label', `${f.name} ${f.code}，${f.last < 0 ? '暂无数据' : '放量 ' + f.events.length + ' 段'}`);
  }
}

function bindRatios(root) {
  const status = root.querySelector('[data-etf-daily]');
  const table = root.querySelector('[data-etf-ratios]');
  let data;
  function render() {
    table.innerHTML = '<div><span>指数</span><span>穿透率</span><span>历史分位</span></div>';
    for (const row of data.rows) {
      const line = document.createElement('div');
      const label = document.createElement('span');
      label.textContent = row.name;
      if (row.date && row.date !== data.date) {
        const date = document.createElement('small');
        date.textContent = row.date.slice(5);
        label.append(date);
      }
      line.append(label);
      line.insertAdjacentHTML('beforeend', `<strong>${num(row.ratio, 3, '%')}</strong>
        <span>${row.rank == null ? '' : `<i style="--rank:${row.rank}%"></i>`}${num(row.rank, 1, '%')}</span>`);
      line.title = row.date ? `${row.start} 至 ${row.date}，${row.days} 个有效交易日，穿透率不高于当前值的比例` : '暂无有效样本';
      table.append(line);
    }
  }
  return next => {
    if (next && (!data || next.date >= data.date)) {
      data = next;
      status.textContent = `截至 ${data.date}`;
      render();
    } else if (data) {
      status.textContent = `刷新延迟 · 截至 ${data.date}`;
    } else {
      status.textContent = '穿透率暂缺，请稍后刷新';
    }
  };
}

function renderSummary(root, board) {
  const { amount, complete, previousDate, paired, change, percent } = board.turnover;
  const [cash, comparison, bursts] = root.children;
  const count = new Set(board.events.map(e => e.symbol)).size;
  const direction = change > 0 ? '放量' : change < 0 ? '缩量' : '持平';
  const delta = change == null ? '同期暂缺' : change === 0 ? direction : direction + ' ' + amountLabel(Math.abs(change));
  cash.querySelector('strong').textContent = amountLabel(amount);
  cash.querySelector('small').textContent = `${board.date.slice(5)} ${minuteLabel(board.through)}`;
  cash.title = `${board.date} ${minuteLabel(board.through)}，累计成交额覆盖 ${complete}/${board.funds.length} 只`;
  comparison.querySelector('strong').textContent = (percent > 0 ? '+' : '') + num(percent, 2, '%');
  comparison.querySelector('strong').dataset.tone = change > 0 ? 'up' : change < 0 ? 'down' : '';
  comparison.querySelector('small').textContent = paired && paired < complete ? `${paired} 只可比` : delta;
  comparison.title = paired ? `${paired} 只 ETF 较 ${previousDate} 同刻累计成交额${delta}` : '缺少连续的同期分钟数据';
  bursts.querySelector('strong').textContent = board.covered ? count + ' 只' : '—';
  bursts.querySelector('small').textContent = board.covered ? `共 ${board.events.length} 段` : '基准不足';
  bursts.title = `研究页常规放量，${board.covered} 只有可比数据，同一只 ETF 只计一次`;
}

function bindMinuteView(root, attachCursor) {
  const get = selector => root.querySelector(selector);
  const matrix = get('[data-etf-heat]'), tip = get('.etf-tip');
  const detail = get('.etf-detail'), plot = get('.etf-plot canvas'), reset = get('[data-etf-reset]');
  const empty = get('[data-etf-empty]'), status = get('[data-etf-status]');
  const timelineBox = get('.etf-timeline'), rail = get('.etf-rail'), list = get('.etf-events');
  const stats = get('.etf-stats'), quote = get('[data-etf-quote]'), time = get('[data-etf-quote-time]');
  const highlight = document.createElement('span');
  highlight.className = 'etf-highlight';
  highlight.hidden = true;
  plot.before(highlight);
  quote.innerHTML = '<strong></strong><b></b><span>额 <em class="etf-cash"></em></span><span class="multiple"></span>';
  const [price, move, amount, multiple] = quote.children;
  const cash = amount.firstElementChild;
  quote.hidden = true;
  const funds = new Map();
  let chosen;
  let board, fund, hit, active, groups, pinned, daily, quoteSlot;
  const eventIndex = e => board.events.findIndex(b => b.symbol === e.symbol && b.start === e.start);
  const key = e => e.symbol + ':' + e.start;
  const label = e => `${funds.get(e.symbol).name} ${funds.get(e.symbol).code} ${period(e)}，量比峰值 ${ratio(e.peak)}`;
  const pressed = (button, value) => button.setAttribute('aria-pressed', String(value));
  const viewport = { window: fullSession, baseWindow: fullSession, pinned: null };
  const surface = { canvas: plot };
  const card = { chart: plot.closest('.chart'), plots: [surface], latest: -1, displayPoints: [], priceDigits: 3 };
  card.chart.append(document.getElementById('card-template').content.querySelector('.range-overlay').cloneNode(true));
  const gestures = createChartGestures({
    state: viewport, getCards: () => [card], getDates: () => board ? [board.date] : [],
    hasData: () => fund?.last >= 0, renderCharts: draw, renderCursor,
  });
  gestures.bind(card, { priceLines: false });
  const updateCursor = attachCursor(plot, readout, {
    getRange: () => viewport.window, getPin: () => viewport.pinned, coalesceMoves: true,
    canHover: () => gestures.selection?.pointerId == null ||
      gestures.selection.mode === 'pan' && !gestures.selection.scales,
  });

  function draw() {
    const view = viewport.window;
    if (hit && (hit.start > view.end || hit.end < view.start)) hit = null;
    const last = fund.bars.slice(view.start, view.end + 1).findLastIndex(Boolean);
    card.latest = last < 0 ? -1 : view.start + last;
    const colors = chartsStyle(), bars = colorsFor(fund);
    const held = gestures.selection?.scales?.get(surface);
    surface.geometry = drawChart(plot, card.displayPoints, card.previousClose, colors, view, [board.date], false, false, held, {
      valueViewport: surface.valueViewport, axisContext: board.date + fund.symbol,
      turnoverColor: slot => bars[slot],
      timeBands: fund.events.map(e => ({ start: e.start, end: e.end, color: colors.up + '14' })),
    });
    surface.syncValueAxis();
    drawLabels(get('.axis-ticks'), surface.geometry?.axisTicks ?? [], 'top');
    drawLabels(get('.time-ticks'), surface.geometry?.timeTicks ?? [], 'left');
    positionHighlight();
  }

  // Hovering a burst moves a single tint behind the canvas. It never changes the price scale.
  function positionHighlight() {
    const geometry = surface.geometry, {start, end} = viewport.window;
    highlight.hidden = !geometry || !active || active.end < start || active.start > end;
    if (highlight.hidden) return;
    const {left, right, top, bottom} = geometry;
    const step = (right - left) / (end - start + 1);
    const first = Math.max(start, active.start), last = Math.min(end, active.end);
    Object.assign(highlight.style, { left: left + (first - start) * step + 'px', top: top + 'px',
      width: (last - first + 1) * step + 'px', height: bottom - top + 'px' });
  }

  function renderCursor() {
    reset.hidden = viewport.window.start === 0 && viewport.window.end === MINUTES - 1;
    if (!reset.hidden) { pinned = true; chosen = fund.symbol; }
    time.hidden = !reset.hidden;
    updateCursor(surface.geometry, fund.last);
  }

  function renderStats() {
    const row = active ?? daily;
    const fields = [
      [active ? '区间成交额' : '累计成交额', '成交额', amountLabel(row.amount)],
      ['量比峰值', '峰值', ratio(row.peak)],
      active ? ['持续时间', '持续', (active.end - active.start + 1) + ' 分钟'] : ['放量时段', '放量', daily.count],
    ];
    stats.toggleAttribute('data-burst', !!active);
    stats.innerHTML = `<time>${active ? period(active) : '全天'}</time>` + fields.map(([full, short, value]) =>
      `<span title="${full} ${value}" aria-label="${full} ${value}"><span class="long">${full}</span>` +
      `<span class="short">${short}</span><strong>${value}</strong></span>`).join('');
    const total = stats.querySelector('strong');
    total.className = 'etf-cash';
    if (row.amount == null) return;
    // An interval has many columns. Use its largest cash print so its colour stays stable while scrubbing.
    let peak = active?.start ?? 0;
    for (let i = peak + 1; i <= (active?.end ?? fund.last); i++) {
      if (fund.bars[i]?.amount > (fund.bars[peak]?.amount ?? -1)) peak = i;
    }
    total.style.setProperty('--bar-color', colorsFor(fund)[peak]);
  }

  function renderQuote(i) {
    if (i === quoteSlot) return;
    quoteSlot = i;
    quote.hidden = false;
    const b = fund.bars[i], change = relativeChange(b?.price, b?.previous);
    const tone = change > 0 ? 'up' : change < 0 ? 'down' : '';
    time.textContent = i < 0 ? '' : minuteLabel(i);
    quote.title = `${time.textContent} 价格 ${num(b?.price, 3)}，分钟额 ${amountLabel(b?.amount)}，量比 ${ratio(b?.multiple)}`;
    price.textContent = num(b?.price, 3);
    move.dataset.tone = tone;
    move.textContent = (change > 0 ? '+' : '') + num(change, 2, '%');
    cash.textContent = amountLabel(b?.amount);
    cash.style.setProperty('--bar-color', colorsFor(fund)[i] ?? '');
    multiple.textContent = '量比 ' + ratio(b?.multiple);
  }

  function readout(pointer) {
    if (!fund) return;
    const slot = pointer?.slot ?? viewport.pinned;
    const i = slot ?? card.latest;
    renderQuote(i);
    // A hover temporarily overrides a clicked interval, including on ordinary minutes.
    const next = slot == null ? hit : fund.at[slot] ?? null;
    if (active !== next) {
      active = next;
      renderStats();
      markSelection();
      positionHighlight();
    }
  }

  function markSelection() {
    const index = active ? eventIndex(active) : -1;
    for (const row of list.children) pressed(row, Number(row.dataset.event) === index);
    for (const dot of rail.querySelectorAll('button')) {
      pressed(dot, !!active && groups[dot.dataset.group].events.some(e => key(e) === key(active)));
    }
  }

  function select(symbol, focus, jump = false) {
    const resetView = jump || fund?.symbol !== symbol;
    fund = funds.get(symbol);
    hit = fund.events.find(e => e.start === focus?.start) ?? null;
    quoteSlot = null;
    active = hit;
    if (jump) pinned = true;
    if (pinned) chosen = symbol;
    for (const button of matrix.querySelectorAll('button')) pressed(button, button.dataset.fund === symbol);
    get('#etf-name').textContent = fund.name;
    get('#etf-name').title = `${fund.name} ${fund.code}`;
    plot.setAttribute('aria-label', `${fund.name} ${board.date} 分时价格与分钟成交额，左右箭头查看分钟，滚轮缩放，左键平移，右键框选，Shift 加右键测量`);
    empty.hidden = fund.last >= 0;
    empty.textContent = '当日暂无分时行情';
    const bars = fund.bars.filter(Boolean);
    const peak = Math.max(...bars.map(b => b.multiple ?? -Infinity));
    daily = {
      amount: bars.length && bars.length === fund.last + 1 ? bars.reduce((s, b) => s + b.amount, 0) : null,
      peak, count: Number.isFinite(peak) ? fund.events.length + ' 段' : '—',
    };
    card.previousClose = bars[0]?.previous ?? null;
    card.displayPoints = fund.bars.map(b => ({
      price: b?.price ?? null, percent: relativeChange(b?.price, card.previousClose), amount: b?.amount ?? null,
    }));
    renderStats();
    markSelection();
    if (resetView) gestures.setWindow(fullSession);
    else { draw(); renderCursor(); }
    if (jump) {
      const rect = detail.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > innerHeight) detail.scrollIntoView({ block: 'nearest' });
    }
  }

  function closeEvents() {
    rail.querySelector('[aria-expanded=true]')?.setAttribute('aria-expanded', 'false');
    list.hidden = true;
  }

  function showEvents(dot) {
    if (dot.getAttribute('aria-expanded') === 'true') return;
    closeEvents();
    dot.setAttribute('aria-expanded', 'true');
    const nearby = groups[dot.dataset.group].events;
    list.innerHTML = nearby.map(e =>
      `<button type="button" data-event="${eventIndex(e)}" aria-label="${label(e)}">
        <time>${period(e)}</time><span>${funds.get(e.symbol).name} <small>${funds.get(e.symbol).code}</small></span>
        <b title="峰值量比">${ratio(e.peak)}</b>
      </button>`).join('');
    list.hidden = false;
    list.scrollTop = 0;
    const x = dot.offsetLeft - list.offsetWidth / 2;
    list.style.left = Math.min(rail.clientWidth - list.offsetWidth, Math.max(0, x)) + 'px';
    markSelection();
  }

  function timeline() {
    closeEvents();
    const events = board.events;
    groups = timelineGroups(events, Math.ceil(11 * MINUTES / Math.max(1, rail.clientWidth)));
    rail.innerHTML = events.map(e => `<i style="left:${e.start / 2.4}%;width:${(e.end + 1 - e.start) / 2.4}%"></i>`).join('') +
      groups.map(({ start, events }, i) => {
        const gap = Math.min(start - (groups[i - 1]?.start ?? -MINUTES), (groups[i + 1]?.start ?? 2 * MINUTES) - start);
        return `<button type="button" style="left:${(start + .5) / 2.4}%;max-width:${gap / 2.4}%"
          data-group="${i}" aria-controls="etf-events" aria-expanded="false" aria-label="${events.map(label).join('；')}"></button>`;
      }).join('');
  }

  function previewGroup(e) {
    const dot = e.target.closest('button');
    if (dot && !dot.contains(e.relatedTarget)) showEvents(dot);
  }
  rail.addEventListener('pointerover', previewGroup);
  rail.addEventListener('focusin', previewGroup);
  timelineBox.addEventListener('pointerleave', e => {
    if (e.pointerType === 'mouse' && !list.contains(document.activeElement)) closeEvents();
  });
  timelineBox.addEventListener('focusout', e => {
    if (e.relatedTarget && !timelineBox.contains(e.relatedTarget)) closeEvents();
  });
  timelineBox.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      rail.querySelector('[aria-expanded=true]')?.focus({ preventScroll: true });
      closeEvents();
    } else if (e.key === 'ArrowDown' && rail.contains(e.target)) {
      e.preventDefault();
      showEvents(e.target);
      list.firstElementChild?.focus({ preventScroll: true });
    }
  });
  document.addEventListener('pointerdown', e => {
    if (!list.hidden && !timelineBox.contains(e.target)) closeEvents();
  });
  root.addEventListener('click', e => {
    const button = e.target.closest('button');
    if (!board || !button || button.disabled) return;
    const { event, group, fund: symbol } = button.dataset;
    if (symbol) {
      const f = funds.get(symbol);
      select(symbol, e.detail ? f.at[heatSlot(e)] : null, true);
    } else if (event != null || group != null) {
      const entry = group != null ? groups[group].events[0] : board.events[event];
      if (group == null) closeEvents();
      else showEvents(button);
      select(entry.symbol, entry, true);
    }
  });
  matrix.addEventListener('pointermove', e => {
    const button = e.target.closest('button');
    if (!board || !button || button.disabled || e.pointerType === 'touch') { tip.hidden = true; return; }
    const row = funds.get(button.dataset.fund);
    const slot = heatSlot(e);
    const b = row.bars[slot], event = row.at[slot];
    tip.textContent = [row.name + ' ' + row.code, minuteLabel(slot),
      b ? '成交 ' + amountLabel(b.amount) : '暂无行情', b && '量比 ' + ratio(b.multiple),
      event && period(event) + ' 放量'].filter(Boolean).join(' · ');
    tip.hidden = false;
    tip.style.left = Math.max(6, Math.min(innerWidth - tip.offsetWidth - 6, e.clientX + 12)) + 'px';
    tip.style.top = (e.clientY > tip.offsetHeight + 14 ? e.clientY - tip.offsetHeight - 10 : e.clientY + 12) + 'px';
  });
  matrix.addEventListener('pointerleave', () => { tip.hidden = true; });
  function clearFocus() {
    hit = null;
    viewport.pinned = null;
    gestures.clearSelection();
    renderCursor();
  }
  document.addEventListener('click', e => {
    if (!board || !hit || e.target === plot || e.target.closest('[data-fund], [data-event], [data-group]')) return;
    clearFocus();
  });
  plot.addEventListener('click', e => {
    if (!fund || !surface.geometry) return;
    const rect = plot.getBoundingClientRect();
    const slot = slotAt(rect.width, e.clientX - rect.left, viewport.window, surface.geometry);
    hit = fund.at[slot] ?? null;
    pinned = true;
    chosen = fund.symbol;
    viewport.pinned = null;
    renderCursor();
  });
  reset.addEventListener('click', () => {
    hit = null;
    gestures.setWindow(fullSession);
  });
  plot.addEventListener('keydown', e => {
    if (!fund || !['ArrowLeft', 'ArrowRight', 'Escape'].includes(e.key)) return;
    e.preventDefault();
    if (e.key === 'Escape') { clearFocus(); return; }
    const { start, end } = viewport.window;
    const slot = (viewport.pinned ?? card.latest) + (e.key === 'ArrowLeft' ? -1 : 1);
    viewport.pinned = Math.max(start, Math.min(end, fund.last, slot));
    renderCursor();
  });
  plot.addEventListener('blur', () => {
    if (viewport.pinned != null) { viewport.pinned = null; renderCursor(); }
  });
  new ResizeObserver(() => {
    if (!board || !rail.clientWidth) return;
    if (gestures.selection && gestures.selection.width !== card.chart.clientWidth) gestures.clearSelection();
    timeline();
    markSelection();
    draw();
    renderCursor();
  }).observe(root);
  window.addEventListener('onechart-chart-settings', () => {
    if (!board || !plot.clientWidth) return;
    draw();
    renderCursor();
  });
  new MutationObserver(() => {
    if (!board) return;
    paintMatrix(matrix, board.funds);
    quoteSlot = null;
    renderStats();
    draw();
    renderCursor();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  function clearSummary() {
    for (const cell of get('[data-etf-summary]').children) {
      cell.removeAttribute('title');
      const value = cell.querySelector('strong');
      value.textContent = '—';
      delete value.dataset.tone;
      cell.querySelector('small').textContent = '';
    }
  }
  return (next, loading = false, waiting = null) => {
    root.toggleAttribute('data-etf-waiting', !!waiting);
    if (waiting) {
      gestures.clearSelection(false);
      closeEvents();
      board = fund = hit = active = null;
      viewport.pinned = null;
      tip.hidden = reset.hidden = quote.hidden = true;
      time.textContent = rail.textContent = list.textContent = stats.textContent = '';
      get('#etf-name').textContent = '分时走势';
      get('#etf-name').removeAttribute('title');
      plot.setAttribute('aria-label', waiting.date + ' ' + waiting.message);
      plot.inert = true;
      makeMatrix(matrix, coreEtfs);
      for (const button of matrix.querySelectorAll('button')) button.disabled = true;
      clearSummary();
      status.title = waiting.date;
      status.textContent = waiting.message;
      empty.hidden = false;
      empty.textContent = waiting.message === '等待开盘' ? '09:30 开盘' : waiting.message;
      return;
    }
    plot.inert = false;
    if (!next) {
      status.textContent = board ? `分时刷新延迟 · ${minuteLabel(board.through)}` : '暂时无法读取分时';
      if (!board) empty.textContent = '分时行情暂缺';
      return;
    }
    if (!board) makeMatrix(matrix, next.funds);
    if (next.date !== board?.date) {
      gestures.clearSelection(false);
      tip.hidden = true;
      hit = null;
      pinned = false;
      fund = null;
      clearSummary();
    }
    const prior = board;
    board = next;
    for (const f of board.funds) funds.set(f.symbol, f);
    const total = board.funds.length;
    const coverage = [board.covered < total && `可比 ${board.covered}/${total}`, board.complete < total && `齐全 ${board.complete}/${total}`,
      board.retained && `${board.retained} 只延迟`];
    const progress = loading ? [`读取中 ${board.funds.filter(f => f.last >= 0).length}/${total}`] : coverage;
    status.textContent = [...progress, minuteLabel(board.through)].filter(Boolean).join(' · ');
    status.title = `分时更新至 ${board.date} ${minuteLabel(board.through)}`;
    if (!loading) renderSummary(get('[data-etf-summary]'), board);
    paintMatrix(matrix, board.funds);
    // Keep an open event list, its keyboard focus and the current zoom when
    // the refresh did not change the displayed runs.
    const unchanged = prior?.date === board.date && prior.events.length === board.events.length &&
      board.events.every((e, i) => {
        const last = prior.events[i];
        return key(e) === key(last) && e.end === last.end && e.peak === last.peak && e.amount === last.amount;
      });
    if (!unchanged) timeline();
    const keep = pinned || (loading && fund && funds.get(fund.symbol).last >= 0);
    const preferred = funds.get(chosen)?.last >= 0 ? chosen : null;
    const symbol = keep ? fund.symbol : preferred ?? board.events[0]?.symbol ?? board.funds.find(f => f.last >= 0).symbol;
    if (preferred && symbol === preferred) pinned = true;
    if (unchanged && fund === funds.get(symbol)) return;
    select(symbol, pinned ? hit : null);
  };
}

function bindTradingDays(root, render, clock = Date.now) {
  const picker = root.querySelector('[data-etf-days]');
  const [older, newer] = picker.children;
  let board, calendar, schedule, history, timer, days, selected, loading;
  let dates = new Set(), delayed = false;
  function show() {
    const date = selected ?? days.latest;
    for (const button of picker.children) button.setAttribute('aria-pressed', String(button.dataset.date === date));
    if (selected && history?.date !== date) history = etfBoardForDay(board, date, calendar);
    const waiting = !selected && days.waiting;
    const view = selected ? history : waiting ? null : etfBoardForDay(board, date, calendar);
    render(view, loading, view ? null : { date, message: waiting || '分时数据暂缺' });
    if (view && delayed && !selected) render(null);
  }
  function label(button, date, role) {
    button.dataset.date = date ?? '';
    button.textContent = date ? date.slice(5).replace('-', '/') : '—';
    button.title = date ? role + ' ' + date : role + '暂无数据';
    button.setAttribute('aria-label', button.title);
    button.disabled = !date;
  }
  function sync() {
    clearTimeout(timer);
    const now = clock();
    const next = etfTradingDays(dates, calendar, schedule, now);
    if (next.wakeAt > now) timer = setTimeout(sync, next.wakeAt - now);
    if (!next.latest) { render(null); return; }
    if (days?.latest !== next.latest || next.previous !== selected) selected = null;
    days = next;
    picker.hidden = false;
    label(older, days.previous, '上一交易日');
    label(newer, days.latest, '最新交易日');
    if (history?.date !== days.previous) history = null;
    show();
  }
  picker.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || button.disabled || !days || button.getAttribute('aria-pressed') === 'true') return;
    selected = button === older ? days.previous : null;
    show();
  });
  // Sleeping tabs can miss the timer. Reconcile before the next quote request.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && schedule && days?.wakeAt <= clock()) sync();
  });
  return (next, context, timing, partial = false) => {
    delayed = !next && !!board;
    if (timing) schedule = timing;
    if (context) calendar = context;
    loading = partial;
    if (next && next !== board) {
      if (board && board.date < next.date) history = board;
      board = next;
      dates = new Set([board.date]);
      for (const f of board.funds) if (f.days) for (const date of f.days.keys()) dates.add(date);
      if (history?.date === board.date) history = board;
      if (history && board.date > history.date) {
        dates.add(history.date);
        history = etfBoardForDay(board, history.date, calendar, history);
      }
    }
    sync();
  };
}


export function bindEtfInsights(root, dataBase, preview, attachCursor) {
  const minutes = bindTradingDays(root, bindMinuteView(root, attachCursor));
  const ratios = bindRatios(root);
  if (preview) {
    const sample = JSON.parse(preview.textContent);
    for (const row of sample.minutes.funds) {
      row.bars = row.bars.map(b => b && ({ price: b[0], previous: b[1], amount: b[2], multiple: b[3] }));
      row.at = Array(MINUTES).fill(null);
      for (const event of row.events) row.at.fill(event, event.start, event.end + 1);
    }
    root.hidden = false;
    minutes(sample.minutes);
    ratios(sample.ratios);
    const show = () => root.scrollIntoView({ block: 'start' });
    if (document.readyState === 'complete') show();
    else window.addEventListener('load', show, { once: true });
    return;
  }
  if (document.body.hasAttribute('data-replay') || document.getElementById('preview-snapshot')) return;

  let board, pending, visible = false, readingDaily = false, nextDaily = 0, nextMinutes = 0, dailyVersion, checkedDay, retryTimer;
  const enabled = () => visible && !root.hidden && !document.hidden;
  const quotes = browserQuotesFor(dataBase) ?? createBrowserQuotes(dataBase);
  const wake = marketPolling(dataBase, async () => {
    // An already open dashboard can span two trading days.
    if (checkedDay && checkedDay !== shanghaiDay()) daily();
    if (Date.now() < nextMinutes) return !board || board.complete < coreEtfs.length || !!board.retained;
    // Resume a brief scroll away without refetching the completed symbols.
    if (!pending || Date.now() - pending.started >= 30_000) {
      const started = Date.now();
      pending = { batch: createMinuteBatch(board, started), queue: [...coreEtfs], started };
    }
    const { batch, queue, started } = pending;
    const calendar = quotes.calendar();
    let phase;
    const schedule = readMarketSchedule(dataBase).then(timing => {
      phase = timing;
      return timing;
    });
    async function worker() {
      while (enabled() && queue.length) {
        const { symbol } = queue.shift();
        if (!await batch.read(symbol, quotes)) continue;
        // Only the first load needs progressive rows. Totals wait for the full batch.
        if (phase !== undefined && !board && enabled() && [2, 12].includes(batch.size)) minutes(batch.snapshot(), null, phase, true);
      }
    }
    // Three waves for 22 symbols. Keep the smaller pool on metered or slow links.
    const link = navigator.connection;
    const workers = link?.saveData || ['slow-2g','2g','3g'].includes(link?.effectiveType) ? 4 : 8;
    const [context, timing] = await Promise.all([calendar, schedule, ...Array.from({ length: workers }, worker)]);
    if (!enabled() || queue.length) return true;
    pending = null;
    const now = Date.now();
    // Aim just after the next minute close. Count from the observation,
    // not the end of a slow batch or the latest tab switch.
    nextMinutes = Math.min(started - started % 60_000 + 63_000, timing?.nextAt ?? Infinity);
    try { board = batch.snapshot(context); }
    catch { minutes(null, context, timing); return true; }
    minutes(board, context, timing);
    const expected = expectedMarketSlot(board, new Date(started));
    const missing = board.complete < coreEtfs.length || !!board.retained ||
      (expected != null && board.through < expected);
    if (missing) nextMinutes = Math.min(nextMinutes, now + 30_000);
    else if (timing?.phase === 'lunch' || timing?.phase === 'closed') nextMinutes = timing.nextAt;
    return missing;
  }, () => nextMinutes ? Math.max(250, nextMinutes - Date.now()) : 60_000, enabled);

  // The server publishes on confirmed changes. Read on entry or return to
  // the foreground; the minute feed never polls the daily snapshot.
  const shanghaiDay = () => Math.floor((Date.now() + 8 * 3600_000) / 86400_000);
  async function daily(retry = false) {
    if (!enabled() || readingDaily || (checkedDay === shanghaiDay() && Date.now() < nextDaily)) return;
    clearTimeout(retryTimer);
    readingDaily = true;
    try {
      const url = new URL('metric-etf-penetration.json', dataBase);
      const response = await fetch(url, { mode: 'same-origin', credentials: 'omit', redirect: 'error',
        cache: 'no-cache', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8_000) });
      if (!response.ok) throw Error('穿透率暂缺');
      const tag = response.headers.get('ETag');
      if (!tag || tag !== dailyVersion) {
        ratios(readPenetrationSummary(await response.json()));
        dailyVersion = tag;
      }
      checkedDay = shanghaiDay();
      nextDaily = Date.now() + 1800_000;
    } catch {
      dailyVersion = null;
      nextDaily = 0;
      ratios(null);
      if (!retry) retryTimer = setTimeout(() => daily(true), 30_000);
    } finally {
      readingDaily = false;
    }
  }
  document.addEventListener('visibilitychange', () => daily());
  return inView => {
    visible = inView;
    if (visible) { wake(); daily(); }
  };
}
