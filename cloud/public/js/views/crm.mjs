import {
  h, api, state, can, go, href, link, toast, act, download, when, day, ago, titleCase, money, pill, panel, row, grid, facts, field, input, textarea, select, button,
  table, pagedList, qs, filterBar, empty, agentsDirectory,
} from '../core.mjs';

/**
 * CRM: accounts (the central workspace), contacts with outreach preferences, leads → conversion, deals and
 * pipeline transitions, onboarding checklists, renewals and reports. Nothing here issues Software IDs or
 * changes a licence; plan changes go through plan codes.
 */

const refresh = () => window.dispatchEvent(new Event('ix:refresh'));
const idem = () => ({ 'Idempotency-Key': `ui-${crypto.randomUUID()}` });
const iso = v => (v ? new Date(v).toISOString() : undefined);

// ───────────── accounts ─────────────

async function accounts(main, _p, query) {
  const directory = await agentsDirectory();
  const kids = [h('div', { class: 'page-head' }, h('h1', {}, 'Accounts'), h('span', { class: 'meta' }, can('account.read_all') ? 'All accounts' : 'Accounts you own or your team owns'))];
  if (can('account.create')) {
    const name = input({ placeholder: 'Business name', style: 'flex:1;min-width:200px', 'aria-label': 'Business name' });
    const city = input({ placeholder: 'City', 'aria-label': 'City' });
    const lifecycle = select(state.meta.lifecycles, 'prospect', { 'aria-label': 'Lifecycle' });
    kids.push(panel('New account', row(name, city, lifecycle, button('Create', async () => {
      const r = await act(() => api('POST', '/crm/accounts', { name: name.value, city: city.value, lifecycle: lifecycle.value }, idem()), 'Account created');
      if (r?.possible_duplicates?.length) toast(`Note: ${r.possible_duplicates.length} account(s) already have this name — check for duplicates.`, true);
      if (r) go('account', { id: r.account.account_id });
    }, 'primary'))));
  }
  kids.push(panel(null,
    filterBar('accounts', query, [
      { key: 'lifecycle', label: 'Any lifecycle', options: state.meta.lifecycles },
      { key: 'owner_id', label: 'Any owner', options: [['me', 'Mine'], ...directory.map(a => [a.id, a.name])] },
      { key: 'health_below', label: 'Any health', options: [['40', 'At risk (< 40)'], ['70', 'Below 70']] },
      { key: 'q', label: 'Name contains' },
    ]),
    pagedList([
      ['Account', a => h('div', {}, h('strong', {}, a.name), h('div', { class: 'meta' }, [titleCase(a.business_type), a.city].filter(Boolean).join(' · ')))],
      ['Lifecycle', a => pill(a.lifecycle)], ['Health', a => (a.health ? h('span', { class: a.health.score < 40 ? 'bad' : a.health.score < 70 ? 'warn' : 'ok' }, String(a.health.score)) : '—')],
      ['Stores', a => String(a.stores)], ['Owner', a => a.account_owner_name || '—'], ['Last contact', a => ago(a.last_contact_at)],
    ], cursor => api('GET', `/crm/accounts${qs({ ...query, cursor })}`), { href: a => href('account', { id: a.account_id }), empty: 'No accounts match.' })));
  main.append(...kids);
}

