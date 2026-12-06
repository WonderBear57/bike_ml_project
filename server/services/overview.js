// What the Overview blocks show, per role, read from saved data only (no model call, no forecast data).
// One request per page load, and each role gets only what its own blocks draw:
//   planner: plans (latest 3), rejected (the newest rejected plan's admin note), short (plans completed with a shortfall)
//   admin:   plans (latest 4 sent plans), metrics (the two fitted models), runs (latest 3 Studio runs)
// Takes the query function as a parameter so tests can check the SQL and the payload without a database.
// Every plan query goes through planScope, the same rule as the plan list, so the admin's data never includes a draft.
const { planScope, trialScope } = require('./workflow');

// The newest plans: the planner's latest 3; for the admin the latest 4 sent plans, the ones waiting for review first
async function recentPlans(query, user) {
  const [visible, params] = planScope(user);
  const admin = user.role === 'admin';
  return query(
    `SELECT p.id, p.title, p.plan_date, p.status, p.delivery, u.name AS planner_name
     FROM capacity_plans p JOIN users u ON u.id = p.planner_id WHERE ${visible}
     ORDER BY ${admin ? "p.status = 'submitted' DESC, " : ''}p.updated_at DESC, p.id DESC LIMIT ?`, [...params, admin ? 4 : 3]);
}

async function plannerOverview(query, user) {
  const [visible, params] = planScope(user);
  const [rejected] = await query(
    `SELECT p.id, p.title, p.review_note FROM capacity_plans p WHERE ${visible} AND p.status = 'rejected'
     ORDER BY p.reviewed_at DESC, p.id DESC LIMIT 1`, params);
  const [short] = await query(
    `SELECT COUNT(*) AS n FROM capacity_plans p WHERE ${visible} AND p.status = 'completed' AND p.delivery = 'short'`, params);
  return {
    plans: await recentPlans(query, user),
    rejected: rejected ?? null,
    short: Number(short.n),
  };
}

async function adminOverview(query, user) {
  const [trials, trialParams] = trialScope(user);
  return {
    plans: await recentPlans(query, user),
    // the two fitted models; the training-mean row is a floor, not a model
    metrics: await query("SELECT model, rmse FROM model_metrics WHERE model <> 'Training mean' ORDER BY rmse"),
    runs: await query(
      `SELECT t.id, t.label, t.created_at, u.name AS created_by, CAST(JSON_EXTRACT(t.result, '$.predicted') AS UNSIGNED) AS predicted
       FROM prediction_trials t JOIN users u ON u.id = t.user_id WHERE ${trials} ORDER BY t.created_at DESC, t.id DESC LIMIT 3`, trialParams),
  };
}

const loadOverview = (query, user) => (user.role === 'admin' ? adminOverview(query, user) : plannerOverview(query, user));

module.exports = { loadOverview };
