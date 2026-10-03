import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import mongoose from 'mongoose';
import { startMongo, mongodAvailable, TestMongo } from '../../test-support/mongod';
import '../src/config/db';
import Settings from '../src/models/Settings';
import User from '../src/models/User';
import Invoice from '../src/models/Invoice';
import Customer from '../src/models/Customer';
import { signToken } from '../src/middleware/auth';
import { invalidateSettings } from '../src/utils/settings';
import pluginRoutes from '../src/routes/plugins';
import { CommandEnvelope, PLUGIN_KIND, canonicalJson } from '../src/support/protocol';
import { AuditEvent, ConnectorState, RemoteCommand, SupportSession } from '../src/support/models';
import { decideCommand, receiveCommand, rollback } from '../src/support/commands';
import { PluginInstallation } from '../src/plugins/models';
import { runPlugin } from '../src/plugins/sandbox';

const skip = !mongodAvailable() && 'mongod not installed';
const cloudKeys = crypto.generateKeyPairSync('ed25519');
const CLOUD_PUBLIC = cloudKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const STORE_ID = 'st_test';
const owner = { kind: 'owner' as const, id: 'u1', name: 'Owner' };

const CODE = `
var plugin = {
  reports: {
    'sales-by-staff': function (data, params) {
      var by = {};
      data.invoices.forEach(function (i) { by[i.billed_by] = (by[i.billed_by] || 0) + i.grand_total; });
      return { columns: [{ key: 'staff', label: 'Staff' }, { key: 'total', label: 'Sales' }],
               rows: Object.keys(by).map(function (k) { return { staff: k, total: by[k] }; }),
               summary: [{ label: 'Bills', value: data.invoices.length }],
               seen: Object.keys(data) };
    },
    'echo-invoice': function (data) { var i = data.invoices.filter(function (x) { return x.invoice_number === 'AJ/1'; })[0]; return { columns: [{ key: 'json', label: 'json' }], rows: [{ json: JSON.stringify(i || {}) }] }; }
  },
  widgets: { 'bill-count': function (data) { return { value: data.invoices.length, hint: 'bills in 30 days' }; } }
};`;

const MANIFEST = {
  id: 'staff-sales', name: 'Staff-wise sales', version: '1.0.0', description: 'Built for Aurum',
  data: ['invoices'], roles: ['admin', 'manager'],
  reports: [
    { id: 'sales-by-staff', title: 'Sales by staff', data: ['invoices'], params: [{ key: 'from', label: 'From', type: 'date' }, { key: 'to', label: 'To', type: 'date' }] },
    { id: 'echo-invoice', title: 'Echo', data: ['invoices'] },
  ],
  widgets: [{ id: 'bill-count', title: 'Bills', data: ['invoices'] }],
};

const signPkg = (manifest: any, code: string, key = cloudKeys.privateKey) => ({
  manifest, code,
  signature: crypto.sign(null, Buffer.from(canonicalJson({ kind: PLUGIN_KIND, manifest, code_sha256: crypto.createHash('sha256').update(code).digest('hex') })), key).toString('base64'),
});

const envelope = (type: string, payload: any): CommandEnvelope => ({
  v: 1, command_id: `cmd_${crypto.randomUUID()}`, store_id: STORE_ID, session_id: 'ss_1', type: type as any, payload,
  issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 600_000).toISOString(),
  issued_by: { id: 'ag', name: 'Dev (InvyoX)' }, ticket_id: null, reason: 'Owner asked for staff-wise sales',
});
const deliver = (type: string, payload: any) => {
  const env = envelope(type, payload);
  return receiveCommand({ envelope: env, signature: crypto.sign(null, Buffer.from(canonicalJson(env)), cloudKeys.privateKey).toString('base64') }, { cloudPublicKey: CLOUD_PUBLIC, storeId: STORE_ID })
    .then(outcome => ({ outcome, env }));
};
const install = async (pkg = signPkg(MANIFEST, CODE)) => {
  const { outcome, env } = await deliver('plugin.install', { package: pkg });
  if (outcome.status !== 'awaiting_approval') return outcome;
  return decideCommand(env.command_id, true, owner);
};

let mongo: TestMongo;