async function account(main, { id }, query) {
  const d = await api('GET', `/crm/accounts/${encodeURIComponent(id)}`);
  const a = d.account;
  const tab = query.tab || 'overview';
  const directory = await agentsDirectory();
  const tabs = h('nav', { class: 'tabs', 'aria-label': 'Account sections' }, [['overview', 'Overview'], ['timeline', 'Timeline'], ['contacts', 'Contacts'], ['commercial', 'Deals & renewals'], ['edit', 'Edit']]
    .map(([k, label]) => h('a', { href: href('account', { id }, { tab: k }), class: k === tab ? 'active' : '' }, label)));
  const head = [
    h('p', {}, h('a', { href: href('accounts') }, '← Accounts')),
    h('div', { class: 'page-head' }, h('h1', {}, a.name), pill(a.lifecycle), d.health ? pill(`health ${d.health.score}`, d.health.score < 40 ? 'bad' : d.health.score < 70 ? 'warn' : 'ok') : null),
    panel(null, facts([
      ['Owner', a.account_owner_name || '—'], ['Business', titleCase(a.business_type)], ['Location', [a.city, a.state].filter(Boolean).join(', ') || '—'],
      ['Source', a.source || '—'], ['Last human contact', ago(a.last_contact_at)], ['Trial ends', day(a.trial_ends_at)], ['Tags', a.tags?.join(', ') || '—'],
    ])),
    tabs,
  ];

  if (tab === 'overview') {
    const linkStore = can('account.link_store') ? (() => {
      const ref = input({ placeholder: 'Software ID or store id', 'aria-label': 'Store to link' });
      return row(ref, button('Link store', async () => {
        let r = await act(() => api('POST', `/crm/accounts/${encodeURIComponent(id)}/store-links`, { store_id: ref.value.trim() }));
        if (!r && can('account.read_all') && confirm('That store belongs to another account. Move it here?')) {
          const reason = prompt('Reason for moving the store (recorded)');
          if (reason) r = await act(() => api('POST', `/crm/accounts/${encodeURIComponent(id)}/store-links`, { store_id: ref.value.trim(), reason }));
        }
        if (r) { toast('Store linked'); refresh(); }
      }));
    })() : null;
    main.append(...head, h('div', { class: 'split' },
      h('div', {},
        panel('Stores', table([
          ['Software ID', s => h('span', { class: 'sid' }, s.software_id)], ['Store', s => s.business_name], ['Status', s => (s.status === 'issued' ? pill('waiting for setup', 'warn') : pill(s.online ? 'online' : 'offline'))],
          ['Plan', s => titleCase(s.plan)], ['Version', s => s.app_version || '—'],
        ], d.stores, { href: s => href('store', { id: s.store_id }), empty: 'No installation yet (prospect).' }), linkStore),
        can('ticket.read') ? panel('Open tickets', table([['#', t => String(t.number)], ['Subject', t => t.subject], ['SLA', t => pill(t.sla_state)], ['Severity', t => pill(t.severity)], ['Assignee', t => t.assignee?.name || '—']], d.open_tickets, { href: t => href('ticket', { id: t.ticket_id }), empty: 'No open tickets.' })) : null,
        can('onboarding.read') ? panel('Onboarding', d.onboarding.length ? table([['Started', o => day(o.createdAt)], ['Status', o => pill(o.status)], ['Progress', o => `${o.items.filter(i => ['done', 'skipped'].includes(i.status)).length}/${o.items.length}`]], d.onboarding, { href: o => href('onboarding_plan', { id: o.onboarding_id }) })
          : row(empty('No onboarding yet.'), can('onboarding.create') ? button('Start onboarding', async () => { const r = await act(() => api('POST', '/crm/onboarding', { account_id: id }), 'Onboarding started'); if (r) go('onboarding_plan', { id: r.onboarding.onboarding_id }); }) : null)) : null),
      h('div', {},
        d.health ? panel('Health (explainable)', h('div', { class: 'metric' }, String(d.health.score)), h('div', { class: 'meta' }, `Computed ${when(d.health.computed_at)} · base 70 · offline status is never counted`),
          d.health.factors.length ? d.health.factors.map(f => h('div', { class: 'factor' }, h('span', {}, f.label, h('div', { class: 'meta' }, f.detail)), h('strong', { class: f.points < 0 ? 'bad' : 'ok' }, `${f.points > 0 ? '+' : ''}${f.points}`))) : h('p', { class: 'muted' }, 'No factors — neutral score.'),
          d.health.override ? h('p', { class: 'warn' }, `Overridden to ${d.health.override.score}: ${d.health.override.reason}`) : null,
          d.health.suggests_at_risk && a.lifecycle !== 'at_risk' ? h('p', { class: 'warn' }, 'Score suggests at risk — change the lifecycle with a reason if you agree.') : null) : null,
        can('task.read') ? panel('Open tasks', table([['Task', x => x.title], ['Due', x => day(x.due_at)], ['Who', x => x.assignee_name || '—']], d.tasks, { empty: 'No open tasks.' }),
          can('task.create') ? (() => {
            const t = input({ placeholder: 'Follow-up task', 'aria-label': 'Task' });
            const due = input({ type: 'date', 'aria-label': 'Due' });
            const who = select([['', 'Me'], ...directory.map(x => [x.id, x.name])], '', { 'aria-label': 'Assignee' });
            return row(t, due, who, button('Add', async () => { if (t.value.trim() && await act(() => api('POST', '/crm/tasks', { title: t.value, account_id: id, due_at: iso(due.value), assignee_id: who.value || undefined, related: { type: 'account', id } }, idem()), 'Task added')) refresh(); }));
          })() : null) : null,
        can('activity.create') ? logActivity(id, d.contacts) : null)));
    return;
  }

  if (tab === 'timeline') {
    main.append(...head, panel('Timeline', pagedList([
      ['When', x => when(x.occurred_at)], ['Kind', x => pill(x.kind, x.kind === 'system' ? 'muted' : 'info')],
      ['What', x => h('div', {}, x.summary, x.outcome ? h('div', { class: 'meta' }, `Outcome: ${x.outcome}`) : null, x.corrects ? h('div', { class: 'meta' }, 'Correction of an earlier entry') : null)],
      ['By', x => x.actor?.name || x.actor?.kind],
      ['Source', x => (!x.ref?.type ? '—' : !x.ref_available ? h('span', { class: 'muted' }, 'no longer available') : x.ref.type === 'ticket' ? link('Ticket', 'ticket', { id: x.ref.id }) : x.ref.type === 'diagnostic' ? link('Report', 'diagnostic', { id: x.ref.id }) : x.ref.type === 'store' ? link('Store', 'store', { id: x.ref.id }) : x.ref.type === 'deal' ? link('Deal', 'deal', { id: x.ref.id }) : titleCase(x.ref.type))],
    ], cursor => api('GET', `/crm/accounts/${encodeURIComponent(id)}/timeline${qs({ cursor })}`), { empty: 'Nothing on the timeline yet.' })));
    return;
  }

  if (tab === 'contacts') {
    const kids = [panel('Contacts', table([
      ['Name', c => h('div', {}, h('strong', {}, c.name), c.is_primary ? ' ★' : '', h('div', { class: 'meta' }, c.title || ''))],
      ['Email', c => c.email || '—'], ['Phone', c => c.phone || '—'], ['Prefers', c => titleCase(c.preferred_channel) || '—'],
      ['', c => (can('contact.preferences') ? button('Preferences', () => preferences(c)) : '')],
    ], d.contacts, { empty: 'No contacts yet.' }), d.contacts.some(c => c.masked) ? h('p', { class: 'meta' }, 'Contact details are masked for your role.') : null)];
    if (can('contact.create')) {
      const name = input({ placeholder: 'Name', 'aria-label': 'Name' }); const title = input({ placeholder: 'Role / title', 'aria-label': 'Title' });
      const email = input({ type: 'email', placeholder: 'Email', 'aria-label': 'Email' }); const phone = input({ placeholder: 'Phone', 'aria-label': 'Phone' });
      const pref = select([['', 'Preferred channel'], 'phone', 'whatsapp', 'email', 'in_app', 'sms'], '', { 'aria-label': 'Preferred channel' });
      const source = input({ placeholder: 'How we got it (e.g. owner on call)', 'aria-label': 'Source' });
      kids.push(panel('Add contact', row(name, title, email, phone), row(pref, source, button('Add contact', async () => {
        if (await act(() => api('POST', '/crm/contacts', { account_id: id, name: name.value, title: title.value, email: email.value, phone: phone.value, preferred_channel: pref.value, source: source.value || undefined }, idem()), 'Contact added')) refresh();
      }, 'primary')), h('p', { class: 'meta' }, 'Contacts are business representatives. Do not import owner details into marketing tools.')));
    }
    main.append(...head, ...kids);
    return;
  }

  if (tab === 'commercial') {
    const pipelines = can('deal.read') ? (await api('GET', '/crm/pipelines')).items : [];
    const stageName = (pid, sid) => pipelines.find(p => p.pipeline_id === pid)?.stages.find(s => s.stage_id === sid)?.name || sid;
    const kids = [];
    if (can('deal.read')) {
      kids.push(panel('Deals', table([['Deal', x => x.title], ['Stage', x => stageName(x.pipeline_id, x.stage_id)], ['Status', x => pill(x.status)], ['Amount', x => money(x.amount_minor, x.currency)], ['Close', x => day(x.expected_close_at)]], d.deals, { href: x => href('deal', { id: x.deal_id }), empty: 'No deals.' }),
        can('deal.create') ? (() => {
          const title = input({ placeholder: 'Deal title', 'aria-label': 'Deal title' }); const amount = input({ type: 'number', min: 0, placeholder: 'Amount', 'aria-label': 'Amount' });
          const cur = select(['INR', 'USD', 'AED', 'GBP', 'EUR'], 'INR', { 'aria-label': 'Currency' }); const plan = select([['', 'Plan intent'], 'starter', 'pro', 'enterprise'], '', { 'aria-label': 'Plan intent' });
          return row(title, amount, cur, plan, button('Open deal', async () => {
            const r = await act(() => api('POST', '/crm/deals', { account_id: id, title: title.value, amount_minor: Math.round(Number(amount.value || 0) * 100), currency: cur.value, plan_intent: plan.value || undefined }, idem()), 'Deal opened');
            if (r) go('deal', { id: r.deal.deal_id });
          }));
        })() : null));
    }
    if (can('renewal.read')) {
      kids.push(panel('Renewals', table([['Due', x => day(x.due_at)], ['Status', x => pill(x.status)], ['Amount', x => money(x.amount_minor, x.currency)], ['Reference', x => x.commercial_reference || '—']], d.renewals, { empty: 'No renewals recorded.' }),
        can('renewal.create') ? (() => {
          const due = input({ type: 'date', 'aria-label': 'Due date' }); const amount = input({ type: 'number', min: 0, placeholder: 'Amount', 'aria-label': 'Amount' });
          const cur = select(['INR', 'USD'], 'INR', { 'aria-label': 'Currency' }); const ref = input({ placeholder: 'Invoice / contract ref', 'aria-label': 'Reference' });
          return row(due, amount, cur, ref, button('Add renewal', async () => {
            if (!due.value) { toast('Pick a due date', true); return; }
            if (await act(() => api('POST', '/crm/renewals', { account_id: id, due_at: iso(due.value), amount_minor: Math.round(Number(amount.value || 0) * 100), currency: cur.value, commercial_reference: ref.value }), 'Renewal added')) refresh();
          }));
        })() : null, h('p', { class: 'meta' }, 'Renewals are commercial records. They never change a licence — issue a plan code when the plan changes.')));
    }
    main.append(...head, ...(kids.length ? kids : [empty('Your role has no commercial access.')]));
    return;
  }

  // edit
  if (!can('account.update')) { main.append(...head, empty('Your role cannot edit accounts.')); return; }
  const name = input({ value: a.name, 'aria-label': 'Name' });
  const lifecycle = select(state.meta.lifecycles, a.lifecycle, { 'aria-label': 'Lifecycle' });
  const reason = input({ placeholder: 'Why the lifecycle changes (required if it changes)', 'aria-label': 'Lifecycle reason' });
  const owner = select([['', 'No owner'], ...directory.map(x => [x.id, x.name])], a.account_owner_id, { 'aria-label': 'Owner' });
  const tags = input({ value: (a.tags || []).join(', '), 'aria-label': 'Tags' });
  const trial = input({ type: 'date', value: a.trial_ends_at ? String(a.trial_ends_at).slice(0, 10) : '', 'aria-label': 'Trial ends' });
  const ovScore = input({ type: 'number', min: 0, max: 100, placeholder: 'Override health score', 'aria-label': 'Override score' });
  const ovReason = input({ placeholder: 'Override reason', 'aria-label': 'Override reason' });
  main.append(...head, panel('Edit account', field('Name', name), field('Lifecycle', lifecycle), field('Reason', reason), field('Owner', owner), field('Tags', tags), field('Trial ends', trial),
    row(button('Save', async () => {
      const body = { version: a.version, name: name.value, account_owner_id: owner.value, tags: tags.value.split(',').map(x => x.trim().toLowerCase()).filter(Boolean), trial_ends_at: trial.value ? iso(trial.value) : null };
      if (lifecycle.value !== a.lifecycle) Object.assign(body, { lifecycle: lifecycle.value, lifecycle_reason: reason.value });
      if (ovScore.value) body.health_override = { score: Number(ovScore.value), reason: ovReason.value || 'Set by staff' };
      if (await act(() => api('PATCH', `/crm/accounts/${encodeURIComponent(id)}`, body), 'Saved')) go('account', { id });
    }, 'primary'),
    can('account.archive') ? button('Archive account', async () => { const r = prompt('Reason for archiving'); if (r && await act(() => api('POST', `/crm/accounts/${encodeURIComponent(id)}/archive`, { reason: r }), 'Archived')) go('accounts'); }, 'danger') : null),
    h('h3', {}, 'Health override'), row(ovScore, ovReason)));
}

