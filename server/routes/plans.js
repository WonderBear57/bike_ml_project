// Capacity plans: planner creates and submits, admin reviews, supervisor completes.
// Status changes run in a transaction with SELECT ... FOR UPDATE, so two people cannot move the same plan at once.
const express = require('express');
const { query, transaction } = require('../db');
const { allow, can } = require('../auth');
const { badRequest, notFound, forbidden } = require('../errors');
const { buildPlanHours, planSummary, loadBuffer, usualDemand, completionOutcome } = require('../services/capacity');
const { transition, isEditable, plannerCanDelete, canView, planScope } = require('../services/workflow');
const v = require('../validate');

const router = express.Router();

// buffer_used is deliberately not selected: the multiplier stays on the server (plan rows carry bikes_needed)
const PLAN_COLUMNS = `p.id, p.planner_id, u.name AS planner_name, p.run_id, p.plan_date, p.title, p.fleet, p.status,
  p.review_note, r.name AS reviewed_by_name, p.reviewed_at, c.name AS completed_by_name, p.completed_at, p.delivery, p.delivery_note,
  p.created_at, p.updated_at`;
const PLAN_JOINS = `FROM capacity_plans p JOIN users u ON u.id = p.planner_id
  LEFT JOIN users r ON r.id = p.reviewed_by LEFT JOIN users c ON c.id = p.completed_by`;

async function loadPlan(id, user) {
  const [plan] = await query(`SELECT ${PLAN_COLUMNS} ${PLAN_JOINS} WHERE p.id = ?`, [id]);
  if (!plan || !canView(user, plan)) throw notFound('This plan does not exist or is not visible to you.');
  const hours = await query(
    'SELECT hr, predicted, usual, profile, bikes_needed, balance, action FROM capacity_plan_hours WHERE plan_id = ? ORDER BY hr', [id]);
  return { ...plan, hours, summary: planSummary(hours) };
}

const insertHours = (conn, planId, hours) => conn.query(
  'INSERT INTO capacity_plan_hours (plan_id, hr, predicted, usual, profile, bikes_needed, balance, action) VALUES ?',
  [hours.map((h) => [planId, h.hr, h.predicted, h.usual, h.profile, h.bikes_needed, h.balance, h.action])]);

router.get('/', allow('plan.read'), async (req, res) => {
  const [where, params] = planScope(req.user);
  const order = {
    planner: 'p.updated_at DESC',
    admin: "FIELD(p.status, 'submitted', 'approved', 'rejected', 'completed'), p.updated_at DESC",
    supervisor: "FIELD(p.status, 'approved', 'completed'), p.plan_date",
  }[req.user.role];
  res.json(await query(
    `SELECT ${PLAN_COLUMNS}, SUM(h.balance < 0) AS hours_short, MAX(h.bikes_needed) AS max_bikes_needed, SUM(h.predicted) AS total_predicted
     ${PLAN_JOINS} LEFT JOIN capacity_plan_hours h ON h.plan_id = p.id
     WHERE ${where} GROUP BY p.id ORDER BY ${order}`, params));
});

router.get('/:id', allow('plan.read'), async (req, res) => {
  res.json(await loadPlan(v.id(req.params.id), req.user));
});

// Create a draft from one day of a saved forecast run
router.post('/', allow('plan.write'), async (req, res) => {
  const runId = v.id(req.body.run_id, 'Forecast');
  const planDate = v.date(req.body.plan_date, 'Plan date');
  const title = v.text(req.body.title, 120, 'Title');
  const fleet = v.integer(req.body.fleet, 1, 100000, 'Street fleet');

  const [run] = await query('SELECT id FROM forecast_runs WHERE id = ? AND user_id = ?', [runId, req.user.id]);
  if (!run) throw notFound('This forecast does not exist or belongs to someone else.');
  const forecast = await query(
    `SELECT h.hr, h.predicted, h.profile, p.avg_demand FROM forecast_hours h
     JOIN demand_profiles p ON p.weekday = DAYOFWEEK(h.date) - 1 AND p.hr = h.hr
     WHERE h.run_id = ? AND h.date = ? ORDER BY h.hr`, [runId, planDate]);
  if (forecast.length !== 24) throw badRequest('Pick a date that is part of this forecast.');

  const buffer = await loadBuffer();
  const hours = buildPlanHours(forecast.map((h) => ({ ...h, usual: usualDemand(h.avg_demand) })), fleet, buffer.multiplier);
  const planId = await transaction(async (conn) => {
    const [result] = await conn.query(
      'INSERT INTO capacity_plans (planner_id, run_id, plan_date, title, fleet, buffer_used) VALUES (?, ?, ?, ?, ?, ?)',
      [req.user.id, runId, planDate, title, fleet, buffer.multiplier]);
    await insertHours(conn, result.insertId, hours);
    return result.insertId;
  });
  res.status(201).json(await loadPlan(planId, req.user));
});

