import { Router, Response } from 'express';
import { AuthRequest, authenticate, authorize } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { consentsOf, supportPreferencesOf } from '../utils/storeConfig';
import { broadcast } from '../utils/realtime';
import { COMMAND_CATALOG, PLUGIN_DATASETS, SUPPORT_SCOPES } from '../support/protocol';
import '../plugins/handlers';
import { AuditEvent, RemoteCommand, SupportSession } from '../support/models';
import { applyAsOwner, decideCommand, rollback } from '../support/commands';
import {
  CloudError, connectorStatus, enroll, kickConnector, listTickets, registerClientDevice, revokeSession, searchHelp, sendAttachment, sendSupportMessage, sessionView, startSession,
} from '../support/connector';
import { recordError } from '../support/diagnostics';

/**
 * InvyoX support, as the store owner sees it: chat/tickets, Support Sessions (one-time code +
 * scopes), commands waiting for approval, and the audit history with rollback.
 * Sessions, approvals and rollback are owner (admin) only.
 */
const router = Router();
router.use(authenticate);

const owner = (req: AuthRequest) => ({ id: req.user!.id, full_name: req.user!.full_name, role: req.user!.role });
const ownerActor = (req: AuthRequest) => ({ kind: 'owner' as const, id: req.user!.id, name: req.user!.full_name });

