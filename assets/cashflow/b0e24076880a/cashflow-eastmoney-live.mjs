import { drawSmall, fullSession, slotX } from './charts.mjs';
import { MINUTES, minuteLabel, readMarketSchedule, validDate } from './session.mjs';
import { bindCashflowBoardKeys, bindCashflowPriceShape, createCashflowViewport, flowRankGap, flowSeriesColors, flowTimeTicks, lastVisibleSlot, lineAtPointer, minuteBarScale, minuteFlowColors, minuteNetChange,
  observeCashflowPriceAxes, paintCashflowAmountAxis, renderCashflowObservation } from './cashflow-plot.mjs';
import { boardChangeAt, createBoardPriceRanking, formatBoardChange, renderBoardPrice } from './cashflow-board-price.mjs';
import { eastmoneyBoardVisible, eastmoneyDelayMinutes, eastmoneyLiveTtlMs, eastmoneyPoolCodes, eastmoneyPoolTypes,
  eastmoneyRankLimit, readEastmoneyLive } from './cashflow-eastmoney-live-data.mjs';

const backendRefreshMs = 120_000;
const cacheKey = 'onechart-eastmoney-intraday-v4:';
const recentReports = new Map();
const midday = MINUTES / 2 - .5;
const timeLabels = Array.from({ length: MINUTES }, (_, slot) => minuteLabel(slot));
const timeSlots = new Map(timeLabels.map((label, slot) => [label, slot]));

function shanghaiClock(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString();
}

export function parseEastmoneyLive(data, now = Date.now()) {
  const local = shanghaiClock(now);
  const today = local.slice(0, 10);
  if (!validDate(data?.date) || data.date > today || !Array.isArray(data.boards)) {
    throw new Error('Invalid Eastmoney board flow report');
  }
  const completedThrough = data.date === today ? local.slice(11, 16) : '15:00';
  const seen = new Set();
  const boards = data.boards.flatMap(board => {
    if (!/^BK\d{4}$/.test(board?.code) || !eastmoneyBoardVisible(board.code) || seen.has(board.code) || typeof board.name !== 'string' ||
        !board.name.trim() || !Number.isFinite(board.netIn)) return [];
    seen.add(board.code);
    const values = Array(MINUTES).fill(null);
    for (const point of Array.isArray(board.points) ? board.points : []) {
      if (!Array.isArray(point)) continue;
      const [time, value] = point;
      const slot = timeSlots.get(time);
      if (slot !== undefined && time <= completedThrough && Number.isFinite(value)) values[slot] = value / 1e8;
    }
    return [{ code: board.code, name: board.name, netIn: board.netIn, values }];
  });
  return reportFromBoards(data.date, boards, Boolean(data.partial), Boolean(data.stale));
}

function reportFromBoards(date, boards, partial, stale) {
  const ranked = {
    in: boards.filter(board => board.netIn > 0).sort((a, b) => b.netIn - a.netIn).slice(0, eastmoneyRankLimit),
    out: boards.filter(board => board.netIn < 0).sort((a, b) => a.netIn - b.netIn).slice(0, eastmoneyRankLimit),
  };
  const observed = timeLabels.flatMap((_, slot) => boards.some(board => Number.isFinite(board.values[slot])) ? [slot] : []);
  if (!observed.length) throw new Error('No Eastmoney intraday points');
  return { date, boards, ranked, first: observed[0], end: observed.at(-1), count: observed.length, partial, stale };
}

export function eastmoneyIntradayRows(boards, slot, key = 'total', order = -1) {
  return boards.map(({ code, name, values }) => ({
    code, name, total: values[slot], minute: minuteNetChange(values, slot),
  })).sort((a, b) => {
    const left = a[key], right = b[key];
    if (Number.isFinite(left) && Number.isFinite(right)) return (left - right) * order;
    return Number.isFinite(right) - Number.isFinite(left);
  });
}

// A progress response may contain a saved batch or only the first few curves.
// At the same minute do not replace a complete ranking with fewer observations.
export function mergeReports(current, incoming) {
  if (!current || incoming.date > current.date) return incoming;
  if (incoming.date < current.date) return current;
  if (incoming.end < current.end) return current;
  if (incoming.end === current.end) {
    if (!current.partial && incoming.partial) return current;
    if (incoming.partial && current.partial && incoming.boards.length < current.boards.length) return current;
  }
  if (incoming.stale && !current.stale) return current;
  if (incoming.end === current.end && current.partial === incoming.partial && current.stale === incoming.stale &&
      current.boards.length === incoming.boards.length && current.boards.every((board, i) => {
        const next = incoming.boards[i];
        return board.code === next.code && board.name === next.name && board.netIn === next.netIn &&
          board.values.every((value, slot) => next.values[slot] === value);
      })) return current;
  const otherBoards = new Map(current.boards.map(board => [board.code, board]));
  const boards = incoming.boards.map(board => {
    const old = otherBoards.get(board.code);
    if (!old) return board;
    return { ...board, values: board.values.map((value, slot) => value ?? old.values[slot]) };
  });
  return reportFromBoards(incoming.date, boards, incoming.partial, incoming.stale);
}

function cachedReport(pool) {
  const recent = recentReports.get(pool);
  if (recent) return { ...recent, stale: true };
  try {
    const data = JSON.parse(sessionStorage.getItem(cacheKey + pool));
    return data ? parseEastmoneyLive({ ...data, stale: true }) : null;
  } catch {
    return null;
  }
}

