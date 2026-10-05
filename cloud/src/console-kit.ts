import crypto from 'crypto';
import { Request, Response, NextFunction, Router } from 'express';
import { CloudContext, purgeAfter } from './context';
import { ApiError, payloadDigest, requestIdOf } from './http';
import { newId, newToken, sha256 } from './signing';
import { Permission, Role, normalizeRole, permissionsFor } from './permissions';

/**
 * Plumbing shared by every console router.
 *
 * - **Operation registry.** Routes are declared with `ops.op(method, path, permission, summary, handler)`.
 *   One gate in front of the console matches the request to a declared operation, authenticates and
 *   checks the permission. Anything not declared is a 404 (deny by default), and the OpenAPI document
 *   is generated from the same registry, so docs and enforcement cannot drift.
 * - **Sessions.** Opaque random tokens; only their SHA-256 is stored. Browsers get an HttpOnly,
 *   SameSite=Lax cookie (Secure over HTTPS) plus a CSRF token for mutations; API clients and service
 *   identities send `Authorization: Bearer`. Sessions have idle and absolute lifetimes and can be revoked.
 */

export interface Agent {
  id: string; name: string; email: string; role: Role;
  perms: Set<Permission>; teams: string[];
  session_id: string; session_kind: 'web' | 'api' | 'service';
  mfa_enabled: boolean;
}
export interface AgentRequest extends Request { agent?: Agent }

export type Access = 'public' | 'authenticated' | Permission | Permission[];

export interface Operation {
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  path: string;                // relative to /v1/console, e.g. /crm/accounts/:id
  access: Access;
  summary: string;
  mfaSetup?: boolean;          // reachable while the agent still has to enrol MFA
  regex: RegExp;
  literals: number;
}

export const COOKIE_NAME = 'invyox_console';
export const COOKIE_PATH = '/v1/console';

export const createRegistry = () => {
  const ops: Operation[] = [];
  /** Declare routes on `router` (mounted at `prefix` under /v1/console). */
  const on = (router: Router, prefix = '') => ({
    op(method: Operation['method'], path: string, access: Access, summary: string, ...handlers: any[]) {
      const full = `${prefix}${path}`.replace(/\/+$/, '') || '/';
      const parts = full.split('/').filter(Boolean);
      const regex = new RegExp(`^/${parts.map(p => (p.startsWith(':') ? '([^/]+)' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}/?$`);
      const opts = typeof handlers[0] === 'object' && handlers[0] && !Array.isArray(handlers[0]) && typeof handlers[0] !== 'function' ? handlers.shift() : {};
      ops.push({ method, path: full, access, summary, regex, literals: parts.filter(p => !p.startsWith(':')).length, mfaSetup: Boolean(opts.mfaSetup) });
      (router as any)[method](path, ...handlers);
    },
  });
  const match = (method: string, path: string) => {
    const m = method.toLowerCase() === 'head' ? 'get' : method.toLowerCase();
    const found = ops.filter(o => o.method === m && o.regex.test(path)).sort((a, b) => b.literals - a.literals);
    return found[0] || null;
  };
  const pathExists = (path: string) => ops.some(o => o.regex.test(path));
  return { ops, on, match, pathExists };
};
export type Registry = ReturnType<typeof createRegistry>;

// ───────────── cookies & sessions ─────────────

export const parseCookies = (header: string | undefined) => {
  const out: Record<string, string> = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      const k = part.slice(0, i).trim();
      try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ }
    }
  }
  return out;
};

const isSecure = (ctx: CloudContext, req: Request) => (ctx.auth.cookieSecure === 'auto' ? req.secure || process.env.NODE_ENV === 'production' : ctx.auth.cookieSecure);

