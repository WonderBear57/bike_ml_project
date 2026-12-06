// The capacity-plan report, shared by the planner, admin and supervisor screens.
// Each screen adds its own buttons; this module only draws the plan.
import {
  h, fmt, signed, hh, ampm, longDate, stamp, statusTag, shortfallTag, profileTag, actionText, profileLegend, table, kpi, eyebrow, sectionHead, card,
} from './ui.js';
import { makeChart, chartBox, axis, COLORS, STRIP } from './charts.js';

// Low windows come from the server (plan.summary.low_windows), the same ones bookings are checked against
export const windowText = (w) => `${hh(w.start_hr)}–${hh(w.end_hr)}`;

export function planMeta(plan) {
  return h('p', { class: 'muted' },
    `${plan.planner_name} · created ${stamp(plan.created_at)}`,
    plan.reviewed_by_name ? ` · reviewed by ${plan.reviewed_by_name} ${stamp(plan.reviewed_at)}` : '',
    plan.completed_by_name ? ` · completed by ${plan.completed_by_name} ${stamp(plan.completed_at)}` : '');
}

export function reviewNote(plan) {
  if (!plan.review_note) return null;
  const rejected = plan.status === 'rejected' || plan.status === 'draft';
  return h('div', { class: `callout${rejected ? '' : ' info'}`, role: rejected ? 'alert' : null },
    h('div', { class: 'label' }, rejected ? 'Admin note: changes requested' : 'Admin note'),
    h('p', { class: 'callout-text' }, plan.review_note));
}

// How the supervisor completed the plan. "Mark completed" (all bikes delivered) is already said by planMeta;
// only a shortfall gets a callout, with the supervisor's note when there is one. Read-only for every role.
export function outcomeNote(plan) {
  if (plan.delivery !== 'short') return null;
  return h('div', { class: 'callout', role: 'note' },
    h('div', { class: 'label' }, 'Completed, not all bikes delivered'),
    plan.delivery_note ? h('p', { class: 'callout-text' }, plan.delivery_note) : null);
}

// 03 Completion, on completed plans: who completed it and when, and the delivery outcome
function completion(plan) {
  return h('section', { class: 'section' },
    sectionHead('03', 'Completion', `Completed by ${plan.completed_by_name} on ${stamp(plan.completed_at)}.`),
    plan.delivery === 'short' ? outcomeNote(plan) : h('p', { class: 'note' }, 'All bikes delivered.'));
}

// Returns { node, chart } so the screen can destroy the chart when it redraws.
// header: false skips the title block and Completion, for a screen that already shows them (the supervisor's).
// actions: the screen's buttons, status line and forms, placed under the title.
// Sections: 01 Summary, 02 Hourly plan, and 03 Completion only on completed plans.
export function planReport(plan, { header = true, actions = [] } = {}) {
  const s = plan.summary;
  const { box, canvas } = chartBox(`Bikes needed per hour versus a fleet of ${plan.fleet} on ${plan.plan_date}`);
  const rows = plan.hours.map((x) => h('tr', {},
    h('td', {}, hh(x.hr)), h('td', { class: 'num' }, fmt(x.predicted)), h('td', {}, profileTag(x.profile)),
    h('td', { class: 'num' }, fmt(x.bikes_needed)), h('td', {}, actionText(x.action))));

  const addHours = plan.hours.filter((x) => x.action === 'Add bikes').length;
  const node = h('div', {},
    header ? h('div', { class: 'page-head' }, h('div', {}, eyebrow(), h('h1', {}, plan.title)), statusTag(plan.status)) : null,
    actions,
    h('section', { class: 'section' },
      sectionHead('01', 'Summary', `${longDate(plan.plan_date)} · fleet ${fmt(plan.fleet)} bikes`),
      header ? planMeta(plan) : null,
      header ? reviewNote(plan) : null,
      h('div', { class: 'kpis' },
        kpi('Predicted rides', fmt(s.total_predicted), 'over 24 hours'),
        kpi('Peak window', `${ampm(s.peak_window.start_hr)}–${ampm(s.peak_window.end_hr)}`, `${fmt(s.peak_window.rides)} rides`),
        kpi('Most bikes needed', fmt(s.max_bikes_needed), `fleet ${fmt(plan.fleet)} (${signed(plan.fleet - s.max_bikes_needed)})`))),
    h('section', { class: 'section' },
      sectionHead('02', 'Hourly plan', 'Needed = predicted + safety buffer, against the fleet on the street.',
        `${addHours} add-bike hour${addHours === 1 ? '' : 's'}`),
      card(box,
        h('div', { class: 'legend' },
          h('span', {}, h('span', { class: 'line-key' }), 'Bikes needed (predicted + safety buffer)'),
          h('span', {}, h('span', { class: 'line-key ember' }), 'Fleet on the street')),
        profileLegend()),
      table(`Hourly capacity plan for ${plan.plan_date}`, ['Hour', 'Predicted', 'Profile', 'Needed', 'Action'], rows, { numeric: [1, 3] })),
    header && plan.status === 'completed' ? completion(plan) : null);

  const chart = makeChart(canvas, {
    type: 'line',
    data: {
      labels: plan.hours.map((x) => hh(x.hr)),
      datasets: [
        { label: 'Needed', data: plan.hours.map((x) => x.bikes_needed), borderColor: COLORS.deep, pointRadius: 2, pointBackgroundColor: COLORS.deep },
        { label: 'Fleet', data: plan.hours.map(() => plan.fleet), borderColor: COLORS.emberText, borderDash: [5, 4], borderWidth: 1.25 },   // the darker ember: 3:1 or more on every demand band
      ],
    },
    options: {
      layout: { padding: { right: 56, top: STRIP } },
      interaction: { mode: 'index', intersect: false },
      plugins: { profileBands: { profiles: plan.hours.map((x) => x.profile) }, endLabels: { enabled: true } },
      scales: { x: axis(null, { grid: { display: false }, ticks: { maxRotation: 0, maxTicksLimit: 12 } }), y: axis('Bikes', { beginAtZero: true }) },
    },
  });
  return { node, chart };
}

// Compact list of plans used by every role
export function planRows(plans, onOpen, { showPlanner = false } = {}) {
  return plans.map((p) => h('tr', {
    class: 'clickable', tabindex: '0', onClick: () => onOpen(p),
    onKeydown: (e) => { if (e.key === 'Enter') onOpen(p); },
  },
  h('td', {}, h('a', { href: '#', onClick: (e) => e.preventDefault() }, p.title)),
  showPlanner ? h('td', {}, p.planner_name) : null,
  h('td', { class: 'mono' }, p.plan_date), h('td', { class: 'num' }, fmt(p.fleet)), h('td', { class: 'num' }, fmt(p.max_bikes_needed)),
  h('td', {}, statusTag(p.status), ' ', shortfallTag(p)), h('td', { class: 'muted' }, stamp(p.updated_at))));
}

export const planHeaders = (showPlanner) => ['Title', showPlanner ? 'Planner' : null, 'Plan date', 'Fleet', 'Most needed', 'Status', 'Updated'].filter(Boolean);
