import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import mongoose from 'mongoose';
import { startMongo, mongodAvailable, TestMongo } from '../../test-support/mongod';
import '../src/config/db';
import Settings from '../src/models/Settings';
import Invoice from '../src/models/Invoice';
import Journal from '../src/models/Journal';
import { invalidateSettings } from '../src/utils/settings';
import { CommandEnvelope, canonicalJson, COMMAND_CATALOG } from '../src/support/protocol';
import { AuditEvent, ClientDevice, ConnectorState, Outbox, RemoteCommand, SupportSession } from '../src/support/models';
import { handlerFor, receiveCommand } from '../src/support/commands';
import { registerClientDevice, validateCloudUrl } from '../src/support/connector';
import '../src/support/repair';

const skip = !mongodAvailable() && 'mongod not installed';
const cloudKeys = crypto.generateKeyPairSync('ed25519');
const CLOUD_PUBLIC = cloudKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const trust = { cloudPublicKey: CLOUD_PUBLIC, storeId: 'st_test' };

const run = (type: string, payload: Record<string, unknown> = {}) => {
  const env: CommandEnvelope = {
    v: 1, command_id: `cmd_${crypto.randomUUID()}`, store_id: 'st_test', session_id: 'ss_r', type: type as any, payload,
    issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 600_000).toISOString(),
    issued_by: { id: 'ag_1', name: 'Asha (InvyoX)' }, ticket_id: 'tk_1', reason: 'Owner reported totals look wrong',
  };
  return receiveCommand({ envelope: env, signature: crypto.sign(null, Buffer.from(canonicalJson(env)), cloudKeys.privateKey).toString('base64') }, trust);
};

describe('INVYOX_CLOUD_URL validation', () => {
  const prod = { NODE_ENV: 'production' } as any;
  test('accepts an https origin and normalises a trailing slash', () => {
    assert.deepEqual(validateCloudUrl('https://cloud.invyox.in/', prod), { url: 'https://cloud.invyox.in', error: '' });
    assert.deepEqual(validateCloudUrl('', prod), { url: '', error: '' }, 'blank = connector off, not an error');
  });
  test('http only in development or with the explicit local-cloud flag', () => {
    assert.match(validateCloudUrl('http://invyox-cloud:7001', prod).error, /https/);
    assert.equal(validateCloudUrl('http://invyox-cloud:7001', { NODE_ENV: 'development' } as any).url, 'http://invyox-cloud:7001');
    assert.equal(validateCloudUrl('http://invyox-cloud:7001', { NODE_ENV: 'production', INVYOX_ALLOW_INSECURE_CLOUD_URL: 'true' } as any).url, 'http://invyox-cloud:7001');
  });
  test('rejects credentials, paths, query strings, fragments and non-URLs with an actionable message', () => {
    assert.match(validateCloudUrl('https://user:pw@cloud.invyox.in', prod).error, /username or password/);
    assert.match(validateCloudUrl('https://cloud.invyox.in/console', prod).error, /Remove "\/console".*https:\/\/cloud\.invyox\.in/);
    assert.match(validateCloudUrl('https://cloud.invyox.in/v1/connector', prod).error, /Remove "\/v1\/connector"/);
    assert.match(validateCloudUrl('https://cloud.invyox.in?x=1', prod).error, /query/);
    assert.match(validateCloudUrl('https://cloud.invyox.in#a', prod).error, /fragment/);
    assert.match(validateCloudUrl('cloud.invyox.in', prod).error, /not a URL/);
    assert.match(validateCloudUrl('ftp://cloud.invyox.in', prod).error, /https/);
  });
});

let mongo: TestMongo;