let reportDatabase;
function openReportDatabase() {
  return reportDatabase ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('onechart-eastmoney-intraday', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('latest');
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(new Error('Eastmoney cache unavailable'));
  }).catch(() => null);
}

async function readSavedReport(pool) {
  const db = await openReportDatabase();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const request = db.transaction('latest').objectStore('latest').get(pool);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).then(data => data ? parseEastmoneyLive({ ...data, stale: true }) : null).catch(() => null);
}

function cacheReport(pool, report) {
  recentReports.set(pool, report);
  setTimeout(async () => {
    if (recentReports.get(pool) !== report) return;
    const boards = report.boards.map(({ code, name, netIn, values }) => ({ code, name, netIn,
      points: values.flatMap((value, slot) => Number.isFinite(value) ? [[timeLabels[slot], value * 1e8]] : []) }));
    const data = { date: report.date, end: report.end, partial: report.partial, boards };
    try { sessionStorage.setItem(cacheKey + pool, JSON.stringify(data)); } catch {}
    const db = await openReportDatabase();
    if (!db || recentReports.get(pool) !== report) return;
    try {
      const store = db.transaction('latest', 'readwrite').objectStore('latest');
      const read = store.get(pool);
      read.onsuccess = () => {
        const saved = read.result;
        if (!saved || data.date > saved.date || data.date === saved.date &&
            (data.end > saved.end || data.end === saved.end && (!data.partial || saved.partial))) store.put(data, pool);
      };
    } catch {
      // The in-memory report still works when browser storage is unavailable.
    }
  }, 0);
}

function waitForRetry(delay, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, delay);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function readBackend(pool, signal, onProgress, fetchFlow = fetch, { first, manual = false } = {}) {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(16_000)]);
  const path = '/market/data/metric-eastmoney-flow.json?pool=' + pool;
  // The progress endpoint both starts a refresh and returns its last verified batch.
  // Ask once instead of first waiting for a 202 and then repeating the same request.
  let progress = Boolean(onProgress);
  for (;;) {
    const url = path + (progress ? '&progress=1' : '') + (manual ? '&refresh=1' : '');
    let response;
    if (first) {
      budget.throwIfAborted();
      if (first.path === url && !first.signal.aborted) {
        const { controller } = first;
        budget.addEventListener('abort', () => controller.abort(), { once: true, signal: first.signal });
        response = await first.response;
      } else first.controller.abort();
      first = null;
      budget.throwIfAborted();
    }
    response ??= await fetchFlow(url, { signal: budget });
    const requestedRefresh = manual;
    manual = false; // Poll the existing refresh, never trigger it a second time.
    if (requestedRefresh && response.status === 404) continue; // Older origin.
    if (progress && response.status === 404) {
      progress = false;
      continue;
    }
    const seconds = Number(response.headers.get('Retry-After'));
    if (response.status !== 202) {
      if (!response.ok) throw new Error('Eastmoney flow HTTP ' + response.status);
      const data = await response.json();
      if (data.pool !== pool) throw new Error('Unexpected Eastmoney board pool');
      if (!data.refreshing) return parseEastmoneyLive(data);
      if (onProgress) {
        try {
          onProgress({ ...parseEastmoneyLive(data), refreshing: true });
        } catch {
          // A later validated response can still complete the request.
        }
      }
    } else if (response.body) {
      // Finish the small pending response so that it can reuse the connection.
      await response.arrayBuffer();
    }
    progress = false;
    await waitForRetry(seconds > 0 ? seconds * 1000 : 2000, budget);
  }
}

export function rankingState(report, pending, failed) {
  if (!report) return failed ? '暂缺' : '读取中';
  if (report.partial) return '部分数据';
  if (pending) return '上轮数据';
  if (failed || report.stale) return '最近可用';
  return '完整榜单';
}

export function eastmoneyPollDelay(interval, report, now = Date.now()) {
  const local = shanghaiClock(now);
  const date = local.slice(0, 10);
  const time = local.slice(11, 16);
  const weekday = new Date(local).getUTCDay();
  if (weekday > 0 && weekday < 6) {
    if (time >= '09:31' && time <= '11:30' || time >= '13:01' && time <= '15:05') return interval;
    if (report?.date === date && (time > '11:30' && time < '13:01' && report.end < Math.floor(midday) ||
        time > '15:05' && time <= '15:30' && report.end < fullSession.end)) return interval;
    if (time < '09:31' || time > '11:30' && time < '13:01') {
      const resume = time < '09:31' ? '09:31' : '13:01';
      return Math.max(1000, Date.parse(date + 'T' + resume + ':02+08:00') - now);
    }
  }
  const days = weekday === 5 ? 3 : weekday === 6 ? 2 : 1;
  const tomorrow = shanghaiClock(now + days * 86_400_000).slice(0, 10);
  return Date.parse(tomorrow + 'T09:31:02+08:00') - now;
}

const element = (tag, label) => Object.assign(document.createElement(tag), { textContent: label });
const display = value => {
  if (!Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(2));
  return (rounded > 0 ? '+' : '') + rounded.toFixed(2);
};
const percent = ratio => Math.max(0, Math.min(1, ratio)) * 100 + '%';

function lineButton(board, rank) {
  const button = element('button', '');
  const name = element('span', board.name);
  name.className = 'tdx-trace-name';
  name.title = board.name;
  button.type = 'button';
  button.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
  button.dataset.eastmoneyLine = board.code;
  button.append(element('span', rank), name, element('span', '—'));
  return button;
}

