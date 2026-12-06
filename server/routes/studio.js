// Prediction Studio for the admin and the planner: six saved historical cases, own inputs, edited runs and (admin only)
// approved plans. Runs are stored in prediction_trials (the newest 3 per user), so they can be compared later.
// Which runs a user sees comes from trialScope: a planner only their own, the admin the shared admin list.
const express = require('express');
const { query, transaction } = require('../db');
const { allow } = require('../auth');
const { badRequest, notFound } = require('../errors');
const { canView, trialScope } = require('../services/workflow');
const { holidayService, calendarFields } = require('../services/calendar');
const { predictBatch } = require('../services/model');
const { toModelRow, profileMap } = require('../services/forecast');
const { bikesNeeded, usualDemand, loadBuffer } = require('../services/capacity');
const v = require('../validate');

const router = express.Router();
router.use(allow('studio'));

const SWEEP = [-6, -4, -2, 0, 2, 4, 6];     // temperature changes in C for the sensitivity sweep
const RUNS_KEPT = 3;                         // per user: the list stays short enough to read and compare

const sweepOf = (inputs, predictions) => SWEEP.map((delta, i) => ({ delta, temp: Math.round((inputs.temp + delta) * 10) / 10, predicted: predictions[i] }));

const CASE_SQL = `SELECT c.id, c.title, c.description, c.source_date AS date, c.source_hr AS hr,
  d.mnth, d.weekday, d.season, d.holiday, d.workingday, d.weathersit, d.temp, d.hum, d.windspeed, d.cnt AS observed
  FROM demo_cases c JOIN hourly_demand d ON d.date = c.source_date AND d.hr = c.source_hr`;

// inputs -> prediction, profile, usual, bikes needed and the sweep (all in one model call)
async function predictTrial(inputs, observed) {
  const rows = [inputs, ...SWEEP.map((d) => ({ ...inputs, temp: inputs.temp + d }))].map(toModelRow);
  const [predicted, ...sweep] = await predictBatch(rows);
  const slot = (await profileMap()).get(`${inputs.weekday}-${inputs.hr}`);
  const buffer = await loadBuffer();
  return {
    predicted,
    profile: slot.profile,
    usual: usualDemand(slot.avg_demand),
    observed: observed ?? null,
    residual: observed === undefined ? null : observed - predicted,   // real minus predicted
    bikes_needed: bikesNeeded(predicted, buffer.multiplier),
    sweep: sweepOf(inputs, sweep),
  };
}

// Saves a run and deletes that user's older runs beyond the newest 3, in one transaction
async function saveTrial(user, inputs, result, meta) {
  const id = await transaction(async (conn) => {
    await conn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);     // one save per user at a time
    const [saved] = await conn.query(
      'INSERT INTO prediction_trials (user_id, case_id, plan_id, label, source, inputs, result) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [user.id, meta.caseId ?? null, meta.planId ?? null, meta.label, meta.source, JSON.stringify(inputs), JSON.stringify(result)]);
    // MySQL cannot LIMIT inside IN (...) directly, hence the extra derived table
    await conn.query(
      `DELETE FROM prediction_trials WHERE user_id = ? AND id NOT IN
       (SELECT id FROM (SELECT id FROM prediction_trials WHERE user_id = ? ORDER BY id DESC LIMIT ?) AS newest)`,
      [user.id, user.id, RUNS_KEPT]);
    return saved.insertId;
  });
  return { id, label: meta.label, source: meta.source, case_id: meta.caseId ?? null, plan_id: meta.planId ?? null, inputs, result, created_by: user.name };
}

const runTrial = async (user, inputs, meta) => saveTrial(user, inputs, await predictTrial(inputs, meta.observed), meta);

// Samples use their stored historical weather and calendar; yr is fixed to 1 like every other prediction
function caseInputs(c) {
  return { date: c.date, hr: c.hr, mnth: c.mnth, weekday: c.weekday, season: c.season, holiday: c.holiday,
    workingday: c.workingday, weathersit: c.weathersit, temp: c.temp, hum: c.hum, windspeed: c.windspeed, yr: 1 };
}

const runCase = (user, c) => runTrial(user, caseInputs(c), { label: c.title, source: 'sample', caseId: c.id, observed: c.observed });
const hh = (hr) => `${String(hr).padStart(2, '0')}:00`;

router.get('/examples', async (req, res) => {
  res.json(await query(`${CASE_SQL} ORDER BY c.id`));
});

// All six at once, NOT saved: six runs would push every other run out of the 3-run list
router.post('/examples/predict-all', async (req, res) => {
  const cases = await query(`${CASE_SQL} ORDER BY c.id`);
  const trials = [];
  for (const c of cases) trials.push({ label: c.title, source: 'sample', case_id: c.id, inputs: caseInputs(c), result: await predictTrial(caseInputs(c), c.observed) });
  res.json(trials);
});

router.post('/examples/:id/predict', async (req, res) => {
  const [c] = await query(`${CASE_SQL} WHERE c.id = ?`, [v.id(req.params.id)]);
  if (!c) throw notFound('This sample does not exist.');
  res.status(201).json(await runCase(req.user, c));
});

// A saved run this user may see (trialScope), or undefined
async function visibleTrial(user, id) {
  const [scope, params] = trialScope(user);
  return (await query(`SELECT t.id, t.label, t.case_id FROM prediction_trials t WHERE t.id = ? AND ${scope}`, [id, ...params]))[0];
}

