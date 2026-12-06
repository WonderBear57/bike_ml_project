// Hourly weather for Washington DC from Open-Meteo (no API key), with a fallback chain:
//   live (Open-Meteo)  ->  cached (weather_cache)  ->  typical (history in hourly_demand)
// The source tag travels with the numbers so the screen can say which one was used.
const config = require('../config');
const { fetchJson } = require('./http');
const { daysBetween, todayInDc, toDate } = require('./calendar');

const FORECAST_DAYS_AHEAD = 15;        // Open-Meteo forecasts 16 days: today + 15
const FORECAST_DAYS_BACK = 60;         // the forecast endpoint also serves recent past days
const FORECAST_CACHE_MINUTES = 180;    // forecast rows go stale after ~3 hours; archive rows never do

// WMO weather code -> UCI weathersit. An approximation: WMO describes the sky, UCI the riding conditions.
const WEATHERSIT_CODES = {
  1: [0, 1, 2],                                            // clear, few clouds
  2: [3, 45, 48],                                          // overcast, mist / fog
  3: [51, 53, 55, 56, 57, 61, 63, 71, 80, 81, 85, 95],     // light rain, snow, showers, thunderstorm
  4: [65, 66, 67, 73, 75, 77, 82, 86, 96, 99],             // heavy rain, snow, hail
};
const CODE_TO_WEATHERSIT = new Map(
  Object.entries(WEATHERSIT_CODES).flatMap(([sit, codes]) => codes.map((code) => [code, Number(sit)])),
);

function weathersitFromCode(code) {
  return CODE_TO_WEATHERSIT.get(Number(code)) ?? 2;        // unknown code: treat as cloudy, the middle case
}

// Which Open-Meteo endpoint can answer for this date (null = too far ahead, use typical values)
function endpointFor(iso, today) {
  const ahead = daysBetween(today, iso);
  if (ahead > FORECAST_DAYS_AHEAD) return null;
  return ahead >= -FORECAST_DAYS_BACK ? 'forecast' : 'archive';
}

function openMeteoUrl(endpoint, iso) {
  const host = endpoint === 'archive' ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
  const params = new URLSearchParams({
    latitude: config.city.latitude,
    longitude: config.city.longitude,
    hourly: 'temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code',
    wind_speed_unit: 'kmh',
    timezone: config.city.timezone,
    start_date: iso,
    end_date: iso,
  });
  return `${host}?${params}`;
}

// Open-Meteo answer -> 24 rows. On a daylight-saving day an hour can be missing; it copies the hour before.
function parseHourly(data, iso) {
  const h = data.hourly || {};
  const hours = [];
  for (let hr = 0; hr < 24; hr += 1) {
    const i = (h.time || []).indexOf(`${iso}T${String(hr).padStart(2, '0')}:00`);
    if (i === -1 && hr > 0) { hours.push({ ...hours[hr - 1], hr }); continue; }
    const row = { hr, temp: h.temperature_2m?.[i], hum: h.relative_humidity_2m?.[i], windspeed: h.wind_speed_10m?.[i], weather_code: h.weather_code?.[i] };
    if ([row.temp, row.hum, row.windspeed, row.weather_code].some((v) => v === null || v === undefined)) {
      throw new Error(`no value for ${String(hr).padStart(2, '0')}:00 yet`);
    }
    hours.push({ ...row, weathersit: weathersitFromCode(row.weather_code) });
  }
  return hours;
}

function dayOfYear(iso) {
  const date = toDate(iso);
  return Math.round((date - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86400000) + 1;
}

// `store` gives getCached/save/typical; passed in so the tests can run without MySQL or internet
function createWeatherService({ fetchFn = fetch, store, today = todayInDc }) {
  async function getDay(iso) {
    const endpoint = endpointFor(iso, today());
    if (!endpoint) {
      return { date: iso, source: 'typical', note: 'Beyond the 16-day forecast window: typical weather for this time of year.', hours: await store.typical(dayOfYear(iso)) };
    }
    let reason;
    try {
      const hours = parseHourly(await fetchJson(openMeteoUrl(endpoint, iso), fetchFn), iso);
      await store.save(iso, hours, endpoint);
      return { date: iso, source: 'live', note: endpoint === 'archive' ? 'Recorded weather (Open-Meteo archive).' : 'Open-Meteo forecast.', hours };
    } catch (error) {
      reason = error.message;
    }
    const cached = await store.getCached(iso);
    if (cached.length === 24 && (cached[0].endpoint === 'archive' || cached[0].age_minutes <= FORECAST_CACHE_MINUTES)) {
      return { date: iso, source: 'cached', note: `Open-Meteo did not answer (${reason}). Using weather saved ${cached[0].age_minutes} min ago.`, hours: cached };
    }
    return { date: iso, source: 'typical', note: `Open-Meteo did not answer (${reason}) and no recent copy is saved. Using typical weather for this time of year.`, hours: await store.typical(dayOfYear(iso)) };
  }
  return { getDay };
}

// The real store, backed by MySQL
function dbWeatherStore() {
  const { query } = require('../db');
  return {
    getCached: (iso) => query(
      `SELECT hr, temp, hum, windspeed, weather_code, weathersit, endpoint,
              TIMESTAMPDIFF(MINUTE, fetched_at, NOW()) AS age_minutes
       FROM weather_cache WHERE date = ? ORDER BY hr`, [iso]),
    save: (iso, hours, endpoint) => query(
      `INSERT INTO weather_cache (date, hr, temp, hum, windspeed, weather_code, weathersit, endpoint, fetched_at) VALUES ?
       ON DUPLICATE KEY UPDATE temp = VALUES(temp), hum = VALUES(hum), windspeed = VALUES(windspeed),
         weather_code = VALUES(weather_code), weathersit = VALUES(weathersit), endpoint = VALUES(endpoint), fetched_at = VALUES(fetched_at)`,
      [hours.map((h) => [iso, h.hr, h.temp, h.hum, h.windspeed, h.weather_code, h.weathersit, endpoint, new Date()])]),
    // average of the same hour within +/- 3 days of this date, over both years; most common weathersit
    typical: async (doy) => {
      const near = 'LEAST(ABS(DAYOFYEAR(date) - ?), 366 - ABS(DAYOFYEAR(date) - ?)) <= 3';
      const averages = await query(
        `SELECT hr, ROUND(AVG(temp), 1) AS temp, ROUND(AVG(hum)) AS hum, ROUND(AVG(windspeed), 1) AS windspeed
         FROM hourly_demand WHERE ${near} GROUP BY hr ORDER BY hr`, [doy, doy]);
      const counts = await query(
        `SELECT hr, weathersit, COUNT(*) AS n FROM hourly_demand WHERE ${near}
         GROUP BY hr, weathersit ORDER BY hr, n DESC, weathersit`, [doy, doy]);
      return averages.map((a) => ({ ...a, weather_code: null, weathersit: counts.find((c) => c.hr === a.hr).weathersit }));
    },
  };
}

let defaultService;
const weatherService = () => (defaultService ||= createWeatherService({ store: dbWeatherStore() }));

module.exports = { weathersitFromCode, endpointFor, parseHourly, createWeatherService, weatherService, WEATHERSIT_CODES };
