import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import mongoose from 'mongoose';
import { startMongo, mongodAvailable, TestMongo } from '../../test-support/mongod';
import '../src/config/db'; // same mongoose JSON settings as production (exposes `id`)
import Settings from '../src/models/Settings';
import User from '../src/models/User';
import { signToken } from '../src/middleware/auth';
import { invalidateSettings, getSettings } from '../src/utils/settings';
import { supportPreferencesOf } from '../src/utils/storeConfig';
import supportRoutes from '../src/routes/support';
import { CommandEnvelope, canonicalJson } from '../src/support/protocol';
import { AuditEvent, ConnectorState, Outbox, RemoteCommand, SupportSession } from '../src/support/models';
import { decideCommand, receiveCommand, registerHandler, rollback } from '../src/support/commands';
import { configureConnector, getState, sendSupportMessage } from '../src/support/connector';
import { recordError, redact } from '../src/support/diagnostics';
import { evaluate, licenceGate, resetLicenceCache } from '../src/support/licence';
import { LICENCE_KIND } from '../src/support/protocol';

const skip = !mongodAvailable() && 'mongod not installed';

const cloudKeys = crypto.generateKeyPairSync('ed25519');
const CLOUD_PUBLIC = cloudKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const STORE_ID = 'st_test';
const trust = { cloudPublicKey: CLOUD_PUBLIC, storeId: STORE_ID };
const owner = { kind: 'owner' as const, id: 'u1', name: 'Owner' };

const sign = (env: CommandEnvelope, key = cloudKeys.privateKey) => crypto.sign(null, Buffer.from(canonicalJson(env)), key).toString('base64');

const envelope = (over: Partial<CommandEnvelope> = {}): CommandEnvelope => ({
  v: 1,
  command_id: `cmd_${crypto.randomUUID()}`,
  store_id: STORE_ID,
  session_id: 'ss_1',
  type: 'support_preferences.update',
  payload: { contact_channel: 'whatsapp' },
  issued_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 600_000).toISOString(),
  issued_by: { id: 'ag_1', name: 'Asha (InvyoX)' },
  ticket_id: 'tk_1',
  reason: 'Owner asked to be contacted on WhatsApp',
  ...over,
});

const deliver = (env: CommandEnvelope, signature = sign(env)) => receiveCommand({ envelope: env, signature }, trust);

const openSession = (scopes: string[], over: Record<string, unknown> = {}) => SupportSession.create({
  session_id: 'ss_1', code_hash: 'x'.repeat(64), scopes, started_by: owner, expires_at: new Date(Date.now() + 1_800_000), status: 'active', ...over,
});

const prefs = async () => { invalidateSettings(); return supportPreferencesOf(await getSettings()); };

let mongo: TestMongo;

