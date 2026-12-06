// Calendar inputs for the model, computed from the date alone (no static values from the database):
// mnth, weekday (0 = Sunday), season (UCI astronomical rule), yr (fixed to 1), holiday and workingday.
const { fetchJson } = require('./http');

const DAY_MS = 86400000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SEASONS = { 1: 'Winter', 2: 'Spring', 3: 'Summer', 4: 'Fall' };

// Dates are handled as 'YYYY-MM-DD' text and computed in UTC, so the server's time zone never shifts a day
const toDate = (iso) => new Date(`${iso}T00:00:00Z`);
const toIso = (date) => date.toISOString().slice(0, 10);
const addDays = (iso, days) => toIso(new Date(toDate(iso).getTime() + days * DAY_MS));
const daysBetween = (fromIso, toIsoDate) => Math.round((toDate(toIsoDate) - toDate(fromIso)) / DAY_MS);

function isIsoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && toIso(toDate(value)) === value;
}

// Today's date in Washington DC (the forecasts are for DC, wherever the server runs)
function todayInDc() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
}

// UCI rule: Mar 21 - Jun 20 spring (2), Jun 21 - Sep 22 summer (3), Sep 23 - Dec 20 fall (4), otherwise winter (1)
function seasonOf(month, day) {
  const md = month * 100 + day;
  if (md >= 321 && md <= 620) return 2;
  if (md >= 621 && md <= 922) return 3;
  if (md >= 923 && md <= 1220) return 4;
  return 1;
}

function calendarFields(iso) {
  const date = toDate(iso);
  const mnth = date.getUTCMonth() + 1;
  return { mnth, weekday: date.getUTCDay(), season: seasonOf(mnth, date.getUTCDate()), yr: 1 };
}

// ---------------------------------------------------------------- coded holiday rules (fallback)
const utc = (year, month, day) => toIso(new Date(Date.UTC(year, month - 1, day)));

function nthWeekday(year, month, weekday, n) {          // e.g. 3rd Monday of January
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return utc(year, month, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
}

function lastWeekday(year, month, weekday) {             // e.g. last Monday of May
  const last = new Date(Date.UTC(year, month, 0));
  return utc(year, month, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
}

function observed(iso) {                                 // Saturday -> Friday, Sunday -> Monday
  const weekday = toDate(iso).getUTCDay();
  if (weekday === 6) return addDays(iso, -1);
  if (weekday === 0) return addDays(iso, 1);
  return iso;
}

// DC Emancipation Day (April 16) is a DC public holiday, and the training data marks it as one
function emancipationDay(year) {
  return { date: observed(utc(year, 4, 16)), name: 'DC Emancipation Day' };
}

function ruleHolidays(year) {
  const list = [
    { date: observed(utc(year, 1, 1)), name: "New Year's Day" },
    { date: nthWeekday(year, 1, 1, 3), name: 'Martin Luther King, Jr. Day' },
    { date: nthWeekday(year, 2, 1, 3), name: "Presidents' Day" },
    { date: lastWeekday(year, 5, 1), name: 'Memorial Day' },
    { date: observed(utc(year, 7, 4)), name: 'Independence Day' },
    { date: nthWeekday(year, 9, 1, 1), name: 'Labor Day' },
    { date: nthWeekday(year, 10, 1, 2), name: 'Columbus Day' },
    { date: observed(utc(year, 11, 11)), name: 'Veterans Day' },
    { date: nthWeekday(year, 11, 4, 4), name: 'Thanksgiving Day' },
    { date: observed(utc(year, 12, 25)), name: 'Christmas Day' },
    emancipationDay(year),
  ];
  if (year >= 2021) list.push({ date: observed(utc(year, 6, 19)), name: 'Juneteenth' }); // federal since 2021
  return list;
}

// ---------------------------------------------------------------- holiday service with cache
// Nager.Date lists nationwide holidays (global = true); DC Emancipation Day is added from the rules.
// `store` reads/writes holiday_cache; it is passed in so the tests can use a fake one.
function createHolidayService({ fetchFn = fetch, store }) {
  async function fromNager(year) {
    const data = await fetchJson(`https://date.nager.at/api/v3/PublicHolidays/${year}/US`, fetchFn);
    const list = data.filter((h) => h.global).map((h) => ({ date: h.date, name: h.name }));
    return [...list, emancipationDay(year)];
  }

  async function holidaysForYear(year) {
    const cached = await store.getYear(year);
    // a year fetched from Nager is final; a year built from the rules is retried after a day
    if (cached.length && (cached[0].source === 'nager' || cached[0].age_hours < 24)) {
      return { list: cached.map((h) => ({ date: h.holiday_date, name: h.name })), source: cached[0].source };
    }
    let list;
    let source = 'nager';
    try {
      list = await fromNager(year);
    } catch (error) {
      list = ruleHolidays(year);
      source = 'rules';
    }
    await store.saveYear(year, list, source);
    return { list, source };
  }

  async function dayFeatures(iso) {
    const { list, source } = await holidaysForYear(Number(iso.slice(0, 4)));
    const names = list.filter((h) => h.date === iso).map((h) => h.name);
    const fields = calendarFields(iso);
    const holiday = names.length ? 1 : 0;
    return {
      date: iso,
      ...fields,
      weekday_name: WEEKDAYS[fields.weekday],
      season_name: SEASONS[fields.season],
      holiday,
      holiday_name: names.join(' / ') || null,
      workingday: fields.weekday >= 1 && fields.weekday <= 5 && !holiday ? 1 : 0,  // Mon-Fri and not a holiday
      holiday_source: source,
    };
  }

  return { holidaysForYear, dayFeatures };
}

// The real store, backed by MySQL
function dbHolidayStore() {
  const { query, transaction } = require('../db');
  return {
    getYear: (year) => query(
      `SELECT holiday_date, name, source, TIMESTAMPDIFF(HOUR, fetched_at, NOW()) AS age_hours
       FROM holiday_cache WHERE year = ? ORDER BY holiday_date`, [year]),
    saveYear: (year, list, source) => transaction(async (conn) => {
      // one row per date; two holidays on the same date share the row
      const byDate = new Map();
      for (const h of list) byDate.set(h.date, byDate.has(h.date) ? `${byDate.get(h.date)} / ${h.name}` : h.name);
      await conn.query('DELETE FROM holiday_cache WHERE year = ?', [year]);
      const rows = [...byDate].map(([date, name]) => [date, year, name.slice(0, 120), source, new Date()]);
      await conn.query('INSERT INTO holiday_cache (holiday_date, year, name, source, fetched_at) VALUES ?', [rows]);
    }),
  };
}

let defaultService;
const holidayService = () => (defaultService ||= createHolidayService({ store: dbHolidayStore() }));

module.exports = {
  WEEKDAYS, SEASONS, isIsoDate, toDate, addDays, daysBetween, todayInDc, seasonOf, calendarFields,
  ruleHolidays, observed, createHolidayService, holidayService,
};
