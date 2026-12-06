// Builds a forecast: calendar + weather for every hour of every date, then ONE call to the model service.
const config = require('../config');
const { query } = require('../db');
const { badRequest } = require('../errors');
const { holidayService, addDays, daysBetween, todayInDc } = require('./calendar');
const { weatherService } = require('./weather');
const { predictBatch } = require('./model');

const EARLIEST = '2011-01-01';          // the model has no reason to go before its own data

// A forecast covers 1 to 10 days, from 2011 up to a year ahead (beyond 16 days the weather is typical)
function checkRange(start, end, today = todayInDc()) {
  if (daysBetween(start, end) < 0) throw badRequest('The end date cannot be before the start date.');
  if (daysBetween(start, end) >= config.forecastMaxDays) throw badRequest(`A range can cover at most ${config.forecastMaxDays} days.`);
  const latest = addDays(today, 365);
  if (start < EARLIEST || end > latest) throw badRequest(`Choose dates between ${EARLIEST} and ${latest}.`);
}

function datesBetween(start, end) {
  return Array.from({ length: daysBetween(start, end) + 1 }, (_, i) => addDays(start, i));
}

// usual demand and KMeans profile of each (weekday, hr) slot, keyed "weekday-hr"
async function profileMap() {
  const rows = await query('SELECT weekday, hr, avg_demand, profile FROM demand_profiles');
  return new Map(rows.map((r) => [`${r.weekday}-${r.hr}`, r]));
}

const toModelRow = (r) => ({
  mnth: r.mnth, weekday: r.weekday, season: r.season, holiday: r.holiday, workingday: r.workingday,
  hr: r.hr, temp: r.temp, hum: r.hum, windspeed: r.windspeed, weathersit: r.weathersit, yr: 1,
});

async function forecastDates(dates) {
  // calendar one date at a time (the first date of a year fills the holiday cache for the rest),
  // weather for all dates in parallel (independent web requests)
  const calendars = [];
  for (const date of dates) calendars.push(await holidayService().dayFeatures(date));
  const weathers = await Promise.all(dates.map((date) => weatherService().getDay(date)));

  const rows = calendars.flatMap((cal, i) => weathers[i].hours.map((w) => ({
    ...cal, hr: w.hr, temp: w.temp, hum: w.hum, windspeed: w.windspeed, weathersit: w.weathersit,
    weather_source: weathers[i].source,
  })));
  const predictions = await predictBatch(rows.map(toModelRow));
  const profiles = await profileMap();

  return {
    days: calendars.map((cal, i) => ({ date: cal.date, holiday_name: cal.holiday_name, weather_source: weathers[i].source, weather_note: weathers[i].note })),
    hours: rows.map((r, i) => ({ ...r, predicted: predictions[i], profile: profiles.get(`${r.weekday}-${r.hr}`).profile })),
  };
}

module.exports = { checkRange, datesBetween, profileMap, toModelRow, forecastDates };
