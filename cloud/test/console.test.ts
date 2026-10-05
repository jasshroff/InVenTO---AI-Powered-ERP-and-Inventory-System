import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import http from 'http';
import mongoose, { Connection } from 'mongoose';
import bcrypt from 'bcryptjs';
import { startMongo, mongodAvailable, TestMongo } from '../../test-support/mongod';
import { createCloudApp } from '../src/app';
import { canonicalJson } from '../src/protocol';
import { currentStep, totpAt } from '../src/secrets';
import { assertSafeDestination, isPrivateAddress } from '../src/crm/integrations';
import { slaStateOf } from '../src/sla';

/**
 * Support console as a startup operating system: identity (cookies, CSRF, MFA, sessions, RBAC, dual
 * control), the support inbox (SLA, assignment, internal notes), CRM, product intelligence, engineering,
 * releases, integrations and operations.
 */

const skip = !mongodAvailable() && 'mongod not installed';
let mongo: TestMongo;
let conn: Connection;
let server: http.Server;
let base = '';
let built: Awaited<ReturnType<typeof createCloudApp>>;
const ctx = () => built.ctx;
const PASSWORD = 'correct horse battery';

type Res = { status: number; body: any; headers: Headers };
const call = async (method: string, path: string, body?: unknown, opts: { token?: string; cookie?: string; csrf?: string; headers?: Record<string, string>; raw?: string } = {}): Promise<Res> => {
  const res = await fetch(base + path, {
    method, redirect: 'manual',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts.csrf ? { 'X-CSRF-Token': opts.csrf } : {}),
      ...(opts.headers || {}),
    },
    body: opts.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* csv etc. */ }
  return { status: res.status, body: parsed, headers: res.headers };
};

let n = 0;
/** A console account with a role; returns an API bearer token. */
const agent = async (role: string, extra: Record<string, unknown> = {}) => {
  const email = `${role}.${++n}@invyox.test`;
  const doc = await ctx().m.ConsoleAgent.create({ email, name: `${role} ${n}`, role, password_hash: await bcrypt.hash(PASSWORD, 4), ...extra });
  const r = await call('POST', '/v1/console/login', { email, password: PASSWORD, client: 'api' });
  return { token: r.body.token as string, id: String(doc._id), email, name: doc.name };
};
const as = (token: string) => ({
  get: (p: string) => call('GET', `/v1/console${p}`, undefined, { token }),
  post: (p: string, b: unknown = {}, headers?: Record<string, string>) => call('POST', `/v1/console${p}`, b, { token, headers }),
  patch: (p: string, b: unknown) => call('PATCH', `/v1/console${p}`, b, { token }),
  del: (p: string) => call('DELETE', `/v1/console${p}`, undefined, { token }),
});

