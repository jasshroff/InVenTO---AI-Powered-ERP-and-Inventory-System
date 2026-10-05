import {
  h, box, api, state, can, go, href, link, toast, act, when, ago, titleCase, pill, panel, row, grid, facts, field, input, textarea, select, button, table, qs, empty, stateView,
} from '../core.mjs';

/** Stores and Software IDs, the owner-approved support session, diagnostics, add-ons and plan codes. */

const refresh = () => window.dispatchEvent(new Event('ix:refresh'));
const osName = p => ({ darwin: 'Mac', win32: 'Windows', linux: 'Linux' })[String(p || '').split('-')[0]] || p || 'Unknown';
const storeStatus = s => (s.waiting_for_setup ? pill(s.setup_window_expired ? 'setup window expired' : 'waiting for setup', s.setup_window_expired ? 'bad' : 'warn')
  : s.status === 'disabled' ? pill('disabled') : pill(s.online ? 'online' : 'offline'));

let lastIssued = null;   // { store, pin } — the PIN is shown once, kept only in this page's memory

const credentialsCard = (st, pin, intro) => h('div', { class: 'msg agent' },
  h('div', { class: 'meta' }, intro),
  row(h('div', {}, h('div', { class: 'meta' }, 'Software ID'), h('div', { class: 'code-box' }, st.software_id)),
    h('div', {}, h('div', { class: 'meta' }, 'PIN'), h('div', { class: 'code-box' }, pin))),
  row(button('Copy both', () => { navigator.clipboard?.writeText(`Software ID: ${st.software_id}  PIN: ${pin}`); toast('Copied ID and PIN'); }),
    h('span', { class: 'meta' }, `The PIN is shown only now. Must be set up by ${when(st.claim_expires_at)} · one computer only.`)));

// ───────────── stores ─────────────

async function stores(main, _p, query) {
  const { stores: list } = await api('GET', `/stores${qs({ q: query.q, status: query.status, plan: query.plan })}`);
  const search = input({ placeholder: 'Software ID (e.g. IX48213) or store name', value: query.q || '', style: 'flex:1;min-width:240px', 'aria-label': 'Search stores' });
  search.addEventListener('keydown', e => { if (e.key === 'Enter') go('stores', {}, { ...query, q: search.value.trim() || undefined }); });
  const kids = [h('div', { class: 'page-head' }, h('h1', {}, 'Stores'), h('span', { class: 'meta' }, `${list.length} shown`))];
  if (can('store.manage')) {
    const name = input({ placeholder: 'Store name', style: 'flex:1;min-width:200px', 'aria-label': 'Store name' });
    const city = input({ placeholder: 'City', 'aria-label': 'City' });
    const plan = select(['trial', 'starter', 'pro', 'enterprise'], 'trial', { 'aria-label': 'Plan' });
    const days = input({ type: 'number', min: 1, max: 90, value: 30, style: 'width:80px', 'aria-label': 'Setup within days' });
    const account = input({ placeholder: 'Account id (optional, acc_…)', 'aria-label': 'Account id' });
    const notes = input({ placeholder: 'Internal note', 'aria-label': 'Internal note' });
    const result = h('div', {}, lastIssued ? credentialsCard(lastIssued.store, lastIssued.pin, `For ${lastIssued.store.business_name} — give both to the owner for the first step of setup.`) : null);
    kids.push(panel('Issue a Software ID',
      h('p', { class: 'muted' }, 'Every new store needs one. You get a Software ID and a 6-digit PIN; setup cannot continue until the owner enters both. Winning a deal never issues one automatically.'),
      row(name, city, plan), row('Set up within', days, 'days', can('account.link_store') ? account : null, notes),
      button('Issue Software ID', async () => {
        const r = await act(() => api('POST', '/software-ids', { business_name: name.value, city: city.value, plan: plan.value, setup_within_days: Number(days.value), notes: notes.value, account_id: account.value.trim() || undefined }));
        if (r) { lastIssued = { store: r.store, pin: r.pin }; refresh(); }
      }, 'primary'), result));
  }
  kids.push(panel(null,
    row(search, button('Search', () => go('stores', {}, { ...query, q: search.value.trim() || undefined }), 'primary'),
      select([['', 'Any status'], 'active', 'issued', 'disabled'], query.status, { 'aria-label': 'Status', onchange: e => go('stores', {}, { ...query, status: e.target.value || undefined }) })),
    table([
      ['Software ID', s => h('span', { class: 'sid' }, s.software_id || '—')],
      ['Store', s => h('div', {}, h('strong', {}, s.business_name || '(unnamed)'), h('div', { class: 'meta' }, [s.city, s.state].filter(Boolean).join(', ')))],
      ['Status', storeStatus], ['Plan', s => titleCase(s.plan)], ['Version', s => s.app_version || '—'],
      ['Account', s => (s.account_id ? link('Open', 'account', { id: s.account_id }) : h('span', { class: 'muted' }, 'not linked'))],
      ['Last seen', s => (s.waiting_for_setup ? '—' : ago(s.last_seen_at))],
    ], list, { href: s => href('store', { id: s.store_id }), empty: 'No stores found.' })));
  main.append(...kids);
}

