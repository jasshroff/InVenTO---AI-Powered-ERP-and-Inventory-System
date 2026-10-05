import {
  h, api, state, can, go, href, link, toast, act, download, when, ago, titleCase, pill, panel, row, grid, facts, field, input, textarea, select, button, table, pagedList, qs, filterBar, empty,
} from '../core.mjs';

/** Operations, audit log and settings (own security, staff, teams, macros, SLA, integrations, approvals, CRM events). */

const refresh = () => window.dispatchEvent(new Event('ix:refresh'));

// ───────────── operations ─────────────

async function ops(main) {
  const [alerts, metrics, cmds] = await Promise.all([api('GET', '/ops/alerts'), api('GET', '/ops/metrics'), api('GET', '/ops/command-failures')]);
  const kids = [h('div', { class: 'page-head' }, h('h1', {}, 'Operations'), h('span', { class: 'meta' }, `Evaluated ${when(alerts.evaluated_at)}`)),
    panel('Alert rules', table([['Rule', r => titleCase(r.rule)], ['State', r => pill(r.firing ? 'firing' : 'ok', r.firing ? r.severity : 'ok')], ['Detail', r => (r.firing ? h('a', { href: r.link }, r.text) : r.text)], ['Value', r => String(r.value)]], alerts.rules)),
    grid(
      panel('Remote commands (30 days)', table([['Command', c => state.meta.commands[c.type]?.label || c.type], ['Total', c => String(c.total)], ['Success', c => (c.success_rate === null ? '—' : `${c.success_rate}%`)], ['Failure codes', c => Object.entries(c.failure_codes).map(([k, v]) => `${k} ${v}`).join(', ') || '—']], cmds.commands, { empty: 'No commands yet.' })),
      panel(`This process (up ${Math.round(metrics.uptime_s / 60)} min, ${metrics.memory_mb} MB)`, facts(Object.entries(metrics.counters).map(([k, v]) => [k, String(v)])),
        table([['Route', r => h('span', { class: 'mono' }, r.route)], ['Calls', r => String(r.count)], ['4xx', r => String(r.errors_4xx)], ['5xx', r => h('span', { class: r.errors_5xx ? 'bad' : '' }, String(r.errors_5xx))], ['Avg ms', r => String(r.avg_ms)], ['Max ms', r => String(r.max_ms)]], metrics.routes.slice(0, 25))))];
  if (can('crm.events') && state.features.crm !== false) kids.push(await eventsPanel());
  main.append(...kids);
}

const eventsPanel = async () => {
  const [ev, runs] = await Promise.all([api('GET', '/crm/events?status=dead'), api('GET', '/crm/automation/runs')]);
  return panel('CRM event outbox & automation',
    facts([...Object.entries(ev.counts).map(([k, v]) => [titleCase(k), String(v), k === 'dead' && v ? 'bad' : '']), ['Queue lag', `${ev.lag_seconds}s`, ev.lag_seconds > 600 ? 'warn' : '']]),
    row(button('Process now', () => act(() => api('POST', '/crm/events/drain'), 'Processed').then(refresh)),
      button('Reconcile (re-derive dropped events)', () => act(() => api('POST', '/crm/reconcile', {}), 'Reconciled').then(refresh)),
      button('Run scheduled automation', () => act(() => api('POST', '/crm/automation/run'), 'Automation ran').then(refresh))),
    h('h3', {}, 'Dead-lettered events'),
    table([['Event', e => h('span', { class: 'mono' }, e.event_id)], ['Attempts', e => String(e.attempts)], ['Error', e => e.last_error], ['', e => button('Replay', () => act(() => api('POST', `/crm/events/${encodeURIComponent(e.event_id)}/replay`), 'Queued again').then(refresh))]], ev.items, { empty: 'None — consumers are healthy.' }),
    h('h3', {}, 'Recent automation'),
    table([['When', r => when(r.createdAt)], ['Rule', r => titleCase(r.rule)], ['Status', r => pill(r.status)], ['Outcome', r => r.outcome]], runs.items.slice(0, 20), { empty: 'No automation yet.' }));
};

// ───────────── audit ─────────────

