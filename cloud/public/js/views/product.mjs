import {
  h, api, state, can, go, href, link, toast, act, download, when, day, ago, titleCase, pill, panel, row, grid, facts, field, input, textarea, select, button,
  table, pagedList, qs, filterBar, empty, agentsDirectory,
} from '../core.mjs';

/** Product intelligence, engineering feedback loop, knowledge base and release operations. */

const refresh = () => window.dispatchEvent(new Event('ix:refresh'));
const INSIGHT_TYPES = ['bug', 'feature', 'vertical', 'training', 'compliance', 'hardware', 'upgrade'];
const INSIGHT_STATUSES = ['new', 'accepted', 'planned', 'shipped', 'rejected'];

// ───────────── product ─────────────

async function product(main, _p, query) {
  const tab = query.tab || 'dashboard';
  const tabs = h('nav', { class: 'tabs' }, [['dashboard', 'Dashboard'], ['insights', 'Insights'], ['clusters', 'Suggested clusters']].map(([k, l]) => h('a', { href: href('product', {}, { tab: k }), class: tab === k ? 'active' : '' }, l)));
  const head = h('div', { class: 'page-head' }, h('h1', {}, 'Product insights'), button('Export roadmap CSV', () => act(() => download('/insights/export', 'invyox-insights.csv'))));
  if (tab === 'dashboard') {
    const d = await api('GET', `/insights/dashboard?days=${encodeURIComponent(query.days || '90')}`);
    main.append(head, tabs,
      row(select([['30', '30 days'], ['90', '90 days'], ['180', '180 days'], ['365', '1 year']], String(d.window_days), { 'aria-label': 'Window', onchange: e => go('product', {}, { tab, days: e.target.value }) }), h('span', { class: 'meta' }, `Generated ${when(d.generated_at)}`)),
      grid(
        panel('Top issues by module (bugs, print, backup)', table([['Module', x => titleCase(x.module)], ['Tickets', x => String(x.tickets)], ['Stores', x => String(x.stores)], ['High/urgent', x => String(x.high_or_urgent)]], d.top_issues_by_module, { empty: 'No problem reports.' })),
        panel('Feature asks by module', table([['Module', x => titleCase(x.module)], ['Tickets', x => String(x.tickets)], ['Stores', x => String(x.stores)]], d.feature_asks_by_module, { empty: 'No feature requests.' }))),
      grid(
        panel('Vertical demand', table([['Business type', x => titleCase(x.business_type)], ['Tickets', x => String(x.tickets)], ['Stores', x => String(x.stores)]], d.vertical_demand, { empty: 'No requests for other business types.' })),
        panel('Ticket mix', table([['Category', x => titleCase(x.category)], ['Tickets', x => String(x.tickets)]], d.categories))),
      panel('Upgrade opportunities', table([['Store', x => h('span', {}, h('span', { class: 'sid' }, x.software_id), ` ${x.business_name}`)], ['Ask', x => x.subject], ['Plan', x => titleCase(x.plan)], ['When', x => day(x.createdAt)]], d.upgrade_opportunities, { href: x => href('ticket', { id: x.ticket_id }), empty: 'None in this window.' })),
      grid(
        panel('Open insights', table([['Insight', x => x.title], ['Type', x => titleCase(x.type)], ['Evidence', x => `${x.count} ticket(s)`], ['Status', x => pill(x.status)]], d.top_insights, { href: x => href('insight', { id: x.insight_id }), empty: 'No insights yet.' })),
        panel('AI triage quality', facts([['Ratings', String(d.ai_quality.rated)], ['Helpful', d.ai_quality.helpful_rate === null ? '—' : `${d.ai_quality.helpful_rate}%`], ...Object.entries(d.ai_quality.ratings).map(([k, v]) => [titleCase(k), String(v)])]))));
    return;
  }
  if (tab === 'clusters') {
    const { clusters } = await api('GET', '/insights/clusters');
    main.append(head, tabs, panel('Repeated pain not yet linked to an insight', h('p', { class: 'muted' }, 'Grouped by category, module and similar wording across stores. Turning a cluster into an insight links every ticket in it.'),
      table([
        ['Example', c => h('div', {}, c.suggested_title, h('div', { class: 'meta' }, `${titleCase(c.category)} · ${titleCase(c.module)}`))], ['Tickets', c => String(c.tickets)], ['Stores', c => String(c.stores)],
        ['Plans', c => c.plans.join(', ') || '—'],
        ['', c => (can('insight.manage') ? button('Create insight', async () => {
          const title = prompt('Insight title', c.suggested_title); if (!title) return;
          const r = await act(() => api('POST', '/insights', { type: c.suggested_type, title, module: c.module, source_ticket_ids: c.ticket_ids }), 'Insight created');
          if (r) go('insight', { id: r.insight.insight_id });
        }) : '')],
      ], clusters, { empty: 'No repeated issues right now.' })));
    return;
  }
  main.append(head, tabs, panel(null,
    filterBar('product', { ...query, tab }, [{ key: 'type', label: 'Any type', options: INSIGHT_TYPES }, { key: 'status', label: 'Any status', options: INSIGHT_STATUSES }, { key: 'module', label: 'Module' }, { key: 'q', label: 'Title contains' }]),
    pagedList([['Insight', x => h('strong', {}, x.title)], ['Type', x => titleCase(x.type)], ['Module', x => titleCase(x.module)], ['Evidence', x => `${x.count} ticket(s) · ${x.affected_store_ids.length} store(s)`], ['Status', x => pill(x.status)], ['Last seen', x => ago(x.last_seen_at)]],
      async cursor => { const r = await api('GET', `/insights${qs({ type: query.type, status: query.status, module: query.module, q: query.q, cursor })}`); return { items: r.insights, next_cursor: r.next_cursor }; },
      { href: x => href('insight', { id: x.insight_id }), empty: 'No insights.' })));
}