async function store(main, { id }) {
  const d = await api('GET', `/stores/${encodeURIComponent(id)}`);
  const s = d.store;
  const sid = s.store_id;
  const post = async (path, body, msg) => { if (await act(() => api('POST', `/stores/${encodeURIComponent(sid)}/${path}`, body), msg)) refresh(); };
  const withPin = (path, body, intro) => async () => {
    const r = await act(() => api('POST', `/stores/${encodeURIComponent(sid)}/${path}`, body));
    if (r) { main.prepend(panel(null, credentialsCard(r.store, r.pin, intro))); }
  };
  const hth = s.health || {};
  const head = h('div', {},
    h('p', {}, h('a', { href: href('stores') }, '← Stores')),
    h('div', { class: 'page-head' }, h('h1', {}, h('span', { class: 'sid' }, s.software_id), ' ', s.business_name || '(unnamed)'), storeStatus(s), pill(s.stage, 'info')),
    s.disabled_reason ? h('p', { class: 'bad' }, `Disabled: ${s.disabled_reason}`) : null,
    !s.online && !s.waiting_for_setup && s.status !== 'disabled' ? h('p', { class: 'muted' }, `Offline since ${ago(s.last_seen_at)}. InVenTO works offline; this is not by itself a problem.`) : null);

  if (s.waiting_for_setup) {
    main.append(head, panel(null,
      h('p', {}, s.setup_window_expired ? 'The setup window has run out — reopen it to let the owner set up.' : 'Waiting for the owner to install InVenTO and enter this Software ID and PIN.'),
      h('p', { class: 'meta' }, `Issued ${when(s.issued_at)} by ${s.issued_by?.name || '—'} · set up by ${when(s.claim_expires_at)}${s.issue_notes ? ` · ${s.issue_notes}` : ''}`),
      s.pin_locked ? h('p', { class: 'bad' }, 'Locked after 5 wrong PINs. Generate a new PIN.') : null,
      can('store.manage') ? row(
        button(s.has_pin && !s.pin_locked ? 'Reset PIN' : 'Generate new PIN', withPin('reset-pin', {}, 'New PIN — the old one no longer works.')),
        button(s.setup_window_expired ? 'Reopen setup window' : 'Extend setup window', withPin('reopen-setup', { setup_within_days: 30 }, 'Setup window reopened for 30 days — give the owner this new PIN.')),
        button('Cancel this Software ID', async () => { if (confirm(`Cancel ${s.software_id}?`) && await act(() => api('POST', `/stores/${encodeURIComponent(sid)}/cancel-issue`), 'Cancelled')) go('stores'); }, 'danger')) : null));
    return;
  }

  const admin = can('store.manage') ? row(
    s.status === 'disabled' ? button('Enable store', () => post('enable', {}, 'Store enabled'))
      : button('Disable store (locks its software)', () => { const reason = prompt('Disable this store? Reason (shown to the owner):'); if (reason) post('disable', { reason }, 'Store disabled'); }, 'danger'),
    button('Allow setup on a new computer', () => confirm('The current installation stops working; the owner sets up again with a new PIN (7 days). Continue?') && withPin('reopen-setup', { setup_within_days: 7 }, 'Give the owner the Software ID and this new PIN.')()),
    button('Rotate connector credentials', () => confirm('Invalidate the connector token? The store re-registers automatically.') && post('rotate-credentials', {}, 'Credentials rotated'))) : null;

  const channel = can('release.manage') ? row('Release channel', select(['stable', 'beta', 'internal'], s.release_channel, { 'aria-label': 'Release channel', onchange: e => post('release-channel', { channel: e.target.value }, 'Channel updated') })) : null;

  let logCall = null;
  if (can('ticket.reply')) {
    const subject = input({ placeholder: 'Subject', style: 'flex:1;min-width:200px', 'aria-label': 'Subject' });
    const ch = select([['phone', 'Phone call'], ['whatsapp', 'WhatsApp'], ['email', 'Email'], ['walk_in', 'Visit']], 'phone', { 'aria-label': 'Channel' });
    const body = textarea({ placeholder: 'What the owner said (the owner will see this in their app)', 'aria-label': 'Details' });
    logCall = panel('Log a request from a call, WhatsApp, email or visit', row(subject, ch), body, button('Create ticket', async () => {
      const r = await act(() => api('POST', '/tickets', { store_id: sid, subject: subject.value, body: body.value, channel: ch.value }), 'Ticket created');
      if (r) go('ticket', { id: r.ticket.ticket_id });
    }, 'primary'));
  }

  main.append(head,
    panel('Health', facts([
      ['Software', hth.backend === 'ok' && hth.database === 'connected' ? 'Running normally' : hth.database && hth.database !== 'connected' ? 'Database not connected' : 'Unknown', s.health_state === 'degraded' ? 'bad' : 'ok'],
      ['App version', s.app_version ? `${s.app_version} on ${osName(s.platform)}` : '—'],
      ['Last check-in', ago(s.last_seen_at)], ['Waiting to send', String(hth.queued_events || 0)],
      ['Missed check-ins', String(hth.missed_heartbeats || 0), hth.missed_heartbeats ? 'warn' : ''], ['Last error', hth.last_error || 'None', hth.last_error ? 'bad' : ''],
      ['Plan', titleCase(s.plan)], ['Set up', when(s.claimed_at || s.registered_at)],
      ['Account', d.account ? link(`${d.account.name} (${titleCase(d.account.lifecycle)})`, 'account', { id: d.account.account_id }) : 'Not linked'],
      d.account ? ['Health score', d.account.health_score ?? '—'] : null,
    ]), admin, channel),
    d.known_issues.length ? panel('Known issues on this version', h('ul', {}, d.known_issues.map(k => h('li', {}, h('strong', {}, k.title), k.workaround ? h('div', { class: 'meta' }, `Workaround: ${k.workaround}`) : null)))) : null,
    grid(
      panel('Tickets', table([['#', t => String(t.number)], ['Subject', t => t.subject], ['Status', t => pill(t.status)]], d.tickets, { href: t => href('ticket', { id: t.ticket_id }), empty: 'No tickets.' })),
      panel('Devices', table([
        ['Device', x => h('div', {}, h('strong', {}, x.label || titleCase(x.kind)), h('div', { class: 'meta' }, `${titleCase(x.kind)} · ${osName(x.platform)}${x.browser ? ` · ${x.browser}` : ''}`))],
        ['User', x => (x.last_user?.name ? `${x.last_user.name} (${x.last_user.role})` : '—')],
        ['Camera', x => (x.permissions?.camera ? pill(x.permissions.camera, x.permissions.camera === 'denied' ? 'bad' : x.permissions.camera === 'granted' ? 'ok' : 'muted') : '—')],
        ['Seen', x => ago(x.last_seen_at)],
      ], d.devices, { empty: 'No devices reported.' }))),
    grid(
      panel('Support sessions', table([['Started', x => when(x.createdAt)], ['Allowed', x => x.scopes.map(sc => (state.meta.scopes[sc] || sc).split(' (')[0]).join(', ')], ['Agent', x => x.redeemed_by?.name || '—'], ['Status', x => pill(x.status)]], d.sessions, { empty: 'None yet.' })),
      panel('Changes and checks by support', table([['When', c => when(c.createdAt)], ['What', c => state.meta.commands[c.type]?.label || c.type], ['By', c => c.issued_by?.name], ['Status', c => pill(c.status)]], d.commands, { empty: 'None yet.' }))),
    grid(
      panel('Reports', table([['When', x => when(x.createdAt)], ['Kind', x => titleCase(x.kind)], ['By', x => x.requested_by?.name || '—'], ['Kept until', x => when(x.expires_at)]], d.diagnostics, { href: x => href('diagnostic', { id: x.bundle_id }), empty: 'None yet.' })),
      panel('Add-ons & updates',
        table([['Add-on', x => titleCase(x.plugin_id.replace(/-/g, ' '))], ['Version', x => x.version], ['Since', x => when(x.updatedAt)]], d.plugins, { empty: 'No add-ons installed.' }),
        h('h3', {}, 'Release updates'), table([['Version', x => x.version], ['State', x => pill(x.state)], ['Error', x => x.error || '—'], ['When', x => when(x.reported_at || x.offered_at)]], d.release_states, { empty: 'No release offered yet.' }))),
    logCall);
}