async function audit(main, _p, query) {
  const directory = can('agent.read') ? (await api('GET', '/agents')).agents : [];
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Audit log')),
    panel(null,
      filterBar('audit', query, [
        ...(directory.length ? [{ key: 'agent_id', label: 'Any staff member', options: directory.map(a => [a.id, a.name]) }] : []),
        { key: 'action', label: 'Action starts with (e.g. ticket.)' }, { key: 'store_id', label: 'Store id' }, { key: 'from', label: 'From (YYYY-MM-DD)' }, { key: 'to', label: 'To (YYYY-MM-DD)' },
      ]),
      can('audit.export') ? row(button('Export CSV (with these filters)', () => act(() => download(`/audit/export${qs({ agent_id: query.agent_id, action: query.action, store_id: query.store_id, from: query.from, to: query.to })}`, 'invyox-audit.csv'), 'Exported'))) : null,
      pagedList([
        ['When', e => when(e.createdAt)], ['Who', e => `${e.actor?.name || e.actor?.kind || '—'}`], ['Action', e => h('span', { class: 'mono' }, e.action)],
        ['Store', e => (e.store_id ? link(e.store_id, 'store', { id: e.store_id }) : '—')], ['Ticket', e => (e.ticket_id ? link('Open', 'ticket', { id: e.ticket_id }) : '—')],
        ['From', e => (e.meta?.ip ? h('span', { class: 'meta' }, e.meta.ip) : '—')], ['Details', e => h('span', { class: 'mono' }, JSON.stringify(e.details || {}).slice(0, 160))],
      ], async cursor => { const r = await api('GET', `/audit${qs({ ...query, cursor })}`); return { items: r.events, next_cursor: r.next_cursor }; }, { empty: 'No events.' })));
}

// ───────────── settings ─────────────

const SECTIONS = [
  ['security', 'My security', () => true], ['agents', 'Staff', () => can('agent.read')], ['approvals', 'Approvals', () => can('approval.decide')],
  ['teams', 'Teams', () => can('ticket.read')], ['macros', 'Saved replies', () => can('macro.read')], ['sla', 'SLA & desk', () => can('ticket.read')],
  ['integrations', 'Integrations', () => can('integration.read') && state.features.crm !== false],
];

async function settings(main) { go('settings_section', { section: 'security' }); main.append(h('p', {}, 'Opening settings…')); }

async function settings_section(main, { section }, query) {
  const visible = SECTIONS.filter(s => s[2]());
  if (state.mfaSetup && section !== 'security') { go('settings_section', { section: 'security' }); return; }
  const tabs = h('nav', { class: 'tabs' }, visible.map(([k, l]) => h('a', { href: href('settings_section', { section: k }), class: k === section ? 'active' : '' }, l)));
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Settings')), state.mfaSetup ? null : tabs);
  const fn = { security, agents, approvals, teams, macros, sla, integrations }[section];
  if (!fn || !visible.some(s => s[0] === section)) { main.append(empty('Unknown or unavailable section.')); return; }
  await fn(main, query);
}

