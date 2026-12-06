// fetch with a timeout and one retry, used for every external API (Open-Meteo, Nager.Date).
const config = require('../config');

async function fetchJson(url, fetchFn = fetch, { timeoutMs = config.externalTimeoutMs, retries = 1 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error.name === 'TimeoutError' ? new Error(`no answer within ${timeoutMs / 1000} s`) : error;
    }
  }
  throw lastError;
}

module.exports = { fetchJson };
