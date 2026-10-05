import {
  h, box, api, state, can, go, href, link, toast, act, download, when, day, ago, mins, titleCase, pill, panel, row, facts, field, input, textarea, select, button,
  table, pagedList, qs, filterBar, empty, agentsDirectory, stateView,
} from '../core.mjs';

/** Overview, support inbox, ticket workspace and tasks. */

const refresh = () => window.dispatchEvent(new Event('ix:refresh'));
const VIEWS = [
  ['mine', 'Mine'], ['unassigned', 'Unassigned'], ['urgent', 'Urgent'], ['breaching_soon', 'Breaching soon'], ['breached', 'Breached'],
  ['waiting_on_owner', 'Waiting on owner'], ['stale', 'Stale'], ['follow_up', 'Follow-up due'], ['open', 'All open'], ['all', 'Everything'],
];

const slaCell = t => {
  const left = t.sla?.first_response_minutes_left ?? t.sla?.resolution_minutes_left;
  return h('span', {}, pill(t.sla_state), left !== null && left !== undefined && t.sla_state !== 'met'
    ? h('div', { class: 'meta' }, left < 0 ? `${mins(-left)} over` : `${mins(left)} left`) : null);
};

// ───────────── overview ─────────────

async function overview(main) {
  const cards = [];
  const card = (label, value, target, cls = '') => h('a', { class: 'metric-card', href: target }, h('div', { class: `metric ${cls}` }, String(value ?? '—')), h('div', { class: 'muted' }, label));
  const jobs = [];
  if (can('ticket.read')) jobs.push(api('GET', '/tickets/counts').then(({ counts }) => cards.push(
    card('Assigned to me', counts.mine, href('inbox', {}, { view: 'mine' })),
    card('Unassigned', counts.unassigned, href('inbox', {}, { view: 'unassigned' }), counts.unassigned ? 'warn' : ''),
    card('Urgent', counts.urgent, href('inbox', {}, { view: 'urgent' }), counts.urgent ? 'bad' : ''),
    card('SLA breached', counts.breached, href('inbox', {}, { view: 'breached' }), counts.breached ? 'bad' : ''),
    card('Breaching soon', counts.breaching_soon, href('inbox', {}, { view: 'breaching_soon' }), counts.breaching_soon ? 'warn' : ''),
    card('Waiting on owner', counts.waiting_on_owner, href('inbox', {}, { view: 'waiting_on_owner' })),
    card('Stale', counts.stale, href('inbox', {}, { view: 'stale' })),
  )));
  if (can('task.read') && state.features.crm !== false) jobs.push(api('GET', '/crm/tasks?assignee_id=me&due=overdue&limit=100').then(r => cards.push(card('My overdue tasks', r.items.length, href('tasks', {}, { due: 'overdue' }), r.items.length ? 'bad' : ''))).catch(() => undefined));
  if (can('onboarding.read') && state.features.crm !== false) jobs.push(api('GET', '/crm/onboarding?blocked=true&limit=100').then(r => cards.push(card('Onboarding blocked', r.items.length, href('onboarding', {}, { blocked: 'true' }), r.items.length ? 'warn' : ''))).catch(() => undefined));
  if (can('renewal.read') && state.features.crm !== false) jobs.push(api('GET', '/crm/renewals?due_within_days=30&status=upcoming&limit=100').then(r => cards.push(card('Renewals due in 30 days', r.items.length, href('renewals', {}, { due_within_days: '30' })))).catch(() => undefined));
  if (can('deal.read') && state.features.crm !== false) jobs.push(api('GET', '/crm/deals?status=open&sort=updatedAt&limit=100').then(r => {
    const stale = r.items.filter(d => Date.now() - new Date(d.updatedAt).getTime() > 21 * 86_400_000).length;
    cards.push(card('Deals untouched 21+ days', stale, href('deals', {}, { status: 'open' }), stale ? 'warn' : ''));
  }).catch(() => undefined));
  let alerts = null;
  if (can('ops.read')) jobs.push(api('GET', '/ops/alerts').then(r => { alerts = r.alerts; }).catch(() => undefined));
  await Promise.all(jobs);
  main.append(
    h('div', { class: 'page-head' }, h('h1', {}, `Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, ${state.agent.name.split(' ')[0]}`), h('span', { class: 'meta' }, `Updated ${when(new Date())}`)),
    panel('What needs attention', cards.length ? h('div', { class: 'metrics' }, cards) : empty('Nothing for your role yet.')),
    alerts ? panel('Alerts', alerts.length ? alerts.map(a => h('p', { class: a.severity }, '● ', h('a', { href: a.link }, a.text))) : empty('No alerts firing.')) : null,
    panel('Tips', h('p', { class: 'muted' }, 'Press / to find a store by Software ID or a ticket by #number. In lists, j/k move and Enter opens. Links to records can be shared and survive refresh.')));
}

