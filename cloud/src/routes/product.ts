import { Response } from 'express';
import { CloudContext } from '../context';
import { newId } from '../signing';
import { nextNumber } from '../models';
import { TICKET_CATEGORIES } from '../classify';
import { ApiError, asyncRouter, escapeRegex, paginate, parseBody, requireVersion, str, toCsv } from '../http';
import { AgentRequest, Registry, actorOf, auditFor } from '../console-kit';
import { ticketScope } from '../crm/policy';
import { slaStateOf } from '../sla';
import { explainDiagnostic, jaccard, nextBestActions, rankArticles, suggestReplies, summarize, tokens } from '../copilot';

/**
 * Product intelligence (support pain → roadmap evidence), the engineering feedback loop, the knowledge
 * base and the support copilot.
 *
 * Insights and engineering issues hold ticket ids, counts and short subjects — never the owner's
 * message thread. The thread stays on the ticket, behind ticket permissions.
 */

const INSIGHT_TYPES = ['bug', 'feature', 'vertical', 'training', 'compliance', 'hardware', 'upgrade'] as const;
const INSIGHT_STATUSES = ['new', 'accepted', 'planned', 'shipped', 'rejected'] as const;
const SEVERITIES = ['low', 'normal', 'high', 'urgent'] as const;
const CATEGORY_TO_INSIGHT: Record<string, string> = {
  bug: 'bug', feature_request: 'feature', configuration_change: 'training', template_issue: 'bug', hardware: 'hardware', training: 'training',
  backup_recovery: 'bug', compliance: 'compliance', vertical_package: 'vertical', upgrade_opportunity: 'upgrade',
};
const DAY = 86_400_000;

