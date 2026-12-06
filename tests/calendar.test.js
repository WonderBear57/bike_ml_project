// Calendar inputs: weekday, season, holidays and workingday, checked against the UCI data itself.
const test = require('node:test');
const assert = require('node:assert');
const { calendarFields, seasonOf, ruleHolidays, createHolidayService, isIsoDate } = require('../server/services/calendar');

// Every date flagged holiday = 1 in hour.csv (2011-2012)
const UCI_HOLIDAYS = {
  2011: ['2011-01-17', '2011-02-21', '2011-04-15', '2011-05-30', '2011-07-04', '2011-09-05', '2011-10-10', '2011-11-11', '2011-11-24', '2011-12-26'],
  2012: ['2012-01-02', '2012-01-16', '2012-02-20', '2012-04-16', '2012-05-28', '2012-07-04', '2012-09-03', '2012-10-08', '2012-11-12', '2012-11-22', '2012-12-25'],
};

test('weekday uses 0 = Sunday like the UCI data; yr is always 1', () => {
  assert.deepStrictEqual(calendarFields('2012-03-04'), { mnth: 3, weekday: 0, season: 1, yr: 1 });   // a Sunday
  assert.strictEqual(calendarFields('2012-03-10').weekday, 6);                                          // a Saturday
  assert.strictEqual(calendarFields('2026-12-01').weekday, 2);                                          // a Tuesday
  assert.strictEqual(calendarFields('2026-12-01').yr, 1);
});

test('UCI season rule at every boundary', () => {
  const cases = [[3, 20, 1], [3, 21, 2], [6, 20, 2], [6, 21, 3], [9, 22, 3], [9, 23, 4], [12, 20, 4], [12, 21, 1], [1, 1, 1]];
  for (const [month, day, season] of cases) assert.strictEqual(seasonOf(month, day), season, `${month}-${day}`);
});

test('the coded holiday rules reproduce every UCI holiday flag for 2011 and 2012', () => {
  for (const year of [2011, 2012]) {
    const inYear = ruleHolidays(year).map((h) => h.date).filter((d) => d.startsWith(String(year))).sort();
    assert.deepStrictEqual(inYear, UCI_HOLIDAYS[year]);
  }
});

test('observed-day shifts and Juneteenth (federal since 2021)', () => {
  const dates = (year) => ruleHolidays(year).map((h) => h.date);
  assert.ok(dates(2027).includes('2027-06-18'));     // June 19 2027 is a Saturday -> Friday
  assert.ok(dates(2027).includes('2027-12-24'));     // Christmas on Saturday -> Friday
  assert.ok(dates(2022).includes('2022-04-15'));     // DC Emancipation Day on Saturday -> Friday
  assert.ok(!dates(2012).some((d) => d.endsWith('-06-19')));
});

test('isIsoDate rejects impossible dates', () => {
  assert.ok(isIsoDate('2024-02-29'));
  assert.ok(!isIsoDate('2026-02-29'));
  assert.ok(!isIsoDate('2026-2-1'));
  assert.ok(!isIsoDate(20260201));
});

// ---------------------------------------------------------------- holiday service with fakes
function memoryStore(initial = {}) {
  const years = { ...initial };
  return {
    saved: [],
    getYear: async (year) => years[year] || [],
    saveYear: async function saveYear(year, list, source) {
      this.saved.push({ year, source });
      years[year] = list.map((h) => ({ holiday_date: h.date, name: h.name, source, age_hours: 0 }));
    },
  };
}
const jsonResponse = (body) => ({ ok: true, status: 200, json: async () => body });

test('Nager.Date: keeps nationwide holidays, adds DC Emancipation Day, sets workingday', async () => {
  const nager = [
    { date: '2026-07-03', name: 'Independence Day', global: true },
    { date: '2026-02-16', name: "Washington's Birthday", global: true },
    { date: '2026-03-02', name: 'Texas Independence Day', global: false },
  ];
  const store = memoryStore();
  const service = createHolidayService({ fetchFn: async () => jsonResponse(nager), store });

  const july3 = await service.dayFeatures('2026-07-03');          // Friday, observed holiday
  assert.strictEqual(july3.holiday, 1);
  assert.strictEqual(july3.workingday, 0);
  assert.strictEqual(july3.holiday_source, 'nager');
  assert.strictEqual((await service.dayFeatures('2026-03-02')).holiday, 0);   // state-only holiday ignored
  assert.strictEqual((await service.dayFeatures('2026-04-16')).holiday_name, 'DC Emancipation Day');
  const tuesday = await service.dayFeatures('2026-12-01');
  assert.deepStrictEqual([tuesday.holiday, tuesday.workingday], [0, 1]);
  const saturday = await service.dayFeatures('2026-12-05');
  assert.deepStrictEqual([saturday.holiday, saturday.workingday], [0, 0]);
  assert.strictEqual(store.saved.length, 1, 'the year is fetched once and then read from the cache');
});

test('Nager.Date down: falls back to the coded rules', async () => {
  const service = createHolidayService({ fetchFn: async () => { throw new Error('offline'); }, store: memoryStore() });
  const day = await service.dayFeatures('2026-11-26');
  assert.strictEqual(day.holiday_name, 'Thanksgiving Day');
  assert.strictEqual(day.holiday_source, 'rules');
});