const logActivity = (accountId, contacts) => {
  const kind = select(['call', 'meeting', 'email', 'note'], 'call', { 'aria-label': 'Kind' });
  const dir = select([['outbound', 'Outbound'], ['inbound', 'Inbound'], ['', '—']], 'outbound', { 'aria-label': 'Direction' });
  const contact = select([['', 'Contact (optional)'], ...contacts.map(c => [c.contact_id, c.name])], '', { 'aria-label': 'Contact' });
  const purpose = select(['support', 'onboarding', 'renewal', 'marketing'], 'support', { 'aria-label': 'Purpose' });
  const sentiment = select([['', 'Sentiment'], 'positive', 'neutral', 'negative'], '', { 'aria-label': 'Sentiment' });
  const summary = textarea({ placeholder: 'What happened', 'aria-label': 'Summary' });
  const outcome = input({ placeholder: 'Outcome', 'aria-label': 'Outcome' });
  const submit = async override => api('POST', '/crm/activities', {
    account_id: accountId, kind: kind.value, direction: dir.value, contact_id: contact.value || undefined, purpose: purpose.value, summary: summary.value,
    outcome: outcome.value || undefined, sentiment: sentiment.value || undefined, override_reason: override,
  }, idem());
  return panel('Log activity', row(kind, dir, contact), row(purpose, sentiment), summary, outcome, button('Log it', async () => {
    if (!summary.value.trim()) return;
    try { await submit(); toast('Logged'); refresh(); } catch (e) {
      if (e.code === 'contact_preference') {
        const why = prompt(`${e.message}\n\nIf they asked you to contact them, say so:`);
        if (why) { await act(() => submit(why), 'Logged with override'); refresh(); }
      } else toast(e.message, true);
    }
  }, 'primary'), h('p', { class: 'meta' }, 'Logging never sends anything. Activities are append-only; correct a mistake by logging a correction.'));
};

