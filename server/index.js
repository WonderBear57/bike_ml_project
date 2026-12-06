// npm start: starts the Python model service (main.py, port 8001) as a child process,
// then the Node web app (port 8000). Stopping Node (Ctrl+C) also stops Python.
const config = require('./config');
const app = require('./app');
const { startModelService, waitForModel } = require('./model-process');

async function main() {
  const child = await startModelService();
  const stop = () => { if (child) child.kill(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  app.listen(config.port, () => console.log(`Smart Mobility app: http://localhost:${config.port}`));
  console.log((await waitForModel(60))
    ? `Model service ready on port ${config.modelPort}.`
    : 'Model service is not answering yet; forecasts will show an error until it is up.');
}

main();