// ───────────── support session ─────────────

let activeSession = null;

async function session(main) {
  const code = input({ placeholder: 'XXXX-XXXX', maxlength: 9, class: 'mono', 'aria-label': 'Session code' });
  const redeem = async () => {
    const r = await act(() => api('POST', '/sessions/redeem', { code: code.value }));
    if (r) { activeSession = r.session; toast(`Joined ${r.store?.business_name || r.session.store_id}`); refresh(); }
  };
  code.addEventListener('keydown', e => { if (e.key === 'Enter') redeem(); });
  const { sessions } = await api('GET', '/sessions?mine=1');
  const active = sessions.filter(s => s.status === 'active' && new Date(s.expires_at) > new Date());
  if (activeSession && !active.some(s => s.session_id === activeSession.session_id)) activeSession = null;
  if (!activeSession && active.length) activeSession = active[0];

  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Support session')),
    panel('Join a session', h('p', { class: 'muted' }, 'The owner opens Support → Support session in InVenTO and reads you the code. You get only what they allow, until it expires or they end it.'), row(code, button('Join', redeem, 'primary'))));
  if (!activeSession) return;

  const s = activeSession;
  const store = await api('GET', `/stores/${encodeURIComponent(s.store_id)}`);
  const allowed = Object.entries(state.meta.commands).filter(([, c]) => s.scopes.includes(c.scope));
  const canRun = t => allowed.some(([x]) => x === t);
  const ticket = select([['', '(no ticket)'], ...store.tickets.map(t => [t.ticket_id, `#${t.number} ${t.subject}`])], '', { 'aria-label': 'Ticket' });
  const reason = input({ placeholder: 'Reason the owner will read (required)', style: 'flex:1;min-width:260px', 'aria-label': 'Reason' });
  const status = box('div', { class: 'meta', role: 'status' });
  const watch = async cid => {
    for (let i = 0; i < 40; i++) {
      if (!status.isConnected) return;
      const { command } = await api('GET', `/commands/${encodeURIComponent(cid)}`);
      status.replaceChildren(`${state.meta.commands[command.type]?.label || command.type}: `, pill(command.status), command.failure?.code ? ` ${command.failure.code} — ${command.failure.message}` : '',
        command.result?.bundle_id ? h('a', { href: href('diagnostic', { id: command.result.bundle_id }), style: 'margin-left:8px' }, 'Open report') : null);
      if (['succeeded', 'failed', 'rejected'].includes(command.status)) return;
      await new Promise(r => setTimeout(r, 2000));
    }
  };
  const issue = async (type, payload, fallback) => {
    const r = await act(() => api('POST', '/commands', { session_id: s.session_id, type, payload, reason: reason.value || fallback, ticket_id: ticket.value || undefined }));
    if (r) { toast(state.meta.commands[type].sensitive ? 'Sent — waiting for the owner to approve.' : 'Signed and queued — the store runs it on its next check-in.'); watch(r.command.command_id); }
  };

  const reports = allowed.filter(([, c]) => c.report);
  const kids = [
    h('h2', {}, `Connected to ${store.store.business_name} `, h('span', { class: 'sid' }, store.store.software_id), ' ', pill('active')),
    h('p', { class: 'meta' }, `Allowed: ${s.scopes.map(x => state.meta.scopes[x] || x).join(' · ')} · ends ${when(s.expires_at)}${s.reason ? ` · ${s.reason}` : ''}`),
    row(button('Leave session', async () => { if (await act(() => api('POST', `/sessions/${encodeURIComponent(s.session_id)}/end`), 'Session ended')) { activeSession = null; refresh(); } }), link('Open store', 'store', { id: s.store_id })),
    row('Ticket', ticket, reason),
  ];
  if (reports.length) {
    kids.push(h('h3', {}, 'Read-only checks'), h('p', { class: 'muted' }, 'These collect a report and change nothing. The owner sees exactly what was shared in their History.'),
      row(reports.map(([t, c]) => button(c.label, () => issue(t, {}, c.label)))));
  }
  if (canRun('support_preferences.update')) {
    const channel = select([['', '(unchanged)'], 'in_app', 'whatsapp', 'phone', 'email'], '', { 'aria-label': 'Contact channel' });
    const hours = select([['', '(unchanged)'], 'any', 'business_hours', 'morning', 'evening'], '', { 'aria-label': 'Contact hours' });
    const lang = select([['', '(unchanged)'], 'en', 'hi', 'gu', 'mr', 'ta', 'te', 'kn', 'bn'], '', { 'aria-label': 'Language' });
    kids.push(h('h3', {}, 'Support contact preference'), row('Channel', channel, 'Hours', hours, 'Language', lang, button('Send signed change', () => {
      const payload = {};
      if (channel.value) payload.contact_channel = channel.value;
      if (hours.value) payload.contact_hours = hours.value;
      if (lang.value) payload.language = lang.value;
      if (!Object.keys(payload).length) { toast('Choose something to change', true); return; }
      issue('support_preferences.update', payload, 'Owner asked to change contact preference');
    }, 'primary')));
  }
  if (canRun('plugin.install')) {
    const packages = (await api('GET', '/plugins')).plugins.filter(p => p.status === 'active');
    const pick = select(packages.length ? packages.map(p => [`${p.plugin_id}@${p.version}`, `${p.name} ${p.version}`]) : [['', '(upload one under Add-ons)']], '', { 'aria-label': 'Add-on' });
    const remove = select(store.plugins.map(p => [p.plugin_id, `${p.plugin_id} ${p.version}`]), '', { 'aria-label': 'Installed add-on' });
    kids.push(h('h3', {}, 'Add-ons'), h('p', { class: 'muted' }, 'The owner approves every install in their app.'),
      row('Install', pick, button('Send for owner approval', () => { if (!pick.value) return; const [plugin_id, version] = pick.value.split('@'); issue('plugin.install', { plugin_id, version }, 'Install the add-on the owner requested'); }, 'primary')),
      store.plugins.length ? row('Remove', remove, button('Remove add-on', () => confirm('Remove this add-on?') && issue('plugin.uninstall', { plugin_id: remove.value }, 'Remove add-on'), 'danger')) : null);
  }
  if (!allowed.length) kids.push(h('p', { class: 'muted' }, 'The owner did not grant a scope that any available command needs.'));
  kids.push(status);
  main.append(panel(null, kids));
}