const preferences = async c => {
  const d = await api('GET', `/crm/contacts/${c.contact_id}`);
  const list = d.preferences.map(p => `${p.channel}/${p.purpose}: ${p.status} (${p.source})`).join('\n') || 'none recorded';
  const entry = prompt(`Current preferences:\n${list}\n\nRecord a new one as: channel purpose status source\ne.g. phone renewal denied owner asked on call`);
  if (!entry) return;
  const [channel, purpose, status, ...rest] = entry.trim().split(/\s+/);
  await act(() => api('POST', `/crm/contacts/${c.contact_id}/preferences`, { channel, purpose, status, source: rest.join(' ') || 'entered by staff' }), 'Preference recorded');
};

// ───────────── contacts ─────────────

async function contacts(main, _p, query) {
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Contacts')), panel(null,
    filterBar('contacts', query, [{ key: 'q', label: 'Name, exact email or phone' }]),
    pagedList([['Name', c => h('strong', {}, c.name)], ['Title', c => c.title || '—'], ['Email', c => c.email || '—'], ['Phone', c => c.phone || '—'], ['Account', c => link('Open', 'account', { id: c.account_id }, { tab: 'contacts' })]],
      cursor => api('GET', `/crm/contacts${qs({ ...query, cursor })}`), { empty: 'No contacts.' })));
}

