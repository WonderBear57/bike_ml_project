// Weather: WMO -> weathersit, endpoint choice, parsing, and the live -> cached -> typical chain (all mocked).
const test = require('node:test');
const assert = require('node:assert');
const { weathersitFromCode, endpointFor, parseHourly, createWeatherService } = require('../server/services/weather');
const { fetchJson } = require('../server/services/http');

test('WMO weather codes map to the four UCI weather situations', () => {
  const cases = { 0: 1, 1: 1, 2: 1, 3: 2, 45: 2, 48: 2, 51: 3, 61: 3, 63: 3, 71: 3, 80: 3, 95: 3, 65: 4, 75: 4, 82: 4, 99: 4 };
  for (const [code, sit] of Object.entries(cases)) assert.strictEqual(weathersitFromCode(code), sit, `code ${code}`);
  assert.strictEqual(weathersitFromCode(42), 2, 'an unknown code counts as cloudy');
});

test('endpoint: forecast for today-60 .. today+15, archive before, nothing after', () => {
  const today = '2026-12-01';
  assert.strictEqual(endpointFor('2026-12-16', today), 'forecast');   // +15: last forecast day
  assert.strictEqual(endpointFor('2026-12-17', today), null);         // +16: typical weather
  assert.strictEqual(endpointFor('2026-10-02', today), 'forecast');   // -60
  assert.strictEqual(endpointFor('2026-10-01', today), 'archive');    // -61
  assert.strictEqual(endpointFor('2012-07-04', today), 'archive');
});

// An Open-Meteo style answer for one date; `skip` drops an hour like a daylight-saving day does
function openMeteo(iso, { skip = -1, code = 3 } = {}) {
  const hours = Array.from({ length: 24 }, (_, hr) => hr).filter((hr) => hr !== skip);
  return { hourly: {
    time: hours.map((hr) => `${iso}T${String(hr).padStart(2, '0')}:00`),
    temperature_2m: hours.map((hr) => 10 + hr / 2),
    relative_humidity_2m: hours.map(() => 60),
    wind_speed_10m: hours.map(() => 12),
    weather_code: hours.map(() => code),
  } };
}

test('parseHourly: 24 rows, a missing DST hour copies the hour before, null values are an error', () => {
  const rows = parseHourly(openMeteo('2026-03-08', { skip: 2 }), '2026-03-08');
  assert.strictEqual(rows.length, 24);
  assert.deepStrictEqual({ ...rows[2], hr: 1 }, rows[1]);
  assert.strictEqual(rows[5].weathersit, 2);
  const broken = openMeteo('2026-12-02');
  broken.hourly.temperature_2m[23] = null;
  assert.throws(() => parseHourly(broken, '2026-12-02'), /23:00/);
});

// ---------------------------------------------------------------- fallback chain with a fake store
const TYPICAL = Array.from({ length: 24 }, (_, hr) => ({ hr, temp: 5, hum: 70, windspeed: 10, weather_code: null, weathersit: 1 }));
function fakeStore(cached = []) {
  return {
    saved: 0,
    getCached: async () => cached,
    save: async function save() { this.saved += 1; },
    typical: async () => TYPICAL,
  };
}
const cachedRows = (endpoint, ageMinutes) => TYPICAL.map((h) => ({ ...h, temp: 9, endpoint, age_minutes: ageMinutes }));
const ok = (body) => async () => ({ ok: true, status: 200, json: async () => body });
const down = async () => { throw new Error('connect ETIMEDOUT'); };
const today = () => '2026-12-01';

test('live: Open-Meteo answers, the hours are saved and tagged live', async () => {
  const store = fakeStore();
  const day = await createWeatherService({ fetchFn: ok(openMeteo('2026-12-02')), store, today }).getDay('2026-12-02');
  assert.strictEqual(day.source, 'live');
  assert.strictEqual(day.hours.length, 24);
  assert.strictEqual(store.saved, 1);
});

test('cached: Open-Meteo down, a forecast saved under 3 hours ago is used', async () => {
  const day = await createWeatherService({ fetchFn: down, store: fakeStore(cachedRows('forecast', 120)), today }).getDay('2026-12-02');
  assert.strictEqual(day.source, 'cached');
  assert.strictEqual(day.hours[0].temp, 9);
});

test('typical: Open-Meteo down and the saved forecast is stale', async () => {
  const day = await createWeatherService({ fetchFn: down, store: fakeStore(cachedRows('forecast', 400)), today }).getDay('2026-12-02');
  assert.strictEqual(day.source, 'typical');
  assert.match(day.note, /ETIMEDOUT/);
});

test('archive weather never goes stale: an old archive copy is still used', async () => {
  const day = await createWeatherService({ fetchFn: down, store: fakeStore(cachedRows('archive', 100000)), today }).getDay('2012-07-04');
  assert.strictEqual(day.source, 'cached');
});

test('beyond 16 days: typical weather without calling Open-Meteo', async () => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; throw new Error('should not be called'); };
  const day = await createWeatherService({ fetchFn, store: fakeStore(), today }).getDay('2027-03-01');
  assert.strictEqual(day.source, 'typical');
  assert.strictEqual(calls, 0);
});

test('fetchJson: one retry after a failure, then gives up', async () => {
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls === 1) throw new Error('reset'); return { ok: true, json: async () => ({ fine: true }) }; };
  assert.deepStrictEqual(await fetchJson('https://example.test', flaky), { fine: true });
  calls = 0;
  await assert.rejects(fetchJson('https://example.test', async () => { calls += 1; return { ok: false, status: 500 }; }), /HTTP 500/);
  assert.strictEqual(calls, 2);
});

test('fetchJson: a slow server times out with a readable message', async () => {
  // never answers; the extra timer only keeps the test process alive until the abort fires
  const hang = (url, { signal }) => new Promise((resolve, reject) => {
    const keepAlive = setTimeout(() => {}, 5000);
    signal.addEventListener('abort', () => { clearTimeout(keepAlive); reject(signal.reason); });
  });
  await assert.rejects(fetchJson('https://example.test', hang, { timeoutMs: 50, retries: 0 }), /no answer within 0.05 s/);
});