async function insight(main, { id }) {
  const d = await api('GET', `/insights/${encodeURIComponent(id)}`);
  const x = d.insight;
  const status = select(INSIGHT_STATUSES, x.status, { 'aria-label': 'Status' });
  const summary = textarea({ value: x.summary, 'aria-label': 'Summary' });
  const action = input({ value: x.suggested_action, 'aria-label': 'Suggested action' });
  const ownerStatus = input({ value: x.owner_visible_status, placeholder: 'What owners may be told (e.g. "Planned for 2.3")', 'aria-label': 'Owner-visible status' });
  main.append(
    h('p', {}, h('a', { href: href('product', {}, { tab: 'insights' }) }, '← Insights')),
    h('div', { class: 'page-head' }, h('h1', {}, x.title), pill(x.status), h('span', { class: 'meta' }, titleCase(x.type))),
    panel(null, facts([['Evidence', `${x.count} ticket(s)`], ['Stores affected', String(x.affected_store_ids.length)], ['Module', titleCase(x.module)], ['Business type', titleCase(x.business_type) || '—'],
      ['Plans', Object.entries(x.plan_impact || {}).map(([k, v]) => `${k}: ${v}`).join(', ') || '—'], ['First / last seen', `${day(x.first_seen_at)} – ${day(x.last_seen_at)}`]])),
    grid(
      can('insight.manage') ? panel('Status & notes', field('Status', status), field('Summary', summary), field('Suggested action', action), field('Owner-visible status', ownerStatus),
        button('Save', async () => { if (await act(() => api('PATCH', `/insights/${id}`, { version: x.version, status: status.value, summary: summary.value, suggested_action: action.value, owner_visible_status: ownerStatus.value }), 'Saved')) refresh(); }, 'primary')) : null,
      panel('Engineering', d.engineering_issues.length ? h('ul', {}, d.engineering_issues.map(i => h('li', {}, link(`ENG-${i.number} ${i.title}`, 'issue', { id: i.issue_id }), ' ', pill(i.status)))) : empty('No engineering issue yet.'),
        can('engineering.manage') ? button('Open engineering issue', async () => {
          const r = await act(() => api('POST', '/engineering', { title: x.title, module: x.module, ticket_ids: d.tickets.map(t => t.ticket_id), insight_ids: [x.insight_id] }), 'Opened');
          if (r) go('issue', { id: r.issue.issue_id });
        }) : null)),
    panel('Source tickets (subjects only)', table([['#', t => String(t.number)], ['Subject', t => t.subject], ['Store', t => `${t.software_id} ${t.business_name}`], ['Plan', t => t.plan], ['Status', t => pill(t.status)]], d.tickets, { href: t => href('ticket', { id: t.ticket_id }) }),
      d.unavailable_ticket_ids.length ? h('p', { class: 'meta' }, `${d.unavailable_ticket_ids.length} older ticket(s) were deleted by retention; they still count as evidence.`) : null));
}

