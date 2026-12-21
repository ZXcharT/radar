import { formatChartValue as format } from './charts.mjs';
import { MINUTES, minuteLabel } from './session.mjs';

const storagePrefix = 'onechart.market-dashboard.annotations.v1.';
const annotationChange = 'onechart-annotations-change';
const choices = new Map([['up', '上穿'], ['down', '下破'], ['both', '双向'], [null, '关闭提醒']]);
const instruments = new Map();
const frames = new Map();
let restored = false;
let menu;
let opened;
let messages;

function annotations(symbol) {
  if (!instruments.has(symbol)) instruments.set(symbol, { lines: new Map(), average: null });
  return instruments.get(symbol);
}

function receiveAnnotation(key, value) {
  const match = /^([^:]+):([\w-]+)$/.exec(key.slice(storagePrefix.length));
  if (!match) return null;
  const [, encoded, id] = match;
  const symbol = decodeURIComponent(encoded);
  const record = annotations(symbol);
  const data = value == null ? null : JSON.parse(value);
  if (id === 'average') record.average = choices.has(data) ? data : null;
  else if (data === null) record.lines.delete(id);
  else if (Number.isFinite(data.price) && data.price > 0) {
    const anchor = data.anchor && /^\d{4}-\d{2}-\d{2}$/.test(data.anchor.date) && Number.isInteger(data.anchor.minute) &&
      data.anchor.minute >= 0 && data.anchor.minute < 1440 ? data.anchor : null;
    const line = record.lines.get(id) ?? { id };
    Object.assign(line, { price: data.price, anchor, alert: choices.has(data.alert) ? data.alert : null });
    record.lines.set(id, line);
  }
  return symbol;
}

function restoreAnnotations() {
  if (restored) return;
  restored = true;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(storagePrefix)) continue;
      try { receiveAnnotation(key, localStorage.getItem(key)); } catch { /* Ignore damaged entries individually. */ }
    }
  } catch { /* Keep annotations in memory when browser storage is unavailable. */ }
}

export function priceLinesFor(symbol) {
  restoreAnnotations();
  return [...annotations(symbol).lines.values()];
}

function changed(symbol) {
  window.dispatchEvent(new CustomEvent(annotationChange, { detail: symbol }));
}

function persist(symbol, id, data) {
  const key = `${storagePrefix}${encodeURIComponent(symbol)}:${id}`;
  try {
    if (data == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(data));
  } catch {
    showAlert('浏览器未能保存这次修改，当前页面仍可使用。');
  }
  changed(symbol);
}

export function savePriceLine(symbol, line) {
  restoreAnnotations();
  line.id ??= `line-${Date.now().toString(36)}-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`;
  annotations(symbol).lines.set(line.id, line);
  persist(symbol, line.id, line);
}

export function removePriceLine(symbol, line) {
  annotations(symbol).lines.delete(line.id);
  persist(symbol, line.id, null);
}

export function onAnnotationsChange(callback) {
  window.addEventListener(annotationChange, event => callback(event.detail));
}

export function resetPriceAlertQuotes(symbols) {
  if (symbols) for (const symbol of symbols) frames.delete(symbol);
  else frames.clear();
}

export function crossing(previous, current) {
  if (!Number.isFinite(previous) || !Number.isFinite(current)) return null;
  if (previous <= 0 && current > 0) return 'up';
  if (previous >= 0 && current < 0) return 'down';
  return null;
}

export function observePriceAlerts(symbol, name, frame) {
  restoreAnnotations();
  if (frame.through < 0) {
    frames.delete(symbol);
    return;
  }
  const previous = frames.get(symbol);
  if (previous?.date === frame.date && previous.through >= frame.through) return;
  frames.set(symbol, frame);
  if (previous?.date !== frame.date || previous.source !== frame.source) return;
  const { lines, average } = annotations(symbol);
  const rules = [...lines.values()].filter(line => line.alert);
  if (average) rules.push({ alert: average });
  const difference = (record, slot, line) => {
    const price = record.points[record.offset + slot]?.price;
    const reference = line.price ?? record.averages[record.offset + slot];
    return Number.isFinite(price) && Number.isFinite(reference) ? price - reference : null;
  };
  for (const line of rules) {
    let prior = difference(previous, previous.through, line);
    let priorFallback = previous.fallback?.has(previous.through) ?? false;
    for (let slot = previous.through + 1; slot <= frame.through; slot++) {
      const current = difference(frame, slot, line);
      const fallback = frame.fallback?.has(slot) ?? false;
      const direction = slot === (frame.sessionBreak ?? MINUTES / 2) || priorFallback !== fallback ? null : crossing(prior, current);
      if (direction && (line.alert === direction || line.alert === 'both')) {
        const reference = line.price ?? frame.averages[frame.offset + slot];
        const time = frame.timeLabel?.(slot) ?? minuteLabel(slot);
        showAlert(`${name} · ${time} ${choices.get(direction)}${line.price ? '价位线' : '分时均线'} ${format(reference)}`, frame.date);
      }
      prior = current;
      priorFallback = fallback;
    }
  }
}

