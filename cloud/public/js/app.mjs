import { parseRoute, buildHash, interpretSearch } from './router.mjs';
import { $, h, box, api, state, can, toast, errorText, stateView, loading, setUnauthenticatedHandler } from './core.mjs';
import inboxViews from './views/inbox.mjs';
import storeViews from './views/stores.mjs';
import crmViews from './views/crm.mjs';
import productViews from './views/product.mjs';
import adminViews from './views/admin.mjs';

const VIEWS = { ...inboxViews, ...storeViews, ...crmViews, ...productViews, ...adminViews };

/** Sidebar: [label, route, permission(s) needed, count key]. Sections appear only if the role can use them. */
const NAV = [
  ['Work', [['Overview', 'overview', []], ['Inbox', 'inbox', ['ticket.read'], 'open'], ['My tasks', 'tasks', ['task.read']]]],
  ['Customers', [
    ['Accounts', 'accounts', ['account.read']], ['Contacts', 'contacts', ['contact.read']], ['Leads', 'leads', ['lead.read']], ['Deals', 'deals', ['deal.read']],
    ['Onboarding', 'onboarding', ['onboarding.read']], ['Renewals', 'renewals', ['renewal.read']], ['Reports', 'reports', ['report.read']],
  ]],
  ['Stores & support', [
    ['Stores', 'stores', ['store.read']], ['Support session', 'session', ['session.redeem']], ['Diagnostics', 'diagnostics', ['diagnostics.read']],
    ['Add-ons', 'addons', ['plugin.read']], ['Plan codes', 'plancodes', ['enrollment.manage']],
  ]],
  ['Product', [['Product insights', 'product', ['insight.read']], ['Engineering', 'engineering', ['engineering.read']], ['Knowledge base', 'kb', ['kb.read']], ['Releases', 'releases', ['release.read']]]],
  ['Admin', [['Operations', 'ops', ['ops.read']], ['Audit log', 'audit', ['audit.read']], ['Settings', 'settings', []]]],
];
const SECTION_OF = { ticket: 'inbox', account: 'accounts', lead: 'leads', deal: 'deals', onboarding_plan: 'onboarding', store: 'stores', diagnostic: 'diagnostics', insight: 'product', issue: 'engineering', article: 'kb', release: 'releases', settings_section: 'settings' };
const CRM_ROUTES = ['accounts', 'account', 'contacts', 'leads', 'lead', 'deals', 'deal', 'onboarding', 'onboarding_plan', 'renewals', 'reports'];

const show = id => { for (const el of ['#boot', '#login', '#app']) $(el).classList.toggle('hidden', el !== id); };

// ───────────── sign-in ─────────────

let mfaToken = '';
const loginError = t => { $('#loginError').textContent = t || ''; };

const showLogin = () => {
  state.agent = null; state.csrf = '';
  $('#loginForm').classList.remove('hidden'); $('#mfaForm').classList.add('hidden');
  show('#login');
  $('#email').focus();
};
setUnauthenticatedHandler(showLogin);

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  loginError('');
  try {
    const r = await api('POST', '/login', { email: $('#email').value, password: $('#password').value });
    $('#password').value = '';
    if (r.mfa_required) {
      mfaToken = r.mfa_token;
      $('#loginForm').classList.add('hidden'); $('#mfaForm').classList.remove('hidden');
      $('#mfaCode').focus();
      return;
    }
    await boot();
  } catch (err) { loginError(errorText(err)); }
});
$('#mfaForm').addEventListener('submit', async e => {
  e.preventDefault();
  loginError('');
  try {
    await api('POST', '/login/mfa', { mfa_token: mfaToken, code: $('#mfaCode').value.replace(/\s/g, '') });
    $('#mfaCode').value = '';
    mfaToken = '';
    await boot();
  } catch (err) { loginError(errorText(err)); if (err.code === 'mfa_expired' || err.status === 429) showLogin(); }
});
$('#mfaCancel').addEventListener('click', showLogin);
$('#logout').addEventListener('click', async () => { await api('POST', '/logout').catch(() => undefined); showLogin(); });

// ───────────── shell ─────────────

const navCounts = {};
const renderNav = () => {
  const { name } = parseRoute(location.hash);
  const current = SECTION_OF[name] || name;
  $('#nav').replaceChildren(...NAV.map(([group, items]) => {
    const visible = items.filter(([, route, perms]) => (!perms.length || can(...perms)) && (state.features.crm !== false || !CRM_ROUTES.includes(route)));
    if (!visible.length) return null;
    return h('div', { class: 'nav-group' }, h('span', {}, group), visible.map(([label, route, , countKey]) =>
      h('a', { href: buildHash(route), class: current === route ? 'active' : '', 'aria-current': current === route ? 'page' : null },
        label, countKey && navCounts[countKey] ? h('span', { class: 'nav-count' }, navCounts[countKey]) : null)));
  }).filter(Boolean));
};

