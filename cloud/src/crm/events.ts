import crypto from 'crypto';
import { CloudContext, EventBus } from '../context';
import { newId } from '../signing';
import { computeHealth } from './health';

/**
 * CRM event outbox and its consumers.
 *
 * Producers (support flows, connector, CRM routes) call `ctx.events.emit()` AFTER their domain write
 * succeeded, with a deterministic `event_id` where the event can be re-derived (so reconciliation and
 * retries are idempotent). Without MongoDB transactions a crash between the write and the emit can drop
 * an event; `reconcile()` re-derives the important ones (store links, ticket events) from source data.
 *
 * Consumers write timeline rows (one per event, keyed by event_id — never one per heartbeat) and run
 * allow-listed automation rules. Failures retry with exponential backoff + jitter and are dead-lettered
 * after MAX_ATTEMPTS; dead events can be replayed from the console.
 */

export const MAX_ATTEMPTS = 5;
const DAY = 86_400_000;

type Handler = (ctx: CloudContext, ev: any) => Promise<string | void>;
const extraHandlers: { prefix: string; fn: Handler }[] = [];
/** Integrations register their own event types (e.g. "integration.sync", "webhook.mock"). */
export const registerEventHandler = (prefix: string, fn: Handler) => { extraHandlers.push({ prefix, fn }); };

export const ONBOARDING_TEMPLATE = {
  version: 'retail-v1',
  items: [
    'Software ID issued and setup PIN shared',
    'InVenTO installed and Software ID claimed',
    'Store profile, GST and invoice format configured',
    'Stock imported or first items added',
    'Printer and barcode scanner tested',
    'Staff accounts and permissions created',
    'First real bill created',
    'Owner trained on backups and Support',
  ],
};

export const newOnboardingItems = () => ONBOARDING_TEMPLATE.items.map((title, i) => ({ item_id: `it${i + 1}`, title, status: 'todo' as const }));

const systemActor = { kind: 'system', name: 'InvyoX' };

/** The account an installation belongs to; on activation an unlinked store gets a new account. */
export const ensureAccountForStore = async (ctx: CloudContext, store_id: string, create: boolean) => {
  const { m } = ctx;
  const link: any = await m.CrmStoreLink.findOne({ store_id }).lean();
  if (link) return link.account_id as string;
  if (!create) return null;
  const st: any = await m.Store.findOne({ store_id }).lean();
  if (!st) return null;
  const name = st.business_name || st.software_id || store_id;
  const account = await m.CrmAccount.create({
    account_id: newId('acc'), name, name_lc: name.toLowerCase(), lifecycle: st.plan === 'trial' ? 'trial' : 'onboarding',
    business_type: st.business_type || '', city: st.city || '', state: st.state || '', source: 'activation',
    created_by: systemActor, lifecycle_history: [{ from: '', to: st.plan === 'trial' ? 'trial' : 'onboarding', reason: 'Store activated', at: new Date(), by: systemActor }],
  });
  try {
    await m.CrmStoreLink.create({ store_id, account_id: account.account_id, linked_by: systemActor, linked_at: new Date() });
    return account.account_id as string;
  } catch (err: any) {
    // Linked concurrently by someone else: keep theirs, drop the account we just made
    if (err?.code !== 11000) throw err;
    await m.CrmAccount.deleteOne({ account_id: account.account_id });
    return ((await m.CrmStoreLink.findOne({ store_id }).lean()) as any)?.account_id || null;
  }
};

const timeline = async (ctx: CloudContext, ev: any, account_id: string, row: Record<string, any>) => {
  try {
    await ctx.m.CrmActivity.create({
      activity_id: newId('act'), event_id: ev.event_id, account_id, occurred_at: ev.payload?.at ? new Date(ev.payload.at) : ev.createdAt || new Date(),
      actor: ev.payload?.actor || systemActor, kind: 'system', visibility: 'internal', ...row,
    });
  } catch (err: any) {
    if (err?.code !== 11000) throw err;   // already written (replay) — idempotent
  }
};