async function security(main) {
  const me = await api('GET', '/me');
  const { sessions } = await api('GET', '/auth/sessions');
  const mfaBox = h('div');
  if (me.agent.mfa_enabled) {
    const code = input({ inputmode: 'numeric', maxlength: 6, placeholder: '123456', 'aria-label': 'Current code' });
    mfaBox.append(h('p', { class: 'ok' }, '✓ Two-step sign-in is on.'), row(code, button('Turn off', async () => { if (await act(() => api('POST', '/me/mfa/disable', { code: code.value }), 'Two-step sign-in turned off')) refresh(); })));
  } else {
    mfaBox.append(
      me.mfa_setup_required ? h('p', { class: 'warn' }, 'An admin requires two-step sign-in for your account. Set it up to continue.') : h('p', { class: 'muted' }, 'Protect your console account with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).'),
      button('Set up authenticator', async () => {
        const r = await act(() => api('POST', '/me/mfa/setup'));
        if (!r) return;
        const code = input({ inputmode: 'numeric', maxlength: 6, placeholder: '123456', 'aria-label': 'Code from the app' });
        mfaBox.replaceChildren(
          h('p', {}, 'In your authenticator app choose "enter a setup key" and type this key (time-based, 6 digits):'),
          h('p', { class: 'code-box' }, r.secret.match(/.{1,4}/g).join(' ')),
          h('details', {}, h('summary', {}, 'Setup link (for apps that accept otpauth:// links)'), h('p', { class: 'mono' }, r.otpauth_url)),
          row(code, button('Confirm', async () => {
            if (await act(() => api('POST', '/me/mfa/enable', { code: code.value }), 'Two-step sign-in is on')) { state.mfaSetup = false; window.location.reload(); }
          }, 'primary')));
      }, 'primary'));
  }
  main.append(panel('Two-step sign-in', mfaBox));
  if (state.mfaSetup) return;
  const cur = input({ type: 'password', autocomplete: 'current-password', 'aria-label': 'Current password' });
  const next = input({ type: 'password', autocomplete: 'new-password', minlength: 12, 'aria-label': 'New password' });
  main.append(
    panel('Password', field('Current password', cur), field('New password (12+ characters)', next), button('Change password (signs out other sessions)', async () => {
      if (await act(() => api('POST', '/me/password', { current_password: cur.value, new_password: next.value }), 'Password changed')) { cur.value = ''; next.value = ''; refresh(); }
    })),
    panel('Your sessions', table([
      ['Signed in', s => `${when(s.created_at)}${s.current ? ' (this one)' : ''}`], ['Kind', s => s.kind], ['From', s => `${s.ip} · ${String(s.user_agent).slice(0, 60)}`], ['Last used', s => ago(s.last_used_at)],
      ['State', s => pill(s.active ? 'active' : s.revoked_at ? 'revoked' : 'expired', s.active ? 'ok' : 'muted')],
      ['', s => (s.active && !s.current ? button('Sign out', async () => { if (await act(() => api('POST', `/auth/sessions/${s.session_id}/revoke`, { reason: 'signed out by owner of session' }), 'Session ended')) refresh(); }, 'danger') : '')],
    ], sessions)));
}

