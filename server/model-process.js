// Starting and waiting for the Python model service (main.py). Used by npm start and by the parity test.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('./config');
const { isModelUp } = require('./services/model');

// Prefer the project's virtual environment created by `npm run setup`
function pythonCommand() {
  const venv = process.platform === 'win32'
    ? path.join(config.ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(config.ROOT, '.venv', 'bin', 'python');
  if (fs.existsSync(venv)) return venv;
  return process.platform === 'win32' ? 'python' : 'python3';
}

// Returns the child process, or null when a model service is already answering
async function startModelService({ quiet = false } = {}) {
  if (await isModelUp()) {
    if (!quiet) console.log(`Model service already running on port ${config.modelPort}.`);
    return null;
  }
  const child = spawn(pythonCommand(), ['main.py'], {
    cwd: config.ROOT,
    env: { ...process.env, MODEL_PORT: String(config.modelPort) },
    stdio: ['ignore', quiet ? 'ignore' : 'inherit', quiet ? 'ignore' : 'inherit'],
  });
  child.on('error', (error) => console.error(`Could not start the model service (${error.message}). Run npm run setup first.`));
  child.on('exit', (code) => { if (code) console.error(`Model service stopped (exit code ${code}).`); });
  return child;
}

async function waitForModel(seconds) {
  for (let i = 0; i < seconds; i += 1) {
    if (await isModelUp()) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

module.exports = { pythonCommand, startModelService, waitForModel };
