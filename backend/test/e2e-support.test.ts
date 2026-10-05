/**
 * First milestone, end to end, over real HTTP with two separate databases:
 * store registration → heartbeat → support chat creates ticket → console lists store and ticket →
 * owner-approved support session → one harmless remote command → audit log → rollback,
 * plus credential rotation, store disable and a wrong pinned key.
 */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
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
import pluginRoutes from '../src/routes/plugins';
import settingsRoutes from '../src/routes/settings';
import { configureConnector, heartbeat, getState } from '../src/support/connector';
import { licenceGate, resetLicenceCache } from '../src/support/licence';
import { AuditEvent, Outbox, RemoteCommand, SupportSession } from '../src/support/models';
// The cloud is a separate deployable; tests import it directly to run both sides in one process.
import { createCloudApp } from '../../cloud/src/app';

const skip = !mongodAvailable() && 'mongod not installed';
const cloudMongoose: typeof mongoose = require('../../cloud/node_modules/mongoose');
const bcrypt = require('../../cloud/node_modules/bcryptjs');

let mongo: TestMongo;
let cloudConn: any;
let cloudServer: http.Server;
let storeServer: http.Server;
let cloudBase = '';
let storeBase = '';
let ownerToken = '';
let agentToken = '';
let adminToken = '';
let cloud: Awaited<ReturnType<typeof createCloudApp>>['ctx'];

const json = async (url: string, method = 'GET', body?: unknown, token?: string) => {
  const res = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as any };
};
const owner = (method: string, p: string, body?: unknown) => json(`${storeBase}${p}`, method, body, ownerToken);
const erp = async () => { resetLicenceCache(); return (await json(`${storeBase.replace('/support', '')}/inventory`, 'GET', undefined, ownerToken)).status; };
const console_ = (method: string, p: string, body?: unknown, token = agentToken) => json(`${cloudBase}/v1/console${p}`, method, body, token);
const prefs = async () => { invalidateSettings(); return supportPreferencesOf(await getSettings()); };