const refreshCounts = async () => {
  if (!can('ticket.read') || state.mfaSetup) return;
  try { Object.assign(navCounts, (await api('GET', '/tickets/counts')).counts); renderNav(); } catch { /* best effort */ }
};

const refreshNotifications = async () => {
  if (state.mfaSetup) return;
  try {
    const { items } = await api('GET', '/notifications');
    const badge = $('#bellCount');
    badge.textContent = String(items.length);
    badge.classList.toggle('hidden', !items.length);
    const target = n => (n.ticket_id ? buildHash('ticket', { id: n.ticket_id }) : n.task_id ? buildHash('tasks') : n.approval_id ? buildHash('settings_section', { section: 'approvals' }) : buildHash('overview'));
    $('#notifications').replaceChildren(
      h('h2', {}, `Needs attention (${items.length})`),
      ...(items.length ? items.map(n => h('a', { href: target(n), class: n.severity }, n.text)) : [h('p', { class: 'muted' }, 'All clear.')]));
  } catch { /* best effort */ }
};

$('#bell').addEventListener('click', () => $('#notifications').classList.toggle('hidden'));
$('#notifications').addEventListener('click', e => { if (e.target.closest('a')) $('#notifications').classList.add('hidden'); });
$('#menuToggle').addEventListener('click', () => document.querySelector('.sidebar').classList.toggle('open'));
$('#nav').addEventListener('click', e => { if (e.target.closest('a')) document.querySelector('.sidebar').classList.remove('open'); });

$('#globalSearch').addEventListener('keydown', async e => {
  if (e.key !== 'Enter') return;
  const s = interpretSearch(e.target.value);
  e.target.select();
  if (s.kind === 'store') location.hash = buildHash('store', { id: s.id });
  else if (s.kind === 'ticket_number') {
    try {
      const { tickets } = await api('GET', `/tickets?number=${s.number}&view=all&limit=1`);
      if (tickets[0]) location.hash = buildHash('ticket', { id: tickets[0].ticket_id }); else toast(`No ticket #${s.number} you can see`, true);
    } catch (err) { toast(errorText(err), true); }
  } else if (s.kind === 'text') location.hash = buildHash(can('ticket.read') ? 'inbox' : 'stores', {}, can('ticket.read') ? { q: s.q, view: 'all' } : { q: s.q });
});

document.addEventListener('keydown', e => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  if (e.key === '/' && !typing) { e.preventDefault(); $('#globalSearch').focus(); }
  if (e.key === 'Escape') $('#notifications').classList.add('hidden');
  // j/k move through list rows, Enter opens (rows are focusable)
  if (!typing && (e.key === 'j' || e.key === 'k')) {
    const rows = [...document.querySelectorAll('#view tr.click')];
    if (!rows.length) return;
    const i = rows.indexOf(document.activeElement);
    rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'j' ? 1 : -1)))].focus();
  }
});

// ───────────── routing ─────────────

let renderId = 0;
const render = async () => {
  if (!state.agent) return;
  const id = ++renderId;
  const route = parseRoute(location.hash);
  renderNav();
  const main = $('#view');
  if (state.mfaSetup && route.name !== 'settings_section') { location.replace(buildHash('settings_section', { section: 'security' })); return; }
  main.replaceChildren(loading());
  const view = VIEWS[route.name];
  if (!view) { main.replaceChildren(stateView({ status: 404 }, ['Overview', buildHash('overview')])); return; }
  try {
    const out = box();
    await view(out, route.params, route.query);
    if (id === renderId) { main.replaceChildren(out); main.focus({ preventScroll: true }); }
  } catch (err) {
    if (id === renderId && err.status !== 401) main.replaceChildren(stateView(err, ['Overview', buildHash('overview')]));
  }
};
window.addEventListener('hashchange', render);
/** Views call this after a change to redraw the current route. */
window.addEventListener('ix:refresh', () => { render(); refreshCounts(); });

const boot = async () => {
  try {
    const me = await api('GET', '/me');
    state.agent = me.agent; state.perms = new Set(me.permissions); state.csrf = me.csrf_token || ''; state.features = me.features || {};
    state.mfaSetup = Boolean(me.mfa_setup_required);
    state.meta = await api('GET', '/meta');
  } catch (err) {
    if (err.status !== 401) { show('#boot'); $('#boot').replaceChildren(stateView(err)); }
    return;
  }
  $('#who').textContent = `${state.agent.name} · ${state.agent.role_label}`;
  show('#app');
  if (!location.hash) location.replace(buildHash('overview'));
  await render();
  refreshCounts();
  refreshNotifications();
};

setInterval(() => { if (state.agent && !document.hidden) { refreshCounts(); refreshNotifications(); } }, 60_000);
boot();
