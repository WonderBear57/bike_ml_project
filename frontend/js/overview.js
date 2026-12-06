// Planner and admin: Overview, the landing page. A 12-column grid of blocks, two rows per role; each block is a card
// with a small static preview of its tab and ONE link (the title, stretched over the card) that opens that tab.
// Nothing inside a preview is focusable. The only control in a block is "Run in Studio" on the planner's inputs form,
// so that block is a form card with a plain title link instead. One request (GET /api/overview) with only what the
// role's blocks draw; saved data only, nothing here runs the model or reads a forecast.
import { api } from './api.js';
import { h, put, fmt, hh, shortDate, stamp, statusTag, shortfallTag, WEATHER, field, pageHead, demandBars } from './ui.js';
import { LIMITS, DEFAULTS } from './studio.js';

const go = (href) => { location.hash = href; };
const modelName = (m) => m.model.replace(' (final)', '');

// A block: card + head (the stretched title link and a muted "Open ..." hint) + its preview
function block({ span, href, title, hint, dark = false }, ...body) {
  return h('section', { class: `block s${span}${dark ? ' dark' : ''}` },
    h('div', { class: 'block-head' },
      h('h2', {}, h('a', { class: 'block-link', href }, title)),
      h('span', { class: 'block-go', 'aria-hidden': 'true' }, `${hint} →`)),
    ...body);
}

// Static preview table: plain rows, not links (a click anywhere opens the block's tab)
const preview = (label, headers, rows) => h('div', { class: 'preview' }, h('table', { 'aria-label': label },
  h('thead', {}, h('tr', {}, headers.map((x) => h('th', { class: x.className || null }, x)))), h('tbody', {}, rows)));

// Dashed empty state inside a block: a short title and one sentence; no button (the block itself is the link)
const blockEmpty = (title, sentence) => h('div', { class: 'state empty' }, h('p', { class: 'empty-title' }, title), h('p', {}, sentence));