export default function productRoutes(ctx: CloudContext, registry: Registry) {
  const { m } = ctx;
  const router = asyncRouter();
  const { op } = registry.on(router);
  const audit = auditFor(ctx);

  /** Recompute an insight's evidence from its source tickets (count, stores, plans, first/last seen). */
  const refreshInsight = async (insight_id: string) => {
    const ins: any = await m.ProductInsight.findOne({ insight_id }).lean();
    if (!ins) return null;
    const tickets = await m.SupportTicket.find({ ticket_id: { $in: ins.source_ticket_ids } }).select('store_id plan createdAt').lean();
    const plans: Record<string, number> = {};
    for (const t of tickets as any[]) plans[t.plan || 'unknown'] = (plans[t.plan || 'unknown'] || 0) + 1;
    const times = (tickets as any[]).map(t => new Date(t.createdAt).getTime());
    // Deleted (retention) tickets keep counting through their ids
    return m.ProductInsight.findOneAndUpdate({ insight_id }, {
      $set: {
        count: ins.source_ticket_ids.length,
        affected_store_ids: [...new Set([...(ins.affected_store_ids || []), ...(tickets as any[]).map(t => t.store_id)])],
        plan_impact: plans,
        ...(times.length ? { first_seen_at: new Date(Math.min(...times, ins.first_seen_at ? new Date(ins.first_seen_at).getTime() : Infinity)), last_seen_at: new Date(Math.max(...times)) } : {}),
      },
    }, { new: true }).lean();
  };

  const insightSpec = {
    type: { type: 'enum', values: INSIGHT_TYPES, required: true }, title: { type: 'string', max: 140, required: true }, summary: { type: 'text', max: 4000 },
    module: { type: 'string', max: 40 }, business_type: { type: 'string', max: 40 }, severity: { type: 'enum', values: SEVERITIES },
    status: { type: 'enum', values: INSIGHT_STATUSES }, suggested_action: { type: 'string', max: 500 }, owner_visible_status: { type: 'string', max: 300 },
    source_ticket_ids: { type: 'strings', max: 80, maxItems: 500 },
  } as any;

  // ───────────── insights ─────────────

  op('get', '/insights', 'insight.read', 'Product insights (filters: type, status, module, business_type, q; cursor)', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    for (const k of ['type', 'status', 'module', 'business_type']) if (req.query[k]) f[k] = str(req.query[k], 40);
    if (req.query.q) f.title = { $regex: escapeRegex(str(req.query.q, 80)), $options: 'i' };
    const page = await paginate(m.ProductInsight, f, { secret: ctx.jwtSecret, query: req.query, sortable: ['count', 'last_seen_at', 'createdAt'], defaultSort: '-count' });
    res.json({ insights: page.items, next_cursor: page.next_cursor });
  });

  op('post', '/insights', 'insight.manage', 'Create an insight (optionally from tickets)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, insightSpec);
    const ids: string[] = b.source_ticket_ids || [];
    const found = ids.length ? await m.SupportTicket.find({ ticket_id: { $in: ids } }).select('ticket_id store_id').lean() : [];
    if (found.length !== ids.length) throw new ApiError(400, 'invalid_request', 'Some source tickets do not exist.', { source_ticket_ids: 'contains unknown ids' });
    const ins = await m.ProductInsight.create({
      insight_id: newId('ins'), ...b, source_ticket_ids: ids, affected_store_ids: [...new Set((found as any[]).map(t => t.store_id))],
      first_seen_at: new Date(), last_seen_at: new Date(), created_by: actorOf(req.agent!),
    });
    if (ids.length) await m.SupportTicket.updateMany({ ticket_id: { $in: ids } }, { $addToSet: { 'related.insight_ids': ins.insight_id } });
    await audit(req, 'insight.created', { details: { insight_id: ins.insight_id, type: ins.type, tickets: ids.length } });
    res.status(201).json({ insight: await refreshInsight(ins.insight_id) });
  });

  op('get', '/insights/dashboard', 'insight.read', 'Product dashboard: top issues by module, top feature asks, vertical demand, upgrade opportunities, category mix, AI accuracy', async (req: AgentRequest, res: Response) => {
    const days = Math.min(365, Math.max(7, Number(req.query.days) || 90));
    const since = new Date(Date.now() - days * DAY);
    const [byModule, byCategory, verticals, upgrades, topFeatures, topInsights, feedback] = await Promise.all([
      m.SupportTicket.aggregate([{ $match: { createdAt: { $gte: since }, category: { $in: ['bug', 'template_issue', 'backup_recovery'] } } }, { $group: { _id: '$module', tickets: { $sum: 1 }, stores: { $addToSet: '$store_id' }, urgent: { $sum: { $cond: [{ $in: ['$severity', ['urgent', 'high']] }, 1, 0] } } } }, { $project: { tickets: 1, urgent: 1, stores: { $size: '$stores' } } }, { $sort: { tickets: -1 } }, { $limit: 15 }]),
      m.SupportTicket.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$category', tickets: { $sum: 1 } } }, { $sort: { tickets: -1 } }]),
      m.SupportTicket.aggregate([{ $match: { createdAt: { $gte: since }, category: 'vertical_package' } }, { $group: { _id: '$business_type', tickets: { $sum: 1 }, stores: { $addToSet: '$store_id' } } }, { $project: { tickets: 1, stores: { $size: '$stores' } } }, { $sort: { tickets: -1 } }]),
      m.SupportTicket.find({ createdAt: { $gte: since }, category: 'upgrade_opportunity' }).select('ticket_id number subject store_id plan status createdAt').sort({ createdAt: -1 }).limit(50).lean(),
      m.SupportTicket.aggregate([{ $match: { createdAt: { $gte: since }, category: 'feature_request' } }, { $group: { _id: '$module', tickets: { $sum: 1 }, stores: { $addToSet: '$store_id' } } }, { $project: { tickets: 1, stores: { $size: '$stores' } } }, { $sort: { tickets: -1 } }, { $limit: 15 }]),
      m.ProductInsight.find({ status: { $in: ['new', 'accepted', 'planned'] } }).sort({ count: -1 }).limit(15).lean(),
      m.AiFeedback.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$rating', n: { $sum: 1 } } }]),
    ]);
    const stores = new Map((await m.Store.find({ store_id: { $in: (upgrades as any[]).map(u => u.store_id) } }).select('store_id business_name software_id').lean()).map((s: any) => [s.store_id, s]));
    const fb = Object.fromEntries((feedback as any[]).map(f => [f._id, f.n]));
    const rated = Object.values(fb).reduce((s: number, n: any) => s + n, 0) as number;
    res.json({
      window_days: days, generated_at: new Date(),
      top_issues_by_module: byModule.map((x: any) => ({ module: x._id, tickets: x.tickets, stores: x.stores, high_or_urgent: x.urgent })),
      categories: byCategory.map((x: any) => ({ category: x._id, tickets: x.tickets })),
      vertical_demand: verticals.map((x: any) => ({ business_type: x._id || 'unknown', tickets: x.tickets, stores: x.stores })),
      feature_asks_by_module: topFeatures.map((x: any) => ({ module: x._id, tickets: x.tickets, stores: x.stores })),
      upgrade_opportunities: (upgrades as any[]).map(u => ({ ...u, business_name: stores.get(u.store_id)?.business_name || '', software_id: stores.get(u.store_id)?.software_id || '' })),
      top_insights: topInsights,
      ai_quality: { ratings: fb, rated, helpful_rate: rated ? Math.round(((fb.helpful || 0) / rated) * 100) : null },
    });
  });

  op('get', '/insights/clusters', 'insight.read', 'Suggested clusters of recent tickets not yet linked to an insight', async (req: AgentRequest, res: Response) => {
    const days = Math.min(180, Math.max(7, Number(req.query.days) || 60));
    const tickets = await m.SupportTicket.find({ createdAt: { $gte: new Date(Date.now() - days * DAY) }, 'related.insight_ids.0': { $exists: false } })
      .select('ticket_id number subject category module business_type plan store_id createdAt').sort({ createdAt: -1 }).limit(2000).lean();
    // Group by category + module, then merge subjects that share most of their words
    const groups = new Map<string, any[]>();
    for (const t of tickets as any[]) {
      const k = `${t.category}|${t.module}`;
      groups.set(k, [...(groups.get(k) || []), t]);
    }
    const clusters: any[] = [];
    for (const [key, list] of groups) {
      const [category, module] = key.split('|');
      const subclusters: { words: string[]; tickets: any[] }[] = [];
      for (const t of list) {
        const w = tokens(t.subject);
        const hit = subclusters.find(c => jaccard(c.words, w) >= 0.34);
        if (hit) { hit.tickets.push(t); hit.words = [...new Set([...hit.words, ...w])].slice(0, 40); } else subclusters.push({ words: w, tickets: [t] });
      }
      for (const c of subclusters.filter(x => x.tickets.length >= 2)) {
        const stores = new Set(c.tickets.map(t => t.store_id));
        clusters.push({
          category, module, suggested_type: CATEGORY_TO_INSIGHT[category] || 'bug', suggested_title: c.tickets[0].subject.slice(0, 120),
          tickets: c.tickets.length, stores: stores.size, business_types: [...new Set(c.tickets.map(t => t.business_type).filter(Boolean))],
          plans: [...new Set(c.tickets.map(t => t.plan).filter(Boolean))], ticket_ids: c.tickets.map(t => t.ticket_id).slice(0, 100),
          sample: c.tickets.slice(0, 5).map(t => ({ ticket_id: t.ticket_id, number: t.number, subject: t.subject })),
        });
      }
    }
    clusters.sort((a, b) => b.stores - a.stores || b.tickets - a.tickets);
    res.json({ window_days: days, clusters: clusters.slice(0, 50) });
  });

  op('get', '/insights/export', 'insight.read', 'Roadmap export (CSV) of insights with evidence counts', async (req: AgentRequest, res: Response) => {
    const rows = await m.ProductInsight.find().sort({ count: -1 }).limit(5000).lean();
    await audit(req, 'insight.exported', { details: { rows: rows.length } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="invyox-insights-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(toCsv(['insight_id', 'type', 'title', 'status', 'module', 'business_type', 'severity', 'count', 'stores', 'plan_impact', 'first_seen_at', 'last_seen_at', 'suggested_action', 'owner_visible_status'],
      rows.map((r: any) => ({ ...r, stores: (r.affected_store_ids || []).length }))));
  });

  op('get', '/insights/:id', 'insight.read', 'Insight with its source tickets (subjects only) and engineering links', async (req: AgentRequest, res: Response) => {
    const ins: any = await m.ProductInsight.findOne({ insight_id: String(req.params.id) }).lean();
    if (!ins) throw new ApiError(404, 'not_found', 'Insight not found.');
    const tickets = await m.SupportTicket.find({ ticket_id: { $in: ins.source_ticket_ids } }).select('ticket_id number subject status category store_id business_type plan createdAt').lean();
    const stores = new Map((await m.Store.find({ store_id: { $in: ins.affected_store_ids } }).select('store_id business_name software_id').lean()).map((s: any) => [s.store_id, s]));
    const issues = await m.EngineeringIssue.find({ $or: [{ insight_ids: ins.insight_id }, { issue_id: { $in: ins.engineering_issue_ids || [] } }] }).select('issue_id number title status').lean();
    res.json({
      insight: ins,
      tickets: (tickets as any[]).map(t => ({ ...t, business_name: stores.get(t.store_id)?.business_name || '', software_id: stores.get(t.store_id)?.software_id || '' })),
      unavailable_ticket_ids: ins.source_ticket_ids.filter((id: string) => !(tickets as any[]).some(t => t.ticket_id === id)),
      engineering_issues: issues,
    });
  });

  op('patch', '/insights/:id', 'insight.manage', 'Update an insight (status, summary, owner-visible status; version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, insightSpec, { partial: true, allow: ['version'] });
    delete b.source_ticket_ids;
    const ins = await m.ProductInsight.findOneAndUpdate({ insight_id: String(req.params.id), version }, { $set: b, $inc: { version: 1 } }, { new: true });
    if (!ins) {
      if (await m.ProductInsight.exists({ insight_id: String(req.params.id) })) throw new ApiError(409, 'version_conflict', 'Changed by someone else. Reload.');
      throw new ApiError(404, 'not_found', 'Insight not found.');
    }
    await audit(req, 'insight.updated', { details: { insight_id: ins.insight_id, changes: b } });
    res.json({ insight: ins });
  });

  op('post', '/tickets/:id/insight', 'insight.manage', 'Link a ticket to an insight, or convert it into a new one', async (req: AgentRequest, res: Response) => {
    const t: any = await m.SupportTicket.findOne({ ticket_id: String(req.params.id), ...ticketScope(req.agent!) }).select('ticket_id store_id subject category module business_type severity').lean();
    if (!t) throw new ApiError(404, 'not_found', 'Ticket not found.');
    let insight_id = str(req.body?.insight_id, 80);
    if (!insight_id) {
      const c = parseBody(req.body?.create || {}, { type: { type: 'enum', values: INSIGHT_TYPES }, title: { type: 'string', max: 140 }, summary: { type: 'text', max: 4000 } });
      const ins = await m.ProductInsight.create({
        insight_id: newId('ins'), type: c.type || CATEGORY_TO_INSIGHT[t.category] || 'bug', title: c.title || t.subject.slice(0, 140), summary: c.summary || '',
        module: t.module, business_type: t.business_type, severity: t.severity, source_ticket_ids: [t.ticket_id], affected_store_ids: [t.store_id],
        first_seen_at: new Date(), last_seen_at: new Date(), created_by: actorOf(req.agent!),
      });
      insight_id = ins.insight_id;
      await audit(req, 'insight.created', { ticket_id: t.ticket_id, store_id: t.store_id, details: { insight_id, from_ticket: true } });
    } else {
      const r = await m.ProductInsight.updateOne({ insight_id }, { $addToSet: { source_ticket_ids: t.ticket_id, affected_store_ids: t.store_id }, $set: { last_seen_at: new Date() } });
      if (!r.matchedCount) throw new ApiError(404, 'not_found', 'Insight not found.');
      await audit(req, 'insight.ticket_linked', { ticket_id: t.ticket_id, store_id: t.store_id, details: { insight_id } });
    }
    await m.SupportTicket.updateOne({ ticket_id: t.ticket_id }, { $addToSet: { 'related.insight_ids': insight_id } });
    res.json({ insight: await refreshInsight(insight_id) });
  });

  // ───────────── engineering issues ─────────────

  const issueSpec = {
    title: { type: 'string', max: 160, required: true }, summary: { type: 'text', max: 8000 }, module: { type: 'string', max: 40 },
    internal_severity: { type: 'enum', values: ['s1', 's2', 's3', 's4'] }, customer_urgency: { type: 'enum', values: SEVERITIES },
    status: { type: 'enum', values: ['new', 'triaged', 'in_progress', 'fixed', 'verified', 'wont_fix', 'duplicate'] },
    reproducible: { type: 'enum', values: ['yes', 'no', 'unknown'] }, repro_steps: { type: 'text', max: 8000 }, expected: { type: 'text', max: 2000 }, actual: { type: 'text', max: 2000 },
    impacted_versions: { type: 'strings', max: 20, maxItems: 30 }, fixed_in_version: { type: 'string', max: 20 },
    ticket_ids: { type: 'strings', max: 80, maxItems: 200 }, diagnostic_bundle_ids: { type: 'strings', max: 80, maxItems: 50 }, command_ids: { type: 'strings', max: 80, maxItems: 50 },
    insight_ids: { type: 'strings', max: 80, maxItems: 50 }, release_ids: { type: 'strings', max: 80, maxItems: 20 },
    external_links: { type: 'list', maxItems: 10, item: { label: { type: 'string', max: 60 }, url: { type: 'url', required: true } } },
    owner_visible_summary: { type: 'string', max: 500 },
    verification: { type: 'list', maxItems: 20, item: { item: { type: 'string', max: 200, required: true }, done: { type: 'boolean' } } },
    assignee_id: { type: 'string', max: 40 },
  } as any;

  const resolveIssueLinks = async (b: any) => {
    if (b.ticket_ids?.length) {
      const tickets = await m.SupportTicket.find({ ticket_id: { $in: b.ticket_ids } }).select('ticket_id store_id app_version').lean();
      if (tickets.length !== b.ticket_ids.length) throw new ApiError(400, 'invalid_request', 'Some tickets do not exist.', { ticket_ids: 'contains unknown ids' });
      b.store_ids = [...new Set((tickets as any[]).map(t => t.store_id))];
      if (!b.impacted_versions?.length) b.impacted_versions = [...new Set((tickets as any[]).map(t => t.app_version).filter(Boolean))];
    }
    if (b.assignee_id !== undefined) {
      const ag: any = b.assignee_id && /^[a-f0-9]{24}$/.test(b.assignee_id) ? await m.ConsoleAgent.findById(b.assignee_id).select('name').lean() : null;
      b.assignee = ag ? { id: b.assignee_id, name: ag.name } : { id: null, name: '' };
      delete b.assignee_id;
    }
    return b;
  };

  op('get', '/engineering', 'engineering.read', 'Engineering issues (filters: status, module, internal_severity, q)', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    for (const k of ['status', 'module', 'internal_severity']) if (req.query[k]) f[k] = str(req.query[k], 40);
    if (req.query.ticket_id) f.ticket_ids = str(req.query.ticket_id, 80);
    if (req.query.q) f.title = { $regex: escapeRegex(str(req.query.q, 80)), $options: 'i' };
    const page = await paginate(m.EngineeringIssue, f, { secret: ctx.jwtSecret, query: req.query, sortable: ['updatedAt', 'createdAt', 'number'], defaultSort: '-updatedAt' });
    res.json({ issues: page.items, next_cursor: page.next_cursor });
  });

  op('post', '/engineering', 'engineering.manage', 'Open an engineering issue from tickets, diagnostics and commands', async (req: AgentRequest, res: Response) => {
    const b = await resolveIssueLinks(parseBody(req.body, issueSpec));
    if (b.verification) b.verification = b.verification.map((v: any) => ({ item: v.item, done: false }));
    const issue = await m.EngineeringIssue.create({ issue_id: newId('eng'), number: await nextNumber(m, 'engineering'), ...b, created_by: actorOf(req.agent!) });
    if (issue.ticket_ids.length) await m.SupportTicket.updateMany({ ticket_id: { $in: issue.ticket_ids } }, { $addToSet: { 'related.engineering_issue_ids': issue.issue_id } });
    if (issue.insight_ids.length) await m.ProductInsight.updateMany({ insight_id: { $in: issue.insight_ids } }, { $addToSet: { engineering_issue_ids: issue.issue_id } });
    await audit(req, 'engineering.created', { details: { issue_id: issue.issue_id, number: issue.number, tickets: issue.ticket_ids.length } });
    res.status(201).json({ issue });
  });

  op('get', '/engineering/:id', 'engineering.read', 'Engineering issue with linked tickets, reports and commands', async (req: AgentRequest, res: Response) => {
    const issue: any = await m.EngineeringIssue.findOne({ issue_id: String(req.params.id) }).lean();
    if (!issue) throw new ApiError(404, 'not_found', 'Engineering issue not found.');
    const [tickets, diagnostics, commands] = await Promise.all([
      m.SupportTicket.find({ ticket_id: { $in: issue.ticket_ids } }).select('ticket_id number subject status severity store_id app_version').lean(),
      req.agent!.perms.has('diagnostics.read') ? m.DiagnosticBundle.find({ bundle_id: { $in: issue.diagnostic_bundle_ids } }).select('-data').lean() : [],
      req.agent!.perms.has('command.read') ? m.RemoteCommand.find({ command_id: { $in: issue.command_ids } }).select('command_id type status failure createdAt').lean() : [],
    ]);
    res.json({ issue, tickets, diagnostics, commands, unavailable: { diagnostics: issue.diagnostic_bundle_ids.length - (diagnostics as any[]).length } });
  });

  op('patch', '/engineering/:id', 'engineering.manage', 'Update an engineering issue (status, links, verification checklist; version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = await resolveIssueLinks(parseBody(req.body, { ...issueSpec, title: { type: 'string', max: 160 } }, { partial: true, allow: ['version'] }));
    if (b.verification) {
      const prior: any = await m.EngineeringIssue.findOne({ issue_id: String(req.params.id) }).select('verification').lean();
      b.verification = b.verification.map((v: any) => {
        const was = prior?.verification?.find((p: any) => p.item === v.item);
        return v.done ? { item: v.item, done: true, done_by: was?.done ? was.done_by : { id: req.agent!.id, name: req.agent!.name }, done_at: was?.done ? was.done_at : new Date() } : { item: v.item, done: false };
      });
    }
    if (b.status === 'verified') {
      const cur: any = await m.EngineeringIssue.findOne({ issue_id: String(req.params.id) }).select('verification').lean();
      const list = b.verification || cur?.verification || [];
      if (list.some((v: any) => !v.done)) throw new ApiError(409, 'checklist_incomplete', 'Tick every item on the fix-verification checklist before marking it verified.');
    }
    const issue = await m.EngineeringIssue.findOneAndUpdate({ issue_id: String(req.params.id), version }, { $set: b, $inc: { version: 1 } }, { new: true });
    if (!issue) {
      if (await m.EngineeringIssue.exists({ issue_id: String(req.params.id) })) throw new ApiError(409, 'version_conflict', 'Changed by someone else. Reload.');
      throw new ApiError(404, 'not_found', 'Engineering issue not found.');
    }
    if (b.ticket_ids?.length) await m.SupportTicket.updateMany({ ticket_id: { $in: b.ticket_ids } }, { $addToSet: { 'related.engineering_issue_ids': issue.issue_id } });
    await audit(req, 'engineering.updated', { details: { issue_id: issue.issue_id, changes: Object.keys(b) , status: b.status } });
    res.json({ issue });
  });

  // ───────────── knowledge base ─────────────

  const articleSpec = {
    title: { type: 'string', max: 160, required: true }, body: { type: 'text', max: 30_000, required: true },
    audience: { type: 'enum', values: ['internal', 'owner', 'runbook'] }, status: { type: 'enum', values: ['draft', 'published'] },
    module: { type: 'string', max: 40 }, categories: { type: 'strings', max: 40, maxItems: 10 }, tags: { type: 'strings', max: 30, maxItems: 20 },
    slug: { type: 'string', max: 80, pattern: /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/ },
  } as any;
  const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'article';

  op('get', '/kb', 'kb.read', 'Knowledge base (filters: audience, status, module, q)', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    for (const k of ['audience', 'status', 'module']) if (req.query[k]) f[k] = str(req.query[k], 40);
    if (req.query.q) {
      const q = escapeRegex(str(req.query.q, 80));
      f.$or = [{ title: { $regex: q, $options: 'i' } }, { tags: { $regex: q, $options: 'i' } }, { body: { $regex: q, $options: 'i' } }];
    }
    res.json({ articles: await m.KbArticle.find(f).select('-body').sort({ updatedAt: -1 }).limit(200).lean() });
  });

  op('post', '/kb', 'kb.manage', 'Write a knowledge-base article, owner help article or runbook', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, articleSpec);
    let slug = b.slug || slugify(b.title);
    if (await m.KbArticle.exists({ slug })) slug = `${slug}-${Date.now().toString(36)}`;
    const a = await m.KbArticle.create({ article_id: newId('kb'), ...b, slug, created_by: actorOf(req.agent!), updated_by: actorOf(req.agent!) });
    await audit(req, 'kb.created', { details: { article_id: a.article_id, audience: a.audience } });
    res.status(201).json({ article: a });
  });

  op('get', '/kb/:id', 'kb.read', 'One article', async (req: AgentRequest, res: Response) => {
    const a = await m.KbArticle.findOne({ $or: [{ article_id: String(req.params.id) }, { slug: String(req.params.id) }] }).lean();
    if (!a) throw new ApiError(404, 'not_found', 'Article not found.');
    res.json({ article: a });
  });

  op('patch', '/kb/:id', 'kb.manage', 'Edit an article (version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, { ...articleSpec, title: { type: 'string', max: 160 }, body: { type: 'text', max: 30_000 } }, { partial: true, allow: ['version'] });
    const a = await m.KbArticle.findOneAndUpdate({ article_id: String(req.params.id), version }, { $set: { ...b, updated_by: actorOf(req.agent!) }, $inc: { version: 1 } }, { new: true });
    if (!a) {
      if (await m.KbArticle.exists({ article_id: String(req.params.id) })) throw new ApiError(409, 'version_conflict', 'Changed by someone else. Reload.');
      throw new ApiError(404, 'not_found', 'Article not found.');
    }
    await audit(req, 'kb.updated', { details: { article_id: a.article_id, changes: Object.keys(b) } });
    res.json({ article: a });
  });

  op('post', '/kb/:id/feedback', 'kb.read', 'Was this article helpful?', async (req: AgentRequest, res: Response) => {
    const helpful = req.body?.helpful === true;
    const r = await m.KbArticle.updateOne({ article_id: String(req.params.id) }, { $inc: helpful ? { helpful: 1 } : { unhelpful: 1 } });
    if (!r.matchedCount) throw new ApiError(404, 'not_found', 'Article not found.');
    res.json({ ok: true });
  });

  // ───────────── copilot ─────────────

  op('get', '/tickets/:id/copilot', 'ticket.read', 'Copilot for a ticket: summary, KB-cited reply drafts, next best actions, duplicates, diagnostic explanation', async (req: AgentRequest, res: Response) => {
    const t: any = await m.SupportTicket.findOne({ ticket_id: String(req.params.id), ...ticketScope(req.agent!) }).lean();
    if (!t) throw new ApiError(404, 'not_found', 'Ticket not found.');
    const store: any = await m.Store.findOne({ store_id: t.store_id }).select('business_name').lean();
    const [articles, diagnostics, sameStore, similar, insights, issues] = await Promise.all([
      m.KbArticle.find({ status: 'published' }).limit(500).lean(),
      req.agent!.perms.has('diagnostics.read') ? m.DiagnosticBundle.find({ $or: [{ ticket_id: t.ticket_id }, { store_id: t.store_id, createdAt: { $gte: new Date(Date.now() - 7 * DAY) } }] }).sort({ createdAt: -1 }).limit(3).lean() : [],
      m.SupportTicket.find({ store_id: t.store_id, ticket_id: { $ne: t.ticket_id }, createdAt: { $gte: new Date(Date.now() - 30 * DAY) } }).select('ticket_id number subject status category module').limit(50).lean(),
      m.SupportTicket.find({ ticket_id: { $ne: t.ticket_id }, category: t.category, module: t.module, status: { $nin: ['closed'] }, createdAt: { $gte: new Date(Date.now() - 30 * DAY) } }).select('ticket_id number subject status store_id').limit(200).lean(),
      m.ProductInsight.find({ source_ticket_ids: t.ticket_id }).select('insight_id').lean(),
      m.EngineeringIssue.find({ ticket_ids: t.ticket_id }).select('issue_id').lean(),
    ]);
    const w = tokens(t.subject);
    const duplicates = [
      ...(sameStore as any[]).filter(x => x.category === t.category && x.module === t.module).map(x => ({ ...x, reason: 'same store, same category and module' })),
      ...(similar as any[]).filter(x => x.store_id !== t.store_id && jaccard(tokens(x.subject), w) >= 0.4).map(x => ({ ...x, reason: 'similar subject at another store' })),
    ].slice(0, 10);
    const ranked = rankArticles(t, articles);
    res.json({
      summary: summarize({ ...t, business_name: store?.business_name }),
      suggested_replies: suggestReplies(t, ranked),
      related_articles: ranked.map(r => ({ article_id: r.article.article_id, title: r.article.title, audience: r.article.audience, score: r.score })),
      next_best_actions: nextBestActions(t, { hasDiagnostics: (diagnostics as any[]).length > 0, hasInsight: insights.length > 0, hasIssue: issues.length > 0, slaState: slaStateOf(t), commands: [] }),
      duplicates,
      diagnostics: (diagnostics as any[]).map(d => ({ bundle_id: d.bundle_id, kind: d.kind, created_at: d.createdAt, explanation: explainDiagnostic(d) })),
      feature_request: t.category === 'feature_request' ? { title: t.subject.slice(0, 120), module: t.module, business_type: t.business_type } : null,
      ai_first_reply: (t.messages || []).find((m2: any) => m2.author?.kind === 'ai') ? { category: t.category, severity: t.severity } : null,
    });
  });

  op('post', '/tickets/:id/ai-feedback', 'ticket.reply', 'Rate the AI classification/first reply on a ticket (trains classifier quality reports)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, {
      rating: { type: 'enum', values: ['helpful', 'unhelpful', 'wrong_category', 'wrong_severity'], required: true },
      correct_category: { type: 'enum', values: TICKET_CATEGORIES }, correct_severity: { type: 'enum', values: SEVERITIES }, note: { type: 'string', max: 500 },
    });
    const t: any = await m.SupportTicket.findOne({ ticket_id: String(req.params.id), ...ticketScope(req.agent!) }).select('ticket_id category severity store_id').lean();
    if (!t) throw new ApiError(404, 'not_found', 'Ticket not found.');
    const fb = await m.AiFeedback.create({ ticket_id: t.ticket_id, ...b, ai_category: t.category, ai_severity: t.severity, by: actorOf(req.agent!) });
    await audit(req, 'ai.feedback', { ticket_id: t.ticket_id, store_id: t.store_id, details: { rating: b.rating } });
    res.status(201).json({ feedback: fb });
  });

  return router;
}