/** Run an automation rule at most once per trigger. */
const automate = async (ctx: CloudContext, rule: string, trigger: string, fn: () => Promise<{ outcome: string; created?: { type: string; id: string } } | null>) => {
  if (!ctx.features.crm_automation) return;
  const run_id = newId('ar');
  try {
    await ctx.m.CrmAutomationRun.create({ run_id, rule, trigger, status: 'done', outcome: 'running' });
  } catch (err: any) {
    if (err?.code === 11000) return;   // this trigger already ran
    throw err;
  }
  try {
    const r = await fn();
    await ctx.m.CrmAutomationRun.updateOne({ run_id }, { $set: { status: r ? 'done' : 'skipped', outcome: r?.outcome || 'nothing to do', created: r?.created } });
  } catch (err: any) {
    await ctx.m.CrmAutomationRun.updateOne({ run_id }, { $set: { status: 'failed', outcome: String(err?.message || err).slice(0, 300) } });
    throw err;
  }
};

const ownerOf = async (ctx: CloudContext, account_id: string) => {
  const a: any = await ctx.m.CrmAccount.findOne({ account_id }).select('account_owner_id account_owner_name team_id').lean();
  return { id: a?.account_owner_id || '', name: a?.account_owner_name || '', team: a?.team_id || '' };
};

