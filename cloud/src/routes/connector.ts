import { Router, Request, Response, NextFunction } from 'express';
import { CloudContext, purgeAfter } from '../context';
import bcrypt from 'bcryptjs';
import { assignSoftwareId, PIN_MAX_FAILURES } from '../softwareId';
import { issueLicence, newId, newToken, normalizeCode, sha256, verifyStoreProof } from '../signing';
import { COMMAND_CATALOG, SCOPE_IDS, isScope, normalizeSoftwareId, SOFTWARE_ID_RE } from '../protocol';
import { nextNumber } from '../models';
import { asyncRouter, createLimiter, escapeRegex } from '../http';
import { dueDates, targetsFor } from '../sla';
import { ATTACHMENTS_PER_TICKET, attachmentMeta, readAttachment } from '../attachments';
import { recordUpdateReport, releaseOfferFor } from './releases';

/**
 * API for store connectors. Stores always call out to the cloud (HTTPS); the cloud never opens a
 * connection into a shop. Every route except /register needs the store's connector token.
 */

export interface StoreRequest extends Request { store?: any }

const PROOF_WINDOW_MS = 5 * 60 * 1000;
// bcrypt of a random value, compared against when no Software ID matches (constant-time claims)
const DUMMY_PIN_HASH = bcrypt.hashSync(String(Math.random()), 10);
const MAX_SESSION_MS = 4 * 60 * 60 * 1000;

const s = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const isPlain = (v: unknown): v is Record<string, any> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Only these health fields are stored — anything else a connector sends is dropped. */
export const safeHealth = (h: unknown) => {
  const x = isPlain(h) ? h : {};
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
  return {
    backend: s(x.backend, 20) || 'unknown',
    database: s(x.database, 20) || 'unknown',
    uptime_s: num(x.uptime_s),
    queued_events: num(x.queued_events),
    missed_heartbeats: num(x.missed_heartbeats),
    memory_mb: num(x.memory_mb),
    node_version: s(x.node_version, 20),
    last_error: s(x.last_error, 300),
  };
};

/** Safe context attached to a ticket: app facts, never customer or business records. */
export const safeContext = (c: unknown) => {
  const x = isPlain(c) ? c : {};
  return {
    app_version: s(x.app_version, 40),
    platform: s(x.platform, 40),
    business_type: s(x.business_type, 40),
    page: s(x.page, 80),
    device_id: s(x.device_id, 80),
    modules_enabled: Array.isArray(x.modules_enabled) ? x.modules_enabled.slice(0, 30).map((m: unknown) => s(m, 30)) : [],
  };
};

const PERMISSION_STATES = ['granted', 'denied', 'prompt', 'unsupported'];

/**
 * Counters, phones and tablets that use this store's InVenTO, as reported by the store (allow-listed:
 * device facts, the signed-in user's display name and role, printers/scanners — no business data).
 */
export const safeClients = (list: unknown) => (Array.isArray(list) ? list.slice(0, 30) : []).filter(isPlain).map((c: any) => {
  const perms = isPlain(c.permissions) ? c.permissions : {};
  const caps = isPlain(c.capabilities) ? c.capabilities : {};
  return {
    device_id: s(c.device_id, 80),
    kind: ['counter', 'phone', 'tablet'].includes(c.kind) ? c.kind : 'counter',
    label: s(c.label, 60),
    platform: s(c.platform, 40),
    browser: s(c.browser, 60),
    app_version: s(c.app_version, 40),
    last_user: isPlain(c.last_user) ? { name: s(c.last_user.name, 80), role: s(c.last_user.role, 30) } : undefined,
    capabilities: Object.fromEntries(['camera', 'microphone', 'bluetooth', 'usb', 'serial', 'printing', 'touch'].map(k => [k, Boolean(caps[k])])),
    permissions: Object.fromEntries(['camera', 'microphone'].map(k => [k, PERMISSION_STATES.includes(perms[k]) ? perms[k] : 'unsupported'])),
    printers: (Array.isArray(c.printers) ? c.printers.slice(0, 5) : []).filter(isPlain).map((p: any) => ({ name: s(p.name, 60), kind: s(p.kind, 30), connection: s(p.connection, 20) })),
    scanners: (Array.isArray(c.scanners) ? c.scanners.slice(0, 5) : []).filter(isPlain).map((p: any) => ({ name: s(p.name, 60), connection: s(p.connection, 20) })),
    last_seen_at: Number.isFinite(Date.parse(c.last_seen_at)) ? new Date(c.last_seen_at) : null,
  };
}).filter(c => c.device_id);

