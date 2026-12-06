import { drawSmall, slotAt, slotX } from './charts.mjs';
import { MINUTES, minuteLabel } from './session.mjs';

const seriesColors = {
  dark: ['#ed9b9b', '#81b6ee', '#d6b76e', '#7dc5ad', '#bd9be5', '#e5a883', '#69c6d1', '#acb4ed', '#db9abd', '#aec77c', '#e6c09f', '#8ba4ce', '#71bdb8'],
  light: ['#a9454e', '#2d69ac', '#86640e', '#23795c', '#7650a8', '#ab612c', '#127884', '#525da8', '#96496e', '#547322', '#87603e', '#466393', '#26736d'],
};
const units = { amount: '亿', turnover: '%', cap: '‰' };
const amountUnit = '亿元';
const chartLabels = { amount: '净额', turnover: '占成交', cap: '占市值' };
const metricLabels = { main: '主力', active: '主买', combined: '综合' };
const columns = ['main', 'active', 'combined', 'turnover', 'cap'];
const averageNet = (main, active) => Number.isFinite(main) && Number.isFinite(active) ? main / 2 + active / 2 : null;

export function rankMembers(members, metric) {
  const valid = members.flatMap(([code, main, active]) => {
    const value = { main, active, combined: averageNet(main, active) }[metric];
    return Number.isFinite(value) ? [{ code, value }] : [];
  });
  // The legacy detail shows the full available sample in either order below ten members.
  const limit = valid.length >= 10 ? 5 : valid.length;
  const sorted = order => valid.toSorted((a, b) =>
    (a.value - b.value) * order || a.code.localeCompare(b.code)).slice(0, limit);
  return { size: valid.length, top: sorted(-1), bottom: sorted(1) };
}

function observation(values, slot, window) {
  const current = values?.[slot];
  if (!Number.isFinite(current)) return null;
  if (window === 'total') return current;
  const previous = values?.[slot - 1];
  return slot !== MINUTES / 2 && Number.isFinite(previous) ? current - previous : null;
}

export function flowValues(board, slot, metric, window) {
  const main = observation(board.main, slot, window);
  const active = observation(board.active, slot, window);
  const hasPair = board.paired?.[slot] === true && (window === 'total' || board.paired?.[slot - 1] === true);
  const combined = hasPair ? averageNet(main, active) : null;
  const net = { main, active, combined }[metric];
  const amounts = metric === 'active' ? board.activeAmount : board.mainAmount;
  const turnover = observation(amounts ?? board.amount, slot, window);
  return {
    amount: net == null ? null : net / 1e8,
    turnover: net != null && turnover > 0 ? net / turnover * 100 : null,
    cap: net != null && board.priorCap > 0 ? net / board.priorCap * 1000 : null,
    main: main == null ? null : main / 1e8,
    active: active == null ? null : active / 1e8,
    combined: combined == null ? null : combined / 1e8,
  };
}

export function sortFlows(rows, key, order) {
  return [...rows].sort((left, right) => {
    const a = left.values[key], b = right.values[key];
    if (Number.isFinite(a) && Number.isFinite(b) && a !== b) return (a - b) * order;
    if (Number.isFinite(a) !== Number.isFinite(b)) return Number.isFinite(a) ? -1 : 1;
    return left.board.code.localeCompare(right.board.code);
  });
}

function nextSortOrder(sort, key) {
  if (sort?.key !== key) return -1;
  return sort.order < 0 ? 1 : 0;
}

export function rankFlows(rows, key) {
  const valid = rows.filter(row => Number.isFinite(row.values[key]));
  return {
    in: sortFlows(valid.filter(row => row.values[key] > 0), key, -1).slice(0, 10),
    out: sortFlows(valid.filter(row => row.values[key] < 0), key, 1).slice(0, 10),
  };
}

export function placeFlowMarks(points, top, bottom) {
  const marks = points.map(point => ({ ...point })).sort((a, b) => a.y - b.y);
  const gap = Math.min(18, (bottom - top) / Math.max(1, marks.length - 1));
  let next = top;
  for (const mark of marks) {
    mark.labelY = Math.max(next, mark.y);
    next = mark.labelY + gap;
  }
  next = bottom;
  for (const mark of marks.toReversed()) {
    mark.labelY = Math.max(top, Math.min(next, mark.labelY));
    next = mark.labelY - gap;
  }
  return marks;
}

