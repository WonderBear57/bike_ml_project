// Register, sign in (with lockout), sign out, current user, change password.
const express = require('express');
const bcrypt = require('bcryptjs');
const config = require('../config');
const { query } = require('../db');
const { AppError, badRequest, conflict } = require('../errors');
const { authenticate, allow, createSession, endSession, afterFailedLogin, checkPassword } = require('../auth');
const v = require('../validate');

const router = express.Router();
const WRONG = 'Email or password is incorrect.';

function email(value) {
  const s = v.text(value, 120, 'Email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw badRequest('Enter a valid email address.');
  return s;
}

router.post('/register', async (req, res) => {
  const name = v.text(req.body.name, 80, 'Name');
  const address = email(req.body.email);
  checkPassword(req.body.password);
  // admins are created by setup only; self-registration offers the two field roles
  if (!['planner', 'supervisor'].includes(req.body.role)) throw badRequest('Choose Planner or Supervisor.');
  const hash = await bcrypt.hash(req.body.password, 10);
  try {
    const result = await query('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [name, address, hash, req.body.role]);
    await createSession(res, result.insertId);
    res.status(201).json({ user: { id: result.insertId, name, email: address, role: req.body.role } });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw conflict('An account with this email already exists. Sign in instead.');
    throw error;
  }
});

router.post('/login', async (req, res) => {
  const address = email(req.body.email);
  if (typeof req.body.password !== 'string' || !req.body.password) throw badRequest('Enter your password.');
  const [user] = await query(
    `SELECT id, name, email, role, password_hash, failed_attempts,
            locked_until > NOW() AS is_locked, CEIL(TIMESTAMPDIFF(SECOND, NOW(), locked_until) / 60) AS minutes_left
     FROM users WHERE email = ?`, [address]);
  if (!user) throw new AppError(401, 'BAD_LOGIN', WRONG);
  if (user.is_locked) {
    throw new AppError(423, 'LOCKED', `Too many failed attempts. Try again in ${user.minutes_left} min, or ask an admin to unlock the account.`);
  }
  if (!(await bcrypt.compare(req.body.password, user.password_hash))) {
    const next = afterFailedLogin(user.failed_attempts);
    await query(
      `UPDATE users SET failed_attempts = ?, locked_until = IF(?, NOW() + INTERVAL ? MINUTE, NULL) WHERE id = ?`,
      [next.failed_attempts, next.lock, config.lockout.minutes, user.id]);
    if (next.lock) throw new AppError(423, 'LOCKED', `Too many failed attempts. The account is locked for ${config.lockout.minutes} minutes.`);
    const left = config.lockout.maxAttempts - next.failed_attempts;
    throw new AppError(401, 'BAD_LOGIN', `${WRONG} ${left} attempt${left === 1 ? '' : 's'} left before a ${config.lockout.minutes}-minute lock.`);
  }
  await query('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [user.id]);
  await createSession(res, user.id);
  res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

router.post('/logout', async (req, res) => {
  await endSession(req, res);
  res.json({ ok: true });
});

router.get('/me', authenticate, (req, res) => res.json({ user: req.user }));

router.post('/change-password', authenticate, allow('account'), async (req, res) => {
  const [user] = await query('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!(await bcrypt.compare(String(req.body.current_password || ''), user.password_hash))) {
    throw badRequest('Your current password is incorrect.');
  }
  checkPassword(req.body.new_password);
  if (req.body.new_password === req.body.current_password) throw badRequest('Choose a password different from the current one.');
  await query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(req.body.new_password, 10), req.user.id]);
  res.json({ ok: true });
});

module.exports = router;
