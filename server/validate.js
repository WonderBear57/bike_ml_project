// Small input checks used by the routes. Each returns the cleaned value or throws a 400 with a clear message.
const { badRequest } = require('./errors');
const { isIsoDate } = require('./services/calendar');

function date(value, label = 'Date') {
  if (!isIsoDate(value)) throw badRequest(`${label} must be a real date in the form YYYY-MM-DD.`);
  return value;
}

function integer(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
}

function number(value, min, max, label) {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(n) || n < min || n > max) {
    throw badRequest(`${label} must be a number from ${min} to ${max}.`);
  }
  return n;
}

function text(value, maxLength, label) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) throw badRequest(`${label} is required.`);
  if (s.length > maxLength) throw badRequest(`${label} must be at most ${maxLength} characters.`);
  return s;
}

function id(value, label = 'Id') {
  return integer(value, 1, 2147483647, label);
}

module.exports = { date, integer, number, text, id };
