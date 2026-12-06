// The one live call: real Open-Meteo archive weather for a known day, through the real weather service.
// Skipped (not failed) when this machine has no internet.
const test = require('node:test');
const assert = require('node:assert');
const { createWeatherService } = require('../server/services/weather');

test('Open-Meteo archive returns 24 usable hours for 4 July 2012 in Washington DC', async (t) => {
  const store = { saved: 0, getCached: async () => [], save: async () => { store.saved += 1; }, typical: async () => [] };
  const day = await createWeatherService({ store }).getDay('2012-07-04');
  if (day.source !== 'live') {
    t.skip(`Open-Meteo not reachable from here: ${day.note}`);
    return;
  }
  assert.strictEqual(day.hours.length, 24);
  assert.strictEqual(store.saved, 1);
  for (const h of day.hours) {
    assert.ok(h.temp > 15 && h.temp < 45, `July temperature in C, got ${h.temp}`);
    assert.ok(h.hum >= 0 && h.hum <= 100);
    assert.ok(h.windspeed >= 0 && h.windspeed < 120);
    assert.ok([1, 2, 3, 4].includes(h.weathersit));
  }
});