// ───────────── inbox ─────────────

async function inbox(main, _p, query) {
  const view = query.view || (can('ticket.read_all') ? 'open' : 'mine');
  const [{ counts }, teams, directory, saved] = await Promise.all([
    api('GET', '/tickets/counts'), api('GET', '/teams').then(r => r.teams), agentsDirectory(), api('GET', '/saved-views').then(r => r.views),
  ]);
  const filters = { ...query, view };
  const tabs = h('nav', { class: 'tabs', 'aria-label': 'Inbox views' }, VIEWS.map(([v, label]) =>
    h('a', { href: href('inbox', {}, { ...query, view: v }), class: v === view ? 'active' : '' }, label, counts[v] !== undefined ? ` (${counts[v]})` : '')));
  const bar = filterBar('inbox', filters, [
    { key: 'status', label: 'Any status', options: state.meta.ticket_statuses },
    { key: 'severity', label: 'Any severity', options: state.meta.severities },
    { key: 'category', label: 'Any category', options: state.meta.ticket_categories },
    { key: 'sla_state', label: 'Any SLA state', options: ['ok', 'at_risk', 'breached', 'met'] },
    { key: 'assignee_id', label: 'Any assignee', options: [['me', 'Me'], ['none', 'Unassigned'], ...directory.map(a => [a.id, a.name])] },
    { key: 'team', label: 'Any team', options: teams.map(t => [t.team_id, t.name]) },
    { key: 'tag', label: 'Tag' }, { key: 'app_version', label: 'App version' }, { key: 'software_id', label: 'Software ID' }, { key: 'q', label: 'Subject contains' },
  ]);
  const savedPicker = row(
    select([['', 'Saved views…'], ...saved.map(v => [v.view_id, `${v.name}${v.shared ? ' (shared)' : ''}`])], '', { 'aria-label': 'Saved views', onchange: e => { const v = saved.find(x => x.view_id === e.target.value); if (v) go('inbox', {}, v.filters); } }),
    button('Save current filters', async () => {
      const name = prompt('Name this view'); if (!name) return;
      await act(() => api('POST', '/saved-views', { name, filters: Object.fromEntries(Object.entries(filters).filter(([k, v]) => v && k !== 'cursor')) }), 'View saved');
      refresh();
    }),
    can('ticket.reply') ? button('Log a call / WhatsApp', () => go('stores')) : null);
  const list = pagedList([
    ['#', t => String(t.number)],
    ['Subject', t => h('div', {}, h('a', { href: href('ticket', { id: t.ticket_id }) }, t.subject), t.tags?.length ? h('div', { class: 'meta' }, t.tags.map(x => `#${x}`).join(' ')) : null)],
    ['Store', t => h('div', {}, h('span', { class: 'sid' }, t.software_id || '—'), h('div', { class: 'meta' }, t.business_name || ''))],
    ['Assignee', t => (t.assignee?.name || h('span', { class: 'muted' }, 'Unassigned'))],
    ['SLA', slaCell],
    ['Severity', t => h('span', {}, pill(t.severity), t.internal_priority ? h('span', {}, ' ', pill(t.internal_priority)) : null)],
    ['Status', t => pill(t.status)],
    ['Activity', t => ago(t.last_activity_at)],
  ], async cursor => { const r = await api('GET', `/tickets${qs({ ...filters, cursor })}`); return { items: r.tickets, next_cursor: r.next_cursor }; },
  { href: t => href('ticket', { id: t.ticket_id }), empty: 'No tickets in this view.' });
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Support inbox')), tabs, panel(null, bar, savedPicker, list));
}

