// Planner: own capacity plans. List at #/plans, one plan at #/plans/:id.
import { api } from './api.js';
import { h, put, loading, empty, failure, setStatus, field, table, confirmDialog, pageHead, download } from './ui.js';
import { planReport, planRows, planHeaders } from './plan-view.js';

export function renderPlans(root, params) {
  if (params[0]) return renderPlan(root, params[0]);
  put(root, pageHead('Capacity plans'), loading('Loading your plans…'));
  api('/plans').then((plans) => {
    put(root, pageHead('Capacity plans', h('a', { class: 'btn ghost', href: '#/forecast' }, 'New forecast')),
      plans.length
        ? table('Your capacity plans', planHeaders(false), planRows(plans, (p) => { location.hash = `#/plans/${p.id}`; }), { numeric: [2, 3] })
        : empty('No capacity plans yet', 'Open a day on the Forecast tab and choose Create capacity plan. Your plans are listed here.'));
  }, (error) => put(root, pageHead('Capacity plans'), failure(error, () => renderPlans(root, params))));
}

function renderPlan(root, id) {
  let chart = null;
  const status = h('p', { class: 'status-line no-print', role: 'status' });

  async function load() {
    put(root, loading('Loading the plan…'));
    try {
      const plan = await api(`/plans/${id}`);
      draw(plan);
    } catch (error) { put(root, backLink(), failure(error, load)); }
  }

  async function act(path, options, doneMessage) {
    try {
      const plan = await api(path, options);
      draw(plan);
      setStatus(status, doneMessage);
    } catch (error) { setStatus(status, error.message, true); }
  }

  function editForm(plan) {
    const title = h('input', { value: plan.title, maxlength: 120, required: true, size: 30 });
    const fleet = h('input', { type: 'number', value: plan.fleet, min: 1, max: 100000, step: 1, required: true });
    // a secondary panel; "Save changes" is secondary because Submit for review is the page's one primary action
    const form = h('form', { class: 'panel no-print section', novalidate: true },
      h('h3', {}, 'Edit draft'),
      h('div', { class: 'row' }, field('Title', title), field('Bikes on the street (fleet)', fleet),
        h('button', { class: 'btn ghost', type: 'submit' }, 'Save changes')),
      h('p', { class: 'muted panel-foot' }, 'Bikes needed stay the same; shortage, surplus and actions are recalculated for the new fleet.'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      act(`/plans/${plan.id}`, { method: 'PATCH', body: { title: title.value, fleet: Number(fleet.value) } }, 'Draft saved.');
    });
    return form;
  }

  function actions(plan) {
    const buttons = [];
    if (plan.status === 'draft') {
      buttons.push(h('button', { class: 'btn', type: 'button', onClick: async () => {
        if (await confirmDialog('Submit this plan to an admin for review? It cannot be edited while it waits.', 'Submit')) {
          act(`/plans/${plan.id}/submit`, { method: 'POST' }, 'Submitted for review.');
        }
      } }, 'Submit for review'));
      buttons.push(h('button', { class: 'btn danger', type: 'button', onClick: async () => {
        if (!(await confirmDialog(`Delete the draft "${plan.title}"?`, 'Delete draft'))) return;
        try { await api(`/plans/${plan.id}`, { method: 'DELETE' }); location.hash = '#/plans'; } catch (error) { setStatus(status, error.message, true); }
      } }, 'Delete draft'));
    }
    if (plan.status === 'rejected') {
      buttons.push(h('button', { class: 'btn', type: 'button', onClick: () => act(`/plans/${plan.id}/reopen`, { method: 'POST' }, 'Back to draft. Make the changes the admin asked for, then submit again.') }, 'Revise plan'));
    }
    buttons.push(h('button', { class: 'btn ghost', type: 'button', onClick: () => download(`/api/plans/${plan.id}/export.csv`) }, 'Download CSV'));
    buttons.push(h('button', { class: 'btn ghost', type: 'button', onClick: () => window.print() }, 'Print'));
    return h('div', { class: 'row no-print section' }, buttons);
  }

  function draw(plan) {
    if (chart) chart.destroy();
    const report = planReport(plan, { actions: [actions(plan), status, plan.status === 'draft' ? editForm(plan) : null] });
    chart = report.chart;
    put(root, backLink(), report.node);
  }

  load();
}

const backLink = () => h('p', { class: 'no-print' }, h('a', { href: '#/plans' }, 'All plans'));
