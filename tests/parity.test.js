// Parity test: the model service must give exactly the notebook's predictions for the same historical hours.
// Uses the running model service, or starts main.py from .venv for the duration of the test.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const config = require('../server/config');
const { startModelService, waitForModel } = require('../server/model-process');

const MODEL_URL = config.modelUrl;
const ROOT = path.join(__dirname, '..');

let child = null;
before(async () => {
  child = await startModelService({ quiet: true });
  assert.ok(await waitForModel(60), 'the model service did not start; run npm run setup first');
});
after(() => { if (child) child.kill(); });

function readCsv(file) {
  const [header, ...lines] = fs.readFileSync(path.join(ROOT, file), 'utf8').trim().split(/\r?\n/);
  const names = header.split(',');
  return lines.map((line) => {
    const values = line.split(',');
    return Object.fromEntries(names.map((name, i) => [name, values[i]]));
  });
}

// hour.csv stores weather on a 0-1 scale; the service expects human units, so convert back (UCI rule)
function toServiceRow(uci) {
  return {
    mnth: Number(uci.mnth), weekday: Number(uci.weekday), season: Number(uci.season),
    holiday: Number(uci.holiday), workingday: Number(uci.workingday), hr: Number(uci.hr),
    temp: Number(uci.temp) * 47 - 8,
    hum: Number(uci.hum) * 100,
    windspeed: Number(uci.windspeed) * 67,
    weathersit: Number(uci.weathersit), yr: Number(uci.yr),
  };
}

test('50 historical hours through /predict-batch equal the notebook predictions', async () => {
  const hours = new Map(readCsv('artifacts/hour.csv').map((r) => [`${r.dteday} ${r.hr}`, r]));
  const notebook = readCsv('exports/test_predictions.csv');

  // 50 hours spread evenly over the whole test period (every season, weekday and hour type)
  const step = Math.floor(notebook.length / 50);
  const picked = Array.from({ length: 50 }, (_, i) => notebook[i * step]);
  const rows = picked.map((p) => {
    const uci = hours.get(`${p.date} ${p.hr}`);
    assert.ok(Number(uci.hum) > 0, 'test rows have no 0% humidity, so no forward fill is needed');
    return toServiceRow(uci);
  });

  const response = await fetch(`${MODEL_URL}/predict-batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows }),
  });
  assert.strictEqual(response.status, 200);
  const { predictions } = await response.json();

  assert.deepStrictEqual(predictions, picked.map((p) => Number(p.rf_pred)));
});

test('/predict-batch rejects an invalid hour with 422', async () => {
  const row = { mnth: 1, weekday: 1, season: 1, holiday: 0, workingday: 1, hr: 24,
    temp: 5, hum: 50, windspeed: 10, weathersit: 1 };
  const response = await fetch(`${MODEL_URL}/predict-batch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: [row] }),
  });
  assert.strictEqual(response.status, 422);
});