// ───────────── leads ─────────────

async function leads(main, _p, query) {
  const kids = [h('div', { class: 'page-head' }, h('h1', {}, 'Leads'))];
  if (can('lead.create')) {
    const company = input({ placeholder: 'Business name', 'aria-label': 'Business name' }); const person = input({ placeholder: 'Contact name', 'aria-label': 'Contact' });
    const email = input({ type: 'email', placeholder: 'Email', 'aria-label': 'Email' }); const phone = input({ placeholder: 'Phone', 'aria-label': 'Phone' });
    const source = select(['referral', 'website', 'walk_in', 'exhibition', 'partner', 'cold_call'], 'referral', { 'aria-label': 'Source' });
    const city = input({ placeholder: 'City', 'aria-label': 'City' });
    kids.push(panel('New lead', row(company, person, email, phone), row(source, city, button('Add lead', async () => {
      const r = await act(() => api('POST', '/crm/leads', { company_name: company.value, contact_name: person.value, email: email.value, phone: phone.value, source: source.value, city: city.value }, idem()));
      if (r) { if (r.lead.possible_duplicates.length) toast('Possible duplicate — review it on the lead.', true); go('lead', { id: r.lead.lead_id }); }
    }, 'primary'))));
  }
  kids.push(panel(null, filterBar('leads', query, [
    { key: 'status', label: 'Any status', options: ['new', 'working', 'qualified', 'disqualified', 'converted'] },
    { key: 'owner_id', label: 'Any owner', options: [['me', 'Mine'], ['none', 'Unassigned']] },
    { key: 'q', label: 'Business name' },
  ]), pagedList([
    ['Business', l => h('div', {}, h('strong', {}, l.company_name), h('div', { class: 'meta' }, l.contact_name || ''))], ['Source', l => titleCase(l.source)], ['Status', l => pill(l.status)],
    ['Owner', l => l.owner_name || 'Unassigned'], ['Next action', l => (l.next_action_at ? `${l.next_action || ''} · ${day(l.next_action_at)}` : '—')],
    ['Review', l => (l.duplicate_review === 'pending' ? pill('possible duplicate', 'warn') : '')],
  ], cursor => api('GET', `/crm/leads${qs({ ...query, cursor })}`), { href: l => href('lead', { id: l.lead_id }), empty: 'No leads.' })));
  main.append(...kids);
}