async function agents(main, query = {}) {
  const { agents: list, roles } = await api('GET', '/agents');
  const kids = [];
  if (query.sessions_for && can('agent.manage')) {
    const who = list.find(a => a.id === query.sessions_for);
    const { sessions } = await api('GET', `/auth/sessions?agent_id=${encodeURIComponent(query.sessions_for)}`);
    kids.push(panel(`Sessions — ${who?.name || query.sessions_for}`, table([
      ['Signed in', s => when(s.created_at)], ['Kind', s => s.kind], ['From', s => `${s.ip} · ${String(s.user_agent).slice(0, 50)}`], ['Last used', s => ago(s.last_used_at)],
      ['State', s => pill(s.active ? 'active' : s.revoked_at ? 'revoked' : 'expired', s.active ? 'ok' : 'muted')],
      ['', s => (s.active ? button('Revoke', async () => { const reason = prompt('Reason'); if (reason !== null && await act(() => api('POST', `/auth/sessions/${s.session_id}/revoke`, { reason: reason || 'revoked by admin' }), 'Revoked')) refresh(); }, 'danger') : '')],
    ], sessions, { empty: 'No sessions.' })));
  }
  if (can('agent.manage')) {
    const email = input({ type: 'email', placeholder: 'Email', 'aria-label': 'Email' }); const name = input({ placeholder: 'Name', 'aria-label': 'Name' });
    const role = select(roles.map(r => [r.role, r.label]), 'support_agent', { 'aria-label': 'Role' });
    const pw = input({ type: 'password', autocomplete: 'new-password', placeholder: 'Initial password (12+)', 'aria-label': 'Initial password' });
    const mfa = h('label', {}, h('input', { type: 'checkbox', checked: true }), ' Require MFA');
    kids.push(panel('Add staff member', row(email, name, role), row(pw, mfa, button('Create', async () => {
      const r = await act(() => api('POST', '/agents', { email: email.value, name: name.value, role: role.value, password: pw.value || undefined, mfa_required: mfa.querySelector('input').checked }));
      if (r?.approval_required) toast('Admin roles need a second admin — sent for approval.');
      else if (r) toast('Staff member added');
      refresh();
    }, 'primary')), h('p', { class: 'meta' }, 'Integration service identities get scoped tokens (Issue token) instead of passwords.')));
  }
  kids.push(panel('Staff', table([
    ['Name', a => h('div', {}, h('strong', {}, a.name), h('div', { class: 'meta' }, a.email))], ['Role', a => a.role_label], ['Teams', a => String(a.teams.length)],
    ['MFA', a => (a.mfa_enabled ? pill('on', 'ok') : a.mfa_required ? pill('required, not set', 'warn') : pill('off', 'muted'))], ['Last sign-in', a => ago(a.last_login_at)], ['State', a => pill(a.is_active ? 'active' : 'disabled')],
    ['', a => (can('agent.manage') && a.id !== state.agent.id ? row(
      select([['', 'Change role…'], ...roles.map(r => [r.role, r.label])], '', { 'aria-label': 'Change role', onchange: async e => { if (!e.target.value) return; const r = await act(() => api('PATCH', `/agents/${a.id}`, { role: e.target.value })); if (r?.approval_required) toast('Sent for a second admin\'s approval.'); else if (r) toast('Role changed — their sessions were ended'); refresh(); } }),
      button(a.is_active ? 'Disable' : 'Enable', async () => { if (await act(() => api('PATCH', `/agents/${a.id}`, { is_active: !a.is_active }), 'Updated')) refresh(); }, a.is_active ? 'danger' : ''),
      button(a.mfa_required ? 'Unrequire MFA' : 'Require MFA', async () => { if (await act(() => api('PATCH', `/agents/${a.id}`, { mfa_required: !a.mfa_required }), 'Updated')) refresh(); }),
      a.mfa_enabled ? button('Reset MFA', async () => { const r = await act(() => api('POST', `/agents/${a.id}/reset-mfa`)); if (r?.approval_required) toast('Sent for a second admin\'s approval.'); else if (r) toast('MFA reset'); }) : null,
      a.role === 'integration_service' ? button('Issue token', async () => { const r = await act(() => api('POST', `/agents/${a.id}/tokens`, { label: prompt('Token label') || 'service token' })); if (r) prompt('Copy this token now — it is shown only once:', r.token); }) : null,
      button('Sessions', () => go('settings_section', { section: 'agents' }, { sessions_for: a.id })),
    ) : '')],
  ], list)));
  main.append(...kids);
}

async function approvals(main) {
  const { approvals: list } = await api('GET', '/approvals');
  main.append(panel('Dual-control approvals', h('p', { class: 'muted' }, 'Very sensitive actions (granting admin, resetting another admin\'s MFA) need a second admin. You cannot approve your own request, but you can withdraw it. With only one admin, create the second admin (or an owner admin) on the server with npm run create-agent.'),
    table([
      ['Requested', a => `${when(a.createdAt)} by ${a.requested_by?.name || '—'}`], ['Action', a => a.summary], ['Status', a => pill(a.status)],
      ['', a => (a.status === 'pending' && a.requested_by?.id !== state.agent.id ? row(
        button('Approve', async () => { if (await act(() => api('POST', `/approvals/${a.approval_id}/approve`), 'Approved')) refresh(); }, 'primary'),
        button('Reject', async () => { if (await act(() => api('POST', `/approvals/${a.approval_id}/reject`), 'Rejected')) refresh(); }, 'danger'))
        : a.status === 'pending' ? row(h('span', { class: 'meta' }, 'Waiting for another admin'), button('Cancel request', async () => { if (confirm('Withdraw this request?') && await act(() => api('POST', `/approvals/${a.approval_id}/reject`), 'Request withdrawn')) refresh(); }, 'danger'))
          : a.decided_by ? `${a.decided_by.name}, ${when(a.decided_at)}` : '')],
    ], list, { empty: 'No approvals.' })));
}

