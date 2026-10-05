import crypto from 'crypto';
import { Response, NextFunction } from 'express';
import { CloudContext } from '../context';
import { newId, newToken, sha256 } from '../signing';
import { normalizeSoftwareId } from '../protocol';
import { ApiError, Spec, asyncRouter, escapeRegex, paginate, parseBody, requireVersion, str, toCsv } from '../http';
import { Agent, AgentRequest, Registry, actorOf, auditFor, idempotent } from '../console-kit';
import { normalizeRole, permissionsFor } from '../permissions';
import { LIFECYCLES } from '../models-crm';
import { accessibleAccountIds, accountScope, canSeeAccount, contactView, loadAccount, maskEmail, maskPhone, ticketScope } from '../crm/policy';
import { computeHealth } from '../crm/health';
import { ONBOARDING_TEMPLATE, ensureAccountForStore, newOnboardingItems, reconcile, runScheduledAutomation } from '../crm/events';
import { PROVIDERS } from '../crm/integrations';
import { CLOSED_STATUSES, slaStateOf } from '../sla';

/**
 * CRM inside the InvyoX console (/v1/console/crm/*). InvyoX's customers are the businesses using
 * InVenTO; their own retail customers, bills and stock never come here.
 *
 * Contract for every route: authenticated console identity, a declared permission, object access
 * enforced in the query (records you may not see are 404), explicit writable fields (unknown fields and
 * Mongo operators are rejected), bounded cursor lists, `version` on PATCH (409 on conflict), and an
 * optional Idempotency-Key on create / convert / transition / sync.
 *
 * Never: issuing or changing a licence because a deal was won, granting remote access through a CRM role,
 * or sending outreach. Plan changes use the existing plan-code flow.
 */

const DAY = 86_400_000;
const CURRENCY = /^[A-Z]{3}$/;
const TAG = /^[a-z0-9][a-z0-9_-]{0,29}$/;
const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

const norm = {
  email: (e: string) => String(e || '').trim().toLowerCase(),
  phone: (p: string) => String(p || '').replace(/\D/g, '').slice(-10),
};

export const DEFAULT_PIPELINE = {
  name: 'Sales',
  stages: [
    { stage_id: 'qualification', name: 'Qualification', order: 1, terminal: null },
    { stage_id: 'demonstration', name: 'Demonstration', order: 2, terminal: null },
    { stage_id: 'proposal', name: 'Proposal', order: 3, terminal: null },
    { stage_id: 'negotiation', name: 'Negotiation', order: 4, terminal: null },
    { stage_id: 'won', name: 'Won', order: 5, terminal: 'won' },
    { stage_id: 'lost', name: 'Lost', order: 6, terminal: 'lost' },
  ],
};

export const ensureDefaultPipeline = async (ctx: CloudContext) => {
  await ctx.m.CrmPipeline.updateOne(
    { is_default: true },
    { $setOnInsert: { pipeline_id: 'pl_default000', name: DEFAULT_PIPELINE.name, stages: DEFAULT_PIPELINE.stages, transition_policy: 'any', created_by: { kind: 'system', name: 'InvyoX' } } },
    { upsert: true },
  ).catch((err: any) => { if (err?.code !== 11000) throw err; });
};

/** Optimistic-concurrency update: 409 when the version moved, 404 when the record is not visible. */
const versioned = async (model: any, filter: Record<string, any>, version: number, update: Record<string, any>, label: string) => {
  const doc = await model.findOneAndUpdate({ ...filter, version }, { ...update, $inc: { ...(update.$inc || {}), version: 1 } }, { new: true });
  if (doc) return doc;
  const current: any = await model.findOne(filter).select('version').lean();
  if (current) throw new ApiError(409, 'version_conflict', `This ${label} was changed by someone else (now version ${current.version}). Reload and try again.`);
  throw new ApiError(404, 'not_found', `${label[0].toUpperCase()}${label.slice(1)} not found.`);
};