async function lead(main, { id }) {
  const { lead: l } = await api('GET', `/crm/leads/${encodeURIComponent(id)}`);
  const directory = await agentsDirectory();
  const q = l.qualification || {};
  const status = select(['new', 'working', 'qualified', 'disqualified'], l.status === 'converted' ? 'qualified' : l.status, { 'aria-label': 'Status' });
  const owner = select([['', 'Unassigned'], ...directory.map(a => [a.id, a.name])], l.owner_id, { 'aria-label': 'Owner' });
  const need = input({ value: q.need || '', 'aria-label': 'Need' }); const budget = input({ value: q.budget || '', 'aria-label': 'Budget' });
  const timeline = input({ value: q.timeline || '', 'aria-label': 'Timeline' }); const score = input({ type: 'number', min: 0, max: 100, value: q.score ?? '', 'aria-label': 'Score' });
  const next = input({ value: l.next_action || '', 'aria-label': 'Next action' }); const nextAt = input({ type: 'date', value: l.next_action_at ? String(l.next_action_at).slice(0, 10) : '', 'aria-label': 'Next action date' });
  const converted = l.status === 'converted';
  main.append(
    h('p', {}, h('a', { href: href('leads') }, '← Leads')),
    h('div', { class: 'page-head' }, h('h1', {}, l.company_name), pill(l.status)),
    panel(null, facts([['Contact', l.contact_name || '—'], ['Email', l.email || '—'], ['Phone', l.phone || '—'], ['Source', titleCase(l.source)], ['City', l.city || '—'], ['Created', when(l.createdAt)]])),
    l.possible_duplicates?.length && l.duplicate_review === 'pending' ? panel('Possible duplicate — review',
      h('p', {}, 'Other leads share this business name, email or phone. Nothing was merged automatically.'),
      h('ul', {}, l.possible_duplicates.map(x => h('li', {}, link(x, 'lead', { id: x })))),
      row(button('Not a duplicate', async () => { if (await act(() => api('PATCH', `/crm/leads/${id}`, { version: l.version, duplicate_review: 'not_duplicate' }), 'Marked')) refresh(); }),
        button('Duplicate — disqualify this one', async () => { if (await act(() => api('PATCH', `/crm/leads/${id}`, { version: l.version, duplicate_review: 'merged', status: 'disqualified' }), 'Disqualified')) refresh(); }))) : null,
    converted ? panel('Converted', h('p', {}, `Converted ${when(l.converted?.at)} by ${l.converted?.by?.name || '—'}.`),
      row(l.converted?.account_id ? link('Open account', 'account', { id: l.converted.account_id }) : null, l.converted?.deal_id ? link('Open deal', 'deal', { id: l.converted.deal_id }) : null))
      : grid(
        panel('Qualification', field('Status', status), field('Owner', owner), field('Need', need), field('Budget', budget), field('Timeline', timeline), field('Score (0–100)', score),
          field('Next action', next), field('Next action date', nextAt),
          can('lead.update') ? button('Save', async () => {
            const body = { version: l.version, status: status.value, owner_id: owner.value, next_action: next.value, next_action_at: nextAt.value ? iso(nextAt.value) : null, qualification: { need: need.value, budget: budget.value, timeline: timeline.value, ...(score.value !== '' ? { score: Number(score.value) } : {}) } };
            if (await act(() => api('PATCH', `/crm/leads/${id}`, body), 'Saved')) refresh();
          }, 'primary') : null),
        can('lead.convert') ? (() => {
          const amount = input({ type: 'number', min: 0, placeholder: 'Deal amount', 'aria-label': 'Deal amount' });
          const cur = select(['INR', 'USD', 'AED'], 'INR', { 'aria-label': 'Currency' }); const plan = select([['', 'Plan intent'], 'starter', 'pro', 'enterprise'], '', { 'aria-label': 'Plan intent' });
          const existing = input({ placeholder: 'Existing account id (optional)', 'aria-label': 'Existing account' });
          return panel('Convert', h('p', { class: 'muted' }, 'Creates the account, a primary contact and a deal in the first stage. It does not issue a Software ID or change any licence.'),
            row(amount, cur, plan), existing, button('Convert lead', async () => {
              const r = await act(() => api('POST', `/crm/leads/${id}/convert`, { account_id: existing.value.trim() || undefined, deal: { amount_minor: Math.round(Number(amount.value || 0) * 100), currency: cur.value, plan_intent: plan.value || undefined } }, idem()), 'Converted');
              if (r) go('account', { id: r.converted.account_id });
            }, 'primary'));
        })() : null));
}

// ───────────── deals ─────────────

async function deals(main, _p, query) {
  const { items: pipelines } = await api('GET', '/crm/pipelines');
  const stageName = (pid, sid) => pipelines.find(p => p.pipeline_id === pid)?.stages.find(s => s.stage_id === sid)?.name || sid;
  const def = pipelines[0];
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Deals')), panel(null,
    filterBar('deals', query, [
      { key: 'status', label: 'Any status', options: ['open', 'won', 'lost'] },
      { key: 'stage_id', label: 'Any stage', options: (def?.stages || []).map(s => [s.stage_id, s.name]) },
      { key: 'owner_id', label: 'Any owner', options: [['me', 'Mine']] },
    ]),
    pagedList([
      ['Deal', x => h('div', {}, h('strong', {}, x.title), h('div', { class: 'meta' }, x.account_name))], ['Stage', x => stageName(x.pipeline_id, x.stage_id)], ['Status', x => pill(x.status)],
      ['Amount', x => money(x.amount_minor, x.currency)], ['Close', x => day(x.expected_close_at)], ['Owner', x => x.owner_name || '—'], ['Updated', x => ago(x.updatedAt)],
    ], cursor => api('GET', `/crm/deals${qs({ ...query, cursor })}`), { href: x => href('deal', { id: x.deal_id }), empty: 'No deals.' }),
    h('p', { class: 'meta' }, 'Pipeline totals are per currency (Reports → Pipeline value); currencies are never added together.')));
}