// Edit a draft: title and/or fleet. Bikes needed stay (same buffer); balance and action are recomputed.
router.patch('/:id', allow('plan.write'), async (req, res) => {
  const plan = await loadPlan(v.id(req.params.id), req.user);
  if (!isEditable(plan.status)) throw badRequest(`Only a draft can be edited; this plan is ${plan.status}.`);
  const title = req.body.title !== undefined ? v.text(req.body.title, 120, 'Title') : plan.title;
  const fleet = req.body.fleet !== undefined ? v.integer(req.body.fleet, 1, 100000, 'Street fleet') : plan.fleet;
  const [stored] = await query('SELECT buffer_used FROM capacity_plans WHERE id = ?', [plan.id]);   // not in PLAN_COLUMNS
  const hours = buildPlanHours(plan.hours, fleet, stored.buffer_used);
  await transaction(async (conn) => {
    await conn.query('UPDATE capacity_plans SET title = ?, fleet = ? WHERE id = ?', [title, fleet, plan.id]);
    await conn.query('DELETE FROM capacity_plan_hours WHERE plan_id = ?', [plan.id]);
    await insertHours(conn, plan.id, hours);
  });
  res.json(await loadPlan(plan.id, req.user));
});

router.delete('/:id', allow('plan.delete'), async (req, res) => {
  const plan = await loadPlan(v.id(req.params.id), req.user);
  if (req.user.role === 'planner' && !plannerCanDelete(plan.status)) {
    throw forbidden(`Only drafts can be deleted by the planner; this plan is ${plan.status}.`);
  }
  await query('DELETE FROM capacity_plans WHERE id = ?', [plan.id]);
  res.json({ ok: true });
});

// One function for every status change: lock the row, check role + ownership + current status, update.
async function changeStatus(req, action, extraSql = '', extraParams = []) {
  const id = v.id(req.params.id);
  await transaction(async (conn) => {
    const [[plan]] = await conn.query('SELECT id, planner_id, status FROM capacity_plans WHERE id = ? FOR UPDATE', [id]);
    if (!plan || !canView(req.user, plan)) throw notFound('This plan does not exist or is not visible to you.');
    const move = transition(action, plan.status);
    if (!can(req.user.role, move.permission)) throw forbidden();
    await conn.query(`UPDATE capacity_plans SET status = ?${extraSql} WHERE id = ?`, [move.to, ...extraParams, id]);
  });
  return loadPlan(id, req.user);
}

router.post('/:id/submit', allow('plan.write'), async (req, res) => {
  res.json(await changeStatus(req, 'submit'));
});

router.post('/:id/reopen', allow('plan.write'), async (req, res) => {
  res.json(await changeStatus(req, 'reopen'));         // the review note stays visible while revising
});

router.post('/:id/review', allow('plan.review'), async (req, res) => {
  const decision = req.body.decision;
  if (!['approve', 'reject'].includes(decision)) throw badRequest('Decision must be approve or reject.');
  const note = decision === 'reject'
    ? v.text(req.body.note, 500, 'A note explaining the rejection')
    : (req.body.note ? v.text(req.body.note, 500, 'Note') : null);
  res.json(await changeStatus(req, decision, ', review_note = ?, reviewed_by = ?, reviewed_at = NOW()', [note, req.user.id]));
});

// {delivery: 'full'} from "Mark completed", {delivery: 'short', note} from "Report shortfall". Completing is final,
// so the outcome is read-only afterwards (a second complete is refused by the transition: completed has no way out).
router.post('/:id/complete', allow('plan.complete'), async (req, res) => {
  const { delivery, note } = completionOutcome(req.body);
  res.json(await changeStatus(req, 'complete', ', completed_by = ?, completed_at = NOW(), delivery = ?, delivery_note = ?',
    [req.user.id, delivery, note]));
});

router.get('/:id/export.csv', allow('plan.read'), async (req, res) => {
  const plan = await loadPlan(v.id(req.params.id), req.user);
  const quote = (s) => `"${String(s).replace(/"/g, '""')}"`;
  const lines = [
    `# ${quote(plan.title)}`,
    `# date ${plan.plan_date}, fleet ${plan.fleet}, status ${plan.status}`,
    'hour,predicted,usual,profile,bikes_needed,fleet,balance,action',
    ...plan.hours.map((h) => [`${String(h.hr).padStart(2, '0')}:00`, h.predicted, h.usual, h.profile,
      h.bikes_needed, plan.fleet, h.balance, h.action].join(',')),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="capacity-plan-${plan.id}-${plan.plan_date}.csv"`);
  res.send(lines.join('\r\n') + '\r\n');
});

module.exports = router;
