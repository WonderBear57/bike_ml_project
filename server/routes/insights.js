// Admin insights: everything is read from the database (exports of the notebook + hourly_demand).
const express = require('express');
const { query } = require('../db');
const { allow } = require('../auth');
const { recommend, usualDemand } = require('../services/capacity');
const { addDays } = require('../services/calendar');
const v = require('../validate');

const router = express.Router();
router.use(allow('insights'));

// Model evaluation: Random Forest, the Linear Regression baseline and the training-mean floor, plus one week hour by hour
router.get('/evaluation', async (req, res) => {
  const metrics = await query('SELECT * FROM model_metrics ORDER BY rmse');
  const start = req.query.start ? v.date(req.query.start, 'Week start') : metrics[0].test_start;
  const hourly = await query(
    'SELECT date, hr, actual, rf_pred AS rf, lr_pred AS lr FROM test_predictions WHERE date BETWEEN ? AND ? ORDER BY date, hr',
    [start, addDays(start, 6)]);
  res.json({ metrics, hourly, week_start: start });
});

// Demand profiles: the 7 x 24 KMeans grid, a summary per cluster and the peak hours of each weekday
router.get('/profiles', async (req, res) => {
  const slots = await query('SELECT weekday, hr, avg_demand, profile FROM demand_profiles ORDER BY weekday, hr');
  const summary = await query(
    `SELECT profile, COUNT(*) AS slots, ROUND(AVG(avg_demand)) AS average, ROUND(MIN(avg_demand)) AS lowest, ROUND(MAX(avg_demand)) AS highest
     FROM demand_profiles GROUP BY profile ORDER BY AVG(avg_demand)`);
  res.json({ slots, summary });
});

// Drivers: model feature importance next to plain SQL averages from the history
router.get('/drivers', async (req, res) => {
  const importance = await query('SELECT feature, importance FROM feature_importance ORDER BY importance DESC');
  const byWeather = await query('SELECT weathersit, ROUND(AVG(cnt)) AS avg_rides, COUNT(*) AS hours FROM hourly_demand GROUP BY weathersit ORDER BY weathersit');
  const bySeason = await query('SELECT season, ROUND(AVG(cnt)) AS avg_rides, COUNT(*) AS hours FROM hourly_demand GROUP BY season ORDER BY season');
  const byDayType = await query(
    `SELECT CASE WHEN holiday = 1 THEN 'Holiday' WHEN workingday = 1 THEN 'Working day' ELSE 'Weekend' END AS day_type,
            ROUND(AVG(cnt)) AS avg_rides, COUNT(*) AS hours
     FROM hourly_demand GROUP BY day_type ORDER BY avg_rides DESC`);
  res.json({ importance, byWeather, bySeason, byDayType });
});

// Rule backtest: would the Add bikes rule on the PREDICTION have matched the rule on what REALLY happened?
// Two classes, Add bikes vs No change. Usual demand comes from demand_profiles (training period only).
router.get('/backtest', async (req, res) => {
  const rows = await query(
    `SELECT t.actual, t.rf_pred, p.avg_demand FROM test_predictions t
     JOIN demand_profiles p ON p.weekday = DAYOFWEEK(t.date) - 1 AND p.hr = t.hr`);
  const labels = ['Add bikes', 'No change'];
  const matrix = Object.fromEntries(labels.map((a) => [a, Object.fromEntries(labels.map((b) => [b, 0]))]));
  for (const r of rows) {
    const usual = usualDemand(r.avg_demand);
    matrix[recommend(r.rf_pred, usual)][recommend(r.actual, usual)] += 1;   // [predicted][actual]
  }
  const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
  const hit = matrix['Add bikes']['Add bikes'];
  const flagged = hit + matrix['Add bikes']['No change'];      // hours the prediction said Add bikes
  const needed = hit + matrix['No change']['Add bikes'];       // hours the real rides said Add bikes
  res.json({ labels, matrix, total: rows.length,
    agreement: ratio(hit + matrix['No change']['No change'], rows.length),
    add: { predicted: flagged, actual: needed, matched: hit, precision: ratio(hit, flagged), recall: ratio(hit, needed) } });
});

module.exports = router;
