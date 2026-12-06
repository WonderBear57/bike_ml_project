// Account: change password (the one screen every role shares).
import { api } from './api.js';
import { h, put, field, pageHead, setStatus } from './ui.js';

export function renderAccount(root, params, user) {
  const status = h('p', { class: 'status-line', role: 'status' });
  const form = h('form', { class: 'card stack-form' },
    field('Current password', h('input', { type: 'password', name: 'current_password', autocomplete: 'current-password', required: true })),
    field('New password', h('input', { type: 'password', name: 'new_password', autocomplete: 'new-password', required: true, minlength: 8 }),
      'At least 8 characters, with a letter and a digit.'),
    field('Repeat new password', h('input', { type: 'password', name: 'repeat', autocomplete: 'new-password', required: true })),
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, 'Change password')),
    status);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if (data.new_password !== data.repeat) return setStatus(status, 'The two new passwords are different.', true);
    try {
      await api('/auth/change-password', { method: 'POST', body: { current_password: data.current_password, new_password: data.new_password } });
      form.reset();
      setStatus(status, 'Password changed. Use the new one next time you sign in.');
    } catch (error) {
      setStatus(status, error.message, true);
    }
  });

  put(root, 
    pageHead('Account'),
    h('p', { class: 'muted' }, `${user.name} · ${user.email} · ${user.role}`),
    h('h2', {}, 'Change password'),
    form);   // the form card holds the screen's one primary button
}