const handlers: Record<string, Handler> = {
  async 'software_id.issued'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (!acc) return 'store not linked to an account yet';
    await timeline(ctx, ev, acc, { store_id: ev.payload.store_id, summary: `Software ID ${ev.payload.software_id} issued — waiting for setup`, ref: { type: 'store', id: ev.payload.store_id } });
  },
  async 'store.activated'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, true);
    if (!acc) return 'store missing';
    await timeline(ctx, ev, acc, { store_id: ev.payload.store_id, summary: `Store activated (${ev.payload.software_id || ev.payload.store_id})`, ref: { type: 'store', id: ev.payload.store_id } });
    await ctx.m.CrmOnboarding.updateMany(
      { account_id: acc, archived: false, status: { $ne: 'completed' }, 'items.item_id': 'it2', 'items.status': { $ne: 'done' } },
      { $set: { 'items.$[i].status': 'done', 'items.$[i].completed_at': new Date(), 'items.$[i].evidence': `Claimed by store ${ev.payload.store_id}`, 'items.$[i].completed_by': systemActor } },
      { arrayFilters: [{ 'i.item_id': 'it2' }] },
    );
  },
  async 'store.health_changed'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (!acc) return 'no account';
    await timeline(ctx, ev, acc, { store_id: ev.payload.store_id, summary: `Store health ${ev.payload.from || 'unknown'} → ${ev.payload.to}`, ref: { type: 'store', id: ev.payload.store_id } });
  },
  async 'store.back_online'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (!acc) return 'no account';
    await timeline(ctx, ev, acc, { store_id: ev.payload.store_id, summary: `Store checked in again after ${ev.payload.offline_hours} h offline`, ref: { type: 'store', id: ev.payload.store_id } });
  },
  async 'store.plan_changed'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (!acc) return 'no account';
    await timeline(ctx, ev, acc, { store_id: ev.payload.store_id, summary: `Plan changed ${ev.payload.from} → ${ev.payload.to} (plan code)`, ref: { type: 'store', id: ev.payload.store_id } });
  },
  async 'ticket.created'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (!acc) return 'no account';
    await ctx.m.SupportTicket.updateOne({ ticket_id: ev.payload.ticket_id, account_id: '' }, { $set: { account_id: acc } });
    await timeline(ctx, ev, acc, { kind: 'support', store_id: ev.payload.store_id, ticket_id: ev.payload.ticket_id, summary: `Ticket #${ev.payload.number} opened (${ev.payload.category}, ${ev.payload.severity})`, ref: { type: 'ticket', id: ev.payload.ticket_id } });
  },
  async 'ticket.owner_replied'(ctx, ev) {
    if (!ev.payload.reopened) return 'not a reopen';
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (!acc) return 'no account';
    await timeline(ctx, ev, acc, { kind: 'support', ticket_id: ev.payload.ticket_id, store_id: ev.payload.store_id, summary: `Ticket #${ev.payload.number} reopened by the owner`, ref: { type: 'ticket', id: ev.payload.ticket_id } });
  },
  async 'ticket.agent_replied'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (!acc) return 'no account';
    // A human reply is contact with the customer (AI acknowledgements never get here)
    await ctx.m.CrmAccount.updateOne({ account_id: acc, $or: [{ last_contact_at: null }, { last_contact_at: { $lt: new Date(ev.payload.at) } }] }, { $set: { last_contact_at: new Date(ev.payload.at) } });
    if (!ev.payload.first) return 'not the first reply';
    await timeline(ctx, ev, acc, { kind: 'support', ticket_id: ev.payload.ticket_id, store_id: ev.payload.store_id, summary: `First reply on ticket #${ev.payload.number} by ${ev.payload.actor?.name || 'support'}`, ref: { type: 'ticket', id: ev.payload.ticket_id } });
  },
  async 'ticket.resolved'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (acc) await timeline(ctx, ev, acc, { kind: 'support', ticket_id: ev.payload.ticket_id, store_id: ev.payload.store_id, summary: `Ticket #${ev.payload.number} ${ev.payload.status}`, ref: { type: 'ticket', id: ev.payload.ticket_id } });
    await automate(ctx, 'ticket_resolved_follow_up', `ticket:${ev.payload.ticket_id}:${ev.payload.reopen_count || 0}`, async () => {
      if (!['resolved'].includes(ev.payload.status) || ev.payload.category === 'feature_request') return null;
      const owner = acc ? await ownerOf(ctx, acc) : { id: '', name: '', team: '' };
      const assignee = ev.payload.assignee?.id ? ev.payload.assignee : owner;
      const task = await ctx.m.CrmTask.create({
        task_id: newId('task'), account_id: acc || '', title: `Follow up: ticket #${ev.payload.number}`, notes: 'Check the fix worked for the owner.',
        assignee_id: assignee.id || '', assignee_name: assignee.name || '', team_id: owner.team, due_at: new Date(Date.now() + 3 * DAY), priority: 'normal',
        related: { type: 'ticket', id: ev.payload.ticket_id }, created_by: systemActor, automation_run_id: ev.event_id,
      });
      await ctx.m.SupportTicket.updateOne({ ticket_id: ev.payload.ticket_id }, { $addToSet: { 'related.task_ids': task.task_id } });
      return { outcome: 'follow-up task created', created: { type: 'task', id: task.task_id } };
    });
  },
  async 'diagnostic.created'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (!acc) return 'no account';
    await timeline(ctx, ev, acc, { kind: 'support', store_id: ev.payload.store_id, ticket_id: ev.payload.ticket_id || '', summary: `Report collected: ${ev.payload.kind}`, ref: { type: 'diagnostic', id: ev.payload.bundle_id } });
  },
  async 'session.event'(ctx, ev) {
    const acc = await ensureAccountForStore(ctx, ev.payload.store_id, false);
    if (!acc) return 'no account';
    await timeline(ctx, ev, acc, { kind: 'support', store_id: ev.payload.store_id, summary: `Support session ${ev.payload.what}${ev.payload.agent ? ` (${ev.payload.agent})` : ''}`, ref: { type: 'session', id: ev.payload.session_id } });
  },
  async 'deal.won'(ctx, ev) {
    await timeline(ctx, ev, ev.payload.account_id, { deal_id: ev.payload.deal_id, summary: `Deal won: ${ev.payload.title}`, ref: { type: 'deal', id: ev.payload.deal_id } });
    await automate(ctx, 'deal_won_onboarding', `deal:${ev.payload.deal_id}`, async () => {
      const open = await ctx.m.CrmOnboarding.exists({ account_id: ev.payload.account_id, archived: false, status: { $ne: 'completed' } });
      if (open) return null;
      const owner = await ownerOf(ctx, ev.payload.account_id);
      const ob = await ctx.m.CrmOnboarding.create({
        onboarding_id: newId('onb'), account_id: ev.payload.account_id, template_version: ONBOARDING_TEMPLATE.version, status: 'draft',
        owner_id: owner.id, items: newOnboardingItems(), created_by: systemActor, automation_run_id: ev.event_id,
      });
      return { outcome: 'onboarding draft created (no licence change)', created: { type: 'onboarding', id: ob.onboarding_id } };
    });
  },
  async 'deal.lost'(ctx, ev) {
    await timeline(ctx, ev, ev.payload.account_id, { deal_id: ev.payload.deal_id, summary: `Deal lost: ${ev.payload.title}${ev.payload.lost_reason ? ` — ${ev.payload.lost_reason}` : ''}`, ref: { type: 'deal', id: ev.payload.deal_id } });
  },
  async 'lead.converted'(ctx, ev) {
    await timeline(ctx, ev, ev.payload.account_id, { deal_id: ev.payload.deal_id || '', summary: `Lead converted (${ev.payload.source || 'unknown source'})`, ref: { type: 'lead', id: ev.payload.lead_id } });
  },
  async 'onboarding.completed'(ctx, ev) {
    await timeline(ctx, ev, ev.payload.account_id, { summary: 'Onboarding completed', ref: { type: 'onboarding', id: ev.payload.onboarding_id } });
  },
};

