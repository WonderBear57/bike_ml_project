// Roles and sign-in rules, tested as pure functions (no database).
const test = require('node:test');
const assert = require('node:assert');
const { PERMISSIONS, can, afterFailedLogin, checkPassword } = require('../server/auth');

// The full matrix written out by hand: if someone edits PERMISSIONS, this table must be edited on purpose too
const EXPECTED = {
  account: { admin: true, planner: true, supervisor: true },
  realtime: { admin: true, planner: true, supervisor: false },
  forecast: { admin: false, planner: true, supervisor: false },
  'plan.write': { admin: false, planner: true, supervisor: false },
  'plan.read': { admin: true, planner: true, supervisor: true },
  'plan.delete': { admin: true, planner: true, supervisor: false },
  'plan.review': { admin: true, planner: false, supervisor: false },
  'plan.complete': { admin: false, planner: false, supervisor: true },
  bookings: { admin: false, planner: false, supervisor: true },
  overview: { admin: true, planner: true, supervisor: false },
  studio: { admin: true, planner: true, supervisor: false },
  'studio.from-plan': { admin: true, planner: false, supervisor: false },
  insights: { admin: true, planner: false, supervisor: false },
  users: { admin: true, planner: false, supervisor: false },
};

test('permission matrix matches the specification for every role', () => {
  assert.deepStrictEqual(Object.keys(PERMISSIONS).sort(), Object.keys(EXPECTED).sort());
  for (const [permission, roles] of Object.entries(EXPECTED)) {
    for (const [role, allowed] of Object.entries(roles)) {
      assert.strictEqual(can(role, permission), allowed, `${role} / ${permission}`);
    }
  }
});

test('unknown permissions and unknown roles are denied', () => {
  assert.strictEqual(can('admin', 'delete-everything'), false);
  assert.strictEqual(can('guest', 'plan.read'), false);
});

test('the 5th consecutive failed sign-in locks the account and restarts the count', () => {
  let failed = 0;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const next = afterFailedLogin(failed);
    assert.deepStrictEqual(next, { failed_attempts: attempt, lock: false });
    failed = next.failed_attempts;
  }
  assert.deepStrictEqual(afterFailedLogin(failed), { failed_attempts: 0, lock: true });
});

test('password rules: 8+ characters, a letter and a digit, at most 72 bytes', () => {
  assert.doesNotThrow(() => checkPassword('Planner@2026'));
  assert.throws(() => checkPassword('Ab1'), /at least 8/);
  assert.throws(() => checkPassword('abcdefgh'), /letter and one digit/);
  assert.throws(() => checkPassword('12345678'), /letter and one digit/);
  assert.throws(() => checkPassword(`a1${'x'.repeat(71)}`), /72 bytes/);
  assert.throws(() => checkPassword(undefined), /at least 8/);
});
