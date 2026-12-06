// Authentication (who are you?) and authorisation (what may your role do?).
// A login creates a random session token: the browser keeps it in an HttpOnly cookie,
// the database keeps only its SHA-256 hash, so a leaked table cannot be replayed.
const crypto = require('node:crypto');
const config = require('./config');
const { query } = require('./db');
const { AppError, badRequest, forbidden } = require('./errors');

const COOKIE = 'sm_session';

// The permission matrix: the API checks this on every request; the UI only hides what you cannot use.
const PERMISSIONS = {
  account: ['admin', 'planner', 'supervisor'],   // change own password
  realtime: ['planner', 'admin'],                // weather and calendar lookups
  forecast: ['planner'],                         // only planners forecast
  'plan.write': ['planner'],                     // create, edit, submit, revise own plans
  'plan.read': ['planner', 'admin', 'supervisor'],  // each role sees a different subset
  'plan.delete': ['planner', 'admin'],           // planner: own drafts; admin: any plan
  'plan.review': ['admin'],
  'plan.complete': ['supervisor'],              // with all bikes delivered or with a shortfall
  bookings: ['supervisor'],                      // service-window bookings on approved plans
  overview: ['admin', 'planner'],                // landing-page blocks
  studio: ['admin', 'planner'],                  // samples, own inputs, saved runs, compare (planner: own runs only)
  'studio.from-plan': ['admin'],                 // an approved plan as a run
  insights: ['admin'],
  users: ['admin'],
};

function can(role, permission) {
  return (PERMISSIONS[permission] || []).includes(role);
}

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

function readCookie(req, name) {
  const pair = (req.headers.cookie || '').split(';').map((p) => p.trim()).find((p) => p.startsWith(name + '='));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : null;
}

async function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, NOW() + INTERVAL ? HOUR)',
    [hashToken(token), userId, config.sessionHours]);
  res.setHeader('Set-Cookie',
    `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${config.sessionHours * 3600}`);
}

async function endSession(req, res) {
  const token = readCookie(req, COOKIE);
  if (token) await query('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]);
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

// Middleware: attaches req.user or answers 401
async function authenticate(req, res, next) {
  const token = readCookie(req, COOKIE);
  const rows = token ? await query(
    `SELECT u.id, u.name, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > NOW()`, [hashToken(token)]) : [];
  if (!rows.length) throw new AppError(401, 'UNAUTHENTICATED', 'Your session has ended. Sign in again.');
  req.user = rows[0];
  next();
}

// Middleware factory: allow('forecast') lets only roles listed for 'forecast' through
function allow(permission) {
  return (req, res, next) => {
    if (!can(req.user.role, permission)) throw forbidden();
    next();
  };
}

// Lockout rule as a pure function, so it can be tested without a database:
// the 5th consecutive failure locks the account and restarts the count.
function afterFailedLogin(failedAttempts) {
  const failed = failedAttempts + 1;
  return failed >= config.lockout.maxAttempts
    ? { failed_attempts: 0, lock: true }
    : { failed_attempts: failed, lock: false };
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 8) throw badRequest('Password must be at least 8 characters.');
  if (Buffer.byteLength(password) > 72) throw badRequest('Password must be at most 72 bytes.'); // bcrypt limit
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) throw badRequest('Password needs at least one letter and one digit.');
}

module.exports = {
  PERMISSIONS, can, allow, authenticate, createSession, endSession, afterFailedLogin, checkPassword, hashToken,
};