// ───────────── diagnostics ─────────────

async function diagnostics(main, _p, query) {
  const { diagnostics: list } = await api('GET', `/diagnostics${qs({ store_id: query.store_id, kind: query.kind, ticket_id: query.ticket_id })}`);
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Diagnostic & repair reports'), h('span', { class: 'meta' }, `Deleted automatically after the retention period`)),
    panel(null,
      row(select([['', 'Any kind'], ...Object.entries(state.meta.commands).filter(([, c]) => c.report).map(([k, c]) => [k, c.label])], query.kind, { 'aria-label': 'Kind', onchange: e => go('diagnostics', {}, { ...query, kind: e.target.value || undefined }) })),
      table([['Collected', x => when(x.createdAt)], ['Kind', x => titleCase(x.kind)], ['Store', x => x.store_id], ['By', x => x.requested_by?.name || '—'], ['Ticket', x => (x.ticket_id ? link('Open', 'ticket', { id: x.ticket_id }) : '—')], ['Expires', x => when(x.expires_at)]],
        list, { href: x => href('diagnostic', { id: x.bundle_id }), empty: 'No reports.' })));
}

async function diagnostic(main, { id }) {
  const { diagnostic: x } = await api('GET', `/diagnostics/${encodeURIComponent(id)}`);
  const checks = Array.isArray(x.data?.checks) ? x.data.checks : null;
  main.append(
    h('p', {}, h('a', { href: href('store', { id: x.store_id }) }, '← Store')),
    h('div', { class: 'page-head' }, h('h1', {}, titleCase(x.kind || 'diagnostics.request')), x.ticket_id ? link('Linked ticket', 'ticket', { id: x.ticket_id }) : null),
    panel(null,
      h('p', { class: 'meta' }, `Collected ${when(x.createdAt)} for ${x.requested_by?.name || 'support'} · redacted by the store · deleted automatically ${when(x.expires_at)} · viewing is audited`),
      x.data?.summary ? h('p', {}, h('strong', {}, x.data.summary)) : null,
      checks ? table([['Check', c => c.label], ['Count', c => String(c.count)], ['Status', c => pill(c.status === 'warn' && c.count ? 'needs attention' : 'ok', c.status === 'warn' && c.count ? 'bad' : 'ok')], ['Hint', c => c.hint || '']], checks) : null,
      h('details', { open: !checks }, h('summary', {}, 'Full report'), h('pre', { class: 'report' }, JSON.stringify(x.data, null, 2)))));
}