describe('read-only repair tools', { skip }, () => {
  before(async () => {
    mongo = await startMongo();
    await mongoose.connect(mongo.uri('invento_repair_test'));
  });
  after(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
  });
  beforeEach(async () => {
    await Promise.all([Settings, Invoice, Journal, SupportSession, RemoteCommand, AuditEvent, Outbox, ConnectorState, ClientDevice].map(M => (M as any).deleteMany({})));
    await Settings.create({ key: 'store', setup_completed: true, business_name: 'Shree Test Jewellers', invoice_footer: 'Thank you Priya Sharma' });
    invalidateSettings();
    await SupportSession.create({ session_id: 'ss_r', code_hash: 'x'.repeat(64), scopes: ['repair', 'diagnostics', 'config.view', 'backup_restore'], started_by: { kind: 'owner' }, expires_at: new Date(Date.now() + 1_800_000), status: 'active' });
  });

  test('every repair command is a non-sensitive report with a store handler', () => {
    for (const type of ['reconciliation.check', 'printer.test', 'settings.diff', 'backup.verify', 'migration.status', 'licence.refresh', 'cache.clear']) {
      const spec = (COMMAND_CATALOG as any)[type];
      assert.equal(spec.report, true, type);
      assert.equal(spec.sensitive, false, type);
      assert.equal(handlerFor(type)?.kind, 'report', `${type} handler is read-only`);
    }
  });

  test('reconciliation.check counts mismatches without revealing customers or amounts; the owner sees the same report', async () => {
    const now = new Date();
    await Invoice.create([
      { invoice_number: 'R/1', invoice_date: now, billing_type: 'sale', status: 'active', customer_name: 'Meera Kapoor', customer_phone: '9876543210', grand_total: 1000, amount_paid: 1000, balance_due: 0, payment_status: 'paid', payments: [{ mode: 'cash', amount: 1000 }] },
      { invoice_number: 'R/2', invoice_date: now, billing_type: 'sale', status: 'active', customer_name: 'Ravi Shah', grand_total: 5000, amount_paid: 2000, balance_due: 3000, payment_status: 'paid', payments: [{ mode: 'upi', amount: 1500 }] },
    ]);
    const out = await run('reconciliation.check');
    assert.equal(out.status, 'succeeded', JSON.stringify(out));
    const bundle: any = out.result!.bundle;
    const check = (k: string) => bundle.checks.find((c: any) => c.key === k);
    assert.equal(check('paid_with_balance').count, 1);
    assert.equal(check('payments_mismatch').count, 1);
    assert.equal(check('bills_without_voucher').count, 2);
    assert.equal(bundle.scope.active_sale_bills, 2);
    const text = JSON.stringify(bundle);
    for (const secret of ['Meera', 'Ravi', '9876543210', 'R/2', '5000', '3000']) assert.ok(!text.includes(secret), `report must not contain ${secret}`);
    const ev = await AuditEvent.findOne({ action: 'reconciliation.check' }).lean() as any;
    assert.deepEqual(ev.new_value, bundle, "the owner's History holds exactly what was shared");
    assert.equal(ev.rollback_available, false);
    assert.equal(await Outbox.countDocuments({ kind: 'command.result' }), 1, 'result queued for InvyoX');
  });

  test('without the repair scope the store refuses, even though the command is signed', async () => {
    await SupportSession.updateOne({ session_id: 'ss_r' }, { $set: { scopes: ['diagnostics'] } });
    const out = await run('reconciliation.check');
    assert.equal(out.status, 'rejected');
    assert.equal(out.failure?.code, 'out_of_scope');
  });

  test('repair reports take no options', async () => {
    const out = await run('printer.test', { print: true });
    assert.equal(out.failure?.code, 'invalid_payload');
  });

  test('printer.test reads settings and reported devices but prints nothing', async () => {
    await registerClientDevice({ full_name: 'Sita', role: 'salesperson' }, { device_id: 'cl_counter2', kind: 'counter', label: 'Counter 2', browser: 'Chrome 129', capabilities: { printing: true }, permissions: { camera: 'denied' } });
    const out = await run('printer.test');
    const b: any = out.result!.bundle;
    assert.match(b.note, /Nothing was printed/);
    assert.equal(b.devices[0].label, 'Counter 2');
    assert.ok(Array.isArray(b.checks));
  });

  test('settings.diff names changed keys but never free text', async () => {
    await Settings.updateOne({ key: 'store' }, { $set: { invoice_format: { template: 'compact', header_note: 'Call Priya on 9876543210' }, modules: { schemes: false } } });
    invalidateSettings();
    const b: any = (await run('settings.diff')).result!.bundle;
    assert.ok(b.changed_blocks >= 1);
    const text = JSON.stringify(b);
    assert.ok(!text.includes('Priya') && !text.includes('9876543210'), 'free text is reported as [changed]');
  });

  test('backup.verify reads recent archives and flags a corrupt one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invento-backups-'));
    fs.writeFileSync(path.join(dir, 'invento-good.archive.gz'), zlib.gzipSync(Buffer.from('mongodump bytes')));
    fs.writeFileSync(path.join(dir, 'invento-bad.archive.gz'), Buffer.from([0x1f, 0x8b, 8, 0, 1, 2, 3]));
    process.env.INVENTO_BACKUP_DIR = dir;
    try {
      const b: any = (await run('backup.verify')).result!.bundle;
      assert.equal(b.found, true);
      assert.equal(b.backups, 2);
      assert.equal(b.checks.find((c: any) => c.key === 'readable').count, 1);
      assert.match(b.summary, /need attention/);
    } finally {
      delete process.env.INVENTO_BACKUP_DIR;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('migration.status compares declared and actual indexes', async () => {
    const b: any = (await run('migration.status')).result!.bundle;
    assert.ok(b.collections.some((c: any) => c.model === 'Invoice'));
    assert.ok(b.checks.some((c: any) => c.key === 'missing_indexes'));
  });

  test('licence.refresh and cache.clear report what they did', async () => {
    const lic: any = (await run('licence.refresh')).result!.bundle;
    assert.ok('after' in lic && 'before' in lic);
    const cache: any = (await run('cache.clear')).result!.bundle;
    assert.deepEqual(cache.cleared, ['settings']);
  });

  test('client devices are stored with allow-listed fields only', async () => {
    await registerClientDevice({ full_name: 'Sita', role: 'salesperson' }, {
      device_id: 'cl_phone1', kind: 'phone', label: 'Owner phone', capabilities: { camera: true, evil: true }, permissions: { camera: 'granted', microphone: 'whatever' },
      printers: [{ name: 'TVS RP3160', kind: 'thermal', connection: 'usb', secret: 'x' }], customers: ['Meera'],
    });
    const d: any = await ClientDevice.findOne({ device_id: 'cl_phone1' }).lean();
    assert.equal(d.kind, 'phone');
    assert.equal(d.last_user.name, 'Sita');
    assert.equal(d.capabilities.evil, undefined);
    assert.equal(d.permissions.microphone, 'unsupported');
    assert.ok(!JSON.stringify(d).includes('Meera') && !JSON.stringify(d).includes('secret'));
    await assert.rejects(registerClientDevice({ full_name: 'x', role: 'x' }, { device_id: '../x' }), /device_id/);
  });
});