export function renderOverview(root, params, user) {
  let state = { loading: true };
  const grid = h('div', { class: 'bento' });

  // Loading (tint + static bars) and error (pink panel) wording for one block; with data, render(data) draws it
  const show = (what, render) => (state.loading
    ? h('div', { class: 'state loading' }, `Loading ${what}…`, h('div', { class: 'loading-bar' }), h('div', { class: 'loading-bar' }))
    : state.error ? h('div', { class: 'state error' }, h('p', {}, `Could not load ${what}: ${state.error.message}`))
      : render(state.data));

  // ---------- planner, row 1: Forecast (the dark block) | My capacity plans
  const forecastBlock = () => block({ span: 4, href: '#/forecast', title: 'Forecast', hint: 'Open Forecast', dark: true },
    demandBars('bars-strip'),
    h('p', { class: 'on-dark-muted' }, 'Pick a date, or up to 10 days.'));

  function myPlans() {
    return block({ span: 8, href: '#/plans', title: 'My capacity plans', hint: 'Open Capacity plans' }, show('your plans', (d) => [
      d.plans.length
        ? preview('My latest capacity plans', ['Plan', 'Service date', 'Status'],
          d.plans.map((p) => h('tr', {}, h('td', {}, p.title), h('td', { class: 'mono' }, shortDate(p.plan_date)), h('td', {}, statusTag(p.status)))))
        : blockEmpty('No capacity plans yet', 'Your latest plans appear here. Open a forecast day and choose Create a plan.'),
      d.rejected ? h('p', { class: 'block-note' }, `Admin note on "${d.rejected.title}": ${d.rejected.review_note}`) : null,
      d.short > 0 ? h('p', { class: 'block-note short' }, `${fmt(d.short)} plan${d.short === 1 ? '' : 's'} completed with bikes missing.`) : null,
    ]));
  }

  // ---------- planner, row 2: Try your own inputs. Run in Studio opens Studio, which fills in its own form and predicts.
  function tryInputs() {
    const inputs = {
      date: h('input', { type: 'date', value: DEFAULTS.date, min: '2011-01-01', required: true }),
      hr: h('select', {}, Array.from({ length: 24 }, (_, i) => h('option', { value: i, selected: i === DEFAULTS.hr ? true : null }, hh(i)))),
      temp: h('input', { type: 'number', step: '0.1', value: DEFAULTS.temp, min: LIMITS.temp[0], max: LIMITS.temp[1], required: true }),
      hum: h('input', { type: 'number', step: '1', value: DEFAULTS.hum, min: LIMITS.hum[0], max: LIMITS.hum[1], required: true }),
      windspeed: h('input', { type: 'number', step: '0.1', value: DEFAULTS.windspeed, min: LIMITS.windspeed[0], max: LIMITS.windspeed[1], required: true }),
      weathersit: h('select', {}, Object.entries(WEATHER).map(([k, label]) => h('option', { value: k }, label))),
    };
    const form = h('form', { class: 'mini-form' },
      field('Date', inputs.date), field('Hour', inputs.hr), field('Temperature °C', inputs.temp),
      field('Humidity %', inputs.hum), field('Wind km/h', inputs.windspeed), field('Weather', inputs.weathersit),
      h('button', { class: 'btn', type: 'submit' }, 'Run in Studio'));
    form.addEventListener('submit', (event) => {     // the browser has already checked the limits (min, max, required)
      event.preventDefault();
      go(`#/studio/inputs/${new URLSearchParams(Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value])))}`);
    });
    // a form card: the title is an ordinary link (not stretched), so the fields stay usable
    return h('section', { class: 'block s12' },
      h('div', { class: 'block-head' }, h('h2', {}, h('a', { class: 'form-link', href: '#/studio' }, 'Try your own inputs'))),
      form);
  }

  // ---------- admin, row 1: Plans waiting for review | Model evidence (the dark block)
  function waitingPlans() {
    return block({ span: 8, href: '#/review', title: 'Plans waiting for review', hint: 'Open Review plans' }, show('the sent plans', (d) => (d.plans.length
      ? preview('Latest sent plans, waiting ones first', ['Plan', h('span', { class: 'wide-only' }, 'Planner'), 'Service date', 'Status'],
        d.plans.map((p) => h('tr', {}, h('td', {}, p.title), h('td', { class: 'wide-only' }, p.planner_name), h('td', { class: 'mono' }, shortDate(p.plan_date)),
          h('td', {}, statusTag(p.status), ' ', shortfallTag(p)))))
      : blockEmpty('Nothing sent yet', 'Plans appear here when planners send them for review.'))));
  }

  function modelEvidence() {
    return block({ span: 4, href: '#/insights', title: 'Model evidence', hint: 'Open Insights', dark: true }, show('the model metrics', (d) => {
      if (d.metrics.length < 2) return h('p', { class: 'on-dark-muted' }, 'No model metrics saved. Run npm run setup to load them.');
      const [best, base] = d.metrics;                  // ordered by RMSE: Random Forest, then Linear Regression
      const worst = Number(base.rmse);
      return [
        h('dl', { class: 'evidence' }, d.metrics.map((m, i) => h('div', { class: 'evidence-row' },
          h('dt', {}, modelName(m)),
          h('dd', {}, Number(m.rmse).toFixed(1), h('span', {}, 'RMSE')),
          h('div', { class: `evidence-bar${i ? ' baseline' : ''}`, style: `width:${(Number(m.rmse) / worst) * 100}%`, 'aria-hidden': 'true' })))),
        h('p', {}, `${modelName(best)} misses `, h('span', { class: 'gain' }, `${Math.round((1 - best.rmse / base.rmse) * 100)}% less`), '.'),
        h('p', { class: 'on-dark-muted' }, 'Rides per hour on the test period; lower is better.'),
      ];
    }));
  }

  // ---------- admin, row 2: Prediction studio, the newest runs as small cards
  function studioRuns() {
    return block({ span: 12, href: '#/studio', title: 'Prediction studio', hint: 'Open Prediction studio' }, show('the saved runs', (d) => (d.runs.length
      ? h('div', { class: 'run-cards' }, d.runs.map((r) => h('div', {},
        h('div', { class: 'run-label' }, r.label), h('div', { class: 'num-lead' }, `${fmt(r.predicted)} rides`),
        h('div', { class: 'muted' }, `${r.created_by}, ${stamp(r.created_at)}`))))
      : blockEmpty('No saved runs yet', 'Every Studio prediction is saved here, the newest 3 for each admin.'))));
  }

  const inputsBlock = user.role === 'planner' ? tryInputs() : null;     // built once: typed values survive the redraw
  const BLOCKS = {
    planner: () => [forecastBlock(), myPlans(), inputsBlock],
    admin: () => [waitingPlans(), modelEvidence(), studioRuns()],
  };

  const draw = () => put(grid, BLOCKS[user.role]());
  put(root, pageHead('Overview'), grid,
    h('p', { class: 'footnote' }, 'Saved data only; nothing on this page runs the model. Predictions and bikes needed are estimates.'));
  draw();
  api('/overview').then((data) => { state = { data }; draw(); }, (error) => { state = { error }; draw(); });
}