// ───────────── add-ons ─────────────

const EXAMPLE_MANIFEST = {
  id: 'staff-sales', name: 'Staff-wise sales', version: '1.0.0', description: 'Sales total per salesperson', data: ['invoices'], roles: ['admin', 'manager'],
  reports: [{ id: 'by-staff', title: 'Sales by staff', data: ['invoices'], params: [{ key: 'from', label: 'From', type: 'date' }, { key: 'to', label: 'To', type: 'date' }] }],
  widgets: [{ id: 'bills-30d', title: 'Bills (30 days)', data: ['invoices'] }],
};
const EXAMPLE_CODE = `// Runs in a sandbox: plain JavaScript only (no require, network, files or timers).
var plugin = {
  reports: {
    'by-staff': function (data, params) {
      var totals = {};
      data.invoices.forEach(function (bill) {
        if (bill.status !== 'active') return;
        totals[bill.billed_by] = (totals[bill.billed_by] || 0) + bill.grand_total;
      });
      return {
        columns: [{ key: 'staff', label: 'Staff' }, { key: 'sales', label: 'Sales (₹)' }],
        rows: Object.keys(totals).map(function (name) { return { staff: name, sales: Math.round(totals[name]) }; }),
      };
    },
  },
  widgets: { 'bills-30d': function (data) { return { value: data.invoices.length, hint: 'last 30 days' }; } },
};`;

