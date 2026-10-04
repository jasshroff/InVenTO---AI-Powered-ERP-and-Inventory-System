import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { CloudContext, purgeAfter } from '../context';
import { newEnrollmentCode, newId, newToken, normalizeCode, sha256 } from '../signing';
import vm from 'vm';
import crypto from 'crypto';
import { normalizeSoftwareId } from '../protocol';
import { assignSoftwareId, issuePin, PIN_MAX_FAILURES } from '../softwareId';
import { COMMAND_CATALOG, CommandEnvelope, PLUGIN_CODE_MAX_BYTES, PLUGIN_DATASETS, PLUGIN_KIND, PROTOCOL_VERSION, SUPPORT_SCOPES, isCommandType, validatePluginManifest } from '../protocol';
import { TICKET_CATEGORIES } from '../classify';
import { sessionUpdate } from './connector';

/**
 * API for the InvyoX Support Console (support staff and developers). Console accounts live only in
 * InvyoX Cloud; nothing here is ever shipped inside a customer app.
 */

interface Agent { id: string; name: string; email: string; role: 'agent' | 'admin' }
export interface AgentRequest extends Request { agent?: Agent }

const COMMAND_TTL_MS = 10 * 60 * 1000;
const REDEEM_WINDOW_MS = 15 * 60 * 1000;
const REDEEM_MAX_FAILURES = 10;

const s = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

/** Commands as shown in the console: an add-on install shows which add-on, not its code. */
const commandSummary = (c: any) => {
  const o = typeof c.toJSON === 'function' ? c.toJSON() : c;
  const pkg = o.envelope?.payload?.package;
  if (!pkg) return o;
  return { ...o, envelope: { ...o.envelope, payload: { plugin_id: pkg.manifest?.id, version: pkg.manifest?.version, name: pkg.manifest?.name } } };
};

