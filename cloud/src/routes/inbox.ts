import { Response } from 'express';
import { CloudContext, purgeAfter } from '../context';
import { newId } from '../signing';
import { nextNumber } from '../models';
import { normalizeSoftwareId } from '../protocol';
import { TICKET_CATEGORIES } from '../classify';
import { ApiError, asyncRouter, escapeRegex, paginate, parseBody, requireVersion, str } from '../http';
import { AgentRequest, Registry, actorOf, auditFor } from '../console-kit';
import { normalizeRole, permissionsFor } from '../permissions';
import { CLOSED_STATUSES, DEFAULT_SLA_TARGETS, dueDates, slaFilter, slaStateOf, targetsFor, withSla } from '../sla';
import { canSeeAccount, ticketScope } from '../crm/policy';
import { commandSummary } from './console';
import { ATTACHMENTS_PER_TICKET, attachmentMeta, readAttachment } from '../attachments';

/**
 * The support inbox: queues, assignment, SLA clocks, internal notes, attachments, call logs, macros,
 * teams, saved views and notifications.
 *
 * Internal notes live in their own collection and are only ever returned here. The store connector
 * builds the owner's view from a fixed allow-list (connector.ownerTicket), so nothing internal —
 * assignee, tags, priority, notes, SLA — can reach the owner by accident.
 */

const STATUSES = ['open', 'in_progress', 'waiting_on_owner', 'resolved', 'closed'] as const;
const SEVERITIES = ['low', 'normal', 'high', 'urgent'] as const;
const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,29}$/;
const OPEN = { status: { $nin: CLOSED_STATUSES } };