async function addons(main) {
  const { plugins } = await api('GET', '/plugins');
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Add-ons')));
  if (can('plugin.manage')) {
    const manifest = textarea({ rows: 14, class: 'mono', 'aria-label': 'Manifest JSON', value: JSON.stringify(EXAMPLE_MANIFEST, null, 2) });
    const code = textarea({ rows: 18, class: 'mono', 'aria-label': 'Add-on code', value: EXAMPLE_CODE });
    const notes = input({ placeholder: 'Internal note, e.g. "Aurum — ticket #12"', style: 'flex:1', 'aria-label': 'Notes' });
    main.append(panel('Build an add-on for a store',
      h('p', { class: 'muted' }, 'The cloud validates and signs each version; stores only run InvyoX-signed code in a sandbox after the owner approves. Versions are immutable.'),
      grid(field('Manifest (JSON)', manifest), field('Code', code)),
      row(notes, button('Validate & sign', async () => {
        let m; try { m = JSON.parse(manifest.value); } catch { toast('Manifest is not valid JSON', true); return; }
        if (await act(() => api('POST', '/plugins', { manifest: m, code: code.value, notes: notes.value }), 'Signed')) refresh();
      }, 'primary'))));
  }
  main.append(panel(`Versions (${plugins.length})`, table([
    ['Add-on', p => h('div', {}, h('strong', {}, p.name), h('div', { class: 'meta' }, p.plugin_id, p.notes ? ` · ${p.notes}` : ''))],
    ['Version', p => p.version], ['Reads', p => (p.manifest.data || []).join(', ')], ['Uploaded', p => `${when(p.created_at)} · ${p.created_by?.name || ''}`], ['State', p => pill(p.status, p.status === 'active' ? 'ok' : 'muted')],
    ['', p => (can('plugin.manage') && p.status === 'active' ? button('Withdraw', async () => {
      if (confirm('Withdraw this version?') && await act(() => api('POST', `/plugins/${encodeURIComponent(p.plugin_id)}/${encodeURIComponent(p.version)}/withdraw`), 'Withdrawn')) refresh();
    }, 'danger') : '')],
  ], plugins, { empty: 'No add-ons yet.' })));
}