function showAlert(text, date) {
  if (!messages) {
    messages = document.createElement('div');
    messages.className = 'price-alert-messages';
    messages.setAttribute('role', 'log');
    messages.setAttribute('aria-label', '价格提醒');
    document.body.append(messages);
  }
  const item = document.createElement('div');
  const label = document.createElement('span');
  label.textContent = text;
  label.title = date;
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = '×';
  dismiss.setAttribute('aria-label', '关闭这条提醒');
  dismiss.addEventListener('click', () => item.remove());
  item.append(label, dismiss);
  messages.append(item);
  if (messages.children.length > 5) messages.firstElementChild.remove();
}

function closeMenu(restoreFocus = false) {
  if (!opened) return;
  const { button } = opened;
  opened = null;
  menu.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  if (restoreFocus) button.focus({ preventScroll: true });
}

function openMenu(button, title, current, update) {
  if (!menu) {
    menu = document.createElement('div');
    menu.className = 'price-alert-menu';
    menu.id = 'price-alert-options';
    menu.setAttribute('role', 'group');
    document.body.append(menu);
    document.addEventListener('pointerdown', event => {
      if (opened && !menu.contains(event.target) && !opened.button.contains(event.target)) closeMenu();
    }, { capture: true });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && opened) {
        event.preventDefault();
        closeMenu(true);
      }
    });
    window.addEventListener('scroll', () => closeMenu(), { capture: true });
    window.addEventListener('resize', () => closeMenu());
  }
  closeMenu();
  opened = { button };
  button.setAttribute('aria-expanded', 'true');
  menu.setAttribute('aria-label', `${title}提醒设置`);
  const heading = document.createElement('strong');
  heading.textContent = title;
  const note = document.createElement('p');
  note.textContent = '图表更新时在当前页面提醒';
  menu.replaceChildren(heading);
  for (const [direction, label] of choices) {
    const option = document.createElement('button');
    option.type = 'button';
    option.textContent = direction ? `${label}提醒` : label;
    option.setAttribute('aria-pressed', String(direction === current));
    option.addEventListener('click', () => { update(direction); closeMenu(true); });
    menu.append(option);
  }
  menu.append(note);
  menu.hidden = false;
  const rect = button.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(rect.left, document.documentElement.clientWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${rect.bottom + menu.offsetHeight + 14 <= window.innerHeight ? rect.bottom + 5 : Math.max(8, rect.top - menu.offsetHeight - 5)}px`;
  menu.querySelector('button[aria-pressed="true"]').focus({ preventScroll: true });
}

export function renderAverageAlert(button, average) {
  const available = Number.isFinite(average);
  button.toggleAttribute('data-missing', !available);
  button.hidden = !available && !button.hasAttribute('data-armed');
  if (!button.hidden) button.textContent = available ? `均线 ${format(average)}` : '均线提醒';
}

export function bindPriceAlert(button, symbol, name, line = null) {
  restoreAnnotations();
  const current = () => line ? line.alert ?? null : annotations(symbol).average;
  const label = () => line ? `价位线 ${format(line.price)}` : '分时均线';
  function refresh() {
    button.toggleAttribute('data-armed', Boolean(current()));
    const text = `${label()} · ${current() ? choices.get(current()) + '提醒已开启' : '设置价格提醒'}`;
    button.setAttribute('aria-label', text);
    button.title = text;
  }
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'price-alert-options');
  button.addEventListener('click', () => {
    if (opened?.button === button) return closeMenu(true);
    openMenu(button, `${name} · ${label()}`, current(), direction => {
      if (line) {
        line.alert = direction;
        savePriceLine(symbol, line);
      } else {
        annotations(symbol).average = direction;
        persist(symbol, 'average', direction);
      }
      refresh();
    });
  });
  refresh();
  return refresh;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (!event.key?.startsWith(storagePrefix)) return;
    try {
      const symbol = receiveAnnotation(event.key, event.newValue);
      if (symbol) changed(symbol);
    } catch { /* Skip malformed updates from storage. */ }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      resetPriceAlertQuotes();
      closeMenu();
    }
  });
}
