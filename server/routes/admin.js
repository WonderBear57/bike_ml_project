// Admin user management: list, change role, unlock, reset password, delete.
const crypto = require('node:crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { allow } = require('../auth');
const { planScope } = require('../services/workflow');
const { badRequest, notFound, conflict } = require('../errors');
const v = require('../validate');

const router = express.Router();
router.use(allow('users'));

async function findUser(id) {
  const [user] = await query('SELECT id, name, email, role FROM users WHERE id = ?', [id]);
  if (!user) throw notFound('This user does not exist.');
  return user;
}

// The plan count leaves out drafts: the admin does not see them anywhere
router.get('/users', async (req, res) => {
  const [visible, params] = planScope(req.user);
  res.json(await query(
    `SELECT u.id, u.name, u.email, u.role, u.failed_attempts, COALESCE(u.locked_until > NOW(), 0) AS is_locked, u.created_at,
            (SELECT COUNT(*) FROM capacity_plans p WHERE p.planner_id = u.id AND ${visible}) AS plans
     FROM users u ORDER BY FIELD(u.role, 'admin', 'planner', 'supervisor'), u.name`, params));
});

router.patch('/users/:id', async (req, res) => {
  const user = await findUser(v.id(req.params.id));
  if (req.body.role !== undefined) {
    if (!['admin', 'planner', 'supervisor'].includes(req.body.role)) throw badRequest('Role must be admin, planner or supervisor.');
    if (user.id === req.user.id) throw badRequest('You cannot change your own role.');   // never lock out the last admin by accident
    await query('UPDATE users SET role = ? WHERE id = ?', [req.body.role, user.id]);
    await query('DELETE FROM sessions WHERE user_id = ?', [user.id]);                    // new role applies at next sign-in
  }
  if (req.body.unlock) await query('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [user.id]);
  res.json(await findUser(user.id));
});

// Generates a one-time temporary password, shown once to the admin, and signs the user out everywhere
router.post('/users/:id/reset-password', async (req, res) => {
  const user = await findUser(v.id(req.params.id));
  const temporary = `Temp-${crypto.randomBytes(4).toString('hex')}9`;
  await query('UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?',
    [await bcrypt.hash(temporary, 10), user.id]);
  await query('DELETE FROM sessions WHERE user_id = ?', [user.id]);
  res.json({ temporary_password: temporary });
});

// Approved and completed plans are the record of what was done in the city, so their owner is kept.
// Otherwise deleting a user removes their sessions, forecasts, drafts, studio runs, service bookings (ON DELETE CASCADE).
// Provisional: the final policy (keep, deactivate or anonymise) is still open; see docs/PS_COVERAGE.md.
router.delete('/users/:id', async (req, res) => {
  const user = await findUser(v.id(req.params.id));
  if (user.id === req.user.id) throw badRequest('You cannot delete your own account.');
  const [{ kept }] = await query(
    "SELECT COUNT(*) AS kept FROM capacity_plans WHERE planner_id = ? AND status IN ('approved', 'completed')", [user.id]);
  if (kept) throw conflict(`${user.name} owns ${kept} approved or completed plan${kept === 1 ? '' : 's'}, which are kept as a record. Change the role instead.`);
  await query('DELETE FROM users WHERE id = ?', [user.id]);
  res.json({ ok: true });
});

module.exports = router;