// ───────────── engineering ─────────────

async function engineering(main, _p, query) {
  const kids = [h('div', { class: 'page-head' }, h('h1', {}, 'Engineering issues'))];
  if (can('engineering.manage')) {
    const title = input({ placeholder: 'Title', style: 'flex:1;min-width:240px', 'aria-label': 'Title' });
    kids.push(panel('New issue', row(title, button('Open', async () => { const r = await act(() => api('POST', '/engineering', { title: title.value }), 'Opened'); if (r) go('issue', { id: r.issue.issue_id }); }, 'primary')),
      h('p', { class: 'meta' }, 'Usually opened from a ticket, which links its diagnostics, commands and app version automatically.')));
  }
  kids.push(panel(null, filterBar('engineering', query, [
    { key: 'status', label: 'Any status', options: ['new', 'triaged', 'in_progress', 'fixed', 'verified', 'wont_fix', 'duplicate'] },
    { key: 'internal_severity', label: 'Any severity', options: ['s1', 's2', 's3', 's4'] }, { key: 'module', label: 'Module' }, { key: 'q', label: 'Title contains' },
  ]), pagedList([
    ['Issue', x => h('div', {}, h('strong', {}, `ENG-${x.number} ${x.title}`), h('div', { class: 'meta' }, titleCase(x.module)))], ['Severity', x => x.internal_severity.toUpperCase()], ['Customer urgency', x => pill(x.customer_urgency)],
    ['Tickets', x => String(x.ticket_ids.length)], ['Versions', x => x.impacted_versions.join(', ') || '—'], ['Status', x => pill(x.status)], ['Assignee', x => x.assignee?.name || '—'],
  ], async cursor => { const r = await api('GET', `/engineering${qs({ ...query, cursor })}`); return { items: r.issues, next_cursor: r.next_cursor }; }, { href: x => href('issue', { id: x.issue_id }), empty: 'No issues.' })));
  main.append(...kids);
}

