// Prediction Studio, for the admin and the planner: own inputs, six historical samples, edited runs and (admin, from
// the plan page) approved plans. Each run is saved as a trial (the newest 3 per user); 2 or 3 can be compared.
// The planner sees only their own runs; the admin sees the shared list of admins' runs (the API decides).
import { api } from './api.js';
import {
  h, put, fmt, signed, hh, shortDate, stamp, WEATHER, weatherLine, profileTag, loading, empty, failure, setStatus, field, table,
  confirmDialog, pageHead, kpi, closeButton, sectionHead, card,
} from './ui.js';
import { makeChart, chartBox, axis, COLORS } from './charts.js';

// the colours of the 2 or 3 compared runs (column heading = line); read when a comparison is drawn
const series = () => [COLORS.deep, COLORS.ink, COLORS.plum];
export const LIMITS = { temp: [-8, 39], hum: [1, 100], windspeed: [0, 67] };   // the range the model was trained on (also used by the Overview)
export const DEFAULTS = { date: '2012-07-12', hr: 17, temp: 28, hum: 55, windspeed: 12, weathersit: 1 };   // a typical summer evening

export function renderStudio(root, params, user) {
  let charts = [];
  let examples = [];
  const selected = new Set();
  const output = h('div', { 'aria-live': 'polite' });
  const trialsBox = h('div');
  const formBox = h('div');
  const status = h('p', { class: 'status-line', role: 'status' });

  const clearCharts = () => { charts.forEach((c) => c.destroy()); charts = []; };

  // ---------- samples
  function samplesTable() {
    const rows = examples.map((c) => h('tr', {},
      h('td', {}, h('div', {}, c.title), h('div', { class: 'muted' }, c.description)),
      h('td', {}, `${shortDate(c.date)} ${c.date.slice(0, 4)}`, h('div', { class: 'muted' }, hh(c.hr))),
      h('td', { class: 'muted' }, weatherLine(c)),
      h('td', { class: 'num' }, fmt(c.observed)),
      h('td', {}, h('div', { class: 'row nowrap' },
        h('button', { class: 'btn ghost', type: 'button', onClick: () => runSample(c) }, 'Run'),
        h('button', { class: 'btn ghost', type: 'button', onClick: () => showForm({ ...c, case_id: c.id, label: c.title }) }, 'Edit inputs')))));
    return table('Historical samples', ['Sample', 'When', 'Recorded weather', 'Observed', ''], rows, { numeric: [3] });
  }

  async function runSample(c) {
    clearCharts();
    put(output, loading(`Predicting ${c.title.toLowerCase()}…`));
    output.scrollIntoView({ block: 'start' });
    try { showTrial(await api(`/studio/examples/${c.id}/predict`, { method: 'POST' })); loadTrials(); } catch (error) { put(output, failure(error)); }
  }

  async function predictAll() {
    clearCharts();
    put(output, loading('Predicting all six samples…'));
    output.scrollIntoView({ block: 'start' });
    try {
      const trials = await api('/studio/examples/predict-all', { method: 'POST' });
      const rows = trials.map((t) => h('tr', {},
        h('td', {}, t.label), h('td', { class: 'num' }, fmt(t.result.predicted)), h('td', { class: 'num' }, fmt(t.result.observed)),
        h('td', { class: 'num' }, signed(t.result.residual)), h('td', {}, profileTag(t.result.profile)),
        h('td', { class: 'num' }, fmt(t.result.usual)), h('td', { class: 'num' }, fmt(t.result.bikes_needed))));
      const mae = Math.round(trials.reduce((s, t) => s + Math.abs(t.result.residual), 0) / trials.length);
      put(output, 
        h('h3', {}, 'All samples'),
        h('p', { class: 'note' }, `Average miss across the six samples: ${mae} rides per hour. Residual = observed − predicted.`),
        h('p', { class: 'note' }, 'These six predictions are not saved as runs.'),
        table('Predictions for all samples', ['Sample', 'Predicted', 'Observed', 'Residual', 'Profile', 'Usual', 'Bikes needed'], rows, { numeric: [1, 2, 3, 5, 6] }));
    } catch (error) { put(output, failure(error)); }
  }

  // ---------- "Your own inputs": always open at the top. "Edit inputs" on a sample (case_id) or a saved run (trial_id)
  // fills it in; the prediction is then saved as "Edited: <label>". Closing an edit returns to the empty form.
  // start: the values of the empty form (the Overview's "Try your own inputs" passes its own). Returns the form.
  function showForm(editing, start = DEFAULTS) {
    const base = editing || start;
    const msg = h('p', { class: 'status-line', role: 'status' });
    const inputs = {
      date: h('input', { type: 'date', value: base.date, min: '2011-01-01', required: true }),
      hr: h('select', {}, Array.from({ length: 24 }, (_, i) => h('option', { value: i, selected: i === base.hr ? true : null }, hh(i)))),
      temp: h('input', { type: 'number', step: '0.1', value: Number(base.temp).toFixed(1), min: LIMITS.temp[0], max: LIMITS.temp[1] }),
      hum: h('input', { type: 'number', step: '1', value: Math.round(base.hum), min: LIMITS.hum[0], max: LIMITS.hum[1] }),
      windspeed: h('input', { type: 'number', step: '0.1', value: Number(base.windspeed).toFixed(1), min: LIMITS.windspeed[0], max: LIMITS.windspeed[1] }),
      weathersit: h('select', {}, Object.entries(WEATHER).map(([k, label]) => h('option', { value: k, selected: Number(k) === base.weathersit ? true : null }, label))),
    };
    const label = h('input', { maxlength: 120, placeholder: 'Optional name for this run', size: 28 });
    const form = h('form', { class: 'card', novalidate: true },
      editing ? h('div', { class: 'spread' }, h('h3', {}, `Editing: ${editing.label}`), closeButton(() => showForm(null), 'Stop editing')) : null,
      h('div', { class: 'row' },
        field('Date', inputs.date), field('Hour', inputs.hr),
        field('Temperature °C', inputs.temp), field('Humidity %', inputs.hum), field('Wind km/h', inputs.windspeed), field('Weather', inputs.weathersit),
        editing ? null : field('Label', label),
        h('button', { class: 'btn', type: 'submit' }, 'Predict')),
      h('p', { class: 'muted panel-foot' }, editing ? `Saved as a new run, "Edited: ${editing.label.replace(/^Edited: /, '')}"; the original stays.`
        : 'Holiday and working day come from the date. Weather limits are the range seen in 2011–2012: −8 to 39 °C, humidity 1–100%, wind 0–67 km/h.'),
      msg);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      inputs.date.setAttribute('aria-invalid', String(!inputs.date.value));
      if (!inputs.date.value) return setStatus(msg, 'Choose a date.', true);
      for (const [key, [lo, hi]] of Object.entries(LIMITS)) {
        const value = Number(inputs[key].value);
        const bad = inputs[key].value === '' || !(value >= lo && value <= hi);
        inputs[key].setAttribute('aria-invalid', String(bad));
        if (bad) return setStatus(msg, `${key === 'temp' ? 'Temperature' : key === 'hum' ? 'Humidity' : 'Wind'} must be between ${lo} and ${hi}.`, true);
      }
      setStatus(msg, '');
      const body = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, k === 'date' ? el.value : Number(el.value)]));
      if (editing?.trial_id) body.trial_id = editing.trial_id;
      else if (editing) body.case_id = editing.case_id;
      else if (label.value.trim()) body.label = label.value.trim();
      clearCharts();
      put(output, loading('Predicting…'));
      output.scrollIntoView({ block: 'start' });
      try { showTrial(await api('/studio/predict', { method: 'POST', body })); loadTrials(); } catch (error) { put(output, failure(error)); setStatus(msg, error.message, true); }
    });
    put(formBox, sectionHead('01', 'Your own inputs', 'Any date and weather inside the 2011–2012 range; each prediction is saved as a run.'), form);
    if (editing) { formBox.scrollIntoView({ block: 'start' }); inputs.temp.focus(); }
    return form;
  }

  // ---------- one trial: the numbers and the ±6 °C sweep
  function showTrial(t) {
    clearCharts();
    output.scrollIntoView({ block: 'start' });
    const r = t.result;
    const i = t.inputs;
    const { box, canvas } = chartBox(`Predicted rides if the temperature were 6 °C colder to 6 °C warmer than ${Number(i.temp).toFixed(1)} °C`, 'chart short-chart');
    put(output, 
      h('div', { class: 'spread' }, h('h3', {}, t.label), h('span', { class: 'tag' }, t.source)),
      h('p', { class: 'muted' }, `${shortDate(i.date)} ${i.date.slice(0, 4)}, ${hh(i.hr)} · ${weatherLine(i)}`,
        i.holiday ? ' · holiday' : i.workingday ? ' · working day' : ' · weekend'),
      h('div', { class: 'kpis' },
        kpi('Predicted', fmt(r.predicted), 'rides this hour'),
        kpi('Profile', profileTag(r.profile), `usual ${fmt(r.usual)} rides`),
        r.observed !== null ? kpi('Observed', fmt(r.observed), `residual ${signed(r.residual)}`)
          : kpi('Observed', '–', t.source === 'plan' ? 'a forecast, not observed yet; residual –' : 'your own input, no record'),
        kpi('Bikes needed', fmt(r.bikes_needed), 'predicted + safety buffer')),
      card(h('h3', {}, 'Temperature sensitivity'), box,
        h('p', { class: 'chart-caption' }, `Same hour and calendar; only the temperature changes. Marked point: the input (${Number(i.temp).toFixed(1)} °C).`)));
    charts.push(makeChart(canvas, {
      type: 'line',
      data: {
        labels: r.sweep.map((s) => `${s.delta > 0 ? '+' : ''}${s.delta}°`),
        datasets: [{ label: 'Predicted', data: r.sweep.map((s) => s.predicted), borderColor: COLORS.deep,
          pointRadius: r.sweep.map((s) => (s.delta === 0 ? 4 : 2)), pointBackgroundColor: r.sweep.map((s) => (s.delta === 0 ? COLORS.ink : COLORS.deep)) }],
      },
      options: {
        plugins: { tooltip: { callbacks: { title: (items) => `${r.sweep[items[0].dataIndex].temp} °C` } } },
        scales: { x: axis('Change in temperature', { grid: { display: false } }), y: axis('Rides', { beginAtZero: true }) },
      },
    }));
  }

  // ---------- saved trials, compare, delete
  async function loadTrials() {
    try {
      const trials = await api('/studio/trials');
      for (const id of [...selected]) if (!trials.some((t) => t.id === id)) selected.delete(id);
      if (!trials.length) return put(trialsBox, empty('No saved runs yet', 'Every prediction you make here is saved automatically; tick 2 or 3 to compare them.'));
      const compareBtn = h('button', { class: 'btn ghost', type: 'button', onClick: compare }, 'Compare selected');
      const refresh = () => { compareBtn.disabled = selected.size < 2 || selected.size > 3; compareBtn.textContent = `Compare selected (${selected.size})`; };
      // one list item per run, narrow enough for the aside: tick, name (opens the result), numbers, Edit inputs, x
      const items = trials.map((t) => h('li', { class: 'trial' },
        h('input', { type: 'checkbox', 'aria-label': `Select ${t.label} to compare`, checked: selected.has(t.id) ? true : null,
          onChange: (e) => { if (e.target.checked) selected.add(t.id); else selected.delete(t.id); refresh(); } }),
        h('div', {},
          h('button', { class: 'link-btn run-title', type: 'button', onClick: () => showTrial(t) }, t.label),
          h('div', { class: 'muted' }, `${fmt(t.result.predicted)} predicted${t.result.observed === null || t.result.observed === undefined ? '' : `, ${fmt(t.result.observed)} observed`}`),
          h('div', { class: 'muted' }, `${t.created_by} · ${stamp(t.created_at)}`),
          h('div', { class: 'run-actions' },
            h('button', { class: 'link-btn', type: 'button', onClick: () => showForm({ ...t.inputs, trial_id: t.id, label: t.label }) }, 'Edit inputs'))),
        closeButton(async () => {
          if (!(await confirmDialog(`Delete the run "${t.label}"?`, 'Delete'))) return;
          try { await api(`/studio/trials/${t.id}`, { method: 'DELETE' }); selected.delete(t.id); loadTrials(); } catch (error) { setStatus(status, error.message, true); }
        }, `Delete ${t.label}`)));
      refresh();
      put(trialsBox,
        h('p', { class: 'note' }, user.role === 'admin' ? 'Every admin\'s runs; Studio keeps the newest 3 of each.' : 'Your runs; Studio keeps your newest 3.'),
        h('ul', { class: 'runs', 'aria-label': 'Saved runs' }, items),
        h('p', { class: 'note' }, 'Tick 2 or 3 runs to compare.'),
        compareBtn);
    } catch (error) { put(trialsBox, failure(error, loadTrials)); }
  }

  async function compare() {
    clearCharts();
    put(output, loading('Comparing runs…'));
    output.scrollIntoView({ block: 'start' });
    try {
      const trials = await api('/studio/compare', { method: 'POST', body: { ids: [...selected] } });
      const line = (name, fn) => h('tr', {}, h('th', { scope: 'row' }, name), trials.map((t) => h('td', { class: 'num' }, fn(t))));
      const { box, canvas } = chartBox('Temperature sweep of each compared run', 'chart short-chart');
      const SERIES = series();
      put(output, 
        h('h3', {}, `Comparing ${trials.length} runs`),
        h('div', { class: 'table-wrap' }, h('table', { 'aria-label': 'Run comparison' },
          h('thead', {}, h('tr', {}, h('th', {}), trials.map((t, k) => h('th', { scope: 'col', class: 'num', style: `color:${SERIES[k]}` }, t.label)))),
          h('tbody', {},
            line('Date', (t) => `${t.inputs.date} ${hh(t.inputs.hr)}`),
            line('Weather', (t) => weatherLine(t.inputs).split(' · ').slice(0, 3).join(' · ')),
            line('Sky', (t) => WEATHER[t.inputs.weathersit]),
            line('Day type', (t) => (t.inputs.holiday ? 'Holiday' : t.inputs.workingday ? 'Working day' : 'Weekend')),
            line('Predicted', (t) => fmt(t.result.predicted)),
            line('Observed', (t) => fmt(t.result.observed)),
            line('Profile', (t) => t.result.profile),
            line('Usual', (t) => fmt(t.result.usual)),
            line('Bikes needed', (t) => fmt(t.result.bikes_needed))))),
        card(h('h3', {}, 'Temperature sweep'), box,
          h('p', { class: 'chart-caption' }, 'Each line: the run’s prediction from 6 °C colder to 6 °C warmer. Colours match the column headings.')));
      charts.push(makeChart(canvas, {
        type: 'line',
        data: { labels: trials[0].result.sweep.map((s) => `${s.delta > 0 ? '+' : ''}${s.delta}°`),
          datasets: trials.map((t, k) => ({ label: `${k + 1}`, data: t.result.sweep.map((s) => s.predicted), borderColor: SERIES[k], pointRadius: 2, pointBackgroundColor: SERIES[k] })) },
        options: { layout: { padding: { right: 24 } }, plugins: { endLabels: { enabled: true } },
          scales: { x: axis('Change in temperature', { grid: { display: false } }), y: axis('Rides', { beginAtZero: true }) } },
      }));
    } catch (error) { put(output, failure(error)); }
  }

  async function start() {
    put(root, pageHead('Prediction studio'), loading('Loading samples…'));
    try { examples = await api('/studio/examples'); } catch (error) { put(root, pageHead('Prediction studio'), failure(error, start)); return; }
    showForm(null);
    // Laid out like Forecast: the work on the left (your own inputs and the result, then the historical samples),
    // the saved runs in a margin on the right that stays in view while scrolling (below the work on narrow screens)
    put(root,
      pageHead('Prediction studio'),
      h('div', { class: 'with-margin' },
        h('div', {},
          h('section', { class: 'section' }, formBox, status),
          h('section', { class: 'section' },
            sectionHead('02', 'Result', 'The latest prediction, sample run or comparison.'),
            output),
          h('section', { class: 'section' },
            sectionHead('03', 'Historical samples', 'Real hours from the 2011–2012 record, with the weather recorded at the time.', `${examples.length} samples`),
            h('div', { class: 'row section-tools' }, h('button', { class: 'btn ghost', type: 'button', onClick: predictAll }, 'Predict all samples')),
            samplesTable())),
        h('aside', { class: 'margin sticky', 'aria-label': 'Saved runs' }, h('h2', {}, 'Saved runs'), trialsBox)));
    put(output, empty('No result yet', 'Predict your own inputs above, or run one of the historical samples below.'));
    loadTrials();
    // Links from the Overview: #/studio/sample/<id> runs a sample, #/studio/inputs/<values> fills in "Your own inputs"
    // and predicts through the same form and checks. The address then goes back to #/studio, so a reload does not
    // run (and save) the same prediction again.
    const [action, arg] = params;
    if (action === 'sample') { const c = examples.find((x) => x.id === Number(arg)); if (c) runSample(c); }
    if (action === 'inputs') showForm(null, valuesFrom(arg)).requestSubmit();
    if (action) history.replaceState(null, '', '#/studio');
  }

  // "date=2012-07-12&hr=17&..." -> form values; anything missing or out of range is caught by the form's own checks
  function valuesFrom(arg) {
    const q = new URLSearchParams(arg);
    return { date: q.get('date'), ...Object.fromEntries(['hr', 'temp', 'hum', 'windspeed', 'weathersit'].map((k) => [k, Number(q.get(k))])) };
  }

  start();
}
