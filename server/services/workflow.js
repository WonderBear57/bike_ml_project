// Capacity plan life cycle (a small state machine):
//
//   draft --submit--> submitted --approve--> approved --complete--> completed
//                         |
//                         +--reject--> rejected --reopen--> draft   (planner revises, then submits again)
//
// Every move names the permission it needs, so the role check and the status check live together.
const { badRequest, conflict } = require('../errors');

const TRANSITIONS = {
  submit: { from: 'draft', to: 'submitted', permission: 'plan.write', verb: 'submitted' },
  approve: { from: 'submitted', to: 'approved', permission: 'plan.review', verb: 'approved' },
  reject: { from: 'submitted', to: 'rejected', permission: 'plan.review', verb: 'rejected' },
  reopen: { from: 'rejected', to: 'draft', permission: 'plan.write', verb: 'reopened' },
  complete: { from: 'approved', to: 'completed', permission: 'plan.complete', verb: 'completed' },
};

function transition(action, currentStatus) {
  const move = TRANSITIONS[action];
  if (!move) throw badRequest(`Unknown action "${action}".`);
  if (move.from !== currentStatus) {
    const an = (word) => (/^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`);
    throw conflict(`${an(currentStatus).replace(/^a/, 'A')} plan cannot be ${move.verb}; only ${an(move.from)} plan can.`);
  }
  return move;
}

const isEditable = (status) => status === 'draft';                 // only drafts change
const plannerCanDelete = (status) => status === 'draft';           // the admin may delete any plan they can see

// Who sees which plan: a planner only their own; the admin never a draft (it is the planner's private work);
// supervisors only plans that are ready for the street. One list, used by both helpers below.
const VISIBLE_STATUSES = {
  admin: ['submitted', 'approved', 'rejected', 'completed'],
  supervisor: ['approved', 'completed'],
};

// For one plan already loaded (a hidden plan is answered with 404, as if it did not exist)
function canView(user, plan) {
  if (user.role === 'planner') return plan.planner_id === user.id;
  return (VISIBLE_STATUSES[user.role] || []).includes(plan.status);
}

// The same rule as a SQL condition for lists and counts: [sql, params]; alias = the capacity_plans alias
function planScope(user, alias = 'p') {
  if (user.role === 'planner') return [`${alias}.planner_id = ?`, [user.id]];
  return [`${alias}.status IN (?)`, [VISIBLE_STATUSES[user.role] || []]];
}

// Who sees which Prediction Studio runs: a planner only their own; the admin the shared list of admins' runs
// (a planner's runs are their own scratch work, like a draft). Used by the list, compare, delete and "Edit inputs".
function trialScope(user, alias = 't') {
  if (user.role === 'admin') return [`${alias}.user_id IN (SELECT id FROM users WHERE role = 'admin')`, []];
  return [`${alias}.user_id = ?`, [user.id]];
}

module.exports = { TRANSITIONS, transition, isEditable, plannerCanDelete, VISIBLE_STATUSES, canView, planScope, trialScope };