async function issue(main, { id }) {
  const d = await api('GET', `/engineering/${encodeURIComponent(id)}`);
  const x = d.issue;
  const directory = await agentsDirectory();
  const status = select(['new', 'triaged', 'in_progress', 'fixed', 'verified', 'wont_fix', 'duplicate'], x.status, { 'aria-label': 'Status' });
  const sev = select(['s1', 's2', 's3', 's4'], x.internal_severity, { 'aria-label': 'Internal severity' });
  const repro = select(['unknown', 'yes', 'no'], x.reproducible, { 'aria-label': 'Reproducible' });
  const steps = textarea({ rows: 5, value: x.repro_steps, 'aria-label': 'Reproduction steps' });
  const expected = textarea({ value: x.expected, 'aria-label': 'Expected' }); const actual = textarea({ value: x.actual, 'aria-label': 'Actual' });
  const fixedIn = input({ value: x.fixed_in_version, placeholder: '2.1.0', 'aria-label': 'Fixed in version' });
  const owner = input({ value: x.owner_visible_summary, placeholder: 'What support may tell owners', 'aria-label': 'Owner-visible summary' });
  const assignee = select([['', 'Unassigned'], ...directory.map(a => [a.id, a.name])], x.assignee?.id || '', { 'aria-label': 'Assignee' });
  const linkLabel = input({ placeholder: 'Label (PR, issue)', 'aria-label': 'Link label' }); const linkUrl = input({ placeholder: 'https://…', 'aria-label': 'Link URL' });
  const checks = x.verification.map(v => ({ ...v, box: h('input', { type: 'checkbox', checked: v.done }) }));
  const newCheck = input({ placeholder: 'Add a verification step', 'aria-label': 'New verification step' });
  const save = async extra => {
    const verification = [...checks.map(c => ({ item: c.item, done: c.box.checked })), ...(newCheck.value.trim() ? [{ item: newCheck.value.trim(), done: false }] : [])];
    const external_links = [...x.external_links, ...(linkUrl.value.trim() ? [{ label: linkLabel.value || 'Link', url: linkUrl.value.trim() }] : [])];
    const body = { version: x.version, status: status.value, internal_severity: sev.value, reproducible: repro.value, repro_steps: steps.value, expected: expected.value, actual: actual.value, fixed_in_version: fixedIn.value, owner_visible_summary: owner.value, assignee_id: assignee.value, verification, external_links, ...extra };
    if (await act(() => api('PATCH', `/engineering/${id}`, body), 'Saved')) refresh();
  };
  main.append(
    h('p', {}, h('a', { href: href('engineering') }, '← Engineering')),
    h('div', { class: 'page-head' }, h('h1', {}, `ENG-${x.number} ${x.title}`), pill(x.status), h('span', {}, x.internal_severity.toUpperCase())),
    panel(null, facts([['Customer urgency', x.customer_urgency], ['Impacted versions', x.impacted_versions.join(', ') || '—'], ['Stores', String(x.store_ids.length)], ['Opened', `${when(x.createdAt)} by ${x.created_by?.name || '—'}`],
      ['Links', x.external_links.length ? h('span', {}, x.external_links.map(l => h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, `${l.label} `))) : '—']])),
    h('div', { class: 'split' },
      h('div', {},
        panel('Reproduction', field('Reproducible', repro), field('Steps', steps), grid(field('Expected', expected), field('Actual', actual))),
        panel('Evidence',
          h('h3', {}, 'Tickets'), table([['#', t => String(t.number)], ['Subject', t => t.subject], ['Version', t => t.app_version || '—'], ['Status', t => pill(t.status)]], d.tickets, { href: t => href('ticket', { id: t.ticket_id }), empty: 'None linked.' }),
          h('h3', {}, 'Reports'), table([['Kind', r => titleCase(r.kind)], ['When', r => when(r.createdAt)]], d.diagnostics, { href: r => href('diagnostic', { id: r.bundle_id }), empty: d.unavailable.diagnostics ? `${d.unavailable.diagnostics} report(s) expired.` : 'None linked.' }),
          h('h3', {}, 'Commands'), table([['Type', c => c.type], ['Status', c => pill(c.status)], ['Failure', c => c.failure?.code || '—']], d.commands, { empty: 'None linked.' }))),
      h('div', {},
        can('engineering.manage') ? panel('Triage', field('Status', status), field('Internal severity', sev), field('Assignee', assignee), field('Fixed in', fixedIn), field('Owner-visible summary', owner),
          h('h3', {}, 'Fix verification'), h('ul', { class: 'checklist' }, checks.map(c => h('li', {}, h('label', {}, c.box, ` ${c.item}`), c.done ? h('span', { class: 'meta' }, ` — ${c.done_by?.name || ''}`) : null))), newCheck,
          h('h3', {}, 'Add link (issue tracker / PR)'), row(linkLabel, linkUrl),
          button('Save', () => save({}), 'primary'), h('p', { class: 'meta' }, '"Verified" needs every verification step ticked.')) : null)));
}

