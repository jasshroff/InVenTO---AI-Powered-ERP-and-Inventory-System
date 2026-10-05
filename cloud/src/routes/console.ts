import { Response } from 'express';
import vm from 'vm';
import crypto from 'crypto';
import { CloudContext, purgeAfter } from '../context';
import { newEnrollmentCode, newId, newToken, normalizeCode, sha256 } from '../signing';
import { normalizeSoftwareId } from '../protocol';
import { assignSoftwareId, issuePin, PIN_MAX_FAILURES } from '../softwareId';
import { COMMAND_CATALOG, CommandEnvelope, DIAGNOSTIC_SECTIONS, PLUGIN_CODE_MAX_BYTES, PLUGIN_DATASETS, PLUGIN_KIND, PROTOCOL_VERSION, SUPPORT_SCOPES, isCommandType, validatePluginManifest } from '../protocol';
import { TICKET_CATEGORIES } from '../classify';
import { sessionUpdate } from './connector';
import { ApiError, asyncRouter, escapeRegex, str } from '../http';
import { AgentRequest, Registry, actorOf, auditFor } from '../console-kit';
import { ROLE_LABELS, roleMatrix } from '../permissions';
import { LIFECYCLES } from '../models-crm';

/**
 * API for the InvyoX Support Console (support staff and developers): stores and Software IDs, plan codes,
 * support sessions, signed remote commands, add-ons and diagnostics. Console accounts live only in
 * InvyoX Cloud; nothing here is ever shipped inside a customer app. Ticket/inbox routes are in inbox.ts.
 */

const COMMAND_TTL_MS = 10 * 60 * 1000;
const REDEEM_WINDOW_MS = 15 * 60 * 1000;
const REDEEM_MAX_FAILURES = 10;

/** Commands as shown in the console: an add-on install shows which add-on, not its code. */
export const commandSummary = (c: any) => {
  const o = typeof c.toJSON === 'function' ? c.toJSON() : c;
  const pkg = o.envelope?.payload?.package;
  if (!pkg) return o;
  return { ...o, envelope: { ...o.envelope, payload: { plugin_id: pkg.manifest?.id, version: pkg.manifest?.version, name: pkg.manifest?.name } } };
};

export const isOnline = (ctx: CloudContext, st: any) =>
  st.status !== 'issued' && Boolean(st.last_seen_at && Date.now() - new Date(st.last_seen_at).getTime() < ctx.heartbeatIntervalS * 3000);

export const storeViewFor = (ctx: CloudContext) => (st: any) => ({
  store_id: st.store_id, software_id: st.software_id || '', business_name: st.business_name, business_type: st.business_type, city: st.city, state: st.state,
  plan: st.plan, status: st.status, disabled_reason: st.disabled_reason, app_version: st.app_version, platform: st.platform,
  registered_at: st.registered_at, last_seen_at: st.last_seen_at, health: st.health, health_state: st.health_state || '', release_channel: st.release_channel || 'stable',
  issued_by: st.issued_by, issued_at: st.issued_at, claim_expires_at: st.claim_expires_at, claimed_at: st.claimed_at, issue_notes: st.issue_notes,
  // Issued but not set up yet; past its window it can no longer be claimed
  waiting_for_setup: st.status === 'issued',
  has_pin: Boolean(st.pin_hash),
  pin_locked: st.status === 'issued' && (st.pin_failures || 0) >= PIN_MAX_FAILURES,
  setup_window_expired: st.status === 'issued' && Boolean(st.claim_expires_at && new Date(st.claim_expires_at).getTime() <= Date.now()),
  // Offline after three missed heartbeats
  online: isOnline(ctx, st),
});

