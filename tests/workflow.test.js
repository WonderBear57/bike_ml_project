// Capacity-plan state machine: draft -> submitted -> approved | rejected (-> draft) -> completed
const test = require('node:test');
const assert = require('node:assert');
const { TRANSITIONS, transition, isEditable, plannerCanDelete } = require('../server/services/workflow');
const { can } = require('../server/auth');

const STATUSES = ['draft', 'submitted', 'approved', 'rejected', 'completed'];

test('the five allowed moves', () => {
  assert.strictEqual(transition('submit', 'draft').to, 'submitted');
  assert.strictEqual(transition('approve', 'submitted').to, 'approved');
  assert.strictEqual(transition('reject', 'submitted').to, 'rejected');
  assert.strictEqual(transition('reopen', 'rejected').to, 'draft');
  assert.strictEqual(transition('complete', 'approved').to, 'completed');
});

test('every other (move, status) pair is refused with 409', () => {
  for (const [action, move] of Object.entries(TRANSITIONS)) {
    for (const status of STATUSES.filter((s) => s !== move.from)) {
      assert.throws(() => transition(action, status), (error) => error.status === 409, `${action} from ${status}`);
    }
  }
});

test('409 message names both statuses with the right article', () => {
  assert.throws(() => transition('approve', 'approved'), { message: 'An approved plan cannot be approved; only a submitted plan can.' });
  assert.throws(() => transition('complete', 'draft'), { message: 'A draft plan cannot be completed; only an approved plan can.' });
});

test('an unknown action is a 400, not a crash', () => {
  assert.throws(() => transition('publish', 'draft'), (error) => error.status === 400);
});

test('each move belongs to exactly one role', () => {
  const owner = (action) => ['admin', 'planner', 'supervisor'].filter((role) => can(role, TRANSITIONS[action].permission));
  assert.deepStrictEqual(owner('submit'), ['planner']);
  assert.deepStrictEqual(owner('reopen'), ['planner']);
  assert.deepStrictEqual(owner('approve'), ['admin']);
  assert.deepStrictEqual(owner('reject'), ['admin']);
  assert.deepStrictEqual(owner('complete'), ['supervisor']);
});

test('a completed plan is final: no move starts from it', () => {
  assert.ok(Object.values(TRANSITIONS).every((move) => move.from !== 'completed'));
});

test('only drafts can be edited, and only drafts can be deleted by the planner', () => {
  for (const status of STATUSES) {
    assert.strictEqual(isEditable(status), status === 'draft');
    assert.strictEqual(plannerCanDelete(status), status === 'draft');
  }
});