export default function consoleRoutes(ctx: CloudContext) {
  const { m } = ctx;
  const router = Router();
  const redeemFailures = new Map<string, number[]>();

  const audit = (agent: Agent, action: string, extra: Record<string, any> = {}) =>
    m.CloudAudit.create({ actor: { kind: 'agent', id: agent.id, name: agent.name }, action, ...extra, purge_at: purgeAfter(ctx.retention.auditDays) });

  router.post('/login', async (req: Request, res: Response) => {
    const email = s(req.body?.email, 120).toLowerCase();
    const agent = email ? await m.ConsoleAgent.findOne({ email, is_active: true }) : null;
    if (!agent || !(await bcrypt.compare(String(req.body?.password ?? ''), agent.password_hash))) {
      res.status(401).json({ error: 'Wrong email or password.' });
      return;
    }
    const token = jwt.sign({ id: String(agent._id), name: agent.name, email: agent.email, role: agent.role }, ctx.jwtSecret, { expiresIn: '12h' });
    res.json({ token, agent: { id: agent._id, name: agent.name, email: agent.email, role: agent.role } });
  });

  router.use(async (req: AgentRequest, res: Response, next: NextFunction) => {
    const header = req.headers.authorization || '';
    try {
      const decoded: any = jwt.verify(header.startsWith('Bearer ') ? header.slice(7) : '', ctx.jwtSecret);
      const agent = await m.ConsoleAgent.findById(decoded.id).select('name email role is_active').lean();
      if (!agent?.is_active) throw new Error('inactive');
      req.agent = { id: String(agent._id), name: agent.name, email: agent.email, role: agent.role as Agent['role'] };
      next();
    } catch {
      res.status(401).json({ error: 'Please sign in to the support console.' });
    }
  });

  const adminOnly = (req: AgentRequest, res: Response, next: NextFunction) => {
    if (req.agent?.role !== 'admin') { res.status(403).json({ error: 'Only console admins can do this.' }); return; }
    next();
  };

  router.get('/me', (req: AgentRequest, res: Response) => { res.json({ agent: req.agent }); });

  router.get('/meta', (_req, res: Response) => {
    res.json({
      protocol_version: PROTOCOL_VERSION,
      scopes: SUPPORT_SCOPES,
      commands: COMMAND_CATALOG,
      plugin_datasets: PLUGIN_DATASETS,
      ticket_categories: TICKET_CATEGORIES,
      heartbeat_interval_s: ctx.heartbeatIntervalS,
    });
  });

  // ───────────── stores ─────────────

  const storeView = (st: any) => ({
    store_id: st.store_id, software_id: st.software_id || '', business_name: st.business_name, business_type: st.business_type, city: st.city, state: st.state,
    plan: st.plan, status: st.status, disabled_reason: st.disabled_reason, app_version: st.app_version, platform: st.platform,
    registered_at: st.registered_at, last_seen_at: st.last_seen_at, health: st.health,
    issued_by: st.issued_by, issued_at: st.issued_at, claim_expires_at: st.claim_expires_at, claimed_at: st.claimed_at, issue_notes: st.issue_notes,
    // Issued but not set up yet; past its window it can no longer be claimed
    waiting_for_setup: st.status === 'issued',
    has_pin: Boolean(st.pin_hash),
    pin_locked: st.status === 'issued' && (st.pin_failures || 0) >= PIN_MAX_FAILURES,
    setup_window_expired: st.status === 'issued' && Boolean(st.claim_expires_at && new Date(st.claim_expires_at).getTime() <= Date.now()),
    // Offline after three missed heartbeats
    online: st.status !== 'issued' && Boolean(st.last_seen_at && Date.now() - new Date(st.last_seen_at).getTime() < ctx.heartbeatIntervalS * 3000),
  });

  // ───────────── issuing Software IDs ─────────────

  /**
   * Issue a Software ID for a store that is about to install InVenTO. The team gives the ID to the
   * owner, who must enter it as the first step of setup; it can be claimed by one installation only.
   */
  router.post('/software-ids', adminOnly, async (req: AgentRequest, res: Response) => {
    const b = req.body || {};
    const business_name = s(b.business_name, 120);
    const days = b.setup_within_days === undefined ? 30 : Number(b.setup_within_days);
    if (!business_name) { res.status(400).json({ error: 'Enter the store name the ID is for.' }); return; }
    if (!Number.isInteger(days) || days < 1 || days > 90) { res.status(400).json({ error: 'Setup must happen within 1 to 90 days.' }); return; }
    const st = await m.Store.create({
      store_id: newId('st'), status: 'issued', business_name, city: s(b.city, 60), state: s(b.state, 60),
      business_type: s(b.business_type, 40) || 'jewellery', plan: s(b.plan, 40) || 'trial', issue_notes: s(b.notes, 300),
      issued_by: { kind: 'agent', id: req.agent!.id, name: req.agent!.name }, issued_at: new Date(),
      claim_expires_at: new Date(Date.now() + days * 86_400_000),
    });
    await assignSoftwareId(m, st, ctx.softwareIdPrefix);
    const pin = await issuePin(m, st);
    await audit(req.agent!, 'software_id.issued', { store_id: st.store_id, details: { software_id: st.software_id, business_name, plan: st.plan, days } });
    // The PIN is returned this once; only its hash is stored
    res.status(201).json({ store: storeView((await m.Store.findById(st._id))!), pin });
  });

  /** New setup PIN for an ID that is waiting for setup (owner lost it, or it locked after wrong tries). */
  router.post('/stores/:id/reset-pin', adminOnly, async (req: AgentRequest, res: Response) => {
    const st = await m.Store.findOne({ store_id: String(req.params.id), status: 'issued' });
    if (!st) { res.status(409).json({ error: 'Only a Software ID that is waiting for setup has a PIN.' }); return; }
    const pin = await issuePin(m, st);
    await audit(req.agent!, 'software_id.pin_reset', { store_id: st.store_id, details: { software_id: st.software_id } });
    res.json({ store: storeView((await m.Store.findById(st._id))!), pin });
  });

  /** Withdraw an issued ID that was never set up (frees it; nothing else references it). */
  router.post('/stores/:id/cancel-issue', adminOnly, async (req: AgentRequest, res: Response) => {
    const st = await m.Store.findOneAndDelete({ store_id: String(req.params.id), status: 'issued', install_id: { $exists: false } });
    if (!st) { res.status(409).json({ error: 'Only a Software ID that has not been set up yet can be cancelled.' }); return; }
    await audit(req.agent!, 'software_id.cancelled', { details: { software_id: st.software_id, business_name: st.business_name } });
    res.json({ ok: true });
  });

  /**
   * Let the owner run setup again with the same Software ID — on a new computer after a reinstall, or
   * after the setup window ran out. The previous installation is cut off (its credentials stop working).
   */
  router.post('/stores/:id/reopen-setup', adminOnly, async (req: AgentRequest, res: Response) => {
    const days = req.body?.setup_within_days === undefined ? 7 : Number(req.body.setup_within_days);
    if (!Number.isInteger(days) || days < 1 || days > 90) { res.status(400).json({ error: 'Setup must happen within 1 to 90 days.' }); return; }
    const st = await m.Store.findOne({ store_id: String(req.params.id) });
    if (!st) { res.status(404).json({ error: 'Store not found.' }); return; }
    if (st.status === 'disabled') { res.status(409).json({ error: 'Enable the store first.' }); return; }
    const wasInstalled = Boolean(st.install_id);
    await m.Store.updateOne({ _id: st._id }, {
      $set: { status: 'issued', claim_expires_at: new Date(Date.now() + days * 86_400_000) },
      $unset: { install_id: 1, public_key: 1, token_hash: 1 },
    });
    const pin = await issuePin(m, st);   // a fresh PIN for the new setup
    await audit(req.agent!, 'software_id.setup_reopened', { store_id: st.store_id, details: { software_id: st.software_id, previous_installation_cut_off: wasInstalled, days } });
    res.json({ store: storeView((await m.Store.findById(st._id))!), pin });
  });

  router.get('/stores', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    if (req.query.status) f.status = s(req.query.status, 20);
    if (req.query.business_type) f.business_type = s(req.query.business_type, 40);
    if (req.query.q) {
      // One box: a Software ID (any case/spacing, full or first characters) or part of the store name
      const q = s(req.query.q, 60);
      const sid = normalizeSoftwareId(q);
      f.$or = [
        { business_name: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
        ...(sid.length >= 2 ? [{ software_id: { $regex: `^${sid}` } }] : []),
      ];
    }
    const stores = await m.Store.find(f).sort({ last_seen_at: -1 }).limit(200);
    res.json({ stores: stores.map(storeView) });
  });

  router.get('/stores/:id', async (req: AgentRequest, res: Response) => {
    // Accepts the internal store id or the Software ID (e.g. /stores/IX48213)
    const id = String(req.params.id);
    const st = await m.Store.findOne({ $or: [{ store_id: id }, { software_id: normalizeSoftwareId(id) }] });
    if (!st) { res.status(404).json({ error: 'Store not found.' }); return; }
    const [devices, sessions, commands, tickets, diagnostics, plugins] = await Promise.all([
      m.StoreDevice.find({ store_id: st.store_id }).sort({ last_seen_at: -1 }),
      m.SupportSession.find({ store_id: st.store_id }).sort({ createdAt: -1 }).limit(20).select('-code_hash'),
      m.RemoteCommand.find({ store_id: st.store_id }).sort({ createdAt: -1 }).limit(20).select('-signature'),
      m.SupportTicket.find({ store_id: st.store_id }).sort({ last_activity_at: -1 }).limit(20).select('-messages'),
      m.DiagnosticBundle.find({ store_id: st.store_id }).sort({ createdAt: -1 }).limit(20).select('-data'),
      m.StorePlugin.find({ store_id: st.store_id, status: 'installed' }).sort({ updatedAt: -1 }),
    ]);
    res.json({ store: storeView(st), devices, sessions, commands: commands.map(commandSummary), tickets, diagnostics, plugins });
  });

  router.post('/stores/:id/disable', adminOnly, async (req: AgentRequest, res: Response) => {
    const reason = s(req.body?.reason, 300);
    if (!reason) { res.status(400).json({ error: 'Give a reason — the store owner will see that the store was disabled.' }); return; }
    const st = await m.Store.findOneAndUpdate({ store_id: String(req.params.id), status: { $ne: 'issued' } }, { $set: { status: 'disabled', disabled_reason: reason } }, { new: true });
    if (!st) { res.status(404).json({ error: 'Store not found.' }); return; }
    await audit(req.agent!, 'store.disabled', { store_id: st.store_id, details: { reason } });
    res.json({ store: storeView(st) });
  });

  router.post('/stores/:id/enable', adminOnly, async (req: AgentRequest, res: Response) => {
    const st = await m.Store.findOneAndUpdate({ store_id: String(req.params.id), status: 'disabled' }, { $set: { status: 'active', disabled_reason: '' } }, { new: true });
    if (!st) { res.status(404).json({ error: 'Store not found.' }); return; }
    await audit(req.agent!, 'store.enabled', { store_id: st.store_id });
    res.json({ store: storeView(st) });
  });

  /** Invalidate the store's connector token. The connector re-registers with its device key and gets a new one. */
  router.post('/stores/:id/rotate-credentials', adminOnly, async (req: AgentRequest, res: Response) => {
    const st = await m.Store.findOneAndUpdate({ store_id: String(req.params.id) }, { $set: { token_hash: sha256(newToken()), token_issued_at: new Date() } }, { new: true });
    if (!st) { res.status(404).json({ error: 'Store not found.' }); return; }
    await audit(req.agent!, 'store.credentials_rotated', { store_id: st.store_id });
    res.json({ ok: true });
  });

  // ───────────── enrollment (activation) codes ─────────────

  const enrollmentView = (e: any) => ({
    code_id: e.code_id, label: e.label, plan: e.plan, max_uses: e.max_uses, uses: e.uses, expires_at: e.expires_at,
    revoked: e.revoked, created_by: e.created_by, last_used_at: e.last_used_at, created_at: e.createdAt,
    usable: !e.revoked && new Date(e.expires_at) > new Date() && (e.max_uses === 0 || e.uses < e.max_uses),
  });

  router.get('/enrollments', adminOnly, async (_req: AgentRequest, res: Response) => {
    const codes = await m.EnrollmentCode.find().sort({ createdAt: -1 }).limit(200);
    res.json({ enrollments: codes.map(enrollmentView) });
  });

  /** Issue an activation code. The code is returned once; only its hash is kept. */
  router.post('/enrollments', adminOnly, async (req: AgentRequest, res: Response) => {
    const b = req.body || {};
    const label = s(b.label, 120);
    const plan = s(b.plan, 40) || 'trial';
    const max_uses = b.max_uses === undefined ? 1 : Number(b.max_uses);
    const days = b.expires_in_days === undefined ? 30 : Number(b.expires_in_days);
    if (!label) { res.status(400).json({ error: 'Say who this code is for (label).' }); return; }
    if (!Number.isInteger(max_uses) || max_uses < 0 || max_uses > 1000) { res.status(400).json({ error: 'Uses must be 0 (unlimited) to 1000.' }); return; }
    if (!Number.isInteger(days) || days < 1 || days > 365) { res.status(400).json({ error: 'A code can be valid for 1 to 365 days.' }); return; }
    const code = newEnrollmentCode();
    const e = await m.EnrollmentCode.create({
      code_id: newId('en'), code_hash: sha256(normalizeCode(code)), label, plan, max_uses,
      expires_at: new Date(Date.now() + days * 86_400_000), created_by: { kind: 'agent', id: req.agent!.id, name: req.agent!.name },
    });
    await audit(req.agent!, 'enrollment.created', { details: { code_id: e.code_id, label, plan, max_uses, days } });
    res.status(201).json({ code, enrollment: enrollmentView(e) });
  });

  router.post('/enrollments/:id/revoke', adminOnly, async (req: AgentRequest, res: Response) => {
    const e = await m.EnrollmentCode.findOneAndUpdate({ code_id: String(req.params.id) }, { $set: { revoked: true } }, { new: true });
    if (!e) { res.status(404).json({ error: 'Code not found.' }); return; }
    await audit(req.agent!, 'enrollment.revoked', { details: { code_id: e.code_id } });
    res.json({ enrollment: enrollmentView(e) });
  });

  // ───────────── tickets ─────────────

  router.get('/tickets', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    for (const key of ['category', 'severity', 'status', 'business_type', 'module', 'platform', 'plan', 'store_id']) {
      if (req.query[key]) f[key] = s(req.query[key], 60);
    }
    if (req.query.software_id) {
      const st = await m.Store.findOne({ software_id: normalizeSoftwareId(req.query.software_id) }).select('store_id').lean();
      f.store_id = st?.store_id || '__none__';
    }
    const tickets = await m.SupportTicket.find(f).sort({ last_activity_at: -1 }).limit(200).select('-messages').lean();
    const stores = new Map((await m.Store.find({ store_id: { $in: [...new Set(tickets.map(t => t.store_id))] } }).select('store_id business_name software_id').lean())
      .map((x: any) => [x.store_id, x]));
    res.json({ tickets: tickets.map(t => ({ ...t, business_name: stores.get(t.store_id)?.business_name || '', software_id: stores.get(t.store_id)?.software_id || '' })) });
  });

  router.get('/tickets/:id', async (req: AgentRequest, res: Response) => {
    const t = await m.SupportTicket.findOne({ ticket_id: String(req.params.id) });
    if (!t) { res.status(404).json({ error: 'Ticket not found.' }); return; }
    const st = await m.Store.findOne({ store_id: t.store_id }).select('business_name software_id').lean() as any;
    res.json({ ticket: { ...t.toJSON(), business_name: st?.business_name || '', software_id: st?.software_id || '' } });
  });

  router.post('/tickets/:id/reply', async (req: AgentRequest, res: Response) => {
    const body = s(req.body?.body, 4000);
    if (!body) { res.status(400).json({ error: 'Write a reply first.' }); return; }
    const now = new Date();
    const t = await m.SupportTicket.findOneAndUpdate(
      { ticket_id: String(req.params.id) },
      {
        $push: { messages: { message_id: newId('msg'), author: { kind: 'agent', id: req.agent!.id, name: req.agent!.name }, body, at: now } },
        $set: { last_activity_at: now, status: req.body?.status === 'waiting_on_owner' ? 'waiting_on_owner' : 'in_progress' },
        $unset: { purge_at: 1 },
      },
      { new: true },
    );
    if (!t) { res.status(404).json({ error: 'Ticket not found.' }); return; }
    await audit(req.agent!, 'ticket.replied', { store_id: t.store_id, ticket_id: t.ticket_id });
    res.json({ ticket: t });
  });

  router.patch('/tickets/:id', async (req: AgentRequest, res: Response) => {
    const set: any = {};
    const b = req.body || {};
    if (['open', 'in_progress', 'waiting_on_owner', 'resolved', 'closed'].includes(b.status)) set.status = b.status;
    if (['low', 'normal', 'high', 'urgent'].includes(b.severity)) set.severity = b.severity;
    if ((TICKET_CATEGORIES as readonly string[]).includes(b.category)) set.category = b.category;
    if (b.module) set.module = s(b.module, 40);
    if (!Object.keys(set).length) { res.status(400).json({ error: 'Nothing to change.' }); return; }
    // Retention: a resolved/closed ticket is deleted after the retention period unless it is reopened
    const update: any = { $set: set };
    if (set.status === 'resolved' || set.status === 'closed') set.purge_at = purgeAfter(ctx.retention.ticketDays);
    else if (set.status) update.$unset = { purge_at: 1 };
    const t = await m.SupportTicket.findOneAndUpdate({ ticket_id: String(req.params.id) }, update, { new: true }).select('-messages');
    if (!t) { res.status(404).json({ error: 'Ticket not found.' }); return; }
    await audit(req.agent!, 'ticket.updated', { store_id: t.store_id, ticket_id: t.ticket_id, details: set });
    res.json({ ticket: t });
  });

  // ───────────── support sessions ─────────────

  /** Join a session with the one-time code the owner read out. Codes are single-use and expire. */
  router.post('/sessions/redeem', async (req: AgentRequest, res: Response) => {
    const agent = req.agent!;
    const now = Date.now();
    const recent = (redeemFailures.get(agent.id) || []).filter(t => now - t < REDEEM_WINDOW_MS);
    if (recent.length >= REDEEM_MAX_FAILURES) {
      res.status(429).json({ error: 'Too many wrong codes. Wait 15 minutes and check the code with the owner.' });
      return;
    }
    const code = normalizeCode(req.body?.code);
    const session = code.length >= 8
      ? await m.SupportSession.findOneAndUpdate(
        { code_hash: sha256(code), status: 'pending', expires_at: { $gt: new Date() } },
        { $set: { status: 'active', redeemed_by: { kind: 'agent', id: agent.id, name: agent.name }, redeemed_at: new Date(), notified_store: false } },
        { new: true },
      )
      : null;
    if (!session) {
      redeemFailures.set(agent.id, [...recent, now]);
      await audit(agent, 'session.redeem_failed');
      res.status(404).json({ error: 'That code is wrong, already used, or expired. Ask the owner to start a new support session.' });
      return;
    }
    await audit(agent, 'session.redeemed', { store_id: session.store_id, session_id: session.session_id, details: { scopes: session.scopes } });
    const st = await m.Store.findOne({ store_id: session.store_id });
    res.json({ session: { ...sessionUpdate(session), scopes: session.scopes, reason: session.reason, store_id: session.store_id }, store: st ? storeView(st) : null });
  });

  router.get('/sessions', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    if (req.query.store_id) f.store_id = s(req.query.store_id, 80);
    if (req.query.mine) f['redeemed_by.id'] = req.agent!.id;
    const sessions = await m.SupportSession.find(f).sort({ createdAt: -1 }).limit(100).select('-code_hash');
    res.json({ sessions });
  });

  router.post('/sessions/:id/end', async (req: AgentRequest, res: Response) => {
    const session = await m.SupportSession.findOneAndUpdate(
      { session_id: String(req.params.id), status: 'active', 'redeemed_by.id': req.agent!.id },
      { $set: { status: 'ended', notified_store: false } },
      { new: true },
    );
    if (!session) { res.status(404).json({ error: 'No active session of yours with that id.' }); return; }
    await audit(req.agent!, 'session.ended', { store_id: session.store_id, session_id: session.session_id });
    res.json({ session: sessionUpdate(session) });
  });

  // ───────────── add-on packages ─────────────

  const packageView = (p: any) => ({
    plugin_id: p.plugin_id, version: p.version, name: p.manifest?.name, description: p.manifest?.description, manifest: p.manifest,
    code_sha256: p.code_sha256, code_bytes: Buffer.byteLength(p.code || ''), notes: p.notes, status: p.status, created_by: p.created_by, created_at: p.createdAt,
  });

  /** Upload a new add-on version (InvyoX developers). It is validated, then signed with the command key. */
  router.post('/plugins', adminOnly, async (req: AgentRequest, res: Response) => {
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
        notes: s(req.body?.notes, 500), created_by: { kind: 'agent', id: req.agent!.id, name: req.agent!.name },
      });
      await audit(req.agent!, 'plugin.uploaded', { details: { plugin_id: p.plugin_id, version: p.version, code_sha256 } });
      res.status(201).json({ plugin: packageView(p) });
    } catch (err: any) {
      if (err?.code === 11000) { res.status(409).json({ error: `Version ${manifest.version} of "${manifest.id}" already exists — bump the version.` }); return; }
      throw err;
    }
  });

  router.get('/plugins', async (_req: AgentRequest, res: Response) => {
    const list = await m.PluginPackage.find().sort({ plugin_id: 1, createdAt: -1 }).select('-code').limit(500);
    res.json({ plugins: list.map(packageView) });
  });

  router.get('/plugins/:id/:version', async (req: AgentRequest, res: Response) => {
    const p = await m.PluginPackage.findOne({ plugin_id: String(req.params.id), version: String(req.params.version) });
    if (!p) { res.status(404).json({ error: 'Add-on version not found.' }); return; }
    const installs = await m.StorePlugin.find({ plugin_id: p.plugin_id, status: 'installed' });
    res.json({ plugin: { ...packageView(p), code: p.code }, installed_on: installs });
  });

  router.post('/plugins/:id/:version/withdraw', adminOnly, async (req: AgentRequest, res: Response) => {
    const p = await m.PluginPackage.findOneAndUpdate({ plugin_id: String(req.params.id), version: String(req.params.version) }, { $set: { status: 'withdrawn' } }, { new: true });
    if (!p) { res.status(404).json({ error: 'Add-on version not found.' }); return; }
    await audit(req.agent!, 'plugin.withdrawn', { details: { plugin_id: p.plugin_id, version: p.version } });
    res.json({ plugin: packageView(p) });
  });

  // ───────────── remote commands ─────────────

  /**
   * Issue a signed command inside a session the calling agent joined. The cloud checks scope here,
   * and the store checks it again against its own record of what the owner approved.
   */
  router.post('/commands', async (req: AgentRequest, res: Response) => {
    const agent = req.agent!;
    const b = req.body || {};
    if (!isCommandType(b.type)) { res.status(400).json({ error: 'Unknown command type.' }); return; }
    const reason = s(b.reason, 300);
    if (!reason) { res.status(400).json({ error: 'Every remote change needs a reason the owner can read.' }); return; }
    let payload = b.payload && typeof b.payload === 'object' && !Array.isArray(b.payload) ? b.payload : null;
    if (!payload) { res.status(400).json({ error: 'payload must be an object.' }); return; }
    if (b.type === 'plugin.install') {
      // Agents pick a registered, signed package; they can never send arbitrary code
      const pkg = await m.PluginPackage.findOne({ plugin_id: s(payload.plugin_id, 60), version: s(payload.version, 20), status: 'active' });
      if (!pkg) { res.status(400).json({ error: 'Choose an active add-on version from the registry.' }); return; }
      payload = { package: { manifest: pkg.manifest, code: pkg.code, signature: pkg.signature } };
    }

    const session = await m.SupportSession.findOne({ session_id: s(b.session_id, 80) });
    if (!session || session.status !== 'active' || session.expires_at.getTime() <= Date.now()) {
      res.status(409).json({ error: 'That support session is not active.' });
      return;
    }
    if (session.redeemed_by?.id !== agent.id) { res.status(403).json({ error: 'Only the agent who joined this session can send commands in it.' }); return; }
    const spec = COMMAND_CATALOG[b.type as keyof typeof COMMAND_CATALOG];
    if (!session.scopes.includes(spec.scope)) {
      await audit(agent, 'command.refused_scope', { store_id: session.store_id, session_id: session.session_id, details: { type: b.type } });
      res.status(403).json({ error: `The owner did not allow "${SUPPORT_SCOPES[spec.scope]}" in this session.` });
      return;
    }
    let ticket_id: string | null = null;
    if (b.ticket_id) {
      const t = await m.SupportTicket.findOne({ ticket_id: s(b.ticket_id, 80), store_id: session.store_id }).select('ticket_id');
      if (!t) { res.status(400).json({ error: 'That ticket does not belong to this store.' }); return; }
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
      envelope, signature: ctx.signer.sign(envelope), issued_by: { kind: 'agent', id: agent.id, name: agent.name }, ticket_id,
      purge_at: purgeAfter(ctx.retention.auditDays),
    });
    await audit(agent, 'command.issued', { store_id: cmd.store_id, session_id: cmd.session_id, command_id: cmd.command_id, ticket_id: ticket_id || undefined, details: { type: cmd.type, payload: commandSummary(cmd).envelope.payload, reason } });
    res.status(201).json({ command: commandSummary(cmd) });
  });

  router.get('/commands', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    if (req.query.store_id) f.store_id = s(req.query.store_id, 80);
    if (req.query.session_id) f.session_id = s(req.query.session_id, 80);
    const commands = await m.RemoteCommand.find(f).sort({ createdAt: -1 }).limit(100).select('-signature');
    res.json({ commands: commands.map(commandSummary) });
  });

  router.get('/commands/:id', async (req: AgentRequest, res: Response) => {
    const cmd = await m.RemoteCommand.findOne({ command_id: String(req.params.id) }).select('-signature');
    if (!cmd) { res.status(404).json({ error: 'Command not found.' }); return; }
    res.json({ command: commandSummary(cmd) });
  });

  // ───────────── diagnostics ─────────────

  router.get('/diagnostics', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    if (req.query.store_id) f.store_id = s(req.query.store_id, 80);
    const bundles = await m.DiagnosticBundle.find(f).sort({ createdAt: -1 }).limit(100).select('-data');
    res.json({ diagnostics: bundles });
  });

  /** Viewing a report is itself audited: who looked at which store's diagnostics, and when. */
  router.get('/diagnostics/:id', async (req: AgentRequest, res: Response) => {
    const bundle = await m.DiagnosticBundle.findOne({ bundle_id: String(req.params.id) });
    if (!bundle) { res.status(404).json({ error: 'Report not found (reports are deleted automatically after the retention period).' }); return; }
    await audit(req.agent!, 'diagnostics.viewed', { store_id: bundle.store_id, details: { bundle_id: bundle.bundle_id } });
    res.json({ diagnostic: bundle });
  });

  router.get('/audit', async (req: AgentRequest, res: Response) => {
    const f: any = {};
    if (req.query.store_id) f.store_id = s(req.query.store_id, 80);
    const events = await m.CloudAudit.find(f).sort({ createdAt: -1 }).limit(200);
    res.json({ events });
  });

  return router;
}
