// Planner: Forecast screen (single date or a range of up to 10 days) + saved forecasts in the margin.
import { api } from './api.js';
import {
  h, put, fmt, hh, ampm, longDate, shortDate, stamp, weatherLine, profileTag, sourceTag, profileLegend,
  loading, empty, failure, setStatus, field, table, confirmDialog, pageHead, kpi, closeButton, card,
} from './ui.js';
import { makeChart, chartBox, axis, COLORS, STRIP } from './charts.js';

const MAX_DAYS = 10;
const isoToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const span = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;

export function renderForecast(root, params) {
  let mode = 'single';
  let charts = [];
  const results = h('div', { 'aria-live': 'polite' });
  const runList = h('div');
  const status = h('p', { class: 'status-line', role: 'status' });

  const start = h('input', { type: 'date', id: 'f-start', value: isoToday(), required: true });
  const end = h('input', { type: 'date', id: 'f-end', value: addDays(isoToday(), 6) });
  const endField = field('End date', end);
  const singleTab = h('button', { type: 'button', 'aria-pressed': 'true', onClick: () => setMode('single') }, 'Single date');
  const rangeTab = h('button', { type: 'button', 'aria-pressed': 'false', onClick: () => setMode('range') }, 'Range');
  const startLabel = h('span', { class: 'label' }, 'Date');

  function setMode(next) {
    mode = next;
    singleTab.setAttribute('aria-pressed', String(mode === 'single'));
    rangeTab.setAttribute('aria-pressed', String(mode === 'range'));
    endField.hidden = mode === 'single';
    startLabel.textContent = mode === 'single' ? 'Date' : 'Start date';
  }

  const form = h('form', { class: 'card section no-print', novalidate: true },
    h('div', { class: 'row' },
      h('div', { class: 'tabs segmented', role: 'group', 'aria-label': 'Forecast type' }, singleTab, rangeTab),
      h('label', { class: 'field' }, startLabel, start),
      endField,
      h('button', { class: 'btn', type: 'submit' }, 'Forecast')),
    status);
  setMode('single');

  function clearCharts() {
    charts.forEach((c) => c.destroy());
    charts = [];
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = { start_date: start.value, end_date: mode === 'range' ? end.value : start.value };
    if (!body.start_date || !body.end_date) return setStatus(status, 'Choose the date first.', true);
    if (mode === 'range' && span(body.start_date, body.end_date) < 1) return setStatus(status, 'The end date cannot be before the start date.', true);
    if (mode === 'range' && span(body.start_date, body.end_date) > MAX_DAYS) return setStatus(status, `A range can cover at most ${MAX_DAYS} days.`, true);
    setStatus(status, '');
    clearCharts();
    const days = span(body.start_date, body.end_date);
    put(results, loading(`Fetching weather and forecasting ${days * 24} hours…`));
    try {
      const run = await api('/forecasts', { method: 'POST', body });
      loadRuns();
      showRun(run);
    } catch (error) {
      put(results, failure(error, () => form.requestSubmit()));
    }
  });

  // ---------- results
  function showRun(run) {
    if (run.days.length === 1) openDay(run, run.days[0].date, false);
    else showRange(run);
  }

  function showRange(run) {
    clearCharts();
    const sources = [...new Set(run.days.map((d) => d.weather_source))];
    const busiest = run.days.reduce((a, d) => (d.total > a.total ? d : a));
    const { box, canvas } = chartBox(`Predicted rides per day from ${run.start_date} to ${run.end_date}`);
    const rows = run.days.map((d) => h('tr', {
      class: 'clickable', tabindex: '0', onClick: () => openDay(run, d.date, true),
      onKeydown: (e) => { if (e.key === 'Enter') openDay(run, d.date, true); },
    },
    h('td', {}, shortDate(d.date)), h('td', { class: 'num' }, fmt(d.total)), h('td', { class: 'num' }, ampm(d.peak_hr)),
    h('td', { class: 'num' }, fmt(d.peak_rides)), h('td', {}, d.holiday_name || ''), h('td', {}, sourceTag(d.weather_source))));

    put(results, 
      h('div', { class: 'spread' }, h('h2', {}, run.title), h('div', { class: 'row' }, sources.map((s) => sourceTag(s)))),
      h('div', { class: 'kpis' },
        kpi('Total rides', fmt(run.days.reduce((s, d) => s + d.total, 0)), `${run.days.length} days`),
        kpi('Busiest day', shortDate(busiest.date), `${fmt(busiest.total)} rides`),
        kpi('Highest hour', fmt(Math.max(...run.days.map((d) => d.peak_rides))), 'rides in one hour')),
      card(box, h('p', { class: 'chart-caption' }, 'Predicted rides per day. Select a bar or a row to open that day.')),
      table('Predicted rides per day', ['Day', 'Rides', 'Peak hour', 'Peak rides', 'Holiday', 'Weather'], rows, { numeric: [1, 2, 3] }));

    charts.push(makeChart(canvas, {
      type: 'bar',
      data: { labels: run.days.map((d) => shortDate(d.date)), datasets: [{ label: 'Predicted rides', data: run.days.map((d) => d.total), backgroundColor: COLORS.deep, hoverBackgroundColor: COLORS.ink }] },
      options: {
        scales: { x: axis(null, { grid: { display: false } }), y: axis('Rides per day', { beginAtZero: true }) },
        onClick: (evt, elements) => { if (elements.length) openDay(run, run.days[elements[0].index].date, true); },
        onHover: (evt, elements) => { evt.native.target.style.cursor = elements.length ? 'pointer' : 'default'; },
      },
    }));
  }

  async function openDay(run, date, fromRange) {
    clearCharts();
    put(results, loading('Opening the saved day…'));
    let day;
    try {
      day = await api(`/forecasts/${run.id}/days/${date}`);       // saved rows, no new model call
    } catch (error) {
      put(results, failure(error, () => openDay(run, date, fromRange)));
      return;
    }
    const { box, canvas } = chartBox(`Predicted rides per hour on ${day.date}, shaded by demand profile`, 'chart tall');

    const rows = day.hours.map((x) => h('tr', {},
      h('td', {}, hh(x.hr)), h('td', { class: 'num' }, fmt(x.predicted)), h('td', {}, profileTag(x.profile)),
      h('td', { class: 'num' }, fmt(x.usual)), h('td', { class: 'num' }, `${x.change_pct > 0 ? '+' : ''}${x.change_pct}%`),
      h('td', { class: 'muted' }, weatherLine(x))));

    put(results, 
      fromRange ? h('p', { class: 'no-print' }, h('button', { class: 'link-btn', type: 'button', onClick: () => showRange(run) }, 'Back to range results')) : null,
      h('div', { class: 'spread' },
        h('h2', {}, longDate(day.date)),
        h('div', { class: 'row' }, day.holiday_name ? h('span', { class: 'tag' }, day.holiday_name) : null, sourceTag(day.weather_source))),
      h('div', { class: 'kpis' },
        kpi('Peak hour', ampm(day.peak_hr), `${fmt(day.peak_rides)} rides`),
        kpi('Total rides', fmt(day.total), 'over 24 hours')),
      card(box,
        h('div', { class: 'legend' },
          h('span', {}, h('span', { class: 'line-key' }), 'Predicted rides'),
          h('span', {}, h('span', { class: 'line-key muted' }), 'Usual for this weekday and hour')),
        profileLegend()),
      planCreator(run, day),
      table(`Hourly forecast for ${day.date}`, ['Hour', 'Predicted', 'Profile', 'Usual', 'Change', 'Weather used'], rows, { numeric: [1, 3, 4] }));

    charts.push(makeChart(canvas, {
      type: 'line',
      data: {
        labels: day.hours.map((x) => hh(x.hr)),
        datasets: [
          { label: 'Predicted', data: day.hours.map((x) => x.predicted), borderColor: COLORS.deep, backgroundColor: COLORS.deep, pointRadius: 2 },
          { label: 'Usual', data: day.hours.map((x) => x.usual), borderColor: COLORS.muted, borderDash: [2, 3], borderWidth: 1.25 },
        ],
      },
      options: {
        layout: { padding: { right: 64, top: STRIP } },
        interaction: { mode: 'index', intersect: false },
        plugins: { profileBands: { profiles: day.hours.map((x) => x.profile) }, endLabels: { enabled: true } },
        scales: { x: axis(null, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } }), y: axis('Rides per hour', { beginAtZero: true }) },
      },
    }));
  }

  // "Create capacity plan" from a single-day view
  function planCreator(run, day) {
    const wrap = h('div', { class: 'section no-print' });
    const open = h('button', { class: 'btn ghost', type: 'button', onClick: show }, 'Create capacity plan');
    function show() {
      const msg = h('p', { class: 'status-line', role: 'status' });
      const title = h('input', { name: 'title', required: true, maxlength: 120, value: `Street plan ${shortDate(day.date)}`, size: 30 });
      const fleet = h('input', { name: 'fleet', type: 'number', min: 1, max: 100000, step: 1, required: true, inputmode: 'numeric', placeholder: 'e.g. 800' });
      const form = h('form', { class: 'panel', novalidate: true },
        h('div', { class: 'spread' }, h('h3', {}, `Capacity plan for ${shortDate(day.date)}`), closeButton(() => put(wrap, open))),
        h('div', { class: 'row' }, field('Title', title), field('Bikes on the street (fleet)', fleet),
          h('button', { class: 'btn', type: 'submit' }, 'Create plan')),
        msg);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!title.value.trim()) return setStatus(msg, 'Give the plan a title.', true);
        if (!(Number(fleet.value) >= 1 && Number(fleet.value) <= 100000 && Number.isInteger(Number(fleet.value)))) {
          fleet.setAttribute('aria-invalid', 'true');
          return setStatus(msg, 'Fleet must be a whole number from 1 to 100,000.', true);
        }
        try {
          const plan = await api('/plans', { method: 'POST', body: { run_id: run.id, plan_date: day.date, title: title.value, fleet: Number(fleet.value) } });
          location.hash = `#/plans/${plan.id}`;
        } catch (error) {
          setStatus(msg, error.message, true);
        }
      });
      put(wrap, form);
      fleet.focus();
    }
    wrap.append(open);
    return wrap;
  }

  // ---------- saved forecasts (every forecast is stored as a run)
  // Links from the Overview: #/forecast/<run> opens a saved forecast, #/forecast/<run>/<date> one of its days
  // (where a plan is created). Saved rows only, no model call.
  async function openSaved(id, date) {
    put(results, loading('Opening the saved forecast…'));
    try {
      const run = await api(`/forecasts/${id}`);
      if (date) openDay(run, date, run.days.length > 1); else showRun(run);
    } catch (error) { put(results, failure(error)); }
  }

  async function loadRuns() {
    try {
      const runs = await api('/forecasts');
      if (!runs.length) return put(runList, empty('No saved forecasts yet', 'Every forecast you make is saved here, so you can open it again or make a plan from it.'));
      put(runList, h('ul', { class: 'runs' }, runs.map(runItem)));
    } catch (error) {
      put(runList, failure(error, loadRuns));
    }
  }

  function runItem(run) {
    const li = h('li');
    const openRun = async () => {
      clearCharts();
      put(results, loading('Opening the saved forecast…'));
      try { showRun(await api(`/forecasts/${run.id}`)); } catch (error) { put(results, failure(error)); }
    };
    const rename = () => {
      const input = h('input', { value: run.title, maxlength: 120, 'aria-label': 'New title' });
      const save = async (event) => {
        event.preventDefault();
        try { await api(`/forecasts/${run.id}`, { method: 'PATCH', body: { title: input.value } }); loadRuns(); } catch (error) { setStatus(status, error.message, true); }
      };
      put(li, h('form', { class: 'row', onSubmit: save }, input, h('button', { class: 'btn ghost', type: 'submit' }, 'Save'), closeButton(loadRuns, 'Cancel rename')));
      input.focus();
    };
    const remove = async () => {
      const note = run.plans ? ` Its ${run.plans} plan${run.plans > 1 ? 's' : ''} keep their own copy of the hours.` : '';
      if (!(await confirmDialog(`Delete "${run.title}"?${note}`, 'Delete'))) return;
      try { await api(`/forecasts/${run.id}`, { method: 'DELETE' }); put(results); loadRuns(); } catch (error) { setStatus(status, error.message, true); }
    };
    li.append(
      h('button', { class: 'link-btn run-title', type: 'button', onClick: openRun }, run.title),
      h('div', { class: 'muted' }, `${fmt(run.total_rides)} rides · ${run.days} day${run.days > 1 ? 's' : ''} · saved ${stamp(run.created_at)}`),
      h('div', { class: 'run-actions' },
        h('button', { class: 'link-btn', type: 'button', onClick: rename }, 'Rename'),
        h('button', { class: 'link-btn', type: 'button', onClick: remove }, 'Delete')));
    return li;
  }

  put(root, 
    pageHead('Forecast'),
    h('div', { class: 'with-margin' },
      h('div', {}, form, results),
      h('aside', { class: 'margin', 'aria-label': 'Saved forecasts' }, h('h2', {}, 'Saved forecasts'), runList)));
  put(results, empty('No forecast open', 'Pick a date, or a range of up to 10 days, and select Forecast. Weather comes from Open-Meteo for Washington DC.'));
  loadRuns();
  if (params[0]) openSaved(params[0], params[1]);
}