async function teams(main) {
  const [{ teams: list }, directory] = await Promise.all([api('GET', '/teams'), api('GET', '/agents/directory').then(r => r.agents)]);
  const nameOf = id => directory.find(a => a.id === id)?.name || id;
  const kids = [panel('Teams', table([['Team', t => h('strong', {}, t.name)], ['Members', t => t.members.map(nameOf).join(', ') || '—'], ['Description', t => t.description || '']], list, { empty: 'No teams yet.' }))];
  if (can('team.manage')) {
    const name = input({ placeholder: 'Team name', 'aria-label': 'Team name' });
    const members = select(directory.map(a => [a.id, a.name]), '', { multiple: true, size: 6, 'aria-label': 'Members' });
    kids.push(panel('New team', field('Name', name), field('Members (Ctrl/⌘-click to pick several)', members), button('Create team', async () => {
      if (await act(() => api('POST', '/teams', { name: name.value, members: [...members.selectedOptions].map(o => o.value) }), 'Team created')) refresh();
    }, 'primary')));
  }
  main.append(...kids);
}

async function macros(main) {
  const { macros: list } = await api('GET', '/macros');
  const title = input({ placeholder: 'Title', 'aria-label': 'Title' });
  const body = textarea({ rows: 5, placeholder: 'Reply text', 'aria-label': 'Reply text' });
  const tags = input({ placeholder: 'Tags to add (comma separated)', 'aria-label': 'Tags' });
  const status = select([['', 'Keep status'], 'waiting_on_owner', 'in_progress', 'resolved'], '', { 'aria-label': 'Set status' });
  const vis = select([['personal', 'Only me'], ...(can('macro.manage') ? [['shared', 'Whole team']] : [])], 'personal', { 'aria-label': 'Visibility' });
  main.append(
    panel('Saved replies', table([['Title', m => h('strong', {}, m.title)], ['Text', m => m.body.slice(0, 120)], ['For', m => titleCase(m.visibility)], ['Used', m => String(m.usage_count)],
      ['', m => (m.visibility === 'shared' && !can('macro.manage') ? '' : button('Delete', async () => { if (confirm('Delete this saved reply?') && await act(() => api('DELETE', `/macros/${m.macro_id}`), 'Deleted')) refresh(); }, 'danger'))]], list, { empty: 'No saved replies yet.' })),
    panel('New saved reply', field('Title', title), field('Text', body), row(tags, status, vis), button('Save', async () => {
      if (await act(() => api('POST', '/macros', { title: title.value, body: body.value, add_tags: tags.value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean), set_status: status.value, visibility: vis.value }), 'Saved')) refresh();
    }, 'primary')));
}

async function sla(main) {
  const [{ policies, defaults }, { settings: desk }] = await Promise.all([api('GET', '/sla-policies'), api('GET', '/support-settings')]);
  const fmt = t => `first reply ${t.first_response_min} min · resolve ${Math.round(t.resolution_min / 60)} h`;
  const kids = [panel('Built-in SLA targets (calendar time)', table([['Severity', ([k]) => pill(k)], ['Targets', ([, t]) => fmt(t)]], Object.entries(defaults))),
    panel('Plan policies', table([['Name', p => p.name], ['Plan', p => p.plan], ['Urgent', p => fmt(p.targets.urgent)], ['Normal', p => fmt(p.targets.normal)], ['Active', p => pill(p.active ? 'active' : 'off', p.active ? 'ok' : 'muted')]], policies, { empty: 'No plan-specific policies — built-in targets apply.' }))];
  if (can('sla.manage')) {
    const name = input({ placeholder: 'Policy name', 'aria-label': 'Policy name' }); const plan = input({ placeholder: 'Plan (e.g. enterprise or *)', 'aria-label': 'Plan' });
    const nums = Object.fromEntries(['urgent', 'high', 'normal', 'low'].map(s => [s, [input({ type: 'number', min: 1, value: defaults[s].first_response_min, style: 'width:90px', 'aria-label': `${s} first response minutes` }), input({ type: 'number', min: 1, value: defaults[s].resolution_min, style: 'width:100px', 'aria-label': `${s} resolution minutes` })]]));
    kids.push(panel('New plan policy (minutes)', row(name, plan), Object.entries(nums).map(([s, [a, b]]) => row(h('span', { style: 'width:70px' }, titleCase(s)), 'first reply', a, 'resolve', b)),
      button('Create policy', async () => {
        const targets = Object.fromEntries(Object.entries(nums).map(([s, [a, b]]) => [s, { first_response_min: Number(a.value), resolution_min: Number(b.value) }]));
        if (await act(() => api('POST', '/sla-policies', { name: name.value, plan: plan.value, targets }), 'Policy created')) refresh();
      }, 'primary'), h('p', { class: 'meta' }, 'Applies to new tickets and to severity changes; existing due dates are kept.')));
    const stale = input({ type: 'number', min: 1, value: desk.stale_after_hours, style: 'width:80px', 'aria-label': 'Stale after hours' });
    const soon = input({ type: 'number', min: 5, value: desk.breaching_soon_minutes, style: 'width:80px', 'aria-label': 'Breaching soon minutes' });
    const avail = input({ value: desk.availability_text, style: 'flex:1;min-width:260px', 'aria-label': 'Support availability text' });
    kids.push(panel('Support desk', row('Stale after', stale, 'hours · Breaching soon within', soon, 'minutes'), field('Availability (shown to staff)', avail),
      button('Save', async () => { if (await act(() => api('PATCH', '/support-settings', { stale_after_hours: Number(stale.value), breaching_soon_minutes: Number(soon.value), availability_text: avail.value }), 'Saved')) refresh(); })));
  }
  main.append(...kids);
}

