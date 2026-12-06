// The only place Node talks to the Python model service (main.py).
const config = require('../config');
const { AppError } = require('../errors');

const DOWN_MESSAGE = 'The model service is not running. Start the app with npm start (it starts main.py on port 8001).';

// rows: [{ mnth, weekday, season, holiday, workingday, hr, temp, hum, windspeed, weathersit, yr }]
async function predictBatch(rows, fetchFn = fetch) {
  let response;
  try {
    response = await fetchFn(`${config.modelUrl}/predict-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new AppError(503, 'MODEL_DOWN', DOWN_MESSAGE);
  }
  if (!response.ok) {
    throw new AppError(502, 'MODEL_ERROR', `The model service rejected the inputs (HTTP ${response.status}).`);
  }
  return (await response.json()).predictions;
}

async function isModelUp() {
  try {
    const response = await fetch(`${config.modelUrl}/health`, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

module.exports = { predictBatch, isModelUp };