// ───────────── knowledge base ─────────────

async function kb(main, _p, query) {
  const { articles } = await api('GET', `/kb${qs({ q: query.q, audience: query.audience, status: query.status })}`);
  const kids = [h('div', { class: 'page-head' }, h('h1', {}, 'Knowledge base'))];
  if (can('kb.manage')) {
    const title = input({ placeholder: 'Title', style: 'flex:1;min-width:240px', 'aria-label': 'Title' });
    const audience = select([['owner', 'Owner help (shown in InVenTO)'], ['internal', 'Internal'], ['runbook', 'Runbook']], 'owner', { 'aria-label': 'Audience' });
    kids.push(panel('New article', row(title, audience, button('Create draft', async () => {
      const r = await act(() => api('POST', '/kb', { title: title.value, body: 'Write the steps here.', audience: audience.value, status: 'draft' }), 'Draft created');
      if (r) go('article', { id: r.article.article_id });
    }, 'primary'))));
  }
  kids.push(panel(null,
    filterBar('kb', query, [{ key: 'audience', label: 'Any audience', options: ['owner', 'internal', 'runbook'] }, { key: 'status', label: 'Any status', options: ['draft', 'published'] }, { key: 'q', label: 'Search' }]),
    table([['Title', a => h('strong', {}, a.title)], ['Audience', a => titleCase(a.audience)], ['Module', a => titleCase(a.module)], ['Status', a => pill(a.status, a.status === 'published' ? 'ok' : 'muted')], ['Helpful', a => `${a.helpful}/${a.helpful + a.unhelpful}`], ['Updated', a => ago(a.updatedAt)]],
      articles, { href: a => href('article', { id: a.article_id }), empty: 'No articles.' }),
    h('p', { class: 'meta' }, 'Published owner articles appear in InVenTO → Support → help search. The copilot cites published articles in suggested replies.')));
  main.append(...kids);
}

async function article(main, { id }) {
  const { article: a } = await api('GET', `/kb/${encodeURIComponent(id)}`);
  if (!can('kb.manage')) {
    main.append(h('p', {}, h('a', { href: href('kb') }, '← Knowledge base')), panel(a.title, h('div', { style: 'white-space:pre-wrap' }, a.body),
      row(button('Helpful', () => act(() => api('POST', `/kb/${id}/feedback`, { helpful: true }), 'Thanks')), button('Not helpful', () => act(() => api('POST', `/kb/${id}/feedback`, { helpful: false }), 'Thanks')))));
    return;
  }
  const title = input({ value: a.title, 'aria-label': 'Title' });
  const body = textarea({ rows: 16, value: a.body, 'aria-label': 'Body' });
  const audience = select(['owner', 'internal', 'runbook'], a.audience, { 'aria-label': 'Audience' });
  const status = select(['draft', 'published'], a.status, { 'aria-label': 'Status' });
  const module = input({ value: a.module, 'aria-label': 'Module' });
  const cats = input({ value: (a.categories || []).join(', '), placeholder: 'ticket categories, e.g. hardware', 'aria-label': 'Categories' });
  const tags = input({ value: (a.tags || []).join(', '), 'aria-label': 'Tags' });
  main.append(h('p', {}, h('a', { href: href('kb') }, '← Knowledge base')), panel('Edit article',
    field('Title', title), field('Body (plain text; the first paragraph is used in suggested replies)', body), row(field('Audience', audience), field('Status', status), field('Module', module)), field('Categories', cats), field('Tags', tags),
    button('Save', async () => {
      const split = v => v.split(',').map(s => s.trim()).filter(Boolean);
      if (await act(() => api('PATCH', `/kb/${id}`, { version: a.version, title: title.value, body: body.value, audience: audience.value, status: status.value, module: module.value, categories: split(cats.value), tags: split(tags.value) }), 'Saved')) refresh();
    }, 'primary'), h('p', { class: 'meta' }, `Last edited ${when(a.updatedAt)} by ${a.updated_by?.name || '—'}`)));
}

