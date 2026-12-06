// Business rules for turning predicted demand into a capacity plan.
const fs = require('node:fs');
const config = require('../config');
const { badRequest, forbidden, conflict } = require('../errors');

// The notebook's rule: compare the prediction with the usual demand of that weekday-hour slot.
// Both a relative (15%) and an absolute (10 rides) gap are needed, so quiet night hours do not flip-flop.
// Add-only by design: a "Remove bikes" outcome was dropped because only 43.7% of its backtest calls were right.
function recommend(predicted, usual) {
  const difference = predicted - usual;
  const changePercent = (difference / usual) * 100;
  if (changePercent > 15 && difference >= 10) return 'Add bikes';
  return 'No change';
}

const usualDemand = (avgDemand) => Math.max(1, Math.round(avgDemand));   // never 0, it is a divisor
const changePercent = (predicted, usual) => Math.round(((predicted - usual) / usual) * 1000) / 10;

// toFixed removes float noise first (150 x 1.62 is 243.00000000000003 in binary floating point)
const bikesNeeded = (predicted, buffer) => Math.ceil(Number((predicted * buffer).toFixed(6)));

// What the street team does in that hour: short of bikes -> add the shortage, otherwise leave the fleet as it is
const planAction = (balance) => (balance < 0 ? 'Add bikes' : 'No change');

// hours: [{ hr, predicted, usual, profile }] -> plan rows
function buildPlanHours(hours, fleet, buffer) {
  return hours.map((h) => {
    const needed = bikesNeeded(h.predicted, buffer);
    const balance = fleet - needed;
    return { hr: h.hr, predicted: h.predicted, usual: h.usual, profile: h.profile,
      bikes_needed: needed, balance, action: planAction(balance) };
  });
}

// Consecutive runs of Low-profile hours: the quiet windows for repairs and rebalancing.
// Computed here (not in the browser) because service bookings must match one of these windows exactly.
function lowWindows(hours) {
  const windows = [];
  for (const x of hours) {
    const last = windows.at(-1);
    if (x.profile !== 'Low') continue;
    if (last && last.end_hr === x.hr) { last.end_hr = x.hr + 1; last.rides += x.predicted; } else windows.push({ start_hr: x.hr, end_hr: x.hr + 1, rides: x.predicted });
  }
  return windows;
}

// Peak window = the 3 consecutive hours with the most predicted rides
function planSummary(hours) {
  let best = { start: 0, rides: -1 };
  for (let start = 0; start + 3 <= hours.length; start += 1) {
    const rides = hours.slice(start, start + 3).reduce((sum, h) => sum + h.predicted, 0);
    if (rides > best.rides) best = { start, rides };
  }
  return {
    total_predicted: hours.reduce((sum, h) => sum + h.predicted, 0),
    peak_window: { start_hr: hours[best.start].hr, end_hr: hours[best.start].hr + 3, rides: best.rides },
    max_bikes_needed: Math.max(...hours.map((h) => h.bikes_needed)),
    low_windows: lowWindows(hours),
  };
}

const JOB_TYPES = ['Battery swap', 'Repair', 'Cleaning', 'Inspection'];
const MAX_BOOKINGS_PER_WINDOW = 3;

// Service-window booking rules in one pure function (no database), so each rule has a unit test.
//   plan:       { status, fleet, low_windows }
//   change:     { window_start, window_end, job_type, bikes }; leave it out when cancelling
//   ownerId:    who made the booking being edited or cancelled; leave it out when creating
//   sameWindow: how many other bookings that window already has (only matters when creating)
function checkBooking({ userId, plan, change, ownerId = userId, sameWindow = 0 }) {
  if (plan.status !== 'approved') throw conflict(`Bookings can change only while the plan is approved; this plan is ${plan.status}.`);
  if (ownerId !== userId) throw forbidden('Only the supervisor who made this booking can edit or cancel it.');
  if (!change) return;
  if (!plan.low_windows.some((w) => w.start_hr === change.window_start && w.end_hr === change.window_end)) {
    throw badRequest('Pick one of this plan\'s Low-hour service windows.');
  }
  if (!JOB_TYPES.includes(change.job_type)) throw badRequest(`Job type must be one of: ${JOB_TYPES.join(', ')}.`);
  if (!(Number.isInteger(change.bikes) && change.bikes >= 1 && change.bikes <= plan.fleet)) {
    throw badRequest(`Bikes must be a whole number from 1 to the fleet (${plan.fleet}).`);
  }
  if (sameWindow >= MAX_BOOKINGS_PER_WINDOW) throw conflict(`This window already has ${MAX_BOOKINGS_PER_WINDOW} bookings, the most allowed.`);
}

// How the supervisor finished an approved plan, in one pure function like checkBooking.
//   delivery: 'full' (Mark completed, the default) or 'short' (Report shortfall)
//   note:     optional, at most 120 characters, kept only with a shortfall
// Returns the two values the server stores on the plan.
function completionOutcome({ delivery = 'full', note = null } = {}) {
  if (!['full', 'short'].includes(delivery)) throw badRequest('Delivery must be full or short.');
  if (note !== null && typeof note !== 'string') throw badRequest('The note must be text of at most 120 characters.');
  const text = note?.trim() || null;                          // '' -> no note
  if (text && text.length > 120) throw badRequest('The note must be text of at most 120 characters.');
  return { delivery, note: delivery === 'short' ? text : null };
}

// exports/buffer.json -> the buffer stored in app_settings; a plain 10% margin if the file is missing or broken
function readBufferFile(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!(data.multiplier >= 1 && data.multiplier <= 3)) throw new Error('multiplier out of range');
    return { multiplier: data.multiplier, source: 'calibrated', note: data.source,
      target_coverage: data.target_coverage, test_coverage: data.test_coverage };
  } catch (error) {
    return { multiplier: config.fallbackBuffer, source: 'fallback',
      note: `fallback 10% margin (buffer.json unavailable: ${error.message})`, target_coverage: null, test_coverage: null };
  }
}

// app_settings rows -> buffer object (same fallback if setup has not stored one)
function bufferFromSettings(rows) {
  const get = (key) => rows.find((r) => r.setting_key === key);
  const value = get('buffer_multiplier');
  if (!value) return { multiplier: config.fallbackBuffer, source: 'fallback', note: 'fallback 10% margin (no buffer stored)' };
  return {
    multiplier: Number(value.setting_value),
    source: get('buffer_source')?.setting_value || 'calibrated',
    note: value.note,
    target_coverage: get('buffer_target_coverage') ? Number(get('buffer_target_coverage').setting_value) : null,
    test_coverage: get('buffer_test_coverage') ? Number(get('buffer_test_coverage').setting_value) : null,
  };
}

async function loadBuffer() {
  const { query } = require('../db');
  return bufferFromSettings(await query("SELECT setting_key, setting_value, note FROM app_settings WHERE setting_key LIKE 'buffer%'"));
}

module.exports = {
  recommend, usualDemand, changePercent, bikesNeeded, planAction, buildPlanHours, lowWindows, planSummary,
  checkBooking, completionOutcome, readBufferFile, bufferFromSettings, loadBuffer,
};
