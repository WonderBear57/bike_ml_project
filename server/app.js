// The Express application: static frontend + JSON API + one error handler.
const path = require('node:path');
const express = require('express');
const config = require('./config');
const { authenticate } = require('./auth');
const { AppError } = require('./errors');
const { query } = require('./db');
const { isModelUp } = require('./services/model');

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(config.ROOT, 'frontend')));

// Public: lets the login page and the footer show whether the database and the model service are up
app.get('/api/health', async (req, res) => {
  const database = await query('SELECT 1').then(() => true, () => false);
  res.json({ app: true, database, model: await isModelUp() });
});

app.use('/api/auth', require('./routes/auth'));          // register and login are public, the rest checks the session
app.use('/api', authenticate);                          // everything below needs a signed-in user
app.use('/api', require('./routes/realtime'));
app.use('/api/forecasts', require('./routes/forecasts'));
app.use('/api/plans', require('./routes/plans'));
app.use('/api/studio', require('./routes/studio'));
app.use('/api/insights', require('./routes/insights'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api', require('./routes/bookings'));          // /plans/:id/bookings and /bookings/:id
app.use('/api', require('./routes/overview'));          // /overview

app.use('/api', (req, res) => {
  throw new AppError(404, 'NOT_FOUND', `No API route for ${req.method} ${req.originalUrl}.`);
});

// Every error ends here and leaves as { error: { code, message } }
// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  if (error.type === 'entity.parse.failed') error = new AppError(400, 'BAD_JSON', 'The request body is not valid JSON.');
  if (!(error instanceof AppError)) {
    console.error(error);
    error = new AppError(500, 'SERVER_ERROR', 'Something went wrong on the server. The details are in the terminal.');
  }
  res.status(error.status).json({ error: { code: error.code, message: error.message } });
});

module.exports = app;