// ───────────── releases ─────────────

async function releases(main) {
  const [{ releases: list }, adoption, { failed }, { known_issues }] = await Promise.all([api('GET', '/releases'), api('GET', '/releases/adoption'), api('GET', '/releases/failed-updates'), api('GET', '/known-issues?status=open')]);
  const kids = [h('div', { class: 'page-head' }, h('h1', {}, 'Releases'))];
  if (can('release.manage')) {
    const version = input({ placeholder: '2.1.0', style: 'width:100px', 'aria-label': 'Version' });
    const channel = select(['beta', 'stable', 'internal'], 'beta', { 'aria-label': 'Channel' });
    const url = input({ placeholder: 'https://downloads…/invento-2.1.0.zip', style: 'flex:1;min-width:240px', 'aria-label': 'Download URL' });
    const sha = input({ placeholder: 'sha256', 'aria-label': 'SHA-256' });
    const notes = textarea({ placeholder: 'Release notes', 'aria-label': 'Notes' });
    kids.push(panel('New release (draft, signed)', row(version, channel, url, sha), notes, button('Create draft', async () => {
      const r = await act(() => api('POST', '/releases', { version: version.value.trim(), channel: channel.value, download_url: url.value.trim() || undefined, sha256: sha.value.trim() || undefined, notes: notes.value }), 'Release created');
      if (r) go('release', { id: r.release.release_id });
    }, 'primary')));
  }
  kids.push(
    panel('Releases', table([['Version', r => h('strong', {}, r.version)], ['Channel', r => titleCase(r.channel)], ['Status', r => pill(r.status)], ['Rollout', r => `${r.rollout.percent}%${r.rollout.store_ids.length ? ` + ${r.rollout.store_ids.length} pilot` : ''}`], ['On it', r => String(r.stores_on_version)], ['Created', r => day(r.created_at)]],
      list, { href: r => href('release', { id: r.release_id }), empty: 'No releases yet.' })),
    grid(
      panel(`Adoption (${adoption.total_stores} active stores)`, table([['Version', v => v.version], ['Channel', v => titleCase(v.channel)], ['Stores', v => String(v.stores)], ['Share', v => `${v.share}%`]], adoption.versions)),
      panel('Failed updates', table([['Store', f => h('span', {}, h('span', { class: 'sid' }, f.software_id), ` ${f.business_name}`)], ['Version', f => f.version], ['Error', f => f.error || '—'], ['When', f => when(f.reported_at)]], failed, { href: f => href('store', { id: f.store_id }), empty: 'No failed updates.' }))),
    panel('Open known issues', table([['Issue', k => h('strong', {}, k.title)], ['Versions', k => k.versions.join(', ')], ['Tickets', k => String(k.ticket_ids.length)], ['Workaround', k => k.workaround || '—']], known_issues, { empty: 'None.' }),
      can('release.manage') ? (() => {
        const t = input({ placeholder: 'Known issue title', 'aria-label': 'Known issue' }); const v = input({ placeholder: 'Versions, e.g. 2.0.0', 'aria-label': 'Versions' }); const w = input({ placeholder: 'Workaround', 'aria-label': 'Workaround' });
        return row(t, v, w, button('Add', async () => { if (await act(() => api('POST', '/known-issues', { title: t.value, versions: v.value.split(',').map(s => s.trim()).filter(Boolean), workaround: w.value }), 'Added')) refresh(); }));
      })() : null));
  main.append(...kids);
}

