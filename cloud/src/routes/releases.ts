import crypto from 'crypto';
import { Response } from 'express';
import { CloudContext } from '../context';
import { newId } from '../signing';
import { RELEASE_KIND, compareVersions } from '../protocol';
import { ApiError, asyncRouter, parseBody, str } from '../http';
import { AgentRequest, Registry, actorOf, auditFor } from '../console-kit';

/**
 * Release operations: versioned full-app releases on internal / beta / stable channels with staged
 * rollout (percentage buckets, plan / business-type cohorts, named pilot stores), pause/resume,
 * adoption and release-health dashboards, failed-update reporting and known issues.
 *
 * Stores learn about an eligible release in their heartbeat reply as a signed offer
 * (kind: invento-release). Installing is the store's decision; the cloud never pushes code.
 */

const SEMVER = /^\d+\.\d+\.\d+$/;
const CHANNEL_RANK: Record<string, number> = { internal: 0, beta: 1, stable: 2 };

/** Stable 0–99 bucket per store and version, so a 10 % rollout grows to 20 % without reshuffling. */
export const rolloutBucket = (store_id: string, version: string) => crypto.createHash('sha256').update(`${store_id}:${version}`).digest().readUInt16BE(0) % 100;

const releaseView = (r: any) => ({
  release_id: r.release_id, version: r.version, channel: r.channel, status: r.status, notes: r.notes, min_from_version: r.min_from_version,
  platforms: r.platforms, download_url: r.download_url, sha256: r.sha256, rollout: r.rollout, known_issue_ids: r.known_issue_ids,
  started_at: r.started_at, paused_at: r.paused_at, created_by: r.created_by, created_at: r.createdAt, updated_at: r.updatedAt, rev: r.rev, signed: Boolean(r.signature),
});

/** The signed release offer for a store, or null. Called from the connector heartbeat. */
export const releaseOfferFor = async (ctx: CloudContext, store: any) => {
  if (!ctx.features.releases || store.status !== 'active' || !store.app_version || !SEMVER.test(store.app_version)) return null;
  const channelRank = CHANNEL_RANK[store.release_channel || 'stable'] ?? 2;
  const candidates = (await ctx.m.AppRelease.find({ status: 'rolling_out' }).lean() as any[])
    .filter(r => (CHANNEL_RANK[r.channel] ?? 2) >= channelRank && compareVersions(r.version, store.app_version) > 0)
    .filter(r => !r.min_from_version || compareVersions(store.app_version, r.min_from_version) >= 0)
    .filter(r => !r.platforms?.length || r.platforms.some((p: string) => String(store.platform || '').startsWith(p)))
    .filter(r => {
      const ro = r.rollout || {};
      if (ro.store_ids?.includes(store.store_id)) return true;
      if (ro.plans?.length && !ro.plans.includes(store.plan)) return false;
      if (ro.business_types?.length && !ro.business_types.includes(store.business_type)) return false;
      return rolloutBucket(store.store_id, r.version) < (ro.percent || 0);
    })
    .sort((a, b) => compareVersions(b.version, a.version));
  const r = candidates[0];
  if (!r) return null;
  await ctx.m.StoreReleaseState.updateOne(
    { store_id: store.store_id, version: r.version },
    { $setOnInsert: { state: 'offered', offered_at: new Date() } },
    { upsert: true },
  );
  return {
    payload: { kind: RELEASE_KIND, version: r.version, channel: r.channel, min_from_version: r.min_from_version, download_url: r.download_url, sha256: r.sha256 },
    signature: r.signature, notes: String(r.notes || '').slice(0, 2000),
  };
};

/** A store's report about an update (allow-listed) and its current version. */
export const recordUpdateReport = async (ctx: CloudContext, store: any, report: unknown, appVersion: string) => {
  const now = new Date();
  if (appVersion && SEMVER.test(appVersion)) {
    await ctx.m.StoreReleaseState.updateMany({ store_id: store.store_id, version: appVersion, state: { $ne: 'installed' } }, { $set: { state: 'installed', reported_at: now, error: '' } });
  }
  const x: any = report && typeof report === 'object' && !Array.isArray(report) ? report : null;
  if (!x || !SEMVER.test(String(x.version)) || !['downloading', 'installing', 'installed', 'failed'].includes(x.state)) return;
  await ctx.m.StoreReleaseState.updateOne(
    { store_id: store.store_id, version: String(x.version) },
    { $set: { state: x.state, error: str(x.error, 300), reported_at: now } },
    { upsert: true },
  );
};

