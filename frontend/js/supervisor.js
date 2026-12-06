// Supervisor: approved plans as a street checklist, the full plan report, the Low-hour service windows with bookings,
// and the two ways to finish: "Mark completed" (all bikes delivered) or "Report shortfall" (not all, with an optional
// note). Either one completes the plan, once; after that everything on it is read-only.
import { api } from './api.js';
import {
  h, put, fmt, hh, longDate, stamp, statusTag, shortfallTag, loading, empty, failure, setStatus, field, table, confirmDialog, pageHead,
  closeButton, download, eyebrow, svgX,
} from './ui.js';
import { windowText, planMeta, reviewNote, outcomeNote, planReport } from './plan-view.js';

const JOB_TYPES = ['Battery swap', 'Repair', 'Cleaning', 'Inspection'];
const PER_WINDOW = 3;            // the API refuses a 4th booking; the Book link disappears at 3
const NOTE_MAX = 120;            // the API refuses a longer shortfall note

// "Report shortfall": a small dialog with one optional note. Resolves to the note ('' for none), or null on cancel.
function shortfallDialog() {
  const note = h('textarea', { id: 'shortfall-note', maxlength: NOTE_MAX, rows: 3, 'aria-describedby': 'shortfall-count' });
  const count = h('p', { id: 'shortfall-count', class: 'muted' }, `0 of ${NOTE_MAX} characters`);
  note.addEventListener('input', () => { count.textContent = `${note.value.length} of ${NOTE_MAX} characters`; });
  const trigger = document.activeElement;          // focus returns to "Report shortfall" when the dialog closes
  return new Promise((resolve) => {
    const finish = (value) => { dialog.close(); dialog.remove(); trigger?.focus(); resolve(value); };
    const dialog = h('dialog', { 'aria-labelledby': 'shortfall-title' },
      h('button', { class: 'icon-btn dialog-x', type: 'button', 'aria-label': 'Close', onClick: () => finish(null) }, svgX()),
      h('h2', { id: 'shortfall-title' }, 'Report shortfall'),
      h('p', {}, 'Completes the plan as "not all bikes delivered". Your name and the time are recorded, and nothing on the plan can change after this.'),
      field('What went wrong (optional)', note),
      count,
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onClick: () => finish(note.value) }, 'Report shortfall'),
        h('button', { class: 'btn ghost', type: 'button', onClick: () => finish(null) }, 'Cancel')));
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(null); });   // Esc
    document.body.append(dialog);
    dialog.showModal();
    note.focus();
  });
}

export function renderChecklist(root, params, user) {
  if (params[0]) return renderOne(root, params[0], user);
  put(root, pageHead('Approved plans'), loading('Loading approved plans…'));
  api('/plans').then((plans) => {
    const rows = plans.map((p) => h('tr', { class: 'clickable', tabindex: '0',
      onClick: () => { location.hash = `#/checklist/${p.id}`; },
      onKeydown: (e) => { if (e.key === 'Enter') location.hash = `#/checklist/${p.id}`; } },
    h('td', { class: 'mono' }, p.plan_date), h('td', {}, h('a', { href: `#/checklist/${p.id}` }, p.title)), h('td', {}, p.planner_name),
    h('td', { class: 'num' }, fmt(p.fleet)), h('td', { class: `num${p.hours_short > 0 ? ' short' : ''}` }, fmt(p.hours_short)),
    h('td', {}, statusTag(p.status), ' ', shortfallTag(p)), h('td', { class: 'muted' }, p.completed_by_name ? `${p.completed_by_name}, ${stamp(p.completed_at)}` : '')));
    put(root, pageHead('Approved plans'),
      rows.length ? table('Approved and completed plans', ['Plan date', 'Title', 'Planner', 'Fleet', 'Add-bike hours', 'Status', 'Completed'], rows, { numeric: [3, 4] })
        : empty('No approved plans yet', 'Plans appear here once an admin approves them, with their street checklist.'));
  }, (error) => put(root, pageHead('Approved plans'), failure(error, () => renderChecklist(root, params, user))));
}