function updateLineButton(button, board, value, selected, focused) {
  button.lastElementChild.textContent = display(value);
  button.lastElementChild.dataset.tone = value > 0 ? 'in' : value < 0 ? 'out' : '';
  button.setAttribute('aria-pressed', String(board.code === selected));
  button.setAttribute('aria-label', board.name + ' ' + (Number.isFinite(value) ? display(value) + '亿' : '暂无数据'));
  button.classList.toggle('is-focused', board.code === focused);
}

function start(root) {
  const panel = root.closest('#cashflow-eastmoney');
  const intraday = root.closest('[data-eastmoney-intraday]');
  const ranking = intraday.querySelector('.tdx-flow-ranking');
  const rankingRows = ranking.querySelector('[data-eastmoney-ranking-rows]');
  const rankingContext = ranking.querySelector('[data-eastmoney-ranking-context]');
  const membersStatus = ranking.querySelector('[data-eastmoney-members-status]');
  let memberRequest = 0;
  rankingContext.title = '仅显示已取得日内分时资金数据的板块';
  const rankingColumns = [...ranking.querySelectorAll('[data-eastmoney-live-sort]')].map(button => {
    const icon = element('span', '↕');
    icon.className = 'tdx-sort-icon';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    return { button, icon, key: button.dataset.eastmoneyLiveSort };
  });
  const query = key => root.querySelector('[data-' + key + ']');
  const info = query('eastmoney-info');
  const status = query('eastmoney-status');
  const scopes = [...root.querySelectorAll('[data-eastmoney-scope]')];
  const updated = query('eastmoney-updated');
  const refreshButton = query('eastmoney-refresh');
  const timeline = query('tdx-timeline');
  const time = query('tdx-time');
  const minute = timeline.querySelector('input[type="range"]');
  const play = query('tdx-play');
  const playLabel = query('tdx-play-label');
  const latest = query('tdx-latest');
  const compact = matchMedia('(max-width: 700px)');
  const charts = [...root.querySelectorAll('[data-eastmoney-side]')].map(side => ({
    side, canvas: side.querySelector('canvas'), axis: side.querySelector('[data-tdx-axis]'),
    title: side.querySelector('h3'), heading: side.querySelector('h3').textContent,
    tableReset: side.querySelector('[data-cashflow-reset-table]'),
    ticks: side.querySelector('[data-tdx-ticks]'), marks: side.querySelector('[data-tdx-marks]'),
    legend: side.querySelector('[data-tdx-legend]'), empty: side.querySelector('[data-tdx-empty]'),
    axisReset: side.querySelector('[data-tdx-axis-reset]'), buttons: new Map(),
    priceAxis: side.querySelector('[data-board-price-axis]'), priceReadout: side.querySelector('[data-board-price-readout]'),
  }));
  const viewport = createCashflowViewport(queueRender, query('cashflow-full-session'));
  observeCashflowPriceAxes(charts, queueRender);
  const prices = createBoardPriceRanking('eastmoney', code => {
    const cell = displayedRanking?.changeCells.get(code);
    if (cell) renderRankingChange(code, cell);
    if (charts.some(chart => chart.selected === code)) queueRender();
  });
  const priceShape = bindCashflowPriceShape(root, queueRender);
  let pool = scopes.find(button => button.getAttribute('aria-pressed') === 'true').value;
  let snapshot = cachedReport(pool);
  let replaySnapshot, request, nextPoll, playing, frame;
  let cursor = null, failed = false, backendAt = 0, offDayUntil = 0;
  let rankingSort = { key: 'total', order: -1 };
  let displayedRanking;
  const visiblePrices = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    if (!displayedRanking?.report || panel.hidden || document.hidden) return;
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !rankingRows.contains(target)) continue;
      visiblePrices.unobserve(target);
      prices.prefetch([target.dataset.quoteCode], displayedRanking.report.date);
    }
  }, { rootMargin: '100px 0px' }) : null;

  function stopReplay() {
    clearInterval(playing);
    playing = null;
  }

  function renderRanking(report, through) {
    const quality = rankingState(report, request && !replaySnapshot, failed);
    const stamp = through >= 0 ? quality + ' · ' + (replaySnapshot || through < report.end ? '回放至' : '更新至') + minuteLabel(through) : quality;
    if (rankingContext.textContent !== stamp) rankingContext.textContent = stamp;
    const newReport = report && displayedRanking?.report !== report;
    if (displayedRanking && displayedRanking.report === report && displayedRanking.through === through &&
        displayedRanking.sort === rankingSort && displayedRanking.failed === failed) return;
    const changeCells = new Map();
    displayedRanking = { report, through, sort: rankingSort, failed, changeCells };
    for (const { button, icon, key } of rankingColumns) {
      const active = key === rankingSort.key;
      if (active) button.parentElement.setAttribute('aria-sort', rankingSort.order < 0 ? 'descending' : 'ascending');
      else button.parentElement.removeAttribute('aria-sort');
      icon.textContent = active ? rankingSort.order < 0 ? '▼' : '▲' : '↕';
    }

    const rows = eastmoneyIntradayRows(report?.boards ?? [], through, rankingSort.key, rankingSort.order);
    visiblePrices?.disconnect();
    if (newReport && !visiblePrices) prices.prefetch(rows.map(row => row.code), report.date);
    if (!rows.length) {
      const row = element('tr', '');
      const cell = element('td', failed ? '暂无日内分时数据' : '正在读取日内分时数据');
      cell.colSpan = 4;
      cell.className = 'cashflow-ranking-empty';
      row.append(cell);
      rankingRows.replaceChildren(row);
      return;
    }

    const active = document.activeElement?.dataset;
    const focusKey = active?.eastmoneyIntradayMembers ? 'data-eastmoney-intraday-members' : 'data-eastmoney-intraday-board';
    const focused = active?.eastmoneyIntradayMembers ?? active?.eastmoneyIntradayBoard;
    rankingRows.replaceChildren(...rows.map(({ code, name, total, minute }) => {
      const row = element('tr', '');
      const title = element('th', '');
      title.scope = 'row';
      const button = element('button', name);
      button.type = 'button';
      button.title = name + ' · 查看分时，↑ / ↓ 切换板块';
      button.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
      button.dataset.eastmoneyIntradayBoard = code;
      const members = element('button', '成分');
      members.type = 'button';
      members.className = 'cashflow-board-members';
      members.dataset.eastmoneyIntradayMembers = code;
      members.disabled = !window.CashflowApp;
      members.setAttribute('aria-label', '查看' + name + '成分股');
      members.title = '查看盘中成分股与日线详情';
      title.append(button, members);
      const change = element('td', '—');
      change.dataset.quoteCode = code;
      changeCells.set(code, change);
      const values = [total, minute].map(value => {
        const cell = element('td', display(value));
        cell.dataset.tone = value > 0 ? 'in' : value < 0 ? 'out' : '';
        return cell;
      });
      row.append(title, change, ...values);
      return row;
    }));
    for (const [code, cell] of changeCells) {
      renderRankingChange(code, cell);
      visiblePrices?.observe(cell);
    }
    if (focused) rankingRows.querySelector('[' + focusKey + '="' + CSS.escape(focused) + '"]')
      ?.focus({ preventScroll: true });
  }

  function renderRankingChange(code, cell) {
    const { report, through } = displayedRanking;
    const value = boardChangeAt(prices.get(code, report.date), through);
    const label = formatBoardChange(value);
    if (cell.textContent === label) return;
    cell.textContent = label;
    cell.dataset.tone = value > 0 ? 'in' : value < 0 ? 'out' : '';
  }

  function renderChart(chart, boards, through, report) {
    let restoreFocus;
    if (chart.boards !== boards) {
      const active = document.activeElement;
      const code = active?.dataset.eastmoneyLine;
      const target = chart.marks.contains(active) ? 'mark' : chart.legend.contains(active) ? 'legend' : null;
      chart.boards = boards;
      chart.buttons.clear();
      chart.legend.replaceChildren(...boards.map((board, rank) => {
        const item = element('li', '');
        const legend = lineButton(board, rank + 1);
        const mark = legend.cloneNode(true);
        mark.setAttribute('data-tdx-mark', '');
        chart.buttons.set(board.code, { legend, mark });
        item.append(legend);
        return item;
      }));
      chart.marks.replaceChildren(...[...chart.buttons.values()].map(({ mark }) => mark));
      if (target) restoreFocus = chart.buttons.get(code)?.[target];
      chart.legend.style.setProperty('--legend-rows', Math.ceil(boards.length / 2));
      if (!chart.buttons.has(chart.selected) && chart.selected !== chart.tableBoard?.code) chart.selected = null;
      if (!chart.buttons.has(chart.hoverCode)) chart.hoverCode = null;
      if (!chart.buttons.has(chart.axisCode)) chart.axisCode = null;
    }
    const palette = flowSeriesColors[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
    const style = getComputedStyle(root);
    const colors = {
      grid: style.getPropertyValue('--oc-line').trim(),
      zero: style.getPropertyValue('--oc-muted').trim(),
      muted: style.getPropertyValue('--oc-muted').trim(),
      up: style.getPropertyValue('--oc-attack').trim(),
      down: style.getPropertyValue('--oc-weak').trim(),
      quote: style.getPropertyValue('--oc-accent').trim(),
    };
    const focused = chart.selected ?? chart.hoverCode;
    const { range } = viewport;
    const selection = chart.tableBoard;
    const supplemental = selection && !chart.buttons.has(selection.code);
    const displayed = supplemental ? [...boards, report?.boards.find(board => board.code === selection.code) ?? selection] : boards;
    const heading = supplemental ? '板块分时' : chart.heading;
    if (chart.title.textContent !== heading) chart.title.textContent = heading;
    chart.tableReset.hidden = !supplemental;
    const lines = displayed.map((board, rank) => ({
      ...board, values: board.values.slice(0, through + 1), color: palette[rank] ?? palette[0],
      opacity: focused && focused !== board.code ? .23 : 1, emphasized: focused === board.code,
      hidden: Boolean(chart.selected && board.code !== chart.selected),
    }));
    chart.lines = lines;
    const traced = lines.find(line => line.code === focused);
    const axisBoard = chart.selected && chart.selected === chart.axisCode ? traced : null;
    const minuteValues = traced?.values.map((_, slot) => minuteNetChange(traced.values, slot));
    const pinnedPrice = prices.read(chart.selected, report?.date ?? window.LATEST_DATE);
    const boardPrice = traced?.code === chart.selected ? pinnedPrice : null;
    const priceThrough = through >= 0 ? through : boardPrice?.values?.findLastIndex(Boolean) ?? -1;
    chart.measurePrices = boardPrice?.values?.slice(0, priceThrough + 1);
    const lastFlow = traced ? lastVisibleSlot(traced.values, range) : -1;
    const priceOnly = Boolean(supplemental && lastFlow < 0);
    const geometry = drawSmall(chart.canvas, priceOnly ? [traced] : lines, {
      range, cursor: cursor == null ? null : through, decimals: 2, tickCount: 4, colors,
      amountOverlay: minuteValues, amountScale: minuteBarScale,
      amountColors: minuteFlowColors(style),
      axisSeries: (axisBoard ?? (supplemental ? traced : null))?.values,
      boardPrices: chart.measurePrices, previousClose: boardPrice?.previousClose, boardPriceShape: priceShape(), priceOnly,
    });
    chart.axisReset.hidden = !axisBoard;
    chart.axisReset.title = axisBoard ? '当前按' + axisBoard.name + '缩放，点击恢复纵轴' : '';
    chart.geometry = geometry;
    const at = chart.cursorSlot ?? (lastFlow >= 0 ? lastFlow : Math.min(priceThrough, range.end));
    renderBoardPrice(chart, boardPrice, geometry, at, traced?.name);
    paintCashflowAmountAxis(chart.axis, chart.marks, geometry);
    chart.updatePointer(geometry, priceThrough);
    if (!geometry) return;
    const width = chart.canvas.clientWidth;
    chart.ticks.replaceChildren(...flowTimeTicks(width, geometry, range).map(({ label, at }) => {
      const tick = element('span', label);
      tick.style.left = at + 'px';
      return tick;
    }));
    chart.marks.setAttribute('aria-hidden', String(compact.matches));
    const ends = [];
    for (const line of lines) {
      const buttons = chart.buttons.get(line.code);
      if (!buttons) continue;
      const last = lastVisibleSlot(line.values, range);
      const value = line.values[last];
      for (const button of [buttons.legend, buttons.mark]) {
        button.style.setProperty('--series-color', line.color);
        updateLineButton(button, line, value, chart.selected, focused);
      }
      buttons.mark.tabIndex = compact.matches ? -1 : 0;
      buttons.mark.style.display = last >= 0 ? '' : 'none';
      buttons.mark.classList.toggle('is-dimmed', Boolean(focused && focused !== line.code));
      if (last >= 0) ends.push({ last, y: geometry.baseY(value), line, mark: buttons.mark });
    }
    chart.empty.hidden = supplemental ? Boolean(geometry.labelAt || geometry.priceAt || boardPrice?.loading) :
      ends.length > 0 || !snapshot && !failed;
    chart.empty.textContent = supplemental ? '暂无该板块分时行情' : boards.length ? '该时段暂无分时记录' :
      chart.side.dataset.eastmoneySide === 'in' ? '暂无净流入板块' : '暂无净流出板块';
    ends.sort((a, b) => a.y - b.y);
    const gap = flowRankGap(geometry.top + 7, geometry.bottom - 7, ends.length);
    chart.marks.style.setProperty('--rank-step', gap + 'px');
    let nextY = geometry.top + 7;
    const context = chart.canvas.getContext('2d');
    context.save();
    for (const [index, { last, y: baseY, line, mark }] of ends.entries()) {
      const labelY = Math.min(Math.max(nextY, baseY), geometry.bottom - 7 - gap * (ends.length - index - 1));
      const y = geometry.y(line.values[last]);
      const inside = y >= geometry.top && y <= geometry.bottom;
      const x = slotX(width, last, range, geometry);
      nextY = labelY + gap;
      if (inside && !line.hidden && !chart.measurePrices?.[last]) {
        context.globalAlpha = focused && focused !== line.code ? .23 : .84;
        context.fillStyle = line.color;
        context.beginPath();
        context.arc(x, y, 2, 0, Math.PI * 2);
        context.fill();
      }
      mark.style.top = labelY + 'px';
    }
    context.restore();
    renderCashflowObservation(chart.side, traced, at, minuteValues?.[at]);
    if (restoreFocus?.getClientRects().length && restoreFocus.tabIndex >= 0) restoreFocus.focus({ preventScroll: true });
  }

  function render() {
    if (panel.hidden || document.hidden) return;
    const report = replaySnapshot ?? snapshot;
    const end = report?.end ?? -1;
    const through = Math.min(cursor ?? end, end);
    const timeLabel = through >= 0 ? minuteLabel(through) : '—';
    const newest = snapshot ? minuteLabel(snapshot.end) : '';
    const delay = snapshot ? eastmoneyDelayMinutes(snapshot.date, newest) : null;
    const stale = failed || snapshot?.stale;
    const note = snapshot ?
      [replaySnapshot ? '按所选板块分类的最新榜单回放' : '', stale ? '更新暂缺，显示最近有效数据' : '',
        snapshot.partial ? '部分板块或分钟数据暂缺，排名可能变化' : ''].filter(Boolean).join(' · ') :
      failed ? '暂未取得东方财富分时数据' : '正在读取东方财富分时数据';
    if (status.textContent !== note) status.textContent = note;
    info.hidden = !note;
    const phase = snapshot?.partial ? '部分数据' : request ? '上轮' : stale ? '最近可用' : '更新至';
    updated.textContent = snapshot ? snapshot.date.slice(5) + ' · ' + phase + newest +
      (delay > 0 ? ' · 延迟 ' + delay + ' 分钟' : '') : failed ? '数据暂缺' : '读取中…';
    updated.title = delay > 0 ? '延迟按已开盘的交易分钟计算' : '';
    if (updated instanceof HTMLTimeElement) updated.dateTime = snapshot ? snapshot.date + 'T' + newest + ':00+08:00' : '';
    minute.disabled = end < 1;
    minute.max = Math.max(end, 0);
    minute.value = Math.max(through, 0);
    minute.setAttribute('aria-valuetext', timeLabel);
    time.textContent = timeLabel;
    timeline.dataset.observing = through < 0 ? '' : through < midday ? 'morning' : 'afternoon';
    timeline.style.setProperty('--replay-inset', percent(.5 / MINUTES));
    timeline.style.setProperty('--tdx-available-span', percent(end / MINUTES));
    timeline.style.setProperty('--tdx-progress', percent(through / fullSession.end));
    timeline.style.setProperty('--tdx-morning-progress', percent(through / midday));
    timeline.style.setProperty('--tdx-afternoon-progress', percent((through - midday) / (fullSession.end - midday)));
    const playbackLabel = playing ? '暂停' : '播放';
    play.disabled = !report || report.count < 2;
    play.title = playbackLabel;
    play.setAttribute('aria-label', playbackLabel);
    play.classList.toggle('is-playing', Boolean(playing));
    playLabel.textContent = playbackLabel;
    latest.disabled = cursor == null;
    for (const chart of charts) renderChart(chart, report?.ranked[chart.side.dataset.eastmoneySide] ?? [], through, report);
    renderRanking(report, through);
  }

  function queueRender() {
    frame ??= requestAnimationFrame(() => {
      frame = null;
      render();
    });
  }

  function updateRequest(controller) {
    request = controller;
    refreshButton.setAttribute('aria-disabled', String(Boolean(controller)));
    refreshButton.textContent = controller ? '刷新中…' : '刷新数据';
    queueRender();
  }

  function displayReport(data, supplemental = false) {
    if (snapshot && data.date > snapshot.date) {
      viewport.clearMeasurement();
      stopReplay();
      replaySnapshot = null;
      cursor = null;
      clearHovers();
    }
    const prior = snapshot;
    snapshot = mergeReports(snapshot, data);
    const retained = data.date < snapshot.date || data.end < snapshot.end || (data.partial && !snapshot.partial);
    if (!supplemental) failed = data.stale || retained;
    if (!snapshot.stale && !data.refreshing && !retained && (snapshot !== prior || recentReports.get(pool) !== snapshot))
      cacheReport(pool, snapshot);
    render();
  }

  async function refresh(manual = false) {
    if (panel.hidden || document.hidden || request) return;
    clearTimeout(nextPoll);
    if (!manual && offDayUntil > Date.now()) {
      nextPoll = setTimeout(refresh, offDayUntil - Date.now());
      return;
    }
    const controller = new AbortController();
    updateRequest(controller);
    const requestedPool = pool;
    let direct;
    const previousBackendAt = backendAt;
    const warmup = new AbortController();
    const clock = shanghaiClock();
    const time = clock.slice(11, 16);
    const preferClose = !manual && time >= '15:30';
    let first = window._cashflowFirstFlow;
    window._cashflowFirstFlow = null;
    if (first && (snapshot || manual || first.signal.aborted ||
        shanghaiClock(first.started).slice(0, 10) !== clock.slice(0, 10) ||
        (shanghaiClock(first.started).slice(11, 16) < '09:31' && time >= '09:31'))) {
      first.controller.abort();
      first = null;
    }
    function acceptBackend(data) {
      if (controller.signal.aborted || request !== controller) return;
      if (!direct || data.date === direct.date && !data.stale) displayReport(data, Boolean(direct));
    }
    async function fetchBackend(signal, progress) {
      signal.throwIfAborted();
      backendAt = Date.now();
      return readBackend(requestedPool, signal, progress, fetch, { first, manual });
    }
    const early = (!snapshot || preferClose) && (async () => {
      const signal = AbortSignal.any([controller.signal, warmup.signal]);
      if (!first && !preferClose && window.CashflowApp && time >= '09:31') await waitForRetry(250, signal);
      const data = await fetchBackend(signal, acceptBackend);
      if (!direct) acceptBackend(data);
      return data;
    })().catch(() => null);
    try {
      // A complete close can spare a direct ranking read and up to 30 curve requests.
      // On a slow, missing or incomplete reply keep the independent direct fallback.
      if (preferClose) {
        const close = await Promise.race([early, waitForRetry(800, controller.signal)]);
        if (close && !close.partial && !close.stale && close.end === MINUTES - 1) return;
      }
      try {
        const app = window.CashflowApp;
        const rows = app?.recordsByDate[app.availableDatesList[0]] ??
          (shanghaiClock().slice(11, 16) >= '09:31' && window._cashflowLatestDay ? await Promise.race([
            window._cashflowLatestDay, waitForRetry(600, controller.signal),
          ]) : null) ?? [];
        const codes = eastmoneyPoolCodes(rows, requestedPool);
        direct = parseEastmoneyLive(await readEastmoneyLive({
          pool: requestedPool, codes, signal: controller.signal, force: manual,
          onProgress: snapshot ? undefined : partial => {
            if (snapshot || request !== controller || panel.hidden || document.hidden || requestedPool !== pool) return;
            displayReport({ ...parseEastmoneyLive(partial), refreshing: true });
          },
        }));
        controller.signal.throwIfAborted();
        displayReport(direct);
      } catch {
        controller.signal.throwIfAborted();
      }
      if (!direct || direct.partial && (manual || Date.now() - previousBackendAt >= backendRefreshMs)) {
        const fast = early ? await early : null;
        controller.signal.throwIfAborted();
        // A completed early request owns this cycle, including cooldown and timeout responses.
        const data = early ? fast : await fetchBackend(controller.signal);
        controller.signal.throwIfAborted();
        if (!data) throw new Error('Eastmoney flow unavailable');
        if (!fast || direct) acceptBackend(data);
      }
    } catch {
      if (!controller.signal.aborted && !direct) failed = true;
    } finally {
      warmup.abort();
      if (request === controller) {
        updateRequest(null);
        if (!panel.hidden && !document.hidden) {
          const interval = direct ? eastmoneyLiveTtlMs : backendRefreshMs;
          const delay = eastmoneyPollDelay(interval, snapshot);
          const scheduled = setTimeout(refresh, delay);
          nextPoll = scheduled;
          if (!direct && delay === interval && snapshot?.date < shanghaiClock().slice(0, 10)) {
            void readMarketSchedule(new URL('/market/data/', location.origin)).then(schedule => {
              if (nextPoll !== scheduled || request || document.hidden || panel.hidden ||
                  schedule?.phase !== 'closed' || schedule.nextAt <= Date.now()) return;
              offDayUntil = schedule.nextAt + 2000;
              clearTimeout(nextPoll);
              nextPoll = setTimeout(refresh, offDayUntil - Date.now());
            });
          }
          queueRender();
        }
      }
    }
  }

  function restoreSavedReport() {
    if (snapshot) return;
    const requested = pool;
    void readSavedReport(requested).then(data => {
      if (!data || snapshot || pool !== requested || panel.hidden || document.hidden) return;
      snapshot = data;
      queueRender();
    });
  }

  function visibilityChanged() {
    if (panel.hidden || document.hidden) {
      if (panel.hidden) {
        memberRequest++;
        membersStatus.textContent = '';
      }
      viewport.suspend();
      visiblePrices?.disconnect();
      prices.clear();
      displayedRanking = null;
      clearTimeout(nextPoll);
      stopReplay();
      request?.abort();
      updateRequest(null);
    } else {
      restoreSavedReport();
      queueRender();
      void refresh();
    }
  }

  function clearHovers() {
    for (const chart of charts) {
      chart.hoverCode = null;
      chart.cursorSlot = null;
    }
  }

  function selectScope(scope) {
    if (scope === pool || !Object.hasOwn(eastmoneyPoolTypes, scope)) return;
    memberRequest++;
    membersStatus.textContent = '';
    viewport.clearMeasurement();
    clearTimeout(nextPoll);
    request?.abort();
    updateRequest(null);
    stopReplay();
    pool = scope;
    snapshot = cachedReport(pool);
    restoreSavedReport();
    replaySnapshot = null;
    cursor = null;
    failed = false;
    backendAt = offDayUntil = 0;
    visiblePrices?.disconnect();
    prices.clear();
    displayedRanking = null;
    clearHovers();
    for (const chart of charts) {
      chart.selected = null;
      chart.tableBoard = null;
      chart.axisCode = null;
    }
    for (const button of scopes) button.setAttribute('aria-pressed', String(button.value === pool));
    queueRender();
    void refresh();
  }

  function syncLegacyScope() {
    panel.dispatchEvent(new CustomEvent('eastmoney-select-scope', { detail: eastmoneyPoolTypes[pool] }));
  }
  for (const button of scopes) button.addEventListener('click', () => {
    selectScope(button.value);
    syncLegacyScope();
  });
  panel.addEventListener('eastmoney-scope-changed', event => {
    selectScope(scopes.find(button => eastmoneyPoolTypes[button.value] === event.detail)?.value);
  });
  function selectBoard({ code, name, amount, direction }, scrollToChart = true) {
    if (!/^BK\d{4}$/.test(code)) return;
    viewport.clearMeasurement();
    const data = (replaySnapshot ?? snapshot)?.boards.find(board => board.code === code);
    const net = data?.netIn ?? amount;
    const chart = charts.find(item => item.buttons.has(code)) ??
      charts[(Number.isFinite(net) ? net < 0 : direction === 'bottom') ? 1 : 0];
    chart.tableBoard = { code, name, values: [] };
    chart.selected = code;
    chart.hoverCode = chart.cursorSlot = null;
    queueRender();
    if (scrollToChart) chart.side.scrollIntoView({ block: 'nearest' });
  }
  function selectRankedBoard(code, scrollToChart) {
    const report = replaySnapshot ?? snapshot;
    const board = report?.boards.find(item => item.code === code);
    if (board) selectBoard(board, scrollToChart);
  }
  async function openRankedMembers(code) {
    const app = window.CashflowApp;
    const { report, through } = displayedRanking ?? {};
    const board = report?.boards.find(item => item.code === code);
    if (!app || !board) return;
    const replay = Boolean(replaySnapshot) || through < report.end;
    const live = !replay && report.date === shanghaiClock().slice(0, 10);
    if (playing) { stopReplay(); queueRender(); }
    const token = ++memberRequest;
    membersStatus.textContent = '正在读取成分股 · ';
    try {
      const detail = await app.findIntradayMemberBoard(code, report.date, live);
      if (token !== memberRequest || panel.hidden) return;
      if (!detail) {
        membersStatus.textContent = '该板块暂无已发布的成分股 · ';
        return;
      }
      membersStatus.textContent = '';
      if (!app.modalData) app.openModal(detail.board, (board.values[through] ?? board.netIn) < 0 ? 'bottom' : 'top',
        detail.date, { code, date: report.date, minute: minuteLabel(through), live, replay });
    } catch {
      if (token === memberRequest && !panel.hidden) membersStatus.textContent = '成分股加载失败，请重试 · ';
    }
  }
  panel.addEventListener('eastmoney-select-board', event => selectBoard(event.detail));
  bindCashflowBoardKeys(rankingRows, '[data-eastmoney-intraday-board]',
    button => selectRankedBoard(button.dataset.eastmoneyIntradayBoard, false));
  ranking.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { eastmoneyLiveSort: key, eastmoneyIntradayBoard: code, eastmoneyIntradayMembers: members } = button.dataset;
    if (key) {
      const order = rankingSort.key === key ? -rankingSort.order : -1;
      rankingSort = { key, order };
      rankingRows.closest('.tdx-flow-scroll').scrollTop = 0;
      queueRender();
    } else if (code) {
      selectRankedBoard(code);
    } else if (members) {
      void openRankedMembers(members);
    }
  });
  window.addEventListener('cashflow-ready', () => {
    syncLegacyScope();
    for (const button of rankingRows.querySelectorAll('[data-eastmoney-intraday-members]')) button.disabled = false;
  }, { once: true });
  refreshButton.addEventListener('click', () => void refresh(true));
  minute.addEventListener('input', () => {
    if (!snapshot) return;
    viewport.clearMeasurement();
    stopReplay();
    clearHovers();
    replaySnapshot ??= snapshot;
    cursor = Number(minute.value);
    queueRender();
  });
  latest.addEventListener('click', () => {
    viewport.clearMeasurement();
    stopReplay();
    clearHovers();
    replaySnapshot = null;
    cursor = null;
    queueRender();
  });
  play.addEventListener('click', () => {
    if (!snapshot) return;
    viewport.clearMeasurement();
    if (playing) stopReplay();
    else {
      clearHovers();
      replaySnapshot ??= snapshot;
      if (cursor == null || cursor >= replaySnapshot.end) cursor = replaySnapshot.first;
      playing = setInterval(() => {
        if (++cursor >= replaySnapshot.end) stopReplay();
        queueRender();
      }, 300);
    }
    queueRender();
  });
  for (const chart of charts) {
    const selectLine = (code, toggle = false) => {
      viewport.clearMeasurement();
      chart.tableBoard = null;
      chart.selected = toggle && chart.selected === code ? null : code;
      queueRender();
    };
    const showHover = code => {
      if (chart.hoverCode === code) return;
      chart.hoverCode = code;
      queueRender();
    };
    for (const group of [chart.marks, chart.legend]) {
      bindCashflowBoardKeys(group, '[data-eastmoney-line]', button => selectLine(button.dataset.eastmoneyLine));
      group.addEventListener('click', event => {
        const code = event.target.closest('[data-eastmoney-line]')?.dataset.eastmoneyLine;
        if (code) selectLine(code, true);
      });
      group.addEventListener('pointerover', event => {
        const code = event.target.closest('[data-eastmoney-line]')?.dataset.eastmoneyLine;
        if (code && event.pointerType === 'mouse') showHover(code);
      });
      group.addEventListener('pointerleave', () => showHover(null));
      group.addEventListener('focusin', event => {
        const code = event.target.dataset.eastmoneyLine;
        if (code && event.target.matches(':focus-visible')) showHover(code);
      });
      group.addEventListener('focusout', () => showHover(null));
      group.addEventListener('dblclick', event => {
        const code = event.target.closest('[data-eastmoney-line]')?.dataset.eastmoneyLine;
        if (!code) return;
        chart.tableBoard = null;
        chart.axisCode = chart.axisCode === code ? null : code;
        chart.selected = code;
        queueRender();
      });
    }
    chart.axisReset.addEventListener('click', () => {
      viewport.clearMeasurement();
      chart.axisCode = null;
      queueRender();
    });
    chart.tableReset.addEventListener('click', () => {
      viewport.clearMeasurement();
      chart.tableBoard = chart.selected = null;
      queueRender();
    });
    chart.updatePointer = viewport.bind(chart.canvas, {
      readTrace(point) {
        const selected = chart.lines.find(line => line.code === chart.selected);
        return selected ? { ...selected, prices: chart.measurePrices } : lineAtPointer(chart.lines, chart.geometry, point);
      },
      onHover(point) {
        const next = point?.slot ?? null;
        if (chart.cursorSlot === next) return;
        chart.cursorSlot = next;
        if (chart.selected || chart.hoverCode) queueRender();
      },
      onSelect(point) {
        const line = lineAtPointer(chart.lines.filter(line => !line.hidden), chart.geometry, point);
        if (!line) return false;
        chart.selected = line.code;
        queueRender();
        return true;
      },
    });
  }
  const resizeFlow = new ResizeObserver(queueRender);
  resizeFlow.observe(root);
  for (const { canvas } of charts) resizeFlow.observe(canvas);
  new MutationObserver(visibilityChanged).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(queueRender).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('visibilitychange', visibilityChanged);
  intraday.hidden = false;
  visibilityChanged();
}

if (typeof document !== 'undefined') {
  const root = document.querySelector('[data-eastmoney-live]');
  if (root) start(root);
}