async function deal(main, { id }) {
  const { deal: x } = await api('GET', `/crm/deals/${encodeURIComponent(id)}`);
  const { items: pipelines } = await api('GET', '/crm/pipelines');
  const p = pipelines.find(pp => pp.pipeline_id === x.pipeline_id);
  const stages = (p?.stages || []).filter(s => !s.archived).sort((a, b) => a.order - b.order);
  const stageName = sid => p?.stages.find(s => s.stage_id === sid)?.name || sid;
  const to = select(stages.filter(s => s.stage_id !== x.stage_id).map(s => [s.stage_id, s.name]), '', { 'aria-label': 'Move to stage' });
  const note = input({ placeholder: 'Note', 'aria-label': 'Note' });
  const lost = input({ placeholder: 'Lost reason (required for lost)', 'aria-label': 'Lost reason' });
  const amount = input({ type: 'number', min: 0, value: (x.amount_minor || 0) / 100, 'aria-label': 'Amount' });
  const close = input({ type: 'date', value: x.expected_close_at ? String(x.expected_close_at).slice(0, 10) : '', 'aria-label': 'Expected close' });
  main.append(
    h('p', {}, h('a', { href: href('deals') }, '← Deals')),
    h('div', { class: 'page-head' }, h('h1', {}, x.title), pill(x.status), h('span', {}, stageName(x.stage_id))),
    panel(null, facts([['Account', link('Open account', 'account', { id: x.account_id })], ['Amount', money(x.amount_minor, x.currency)], ['Expected close', day(x.expected_close_at)], ['Plan intent', x.plan_intent || '—'], ['Owner', x.owner_name || '—'], x.lost_reason ? ['Lost reason', x.lost_reason, 'bad'] : null])),
    grid(
      can('deal.transition') ? panel('Move stage', row(to, note), lost, row(button(x.status === 'open' ? 'Move' : 'Reopen & move', async () => {
        const body = { version: x.version, to_stage_id: to.value, note: note.value || undefined, lost_reason: lost.value || undefined, ...(x.status !== 'open' ? { reopen: true } : {}) };
        if (await act(() => api('POST', `/crm/deals/${id}/transitions`, body, idem()), 'Stage changed')) refresh();
      }, 'primary')), h('p', { class: 'meta' }, 'Winning a deal starts an onboarding draft. It never issues a Software ID or changes a licence — do that from Stores and Plan codes.')) : null,
      can('deal.update') ? panel('Details', field('Amount', amount), field('Expected close', close), button('Save', async () => {
        if (await act(() => api('PATCH', `/crm/deals/${id}`, { version: x.version, amount_minor: Math.round(Number(amount.value || 0) * 100), expected_close_at: close.value ? iso(close.value) : null }), 'Saved')) refresh();
      })) : null),
    panel('Stage history', table([['When', s => when(s.at)], ['From', s => (s.from ? stageName(s.from) : '—')], ['To', s => stageName(s.to)], ['By', s => s.by?.name || '—'], ['Note', s => s.note || '']], [...x.stage_history].reverse())));
}

// ───────────── onboarding ─────────────

async function onboarding(main, _p, query) {
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Onboarding')), panel(null,
    filterBar('onboarding', query, [{ key: 'status', label: 'Any status', options: ['draft', 'in_progress', 'blocked', 'completed'] }, { key: 'blocked', label: 'Blocked or not', options: [['true', 'Has a blocked step']] }]),
    pagedList([['Account', o => o.account_name || o.account_id], ['Status', o => pill(o.status)], ['Progress', o => h('div', { style: 'min-width:120px' }, h('div', { class: 'bar' }, h('span', { style: `width:${o.progress}%` })), h('span', { class: 'meta' }, `${o.progress}%`))], ['Started', o => day(o.createdAt)]],
      cursor => api('GET', `/crm/onboarding${qs({ ...query, cursor })}`), { href: o => href('onboarding_plan', { id: o.onboarding_id }), empty: 'No onboarding plans.' })));
}

async function onboarding_plan(main, { id }) {
  const { onboarding: o } = await api('GET', `/crm/onboarding/${encodeURIComponent(id)}`);
  const update = async (item, body) => { if (await act(() => api('PATCH', `/crm/onboarding/${id}/items/${item.item_id}`, { version: o.version, ...body }), 'Updated')) refresh(); };
  main.append(
    h('p', {}, h('a', { href: href('onboarding') }, '← Onboarding')),
    h('div', { class: 'page-head' }, h('h1', {}, 'Onboarding checklist'), pill(o.status), link('Account', 'account', { id: o.account_id })),
    o.status === 'draft' && can('onboarding.update') ? panel(null, h('p', {}, 'Draft created automatically when the deal was won.'), button('Start onboarding', async () => { if (await act(() => api('PATCH', `/crm/onboarding/${id}`, { version: o.version, status: 'in_progress' }), 'Started')) refresh(); }, 'primary')) : null,
    panel(`Template ${o.template_version}`, h('ol', { class: 'checklist' }, o.items.map(item => h('li', {},
      h('strong', {}, item.title), ' ', pill(item.status),
      item.evidence ? h('div', { class: 'meta' }, `Evidence: ${item.evidence}${item.completed_by?.name ? ` — ${item.completed_by.name}, ${when(item.completed_at)}` : ''}`) : null,
      item.status === 'blocked' ? h('div', { class: 'bad' }, `Blocked since ${day(item.blocked_since)}: ${item.blocker}`) : null,
      can('onboarding.update') && item.status !== 'done' ? row(
        button('Done…', () => { const ev = prompt('Evidence (what you checked)'); if (ev) update(item, { status: 'done', evidence: ev }); }),
        button('Blocked…', () => { const b = prompt('What is blocking it?'); if (b) update(item, { status: 'blocked', blocker: b }); }),
        button('Skip', () => update(item, { status: 'skipped' }))) : null)))));
}

// ───────────── renewals ─────────────

