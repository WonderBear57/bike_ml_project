// Small DOM and formatting helpers shared by every screen.
// h() builds elements from text, never from HTML strings, so data cannot inject markup.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

// replaceChildren that skips null / false, so optional parts can be written inline (cond ? node : null)
export function put(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
}

export const svgX = () => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M3 3l10 10M13 3L3 13');
  svg.append(path);
  return svg;
};

// Every dismiss control: an "x" icon button with aria-label="Close"
export const closeButton = (onClick, label = 'Close') => h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, onClick }, svgX());

// ---------- formatting
const numberFormat = new Intl.NumberFormat('en-US');
export const fmt = (n) => (n === null || n === undefined ? '–' : numberFormat.format(n));
export const pct = (x, digits = 1) => `${(x * 100).toFixed(digits)}%`;
export const signed = (n) => (n > 0 ? `+${fmt(n)}` : fmt(n));
export const hh = (hr) => `${String(hr).padStart(2, '0')}:00`;
export function ampm(hr) {
  const h12 = hr % 12 === 0 ? 12 : hr % 12;
  return `${h12} ${hr < 12 || hr === 24 ? 'AM' : 'PM'}`;
}
export function longDate(iso) {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${iso}T00:00:00Z`));
}
export function shortDate(iso) {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(`${iso}T00:00:00Z`));
}
export const stamp = (sqlDateTime) => (sqlDateTime ? sqlDateTime.slice(0, 16) : '–');

// "12.3 °C · 45% · 9.0 km/h · Clear" (stored values carry 4 decimals from the unit conversion)
export const weatherLine = (w) => `${Number(w.temp).toFixed(1)} °C · ${Math.round(w.hum)}% · ${Number(w.windspeed).toFixed(1)} km/h · ${WEATHER[w.weathersit]}`;

export const WEATHER = { 1: 'Clear', 2: 'Mist / cloudy', 3: 'Light rain or snow', 4: 'Heavy rain or snow' };
export const PROFILES = ['Low', 'Medium', 'High', 'Peak'];

export const profileTag = (profile) => h('span', { class: `tag profile profile-${profile}` }, profile);
// The words on the status chips ("submitted" reads "Sent", as on the Overview); the class keeps the stored status
const STATUS_WORDS = { draft: 'Draft', submitted: 'Sent', approved: 'Approved', rejected: 'Rejected', completed: 'Completed' };
export const statusTag = (status) => h('span', { class: `tag status-${status}` }, STATUS_WORDS[status] || status);
// The marker next to a plan the supervisor completed with a shortfall (plan lists and the admin's Overview)
export const shortfallTag = (plan) => (plan.delivery === 'short' ? h('span', { class: 'tag shortfall' }, 'not all delivered') : null);
export const sourceTag = (source, note) => h('span', { class: `tag source-${source}`, title: note || null }, `Weather: ${source}`);
export function actionText(action) {
  const cls = action === 'Add bikes' ? 'action-add' : 'muted';
  return h('span', { class: `action ${cls}` }, action);
}

export function profileLegend() {
  return h('div', { class: 'legend', 'aria-label': 'Demand profile legend' },
    PROFILES.map((p) => h('span', {}, h('span', { class: `swatch profile-${p}` }), `${p} demand`)));
}

// ---------- states: loading, empty, error
// Loading: a tinted panel with two static grey bars (no shimmer), and the specific wording as text
export function loading(message) {
  return h('div', { class: 'state loading', role: 'status' }, message, h('div', { class: 'loading-bar' }), h('div', { class: 'loading-bar' }));
}
// Empty: a dashed card with what will appear here and how to get it, and at most one button
export function empty(title, sentence, action = null) {
  return h('div', { class: 'state empty' }, h('p', { class: 'empty-title' }, title), h('p', {}, sentence), action ? h('div', { class: 'row' }, action) : null);
}
export function failure(error, retry) {
  return h('div', { class: 'state error', role: 'alert' }, h('p', {}, error.message),
    retry ? h('div', { class: 'row' }, h('button', { class: 'btn ghost', type: 'button', onClick: retry }, 'Try again')) : null);
}

export function setStatus(el, message, isError = false) {
  el.textContent = message || '';
  el.classList.toggle('error', isError);
}

// Field with a visible label and an error slot
export function field(labelText, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'label' }, labelText), input, hint ? h('span', { class: 'muted' }, hint) : null);
}

export function table(caption, headers, rows, { numeric = [] } = {}) {
  return h('div', { class: 'table-wrap' },
    h('table', { 'aria-label': caption },
      h('thead', {}, h('tr', {}, headers.map((head, i) => h('th', { scope: 'col', class: numeric.includes(i) ? 'num' : null }, head)))),
      h('tbody', {}, rows)));
}

// Confirmation in a native <dialog>; resolves true when confirmed
// cancelLabel adds a second button that answers "no" (e.g. "Not now"); without it only the × closes
export function confirmDialog(message, confirmLabel = 'Confirm', cancelLabel = null) {
  const dialog = document.getElementById('confirm');
  dialog.querySelector('#confirm-text').textContent = message;
  const ok = dialog.querySelector('#confirm-ok');
  const cancel = dialog.querySelector('#confirm-cancel');
  ok.textContent = confirmLabel;
  cancel.textContent = cancelLabel || '';
  cancel.hidden = !cancelLabel;
  const trigger = document.activeElement;          // focus goes back here on close (not every browser does it itself)
  return new Promise((resolve) => {
    const finish = (value) => {
      dialog.close(); ok.onclick = null; cancel.onclick = null; dialog.querySelector('[data-close]').onclick = null;
      trigger?.focus();
      resolve(value);
    };
    ok.onclick = () => finish(true);
    cancel.onclick = () => finish(false);
    dialog.querySelector('[data-close]').onclick = () => finish(false);
    dialog.oncancel = (event) => { event.preventDefault(); finish(false); };   // Esc
    dialog.showModal();
    ok.focus();
  });
}

// The small mono line above every page title, "PLANNER / OVERVIEW"; app.js sets it for each route
let eyebrowText = '';
export const setEyebrow = (text) => { eyebrowText = text; };
export const eyebrow = () => h('p', { class: 'eyebrow' }, eyebrowText);

export function pageHead(title, ...right) {
  return h('div', { class: 'page-head' }, h('div', {}, eyebrow(), h('h1', {}, title)), right.length ? h('div', { class: 'row' }, right) : null);
}

// Numbered section header, only on the plan page, Prediction Studio and each Insights tab:
// mono index, title, one muted line, and an optional count pill on the right
export function sectionHead(index, title, line, count = null) {
  return h('div', { class: 'section-head' },
    h('span', { class: 'section-index', 'aria-hidden': 'true' }, index),
    h('div', {}, h('h2', {}, title), line ? h('p', {}, line) : null),
    count === null ? null : h('span', { class: 'count-pill' }, count));
}

// A white card around a chart (and its legend / caption)
export const card = (...children) => h('div', { class: 'card' }, ...children);

// The decorative 24-bar demand curve (one bar per hour) on the sign-in panel and the Overview's Forecast block.
// A fixed shape, not data: hidden from screen readers and carrying no text. Signal blue and cream, ember at the peak.
const CURVE = [10, 6, 4, 3, 4, 12, 34, 70, 92, 54, 40, 46, 54, 52, 50, 58, 78, 100, 84, 60, 44, 34, 24, 15];
export function demandBars(className) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 240 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', className);
  const peak = CURVE.indexOf(Math.max(...CURVE));
  CURVE.forEach((v, i) => {
    const bar = document.createElementNS(ns, 'rect');
    Object.entries({ x: i * 10 + 1.5, y: 100 - v, width: 7, height: v, rx: 1.5 }).forEach(([k, val]) => bar.setAttribute(k, val));
    bar.setAttribute('class', i === peak ? 'bar-peak' : i % 3 === 2 ? 'bar-cream' : 'bar-signal');   // colours from the tokens
    svg.append(bar);
  });
  return svg;
}

export function kpi(label, value, sub) {
  return h('div', { class: 'kpi' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub ? h('div', { class: 'sub' }, sub) : null);
}

// Save a file built in the browser (plan CSV)
export function download(url) {
  const a = h('a', { href: url, download: '' });
  document.body.append(a);
  a.click();
  a.remove();
}