export default function inboxRoutes(ctx: CloudContext, registry: Registry) {
  const { m } = ctx;
  const router = asyncRouter();
  const { op } = registry.on(router);
  const audit = auditFor(ctx);

  const settings = async () => ((await m.SupportSettings.findById('support').lean()) as any) || { stale_after_hours: 24, breaching_soon_minutes: 60 };

  /** A ticket the caller may see, or 404. */
  const loadTicket = async (req: AgentRequest, id: string) => {
    const t = await m.SupportTicket.findOne({ ticket_id: String(id), ...ticketScope(req.agent!) });
    if (!t) throw new ApiError(404, 'not_found', 'Ticket not found.');
    return t;
  };

  const viewFilter = (view: string, agentId: string, s: any, now: Date): Record<string, any> | null => {
    switch (view) {
      case 'mine': return { 'assignee.id': agentId, ...OPEN };
      case 'unassigned': return { assignee: null, ...OPEN };
      case 'urgent': return { ...OPEN, $or: [{ severity: 'urgent' }, { internal_priority: 'p1' }] };
      case 'breaching_soon': return slaFilter('at_risk', now, s.breaching_soon_minutes);
      case 'breached': return slaFilter('breached', now, s.breaching_soon_minutes);
      case 'waiting_on_owner': return { status: 'waiting_on_owner' };
      case 'stale': return { status: { $in: ['open', 'in_progress'] }, last_activity_at: { $lt: new Date(now.getTime() - s.stale_after_hours * 3_600_000) } };
      case 'follow_up': return { ...OPEN, follow_up_at: { $lte: now } };
      case 'open': return OPEN;
      case 'all': return {};
      default: return null;
    }
  };

  const listFilter = async (req: AgentRequest) => {
    const q: any = req.query;
    const a = req.agent!;
    const s = await settings();
    const now = new Date();
    const and: Record<string, any>[] = [ticketScope(a)];
    for (const key of ['category', 'severity', 'status', 'business_type', 'module', 'platform', 'plan', 'store_id', 'team', 'app_version', 'account_id', 'internal_priority', 'channel']) {
      if (q[key]) and.push({ [key]: str(q[key], 60) });
    }
    if (q.software_id) {
      const st = await m.Store.findOne({ software_id: normalizeSoftwareId(q.software_id) }).select('store_id').lean();
      and.push({ store_id: (st as any)?.store_id || '__none__' });
    }
    if (q.number) {
      const num = Number(q.number);
      if (!Number.isInteger(num) || num < 1) throw new ApiError(400, 'invalid_request', 'number must be a ticket number.', { number: 'is invalid' });
      and.push({ number: num });
    }
    if (q.tag) and.push({ tags: str(q.tag, 30).toLowerCase() });
    if (q.assignee_id) {
      const id = str(q.assignee_id, 40);
      and.push(id === 'me' ? { 'assignee.id': a.id } : id === 'none' ? { assignee: null } : { 'assignee.id': id });
    }
    if (q.sla_state) {
      const f = slaFilter(str(q.sla_state, 20), now, s.breaching_soon_minutes);
      if (!f) throw new ApiError(400, 'invalid_request', 'sla_state must be ok, at_risk, breached or met.', { sla_state: 'is invalid' });
      and.push(f);
    }
    if (q.view) {
      const f = viewFilter(str(q.view, 30), a.id, s, now);
      if (!f) throw new ApiError(400, 'invalid_request', 'Unknown view.', { view: 'is invalid' });
      and.push(f);
    }
    if (q.q) and.push({ subject: { $regex: escapeRegex(str(q.q, 80)), $options: 'i' } });
    return { filter: { $and: and.filter(x => Object.keys(x).length) }, settings: s };
  };

  const withStores = async (tickets: any[]) => {
    const stores = new Map((await m.Store.find({ store_id: { $in: [...new Set(tickets.map(t => t.store_id))] } }).select('store_id business_name software_id').lean())
      .map((x: any) => [x.store_id, x]));
    return tickets.map(t => ({ ...t, business_name: stores.get(t.store_id)?.business_name || '', software_id: stores.get(t.store_id)?.software_id || '' }));
  };

  op('get', '/tickets', 'ticket.read', 'Inbox list. Filters: view (mine|unassigned|urgent|breaching_soon|breached|waiting_on_owner|stale|follow_up|open|all), status, category, severity, assignee_id (me|none|id), team, tag, sla_state, app_version, account_id, software_id, q; cursor pagination', async (req: AgentRequest, res: Response) => {
    const { filter, settings: s } = await listFilter(req);
    const page = await paginate(m.SupportTicket, filter, {
      secret: ctx.jwtSecret, query: { limit: 50, ...req.query }, maxLimit: 200, select: '-messages',
      sortable: ['last_activity_at', 'createdAt', 'first_response_due_at', 'resolution_due_at', 'number'], defaultSort: '-last_activity_at',
    });
    const now = Date.now();
    res.json({ tickets: (await withStores(page.items)).map(t => withSla(t, now, s.breaching_soon_minutes)), next_cursor: page.next_cursor });
  });

  op('get', '/tickets/counts', 'ticket.read', 'Ticket counts per inbox view (for badges)', async (req: AgentRequest, res: Response) => {
    const s = await settings();
    const now = new Date();
    const scope = ticketScope(req.agent!);
    const views = ['mine', 'unassigned', 'urgent', 'breaching_soon', 'breached', 'waiting_on_owner', 'stale', 'follow_up', 'open'];
    const counts: Record<string, number> = {};
    await Promise.all(views.map(async v => { counts[v] = await m.SupportTicket.countDocuments({ $and: [scope, viewFilter(v, req.agent!.id, s, now)!].filter(x => Object.keys(x).length) }); }));
    res.json({ counts });
  });

  /** A ticket logged by support from a call, WhatsApp, email or walk-in (the owner sees it in their app). */
  op('post', '/tickets', 'ticket.reply', 'Log a ticket for a store from a phone call, WhatsApp, email or visit', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, {
      store_id: { type: 'string', max: 80, required: true }, subject: { type: 'string', max: 140, required: true }, body: { type: 'text', max: 4000, required: true },
      channel: { type: 'enum', values: ['phone', 'whatsapp', 'email', 'walk_in'], required: true },
      category: { type: 'enum', values: TICKET_CATEGORIES }, severity: { type: 'enum', values: SEVERITIES }, module: { type: 'string', max: 40 },
    });
    const st: any = await m.Store.findOne({ $or: [{ store_id: b.store_id }, { software_id: normalizeSoftwareId(b.store_id) }] }).lean();
    if (!st) throw new ApiError(400, 'invalid_request', 'Store not found.');
    const now = new Date();
    const c = await ctx.classifier.classify(`${b.subject}. ${b.body}`, {});
    const severity = b.severity || c.severity;
    const { policy_id, targets } = await targetsFor(m, st.plan);
    const due = dueDates(now, severity, targets);
    const t = await m.SupportTicket.create({
      ticket_id: newId('tk'), number: await nextNumber(m, 'ticket'), store_id: st.store_id, subject: b.subject,
      category: b.category || c.category, severity, module: b.module || c.module, channel: b.channel,
      business_type: st.business_type, platform: st.platform, plan: st.plan, app_version: st.app_version || '',
      opened_by: actorOf(req.agent!), last_activity_at: now, last_owner_message_at: now, sla_policy_id: policy_id, ...due,
      messages: [{ message_id: newId('msg'), author: actorOf(req.agent!), body: `Logged by InvyoX support from your ${b.channel.replace('_', '-')} contact:\n\n${b.body}`, at: now }],
    });
    await audit(req, 'ticket.logged', { store_id: st.store_id, ticket_id: t.ticket_id, details: { channel: b.channel } });
    await ctx.events.emit('ticket.created', { ticket_id: t.ticket_id, store_id: st.store_id, number: t.number, category: t.category, severity }, { event_id: `ticket.created:${t.ticket_id}` });
    res.status(201).json({ ticket: withSla(t.toJSON()) });
  });

  op('get', '/tickets/:id', 'ticket.read', 'Ticket with internal notes, attachments, SLA, linked records and account context', async (req: AgentRequest, res: Response) => {
    const t = await loadTicket(req, String(req.params.id));
    const a = req.agent!;
    const s = await settings();
    const [store, notes, attachments, diagnostics, commands, insights, issues, tasks, knownIssues] = await Promise.all([
      m.Store.findOne({ store_id: t.store_id }).select('business_name software_id plan app_version status last_seen_at').lean(),
      a.perms.has('ticket.note') || a.perms.has('ticket.reply') ? m.TicketInternalNote.find({ ticket_id: t.ticket_id }).sort({ createdAt: 1 }).lean() : [],
      m.TicketAttachment.find({ ticket_id: t.ticket_id }).select('-data').sort({ createdAt: 1 }).lean(),
      a.perms.has('diagnostics.read') ? m.DiagnosticBundle.find({ ticket_id: t.ticket_id }).select('-data').sort({ createdAt: -1 }).lean() : [],
      a.perms.has('command.read') ? m.RemoteCommand.find({ ticket_id: t.ticket_id }).select('-signature').sort({ createdAt: -1 }).limit(20) : [],
      m.ProductInsight.find({ source_ticket_ids: t.ticket_id }).select('insight_id title type status count').lean(),
      m.EngineeringIssue.find({ ticket_ids: t.ticket_id }).select('issue_id number title status internal_severity owner_visible_summary').lean(),
      m.CrmTask.find({ 'related.type': 'ticket', 'related.id': t.ticket_id }).select('task_id title status due_at assignee_name').lean(),
      t.app_version ? m.KnownIssue.find({ $or: [{ versions: t.app_version }, { ticket_ids: t.ticket_id }], status: 'open' }).lean() : m.KnownIssue.find({ ticket_ids: t.ticket_id }).lean(),
    ]);
    // Account context is a short summary; the full account needs CRM access to that account
    let account: any = null;
    if (t.account_id) {
      const acc: any = await m.CrmAccount.findOne({ account_id: t.account_id }).select('account_id name lifecycle health.score account_owner_name tags').lean();
      if (acc) account = { account_id: acc.account_id, name: acc.name, lifecycle: acc.lifecycle, health_score: acc.health?.score ?? null, owner: acc.account_owner_name, can_open: await canSeeAccount(ctx, a, acc.account_id) };
    }
    const st: any = store;
    res.json({
      ticket: { ...withSla(t.toJSON(), Date.now(), s.breaching_soon_minutes), business_name: st?.business_name || '', software_id: st?.software_id || '' },
      store: st ? { store_id: t.store_id, software_id: st.software_id, business_name: st.business_name, plan: st.plan, app_version: st.app_version, status: st.status, last_seen_at: st.last_seen_at } : null,
      internal_notes: notes, attachments: (attachments as any[]).map(attachmentMeta), diagnostics, commands: (commands as any[]).map(commandSummary),
      insights, engineering_issues: issues, tasks, known_issues: knownIssues, account,
    });
  });

  op('get', '/tickets/:id/events', 'ticket.read', 'History of a ticket (assignment, notes, status, SLA, replies)', async (req: AgentRequest, res: Response) => {
    const t = await loadTicket(req, String(req.params.id));
    res.json({ events: await m.CloudAudit.find({ ticket_id: t.ticket_id }).sort({ createdAt: -1 }).limit(200).select('-meta').lean() });
  });

  op('post', '/tickets/:id/reply', 'ticket.reply', 'Reply to the owner (sets first response; status defaults to waiting_on_owner)', async (req: AgentRequest, res: Response) => {
    const body = str(req.body?.body, 4000);
    if (!body) throw new ApiError(400, 'invalid_request', 'Write a reply first.');
    const wanted = req.body?.status;
    if (wanted !== undefined && !['waiting_on_owner', 'in_progress', 'resolved'].includes(wanted)) throw new ApiError(400, 'invalid_request', 'After a reply the status can be waiting_on_owner, in_progress or resolved.');
    const status = wanted || 'waiting_on_owner';
    const t0 = await loadTicket(req, String(req.params.id));
    const now = new Date();
    let macro: any = null;
    if (req.body?.macro_id) {
      macro = await m.Macro.findOneAndUpdate({ macro_id: str(req.body.macro_id, 80), $or: [{ visibility: 'shared' }, { owner_id: req.agent!.id }] }, { $inc: { usage_count: 1 } }, { new: true }).lean();
      if (!macro) throw new ApiError(400, 'invalid_request', 'That macro does not exist.');
    }
    const first = !t0.first_response_at;
    const set: any = { last_activity_at: now, last_agent_reply_at: now, status };
    if (first) { set.first_response_at = now; set.first_response_breached = Boolean(t0.first_response_due_at && now > t0.first_response_due_at); }
    const update: any = { $push: { messages: { message_id: newId('msg'), author: actorOf(req.agent!), body, at: now } }, $set: set };
    if (status === 'resolved') { set.resolved_at = now; set.purge_at = purgeAfter(ctx.retention.ticketDays); } else update.$unset = { purge_at: 1, resolved_at: 1 };
    if (macro?.add_tags?.length) update.$addToSet = { tags: { $each: macro.add_tags } };
    const t = await m.SupportTicket.findOneAndUpdate({ ticket_id: t0.ticket_id }, update, { new: true });
    if (!t) throw new ApiError(404, 'not_found', 'Ticket not found.');
    const sla_state = slaStateOf(t.toJSON());
    await m.SupportTicket.updateOne({ ticket_id: t.ticket_id }, { $set: { sla_state } });
    await audit(req, 'ticket.replied', { store_id: t.store_id, ticket_id: t.ticket_id, details: { first_response: first, status, sla_state, macro_id: macro?.macro_id } });
    await ctx.events.emit('ticket.agent_replied', { ticket_id: t.ticket_id, store_id: t.store_id, number: t.number, first, actor: actorOf(req.agent!) });
    if (status === 'resolved') await ctx.events.emit('ticket.resolved', { ticket_id: t.ticket_id, store_id: t.store_id, number: t.number, status, category: t.category, reopen_count: t.reopen_count, assignee: t.assignee });
    res.json({ ticket: withSla({ ...t.toJSON(), sla_state }) });
  });

  op('patch', '/tickets/:id', 'ticket.update', 'Update status, severity, category, module, tags, internal priority, follow-up, duplicate link, account, affected devices', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, {
      status: { type: 'enum', values: STATUSES }, severity: { type: 'enum', values: SEVERITIES }, category: { type: 'enum', values: TICKET_CATEGORIES },
      module: { type: 'string', max: 40 }, tags: { type: 'strings', max: 30, maxItems: 20, pattern: TAG_RE }, internal_priority: { type: 'enum', values: ['', 'p1', 'p2', 'p3', 'p4'] },
      follow_up_at: { type: 'date', nullable: true }, escalation_reason: { type: 'string', max: 300 }, reopen_reason: { type: 'string', max: 300 },
      duplicate_of: { type: 'string', max: 80 }, account_id: { type: 'string', max: 80 }, affected_device_ids: { type: 'strings', max: 80, maxItems: 20 },
    }, { partial: true });
    if (b.tags) b.tags = b.tags.map((x: string) => x.toLowerCase());
    if (!Object.keys(b).length) throw new ApiError(400, 'invalid_request', 'Nothing to change.');
    const t0 = await loadTicket(req, String(req.params.id));
    const set: any = { ...b };
    const unset: any = {};
    const now = new Date();
    if (b.follow_up_at === null) { delete set.follow_up_at; unset.follow_up_at = 1; }
    if (b.duplicate_of) {
      if (b.duplicate_of === t0.ticket_id || !(await m.SupportTicket.exists({ ticket_id: b.duplicate_of }))) throw new ApiError(400, 'invalid_request', 'duplicate_of must be another existing ticket.', { duplicate_of: 'is invalid' });
    }
    if (b.account_id && !(await canSeeAccount(ctx, req.agent!, b.account_id))) throw new ApiError(400, 'invalid_request', 'That account does not exist.', { account_id: 'is invalid' });
    if (b.severity && b.severity !== t0.severity) {
      const { targets } = await targetsFor(m, t0.plan);
      Object.assign(set, dueDates(t0.get('createdAt'), b.severity, targets));
    }
    let reopened = false;
    if (b.status && CLOSED_STATUSES.includes(b.status) && !CLOSED_STATUSES.includes(t0.status)) {
      // Retention: a resolved/closed ticket is deleted after the retention period unless it is reopened
      set.purge_at = purgeAfter(ctx.retention.ticketDays);
      set.resolved_at = now;
    } else if (b.status && !CLOSED_STATUSES.includes(b.status)) {
      unset.purge_at = 1;
      if (CLOSED_STATUSES.includes(t0.status)) { reopened = true; unset.resolved_at = 1; }
    } else if (b.status && CLOSED_STATUSES.includes(b.status)) {
      set.purge_at = purgeAfter(ctx.retention.ticketDays);
    }
    const update: any = { $set: set };
    if (Object.keys(unset).length) update.$unset = unset;
    if (reopened) update.$inc = { reopen_count: 1 };
    let t = await m.SupportTicket.findOneAndUpdate({ ticket_id: t0.ticket_id }, update, { new: true });
    if (!t) throw new ApiError(404, 'not_found', 'Ticket not found.');
    const sla_state = slaStateOf(t.toJSON());
    if (sla_state !== t.sla_state) t = (await m.SupportTicket.findOneAndUpdate({ ticket_id: t.ticket_id }, { $set: { sla_state } }, { new: true }))!;
    await audit(req, 'ticket.updated', { store_id: t.store_id, ticket_id: t.ticket_id, details: { ...b, ...(t0.sla_state !== sla_state ? { sla_state: { from: t0.sla_state, to: sla_state } } : {}), ...(reopened ? { reopened: true } : {}) } });
    if (b.status && CLOSED_STATUSES.includes(b.status) && !CLOSED_STATUSES.includes(t0.status)) {
      await ctx.events.emit('ticket.resolved', { ticket_id: t.ticket_id, store_id: t.store_id, number: t.number, status: b.status, category: t.category, reopen_count: t.reopen_count, assignee: t.assignee });
    }
    const out = t.toJSON() as any;
    delete out.messages;
    res.json({ ticket: withSla(out) });
  });

  op('patch', '/tickets/:id/assign', 'ticket.assign', 'Assign to an agent and/or team, with an optional handoff note', async (req: AgentRequest, res: Response) => {
    const b = req.body || {};
    if (b.assignee_id === undefined && b.team === undefined) throw new ApiError(400, 'invalid_request', 'Send assignee_id and/or team (null to clear).');
    const t0 = await loadTicket(req, String(req.params.id));
    const set: any = {};
    let to: any = t0.assignee;
    if (b.assignee_id !== undefined) {
      if (b.assignee_id === null || b.assignee_id === '') { set.assignee = null; to = null; } else {
        const id = str(b.assignee_id, 40) === 'me' ? req.agent!.id : str(b.assignee_id, 40);
        const ag: any = /^[a-f0-9]{24}$/.test(id) ? await m.ConsoleAgent.findById(id).select('name role is_active').lean() : null;
        if (!ag?.is_active || !permissionsFor(normalizeRole(ag.role)).has('ticket.read')) throw new ApiError(400, 'invalid_request', 'Assign to an active console agent who can work tickets.', { assignee_id: 'is invalid' });
        set.assignee = { id, name: ag.name };
        to = set.assignee;
      }
    }
    if (b.team !== undefined) {
      if (b.team === null || b.team === '') set.team = '';
      else {
        const team = await m.SupportTeam.findOne({ team_id: str(b.team, 60) }).lean();
        if (!team) throw new ApiError(400, 'invalid_request', 'That team does not exist.', { team: 'is invalid' });
        set.team = (team as any).team_id;
      }
    }
    const t = await m.SupportTicket.findOneAndUpdate({ ticket_id: t0.ticket_id }, { $set: set }, { new: true }).select('-messages');
    const note = str(b.note, 2000);
    if (note) {
      await m.TicketInternalNote.create({
        note_id: newId('nt'), ticket_id: t0.ticket_id, store_id: t0.store_id, author: actorOf(req.agent!), kind: 'handoff', body: note,
        mentions: to?.id ? [to.id] : [], purge_at: purgeAfter(ctx.retention.auditDays),
      });
    }
    await audit(req, 'ticket.assigned', { store_id: t0.store_id, ticket_id: t0.ticket_id, details: { from: t0.assignee || null, to: set.assignee === undefined ? t0.assignee || null : set.assignee, team_from: t0.team, team_to: set.team ?? t0.team, handoff_note: Boolean(note) } });
    res.json({ ticket: withSla(t!.toJSON()) });
  });

  op('get', '/tickets/:id/internal-notes', ['ticket.note', 'ticket.reply'], 'Internal notes (never visible to the owner)', async (req: AgentRequest, res: Response) => {
    const t = await loadTicket(req, String(req.params.id));
    res.json({ notes: await m.TicketInternalNote.find({ ticket_id: t.ticket_id }).sort({ createdAt: 1 }).lean() });
  });

  op('post', '/tickets/:id/internal-notes', 'ticket.note', 'Add an internal note, escalation or handoff (with @mentions by agent id)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, { body: { type: 'text', max: 4000, required: true }, kind: { type: 'enum', values: ['note', 'escalation', 'handoff'] }, mentions: { type: 'strings', max: 40, maxItems: 10, pattern: /^[a-f0-9]{24}$/ } });
    if (!String(b.body).trim()) throw new ApiError(400, 'invalid_request', 'Write the note first.');
    const t = await loadTicket(req, String(req.params.id));
    const note = await m.TicketInternalNote.create({
      note_id: newId('nt'), ticket_id: t.ticket_id, store_id: t.store_id, author: actorOf(req.agent!), kind: b.kind || 'note', body: String(b.body).trim(),
      mentions: b.mentions || [], purge_at: purgeAfter(ctx.retention.auditDays),
    });
    if (b.kind === 'escalation') await m.SupportTicket.updateOne({ ticket_id: t.ticket_id }, { $set: { escalation_reason: String(b.body).slice(0, 300) } });
    await audit(req, 'ticket.internal_note', { store_id: t.store_id, ticket_id: t.ticket_id, details: { note_id: note.note_id, kind: note.kind, mentions: note.mentions.length } });
    res.status(201).json({ note });
  });

  op('post', '/tickets/:id/calls', 'ticket.note', 'Log a phone/WhatsApp call on the ticket (internal; also on the account timeline)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, {
      direction: { type: 'enum', values: ['inbound', 'outbound'], required: true }, channel: { type: 'enum', values: ['phone', 'whatsapp'] },
      summary: { type: 'text', max: 2000, required: true }, outcome: { type: 'string', max: 200 }, duration_min: { type: 'int', min: 0, max: 600 },
    });
    const t = await loadTicket(req, String(req.params.id));
    const body = `${b.direction === 'inbound' ? 'Inbound' : 'Outbound'} ${b.channel || 'phone'} call${b.duration_min ? ` (${b.duration_min} min)` : ''}: ${b.summary}${b.outcome ? `\nOutcome: ${b.outcome}` : ''}`;
    const note = await m.TicketInternalNote.create({ note_id: newId('nt'), ticket_id: t.ticket_id, store_id: t.store_id, author: actorOf(req.agent!), kind: 'call', body, purge_at: purgeAfter(ctx.retention.auditDays) });
    if (t.account_id) {
      await m.CrmActivity.create({
        activity_id: newId('act'), account_id: t.account_id, ticket_id: t.ticket_id, store_id: t.store_id, kind: 'call', occurred_at: new Date(),
        actor: actorOf(req.agent!), summary: str(b.summary, 500), outcome: b.outcome || '', direction: b.direction, duration_min: b.duration_min,
      });
      await m.CrmAccount.updateOne({ account_id: t.account_id }, { $set: { last_contact_at: new Date() } });
    }
    await audit(req, 'ticket.call_logged', { store_id: t.store_id, ticket_id: t.ticket_id, details: { direction: b.direction, channel: b.channel || 'phone' } });
    res.status(201).json({ note });
  });

  // ───────────── attachments ─────────────

  op('post', '/tickets/:id/attachments', 'ticket.attach', 'Attach a file (PNG/JPEG/WebP/PDF/text, ≤ 2.5 MB); internal by default', async (req: AgentRequest, res: Response) => {
    const t = await loadTicket(req, String(req.params.id));
    if ((await m.TicketAttachment.countDocuments({ ticket_id: t.ticket_id })) >= ATTACHMENTS_PER_TICKET) throw new ApiError(409, 'limit_reached', `A ticket can have at most ${ATTACHMENTS_PER_TICKET} attachments.`);
    const file = readAttachment(req.body);
    const visibility = req.body?.visibility === 'owner_visible' ? 'owner_visible' : 'internal';
    const x = await m.TicketAttachment.create({
      attachment_id: newId('att'), ticket_id: t.ticket_id, store_id: t.store_id, source: 'agent', uploaded_by: actorOf(req.agent!), visibility,
      ...file, purge_at: purgeAfter(ctx.retention.attachmentDays),
    });
    await audit(req, 'ticket.attachment_added', { store_id: t.store_id, ticket_id: t.ticket_id, details: { attachment_id: x.attachment_id, content_type: x.content_type, size_bytes: x.size_bytes, visibility } });
    res.status(201).json({ attachment: attachmentMeta(x) });
  });

  op('get', '/tickets/:id/attachments/:attachmentId', 'ticket.read', 'Download an attachment (audited; served as a download, never rendered inline)', async (req: AgentRequest, res: Response) => {
    const t = await loadTicket(req, String(req.params.id));
    const x = await m.TicketAttachment.findOne({ ticket_id: t.ticket_id, attachment_id: String(req.params.attachmentId) });
    if (!x) throw new ApiError(404, 'not_found', 'Attachment not found (attachments are deleted with their retention period).');
    await audit(req, 'ticket.attachment_viewed', { store_id: t.store_id, ticket_id: t.ticket_id, details: { attachment_id: x.attachment_id } });
    res.setHeader('Content-Type', x.content_type);
    res.setHeader('Content-Disposition', `attachment; filename="${x.filename.replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.send(x.data);
  });

  // ───────────── teams, macros, views, SLA policies, settings ─────────────

  op('get', '/teams', 'authenticated', 'Support teams', async (_req: AgentRequest, res: Response) => {
    res.json({ teams: await m.SupportTeam.find().sort({ name: 1 }).lean() });
  });

  op('post', '/teams', 'team.manage', 'Create a team', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, { name: { type: 'string', max: 60, required: true }, description: { type: 'string', max: 300 }, members: { type: 'strings', max: 40, maxItems: 100, pattern: /^[a-f0-9]{24}$/ } });
    const team = await m.SupportTeam.create({ team_id: newId('team'), name: b.name, description: b.description || '', members: b.members || [] });
    await audit(req, 'team.created', { details: { team_id: team.team_id, name: team.name } });
    res.status(201).json({ team });
  });

  op('patch', '/teams/:id', 'team.manage', 'Rename a team or change its members (version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, { name: { type: 'string', max: 60 }, description: { type: 'string', max: 300 }, members: { type: 'strings', max: 40, maxItems: 100, pattern: /^[a-f0-9]{24}$/ } }, { partial: true, allow: ['version'] });
    const team = await m.SupportTeam.findOneAndUpdate({ team_id: String(req.params.id), version }, { $set: b, $inc: { version: 1 } }, { new: true });
    if (!team) {
      if (await m.SupportTeam.exists({ team_id: String(req.params.id) })) throw new ApiError(409, 'version_conflict', 'Someone else changed this team. Reload and try again.');
      throw new ApiError(404, 'not_found', 'Team not found.');
    }
    await audit(req, 'team.updated', { details: { team_id: team.team_id, changes: b } });
    res.json({ team });
  });

  op('get', '/macros', 'macro.read', 'Saved replies (shared + your personal ones)', async (req: AgentRequest, res: Response) => {
    res.json({ macros: await m.Macro.find({ $or: [{ visibility: 'shared' }, { owner_id: req.agent!.id }] }).sort({ usage_count: -1, title: 1 }).limit(200).lean() });
  });

  const macroSpec = {
    title: { type: 'string', max: 80, required: true }, body: { type: 'text', max: 4000, required: true }, add_tags: { type: 'strings', max: 30, maxItems: 10, pattern: TAG_RE },
    set_status: { type: 'enum', values: ['', 'waiting_on_owner', 'in_progress', 'resolved'] }, visibility: { type: 'enum', values: ['shared', 'personal'] },
  } as const;

  op('post', '/macros', 'macro.read', 'Create a saved reply (shared ones need macro.manage)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, macroSpec as any);
    const visibility = b.visibility || 'personal';
    if (visibility === 'shared' && !req.agent!.perms.has('macro.manage')) throw new ApiError(403, 'forbidden', 'Only support leads can create shared macros.');
    const macro = await m.Macro.create({ macro_id: newId('mac'), ...b, visibility, owner_id: req.agent!.id });
    await audit(req, 'macro.created', { details: { macro_id: macro.macro_id, visibility } });
    res.status(201).json({ macro });
  });

  op('patch', '/macros/:id', 'macro.read', 'Edit a saved reply (version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, macroSpec as any, { partial: true, allow: ['version'] });
    const own = { macro_id: String(req.params.id), ...(req.agent!.perms.has('macro.manage') ? {} : { owner_id: req.agent!.id, visibility: 'personal' }) };
    if (b.visibility === 'shared' && !req.agent!.perms.has('macro.manage')) throw new ApiError(403, 'forbidden', 'Only support leads can share macros.');
    const macro = await m.Macro.findOneAndUpdate({ ...own, version }, { $set: b, $inc: { version: 1 } }, { new: true });
    if (!macro) {
      if (await m.Macro.exists(own)) throw new ApiError(409, 'version_conflict', 'This macro was changed by someone else. Reload and try again.');
      throw new ApiError(404, 'not_found', 'Macro not found.');
    }
    res.json({ macro });
  });

  op('delete', '/macros/:id', 'macro.read', 'Delete a saved reply', async (req: AgentRequest, res: Response) => {
    const own = { macro_id: String(req.params.id), ...(req.agent!.perms.has('macro.manage') ? {} : { owner_id: req.agent!.id, visibility: 'personal' }) };
    const r = await m.Macro.deleteOne(own);
    if (!r.deletedCount) throw new ApiError(404, 'not_found', 'Macro not found.');
    await audit(req, 'macro.deleted', { details: { macro_id: own.macro_id } });
    res.json({ ok: true });
  });

  const VIEW_KEYS = ['view', 'status', 'category', 'severity', 'assignee_id', 'team', 'tag', 'sla_state', 'app_version', 'module', 'software_id', 'q'];
  op('get', '/saved-views', 'ticket.read', 'Your saved inbox views (and shared ones)', async (req: AgentRequest, res: Response) => {
    res.json({ views: await m.SavedView.find({ $or: [{ owner_id: req.agent!.id }, { shared: true }] }).sort({ name: 1 }).lean() });
  });
  op('post', '/saved-views', 'ticket.read', 'Save the current inbox filters', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, { name: { type: 'string', max: 60, required: true }, filters: { type: 'object', maxKeys: VIEW_KEYS.length }, shared: { type: 'boolean' } });
    const filters = Object.fromEntries(Object.entries(b.filters || {}).filter(([k, v]) => VIEW_KEYS.includes(k) && typeof v === 'string').map(([k, v]) => [k, String(v).slice(0, 80)]));
    const view = await m.SavedView.create({ view_id: newId('vw'), owner_id: req.agent!.id, name: b.name, filters, shared: Boolean(b.shared) && req.agent!.perms.has('macro.manage') });
    res.status(201).json({ view });
  });
  op('delete', '/saved-views/:id', 'ticket.read', 'Delete one of your saved views', async (req: AgentRequest, res: Response) => {
    const r = await m.SavedView.deleteOne({ view_id: String(req.params.id), owner_id: req.agent!.id });
    if (!r.deletedCount) throw new ApiError(404, 'not_found', 'View not found.');
    res.json({ ok: true });
  });

  op('get', '/sla-policies', 'ticket.read', 'SLA policies (built-in defaults apply when none match the plan)', async (_req: AgentRequest, res: Response) => {
    res.json({ policies: await m.SlaPolicy.find().sort({ plan: 1 }).lean(), defaults: DEFAULT_SLA_TARGETS });
  });

  const targetSpec = { type: 'object', fields: { first_response_min: { type: 'int', min: 1, max: 43_200, required: true }, resolution_min: { type: 'int', min: 1, max: 129_600, required: true } } } as const;
  const policySpec = { name: { type: 'string', max: 60, required: true }, plan: { type: 'string', max: 40, required: true }, active: { type: 'boolean' }, targets: { type: 'object', fields: { urgent: targetSpec, high: targetSpec, normal: targetSpec, low: targetSpec } } } as any;

  op('post', '/sla-policies', 'sla.manage', 'Create an SLA policy for a plan (or "*")', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, policySpec);
    const p = await m.SlaPolicy.create({ policy_id: newId('sla'), ...b, targets: { ...DEFAULT_SLA_TARGETS, ...(b.targets || {}) } });
    await audit(req, 'sla.policy_created', { details: { policy_id: p.policy_id, plan: p.plan } });
    res.status(201).json({ policy: p });
  });

  op('patch', '/sla-policies/:id', 'sla.manage', 'Change an SLA policy (applies to new tickets and severity changes; version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, policySpec, { partial: true, allow: ['version'] });
    const p = await m.SlaPolicy.findOneAndUpdate({ policy_id: String(req.params.id), version }, { $set: b, $inc: { version: 1 } }, { new: true });
    if (!p) {
      if (await m.SlaPolicy.exists({ policy_id: String(req.params.id) })) throw new ApiError(409, 'version_conflict', 'This policy was changed by someone else.');
      throw new ApiError(404, 'not_found', 'Policy not found.');
    }
    await audit(req, 'sla.policy_updated', { details: { policy_id: p.policy_id, changes: b } });
    res.json({ policy: p });
  });

  op('get', '/support-settings', 'authenticated', 'Support desk settings (stale threshold, breaching-soon window, availability)', async (_req: AgentRequest, res: Response) => {
    res.json({ settings: { stale_after_hours: 24, breaching_soon_minutes: 60, ...(await settings()) } });
  });

  op('patch', '/support-settings', 'sla.manage', 'Change support desk settings', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, { stale_after_hours: { type: 'int', min: 1, max: 720 }, breaching_soon_minutes: { type: 'int', min: 5, max: 1440 }, availability_text: { type: 'string', max: 300 } }, { partial: true });
    const s = await m.SupportSettings.findOneAndUpdate({ _id: 'support' }, { $set: b }, { upsert: true, new: true });
    await audit(req, 'support.settings_updated', { details: b });
    res.json({ settings: s });
  });

  // ───────────── notifications ─────────────

  op('get', '/notifications', 'authenticated', 'What needs your attention: urgent/breaching assigned tickets, mentions, overdue tasks, approvals', async (req: AgentRequest, res: Response) => {
    const a = req.agent!;
    const s = await settings();
    const now = new Date();
    const since = new Date(now.getTime() - 7 * 86_400_000);
    const items: any[] = [];
    if (a.perms.has('ticket.read')) {
      const scope = ticketScope(a);
      const [mineUrgent, breached, atRisk, stale, mentions] = await Promise.all([
        m.SupportTicket.find({ 'assignee.id': a.id, ...OPEN, $or: [{ severity: 'urgent' }, { internal_priority: 'p1' }] }).select('ticket_id number subject').limit(20).lean(),
        m.SupportTicket.find({ $and: [scope, slaFilter('breached', now, s.breaching_soon_minutes)!, OPEN] }).select('ticket_id number subject').limit(20).lean(),
        m.SupportTicket.find({ $and: [scope, slaFilter('at_risk', now, s.breaching_soon_minutes)!] }).select('ticket_id number subject').limit(20).lean(),
        m.SupportTicket.find({ 'assignee.id': a.id, status: { $in: ['open', 'in_progress'] }, last_activity_at: { $lt: new Date(now.getTime() - s.stale_after_hours * 3_600_000) } }).select('ticket_id number subject').limit(20).lean(),
        m.TicketInternalNote.find({ mentions: a.id, createdAt: { $gte: since } }).sort({ createdAt: -1 }).limit(20).lean(),
      ]);
      for (const t of mineUrgent as any[]) items.push({ kind: 'urgent_ticket', severity: 'bad', ticket_id: t.ticket_id, text: `#${t.number} ${t.subject} is urgent and assigned to you` });
      for (const t of breached as any[]) items.push({ kind: 'sla_breached', severity: 'bad', ticket_id: t.ticket_id, text: `#${t.number} ${t.subject} has breached its SLA` });
      for (const t of atRisk as any[]) items.push({ kind: 'sla_at_risk', severity: 'warn', ticket_id: t.ticket_id, text: `#${t.number} ${t.subject} breaches its SLA soon` });
      for (const t of stale as any[]) items.push({ kind: 'stale_ticket', severity: 'warn', ticket_id: t.ticket_id, text: `#${t.number} ${t.subject} has had no activity for ${s.stale_after_hours} h` });
      for (const n of mentions as any[]) items.push({ kind: 'mention', severity: 'info', ticket_id: n.ticket_id, text: `${n.author?.name || 'Someone'} mentioned you in a note`, at: n.createdAt });
    }
    if (a.perms.has('task.read')) {
      const overdue = await m.CrmTask.find({ assignee_id: a.id, status: { $in: ['pending', 'in_progress'] }, due_at: { $lt: now }, archived: false }).select('task_id title due_at').limit(20).lean();
      for (const t of overdue as any[]) items.push({ kind: 'overdue_task', severity: 'warn', task_id: t.task_id, text: `Task overdue: ${t.title}`, at: t.due_at });
    }
    if (a.perms.has('approval.decide')) {
      const pending = await m.AdminApproval.find({ status: 'pending', expires_at: { $gt: now }, 'requested_by.id': { $ne: a.id } }).select('approval_id summary').limit(20).lean();
      for (const p of pending as any[]) items.push({ kind: 'approval', severity: 'warn', approval_id: p.approval_id, text: `Needs your approval: ${p.summary}` });
    }
    res.json({ items, generated_at: now });
  });

  return router;
}
