// Service-window bookings: a supervisor books a job (battery swap, repair ...) into a Low-hour window of an approved plan.
// Every change locks the plan row first, so a booking cannot slip in while the plan is being completed,
// and two supervisors cannot both take the last place in a window.
const express = require('express');
const { query, transaction } = require('../db');
const { allow } = require('../auth');
const { notFound } = require('../errors');
const { lowWindows, checkBooking } = require('../services/capacity');
const v = require('../validate');

const router = express.Router();

const BOOKING_SQL = `SELECT b.id, b.plan_id, b.supervisor_id, u.name AS supervisor_name, b.window_start, b.window_end,
  b.job_type, b.bikes, b.created_at, b.updated_at FROM service_bookings b JOIN users u ON u.id = b.supervisor_id`;

// The plan with its Low windows, as supervisors see it (approved or completed only)
async function planForBooking(conn, planId) {
  const [[plan]] = await conn.query(
    "SELECT id, status, fleet FROM capacity_plans WHERE id = ? AND status IN ('approved', 'completed') FOR UPDATE", [planId]);
  if (!plan) throw notFound('This plan does not exist or is not visible to you.');
  const [hours] = await conn.query('SELECT hr, predicted, profile FROM capacity_plan_hours WHERE plan_id = ? ORDER BY hr', [planId]);
  return { ...plan, low_windows: lowWindows(hours) };
}

// The booking and its plan, both locked; the plan row is locked first, like every other change
async function bookingForChange(conn, id) {
  const [[found]] = await conn.query('SELECT plan_id FROM service_bookings WHERE id = ?', [id]);
  if (!found) throw notFound('This booking does not exist.');
  const plan = await planForBooking(conn, found.plan_id);
  const [[booking]] = await conn.query('SELECT * FROM service_bookings WHERE id = ? FOR UPDATE', [id]);
  if (!booking) throw notFound('This booking does not exist.');
  return { plan, booking };
}

const oneBooking = async (id) => (await query(`${BOOKING_SQL} WHERE b.id = ?`, [id]))[0];

// All supervisors see all bookings of a plan
router.get('/plans/:id/bookings', allow('bookings'), async (req, res) => {
  const [plan] = await query("SELECT id FROM capacity_plans WHERE id = ? AND status IN ('approved', 'completed')", [v.id(req.params.id)]);
  if (!plan) throw notFound('This plan does not exist or is not visible to you.');
  res.json(await query(`${BOOKING_SQL} WHERE b.plan_id = ? ORDER BY b.window_start, b.id`, [plan.id]));
});

router.post('/plans/:id/bookings', allow('bookings'), async (req, res) => {
  const { window_start, window_end, job_type, bikes } = req.body;
  const id = await transaction(async (conn) => {
    const plan = await planForBooking(conn, v.id(req.params.id));
    const [[{ n }]] = await conn.query(
      'SELECT COUNT(*) AS n FROM service_bookings WHERE plan_id = ? AND window_start = ? AND window_end = ?', [plan.id, window_start, window_end]);
    checkBooking({ userId: req.user.id, plan, change: { window_start, window_end, job_type, bikes }, sameWindow: n });
    const [saved] = await conn.query(
      'INSERT INTO service_bookings (plan_id, supervisor_id, window_start, window_end, job_type, bikes) VALUES (?, ?, ?, ?, ?, ?)',
      [plan.id, req.user.id, window_start, window_end, job_type, bikes]);
    return saved.insertId;
  });
  res.status(201).json(await oneBooking(id));
});

// Edit the job type and the number of bikes; the window stays the one that was booked
router.patch('/bookings/:id', allow('bookings'), async (req, res) => {
  const id = v.id(req.params.id);
  await transaction(async (conn) => {
    const { plan, booking } = await bookingForChange(conn, id);
    const change = { window_start: booking.window_start, window_end: booking.window_end,
      job_type: req.body.job_type ?? booking.job_type, bikes: req.body.bikes ?? booking.bikes };
    checkBooking({ userId: req.user.id, plan, change, ownerId: booking.supervisor_id });
    await conn.query('UPDATE service_bookings SET job_type = ?, bikes = ? WHERE id = ?', [change.job_type, change.bikes, id]);
  });
  res.json(await oneBooking(id));
});

router.delete('/bookings/:id', allow('bookings'), async (req, res) => {
  const id = v.id(req.params.id);
  await transaction(async (conn) => {
    const { plan, booking } = await bookingForChange(conn, id);
    checkBooking({ userId: req.user.id, plan, ownerId: booking.supervisor_id });
    await conn.query('DELETE FROM service_bookings WHERE id = ?', [id]);
  });
  res.json({ ok: true });
});

module.exports = router;