const handlerFor = (type: string): Handler | undefined => handlers[type] || extraHandlers.find(h => type.startsWith(h.prefix))?.fn;

const backoffMs = (attempts: number) => Math.min(30 * 60_000, 2000 * 2 ** attempts) * (0.75 + Math.random() * 0.5);

export const createEventBus = (ctx: CloudContext): EventBus => {
  const bus: EventBus = {
    async emit(type, payload, opts = {}) {
      if (!ctx.features.crm) return;
      try {
        await ctx.m.CrmSyncEvent.create({
          event_id: opts.event_id || `${type}:${crypto.randomUUID()}`, source: opts.source || 'cloud', event_type: type,
          payload: { at: new Date().toISOString(), ...payload }, target_id: opts.target_id || '', next_attempt_at: new Date(),
        });
      } catch (err: any) {
        if (err?.code === 11000) return;   // same event already recorded
        ctx.logger.log('error', 'crm event not recorded', { type, message: String(err?.message || err).slice(0, 200) });
      }
    },
    async drain(max = 200) {
      if (!ctx.features.crm) return 0;
      let done = 0;
      for (; done < max; done++) {
        const now = new Date();
        const ev: any = await ctx.m.CrmSyncEvent.findOneAndUpdate(
          { $or: [{ status: 'pending', next_attempt_at: { $lte: now } }, { status: 'processing', locked_until: { $lt: now } }] },
          { $set: { status: 'processing', locked_until: new Date(now.getTime() + 60_000) }, $inc: { attempts: 1 } },
          { sort: { next_attempt_at: 1 }, new: true },
        ).lean();
        if (!ev) break;
        try {
          const fn = handlerFor(ev.event_type);
          const note = fn ? await fn(ctx, ev) : 'no consumer';
          await ctx.m.CrmSyncEvent.updateOne({ _id: ev._id }, {
            $set: { status: 'done', processed_at: new Date(), last_error: typeof note === 'string' ? note : '', purge_at: new Date(Date.now() + 30 * DAY) },
            $unset: { locked_until: 1 },
          });
          const acc = ev.payload?.account_id || (ev.payload?.store_id ? await ensureAccountForStore(ctx, ev.payload.store_id, false) : null);
          if (acc && /^(ticket|store|onboarding|deal)\./.test(ev.event_type)) await computeHealth(ctx, acc).catch(() => undefined);
        } catch (err: any) {
          const dead = ev.attempts >= MAX_ATTEMPTS;
          await ctx.m.CrmSyncEvent.updateOne({ _id: ev._id }, {
            $set: {
              status: dead ? 'dead' : 'pending', last_error: String(err?.message || err).slice(0, 300),
              next_attempt_at: new Date(Date.now() + backoffMs(ev.attempts)), ...(dead ? { purge_at: new Date(Date.now() + 90 * DAY) } : {}),
            },
            $unset: { locked_until: 1 },
          });
          ctx.logger.log(dead ? 'error' : 'warn', dead ? 'crm event dead-lettered' : 'crm event failed, will retry', { event_id: ev.event_id, attempts: ev.attempts });
        }
      }
      return done;
    },
  };
  return bus;
};

/**
 * Time-based automation (renewal reminders, prolonged blockers, trial endings) and task reminders.
 * Bounded per run; every rule is idempotent per trigger. Never sends outreach or runs remote commands.
 */