const newStore = async (install: string, extra: Record<string, unknown> = {}) => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const ts = Date.now();
  const r = await call('POST', '/v1/connector/register', {
    install_id: install, public_key: publicKey.export({ type: 'spki', format: 'pem' }).toString(), timestamp: ts,
    proof: crypto.sign(null, Buffer.from(`register:${install}:${ts}`), privateKey).toString('base64'),
    profile: { business_name: `Store ${install}`, business_type: 'jewellery', city: 'Surat', state: 'Gujarat' }, device: { device_id: 'dev_1', platform: 'linux-x64', app_version: '2.0.0' },
    ...extra,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { store_id: r.body.store_id as string, software_id: r.body.software_id as string, token: r.body.connector_token as string };
};
const storeCall = (token: string, method: string, path: string, body?: unknown) => call(method, `/v1/connector${path}`, body, { token });
const ownerMessage = async (token: string, body: string, ticket_id?: string) =>
  (await storeCall(token, 'POST', '/tickets/messages', { client_message_id: `cm_${crypto.randomUUID()}`, body, ticket_id, context: { app_version: '2.0.0', device_id: 'cl_counter1' } })).body.ticket;

describe('InvyoX console platform', { skip }, () => {
  before(async () => {
    mongo = await startMongo();
    conn = await mongoose.createConnection(mongo.uri('cloud_console_test')).asPromise();
    built = await createCloudApp({ conn, jwtSecret: 'console-test', requireSoftwareId: false, registerLimit: { max: 1000, windowMs: 60_000 }, workers: false, features: { crm_integrations: true } });
    server = built.app.listen(0);
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  after(async () => {
    server?.close();
    await conn?.close();
    await mongo?.stop();
  });

  // ───────────── identity & security ─────────────

  describe('console identity', () => {
    test('browser sign-in uses an HttpOnly cookie; the token is never readable by scripts', async () => {
      const a = await agent('support_agent');
      const r = await call('POST', '/v1/console/login', { email: a.email, password: PASSWORD });
      assert.equal(r.status, 200);
      assert.equal(r.body.token, undefined, 'no token in the body for browsers');
      const setCookie = r.headers.getSetCookie().join(';');
      assert.match(setCookie, /invyox_console=/);
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Lax/);
      assert.match(setCookie, /Path=\/v1\/console/);
      const cookie = setCookie.split(';')[0];
      const me = await call('GET', '/v1/console/me', undefined, { cookie });
      assert.equal(me.status, 200);
      assert.equal(me.body.agent.role, 'support_agent');
      assert.ok(me.body.csrf_token);
      assert.ok(me.body.permissions.includes('ticket.reply'));
    });

    test('cookie mutations need the CSRF token and a same-origin request', async () => {
      const a = await agent('support_agent');
      const r = await call('POST', '/v1/console/login', { email: a.email, password: PASSWORD });
      const cookie = r.headers.getSetCookie()[0].split(';')[0];
      const csrf = r.body.csrf_token;
      assert.equal((await call('POST', '/v1/console/saved-views', { name: 'x' }, { cookie })).body.code, 'csrf_failed');
      assert.equal((await call('POST', '/v1/console/saved-views', { name: 'x' }, { cookie, csrf: 'wrong' })).body.code, 'csrf_failed');
      assert.equal((await call('POST', '/v1/console/saved-views', { name: 'x' }, { cookie, csrf, headers: { Origin: 'https://evil.example' } })).body.code, 'bad_origin');
      assert.equal((await call('POST', '/v1/console/saved-views', { name: 'x' }, { cookie, csrf, headers: { Origin: base } })).status, 201);
      // A cookie cannot be replayed as a bearer token, nor a bearer token as a cookie
      assert.equal((await call('GET', '/v1/console/me', undefined, { token: decodeURIComponent(cookie.split('=')[1]) })).status, 401);
    });

    test('logout and revocation end a session immediately; disabling an agent ends all of theirs', async () => {
      const admin = await agent('admin');
      const a = await agent('support_agent');
      const second = await call('POST', '/v1/console/login', { email: a.email, password: PASSWORD, client: 'api' });
      assert.equal((await as(a.token).post('/logout')).status, 200);
      assert.equal((await as(a.token).get('/me')).status, 401, 'logged out');
      assert.equal((await as(second.body.token).get('/me')).status, 200, 'other sessions keep working');
      const sessions = (await as(admin.token).get(`/auth/sessions?agent_id=${a.id}`)).body.sessions;
      assert.ok(sessions.length >= 2);
      const live = sessions.find((x: any) => x.active);
      assert.equal((await as(admin.token).post(`/auth/sessions/${live.session_id}/revoke`, { reason: 'lost laptop' })).status, 200);
      assert.equal((await as(second.body.token).get('/me')).status, 401, 'admin revoked it');
      const third = await call('POST', '/v1/console/login', { email: a.email, password: PASSWORD, client: 'api' });
      assert.equal((await as(admin.token).patch(`/agents/${a.id}`, { is_active: false })).status, 200);
      assert.equal((await as(third.body.token).get('/me')).status, 401, 'disabled agent is signed out everywhere');
      assert.ok(await ctx().m.CloudAudit.exists({ action: 'auth.session_revoked' }));
    });

    test('idle sessions expire', async () => {
      const a = await agent('support_agent');
      await ctx().m.ConsoleSession.updateMany({ agent_id: a.id }, { $set: { idle_expires_at: new Date(Date.now() - 1000) } });
      const r = await as(a.token).get('/me');
      assert.equal(r.status, 401);
      assert.match(r.body.message, /expired/);
    });

    test('wrong passwords are rate-limited and audited without the password', async () => {
      const a = await agent('support_agent');
      for (let i = 0; i < 10; i++) await call('POST', '/v1/console/login', { email: a.email, password: `nope-${i}` });
      assert.equal((await call('POST', '/v1/console/login', { email: a.email, password: PASSWORD })).status, 429);
      const failed = JSON.stringify(await ctx().m.CloudAudit.find({ action: 'auth.login_failed' }).lean());
      assert.ok(!failed.includes('nope-'), 'passwords never reach the audit log');
    });

    test('MFA: enrol with an authenticator, then sign-in needs a fresh code (no replays)', async () => {
      const a = await agent('support_agent');
      const setup = await as(a.token).post('/me/mfa/setup');
      const secret = setup.body.secret;
      assert.match(setup.body.otpauth_url, /^otpauth:\/\/totp\//);
      assert.equal((await as(a.token).post('/me/mfa/enable', { code: '000000' })).status, 400);
      assert.equal((await as(a.token).post('/me/mfa/enable', { code: totpAt(secret, currentStep()) })).status, 200);
      const stored = await ctx().m.ConsoleAgent.findById(a.id).lean() as any;
      assert.ok(!JSON.stringify(stored).includes(secret), 'the seed is sealed at rest');

      const pw = await call('POST', '/v1/console/login', { email: a.email, password: PASSWORD, client: 'api' });
      assert.equal(pw.body.mfa_required, true);
      assert.equal(pw.body.token, undefined, 'no session before the second factor');
      assert.equal((await as(pw.body.mfa_token).get('/me')).status, 401, 'the MFA token is not a session');
      assert.equal((await call('POST', '/v1/console/login/mfa', { mfa_token: pw.body.mfa_token, code: '123456' })).status, 401);
      const code = totpAt(secret, currentStep() + 1);
      const ok = await call('POST', '/v1/console/login/mfa', { mfa_token: pw.body.mfa_token, code });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.ok(ok.body.token);
      const again = await call('POST', '/v1/console/login', { email: a.email, password: PASSWORD, client: 'api' });
      assert.equal((await call('POST', '/v1/console/login/mfa', { mfa_token: again.body.mfa_token, code })).status, 401, 'a used code cannot be replayed');
    });

    test('an admin can require MFA: until enrolled the agent can only reach MFA setup', async () => {
      const a = await agent('support_agent', { mfa_required: true });
      const me = await as(a.token).get('/me');
      assert.equal(me.status, 200);
      assert.equal(me.body.mfa_setup_required, true);
      const blocked = await as(a.token).get('/tickets');
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.code, 'mfa_setup_required');
      const { secret } = (await as(a.token).post('/me/mfa/setup')).body;
      await as(a.token).post('/me/mfa/enable', { code: totpAt(secret, currentStep()) });
      assert.equal((await as(a.token).get('/tickets')).status, 200, 'unlocked after enrolment');
      assert.equal((await as(a.token).post('/me/mfa/disable', { code: totpAt(secret, currentStep()) })).status, 403, 'cannot switch off a required MFA');
    });

    test('restarting the cloud without CONSOLE_JWT_SECRET keeps MFA working; an unreadable seed is a clear 409, not a 500', async () => {
      const saved = process.env.CONSOLE_JWT_SECRET;
      delete process.env.CONSOLE_JWT_SECRET;
      try {
        const db = conn.useDb(`${conn.name}_restart`);
        const first = await createCloudApp({ conn: db, workers: false });
        const sealed = first.ctx.box.seal('JBSWY3DPEHPK3PXP');
        const second = await createCloudApp({ conn: db, workers: false });   // a restart / rebuild
        assert.equal(second.ctx.box.open(sealed), 'JBSWY3DPEHPK3PXP', 'the dev secret persists in the database');
      } finally {
        if (saved !== undefined) process.env.CONSOLE_JWT_SECRET = saved;
      }
      const a = await agent('support_agent');
      await ctx().m.ConsoleAgent.updateOne({ email: a.email }, { $set: { mfa_enabled: true, mfa_secret_enc: 'v1.AAAA.BBBB.CCCC' } });
      const pw = await call('POST', '/v1/console/login', { email: a.email, password: PASSWORD, client: 'api' });
      const r = await call('POST', '/v1/console/login/mfa', { mfa_token: pw.body.mfa_token, code: '123456' });
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'mfa_unreadable');
    });

    test('integration service identities never sign in interactively and only get scoped tokens', async () => {
      const admin = await agent('admin');
      const svc = await as(admin.token).post('/agents', { email: 'svc@invyox.test', name: 'CRM sync', role: 'integration_service' });
      assert.equal(svc.status, 201, JSON.stringify(svc.body));
      assert.equal((await call('POST', '/v1/console/login', { email: 'svc@invyox.test', password: 'whatever' })).status, 401);
      const tok = await as(admin.token).post(`/agents/${svc.body.agent.id}/tokens`, { label: 'mock crm' });
      assert.equal(tok.status, 201);
      const s = as(tok.body.token);
      assert.equal((await s.get('/crm/accounts')).status, 200);
      assert.equal((await s.get('/tickets')).status, 403, 'no support powers');
      assert.equal((await s.post('/sessions/redeem', { code: 'ABCD-EFGH' })).status, 403, 'no remote access');
    });

    test('granting an admin role needs a second admin (dual control); an owner admin acts directly', async () => {
      const admin1 = await agent('admin');
      const admin2 = await agent('admin');
      const owner = await agent('owner_admin');
      const req = await as(admin1.token).post('/agents', { email: 'newadmin@invyox.test', name: 'New Admin', role: 'admin', password: 'a long enough password' });
      assert.equal(req.status, 202);
      assert.equal(req.body.approval_required, true);
      assert.equal(await ctx().m.ConsoleAgent.countDocuments({ email: 'newadmin@invyox.test' }), 0, 'nothing happens yet');
      const id = req.body.approval.approval_id;
      assert.equal((await as(admin1.token).post(`/approvals/${id}/approve`)).status, 403, 'not by the requester');
      const withdrawn = await as(admin1.token).post('/agents', { email: 'withdrawn@invyox.test', name: 'W', role: 'admin', password: 'a long enough password' });
      assert.equal((await as(admin1.token).post(`/approvals/${withdrawn.body.approval.approval_id}/reject`)).status, 200, 'the requester can withdraw their own request');
      const ok = await as(admin2.token).post(`/approvals/${id}/approve`);
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(ok.body.result.role, 'admin');
      assert.equal((await as(admin2.token).post(`/approvals/${id}/approve`)).status, 404, 'decided once');
      const dupReq = await as(admin1.token).post('/agents', { email: 'dup-admin@invyox.test', name: 'Dup', role: 'admin', password: 'a long enough password' });
      await ctx().m.ConsoleAgent.create({ email: 'dup-admin@invyox.test', name: 'Dup', role: 'support_agent', password_hash: 'x' });
      assert.equal((await as(admin2.token).post(`/approvals/${dupReq.body.approval.approval_id}/approve`)).status, 409, 'the action fails: account exists');
      assert.equal(((await ctx().m.AdminApproval.findOne({ approval_id: dupReq.body.approval.approval_id }).lean()) as any).status, 'pending', 'a failed action is not left approved');
      const direct = await as(owner.token).post('/agents', { email: 'direct@invyox.test', name: 'Direct', role: 'admin', password: 'a long enough password' });
      assert.equal(direct.status, 201);
      const approvals = JSON.stringify(await ctx().m.AdminApproval.find().lean());
      assert.ok(!approvals.includes('a long enough password'), 'passwords are stored hashed, even while pending');
    });

    test('roles: sales cannot reach remote support or diagnostics; agents cannot run sales; undeclared routes are 404', async () => {
      const sales = as((await agent('sales')).token);
      const sup = as((await agent('support_agent')).token);
      assert.equal((await sales.post('/sessions/redeem', { code: 'ABCD-EFGH' })).status, 403);
      assert.equal((await sales.post('/commands', {})).status, 403);
      assert.equal((await sales.get('/diagnostics')).status, 403);
      assert.equal((await sales.post('/stores/x/rotate-credentials')).status, 403);
      assert.equal((await sales.post('/crm/leads', { company_name: 'Lead Co' })).status, 201);
      assert.equal((await sup.post('/crm/leads', { company_name: 'Lead Co' })).status, 403);
      assert.equal((await sup.get('/no-such-route')).status, 404);
      assert.equal((await sup.patch('/tickets', {})).status, 405);
      const forbidden = await sales.get('/diagnostics');
      assert.equal(forbidden.body.code, 'forbidden');
      assert.ok(forbidden.body.request_id, 'errors carry a request id');
      assert.ok(forbidden.headers.get('x-request-id'));
    });

    test('OpenAPI lists every operation with the permission the gate enforces', async () => {
      const spec = (await as((await agent('support_agent')).token).get('/openapi.json')).body;
      assert.equal(spec.openapi, '3.1.0');
      const ops = Object.values(spec.paths).flatMap((p: any) => Object.values(p)) as any[];
      assert.equal(ops.length, built.registry.ops.length);
      assert.ok(ops.every(o => Array.isArray(o['x-permission'])));
      assert.deepEqual(spec.paths['/v1/console/crm/leads/{id}/convert'].post['x-permission'], ['lead.convert']);
      assert.deepEqual(spec.paths['/v1/console/commands'].post['x-permission'], ['command.issue']);
    });

    test('per-agent audit export (CSV/JSON) filtered by agent, action and date — itself audited', async () => {
      const lead = await agent('support_lead');
      const a = await agent('support_agent');
      await as(a.token).post('/saved-views', { name: 'mine', filters: { view: 'mine' } });
      await as(a.token).post('/logout');
      const json = await as(lead.token).get(`/audit/export?agent_id=${a.id}&format=json&from=${new Date(Date.now() - 60_000).toISOString()}`);
      assert.equal(json.status, 200);
      assert.ok(json.body.events.length >= 1);
      assert.ok(json.body.events.every((e: any) => e.actor_id === a.id));
      assert.ok(json.body.events.some((e: any) => e.ip !== undefined), 'IP / session details are included');
      const csv = await as(lead.token).get(`/audit/export?agent_id=${a.id}&action=auth.`);
      assert.match(csv.headers.get('content-type') || '', /text\/csv/);
      assert.match(String(csv.body), /auth\.logout/);
      assert.ok(await ctx().m.CloudAudit.exists({ action: 'audit.exported', 'actor.id': (await ctx().m.ConsoleAgent.findOne({ email: lead.email }))!._id.toString() }));
      assert.equal((await as(a.token).get('/audit/export')).status, 401, 'logged-out agent');
    });

    test('the console page is served with a strict CSP and no inline script', async () => {
      const res = await fetch(`${base}/console/`);
      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /script-src 'self'/);
      assert.ok(!csp.includes('unsafe-inline'));
      assert.match(csp, /frame-ancestors 'none'/);
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      const html = await res.text();
      assert.ok(!/<script>(?!<\/script>)/.test(html) && !/<script>[^<]/.test(html), 'no inline <script> blocks');
      assert.ok(!/ on[a-z]+="/i.test(html), 'no inline event handlers');
    });
  });

  // ───────────── support inbox ─────────────

  describe('support inbox', () => {
    test('SLA due dates are set at creation from severity; the first human reply is recorded', async () => {
      const store = await newStore('inbox_sla');
      const urgent = await ownerMessage(store.token, 'URGENT cannot bill, customers waiting!');
      const t = (await ctx().m.SupportTicket.findOne({ ticket_id: urgent.ticket_id }).lean()) as any;
      assert.equal(t.severity, 'urgent');
      assert.equal(Math.round((new Date(t.first_response_due_at).getTime() - new Date(t.createdAt).getTime()) / 60_000), 15);
      assert.equal(Math.round((new Date(t.resolution_due_at).getTime() - new Date(t.createdAt).getTime()) / 3_600_000), 4);
      assert.ok(t.last_owner_message_at);
      assert.equal(t.first_response_at, undefined, 'the AI acknowledgement is not a first response');
      assert.equal(t.app_version, '2.0.0');

      const a = as((await agent('support_agent')).token);
      const r = await a.post(`/tickets/${urgent.ticket_id}/reply`, { body: 'Looking now' });
      assert.equal(r.status, 200);
      assert.equal(r.body.ticket.status, 'waiting_on_owner');
      assert.ok(r.body.ticket.first_response_at && r.body.ticket.last_agent_reply_at);
      assert.equal(r.body.ticket.sla_state, 'ok');
      const first = r.body.ticket.first_response_at;
      await a.post(`/tickets/${urgent.ticket_id}/reply`, { body: 'Still checking', status: 'in_progress' });
      const again = (await a.get(`/tickets/${urgent.ticket_id}`)).body.ticket;
      assert.equal(again.first_response_at, first, 'first response is set once');
      assert.equal(again.status, 'in_progress');
    });

    test('plan-specific SLA policies apply; severity changes recompute due dates', async () => {
      const lead = as((await agent('support_lead')).token);
      const p = await lead.post('/sla-policies', { name: 'Enterprise', plan: 'enterprise', targets: { normal: { first_response_min: 30, resolution_min: 600 } } });
      assert.equal(p.status, 201, JSON.stringify(p.body));
      const store = await newStore('inbox_ent');
      await ctx().m.Store.updateOne({ store_id: store.store_id }, { $set: { plan: 'enterprise' } });
      const t = await ownerMessage(store.token, 'how do I add a new staff login?');
      const doc: any = await ctx().m.SupportTicket.findOne({ ticket_id: t.ticket_id }).lean();
      assert.equal(doc.sla_policy_id, p.body.policy.policy_id);
      assert.equal(Math.round((new Date(doc.first_response_due_at).getTime() - new Date(doc.createdAt).getTime()) / 60_000), 30);
      await lead.patch(`/tickets/${t.ticket_id}`, { severity: 'urgent' });
      const after: any = await ctx().m.SupportTicket.findOne({ ticket_id: t.ticket_id }).lean();
      assert.equal(Math.round((new Date(after.first_response_due_at).getTime() - new Date(after.createdAt).getTime()) / 60_000), 15, 'urgent falls back to default targets');
      assert.equal((await lead.patch(`/sla-policies/${p.body.policy.policy_id}`, { version: 99, name: 'x' })).status, 409, 'optimistic concurrency');
    });

    test('internal notes, assignee, tags and priority never reach the store', async () => {
      const store = await newStore('inbox_notes');
      const t = await ownerMessage(store.token, 'printer not working');
      const me = await agent('support_agent');
      const a = as(me.token);
      await a.patch(`/tickets/${t.ticket_id}/assign`, { assignee_id: 'me', note: 'HANDOFF-SECRET picking this up' });
      await a.post(`/tickets/${t.ticket_id}/internal-notes`, { body: 'NOTE-SECRET owner sounded upset', mentions: [me.id] });
      await a.patch(`/tickets/${t.ticket_id}`, { tags: ['vip-store'], internal_priority: 'p1' });
      const owner = JSON.stringify((await storeCall(store.token, 'GET', '/tickets')).body);
      for (const s of ['HANDOFF-SECRET', 'NOTE-SECRET', 'vip-store', 'p1', 'assignee', 'internal_priority', 'sla']) assert.ok(!owner.includes(s), `store sees ${s}`);
      const detail = (await a.get(`/tickets/${t.ticket_id}`)).body;
      assert.equal(detail.internal_notes.length, 2);
      assert.equal(detail.ticket.assignee.id, me.id);
      const audit = await ctx().m.CloudAudit.findOne({ action: 'ticket.assigned', ticket_id: t.ticket_id }).lean() as any;
      assert.equal(audit.details.to.id, me.id);
      assert.equal(audit.meta.request_id.length > 0, true);
      assert.ok(!JSON.stringify(audit).includes('HANDOFF-SECRET'), 'note text is not copied into the audit log');
      const notes = (await a.get('/notifications')).body.items;
      assert.ok(notes.some((x: any) => x.kind === 'mention' && x.ticket_id === t.ticket_id));
    });

    test('inbox views and filters: mine, unassigned, tag, team, SLA state; scoped visibility', async () => {
      const store = await newStore('inbox_filters');
      const lead = await agent('support_lead');
      const a1 = await agent('support_agent');
      const a2 = await agent('support_agent');
      const team = (await as(lead.token).post('/teams', { name: 'Billing desk', members: [a1.id] })).body.team;
      const t1 = await ownerMessage(store.token, 'invoice total wrong');
      const t2 = await ownerMessage(store.token, 'how to print tags?');
      const t3 = await ownerMessage(store.token, 'scanner not reading barcodes');
      await as(lead.token).patch(`/tickets/${t1.ticket_id}/assign`, { assignee_id: a1.id, team: team.team_id });
      await as(lead.token).patch(`/tickets/${t2.ticket_id}/assign`, { assignee_id: a2.id });
      await as(lead.token).patch(`/tickets/${t1.ticket_id}`, { tags: ['gst'] });
      const ids = (r: Res) => r.body.tickets.map((t: any) => t.ticket_id);
      assert.deepEqual(ids(await as(a1.token).get(`/tickets?view=mine&store_id=${store.store_id}`)), [t1.ticket_id]);
      assert.deepEqual(ids(await as(a1.token).get(`/tickets?view=unassigned&store_id=${store.store_id}`)), [t3.ticket_id]);
      assert.deepEqual(ids(await as(lead.token).get(`/tickets?tag=gst&store_id=${store.store_id}`)), [t1.ticket_id]);
      assert.deepEqual(ids(await as(lead.token).get(`/tickets?team=${team.team_id}`)), [t1.ticket_id]);
      assert.deepEqual(ids(await as(lead.token).get(`/tickets?assignee_id=${a2.id}`)), [t2.ticket_id]);
      // An agent without read_all does not see a colleague's ticket (and gets 404, not 403)
      assert.ok(!ids(await as(a1.token).get(`/tickets?store_id=${store.store_id}`)).includes(t2.ticket_id));
      assert.equal((await as(a1.token).get(`/tickets/${t2.ticket_id}`)).status, 404);
      // SLA: push t3's first-response clock into the past → breached; t1 due soon → at risk
      await ctx().m.SupportTicket.updateOne({ ticket_id: t3.ticket_id }, { $set: { first_response_due_at: new Date(Date.now() - 60_000) } });
      await ctx().m.SupportTicket.updateOne({ ticket_id: t1.ticket_id }, { $set: { first_response_due_at: new Date(Date.now() + 10 * 60_000) } });
      assert.deepEqual(ids(await as(lead.token).get(`/tickets?sla_state=breached&store_id=${store.store_id}`)), [t3.ticket_id]);
      assert.deepEqual(ids(await as(lead.token).get(`/tickets?sla_state=at_risk&store_id=${store.store_id}`)), [t1.ticket_id]);
      assert.deepEqual(ids(await as(lead.token).get(`/tickets?sla_state=ok&store_id=${store.store_id}`)), [t2.ticket_id]);
      assert.equal((await as(lead.token).get('/tickets?sla_state=nope')).status, 400);
      const counts = (await as(a1.token).get('/tickets/counts')).body.counts;
      assert.ok(counts.mine >= 1 && counts.breached >= 1);
      // Cursor pagination
      const p1 = await as(lead.token).get(`/tickets?store_id=${store.store_id}&limit=2`);
      assert.equal(p1.body.tickets.length, 2);
      const p2 = await as(lead.token).get(`/tickets?store_id=${store.store_id}&limit=2&cursor=${encodeURIComponent(p1.body.next_cursor)}`);
      assert.equal(p2.body.tickets.length, 1);
      assert.equal(p2.body.next_cursor, null);
      assert.equal((await as(lead.token).get(`/tickets?cursor=forged.cursor`)).body.code, 'invalid_cursor');
    });

    test('reopening a resolved ticket clears retention and counts the reopen', async () => {
      const store = await newStore('inbox_reopen');
      const t = await ownerMessage(store.token, 'how do I export GST report?');
      const a = as((await agent('support_agent')).token);
      await a.post(`/tickets/${t.ticket_id}/reply`, { body: 'Reports → GST → Export', status: 'resolved' });
      let doc: any = await ctx().m.SupportTicket.findOne({ ticket_id: t.ticket_id }).lean();
      assert.ok(doc.purge_at && doc.resolved_at);
      assert.equal(doc.sla_state, 'met');
      await ownerMessage(store.token, 'it still does not export', t.ticket_id);
      doc = await ctx().m.SupportTicket.findOne({ ticket_id: t.ticket_id }).lean();
      assert.equal(doc.status, 'open');
      assert.equal(doc.reopen_count, 1);
      assert.equal(doc.purge_at, undefined);
      assert.equal(doc.resolved_at, undefined);
      await a.patch(`/tickets/${t.ticket_id}`, { status: 'closed' });
      await a.patch(`/tickets/${t.ticket_id}`, { status: 'open', reopen_reason: 'Owner called back' });
      doc = await ctx().m.SupportTicket.findOne({ ticket_id: t.ticket_id }).lean();
      assert.equal(doc.reopen_count, 2, 'agent reopen counts too');
      assert.equal(doc.purge_at, undefined);
    });

    test('patch rejects unknown fields and Mongo operators', async () => {
      const store = await newStore('inbox_validate');
      const t = await ownerMessage(store.token, 'question about tags');
      const a = as((await agent('support_agent')).token);
      const unknown = await a.patch(`/tickets/${t.ticket_id}`, { store_id: 'st_other' });
      assert.equal(unknown.status, 400);
      assert.equal(unknown.body.fields.store_id, 'is not a field you can set');
      assert.equal((await a.patch(`/tickets/${t.ticket_id}`, { tags: { $ne: null } })).status, 400);
      assert.equal((await a.patch(`/tickets/${t.ticket_id}`, { $set: { status: 'closed' } })).status, 400);
    });

    test('attachments: agent files are internal unless shared; owners must consent; type is checked', async () => {
      const store = await newStore('inbox_files');
      const t = await ownerMessage(store.token, 'label printer prints blank');
      const a = as((await agent('support_agent')).token);
      const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64');
      assert.equal((await a.post(`/tickets/${t.ticket_id}/attachments`, { filename: 'x.png', content_type: 'image/png', data_base64: Buffer.from('not a png').toString('base64') })).status, 400);
      assert.equal((await a.post(`/tickets/${t.ticket_id}/attachments`, { filename: 'x.exe', content_type: 'application/x-msdownload', data_base64: png })).status, 400);
      const internal = await a.post(`/tickets/${t.ticket_id}/attachments`, { filename: 'internal-log.txt', content_type: 'text/plain', data_base64: Buffer.from('log').toString('base64') });
      assert.equal(internal.status, 201);
      assert.equal((await storeCall(store.token, 'POST', `/tickets/${t.ticket_id}/attachments`, { filename: 'p.png', content_type: 'image/png', data_base64: png })).body.code, 'consent_required');
      const own = await storeCall(store.token, 'POST', `/tickets/${t.ticket_id}/attachments`, { filename: 'p.png', content_type: 'image/png', data_base64: png, consent: { given: true, by: { id: 'u1', name: 'Owner' } } });
      assert.equal(own.status, 201, JSON.stringify(own.body));
      const ownerView = (await storeCall(store.token, 'GET', '/tickets')).body.tickets.find((x: any) => x.ticket_id === t.ticket_id);
      assert.deepEqual(ownerView.attachments.map((x: any) => x.filename), ['p.png'], 'internal files stay internal');
      const dl = await fetch(`${base}/v1/console/tickets/${t.ticket_id}/attachments/${own.body.attachment.attachment_id}`, { headers: { Authorization: `Bearer ${(await agent('support_lead')).token}` } });
      assert.match(dl.headers.get('content-disposition') || '', /attachment/);
      assert.match(dl.headers.get('content-security-policy') || '', /sandbox/);
    });

    test('logging a phone call creates a ticket the owner can see, and macros fill replies', async () => {
      const store = await newStore('inbox_call');
      const lead = as((await agent('support_lead')).token);
      const mac = await lead.post('/macros', { title: 'Printer basics', body: 'Please restart the printer and try again.', add_tags: ['printer'], visibility: 'shared' });
      assert.equal(mac.status, 201);
      const logged = await lead.post('/tickets', { store_id: store.software_id, subject: 'Thermal printer stopped', body: 'Owner called: printer blank since morning', channel: 'phone' });
      assert.equal(logged.status, 201, JSON.stringify(logged.body));
      const r = await lead.post(`/tickets/${logged.body.ticket.ticket_id}/reply`, { body: 'Please restart the printer and try again.', macro_id: mac.body.macro.macro_id });
      assert.deepEqual(r.body.ticket.tags, ['printer']);
      assert.equal((await ctx().m.Macro.findOne({ macro_id: mac.body.macro.macro_id }).lean() as any).usage_count, 1);
      const owner = (await storeCall(store.token, 'GET', '/tickets')).body.tickets;
      assert.ok(owner.some((t: any) => t.ticket_id === logged.body.ticket.ticket_id && /phone contact/.test(t.messages[0].body)));
      const call2 = await lead.post(`/tickets/${logged.body.ticket.ticket_id}/calls`, { direction: 'outbound', summary: 'Walked owner through restart', outcome: 'fixed', duration_min: 6 });
      assert.equal(call2.status, 201);
      assert.equal((await as((await agent('support_agent')).token).post('/macros', { title: 'x', body: 'y', visibility: 'shared' })).status, 403, 'shared macros are for leads');
    });

    test('slaStateOf: breached first response stays breached; closed tickets keep met/breached', () => {
      const now = Date.now();
      assert.equal(slaStateOf({ status: 'open', first_response_due_at: new Date(now - 1), resolution_due_at: new Date(now + 1e7) }, now), 'breached');
      assert.equal(slaStateOf({ status: 'open', first_response_at: new Date(now), first_response_breached: true, resolution_due_at: new Date(now + 1e7) }, now), 'breached');
      assert.equal(slaStateOf({ status: 'resolved', first_response_at: new Date(now - 10), first_response_due_at: new Date(now), resolution_due_at: new Date(now + 1), resolved_at: new Date(now) }, now), 'met');
    });
  });

  // ───────────── CRM ─────────────

  describe('CRM', () => {
    test('activation links an installation to an account, with a timeline that never logs heartbeats', async () => {
      const store = await newStore('crm_activate');
      await ctx().events.drain();
      const link: any = await ctx().m.CrmStoreLink.findOne({ store_id: store.store_id }).lean();
      assert.ok(link?.account_id, 'store linked by immutable store_id');
      for (let i = 0; i < 3; i++) await storeCall(store.token, 'POST', '/heartbeat', { health: { backend: 'ok', database: 'connected' } });
      await storeCall(store.token, 'POST', '/heartbeat', { health: { backend: 'ok', database: 'disconnected' } });
      await storeCall(store.token, 'POST', '/heartbeat', { health: { backend: 'ok', database: 'disconnected' } });
      await ctx().events.drain();
      const lead = as((await agent('support_lead')).token);
      const tl = (await lead.get(`/crm/accounts/${link.account_id}/timeline`)).body.items;
      assert.equal(tl.filter((x: any) => /health/.test(x.summary)).length, 1, 'only the transition is recorded');
      assert.ok(tl.some((x: any) => /activated/.test(x.summary)));
      const acc = (await lead.get(`/crm/accounts/${link.account_id}`)).body;
      assert.equal(acc.stores[0].store_id, store.store_id);
      assert.ok(!acc.health.factors.some((f: any) => /offline|online/i.test(f.label)), 'offline status is never a health factor');
    });

    test('object access: scoped roles see only their own/team accounts (others are 404)', async () => {
      const s1 = await agent('sales');
      const s2 = await agent('sales');
      const a1 = await as(s1.token).post('/crm/accounts', { name: 'Kanak Jewellers' });
      assert.equal(a1.status, 201, JSON.stringify(a1.body));
      assert.equal(a1.body.account.account_owner_id, s1.id);
      assert.equal((await as(s2.token).get(`/crm/accounts/${a1.body.account.account_id}`)).status, 404);
      assert.ok(!(await as(s2.token).get('/crm/accounts')).body.items.some((x: any) => x.account_id === a1.body.account.account_id));
      assert.equal((await as(s2.token).post('/crm/contacts', { account_id: a1.body.account.account_id, name: 'X' })).status, 404);
      const fin = as((await agent('finance')).token);
      assert.equal((await fin.get(`/crm/accounts/${a1.body.account.account_id}`)).status, 200, 'finance reads all accounts');
    });

    test('accounts: idempotent create, optimistic concurrency, lifecycle reasons, unknown fields rejected', async () => {
      const s = as((await agent('sales')).token);
      const key = { 'Idempotency-Key': `acc-${crypto.randomUUID()}` };
      const first = await s.post('/crm/accounts', { name: 'Ratna Gems' }, key);
      const replay = await s.post('/crm/accounts', { name: 'Ratna Gems' }, key);
      assert.equal(replay.body.account.account_id, first.body.account.account_id);
      assert.equal(replay.headers.get('idempotent-replay'), 'true');
      assert.equal((await s.post('/crm/accounts', { name: 'Different' }, key)).body.code, 'idempotency_conflict');
      const id = first.body.account.account_id;
      assert.equal((await s.patch(`/crm/accounts/${id}`, { city: 'Pune' })).body.code, 'version_required');
      assert.equal((await s.patch(`/crm/accounts/${id}`, { version: 0, city: 'Pune' })).status, 200);
      assert.equal((await s.patch(`/crm/accounts/${id}`, { version: 0, city: 'Nashik' })).status, 409, 'stale version');
      assert.equal((await s.patch(`/crm/accounts/${id}`, { version: 1, lifecycle: 'active' })).body.fields.lifecycle_reason, 'is required');
      assert.equal((await s.patch(`/crm/accounts/${id}`, { version: 1, health: { score: 100 } })).status, 400);
      assert.equal((await s.post('/crm/accounts', { name: { $gt: '' } })).status, 400);
    });

    test('lead → convert (idempotent) → deal → won creates an onboarding draft and never touches a licence', async () => {
      const salesAgent = await agent('sales');
      const s = as(salesAgent.token);
      const lead = (await s.post('/crm/leads', { company_name: 'Swarna Mahal', contact_name: 'Anil', email: 'anil@swarna.test', phone: '+91 98765 43210', source: 'referral' })).body.lead;
      const dupe = (await s.post('/crm/leads', { company_name: 'SWARNA MAHAL', source: 'web' })).body.lead;
      assert.deepEqual(dupe.possible_duplicates, [lead.lead_id], 'flagged for review, not merged');
      assert.equal(dupe.duplicate_review, 'pending');
      const conv = await s.post(`/crm/leads/${lead.lead_id}/convert`, { deal: { amount_minor: 4_500_000, currency: 'INR', plan_intent: 'pro' } });
      assert.equal(conv.status, 201, JSON.stringify(conv.body));
      const again = await s.post(`/crm/leads/${lead.lead_id}/convert`, {});
      assert.equal(again.body.already_converted, true);
      assert.equal(again.body.converted.deal_id, conv.body.converted.deal_id);
      assert.equal(await ctx().m.CrmAccount.countDocuments({ name: 'Swarna Mahal' }), 1, 'no duplicate account');
      const storesBefore = await ctx().m.Store.countDocuments();
      const deal = (await s.get(`/crm/deals/${conv.body.converted.deal_id}`)).body.deal;
      assert.equal(deal.stage_id, 'qualification');
      assert.equal((await s.patch(`/crm/deals/${deal.deal_id}`, { version: deal.version, stage_id: 'won' })).status, 400, 'no arbitrary stage mutation');
      assert.equal((await s.post(`/crm/deals/${deal.deal_id}/transitions`, { version: deal.version, to_stage_id: 'lost' })).body.fields.lost_reason, 'is required');
      assert.equal((await s.post(`/crm/deals/${deal.deal_id}/transitions`, { version: deal.version, to_stage_id: 'mars' })).status, 400);
      const won = await s.post(`/crm/deals/${deal.deal_id}/transitions`, { version: deal.version, to_stage_id: 'won', note: 'Signed' });
      assert.equal(won.status, 200, JSON.stringify(won.body));
      assert.equal(won.body.deal.status, 'won');
      assert.equal(won.body.licence_changed, false);
      assert.equal((await s.post(`/crm/deals/${deal.deal_id}/transitions`, { version: won.body.deal.version, to_stage_id: 'proposal' })).body.code, 'closed_deal');
      await ctx().events.drain();
      const onb: any = await ctx().m.CrmOnboarding.findOne({ account_id: conv.body.converted.account_id }).lean();
      assert.equal(onb?.status, 'draft', 'deal won → onboarding draft');
      assert.equal(await ctx().m.Store.countDocuments(), storesBefore, 'no Software ID issued automatically');
      assert.equal(await ctx().m.EnrollmentCode.countDocuments(), 0, 'no plan code created');
      const contact = (await s.get(`/crm/contacts?account_id=${conv.body.converted.account_id}`)).body.items[0];
      assert.equal(contact.email, 'anil@swarna.test');
    });

    test('onboarding steps need evidence; blocked steps escalate after 3 days; completion activates the account', async () => {
      const cs = await agent('customer_success');
      const c = as(cs.token);
      const admin = as((await agent('admin')).token);
      assert.equal((await c.post('/crm/accounts', { name: 'Nope' })).status, 403, 'customer success works on accounts assigned to them');
      const acc = (await admin.post('/crm/accounts', { name: 'Onboard Co', lifecycle: 'trial', account_owner_id: cs.id })).body.account;
      const created = await c.post('/crm/onboarding', { account_id: acc.account_id });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      let ob = created.body.onboarding;
      assert.equal((await c.patch(`/crm/onboarding/${ob.onboarding_id}/items/it1`, { version: ob.version, status: 'done' })).body.code, 'evidence_required');
      const blocked = await c.patch(`/crm/onboarding/${ob.onboarding_id}/items/it4`, { version: ob.version, status: 'blocked', blocker: 'Stock file in wrong format' });
      ob = blocked.body.onboarding;
      assert.equal(ob.status, 'blocked');
      await ctx().m.CrmOnboarding.updateOne({ onboarding_id: ob.onboarding_id }, { $set: { 'items.3.blocked_since': new Date(Date.now() - 4 * 86_400_000) } });
      const { runScheduledAutomation } = await import('../src/crm/events');
      const r1 = await runScheduledAutomation(ctx());
      const r2 = await runScheduledAutomation(ctx());
      assert.equal(r1.blockers, 1);
      assert.equal(r2.blockers, 0, 'one escalation per blocker');
      assert.ok(await ctx().m.CrmTask.exists({ 'related.id': ob.onboarding_id, priority: 'urgent' }));
      for (const item of ob.items) {
        ob = (await c.patch(`/crm/onboarding/${ob.onboarding_id}/items/${item.item_id}`, { version: ob.version, status: 'done', evidence: 'Checked on call' })).body.onboarding;
      }
      assert.equal(ob.status, 'completed');
      assert.equal((await ctx().m.CrmAccount.findOne({ account_id: acc.account_id }).lean() as any).lifecycle, 'active');
    });

    test('resolving a ticket creates one follow-up task for the assignee', async () => {
      const store = await newStore('crm_followup');
      const a = await agent('support_agent');
      const t = await ownerMessage(store.token, 'wrong gst amount on bill');
      await as(a.token).patch(`/tickets/${t.ticket_id}/assign`, { assignee_id: 'me' });
      await as(a.token).patch(`/tickets/${t.ticket_id}`, { status: 'resolved' });
      await ctx().events.drain();
      await ctx().events.drain();
      const tasks = await ctx().m.CrmTask.find({ 'related.id': t.ticket_id }).lean();
      assert.equal(tasks.length, 1);
      assert.equal((tasks[0] as any).assignee_id, a.id);
      assert.ok(((await ctx().m.SupportTicket.findOne({ ticket_id: t.ticket_id }).lean()) as any).related.task_ids.includes((tasks[0] as any).task_id));
    });

    test('contacts: support agents see masked details; outreach preferences are enforced on outbound calls', async () => {
      const cs = as((await agent('customer_success')).token);
      const lead = as((await agent('admin')).token);
      const supAgent = await agent('support_agent');
      const sup = as(supAgent.token);
      const acc = (await lead.post('/crm/accounts', { name: 'Masked Co' })).body.account;
      const c = await cs.post('/crm/contacts', { account_id: acc.account_id, name: 'Neha', email: 'neha@masked.test', phone: '+91 99887 76655' });
      assert.equal(c.status, 404, 'customer success cannot see an account it does not own');
      const c2 = (await lead.post('/crm/contacts', { account_id: acc.account_id, name: 'Neha', email: 'neha@masked.test', phone: '+91 99887 76655' })).body.contact;
      assert.equal(c2.email, 'neha@masked.test');
      assert.equal((await sup.get(`/crm/contacts/${c2.contact_id}`)).status, 404, 'not their account');
      await ctx().m.CrmAccount.updateOne({ account_id: acc.account_id }, { $set: { account_owner_id: supAgent.id } });
      const masked = (await sup.get(`/crm/contacts/${c2.contact_id}`)).body.contact;
      assert.equal(masked.email, 'n***@masked.test');
      assert.equal(masked.phone, '******6655');
      assert.equal((await lead.post('/crm/contacts', { account_id: acc.account_id, name: 'Dup', email: 'NEHA@masked.test' })).body.code, 'duplicate_contact');
      await lead.post(`/crm/contacts/${c2.contact_id}/preferences`, { channel: 'phone', purpose: 'renewal', status: 'denied', source: 'Owner asked on call 5 Oct' });
      const blocked = await lead.post('/crm/activities', { account_id: acc.account_id, contact_id: c2.contact_id, kind: 'call', direction: 'outbound', purpose: 'renewal', summary: 'Called about renewal' });
      assert.equal(blocked.body.code, 'contact_preference');
      assert.equal((await lead.post('/crm/activities', { account_id: acc.account_id, contact_id: c2.contact_id, kind: 'call', direction: 'outbound', purpose: 'renewal', summary: 'Returned her call', override_reason: 'She asked us to call back' })).status, 201);
      assert.equal((await lead.patch('/crm/activities/act_x', {})).status, 404, 'activities are append-only');
    });

    test('backfill: dry run reports, apply links; exact-name matches go to review', async () => {
      const admin = as((await agent('admin')).token);
      await admin.post('/crm/accounts', { name: 'Backfill Match Co' });
      await ctx().m.Store.create({ store_id: 'st_backfill_a', status: 'active', install_id: 'inst_bf_a', business_name: 'Backfill A' });
      await ctx().m.Store.create({ store_id: 'st_backfill_b', status: 'active', install_id: 'inst_bf_b', business_name: 'backfill match co' });
      const dry = await admin.post('/crm/accounts/backfill', { limit: 500 });
      const row = (id: string, r: any) => r.body.report.find((x: any) => x.store_id === id);
      assert.equal(row('st_backfill_a', dry).action, 'would_create_account');
      assert.equal(row('st_backfill_b', dry).action, 'review');
      assert.equal(await ctx().m.CrmStoreLink.countDocuments({ store_id: 'st_backfill_a' }), 0, 'dry run changes nothing');
      const applied = await admin.post('/crm/accounts/backfill', { dry_run: false, limit: 500 });
      assert.equal(row('st_backfill_a', applied).action, 'created_account');
      assert.equal(await ctx().m.CrmStoreLink.countDocuments({ store_id: 'st_backfill_a' }), 1);
      assert.equal(await ctx().m.CrmStoreLink.countDocuments({ store_id: 'st_backfill_b' }), 0);
      assert.equal((await as((await agent('customer_success')).token).post('/crm/accounts/backfill', {})).status, 403);
    });

    test('reports never add up unlike currencies; exports are bounded, access-checked and expire', async () => {
      const fin = await agent('finance');
      const sales = as((await agent('sales')).token);
      const acc = (await sales.post('/crm/accounts', { name: 'Multi Currency' })).body.account;
      await sales.post('/crm/deals', { account_id: acc.account_id, title: 'INR deal', amount_minor: 100_00, currency: 'INR' });
      await sales.post('/crm/deals', { account_id: acc.account_id, title: 'USD deal', amount_minor: 50_00, currency: 'USD' });
      const rep = (await sales.get('/crm/reports/pipeline_value')).body.data;
      assert.ok(rep.some((r: any) => r.currency === 'USD') && rep.some((r: any) => r.currency === 'INR'));
      assert.ok(rep.every((r: any) => r.currency), 'grouped per currency');
      assert.equal((await sales.get('/crm/reports/nope')).status, 404);
      assert.equal((await as((await agent('support_agent')).token).get('/crm/reports/pipeline_value')).status, 403);
      const f = as(fin.token);
      const ex = await f.post('/crm/exports', { resource: 'deals' });
      assert.equal(ex.status, 202);
      let status = '';
      for (let i = 0; i < 50 && status !== 'ready'; i++) { status = (await f.get(`/crm/exports/${ex.body.export.export_id}`)).body.export.status; await new Promise(r => setTimeout(r, 20)); }
      assert.equal(status, 'ready');
      const csv = await f.get(`/crm/exports/${ex.body.export.export_id}/download`);
      assert.match(String(csv.body), /USD deal/);
      assert.equal((await as((await agent('finance')).token).get(`/crm/exports/${ex.body.export.export_id}/download`)).status, 404, 'another user cannot download it');
      assert.equal((await sales.post('/crm/exports', { resource: 'deals' })).status, 403, 'sales cannot export');
    });

    test('failing events retry with backoff, dead-letter, and replay idempotently', async () => {
      const { registerEventHandler } = await import('../src/crm/events');
      let fail = true;
      let runs = 0;
      registerEventHandler('test.flaky', async () => { runs++; if (fail) throw new Error('downstream down'); return 'ok'; });
      await ctx().events.emit('test.flaky', {}, { event_id: 'test.flaky:1' });
      await ctx().events.emit('test.flaky', {}, { event_id: 'test.flaky:1' });
      assert.equal(await ctx().m.CrmSyncEvent.countDocuments({ event_id: 'test.flaky:1' }), 1, 'deduplicated by event id');
      for (let i = 0; i < 6; i++) {
        await ctx().m.CrmSyncEvent.updateOne({ event_id: 'test.flaky:1', status: 'pending' }, { $set: { next_attempt_at: new Date(0) } });
        await ctx().events.drain();
      }
      const dead: any = await ctx().m.CrmSyncEvent.findOne({ event_id: 'test.flaky:1' }).lean();
      assert.equal(dead.status, 'dead');
      assert.equal(runs, 5);
      fail = false;
      const admin = as((await agent('admin')).token);
      assert.equal((await admin.post('/crm/events/test.flaky:1/replay')).status, 200);
      await ctx().events.drain();
      assert.equal(((await ctx().m.CrmSyncEvent.findOne({ event_id: 'test.flaky:1' }).lean()) as any).status, 'done');
      assert.equal((await admin.get('/crm/events?status=dead')).status, 200);
    });

    test('integrations: OAuth state bound to the session, sealed tokens, signed webhooks, safe disconnect', async () => {
      const adminA = await agent('admin');
      const admin = as(adminA.token);
      const made = await admin.post('/crm/integrations', { provider: 'mock', name: 'Dev CRM' });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const id = made.body.integration.integration_id;
      const webhookSecret = made.body.webhook_secret;
      assert.equal((await admin.post('/crm/integrations', { provider: 'salesforce', name: 'x' })).status, 400, 'provider allow-list');
      const { authorize_url } = (await admin.post(`/crm/integrations/${id}/connect`)).body;
      const consent = await call('GET', authorize_url, undefined, { token: adminA.token });
      assert.equal(consent.status, 302);
      const callback = new URL(consent.headers.get('location')!);
      const other = await agent('admin');
      assert.equal((await call('GET', callback.pathname + callback.search, undefined, { token: other.token })).body.code, 'invalid_state', 'state is bound to the session that started it');
      const { authorize_url: url2 } = (await admin.post(`/crm/integrations/${id}/connect`)).body;
      const cb2 = new URL((await call('GET', url2, undefined, { token: adminA.token })).headers.get('location')!);
      const done = await call('GET', cb2.pathname + cb2.search, undefined, { token: adminA.token });
      assert.equal(done.status, 302);
      assert.match(done.headers.get('location')!, /#\/settings\/integrations\?connected=/);
      assert.equal((await call('GET', cb2.pathname + cb2.search, undefined, { token: adminA.token })).body.code, 'invalid_state', 'state is single-use');
      const listed = (await admin.get('/crm/integrations')).body.items.find((x: any) => x.integration_id === id);
      assert.equal(listed.status, 'connected');
      assert.ok(!JSON.stringify(listed).includes('mock_at_'), 'tokens are never returned');
      const stored = await ctx().m.CrmIntegration.findOne({ integration_id: id }).lean() as any;
      assert.ok(!stored.secret_enc.includes('mock_at_'), 'tokens are sealed at rest');

      const sync = await admin.post(`/crm/integrations/${id}/sync`, {}, { 'Idempotency-Key': 'sync-key-0001' });
      assert.equal(sync.status, 202);
      assert.equal((await admin.post(`/crm/integrations/${id}/sync`, {}, { 'Idempotency-Key': 'sync-key-0001' })).body.event_id, sync.body.event_id);
      await ctx().events.drain();
      assert.ok(await ctx().m.CrmExternalLink.countDocuments({ integration_id: id }) > 0);

      const hook = async (body: string, secret = webhookSecret, t = Math.floor(Date.now() / 1000)) => {
        const sig = crypto.createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');
        return call('POST', `/v1/integrations/mock/webhooks/${id}`, undefined, { raw: body, headers: { 'X-Mock-Signature': `t=${t},v1=${sig}` } });
      };
      const payload = JSON.stringify({ id: 'evt_0001', type: 'company.updated', data: { name: 'x' } });
      assert.equal((await hook(payload, 'wrong-secret')).status, 401);
      assert.equal((await hook(payload, webhookSecret, Math.floor(Date.now() / 1000) - 3600)).status, 401, 'stale timestamp (replay window)');
      assert.equal((await call('POST', `/v1/integrations/mock/webhooks/${id}`, undefined, { raw: payload })).status, 401, 'unsigned');
      assert.equal((await hook(payload)).status, 200);
      assert.equal((await hook(payload)).status, 200);
      assert.equal(await ctx().m.CrmSyncEvent.countDocuments({ event_id: { $regex: 'evt_0001$' } }), 1, 'replayed delivery is a no-op');

      await ctx().events.drain();
      await ctx().events.emit('integration.sync', { integration_id: id }, { event_id: 'integration.sync:pending-1', target_id: id });
      const disc = await admin.post(`/crm/integrations/${id}/disconnect`);
      assert.equal(disc.body.jobs_stopped, 1);
      const after2 = await ctx().m.CrmIntegration.findOne({ integration_id: id }).lean() as any;
      assert.equal(after2.secret_enc, '');
      assert.equal(after2.webhook_secret_enc, '');
      assert.equal((await hook(JSON.stringify({ id: 'evt_0002', type: 'x' }))).status, 401, 'disconnected: webhooks refused');
    });

    test('SSRF guard: only https, approved hosts, public addresses', async () => {
      const resolvePublic = async () => ['93.184.216.34'];
      const resolvePrivate = async () => ['10.0.0.5'];
      await assertSafeDestination('https://api.hubapi.com/x', ['hubapi.com'], resolvePublic);
      await assert.rejects(assertSafeDestination('http://api.hubapi.com/x', ['hubapi.com'], resolvePublic), /https_required/);
      await assert.rejects(assertSafeDestination('https://evil.example/x', ['hubapi.com'], resolvePublic), /host_not_allowed/);
      await assert.rejects(assertSafeDestination('https://api.hubapi.com/x', ['hubapi.com'], resolvePrivate), /private_address/);
      await assert.rejects(assertSafeDestination('https://169.254.169.254/latest', ['169.254.169.254'], resolvePublic), /private_address/);
      await assert.rejects(assertSafeDestination('https://user:pw@api.hubapi.com', ['hubapi.com'], resolvePublic), /credentials/);
      await assert.rejects(assertSafeDestination('https://metadata.google.internal/', ['google.internal'], resolvePublic), /blocked_host/);
      for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.1.1', '100.64.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.ok(isPrivateAddress(ip), ip);
      assert.ok(!isPrivateAddress('8.8.8.8'));
    });
  });

  // ───────────── product, engineering, knowledge ─────────────

  describe('product intelligence and engineering', () => {
    test('tickets become insights with evidence; dashboard and clusters aggregate repeated pain', async () => {
      const a = as((await agent('support_agent')).token);
      const s1 = await newStore('prod_1');
      const s2 = await newStore('prod_2');
      const t1 = await ownerMessage(s1.token, 'please add a karigar wise stock report feature');
      const t2 = await ownerMessage(s2.token, 'can you add karigar wise stock report');
      const created = await a.post(`/tickets/${t1.ticket_id}/insight`, { create: { title: 'Karigar-wise stock report' } });
      assert.equal(created.status, 200, JSON.stringify(created.body));
      assert.equal(created.body.insight.type, 'feature');
      const linked = await a.post(`/tickets/${t2.ticket_id}/insight`, { insight_id: created.body.insight.insight_id });
      assert.equal(linked.body.insight.count, 2);
      assert.equal(linked.body.insight.affected_store_ids.length, 2);
      const detail = (await a.get(`/insights/${created.body.insight.insight_id}`)).body;
      assert.equal(detail.tickets.length, 2);
      assert.equal(detail.tickets[0].messages, undefined, 'source tickets show subjects, never the conversation');
      const t3 = await ownerMessage(s1.token, 'scanner not reading barcode labels');
      const t4 = await ownerMessage(s2.token, 'barcode scanner not reading labels');
      const clusters = (await a.get('/insights/clusters')).body.clusters;
      assert.ok(clusters.some((c: any) => c.ticket_ids.includes(t3.ticket_id) && c.ticket_ids.includes(t4.ticket_id) && c.stores === 2));
      const dash = (await a.get('/insights/dashboard')).body;
      assert.ok(dash.feature_asks_by_module.length >= 1);
      assert.ok(dash.categories.some((c: any) => c.category === 'feature_request'));
      const csv = await a.get('/insights/export');
      assert.match(String(csv.body), /Karigar-wise stock report/);
    });

    test('engineering issues collect evidence and cannot be verified until the checklist is done', async () => {
      const dev = as((await agent('developer')).token);
      const store = await newStore('eng_1');
      const t = await ownerMessage(store.token, 'error: bill total wrong after discount');
      const made = await dev.post('/engineering', { title: 'Discount rounding wrong', ticket_ids: [t.ticket_id], reproducible: 'yes', repro_steps: '1. add 3 items 2. apply 7% discount', verification: [{ item: 'Unit test added' }, { item: 'Checked on a pilot store' }], external_links: [{ label: 'PR', url: 'https://github.com/invyox/invento/pull/1' }] });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const issue = made.body.issue;
      assert.deepEqual(issue.impacted_versions, ['2.0.0'], 'versions come from the tickets');
      assert.equal(issue.store_ids[0], store.store_id);
      assert.equal((await dev.patch(`/engineering/${issue.issue_id}`, { version: issue.version, status: 'verified' })).body.code, 'checklist_incomplete');
      const done = await dev.patch(`/engineering/${issue.issue_id}`, { version: issue.version, status: 'verified', verification: [{ item: 'Unit test added', done: true }, { item: 'Checked on a pilot store', done: true }] });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.ok(done.body.issue.verification.every((v: any) => v.done && v.done_by.name));
      assert.equal((await dev.post('/engineering', { title: 'x', external_links: [{ url: 'javascript:alert(1)' }] })).status, 400);
      const ticket = (await as((await agent('support_lead')).token).get(`/tickets/${t.ticket_id}`)).body;
      assert.equal(ticket.engineering_issues[0].issue_id, issue.issue_id);
    });

    test('copilot drafts replies with citations to published KB articles, and explains next steps', async () => {
      const lead = as((await agent('support_lead')).token);
      const art = await lead.post('/kb', { title: 'Fix thermal printer margins', body: 'Open Settings → Print and set the left margin to 2 mm, then print a test bill.\n\nMore detail…', audience: 'owner', status: 'published', module: 'billing', categories: ['hardware'], tags: ['printer', 'margin'] });
      assert.equal(art.status, 201, JSON.stringify(art.body));
      await lead.post('/kb', { title: 'Draft only', body: 'printer margin draft', status: 'draft' });
      const store = await newStore('kb_1');
      const t = await ownerMessage(store.token, 'thermal printer margin is cut off on bills');
      const cp = (await lead.get(`/tickets/${t.ticket_id}/copilot`)).body;
      assert.equal(cp.suggested_replies[0].citations[0].article_id, art.body.article.article_id);
      assert.match(cp.suggested_replies[0].body, /left margin to 2 mm/);
      assert.ok(!JSON.stringify(cp).includes('Draft only'), 'drafts are never suggested');
      assert.ok(cp.next_best_actions.some((x: any) => x.kind === 'reply'));
      assert.ok(cp.next_best_actions.some((x: any) => x.kind === 'printer_test'));
      assert.ok(cp.summary.text.length > 10);
      const help = (await storeCall(store.token, 'GET', '/help?q=margin')).body.articles;
      assert.deepEqual(help.map((h: any) => h.title), ['Fix thermal printer margins'], 'owners see published owner articles only');
      assert.equal((await lead.post(`/tickets/${t.ticket_id}/ai-feedback`, { rating: 'wrong_category', correct_category: 'template_issue' })).status, 201);
    });
  });

  // ───────────── releases ─────────────

  describe('release operations', () => {
    test('staged rollout offers a signed release to eligible stores; pause stops offers; failures are tracked', async () => {
      const dev = as((await agent('developer')).token);
      const store = await newStore('rel_1');
      const pilot = await newStore('rel_pilot');
      const r = await dev.post('/releases', { version: '2.1.0', channel: 'stable', notes: 'Faster billing', download_url: 'https://downloads.invyox.in/invento-2.1.0.zip', sha256: 'a'.repeat(64), rollout: { percent: 0, store_ids: [pilot.store_id] } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal((await dev.post('/releases', { version: '2.2.0', channel: 'stable', download_url: 'http://insecure.example/x.zip' })).status, 400);
      const id = r.body.release.release_id;
      const hb = (s: { token: string }, extra: Record<string, unknown> = {}) => storeCall(s.token, 'POST', '/heartbeat', { app_version: '2.0.0', platform: 'linux-x64', ...extra });
      assert.equal((await hb(pilot)).body.release, null, 'drafts are not offered');
      await dev.post(`/releases/${id}/start`);
      const offer = (await hb(pilot)).body.release;
      assert.equal(offer.payload.version, '2.1.0');
      assert.ok(crypto.verify(null, Buffer.from(canonicalJson(offer.payload)), crypto.createPublicKey(ctx().signer.publicKeyPem), Buffer.from(offer.signature, 'base64')), 'offer is signed by InvyoX');
      assert.equal((await hb(store)).body.release, null, '0 % rollout: only the pilot store');
      const cur = (await dev.get(`/releases/${id}`)).body.release;
      await dev.patch(`/releases/${id}`, { rev: cur.rev, rollout: { percent: 100 } });
      assert.equal((await hb(store)).body.release.payload.version, '2.1.0', '100 %: everyone eligible');
      await dev.post(`/releases/${id}/pause`, { reason: 'crash reports' });
      assert.equal((await hb(store)).body.release, null, 'paused');
      await hb(store, { update: { version: '2.1.0', state: 'failed', error: 'disk full' } });
      const failed = (await dev.get('/releases/failed-updates')).body.failed;
      assert.ok(failed.some((f: any) => f.store_id === store.store_id && f.error === 'disk full'));
      await hb(pilot, { app_version: '2.1.0' });
      const detail = (await dev.get(`/releases/${id}`)).body;
      assert.equal(detail.adoption.stores_on_version, 1);
      assert.equal(detail.adoption.states.installed, 1);
      assert.equal((await dev.post(`/releases/${id}/start`)).status, 409, 'invalid transition');
      const adoption = (await dev.get('/releases/adoption')).body;
      assert.ok(adoption.versions.some((v: any) => v.version === '2.1.0'));
    });

    test('tickets filter by app version; known issues link versions and tickets', async () => {
      const dev = as((await agent('developer')).token);
      const store = await newStore('rel_ki');
      const t = await ownerMessage(store.token, 'app crashes when printing');
      const listed = (await dev.get('/tickets?app_version=2.0.0')).body.tickets;
      assert.ok(listed.some((x: any) => x.ticket_id === t.ticket_id));
      const ki = await dev.post('/known-issues', { title: 'Crash when printing on 2.0.0', versions: ['2.0.0'], ticket_ids: [t.ticket_id], workaround: 'Use PDF print' });
      assert.equal(ki.status, 201, JSON.stringify(ki.body));
      const detail = (await dev.get(`/tickets/${t.ticket_id}`)).body;
      assert.ok(detail.known_issues.some((k: any) => k.known_issue_id === ki.body.known_issue.known_issue_id));
      const storePage = (await dev.get(`/stores/${store.store_id}`)).body;
      assert.ok(storePage.known_issues.length >= 1, 'store page shows known issues for its version');
    });
  });

  // ───────────── operations ─────────────

  describe('operations', () => {
    test('metrics, alerts and command analytics are available to ops roles only', async () => {
      const dev = as((await agent('developer')).token);
      const m = (await dev.get('/ops/metrics')).body;
      assert.ok(m.routes.some((r: any) => r.route === 'GET /v1/console/tickets/:id' || r.route.startsWith('GET /v1/console')));
      assert.ok(!m.routes.some((r: any) => /tk_[a-f0-9]{8}/.test(r.route)), 'routes are patterns, not raw ids');
      const alerts = (await dev.get('/ops/alerts')).body;
      assert.ok(Array.isArray(alerts.rules) && alerts.rules.some((r: any) => r.rule === 'sla_breaches'));
      assert.equal((await dev.get('/ops/command-failures')).status, 200);
      assert.equal((await as((await agent('sales')).token).get('/ops/metrics')).status, 403);
    });

    test('CRM can be switched off without losing data', async () => {
      const lead = as((await agent('support_lead')).token);
      ctx().features.crm = false;
      try {
        const r = await lead.get('/crm/accounts');
        assert.equal(r.status, 503);
        assert.equal(r.body.code, 'feature_disabled');
        const store = await newStore('crm_off');
        assert.ok(store.store_id, 'activation still works');
        assert.ok(await ownerMessage(store.token, 'support still works'), 'support messaging still works');
      } finally {
        ctx().features.crm = true;
      }
      assert.equal((await lead.get('/crm/accounts')).status, 200);
    });
  });
});