function renderOne(root, id, user) {
  let chart = null;
  const status = h('p', { class: 'status-line no-print', role: 'status' });

  async function load() {
    put(root, loading('Loading the checklist…'));
    try {
      const [plan, bookings] = await Promise.all([api(`/plans/${id}`), api(`/plans/${id}/bookings`)]);
      draw(plan, bookings);
    } catch (error) { put(root, backLink(), failure(error, load)); }
  }

  // After any change: fetch the bookings again (another supervisor may have changed them too) and redraw
  async function refresh(plan, message) {
    try { draw(plan, await api(`/plans/${plan.id}/bookings`)); setStatus(status, message); } catch (error) { setStatus(status, error.message, true); }
  }

  // One "Add bikes" row of the street checklist
  const taskItem = (x) => h('li', {},
    h('span', { class: 'when' }, hh(x.hr)),
    h('div', {}, `Add ${fmt(-x.balance)} bikes: ${fmt(x.bikes_needed)} needed for ${fmt(x.predicted)} predicted rides.`),
    h('span', { class: 'action-add' }, x.action));

  // Inline form for a new booking (booking = null) or for editing one; the window itself is fixed
  function bookingForm(plan, w, booking, close) {
    const msg = h('p', { class: 'status-line', role: 'status' });
    const type = h('select', {}, JOB_TYPES.map((t) => h('option', { value: t, selected: booking?.job_type === t ? true : null }, t)));
    const bikes = h('input', { type: 'number', min: 1, max: plan.fleet, step: 1, required: true, inputmode: 'numeric', value: booking ? booking.bikes : '' });
    const form = h('form', { class: 'panel no-print', novalidate: true },
      h('div', { class: 'spread' }, h('strong', {}, `${booking ? 'Edit' : 'Book'} ${windowText(w)}`), closeButton(close, 'Close the booking form')),
      field('Job type', type),
      field(`Bikes (1 to ${fmt(plan.fleet)})`, bikes),
      h('div', { class: 'row panel-foot' }, h('button', { class: 'btn ghost', type: 'submit' }, booking ? 'Save' : 'Book')),
      msg);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const n = Number(bikes.value);
      if (!(Number.isInteger(n) && n >= 1 && n <= plan.fleet)) {
        bikes.setAttribute('aria-invalid', 'true');
        return setStatus(msg, `Bikes must be a whole number from 1 to ${fmt(plan.fleet)}.`, true);
      }
      try {
        if (booking) await api(`/bookings/${booking.id}`, { method: 'PATCH', body: { job_type: type.value, bikes: n } });
        else await api(`/plans/${plan.id}/bookings`, { method: 'POST', body: { window_start: w.start_hr, window_end: w.end_hr, job_type: type.value, bikes: n } });
        refresh(plan, booking ? 'Booking updated.' : `Booked ${type.value.toLowerCase()} for ${windowText(w)}.`);
      } catch (error) { setStatus(msg, error.message, true); }
    });
    return form;
  }

  // "Battery swap - 40 bikes"; only its creator gets Edit and Cancel, and only while the plan is approved
  function bookingLine(plan, w, b, open) {
    const li = h('li');
    const cancel = async () => {
      if (!(await confirmDialog(`Cancel "${b.job_type} - ${b.bikes} bikes" in ${windowText(w)}?`, 'Cancel booking', 'Keep it'))) return;
      try { await api(`/bookings/${b.id}`, { method: 'DELETE' }); refresh(plan, 'Booking cancelled.'); } catch (error) { setStatus(status, error.message, true); }
    };
    const show = () => put(li,
      h('div', {}, `${b.job_type} - ${fmt(b.bikes)} bikes`),
      h('div', { class: 'muted' }, b.supervisor_id === user.id ? 'booked by you' : `booked by ${b.supervisor_name}`),
      open && b.supervisor_id === user.id
        ? h('div', { class: 'run-actions no-print' },
          h('button', { class: 'link-btn', type: 'button', onClick: () => put(li, bookingForm(plan, w, b, show)) }, 'Edit'),
          h('button', { class: 'link-btn', type: 'button', onClick: cancel }, 'Cancel'))
        : null);
    show();
    return li;
  }

  function windowItem(plan, w, bookings, open) {
    const booked = bookings.filter((b) => b.window_start === w.start_hr && b.window_end === w.end_hr);
    const slot = h('div');
    const canBook = open && booked.length < PER_WINDOW;
    return h('li', {},
      h('div', { class: 'spread' }, h('span', { class: 'run-title' }, windowText(w)), h('span', { class: 'muted' }, `${fmt(w.rides)} rides`)),
      booked.length ? h('ul', { class: 'bookings' }, booked.map((b) => bookingLine(plan, w, b, open))) : null,
      canBook ? h('div', { class: 'run-actions no-print' },
        h('button', { class: 'link-btn', type: 'button', onClick: () => put(slot, bookingForm(plan, w, null, () => put(slot))) }, 'Book')) : null,
      slot);
  }

  function draw(plan, bookings) {
    if (chart) chart.destroy();
    const report = planReport(plan, { header: false });          // the title block is drawn once, below
    chart = report.chart;
    const open = plan.status === 'approved';
    const tasks = plan.hours.filter((x) => x.action === 'Add bikes');
    const windows = plan.summary.low_windows;
    const finish = async (body, message) => {
      try { refresh(await api(`/plans/${plan.id}/complete`, { method: 'POST', body }), message); } catch (error) { setStatus(status, error.message, true); }
    };
    const complete = async () => {
      if (!(await confirmDialog('Mark this plan as completed with all bikes delivered? Your name and the time are recorded, and bookings can no longer change.', 'Mark completed'))) return;
      finish({ delivery: 'full' }, 'Marked completed.');
    };
    const shortfall = async () => {
      const note = await shortfallDialog();
      if (note !== null) finish({ delivery: 'short', note }, 'Completed, not all bikes delivered.');
    };

    put(root,
      backLink(),
      h('div', { class: 'page-head' }, h('div', {}, eyebrow(), h('h1', {}, plan.title)), statusTag(plan.status)),
      h('p', {}, `${longDate(plan.plan_date)} · fleet ${fmt(plan.fleet)} bikes`),
      planMeta(plan),
      reviewNote(plan),
      outcomeNote(plan),
      h('div', { class: 'with-margin' },
        h('div', {},
          h('h2', {}, 'Street checklist'),
          tasks.length
            ? h('ul', { class: 'checklist' }, tasks.map(taskItem))
            : empty('No extra bikes needed', 'The fleet covers every hour of this plan, so there is nothing to add on the street.'),
          h('div', { class: 'row no-print' },
            open ? h('button', { class: 'btn', type: 'button', onClick: complete }, 'Mark completed') : null,
            open ? h('button', { class: 'btn ghost', type: 'button', onClick: shortfall }, 'Report shortfall') : null,
            h('button', { class: 'btn ghost', type: 'button', onClick: () => window.print() }, 'Print'),
            h('button', { class: 'btn ghost', type: 'button', onClick: () => download(`/api/plans/${plan.id}/export.csv`) }, 'Download CSV')),
          open ? null : h('p', { class: 'note' }, `Completed by ${plan.completed_by_name} on ${stamp(plan.completed_at)}. Bookings are read-only.`),
          status),
        h('aside', { class: 'margin print-keep', 'aria-label': 'Low-hour service windows' },
          h('h2', {}, 'Low-hour service windows'),
          h('p', { class: 'note' }, `Hours in the Low demand profile: the quietest time for repairs, cleaning and moving bikes. Up to ${PER_WINDOW} jobs per window.`),
          windows.length
            ? h('ul', { class: 'runs' }, windows.map((w) => windowItem(plan, w, bookings, open)))
            : empty('No quiet windows', 'This day has no hours in the Low demand profile, so no service jobs can be booked.'))),
      h('section', { class: 'section' }, h('h2', {}, 'Plan report'), report.node));
  }

  load();
}

const backLink = () => h('p', { class: 'no-print' }, h('a', { href: '#/checklist' }, 'All approved plans'));