export default function releaseRoutes(ctx: CloudContext, registry: Registry) {
  const { m } = ctx;
  const router = asyncRouter();
  const { op } = registry.on(router);
  const audit = auditFor(ctx);

  const sign = (r: any) => ctx.signer.signData({ kind: RELEASE_KIND, version: r.version, channel: r.channel, min_from_version: r.min_from_version || '', download_url: r.download_url || '', sha256: r.sha256 || '' });

  const rolloutSpec = {
    type: 'object', fields: {
      percent: { type: 'int', min: 0, max: 100 }, plans: { type: 'strings', max: 40, maxItems: 10 },
      business_types: { type: 'strings', max: 40, maxItems: 20 }, store_ids: { type: 'strings', max: 80, maxItems: 200 },
    },
  } as const;

  op('get', '/releases', 'release.read', 'Releases with adoption counts', async (_req: AgentRequest, res: Response) => {
    const releases = await m.AppRelease.find().sort({ createdAt: -1 }).limit(100).lean();
    const versions = await m.Store.aggregate([{ $match: { status: 'active' } }, { $group: { _id: '$app_version', stores: { $sum: 1 } } }]);
    const byVersion = new Map(versions.map((v: any) => [v._id, v.stores]));
    res.json({ releases: releases.map(r => ({ ...releaseView(r), stores_on_version: byVersion.get((r as any).version) || 0 })) });
  });

  op('get', '/releases/adoption', 'release.read', 'Which versions active stores run, by channel', async (_req: AgentRequest, res: Response) => {
    const rows = await m.Store.aggregate([
      { $match: { status: 'active' } },
      { $group: { _id: { version: '$app_version', channel: { $ifNull: ['$release_channel', 'stable'] } }, stores: { $sum: 1 } } },
    ]);
    const total = rows.reduce((s: number, r: any) => s + r.stores, 0);
    res.json({ total_stores: total, versions: rows.map((r: any) => ({ version: r._id.version || 'unknown', channel: r._id.channel, stores: r.stores, share: total ? Math.round((r.stores / total) * 1000) / 10 : 0 })).sort((a: any, b: any) => b.stores - a.stores) });
  });

  op('get', '/releases/failed-updates', 'release.read', 'Stores that reported a failed update', async (_req: AgentRequest, res: Response) => {
    const failed = await m.StoreReleaseState.find({ state: 'failed' }).sort({ reported_at: -1 }).limit(200).lean();
    const stores = new Map((await m.Store.find({ store_id: { $in: failed.map((f: any) => f.store_id) } }).select('store_id software_id business_name app_version').lean()).map((s: any) => [s.store_id, s]));
    res.json({ failed: failed.map((f: any) => ({ ...f, software_id: stores.get(f.store_id)?.software_id || '', business_name: stores.get(f.store_id)?.business_name || '', current_version: stores.get(f.store_id)?.app_version || '' })) });
  });

  op('post', '/releases', 'release.manage', 'Create a release (draft): version, channel, notes, compatibility and rollout policy', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, {
      version: { type: 'string', max: 20, required: true, pattern: SEMVER }, channel: { type: 'enum', values: ['internal', 'beta', 'stable'], required: true },
      notes: { type: 'text', max: 10_000 }, min_from_version: { type: 'string', max: 20, pattern: SEMVER }, platforms: { type: 'strings', max: 40, maxItems: 10 },
      download_url: { type: 'url' }, sha256: { type: 'string', max: 64, pattern: /^[a-f0-9]{64}$/ }, rollout: rolloutSpec as any, known_issue_ids: { type: 'strings', max: 80, maxItems: 50 },
    });
    if (b.download_url && !String(b.download_url).startsWith('https://')) throw new ApiError(400, 'invalid_request', 'Release downloads must be served over HTTPS.', { download_url: 'must be https' });
    if (await m.AppRelease.exists({ version: b.version })) throw new ApiError(409, 'conflict', `Release ${b.version} already exists.`);
    const doc: any = { release_id: newId('rel'), ...b, rollout: { percent: 0, plans: [], business_types: [], store_ids: [], ...(b.rollout || {}) }, created_by: actorOf(req.agent!) };
    doc.signature = sign(doc);
    const r = await m.AppRelease.create(doc);
    await audit(req, 'release.created', { details: { release_id: r.release_id, version: r.version, channel: r.channel } });
    res.status(201).json({ release: releaseView(r) });
  });

  op('get', '/releases/:id', 'release.read', 'Release with adoption, update states, release health and known issues', async (req: AgentRequest, res: Response) => {
    const r: any = await m.AppRelease.findOne({ release_id: String(req.params.id) }).lean();
    if (!r) throw new ApiError(404, 'not_found', 'Release not found.');
    const [states, onVersion, knownIssues] = await Promise.all([
      m.StoreReleaseState.aggregate([{ $match: { version: r.version } }, { $group: { _id: '$state', stores: { $sum: 1 } } }]),
      m.Store.find({ status: 'active', app_version: r.version }).select('store_id').lean(),
      m.KnownIssue.find({ $or: [{ known_issue_id: { $in: r.known_issue_ids || [] } }, { versions: r.version }] }).lean(),
    ]);
    const storeIds = onVersion.map((s: any) => s.store_id);
    const since = r.started_at || r.createdAt;
    const tickets = storeIds.length ? await m.SupportTicket.aggregate([
      { $match: { store_id: { $in: storeIds }, createdAt: { $gte: since } } },
      { $group: { _id: '$category', tickets: { $sum: 1 } } },
    ]) : [];
    const ticketCount = tickets.reduce((s: number, t: any) => s + t.tickets, 0);
    const days = Math.max(1, (Date.now() - new Date(since).getTime()) / 86_400_000);
    const failed = await m.StoreReleaseState.find({ version: r.version, state: 'failed' }).limit(50).lean();
    res.json({
      release: releaseView(r),
      adoption: { stores_on_version: storeIds.length, states: Object.fromEntries(states.map((s: any) => [s._id, s.stores])) },
      health: {
        since, tickets_since_release: ticketCount, by_category: tickets.map((t: any) => ({ category: t._id, tickets: t.tickets })),
        tickets_per_store_per_week: storeIds.length ? Math.round((ticketCount / storeIds.length / days) * 7 * 100) / 100 : 0,
        failed_updates: failed.length,
      },
      failed_updates: failed, known_issues: knownIssues,
    });
  });

  op('patch', '/releases/:id', 'release.manage', 'Edit notes, rollout policy or known issues (rev required)', async (req: AgentRequest, res: Response) => {
    const rev = req.body?.rev;
    if (!Number.isInteger(rev)) throw new ApiError(400, 'version_required', 'Send the release\'s current "rev".');
    const b = parseBody(req.body, { notes: { type: 'text', max: 10_000 }, rollout: rolloutSpec as any, known_issue_ids: { type: 'strings', max: 80, maxItems: 50 } }, { partial: true, allow: ['rev'] });
    const set: any = { ...b };
    if (b.rollout) { delete set.rollout; for (const [k, v] of Object.entries(b.rollout)) set[`rollout.${k}`] = v; }
    const r = await m.AppRelease.findOneAndUpdate({ release_id: String(req.params.id), rev, status: { $ne: 'withdrawn' } }, { $set: set, $inc: { rev: 1 } }, { new: true });
    if (!r) {
      if (await m.AppRelease.exists({ release_id: String(req.params.id) })) throw new ApiError(409, 'version_conflict', 'This release was changed by someone else (or is withdrawn). Reload.');
      throw new ApiError(404, 'not_found', 'Release not found.');
    }
    await audit(req, 'release.updated', { details: { release_id: r.release_id, changes: b } });
    res.json({ release: releaseView(r) });
  });

  const TRANSITIONS: Record<string, { from: string[]; to: string; stamp?: string }> = {
    start: { from: ['draft'], to: 'rolling_out', stamp: 'started_at' },
    pause: { from: ['rolling_out'], to: 'paused', stamp: 'paused_at' },
    resume: { from: ['paused'], to: 'rolling_out' },
    complete: { from: ['rolling_out', 'paused'], to: 'completed' },
    withdraw: { from: ['draft', 'rolling_out', 'paused', 'completed'], to: 'withdrawn' },
  };
  for (const [action, tr] of Object.entries(TRANSITIONS)) {
    op('post', `/releases/:id/${action}`, 'release.manage', `${action[0].toUpperCase()}${action.slice(1)} a release rollout`, async (req: AgentRequest, res: Response) => {
      const r = await m.AppRelease.findOneAndUpdate(
        { release_id: String(req.params.id), status: { $in: tr.from } },
        { $set: { status: tr.to, ...(tr.stamp ? { [tr.stamp]: new Date() } : {}) }, $inc: { rev: 1 } },
        { new: true },
      );
      if (!r) throw new ApiError(409, 'conflict', `A release can be ${action === 'start' ? 'started' : `${action}d`} only from: ${tr.from.join(', ')}.`);
      await audit(req, `release.${action}`, { details: { release_id: r.release_id, version: r.version, reason: str(req.body?.reason, 300) } });
      res.json({ release: releaseView(r) });
    });
  }

  // ───────────── known issues ─────────────

  op('get', '/known-issues', 'release.read', 'Known issues (filter: version, status)', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    if (req.query.version) f.versions = str(req.query.version, 20);
    if (req.query.status) f.status = str(req.query.status, 20);
    res.json({ known_issues: await m.KnownIssue.find(f).sort({ createdAt: -1 }).limit(200).lean() });
  });

  const kiSpec = {
    title: { type: 'string', max: 140, required: true }, description: { type: 'text', max: 4000 }, workaround: { type: 'text', max: 4000 },
    versions: { type: 'strings', max: 20, maxItems: 20, pattern: SEMVER }, ticket_ids: { type: 'strings', max: 80, maxItems: 200 },
    engineering_issue_id: { type: 'string', max: 80 }, status: { type: 'enum', values: ['open', 'resolved'] },
  } as any;

  op('post', '/known-issues', 'release.manage', 'Record a known issue (link versions and tickets)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, kiSpec);
    const ki = await m.KnownIssue.create({ known_issue_id: newId('ki'), ...b });
    if (b.ticket_ids?.length) await m.SupportTicket.updateMany({ ticket_id: { $in: b.ticket_ids } }, { $addToSet: { 'related.known_issue_ids': ki.known_issue_id } });
    await audit(req, 'known_issue.created', { details: { known_issue_id: ki.known_issue_id, versions: ki.versions } });
    res.status(201).json({ known_issue: ki });
  });

  op('patch', '/known-issues/:id', 'release.manage', 'Update a known issue (version required)', async (req: AgentRequest, res: Response) => {
    const version = req.body?.version;
    if (!Number.isInteger(version)) throw new ApiError(400, 'version_required', 'Send the current "version".');
    const b = parseBody(req.body, kiSpec, { partial: true, allow: ['version'] });
    const ki = await m.KnownIssue.findOneAndUpdate({ known_issue_id: String(req.params.id), version }, { $set: b, $inc: { version: 1 } }, { new: true });
    if (!ki) {
      if (await m.KnownIssue.exists({ known_issue_id: String(req.params.id) })) throw new ApiError(409, 'version_conflict', 'Changed by someone else. Reload.');
      throw new ApiError(404, 'not_found', 'Known issue not found.');
    }
    if (b.ticket_ids?.length) await m.SupportTicket.updateMany({ ticket_id: { $in: b.ticket_ids } }, { $addToSet: { 'related.known_issue_ids': ki.known_issue_id } });
    await audit(req, 'known_issue.updated', { details: { known_issue_id: ki.known_issue_id, changes: b } });
    res.json({ known_issue: ki });
  });

  return router;
}
