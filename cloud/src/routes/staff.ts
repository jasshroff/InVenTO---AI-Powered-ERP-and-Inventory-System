import bcrypt from 'bcryptjs';
import { Response } from 'express';
import { CloudContext } from '../context';
import { ApiError, asyncRouter, createLimiter, escapeRegex, paginate, parseBody, str, toCsv } from '../http';
import {
  Agent, AgentRequest, Registry, actorOf, auditFor, createApprovalExecutors, clearSessionCookie, clientIp, createSession, needsApproval,
  revokeSessions, setSessionCookie,
} from '../console-kit';
import { PRIVILEGED_ROLES, ROLES, ROLE_LABELS, Role, normalizeRole, permissionsFor, roleMatrix } from '../permissions';
import { newTotpSecret, otpauthUrl, tryOpen, verifyTotp } from '../secrets';
import { sha256 } from '../signing';

/**
 * Console identity: sign-in (password + optional/required TOTP), sessions, staff accounts, dual-control
 * approvals and the per-agent audit export. Passwords, tokens, MFA seeds and codes are never logged,
 * audited or returned after creation.
 */

const DUMMY_HASH = bcrypt.hashSync('invyox-dummy-password', 10);
const MIN_PASSWORD = 12;

export const agentView = (a: any) => ({
  id: String(a._id), email: a.email, name: a.name, role: normalizeRole(a.role), role_label: ROLE_LABELS[normalizeRole(a.role)],
  is_active: a.is_active, mfa_enabled: Boolean(a.mfa_enabled), mfa_required: Boolean(a.mfa_required),
  last_login_at: a.last_login_at || null, created_at: a.createdAt,
});

const sessionView = (s: any, currentId?: string) => ({
  session_id: s.session_id, kind: s.kind, state: s.state, label: s.label, ip: s.ip, user_agent: s.user_agent,
  created_at: s.createdAt, last_used_at: s.last_used_at, expires_at: s.expires_at, idle_expires_at: s.idle_expires_at || null,
  revoked_at: s.revoked_at || null, revoked_reason: s.revoked_reason || '', current: s.session_id === currentId,
  active: !s.revoked_at && new Date(s.expires_at) > new Date() && (!s.idle_expires_at || new Date(s.idle_expires_at) > new Date()),
});

