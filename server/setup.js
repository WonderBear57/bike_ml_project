// npm run setup: one command that prepares a machine.
//   1. Python virtual environment (.venv) with the pinned packages from requirements.txt
//   2. Drops and recreates the MySQL database from sql/schema.sql
//   3. Loads hour.csv and the notebook exports, the buffer, the six studio samples and the starter accounts
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const config = require('./config');
const { readBufferFile } = require('./services/capacity');

const file = (...parts) => path.join(config.ROOT, ...parts);

const STARTER_ACCOUNTS = [
  { name: 'Admin', email: 'admin@smartmobility.local', password: 'Admin@2026', role: 'admin' },
  { name: 'Planner', email: 'planner@smartmobility.local', password: 'Planner@2026', role: 'planner' },
  { name: 'Supervisor', email: 'supervisor@smartmobility.local', password: 'Supervisor@2026', role: 'supervisor' },
];

const DEMO_CASES = [
  ['Morning commute', 'Weekday 8 AM rush, mild weather', '2012-03-01', 8],
  ['Evening rush', 'Friday 5 PM, the busiest kind of hour', '2012-04-27', 17],
  ['Weekend afternoon', 'Sunday 2 PM in summer, leisure riding', '2012-06-24', 14],
  ['Rainy afternoon', 'Weekday 1 PM with rain', '2012-01-11', 13],
  ['Quiet overnight', 'Saturday 3 AM, close to zero demand', '2012-02-25', 3],
  ['Holiday midday', "Presidents' Day at noon", '2012-02-20', 12],
];

function readCsv(relativePath) {
  const [header, ...lines] = fs.readFileSync(file(relativePath), 'utf8').trim().split(/\r?\n/);
  const names = header.split(',');
  return lines.map((line) => Object.fromEntries(line.split(',').map((value, i) => [names[i], value])));
}

// ---------------------------------------------------------------- step 1: Python
function run(command, args) {
  const result = spawnSync(command, args, { cwd: config.ROOT, stdio: 'inherit' });
  return result.status === 0;
}

function findPython() {
  const candidates = process.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3', []], ['python', []]];
  return candidates.find(([cmd, pre]) => spawnSync(cmd, [...pre, '--version'], { stdio: 'ignore' }).status === 0);
}

function setupPython() {
  const venvPython = process.platform === 'win32' ? file('.venv', 'Scripts', 'python.exe') : file('.venv', 'bin', 'python');
  if (!fs.existsSync(venvPython)) {
    const python = findPython();
    if (!python) {
      console.warn('! Python 3.10-3.13 was not found. Install it, then run npm run setup again.');
      return;
    }
    console.log('Creating the Python virtual environment (.venv) ...');
    if (!run(python[0], [...python[1], '-m', 'venv', '.venv'])) return console.warn('! Could not create .venv.');
  }
  const ready = spawnSync(venvPython, ['-c', 'import sklearn, pandas, fastapi, uvicorn, joblib'], { stdio: 'ignore' }).status === 0;
  if (ready) return console.log('Python packages: already installed.');
  console.log('Installing the Python packages (scikit-learn 1.6.1, pandas, numpy, fastapi, uvicorn) ...');
  if (!run(venvPython, ['-m', 'pip', 'install', '-r', 'requirements.txt'])) console.warn('! pip install failed; see the messages above.');
}