async function release(main, { id }) {
  const d = await api('GET', `/releases/${encodeURIComponent(id)}`);
  const r = d.release;
  const actionBtn = (a, label, cls = '') => button(label, async () => {
    const reason = a === 'pause' || a === 'withdraw' ? prompt(`Why ${a}?`) : '';
    if ((a === 'pause' || a === 'withdraw') && reason === null) return;
    if (await act(() => api('POST', `/releases/${id}/${a}`, { reason }), `Release ${a === 'start' ? 'started' : `${a}d`}`)) refresh();
  }, cls);
  const percent = input({ type: 'number', min: 0, max: 100, value: r.rollout.percent, style: 'width:80px', 'aria-label': 'Rollout percent' });
  const plans = input({ value: r.rollout.plans.join(', '), placeholder: 'all plans', 'aria-label': 'Plans' });
  const types = input({ value: r.rollout.business_types.join(', '), placeholder: 'all business types', 'aria-label': 'Business types' });
  const pilots = input({ value: r.rollout.store_ids.join(', '), placeholder: 'pilot store ids', 'aria-label': 'Pilot stores' });
  const split = v => v.split(',').map(s => s.trim()).filter(Boolean);
  main.append(
    h('p', {}, h('a', { href: href('releases') }, '← Releases')),
    h('div', { class: 'page-head' }, h('h1', {}, `InVenTO ${r.version}`), pill(r.status), h('span', {}, titleCase(r.channel)), r.signed ? pill('signed', 'ok') : null),
    panel(null, facts([['On this version', String(d.adoption.stores_on_version)], ...Object.entries(d.adoption.states).map(([k, v]) => [titleCase(k), String(v)]),
      ['Tickets since release', String(d.health.tickets_since_release)], ['Tickets / store / week', String(d.health.tickets_per_store_per_week)], ['Failed updates', String(d.health.failed_updates), d.health.failed_updates ? 'bad' : '']]),
      can('release.manage') ? row(
        r.status === 'draft' ? actionBtn('start', 'Start rollout', 'primary') : null, r.status === 'rolling_out' ? actionBtn('pause', 'Pause rollout', 'danger') : null,
        r.status === 'paused' ? actionBtn('resume', 'Resume rollout', 'primary') : null, ['rolling_out', 'paused'].includes(r.status) ? actionBtn('complete', 'Mark complete') : null,
        r.status !== 'withdrawn' ? actionBtn('withdraw', 'Withdraw', 'danger') : null) : null),
    grid(
      can('release.manage') ? panel('Staged rollout', h('p', { class: 'muted' }, 'Stores in the channel are offered the release in their heartbeat when they fall inside the percentage bucket (stable per store), match the plan / business type filters, or are named pilots.'),
        field('Percent of eligible stores', percent), field('Plans', plans), field('Business types', types), field('Pilot store ids', pilots),
        button('Save rollout', async () => { if (await act(() => api('PATCH', `/releases/${id}`, { rev: r.rev, rollout: { percent: Number(percent.value), plans: split(plans.value), business_types: split(types.value), store_ids: split(pilots.value) } }), 'Rollout saved')) refresh(); }, 'primary')) : null,
      panel('Release health — tickets since release by category', table([['Category', c => titleCase(c.category)], ['Tickets', c => String(c.tickets)]], d.health.by_category, { empty: 'No tickets from stores on this version.' }),
        link('See these tickets in the inbox', 'inbox', {}, { app_version: r.version, view: 'all' }))),
    panel('Notes', h('div', { style: 'white-space:pre-wrap' }, r.notes || '—'), r.download_url ? h('p', { class: 'meta mono' }, `${r.download_url} · sha256 ${r.sha256 || '—'}`) : null),
    grid(
      panel('Failed updates', table([['Store', f => f.store_id], ['Error', f => f.error], ['When', f => when(f.reported_at)]], d.failed_updates, { href: f => href('store', { id: f.store_id }), empty: 'None.' })),
      panel('Known issues', table([['Issue', k => k.title], ['Workaround', k => k.workaround || '—'], ['Status', k => pill(k.status)]], d.known_issues, { empty: 'None recorded.' }))));
}

export default { product, insight, engineering, issue, kb, article, releases, release };