// ───────────── ticket workspace ─────────────

async function ticket(main, { id }) {
  const d = await api('GET', `/tickets/${encodeURIComponent(id)}`);
  const t = d.ticket;
  const [directory, teams, macros] = await Promise.all([agentsDirectory(), api('GET', '/teams').then(r => r.teams), can('macro.read') ? api('GET', '/macros').then(r => r.macros) : []]);
  const redo = () => refresh();

  // Conversation (owner-visible) and internal notes (never shown to the owner)
  const conversation = panel('Conversation — the owner sees this',
    t.messages.map(m => h('div', { class: `msg ${m.author.kind}` }, h('div', { class: 'meta' }, `${m.author.kind === 'ai' ? 'InvyoX AI' : m.author.name || m.author.kind} · ${when(m.at)}`), m.body)));
  if (can('ticket.reply')) {
    const reply = textarea({ rows: 5, placeholder: 'Reply to the owner…', 'aria-label': 'Reply' });
    const after = select([['waiting_on_owner', 'Then: waiting on owner'], ['in_progress', 'Then: in progress'], ['resolved', 'Then: resolved']], 'waiting_on_owner', { 'aria-label': 'Status after reply' });
    let macroId = '';
    const macroPick = macros.length ? select([['', 'Insert saved reply…'], ...macros.map(m => [m.macro_id, m.title])], '', {
      'aria-label': 'Saved replies',
      onchange: e => { const m = macros.find(x => x.macro_id === e.target.value); if (m) { reply.value = m.body; macroId = m.macro_id; if (m.set_status) after.value = m.set_status; } },
    }) : null;
    conversation.append(reply, row(button('Send reply', async () => {
      if (!reply.value.trim()) return;
      if (await act(() => api('POST', `/tickets/${encodeURIComponent(id)}/reply`, { body: reply.value, status: after.value, macro_id: macroId || undefined }), 'Reply sent')) redo();
    }, 'primary'), after, macroPick));
    conversation.dataset.replyBox = '1';
    conversation.replyBox = reply;
  }

  const notes = panel('Internal notes — never visible to the owner',
    d.internal_notes.length ? d.internal_notes.map(n => h('div', { class: 'msg note' }, h('div', { class: 'meta' }, `${titleCase(n.kind)} · ${n.author?.name || ''} · ${when(n.createdAt)}`), n.body)) : h('p', { class: 'muted' }, 'No notes yet.'));
  if (can('ticket.note')) {
    const body = textarea({ placeholder: 'Internal note, handoff or escalation…', 'aria-label': 'Internal note' });
    const kind = select([['note', 'Note'], ['escalation', 'Escalation'], ['handoff', 'Handoff']], 'note', { 'aria-label': 'Note kind' });
    const mention = select([['', 'Mention…'], ...directory.map(a => [a.id, a.name])], '', { 'aria-label': 'Mention an agent' });
    notes.append(body, row(button('Add internal note', async () => {
      if (!body.value.trim()) return;
      if (await act(() => api('POST', `/tickets/${encodeURIComponent(id)}/internal-notes`, { body: body.value, kind: kind.value, mentions: mention.value ? [mention.value] : undefined }), 'Note added')) redo();
    }), kind, mention));
    const dir = select([['inbound', 'Inbound call'], ['outbound', 'Outbound call']], 'outbound', { 'aria-label': 'Call direction' });
    const ch = select([['phone', 'Phone'], ['whatsapp', 'WhatsApp']], 'phone', { 'aria-label': 'Channel' });
    const summary = input({ placeholder: 'Call summary', style: 'flex:1;min-width:200px', 'aria-label': 'Call summary' });
    const minutes = input({ type: 'number', min: 0, max: 600, placeholder: 'min', style: 'width:80px', 'aria-label': 'Duration in minutes' });
    notes.append(h('h3', {}, 'Log a call'), row(dir, ch, summary, minutes, button('Log call', async () => {
      if (!summary.value.trim()) return;
      if (await act(() => api('POST', `/tickets/${encodeURIComponent(id)}/calls`, { direction: dir.value, channel: ch.value, summary: summary.value, duration_min: minutes.value ? Number(minutes.value) : undefined }), 'Call logged')) redo();
    })));
  }

  // Assignment & fields
  const side = [];
  if (can('ticket.assign')) {
    const who = select([['', 'Unassigned'], ...directory.map(a => [a.id, `${a.name} (${titleCase(a.role)})`])], t.assignee?.id || '', { 'aria-label': 'Assignee' });
    const team = select([['', 'No team'], ...teams.map(x => [x.team_id, x.name])], t.team || '', { 'aria-label': 'Team' });
    const handoff = input({ placeholder: 'Handoff note (optional, internal)', 'aria-label': 'Handoff note' });
    side.push(panel('Assignment', row(who, team), handoff, row(
      button('Save assignment', async () => { if (await act(() => api('PATCH', `/tickets/${encodeURIComponent(id)}/assign`, { assignee_id: who.value || null, team: team.value || null, note: handoff.value || undefined }), 'Assigned')) redo(); }, 'primary'),
      t.assignee?.id !== state.agent.id ? button('Take it', async () => { if (await act(() => api('PATCH', `/tickets/${encodeURIComponent(id)}/assign`, { assignee_id: 'me' }), 'Assigned to you')) redo(); }) : null)));
  }
  if (can('ticket.update')) {
    const st = select(state.meta.ticket_statuses, t.status, { 'aria-label': 'Status' });
    const sev = select(state.meta.severities, t.severity, { 'aria-label': 'Severity' });
    const cat = select(state.meta.ticket_categories, t.category, { 'aria-label': 'Category' });
    const prio = select([['', 'No internal priority'], 'p1', 'p2', 'p3', 'p4'], t.internal_priority, { 'aria-label': 'Internal priority' });
    const tags = input({ value: (t.tags || []).join(', '), placeholder: 'tags, comma separated', 'aria-label': 'Tags' });
    const follow = input({ type: 'date', value: t.follow_up_at ? String(t.follow_up_at).slice(0, 10) : '', 'aria-label': 'Follow-up date' });
    const dup = input({ value: t.duplicate_of || '', placeholder: 'Duplicate of ticket id', 'aria-label': 'Duplicate of' });
    side.push(panel('Details', field('Status', st), field('Severity (changes SLA)', sev), field('Category', cat), field('Internal priority', prio), field('Tags', tags), field('Follow up on', follow), field('Duplicate of', dup),
      button('Save changes', async () => {
        const body = {
          status: st.value, severity: sev.value, category: cat.value, internal_priority: prio.value,
          tags: tags.value.split(',').map(x => x.trim().toLowerCase()).filter(Boolean), follow_up_at: follow.value ? new Date(follow.value).toISOString() : null,
          ...(dup.value.trim() ? { duplicate_of: dup.value.trim() } : {}),
        };
        if (await act(() => api('PATCH', `/tickets/${encodeURIComponent(id)}`, body), 'Saved')) redo();
      }, 'primary')));
  }

  // Copilot (loads on demand)
  const copilotBox = box('div');
  copilotBox.append(button('Ask copilot', async () => {
    copilotBox.replaceChildren(h('p', { class: 'muted' }, 'Thinking…'));
    try {
      const c = await api('GET', `/tickets/${encodeURIComponent(id)}/copilot`);
      const replyBox = conversation.replyBox;
      copilotBox.replaceChildren(
        h('p', {}, c.summary.text),
        c.next_best_actions.length ? [h('h3', {}, 'Next best actions'), h('ul', {}, c.next_best_actions.map(a => h('li', {}, h('strong', {}, a.action), h('div', { class: 'meta' }, a.why))))] : null,
        c.suggested_replies.length ? [h('h3', {}, 'Suggested replies'), c.suggested_replies.map(s => h('div', { class: 'msg' }, s.body,
          h('div', { class: 'meta' }, 'Source: ', s.citations.map(ci => link(ci.title, 'article', { id: ci.article_id }))),
          replyBox ? button('Use this reply', () => { replyBox.value = s.body; replyBox.focus(); }) : null))] : h('p', { class: 'muted' }, 'No published knowledge-base article matches yet.'),
        c.duplicates.length ? [h('h3', {}, 'Possible duplicates'), h('ul', {}, c.duplicates.map(x => h('li', {}, link(`#${x.number} ${x.subject}`, 'ticket', { id: x.ticket_id }), h('span', { class: 'meta' }, ` — ${x.reason}`))))] : null,
        c.diagnostics.length ? [h('h3', {}, 'Reports explained'), c.diagnostics.map(x => h('div', {}, link(`${titleCase(x.kind)} · ${when(x.created_at)}`, 'diagnostic', { id: x.bundle_id }), h('ul', {}, x.explanation.map(e => h('li', {}, e)))))] : null,
        can('ticket.reply') ? row(h('span', { class: 'meta' }, 'AI triage:'), ['helpful', 'unhelpful', 'wrong_category', 'wrong_severity'].map(r => button(titleCase(r), () => act(() => api('POST', `/tickets/${encodeURIComponent(id)}/ai-feedback`, { rating: r }), 'Thanks — recorded')))) : null);
    } catch (e) { copilotBox.replaceChildren(stateView(e)); }
  }));
  side.push(panel('Copilot', copilotBox));

  // Linked records
  const linked = panel('Linked work');
  linked.append(h('h3', {}, 'Product insights'), d.insights.length ? h('ul', {}, d.insights.map(i => h('li', {}, link(i.title, 'insight', { id: i.insight_id }), ' ', pill(i.status), h('span', { class: 'meta' }, ` ${i.count} ticket(s)`)))) : h('p', { class: 'muted' }, 'None.'));
  if (can('insight.manage')) linked.append(row(
    button('Convert to new insight', async () => { const r = await act(() => api('POST', `/tickets/${encodeURIComponent(id)}/insight`, {}), 'Insight created'); if (r) go('insight', { id: r.insight.insight_id }); }),
    button('Link to insight…', async () => { const iid = prompt('Insight id (ins_…)'); if (iid && await act(() => api('POST', `/tickets/${encodeURIComponent(id)}/insight`, { insight_id: iid.trim() }), 'Linked')) redo(); })));
  linked.append(h('h3', {}, 'Engineering'), d.engineering_issues.length ? h('ul', {}, d.engineering_issues.map(i => h('li', {}, link(`ENG-${i.number} ${i.title}`, 'issue', { id: i.issue_id }), ' ', pill(i.status)))) : h('p', { class: 'muted' }, 'None.'));
  if (can('engineering.manage')) linked.append(button('Open engineering issue', async () => {
    const title = prompt('Engineering issue title', t.subject); if (!title) return;
    const r = await act(() => api('POST', '/engineering', { title, ticket_ids: [t.ticket_id], diagnostic_bundle_ids: d.diagnostics.map(x => x.bundle_id), command_ids: d.commands.map(c => c.command_id), module: t.module, customer_urgency: t.severity }), 'Engineering issue opened');
    if (r) go('issue', { id: r.issue.issue_id });
  }));
  linked.append(h('h3', {}, 'Follow-up tasks'), d.tasks.length ? h('ul', {}, d.tasks.map(x => h('li', {}, x.title, ' ', pill(x.status), h('span', { class: 'meta' }, ` ${x.assignee_name || ''} · due ${day(x.due_at)}`)))) : h('p', { class: 'muted' }, 'None.'));
  if (can('task.create') && state.features.crm !== false) {
    const title = input({ placeholder: 'Follow-up task', value: `Follow up: #${t.number}`, 'aria-label': 'Task title' });
    const due = input({ type: 'date', 'aria-label': 'Due date' });
    linked.append(row(title, due, button('Create task', async () => {
      if (await act(() => api('POST', '/crm/tasks', { title: title.value, due_at: due.value ? new Date(due.value).toISOString() : undefined, related: { type: 'ticket', id: t.ticket_id } }), 'Task created')) redo();
    })));
  }
  if (d.known_issues.length) linked.append(h('h3', {}, 'Known issues'), h('ul', {}, d.known_issues.map(k => h('li', {}, k.title, k.workaround ? h('div', { class: 'meta' }, `Workaround: ${k.workaround}`) : null))));
  linked.append(h('h3', {}, 'Reports & commands'),
    d.diagnostics.length ? h('ul', {}, d.diagnostics.map(x => h('li', {}, link(`${titleCase(x.kind)} · ${when(x.createdAt)}`, 'diagnostic', { id: x.bundle_id })))) : h('p', { class: 'muted' }, 'No reports linked. Run one from a support session with this ticket selected.'),
    d.commands.length ? h('ul', {}, d.commands.map(c => h('li', {}, `${state.meta.commands[c.type]?.label || c.type} `, pill(c.status), h('span', { class: 'meta' }, ` ${when(c.createdAt)}`)))) : null);

  const files = panel('Attachments', d.attachments.length ? h('ul', {}, d.attachments.map(a => h('li', {},
    button(`${a.filename} (${Math.max(1, Math.round(a.size_bytes / 1024))} KB)`, () => act(() => download(`/tickets/${encodeURIComponent(id)}/attachments/${a.attachment_id}`, a.filename))),
    ' ', pill(a.visibility === 'internal' ? 'internal' : 'shared', a.visibility === 'internal' ? 'warn' : 'info'),
    h('span', { class: 'meta' }, ` from ${a.source}${a.consent ? `, consent by ${a.consent.given_by} ${when(a.consent.given_at)}` : ''}`)))) : h('p', { class: 'muted' }, 'No files.'));
  if (can('ticket.attach')) {
    const file = input({ type: 'file', accept: 'image/png,image/jpeg,image/webp,application/pdf,text/plain', 'aria-label': 'File' });
    const share = h('label', {}, h('input', { type: 'checkbox' }), ' Share with the owner');
    files.append(row(file, share, button('Upload', async () => {
      const f = file.files[0]; if (!f) return;
      const data_base64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(f); });
      if (await act(() => api('POST', `/tickets/${encodeURIComponent(id)}/attachments`, { filename: f.name, content_type: f.type, data_base64, visibility: share.querySelector('input').checked ? 'owner_visible' : 'internal' }), 'Uploaded')) redo();
    })));
  }

  const history = h('details', {}, h('summary', {}, 'History'), h('div', {}, 'Loading…'));
  history.addEventListener('toggle', async () => {
    if (!history.open) return;
    try {
      const { events } = await api('GET', `/tickets/${encodeURIComponent(id)}/events`);
      history.lastChild.replaceChildren(table([['When', e => when(e.createdAt)], ['Who', e => e.actor?.name || e.actor?.kind], ['What', e => e.action]], events));
    } catch (e) { history.lastChild.replaceChildren(stateView(e)); }
  }, { once: false });

  const a = d.account;
  main.append(
    h('p', {}, h('a', { href: href('inbox') }, '← Inbox')),
    h('div', { class: 'page-head' }, h('h1', {}, `#${t.number} ${t.subject}`), pill(t.status), pill(t.severity), pill(t.sla_state)),
    panel(null, facts([
      ['Store', d.store ? link(`${d.store.software_id} ${d.store.business_name}`, 'store', { id: d.store.store_id }) : t.store_id],
      ['Account', a ? (a.can_open ? link(a.name, 'account', { id: a.account_id }) : a.name) : '—'],
      a ? ['Lifecycle / health', `${titleCase(a.lifecycle)} · ${a.health_score ?? '—'}`] : null,
      ['Category / module', `${titleCase(t.category)} · ${t.module}`],
      ['Plan / app', `${t.plan || '—'} · ${t.app_version || '—'}`],
      ['Channel / device', `${titleCase(t.channel)}${t.device_id ? ` · ${t.device_id}` : ''}`],
      ['First response due', t.first_response_at ? `Answered ${when(t.first_response_at)}` : when(t.first_response_due_at), t.sla_state === 'breached' && !t.first_response_at ? 'bad' : ''],
      ['Resolution due', when(t.resolution_due_at)],
      ['Assignee / team', `${t.assignee?.name || 'Unassigned'}${t.team ? ` · ${teams.find(x => x.team_id === t.team)?.name || t.team}` : ''}`],
      ['Opened', `${when(t.createdAt)} · reopened ${t.reopen_count || 0}×`],
      t.tags?.length ? ['Tags', t.tags.map(x => `#${x}`).join(' ')] : null,
      t.escalation_reason ? ['Escalation', t.escalation_reason, 'bad'] : null,
    ])),
    h('div', { class: 'split' }, h('div', {}, conversation, notes, files, history), h('div', {}, side, linked)));
}

