// What each browser may see: the buffer multiplier never, and the admin never a draft plan.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');
const filesIn = (dir) => fs.readdirSync(path.join(__dirname, '..', dir)).map((f) => read(dir, f));

test('the buffer multiplier is never sent to the browser or shown by it', () => {
  // the API: no response object carries a buffer key, and plan rows never select buffer_used
  for (const source of filesIn('server/routes')) assert.doesNotMatch(source, /\bbuffer(_used)?\s*:/);
  assert.doesNotMatch(read('server/routes/plans.js').match(/const PLAN_COLUMNS = `[^`]*`/)[0], /buffer/);
  assert.doesNotMatch(read('server/routes/plans.js'), /buffer \$\{/, 'the CSV header line has no buffer');
  // the frontend: never reads a buffer field, never prints a multiplier
  for (const source of filesIn('frontend/js')) assert.doesNotMatch(source, /buffer_used|\.buffer\b|multiplier|×\$\{/);
});

const { transition, canView, planScope, trialScope, VISIBLE_STATUSES } = require('../server/services/workflow');
const STATUSES = ['draft', 'submitted', 'approved', 'rejected', 'completed'];
const admin = { id: 1, role: 'admin' };
const planner = { id: 2, role: 'planner' };
const supervisor = { id: 3, role: 'supervisor' };

test('the admin sees every status except draft; planner and supervisor rules are unchanged', () => {
  for (const status of STATUSES) {
    assert.strictEqual(canView(admin, { status, planner_id: 2 }), status !== 'draft', `admin / ${status}`);
    assert.strictEqual(canView(supervisor, { status, planner_id: 2 }), ['approved', 'completed'].includes(status), `supervisor / ${status}`);
    assert.strictEqual(canView(planner, { status, planner_id: 2 }), true, `own plan / ${status}`);
    assert.strictEqual(canView(planner, { status, planner_id: 9 }), false, `someone else's plan / ${status}`);
  }
});

test('lists and counts use the same rule as single plans (one shared condition)', () => {
  assert.deepStrictEqual(planScope(admin), ['p.status IN (?)', [VISIBLE_STATUSES.admin]]);
  assert.ok(!VISIBLE_STATUSES.admin.includes('draft'));
  assert.deepStrictEqual(planScope(supervisor, 'x'), ['x.status IN (?)', [['approved', 'completed']]]);
  assert.deepStrictEqual(planScope(planner), ['p.planner_id = ?', [2]]);
  // every route that loads or counts plans goes through canView or planScope, none keeps its own status list
  for (const file of ['routes/plans.js', 'routes/admin.js', 'routes/studio.js', 'services/overview.js']) {
    const source = read('server', file);
    assert.match(source, /canView|planScope/, file);
    assert.doesNotMatch(source, /role === 'admin'\) return true/, file);
  }
});

test('a draft appears for the admin when sent and disappears again when reopened', () => {
  let plan = { planner_id: 2, status: 'draft' };
  assert.strictEqual(canView(admin, plan), false);
  plan = { ...plan, status: transition('submit', plan.status).to };
  assert.strictEqual(canView(admin, plan), true);
  plan = { ...plan, status: transition('reject', plan.status).to };
  assert.strictEqual(canView(admin, plan), true);
  plan = { ...plan, status: transition('reopen', plan.status).to };
  assert.strictEqual(canView(admin, plan), false, 'a reopened plan is a draft again');
});

// ---------- Prediction Studio runs: a planner sees only their own; the admin keeps the shared list of admins' runs
test('studio runs: a planner is scoped to their own runs, the admin to the shared admin list', () => {
  assert.deepStrictEqual(trialScope(planner), ['t.user_id = ?', [2]]);
  assert.deepStrictEqual(trialScope({ id: 9, role: 'planner' }, 'x'), ['x.user_id = ?', [9]]);
  const [adminSql, adminParams] = trialScope(admin);
  assert.match(adminSql, /role = 'admin'/);
  assert.deepStrictEqual(adminParams, []);
});

test('studio: the list, compare, delete and "Edit inputs" all use the run scope; from-plan stays admin-only', () => {
  const source = read('server/routes/studio.js');
  for (const route of ["router.get('/trials'", "router.post('/compare'", "router.delete('/trials/:id'", 'async function visibleTrial']) {
    const body = source.slice(source.indexOf(route), source.indexOf('\n}', source.indexOf(route)));
    assert.match(body, /trialScope\(/, route);
  }
  assert.match(source, /router\.post\('\/trials\/from-plan', allow\('studio\.from-plan'\)/);
  // an edited run is labelled "Edited: <label>" and saved as source 'edited' through saveTrial, so the 3-run cap applies
  assert.match(source, /source: 'edited'/);
  assert.match(source, /Edited: \$\{label\.replace\(\/\^Edited: \/, ''\)\}/);
});

test('overview: first tab and landing page for the planner and the admin; the supervisor is unchanged', () => {
  const app = read('frontend/js/app.js');
  assert.match(app, /planner: \[\['overview', 'Overview', renderOverview\]/);
  assert.match(app, /admin: \[\['overview', 'Overview', renderOverview\]/);
  assert.match(app, /supervisor: \[\['checklist', 'Approved plans', renderChecklist\]\]/);
  // every block's title is a link stretched over the block (keyboard reachable) with a visible focus ring
  assert.match(read('frontend/js/overview.js'), /h\('a', \{ class: 'block-link', href \}/);
  assert.match(read('frontend/css/style.css'), /\.block-link::after \{ content: ""; position: absolute; inset: 0;/);
  assert.match(read('frontend/css/style.css'), /\.block-link:focus-visible::after \{ outline: 2px solid/);
});