export const setSessionCookie = (ctx: CloudContext, req: Request, res: Response, token: string, maxAgeS: number) => {
  res.append('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=${COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeS))}${isSecure(ctx, req) ? '; Secure' : ''}`);
};

export const clearSessionCookie = (ctx: CloudContext, req: Request, res: Response) => setSessionCookie(ctx, req, res, '', 0);

export const clientIp = (req: Request) => String(req.ip || '').slice(0, 64);
const userAgent = (req: Request) => String(req.headers['user-agent'] || '').slice(0, 200);

export const createSession = async (
  ctx: CloudContext, agent: { _id: any }, kind: 'web' | 'api' | 'service', req: Request,
  state: 'active' | 'mfa_pending' | 'mfa_setup' = 'active', opts: { minutes?: number; label?: string } = {},
) => {
  const token = newToken();
  const now = Date.now();
  const absoluteMs = opts.minutes ? opts.minutes * 60_000 : kind === 'service' ? 90 * 86_400_000 : ctx.auth.absoluteHours * 3_600_000;
  const expires_at = new Date(now + absoluteMs);
  const session = await ctx.m.ConsoleSession.create({
    session_id: newId('cs'), token_hash: sha256(token), agent_id: String(agent._id), kind, state,
    csrf_token: newToken(), ip: clientIp(req), user_agent: userAgent(req), label: opts.label || '',
    last_used_at: new Date(now),
    idle_expires_at: kind === 'service' ? undefined : new Date(Math.min(now + ctx.auth.idleMinutes * 60_000, expires_at.getTime())),
    expires_at, purge_at: new Date(expires_at.getTime() + 30 * 86_400_000),
  });
  return { token, session };
};

export const revokeSessions = (ctx: CloudContext, filter: Record<string, any>, by: { kind: string; id?: string; name?: string }, reason: string) =>
  ctx.m.ConsoleSession.updateMany({ ...filter, revoked_at: { $exists: false } }, { $set: { revoked_at: new Date(), revoked_by: by, revoked_reason: reason } });

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

const sameOrigin = (ctx: CloudContext, req: Request) => {
  const origin = req.headers.origin;
  if (origin) {
    const self = `${req.protocol}://${req.get('host')}`;
    return origin === self || ctx.auth.allowedOrigins.includes(origin);
  }
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
};

const tokenEquals = (a: string, b: string) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

/** Resolve the caller's session (no permission checks). Throws 401/403 ApiErrors. */
export const authenticate = async (ctx: CloudContext, req: AgentRequest, res: Response, op: Operation) => {
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const cookie = parseCookies(req.headers.cookie)[COOKIE_NAME] || '';
  const token = bearer || cookie;
  const via = bearer ? 'bearer' : 'cookie';
  const unauth = (msg = 'Please sign in to the support console.') => {
    if (via === 'cookie' && cookie) clearSessionCookie(ctx, req, res);
    return new ApiError(401, 'unauthenticated', msg);
  };
  if (!token) throw unauth();
  const now = new Date();
  const session = await ctx.m.ConsoleSession.findOne({ token_hash: sha256(token) });
  if (!session || session.revoked_at || session.expires_at <= now || (session.idle_expires_at && session.idle_expires_at <= now)) {
    throw unauth(session?.revoked_at ? 'This sign-in was ended. Please sign in again.' : 'Your sign-in has expired. Please sign in again.');
  }
  if (session.state === 'mfa_pending') throw unauth('Enter your authenticator code to finish signing in.');
  // A browser cookie must be a browser session, and a bearer token must not be one
  if ((via === 'cookie') !== (session.kind === 'web')) throw unauth();
  const agent = await ctx.m.ConsoleAgent.findById(session.agent_id).lean();
  if (!agent?.is_active) {
    await revokeSessions(ctx, { _id: session._id }, { kind: 'system' }, 'agent disabled');
    throw unauth('This console account is disabled.');
  }
  if (via === 'cookie' && !SAFE_METHODS.includes(req.method)) {
    if (!sameOrigin(ctx, req)) throw new ApiError(403, 'bad_origin', 'Request came from another site.');
    if (!tokenEquals(String(req.headers['x-csrf-token'] || ''), session.csrf_token)) throw new ApiError(403, 'csrf_failed', 'Security token missing or wrong. Reload the console and try again.');
  }
  if (session.state === 'mfa_setup' && !op.mfaSetup) {
    throw new ApiError(403, 'mfa_setup_required', 'Set up two-step sign-in (an authenticator app) to continue.');
  }
  if (now.getTime() - session.last_used_at.getTime() > 60_000 && session.kind !== 'service') {
    await ctx.m.ConsoleSession.updateOne({ _id: session._id }, {
      $set: { last_used_at: now, idle_expires_at: new Date(Math.min(now.getTime() + ctx.auth.idleMinutes * 60_000, session.expires_at.getTime())) },
    });
  } else if (session.kind === 'service' && now.getTime() - session.last_used_at.getTime() > 60_000) {
    await ctx.m.ConsoleSession.updateOne({ _id: session._id }, { $set: { last_used_at: now } });
  }
  const role = normalizeRole(agent.role);
  const teams = (await ctx.m.SupportTeam.find({ members: String(agent._id) }).select('team_id').lean()).map((t: any) => t.team_id);
  req.agent = {
    id: String(agent._id), name: agent.name, email: agent.email, role, perms: permissionsFor(role), teams,
    session_id: session.session_id, session_kind: session.kind as Agent['session_kind'], mfa_enabled: Boolean(agent.mfa_enabled),
  };
  return session;
};

export const can = (agent: Agent | undefined, access: Access) => {
  if (access === 'public' || access === 'authenticated') return Boolean(agent) || access === 'public';
  const list = Array.isArray(access) ? access : [access];
  return Boolean(agent) && list.some(p => agent!.perms.has(p));
};

/** The single gate in front of every console route. */
export const consoleGate = (ctx: CloudContext, registry: Registry) => async (req: AgentRequest, res: Response, next: NextFunction) => {
  try {
    const op = registry.match(req.method, req.path);
    if (!op) {
      if (registry.pathExists(req.path)) throw new ApiError(405, 'method_not_allowed', 'That method is not allowed here.');
      throw new ApiError(404, 'not_found', 'Not found.');
    }
    (req as any).route_pattern = `/v1/console${op.path}`;
    if (op.access === 'public') { next(); return; }
    await authenticate(ctx, req, res, op);
    if (!can(req.agent, op.access)) {
      ctx.logger.log('warn', 'console access denied', { request_id: requestIdOf(req), agent_id: req.agent?.id, role: req.agent?.role, op: `${op.method.toUpperCase()} ${op.path}` });
      throw new ApiError(403, 'forbidden', 'Your role does not allow this.');
    }
    next();
  } catch (err) { next(err); }
};

// ───────────── helpers used by routes ─────────────

export const actorOf = (a: Agent) => ({ kind: 'agent', id: a.id, name: a.name });

/** Console audit entry, with who/where (request id, console session, IP, user agent). */
export const auditFor = (ctx: CloudContext) => (req: AgentRequest, action: string, extra: Record<string, any> = {}) =>
  ctx.m.CloudAudit.create({
    actor: req.agent ? actorOf(req.agent) : { kind: 'anonymous' },
    action, ...extra,
    meta: { request_id: requestIdOf(req), console_session: req.agent?.session_id, ip: clientIp(req), user_agent: String(req.headers['user-agent'] || '').slice(0, 160) },
    purge_at: purgeAfter(ctx.retention.auditDays),
  });

/**
 * Run a create/convert/transition/sync once per Idempotency-Key (scoped to the caller and operation).
 * The same key with the same body replays the first response; with a different body it is a 409.
 */
export const idempotent = async (
  ctx: CloudContext, req: AgentRequest, res: Response, operation: string,
  fn: () => Promise<{ status: number; body: any }>,
) => {
  const key = String(req.get('Idempotency-Key') || '');
  if (!key) { const r = await fn(); res.status(r.status).json(r.body); return; }
  if (!/^[A-Za-z0-9_.:-]{8,120}$/.test(key)) throw new ApiError(400, 'invalid_request', 'Idempotency-Key must be 8–120 letters, digits, dashes or underscores.');
  const actor_id = req.agent?.id || 'anonymous';
  const payload_hash = payloadDigest({ body: req.body, params: req.params });
  try {
    await ctx.m.IdempotencyRecord.create({ actor_id, operation, key, payload_hash, expires_at: new Date(Date.now() + 24 * 3_600_000) });
  } catch (err: any) {
    if (err?.code !== 11000) throw err;
    const prior = await ctx.m.IdempotencyRecord.findOne({ actor_id, operation, key }).lean();
    if (!prior || prior.payload_hash !== payload_hash) throw new ApiError(409, 'idempotency_conflict', 'That Idempotency-Key was already used with a different request.');
    if (prior.state !== 'done') throw new ApiError(409, 'in_progress', 'The first request with this Idempotency-Key is still running.');
    res.setHeader('Idempotent-Replay', 'true');
    res.status(prior.status_code || 200).json(prior.body);
    return;
  }
  try {
    const r = await fn();
    if (r.status < 500) await ctx.m.IdempotencyRecord.updateOne({ actor_id, operation, key }, { $set: { state: 'done', status_code: r.status, body: r.body } });
    else await ctx.m.IdempotencyRecord.deleteOne({ actor_id, operation, key });
    res.status(r.status).json(r.body);
  } catch (err) {
    await ctx.m.IdempotencyRecord.deleteOne({ actor_id, operation, key });
    throw err;
  }
};

// ───────────── dual control ─────────────

export type ApprovalExecutor = (ctx: CloudContext, params: any, approver: Agent) => Promise<any>;
/** What runs when an approval is granted — one map per cloud instance (executors close over its database). */
export const createApprovalExecutors = () => new Map<string, ApprovalExecutor>();

/**
 * Very sensitive actions (ctx.dualControl) need a second admin. Returns true when the request was turned
 * into a pending approval (and the 202 response sent); an owner admin acts directly.
 */
export const needsApproval = async (ctx: CloudContext, req: AgentRequest, res: Response, action: string, summary: string, params: Record<string, any>) => {
  if (!ctx.dualControl.has(action) || req.agent!.role === 'owner_admin') return false;
  const approval = await ctx.m.AdminApproval.create({
    approval_id: newId('ap'), action, summary, params, requested_by: actorOf(req.agent!), expires_at: new Date(Date.now() + 72 * 3_600_000),
  });
  await auditFor(ctx)(req, 'approval.requested', { details: { approval_id: approval.approval_id, action, summary } });
  res.status(202).json({ approval_required: true, approval: { approval_id: approval.approval_id, action, summary, status: approval.status, expires_at: approval.expires_at } });
  return true;
};
