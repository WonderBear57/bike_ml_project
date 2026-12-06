// All settings in one place. Secrets come from .env (see .env.example), never from the code.
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env'), quiet: true });

const modelPort = Number(process.env.MODEL_PORT || 8001);
const dbHost = process.env.DB_HOST || '127.0.0.1';

module.exports = {
  ROOT,
  port: Number(process.env.PORT || 8000),
  modelPort,
  modelUrl: `http://127.0.0.1:${modelPort}`,
  db: {
    host: dbHost,
    // MySQL 8's default login (caching_sha2_password) needs the server's public key when TLS is off.
    // Allowed only for a database on this same machine, where nobody can sit in between.
    allowPublicKeyRetrieval: ['127.0.0.1', 'localhost'].includes(dbHost),
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'smart_mobility',
  },
  sessionHours: 8,
  lockout: { maxAttempts: 5, minutes: 10 },
  // Washington DC: the city the model was trained on
  city: { latitude: 38.9072, longitude: -77.0369, timezone: 'America/New_York' },
  externalTimeoutMs: 8000,
  forecastMaxDays: 10,
  fallbackBuffer: 1.1,
};
