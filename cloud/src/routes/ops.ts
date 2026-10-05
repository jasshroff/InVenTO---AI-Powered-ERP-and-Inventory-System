import { Response } from 'express';
import { CloudContext } from '../context';
import { asyncRouter } from '../http';
import { AgentRequest, Registry } from '../console-kit';
import { slaFilter, CLOSED_STATUSES } from '../sla';
import { buildOpenApi } from '../openapi';

/**
 * Operations: request metrics, alert rules, command-failure analytics, CRM queue health and the
 * OpenAPI document generated from the operation registry.
 */

const DAY = 86_400_000;

export default function opsRoutes(ctx: CloudContext, registry: Registry) {
  const { m } = ctx;
  const router = asyncRouter();
  const { op } = registry.on(router);

  op('get', '/openapi.json', 'authenticated', 'This API, as OpenAPI 3.1 (every operation with the permission it needs)', (_req: AgentRequest, res: Response) => {
    res.json(buildOpenApi(registry));
  });

  op('get', '/ops/metrics', 'ops.read', 'Request counts, error rates and latency per route since this process started', (_req: AgentRequest, res: Response) => {
    res.json({ ...ctx.metrics.snapshot(), uptime_s: Math.round(process.uptime()), memory_mb: Math.round(process.memoryUsage().rss / 1048576) });
  });

  op('get', '/ops/command-failures', 'ops.read', 'Remote command outcomes by type and failure code (last 30 days)', async (_req: AgentRequest, res: Response) => {
    const since = new Date(Date.now() - 30 * DAY);
    const rows = await m.RemoteCommand.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: { type: '$type', status: '$status', code: '$failure.code' }, n: { $sum: 1 } } },
      { $sort: { n: -1 } },
    ]);
    const byType: Record<string, any> = {};
    for (const r of rows as any[]) {
      const t = (byType[r._id.type] ||= { type: r._id.type, total: 0, succeeded: 0, failed: 0, rejected: 0, pending: 0, failure_codes: {} as Record<string, number> });
      t.total += r.n;
      if (r._id.status === 'succeeded') t.succeeded += r.n;
      else if (r._id.status === 'failed') t.failed += r.n;
      else if (r._id.status === 'rejected') t.rejected += r.n;
      else t.pending += r.n;
      if (r._id.code) t.failure_codes[r._id.code] = (t.failure_codes[r._id.code] || 0) + r.n;
    }
    res.json({ since, commands: Object.values(byType).map((t: any) => ({ ...t, success_rate: t.total ? Math.round((t.succeeded / t.total) * 100) : null })) });
  });

  /** Alert rules evaluated on demand. Each says what is wrong, how many, and where to look. */
  op('get', '/ops/alerts', 'ops.read', 'Alert rules: store errors, command failure spikes, SLA breaches, dead CRM events, failed updates, unhealthy stores', async (_req: AgentRequest, res: Response) => {
    const now = new Date();
    const hourAgo = new Date(now.getTime() - 3_600_000);
    const [breached, unhealthy, cmdFailed, cmdTotal, dead, failedUpdates, pendingLag, urgentUnassigned] = await Promise.all([
      m.SupportTicket.countDocuments({ ...slaFilter('breached', now)!, status: { $nin: CLOSED_STATUSES } }),
      m.Store.countDocuments({ status: 'active', health_state: 'degraded' }),
      m.RemoteCommand.countDocuments({ createdAt: { $gte: hourAgo }, status: { $in: ['failed', 'rejected'] } }),
      m.RemoteCommand.countDocuments({ createdAt: { $gte: hourAgo } }),
      m.CrmSyncEvent.countDocuments({ status: 'dead' }),
      m.StoreReleaseState.countDocuments({ state: 'failed', reported_at: { $gte: new Date(now.getTime() - 7 * DAY) } }),
      m.CrmSyncEvent.findOne({ status: 'pending' }).sort({ createdAt: 1 }).select('createdAt').lean(),
      m.SupportTicket.countDocuments({ severity: 'urgent', assignee: null, status: { $nin: CLOSED_STATUSES } }),
    ]);
    const lag = pendingLag ? (now.getTime() - new Date((pendingLag as any).createdAt).getTime()) / 1000 : 0;
    const counters = ctx.metrics.snapshot().counters;
    const rules = [
      { rule: 'sla_breaches', firing: breached > 0, severity: 'bad', value: breached, text: `${breached} open ticket(s) have breached their SLA`, link: '#/inbox?view=breached' },
      { rule: 'urgent_unassigned', firing: urgentUnassigned > 0, severity: 'bad', value: urgentUnassigned, text: `${urgentUnassigned} urgent ticket(s) have no assignee`, link: '#/inbox?view=unassigned' },
      { rule: 'unhealthy_stores', firing: unhealthy > 0, severity: 'warn', value: unhealthy, text: `${unhealthy} store(s) report a backend or database problem`, link: '#/stores' },
      { rule: 'command_failure_spike', firing: cmdTotal >= 5 && cmdFailed / cmdTotal > 0.3, severity: 'warn', value: cmdFailed, text: `${cmdFailed} of ${cmdTotal} remote commands failed or were refused in the last hour`, link: '#/ops' },
      { rule: 'crm_dead_letters', firing: dead > 0, severity: 'warn', value: dead, text: `${dead} CRM event(s) dead-lettered — replay after fixing the cause`, link: '#/ops' },
      { rule: 'crm_queue_lag', firing: lag > 600, severity: 'warn', value: Math.round(lag), text: `Oldest pending CRM event is ${Math.round(lag / 60)} min old`, link: '#/ops' },
      { rule: 'failed_updates', firing: failedUpdates > 0, severity: 'warn', value: failedUpdates, text: `${failedUpdates} store(s) reported a failed update this week`, link: '#/releases' },
      { rule: 'auth_failures', firing: (counters['auth.unauthenticated'] || 0) > 200, severity: 'info', value: counters['auth.unauthenticated'] || 0, text: 'Many unauthenticated console requests since start', link: '#/audit' },
      { rule: 'forbidden_access', firing: (counters['access.forbidden'] || 0) > 50, severity: 'info', value: counters['access.forbidden'] || 0, text: 'Many forbidden console requests since start', link: '#/audit' },
    ];
    res.json({ evaluated_at: now, alerts: rules.filter(r => r.firing), rules });
  });

  return router;
}
