// Planner forecasts. Every forecast is saved as a run (the backup); opening a day later reads the
// saved rows and never calls the model again.
const express = require('express');
const { query, transaction } = require('../db');
const { allow } = require('../auth');
const { notFound } = require('../errors');
const { WEEKDAYS } = require('../services/calendar');
const { datesBetween, forecastDates, checkRange } = require('../services/forecast');
const { usualDemand, changePercent } = require('../services/capacity');
const v = require('../validate');

const router = express.Router();
router.use(allow('forecast'));

async function ownRun(id, userId) {
  const [run] = await query('SELECT id, title, start_date, end_date, created_at FROM forecast_runs WHERE id = ? AND user_id = ?', [id, userId]);
  if (!run) throw notFound('This forecast does not exist or belongs to someone else.');
  return run;
}

// run + one summary line per day (total rides, peak hour, weather source, holiday)
async function runSummary(run) {
  const hours = await query('SELECT date, hr, predicted, weather_source FROM forecast_hours WHERE run_id = ? ORDER BY date, hr', [run.id]);
  const holidays = await query('SELECT holiday_date, name FROM holiday_cache WHERE holiday_date BETWEEN ? AND ?', [run.start_date, run.end_date]);
  const days = [];
  for (const h of hours) {
    let day = days.at(-1);
    if (!day || day.date !== h.date) {
      day = { date: h.date, total: 0, peak_hr: h.hr, peak_rides: -1, weather_source: h.weather_source,
        holiday_name: holidays.find((x) => x.holiday_date === h.date)?.name || null };
      days.push(day);
    }
    day.total += h.predicted;
    if (h.predicted > day.peak_rides) Object.assign(day, { peak_hr: h.hr, peak_rides: h.predicted });
  }
  return { ...run, days };
}

router.post('/', async (req, res) => {
  const start = v.date(req.body.start_date, 'Start date');
  const end = req.body.end_date ? v.date(req.body.end_date, 'End date') : start;
  checkRange(start, end);
  const title = req.body.title ? v.text(req.body.title, 120, 'Title') : (start === end ? `Forecast ${start}` : `Forecast ${start} to ${end}`);

  const { hours } = await forecastDates(datesBetween(start, end));

  const runId = await transaction(async (conn) => {
    const [result] = await conn.query('INSERT INTO forecast_runs (user_id, title, start_date, end_date) VALUES (?, ?, ?, ?)',
      [req.user.id, title, start, end]);
    await conn.query(
      `INSERT INTO forecast_hours (run_id, date, hr, holiday, workingday, temp, hum, windspeed, weathersit, weather_source, predicted, profile) VALUES ?`,
      [hours.map((h) => [result.insertId, h.date, h.hr, h.holiday, h.workingday, h.temp, h.hum, h.windspeed, h.weathersit, h.weather_source, h.predicted, h.profile])]);
    return result.insertId;
  });
  res.status(201).json(await runSummary(await ownRun(runId, req.user.id)));
});

router.get('/', async (req, res) => {
  res.json(await query(
    `SELECT r.id, r.title, r.start_date, r.end_date, r.created_at,
            COUNT(DISTINCT h.date) AS days, COALESCE(SUM(h.predicted), 0) AS total_rides,
            (SELECT COUNT(*) FROM capacity_plans p WHERE p.run_id = r.id) AS plans
     FROM forecast_runs r LEFT JOIN forecast_hours h ON h.run_id = r.id
     WHERE r.user_id = ? GROUP BY r.id ORDER BY r.created_at DESC, r.id DESC`, [req.user.id]));
});

router.get('/:id', async (req, res) => {
  res.json(await runSummary(await ownRun(v.id(req.params.id), req.user.id)));
});

// One day of a saved run, with the usual demand and the change against it (no model call)
router.get('/:id/days/:date', async (req, res) => {
  const run = await ownRun(v.id(req.params.id), req.user.id);
  const date = v.date(req.params.date);
  const rows = await query(
    `SELECT h.hr, h.predicted, h.profile, h.temp, h.hum, h.windspeed, h.weathersit, h.weather_source, h.holiday, h.workingday, p.avg_demand
     FROM forecast_hours h JOIN demand_profiles p ON p.weekday = DAYOFWEEK(h.date) - 1 AND p.hr = h.hr
     WHERE h.run_id = ? AND h.date = ? ORDER BY h.hr`, [run.id, date]);
  if (!rows.length) throw notFound('This date is not part of the forecast.');
  const [holiday] = await query('SELECT name FROM holiday_cache WHERE holiday_date = ?', [date]);
  const hours = rows.map(({ avg_demand: avg, ...h }) => {
    const usual = usualDemand(avg);
    return { ...h, usual, change_pct: changePercent(h.predicted, usual) };
  });
  const peak = hours.reduce((a, h) => (h.predicted > a.predicted ? h : a));
  res.json({
    run: { id: run.id, title: run.title, start_date: run.start_date, end_date: run.end_date },
    date,
    weekday_name: WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()],
    holiday_name: holiday?.name || null,
    weather_source: hours[0].weather_source,
    total: hours.reduce((sum, h) => sum + h.predicted, 0),
    peak_hr: peak.hr,
    peak_rides: peak.predicted,
    hours,
  });
});

router.patch('/:id', async (req, res) => {
  const run = await ownRun(v.id(req.params.id), req.user.id);
  await query('UPDATE forecast_runs SET title = ? WHERE id = ?', [v.text(req.body.title, 120, 'Title'), run.id]);
  res.json(await runSummary(await ownRun(run.id, req.user.id)));
});

// Deleting a run removes its hours (CASCADE); plans made from it keep their own copy (SET NULL)
router.delete('/:id', async (req, res) => {
  const run = await ownRun(v.id(req.params.id), req.user.id);
  await query('DELETE FROM forecast_runs WHERE id = ?', [run.id]);
  res.json({ ok: true });
});

module.exports = router;