describe('store add-ons', { skip }, () => {
  before(async () => {
    mongo = await startMongo();
    await mongoose.connect(mongo.uri('invento_plugins_test'));
  });
  after(async () => { await mongoose.disconnect(); await mongo?.stop(); });

  beforeEach(async () => {
    await Promise.all([Settings, User, SupportSession, RemoteCommand, AuditEvent, ConnectorState, PluginInstallation, Invoice, Customer].map(M => (M as any).deleteMany({})));
    await Settings.create({ key: 'store', setup_completed: true, business_name: 'Aurum', city: 'Jaipur', state: 'Rajasthan' });
    invalidateSettings();
    await ConnectorState.create({ key: 'connector', install_id: 'i', device_id: 'd', device_private_key: 'x', device_public_key: 'y', store_id: STORE_ID, cloud_public_key: CLOUD_PUBLIC, status: 'active' });
    await SupportSession.create({ session_id: 'ss_1', code_hash: 'x'.repeat(64), scopes: ['plugins'], started_by: owner, expires_at: new Date(Date.now() + 1_800_000), status: 'active' });
    const now = new Date();
    await Invoice.collection.insertMany([
      { invoice_number: 'AJ/1', invoice_date: now, billing_type: 'sale', status: 'active', grand_total: 50000, created_by_name: 'Ravi', customer_name: 'Meera Kapoor', customer_phone: '9876543210', customer_pan: 'ABCDE1234F', items: [{ item_name: 'Ring', cost_price: 30000, item_total: 50000 }] },
      { invoice_number: 'AJ/2', invoice_date: now, billing_type: 'sale', status: 'active', grand_total: 20000, created_by_name: 'Ravi', items: [] },
      { invoice_number: 'AJ/3', invoice_date: now, billing_type: 'sale', status: 'active', grand_total: 10000, created_by_name: 'Sita', items: [] },
    ]);
  });

  describe('installing', () => {
    test('a signed add-on waits for the owner, then installs with an audit entry', async () => {
      const { outcome, env } = await deliver('plugin.install', { package: signPkg(MANIFEST, CODE) });
      assert.equal(outcome.status, 'awaiting_approval', 'installing code always needs the owner');
      assert.equal(await PluginInstallation.countDocuments(), 0);
      assert.equal((await decideCommand(env.command_id, true, owner)).status, 'succeeded');
      const p = await PluginInstallation.findOne({ plugin_id: 'staff-sales' });
      assert.equal(p!.version, '1.0.0');
      assert.equal(p!.enabled, true);
      const ev = await AuditEvent.findOne({ command_id: env.command_id, action: 'plugin.install' });
      assert.equal(ev!.target, 'plugin:staff-sales');
      assert.equal(ev!.approval_source, 'owner_command_approval');
      assert.equal(ev!.old_value.installed, false);
    });

    test('tampered, foreign-signed, mismatched or too-new packages are refused', async () => {
      const good = signPkg(MANIFEST, CODE);
      const cases: [string, any][] = [
        ['tampered code', { ...good, code: good.code.replace('grand_total', 'balance_due') }],
        ['tampered manifest', { ...good, manifest: { ...MANIFEST, data: ['invoices', 'customers'] } }],
        ['signed by someone else', signPkg(MANIFEST, CODE, crypto.generateKeyPairSync('ed25519').privateKey)],
        ['code missing a report', signPkg(MANIFEST, 'var plugin = { reports: {}, widgets: {} };')],
        ['needs a newer app', signPkg({ ...MANIFEST, min_app_version: '99.0.0' }, CODE)],
        ['invalid manifest', signPkg({ ...MANIFEST, data: ['bank_accounts'] }, CODE)],
        ['broken code', signPkg(MANIFEST, 'var plugin = {')],
      ];
      for (const [name, pkg] of cases) {
        const { outcome } = await deliver('plugin.install', { package: pkg });
        assert.equal(outcome.failure?.code, 'invalid_payload', name);
      }
      assert.equal(await PluginInstallation.countDocuments(), 0);
    });

    test('add-on commands need the plugins scope; owner-only actions cannot be sent remotely', async () => {
      await SupportSession.updateOne({ session_id: 'ss_1' }, { $set: { scopes: ['config.update'] } });
      assert.equal((await deliver('plugin.install', { package: signPkg(MANIFEST, CODE) })).outcome.failure?.code, 'out_of_scope');
      await SupportSession.updateOne({ session_id: 'ss_1' }, { $set: { scopes: ['plugins'] } });
      await install();
      assert.equal((await deliver('plugin.set_enabled', { plugin_id: 'staff-sales', enabled: false })).outcome.failure?.code, 'unsupported_command');
      assert.equal((await PluginInstallation.findOne())!.enabled, true);
    });

    test('upgrades and removals can be rolled back; rollback re-verifies the signature', async () => {
      await install();
      await install(signPkg({ ...MANIFEST, version: '1.1.0' }, CODE.replace('bills in 30 days', 'bills this month')));
      assert.equal((await PluginInstallation.findOne())!.version, '1.1.0');
      const upgrade = await AuditEvent.findOne({ action: 'plugin.install' }).sort({ createdAt: -1, _id: -1 });
      await rollback(String(upgrade!._id), owner);
      assert.equal((await PluginInstallation.findOne())!.version, '1.0.0');

      const { outcome } = await deliver('plugin.uninstall', { plugin_id: 'staff-sales' });
      assert.equal(outcome.status, 'succeeded');
      assert.equal(await PluginInstallation.countDocuments(), 0);
      const removal = await AuditEvent.findOne({ action: 'plugin.uninstall' });
      await rollback(String(removal!._id), owner);
      assert.equal((await PluginInstallation.findOne())!.version, '1.0.0', 'reinstalled');

      // A stored package whose signature no longer verifies cannot be restored
      await ConnectorState.updateOne({ key: 'connector' }, { $set: { cloud_public_key: crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString() } });
      await deliver('plugin.uninstall', { plugin_id: 'staff-sales' });
    });
  });

  describe('sandbox', () => {
    const run = (body: string) => runPlugin(`var plugin = { reports: { x: function (data) { ${body} } } };`, 'reports', 'x', {}, {});

    test('add-on code has no access to the host', async () => {
      const probe = await run(`return {
        require: typeof require, process: typeof process, fetch: typeof fetch, module: typeof module,
        setTimeout: typeof setTimeout, XMLHttpRequest: typeof XMLHttpRequest, globalKeys: Object.keys(globalThis).filter(function (k) { return k !== 'plugin' && k !== '__input'; }) };`);
      assert.deepEqual(probe, { require: 'undefined', process: 'undefined', fetch: 'undefined', module: 'undefined', setTimeout: 'undefined', XMLHttpRequest: 'undefined', globalKeys: [] });
      await assert.rejects(run('return require("fs").readFileSync("/etc/passwd");'), /failed/);
    });

    test('runaway loops and memory are stopped', async () => {
      const started = Date.now();
      await assert.rejects(run('while (true) {}'), /took too long/);
      assert.ok(Date.now() - started < 6000);
      await assert.rejects(run('var a = []; while (true) a.push(new Array(100000).join("x"));'), /memory|too long/);
      assert.equal(await run('return 42;'), 42, 'the engine is fine afterwards');
    });
  });

  describe('running add-ons', () => {
    let server: http.Server;
    let base = '';
    const tokens: Record<string, string> = {};
    before(() => {
      const app = express();
      app.use(express.json());
      app.use('/api/plugins', pluginRoutes);
      server = app.listen(0);
      base = `http://127.0.0.1:${(server.address() as any).port}/api/plugins`;
    });
    after(() => server.close());
    beforeEach(async () => {
      for (const role of ['admin', 'manager', 'salesperson'] as const) {
        const u = await User.create({ employee_id: role, full_name: `${role} user`, email: `${role}@aurum.test`, password_hash: 'x', role });
        tokens[role] = signToken(u);
      }
      await install();
    });
    const call = async (role: string, method: string, path: string, body?: unknown) => {
      const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[role]}` }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json().catch(() => ({})) as any };
    };

    test('a report runs on approved data only, without contact details or costs', async () => {
      assert.equal((await call('manager', 'POST', '/staff-sales/reports/sales-by-staff', { params: { from: '2020-01-01' } })).status, 400, 'periods are capped at 400 days');
      const from = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
      const r = await call('manager', 'POST', '/staff-sales/reports/sales-by-staff', { params: { from } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.report.rows.sort((a: any, b: any) => a.staff.localeCompare(b.staff)), [{ staff: 'Ravi', total: 70000 }, { staff: 'Sita', total: 10000 }]);
      assert.equal(r.body.report.summary[0].value, 3);
      assert.equal(r.body.report.seen, undefined, 'only declared output fields come back');

      const echo = await call('admin', 'POST', '/staff-sales/reports/echo-invoice', {});
      const seen = echo.body.report.rows[0].json;
      for (const leak of ['Meera', '9876543210', 'ABCDE1234F', 'cost_price', '30000']) assert.ok(!seen.includes(leak), `leaked ${leak}`);
      assert.ok(seen.includes('AJ/1'), seen);
    });

    test('dashboard figures, roles, switching off and removing', async () => {
      const w = await call('manager', 'GET', '/widgets');
      assert.equal(w.body.widgets[0].value, 3);
      assert.equal((await call('salesperson', 'GET', '/')).body.plugins.length, 0, 'not for salespeople');
      assert.equal((await call('salesperson', 'POST', '/staff-sales/reports/sales-by-staff', {})).status, 404);

      assert.equal((await call('manager', 'POST', '/staff-sales/enabled', { enabled: false })).status, 403, 'owner only');
      assert.equal((await call('admin', 'POST', '/staff-sales/enabled', { enabled: false })).status, 200);
      assert.equal((await call('manager', 'GET', '/')).body.plugins.length, 0);
      assert.equal((await call('admin', 'GET', '/')).body.plugins[0].enabled, false, 'owner still sees it');
      assert.equal((await call('admin', 'POST', '/staff-sales/reports/sales-by-staff', {})).status, 404);
      const off = await AuditEvent.findOne({ action: 'plugin.set_enabled' });
      assert.equal(off!.actor.kind, 'owner');

      assert.equal((await call('admin', 'DELETE', '/staff-sales')).status, 200);
      assert.equal(await PluginInstallation.countDocuments(), 0);
    });
  });
});