export const runScheduledAutomation = async (ctx: CloudContext, now = new Date()) => {
  if (!ctx.features.crm || !ctx.features.crm_automation) return { renewals: 0, blockers: 0, trials: 0 };
  const { m } = ctx;
  let renewals = 0; let blockers = 0; let trials = 0;
  const due = await m.CrmRenewal.find({ archived: false, status: 'upcoming', reminder_task_id: '', due_at: { $lte: new Date(now.getTime() + 30 * DAY) } }).limit(100).lean();
  for (const r of due as any[]) {
    await automate(ctx, 'renewal_due_reminder', `renewal:${r.renewal_id}`, async () => {
      const owner = r.owner_id ? { id: r.owner_id, name: r.owner_name } : await ownerOf(ctx, r.account_id);
      const task = await m.CrmTask.create({
        task_id: newId('task'), account_id: r.account_id, title: `Renewal due ${new Date(r.due_at).toISOString().slice(0, 10)}`,
        notes: 'Contact the customer about renewal. Plan or licence changes go through a plan code.', assignee_id: owner.id || '', assignee_name: owner.name || '',
        due_at: new Date(Math.max(now.getTime(), new Date(r.due_at).getTime() - 7 * DAY)), priority: 'high', related: { type: 'renewal', id: r.renewal_id }, created_by: systemActor,
      });
      await m.CrmRenewal.updateOne({ renewal_id: r.renewal_id }, { $set: { reminder_task_id: task.task_id } });
      renewals++;
      return { outcome: 'renewal reminder task', created: { type: 'task', id: task.task_id } };
    });
  }
  const stuck = await m.CrmOnboarding.find({ archived: false, status: { $ne: 'completed' }, items: { $elemMatch: { status: 'blocked', blocked_since: { $lte: new Date(now.getTime() - 3 * DAY) } } } }).limit(100).lean();
  for (const o of stuck as any[]) {
    for (const item of (o.items || []).filter((i: any) => i.status === 'blocked' && i.blocked_since && new Date(i.blocked_since) <= new Date(now.getTime() - 3 * DAY))) {
      await automate(ctx, 'blocker_escalation', `blocker:${o.onboarding_id}:${item.item_id}:${new Date(item.blocked_since).getTime()}`, async () => {
        const owner = await ownerOf(ctx, o.account_id);
        const task = await m.CrmTask.create({
          task_id: newId('task'), account_id: o.account_id, title: `Escalation: onboarding blocked — ${item.title}`, notes: `Blocked since ${new Date(item.blocked_since).toISOString().slice(0, 10)}: ${item.blocker}`,
          assignee_id: owner.id, assignee_name: owner.name, team_id: owner.team, due_at: now, priority: 'urgent', related: { type: 'onboarding', id: o.onboarding_id }, created_by: systemActor,
        });
        blockers++;
        return { outcome: 'escalation task', created: { type: 'task', id: task.task_id } };
      });
    }
  }
  const ending = await m.CrmAccount.find({ archived: false, lifecycle: 'trial', trial_ends_at: { $gte: now, $lte: new Date(now.getTime() + 7 * DAY) } }).limit(100).lean();
  for (const a of ending as any[]) {
    await automate(ctx, 'trial_ending', `trial:${a.account_id}:${new Date(a.trial_ends_at).getTime()}`, async () => {
      const task = await m.CrmTask.create({
        task_id: newId('task'), account_id: a.account_id, title: `Trial ends ${new Date(a.trial_ends_at).toISOString().slice(0, 10)} — talk about plans`,
        assignee_id: a.account_owner_id, assignee_name: a.account_owner_name, team_id: a.team_id, due_at: now, priority: 'high', related: { type: 'account', id: a.account_id }, created_by: systemActor,
      });
      trials++;
      return { outcome: 'trial ending task', created: { type: 'task', id: task.task_id } };
    });
  }
  return { renewals, blockers, trials };
};

/**
 * Re-derive events a crash may have dropped (deterministic ids make this idempotent): activation of
 * every active store, and tickets opened in the last `days`.
 */
export const reconcile = async (ctx: CloudContext, days = 30) => {
  const { m } = ctx;
  let emitted = 0;
  for (const st of await m.Store.find({ status: { $ne: 'issued' }, install_id: { $exists: true } }).select('store_id software_id').limit(5000).lean() as any[]) {
    if (await m.CrmStoreLink.exists({ store_id: st.store_id })) continue;
    await ctx.events.emit('store.activated', { store_id: st.store_id, software_id: st.software_id }, { event_id: `store.activated:${st.store_id}` });
    emitted++;
  }
  const since = new Date(Date.now() - days * DAY);
  for (const t of await m.SupportTicket.find({ createdAt: { $gte: since } }).select('ticket_id store_id number category severity').limit(5000).lean() as any[]) {
    await ctx.events.emit('ticket.created', { ticket_id: t.ticket_id, store_id: t.store_id, number: t.number, category: t.category, severity: t.severity }, { event_id: `ticket.created:${t.ticket_id}` });
    emitted++;
  }
  return emitted;
};
