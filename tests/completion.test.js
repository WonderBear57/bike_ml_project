// Completing a plan: "Mark completed" (all bikes delivered) or "Report shortfall" (not all, optional note of up to 120
// characters). Pure rules plus a few source checks, no database: the route = allow('plan.complete') + the 'complete'
// transition + completionOutcome, so testing those three tests the route.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { completionOutcome } = require('../server/services/capacity');
const { transition, canView } = require('../server/services/workflow');
const { can, PERMISSIONS } = require('../server/auth');

const status = (code) => (error) => error.status === code;
const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');

test('outcome: Mark completed is "full" (also the default) and keeps no note', () => {
  assert.deepStrictEqual(completionOutcome({ delivery: 'full' }), { delivery: 'full', note: null });
  assert.deepStrictEqual(completionOutcome({}), { delivery: 'full', note: null });
  assert.deepStrictEqual(completionOutcome(undefined), { delivery: 'full', note: null });
  assert.deepStrictEqual(completionOutcome({ delivery: 'full', note: 'ignored' }), { delivery: 'full', note: null });
});

test('outcome: Report shortfall is "short", with or without a note', () => {
  assert.deepStrictEqual(completionOutcome({ delivery: 'short', note: 'Van broke down at 8' }), { delivery: 'short', note: 'Van broke down at 8' });
  assert.deepStrictEqual(completionOutcome({ delivery: 'short' }), { delivery: 'short', note: null });
  assert.deepStrictEqual(completionOutcome({ delivery: 'short', note: '   ' }), { delivery: 'short', note: null }, 'blank note = no note');
  assert.deepStrictEqual(completionOutcome({ delivery: 'short', note: '  late van ' }), { delivery: 'short', note: 'late van' });
});

test('outcome: the note is at most 120 characters, and must be text', () => {
  assert.strictEqual(completionOutcome({ delivery: 'short', note: 'x'.repeat(120) }).note.length, 120);
  assert.throws(() => completionOutcome({ delivery: 'short', note: 'x'.repeat(121) }), status(400));
  assert.throws(() => completionOutcome({ delivery: 'short', note: 42 }), status(400));
});

test('outcome: anything other than full or short is a 400', () => {
  for (const delivery of ['partial', '', null, 1]) assert.throws(() => completionOutcome({ delivery }), status(400), String(delivery));
});

test('only a supervisor can complete, and only an approved plan', () => {
  assert.deepStrictEqual(['admin', 'planner', 'supervisor'].filter((r) => can(r, 'plan.complete')), ['supervisor']);
  assert.strictEqual(transition('complete', 'approved').to, 'completed');
  for (const s of ['draft', 'submitted', 'rejected']) assert.throws(() => transition('complete', s), status(409), s);
});

test('read-only after completion: a second complete (either button) is refused', () => {
  assert.throws(() => transition('complete', 'completed'), status(409));
  for (const action of ['submit', 'reopen', 'approve', 'reject']) assert.throws(() => transition(action, 'completed'), status(409), action);
});

test('the planner (owner) and the admin can view a completed plan with its outcome, but not change it', () => {
  const plan = { planner_id: 2, status: 'completed', delivery: 'short', delivery_note: 'late van' };
  assert.ok(canView({ id: 2, role: 'planner' }, plan));
  assert.ok(canView({ id: 1, role: 'admin' }, plan));
  assert.ok(!canView({ id: 3, role: 'planner' }, plan), 'another planner does not see it');
  for (const role of ['planner', 'admin']) assert.ok(!can(role, 'plan.complete'), role);
  // the plan payload every role reads carries the outcome
  assert.match(read('server', 'routes', 'plans.js'), /p\.delivery, p\.delivery_note/);
});

test('the complete route stores what completionOutcome returns, through placeholders', () => {
  const src = read('server', 'routes', 'plans.js');
  assert.match(src, /completionOutcome\(req\.body\)/);
  assert.match(src, /delivery = \?, delivery_note = \?/);
});

test('per-hour delivery reports are gone: no table, no endpoints, no permission, no screen calls', () => {
  assert.ok(!/delivery_reports/.test(read('sql', 'schema.sql')));
  assert.match(read('sql', 'schema.sql'), /delivery\s+ENUM\('full', 'short'\) NULL/);
  assert.match(read('sql', 'schema.sql'), /delivery_note VARCHAR\(120\) NULL/);
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'server', 'routes', 'reports.js')));
  assert.ok(!Object.keys(PERMISSIONS).some((p) => p.startsWith('reports')));
  for (const file of fs.readdirSync(path.join(__dirname, '..', 'frontend', 'js'))) {
    assert.ok(!/\/reports|acknowledge/.test(read('frontend', 'js', file)), file);
  }
});
