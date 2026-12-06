// Admin: Insights. Four views of the notebook results, all read from the database.
import { api } from './api.js';
import { h, put, fmt, pct, hh, shortDate, profileTag, loading, failure, table, pageHead, kpi, profileLegend, sectionHead, card } from './ui.js';
import { makeChart, chartBox, axis, COLORS } from './charts.js';

const VIEWS = [['evaluation', 'Evaluation'], ['profiles', 'Demand profiles'], ['drivers', 'Drivers'], ['backtest', 'Rule backtest']];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SEASONS = { 1: 'Winter', 2: 'Spring', 3: 'Summer', 4: 'Autumn' };
const WEATHER_SHORT = { 1: 'Clear', 2: 'Mist / cloudy', 3: 'Light rain or snow', 4: 'Heavy rain or snow' };
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

export function renderInsights(root, params) {
  const current = VIEWS.some(([k]) => k === params[0]) ? params[0] : 'evaluation';
  let charts = [];
  const body = h('div', { 'aria-live': 'polite' });
  const tabs = h('nav', { class: 'tabs segmented', 'aria-label': 'Insight views' },
    VIEWS.map(([key, label]) => h('a', { href: `#/insights/${key}`, 'aria-current': key === current ? 'page' : null }, label)));
  put(root, pageHead('Insights', tabs), body);

  const draw = (fn) => async (...args) => {
    charts.forEach((c) => c.destroy());
    charts = [];
    put(body, loading('Loading the notebook results…'));
    try { await fn(...args); } catch (error) { put(body, failure(error, () => draw(fn)(...args))); }
  };

  // ---------- evaluation: metrics against the Linear Regression baseline, one week hour by hour
  const evaluation = draw(async (start) => {
    const data = await api(`/insights/evaluation${start ? `?start=${start}` : ''}`);
    const rf = data.metrics[0];
    const base = data.metrics.find((m) => m.model === 'Linear Regression');
    const weekly = chartBox(`Hourly rides for the week from ${data.week_start}: observed, Random Forest and Linear Regression`);
    const testStart = rf.test_start;
    const lastStart = addDays(rf.test_end, -6);
    const weekPicker = h('input', { type: 'date', value: data.week_start, min: testStart, max: lastStart, 'aria-label': 'Week start' });
    weekPicker.addEventListener('change', () => { if (weekPicker.value) evaluation(weekPicker.value); });
    const step = (n) => {
      const next = addDays(data.week_start, n);
      return next < testStart || next > lastStart ? null : () => evaluation(next);
    };
    const prev = step(-7);
    const next = step(7);

    put(body, 
      h('div', { class: 'with-margin' },
        h('div', {},
          h('section', { class: 'section' },
            sectionHead('01', 'Test-period scores', 'Errors in rides per hour on hours the model never saw.', `${data.metrics.length} models`),
            h('div', { class: 'kpis' },
              kpi('Random Forest RMSE', `${rf.rmse}`, 'rides per hour, test period'),
              kpi('MAE', `${rf.mae}`, 'average absolute miss'),
              kpi('R²', `${rf.r2}`, 'share of variation explained'),
              kpi('Better than baseline', pct(1 - rf.rmse / base.rmse, 0), 'lower RMSE than Linear Regression')),
            table('Model comparison', ['Model', 'RMSE', 'MAE', 'R²'], data.metrics.map((m) => h('tr', {},
              h('td', {}, m.model), h('td', { class: 'num' }, m.rmse), h('td', { class: 'num' }, m.mae), h('td', { class: 'num' }, m.r2))), { numeric: [1, 2, 3] })),
          h('section', { class: 'section' },
            sectionHead('02', `Week from ${shortDate(data.week_start)}`, 'Observed rides against both models, hour by hour.'),
            h('div', { class: 'row section-tools' },
              h('button', { class: 'btn ghost', type: 'button', disabled: !prev, onClick: prev }, 'Previous week'),
              weekPicker,
              h('button', { class: 'btn ghost', type: 'button', disabled: !next, onClick: next }, 'Next week')),
            card(weekly.box,
              h('div', { class: 'legend' },
                h('span', {}, h('span', { class: 'line-key ink' }), 'Observed'), h('span', {}, h('span', { class: 'line-key' }), 'Random Forest'),
                h('span', {}, h('span', { class: 'line-key grey dashed' }), 'Linear Regression'))))),
        h('aside', { class: 'margin' },
          h('p', { class: 'note' }, `Test period: ${rf.test_start} to ${rf.test_end}, ${fmt(rf.test_hours)} hours the model never saw. Split by time, not at random, so the score reflects forecasting forward.`),
          h('p', { class: 'note' }, 'Linear Regression is the baseline: the same inputs as the Random Forest, fitted as a straight line. The training mean is the floor: a model that always guesses the average.'))));

    charts.push(makeChart(weekly.canvas, {
      type: 'line',
      data: { labels: data.hourly.map((x) => `${x.date} ${hh(x.hr)}`), datasets: [
        { label: 'Observed', data: data.hourly.map((x) => x.actual), borderColor: COLORS.ink, borderWidth: 1 },
        { label: 'RF', data: data.hourly.map((x) => x.rf), borderColor: COLORS.deep, borderWidth: 1.5 },
        { label: 'Linear Regression', data: data.hourly.map((x) => x.lr), borderColor: COLORS.muted, borderDash: [3, 3], borderWidth: 1 }] },
      options: { interaction: { mode: 'index', intersect: false },
        scales: { x: axis(null, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, callback(v) { const l = this.getLabelForValue(v); return l.endsWith('12:00') ? shortDate(l.slice(0, 10)) : ''; } } }),
          y: axis('Rides per hour', { beginAtZero: true }) } },
    }));
  });

  // ---------- profiles: 7 x 24 heatmap of usual demand, coloured by KMeans profile
  const profiles = draw(async () => {
    const data = await api('/insights/profiles');
    const cell = (s) => h('td', { class: `profile-${s.profile}`, title: `${DAYS[s.weekday]} ${hh(s.hr)}: ${Math.round(s.avg_demand)} rides (${s.profile})` }, Math.round(s.avg_demand));
    const order = [1, 2, 3, 4, 5, 6, 0];          // Monday first reads like a work week
    put(body, 
      h('div', { class: 'with-margin' },
        h('div', {},
          h('section', { class: 'section' },
          sectionHead('01', 'Usual rides by weekday and hour', 'Average rides in each slot, coloured by its KMeans profile.', `${data.slots.length} slots`),
          profileLegend(),
          h('div', { class: 'table-wrap' }, h('table', { class: 'heatmap', 'aria-label': 'Average rides per weekday and hour, coloured by demand profile' },
            h('thead', {}, h('tr', {}, h('th', {}), Array.from({ length: 24 }, (_, i) => h('th', { scope: 'col', class: 'label' }, String(i).padStart(2, '0'))))),
            h('tbody', {}, order.map((d) => h('tr', {}, h('th', { scope: 'row', class: 'label' }, DAYS[d]),
              data.slots.filter((s) => s.weekday === d).map(cell))))))),
          h('section', { class: 'section' },
          sectionHead('02', 'Profile summary', 'How many slots fall in each profile, and their range.', `${data.summary.length} profiles`),
          table('Profile summary', ['Profile', 'Slots', 'Average', 'Lowest', 'Highest'], data.summary.map((p) => h('tr', {},
            h('td', {}, profileTag(p.profile)), h('td', { class: 'num' }, p.slots), h('td', { class: 'num' }, fmt(p.average)),
            h('td', { class: 'num' }, fmt(p.lowest)), h('td', { class: 'num' }, fmt(p.highest)))), { numeric: [1, 2, 3, 4] }))),
        h('aside', { class: 'margin' },
          h('p', { class: 'note' }, 'KMeans (k = 4) grouped the 168 weekday-hour slots of the training period by their average rides. The groups are named by their average: Low, Medium, High, Peak.'),
          h('p', { class: 'note' }, 'Peak is only the weekday commute: 8 AM and 5–6 PM, Monday to Friday. Weekend afternoons reach High, not Peak.'))));
  });

  // ---------- drivers: feature importance and plain averages
  const drivers = draw(async () => {
    const data = await api('/insights/drivers');
    const imp = chartBox('Feature importance of the Random Forest', 'chart');
    const avgTable = (caption, rows, nameOf) => table(caption, [caption, 'Avg rides / hour', 'Hours'],
      rows.map((r) => h('tr', {}, h('td', {}, nameOf(r)), h('td', { class: 'num' }, fmt(r.avg_rides)), h('td', { class: 'num' }, fmt(r.hours)))), { numeric: [1, 2] });
    put(body, 
      h('div', { class: 'with-margin' },
        h('div', {},
          h('section', { class: 'section' },
            sectionHead('01', 'What the model relies on', 'Random Forest importance; one-hot columns are summed back to the original feature.',
              `${data.importance.length} features`),
            card(imp.box)),
          h('section', { class: 'section' },
            sectionHead('02', 'What the history shows', 'Plain averages over the whole record.', '3 tables'),
            avgTable('Weather', data.byWeather, (r) => WEATHER_SHORT[r.weathersit]),
            avgTable('Season', data.bySeason, (r) => SEASONS[r.season]),
            avgTable('Day type', data.byDayType, (r) => r.day_type))),
        h('aside', { class: 'margin' },
          h('p', { class: 'note' }, `Hour of day alone carries ${pct(data.importance[0].importance, 0)} of the importance: demand is first a timetable, then a weather story.`),
          h('p', { class: 'note' }, 'Importance shows what the model uses, not cause and effect. The averages on the left are plain SQL over all 17,379 hours.'))));
    charts.push(makeChart(imp.canvas, {
      type: 'bar',
      data: { labels: data.importance.map((r) => r.feature), datasets: [{ label: 'Importance', data: data.importance.map((r) => r.importance), backgroundColor: COLORS.deep }] },
      options: { indexAxis: 'y', scales: { x: axis('Share of importance', { ticks: { callback: (v) => pct(v, 0) } }), y: axis(null, { grid: { display: false } }) } },
    }));
  });

  // ---------- backtest: predicted rule vs actual rule on the test period, Add bikes vs No change
  const backtest = draw(async () => {
    const data = await api('/insights/backtest');
    const a = data.add;
    const max = Math.max(...data.labels.flatMap((p) => data.labels.map((x) => data.matrix[p][x])));
    // agreements in deep blue, disagreements in ember, stronger for bigger counts (light enough for ink text)
    const shade = (n, diagonal) => `background: color-mix(in srgb, var(${diagonal ? '--deep' : '--ember'}) ${Math.round(8 + 40 * (n / max))}%, var(--card))`;
    const rowTotal = (p) => data.labels.reduce((sum, x) => sum + data.matrix[p][x], 0);
    put(body, 
      h('div', { class: 'with-margin' },
        h('div', {},
          h('section', { class: 'section' },
            sectionHead('01', 'How often the rule agrees', 'The Add bikes rule on the prediction against the rule on the observed rides.'),
            h('div', { class: 'kpis' },
              kpi('Agreement', pct(data.agreement), `of ${fmt(data.total)} test hours`),
              kpi('Add bikes precision', pct(a.precision), `${fmt(a.matched)} of ${fmt(a.predicted)} flagged hours were real`),
              kpi('Add bikes recall', pct(a.recall), `${fmt(a.matched)} of ${fmt(a.actual)} real cases caught`))),
          h('section', { class: 'section' },
          sectionHead('02', 'Rule on the prediction vs rule on what happened', 'Rows: the plan’s recommendation. Columns: what the street needed.', `${fmt(data.total)} hours`),
          h('div', { class: 'table-wrap' }, h('table', { 'aria-label': 'Confusion matrix: rows are the recommendation from the prediction, columns from the observed rides' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Predicted ↓ / Actual →'), data.labels.map((l) => h('th', { scope: 'col', class: 'num' }, l)), h('th', { class: 'num' }, 'Total'))),
            h('tbody', {}, data.labels.map((p) => h('tr', {}, h('th', { scope: 'row' }, p),
              data.labels.map((x) => h('td', { class: 'num', style: shade(data.matrix[p][x], p === x) }, fmt(data.matrix[p][x]))),
              h('td', { class: 'num' }, fmt(rowTotal(p)))))))))),
        h('aside', { class: 'margin' },
          h('p', { class: 'note' }, 'The same rule (more than 15% and at least 10 rides above usual) applied twice to every test hour: once to the prediction, once to the observed rides.'),
          h('p', { class: 'note' }, 'Precision: of the hours the plan flags Add bikes, how many really needed it. Recall: of the hours that really needed it, how many the plan flagged.'),
          h('p', { class: 'note' }, 'Blue cells on the diagonal are agreements; ember cells are hours where the plan would have acted differently from what the street needed.'))));
  });

  ({ evaluation, profiles, drivers, backtest })[current]();
}
