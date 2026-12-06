// Admin: review plans. Submitted plans come first (the API orders them); approve, or reject with a note.
import { api } from './api.js';
import { h, put, loading, empty, failure, setStatus, table, confirmDialog, pageHead, download } from './ui.js';
import { planReport, planRows, planHeaders } from './plan-view.js';

export function renderReview(root, params) {
  if (params[0]) return renderOne(root, params[0]);
  put(root, pageHead('Review plans'), loading('Loading plans…'));
  api('/plans').then((plans) => {
    const waiting = plans.filter((p) => p.status === 'submitted');
    const others = plans.filter((p) => p.status !== 'submitted');
    const open = (p) => { location.hash = `#/review/${p.id}`; };
    put(root, 
      pageHead('Review plans'),
      h('section', { class: 'section' },
        h('h2', {}, `Waiting for review (${waiting.length})`),
        waiting.length ? table('Plans waiting for review', planHeaders(true), planRows(waiting, open, { showPlanner: true }), { numeric: [3, 4] })
          : empty('Nothing to review', 'Plans that planners send for review appear here first, oldest at the top.')),
      h('section', { class: 'section' },
        h('h2', {}, 'All other plans'),
        others.length ? table('All other plans', planHeaders(true), planRows(others, open, { showPlanner: true }), { numeric: [3, 4] })
          : empty('No reviewed plans yet', 'Approved, rejected and completed plans are listed here after you decide on them.')));
  }, (error) => put(root, pageHead('Review plans'), failure(error, () => renderReview(root, params))));
}

function renderOne(root, id) {
  let chart = null;
  const status = h('p', { class: 'status-line no-print', role: 'status' });

  async function load() {
    put(root, loading('Loading the plan…'));
    try {
      const plan = await api(`/plans/${id}`);
      draw(plan);
    } catch (error) { put(root, backLink(), failure(error, load)); }
  }

  function decisionForm(plan) {
    const note = h('textarea', { id: 'review-note', maxlength: 500, 'aria-describedby': 'note-hint' });
    const send = async (decision) => {
      if (decision === 'reject' && !note.value.trim()) {
        note.setAttribute('aria-invalid', 'true');
        note.focus();
        return setStatus(status, 'Write a note so the planner knows what to change.', true);
      }
      let reviewed;
      try {
        reviewed = await api(`/plans/${plan.id}/review`, { method: 'POST', body: { decision, note: note.value.trim() || undefined } });
        draw(reviewed);
        setStatus(status, decision === 'approve' ? 'Approved. Supervisors can now see it.' : 'Rejected. The planner will see your note.');
      } catch (error) { return setStatus(status, error.message, true); }
      if (decision === 'approve') offerStudioRun(reviewed);
    };
    return h('div', { class: 'panel section no-print' },
      h('h3', {}, 'Decision'),
      h('label', { class: 'field', for: 'review-note' }, h('span', { class: 'label' }, 'Note to the planner')),
      note,
      h('p', { class: 'muted', id: 'note-hint' }, 'Required when rejecting; optional when approving.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onClick: () => send('approve') }, 'Approve'),
        h('button', { class: 'btn danger', type: 'button', onClick: () => send('reject') }, 'Reject with note')));
  }

  // After approving: keep the plan's peak hour as a Studio run? Skipped silently when its forecast was deleted
  // (run_id is then NULL), because the run needs that forecast's weather inputs.
  async function offerStudioRun(plan) {
    if (!plan.run_id) return;
    const save = await confirmDialog('Save this plan to Prediction Studio runs? Studio keeps your newest 3 runs, so the oldest will be removed.', 'Save', 'Not now');
    if (!save) return;
    try {
      const run = await api('/studio/trials/from-plan', { method: 'POST', body: { planId: plan.id } });
      setStatus(status, `Approved and saved to Prediction Studio as "${run.label}".`);
    } catch (error) {
      if (error.status !== 404) setStatus(status, error.message, true);
    }
  }

  function draw(plan) {
    if (chart) chart.destroy();
    const report = planReport(plan, { actions: [
      h('div', { class: 'row no-print section' },
        h('button', { class: 'btn ghost', type: 'button', onClick: () => download(`/api/plans/${plan.id}/export.csv`) }, 'Download CSV'),
        h('button', { class: 'btn ghost', type: 'button', onClick: () => window.print() }, 'Print'),
        h('button', { class: 'btn danger', type: 'button', onClick: async () => {
          if (!(await confirmDialog(`Delete "${plan.title}" (${plan.status})? This cannot be undone.`, 'Delete plan'))) return;
          try { await api(`/plans/${plan.id}`, { method: 'DELETE' }); location.hash = '#/review'; } catch (error) { setStatus(status, error.message, true); }
        } }, 'Delete plan')),
      status,
      plan.status === 'submitted' ? decisionForm(plan) : null] });
    chart = report.chart;
    put(root, backLink(), report.node);
  }

  load();
}

const backLink = () => h('p', { class: 'no-print' }, h('a', { href: '#/review' }, 'All plans'));