async function integrations(main, query) {
  const d = await api('GET', '/crm/integrations');
  if (query.connected) toast('Integration connected');
  const kids = [panel('External CRM', h('p', { class: 'muted' }, 'Optional. InvyoX CRM stays the system of record for accounts, Software IDs and licences. Only approved providers can be connected; while developing, only the mock provider (which talks to nothing) is available.'),
    d.enabled ? null : h('p', { class: 'warn' }, 'Integrations are switched off on this cloud (CRM_INTEGRATIONS_ENABLED).'),
    table([
      ['Name', x => h('div', {}, h('strong', {}, x.name), h('div', { class: 'meta' }, x.provider))], ['Status', x => pill(x.status)], ['Last sync', x => ago(x.last_success_at)], ['Error', x => x.last_error || '—'],
      ['Webhook', x => h('span', { class: 'mono' }, x.webhook_url)],
      ['', x => (can('integration.manage') ? row(
        x.status !== 'connected' ? button('Connect', async () => { const r = await act(() => api('POST', `/crm/integrations/${x.integration_id}/connect`)); if (r) window.location.assign(r.authorize_url); }, 'primary') : null,
        x.status === 'connected' ? button('Sync now', () => act(() => api('POST', `/crm/integrations/${x.integration_id}/sync`, {}, { 'Idempotency-Key': `ui-${crypto.randomUUID()}` }), 'Sync queued')) : null,
        x.status === 'connected' ? button('Disconnect', async () => { if (confirm('Disconnect? Tokens are deleted and queued jobs stop.') && await act(() => api('POST', `/crm/integrations/${x.integration_id}/disconnect`), 'Disconnected')) refresh(); }, 'danger') : null) : '')],
    ], d.items, { empty: 'No integrations.' }))];
  if (can('integration.manage') && d.enabled) {
    const provider = select(d.providers.map(p => [p.id, p.label]), d.providers[0]?.id, { 'aria-label': 'Provider' });
    const name = input({ placeholder: 'Name', 'aria-label': 'Name' });
    const shown = h('div');
    kids.push(panel('Add integration', row(provider, name, button('Add', async () => {
      const r = await act(() => api('POST', '/crm/integrations', { provider: provider.value, name: name.value }));
      if (r) shown.replaceChildren(h('div', { class: 'msg agent' }, h('p', {}, 'Webhook signing secret — configure it at the provider. Shown only once:'), h('p', { class: 'mono' }, r.webhook_secret), h('p', { class: 'mono' }, r.integration.webhook_url)));
    }, 'primary')), shown));
  }
  main.append(...kids);
}

export default { ops, audit, settings, settings_section };
