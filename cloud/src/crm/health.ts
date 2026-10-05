import { CloudContext } from '../context';

/**
 * Explainable account health (0–100). Every point comes from a named factor shown to the agent, with
 * when it was computed. Deliberately NOT a factor: a store being offline. InVenTO is offline-first,
 * so a quiet store is not a churning customer.
 */

export interface HealthFactor { key: string; label: string; points: number; detail: string }

const DAY = 86_400_000;
const BASE = 70;

export const computeHealth = async (ctx: CloudContext, accountId: string, now = new Date()) => {
  const { m } = ctx;
  const account: any = await m.CrmAccount.findOne({ account_id: accountId }).lean();
  if (!account) return null;
  const storeIds = (await m.CrmStoreLink.find({ account_id: accountId }).select('store_id').lean()).map((l: any) => l.store_id);
  const since30 = new Date(now.getTime() - 30 * DAY);
  const [openTickets, recentTickets, onboarding, renewals, stores, feedback] = await Promise.all([
    storeIds.length ? m.SupportTicket.find({ store_id: { $in: storeIds }, status: { $nin: ['resolved', 'closed'] } }).select('severity').lean() : [],
    storeIds.length ? m.SupportTicket.find({ store_id: { $in: storeIds }, createdAt: { $gte: since30 } }).select('module category').lean() : [],
    m.CrmOnboarding.find({ account_id: accountId, archived: false, status: { $ne: 'completed' } }).select('items status').lean(),
    m.CrmRenewal.find({ account_id: accountId, archived: false, status: { $in: ['upcoming', 'contacted'] }, due_at: { $lt: now } }).select('due_at').lean(),
    storeIds.length ? m.Store.find({ store_id: { $in: storeIds } }).select('status claim_expires_at').lean() : [],
    m.CrmActivity.find({ account_id: accountId, occurred_at: { $gte: new Date(now.getTime() - 90 * DAY) }, sentiment: { $in: ['positive', 'negative'] } }).select('sentiment').lean(),
  ]);

  const factors: HealthFactor[] = [];
  const add = (key: string, label: string, points: number, detail: string) => { if (points) factors.push({ key, label, points, detail }); };

  const urgent = openTickets.filter((t: any) => t.severity === 'urgent').length;
  const high = openTickets.filter((t: any) => t.severity === 'high').length;
  add('open_urgent', 'Open urgent tickets', -Math.min(40, urgent * 20), `${urgent} unresolved urgent`);
  add('open_high', 'Open high-priority tickets', -Math.min(20, high * 8), `${high} unresolved high`);

  const byModule = new Map<string, number>();
  for (const t of recentTickets as any[]) byModule.set(t.module, (byModule.get(t.module) || 0) + 1);
  const repeated = [...byModule.entries()].filter(([, n]) => n >= 3);
  add('repeated_incidents', 'Repeated incidents', repeated.length ? -10 : 0, repeated.map(([mod, n]) => `${n}× ${mod}`).join(', '));

  const blocked = (onboarding as any[]).flatMap(o => (o.items || []).filter((i: any) => i.status === 'blocked'));
  add('onboarding_blockers', 'Onboarding blockers', blocked.length ? -Math.min(20, 10 + 5 * (blocked.length - 1)) : 0, `${blocked.length} blocked step(s)`);

  add('overdue_renewal', 'Overdue renewal', renewals.length ? -20 : 0, `${renewals.length} renewal(s) past due`);

  const disabled = (stores as any[]).filter(s => s.status === 'disabled').length;
  add('licence', 'Licence state', disabled ? -25 : 0, `${disabled} store(s) disabled`);
  const setupLapsed = (stores as any[]).filter(s => s.status === 'issued' && s.claim_expires_at && new Date(s.claim_expires_at) < now).length;
  add('setup', 'Setup not completed', setupLapsed ? -10 : 0, `${setupLapsed} Software ID(s) never set up`);

  const last = account.last_contact_at ? new Date(account.last_contact_at) : null;
  if (last && now.getTime() - last.getTime() <= 30 * DAY) add('recent_contact', 'Recent human contact', 10, `last contact ${Math.round((now.getTime() - last.getTime()) / DAY)} day(s) ago`);
  else if (!last || now.getTime() - last.getTime() > 90 * DAY) add('no_contact', 'No recent human contact', -10, last ? 'over 90 days' : 'never recorded');

  const pos = (feedback as any[]).filter(f => f.sentiment === 'positive').length;
  const neg = (feedback as any[]).filter(f => f.sentiment === 'negative').length;
  add('feedback', 'Customer feedback', Math.max(-15, Math.min(15, (pos - neg) * 5)), `${pos} positive, ${neg} negative (90 days)`);

  const computed = Math.max(0, Math.min(100, BASE + factors.reduce((s, f) => s + f.points, 0)));
  const override = account.health?.override;
  const overrideActive = override?.score !== undefined && override?.score !== null && (!override.until || new Date(override.until) > now);
  const health = {
    score: overrideActive ? override.score : computed,
    computed_score: computed,
    base: BASE,
    factors,
    computed_at: now,
    override: overrideActive ? override : undefined,
    // Suggestion only — lifecycle changes stay a human decision with a recorded reason
    suggests_at_risk: (overrideActive ? override.score : computed) < 40,
  };
  await m.CrmAccount.updateOne({ account_id: accountId }, { $set: { 'health.score': health.score, 'health.factors': factors, 'health.computed_at': now } });
  return health;
};