export default function staffRoutes(ctx: CloudContext, registry: Registry) {
  const { m } = ctx;
  const router = asyncRouter();
  const { op } = registry.on(router);
  const audit = auditFor(ctx);
  const approvalExecutors = createApprovalExecutors();
  const loginFailures = createLimiter(10, 15 * 60_000);
  const ipFailures = createLimiter(50, 15 * 60_000);

  const finishLogin = async (req: AgentRequest, res: Response, agent: any, kind: 'web' | 'api', state: 'active' | 'mfa_setup') => {
    const { token, session } = await createSession(ctx, agent, kind, req, state);
    if (kind === 'web') setSessionCookie(ctx, req, res, token, (session.expires_at.getTime() - Date.now()) / 1000);
    await m.ConsoleAgent.updateOne({ _id: agent._id }, { $set: { last_login_at: new Date(), last_login_ip: clientIp(req) } });
    req.agent = { id: String(agent._id), name: agent.name, email: agent.email, role: normalizeRole(agent.role), perms: permissionsFor(agent.role), teams: [], session_id: session.session_id, session_kind: kind, mfa_enabled: agent.mfa_enabled };
    await audit(req, 'auth.login', { details: { kind, mfa: Boolean(agent.mfa_enabled), mfa_setup_required: state === 'mfa_setup' } });
    res.json({
      agent: agentView(agent),
      csrf_token: session.csrf_token,
      mfa_setup_required: state === 'mfa_setup',
      expires_at: session.expires_at,
      // Only API clients get the token in the body; browsers hold it in an HttpOnly cookie that scripts cannot read
      ...(kind === 'api' ? { token } : {}),
    });
  };

  op('post', '/login', 'public', 'Sign in with email and password (browser: sets an HttpOnly cookie; `client: "api"` returns a bearer token)', async (req: AgentRequest, res: Response) => {
    const email = str(req.body?.email, 120).toLowerCase();
    const ip = clientIp(req);
    if (loginFailures.blocked(`${ip}|${email}`) || ipFailures.blocked(ip)) throw new ApiError(429, 'rate_limited', 'Too many sign-in attempts. Wait 15 minutes and try again.');
    const agent = email ? await m.ConsoleAgent.findOne({ email, is_active: true }) : null;
    const ok = await bcrypt.compare(String(req.body?.password ?? ''), agent?.password_hash || DUMMY_HASH);
    if (!agent || !ok) {
      loginFailures.hit(`${ip}|${email}`); ipFailures.hit(ip);
      await audit(req, 'auth.login_failed', { details: { email: email.slice(0, 120) } });
      throw new ApiError(401, 'invalid_login', 'Wrong email or password.');
    }
    if (normalizeRole(agent.role) === 'integration_service') throw new ApiError(403, 'service_identity', 'Service identities cannot sign in interactively. Use a service token.');
    loginFailures.reset(`${ip}|${email}`);
    const kind = req.body?.client === 'api' ? 'api' : 'web';
    if (agent.mfa_enabled) {
      const { token } = await createSession(ctx, agent, kind, req, 'mfa_pending', { minutes: 5 });
      res.json({ mfa_required: true, mfa_token: token });
      return;
    }
    await finishLogin(req, res, agent, kind, agent.mfa_required ? 'mfa_setup' : 'active');
  });

  op('post', '/login/mfa', 'public', 'Finish signing in with the 6-digit authenticator code', async (req: AgentRequest, res: Response) => {
    const pending = await m.ConsoleSession.findOne({ token_hash: sha256(str(req.body?.mfa_token, 200)), state: 'mfa_pending', revoked_at: { $exists: false }, expires_at: { $gt: new Date() } });
    if (!pending) throw new ApiError(401, 'mfa_expired', 'That sign-in has expired. Enter your password again.');
    if (pending.mfa_attempts >= 5) {
      await revokeSessions(ctx, { _id: pending._id }, { kind: 'system' }, 'too many MFA attempts');
      throw new ApiError(429, 'rate_limited', 'Too many wrong codes. Sign in again.');
    }
    const agent = await m.ConsoleAgent.findById(pending.agent_id);
    if (!agent?.is_active || !agent.mfa_enabled) throw new ApiError(401, 'mfa_expired', 'Sign in again.');
    const seed = tryOpen(ctx.box, agent.mfa_secret_enc);
    if (seed === null) {
      ctx.logger.log('error', 'MFA seed cannot be decrypted (console secret changed)', { agent_id: String(agent._id) });
      throw new ApiError(409, 'mfa_unreadable', "Two-step sign-in can't be checked because the server's secret key changed. Ask another admin to reset your two-step sign-in, or run npm run reset-mfa on the server.");
    }
    const step = verifyTotp(seed, req.body?.code, agent.mfa_last_step);
    // Claim the step atomically so the same code cannot be used twice, even concurrently
    const claimed = step !== null && await m.ConsoleAgent.findOneAndUpdate({ _id: agent._id, mfa_last_step: { $lt: step } }, { $set: { mfa_last_step: step } });
    if (!claimed) {
      await m.ConsoleSession.updateOne({ _id: pending._id }, { $inc: { mfa_attempts: 1 } });
      req.agent = { id: String(agent._id), name: agent.name } as Agent;
      await audit(req, 'auth.mfa_failed');
      throw new ApiError(401, 'invalid_code', 'That code is wrong or was already used. Wait for the next code and try again.');
    }
    await m.ConsoleSession.deleteOne({ _id: pending._id });
    await finishLogin(req, res, agent, pending.kind as 'web' | 'api', 'active');
  });

  op('post', '/logout', 'authenticated', 'End this console session', { mfaSetup: true }, async (req: AgentRequest, res: Response) => {
    await revokeSessions(ctx, { session_id: req.agent!.session_id }, actorOf(req.agent!), 'signed out');
    clearSessionCookie(ctx, req, res);
    await audit(req, 'auth.logout');
    res.json({ ok: true });
  });

  op('get', '/me', 'authenticated', 'The signed-in agent, permissions and CSRF token', { mfaSetup: true }, async (req: AgentRequest, res: Response) => {
    const a = req.agent!;
    const s: any = await m.ConsoleSession.findOne({ session_id: a.session_id }).lean();
    res.json({
      agent: { id: a.id, name: a.name, email: a.email, role: a.role, role_label: ROLE_LABELS[a.role], teams: a.teams, mfa_enabled: a.mfa_enabled },
      permissions: [...a.perms].sort(),
      csrf_token: a.session_kind === 'web' ? s?.csrf_token : undefined,
      mfa_setup_required: s?.state === 'mfa_setup',
      session: { kind: a.session_kind, expires_at: s?.expires_at, idle_expires_at: s?.idle_expires_at },
      features: ctx.features,
    });
  });

  // ───────────── MFA ─────────────

  op('post', '/me/mfa/setup', 'authenticated', 'Start enrolling an authenticator app (returns the secret once)', { mfaSetup: true }, async (req: AgentRequest, res: Response) => {
    const secret = newTotpSecret();
    await m.ConsoleAgent.updateOne({ _id: req.agent!.id }, { $set: { mfa_pending_enc: ctx.box.seal(secret) } });
    res.json({ secret, otpauth_url: otpauthUrl(secret, req.agent!.email) });
  });

  op('post', '/me/mfa/enable', 'authenticated', 'Confirm enrolment with a code from the app', { mfaSetup: true }, async (req: AgentRequest, res: Response) => {
    const agent = await m.ConsoleAgent.findById(req.agent!.id);
    if (!agent?.mfa_pending_enc) throw new ApiError(409, 'no_pending_setup', 'Start the authenticator setup first.');
    const secret = tryOpen(ctx.box, agent.mfa_pending_enc);
    if (secret === null) throw new ApiError(409, 'no_pending_setup', 'Start the authenticator setup again.');
    const step = verifyTotp(secret, req.body?.code, -1);
    if (step === null) throw new ApiError(400, 'invalid_code', 'That code does not match. Check the time on your phone and try the newest code.');
    await m.ConsoleAgent.updateOne({ _id: agent._id }, { $set: { mfa_enabled: true, mfa_secret_enc: ctx.box.seal(secret), mfa_pending_enc: '', mfa_last_step: step } });
    await m.ConsoleSession.updateOne({ session_id: req.agent!.session_id, state: 'mfa_setup' }, { $set: { state: 'active' } });
    // Other sessions were signed in without the second factor: end them
    await revokeSessions(ctx, { agent_id: req.agent!.id, session_id: { $ne: req.agent!.session_id } }, actorOf(req.agent!), 'MFA enabled');
    await audit(req, 'auth.mfa_enabled');
    res.json({ mfa_enabled: true });
  });

  op('post', '/me/mfa/disable', 'authenticated', 'Turn off two-step sign-in (not allowed when an admin requires it)', async (req: AgentRequest, res: Response) => {
    const agent = await m.ConsoleAgent.findById(req.agent!.id);
    if (!agent?.mfa_enabled) throw new ApiError(409, 'mfa_off', 'Two-step sign-in is not on.');
    if (agent.mfa_required) throw new ApiError(403, 'mfa_required', 'An admin requires two-step sign-in for your account.');
    const seed = tryOpen(ctx.box, agent.mfa_secret_enc);
    if (seed === null) throw new ApiError(409, 'mfa_unreadable', "Two-step sign-in can't be checked because the server's secret key changed. Ask another admin to reset it.");
    if (verifyTotp(seed, req.body?.code, -1) === null) throw new ApiError(400, 'invalid_code', 'Enter a current code from your authenticator app.');
    await m.ConsoleAgent.updateOne({ _id: agent._id }, { $set: { mfa_enabled: false, mfa_secret_enc: '', mfa_last_step: -1 } });
    await audit(req, 'auth.mfa_disabled');
    res.json({ mfa_enabled: false });
  });

  op('post', '/me/password', 'authenticated', 'Change your password (ends your other sessions)', async (req: AgentRequest, res: Response) => {
    const agent = await m.ConsoleAgent.findById(req.agent!.id);
    const next = String(req.body?.new_password ?? '');
    if (!agent || !(await bcrypt.compare(String(req.body?.current_password ?? ''), agent.password_hash))) throw new ApiError(400, 'invalid_login', 'Your current password is wrong.');
    if (next.length < MIN_PASSWORD) throw new ApiError(400, 'weak_password', `Use at least ${MIN_PASSWORD} characters.`);
    await m.ConsoleAgent.updateOne({ _id: agent._id }, { $set: { password_hash: await bcrypt.hash(next, 12), password_changed_at: new Date() } });
    await revokeSessions(ctx, { agent_id: req.agent!.id, session_id: { $ne: req.agent!.session_id } }, actorOf(req.agent!), 'password changed');
    await audit(req, 'auth.password_changed');
    res.json({ ok: true });
  });

  // ───────────── sessions ─────────────

  op('get', '/auth/sessions', 'authenticated', 'Your console sessions (admins: ?agent_id=)', async (req: AgentRequest, res: Response) => {
    const target = req.query.agent_id && req.agent!.perms.has('agent.manage') ? str(req.query.agent_id, 40) : req.agent!.id;
    const list = await m.ConsoleSession.find({ agent_id: target, state: { $ne: 'mfa_pending' } }).sort({ createdAt: -1 }).limit(50).lean();
    res.json({ sessions: list.map(s => sessionView(s, req.agent!.session_id)) });
  });

  op('post', '/auth/sessions/:id/revoke', 'authenticated', 'Revoke one session (your own, or any with agent.manage)', async (req: AgentRequest, res: Response) => {
    const s = await m.ConsoleSession.findOne({ session_id: String(req.params.id) });
    if (!s || (s.agent_id !== req.agent!.id && !req.agent!.perms.has('agent.manage'))) throw new ApiError(404, 'not_found', 'Session not found.');
    await revokeSessions(ctx, { _id: s._id }, actorOf(req.agent!), str(req.body?.reason, 200) || 'revoked');
    await audit(req, 'auth.session_revoked', { details: { session_id: s.session_id, agent_id: s.agent_id } });
    res.json({ ok: true });
  });

  // ───────────── staff accounts ─────────────

  op('get', '/agents/directory', 'authenticated', 'Active agents (id, name, role) for assignment pickers', async (_req: AgentRequest, res: Response) => {
    const agents = await m.ConsoleAgent.find({ is_active: true }).select('name role').sort({ name: 1 }).limit(500).lean();
    res.json({ agents: agents.filter((a: any) => normalizeRole(a.role) !== 'integration_service').map((a: any) => ({ id: String(a._id), name: a.name, role: normalizeRole(a.role) })) });
  });

  op('get', '/agents', 'agent.read', 'List console accounts', async (_req: AgentRequest, res: Response) => {
    const agents = await m.ConsoleAgent.find().sort({ name: 1 }).limit(500).lean();
    const teams = await m.SupportTeam.find().lean();
    res.json({
      agents: agents.map(a => ({ ...agentView(a), teams: teams.filter((t: any) => t.members.includes(String(a._id))).map((t: any) => t.team_id) })),
      roles: roleMatrix(),
    });
  });

  const createAgent = async (params: any) => {
    const exists = await m.ConsoleAgent.exists({ email: params.email });
    if (exists) throw new ApiError(409, 'conflict', 'A console account with that email already exists.');
    return m.ConsoleAgent.create({ email: params.email, name: params.name, role: params.role, password_hash: params.password_hash, mfa_required: Boolean(params.mfa_required) });
  };
  approvalExecutors.set('agent.create_privileged', async (_ctx, params) => agentView(await createAgent(params)));

  op('post', '/agents', 'agent.manage', 'Create a console account (privileged roles need dual control)', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, {
      email: { type: 'email', required: true }, name: { type: 'string', max: 80, required: true },
      role: { type: 'enum', values: ROLES, required: true }, password: { type: 'text', max: 200 }, mfa_required: { type: 'boolean' },
    });
    const service = b.role === 'integration_service';
    const password = String(b.password || '');
    if (!service && password.length < MIN_PASSWORD) throw new ApiError(400, 'weak_password', `Set a password of at least ${MIN_PASSWORD} characters.`, { password: 'too short' });
    const params = { email: b.email, name: b.name, role: b.role, mfa_required: b.mfa_required, password_hash: await bcrypt.hash(service ? sha256(String(Math.random())) + Date.now() : password, 12) };
    if (PRIVILEGED_ROLES.includes(b.role as Role) && await needsApproval(ctx, req, res, 'agent.create_privileged', `Create ${b.role} account for ${b.email}`, params)) return;
    const a = await createAgent(params);
    await audit(req, 'agent.created', { details: { agent_id: String(a._id), email: a.email, role: a.role } });
    res.status(201).json({ agent: agentView(a) });
  });

  const updateAgent = async (id: string, set: Record<string, any>, by: any) => {
    const a = await m.ConsoleAgent.findByIdAndUpdate(id, { $set: set }, { new: true });
    if (!a) throw new ApiError(404, 'not_found', 'Console account not found.');
    // Losing access or changing role ends every session immediately
    if (set.is_active === false || set.role) await revokeSessions(ctx, { agent_id: id }, by, set.is_active === false ? 'account disabled' : 'role changed');
    return a;
  };
  approvalExecutors.set('agent.grant_privileged', async (_ctx, params, approver) => agentView(await updateAgent(params.agent_id, params.set, actorOf(approver))));

  op('patch', '/agents/:id', 'agent.manage', 'Change role, name, active state or MFA requirement', async (req: AgentRequest, res: Response) => {
    const b = parseBody(req.body, { name: { type: 'string', max: 80 }, role: { type: 'enum', values: ROLES }, is_active: { type: 'boolean' }, mfa_required: { type: 'boolean' } }, { partial: true });
    const id = String(req.params.id);
    if (!/^[a-f0-9]{24}$/.test(id)) throw new ApiError(404, 'not_found', 'Console account not found.');
    const target: any = await m.ConsoleAgent.findById(id).lean();
    if (!target) throw new ApiError(404, 'not_found', 'Console account not found.');
    if (id === req.agent!.id && (b.is_active === false || (b.role && b.role !== req.agent!.role))) throw new ApiError(409, 'self_change', 'Ask another admin to change your own role or disable your account.');
    if (normalizeRole(target.role) === 'owner_admin' && req.agent!.role !== 'owner_admin') throw new ApiError(403, 'forbidden', 'Only an owner admin can change an owner admin.');
    if (b.role && PRIVILEGED_ROLES.includes(b.role as Role) && await needsApproval(ctx, req, res, 'agent.grant_privileged', `Make ${target.email} ${b.role}`, { agent_id: id, set: b })) return;
    const a = await updateAgent(id, b, actorOf(req.agent!));
    await audit(req, 'agent.updated', { details: { agent_id: id, changes: b } });
    res.json({ agent: agentView(a) });
  });

  approvalExecutors.set('agent.reset_mfa', async (_ctx, params, approver) => {
    await m.ConsoleAgent.updateOne({ _id: params.agent_id }, { $set: { mfa_enabled: false, mfa_secret_enc: '', mfa_pending_enc: '', mfa_last_step: -1 } });
    await revokeSessions(ctx, { agent_id: params.agent_id }, actorOf(approver), 'MFA reset');
    return { ok: true };
  });

  op('post', '/agents/:id/reset-mfa', 'agent.manage', 'Reset an agent\'s authenticator (lost phone) — dual control', async (req: AgentRequest, res: Response) => {
    const id = String(req.params.id);
    const target: any = /^[a-f0-9]{24}$/.test(id) ? await m.ConsoleAgent.findById(id).lean() : null;
    if (!target) throw new ApiError(404, 'not_found', 'Console account not found.');
    if (await needsApproval(ctx, req, res, 'agent.reset_mfa', `Reset two-step sign-in for ${target.email}`, { agent_id: id })) return;
    await approvalExecutors.get('agent.reset_mfa')!(ctx, { agent_id: id }, req.agent!);
    await audit(req, 'agent.mfa_reset', { details: { agent_id: id } });
    res.json({ ok: true });
  });

  op('post', '/agents/:id/password', 'agent.manage', 'Set a new password for an agent (ends their sessions)', async (req: AgentRequest, res: Response) => {
    const id = String(req.params.id);
    const pw = String(req.body?.password ?? '');
    if (pw.length < MIN_PASSWORD) throw new ApiError(400, 'weak_password', `Use at least ${MIN_PASSWORD} characters.`);
    const a = /^[a-f0-9]{24}$/.test(id) ? await m.ConsoleAgent.findByIdAndUpdate(id, { $set: { password_hash: await bcrypt.hash(pw, 12), password_changed_at: new Date() } }) : null;
    if (!a) throw new ApiError(404, 'not_found', 'Console account not found.');
    await revokeSessions(ctx, { agent_id: id }, actorOf(req.agent!), 'password reset by admin');
    await audit(req, 'agent.password_reset', { details: { agent_id: id } });
    res.json({ ok: true });
  });

  op('post', '/agents/:id/tokens', 'agent.manage', 'Issue a service token for an integration identity (shown once)', async (req: AgentRequest, res: Response) => {
    const id = String(req.params.id);
    const a: any = /^[a-f0-9]{24}$/.test(id) ? await m.ConsoleAgent.findById(id).lean() : null;
    if (!a || !a.is_active) throw new ApiError(404, 'not_found', 'Console account not found.');
    if (normalizeRole(a.role) !== 'integration_service') throw new ApiError(400, 'not_service', 'Service tokens are only for integration service identities.');
    const { token, session } = await createSession(ctx, a, 'service', req, 'active', { label: str(req.body?.label, 80) || 'service token' });
    await audit(req, 'agent.service_token_issued', { details: { agent_id: id, session_id: session.session_id } });
    res.status(201).json({ token, session_id: session.session_id, expires_at: session.expires_at });
  });

  // ───────────── dual control ─────────────

  op('get', '/approvals', 'approval.decide', 'Pending and recent admin approvals', async (_req: AgentRequest, res: Response) => {
    await m.AdminApproval.updateMany({ status: 'pending', expires_at: { $lt: new Date() } }, { $set: { status: 'expired' } });
    res.json({ approvals: await m.AdminApproval.find().sort({ createdAt: -1 }).limit(100).select('-params.password_hash').lean() });
  });

  const decide = (approve: boolean) => async (req: AgentRequest, res: Response) => {
    const ap = await m.AdminApproval.findOne({ approval_id: String(req.params.id), status: 'pending', expires_at: { $gt: new Date() } });
    if (!ap) throw new ApiError(404, 'not_found', 'No pending approval with that id.');
    // The requester may withdraw their own request, but never approve it
    if (approve && ap.requested_by.id === req.agent!.id) throw new ApiError(403, 'same_person', 'A different admin must approve this.');
    const claimed = await m.AdminApproval.findOneAndUpdate({ _id: ap._id, status: 'pending' }, { $set: { status: approve ? 'approved' : 'rejected', decided_by: actorOf(req.agent!), decided_at: new Date() } }, { new: true });
    if (!claimed) throw new ApiError(409, 'conflict', 'Someone else already decided this.');
    let result: any;
    if (approve) {
      const exec = approvalExecutors.get(ap.action);
      if (!exec) throw new ApiError(500, 'internal_error', 'No executor for this approval.');
      try {
        result = await exec(ctx, ap.params, req.agent!);
      } catch (err) {
        // Nothing happened (e.g. the account already exists): don't leave it marked approved
        await m.AdminApproval.updateOne({ _id: ap._id }, { $set: { status: 'pending' }, $unset: { decided_by: 1, decided_at: 1 } });
        throw err;
      }
      await m.AdminApproval.updateOne({ _id: ap._id }, { $set: { result } });
    }
    await audit(req, approve ? 'approval.approved' : 'approval.rejected', { details: { approval_id: ap.approval_id, action: ap.action, requested_by: ap.requested_by } });
    res.json({ approval: { approval_id: ap.approval_id, status: approve ? 'approved' : 'rejected' }, result });
  };
  op('post', '/approvals/:id/approve', 'approval.decide', 'Approve (and run) a pending action — a second admin only', decide(true));
  op('post', '/approvals/:id/reject', 'approval.decide', 'Reject a pending action', decide(false));

  // ───────────── audit ─────────────

  const auditFilter = (q: any) => {
    const f: any = {};
    if (q.store_id) f.store_id = str(q.store_id, 80);
    if (q.ticket_id) f.ticket_id = str(q.ticket_id, 80);
    if (q.agent_id) f['actor.id'] = str(q.agent_id, 40);
    if (q.action) f.action = { $regex: `^${escapeRegex(str(q.action, 60))}` };
    const from = q.from ? new Date(String(q.from)) : null;
    const to = q.to ? new Date(String(q.to)) : null;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) throw new ApiError(400, 'invalid_request', 'from/to must be dates.');
    if (from || to) f.createdAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    return f;
  };

  op('get', '/audit', 'audit.read', 'Cloud audit log (filters: store_id, ticket_id, agent_id, action prefix, from, to; cursor)', async (req: AgentRequest, res: Response) => {
    const page = await paginate(m.CloudAudit, auditFilter(req.query), { secret: ctx.jwtSecret, query: { limit: 100, ...req.query }, sortable: ['createdAt'], defaultSort: '-createdAt', maxLimit: 200 });
    res.json({ events: page.items, next_cursor: page.next_cursor });
  });

  op('get', '/audit/export', 'audit.export', 'Export the audit log as CSV or JSON (filtered by agent/date/action; max 10 000 rows; audited)', async (req: AgentRequest, res: Response) => {
    const f = auditFilter(req.query);
    const rows = await m.CloudAudit.find(f).sort({ createdAt: -1 }).limit(10_000).lean();
    await audit(req, 'audit.exported', { details: { filters: req.query, rows: rows.length } });
    const flat = rows.map((e: any) => ({
      at: e.createdAt, actor_kind: e.actor?.kind, actor_id: e.actor?.id, actor_name: e.actor?.name, action: e.action, store_id: e.store_id,
      ticket_id: e.ticket_id, session_id: e.session_id, command_id: e.command_id, ip: e.meta?.ip, console_session: e.meta?.console_session,
      request_id: e.meta?.request_id, details: e.details,
    }));
    if (req.query.format === 'json') { res.json({ events: flat }); return; }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="invyox-audit-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(toCsv(['at', 'actor_kind', 'actor_id', 'actor_name', 'action', 'store_id', 'ticket_id', 'session_id', 'command_id', 'ip', 'console_session', 'request_id', 'details'], flat));
  });

  return router;
}