async function renewals(main, _p, query) {
  main.append(h('div', { class: 'page-head' }, h('h1', {}, 'Renewals')), panel(null,
    filterBar('renewals', query, [{ key: 'status', label: 'Any status', options: ['upcoming', 'contacted', 'committed', 'renewed', 'churned', 'cancelled'] }, { key: 'due_within_days', label: 'Any due date', options: [['30', 'Next 30 days'], ['60', 'Next 60 days'], ['90', 'Next 90 days']] }]),
    pagedList([
      ['Account', r => link(r.account_name || r.account_id, 'account', { id: r.account_id }, { tab: 'commercial' })], ['Due', r => h('span', { class: r.overdue ? 'bad' : '' }, day(r.due_at))],
      ['Status', r => pill(r.overdue ? 'overdue' : r.status)], ['Amount', r => money(r.amount_minor, r.currency)], ['Owner', r => r.owner_name || '—'],
      ['', r => (can('renewal.update') ? select([['', 'Set status…'], 'contacted', 'committed', 'renewed', 'churned', 'cancelled'], '', {
        'aria-label': 'Set status',
        onchange: async e => { if (!e.target.value) return; const out = await act(() => api('PATCH', `/crm/renewals/${r.renewal_id}`, { version: r.version, status: e.target.value }), 'Updated'); if (out?.note) toast(out.note); refresh(); },
      }) : '')],
    ], cursor => api('GET', `/crm/renewals${qs({ ...query, cursor })}`), { empty: 'No renewals.' })));
}

// ───────────── reports ─────────────

async function reports(main, _p, query) {
  const { reports: list } = await api('GET', '/crm/reports');
  const key = query.report || list[0]?.key;
  const days = query.days || '30';
  const kids = [h('div', { class: 'page-head' }, h('h1', {}, 'Reports')),
    h('nav', { class: 'tabs' }, list.map(r => h('a', { href: href('reports', {}, { report: r.key, days }), class: r.key === key ? 'active' : '' }, titleCase(r.key))))];
  if (!key) { main.append(...kids, empty('No reports for your role.')); return; }
  const r = await api('GET', `/crm/reports/${key}?days=${encodeURIComponent(days)}`);
  const body = renderReport(key, r.data);
  kids.push(panel(titleCase(key),
    row(select([['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']], days, { 'aria-label': 'Window', onchange: e => go('reports', {}, { report: key, days: e.target.value }) }),
      h('span', { class: 'meta' }, `Generated ${when(r.generated_at)}`)),
    h('p', { class: 'muted' }, `Definition: ${r.definition}`), body));
  if (can('crm.export')) {
    const resource = select(['accounts', 'contacts', 'leads', 'deals', 'tasks', 'renewals'], 'accounts', { 'aria-label': 'Export what' });
    kids.push(panel('Export (CSV, ≤ 5 000 rows, audited, expires in 24 h)', row(resource, button('Export', async () => {
      const ex = await act(() => api('POST', '/crm/exports', { resource: resource.value }));
      if (!ex) return;
      for (let i = 0; i < 30; i++) {
        const s = (await api('GET', `/crm/exports/${ex.export.export_id}`)).export;
        if (s.status === 'ready') { await act(() => download(`/crm/exports/${s.export_id}/download`, `invyox-${s.resource}.csv`), `Exported ${s.row_count} rows${s.truncated ? ' (truncated)' : ''}`); return; }
        if (s.status === 'failed') { toast(`Export failed: ${s.error}`, true); return; }
        await new Promise(res => setTimeout(res, 500));
      }
    }))));
  }
  main.append(...kids);
}

const renderReport = (key, data) => {
  if (Array.isArray(data)) {
    if (!data.length) return empty('No data in this window.');
    const cols = Object.keys(data[0]);
    return table(cols.map(c => [titleCase(c), r => (c === 'amount_minor' ? money(r[c], r.currency) : typeof r[c] === 'object' ? JSON.stringify(r[c]) : String(r[c] ?? '—'))]), data);
  }
  if (key === 'health') return h('div', {}, facts(Object.entries(data.distribution).map(([k, v]) => [k, String(v)])), h('h3', {}, 'At risk'), table([['Account', a => link(a.name, 'account', { id: a.account_id })], ['Score', a => String(a.score)], ['Lifecycle', a => pill(a.lifecycle)]], data.at_risk, { empty: 'None.' }));
  if (key === 'onboarding') return h('div', {}, facts([...Object.entries(data.by_status).map(([k, v]) => [titleCase(k), String(v)]), ['Average completion', `${data.average_completion_pct}%`]]), h('h3', {}, 'Blockers'), table([['Step', b => b.step], ['Blocker', b => b.blocker], ['Since', b => day(b.blocked_since)], ['', b => link('Open', 'onboarding_plan', { id: b.onboarding_id })]], data.blockers, { empty: 'No blockers.' }));
  if (key === 'account_activity') return h('div', {}, h('h3', {}, 'No human contact in 30 days'), table([['Account', a => link(a.name, 'account', { id: a.account_id })], ['Last contact', a => ago(a.last_contact_at)]], data.no_contact_30_days, { empty: 'Everyone has been contacted.' }));
  return h('pre', { class: 'report' }, JSON.stringify(data, null, 2));
};

export default { accounts, account, contacts, leads, lead, deals, deal, onboarding, onboarding_plan, renewals, reports };