export function flowTimeTicks(width, range, bounds) {
  const x = slot => slotX(width, slot, range, bounds);
  const first = { label: minuteLabel(range.start), at: x(range.start) };
  if (range.start === range.end) return [first];

  const labels = [first, { label: minuteLabel(range.end), at: x(range.end) }];
  const midday = MINUTES / 2 - .5;
  const limit = bounds.right - bounds.left > 400 ? 5 : 4;
  for (const slot of [midday, 59, 179, 29, 89, 149, 209]) {
    if (labels.length === limit) break;
    if (slot <= range.start || slot >= range.end) continue;
    const label = slot === midday ? '11:30 / 13:01' : minuteLabel(slot);
    const at = x(slot);
    if (labels.every(tick => Math.abs(tick.at - at) >= (tick.label.length + label.length) * 3.3 + 10)) {
      labels.push({ label, at });
    }
  }
  return labels.sort((a, b) => a.at - b.at);
}

const element = (tag, label) => Object.assign(document.createElement(tag), { textContent: label });
const display = (value, digits = 2) => {
  if (!Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return (rounded > 0 ? '+' : '') + rounded.toFixed(digits);
};
const tone = value => value > 0 ? 'in' : value < 0 ? 'out' : '';
const digitsFor = key => key === 'cap' ? 3 : 2;

async function readMetric(metric, pool, params, signal) {
  const url = new URL('/market/data/metric-tdx-' + metric + '.json', location.origin);
  url.searchParams.set('pool', pool);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

const flowFields = ['main', 'active', 'mainAmount', 'activeAmount', 'paired'];
const maxMinuteRequests = 4;
const backendRefreshMs = 2 * 60_000;
const olderFlow = (data, saved) => data.date < saved.date || data.date === saved.date &&
  (data.observedAt ?? '') < (saved.observedAt ?? '');

export function cashflowMinuteChanges(snapshot, index) {
  if (index.date !== snapshot.date || !Array.isArray(index.versions) || !Array.isArray(snapshot.versions) ||
      snapshot.versions.some((version, slot) => version && !index.versions[slot])) return null;
  return index.versions.flatMap((version, slot) => version && version !== snapshot.versions[slot] ? [slot] : []);
}

export function mergeCashflowMinutes(snapshot, index, packets) {
  const byCode = new Map(snapshot.boards.map(board => [board.code, board]));
  for (const { slot, rows } of packets) {
    for (const [code, name, priorCap, ...values] of rows) {
      let board = byCode.get(code);
      if (!board) {
        board = { code, name, priorCap, ...Object.fromEntries(flowFields.map(field => [field, Array(MINUTES).fill(null)])) };
        byCode.set(code, board);
      }
      flowFields.forEach((field, column) => { board[field][slot] = values[column]; });
    }
  }
  return { ...snapshot, ...index, boards: [...byCode.values()] };
}

async function syncCashflow(scope, saved, signal) {
  const valid = data => data?.basis === 'total-net' && data.scope === scope;
  if (saved && Array.isArray(saved.versions)) {
    const index = await readMetric('flow-index', scope, {}, signal);
    if (!valid(index)) throw new Error('Unexpected funds flow index');
    if (olderFlow(index, saved)) return saved;
    const slots = cashflowMinuteChanges(saved, index);
    if (slots && slots.length <= maxMinuteRequests) {
      try {
        const packets = await Promise.all(slots.map(async slot => {
          const version = index.versions[slot];
          const packet = await readMetric('flow-minute', scope, { date: index.date, slot, version }, signal);
          if (!valid(packet) || packet.date !== index.date || packet.slot !== slot || packet.version !== version ||
              !Array.isArray(packet.rows) || packet.rows.some(row => !Array.isArray(row) || row.length !== 8)) {
            throw new Error('Unexpected funds flow minute');
          }
          return packet;
        }));
        signal.throwIfAborted();
        if (!slots.length && Object.entries(index).every(([key, value]) => key === 'versions' || saved[key] === value)) return saved;
        return mergeCashflowMinutes(saved, index, packets);
      } catch {
        signal.throwIfAborted();
        // An index can be superseded during a correction. Read the current snapshot once.
      }
    }
  }
  const data = await readMetric('flow', scope, {}, signal);
  if (!valid(data) || !Array.isArray(data.boards) || saved && olderFlow(data, saved)) {
    throw new Error('Unexpected funds flow snapshot');
  }
  return data;
}

function openCashflowCache() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('onechart-tdx-flow', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('latest');
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(new Error('Cashflow cache unavailable'));
  }).catch(() => null);
}

