import { CloudModels } from './models';

/**
 * Support SLAs, in calendar time (a business-hours calendar is a later policy option).
 * Targets come from the ticket's plan-specific policy if one exists, else the default policy.
 */

export type Severity = 'low' | 'normal' | 'high' | 'urgent';
export type SlaState = 'ok' | 'at_risk' | 'breached' | 'met';
export interface SlaTargets { [sev: string]: { first_response_min: number; resolution_min: number } }

export const DEFAULT_SLA_TARGETS: SlaTargets = {
  urgent: { first_response_min: 15, resolution_min: 4 * 60 },
  high: { first_response_min: 60, resolution_min: 24 * 60 },
  normal: { first_response_min: 4 * 60, resolution_min: 3 * 24 * 60 },
  low: { first_response_min: 24 * 60, resolution_min: 7 * 24 * 60 },
};

export const CLOSED_STATUSES = ['resolved', 'closed'];
const MIN = 60_000;

/** The policy for a plan: a plan-specific active policy, else the default ('*') one, else built-in targets. */
export const targetsFor = async (m: CloudModels, plan: string): Promise<{ policy_id: string; targets: SlaTargets }> => {
  const policies = await m.SlaPolicy.find({ active: true, plan: { $in: [plan || '', '*'] } }).lean();
  const p: any = policies.find(x => x.plan === plan) || policies.find(x => x.plan === '*');
  if (!p) return { policy_id: 'default', targets: DEFAULT_SLA_TARGETS };
  const targets: SlaTargets = {};
  for (const sev of Object.keys(DEFAULT_SLA_TARGETS)) targets[sev] = { ...DEFAULT_SLA_TARGETS[sev], ...(p.targets?.[sev] || {}) };
  return { policy_id: p.policy_id, targets };
};

export const dueDates = (createdAt: Date, severity: string, targets: SlaTargets) => {
  const t = targets[severity] || targets.normal;
  return {
    first_response_due_at: new Date(createdAt.getTime() + t.first_response_min * MIN),
    resolution_due_at: new Date(createdAt.getTime() + t.resolution_min * MIN),
  };
};

/** SLA state of a ticket at `now`. Closed tickets keep whether they met their targets. */
export const slaStateOf = (t: any, now = Date.now(), soonMinutes = 60): SlaState => {
  const frd = t.first_response_due_at ? new Date(t.first_response_due_at).getTime() : Infinity;
  const rd = t.resolution_due_at ? new Date(t.resolution_due_at).getTime() : Infinity;
  const fra = t.first_response_at ? new Date(t.first_response_at).getTime() : null;
  const firstMissed = t.first_response_breached || (fra === null ? now > frd : fra > frd);
  if (CLOSED_STATUSES.includes(t.status)) {
    const resolved = t.resolved_at ? new Date(t.resolved_at).getTime() : now;
    return firstMissed || resolved > rd ? 'breached' : 'met';
  }
  if (firstMissed || now > rd) return 'breached';
  const soon = soonMinutes * MIN;
  if ((fra === null && frd - now <= soon) || rd - now <= soon) return 'at_risk';
  return 'ok';
};

const open = { status: { $nin: CLOSED_STATUSES } };

/** MongoDB filter for an SLA state, evaluated at `now` (open tickets) or as recorded (closed ones). */
export const slaFilter = (state: string, now = new Date(), soonMinutes = 60): Record<string, any> | null => {
  const soon = new Date(now.getTime() + soonMinutes * MIN);
  const breached = [
    { first_response_at: null, first_response_due_at: { $lt: now } },
    { first_response_breached: true },
    { resolution_due_at: { $lt: now } },
  ];
  const atRisk = [
    { first_response_at: null, first_response_due_at: { $gte: now, $lte: soon } },
    { resolution_due_at: { $gte: now, $lte: soon } },
  ];
  switch (state) {
    case 'breached': return { $or: [{ ...open, $or: breached }, { status: { $in: CLOSED_STATUSES }, sla_state: 'breached' }] };
    case 'at_risk': return { ...open, $nor: breached, $or: atRisk };
    case 'ok': return { ...open, $nor: [...breached, ...atRisk] };
    case 'met': return { status: { $in: CLOSED_STATUSES }, sla_state: 'met' };
    default: return null;
  }
};

/** Add live SLA fields for display (`sla_state`, minutes left on each clock). */
export const withSla = (t: any, now = Date.now(), soonMinutes = 60) => {
  const minsLeft = (d?: Date) => (d ? Math.round((new Date(d).getTime() - now) / MIN) : null);
  return {
    ...t,
    sla_state: slaStateOf(t, now, soonMinutes),
    sla: {
      first_response_minutes_left: t.first_response_at ? null : minsLeft(t.first_response_due_at),
      resolution_minutes_left: CLOSED_STATUSES.includes(t.status) ? null : minsLeft(t.resolution_due_at),
    },
  };
};