// ---------------------------------------------------------------- step 2 + 3: database
async function insertRows(conn, table, columns, rows) {
  for (let i = 0; i < rows.length; i += 1000) {        // in chunks, to keep each statement small
    await conn.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ?`, [rows.slice(i, i + 1000)]);
  }
}

// hour.csv -> human units. Humidity 0 (impossible) is forward-filled, exactly as in the notebook.
function hourlyRows() {
  let lastHum = null;
  return readCsv('artifacts/hour.csv').map((r) => {
    const hum = Number(r.hum) === 0 ? lastHum : Number(r.hum);
    lastHum = hum;
    return [r.dteday, r.hr, r.yr, r.mnth, r.weekday, r.season, r.holiday, r.workingday, r.weathersit,
      Math.round((Number(r.temp) * 47 - 8) * 100) / 100,
      Math.round(hum * 10000) / 100,
      Math.round(Number(r.windspeed) * 67 * 10000) / 10000,
      r.cnt];
  });
}

async function setupDatabase() {
  const { database } = config.db;
  // a database name cannot be a `?` parameter, so it is checked against a strict pattern instead
  if (!/^[A-Za-z0-9_]+$/.test(database)) throw new Error('DB_NAME may contain only letters, digits and _.');
  const conn = await mysql.createConnection({ ...config.db, database: undefined, multipleStatements: true });

  console.log(`Recreating database "${database}" (existing data is removed) ...`);
  await conn.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await conn.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
  await conn.query(`USE \`${database}\``);
  await conn.query(fs.readFileSync(file('sql', 'schema.sql'), 'utf8'));

  const hourly = hourlyRows();
  await insertRows(conn, 'hourly_demand',
    ['date', 'hr', 'yr', 'mnth', 'weekday', 'season', 'holiday', 'workingday', 'weathersit', 'temp', 'hum', 'windspeed', 'cnt'], hourly);

  const slots = readCsv('exports/slots.csv');
  await insertRows(conn, 'demand_profiles', ['weekday', 'hr', 'avg_demand', 'profile'],
    slots.map((s) => [s.weekday, s.hr, s.avg_demand, s.demand_profile]));

  const metrics = readCsv('exports/model_metrics.csv');
  await insertRows(conn, 'model_metrics', ['model', 'rmse', 'mae', 'r2', 'test_hours', 'test_start', 'test_end'],
    metrics.map((m) => [m.model, m.rmse, m.mae, m.r2, m.test_hours, m.test_start, m.test_end]));

  const tests = readCsv('exports/test_predictions.csv');
  await insertRows(conn, 'test_predictions', ['date', 'hr', 'actual', 'rf_pred', 'lr_pred'],
    tests.map((t) => [t.date, t.hr, t.actual, t.rf_pred, t.lr_pred]));

  await insertRows(conn, 'feature_importance', ['feature', 'importance'],
    readCsv('exports/feature_importance.csv').map((f) => [f.feature, f.importance]));

  const buffer = readBufferFile(file('exports', 'buffer.json'));
  const settings = [
    ['buffer_multiplier', String(buffer.multiplier), buffer.note],
    ['buffer_source', buffer.source, 'calibrated = from exports/buffer.json, fallback = plain 10% margin'],
  ];
  if (buffer.test_coverage !== null) {
    settings.push(['buffer_target_coverage', String(buffer.target_coverage), 'share of hours the buffer aims to cover']);
    settings.push(['buffer_test_coverage', String(buffer.test_coverage), 'share of unseen test hours actually covered']);
  }
  await insertRows(conn, 'app_settings', ['setting_key', 'setting_value', 'note'], settings);

  await insertRows(conn, 'demo_cases', ['title', 'description', 'source_date', 'source_hr'], DEMO_CASES);

  const users = [];
  for (const a of STARTER_ACCOUNTS) users.push([a.name, a.email, await bcrypt.hash(a.password, 10), a.role]);
  await insertRows(conn, 'users', ['name', 'email', 'password_hash', 'role'], users);

  await conn.end();
  console.log(`Loaded ${hourly.length} historical hours, ${slots.length} demand slots, ${tests.length} test hours, ${DEMO_CASES.length} studio samples.`);
  console.log(`Buffer: ${buffer.multiplier} (${buffer.source}).`);
}

async function main() {
  if (!fs.existsSync(file('.env'))) {
    fs.copyFileSync(file('.env.example'), file('.env'));
    console.log('Created .env from .env.example. Edit DB_PASSWORD there if MySQL needs one, then run npm run setup again.');
  }
  setupPython();
  try {
    await setupDatabase();
  } catch (error) {
    console.error(`\nDatabase setup failed: ${error.message}`);
    console.error('Check that MySQL 8 is running and that DB_HOST, DB_PORT, DB_USER and DB_PASSWORD in .env are right.');
    process.exit(1);
  }
  console.log('\nStarter accounts:');
  for (const a of STARTER_ACCOUNTS) console.log(`  ${a.role.padEnd(10)} ${a.email.padEnd(32)} ${a.password}`);
  console.log('\nSetup complete. Start the app with: npm start');
}

main();