const healthStateOf = (h: { backend: string; database: string }) => (h.backend === 'ok' && h.database === 'connected' ? 'ok' : 'degraded');

/** Profile fields the store sent; empty ones are dropped so they never wipe what InvyoX entered when issuing the ID. */
const safeProfile = (p: unknown) => {
  const x = isPlain(p) ? p : {};
  const all = { business_name: s(x.business_name, 120), business_type: s(x.business_type, 40), city: s(x.city, 60), state: s(x.state, 60) };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v)) as Partial<typeof all>;
};

/** What a store (owner) sees of its own ticket. */
export const ownerTicket = (t: any, attachments: any[] = []) => ({
  ticket_id: t.ticket_id, number: t.number, subject: t.subject, category: t.category, severity: t.severity,
  module: t.module, status: t.status, last_activity_at: t.last_activity_at, created_at: t.createdAt,
  messages: (t.messages || []).map((m: any) => ({ message_id: m.message_id, author: { kind: m.author.kind, name: m.author.name }, body: m.body, at: m.at })),
  // Only files the owner sent or support chose to share; internal attachments and notes never appear
  attachments: attachments.filter(a => a.ticket_id === t.ticket_id && a.visibility === 'owner_visible').map(a => {
    const x = attachmentMeta(a);
    return { attachment_id: x.attachment_id, filename: x.filename, content_type: x.content_type, size_bytes: x.size_bytes, source: x.source, created_at: x.created_at };
  }),
});

export const sessionUpdate = (x: any) => ({
  session_id: x.session_id, status: x.status, expires_at: x.expires_at,
  redeemed_by: x.redeemed_by ? { name: x.redeemed_by.name } : null, redeemed_at: x.redeemed_at || null,
});