describe('store support connector', { skip }, () => {
  before(async () => {
    mongo = await startMongo();
    await mongoose.connect(mongo.uri('invento_support_test'));
  });

  after(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await Promise.all([Settings, User, SupportSession, RemoteCommand, AuditEvent, Outbox, ConnectorState].map(M => (M as any).deleteMany({})));
    await Settings.create({
      key: 'store', setup_completed: true, business_name: 'Shree Test Jewellers', city: 'Surat', state: 'Gujarat',
      gstin: '24ABCDE1234F1Z5', bank_account_number: '50100123456789', invoice_footer: 'Thank you Priya Sharma',
    });
    invalidateSettings();
    configureConnector({ cloudUrl: '' });
  });

  describe('remote commands', () => {
    test('a signed, in-scope command runs once, is audited with old/new values and reported back', async () => {
      await openSession(['config.update']);
      const env = envelope();
      const outcome = await deliver(env);
      assert.equal(outcome.status, 'succeeded', JSON.stringify(outcome));
      assert.equal((await prefs()).contact_channel, 'whatsapp');

      const events = await AuditEvent.find({ command_id: env.command_id });
      assert.equal(events.length, 1);
      const ev = events[0];
      assert.equal(ev.actor.kind, 'support');
      assert.equal(ev.actor.name, 'Asha (InvyoX)');
      assert.equal(ev.ticket_id, 'tk_1');
      assert.equal(ev.reason, env.reason);
      assert.equal(ev.old_value.contact_channel, 'in_app');
      assert.equal(ev.new_value.contact_channel, 'whatsapp');
      assert.equal(ev.approval_source, 'session_scope');
      assert.equal(ev.rollback_available, true);

      const results = await Outbox.find({ kind: 'command.result' });
      assert.equal(results.length, 1);
      assert.equal(results[0].payload.status, 'succeeded');

      // Redelivery (lost reply) returns the same outcome without running it again
      const again = await deliver(env);
      assert.equal(again.status, 'succeeded');
      assert.equal(await AuditEvent.countDocuments({ command_id: env.command_id, action: env.type }), 1);
    });

    test('tampered, foreign-signed or unsigned commands are refused and never applied', async () => {
      await openSession(['config.update']);
      const env = envelope();
      const tampered = { ...env, payload: { contact_channel: 'phone' } };
      assert.equal((await deliver(tampered, sign(env))).failure?.code, 'bad_signature');
      const attacker = crypto.generateKeyPairSync('ed25519').privateKey;
      assert.equal((await deliver(env, sign(env, attacker))).failure?.code, 'bad_signature');
      assert.equal((await deliver(env, '')).failure?.code, 'bad_signature');
      assert.equal((await prefs()).contact_channel, 'in_app');
      assert.equal(await RemoteCommand.countDocuments(), 0, 'a forged id never blocks the real command');
      assert.equal(await AuditEvent.countDocuments({ action: 'command.refused' }), 3);
      // The genuine command still runs afterwards
      assert.equal((await deliver(env)).status, 'succeeded');
    });

    test('commands for another store, expired or of an unknown type are refused', async () => {
      await openSession(['config.update']);
      assert.equal((await deliver(envelope({ store_id: 'st_other' }))).failure?.code, 'wrong_store');
      assert.equal((await deliver(envelope({ expires_at: new Date(Date.now() - 1000).toISOString() }))).failure?.code, 'expired');
      assert.equal((await deliver(envelope({ type: 'backup.restore' as any }))).failure?.code, 'unsupported_command');
      assert.equal((await deliver(envelope({ payload: { contact_channel: 'carrier pigeon' } }))).failure?.code, 'invalid_payload');
      assert.equal((await deliver(envelope({ payload: { business_name: 'Hacked' } }))).failure?.code, 'invalid_payload');
      assert.equal((await prefs()).contact_channel, 'in_app');
      const reported = await Outbox.find({ kind: 'command.result' });
      assert.equal(reported.length, 5);
      assert.ok(reported.every(r => r.payload.status === 'rejected'));
    });

    test('the store enforces scope itself, even for a validly signed command', async () => {
      await openSession(['diagnostics']);
      const outcome = await deliver(envelope());
      assert.equal(outcome.failure?.code, 'out_of_scope');
      assert.equal((await prefs()).contact_channel, 'in_app');
    });

    test('revoked, expired, ended or unknown sessions cannot run commands', async () => {
      for (const over of [{ status: 'revoked' }, { status: 'ended' }, { expires_at: new Date(Date.now() - 1000) }]) {
        await SupportSession.deleteMany({});
        await openSession(['config.update'], over);
        assert.equal((await deliver(envelope())).failure?.code, 'session_inactive', JSON.stringify(over));
      }
      await SupportSession.deleteMany({});
      assert.equal((await deliver(envelope())).failure?.code, 'session_inactive');
      assert.equal((await prefs()).contact_channel, 'in_app');
    });

    test('sensitive commands wait for the owner, who can approve or reject', async () => {
      let value = 'before';
      registerHandler({
        type: 'test.sensitive', label: 'Sensitive test', scope: 'config.update', sensitive: true, target: 'test.value',
        async validate(p: any) { return { value: String(p?.value), errors: p?.value ? [] : ['value required'] }; },
        async read() { return value; },
        async apply(v: string) { value = v; },
      });
      await openSession(['config.update']);

      const env = envelope({ type: 'test.sensitive' as any, payload: { value: 'after' } });
      assert.equal((await deliver(env)).status, 'awaiting_approval');
      assert.equal(value, 'before', 'nothing happens until the owner approves');
      const approved = await decideCommand(env.command_id, true, owner);
      assert.equal(approved.status, 'succeeded');
      assert.equal(value, 'after');
      const ev = await AuditEvent.findOne({ command_id: env.command_id, action: 'test.sensitive' });
      assert.equal(ev!.approval_source, 'owner_command_approval');

      const env2 = envelope({ type: 'test.sensitive' as any, payload: { value: 'nope' } });
      await deliver(env2);
      assert.equal((await decideCommand(env2.command_id, false, owner)).failure?.code, 'rejected_by_owner');
      assert.equal(value, 'after');
      await assert.rejects(decideCommand(env2.command_id, true, owner), /No command waiting/);

      const env3 = envelope({ type: 'test.sensitive' as any, payload: { value: 'late' } });
      await deliver(env3);
      await SupportSession.updateOne({ session_id: 'ss_1' }, { $set: { status: 'revoked' } });
      assert.equal((await decideCommand(env3.command_id, true, owner)).failure?.code, 'session_inactive');
      assert.equal(value, 'after');
    });

    test('rollback restores the old value, once, and only for the latest change', async () => {
      await openSession(['config.update']);
      await deliver(envelope({ payload: { contact_channel: 'phone' } }));
      await deliver(envelope({ payload: { contact_channel: 'email' } }));
      const [latest, older] = await AuditEvent.find({ action: 'support_preferences.update' }).sort({ createdAt: -1, _id: -1 });
      await assert.rejects(rollback(String(older._id), owner), /later change/);
      const undo = await rollback(String(latest._id), owner);
      assert.equal(undo.actor.kind, 'owner');
      assert.equal((await prefs()).contact_channel, 'phone');
      await assert.rejects(rollback(String(latest._id), owner), /already rolled back/);
      await rollback(String(older._id), owner);
      assert.equal((await prefs()).contact_channel, 'in_app');
    });
  });

  describe('diagnostics', () => {
    test('redaction strips personal and secret values from free text', () => {
      const out = redact([
        'E11000 duplicate key error collection: invento.customers index: phone_1 dup key: { phone: "9876543210" }',
        'mail priya.sharma@gmail.com phone 98765 43210 aadhaar 1234 5678 9012',
        'GSTIN 24ABCDE1234F1Z5 PAN ABCDE1234F IFSC HDFC0001234',
        'jwt eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjEifQ.c2lnbmF0dXJl password=hunter2 api_key: sk-123',
        'mongodb://admin:s3cret@db.example:27017/invento',
      ].join(' | '));
      for (const leak of ['9876543210', 'priya.sharma', '98765 43210', '1234 5678 9012', '24ABCDE1234F1Z5', 'ABCDE1234F', 'HDFC0001234', 'eyJhbGci', 'hunter2', 'sk-123', 's3cret']) {
        assert.ok(!out.includes(leak), `leaked ${leak}: ${out}`);
      }
      assert.ok(out.includes('[email]') && out.includes('[gstin]') && out.includes('[token]'));
      assert.ok(redact('x'.repeat(1000)).length <= 300);
    });

    test('a diagnostics command returns a redacted report with no business data, recorded for the owner', async () => {
      await openSession(['diagnostics']);
      recordError('Billing failed for customer meera@aurum.test (9123456780)');
      const env = envelope({ type: 'diagnostics.request' as any, payload: {} });
      const outcome = await deliver(env);
      assert.equal(outcome.status, 'succeeded', JSON.stringify(outcome));
      const bundle = outcome.result!.bundle as any;
      for (const section of ['app', 'database', 'modules', 'print_profile', 'connector', 'recent_errors', 'failed_commands']) assert.ok(section in bundle, section);
      assert.equal(bundle.database.state, 'connected');
      assert.equal(bundle.modules.business_type, 'jewellery');
      const text = JSON.stringify(bundle);
      for (const leak of ['Shree Test Jewellers', '24ABCDE1234F1Z5', '50100123456789', 'Priya Sharma', 'meera@aurum.test', '9123456780']) {
        assert.ok(!text.includes(leak), `report leaked ${leak}`);
      }
      assert.ok(bundle.recent_errors.some((e: any) => e.message.includes('[email]')));

      const ev = await AuditEvent.findOne({ command_id: env.command_id, action: 'diagnostics.request' });
      assert.deepEqual(ev!.new_value, bundle, 'the owner can see exactly what was shared');
      assert.equal(ev!.rollback_available, false);
      await assert.rejects(rollback(String(ev!._id), owner), /cannot be rolled back/);
      assert.equal((await Outbox.findOne({ 'payload.command_id': env.command_id }))!.payload.result.bundle.app.node, process.version);
    });

    test('diagnostics need the diagnostics scope and only accept known sections', async () => {
      await openSession(['config.update']);
      assert.equal((await deliver(envelope({ type: 'diagnostics.request' as any, payload: {} }))).failure?.code, 'out_of_scope');
      await SupportSession.deleteMany({});
      await openSession(['diagnostics']);
      assert.equal((await deliver(envelope({ type: 'diagnostics.request' as any, payload: { sections: ['customers'] } }))).failure?.code, 'invalid_payload');
      assert.equal((await deliver(envelope({ type: 'diagnostics.request' as any, payload: { dump: true } }))).failure?.code, 'invalid_payload');
      const some = await deliver(envelope({ type: 'diagnostics.request' as any, payload: { sections: ['app'] } }));
      assert.deepEqual(Object.keys(some.result!.bundle as object).sort(), ['app', 'generated_at']);
      assert.equal((await deliver(envelope({ payload: { language: 'hi' } }))).failure?.code, 'out_of_scope', 'diagnostics scope cannot change settings');
    });
  });

  describe('licence & suspension', () => {
    const licence = (over: Record<string, unknown> = {}, key = cloudKeys.privateKey) => {
      const payload = { kind: LICENCE_KIND, v: 1, store_id: STORE_ID, plan: 'pro', status: 'active', issued_at: new Date().toISOString(), valid_until: new Date(Date.now() + 30 * 86_400_000).toISOString(), ...over };
      return { payload, signature: crypto.sign(null, Buffer.from(canonicalJson(payload)), key).toString('base64') };
    };
    const state = (over: Record<string, unknown> = {}) => ({
      store_id: STORE_ID, cloud_public_key: CLOUD_PUBLIC, status: 'active', licence_required: true, licence: licence(), disabled_reason: '', ...over,
    }) as any;

    test('each rule decides correctly', () => {
      assert.equal(evaluate(state()).suspended, false);
      assert.equal(evaluate(null).reason, 'not_activated', 'strict by default: no Software ID claimed, no use');
      assert.equal(evaluate(state({ licence_required: false, licence: undefined })).reason, 'licence_invalid', 'strict even before the latch');
      process.env.INVYOX_LICENCE_REQUIRED = 'false';   // development switch only
      try {
        assert.equal(evaluate(null).suspended, false);
        assert.equal(evaluate(state({ licence_required: false, licence: undefined })).suspended, false);
      } finally { delete process.env.INVYOX_LICENCE_REQUIRED; }

      const disabled = evaluate(state({ status: 'disabled', licence_required: false, disabled_reason: 'Licence fee unpaid' }));
      assert.equal(disabled.reason, 'disabled', 'a disable from InvyoX always applies');
      assert.match(disabled.message, /Licence fee unpaid/);
      assert.equal(evaluate(state({ status: 'offline' })).suspended, false, 'offline with a valid lease keeps working');

      assert.equal(evaluate(state({ licence: licence({ valid_until: new Date(Date.now() - 1000).toISOString() }) })).reason, 'licence_expired');
      const forged = licence();
      forged.payload.valid_until = new Date(Date.now() + 999 * 86_400_000).toISOString();
      assert.equal(evaluate(state({ licence: forged })).reason, 'licence_invalid', 'editing the lease breaks the signature');
      assert.equal(evaluate(state({ licence: licence({}, crypto.generateKeyPairSync('ed25519').privateKey) })).reason, 'licence_invalid');
      assert.equal(evaluate(state({ licence: licence({ store_id: 'st_other' }) })).reason, 'licence_invalid', "another store's licence");
      assert.equal(evaluate(state({ licence: undefined })).reason, 'licence_invalid');
      assert.equal(evaluate(state({ clock_high_water: new Date(Date.now() + 3 * 86_400_000) })).reason, 'clock', 'clock set back');

    });

    test("the owner's choices are enforced: switched-off diagnostics / add-ons are refused and can't be granted", async () => {
      await Settings.updateOne({ key: 'store' }, { $set: { consents: { cloud_connection: true, licence_terms: true, diagnostics: false, addons: true } } });
      invalidateSettings();
      await openSession(['diagnostics', 'config.update']);
      const refused = await deliver(envelope({ type: 'diagnostics.request' as any, payload: {} }));
      assert.equal(refused.failure?.code, 'out_of_scope');
      assert.match(refused.failure!.message, /switched off/);
      assert.equal((await deliver(envelope())).status, 'succeeded', 'other approved scopes still work');
    });

    test('the gate blocks the ERP but leaves sign-in and Support open', async () => {
      const app = express();
      app.use('/api', licenceGate);
      for (const p of ['/api/inventory', '/api/billing/invoices', '/api/settings', '/api/auth/login', '/api/support/status', '/api/settings/public', '/api/health']) {
        app.all(p, (_req, res) => { res.json({ ok: true }); });
      }
      const server = app.listen(0);
      const base = `http://127.0.0.1:${(server.address() as any).port}`;
      try {
        await ConnectorState.create({ ...state({ status: 'disabled', disabled_reason: 'Unpaid' }), key: 'connector', install_id: 'i', device_id: 'd', device_private_key: 'x', device_public_key: 'y' });
        resetLicenceCache();
        const blocked = await fetch(`${base}/api/inventory`);
        assert.equal(blocked.status, 423);
        const body: any = await blocked.json();
        assert.equal(body.code, 'store_suspended');
        assert.match(body.error, /Unpaid/);
        assert.equal((await fetch(`${base}/api/billing/invoices`, { method: 'POST' })).status, 423);
        assert.equal((await fetch(`${base}/api/settings`, { method: 'PUT' })).status, 423, 'settings cannot be changed');
        for (const open of ['/api/settings', '/api/auth/login', '/api/support/status', '/api/settings/public', '/api/health']) {
          assert.equal((await fetch(base + open)).status, 200, open);
        }
        assert.equal((await ConnectorState.findOne({ key: 'connector' }))!.suspended, true, 'recorded for the AI service');

        await ConnectorState.updateOne({ key: 'connector' }, { $set: { status: 'active' } });
        resetLicenceCache();
        assert.equal((await fetch(`${base}/api/inventory`)).status, 200);
      } finally {
        server.close();
        resetLicenceCache();
      }
    });
  });

  describe('connector state & offline behaviour', () => {
    test('identity is stable and secrets are sealed at rest', async () => {
      const a = await getState();
      const b = await getState();
      assert.equal(a.install_id, b.install_id);
      assert.equal(a.device_id, b.device_id);
      const raw = await mongoose.connection.collection('support_connector').findOne({});
      assert.ok(!String(raw!.device_private_key).includes('PRIVATE KEY'));
      assert.match(String(raw!.device_private_key), /^v1:/);
    });

    test('support messages are queued when InvyoX Cloud is unreachable', async () => {
      configureConnector({ cloudUrl: 'http://127.0.0.1:9', timeoutMs: 500 });
      const out = await sendSupportMessage({ id: 'u1', full_name: 'Owner', role: 'admin' }, { body: 'Scanner not working', page: '/billing' });
      assert.equal(out.queued, true);
      const item = await Outbox.findOne({ kind: 'ticket.message' });
      assert.equal(item!.payload.body, 'Scanner not working');
      assert.equal(item!.payload.context.business_type, 'jewellery');
      assert.equal(item!.payload.context.page, '/billing');
      assert.equal(item!.status, 'pending');
    });
  });

  describe('owner API', () => {
    let server: http.Server;
    let base = '';
    const tokens: Record<string, string> = {};

    before(() => {
      const app = express();
      app.use(express.json());
      app.use('/api/support', supportRoutes);
      server = app.listen(0);
      base = `http://127.0.0.1:${(server.address() as any).port}/api/support`;
    });
    after(() => server.close());

    beforeEach(async () => {
      for (const role of ['admin', 'manager', 'salesperson'] as const) {
        const u = await User.create({ employee_id: role, full_name: `${role} user`, email: `${role}@store.test`, password_hash: 'x', role });
        tokens[role] = signToken(u);
      }
    });

    const call = async (role: string, method: string, path: string, body?: unknown) => {
      const res = await fetch(base + path, {
        method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[role]}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) as any };
    };

    test('only the owner can manage sessions, approvals and rollback', async () => {
      assert.equal((await call('manager', 'POST', '/sessions', { scopes: ['diagnostics'] })).status, 403);
      assert.equal((await call('manager', 'GET', '/audit')).status, 403);
      assert.equal((await call('manager', 'PUT', '/preferences', { language: 'hi' })).status, 403);
      assert.equal((await call('salesperson', 'GET', '/tickets')).status, 403);
      assert.equal((await call('manager', 'GET', '/status')).status, 200);
      assert.equal((await fetch(`${base}/status`)).status, 401);
    });

    test('starting a session needs InvyoX Cloud and valid scopes', async () => {
      assert.equal((await call('admin', 'POST', '/sessions', { scopes: ['root'] })).status, 400);
      assert.equal((await call('admin', 'POST', '/sessions', { scopes: ['diagnostics'], duration_minutes: 1000 })).status, 400);
      const offline = await call('admin', 'POST', '/sessions', { scopes: ['diagnostics'] });
      assert.equal(offline.status, 503);
      assert.equal(await SupportSession.countDocuments(), 0);
    });

    test('owner preference changes are validated, audited and reversible', async () => {
      assert.equal((await call('admin', 'PUT', '/preferences', { contact_channel: 'fax' })).status, 400);
      const r = await call('admin', 'PUT', '/preferences', { contact_channel: 'phone', language: 'gu' });
      assert.equal(r.status, 200);
      assert.equal(r.body.preferences.language, 'gu');
      const audit = await call('admin', 'GET', '/audit');
      const ev = audit.body.events[0];
      assert.equal(ev.actor.kind, 'owner');
      assert.equal(ev.approval_source, 'owner');
      assert.equal((await call('admin', 'POST', `/audit/${ev.id}/rollback`)).status, 200);
      assert.equal((await prefs()).language, 'en');
    });

    test('revoking a session takes effect locally at once', async () => {
      await openSession(['config.update']);
      const r = await call('admin', 'POST', '/sessions/ss_1/revoke');
      assert.equal(r.status, 200);
      assert.equal(r.body.session.status, 'revoked');
      assert.equal((await deliver(envelope())).failure?.code, 'session_inactive');
      assert.equal(await Outbox.countDocuments({ kind: 'session.revoke' }), 1, 'cloud is told when back online');
    });
  });
});
