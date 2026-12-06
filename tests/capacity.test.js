// Business rules: recommendation, bikes needed, plan rows, service bookings, the buffer fallback and the 10-day cap.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  recommend, bikesNeeded, usualDemand, buildPlanHours, planSummary, checkBooking, readBufferFile, bufferFromSettings,
} = require('../server/services/capacity');
const { checkRange } = require('../server/services/forecast');

test('recommendation needs both a >15% change and at least 10 rides', () => {
  assert.strictEqual(recommend(120, 100), 'Add bikes');      // +20%, +20
  assert.strictEqual(recommend(115, 100), 'No change');      // exactly +15% is not more than 15%
  assert.strictEqual(recommend(12, 5), 'No change');         // +140% but only +7 rides
  assert.strictEqual(recommend(15, 5), 'Add bikes');         // +200%, +10
});

test('add-only rule: demand far below usual is "No change", never a removal', () => {
  assert.strictEqual(recommend(80, 100), 'No change');       // -20%, -20 (was "Remove bikes")
  assert.strictEqual(recommend(0, 10), 'No change');         // -100%, -10
});

test('usual demand is never 0 (it is a divisor)', () => {
  assert.strictEqual(usualDemand(0.2), 1);
  assert.strictEqual(usualDemand(98.6), 99);
});

test('bikes needed = ceil(predicted x buffer) without floating-point noise', () => {
  assert.strictEqual(150 * 1.62, 243.00000000000003);         // the trap: a plain ceil would give 244
  assert.strictEqual(bikesNeeded(150, 1.62), 243);
  assert.strictEqual(bikesNeeded(50, 1.1), 55);               // 55.00000000000001 in binary
  assert.strictEqual(bikesNeeded(597, 1.62), 968);            // studio: morning commute
  assert.strictEqual(bikesNeeded(101, 1.1), 112);             // 111.1 rounds up
  assert.strictEqual(bikesNeeded(0, 1.62), 0);
});

test('plan rows: a shortage against the fleet adds bikes, anything else is No change', () => {
  const [short, quiet, exact] = buildPlanHours([
    { hr: 8, predicted: 500, usual: 400, profile: 'Peak' },
    { hr: 3, predicted: 10, usual: 30, profile: 'Low' },        // far below usual, big surplus: still No change
    { hr: 12, predicted: 246, usual: 190, profile: 'Medium' },  // +29% over usual, but the fleet covers it (1 spare)
  ], 400, 1.62);
  assert.deepStrictEqual([short.bikes_needed, short.balance, short.action], [810, -410, 'Add bikes']);
  assert.deepStrictEqual([quiet.balance, quiet.action], [383, 'No change']);
  assert.deepStrictEqual([exact.bikes_needed, exact.balance, exact.action], [399, 1, 'No change']);
  assert.ok(!('recommendation' in short));                      // plans no longer store the usual-demand rule
});

test('plan summary: 3-hour peak window, most bikes needed and the Low windows', () => {
  const profile = (hr) => (hr <= 4 || hr === 23 ? 'Low' : 'Medium');            // Low 00-05 and 23-24
  const hours = buildPlanHours(Array.from({ length: 24 }, (_, hr) => ({ hr, predicted: [7, 8, 9].includes(hr) ? 300 : 50, usual: 100, profile: profile(hr) })), 400, 1.62);
  const s = planSummary(hours);
  assert.deepStrictEqual(s.peak_window, { start_hr: 7, end_hr: 10, rides: 900 });
  assert.strictEqual(s.max_bikes_needed, 486);
  assert.deepStrictEqual(s.low_windows, [{ start_hr: 0, end_hr: 5, rides: 250 }, { start_hr: 23, end_hr: 24, rides: 50 }]);
  assert.ok(!('hours_short' in s) && !('largest_shortage' in s));
});