export default function consoleRoutes(ctx: CloudContext, registry: Registry) {
  const { m } = ctx;
  const router = asyncRouter();
  const { op } = registry.on(router);
  const audit = auditFor(ctx);
  const storeView = storeViewFor(ctx);
  const redeemFailures = new Map<string, number[]>();

  op('get', '/meta', 'authenticated', 'Catalogues the console needs (scopes, commands, categories, roles)', { mfaSetup: true }, (_req: AgentRequest, res: Response) => {
    res.json({
      protocol_version: PROTOCOL_VERSION,
      scopes: SUPPORT_SCOPES,
      commands: COMMAND_CATALOG,
      diagnostic_sections: DIAGNOSTIC_SECTIONS,
      plugin_datasets: PLUGIN_DATASETS,
      ticket_categories: TICKET_CATEGORIES,
      ticket_statuses: ['open', 'in_progress', 'waiting_on_owner', 'resolved', 'closed'],
      severities: ['urgent', 'high', 'normal', 'low'],
      lifecycles: LIFECYCLES,
      roles: roleMatrix().map(r => ({ role: r.role, label: ROLE_LABELS[r.role] })),
      heartbeat_interval_s: ctx.heartbeatIntervalS,
      features: ctx.features,
    });
  });

  // ───────────── issuing Software IDs ─────────────

  /**
   * Issue a Software ID for a store that is about to install InVenTO. The team gives the ID to the
   * owner, who must enter it as the first step of setup; it can be claimed by one installation only.
   */
  op('post', '/software-ids', 'store.manage', 'Issue a Software ID + one-time setup PIN', async (req: AgentRequest, res: Response) => {
    const b = req.body || {};
    const business_name = str(b.business_name, 120);
    const days = b.setup_within_days === undefined ? 30 : Number(b.setup_within_days);
    if (!business_name) throw new ApiError(400, 'invalid_request', 'Enter the store name the ID is for.');
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new ApiError(400, 'invalid_request', 'Setup must happen within 1 to 90 days.');
    let account_id = '';
    if (b.account_id) {
      if (!req.agent!.perms.has('account.link_store')) throw new ApiError(403, 'forbidden', 'Your role cannot link stores to accounts.');
      const acc = await m.CrmAccount.findOne({ account_id: str(b.account_id, 80), archived: false }).lean();
      if (!acc) throw new ApiError(400, 'invalid_request', 'That account does not exist.');
      account_id = (acc as any).account_id;
    }
    const st = await m.Store.create({
      store_id: newId('st'), status: 'issued', business_name, city: str(b.city, 60), state: str(b.state, 60),
      business_type: str(b.business_type, 40) || 'jewellery', plan: str(b.plan, 40) || 'trial', issue_notes: str(b.notes, 300),
      issued_by: actorOf(req.agent!), issued_at: new Date(),
      claim_expires_at: new Date(Date.now() + days * 86_400_000),
    });
    await assignSoftwareId(m, st, ctx.softwareIdPrefix);
    const pin = await issuePin(m, st);
    if (account_id) await m.CrmStoreLink.create({ store_id: st.store_id, account_id, linked_by: actorOf(req.agent!), linked_at: new Date() });
    await audit(req, 'software_id.issued', { store_id: st.store_id, details: { software_id: st.software_id, business_name, plan: st.plan, days, account_id: account_id || undefined } });
    await ctx.events.emit('software_id.issued', { store_id: st.store_id, software_id: st.software_id, actor: actorOf(req.agent!) }, { event_id: `software_id.issued:${st.store_id}:${Date.now()}` });
    // The PIN is returned this once; only its hash is stored
    res.status(201).json({ store: storeView((await m.Store.findById(st._id))!), pin, account_id: account_id || null });
  });

  /** New setup PIN for an ID that is waiting for setup (owner lost it, or it locked after wrong tries). */
  op('post', '/stores/:id/reset-pin', 'store.manage', 'New setup PIN for an ID waiting for setup', async (req: AgentRequest, res: Response) => {
    const st = await m.Store.findOne({ store_id: String(req.params.id), status: 'issued' });
    if (!st) throw new ApiError(409, 'conflict', 'Only a Software ID that is waiting for setup has a PIN.');
    const pin = await issuePin(m, st);
    await audit(req, 'software_id.pin_reset', { store_id: st.store_id, details: { software_id: st.software_id } });
    res.json({ store: storeView((await m.Store.findById(st._id))!), pin });
  });

  /** Withdraw an issued ID that was never set up (frees it; nothing else references it). */
  op('post', '/stores/:id/cancel-issue', 'store.manage', 'Cancel a Software ID that was never set up', async (req: AgentRequest, res: Response) => {
    const st = await m.Store.findOneAndDelete({ store_id: String(req.params.id), status: 'issued', install_id: { $exists: false } });
    if (!st) throw new ApiError(409, 'conflict', 'Only a Software ID that has not been set up yet can be cancelled.');
    await m.CrmStoreLink.deleteOne({ store_id: st.store_id });
    await audit(req, 'software_id.cancelled', { details: { software_id: st.software_id, business_name: st.business_name } });
    res.json({ ok: true });
  });

  /**
   * Let the owner run setup again with the same Software ID — on a new computer after a reinstall, or
   * after the setup window ran out. The previous installation is cut off (its credentials stop working).
   */
  op('post', '/stores/:id/reopen-setup', 'store.manage', 'Allow setup on a new computer / reopen the setup window (new PIN)', async (req: AgentRequest, res: Response) => {
    const days = req.body?.setup_within_days === undefined ? 7 : Number(req.body.setup_within_days);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new ApiError(400, 'invalid_request', 'Setup must happen within 1 to 90 days.');
    const st = await m.Store.findOne({ store_id: String(req.params.id) });
    if (!st) throw new ApiError(404, 'not_found', 'Store not found.');
    if (st.status === 'disabled') throw new ApiError(409, 'conflict', 'Enable the store first.');
    const wasInstalled = Boolean(st.install_id);
    await m.Store.updateOne({ _id: st._id }, {
      $set: { status: 'issued', claim_expires_at: new Date(Date.now() + days * 86_400_000) },
      $unset: { install_id: 1, public_key: 1, token_hash: 1 },
    });
    const pin = await issuePin(m, st);   // a fresh PIN for the new setup
    await audit(req, 'software_id.setup_reopened', { store_id: st.store_id, details: { software_id: st.software_id, previous_installation_cut_off: wasInstalled, days } });
    res.json({ store: storeView((await m.Store.findById(st._id))!), pin });
  });

  op('get', '/stores', 'store.read', 'Search stores by Software ID or name (filters: status, business_type, plan, release_channel)', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    if (req.query.status) f.status = str(req.query.status, 20);
    if (req.query.business_type) f.business_type = str(req.query.business_type, 40);
    if (req.query.plan) f.plan = str(req.query.plan, 40);
    if (req.query.app_version) f.app_version = str(req.query.app_version, 40);
    if (req.query.q) {
      // One box: a Software ID (any case/spacing, full or first characters) or part of the store name
      const q = str(req.query.q, 60);
      const sid = normalizeSoftwareId(q);
      f.$or = [
        { business_name: { $regex: escapeRegex(q), $options: 'i' } },
        ...(sid.length >= 2 ? [{ software_id: { $regex: `^${sid}` } }] : []),
      ];
    }
    const stores = await m.Store.find(f).sort({ last_seen_at: -1 }).limit(200);
    const links = new Map((await m.CrmStoreLink.find({ store_id: { $in: stores.map(s => s.store_id) } }).select('store_id account_id').lean()).map((l: any) => [l.store_id, l.account_id]));
    res.json({ stores: stores.map(s => ({ ...storeView(s), account_id: links.get(s.store_id) || null })) });
  });

  op('get', '/stores/:id', 'store.read', 'Store page by store id or Software ID', async (req: AgentRequest, res: Response) => {
    // Accepts the internal store id or the Software ID (e.g. /stores/IX48213)
    const id = String(req.params.id);
    const st = await m.Store.findOne({ $or: [{ store_id: id }, { software_id: normalizeSoftwareId(id) }] });
    if (!st) throw new ApiError(404, 'not_found', 'Store not found.');
    const a = req.agent!;
    const [devices, sessions, commands, tickets, diagnostics, plugins, link, releaseStates, knownIssues] = await Promise.all([
      m.StoreDevice.find({ store_id: st.store_id }).sort({ kind: 1, last_seen_at: -1 }),
      a.perms.has('session.redeem') ? m.SupportSession.find({ store_id: st.store_id }).sort({ createdAt: -1 }).limit(20).select('-code_hash') : [],
      a.perms.has('command.read') ? m.RemoteCommand.find({ store_id: st.store_id }).sort({ createdAt: -1 }).limit(20).select('-signature') : [],
      a.perms.has('ticket.read') ? m.SupportTicket.find({ store_id: st.store_id }).sort({ last_activity_at: -1 }).limit(20).select('-messages') : [],
      a.perms.has('diagnostics.read') ? m.DiagnosticBundle.find({ store_id: st.store_id }).sort({ createdAt: -1 }).limit(20).select('-data') : [],
      m.StorePlugin.find({ store_id: st.store_id, status: 'installed' }).sort({ updatedAt: -1 }),
      m.CrmStoreLink.findOne({ store_id: st.store_id }).lean(),
      m.StoreReleaseState.find({ store_id: st.store_id }).sort({ updatedAt: -1 }).limit(10).lean(),
      st.app_version ? m.KnownIssue.find({ versions: st.app_version, status: 'open' }).lean() : [],
    ]);
    const account: any = link ? await m.CrmAccount.findOne({ account_id: (link as any).account_id }).select('account_id name lifecycle health account_owner_name').lean() : null;
    const onboarding: any = account ? await m.CrmOnboarding.findOne({ account_id: account.account_id, archived: false }).sort({ createdAt: -1 }).select('status').lean() : null;
    const view = storeView(st);
    const stage = st.status === 'issued' ? 'issued' : st.status === 'disabled' ? 'disabled'
      : (account?.health?.score ?? 100) < 40 || account?.lifecycle === 'at_risk' ? 'at_risk'
        : onboarding && onboarding.status !== 'completed' ? 'setup'
          : onboarding?.status === 'completed' ? (['pro', 'enterprise'].includes(st.plan) ? 'growing' : 'active') : 'setup';
    res.json({
      store: { ...view, stage }, devices, sessions, commands: (commands as any[]).map(commandSummary), tickets, diagnostics, plugins,
      account: account ? { account_id: account.account_id, name: account.name, lifecycle: account.lifecycle, health_score: account.health?.score ?? null, owner: account.account_owner_name } : null,
      release_states: releaseStates, known_issues: knownIssues,
    });
  });

  op('post', '/stores/:id/disable', 'store.manage', 'Disable a store (its software locks at the next check-in)', async (req: AgentRequest, res: Response) => {
    const reason = str(req.body?.reason, 300);
    if (!reason) throw new ApiError(400, 'invalid_request', 'Give a reason — the store owner will see that the store was disabled.');
    const st = await m.Store.findOneAndUpdate({ store_id: String(req.params.id), status: { $ne: 'issued' } }, { $set: { status: 'disabled', disabled_reason: reason } }, { new: true });
    if (!st) throw new ApiError(404, 'not_found', 'Store not found.');
    await audit(req, 'store.disabled', { store_id: st.store_id, details: { reason } });
    res.json({ store: storeView(st) });
  });

  op('post', '/stores/:id/enable', 'store.manage', 'Enable a disabled store', async (req: AgentRequest, res: Response) => {
    const st = await m.Store.findOneAndUpdate({ store_id: String(req.params.id), status: 'disabled' }, { $set: { status: 'active', disabled_reason: '' } }, { new: true });
    if (!st) throw new ApiError(404, 'not_found', 'Store not found.');
    await audit(req, 'store.enabled', { store_id: st.store_id });
    res.json({ store: storeView(st) });
  });

  /** Invalidate the store's connector token. The connector re-registers with its device key and gets a new one. */
  op('post', '/stores/:id/rotate-credentials', 'store.manage', 'Invalidate the store connector token', async (req: AgentRequest, res: Response) => {
    const st = await m.Store.findOneAndUpdate({ store_id: String(req.params.id) }, { $set: { token_hash: sha256(newToken()), token_issued_at: new Date() } }, { new: true });
    if (!st) throw new ApiError(404, 'not_found', 'Store not found.');
    await audit(req, 'store.credentials_rotated', { store_id: st.store_id });
    res.json({ ok: true });
  });

  op('post', '/stores/:id/release-channel', 'release.manage', 'Put a store on the internal, beta or stable release channel', async (req: AgentRequest, res: Response) => {
    const channel = String(req.body?.channel || '');
    if (!['internal', 'beta', 'stable'].includes(channel)) throw new ApiError(400, 'invalid_request', 'channel must be internal, beta or stable.');
    const st = await m.Store.findOneAndUpdate({ store_id: String(req.params.id) }, { $set: { release_channel: channel } }, { new: true });
    if (!st) throw new ApiError(404, 'not_found', 'Store not found.');
    await audit(req, 'store.release_channel', { store_id: st.store_id, details: { channel } });
    res.json({ store: storeView(st) });
  });

  // ───────────── enrollment (activation) codes ─────────────

  const enrollmentView = (e: any) => ({
    code_id: e.code_id, label: e.label, plan: e.plan, max_uses: e.max_uses, uses: e.uses, expires_at: e.expires_at,
    revoked: e.revoked, created_by: e.created_by, last_used_at: e.last_used_at, created_at: e.createdAt,
    usable: !e.revoked && new Date(e.expires_at) > new Date() && (e.max_uses === 0 || e.uses < e.max_uses),
  });

  op('get', '/enrollments', 'enrollment.manage', 'Plan codes', async (_req: AgentRequest, res: Response) => {
    const codes = await m.EnrollmentCode.find().sort({ createdAt: -1 }).limit(200);
    res.json({ enrollments: codes.map(enrollmentView) });
  });

  /** Issue an activation code. The code is returned once; only its hash is kept. */
  op('post', '/enrollments', 'enrollment.manage', 'Issue a plan code (shown once)', async (req: AgentRequest, res: Response) => {
    const b = req.body || {};
    const label = str(b.label, 120);
    const plan = str(b.plan, 40) || 'trial';
    const max_uses = b.max_uses === undefined ? 1 : Number(b.max_uses);
    const days = b.expires_in_days === undefined ? 30 : Number(b.expires_in_days);
    if (!label) throw new ApiError(400, 'invalid_request', 'Say who this code is for (label).');
    if (!Number.isInteger(max_uses) || max_uses < 0 || max_uses > 1000) throw new ApiError(400, 'invalid_request', 'Uses must be 0 (unlimited) to 1000.');
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new ApiError(400, 'invalid_request', 'A code can be valid for 1 to 365 days.');
    const code = newEnrollmentCode();
    const e = await m.EnrollmentCode.create({
      code_id: newId('en'), code_hash: sha256(normalizeCode(code)), label, plan, max_uses,
      expires_at: new Date(Date.now() + days * 86_400_000), created_by: actorOf(req.agent!),
    });
    await audit(req, 'enrollment.created', { details: { code_id: e.code_id, label, plan, max_uses, days } });
    res.status(201).json({ code, enrollment: enrollmentView(e) });
  });

  op('post', '/enrollments/:id/revoke', 'enrollment.manage', 'Revoke a plan code', async (req: AgentRequest, res: Response) => {
    const e = await m.EnrollmentCode.findOneAndUpdate({ code_id: String(req.params.id) }, { $set: { revoked: true } }, { new: true });
    if (!e) throw new ApiError(404, 'not_found', 'Code not found.');
    await audit(req, 'enrollment.revoked', { details: { code_id: e.code_id } });
    res.json({ enrollment: enrollmentView(e) });
  });

  // ───────────── support sessions ─────────────

  /** Join a session with the one-time code the owner read out. Codes are single-use and expire. */
  op('post', '/sessions/redeem', 'session.redeem', 'Join an owner-approved support session with its one-time code', async (req: AgentRequest, res: Response) => {
    const agent = req.agent!;
    const now = Date.now();
    const recent = (redeemFailures.get(agent.id) || []).filter(t => now - t < REDEEM_WINDOW_MS);
    if (recent.length >= REDEEM_MAX_FAILURES) throw new ApiError(429, 'rate_limited', 'Too many wrong codes. Wait 15 minutes and check the code with the owner.');
    const code = normalizeCode(req.body?.code);
    const session = code.length >= 8
      ? await m.SupportSession.findOneAndUpdate(
        { code_hash: sha256(code), status: 'pending', expires_at: { $gt: new Date() } },
        { $set: { status: 'active', redeemed_by: actorOf(agent), redeemed_at: new Date(), notified_store: false } },
        { new: true },
      )
      : null;
    if (!session) {
      redeemFailures.set(agent.id, [...recent, now]);
      if (redeemFailures.size > 10_000) redeemFailures.clear();
      await audit(req, 'session.redeem_failed');
      throw new ApiError(404, 'not_found', 'That code is wrong, already used, or expired. Ask the owner to start a new support session.');
    }
    await audit(req, 'session.redeemed', { store_id: session.store_id, session_id: session.session_id, details: { scopes: session.scopes } });
    await ctx.events.emit('session.event', { store_id: session.store_id, session_id: session.session_id, what: 'joined', agent: agent.name }, { event_id: `session.joined:${session.session_id}` });
    const st = await m.Store.findOne({ store_id: session.store_id });
    res.json({ session: { ...sessionUpdate(session), scopes: session.scopes, reason: session.reason, store_id: session.store_id }, store: st ? storeView(st) : null });
  });

  op('get', '/sessions', 'session.redeem', 'Support sessions (filters: store_id, mine)', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    if (req.query.store_id) f.store_id = str(req.query.store_id, 80);
    if (req.query.mine) f['redeemed_by.id'] = req.agent!.id;
    const sessions = await m.SupportSession.find(f).sort({ createdAt: -1 }).limit(100).select('-code_hash');
    res.json({ sessions });
  });

  op('post', '/sessions/:id/end', 'session.redeem', 'Leave a support session you joined', async (req: AgentRequest, res: Response) => {
    const session = await m.SupportSession.findOneAndUpdate(
      { session_id: String(req.params.id), status: 'active', 'redeemed_by.id': req.agent!.id },
      { $set: { status: 'ended', notified_store: false } },
      { new: true },
    );
    if (!session) throw new ApiError(404, 'not_found', 'No active session of yours with that id.');
    await audit(req, 'session.ended', { store_id: session.store_id, session_id: session.session_id });
    await ctx.events.emit('session.event', { store_id: session.store_id, session_id: session.session_id, what: 'ended', agent: req.agent!.name }, { event_id: `session.ended:${session.session_id}` });
    res.json({ session: sessionUpdate(session) });
  });

  // ───────────── add-on packages ─────────────

  const packageView = (p: any) => ({
    plugin_id: p.plugin_id, version: p.version, name: p.manifest?.name, description: p.manifest?.description, manifest: p.manifest,
    code_sha256: p.code_sha256, code_bytes: Buffer.byteLength(p.code || ''), notes: p.notes, status: p.status, created_by: p.created_by, created_at: p.createdAt,
  });

  /** Upload a new add-on version (InvyoX developers). It is validated, then signed with the command key. */
  op('post', '/plugins', 'plugin.manage', 'Upload an add-on version (validated, then signed)', async (req: AgentRequest, res: Response) => {
    const manifest = req.body?.manifest;
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const errors = validatePluginManifest(manifest);
    if (!code) errors.push('Add-on code is required.');
    if (Buffer.byteLength(code) > PLUGIN_CODE_MAX_BYTES) errors.push(`Code is at most ${PLUGIN_CODE_MAX_BYTES / 1000} KB.`);
    try { if (code) new vm.Script(code, { filename: 'addon.js' }); } catch (err: any) { errors.push(`Code does not parse: ${err.message}`); }   // compile only, never run here
    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }
    const code_sha256 = crypto.createHash('sha256').update(code).digest('hex');
    try {
      const p = await m.PluginPackage.create({
        plugin_id: manifest.id, version: manifest.version, manifest, code, code_sha256,
        signature: ctx.signer.signData({ kind: PLUGIN_KIND, manifest, code_sha256 }),
        notes: str(req.body?.notes, 500), created_by: actorOf(req.agent!),
      });
      await audit(req, 'plugin.uploaded', { details: { plugin_id: p.plugin_id, version: p.version, code_sha256 } });
      res.status(201).json({ plugin: packageView(p) });
    } catch (err: any) {
      if (err?.code === 11000) throw new ApiError(409, 'conflict', `Version ${manifest.version} of "${manifest.id}" already exists — bump the version.`);
      throw err;
    }
  });

  op('get', '/plugins', 'plugin.read', 'Add-on versions (without code)', async (_req: AgentRequest, res: Response) => {
    const list = await m.PluginPackage.find().sort({ plugin_id: 1, createdAt: -1 }).select('-code').limit(500);
    res.json({ plugins: list.map(packageView) });
  });

  op('get', '/plugins/:id/:version', 'plugin.read', 'One add-on version with its code and installs', async (req: AgentRequest, res: Response) => {
    const p = await m.PluginPackage.findOne({ plugin_id: String(req.params.id), version: String(req.params.version) });
    if (!p) throw new ApiError(404, 'not_found', 'Add-on version not found.');
    const installs = await m.StorePlugin.find({ plugin_id: p.plugin_id, status: 'installed' });
    res.json({ plugin: { ...packageView(p), code: p.code }, installed_on: installs });
  });

  op('post', '/plugins/:id/:version/withdraw', 'plugin.manage', 'Withdraw an add-on version', async (req: AgentRequest, res: Response) => {
    const p = await m.PluginPackage.findOneAndUpdate({ plugin_id: String(req.params.id), version: String(req.params.version) }, { $set: { status: 'withdrawn' } }, { new: true });
    if (!p) throw new ApiError(404, 'not_found', 'Add-on version not found.');
    await audit(req, 'plugin.withdrawn', { details: { plugin_id: p.plugin_id, version: p.version } });
    res.json({ plugin: packageView(p) });
  });

  // ───────────── remote commands ─────────────

  /**
   * Issue a signed command inside a session the calling agent joined. The cloud checks scope here,
   * and the store checks it again against its own record of what the owner approved.
   */
  op('post', '/commands', 'command.issue', 'Issue a signed command inside a session you joined', async (req: AgentRequest, res: Response) => {
    const agent = req.agent!;
    const b = req.body || {};
    if (!isCommandType(b.type)) throw new ApiError(400, 'invalid_request', 'Unknown command type.');
    const reason = str(b.reason, 300);
    if (!reason) throw new ApiError(400, 'invalid_request', 'Every remote change needs a reason the owner can read.');
    let payload = b.payload && typeof b.payload === 'object' && !Array.isArray(b.payload) ? b.payload : null;
    if (!payload) throw new ApiError(400, 'invalid_request', 'payload must be an object.');
    if (b.type === 'plugin.install') {
      // Agents pick a registered, signed package; they can never send arbitrary code
      const pkg = await m.PluginPackage.findOne({ plugin_id: str(payload.plugin_id, 60), version: str(payload.version, 20), status: 'active' });
      if (!pkg) throw new ApiError(400, 'invalid_request', 'Choose an active add-on version from the registry.');
      payload = { package: { manifest: pkg.manifest, code: pkg.code, signature: pkg.signature } };
    }

    const session = await m.SupportSession.findOne({ session_id: str(b.session_id, 80) });
    if (!session || session.status !== 'active' || session.expires_at.getTime() <= Date.now()) throw new ApiError(409, 'session_inactive', 'That support session is not active.');
    if (session.redeemed_by?.id !== agent.id) throw new ApiError(403, 'forbidden', 'Only the agent who joined this session can send commands in it.');
    const spec = COMMAND_CATALOG[b.type as keyof typeof COMMAND_CATALOG];
    if (!session.scopes.includes(spec.scope)) {
      await audit(req, 'command.refused_scope', { store_id: session.store_id, session_id: session.session_id, details: { type: b.type } });
      throw new ApiError(403, 'out_of_scope', `The owner did not allow "${SUPPORT_SCOPES[spec.scope]}" in this session.`);
    }
    let ticket_id: string | null = null;
    if (b.ticket_id) {
      const t = await m.SupportTicket.findOne({ ticket_id: str(b.ticket_id, 80), store_id: session.store_id }).select('ticket_id');
      if (!t) throw new ApiError(400, 'invalid_request', 'That ticket does not belong to this store.');
      ticket_id = t.ticket_id;
    }

    const now = new Date();
    const envelope: CommandEnvelope = {
      v: PROTOCOL_VERSION,
      command_id: newId('cmd'),
      store_id: session.store_id,
      session_id: session.session_id,
      type: b.type,
      payload,
      issued_at: now.toISOString(),
      expires_at: new Date(Math.min(now.getTime() + COMMAND_TTL_MS, session.expires_at.getTime())).toISOString(),
      issued_by: { id: agent.id, name: agent.name },
      ticket_id,
      reason,
    };
    const cmd = await m.RemoteCommand.create({
      command_id: envelope.command_id, store_id: envelope.store_id, session_id: envelope.session_id, type: envelope.type,
      envelope, signature: ctx.signer.sign(envelope), issued_by: actorOf(agent), ticket_id,
      purge_at: purgeAfter(ctx.retention.auditDays),
    });
    await audit(req, 'command.issued', { store_id: cmd.store_id, session_id: cmd.session_id, command_id: cmd.command_id, ticket_id: ticket_id || undefined, details: { type: cmd.type, payload: commandSummary(cmd).envelope.payload, reason } });
    res.status(201).json({ command: commandSummary(cmd) });
  });

  op('get', '/commands', 'command.read', 'Remote commands (filters: store_id, session_id, ticket_id, type, status)', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    for (const k of ['store_id', 'session_id', 'ticket_id', 'type', 'status']) if (req.query[k]) f[k] = str(req.query[k], 80);
    const commands = await m.RemoteCommand.find(f).sort({ createdAt: -1 }).limit(100).select('-signature');
    res.json({ commands: commands.map(commandSummary) });
  });

  op('get', '/commands/:id', 'command.read', 'One remote command and its outcome', async (req: AgentRequest, res: Response) => {
    const cmd = await m.RemoteCommand.findOne({ command_id: String(req.params.id) }).select('-signature');
    if (!cmd) throw new ApiError(404, 'not_found', 'Command not found.');
    res.json({ command: commandSummary(cmd) });
  });

  // ───────────── diagnostics ─────────────

  op('get', '/diagnostics', 'diagnostics.read', 'Diagnostic and repair reports (filters: store_id, ticket_id, kind)', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    for (const k of ['store_id', 'ticket_id', 'kind']) if (req.query[k]) f[k] = str(req.query[k], 80);
    const bundles = await m.DiagnosticBundle.find(f).sort({ createdAt: -1 }).limit(100).select('-data');
    res.json({ diagnostics: bundles });
  });

  /** Viewing a report is itself audited: who looked at which store's diagnostics, and when. */
  op('get', '/diagnostics/:id', 'diagnostics.read', 'One report (viewing is audited)', async (req: AgentRequest, res: Response) => {
    const bundle = await m.DiagnosticBundle.findOne({ bundle_id: String(req.params.id) });
    if (!bundle) throw new ApiError(404, 'expired_or_missing', 'Report not found (reports are deleted automatically after the retention period).');
    await audit(req, 'diagnostics.viewed', { store_id: bundle.store_id, details: { bundle_id: bundle.bundle_id } });
    res.json({ diagnostic: bundle });
  });

  return router;
}