// ───────────── plan codes ─────────────

async function plancodes(main) {
  const { enrollments } = await api('GET', '/enrollments');
  const label = input({ placeholder: 'Who is it for?', style: 'flex:1;min-width:220px', 'aria-label': 'Label' });
  const plan = select(['trial', 'starter', 'pro', 'enterprise'], 'pro', { 'aria-label': 'Plan' });
  const uses = input({ type: 'number', min: 0, max: 1000, value: 1, style: 'width:80px', 'aria-label': 'Uses (0 = unlimited)' });
  const days = input({ type: 'number', min: 1, max: 365, value: 30, style: 'width:80px', 'aria-label': 'Valid days' });
  const shown = h('div');
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Plan codes')),
    panel('Issue a plan code',
      h('p', { class: 'muted' }, 'Plan changes for set-up stores (e.g. after a renewal or upgrade deal). The owner enters the code in Support → Licence & activation. CRM deals and renewals never change a plan by themselves.'),
      row(label, 'Plan', plan, 'Uses', uses, 'Valid days', days, button('Create code', async () => {
        const r = await act(() => api('POST', '/enrollments', { label: label.value, plan: plan.value, max_uses: Number(uses.value), expires_in_days: Number(days.value) }));
        if (r) shown.replaceChildren(h('div', { class: 'msg agent' }, h('div', { class: 'meta' }, 'Shown only once — give it to the owner.'), h('div', { class: 'code-box' }, r.code)));
      }, 'primary')), shown),
    panel('Codes', table([
      ['For', e => h('div', {}, e.label, h('div', { class: 'meta mono' }, e.code_id))], ['Plan', e => e.plan], ['Used', e => `${e.uses} / ${e.max_uses || '∞'}`], ['Expires', e => when(e.expires_at)],
      ['State', e => (e.revoked ? pill('revoked') : e.usable ? pill('usable', 'ok') : pill('used up / expired', 'muted'))],
      ['', e => (e.usable ? button('Revoke', async () => { if (confirm('Revoke this code?') && await act(() => api('POST', `/enrollments/${encodeURIComponent(e.code_id)}/revoke`), 'Revoked')) refresh(); }, 'danger') : '')],
    ], enrollments, { empty: 'No codes yet.' })));
}

export default { stores, store, session, diagnostics, diagnostic, addons, plancodes };