async function cachedCashflow(database, scope) {
  const db = await database;
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const request = db.transaction('latest').objectStore('latest').get(scope);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(() => null);
}

async function saveCashflow(database, snapshot) {
  const db = await database;
  if (!db || !Array.isArray(snapshot.versions) || !snapshot.observedAt) return;
  try {
    const store = db.transaction('latest', 'readwrite').objectStore('latest');
    const read = store.get(snapshot.scope);
    read.onsuccess = () => {
      if (!read.result || read.result.observedAt <= snapshot.observedAt) store.put(snapshot, snapshot.scope);
    };
  } catch {
    // Storage may be unavailable; the in-memory series can still resume.
  }
}

function start() {
  const panel = document.querySelector('#cashflow-tdx');
  const eastmoney = document.querySelector('#cashflow-eastmoney');
  const eastmoneySearch = document.querySelector('#cashflow-eastmoney-search');
  const nav = document.querySelector('.cashflow-source-tabs');
  const [tdx, dc] = nav.querySelectorAll('button');
  const get = key => panel.querySelector('[data-tdx-' + key + ']');
  const sessionDate = document.querySelector('[data-tdx-session-date]');
  const optionButtons = [...panel.querySelectorAll('[data-tdx-option]')];
  const refreshButton = get('refresh');
  const minute = panel.querySelector('input[type="range"]');
  const play = get('play'), latest = get('latest'), status = get('status'), table = get('rows');
  const rankingScroll = table.closest('.tdx-flow-scroll');
  const playLabel = get('play-label'), timeline = get('timeline'), timelineTime = get('time');
  const afternoon = timeline.querySelector('[data-tdx-session="afternoon"]');
  const updated = get('updated'), coverage = get('coverage'), observationDetails = get('observation');
  const updateDetails = updated.closest('details');
  const charts = [...panel.querySelectorAll('[data-tdx-side]')].map(side => ({
    side, canvas: side.querySelector('canvas'), legend: side.querySelector('[data-tdx-legend]'),
    marks: side.querySelector('[data-tdx-marks]'), lines: [], colors: new Map(), markButtons: new Map(),
  }));
  const compactLabels = matchMedia('(max-width: 700px)');
  const dialog = panel.querySelector('dialog');
  const sorting = [...panel.querySelectorAll('[data-tdx-sort]')].map(button => {
    const label = button.textContent;
    const icon = element('span', '↕');
    icon.className = 'tdx-sort-icon';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    return { button, label, icon, key: button.dataset.tdxSort };
  });
  const options = { scope: 'industry-two', metric: 'main', window: 'total', unit: 'amount' };
  let snapshot, request, memberRequest, nextPoll, database, failed = false, publishedDate = '';
  const recent = new Map();
  let slot = null, playback = null, selectedBoard, tableSort = null;
  let memberData, memberMetric, memberDirection;

  function stop() {
    clearInterval(playback);
    playback = null;
  }

  function drawChart(chart) {
    const { side, canvas, legend, marks, markButtons, lines, through, range } = chart;
    const key = options.unit;
    const selectedId = selectedBoard?.side === side.dataset.tdxSide ? selectedBoard.id : null;
    const focused = chart.hover?.id ?? selectedId;
    const hasFocus = lines.some(line => line.id === focused);
    const palette = getComputedStyle(panel);
    const colors = { grid: palette.getPropertyValue('--oc-line').trim(), zero: palette.getPropertyValue('--oc-muted').trim() };
    const geometry = drawSmall(canvas, lines.map(line => ({
      ...line, emphasized: line.id === focused,
      opacity: hasFocus && line.id !== focused ? .23 : 1,
    })), { range, cursor: slot == null ? null : through, decimals: digitsFor(key), tickCount: 4, colors });
    chart.geometry = geometry;
    const axis = side.querySelector('[data-tdx-axis]');
    const ticks = side.querySelector('[data-tdx-ticks]');
    marks.hidden = !geometry;
    marks.setAttribute('aria-hidden', String(compactLabels.matches));
    axis.replaceChildren();
    ticks.replaceChildren();
    if (geometry) {
      for (const { label, at } of geometry.axisTicks) {
        const tick = element('span', String(Number(label)));
        tick.style.top = at + 'px';
        axis.append(tick);
      }
      for (const { label, at } of range ? flowTimeTicks(canvas.clientWidth, range, geometry) : []) {
        const tick = element('span', label);
        tick.style.left = at + 'px';
        ticks.append(tick);
      }
      if (lines.length) {
        const x = slotX(canvas.clientWidth, through, range, geometry);
        const context = canvas.getContext('2d');
        const ends = placeFlowMarks(lines.map(line => ({ ...line, y: geometry.y(line.values[through]) })),
          geometry.top + 7, geometry.bottom - 7);
        context.save();
        for (const { id, color, y, labelY } of ends) {
          const dimmed = hasFocus && id !== focused;
          context.globalAlpha = dimmed ? .23 : .84;
          context.strokeStyle = context.fillStyle = color;
          context.lineWidth = 1;
          context.beginPath();
          context.moveTo(x + 2, y);
          context.lineTo(x + 11, labelY);
          context.stroke();
          context.beginPath();
          context.arc(x, y, id === focused ? 3 : 2, 0, Math.PI * 2);
          context.fill();
          const label = markButtons.get(id);
          label.classList.toggle('is-dimmed', dimmed);
          label.classList.toggle('is-focused', id === focused);
          label.setAttribute('aria-pressed', String(id === selectedId));
          label.tabIndex = compactLabels.matches ? -1 : 0;
          label.style.left = x + 11 + 'px';
          label.style.top = labelY + 'px';
        }
        context.restore();
      }
    }

    for (const button of legend.querySelectorAll('button')) {
      const id = button.dataset.tdxLine;
      button.setAttribute('aria-pressed', String(id === selectedId));
      button.classList.toggle('is-focused', id === focused);
    }
    const traced = lines.find(line => line.id === focused);
    const at = chart.hover?.slot ?? through;
    const tracedValue = traced?.values[at];
    side.querySelector('[data-tdx-readout]').textContent = traced && Number.isFinite(tracedValue) ?
      traced.name + ' · ' + minuteLabel(at) + ' · ' + display(tracedValue, digitsFor(key)) + units[key] : '';
  }

  function showHover(chart, hover) {
    if (chart.hover?.id === hover?.id && chart.hover?.slot === hover?.slot) return;
    chart.hover = hover;
    drawChart(chart);
  }

  function renderChart(chart, visible, through, range) {
    const { side, legend, marks, markButtons } = chart;
    const key = options.unit;
    const palette = seriesColors[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
    const active = document.activeElement?.dataset ?? {};
    const ids = new Set(visible.map(({ board }) => board.code));
    // Preserve the color of any line that stays in the visible ranking as the time cursor moves.
    for (const id of chart.colors.keys()) if (!ids.has(id)) chart.colors.delete(id);
    const usedColors = new Set(chart.colors.values());
    chart.lines = visible.map(({ board }, index) => {
      if (!chart.colors.has(board.code)) {
        const color = palette.findIndex((_, i) => !usedColors.has(i));
        chart.colors.set(board.code, color);
        usedColors.add(color);
      }
      return { id: board.code, name: board.name, rank: index + 1, color: palette[chart.colors.get(board.code)],
        values: Array.from({ length: through + 1 }, (_, n) => flowValues(board, n, options.metric, options.window)[key]) };
    });
    chart.through = through;
    chart.range = range;
    if (chart.hover && !ids.has(chart.hover.id)) chart.hover = null;
    for (const label of side.querySelectorAll('[data-tdx-denomination]')) {
      label.textContent = chartLabels[key] + '（' + units[key] + '）';
    }
    side.querySelector('[data-tdx-empty]').hidden = visible.length > 0;
    const orderedKeys = [...legend.children].map(item => item.firstElementChild.dataset.tdxLine);
    if (orderedKeys.join(',') !== [...ids].join(',')) {
      markButtons.clear();
      legend.replaceChildren(...chart.lines.map(line => {
        const item = element('li', '');
        const button = element('button', '');
        button.type = 'button';
        button.dataset.tdxLine = line.id;
        const name = element('span', line.name);
        name.className = 'tdx-trace-name';
        button.append(element('span', ''), name, element('span', ''));
        const label = button.cloneNode(true);
        delete label.dataset.tdxLine;
        label.dataset.tdxMark = line.id;
        markButtons.set(line.id, label);
        item.append(button);
        return item;
      }));
      marks.replaceChildren(...markButtons.values());
    }
    legend.style.setProperty('--legend-rows', Math.ceil(visible.length / 2));
    for (const [index, { values }] of visible.entries()) {
      const line = chart.lines[index];
      const button = legend.children[index].firstElementChild;
      const label = markButtons.get(line.id);
      const value = display(values[key], digitsFor(key));
      for (const item of [button, label]) {
        item.style.setProperty('--series-color', line.color);
        const [badge, name, amount] = item.children;
        badge.textContent = line.rank;
        name.title = line.name;
        name.textContent = line.name;
        amount.dataset.tone = tone(values[key]);
        amount.textContent = value;
        item.setAttribute('aria-label', line.rank + ' ' + line.name + ' ' + value + (key === 'amount' ? amountUnit : units[key]));
      }
    }
    drawChart(chart);
    const activeId = active.tdxMark ?? active.tdxLine;
    if (activeId) {
      const target = compactLabels.matches ?
        [...legend.querySelectorAll('button')].find(button => button.dataset.tdxLine === activeId) :
        markButtons.get(activeId);
      if (target && target !== document.activeElement) target.focus({ preventScroll: true });
    }
  }

  function renderTimeline(through, end, time) {
    minute.disabled = end < 1;
    minute.max = Math.max(end, 0);
    minute.value = Math.max(through, 0);
    minute.setAttribute('aria-valuetext', time);
    timelineTime.textContent = time;
    const sessionBreak = MINUTES / 2 - 0.5;
    const morningEnd = Math.min(end, sessionBreak);
    const hasAfternoon = end > sessionBreak;
    const percent = ratio => Math.max(0, Math.min(1, ratio)) * 100 + '%';
    afternoon.hidden = !hasAfternoon;
    timeline.dataset.observing = through < 0 ? '' : through < sessionBreak ? 'morning' : 'afternoon';
    // Match the first and last minute centers drawn by slotX on both charts.
    timeline.style.setProperty('--replay-inset', end > 0 ? percent(0.5 / (end + 1)) : '0%');
    timeline.style.setProperty('--tdx-progress', percent(through / Math.max(end, 1)));
    timeline.style.setProperty('--tdx-session-split', hasAfternoon ? percent(sessionBreak / end) : '100%');
    timeline.style.setProperty('--tdx-morning-progress', percent(through / Math.max(morningEnd, 1)));
    timeline.style.setProperty('--tdx-afternoon-progress', hasAfternoon ? percent((through - sessionBreak) / (end - sessionBreak)) : '0%');
  }

  function render() {
    sessionDate.hidden = panel.hidden || !snapshot?.date;
    if (snapshot?.date) {
      sessionDate.dateTime = snapshot.date;
      sessionDate.textContent = '交易日 ' + snapshot.date.slice(5);
    }
    const boards = snapshot?.boards ?? [];
    let end = -1;
    const observed = new Set();
    for (const board of boards) {
      for (let n = 0; n < MINUTES; n++) {
        if (Number.isFinite(board.main[n]) || Number.isFinite(board.active[n])) observed.add(n);
      }
    }
    for (const n of observed) end = Math.max(end, n);
    const through = Math.min(slot ?? end, end);
    const range = end < 0 ? undefined : { start: 0, end };
    const time = through >= 0 ? minuteLabel(through) : '—';
    const updatedThrough = end >= 0 ? '更新至' + minuteLabel(end) : '';
    renderTimeline(through, end, time);
    play.disabled = observed.size < 2;
    play.title = playback == null ? '播放' : '暂停';
    if (playLabel.textContent !== play.title) playLabel.textContent = play.title;
    play.setAttribute('aria-label', play.title);
    play.classList.toggle('is-playing', playback != null);
    latest.disabled = through < 0 || slot == null;
    const rows = boards.map(board => ({ board, values: flowValues(board, through, options.metric, options.window) }));
    const notices = [];
    let stamp = updatedThrough;
    let coverageText = '';
    let observationText = '';
    if (snapshot) {
      const count = rows.filter(row => Number.isFinite(row.values[options.unit])).length;
      if (!stamp) {
        if (snapshot.observedAt) stamp = '数据说明';
        notices.push('暂无通达信资金数据');
      }
      if (snapshot.observedAt) observationText = '取数' + snapshot.observedAt.slice(11, 16);
      if (snapshot.closed) observationText = observationText ? observationText + ' · 收盘' : '收盘';
      if (snapshot.persistFailed) notices.push('回放归档暂不可写');
      if (failed || snapshot.stale) notices.push('更新暂缺');
      const partial = count < snapshot.total || observed.size < end + 1 || snapshot.closed && observed.size < MINUTES;
      coverageText = (partial ? '部分覆盖 · ' : '') + '板块 ' + count + '/' + snapshot.total + ' · 分钟 ' + observed.size + '/' + MINUTES;
    } else {
      notices.push(request ? '正在读取通达信数据' : '暂无通达信资金数据');
    }
    const notice = notices.join(' · ');
    if (status.textContent !== notice) status.textContent = notice;
    if (updated.textContent !== stamp) updated.textContent = stamp;
    if (coverage.textContent !== coverageText) coverage.textContent = coverageText;
    if (observationDetails.textContent !== observationText) observationDetails.textContent = observationText;
    observationDetails.hidden = !observationText;
    updateDetails.hidden = !stamp;
    if (!stamp) updateDetails.open = false;
    for (const button of optionButtons) {
      button.setAttribute('aria-pressed', String(options[button.dataset.tdxOption] === button.value));
    }
    const ranked = rankFlows(rows, options.unit);
    if (selectedBoard && !ranked[selectedBoard.side].some(({ board }) => board.code === selectedBoard.id)) {
      selectedBoard = null;
    }
    for (const chart of charts) renderChart(chart, ranked[chart.side.dataset.tdxSide], through, range);

    const rankBy = tableSort?.key ?? options.metric;
    const rankOrder = tableSort?.order ?? -1;
    const metricName = metricLabels[options.metric];
    get('ranking-context').textContent = through < end ? '回放至' + time : updatedThrough;
    for (const { button, label, icon, key } of sorting) {
      const sorted = key === rankBy;
      const head = button.parentElement;
      if (sorted) head.setAttribute('aria-sort', rankOrder < 0 ? 'descending' : 'ascending');
      else head.removeAttribute('aria-sort');
      button.classList.toggle('is-explicit-sort', tableSort?.key === key);
      icon.textContent = sorted ? (rankOrder < 0 ? '▼' : '▲') : '↕';
      const name = key === 'turnover' || key === 'cap' ? metricName + label : label + '，单位' + amountUnit;
      const next = nextSortOrder(tableSort, key);
      const action = next < 0 ? '从大到小排序' : next > 0 ? '从小到大排序' : '恢复默认排序';
      button.setAttribute('aria-label', name + '，' + action);
    }
    const stockFocus = document.activeElement?.dataset?.tdxBoard;
    table.replaceChildren(...sortFlows(rows, rankBy, rankOrder).map(({ board, values }) => {
      const tr = element('tr', '');
      const name = element('th', '');
      name.scope = 'row';
      const button = element('button', '');
      button.type = 'button';
      button.dataset.tdxBoard = board.code;
      button.disabled = !snapshot.allowMembers;
      const code = element('span', board.code);
      code.className = 'tdx-board-code';
      button.append(element('span', board.name), code);
      name.append(button);
      tr.append(name, ...columns.map(key => {
        const cell = element('td', display(values[key], digitsFor(key)));
        cell.dataset.tone = tone(values[key]);
        return cell;
      }));
      return tr;
    }));
    if (stockFocus) table.querySelector('[data-tdx-board="' + CSS.escape(stockFocus) + '"]')?.focus({ preventScroll: true });
  }

  function scheduleRefresh() {
    clearTimeout(nextPoll);
    if (panel.hidden || document.hidden) return;
    const wait = snapshot?.nextCheckAt - Date.now();
    const delay = wait >= 0 ? Math.max(wait + 1500, 2000) : backendRefreshMs;
    nextPoll = setTimeout(refresh, Math.min(delay, 2_147_483_647));
  }

  function setRefreshRequest(controller) {
    request = controller;
    refreshButton.setAttribute('aria-disabled', String(Boolean(controller)));
    refreshButton.textContent = controller ? '刷新中…' : '刷新数据';
  }

  async function refresh(reset = false) {
    if (panel.hidden || document.hidden || request && !reset) return;
    clearTimeout(nextPoll);
    request?.abort();
    const scope = options.scope;
    if (reset) {
      stop();
      snapshot = recent.get(scope) ?? null;
      if (snapshot?.date < publishedDate) snapshot = null;
      selectedBoard = slot = null;
      for (const chart of charts) chart.hover = null;
    }
    const current = new AbortController();
    setRefreshRequest(current);
    database ??= openCashflowCache();
    const wasFailed = failed;
    let redraw = reset || !snapshot;
    if (redraw) render();
    try {
      const cached = snapshot ?? await cachedCashflow(database, scope);
      current.signal.throwIfAborted();
      if (!snapshot && cached?.basis === 'total-net' && cached.scope === scope && cached.date >= publishedDate) {
        snapshot = cached;
        render();
      }
      const data = await syncCashflow(scope, snapshot, current.signal);
      current.signal.throwIfAborted();
      if (data.date < publishedDate) throw new Error('Unexpected earlier trading date');
      if (snapshot && data.date !== snapshot.date) {
        stop();
        selectedBoard = slot = null;
        for (const chart of charts) chart.hover = null;
      }
      if (data !== snapshot) void saveCashflow(database, data);
      redraw ||= data !== snapshot;
      snapshot = data;
      publishedDate = data.date;
      recent.set(scope, data);
      failed = false;
    } catch {
      if (request === current) failed = true;
    } finally {
      if (request === current) {
        setRefreshRequest(null);
        if (redraw || failed !== wasFailed) render();
        scheduleRefresh();
      }
    }
  }

  function openTabs(showTdx) {
    panel.hidden = !showTdx;
    eastmoney.hidden = showTdx;
    eastmoneySearch.hidden = showTdx;
    sessionDate.hidden = !showTdx || !snapshot?.date;
    for (const [button, selected] of [[tdx, showTdx], [dc, !showTdx]]) {
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    if (showTdx) refresh();
    else {
      clearTimeout(nextPoll);
      request?.abort();
      setRefreshRequest(null);
      stop();
      for (const chart of charts) chart.hover = null;
    }
  }

  function renderMembers() {
    const rank = rankMembers(memberData.members, memberMetric);
    const limited = rank.size < 10;
    const label = metricLabels[memberMetric] + '净额';
    for (const button of dialog.querySelectorAll('[data-tdx-member-metric]')) {
      button.setAttribute('aria-pressed', String(button.dataset.tdxMemberMetric === memberMetric));
    }
    for (const button of dialog.querySelectorAll('[data-tdx-member-direction]')) {
      const direction = button.dataset.tdxMemberDirection;
      button.setAttribute('aria-pressed', String(direction === memberDirection));
      button.disabled = rank.size === 0;
      button.textContent = direction === 'top' ? (limited ? '降序' : '前五') : (limited ? '升序' : '后五');
    }
    const coverage = label + '有效样本 ' + rank.size + '/' + memberData.members.length + ' 只';
    get('member-status').textContent = memberData.date + ' · 当日最新快照 · ' + coverage +
      (rank.size === 0 ? ' · 暂无可排名数据' : limited ? ' · 样本不足十只，按实际样本显示' : '');
    get('member-value').textContent = label + '（亿）';
    get('member-list').hidden = rank.size === 0;
    get('members').replaceChildren(...rank[memberDirection].map(({ code, value }, index) => {
      const row = element('tr', '');
      const indexCell = element('td', String(index + 1));
      indexCell.className = 'tdx-member-rank';
      const security = element('th', code);
      security.scope = 'row';
      const amount = element('td', display(value / 1e8));
      amount.dataset.tone = tone(value);
      row.append(indexCell, security, amount);
      return row;
    }));
  }

  async function openMembers(board) {
    if (!snapshot?.allowMembers) return;
    const current = new AbortController();
    const memberStatus = get('member-status');
    memberRequest?.abort();
    memberRequest = current;
    memberData = null;
    memberMetric = options.metric;
    memberDirection = 'top';
    panel.querySelector('#cashflow-tdx-members-title').textContent = board.name + ' · 成分股';
    memberStatus.textContent = snapshot.date + ' · 正在读取通达信当日成员和资金';
    get('member-controls').hidden = true;
    get('member-list').hidden = true;
    get('members').replaceChildren();
    dialog.showModal();
    try {
      const result = await readMetric('members', board.code, { date: snapshot.date }, current.signal);
      if (result?.basis !== 'total-net') throw new Error('Unexpected member flow basis');
      if (!dialog.open || current.signal.aborted) return;
      memberData = result;
      renderMembers();
      get('member-controls').hidden = false;
    } catch {
      if (!current.signal.aborted) memberStatus.textContent = '暂未取得当日通达信成员或资金数据';
    }
  }

  nav.hidden = false;
  refreshButton.addEventListener('click', () => refresh());
  nav.addEventListener('click', event => {
    const target = event.target.closest('[role=tab]');
    if (target) openTabs(target === tdx);
  });
  nav.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const target = event.key === 'Home' ? tdx : event.key === 'End' ? dc : event.target === tdx ? dc : tdx;
    target.focus();
    openTabs(target === tdx);
  });
  updateDetails.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') updateDetails.open = true;
  });
  updateDetails.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') updateDetails.open = false;
  });
  updateDetails.addEventListener('keydown', event => {
    if (event.key === 'Escape') updateDetails.open = false;
  });
  minute.addEventListener('input', () => { stop(); slot = Number(minute.value); render(); });
  latest.addEventListener('click', () => { stop(); slot = null; render(); });
  play.addEventListener('click', () => {
    if (playback != null) stop();
    else {
      if (slot == null || slot >= Number(minute.max)) slot = 0;
      playback = setInterval(() => {
        if (++slot >= Number(minute.max)) stop();
        render();
      }, 300);
    }
    render();
  });

  for (const chart of charts) {
    const { legend, marks, canvas } = chart;
    for (const group of [legend, marks]) {
      group.addEventListener('pointerover', event => {
        const button = event.target.closest('button');
        if (event.pointerType === 'mouse' && button) showHover(chart, { id: button.dataset.tdxLine ?? button.dataset.tdxMark });
      });
      group.addEventListener('pointerout', event => {
        if (event.target.closest('button') !== event.relatedTarget?.closest?.('button')) showHover(chart, null);
      });
      group.addEventListener('focusin', event => {
        if (event.target.matches(':focus-visible')) showHover(chart, { id: event.target.dataset.tdxLine ?? event.target.dataset.tdxMark });
      });
      group.addEventListener('focusout', () => showHover(chart, null));
    }
    canvas.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch' || !chart.geometry || !chart.range) return;
      const bounds = canvas.getBoundingClientRect();
      const at = slotAt(canvas.clientWidth, event.clientX - bounds.left, chart.range, chart.geometry);
      const y = event.clientY - bounds.top;
      let closest;
      let distance = 11;
      for (const line of chart.lines) {
        const value = at == null ? null : line.values[at];
        if (!Number.isFinite(value)) continue;
        const delta = Math.abs(chart.geometry.y(value) - y);
        if (delta < distance) {
          closest = line;
          distance = delta;
        }
      }
      showHover(chart, closest ? { id: closest.id, slot: at } : null);
    });
    canvas.addEventListener('pointerleave', () => showHover(chart, null));
  }

  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const chosen = button.dataset;
    if (chosen.tdxMemberMetric && memberData) {
      memberMetric = chosen.tdxMemberMetric;
      renderMembers();
    } else if (chosen.tdxMemberDirection && memberData) {
      memberDirection = chosen.tdxMemberDirection;
      renderMembers();
    } else if (chosen.tdxOption && options[chosen.tdxOption] !== button.value) {
      options[chosen.tdxOption] = button.value;
      selectedBoard = null;
      if (chosen.tdxOption === 'metric') {
        tableSort = null;
        rankingScroll.scrollTop = 0;
      }
      if (chosen.tdxOption === 'scope') refresh(true);
      else render();
    } else if (chosen.tdxSort) {
      const order = nextSortOrder(tableSort, chosen.tdxSort);
      tableSort = order ? { key: chosen.tdxSort, order } : null;
      rankingScroll.scrollTop = 0;
      render();
    } else if (chosen.tdxLine || chosen.tdxMark) {
      const id = chosen.tdxLine ?? chosen.tdxMark;
      const side = button.closest('[data-tdx-side]').dataset.tdxSide;
      selectedBoard = selectedBoard?.id === id && selectedBoard.side === side ?
        null : { id, side };
      render();
    } else if (chosen.tdxBoard) {
      const board = snapshot?.boards.find(row => row.code === chosen.tdxBoard);
      if (board) openMembers(board);
    }
  });
  dialog.addEventListener('close', () => memberRequest?.abort());
  new ResizeObserver(() => { if (!panel.hidden) render(); }).observe(panel);
  new MutationObserver(() => { if (!panel.hidden) render(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(nextPoll);
      request?.abort();
      setRefreshRequest(null);
    } else refresh();
  });
}

if (typeof document !== 'undefined') start();