export default function crmRoutes(ctx: CloudContext, registry: Registry) {
  const { m } = ctx;
  const router = asyncRouter();
  const { op } = registry.on(router, '/crm');
  const audit = auditFor(ctx);

  router.use((_req: AgentRequest, _res: Response, next: NextFunction) => {
    if (!ctx.features.crm) throw new ApiError(503, 'feature_disabled', 'CRM is switched off on this InvyoX Cloud (CRM_ENABLED=false). Data is kept.');
    next();
  });

  const and = (...parts: Record<string, any>[]) => {
    const p = parts.filter(x => x && Object.keys(x).length);
    return p.length ? { $and: p } : {};
  };

  const agentName = async (id: string) => {
    if (!id) return '';
    const a: any = /^[a-f0-9]{24}$/.test(id) ? await m.ConsoleAgent.findById(id).select('name is_active').lean() : null;
    if (!a?.is_active) throw new ApiError(400, 'invalid_request', 'That console agent does not exist or is disabled.', { owner_id: 'is invalid' });
    return a.name as string;
  };

  const accessibleFilter = async (a: Agent, extra: Record<string, any>[] = []) => {
    const ids = await accessibleAccountIds(ctx, a);
    return ids === null ? {} : { $or: [{ account_id: { $in: ids } }, ...extra] };
  };

  // ───────────── accounts ─────────────

  const accountView = (x: any, a: Agent) => ({
    account_id: x.account_id, name: x.name, lifecycle: x.lifecycle, business_type: x.business_type, city: x.city, state: x.state,
    account_owner_id: x.account_owner_id, account_owner_name: x.account_owner_name, team_id: x.team_id, source: x.source, tags: x.tags,
    trial_ends_at: x.trial_ends_at || null, last_contact_at: x.last_contact_at || null,
    health: x.health?.computed_at ? { score: x.health.score, computed_at: x.health.computed_at } : null,
    archived: x.archived, archived_reason: x.archived_reason || '', version: x.version, created_at: x.createdAt, updated_at: x.updatedAt,
    ...(a.perms.has('account.update') ? { lifecycle_history: x.lifecycle_history } : {}),
  });

  const accountSpec: Spec = {
    name: { type: 'string', max: 120, required: true }, lifecycle: { type: 'enum', values: LIFECYCLES }, business_type: { type: 'string', max: 40 },
    city: { type: 'string', max: 60 }, state: { type: 'string', max: 60 }, account_owner_id: { type: 'string', max: 40 }, team_id: { type: 'string', max: 60 },
    source: { type: 'string', max: 60 }, tags: { type: 'strings', max: 30, maxItems: 20, pattern: TAG }, trial_ends_at: { type: 'date', nullable: true },
  };

  op('get', '/accounts', 'account.read', 'Accounts you can see (filters: lifecycle, owner_id=me, team_id, tag, business_type, q, archived; cursor)', async (req: AgentRequest, res: Response) => {
    const q: any = req.query;
    const f: any = { archived: q.archived === 'true' };
    if (q.lifecycle) f.lifecycle = str(q.lifecycle, 20);
    if (q.owner_id) f.account_owner_id = q.owner_id === 'me' ? req.agent!.id : str(q.owner_id, 40);
    if (q.team_id) f.team_id = str(q.team_id, 60);
    if (q.tag) f.tags = str(q.tag, 30);
    if (q.business_type) f.business_type = str(q.business_type, 40);
    if (q.q) f.name_lc = { $regex: escapeRegex(str(q.q, 80).toLowerCase()) };
    if (q.health_below) f['health.score'] = { $lt: Number(q.health_below) || 40 };
    const page = await paginate(m.CrmAccount, and(f, accountScope(req.agent!)), { secret: ctx.jwtSecret, query: q, sortable: ['updatedAt', 'createdAt', 'name_lc', 'last_contact_at'], defaultSort: '-updatedAt' });
    const links = await m.CrmStoreLink.aggregate([{ $match: { account_id: { $in: page.items.map((x: any) => x.account_id) } } }, { $group: { _id: '$account_id', stores: { $sum: 1 } } }]);
    const counts = new Map(links.map((l: any) => [l._id, l.stores]));
    res.json({ items: page.items.map((x: any) => ({ ...accountView(x, req.agent!), stores: counts.get(x.account_id) || 0 })), next_cursor: page.next_cursor });
  });

  op('post', '/accounts', 'account.create', 'Create an account (prospects need no installation)', async (req: AgentRequest, res: Response) => {
    await idempotent(ctx, req, res, 'account.create', async () => {
      const b = parseBody(req.body, accountSpec);
      const owner_id = b.account_owner_id ?? req.agent!.id;
      const owner_name = await agentName(owner_id);
      if (b.team_id && !(await m.SupportTeam.exists({ team_id: b.team_id }))) throw new ApiError(400, 'invalid_request', 'That team does not exist.', { team_id: 'is invalid' });
      const lifecycle = b.lifecycle || 'prospect';
      const dupes = await m.CrmAccount.find({ name_lc: b.name.toLowerCase(), ...accountScope(req.agent!) }).select('account_id name').limit(5).lean();
      const acc = await m.CrmAccount.create({
        account_id: newId('acc'), ...b, name_lc: b.name.toLowerCase(), lifecycle, account_owner_id: owner_id, account_owner_name: owner_name,
        created_by: actorOf(req.agent!), updated_by: actorOf(req.agent!), lifecycle_history: [{ from: '', to: lifecycle, reason: 'Created', at: new Date(), by: actorOf(req.agent!) }],
      });
      await audit(req, 'crm.account_created', { details: { account_id: acc.account_id } });
      return { status: 201, body: { account: accountView(acc.toJSON(), req.agent!), possible_duplicates: dupes } };
    });
  });

  op('post', '/accounts/backfill', 'account.link_store', 'Map existing stores to accounts: dry run (default) or apply; resumable with `after`', async (req: AgentRequest, res: Response) => {
    if (!req.agent!.perms.has('account.read_all')) throw new ApiError(403, 'forbidden', 'Backfill needs access to every account.');
    const dry = req.body?.dry_run !== false;
    const after = str(req.body?.after, 80);
    const limit = Math.min(500, Math.max(1, Number(req.body?.limit) || 200));
    const stores = await m.Store.find({ ...(after ? { store_id: { $gt: after } } : {}) }).sort({ store_id: 1 }).limit(limit).select('store_id software_id business_name status').lean();
    const linked = new Set((await m.CrmStoreLink.find({ store_id: { $in: stores.map((s: any) => s.store_id) } }).select('store_id').lean()).map((l: any) => l.store_id));
    const report: any[] = [];
    let created = 0;
    for (const s of stores as any[]) {
      if (linked.has(s.store_id)) { report.push({ store_id: s.store_id, software_id: s.software_id, action: 'already_linked' }); continue; }
      // Exact (case-insensitive) name matches are listed for human review — never auto-merged
      const sameName = s.business_name ? await m.CrmAccount.find({ name_lc: String(s.business_name).toLowerCase(), archived: false }).select('account_id name').limit(3).lean() : [];
      if (sameName.length) { report.push({ store_id: s.store_id, software_id: s.software_id, business_name: s.business_name, action: 'review', candidates: sameName }); continue; }
      if (s.status === 'issued') { report.push({ store_id: s.store_id, software_id: s.software_id, action: 'skip_not_activated' }); continue; }
      if (!dry) { await ensureAccountForStore(ctx, s.store_id, true); created++; }
      report.push({ store_id: s.store_id, software_id: s.software_id, business_name: s.business_name, action: dry ? 'would_create_account' : 'created_account' });
    }
    if (!dry) await audit(req, 'crm.backfill_applied', { details: { processed: stores.length, created } });
    res.json({
      dry_run: dry, processed: stores.length, next_after: stores.length === limit ? (stores[stores.length - 1] as any).store_id : null,
      summary: report.reduce((s: any, r) => ({ ...s, [r.action]: (s[r.action] || 0) + 1 }), {}), report,
    });
  });

  op('get', '/accounts/:id', 'account.read', 'Account workspace: profile, stores, contacts, tickets, tasks, deals, onboarding, renewals, health', async (req: AgentRequest, res: Response) => {
    const a = req.agent!;
    const acc: any = (await loadAccount(ctx, a, String(req.params.id))).toJSON();
    const links = await m.CrmStoreLink.find({ account_id: acc.account_id }).lean();
    const storeIds = links.map((l: any) => l.store_id);
    const fresh = acc.health?.computed_at && Date.now() - new Date(acc.health.computed_at).getTime() < 15 * 60_000;
    const [stores, contacts, tickets, tasks, deals, onboarding, renewals, health] = await Promise.all([
      m.Store.find({ store_id: { $in: storeIds } }).select('store_id software_id business_name status plan app_version last_seen_at city').lean(),
      m.CrmContact.find({ account_id: acc.account_id, archived: false }).sort({ is_primary: -1, name: 1 }).limit(100).lean(),
      a.perms.has('ticket.read') && storeIds.length ? m.SupportTicket.find({ store_id: { $in: storeIds }, status: { $nin: CLOSED_STATUSES } }).select('ticket_id number subject status severity assignee last_activity_at first_response_due_at resolution_due_at first_response_at createdAt').sort({ last_activity_at: -1 }).limit(50).lean() : [],
      a.perms.has('task.read') ? m.CrmTask.find({ account_id: acc.account_id, archived: false, status: { $in: ['pending', 'in_progress'] } }).sort({ due_at: 1 }).limit(50).lean() : [],
      a.perms.has('deal.read') ? m.CrmDeal.find({ account_id: acc.account_id, archived: false }).sort({ updatedAt: -1 }).limit(50).lean() : [],
      a.perms.has('onboarding.read') ? m.CrmOnboarding.find({ account_id: acc.account_id, archived: false }).sort({ createdAt: -1 }).limit(10).lean() : [],
      a.perms.has('renewal.read') ? m.CrmRenewal.find({ account_id: acc.account_id, archived: false }).sort({ due_at: 1 }).limit(20).lean() : [],
      fresh ? Promise.resolve({ score: acc.health.score, factors: acc.health.factors, computed_at: acc.health.computed_at, override: acc.health.override?.score !== undefined ? acc.health.override : undefined }) : computeHealth(ctx, acc.account_id),
    ]);
    res.json({
      account: accountView(acc, a), health,
      stores: (stores as any[]).map(s => ({ ...s, online: Boolean(s.last_seen_at && Date.now() - new Date(s.last_seen_at).getTime() < ctx.heartbeatIntervalS * 3000) })),
      contacts: (contacts as any[]).map(c => contactView(c, a)),
      open_tickets: (tickets as any[]).map(t => ({ ...t, sla_state: slaStateOf(t) })), tasks, deals, onboarding, renewals,
    });
  });

  op('patch', '/accounts/:id', 'account.update', 'Update an account (version required; lifecycle changes need lifecycle_reason)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, {
      ...accountSpec, name: { type: 'string', max: 120 }, lifecycle_reason: { type: 'string', max: 300 },
      health_override: { type: 'object', fields: { score: { type: 'int', min: 0, max: 100, required: true }, reason: { type: 'string', max: 300, required: true }, until: { type: 'date' } } },
    }, { partial: true, allow: ['version'] });
    const acc: any = await loadAccount(ctx, req.agent!, String(req.params.id));
    const set: any = { ...b, updated_by: actorOf(req.agent!) };
    delete set.lifecycle_reason; delete set.health_override;
    const update: any = { $set: set };
    if (b.name) set.name_lc = b.name.toLowerCase();
    if (b.account_owner_id !== undefined) set.account_owner_name = await agentName(b.account_owner_id);
    if (b.trial_ends_at === null) { delete set.trial_ends_at; update.$unset = { trial_ends_at: 1 }; }
    if (b.lifecycle && b.lifecycle !== acc.lifecycle) {
      if (!b.lifecycle_reason) throw new ApiError(400, 'invalid_request', 'Say why the lifecycle stage is changing.', { lifecycle_reason: 'is required' });
      update.$push = { lifecycle_history: { from: acc.lifecycle, to: b.lifecycle, reason: b.lifecycle_reason, at: new Date(), by: actorOf(req.agent!) } };
    }
    if (b.health_override) set['health.override'] = { ...b.health_override, by: actorOf(req.agent!) };
    const doc = await versioned(m.CrmAccount, { account_id: acc.account_id }, version, update, 'account');
    await audit(req, 'crm.account_updated', { details: { account_id: acc.account_id, changes: Object.keys(b) } });
    if (b.health_override) await computeHealth(ctx, acc.account_id);
    res.json({ account: accountView(doc.toJSON(), req.agent!) });
  });

  op('post', '/accounts/:id/archive', 'account.archive', 'Archive an account (reason required; references are kept)', async (req: AgentRequest, res: Response) => {
    const reason = str(req.body?.reason, 300);
    if (!reason) throw new ApiError(400, 'invalid_request', 'Give a reason for archiving.', { reason: 'is required' });
    const acc: any = await loadAccount(ctx, req.agent!, String(req.params.id));
    await m.CrmAccount.updateOne({ account_id: acc.account_id }, { $set: { archived: true, archived_at: new Date(), archived_reason: reason, updated_by: actorOf(req.agent!) }, $inc: { version: 1 } });
    await audit(req, 'crm.account_archived', { details: { account_id: acc.account_id, reason } });
    res.json({ ok: true });
  });

  op('post', '/accounts/:id/store-links', 'account.link_store', 'Link an installation to this account (moving it from another account is privileged and recorded)', async (req: AgentRequest, res: Response) => {
    const acc: any = await loadAccount(ctx, req.agent!, String(req.params.id));
    const ref = str(req.body?.store_id, 80);
    const reason = str(req.body?.reason, 300);
    const st: any = await m.Store.findOne({ $or: [{ store_id: ref }, { software_id: normalizeSoftwareId(ref) }] }).select('store_id software_id').lean();
    if (!st) throw new ApiError(400, 'invalid_request', 'Store not found.', { store_id: 'is invalid' });
    const existing: any = await m.CrmStoreLink.findOne({ store_id: st.store_id }).lean();
    if (existing?.account_id === acc.account_id) { res.json({ link: existing, unchanged: true }); return; }
    if (existing) {
      if (!req.agent!.perms.has('account.read_all')) throw new ApiError(403, 'forbidden', 'Moving a store between accounts needs a support lead or admin.');
      if (!reason) throw new ApiError(400, 'invalid_request', 'Give a reason for moving this store to another account.', { reason: 'is required' });
      await m.CrmStoreLink.updateOne({ store_id: st.store_id }, {
        $set: { account_id: acc.account_id, linked_by: actorOf(req.agent!), linked_at: new Date() },
        $push: { history: { account_id: existing.account_id, linked_by: existing.linked_by, linked_at: existing.linked_at, unlinked_at: new Date(), reason } },
      });
    } else {
      await m.CrmStoreLink.create({ store_id: st.store_id, account_id: acc.account_id, linked_by: actorOf(req.agent!), linked_at: new Date() });
    }
    await m.SupportTicket.updateMany({ store_id: st.store_id }, { $set: { account_id: acc.account_id } });
    await m.CrmActivity.create({
      activity_id: newId('act'), account_id: acc.account_id, store_id: st.store_id, kind: 'system', occurred_at: new Date(), actor: actorOf(req.agent!),
      summary: existing ? `Store ${st.software_id} moved here from another account: ${reason}` : `Store ${st.software_id} linked`, ref: { type: 'store', id: st.store_id },
    });
    await audit(req, existing ? 'crm.store_relinked' : 'crm.store_linked', { store_id: st.store_id, details: { account_id: acc.account_id, from: existing?.account_id, reason } });
    res.status(existing ? 200 : 201).json({ link: await m.CrmStoreLink.findOne({ store_id: st.store_id }).lean() });
  });

  op('get', '/accounts/:id/timeline', 'activity.read', 'Account timeline (cursor; filter: kind). Deleted sources show as unavailable', async (req: AgentRequest, res: Response) => {
    const acc: any = await loadAccount(ctx, req.agent!, String(req.params.id));
    const f: any = { account_id: acc.account_id };
    if (req.query.kind) f.kind = str(req.query.kind, 20);
    const page = await paginate(m.CrmActivity, f, { secret: ctx.jwtSecret, query: req.query, sortable: ['occurred_at'], defaultSort: '-occurred_at' });
    // Tickets and diagnostics have retention; resolve references so the UI can show "no longer available"
    const ids = (type: string) => page.items.filter((x: any) => x.ref?.type === type).map((x: any) => x.ref.id);
    const [tickets, diags] = await Promise.all([
      m.SupportTicket.find({ ticket_id: { $in: ids('ticket') } }).select('ticket_id').lean(),
      m.DiagnosticBundle.find({ bundle_id: { $in: ids('diagnostic') } }).select('bundle_id').lean(),
    ]);
    const live = new Set([...tickets.map((t: any) => `ticket:${t.ticket_id}`), ...diags.map((d: any) => `diagnostic:${d.bundle_id}`)]);
    res.json({
      items: page.items.map((x: any) => ({ ...x, ref_available: !x.ref?.type || !['ticket', 'diagnostic'].includes(x.ref.type) || live.has(`${x.ref.type}:${x.ref.id}`) })),
      next_cursor: page.next_cursor,
    });
  });

  // ───────────── contacts & preferences ─────────────

  const contactSpec: Spec = {
    account_id: { type: 'string', max: 80, required: true }, name: { type: 'string', max: 100, required: true }, title: { type: 'string', max: 80 },
    email: { type: 'email' }, phone: { type: 'phone' }, preferred_channel: { type: 'enum', values: ['in_app', 'phone', 'whatsapp', 'email', 'sms', ''] },
    is_primary: { type: 'boolean' }, source: { type: 'string', max: 60 },
  };

  op('get', '/contacts', 'contact.read', 'Contacts on accounts you can see (filters: account_id, q by name, exact email or phone)', async (req: AgentRequest, res: Response) => {
    const q: any = req.query;
    const f: any = { archived: false };
    if (q.account_id) f.account_id = str(q.account_id, 80);
    if (q.q) {
      const text = str(q.q, 80);
      f.$or = [{ name: { $regex: escapeRegex(text), $options: 'i' } }, { email_lc: norm.email(text) }, ...(norm.phone(text).length >= 6 ? [{ phone_norm: norm.phone(text) }] : [])];
    }
    const page = await paginate(m.CrmContact, and(f, await accessibleFilter(req.agent!)), { secret: ctx.jwtSecret, query: q, sortable: ['updatedAt', 'name'], defaultSort: '-updatedAt' });
    res.json({ items: page.items.map((c: any) => contactView(c, req.agent!)), next_cursor: page.next_cursor });
  });

  op('post', '/contacts', 'contact.create', 'Add a business contact to an account', async (req: AgentRequest, res: Response) => {
    await idempotent(ctx, req, res, 'contact.create', async () => {
      const b = parseBody(req.body, contactSpec);
      const acc: any = await loadAccount(ctx, req.agent!, b.account_id);
      const email_lc = norm.email(b.email || '');
      const phone_norm = b.phone ? norm.phone(b.phone) : '';
      const dupe: any = (email_lc || phone_norm) ? await m.CrmContact.findOne({ account_id: acc.account_id, archived: false, $or: [...(email_lc ? [{ email_lc }] : []), ...(phone_norm ? [{ phone_norm }] : [])] }).select('contact_id').lean() : null;
      if (dupe) throw new ApiError(409, 'duplicate_contact', 'This account already has a contact with that email or phone.', { contact_id: dupe.contact_id });
      if (b.is_primary) await m.CrmContact.updateMany({ account_id: acc.account_id }, { $set: { is_primary: false } });
      const c = await m.CrmContact.create({
        contact_id: newId('con'), account_id: acc.account_id, name: b.name, title: b.title || '', email: b.email || '', email_lc, phone: b.phone || '', phone_norm,
        preferred_channel: b.preferred_channel || '', is_primary: Boolean(b.is_primary),
        provenance: { source: b.source || 'entered by staff', recorded_by: actorOf(req.agent!), recorded_at: new Date() },
        created_by: actorOf(req.agent!), updated_by: actorOf(req.agent!),
      });
      await audit(req, 'crm.contact_created', { details: { contact_id: c.contact_id, account_id: acc.account_id } });
      return { status: 201, body: { contact: contactView(c.toJSON(), req.agent!) } };
    });
  });

  const latestConsents = async (contact_id: string) => {
    const rows = await m.CrmConsent.find({ contact_id }).sort({ recorded_at: -1 }).limit(200).lean();
    const seen = new Set<string>();
    return (rows as any[]).filter(r => { const k = `${r.channel}:${r.purpose}`; if (seen.has(k)) return false; seen.add(k); return true; });
  };

  const loadContact = async (a: Agent, id: string) => {
    const c: any = await m.CrmContact.findOne({ contact_id: String(id), ...(await accessibleFilter(a)) });
    if (!c) throw new ApiError(404, 'not_found', 'Contact not found.');
    return c;
  };

  op('get', '/contacts/:id', 'contact.read', 'Contact with current outreach preferences', async (req: AgentRequest, res: Response) => {
    const c = await loadContact(req.agent!, String(req.params.id));
    res.json({ contact: contactView(c.toJSON(), req.agent!), preferences: await latestConsents(c.contact_id) });
  });

  op('patch', '/contacts/:id', 'contact.update', 'Update a contact (explicit fields; version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, {
      name: { type: 'string', max: 100 }, title: { type: 'string', max: 80 }, email: { type: 'email' }, phone: { type: 'phone' },
      preferred_channel: { type: 'enum', values: ['in_app', 'phone', 'whatsapp', 'email', 'sms', ''] }, is_primary: { type: 'boolean' },
      verified: { type: 'object', fields: { email: { type: 'boolean' }, phone: { type: 'boolean' } } },
    }, { partial: true, allow: ['version'] });
    const c = await loadContact(req.agent!, String(req.params.id));
    if (!req.agent!.perms.has('contact.read_sensitive') && (b.email !== undefined || b.phone !== undefined)) throw new ApiError(403, 'forbidden', 'Your role cannot change contact details.');
    const set: any = { ...b, updated_by: actorOf(req.agent!) };
    if (b.email !== undefined) set.email_lc = norm.email(b.email);
    if (b.phone !== undefined) set.phone_norm = b.phone ? norm.phone(b.phone) : '';
    if (b.verified) { delete set.verified; if (b.verified.email !== undefined) set['verified.email'] = b.verified.email; if (b.verified.phone !== undefined) set['verified.phone'] = b.verified.phone; }
    if (b.is_primary) await m.CrmContact.updateMany({ account_id: c.account_id, contact_id: { $ne: c.contact_id } }, { $set: { is_primary: false } });
    const doc = await versioned(m.CrmContact, { contact_id: c.contact_id }, version, { $set: set }, 'contact');
    await audit(req, 'crm.contact_updated', { details: { contact_id: c.contact_id, changes: Object.keys(b) } });
    res.json({ contact: contactView(doc.toJSON(), req.agent!) });
  });

  op('post', '/contacts/:id/preferences', 'contact.preferences', 'Record an outreach preference (channel + purpose) with its source and evidence', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, {
      channel: { type: 'enum', values: ['email', 'phone', 'whatsapp', 'sms', 'in_app'], required: true },
      purpose: { type: 'enum', values: ['support', 'onboarding', 'renewal', 'marketing'], required: true },
      status: { type: 'enum', values: ['granted', 'denied', 'withdrawn'], required: true },
      source: { type: 'string', max: 120, required: true }, evidence_ref: { type: 'string', max: 200 },
    });
    const c = await loadContact(req.agent!, String(req.params.id));
    const consent = await m.CrmConsent.create({ consent_id: newId('cst'), contact_id: c.contact_id, account_id: c.account_id, ...b, evidence_ref: b.evidence_ref || '', recorded_by: actorOf(req.agent!), recorded_at: new Date() });
    await audit(req, 'crm.contact_preference', { details: { contact_id: c.contact_id, channel: b.channel, purpose: b.purpose, status: b.status } });
    res.status(201).json({ preference: consent, preferences: await latestConsents(c.contact_id) });
  });

  // ───────────── leads ─────────────

  const leadScope = (a: Agent) => (a.perms.has('account.read_all') ? {} : { owner_id: { $in: [a.id, ''] } });
  const leadSpec: Spec = {
    company_name: { type: 'string', max: 120, required: true }, contact_name: { type: 'string', max: 100 }, email: { type: 'email' }, phone: { type: 'phone' },
    business_type: { type: 'string', max: 40 }, city: { type: 'string', max: 60 }, source: { type: 'string', max: 60 }, owner_id: { type: 'string', max: 40 },
    next_action: { type: 'string', max: 200 }, next_action_at: { type: 'date', nullable: true },
    qualification: { type: 'object', fields: { need: { type: 'string', max: 300 }, budget: { type: 'string', max: 100 }, timeline: { type: 'string', max: 100 }, decision_maker: { type: 'string', max: 100 }, notes: { type: 'text', max: 2000 }, score: { type: 'int', min: 0, max: 100 } } },
  };
  const leadView = (l: any, a: Agent) => {
    const full = a.perms.has('contact.read_sensitive');
    const o: any = typeof l.toJSON === 'function' ? l.toJSON() : l;
    return { ...o, email: full ? o.email : maskEmail(o.email), phone: full ? o.phone : maskPhone(o.phone), email_lc: undefined, phone_norm: undefined, company_lc: undefined };
  };

  op('get', '/leads', 'lead.read', 'Leads (yours + unassigned intake; leads see all with account.read_all). Filters: status, source, owner_id, q', async (req: AgentRequest, res: Response) => {
    const q: any = req.query;
    const f: any = { archived: false };
    if (q.status) f.status = str(q.status, 20);
    if (q.source) f.source = str(q.source, 60);
    if (q.owner_id) f.owner_id = q.owner_id === 'me' ? req.agent!.id : q.owner_id === 'none' ? '' : str(q.owner_id, 40);
    if (q.q) f.company_lc = { $regex: escapeRegex(str(q.q, 80).toLowerCase()) };
    const page = await paginate(m.CrmLead, and(f, leadScope(req.agent!)), { secret: ctx.jwtSecret, query: q, sortable: ['updatedAt', 'createdAt', 'next_action_at'], defaultSort: '-updatedAt' });
    res.json({ items: page.items.map((l: any) => leadView(l, req.agent!)), next_cursor: page.next_cursor });
  });

  op('post', '/leads', 'lead.create', 'Add a lead (possible duplicates are flagged for review, never merged automatically)', async (req: AgentRequest, res: Response) => {
    await idempotent(ctx, req, res, 'lead.create', async () => {
      const b = parseBody(req.body, leadSpec);
      const owner_id = b.owner_id ?? req.agent!.id;
      const owner_name = owner_id ? await agentName(owner_id) : '';
      const company_lc = b.company_name.toLowerCase();
      const email_lc = norm.email(b.email || '');
      const phone_norm = b.phone ? norm.phone(b.phone) : '';
      const ors = [{ company_lc }, ...(email_lc ? [{ email_lc }] : []), ...(phone_norm ? [{ phone_norm }] : [])];
      const dupes = (await m.CrmLead.find({ archived: false, $or: ors }).select('lead_id').limit(10).lean()).map((d: any) => d.lead_id);
      const lead = await m.CrmLead.create({
        lead_id: newId('lead'), ...b, company_lc, email_lc, phone_norm, email: b.email || '', phone: b.phone || '', owner_id, owner_name,
        possible_duplicates: dupes, duplicate_review: dupes.length ? 'pending' : 'none', created_by: actorOf(req.agent!), updated_by: actorOf(req.agent!),
      });
      await audit(req, 'crm.lead_created', { details: { lead_id: lead.lead_id, source: lead.source, possible_duplicates: dupes.length } });
      return { status: 201, body: { lead: leadView(lead, req.agent!) } };
    });
  });

  const loadLead = async (a: Agent, id: string) => {
    const l: any = await m.CrmLead.findOne({ lead_id: String(id), ...leadScope(a) });
    if (!l) throw new ApiError(404, 'not_found', 'Lead not found.');
    return l;
  };

  op('get', '/leads/:id', 'lead.read', 'One lead', async (req: AgentRequest, res: Response) => {
    res.json({ lead: leadView(await loadLead(req.agent!, String(req.params.id)), req.agent!) });
  });

  op('patch', '/leads/:id', 'lead.update', 'Update qualification, status, owner, next action, duplicate review (version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, {
      ...leadSpec, company_name: { type: 'string', max: 120 }, status: { type: 'enum', values: ['new', 'working', 'qualified', 'disqualified'] },
      duplicate_review: { type: 'enum', values: ['not_duplicate', 'merged'] },
    }, { partial: true, allow: ['version'] });
    const l = await loadLead(req.agent!, String(req.params.id));
    if (l.status === 'converted') throw new ApiError(409, 'converted', 'This lead was converted; work on its account and deal instead.');
    const set: any = { ...b, updated_by: actorOf(req.agent!) };
    const update: any = { $set: set };
    if (b.company_name) set.company_lc = b.company_name.toLowerCase();
    if (b.email !== undefined) set.email_lc = norm.email(b.email);
    if (b.phone !== undefined) set.phone_norm = b.phone ? norm.phone(b.phone) : '';
    if (b.owner_id !== undefined) set.owner_name = b.owner_id ? await agentName(b.owner_id) : '';
    if (b.next_action_at === null) { delete set.next_action_at; update.$unset = { next_action_at: 1 }; }
    if (b.qualification) { delete set.qualification; for (const [k, v] of Object.entries(b.qualification)) set[`qualification.${k}`] = v; }
    const doc = await versioned(m.CrmLead, { lead_id: l.lead_id }, version, update, 'lead');
    await audit(req, 'crm.lead_updated', { details: { lead_id: l.lead_id, changes: Object.keys(b) } });
    res.json({ lead: leadView(doc, req.agent!) });
  });

  op('post', '/leads/:id/convert', 'lead.convert', 'Convert a lead into an account (+ contact, + deal). Idempotent; never issues a licence', async (req: AgentRequest, res: Response) => {
    await idempotent(ctx, req, res, 'lead.convert', async () => {
      const b = parseBody(req.body, {
        account_id: { type: 'string', max: 80 }, create_deal: { type: 'boolean' },
        deal: { type: 'object', fields: { title: { type: 'string', max: 120 }, amount_minor: { type: 'int', min: 0, max: 1e12 }, currency: { type: 'string', max: 3, pattern: CURRENCY }, expected_close_at: { type: 'date' }, plan_intent: { type: 'string', max: 40 } } },
      });
      const lead = await loadLead(req.agent!, String(req.params.id));
      if (lead.status === 'converted') return { status: 200, body: { already_converted: true, converted: lead.converted } };
      if (lead.status === 'disqualified') throw new ApiError(409, 'disqualified', 'A disqualified lead cannot be converted. Change its status first.');
      if (b.account_id && !(await canSeeAccount(ctx, req.agent!, b.account_id))) throw new ApiError(400, 'invalid_request', 'That account does not exist.', { account_id: 'is invalid' });
      // Claim the conversion first so two concurrent requests cannot both convert
      const claimed = await m.CrmLead.findOneAndUpdate({ lead_id: lead.lead_id, status: { $ne: 'converted' } }, { $set: { status: 'converted', 'converted.at': new Date(), 'converted.by': actorOf(req.agent!) }, $inc: { version: 1 } }, { new: true });
      if (!claimed) return { status: 200, body: { already_converted: true, converted: (await m.CrmLead.findOne({ lead_id: lead.lead_id }).lean() as any)?.converted } };
      try {
        const actor = actorOf(req.agent!);
        let account_id = b.account_id || '';
        if (!account_id) {
          const acc = await m.CrmAccount.create({
            account_id: newId('acc'), name: lead.company_name, name_lc: lead.company_lc, lifecycle: 'prospect', business_type: lead.business_type, city: lead.city,
            source: lead.source || 'lead', account_owner_id: lead.owner_id || req.agent!.id, account_owner_name: lead.owner_name || req.agent!.name,
            created_by: actor, updated_by: actor, lifecycle_history: [{ from: '', to: 'prospect', reason: `Converted from lead ${lead.lead_id}`, at: new Date(), by: actor }],
          });
          account_id = acc.account_id;
        }
        let contact_id = '';
        if (lead.contact_name) {
          const c = await m.CrmContact.create({
            contact_id: newId('con'), account_id, name: lead.contact_name, email: lead.email, email_lc: lead.email_lc, phone: lead.phone, phone_norm: lead.phone_norm, is_primary: true,
            provenance: { source: `lead ${lead.lead_id} (${lead.source || 'unknown'})`, recorded_by: actor, recorded_at: new Date() }, created_by: actor, updated_by: actor,
          });
          contact_id = c.contact_id;
        }
        let deal_id = '';
        if (b.create_deal !== false) {
          const pipeline: any = await m.CrmPipeline.findOne({ is_default: true }).lean();
          const first = pipeline.stages.filter((s: any) => !s.terminal && !s.archived).sort((x: any, y: any) => x.order - y.order)[0];
          const d = await m.CrmDeal.create({
            deal_id: newId('deal'), account_id, title: b.deal?.title || `${lead.company_name} — InVenTO`, pipeline_id: pipeline.pipeline_id, stage_id: first.stage_id,
            owner_id: lead.owner_id || req.agent!.id, owner_name: lead.owner_name || req.agent!.name, amount_minor: b.deal?.amount_minor || 0, currency: b.deal?.currency || 'INR',
            expected_close_at: b.deal?.expected_close_at, plan_intent: b.deal?.plan_intent || '', lead_id: lead.lead_id,
            stage_history: [{ from: '', to: first.stage_id, at: new Date(), by: actor, note: 'Created from lead' }], created_by: actor, updated_by: actor,
          });
          deal_id = d.deal_id;
        }
        await m.CrmLead.updateOne({ lead_id: lead.lead_id }, { $set: { account_id, contact_id, 'converted.account_id': account_id, 'converted.deal_id': deal_id, 'converted.contact_id': contact_id } });
        await audit(req, 'crm.lead_converted', { details: { lead_id: lead.lead_id, account_id, deal_id, contact_id } });
        await ctx.events.emit('lead.converted', { lead_id: lead.lead_id, account_id, deal_id, source: lead.source }, { event_id: `lead.converted:${lead.lead_id}` });
        return { status: 201, body: { converted: { account_id, contact_id, deal_id } } };
      } catch (err) {
        await m.CrmLead.updateOne({ lead_id: lead.lead_id }, { $set: { status: lead.status }, $unset: { converted: 1 } });
        throw err;
      }
    });
  });

  // ───────────── pipelines & deals ─────────────

  op('get', '/pipelines', 'deal.read', 'Sales pipelines and their stages', async (_req: AgentRequest, res: Response) => {
    res.json({ items: await m.CrmPipeline.find({ archived: false }).sort({ is_default: -1, name: 1 }).lean() });
  });

  const stageList = { type: 'list', maxItems: 20, item: { stage_id: { type: 'string', max: 40, pattern: /^[a-z0-9_]{2,40}$/ }, name: { type: 'string', max: 60, required: true }, terminal: { type: 'enum', values: ['won', 'lost'], nullable: true }, archived: { type: 'boolean' } } } as const;

  const checkStages = (stages: any[]) => {
    const ids = stages.map(s => s.stage_id);
    if (new Set(ids).size !== ids.length) throw new ApiError(400, 'invalid_request', 'Stage ids must be unique.');
    if (!stages.some(s => s.terminal === 'won' && !s.archived) || !stages.some(s => s.terminal === 'lost' && !s.archived)) throw new ApiError(400, 'invalid_request', 'A pipeline needs a won and a lost stage.');
    if (!stages.some(s => !s.terminal && !s.archived)) throw new ApiError(400, 'invalid_request', 'A pipeline needs at least one open stage.');
  };

  op('post', '/pipelines', 'pipeline.manage', 'Create a pipeline', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, { name: { type: 'string', max: 60, required: true }, stages: { ...stageList, required: true } as any, transition_policy: { type: 'enum', values: ['forward_only', 'any'] } });
    const stages = b.stages.map((s: any, i: number) => ({ stage_id: s.stage_id || s.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40), name: s.name, order: i + 1, terminal: s.terminal ?? null, archived: Boolean(s.archived) }));
    checkStages(stages);
    const p = await m.CrmPipeline.create({ pipeline_id: newId('pl'), name: b.name, stages, transition_policy: b.transition_policy || 'any', created_by: actorOf(req.agent!), updated_by: actorOf(req.agent!) });
    await audit(req, 'crm.pipeline_created', { details: { pipeline_id: p.pipeline_id } });
    res.status(201).json({ pipeline: p });
  });

  op('patch', '/pipelines/:id', 'pipeline.manage', 'Rename/reorder/add/archive stages (used stages can be archived, never removed; version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, { name: { type: 'string', max: 60 }, stages: stageList as any, transition_policy: { type: 'enum', values: ['forward_only', 'any'] } }, { partial: true, allow: ['version'] });
    const p: any = await m.CrmPipeline.findOne({ pipeline_id: String(req.params.id) }).lean();
    if (!p) throw new ApiError(404, 'not_found', 'Pipeline not found.');
    const set: any = { ...b, updated_by: actorOf(req.agent!) };
    if (b.stages) {
      const stages = b.stages.map((s: any, i: number) => ({ stage_id: s.stage_id || s.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40), name: s.name, order: i + 1, terminal: s.terminal ?? null, archived: Boolean(s.archived) }));
      checkStages(stages);
      const used = await m.CrmDeal.distinct('stage_id', { pipeline_id: p.pipeline_id });
      const missing = used.filter((id: string) => !stages.some((s: any) => s.stage_id === id));
      if (missing.length) throw new ApiError(409, 'stage_in_use', `Stages used by deals cannot be removed — archive them instead: ${missing.join(', ')}.`);
      set.stages = stages;
    }
    const doc = await versioned(m.CrmPipeline, { pipeline_id: p.pipeline_id }, version, { $set: set }, 'pipeline');
    await audit(req, 'crm.pipeline_updated', { details: { pipeline_id: p.pipeline_id, changes: Object.keys(b) } });
    res.json({ pipeline: doc });
  });

  const dealScope = async (a: Agent) => {
    if (a.perms.has('account.read_all')) return {};
    const ids = await accessibleAccountIds(ctx, a);
    return { $or: [{ owner_id: a.id }, { account_id: { $in: ids || [] } }] };
  };
  const loadDeal = async (a: Agent, id: string) => {
    const d: any = await m.CrmDeal.findOne({ deal_id: String(id), ...(await dealScope(a)) });
    if (!d) throw new ApiError(404, 'not_found', 'Deal not found.');
    return d;
  };

  op('get', '/deals', 'deal.read', 'Deals (filters: status, pipeline_id, stage_id, owner_id=me, account_id; cursor)', async (req: AgentRequest, res: Response) => {
    const q: any = req.query;
    const f: any = { archived: false };
    for (const k of ['status', 'pipeline_id', 'stage_id', 'account_id']) if (q[k]) f[k] = str(q[k], 80);
    if (q.owner_id) f.owner_id = q.owner_id === 'me' ? req.agent!.id : str(q.owner_id, 40);
    const page = await paginate(m.CrmDeal, and(f, await dealScope(req.agent!)), { secret: ctx.jwtSecret, query: q, sortable: ['updatedAt', 'expected_close_at', 'amount_minor', 'createdAt'], defaultSort: '-updatedAt' });
    const accounts = new Map((await m.CrmAccount.find({ account_id: { $in: page.items.map((d: any) => d.account_id) } }).select('account_id name').lean()).map((x: any) => [x.account_id, x.name]));
    res.json({ items: page.items.map((d: any) => ({ ...d, account_name: accounts.get(d.account_id) || '' })), next_cursor: page.next_cursor });
  });

  op('post', '/deals', 'deal.create', 'Open a deal on an account', async (req: AgentRequest, res: Response) => {
    await idempotent(ctx, req, res, 'deal.create', async () => {
      const b = parseBody(req.body, {
        account_id: { type: 'string', max: 80, required: true }, title: { type: 'string', max: 120, required: true }, pipeline_id: { type: 'string', max: 80 }, stage_id: { type: 'string', max: 40 },
        owner_id: { type: 'string', max: 40 }, amount_minor: { type: 'int', min: 0, max: 1e12 }, currency: { type: 'string', max: 3, pattern: CURRENCY },
        expected_close_at: { type: 'date' }, plan_intent: { type: 'string', max: 40 },
      });
      const acc: any = await loadAccount(ctx, req.agent!, b.account_id);
      const pipeline: any = b.pipeline_id ? await m.CrmPipeline.findOne({ pipeline_id: b.pipeline_id, archived: false }).lean() : await m.CrmPipeline.findOne({ is_default: true }).lean();
      if (!pipeline) throw new ApiError(400, 'invalid_request', 'Pipeline not found.', { pipeline_id: 'is invalid' });
      const open = pipeline.stages.filter((s: any) => !s.terminal && !s.archived).sort((x: any, y: any) => x.order - y.order);
      const stage = b.stage_id ? open.find((s: any) => s.stage_id === b.stage_id) : open[0];
      if (!stage) throw new ApiError(400, 'invalid_request', 'A new deal must start in an open stage of the pipeline.', { stage_id: 'is invalid' });
      const owner_id = b.owner_id ?? req.agent!.id;
      const d = await m.CrmDeal.create({
        deal_id: newId('deal'), account_id: acc.account_id, title: b.title, pipeline_id: pipeline.pipeline_id, stage_id: stage.stage_id,
        owner_id, owner_name: await agentName(owner_id), amount_minor: b.amount_minor || 0, currency: b.currency || 'INR', expected_close_at: b.expected_close_at, plan_intent: b.plan_intent || '',
        stage_history: [{ from: '', to: stage.stage_id, at: new Date(), by: actorOf(req.agent!), note: 'Created' }], created_by: actorOf(req.agent!), updated_by: actorOf(req.agent!),
      });
      await audit(req, 'crm.deal_created', { details: { deal_id: d.deal_id, account_id: acc.account_id } });
      return { status: 201, body: { deal: d } };
    });
  });

  op('get', '/deals/:id', 'deal.read', 'One deal with stage history', async (req: AgentRequest, res: Response) => {
    res.json({ deal: await loadDeal(req.agent!, String(req.params.id)) });
  });

  op('patch', '/deals/:id', 'deal.update', 'Update deal details — stages only change through transitions (version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, {
      title: { type: 'string', max: 120 }, owner_id: { type: 'string', max: 40 }, amount_minor: { type: 'int', min: 0, max: 1e12 },
      currency: { type: 'string', max: 3, pattern: CURRENCY }, expected_close_at: { type: 'date', nullable: true }, plan_intent: { type: 'string', max: 40 },
    }, { partial: true, allow: ['version'] });
    const d = await loadDeal(req.agent!, String(req.params.id));
    const set: any = { ...b, updated_by: actorOf(req.agent!) };
    const update: any = { $set: set };
    if (b.owner_id !== undefined) set.owner_name = await agentName(b.owner_id);
    if (b.expected_close_at === null) { delete set.expected_close_at; update.$unset = { expected_close_at: 1 }; }
    const doc = await versioned(m.CrmDeal, { deal_id: d.deal_id }, version, update, 'deal');
    await audit(req, 'crm.deal_updated', { details: { deal_id: d.deal_id, changes: Object.keys(b) } });
    res.json({ deal: doc });
  });

  op('post', '/deals/:id/transitions', 'deal.transition', 'Move a deal to another stage (validated; lost needs a reason; reopening a closed deal needs reopen=true; version required)', async (req: AgentRequest, res: Response) => {
    await idempotent(ctx, req, res, 'deal.transition', async () => {
      const version = requireVersion(req.body);
      const b = parseBody(req.body, { to_stage_id: { type: 'string', max: 40, required: true }, note: { type: 'string', max: 500 }, lost_reason: { type: 'string', max: 300 }, reopen: { type: 'boolean' } }, { allow: ['version'] });
      const d = await loadDeal(req.agent!, String(req.params.id));
      const pipeline: any = await m.CrmPipeline.findOne({ pipeline_id: d.pipeline_id }).lean();
      const from = pipeline.stages.find((s: any) => s.stage_id === d.stage_id);
      const to = pipeline.stages.find((s: any) => s.stage_id === b.to_stage_id && !s.archived);
      if (!to) throw new ApiError(400, 'invalid_request', 'That stage is not in this deal\'s pipeline.', { to_stage_id: 'is invalid' });
      if (to.stage_id === d.stage_id) throw new ApiError(409, 'no_change', 'The deal is already in that stage.');
      if (from?.terminal && !b.reopen) throw new ApiError(409, 'closed_deal', 'This deal is closed. Send reopen: true with a note to reopen it.');
      if (from?.terminal && !b.note) throw new ApiError(400, 'invalid_request', 'Say why the deal is being reopened.', { note: 'is required' });
      if (pipeline.transition_policy === 'forward_only' && !to.terminal && !from?.terminal && to.order < (from?.order || 0)) throw new ApiError(409, 'backwards_transition', 'This pipeline only moves forward.');
      if (to.terminal === 'lost' && !b.lost_reason) throw new ApiError(400, 'invalid_request', 'Say why the deal was lost.', { lost_reason: 'is required' });
      const status = to.terminal || 'open';
      const set: any = { stage_id: to.stage_id, status, updated_by: actorOf(req.agent!) };
      const update: any = { $set: set, $push: { stage_history: { from: d.stage_id, to: to.stage_id, at: new Date(), by: actorOf(req.agent!), note: b.note || '' } } };
      if (to.terminal) { set.closed_at = new Date(); if (to.terminal === 'lost') set.lost_reason = b.lost_reason; } else update.$unset = { closed_at: 1, lost_reason: 1 };
      const doc: any = await versioned(m.CrmDeal, { deal_id: d.deal_id }, version, update, 'deal');
      await audit(req, 'crm.deal_transition', { details: { deal_id: d.deal_id, from: d.stage_id, to: to.stage_id, status } });
      if (status === 'won' || status === 'lost') await ctx.events.emit(`deal.${status}`, { deal_id: d.deal_id, account_id: d.account_id, title: d.title, lost_reason: b.lost_reason || '' }, { event_id: `deal.${status}:${d.deal_id}:${doc.stage_history.length}` });
      // Winning a deal never changes a licence: the plan code / Software ID flows stay the only way
      return { status: 200, body: { deal: doc, licence_changed: false } };
    });
  });

  // ───────────── activities (append-only) ─────────────

  op('get', '/activities', 'activity.read', 'Activities (filters: account_id, contact_id, deal_id, ticket_id, kind; cursor)', async (req: AgentRequest, res: Response) => {
    const q: any = req.query;
    const f: any = {};
    for (const k of ['account_id', 'contact_id', 'deal_id', 'ticket_id', 'kind']) if (q[k]) f[k] = str(q[k], 80);
    const page = await paginate(m.CrmActivity, and(f, await accessibleFilter(req.agent!)), { secret: ctx.jwtSecret, query: q, sortable: ['occurred_at'], defaultSort: '-occurred_at' });
    res.json({ items: page.items, next_cursor: page.next_cursor });
  });

  op('post', '/activities', 'activity.create', 'Log a note, call, meeting or email (append-only; correct by adding an activity with `corrects`)', async (req: AgentRequest, res: Response) => {
    await idempotent(ctx, req, res, 'activity.create', async () => {
      const b = parseBody(req.body, {
        account_id: { type: 'string', max: 80, required: true }, kind: { type: 'enum', values: ['note', 'call', 'meeting', 'email'], required: true },
        summary: { type: 'text', max: 2000, required: true }, occurred_at: { type: 'date' }, contact_id: { type: 'string', max: 80 }, deal_id: { type: 'string', max: 80 },
        ticket_id: { type: 'string', max: 80 }, outcome: { type: 'string', max: 200 }, direction: { type: 'enum', values: ['inbound', 'outbound', ''] },
        duration_min: { type: 'int', min: 0, max: 600 }, sentiment: { type: 'enum', values: ['positive', 'neutral', 'negative', ''] }, corrects: { type: 'string', max: 80 },
        purpose: { type: 'enum', values: ['support', 'onboarding', 'renewal', 'marketing'] }, override_reason: { type: 'string', max: 300 },
      });
      const acc: any = await loadAccount(ctx, req.agent!, b.account_id);
      if (b.contact_id && !(await m.CrmContact.exists({ contact_id: b.contact_id, account_id: acc.account_id }))) throw new ApiError(400, 'invalid_request', 'That contact is not on this account.', { contact_id: 'is invalid' });
      if (b.deal_id && !(await m.CrmDeal.exists({ deal_id: b.deal_id, account_id: acc.account_id }))) throw new ApiError(400, 'invalid_request', 'That deal is not on this account.', { deal_id: 'is invalid' });
      if (b.corrects && !(await m.CrmActivity.exists({ activity_id: b.corrects, account_id: acc.account_id }))) throw new ApiError(400, 'invalid_request', 'The activity being corrected is not on this account.', { corrects: 'is invalid' });
      if (b.ticket_id && !(await m.SupportTicket.exists({ ticket_id: b.ticket_id, ...ticketScope(req.agent!) }))) throw new ApiError(400, 'invalid_request', 'Ticket not found.', { ticket_id: 'is invalid' });
      // Respect the contact's recorded outreach preference for outbound calls and emails
      if (b.contact_id && b.direction === 'outbound' && ['call', 'email'].includes(b.kind)) {
        const channel = b.kind === 'email' ? 'email' : 'phone';
        const pref: any = await m.CrmConsent.findOne({ contact_id: b.contact_id, channel, purpose: b.purpose || 'support' }).sort({ recorded_at: -1 }).lean();
        if (pref && pref.status !== 'granted' && !b.override_reason) {
          throw new ApiError(409, 'contact_preference', `This contact has ${pref.status} ${channel} contact for ${pref.purpose}. Log it with override_reason only if they asked you to contact them.`);
        }
      }
      const activity = await m.CrmActivity.create({
        activity_id: newId('act'), account_id: acc.account_id, kind: b.kind, summary: b.summary, occurred_at: b.occurred_at || new Date(), actor: actorOf(req.agent!),
        contact_id: b.contact_id || '', deal_id: b.deal_id || '', ticket_id: b.ticket_id || '', outcome: b.outcome || '', direction: b.direction || '',
        duration_min: b.duration_min, sentiment: b.sentiment || '', corrects: b.corrects || '',
      });
      if (['call', 'meeting', 'email'].includes(b.kind)) await m.CrmAccount.updateOne({ account_id: acc.account_id }, { $max: { last_contact_at: activity.occurred_at } });
      await audit(req, 'crm.activity_logged', { details: { activity_id: activity.activity_id, account_id: acc.account_id, kind: b.kind, override: Boolean(b.override_reason) } });
      return { status: 201, body: { activity } };
    });
  });

  // ───────────── tasks ─────────────

  const taskScope = async (a: Agent) => {
    if (a.perms.has('account.read_all')) return {};
    const ids = await accessibleAccountIds(ctx, a);
    return { $or: [{ assignee_id: a.id }, { 'created_by.id': a.id }, ...(a.teams.length ? [{ team_id: { $in: a.teams } }] : []), { account_id: { $in: ids || [] } }] };
  };
  const loadTask = async (a: Agent, id: string) => {
    const t: any = await m.CrmTask.findOne({ task_id: String(id), ...(await taskScope(a)) });
    if (!t) throw new ApiError(404, 'not_found', 'Task not found.');
    return t;
  };
  const taskSpec: Spec = {
    title: { type: 'string', max: 160, required: true }, notes: { type: 'text', max: 4000 }, account_id: { type: 'string', max: 80 }, assignee_id: { type: 'string', max: 40 },
    team_id: { type: 'string', max: 60 }, due_at: { type: 'date', nullable: true }, priority: { type: 'enum', values: PRIORITIES },
    related: { type: 'object', fields: { type: { type: 'enum', values: ['ticket', 'deal', 'onboarding', 'renewal', 'lead', 'account'], required: true }, id: { type: 'string', max: 80, required: true } } },
    reminder: { type: 'enum', values: ['none', 'at_due', 'day_before'] },
  };

  op('get', '/tasks', 'task.read', 'Tasks (filters: status, assignee_id=me, due=overdue|today|week, account_id, related_type, related_id; cursor)', async (req: AgentRequest, res: Response) => {
    const q: any = req.query;
    const f: any = { archived: false };
    if (q.status) f.status = str(q.status, 20); else f.status = { $in: ['pending', 'in_progress'] };
    if (q.status === 'all') delete f.status;
    if (q.assignee_id) f.assignee_id = q.assignee_id === 'me' ? req.agent!.id : str(q.assignee_id, 40);
    if (q.account_id) f.account_id = str(q.account_id, 80);
    if (q.related_type) f['related.type'] = str(q.related_type, 20);
    if (q.related_id) f['related.id'] = str(q.related_id, 80);
    const now = Date.now();
    if (q.due === 'overdue') f.due_at = { $lt: new Date(now) };
    if (q.due === 'today') f.due_at = { $lt: new Date(new Date().setHours(23, 59, 59, 999)) };
    if (q.due === 'week') f.due_at = { $lt: new Date(now + 7 * DAY) };
    const page = await paginate(m.CrmTask, and(f, await taskScope(req.agent!)), { secret: ctx.jwtSecret, query: q, sortable: ['due_at', 'updatedAt', 'createdAt'], defaultSort: 'due_at' });
    res.json({ items: page.items, next_cursor: page.next_cursor });
  });

  op('post', '/tasks', 'task.create', 'Create a follow-up task (optionally linked to a ticket, deal, onboarding, renewal or lead)', async (req: AgentRequest, res: Response) => {
    await idempotent(ctx, req, res, 'task.create', async () => {
      const b = parseBody(req.body, taskSpec);
      const a = req.agent!;
      let account_id = b.account_id || '';
      if (account_id) await loadAccount(ctx, a, account_id);
      if (b.related?.type === 'ticket') {
        const t: any = await m.SupportTicket.findOne({ ticket_id: b.related.id, ...ticketScope(a) }).select('ticket_id account_id').lean();
        if (!t) throw new ApiError(400, 'invalid_request', 'Ticket not found.', { 'related.id': 'is invalid' });
        account_id = account_id || t.account_id || '';
      }
      const assignee_id = b.assignee_id ?? a.id;
      if (assignee_id) {
        const ag: any = /^[a-f0-9]{24}$/.test(assignee_id) ? await m.ConsoleAgent.findById(assignee_id).select('role is_active').lean() : null;
        if (!ag?.is_active || !permissionsFor(normalizeRole(ag.role)).has('task.read')) throw new ApiError(400, 'invalid_request', 'Assign to an active agent who can work tasks.', { assignee_id: 'is invalid' });
      }
      const task = await m.CrmTask.create({
        task_id: newId('task'), title: b.title, notes: b.notes || '', account_id, assignee_id, assignee_name: assignee_id ? await agentName(assignee_id) : '',
        team_id: b.team_id || '', due_at: b.due_at || undefined, priority: b.priority || 'normal', related: b.related || { type: '', id: '' },
        reminder: { policy: b.reminder || 'at_due' }, created_by: actorOf(a), updated_by: actorOf(a),
      });
      if (b.related?.type === 'ticket') await m.SupportTicket.updateOne({ ticket_id: b.related.id }, { $addToSet: { 'related.task_ids': task.task_id } });
      await audit(req, 'crm.task_created', { ticket_id: b.related?.type === 'ticket' ? b.related.id : undefined, details: { task_id: task.task_id, assignee_id, related: b.related } });
      return { status: 201, body: { task } };
    });
  });

  op('patch', '/tasks/:id', 'task.update', 'Update a task (assignee, creator, team or leads only; version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, { ...taskSpec, title: { type: 'string', max: 160 }, status: { type: 'enum', values: ['pending', 'in_progress', 'done', 'cancelled'] } }, { partial: true, allow: ['version'] });
    delete b.related;
    const t = await loadTask(req.agent!, String(req.params.id));
    const set: any = { ...b, updated_by: actorOf(req.agent!) };
    const update: any = { $set: set };
    if (b.reminder) { delete set.reminder; set['reminder.policy'] = b.reminder; }
    if (b.assignee_id !== undefined) set.assignee_name = b.assignee_id ? await agentName(b.assignee_id) : '';
    if (b.account_id) await loadAccount(ctx, req.agent!, b.account_id);
    if (b.due_at === null) { delete set.due_at; update.$unset = { due_at: 1 }; }
    if (b.status === 'done' || b.status === 'cancelled') set.completed_at = new Date();
    else if (b.status) update.$unset = { ...(update.$unset || {}), completed_at: 1 };
    const doc = await versioned(m.CrmTask, { task_id: t.task_id }, version, update, 'task');
    await audit(req, 'crm.task_updated', { details: { task_id: t.task_id, changes: Object.keys(b), status: b.status } });
    res.json({ task: doc });
  });

  // ───────────── onboarding ─────────────

  const onboardingStatus = (items: any[]) => (items.every(i => ['done', 'skipped'].includes(i.status)) ? 'completed' : items.some(i => i.status === 'blocked') ? 'blocked' : 'in_progress');
  const loadOnboarding = async (a: Agent, id: string) => {
    const o: any = await m.CrmOnboarding.findOne({ onboarding_id: String(id), ...(await accessibleFilter(a)) });
    if (!o) throw new ApiError(404, 'not_found', 'Onboarding not found.');
    return o;
  };

  op('get', '/onboarding', 'onboarding.read', 'Onboarding plans (filters: account_id, status, blocked=true)', async (req: AgentRequest, res: Response) => {
    const q: any = req.query;
    const f: any = { archived: false };
    if (q.account_id) f.account_id = str(q.account_id, 80);
    if (q.status) f.status = str(q.status, 20);
    if (q.blocked === 'true') f['items.status'] = 'blocked';
    const page = await paginate(m.CrmOnboarding, and(f, await accessibleFilter(req.agent!)), { secret: ctx.jwtSecret, query: q, sortable: ['updatedAt', 'createdAt'], defaultSort: '-updatedAt' });
    const accounts = new Map((await m.CrmAccount.find({ account_id: { $in: page.items.map((o: any) => o.account_id) } }).select('account_id name').lean()).map((x: any) => [x.account_id, x.name]));
    res.json({
      items: page.items.map((o: any) => ({ ...o, account_name: accounts.get(o.account_id) || '', progress: Math.round((o.items.filter((i: any) => ['done', 'skipped'].includes(i.status)).length / Math.max(1, o.items.length)) * 100) })),
      next_cursor: page.next_cursor, template: ONBOARDING_TEMPLATE,
    });
  });

  op('post', '/onboarding', 'onboarding.create', 'Start onboarding for an account/installation (snapshot of the current template)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, { account_id: { type: 'string', max: 80, required: true }, store_id: { type: 'string', max: 80 }, owner_id: { type: 'string', max: 40 } });
    const acc: any = await loadAccount(ctx, req.agent!, b.account_id);
    if (b.store_id && !(await m.CrmStoreLink.exists({ store_id: b.store_id, account_id: acc.account_id }))) throw new ApiError(400, 'invalid_request', 'That store is not linked to this account.', { store_id: 'is invalid' });
    const items = newOnboardingItems();
    // Steps the cloud can already prove are pre-ticked, with the evidence
    const links = await m.CrmStoreLink.find({ account_id: acc.account_id }).select('store_id').lean();
    const stores: any[] = await m.Store.find({ store_id: { $in: (b.store_id ? [b.store_id] : links.map((l: any) => l.store_id)) } }).select('store_id software_id status claimed_at').lean();
    if (stores.length) Object.assign(items[0], { status: 'done', evidence: `Software ID ${stores[0].software_id} issued`, completed_at: new Date(), completed_by: { kind: 'system', name: 'InvyoX' } });
    const claimed = stores.find(s => s.claimed_at || s.status === 'active');
    if (claimed) Object.assign(items[1], { status: 'done', evidence: `Claimed by store ${claimed.store_id}`, completed_at: claimed.claimed_at || new Date(), completed_by: { kind: 'system', name: 'InvyoX' } });
    const o = await m.CrmOnboarding.create({
      onboarding_id: newId('onb'), account_id: acc.account_id, store_id: b.store_id || '', template_version: ONBOARDING_TEMPLATE.version, status: 'in_progress',
      owner_id: b.owner_id || req.agent!.id, items, created_by: actorOf(req.agent!), updated_by: actorOf(req.agent!),
    });
    if (acc.lifecycle === 'prospect' || acc.lifecycle === 'trial') {
      await m.CrmAccount.updateOne({ account_id: acc.account_id }, { $set: { lifecycle: 'onboarding' }, $push: { lifecycle_history: { from: acc.lifecycle, to: 'onboarding', reason: 'Onboarding started', at: new Date(), by: actorOf(req.agent!) } }, $inc: { version: 1 } });
    }
    await audit(req, 'crm.onboarding_started', { details: { onboarding_id: o.onboarding_id, account_id: acc.account_id } });
    res.status(201).json({ onboarding: o });
  });

  op('get', '/onboarding/:id', 'onboarding.read', 'One onboarding plan', async (req: AgentRequest, res: Response) => {
    res.json({ onboarding: await loadOnboarding(req.agent!, String(req.params.id)) });
  });

  op('patch', '/onboarding/:id', 'onboarding.update', 'Activate a draft or change the owner (version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, { status: { type: 'enum', values: ['in_progress'] }, owner_id: { type: 'string', max: 40 } }, { partial: true, allow: ['version'] });
    const o = await loadOnboarding(req.agent!, String(req.params.id));
    if (b.owner_id) await agentName(b.owner_id);
    const doc = await versioned(m.CrmOnboarding, { onboarding_id: o.onboarding_id }, version, { $set: { ...b, updated_by: actorOf(req.agent!) } }, 'onboarding plan');
    res.json({ onboarding: doc });
  });

  op('patch', '/onboarding/:id/items/:itemId', 'onboarding.update', 'Update one checklist step (done needs evidence; blocked needs the blocker; version of the plan required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, {
      status: { type: 'enum', values: ['todo', 'done', 'blocked', 'skipped'] }, owner_id: { type: 'string', max: 40 }, due_at: { type: 'date', nullable: true },
      blocker: { type: 'string', max: 500 }, evidence: { type: 'string', max: 500 },
    }, { partial: true, allow: ['version'] });
    const o = await loadOnboarding(req.agent!, String(req.params.id));
    const items = o.toJSON().items as any[];
    const item = items.find(i => i.item_id === String(req.params.itemId));
    if (!item) throw new ApiError(404, 'not_found', 'Checklist step not found.');
    if (b.status === 'done' && !(b.evidence || item.evidence)) throw new ApiError(400, 'evidence_required', 'Completing a step needs evidence (what you checked, a ticket, a screenshot reference).', { evidence: 'is required' });
    if (b.status === 'blocked' && !(b.blocker || item.blocker)) throw new ApiError(400, 'invalid_request', 'Describe what is blocking this step.', { blocker: 'is required' });
    if (b.owner_id) await agentName(b.owner_id);
    Object.assign(item, b);
    if (b.due_at === null) delete item.due_at;
    if (b.status === 'done') { item.completed_at = new Date(); item.completed_by = actorOf(req.agent!); }
    if (b.status === 'blocked' && !item.blocked_since) item.blocked_since = new Date();
    if (b.status && b.status !== 'blocked') { delete item.blocked_since; if (b.status !== 'done') { delete item.completed_at; delete item.completed_by; } }
    const status = o.status === 'draft' && !b.status ? 'draft' : onboardingStatus(items);
    const doc: any = await versioned(m.CrmOnboarding, { onboarding_id: o.onboarding_id }, version, { $set: { items, status, ...(status === 'completed' ? { completed_at: new Date() } : {}), updated_by: actorOf(req.agent!) } }, 'onboarding plan');
    await audit(req, 'crm.onboarding_step', { details: { onboarding_id: o.onboarding_id, item_id: item.item_id, status: b.status, plan_status: status } });
    if (status === 'completed' && o.status !== 'completed') {
      await ctx.events.emit('onboarding.completed', { onboarding_id: o.onboarding_id, account_id: o.account_id }, { event_id: `onboarding.completed:${o.onboarding_id}` });
      const acc: any = await m.CrmAccount.findOne({ account_id: o.account_id }).select('lifecycle').lean();
      if (acc?.lifecycle === 'onboarding') await m.CrmAccount.updateOne({ account_id: o.account_id }, { $set: { lifecycle: 'active' }, $push: { lifecycle_history: { from: 'onboarding', to: 'active', reason: 'Onboarding completed', at: new Date(), by: actorOf(req.agent!) } }, $inc: { version: 1 } });
    }
    res.json({ onboarding: doc });
  });

  // ───────────── renewals ─────────────

  op('get', '/renewals', 'renewal.read', 'Renewals (filters: status, account_id, due_within_days; cursor)', async (req: AgentRequest, res: Response) => {
    const q: any = req.query;
    const f: any = { archived: false };
    if (q.status) f.status = str(q.status, 20);
    if (q.account_id) f.account_id = str(q.account_id, 80);
    if (q.due_within_days) f.due_at = { $lte: new Date(Date.now() + Math.min(365, Number(q.due_within_days) || 30) * DAY) };
    const page = await paginate(m.CrmRenewal, and(f, await accessibleFilter(req.agent!, [{ owner_id: req.agent!.id }])), { secret: ctx.jwtSecret, query: q, sortable: ['due_at', 'updatedAt'], defaultSort: 'due_at' });
    const accounts = new Map((await m.CrmAccount.find({ account_id: { $in: page.items.map((r: any) => r.account_id) } }).select('account_id name').lean()).map((x: any) => [x.account_id, x.name]));
    res.json({ items: page.items.map((r: any) => ({ ...r, account_name: accounts.get(r.account_id) || '', overdue: ['upcoming', 'contacted'].includes(r.status) && new Date(r.due_at) < new Date() })), next_cursor: page.next_cursor });
  });

  const renewalSpec: Spec = {
    account_id: { type: 'string', max: 80, required: true }, store_id: { type: 'string', max: 80 }, due_at: { type: 'date', required: true },
    commercial_reference: { type: 'string', max: 120 }, amount_minor: { type: 'int', min: 0, max: 1e12 }, currency: { type: 'string', max: 3, pattern: CURRENCY },
    owner_id: { type: 'string', max: 40 }, notes: { type: 'text', max: 2000 },
  };

  op('post', '/renewals', 'renewal.create', 'Record an upcoming renewal (commercial record only — never changes a licence)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, renewalSpec);
    const acc: any = await loadAccount(ctx, req.agent!, b.account_id);
    const owner_id = b.owner_id ?? acc.account_owner_id;
    const r = await m.CrmRenewal.create({
      renewal_id: newId('ren'), ...b, account_id: acc.account_id, owner_id, owner_name: owner_id ? await agentName(owner_id) : '', currency: b.currency || 'INR',
      created_by: actorOf(req.agent!), updated_by: actorOf(req.agent!),
    });
    await audit(req, 'crm.renewal_created', { details: { renewal_id: r.renewal_id, account_id: acc.account_id } });
    res.status(201).json({ renewal: r });
  });

  op('patch', '/renewals/:id', 'renewal.update', 'Update a renewal (status changes are audited; version required)', async (req: AgentRequest, res: Response) => {
    const version = requireVersion(req.body);
    const b = parseBody(req.body, {
      ...renewalSpec, account_id: { type: 'string', max: 80 }, due_at: { type: 'date' },
      status: { type: 'enum', values: ['upcoming', 'contacted', 'committed', 'renewed', 'churned', 'cancelled'] },
    }, { partial: true, allow: ['version'] });
    delete b.account_id;
    const r: any = await m.CrmRenewal.findOne({ renewal_id: String(req.params.id), ...(await accessibleFilter(req.agent!, [{ owner_id: req.agent!.id }])) });
    if (!r) throw new ApiError(404, 'not_found', 'Renewal not found.');
    const set: any = { ...b, updated_by: actorOf(req.agent!) };
    if (b.owner_id !== undefined) set.owner_name = b.owner_id ? await agentName(b.owner_id) : '';
    const doc = await versioned(m.CrmRenewal, { renewal_id: r.renewal_id }, version, { $set: set }, 'renewal');
    await audit(req, 'crm.renewal_updated', { details: { renewal_id: r.renewal_id, from: r.status, to: b.status, changes: Object.keys(b) } });
    res.json({ renewal: doc, note: b.status === 'renewed' ? 'Recorded. If the plan changes, issue a plan code for the owner to enter — renewals never change a licence.' : undefined });
  });

  // ───────────── reports ─────────────

  const REPORTS: Record<string, { perm: string; definition: string; run: (a: Agent, since: Date) => Promise<any> }> = {
    lead_conversion: {
      perm: 'lead.read', definition: 'Leads created in the window, by source: how many were converted (status converted).',
      run: async (a, since) => (await m.CrmLead.aggregate([{ $match: and({ createdAt: { $gte: since } }, leadScope(a)) }, { $group: { _id: '$source', leads: { $sum: 1 }, converted: { $sum: { $cond: [{ $eq: ['$status', 'converted'] }, 1, 0] } } } }, { $sort: { leads: -1 } }]))
        .map((r: any) => ({ source: r._id || 'unknown', leads: r.leads, converted: r.converted, conversion_rate: r.leads ? Math.round((r.converted / r.leads) * 1000) / 10 : 0 })),
    },
    pipeline_value: {
      perm: 'deal.read', definition: 'Open deals: count and total amount per currency and stage. Currencies are never added together.',
      run: async a => (await m.CrmDeal.aggregate([{ $match: and({ status: 'open', archived: false }, await dealScope(a)) }, { $group: { _id: { currency: '$currency', stage: '$stage_id' }, deals: { $sum: 1 }, amount_minor: { $sum: '$amount_minor' } } }, { $sort: { '_id.currency': 1, '_id.stage': 1 } }]))
        .map((r: any) => ({ currency: r._id.currency, stage_id: r._id.stage, deals: r.deals, amount_minor: r.amount_minor })),
    },
    onboarding: {
      perm: 'onboarding.read', definition: 'Onboarding plans by status; blocked steps listed.',
      run: async a => {
        const plans = await m.CrmOnboarding.find(and({ archived: false }, await accessibleFilter(a))).select('onboarding_id account_id status items').limit(2000).lean();
        const byStatus: Record<string, number> = {};
        for (const p of plans as any[]) byStatus[p.status] = (byStatus[p.status] || 0) + 1;
        const blockers = (plans as any[]).flatMap(p => p.items.filter((i: any) => i.status === 'blocked').map((i: any) => ({ onboarding_id: p.onboarding_id, account_id: p.account_id, step: i.title, blocker: i.blocker, blocked_since: i.blocked_since })));
        const completion = plans.length ? Math.round((plans as any[]).reduce((s, p) => s + p.items.filter((i: any) => ['done', 'skipped'].includes(i.status)).length / Math.max(1, p.items.length), 0) / plans.length * 100) : 0;
        return { by_status: byStatus, average_completion_pct: completion, blockers };
      },
    },
    first_response: {
      perm: 'ticket.read', definition: 'Minutes from ticket creation to the first human (agent) reply. InvyoX AI acknowledgements are not human responses.',
      run: async (a, since) => {
        const rows = await m.SupportTicket.find(and({ createdAt: { $gte: since }, first_response_at: { $ne: null } }, ticketScope(a))).select('severity createdAt first_response_at first_response_breached').limit(5000).lean();
        const bySev: Record<string, number[]> = {};
        for (const t of rows as any[]) (bySev[t.severity] ||= []).push((new Date(t.first_response_at).getTime() - new Date(t.createdAt).getTime()) / 60_000);
        const stat = (xs: number[]) => { const s = [...xs].sort((p, q) => p - q); return { tickets: s.length, median_min: Math.round(s[Math.floor(s.length / 2)] || 0), p90_min: Math.round(s[Math.floor(s.length * 0.9)] || 0) }; };
        const unanswered = await m.SupportTicket.countDocuments(and({ createdAt: { $gte: since }, first_response_at: null }, ticketScope(a)));
        return { by_severity: Object.fromEntries(Object.entries(bySev).map(([k, v]) => [k, stat(v)])), breached: (rows as any[]).filter(t => t.first_response_breached).length, still_unanswered: unanswered };
      },
    },
    resolution_time: {
      perm: 'ticket.read', definition: 'Hours from ticket creation to resolved/closed, for tickets resolved in the window.',
      run: async (a, since) => {
        const rows = await m.SupportTicket.find(and({ resolved_at: { $gte: since } }, ticketScope(a))).select('severity createdAt resolved_at').limit(5000).lean();
        const bySev: Record<string, number[]> = {};
        for (const t of rows as any[]) (bySev[t.severity] ||= []).push((new Date(t.resolved_at).getTime() - new Date(t.createdAt).getTime()) / 3_600_000);
        return { by_severity: Object.fromEntries(Object.entries(bySev).map(([k, v]) => { const s = [...v].sort((p, q) => p - q); return [k, { tickets: s.length, median_h: Math.round((s[Math.floor(s.length / 2)] || 0) * 10) / 10 }]; })) };
      },
    },
    sla: {
      perm: 'ticket.read', definition: 'SLA state of open tickets now, and met/breached for tickets closed in the window.',
      run: async (a, since) => {
        const open = await m.SupportTicket.find(and({ status: { $nin: CLOSED_STATUSES } }, ticketScope(a))).select('status first_response_at first_response_due_at resolution_due_at first_response_breached').limit(5000).lean();
        const closed = await m.SupportTicket.aggregate([{ $match: and({ resolved_at: { $gte: since } }, ticketScope(a)) }, { $group: { _id: '$sla_state', n: { $sum: 1 } } }]);
        const now: Record<string, number> = {};
        for (const t of open as any[]) { const st = slaStateOf(t); now[st] = (now[st] || 0) + 1; }
        return { open_now: now, closed_in_window: Object.fromEntries(closed.map((c: any) => [c._id, c.n])) };
      },
    },
    overdue_tasks: {
      perm: 'task.read', definition: 'Open tasks past their due date, by assignee.',
      run: async a => (await m.CrmTask.aggregate([{ $match: and({ archived: false, status: { $in: ['pending', 'in_progress'] }, due_at: { $lt: new Date() } }, await taskScope(a)) }, { $group: { _id: '$assignee_name', tasks: { $sum: 1 } } }, { $sort: { tasks: -1 } }]))
        .map((r: any) => ({ assignee: r._id || 'unassigned', overdue: r.tasks })),
    },
    renewals_due: {
      perm: 'renewal.read', definition: 'Renewals not yet renewed/churned/cancelled, due in 30/60/90 days or overdue, with amounts per currency.',
      run: async a => {
        const rows = await m.CrmRenewal.find(and({ archived: false, status: { $in: ['upcoming', 'contacted', 'committed'] }, due_at: { $lte: new Date(Date.now() + 90 * DAY) } }, await accessibleFilter(a, [{ owner_id: a.id }]))).select('due_at amount_minor currency status').lean();
        const buckets: Record<string, Record<string, { renewals: number; amount_minor: number }>> = {};
        for (const r of rows as any[]) {
          const days = (new Date(r.due_at).getTime() - Date.now()) / DAY;
          const k = days < 0 ? 'overdue' : days <= 30 ? '30_days' : days <= 60 ? '60_days' : '90_days';
          const c = (buckets[k] ||= {})[r.currency] ||= { renewals: 0, amount_minor: 0 };
          c.renewals++; c.amount_minor += r.amount_minor || 0;
        }
        return buckets;
      },
    },
    account_activity: {
      perm: 'activity.read', definition: 'Human activities (calls, meetings, emails, notes) per account in the window, and accounts with no human contact in 30 days.',
      run: async (a, since) => {
        const scope = await accessibleFilter(a);
        const rows = await m.CrmActivity.aggregate([{ $match: and({ occurred_at: { $gte: since }, kind: { $in: ['note', 'call', 'meeting', 'email'] } }, scope) }, { $group: { _id: '$account_id', activities: { $sum: 1 } } }, { $sort: { activities: -1 } }, { $limit: 50 }]);
        const quiet = await m.CrmAccount.find(and({ archived: false, lifecycle: { $in: ['onboarding', 'active', 'at_risk', 'trial'] }, $or: [{ last_contact_at: null }, { last_contact_at: { $lt: new Date(Date.now() - 30 * DAY) } }] }, accountScope(a))).select('account_id name last_contact_at').limit(100).lean();
        return { most_active: rows.map((r: any) => ({ account_id: r._id, activities: r.activities })), no_contact_30_days: quiet };
      },
    },
    health: {
      perm: 'account.read', definition: 'Explainable health scores: distribution, and accounts scoring under 40 (offline status is never a factor).',
      run: async a => {
        const rows = await m.CrmAccount.find(and({ archived: false, 'health.score': { $ne: null } }, accountScope(a))).select('account_id name health.score lifecycle').limit(5000).lean();
        const dist = { '0-39': 0, '40-69': 0, '70-100': 0 };
        for (const r of rows as any[]) { const sc = r.health.score; if (sc < 40) dist['0-39']++; else if (sc < 70) dist['40-69']++; else dist['70-100']++; }
        return { distribution: dist, at_risk: (rows as any[]).filter(r => r.health.score < 40).map(r => ({ account_id: r.account_id, name: r.name, score: r.health.score, lifecycle: r.lifecycle })) };
      },
    },
  };

  op('get', '/reports', 'report.read', 'Available reports and their definitions', async (req: AgentRequest, res: Response) => {
    res.json({ reports: Object.entries(REPORTS).filter(([, r]) => req.agent!.perms.has(r.perm as any)).map(([key, r]) => ({ key, definition: r.definition })) });
  });

  op('get', '/reports/:reportKey', 'report.read', 'Run an allow-listed report (days=7..365)', async (req: AgentRequest, res: Response) => {
    const r = REPORTS[String(req.params.reportKey)];
    if (!r) throw new ApiError(404, 'not_found', 'Unknown report.');
    if (!req.agent!.perms.has(r.perm as any)) throw new ApiError(403, 'forbidden', 'Your role cannot see this report.');
    const days = Math.min(365, Math.max(7, Number(req.query.days) || 30));
    res.json({ report: String(req.params.reportKey), definition: r.definition, window_days: days, generated_at: new Date(), data: await r.run(req.agent!, new Date(Date.now() - days * DAY)) });
  });

  // ───────────── exports ─────────────

  const EXPORTS: Record<string, { perm: string; columns: string[]; rows: (a: Agent, filters: any) => Promise<any[]> }> = {
    accounts: { perm: 'account.read', columns: ['account_id', 'name', 'lifecycle', 'business_type', 'city', 'state', 'account_owner_name', 'team_id', 'source', 'tags', 'health_score', 'last_contact_at', 'created_at'],
      rows: async (a, f) => (await m.CrmAccount.find(and({ archived: false, ...(f.lifecycle ? { lifecycle: String(f.lifecycle) } : {}) }, accountScope(a))).limit(5001).lean()).map((x: any) => ({ ...x, health_score: x.health?.score, created_at: x.createdAt })) },
    contacts: { perm: 'contact.read', columns: ['contact_id', 'account_id', 'name', 'title', 'email', 'phone', 'preferred_channel', 'is_primary', 'masked'],
      rows: async a => (await m.CrmContact.find(and({ archived: false }, await accessibleFilter(a))).limit(5001).lean()).map((c: any) => contactView(c, a)) },
    leads: { perm: 'lead.read', columns: ['lead_id', 'company_name', 'contact_name', 'email', 'phone', 'source', 'status', 'owner_name', 'next_action_at', 'created_at'],
      rows: async a => (await m.CrmLead.find(and({ archived: false }, leadScope(a))).limit(5001).lean()).map((l: any) => ({ ...leadView(l, a), created_at: l.createdAt })) },
    deals: { perm: 'deal.read', columns: ['deal_id', 'account_id', 'title', 'stage_id', 'status', 'owner_name', 'amount_minor', 'currency', 'expected_close_at', 'closed_at', 'lost_reason'],
      rows: async a => m.CrmDeal.find(and({ archived: false }, await dealScope(a))).limit(5001).lean() },
    tasks: { perm: 'task.read', columns: ['task_id', 'account_id', 'title', 'assignee_name', 'status', 'priority', 'due_at', 'completed_at'],
      rows: async a => m.CrmTask.find(and({ archived: false }, await taskScope(a))).limit(5001).lean() },
    renewals: { perm: 'renewal.read', columns: ['renewal_id', 'account_id', 'due_at', 'status', 'amount_minor', 'currency', 'commercial_reference', 'owner_name'],
      rows: async a => m.CrmRenewal.find(and({ archived: false }, await accessibleFilter(a, [{ owner_id: a.id }]))).limit(5001).lean() },
  };

  op('post', '/exports', 'crm.export', 'Queue a bounded CSV export (≤ 5 000 rows, same access rules as lists, expires in 24 h; audited)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, { resource: { type: 'enum', values: Object.keys(EXPORTS), required: true }, filters: { type: 'object', maxKeys: 5 } });
    const spec = EXPORTS[b.resource];
    if (!req.agent!.perms.has(spec.perm as any)) throw new ApiError(403, 'forbidden', 'Your role cannot export this.');
    const ex = await m.CrmExport.create({ export_id: newId('exp'), resource: b.resource, filters: b.filters || {}, requested_by: actorOf(req.agent!), expires_at: new Date(Date.now() + DAY) });
    await audit(req, 'crm.export_requested', { details: { export_id: ex.export_id, resource: b.resource } });
    const agent = req.agent!;
    setImmediate(async () => {
      try {
        const rows = await spec.rows(agent, b.filters || {});
        const truncated = rows.length > 5000;
        await m.CrmExport.updateOne({ export_id: ex.export_id }, { $set: { status: 'ready', row_count: Math.min(rows.length, 5000), truncated, content: toCsv(spec.columns, rows.slice(0, 5000)) } });
      } catch (err: any) {
        await m.CrmExport.updateOne({ export_id: ex.export_id }, { $set: { status: 'failed', error: String(err?.message || err).slice(0, 200) } });
      }
    });
    res.status(202).json({ export: { export_id: ex.export_id, status: 'queued', resource: b.resource, expires_at: ex.expires_at } });
  });

  const loadExport = async (a: Agent, id: string) => {
    const ex: any = await m.CrmExport.findOne({ export_id: String(id) });
    if (!ex || (ex.requested_by.id !== a.id && !a.perms.has('agent.manage')) || ex.expires_at < new Date()) throw new ApiError(404, 'not_found', 'Export not found or expired.');
    if (!a.perms.has(EXPORTS[ex.resource]?.perm as any)) throw new ApiError(403, 'forbidden', 'Your role can no longer export this.');
    return ex;
  };

  op('get', '/exports/:id', 'crm.export', 'Export status', async (req: AgentRequest, res: Response) => {
    const ex = await loadExport(req.agent!, String(req.params.id));
    res.json({ export: { export_id: ex.export_id, resource: ex.resource, status: ex.status, row_count: ex.row_count, truncated: ex.truncated, error: ex.error, expires_at: ex.expires_at, created_at: ex.createdAt } });
  });

  op('get', '/exports/:id/download', 'crm.export', 'Download a ready export (access re-checked; audited)', async (req: AgentRequest, res: Response) => {
    const ex = await loadExport(req.agent!, String(req.params.id));
    if (ex.status !== 'ready') throw new ApiError(409, 'not_ready', `Export is ${ex.status}.`);
    await m.CrmExport.updateOne({ export_id: ex.export_id }, { $set: { downloaded_at: new Date() } });
    await audit(req, 'crm.export_downloaded', { details: { export_id: ex.export_id, resource: ex.resource, rows: ex.row_count } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="invyox-${ex.resource}-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(ex.content);
  });

  // ───────────── external integrations ─────────────

  const integrationView = (x: any) => ({
    integration_id: x.integration_id, provider: x.provider, name: x.name, status: x.status, scopes: x.scopes, mapping_version: x.mapping_version,
    last_success_at: x.last_success_at || null, last_error: x.last_error || '', connected: x.status === 'connected', has_credentials: Boolean(x.secret_enc),
    webhook_url: `/v1/integrations/${x.provider}/webhooks/${x.integration_id}`, created_at: x.createdAt, disconnected_at: x.disconnected_at || null, version: x.version,
  });
  const requireIntegrations = () => { if (!ctx.features.crm_integrations) throw new ApiError(503, 'feature_disabled', 'External CRM integrations are switched off (CRM_INTEGRATIONS_ENABLED).'); };
  const callbackPath = '/v1/console/crm/integrations/oauth/callback';

  op('get', '/integrations', 'integration.read', 'Configured integrations (secrets are never returned)', async (_req: AgentRequest, res: Response) => {
    res.json({
      items: (await m.CrmIntegration.find({ archived: false }).sort({ createdAt: -1 }).lean()).map(integrationView),
      providers: Object.values(PROVIDERS).map(p => ({ id: p.id, label: p.label, scopes: p.scopes })),
      enabled: ctx.features.crm_integrations,
    });
  });

  op('post', '/integrations', 'integration.manage', 'Add an integration for an approved provider (webhook secret shown once)', async (req: AgentRequest, res: Response) => {
    requireIntegrations();
    const b = parseBody(req.body, { provider: { type: 'enum', values: Object.keys(PROVIDERS), required: true }, name: { type: 'string', max: 60, required: true } });
    const webhookSecret = newToken();
    const x = await m.CrmIntegration.create({
      integration_id: newId('int'), provider: b.provider, name: b.name, scopes: PROVIDERS[b.provider].scopes, webhook_secret_enc: ctx.box.seal(webhookSecret),
      created_by: actorOf(req.agent!), updated_by: actorOf(req.agent!),
    });
    await audit(req, 'crm.integration_created', { details: { integration_id: x.integration_id, provider: b.provider } });
    res.status(201).json({ integration: integrationView(x), webhook_secret: webhookSecret });
  });

  op('post', '/integrations/:id/connect', 'integration.manage', 'Start OAuth: returns the provider authorise URL with a one-time state bound to your session', async (req: AgentRequest, res: Response) => {
    requireIntegrations();
    const x: any = await m.CrmIntegration.findOne({ integration_id: String(req.params.id), archived: false }).lean();
    if (!x) throw new ApiError(404, 'not_found', 'Integration not found.');
    const state = newToken();
    await m.CrmOAuthState.create({ state_hash: sha256(state), integration_id: x.integration_id, session_id: req.agent!.session_id, agent_id: req.agent!.id, expires_at: new Date(Date.now() + 10 * 60_000) });
    const redirectUri = `${req.protocol}://${req.get('host')}${callbackPath}`;
    res.json({ authorize_url: PROVIDERS[x.provider].authorizeUrl({ state, redirectUri }) });
  });

  op('get', '/integrations/oauth/mock-authorize', 'integration.manage', 'Mock provider consent screen (development only) — redirects back with a code', async (req: AgentRequest, res: Response) => {
    requireIntegrations();
    const redirect = str(req.query.redirect_uri, 300);
    // Exact registered redirect URI only
    if (redirect !== `${req.protocol}://${req.get('host')}${callbackPath}`) throw new ApiError(400, 'invalid_redirect', 'redirect_uri is not registered.');
    res.redirect(302, `${redirect}?code=mock_code_${crypto.randomBytes(8).toString('hex')}&state=${encodeURIComponent(str(req.query.state, 200))}`);
  });

  op('get', '/integrations/oauth/callback', 'integration.manage', 'OAuth callback: checks the one-time state against your session, stores sealed tokens', async (req: AgentRequest, res: Response) => {
    requireIntegrations();
    const st: any = await m.CrmOAuthState.findOneAndDelete({ state_hash: sha256(str(req.query.state, 200)), expires_at: { $gt: new Date() } }).lean();
    if (!st || st.session_id !== req.agent!.session_id || st.agent_id !== req.agent!.id) throw new ApiError(400, 'invalid_state', 'This connection link expired or was started from another sign-in. Start again.');
    const x: any = await m.CrmIntegration.findOne({ integration_id: st.integration_id }).lean();
    if (!x) throw new ApiError(404, 'not_found', 'Integration not found.');
    let tokens: any;
    try { tokens = await PROVIDERS[x.provider].exchangeCode(str(req.query.code, 200), `${req.protocol}://${req.get('host')}${callbackPath}`); } catch {
      await m.CrmIntegration.updateOne({ integration_id: x.integration_id }, { $set: { status: 'error', last_error: 'authorisation failed' } });
      throw new ApiError(400, 'oauth_failed', 'The provider did not accept the authorisation. Try connecting again.');
    }
    await m.CrmIntegration.updateOne({ integration_id: x.integration_id }, { $set: { status: 'connected', secret_enc: ctx.box.seal(JSON.stringify({ ...tokens, obtained_at: Date.now() })), last_error: '' }, $unset: { disconnected_at: 1 }, $inc: { version: 1 } });
    await audit(req, 'crm.integration_connected', { details: { integration_id: x.integration_id, provider: x.provider } });
    res.redirect(302, `/console/#/settings/integrations?connected=${encodeURIComponent(x.integration_id)}`);
  });

  op('post', '/integrations/:id/sync', 'integration.manage', 'Queue a sync (202); duplicate requests with the same Idempotency-Key return the same job', async (req: AgentRequest, res: Response) => {
    requireIntegrations();
    await idempotent(ctx, req, res, 'integration.sync', async () => {
      const x: any = await m.CrmIntegration.findOne({ integration_id: String(req.params.id), archived: false }).lean();
      if (!x) throw new ApiError(404, 'not_found', 'Integration not found.');
      if (x.status !== 'connected') throw new ApiError(409, 'not_connected', 'Connect the integration first.');
      const event_id = `integration.sync:${x.integration_id}:${crypto.randomUUID()}`;
      await ctx.events.emit('integration.sync', { integration_id: x.integration_id }, { event_id, target_id: x.integration_id });
      await audit(req, 'crm.integration_sync', { details: { integration_id: x.integration_id, event_id } });
      return { status: 202, body: { queued: true, event_id } };
    });
  });

  op('post', '/integrations/:id/disconnect', 'integration.manage', 'Disconnect: revoke at the provider, delete stored secrets, stop queued jobs', async (req: AgentRequest, res: Response) => {
    const x: any = await m.CrmIntegration.findOne({ integration_id: String(req.params.id) }).lean();
    if (!x) throw new ApiError(404, 'not_found', 'Integration not found.');
    if (x.secret_enc) await PROVIDERS[x.provider]?.revoke(JSON.parse(ctx.box.open(x.secret_enc))).catch(() => undefined);
    await m.CrmIntegration.updateOne({ integration_id: x.integration_id }, { $set: { status: 'disconnected', secret_enc: '', webhook_secret_enc: '', disconnected_at: new Date() }, $inc: { version: 1 } });
    const stopped = await m.CrmSyncEvent.updateMany({ target_id: x.integration_id, status: { $in: ['pending', 'processing'] } }, { $set: { status: 'dead', last_error: 'integration disconnected', purge_at: new Date(Date.now() + 30 * DAY) } });
    await audit(req, 'crm.integration_disconnected', { details: { integration_id: x.integration_id, jobs_stopped: stopped.modifiedCount } });
    res.json({ ok: true, jobs_stopped: stopped.modifiedCount });
  });

  // ───────────── event outbox operations ─────────────

  op('get', '/events', 'crm.events', 'CRM outbox events (status: pending|processing|done|dead)', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    if (req.query.status) f.status = str(req.query.status, 20);
    if (req.query.event_type) f.event_type = str(req.query.event_type, 60);
    const [items, counts] = await Promise.all([
      m.CrmSyncEvent.find(f).sort({ createdAt: -1 }).limit(200).lean(),
      m.CrmSyncEvent.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);
    const oldestPending: any = await m.CrmSyncEvent.findOne({ status: 'pending' }).sort({ createdAt: 1 }).select('createdAt').lean();
    res.json({ items, counts: Object.fromEntries(counts.map((c: any) => [c._id, c.n])), lag_seconds: oldestPending ? Math.round((Date.now() - new Date(oldestPending.createdAt).getTime()) / 1000) : 0 });
  });

  op('post', '/events/:id/replay', 'crm.events', 'Replay a dead-lettered event (consumers are idempotent)', async (req: AgentRequest, res: Response) => {
    const ev = await m.CrmSyncEvent.findOneAndUpdate({ event_id: String(req.params.id), status: 'dead' }, { $set: { status: 'pending', attempts: 0, next_attempt_at: new Date(), last_error: '' }, $unset: { purge_at: 1 } }, { new: true });
    if (!ev) throw new ApiError(404, 'not_found', 'No dead-lettered event with that id.');
    await audit(req, 'crm.event_replayed', { details: { event_id: ev.event_id } });
    res.json({ event: ev });
  });

  op('post', '/events/drain', 'crm.events', 'Process due events now', async (_req: AgentRequest, res: Response) => {
    res.json({ processed: await ctx.events.drain(500) });
  });

  op('post', '/reconcile', 'crm.events', 'Re-derive events a crash may have dropped (idempotent)', async (req: AgentRequest, res: Response) => {
    const emitted = await reconcile(ctx, Math.min(365, Number(req.body?.days) || 30));
    await audit(req, 'crm.reconciled', { details: { emitted } });
    res.json({ emitted });
  });

  op('post', '/automation/run', 'crm.events', 'Run time-based automation now (renewal reminders, blocker escalations, trial endings)', async (req: AgentRequest, res: Response) => {
    const r = await runScheduledAutomation(ctx);
    await audit(req, 'crm.automation_run', { details: r });
    res.json(r);
  });

  op('get', '/automation/runs', 'crm.events', 'Recent automation runs and outcomes', async (_req: AgentRequest, res: Response) => {
    res.json({ items: await m.CrmAutomationRun.find().sort({ createdAt: -1 }).limit(200).lean() });
  });

  return router;
}
