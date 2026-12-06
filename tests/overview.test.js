// Overview payload per role, with a fake query function: which SQL runs, with which parameters, and what comes back.
// Each role gets only what its blocks draw. The admin's plan queries must use the non-draft status list, so a draft can
// never reach the admin's Overview; the planner's Overview reads nothing about forecasts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadOverview } = require('../server/services/overview');
const { VISIBLE_STATUSES } = require('../server/services/workflow');

const planner = { id: 2, role: 'planner' };
const admin = { id: 1, role: 'admin' };

// Answers each query by what it reads; records every call
function fakeQuery({ rejected = true } = {}) {
  const calls = [];
  const query = async (sql, params = []) => {
    calls.push({ sql, params });
    if (/status = 'rejected'/.test(sql)) return rejected ? [{ id: 5, title: 'Monday plan', review_note: 'Fleet too small at 8:00' }] : [];
    if (/delivery = 'short'/.test(sql)) return [{ n: '2' }];
    if (/FROM capacity_plans p JOIN users/.test(sql)) return [{ id: 9, title: 'Tuesday plan', plan_date: '2026-12-08', status: 'submitted', delivery: null, planner_name: 'Planner' }];
    if (/FROM model_metrics/.test(sql)) return [{ model: 'Random Forest (final)', rmse: '90.43' }, { model: 'Linear Regression', rmse: '133.96' }];
    if (/FROM prediction_trials/.test(sql)) return [{ id: 1, label: 'Morning commute', predicted: 410 }];
    throw new Error(`unexpected query: ${sql}`);
  };
  return { query, calls };
}

test('planner overview: latest 3 plans, the newest rejection note and the shortfall count, nothing else', async () => {
  const { query, calls } = fakeQuery();
  const o = await loadOverview(query, planner);
  assert.deepStrictEqual(Object.keys(o), ['plans', 'rejected', 'short']);
  assert.deepStrictEqual(o.rejected, { id: 5, title: 'Monday plan', review_note: 'Fleet too small at 8:00' });
  assert.strictEqual(o.short, 2);
  assert.ok('delivery' in o.plans[0], 'plans carry the outcome for the "not all delivered" marker');
  // every query is limited to the planner's own plans; the list asks for 3
  for (const c of calls) { assert.match(c.sql, /p\.planner_id = \?/); assert.strictEqual(c.params[0], 2); }
  assert.strictEqual(calls.find((x) => /JOIN users u ON u\.id = p\.planner_id/.test(x.sql)).params.at(-1), 3);
  // no forecast data, no model call, no counts or samples
  assert.ok(!calls.some((x) => /forecast_|predict|demo_cases|GROUP BY/i.test(x.sql)));
});

test('planner overview: no rejected plan gives null, not an error', async () => {
  const o = await loadOverview(fakeQuery({ rejected: false }).query, planner);
  assert.strictEqual(o.rejected, null);
});

test('admin overview: latest 4 sent plans (never a draft, waiting first), the two model metrics and 3 runs', async () => {
  const { query, calls } = fakeQuery();
  const o = await loadOverview(query, admin);
  assert.deepStrictEqual(Object.keys(o), ['plans', 'metrics', 'runs']);
  assert.strictEqual(o.metrics.length, 2, 'Random Forest and Linear Regression, not the training mean');
  const planQueries = calls.filter((x) => /capacity_plans p/.test(x.sql));
  assert.strictEqual(planQueries.length, 1, 'only the plan list');
  const [list] = planQueries;
  assert.match(list.sql, /p\.status IN \(\?\)/);
  assert.deepStrictEqual(list.params[0], VISIBLE_STATUSES.admin);
  assert.ok(!list.params[0].includes('draft'));
  assert.match(list.sql, /ORDER BY p\.status = 'submitted' DESC/);
  assert.strictEqual(list.params.at(-1), 4);
  assert.match(calls.find((x) => /prediction_trials/.test(x.sql)).sql, /role = 'admin'/, 'the shared admin run list');
  assert.match(calls.find((x) => /prediction_trials/.test(x.sql)).sql, /LIMIT 3/);
  assert.ok(!calls.some((x) => /FROM users GROUP BY|demand_profiles|GROUP BY p\.status/.test(x.sql)), 'no user counts, profiles or KPI counts');
});

// The page itself: one request, and blocks only open their tab
const page = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'overview.js'), 'utf8');

test('overview page: exactly one API call, the role-aware /overview', () => {
  assert.deepStrictEqual(page.match(/api\('[^']*'/g), ["api('/overview'"]);
  assert.ok(!/cannot do this/i.test(page));
});

test('overview page: every link goes to a tab, never to one plan, run, day or chart', () => {
  const hrefs = [...page.matchAll(/'#\/([a-z]+)(\/[^']*)?'/g)];
  assert.ok(hrefs.length >= 6);
  for (const [, tab, rest] of hrefs) {
    assert.ok(['forecast', 'plans', 'studio', 'review', 'insights'].includes(tab), tab);
    assert.strictEqual(rest, undefined, `#/${tab}${rest}`);
  }
  // the one in-block action: Run in Studio sends the typed inputs to Studio
  assert.match(page, /#\/studio\/inputs\//);
  assert.ok(!/tile\(|KPI|kpi\(|profiles|examples|users/.test(page), 'no KPI tiles, profiles, examples or user counts');
});

test('overview grid: each row adds up to 12 columns and blocks stretch to the row height', () => {
  // [span, title] in the order the blocks are drawn: planner 4 + 8, then 12; admin 8 + 4, then 12
  const blocks = [...page.matchAll(/span: (\d+), href: '[^']*', title: '([^']+)'/g)].map(([, span, title]) => [Number(span), title]);
  assert.deepStrictEqual(blocks, [
    [4, 'Forecast'], [8, 'My capacity plans'], [8, 'Plans waiting for review'], [4, 'Model evidence'], [12, 'Prediction studio'],
  ]);
  assert.match(page, /class: 'block s12' },[\s\S]*'Try your own inputs'/, 'the inputs form card is full width');
  assert.match(page, /planner: \(\) => \[forecastBlock\(\), myPlans\(\), inputsBlock\]/);
  assert.match(page, /admin: \(\) => \[waitingPlans\(\), modelEvidence\(\), studioRuns\(\)\]/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'css', 'style.css'), 'utf8');
  assert.match(css, /\.bento \{[^}]*align-items: stretch/);
});

test('overview blocks: one link each, nothing focusable inside a preview; one dark block per role', () => {
  // the only <a> elements are the block titles; previews are plain rows, the bar strip is aria-hidden
  assert.strictEqual((page.match(/h\('a', /g) || []).length, 2, 'the stretched block link and the inputs card title');
  assert.ok(!/tabindex|onClick|h\('button'[^)]*type: 'button'/.test(page));
  assert.strictEqual((page.match(/dark: true/g) || []).length, 2, 'Forecast (planner) and Model evidence (admin)');
});