export default function connectorRoutes(ctx: CloudContext) {
  const { m } = ctx;
  const router = asyncRouter();
  const attachmentLimit = createLimiter(30, 60 * 60_000);

  const audit = (store_id: string, action: string, details: Record<string, any> = {}, extra: Record<string, any> = {}) =>
    m.CloudAudit.create({ actor: { kind: 'store', id: store_id || undefined }, action, store_id: store_id || undefined, details, ...extra, purge_at: purgeAfter(ctx.retention.auditDays) });

  /**
   * Register (or re-register) a store. The store proves it holds the private key for `public_key`
   * by signing "register:<install_id>:<timestamp>". Re-registration with the same key is idempotent:
   * same store_id, fresh token (this is also how credential rotation completes).
   */
  const registerHits = new Map<string, number[]>();

  /** Per-IP sliding window on /register (registration is the only unauthenticated store route). */
  const registerRateLimit = (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const recent = (registerHits.get(ip) || []).filter(t => now - t < ctx.registerLimit.windowMs);
    if (recent.length >= ctx.registerLimit.max) {
      res.status(429).json({ code: 'rate_limited', error: 'Too many registration attempts. Try again later.' });
      return;
    }
    recent.push(now);
    registerHits.set(ip, recent);
    if (registerHits.size > 10_000) registerHits.clear();   // bound memory under a flood
    next();
  };

  /** Consume one use of a valid enrollment code; null if it is wrong, used up, expired or revoked. */
  const useEnrollmentCode = (code: unknown) => {
    const normal = normalizeCode(code);
    if (normal.length < 12) return Promise.resolve(null);
    return m.EnrollmentCode.findOneAndUpdate(
      {
        code_hash: sha256(normal), revoked: false, expires_at: { $gt: new Date() },
        $or: [{ max_uses: 0 }, { $expr: { $lt: ['$uses', '$max_uses'] } }],
      },
      { $inc: { uses: 1 }, $set: { last_used_at: new Date() } },
      { new: true },
    );
  };

  // Wrong Software IDs are limited per IP: IDs are short (made to be read out), so guessing must be slow
  const claimFailures = new Map<string, number[]>();
  const CLAIM_MAX_FAILURES = 10;
  const CLAIM_WINDOW_MS = 60 * 60 * 1000;
  const claimBlocked = (ip: string) => (claimFailures.get(ip) || []).filter(t => Date.now() - t < CLAIM_WINDOW_MS).length >= CLAIM_MAX_FAILURES;
  const claimFailed = (ip: string) => {
    claimFailures.set(ip, [...(claimFailures.get(ip) || []).filter(t => Date.now() - t < CLAIM_WINDOW_MS), Date.now()]);
    if (claimFailures.size > 10_000) claimFailures.clear();
  };

  router.post('/register', registerRateLimit, async (req: Request, res: Response) => {
    const b = req.body || {};
    const install_id = s(b.install_id, 80);
    const public_key = s(b.public_key, 2000);
    const timestamp = Number(b.timestamp);
    if (!install_id || !public_key || !b.proof || !Number.isFinite(timestamp)) {
      res.status(400).json({ code: 'invalid_request', error: 'install_id, public_key, timestamp and proof are required.' });
      return;
    }
    if (Math.abs(Date.now() - timestamp) > PROOF_WINDOW_MS) {
      res.status(400).json({ code: 'clock_skew', error: 'Registration proof is too old or the device clock is wrong.' });
      return;
    }
    if (!verifyStoreProof(public_key, `register:${install_id}:${timestamp}`, String(b.proof))) {
      res.status(401).json({ code: 'bad_proof', error: 'Registration proof did not verify.' });
      return;
    }

    const profile = safeProfile(b.profile);
    const device = isPlain(b.device) ? b.device : {};
    const token = newToken();
    const now = new Date();
    let store = await m.Store.findOne({ install_id });
    if (store) {
      if (store.public_key !== public_key) {
        await audit(store.store_id, 'store.register_conflict', { reason: 'different public key' });
        res.status(409).json({ code: 'identity_conflict', error: 'This installation is already registered with a different key.' });
        return;
      }
      if (store.status === 'disabled') {
        res.status(403).json({ code: 'store_disabled', error: 'This store has been disabled by InvyoX. Please contact support.', reason: store.disabled_reason });
        return;
      }
      Object.assign(store, profile, { token_hash: sha256(token), token_issued_at: now });
      await store.save();
      await audit(store.store_id, 'store.reregistered');
    } else {
      // A new installation must claim a Software ID that InvyoX issued in the console
      const sid = normalizeSoftwareId(b.software_id);
      if (!sid && ctx.requireSoftwareId) {
        res.status(403).json({ code: 'software_id_required', error: 'Enter the Software ID you received from InvyoX to set up this store.' });
        return;
      }
      if (sid) {
        const ip = req.ip || 'unknown';
        if (claimBlocked(ip)) {
          res.status(429).json({ code: 'rate_limited', error: 'Too many wrong Software IDs. Wait an hour, then check the ID with InvyoX.' });
          return;
        }
        // The Software ID and its 6-digit PIN must match an issued, unclaimed, unexpired, unlocked ID
        const pin = String(b.software_pin ?? '').trim();
        const candidate = SOFTWARE_ID_RE.test(sid) && /^\d{6}$/.test(pin)
          ? await m.Store.findOne({
            software_id: sid, status: 'issued', install_id: { $exists: false }, claim_expires_at: { $gt: now },
            pin_hash: { $exists: true }, pin_failures: { $lt: PIN_MAX_FAILURES },
          })
          : null;
        // Always spend the same bcrypt time, so response time does not reveal whether the ID exists
        const pinOk = await bcrypt.compare(pin || '000000', candidate?.pin_hash || DUMMY_PIN_HASH);
        const claimed = candidate && pinOk
          ? await m.Store.findOneAndUpdate(
            { _id: candidate._id, status: 'issued', install_id: { $exists: false } },
            {
              $set: {
                install_id, public_key, token_hash: sha256(token), token_issued_at: now, registered_at: now, claimed_at: now, status: 'active',
                ...profile, app_version: s(device.app_version, 40), platform: s(device.platform, 40),
              },
              $unset: { pin_hash: 1 },   // the PIN is single-use
            },
            { new: true },
          )
          : null;
        if (candidate && !pinOk) {
          const after = await m.Store.findOneAndUpdate({ _id: candidate._id }, { $inc: { pin_failures: 1 } }, { new: true });
          if ((after?.pin_failures || 0) >= PIN_MAX_FAILURES) await audit(candidate.store_id, 'software_id.pin_locked', { software_id: sid });
        }
        if (!claimed) {
          claimFailed(ip);
          await audit('', 'software_id.claim_failed', { software_id: sid });
          // One message for unknown, expired, used, locked IDs and wrong PINs, so nothing can be probed
          res.status(403).json({ code: 'invalid_software_id', error: "That Software ID and PIN don't match, or the ID has expired or is already in use. Please check them with InvyoX." });
          return;
        }
        store = claimed;
        await audit(store.store_id, 'software_id.claimed', { software_id: sid, platform: store.platform });
        await ctx.events.emit('store.activated', { store_id: store.store_id, software_id: sid }, { event_id: `store.activated:${store.store_id}:${now.getTime()}` });
      } else {
        // Development only (INVYOX_REQUIRE_SOFTWARE_ID=false): register without an issued ID
        store = await m.Store.create({
          store_id: newId('st'), install_id, public_key, token_hash: sha256(token), token_issued_at: now,
          registered_at: now, ...profile, app_version: s(device.app_version, 40), platform: s(device.platform, 40),
        });
        await audit(store.store_id, 'store.registered', profile);
        await ctx.events.emit('store.activated', { store_id: store.store_id, software_id: '' }, { event_id: `store.activated:${store.store_id}` });
      }
    }
    const software_id = await assignSoftwareId(m, store, ctx.softwareIdPrefix);
    res.json({
      store_id: store.store_id,
      software_id,
      connector_token: token,
      cloud_public_key: ctx.signer.publicKeyPem,
      heartbeat_interval_s: ctx.heartbeatIntervalS,
      support: { scopes: SCOPE_IDS },
      licence: issueLicence(ctx.signer, store, ctx.licenceLeaseDays),
      // What InvyoX entered when issuing the ID — setup pre-fills the store name from it
      issued_for: { business_name: store.business_name, city: store.city, state: store.state, plan: store.plan },
    });
  });

  // Everything below needs the connector token
  router.use(async (req: StoreRequest, res: Response, next: NextFunction) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const store = token ? await m.Store.findOne({ token_hash: sha256(token) }) : null;
    if (!store) { res.status(401).json({ code: 'invalid_credentials', error: 'Connector credentials are not valid. Re-register.' }); return; }
    // A disabled store can still talk to support (that is how the owner gets it restored); nothing else
    if (store.status === 'disabled' && !req.path.startsWith('/tickets')) {
      res.status(403).json({ code: 'store_disabled', error: 'This store has been disabled by InvyoX.', reason: store.disabled_reason });
      return;
    }
    req.store = store;
    next();
  });

  /**
   * An already-connected store applies a new activation code from its owner (e.g. a plan upgrade).
   * The code is consumed and its plan becomes the store's plan; a fresh licence carries the new plan.
   */
  router.post('/enrollment', async (req: StoreRequest, res: Response) => {
    const store = req.store;
    const e = await useEnrollmentCode(req.body?.enrollment_code);
    if (!e) {
      await audit(store.store_id, 'store.enrollment_failed');
      res.status(403).json({ code: 'invalid_enrollment', error: 'That InvyoX activation code is wrong, already used or expired.' });
      return;
    }
    const previous = store.plan;
    store.set({ plan: e.plan, enrolled_with: e.code_id });
    await store.save();
    await audit(store.store_id, 'store.plan_changed', { from: previous, to: e.plan, enrollment: e.code_id });
    await ctx.events.emit('store.plan_changed', { store_id: store.store_id, from: previous, to: e.plan });
    res.json({ plan: store.plan, licence: issueLicence(ctx.signer, store, ctx.licenceLeaseDays) });
  });

  /** Health + presence. The reply carries anything waiting for the store (commands, session changes). */
  router.post('/heartbeat', async (req: StoreRequest, res: Response) => {
    const store = req.store;
    const b = req.body || {};
    const now = new Date();
    const health = safeHealth(b.health);
    const device_id = s(b.device_id, 80);
    const app_version = s(b.app_version, 40);
    const platform = s(b.platform, 40);
    const profile = isPlain(b.profile) ? safeProfile(b.profile) : {};
    const health_state = healthStateOf(health);

    await m.Store.updateOne({ _id: store._id }, { $set: { last_seen_at: now, health, health_state, app_version, platform, ...profile } });
    // Timeline gets transitions only (never one row per heartbeat)
    if (store.health_state && store.health_state !== health_state) {
      await ctx.events.emit('store.health_changed', { store_id: store.store_id, from: store.health_state, to: health_state });
    }
    const offlineHours = store.last_seen_at ? (now.getTime() - new Date(store.last_seen_at).getTime()) / 3_600_000 : 0;
    if (offlineHours >= 24) await ctx.events.emit('store.back_online', { store_id: store.store_id, offline_hours: Math.round(offlineHours) });
    if (device_id) {
      await m.StoreDevice.updateOne(
        { store_id: store.store_id, device_id },
        { $set: { last_seen_at: now, platform, app_version, health, kind: 'host' }, $setOnInsert: { first_seen_at: now } },
        { upsert: true },
      );
    }
    for (const c of safeClients(b.clients)) {
      if (c.device_id === device_id) continue;
      const { device_id: cid, last_seen_at, ...rest } = c;
      await m.StoreDevice.updateOne(
        { store_id: store.store_id, device_id: cid },
        { $set: { ...rest, last_seen_at: last_seen_at || now }, $setOnInsert: { first_seen_at: now } },
        { upsert: true },
      );
    }
    await recordUpdateReport(ctx, store, b.update, app_version);

    // Commands not yet delivered, plus delivered ones with no result after a minute (lost reply)
    const pending = await m.RemoteCommand.find({
      store_id: store.store_id,
      'envelope.expires_at': { $gt: now.toISOString() },
      $or: [{ status: 'queued' }, { status: 'delivered', delivered_at: { $lt: new Date(now.getTime() - 60_000) } }],
    }).sort({ createdAt: 1 }).limit(20);
    if (pending.length) {
      await m.RemoteCommand.updateMany({ _id: { $in: pending.map(c => c._id) } }, { $set: { status: 'delivered', delivered_at: now } });
    }
    const sessions = await m.SupportSession.find({ store_id: store.store_id, notified_store: false });
    if (sessions.length) await m.SupportSession.updateMany({ _id: { $in: sessions.map(x => x._id) } }, { $set: { notified_store: true } });

    const activeSession = await m.SupportSession.exists({ store_id: store.store_id, status: 'active', expires_at: { $gt: now } });
    res.json({
      server_time: now.toISOString(),
      software_id: await assignSoftwareId(m, store, ctx.softwareIdPrefix),
      // Poll quickly while someone from support is connected, so commands arrive in seconds
      next_heartbeat_s: activeSession ? ctx.activePollS : ctx.heartbeatIntervalS,
      commands: pending.map(c => ({ envelope: c.envelope, signature: c.signature })),
      sessions: sessions.map(sessionUpdate),
      licence: issueLicence(ctx.signer, store, ctx.licenceLeaseDays),   // renewed on every check-in
      // A signed release this store is eligible for (staged rollout); older connectors ignore it
      release: await releaseOfferFor(ctx, { ...store.toObject(), app_version, platform, status: store.status }).catch(() => null),
    });
  });

  /** The owner started a support session in the app: register its (hashed) code and scopes. */
  router.post('/sessions', async (req: StoreRequest, res: Response) => {
    const store = req.store;
    const b = req.body || {};
    const session_id = s(b.session_id, 80);
    const code_hash = s(b.code_hash, 64);
    const scopes = Array.isArray(b.scopes) ? [...new Set(b.scopes)] : [];
    const expires_at = new Date(b.expires_at);
    if (!session_id || !/^[0-9a-f]{64}$/.test(code_hash) || !scopes.length || !scopes.every(isScope)) {
      res.status(400).json({ code: 'invalid_request', error: 'session_id, code_hash and valid scopes are required.' });
      return;
    }
    if (Number.isNaN(expires_at.getTime()) || expires_at.getTime() <= Date.now() || expires_at.getTime() - Date.now() > MAX_SESSION_MS) {
      res.status(400).json({ code: 'invalid_expiry', error: 'Sessions must expire within 4 hours.' });
      return;
    }
    const existing = await m.SupportSession.findOne({ session_id });
    if (existing) {
      if (existing.store_id !== store.store_id) { res.status(409).json({ code: 'conflict', error: 'Session id already used.' }); return; }
      res.json({ session: sessionUpdate(existing) });
      return;
    }
    const by = isPlain(b.started_by) ? { kind: 'owner', id: s(b.started_by.id, 60), name: s(b.started_by.name, 80) } : { kind: 'owner' };
    const session = await m.SupportSession.create({
      session_id, store_id: store.store_id, code_hash, scopes, expires_at, reason: s(b.reason, 300), started_by: by, notified_store: true,
      purge_at: purgeAfter(ctx.retention.auditDays),
    });
    await audit(store.store_id, 'session.opened', { scopes, expires_at, started_by: by }, { session_id });
    await ctx.events.emit('session.event', { store_id: store.store_id, session_id, what: 'opened by the owner' }, { event_id: `session.opened:${session_id}` });
    res.status(201).json({ session: sessionUpdate(session) });
  });

  /** The owner revoked a session. Anything still queued for it will never be delivered. */
  router.post('/sessions/:id/revoke', async (req: StoreRequest, res: Response) => {
    const store = req.store;
    const session = await m.SupportSession.findOne({ session_id: String(req.params.id), store_id: store.store_id });
    if (!session) { res.status(404).json({ code: 'not_found', error: 'Session not found.' }); return; }
    if (session.status !== 'revoked') {
      const by = isPlain(req.body?.revoked_by) ? { kind: 'owner', id: s(req.body.revoked_by.id, 60), name: s(req.body.revoked_by.name, 80) } : { kind: 'owner' };
      session.set({ status: 'revoked', revoked_at: new Date(), revoked_by: by });
      await session.save();
      await m.RemoteCommand.updateMany(
        { session_id: session.session_id, status: 'queued' },
        { $set: { status: 'rejected', failure: { code: 'session_inactive', message: 'Owner revoked the session.' }, completed_at: new Date() } },
      );
      await audit(store.store_id, 'session.revoked', { revoked_by: by }, { session_id: session.session_id });
      await ctx.events.emit('session.event', { store_id: store.store_id, session_id: session.session_id, what: 'revoked by the owner' }, { event_id: `session.revoked:${session.session_id}` });
    }
    res.json({ session: sessionUpdate(session) });
  });

  /** Outcome of a command, reported by the store after it verified (or refused) and ran it. */
  router.post('/commands/:id/result', async (req: StoreRequest, res: Response) => {
    const store = req.store;
    const b = req.body || {};
    const status = ['succeeded', 'failed', 'rejected', 'awaiting_approval'].includes(b.status) ? b.status : null;
    if (!status) { res.status(400).json({ code: 'invalid_request', error: 'Unknown status.' }); return; }
    const cmd = await m.RemoteCommand.findOne({ command_id: String(req.params.id), store_id: store.store_id });
    if (!cmd) { res.status(404).json({ code: 'not_found', error: 'Command not found.' }); return; }
    // Final states are final: a late "awaiting_approval" must not overwrite "succeeded"
    if (['succeeded', 'failed', 'rejected'].includes(cmd.status)) { res.json({ ok: true, status: cmd.status }); return; }
    let result = isPlain(b.result) ? b.result : undefined;
    // A report (diagnostics or a read-only repair check) is stored on its own with automatic expiry,
    // not inside the command; the command keeps only the bundle id and section names
    const isReport = (COMMAND_CATALOG as any)[cmd.type]?.report === true;
    if (isReport && status === 'succeeded') {
      const bundle = isPlain(result?.bundle) ? result!.bundle : null;
      if (!bundle) { res.status(400).json({ code: 'invalid_request', error: 'A report result needs a bundle.' }); return; }
      const size = Buffer.byteLength(JSON.stringify(bundle));
      if (size > 512_000) { res.status(413).json({ code: 'payload_too_large', error: 'Report is too large.' }); return; }
      const sections = Object.keys(bundle).filter(k => k !== 'generated_at');
      const saved = await m.DiagnosticBundle.create({
        bundle_id: newId('dg'), store_id: store.store_id, command_id: cmd.command_id, session_id: cmd.session_id, kind: cmd.type,
        requested_by: cmd.issued_by, ticket_id: cmd.ticket_id, sections, size_bytes: size, data: bundle,
        expires_at: purgeAfter(ctx.retention.diagnosticsDays),
      });
      result = { bundle_id: saved.bundle_id, sections };
      await ctx.events.emit('diagnostic.created', { store_id: store.store_id, bundle_id: saved.bundle_id, kind: cmd.type, ticket_id: cmd.ticket_id || '' }, { event_id: `diagnostic.created:${saved.bundle_id}` });
    }
    // Track what each store has installed (as reported by the store itself)
    if (status === 'succeeded' && (cmd.type === 'plugin.install' || cmd.type === 'plugin.uninstall')) {
      const env: any = cmd.envelope;
      const plugin_id = cmd.type === 'plugin.install' ? env.payload?.package?.manifest?.id : env.payload?.plugin_id;
      if (plugin_id) {
        await m.StorePlugin.updateOne(
          { store_id: store.store_id, plugin_id },
          { $set: { status: cmd.type === 'plugin.install' ? 'installed' : 'uninstalled', version: env.payload?.package?.manifest?.version || '', command_id: cmd.command_id } },
          { upsert: true },
        );
      }
    }
    cmd.set({
      status,
      result,
      failure: isPlain(b.failure) ? { code: s(b.failure.code, 40), message: s(b.failure.message, 300) } : undefined,
      completed_at: status === 'awaiting_approval' ? undefined : new Date(),
    });
    await cmd.save();
    await audit(store.store_id, `command.${status}`, { type: cmd.type, failure: cmd.failure }, { command_id: cmd.command_id, session_id: cmd.session_id });
    res.json({ ok: true, status });
  });

  /** Owner sends a support message. Without ticket_id, the AI classifies it and opens a ticket. */
  router.post('/tickets/messages', async (req: StoreRequest, res: Response) => {
    const store = req.store;
    const b = req.body || {};
    const body = s(b.body, 4000);
    const client_message_id = s(b.client_message_id, 80);
    if (!body || !client_message_id) { res.status(400).json({ code: 'invalid_request', error: 'Message and client_message_id are required.' }); return; }
    const author = { kind: 'owner', id: s(b.author?.id, 60), name: s(b.author?.name, 80) || 'Owner' };
    const now = new Date();

    // Idempotent: a message retried from the store's offline queue is stored once
    const dup = await m.SupportTicket.findOne({ store_id: store.store_id, 'messages.message_id': client_message_id });
    if (dup) { res.json({ ticket: ownerTicket(dup) }); return; }

    if (b.ticket_id) {
      const ticket = await m.SupportTicket.findOne({ ticket_id: s(b.ticket_id, 80), store_id: store.store_id });
      if (!ticket) { res.status(404).json({ code: 'not_found', error: 'Ticket not found.' }); return; }
      const wasClosed = ['resolved', 'closed'].includes(ticket.status);
      ticket.messages.push({ message_id: client_message_id, author, body, at: now });
      if (['resolved', 'closed', 'waiting_on_owner'].includes(ticket.status)) ticket.status = 'open';
      if (wasClosed) {
        ticket.reopen_count = (ticket.reopen_count || 0) + 1;
        ticket.resolved_at = undefined;
        ticket.sla_state = 'ok';
      }
      ticket.purge_at = undefined;   // an open conversation is never deleted
      ticket.last_activity_at = now;
      ticket.last_owner_message_at = now;
      await ticket.save();
      await ctx.events.emit('ticket.owner_replied', { ticket_id: ticket.ticket_id, store_id: store.store_id, number: ticket.number, reopened: wasClosed });
      res.json({ ticket: ownerTicket(ticket) });
      return;
    }

    const context = safeContext(b.context);
    const c = await ctx.classifier.classify(body, context);
    const { policy_id, targets } = await targetsFor(m, store.plan);
    const ticket = await m.SupportTicket.create({
      ticket_id: newId('tk'), number: await nextNumber(m, 'ticket'), store_id: store.store_id,
      subject: c.subject, category: c.category, severity: c.severity, module: c.module,
      business_type: store.business_type || context.business_type, platform: store.platform || context.platform, plan: store.plan,
      app_version: context.app_version || store.app_version || '', device_id: context.device_id,
      context, opened_by: author, last_activity_at: now, last_owner_message_at: now,
      sla_policy_id: policy_id, ...dueDates(now, c.severity, targets), sla_state: 'ok',
      messages: [
        { message_id: client_message_id, author, body, at: now },
        { message_id: newId('msg'), author: { kind: 'ai', name: 'InvyoX AI' }, body: c.reply, at: new Date(now.getTime() + 1) },
      ],
    });
    await audit(store.store_id, 'ticket.opened', { category: c.category, severity: c.severity }, { ticket_id: ticket.ticket_id });
    await ctx.events.emit('ticket.created', { ticket_id: ticket.ticket_id, store_id: store.store_id, number: ticket.number, category: c.category, severity: c.severity }, { event_id: `ticket.created:${ticket.ticket_id}` });
    res.status(201).json({ ticket: ownerTicket(ticket) });
  });

  router.get('/tickets', async (req: StoreRequest, res: Response) => {
    const tickets = await m.SupportTicket.find({ store_id: req.store.store_id }).sort({ last_activity_at: -1 }).limit(50);
    const attachments = await m.TicketAttachment.find({ ticket_id: { $in: tickets.map(t => t.ticket_id) }, visibility: 'owner_visible' }).select('-data').lean();
    res.json({ tickets: tickets.map(t => ownerTicket(t, attachments)) });
  });

  /**
   * The owner attaches a photo/screenshot/PDF to their own ticket. Requires the owner's explicit consent
   * (shown in the app) — recorded with who agreed and when. Bounded in size, type and count.
   */
  router.post('/tickets/:id/attachments', async (req: StoreRequest, res: Response) => {
    const store = req.store;
    const b = req.body || {};
    if (!attachmentLimit.hit(store.store_id)) { res.status(429).json({ code: 'rate_limited', error: 'Too many uploads. Try again later.' }); return; }
    if (b.consent?.given !== true) { res.status(400).json({ code: 'consent_required', error: 'The owner must agree to share this file with InvyoX support.' }); return; }
    const ticket = await m.SupportTicket.findOne({ ticket_id: s(req.params.id, 80), store_id: store.store_id });
    if (!ticket) { res.status(404).json({ code: 'not_found', error: 'Ticket not found.' }); return; }
    if ((await m.TicketAttachment.countDocuments({ ticket_id: ticket.ticket_id })) >= ATTACHMENTS_PER_TICKET) { res.status(409).json({ code: 'limit_reached', error: 'This ticket already has the maximum number of files.' }); return; }
    const file = readAttachment(b);
    const by = { kind: 'owner', id: s(b.consent?.by?.id, 60), name: s(b.consent?.by?.name, 80) || 'Owner' };
    const x = await m.TicketAttachment.create({
      attachment_id: newId('att'), ticket_id: ticket.ticket_id, store_id: store.store_id, source: 'owner', uploaded_by: by, visibility: 'owner_visible',
      ...file, consent: { given_by: by, given_at: new Date(), text: s(b.consent?.text, 300) || 'Owner agreed to share this file with InvyoX support.' },
      purge_at: purgeAfter(ctx.retention.attachmentDays),
    });
    await m.SupportTicket.updateOne({ _id: ticket._id }, { $set: { last_activity_at: new Date(), last_owner_message_at: new Date() } });
    await audit(store.store_id, 'ticket.attachment_added', { content_type: x.content_type, size_bytes: x.size_bytes, attachment_id: x.attachment_id }, { ticket_id: ticket.ticket_id });
    res.status(201).json({ attachment: attachmentMeta(x) });
  });

  /** Owner-facing help articles (published, audience "owner"), for the in-app help search. */
  router.get('/help', async (req: StoreRequest, res: Response) => {
    const q = s(req.query.q, 80);
    const f: any = { status: 'published', audience: 'owner' };
    if (q) f.$or = [{ title: { $regex: escapeRegex(q), $options: 'i' } }, { tags: { $regex: escapeRegex(q), $options: 'i' } }, { body: { $regex: escapeRegex(q), $options: 'i' } }];
    const articles = await m.KbArticle.find(f).select('article_id slug title body module updatedAt').sort({ helpful: -1, updatedAt: -1 }).limit(20).lean();
    res.json({ articles: articles.map((a: any) => ({ article_id: a.article_id, slug: a.slug, title: a.title, body: a.body, module: a.module, updated_at: a.updatedAt })) });
  });

  return router;
}