const handle = (fn: (req: AuthRequest, res: Response) => Promise<void>) => async (req: AuthRequest, res: Response) => {
  try {
    await fn(req, res);
  } catch (err: any) {
    if (err instanceof CloudError) {
      const status = err.status >= 400 && err.status < 500 && err.status !== 401 ? err.status : 503;
      res.status(status).json({ error: err.message, code: err.code });
      return;
    }
    if (err?.status) { res.status(err.status).json({ error: err.message }); return; }
    console.error('Support route error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
};

/** Add-on packages are large; the owner sees what it is and what it reads, not the code. */
const summarizePayload = (type: string, payload: any) => {
  if (type !== 'plugin.install' || !payload?.package?.manifest) return payload;
  const m = payload.package.manifest;
  return {
    add_on: m.name, version: m.version, description: m.description, for_roles: m.roles,
    reads: (m.data || []).map((d: string) => `${(PLUGIN_DATASETS as any)[d]?.label || d}${(PLUGIN_DATASETS as any)[d]?.personal ? ' — personal data' : ''}`),
    adds: [...(m.reports || []).map((r: any) => `Report: ${r.title}`), ...(m.widgets || []).map((w: any) => `Dashboard figure: ${w.title}`)],
  };
};

/** Never send add-on code to the browser in the audit list; keep its fingerprint. */
const withoutCode = (v: any) => (v && typeof v === 'object' && typeof v.code === 'string' ? { ...v, code: `sha256:${String(v.code_sha256 || '').slice(0, 16)}…` } : v);

const commandView = (c: any) => ({
  command_id: c.command_id, session_id: c.session_id, type: c.type,
  label: (COMMAND_CATALOG as any)[c.type]?.label || c.type,
  payload: summarizePayload(c.type, c.envelope?.payload), reason: c.envelope?.reason, issued_by: c.envelope?.issued_by, ticket_id: c.envelope?.ticket_id,
  status: c.status, failure: c.failure, decided_by: c.decided_by, received_at: c.createdAt, completed_at: c.completed_at,
});

// GET /api/support/status — connection, preferences and what can be granted
router.get('/status', authorize('admin', 'manager'), handle(async (_req, res) => {
  res.json({
    connector: await connectorStatus(),
    preferences: supportPreferencesOf(await getSettings()),
    consents: consentsOf(await getSettings()),
    scopes: SUPPORT_SCOPES,
    commands: COMMAND_CATALOG,
  });
}));

// POST /api/support/connect — try to reach InvyoX now
router.post('/connect', authorize('admin'), handle(async (_req, res) => {
  kickConnector();
  res.json({ ok: true });
}));

// POST /api/support/enroll — connect this store with the activation code InvyoX issued
router.post('/enroll', authorize('admin'), handle(async (req, res) => {
  res.json({ connector: await enroll(owner(req), req.body?.code, req.body?.pin) });
}));

// ───────────── chat & tickets ─────────────

router.get('/tickets', authorize('admin', 'manager'), handle(async (_req, res) => {
  res.json(await listTickets());
}));

router.post('/tickets/messages', authorize('admin', 'manager'), handle(async (req, res) => {
  const out = await sendSupportMessage(owner(req), req.body || {});
  res.status(out.queued ? 202 : 201).json(out);
}));

// POST /api/support/tickets/:id/attachments — owner shares a photo/screenshot/PDF (explicit consent)
router.post('/tickets/:id/attachments', authorize('admin', 'manager'), handle(async (req, res) => {
  res.status(201).json(await sendAttachment(owner(req), req.params.id, req.body || {}));
}));

// GET /api/support/help?q= — InvyoX help articles for owners
router.get('/help', authorize('admin', 'manager'), handle(async (req, res) => {
  res.json(await searchHelp(req.query.q));
}));

// ───────────── this device & client errors (any signed-in user) ─────────────

// POST /api/support/device — a counter/phone/tablet reports itself (device facts only)
router.post('/device', handle(async (req, res) => {
  res.json(await registerClientDevice({ full_name: req.user!.full_name, role: req.user!.role }, req.body));
}));

const clientErrorHits = new Map<string, number[]>();
// POST /api/support/client-errors — browser errors, redacted, kept for diagnostic reports
router.post('/client-errors', handle(async (req, res) => {
  const key = String(req.user!.id);
  const recent = (clientErrorHits.get(key) || []).filter(t => Date.now() - t < 60_000);
  if (recent.length >= 20) { res.status(429).json({ error: 'Too many error reports.' }); return; }
  clientErrorHits.set(key, [...recent, Date.now()]);
  if (clientErrorHits.size > 5000) clientErrorHits.clear();
  const page = String(req.body?.page ?? '').slice(0, 80);
  const message = String(req.body?.message ?? '').slice(0, 300);
  if (message) recordError(`[browser${page ? ` ${page}` : ''}] ${message}`);
  res.status(204).end();
}));

// ───────────── support sessions ─────────────

router.get('/sessions', authorize('admin'), handle(async (_req, res) => {
  const sessions = await SupportSession.find().sort({ createdAt: -1 }).limit(50);
  res.json({ sessions: sessions.map(sessionView) });
}));

router.post('/sessions', authorize('admin'), handle(async (req, res) => {
  const out = await startSession(owner(req), req.body || {});
  broadcast(req, 'support_changed', { action: 'session_started' });
  res.status(201).json(out);
}));

router.post('/sessions/:id/revoke', authorize('admin'), handle(async (req, res) => {
  const session = await revokeSession(owner(req), String(req.params.id));
  broadcast(req, 'support_changed', { action: 'session_revoked' });
  res.json({ session });
}));

// ───────────── remote commands ─────────────

router.get('/commands', authorize('admin'), handle(async (_req, res) => {
  const commands = await RemoteCommand.find().sort({ createdAt: -1 }).limit(100);
  res.json({ commands: commands.map(commandView) });
}));

router.post('/commands/:id/approve', authorize('admin'), handle(async (req, res) => {
  res.json({ outcome: await decideCommand(String(req.params.id), true, ownerActor(req)) });
}));

router.post('/commands/:id/reject', authorize('admin'), handle(async (req, res) => {
  res.json({ outcome: await decideCommand(String(req.params.id), false, ownerActor(req)) });
}));

// ───────────── audit & rollback ─────────────

router.get('/audit', authorize('admin'), handle(async (_req, res) => {
  const events = await AuditEvent.find().sort({ createdAt: -1, _id: -1 }).limit(200);
  res.json({ events: events.map(e => ({ ...e.toJSON(), old_value: withoutCode(e.old_value), new_value: withoutCode(e.new_value) })) });
}));

router.post('/audit/:id/rollback', authorize('admin'), handle(async (req, res) => {
  if (!/^[0-9a-fA-F]{24}$/.test(String(req.params.id))) { res.status(400).json({ error: 'Invalid id.' }); return; }
  const event = await rollback(String(req.params.id), ownerActor(req));
  broadcast(req, 'settings_changed', { action: 'support_rollback' });
  res.json({ event });
}));

// PUT /api/support/consents — the owner switches diagnostics / add-ons on or off for good
router.put('/consents', authorize('admin'), handle(async (req, res) => {
  const consents = await applyAsOwner('consents.update', req.body, ownerActor(req));
  broadcast(req, 'settings_changed', { action: 'consents' });
  res.json({ consents });
}));

// PUT /api/support/preferences — the owner changes their support contact preference directly
router.put('/preferences', authorize('admin'), handle(async (req, res) => {
  const preferences = await applyAsOwner('support_preferences.update', req.body, ownerActor(req));
  broadcast(req, 'settings_changed', { action: 'support_preferences' });
  res.json({ preferences });
}));

export default router;
