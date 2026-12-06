// Starts the frontend: checks the session, draws the navigation for the user's role and routes #/ hashes to screens.
import { api } from './api.js';
import { h, setEyebrow } from './ui.js';
import { renderLogin } from './login.js';
import { renderOverview } from './overview.js';
import { renderForecast } from './forecast.js';
import { renderPlans } from './plans.js';
import { renderReview } from './review.js';
import { renderStudio } from './studio.js';
import { renderInsights } from './insights.js';
import { renderUsers } from './users.js';
import { renderChecklist } from './supervisor.js';
import { renderAccount } from './account.js';

// Each role sees only its own screens (the API enforces the same split); the first one is the landing page
const MENUS = {
  planner: [['overview', 'Overview', renderOverview], ['forecast', 'Forecast', renderForecast], ['plans', 'Capacity plans', renderPlans], ['studio', 'Prediction studio', renderStudio]],
  admin: [['overview', 'Overview', renderOverview], ['review', 'Review plans', renderReview], ['studio', 'Prediction studio', renderStudio],
    ['insights', 'Insights', renderInsights], ['users', 'Users', renderUsers]],
  supervisor: [['checklist', 'Approved plans', renderChecklist]],
};

let user = null;
const view = document.getElementById('view');

function showSignedOut() {
  user = null;
  document.getElementById('masthead').hidden = true;
  document.getElementById('colophon').hidden = true;
  view.classList.add('auth');                  // the sign-in page is full width
  renderLogin(view, (signedIn) => { user = signedIn; showApp(); });
}

function drawNav(current) {
  const items = [...MENUS[user.role], ['account', 'Account']];
  const nav = document.getElementById('nav');
  nav.replaceChildren(...items.map(([key, label]) =>
    h('a', { href: `#/${key}`, 'aria-current': key === current ? 'page' : null }, label)));
  // on phones the tabs scroll sideways inside the bar: bring the current one into view (no page scroll)
  const active = nav.querySelector('[aria-current]');
  if (active) nav.scrollLeft = active.offsetLeft - nav.offsetLeft - 8;
  document.getElementById('who').replaceChildren(
    h('span', { class: `role-chip role-${user.role}` }, user.role),
    h('span', { class: 'who-name' }, user.name),
    h('button', { class: 'btn ghost', type: 'button', onClick: signOut }, 'Sign out'));
}

async function signOut() {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  location.hash = '';
  showSignedOut();
}

async function refreshServiceStatus() {
  const el = document.getElementById('service-status');
  try {
    // a chip with a status dot, named after its source: the /api/health check of the database and the model service
    const health = await api('/health');
    const up = health.database && health.model;
    el.className = `health${up ? '' : ' down'}`;
    el.textContent = up ? 'Health check: database and model up'
      : `Health check: ${health.database ? '' : 'database down. '}${health.model ? '' : 'model service not running.'}`;
  } catch (error) {
    el.className = 'health down';
    el.textContent = `Health check: ${error.message}`;
  }
}

function route() {
  if (!user) return;
  const [key = '', ...params] = location.hash.replace(/^#\/?/, '').split('/');
  const entry = [...MENUS[user.role], ['account', 'Account', renderAccount]].find(([k]) => k === key);
  if (!entry) {
    location.replace(`#/${MENUS[user.role][0][0]}`);
    return;
  }
  drawNav(key);
  setEyebrow(`${user.role} / ${entry[1]}`);   // "planner / Overview", shown in capitals above the page title
  view.replaceChildren();
  entry[2](view, params, user);
  window.scrollTo(0, 0);                       // a new screen starts at the top
  view.focus({ preventScroll: true });
}

function showApp() {
  document.getElementById('masthead').hidden = false;
  document.getElementById('colophon').hidden = false;
  view.classList.remove('auth');
  refreshServiceStatus();
  route();
}

window.addEventListener('hashchange', route);
window.addEventListener('signed-out', showSignedOut);

api('/auth/me').then((data) => { user = data.user; showApp(); }, showSignedOut);