test('buffer: reads exports/buffer.json, falls back to 1.10 when missing, broken or out of range', () => {
  const real = readBufferFile(path.join(__dirname, '..', 'exports', 'buffer.json'));
  assert.deepStrictEqual([real.multiplier, real.source], [1.62, 'calibrated']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buffer-'));
  const write = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
  for (const file of [path.join(dir, 'missing.json'), write('broken.json', '{ multiplier: '), write('wild.json', '{"multiplier": 9}')]) {
    const fallback = readBufferFile(file);
    assert.deepStrictEqual([fallback.multiplier, fallback.source], [1.1, 'fallback'], file);
  }
  assert.strictEqual(bufferFromSettings([]).multiplier, 1.1);
});

test('forecast range: 1 to 10 days, never backwards, within 2011 .. a year ahead', () => {
  const today = '2026-12-01';
  assert.doesNotThrow(() => checkRange('2026-12-02', '2026-12-02', today));
  assert.doesNotThrow(() => checkRange('2026-12-02', '2026-12-11', today));                    // 10 days
  assert.throws(() => checkRange('2026-12-02', '2026-12-12', today), /at most 10 days/);       // 11 days
  assert.throws(() => checkRange('2026-12-05', '2026-12-02', today), /before the start/);
  assert.throws(() => checkRange('2010-12-30', '2011-01-02', today), /between 2011-01-01/);
  assert.throws(() => checkRange('2027-12-01', '2027-12-03', today), /between/);
});

// ---------- service-window bookings (who may book is the 'bookings' row of the role matrix in auth.test.js)
const approved = { status: 'approved', fleet: 400, low_windows: [{ start_hr: 0, end_hr: 6, rides: 120 }] };
const job = { window_start: 0, window_end: 6, job_type: 'Battery swap', bikes: 40 };
const ME = 7;
const OTHER = 8;
const status = (code) => (error) => error.status === code;

test('booking: a valid booking in a Low window passes', () => {
  assert.doesNotThrow(() => checkBooking({ userId: ME, plan: approved, change: job, sameWindow: 2 }));
  assert.doesNotThrow(() => checkBooking({ userId: ME, plan: approved, change: { ...job, bikes: 400 } }));   // exactly the fleet
});

test('booking: the window must be one of the plan\'s server-computed Low windows', () => {
  assert.throws(() => checkBooking({ userId: ME, plan: approved, change: { ...job, window_start: 8, window_end: 9 } }), /Low-hour service windows/);
  assert.throws(() => checkBooking({ userId: ME, plan: approved, change: { ...job, window_end: 5 } }), /Low-hour service windows/);  // part of a window
});

test('booking: bikes are 1 .. fleet, and the job type is one of the four', () => {
  assert.throws(() => checkBooking({ userId: ME, plan: approved, change: { ...job, bikes: 401 } }), /from 1 to the fleet \(400\)/);
  assert.throws(() => checkBooking({ userId: ME, plan: approved, change: { ...job, bikes: 0 } }), status(400));
  assert.throws(() => checkBooking({ userId: ME, plan: approved, change: { ...job, bikes: '40' } }), status(400));
  assert.throws(() => checkBooking({ userId: ME, plan: approved, change: { ...job, job_type: 'Painting' } }), /Job type/);
});

test('booking: a 4th booking in the same window is refused with 409', () => {
  assert.throws(() => checkBooking({ userId: ME, plan: approved, change: job, sameWindow: 3 }), status(409));
});

test('booking: only the supervisor who made it may edit or cancel it', () => {
  assert.doesNotThrow(() => checkBooking({ userId: ME, plan: approved, change: job, ownerId: ME }));
  assert.throws(() => checkBooking({ userId: OTHER, plan: approved, change: job, ownerId: ME }), status(403));   // edit
  assert.throws(() => checkBooking({ userId: OTHER, plan: approved, ownerId: ME }), status(403));               // cancel
});

test('booking: nothing changes once the plan is completed (read-only)', () => {
  const completed = { ...approved, status: 'completed' };
  assert.throws(() => checkBooking({ userId: ME, plan: completed, change: job }), status(409));                  // create
  assert.throws(() => checkBooking({ userId: ME, plan: completed, change: job, ownerId: ME }), status(409));     // edit
  assert.throws(() => checkBooking({ userId: ME, plan: completed, ownerId: ME }), /only while the plan is approved/);  // cancel
});
