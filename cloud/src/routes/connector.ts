import { Router, Request, Response, NextFunction } from 'express';
import { CloudContext, purgeAfter } from '../context';
import bcrypt from 'bcryptjs';
import { assignSoftwareId, PIN_MAX_FAILURES } from '../softwareId';
import { issueLicence, newId, newToken, normalizeCode, sha256, verifyStoreProof } from '../signing';
import { SCOPE_IDS, isScope, normalizeSoftwareId, SOFTWARE_ID_RE } from '../protocol';
import { nextNumber } from '../models';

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
    modules_enabled: Array.isArray(x.modules_enabled) ? x.modules_enabled.slice(0, 30).map((m: unknown) => s(m, 30)) : [],
  };
};

/** Profile fields the store sent; empty ones are dropped so they never wipe what InvyoX entered when issuing the ID. */
const safeProfile = (p: unknown) => {
  const x = isPlain(p) ? p : {};
  const all = { business_name: s(x.business_name, 120), business_type: s(x.business_type, 40), city: s(x.city, 60), state: s(x.state, 60) };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v)) as Partial<typeof all>;
};

/** What a store (owner) sees of its own ticket. */
export const ownerTicket = (t: any) => ({
  ticket_id: t.ticket_id, number: t.number, subject: t.subject, category: t.category, severity: t.severity,
  module: t.module, status: t.status, last_activity_at: t.last_activity_at, created_at: t.createdAt,
  messages: (t.messages || []).map((m: any) => ({ message_id: m.message_id, author: { kind: m.author.kind, name: m.author.name }, body: m.body, at: m.at })),
});

export const sessionUpdate = (x: any) => ({
  session_id: x.session_id, status: x.status, expires_at: x.expires_at,
  redeemed_by: x.redeemed_by ? { name: x.redeemed_by.name } : null, redeemed_at: x.redeemed_at || null,
});

export default function connectorRoutes(ctx: CloudContext) {
  const { m } = ctx;
  const router = Router();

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
      } else {
        // Development only (INVYOX_REQUIRE_SOFTWARE_ID=false): register without an issued ID
        store = await m.Store.create({
          store_id: newId('st'), install_id, public_key, token_hash: sha256(token), token_issued_at: now,
          registered_at: now, ...profile, app_version: s(device.app_version, 40), platform: s(device.platform, 40),
        });
        await audit(store.store_id, 'store.registered', profile);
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

    await m.Store.updateOne({ _id: store._id }, { $set: { last_seen_at: now, health, app_version, platform, ...profile } });
    if (device_id) {
      await m.StoreDevice.updateOne(
        { store_id: store.store_id, device_id },
        { $set: { last_seen_at: now, platform, app_version, health }, $setOnInsert: { first_seen_at: now } },
        { upsert: true },
      );
    }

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
    // A diagnostic report is stored on its own (with automatic expiry), not inside the command
    if (cmd.type === 'diagnostics.request' && status === 'succeeded') {
      const bundle = isPlain(result?.bundle) ? result!.bundle : null;
      if (!bundle) { res.status(400).json({ code: 'invalid_request', error: 'A diagnostics result needs a bundle.' }); return; }
      const sections = Object.keys(bundle).filter(k => k !== 'generated_at');
      const saved = await m.DiagnosticBundle.create({
        bundle_id: newId('dg'), store_id: store.store_id, command_id: cmd.command_id, session_id: cmd.session_id,
        requested_by: cmd.issued_by, ticket_id: cmd.ticket_id, sections, size_bytes: Buffer.byteLength(JSON.stringify(bundle)), data: bundle,
        expires_at: purgeAfter(ctx.retention.diagnosticsDays),
      });
      result = { bundle_id: saved.bundle_id, sections };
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
      ticket.messages.push({ message_id: client_message_id, author, body, at: now });
      if (['resolved', 'closed', 'waiting_on_owner'].includes(ticket.status)) ticket.status = 'open';
      ticket.purge_at = undefined;   // an open conversation is never deleted
      ticket.last_activity_at = now;
      await ticket.save();
      res.json({ ticket: ownerTicket(ticket) });
      return;
    }

    const context = safeContext(b.context);
    const c = await ctx.classifier.classify(body, context);
    const ticket = await m.SupportTicket.create({
      ticket_id: newId('tk'), number: await nextNumber(m, 'ticket'), store_id: store.store_id,
      subject: c.subject, category: c.category, severity: c.severity, module: c.module,
      business_type: store.business_type || context.business_type, platform: store.platform || context.platform, plan: store.plan,
      context, opened_by: author, last_activity_at: now,
      messages: [
        { message_id: client_message_id, author, body, at: now },
        { message_id: newId('msg'), author: { kind: 'ai', name: 'InvyoX AI' }, body: c.reply, at: new Date(now.getTime() + 1) },
      ],
    });
    await audit(store.store_id, 'ticket.opened', { category: c.category, severity: c.severity }, { ticket_id: ticket.ticket_id });
    res.status(201).json({ ticket: ownerTicket(ticket) });
  });

  router.get('/tickets', async (req: StoreRequest, res: Response) => {
    const tickets = await m.SupportTicket.find({ store_id: req.store.store_id }).sort({ last_activity_at: -1 }).limit(50);
    res.json({ tickets: tickets.map(ownerTicket) });
  });

  return router;
}