// ───────────── tasks ─────────────

async function tasks(main, _p, query) {
  const filters = { assignee_id: 'me', ...query };
  const list = pagedList([
    ['Task', x => h('div', {}, x.title, x.notes ? h('div', { class: 'meta' }, x.notes) : null)],
    ['Related', x => (x.related?.type === 'ticket' ? link('Ticket', 'ticket', { id: x.related.id }) : x.related?.type === 'onboarding' ? link('Onboarding', 'onboarding_plan', { id: x.related.id }) : x.account_id ? link('Account', 'account', { id: x.account_id }) : '—')],
    ['Assignee', x => x.assignee_name || '—'],
    ['Due', x => h('span', { class: x.due_at && new Date(x.due_at) < new Date() && !['done', 'cancelled'].includes(x.status) ? 'bad' : '' }, day(x.due_at))],
    ['Priority', x => pill(x.priority)],
    ['Status', x => pill(x.status)],
    ['', x => (['done', 'cancelled'].includes(x.status) ? '' : row(
      button('Done', async () => { if (await act(() => api('PATCH', `/crm/tasks/${x.task_id}`, { version: x.version, status: 'done' }), 'Done')) refresh(); }),
      button('Cancel', async () => { if (await act(() => api('PATCH', `/crm/tasks/${x.task_id}`, { version: x.version, status: 'cancelled' }), 'Cancelled')) refresh(); })))],
  ], async cursor => api('GET', `/crm/tasks${qs({ ...filters, cursor })}`), { empty: 'No tasks.' });
  const title = input({ placeholder: 'New task', style: 'flex:1;min-width:220px', 'aria-label': 'Task title' });
  const due = input({ type: 'date', 'aria-label': 'Due date' });
  const prio = select(['normal', 'high', 'urgent', 'low'], 'normal', { 'aria-label': 'Priority' });
  main.append(
    h('div', { class: 'page-head' }, h('h1', {}, 'Tasks')),
    panel(null,
      filterBar('tasks', filters, [
        { key: 'assignee_id', label: 'Anyone', options: [['me', 'Mine']] },
        { key: 'due', label: 'Any due date', options: [['overdue', 'Overdue'], ['today', 'Due today'], ['week', 'Due this week']] },
        { key: 'status', label: 'Open', options: [['done', 'Done'], ['cancelled', 'Cancelled'], ['all', 'All']] },
      ]),
      can('task.create') ? row(title, due, prio, button('Add task', async () => {
        if (!title.value.trim()) return;
        if (await act(() => api('POST', '/crm/tasks', { title: title.value, due_at: due.value ? new Date(due.value).toISOString() : undefined, priority: prio.value }), 'Task added')) refresh();
      }, 'primary')) : null,
      list));
}

export default { overview, inbox, ticket, tasks };