describe('InvyoX support — first milestone end to end', { skip }, () => {
  before(async () => {
    mongo = await startMongo();
    await mongoose.connect(mongo.uri('invento_store_e2e'));
    cloudConn = await cloudMongoose.createConnection(mongo.uri('invyox_cloud_e2e')).asPromise();
    const built = await createCloudApp({ conn: cloudConn, jwtSecret: 'e2e', heartbeatIntervalS: 60, activePollS: 2, requireSoftwareId: false, workers: false });
    cloud = built.ctx;
    cloudServer = built.app.listen(0);
    cloudBase = `http://127.0.0.1:${(cloudServer.address() as any).port}`;

    const hash = await bcrypt.hash('correct horse battery', 4);
    await cloud.m.ConsoleAgent.create([
      { email: 'asha@invyox.test', name: 'Asha', role: 'agent', password_hash: hash },
      { email: 'root@invyox.test', name: 'Root', role: 'admin', password_hash: hash },
    ]);
    agentToken = (await json(`${cloudBase}/v1/console/login`, 'POST', { email: 'asha@invyox.test', password: 'correct horse battery', client: 'api' })).body.token;
    adminToken = (await json(`${cloudBase}/v1/console/login`, 'POST', { email: 'root@invyox.test', password: 'correct horse battery', client: 'api' })).body.token;

    await Settings.create({ key: 'store', setup_completed: true, business_name: 'Shree Gopal Jewellers', city: 'Burhanpur', state: 'Madhya Pradesh' });
    const admin = await User.create({ employee_id: 'EMP-001', full_name: 'Gopal Soni', email: 'owner@store.test', password_hash: 'x', role: 'admin' });
    ownerToken = signToken(admin);
    const app = express();
    app.use(express.json());
    app.use('/api', licenceGate);
    app.use('/api/support', supportRoutes);
    app.use('/api/plugins', pluginRoutes);
    app.use('/api/settings', settingsRoutes);
    app.get('/api/inventory', (_req, res) => { res.json({ items: [] }); });   // stands in for the ERP
    storeServer = app.listen(0);
    storeBase = `http://127.0.0.1:${(storeServer.address() as any).port}/api/support`;

    // Pin the cloud's command key the way production does (INVYOX_CLOUD_PUBLIC_KEY)
    const meta = await json(`${cloudBase}/v1/meta`);
    configureConnector({ cloudUrl: cloudBase, pinnedPublicKey: meta.body.cloud_public_key, timeoutMs: 3000 });
  });

  after(async () => {
    storeServer?.close();
    cloudServer?.close();
    await mongoose.disconnect();
    await cloudConn?.close();
    await mongo?.stop();
  });

  let storeId = '';

  test('1. store registers and heartbeats; console lists it online with health', async () => {
    const hb = await heartbeat();
    assert.equal(hb.ok, true, hb.error);
    const st = await getState();
    assert.match(st.store_id, /^st_/);
    assert.match(st.software_id, /^IX\d{5}$/, 'the store knows its Software ID');
    storeId = st.store_id;
    assert.equal((await console_('GET', `/stores/${st.software_id}`)).body.store.store_id, storeId, 'support finds it by Software ID');

    const status = await owner('GET', '/status');
    assert.equal(status.body.connector.status, 'active');
    assert.equal(status.body.connector.online, true);
    assert.equal(status.body.connector.cloud_key_pinned_by_config, true);
    assert.equal(status.body.connector.software_id, st.software_id, 'shown to the owner');

    const stores = await console_('GET', '/stores');
    const listed = stores.body.stores.find((x: any) => x.store_id === storeId);
    assert.ok(listed, 'console lists the store');
    assert.equal(listed.online, true);
    assert.equal(listed.business_name, 'Shree Gopal Jewellers');
    assert.equal(listed.health.database, 'connected');
    const detail = await console_('GET', `/stores/${storeId}`);
    assert.equal(detail.body.devices.length, 1);
    assert.equal(detail.body.devices[0].device_id, st.device_id);
  });

  let ticketId = '';

  test('2. owner support chat creates a structured ticket the console can filter and answer', async () => {
    const sent = await owner('POST', '/tickets/messages', { body: 'Please change how support contacts me — WhatsApp is better', page: '/settings' });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.equal(sent.body.queued, false);
    ticketId = sent.body.ticket.ticket_id;
    assert.equal(sent.body.ticket.category, 'configuration_change');
    assert.equal(sent.body.ticket.messages[1].author.kind, 'ai');

    const list = await console_('GET', '/tickets?category=configuration_change&business_type=jewellery');
    assert.ok(list.body.tickets.some((t: any) => t.ticket_id === ticketId));
    await console_('POST', `/tickets/${ticketId}/reply`, { body: 'Sure — please start a Support Session with "Change store configuration".' });

    const mine = await owner('GET', '/tickets');
    assert.equal(mine.body.offline, false);
    const t = mine.body.tickets.find((x: any) => x.ticket_id === ticketId);
    assert.equal(t.status, 'waiting_on_owner', 'an agent reply waits on the owner by default');
    assert.equal(t.messages.at(-1).author.name, 'Asha');
  });

  let sessionId = '';

  test('3. owner starts a scoped session; support joins with the one-time code', async () => {
    const started = await owner('POST', '/sessions', { scopes: ['diagnostics', 'config.update'], duration_minutes: 30, reason: 'Change contact preference' });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const { code, session } = started.body;
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    sessionId = session.session_id;
    const local = await SupportSession.findOne({ session_id: sessionId }).lean();
    assert.ok(!JSON.stringify(local).includes(code.replace('-', '')), 'the code itself is never stored');

    const joined = await console_('POST', '/sessions/redeem', { code });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.store.store_id, storeId);
    assert.equal((await console_('POST', '/sessions/redeem', { code })).status, 404, 'single use');

    await heartbeat();
    const sessions = await owner('GET', '/sessions');
    const s = sessions.body.sessions.find((x: any) => x.session_id === sessionId);
    assert.equal(s.status, 'active');
    assert.equal(s.agent_name, 'Asha');
  });

  let commandId = '';

  test('4. a signed remote command changes the support preference, with audit on both sides', async () => {
    assert.equal((await prefs()).contact_channel, 'in_app');
    const issued = await console_('POST', '/commands', {
      session_id: sessionId, type: 'support_preferences.update', payload: { contact_channel: 'whatsapp', contact_hours: 'evening' },
      ticket_id: ticketId, reason: 'Owner asked for WhatsApp in the evening (ticket)',
    });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    commandId = issued.body.command.command_id;

    const hb = await heartbeat();
    assert.equal(hb.ok, true);
    assert.equal(hb.next_s, 2, 'fast polling while support is connected');
    const p = await prefs();
    assert.equal(p.contact_channel, 'whatsapp');
    assert.equal(p.contact_hours, 'evening');

    const local = await RemoteCommand.findOne({ command_id: commandId });
    assert.equal(local!.status, 'succeeded');
    const audit = (await owner('GET', '/audit')).body.events.find((e: any) => e.command_id === commandId && e.action === 'support_preferences.update');
    assert.equal(audit.actor.name, 'Asha');
    assert.equal(audit.ticket_id, ticketId);
    assert.equal(audit.old_value.contact_channel, 'in_app');
    assert.equal(audit.new_value.contact_channel, 'whatsapp');
    assert.equal(audit.approval_source, 'session_scope');

    assert.equal(await Outbox.countDocuments(), 0, 'result delivered');
    const cloudCmd = (await console_('GET', `/commands/${commandId}`)).body.command;
    assert.equal(cloudCmd.status, 'succeeded');
    assert.deepEqual(cloudCmd.result.changed.sort(), ['contact_channel', 'contact_hours']);
    const cloudAudit = (await console_('GET', `/audit?store_id=${storeId}`)).body.events.map((e: any) => e.action);
    for (const a of ['store.registered', 'ticket.opened', 'session.opened', 'session.redeemed', 'command.issued', 'command.succeeded']) {
      assert.ok(cloudAudit.includes(a), `cloud audit has ${a}`);
    }
  });

  test('5. owner can roll the change back; revoking stops support at once', async () => {
    const audit = (await owner('GET', '/audit')).body.events.find((e: any) => e.command_id === commandId && e.action === 'support_preferences.update');
    assert.equal((await owner('POST', `/audit/${audit.id}/rollback`)).status, 200);
    assert.equal((await prefs()).contact_channel, 'in_app');

    assert.equal((await owner('POST', `/sessions/${sessionId}/revoke`)).status, 200);
    await heartbeat();
    const again = await console_('POST', '/commands', { session_id: sessionId, type: 'support_preferences.update', payload: { language: 'hi' }, reason: 'x' });
    assert.equal(again.status, 409, 'cloud knows the session was revoked');
    assert.equal((await prefs()).language, 'en');
  });

  test('6. credential rotation is transparent; a disabled store keeps working locally', async () => {
    assert.equal((await console_('POST', `/stores/${storeId}/rotate-credentials`, {}, adminToken)).status, 200);
    const hb = await heartbeat();
    assert.equal(hb.ok, true, 're-registered with the device key');
    assert.equal((await getState()).store_id, storeId, 'same store id');

    assert.equal(await erp(), 200, 'licensed store works');
    assert.ok((await getState()).licence_required, 'holding a licence turns enforcement on');
    await console_('POST', `/stores/${storeId}/disable`, { reason: 'Licence fee unpaid' }, adminToken);
    const off = await heartbeat();
    assert.equal(off.ok, false);
    assert.equal((await getState()).status, 'disabled');
    assert.equal(await erp(), 423, 'disabled store cannot use the software');
    const status = await owner('GET', '/status');
    assert.equal(status.status, 200, 'Support stays reachable');
    const plea = await owner('POST', '/tickets/messages', { body: 'We have paid — please restore our store' });
    assert.equal(plea.status, 201, 'a disabled store can still message InvyoX support');
    assert.equal(plea.body.queued, false);
    assert.equal((await owner('GET', '/tickets')).body.offline, false, 'and read the replies');
    assert.equal(status.body.connector.licence.suspended, true);
    assert.match(status.body.connector.licence.message, /Licence fee unpaid/);

    // Going offline must not unlock it
    configureConnector({ cloudUrl: 'http://127.0.0.1:9', timeoutMs: 500 });
    await heartbeat();
    assert.equal((await getState()).status, 'disabled');
    assert.equal(await erp(), 423);
    const meta = await json(`${cloudBase}/v1/meta`);
    configureConnector({ cloudUrl: cloudBase, pinnedPublicKey: meta.body.cloud_public_key, timeoutMs: 3000 });

    await console_('POST', `/stores/${storeId}/enable`, {}, adminToken);
    assert.equal((await heartbeat()).ok, true);
    assert.equal(await erp(), 200, 're-enabled store unlocks at its next check-in');
  });

  test('7. with the wrong key pinned, even cloud-issued commands are refused', async () => {
    const wrong = require('crypto').generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const st = await getState();
    await mongoose.connection.collection('support_connector').updateOne({ key: 'connector' }, { $set: { cloud_public_key: wrong } });
    configureConnector({ cloudUrl: cloudBase, pinnedPublicKey: wrong, timeoutMs: 3000 });

    const started = await owner('POST', '/sessions', { scopes: ['config.update'], duration_minutes: 10 });
    await console_('POST', '/sessions/redeem', { code: started.body.code });
    await heartbeat();
    await console_('POST', '/commands', { session_id: started.body.session.session_id, type: 'support_preferences.update', payload: { language: 'ta' }, reason: 'x' });
    await heartbeat();
    assert.equal((await prefs()).language, 'en');
    assert.ok(await AuditEvent.exists({ action: 'command.refused', reason: /bad_signature/ }));
    await mongoose.connection.collection('support_connector').updateOne({ key: 'connector' }, { $set: { cloud_public_key: st.cloud_public_key } });
  });

  test('8. an older install without a Software ID is locked until the owner enters one InvyoX issued', async () => {
    const meta = await json(`${cloudBase}/v1/meta`);
    configureConnector({ cloudUrl: cloudBase, pinnedPublicKey: meta.body.cloud_public_key, timeoutMs: 3000 });
    await mongoose.connection.collection('support_connector').deleteMany({});   // brand-new installation identity
    cloud.requireSoftwareId = true;
    try {
      const hb = await heartbeat();
      assert.equal(hb.ok, false);
      assert.equal(hb.error, 'software_id_required');
      assert.equal(await erp(), 423, 'strict: no Software ID, no use');
      const status = await owner('GET', '/status');
      assert.equal(status.body.connector.needs_software_id, true);
      assert.equal(status.body.connector.licence.reason, 'not_activated');

      assert.equal((await owner('POST', '/enroll', { code: 'IX00000', pin: '123456' })).status, 403);
      const issued = await console_('POST', '/software-ids', { business_name: 'Shree Gopal Jewellers', plan: 'starter' }, adminToken);
      assert.equal((await owner('POST', '/enroll', { code: issued.body.store.software_id })).status, 400, 'the PIN is required');
      const ok = await owner('POST', '/enroll', { code: issued.body.store.software_id, pin: issued.body.pin });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(ok.body.connector.software_id, issued.body.store.software_id);
      assert.equal(ok.body.connector.needs_software_id, false);
      assert.equal(ok.body.connector.plan, 'starter');
      assert.ok(await AuditEvent.exists({ action: 'connector.software_id_claimed' }));
      assert.equal(await erp(), 200);
      assert.equal((await heartbeat()).ok, true);
    } finally {
      cloud.requireSoftwareId = false;
    }
  });

  test('9. support requests a diagnostic report; the store redacts it and the console can read it', async () => {
    const started = await owner('POST', '/sessions', { scopes: ['diagnostics'], duration_minutes: 15, reason: 'Printer problem' });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    await console_('POST', '/sessions/redeem', { code: started.body.code });
    await heartbeat();
    const issued = await console_('POST', '/commands', { session_id: started.body.session.session_id, type: 'diagnostics.request', payload: {}, reason: 'Check print profile' });
    assert.equal(issued.status, 201);
    await heartbeat();

    const cmd = (await console_('GET', `/commands/${issued.body.command.command_id}`)).body.command;
    assert.equal(cmd.status, 'succeeded', JSON.stringify(cmd));
    const report = (await console_('GET', `/diagnostics/${cmd.result.bundle_id}`)).body.diagnostic;
    assert.equal(report.data.database.state, 'connected');
    assert.equal(report.data.print_profile.invoice.template, 'classic');
    assert.ok(!JSON.stringify(report.data).includes('Shree Gopal Jewellers'), 'no store identity text in the report');

    const shared = (await owner('GET', '/audit')).body.events.find((e: any) => e.action === 'diagnostics.request');
    assert.deepEqual(shared.new_value, report.data, 'the owner sees exactly what InvyoX received');
  });

  test('10. retention: undeliverable outbox items expire; tickets deleted in the cloud leave the store cache', async () => {
    await Outbox.create({ kind: 'command.result', payload: { command_id: 'cmd_does_not_exist', status: 'succeeded' } });
    await heartbeat();
    const failed = await Outbox.findOne({ 'payload.command_id': 'cmd_does_not_exist' });
    assert.equal(failed!.status, 'failed', 'the cloud refused it (404), so it is not retried');
    const days = (failed!.purge_at!.getTime() - Date.now()) / 86_400_000;
    assert.ok(days > 29 && days <= 30);
    const ttl = (await Outbox.collection.indexes()).find((i: any) => i.key.purge_at === 1);
    assert.equal(ttl?.expireAfterSeconds, 0);

    const created = (await owner('POST', '/tickets/messages', { body: 'How do I export the sales register?' })).body.ticket;
    const before = await owner('GET', '/tickets');
    assert.ok(before.body.tickets.some((t: any) => t.ticket_id === created.ticket_id));
    await cloud.m.SupportTicket.deleteOne({ ticket_id: created.ticket_id });   // as the TTL monitor would
    const after = await owner('GET', '/tickets');
    assert.equal(after.body.offline, false);
    assert.ok(!after.body.tickets.some((t: any) => t.ticket_id === created.ticket_id), 'cache mirrors the cloud');
  });

  test('11. a store that cannot check in for longer than its lease locks, and unlocks on the next check-in', async () => {
    assert.equal((await heartbeat()).ok, true);
    assert.equal(await erp(), 200);
    cloud.licenceLeaseDays = -1;   // as if the last check-in was longer ago than the lease
    try {
      assert.equal((await heartbeat()).ok, true);
      assert.equal(await erp(), 423);
      assert.equal((await owner('GET', '/status')).body.connector.licence.reason, 'licence_expired');
    } finally {
      cloud.licenceLeaseDays = 30;
    }
    assert.equal((await heartbeat()).ok, true);
    assert.equal(await erp(), 200);
    const lic = (await getState()).licence!;
    const days = (new Date(lic.payload.valid_until).getTime() - Date.now()) / 86_400_000;
    assert.ok(days > 29 && days <= 30, 'fresh 30-day lease');
  });

  test('12. InvyoX builds an add-on for this store; the owner approves it and uses it', async () => {
    const manifest = { id: 'gold-weight', name: 'Gold weight in stock', version: '1.0.0', description: 'Requested in Support', data: ['inventory'], roles: ['admin', 'manager'], reports: [], widgets: [{ id: 'gold-grams', title: 'Gold in stock (g)', data: ['inventory'] }] };
    const code = 'var plugin = { widgets: { "gold-grams": function (d) { var g = 0; d.inventory.forEach(function (i) { if (i.category === "gold" && !i.is_sold) g += i.net_weight; }); return { value: g, hint: d.inventory.length + " items" }; } } };';
    assert.equal((await console_('POST', '/plugins', { manifest, code }, adminToken)).status, 201);

    const started = await owner('POST', '/sessions', { scopes: ['plugins'], duration_minutes: 15 });
    await console_('POST', '/sessions/redeem', { code: started.body.code });
    await heartbeat();
    const issued = await console_('POST', '/commands', { session_id: started.body.session.session_id, type: 'plugin.install', payload: { plugin_id: 'gold-weight', version: '1.0.0' }, reason: 'Owner asked for a gold-weight figure' });
    assert.equal(issued.status, 201);
    await heartbeat();

    const waiting = (await owner('GET', '/commands')).body.commands.find((c: any) => c.command_id === issued.body.command.command_id);
    assert.equal(waiting.status, 'awaiting_approval');
    assert.equal(waiting.payload.add_on, 'Gold weight in stock', 'the owner sees what it is…');
    assert.equal(waiting.payload.code, undefined, '…not the code');
    assert.equal((await console_('GET', `/commands/${waiting.command_id}`)).body.command.status, 'awaiting_approval');

    assert.equal((await owner('POST', `/commands/${waiting.command_id}/approve`)).body.outcome.status, 'succeeded');
    await heartbeat();
    assert.equal((await console_('GET', `/commands/${waiting.command_id}`)).body.command.status, 'succeeded');
    assert.ok((await console_('GET', `/stores/${(await getState()).store_id}`)).body.plugins.some((p: any) => p.plugin_id === 'gold-weight'));

    await mongoose.connection.collection('inventories').insertMany([
      { item_code: 'G1', item_name: 'Chain', category: 'gold', net_weight: 10.5, is_active: true, is_sold: false },
      { item_code: 'G2', item_name: 'Ring', category: 'gold', net_weight: 4, is_active: true, is_sold: true },
    ]);
    const widgets = await json(`${storeBase.replace('/support', '/plugins')}/widgets`, 'GET', undefined, ownerToken);
    assert.equal(widgets.status, 200, JSON.stringify(widgets.body));
    assert.equal(widgets.body.widgets[0].value, 10.5);
  });

  test('13. the owner can enter a new activation code on a store that is already connected', async () => {
    const before = (await owner('GET', '/status')).body.connector;
    assert.equal(before.activated, true);
    const issued = await console_('POST', '/enrollments', { label: 'Upgrade', plan: 'enterprise' }, adminToken);
    const wrong = await owner('POST', '/enroll', { code: 'AAAA-BBBB-CCCC' });
    assert.equal(wrong.status, 403);
    const ok = await owner('POST', '/enroll', { code: issued.body.code });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.connector.plan, 'enterprise');
    assert.equal(ok.body.connector.store_id, before.store_id, 'same store, new plan');
    assert.equal((await console_('GET', `/stores/${before.store_id}`)).body.store.plan, 'enterprise');
    const ev = (await owner('GET', '/audit')).body.events.find((e: any) => e.action === 'connector.code_applied');
    assert.equal(ev.new_value.plan, 'enterprise');
    assert.equal(await erp(), 200);
  });

  test('14. fresh install: setup needs the issued Software ID first, then the required permissions', async () => {
    const settingsBase = storeBase.replace('/support', '/settings');
    // A brand-new computer: nothing set up, no users, no InvyoX identity
    await mongoose.connection.collection('support_connector').deleteMany({});
    await Settings.deleteMany({});
    await User.deleteMany({});
    invalidateSettings();
    resetLicenceCache();
    cloud.requireSoftwareId = true;
    try {
      const pub = await json(`${settingsBase}/public`);
      assert.equal(pub.body.suspension.reason, 'not_activated');
      const setup = {
        business_type: 'jewellery', business_name: 'Navrang Jewellers', phone: '9876501234', address_line1: 'MG Road', city: 'Indore', state: 'Madhya Pradesh', pincode: '452001',
        admin: { full_name: 'Navrang Owner', email: 'owner@navrang.test', password: 'very-secret-1' },
        consents: { cloud_connection: true, licence_terms: true, diagnostics: false, addons: true, camera: 'granted', microphone: 'denied' },
      };
      const early = await json(`${settingsBase}/setup`, 'POST', setup);
      assert.equal(early.status, 400);
      assert.equal(early.body.code, 'software_id_required', 'setup cannot finish before the Software ID');

      assert.equal((await json(`${settingsBase}/setup/software-id`, 'POST', { software_id: 'IX1', pin: '123456' })).status, 400);
      assert.equal((await json(`${settingsBase}/setup/software-id`, 'POST', { software_id: 'IX00000', pin: '123456' })).status, 403);
      const issued = await console_('POST', '/software-ids', { business_name: 'Navrang Jewellers', city: 'Indore', plan: 'pro' }, adminToken);
      assert.equal((await json(`${settingsBase}/setup/software-id`, 'POST', { software_id: issued.body.store.software_id })).body.code, 'invalid_pin', 'setup asks for the PIN too');
      const claim = await json(`${settingsBase}/setup/software-id`, 'POST', { software_id: issued.body.store.software_id, pin: issued.body.pin });
      assert.equal(claim.status, 200, JSON.stringify(claim.body));
      assert.equal(claim.body.issued_for.business_name, 'Navrang Jewellers');
      assert.equal((await json(`${settingsBase}/public`)).body.software_id, issued.body.store.software_id, 'remembered if the wizard reloads');

      const noConsent = await json(`${settingsBase}/setup`, 'POST', { ...setup, consents: { cloud_connection: true } });
      assert.equal(noConsent.body.code, 'consent_required');
      const done = await json(`${settingsBase}/setup`, 'POST', setup);
      assert.equal(done.status, 201, JSON.stringify(done.body));
      const saved = (await Settings.findOne({ key: 'store' }).lean() as any).consents;
      assert.equal(saved.diagnostics, false);
      assert.equal(saved.camera, 'granted');
      assert.equal(saved.accepted_by, 'owner@navrang.test');
      assert.ok(saved.accepted_at);
      assert.equal(await erp(), 200, 'activated store works');
      const store = (await console_('GET', `/stores/${issued.body.store.software_id}`)).body.store;
      assert.equal(store.waiting_for_setup, false);
      assert.equal(store.plan, 'pro');
    } finally {
      cloud.requireSoftwareId = false;
    }
  });

  test('15. inbox, repair and devices end to end: internal data never reaches the owner', async () => {
    // A counter browser reports itself; the next check-in shows it to support as its own device
    const dev = await owner('POST', '/device', { device_id: 'cl_counter2_e2e', kind: 'counter', label: 'Counter 2', browser: 'Chrome 129', capabilities: { printing: true }, permissions: { camera: 'denied' } });
    assert.equal(dev.status, 200, JSON.stringify(dev.body));
    await heartbeat();
    const st = await getState();
    const page = (await console_('GET', `/stores/${st.store_id}`)).body;
    const counter = page.devices.find((d: any) => d.device_id === 'cl_counter2_e2e');
    assert.equal(counter?.kind, 'counter');
    assert.equal(counter?.label, 'Counter 2');
    assert.equal(counter?.permissions?.camera, 'denied');

    // Owner opens a ticket; support assigns it, writes an internal note and replies
    const sent = await owner('POST', '/tickets/messages', { body: 'Bill totals look wrong after payment, please check', device_id: 'cl_counter2_e2e' });
    const ticketId = sent.body.ticket.ticket_id;
    const detail0 = (await console_('GET', `/tickets/${ticketId}`)).body.ticket;
    assert.ok(detail0.first_response_due_at && detail0.resolution_due_at, 'SLA clocks start when the ticket is created');
    assert.equal(detail0.device_id, 'cl_counter2_e2e', 'support can see which counter it came from');
    assert.equal((await console_('PATCH', `/tickets/${ticketId}/assign`, { assignee_id: 'me', note: 'Taking this — will run reconciliation' })).status, 200);
    assert.equal((await console_('POST', `/tickets/${ticketId}/internal-notes`, { body: 'INTERNAL: suspect rounding in partial payments' })).status, 201);
    await console_('PATCH', `/tickets/${ticketId}`, { tags: ['billing-totals'], internal_priority: 'p2' });
    await console_('POST', `/tickets/${ticketId}/reply`, { body: 'Checking your bills now.' });
    const mine = (await owner('GET', '/tickets')).body.tickets.find((t: any) => t.ticket_id === ticketId);
    const ownerText = JSON.stringify(mine);
    for (const secret of ['INTERNAL', 'Taking this', 'billing-totals', 'p2', 'assignee', 'first_response_due_at', 'sla_state']) assert.ok(!ownerText.includes(secret), `owner view must not include ${secret}`);
    assert.equal(mine.status, 'waiting_on_owner');

    // Owner shares a photo with consent; support sees it on the ticket
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fe0dd8a4ac0000000049454e44ae426082', 'hex').toString('base64');
    assert.equal((await owner('POST', `/tickets/${ticketId}/attachments`, { filename: 'bill.png', content_type: 'image/png', data_base64: png })).status, 400, 'consent required');
    const att = await owner('POST', `/tickets/${ticketId}/attachments`, { filename: 'bill.png', content_type: 'image/png', data_base64: png, consent: true });
    assert.equal(att.status, 201, JSON.stringify(att.body));
    assert.equal((await console_('GET', `/tickets/${ticketId}`)).body.attachments[0].filename, 'bill.png');

    // Read-only repair report inside an owner-approved session with the repair scope
    const started = await owner('POST', '/sessions', { scopes: ['repair'], duration_minutes: 15, reason: 'Check bill totals' });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    await console_('POST', '/sessions/redeem', { code: started.body.code });
    await heartbeat();
    const issued = await console_('POST', '/commands', { session_id: started.body.session.session_id, type: 'reconciliation.check', payload: {}, reason: 'Bill totals look wrong', ticket_id: ticketId });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    await heartbeat();
    const cmd = (await console_('GET', `/commands/${issued.body.command.command_id}`)).body.command;
    assert.equal(cmd.status, 'succeeded', JSON.stringify(cmd));
    const reports = (await console_('GET', `/diagnostics?ticket_id=${ticketId}&kind=reconciliation.check`)).body.diagnostics;
    assert.equal(reports.length, 1, 'the report is linked to the ticket');
    const shared = (await owner('GET', '/audit')).body.events.find((e: any) => e.action === 'reconciliation.check');
    assert.ok(shared?.new_value?.checks, 'the owner can read exactly what was checked');
    await owner('POST', `/sessions/${started.body.session.session_id}/revoke`);
  });

  test('the protocol file is identical on both sides', () => {
    const a = fs.readFileSync(path.resolve(__dirname, '../src/support/protocol.ts'), 'utf8');
    const b = fs.readFileSync(path.resolve(__dirname, '../../cloud/src/protocol.ts'), 'utf8');
    assert.equal(a, b, 'backend/src/support/protocol.ts and cloud/src/protocol.ts must stay identical');
  });
});