// "Edited: <label>" once, however many times a run is edited again
const editedLabel = (label) => `Edited: ${label.replace(/^Edited: /, '')}`.slice(0, 120);

// Own inputs (or an edited sample or saved run): calendar from the date, weather from the form.
// Limits are the training range, the only range the model has seen.
router.post('/predict', async (req, res) => {
  const date = v.date(req.body.date);
  const cal = await holidayService().dayFeatures(date);
  const inputs = {
    date,
    hr: v.integer(req.body.hr, 0, 23, 'Hour'),
    ...calendarFields(date),
    holiday: cal.holiday,
    workingday: cal.workingday,
    weathersit: v.integer(req.body.weathersit, 1, 4, 'Weather'),
    temp: v.number(req.body.temp, -8, 39, 'Temperature (C)'),
    hum: v.number(req.body.hum, 1, 100, 'Humidity (%)'),
    windspeed: v.number(req.body.windspeed, 0, 67, 'Wind (km/h)'),
    holiday_name: cal.holiday_name,
  };
  let meta = { label: v.text(req.body.label || `Custom ${date} ${hh(inputs.hr)}`, 120, 'Label'), source: 'custom' };
  if (req.body.trial_id) {
    const t = await visibleTrial(req.user, v.id(req.body.trial_id, 'Run'));
    if (!t) throw notFound('The run you edited no longer exists.');
    meta = { label: editedLabel(t.label), source: 'edited', caseId: t.case_id };
  } else if (req.body.case_id) {
    const [c] = await query('SELECT id, title FROM demo_cases WHERE id = ?', [v.id(req.body.case_id)]);
    if (!c) throw badRequest('The edited sample no longer exists.');
    meta = { label: editedLabel(c.title), source: 'edited', caseId: c.id };
  }
  res.status(201).json(await runTrial(req.user, inputs, meta));
});

// An approved plan as a run: the plan's peak hour (most predicted rides, earliest on a tie) with the inputs
// of its forecast row. Predicted, profile, usual and bikes needed are the plan's own numbers (its buffer);
// the model is called once, for the ±6 °C sweep. A forecast is not observed yet, so observed stays empty.
router.post('/trials/from-plan', allow('studio.from-plan'), async (req, res) => {
  const [plan] = await query('SELECT id, planner_id, title, status, run_id, plan_date FROM capacity_plans WHERE id = ?', [v.id(req.body.planId, 'Plan')]);
  if (!plan || !canView(req.user, plan)) throw notFound('This plan does not exist.');      // a draft does not exist for the admin
  if (plan.status !== 'approved') throw badRequest(`Only an approved plan can be saved as a run; this plan is ${plan.status}.`);
  const hours = await query('SELECT hr, predicted, usual, profile, bikes_needed FROM capacity_plan_hours WHERE plan_id = ? ORDER BY hr', [plan.id]);
  const peak = hours.reduce((a, x) => (x.predicted > a.predicted ? x : a));
  const [row] = await query(
    'SELECT date, hr, holiday, workingday, weathersit, temp, hum, windspeed FROM forecast_hours WHERE run_id = ? AND date = ? AND hr = ?',
    [plan.run_id, plan.plan_date, peak.hr]);
  if (!row) throw notFound('The forecast behind this plan was deleted, so its inputs are gone.');
  const inputs = { ...row, ...calendarFields(row.date) };
  const sweep = await predictBatch(SWEEP.map((d) => toModelRow({ ...inputs, temp: inputs.temp + d })));
  const result = { predicted: peak.predicted, profile: peak.profile, usual: peak.usual, observed: null, residual: null,
    bikes_needed: peak.bikes_needed, sweep: sweepOf(inputs, sweep) };
  const label = `Plan: ${plan.title}, peak ${hh(peak.hr)}`.slice(0, 120);
  res.status(201).json(await saveTrial(req.user, inputs, result, { label, source: 'plan', planId: plan.id }));
});

// Admin: the shared list of every admin's runs; planner: their own (at most 3 each), newest first
router.get('/trials', async (req, res) => {
  const [scope, params] = trialScope(req.user);
  res.json(await query(
    `SELECT t.id, t.label, t.source, t.case_id, t.plan_id, t.inputs, t.result, t.created_at, u.name AS created_by
     FROM prediction_trials t JOIN users u ON u.id = t.user_id WHERE ${scope} ORDER BY t.created_at DESC, t.id DESC`, params));
});

router.post('/compare', async (req, res) => {
  const ids = Array.isArray(req.body.ids) ? [...new Set(req.body.ids.map((id) => v.id(id, 'Run')))] : [];
  if (ids.length < 2 || ids.length > 3) throw badRequest('Select 2 or 3 runs to compare.');
  const [scope, params] = trialScope(req.user);
  const trials = await query(
    `SELECT t.id, t.label, t.source, t.inputs, t.result, t.created_at FROM prediction_trials t WHERE t.id IN (?) AND ${scope}`, [ids, ...params]);
  if (trials.length !== ids.length) throw notFound('One of the selected runs no longer exists.');
  res.json(ids.map((id) => trials.find((t) => t.id === id)));
});

router.delete('/trials/:id', async (req, res) => {
  const [scope, params] = trialScope(req.user);
  const result = await query(`DELETE t FROM prediction_trials t WHERE t.id = ? AND ${scope}`, [v.id(req.params.id), ...params]);
  if (!result.affectedRows) throw notFound('This run does not exist.');
  res.json({ ok: true });
});

module.exports = router;
