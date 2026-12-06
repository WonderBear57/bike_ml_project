// Admin: users. Change role, unlock, reset password (temporary password shown once), delete.
import { api } from './api.js';
import { h, put, stamp, loading, empty, failure, setStatus, table, confirmDialog, pageHead, closeButton } from './ui.js';

export function renderUsers(root, params, me) {
  const status = h('div', { class: 'status-line', role: 'status' });
  const notice = h('div');

  async function load() {
    put(root, pageHead('Users'), loading('Loading users…'));
    let users;
    try { users = await api('/admin/users'); } catch (error) { put(root, pageHead('Users'), failure(error, load)); return; }
    const rows = users.map((u) => {
      const self = u.id === me.id;
      const role = h('select', { 'aria-label': `Role of ${u.name}`, disabled: self ? true : null },
        ['admin', 'planner', 'supervisor'].map((r) => h('option', { value: r, selected: r === u.role ? true : null }, r)));
      role.addEventListener('change', async () => {
        if (!(await confirmDialog(`Change ${u.name} to ${role.value}? They will be signed out and see the new screens next time.`, 'Change role'))) { role.value = u.role; return; }
        try { await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { role: role.value } }); await load(); setStatus(status, `${u.name} is now ${role.value}.`); } catch (error) { role.value = u.role; setStatus(status, error.message, true); }
      });
      return h('tr', {},
        h('td', {}, u.name, self ? h('span', { class: 'muted' }, ' (you)') : null), h('td', { class: 'mono' }, u.email), h('td', {}, role),
        h('td', {}, u.is_locked ? h('span', { class: 'short' }, 'Locked') : u.failed_attempts ? `${u.failed_attempts} failed` : h('span', { class: 'muted' }, 'Active')),
        h('td', { class: 'num' }, u.plans), h('td', { class: 'muted mono' }, stamp(u.created_at)),
        h('td', {}, h('div', { class: 'row nowrap' },
          u.is_locked ? h('button', { class: 'btn ghost', type: 'button', onClick: () => unlock(u) }, 'Unlock') : null,
          h('button', { class: 'btn ghost', type: 'button', onClick: () => reset(u) }, 'Reset password'),
          self ? null : h('button', { class: 'btn danger', type: 'button', onClick: () => remove(u) }, 'Delete'))));
    });
    put(root, pageHead('Users'), notice, status,
      rows.length ? table('Users', ['Name', 'Email', 'Role', 'Sign-in', 'Plans', 'Joined', ''], rows, { numeric: [4] }) : empty('No users yet', 'Accounts appear here when people create them on the sign-in page.'),
      h('p', { class: 'note' }, 'You cannot change your own role or delete yourself, so the system always keeps an admin. A user who owns approved or completed plans cannot be deleted; those plans are the record of the work done.'));
  }

  async function unlock(u) {
    try { await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { unlock: true } }); await load(); setStatus(status, `${u.name} can sign in again.`); } catch (error) { setStatus(status, error.message, true); }
  }

  async function reset(u) {
    if (!(await confirmDialog(`Reset the password of ${u.name}? They are signed out everywhere and must use the temporary password.`, 'Reset password'))) return;
    try {
      const { temporary_password: temp } = await api(`/admin/users/${u.id}/reset-password`, { method: 'POST' });
      await load();
      put(notice, h('div', { class: 'callout info', role: 'alert' },
        h('div', { class: 'spread' }, h('span', { class: 'label' }, `Temporary password for ${u.email}`), closeButton(() => put(notice))),
        h('p', { class: 'temp-password' }, temp),
        h('p', { class: 'muted callout-text' }, 'Shown once. Pass it on, and ask them to change it under Account after signing in.')));
    } catch (error) { setStatus(status, error.message, true); }
  }

  async function remove(u) {
    if (!(await confirmDialog(`Delete ${u.name}? Their forecasts, drafts, studio runs and service bookings are deleted too.`, 'Delete user'))) return;
    try { await api(`/admin/users/${u.id}`, { method: 'DELETE' }); await load(); setStatus(status, `${u.name} was deleted.`); } catch (error) { setStatus(status, error.message, true); }
  }

  load();
}
