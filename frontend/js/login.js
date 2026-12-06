// Sign in / Create account. A dark panel with only the application name and a decorative 24-bar curve; on the
// right, a card with the two tabs and the form. No other text.
import { api } from './api.js';
import { h, put, field, setStatus, demandBars } from './ui.js';

export function renderLogin(root, onSignedIn) {
  let mode = 'signin';
  const status = h('p', { class: 'status-line', role: 'alert' });
  const form = h('form', { novalidate: true });
  const tabSignIn = h('button', { type: 'button', role: 'tab', id: 'tab-signin', 'aria-controls': 'auth-form', onClick: () => show('signin') }, 'Sign in');
  const tabRegister = h('button', { type: 'button', role: 'tab', id: 'tab-register', 'aria-controls': 'auth-form', onClick: () => show('register') }, 'Create account');
  form.id = 'auth-form';

  function show(next) {
    mode = next;
    tabSignIn.setAttribute('aria-selected', String(mode === 'signin'));
    tabRegister.setAttribute('aria-selected', String(mode === 'register'));
    form.setAttribute('aria-labelledby', mode === 'signin' ? 'tab-signin' : 'tab-register');
    setStatus(status, '');
    const email = h('input', { name: 'email', type: 'email', autocomplete: 'username', required: true });
    const password = h('input', { name: 'password', type: 'password', required: true,
      autocomplete: mode === 'signin' ? 'current-password' : 'new-password', minlength: mode === 'register' ? 8 : null });
    put(form, 
      mode === 'register' ? field('Name', h('input', { name: 'name', autocomplete: 'name', required: true, maxlength: 80 })) : null,
      field('Email', email),
      field('Password', password, mode === 'register' ? 'At least 8 characters, with a letter and a digit.' : null),
      mode === 'register' ? field('Role', h('select', { name: 'role' },
        h('option', { value: 'planner' }, 'Planner'), h('option', { value: 'supervisor' }, 'Supervisor'))) : null,
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, mode === 'signin' ? 'Sign in' : 'Create account')),
      status);
    form.querySelector('input').focus();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    setStatus(status, mode === 'signin' ? 'Signing in…' : 'Creating the account…');
    try {
      const { user } = await api(mode === 'signin' ? '/auth/login' : '/auth/register', { method: 'POST', body });
      onSignedIn(user);
    } catch (error) {
      setStatus(status, error.message, true);
      button.disabled = false;
    }
  });

  put(root, h('section', { class: 'login' },
    h('div', { class: 'login-art' },
      h('h1', {}, 'City-Wide Bicycle Demand Forecasting & Capacity Allocation'),
      demandBars('login-bars')),
    h('div', { class: 'login-side' },
      h('div', { class: 'login-card' },
        h('div', { class: 'tabs segmented', role: 'tablist', 'aria-label': 'Account' }, tabSignIn, tabRegister),
        form))));
  show('signin');
}
