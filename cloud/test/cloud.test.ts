import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import http from 'http';
import mongoose, { Connection } from 'mongoose';
import bcrypt from 'bcryptjs';
import { startMongo, mongodAvailable, TestMongo } from '../../test-support/mongod';
import { createCloudApp } from '../src/app';
import { canonicalJson } from '../src/protocol';
import { sha256 } from '../src/signing';

const skip = !mongodAvailable() && 'mongod not installed';

let mongo: TestMongo;
let conn: Connection;
let server: http.Server;
let base = '';
let ctx: Awaited<ReturnType<typeof createCloudApp>>['ctx'];

const req = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as any };
};

const newStoreKeys = () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return { privateKey, publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
};

const register = (install_id: string, keys = newStoreKeys(), timestamp = Date.now(), extra: Record<string, unknown> = {}) => req('POST', '/v1/connector/register', {
  install_id, public_key: keys.publicPem, timestamp,
  proof: crypto.sign(null, Buffer.from(`register:${install_id}:${timestamp}`), keys.privateKey).toString('base64'),
  profile: { business_name: 'Shree Test Jewellers', business_type: 'jewellery', city: 'Surat', state: 'Gujarat' },
  device: { device_id: 'dev_1', platform: 'darwin-arm64', app_version: '2.0.0' },
  ...extra,
});

const agentToken = async (email: string, role: 'agent' | 'admin' = 'agent') => {
  await ctx.m.ConsoleAgent.create({ email, name: email.split('@')[0], role, password_hash: await bcrypt.hash('correct horse battery', 4) });
  return (await req('POST', '/v1/console/login', { email, password: 'correct horse battery', client: 'api' })).body.token as string;
};

const openSession = async (token: string, code: string, scopes: string[], minutes = 30) => {
  const session_id = `ss_${crypto.randomUUID()}`;
  const r = await req('POST', '/v1/connector/sessions', {
    session_id, code_hash: sha256(code.toUpperCase().replace(/[^A-Z0-9]/g, '')), scopes, expires_at: new Date(Date.now() + minutes * 60_000), reason: 'test', started_by: { id: 'u1', name: 'Owner' },
  }, token);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return session_id;
};

describe('InvyoX Cloud', { skip }, () => {
  before(async () => {
    mongo = await startMongo();
    conn = await mongoose.createConnection(mongo.uri('cloud_test')).asPromise();
    const built = await createCloudApp({ conn, jwtSecret: 'test-secret', heartbeatIntervalS: 60, requireSoftwareId: false, registerLimit: { max: 1000, windowMs: 60_000 }, workers: false });
    ctx = built.ctx;
    server = built.app.listen(0);
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });

  after(async () => {
    server?.close();
    await conn?.close();
    await mongo?.stop();
  });

  describe('store registration', () => {
    test('re-registration with the same key is idempotent and rotates the token', async () => {
      const keys = newStoreKeys();
      const first = await register('inst_a', keys);
      assert.equal(first.status, 200);
      assert.match(first.body.store_id, /^st_/);
      assert.ok(first.body.cloud_public_key.includes('PUBLIC KEY'));
      const second = await register('inst_a', keys);
      assert.equal(second.body.store_id, first.body.store_id);
      assert.notEqual(second.body.connector_token, first.body.connector_token);
      assert.equal((await req('POST', '/v1/connector/heartbeat', {}, first.body.connector_token)).status, 401, 'old token stops working');
      assert.equal((await req('POST', '/v1/connector/heartbeat', {}, second.body.connector_token)).status, 200);
      const stored = await ctx.m.Store.findOne({ install_id: 'inst_a' }).lean();
      assert.ok(!JSON.stringify(stored).includes(second.body.connector_token), 'token itself is never stored');
    });

    test('a different key cannot take over an existing installation', async () => {
      await register('inst_b');
      const r = await register('inst_b', newStoreKeys());
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'identity_conflict');
    });

    test('bad or stale proofs are refused', async () => {
      const keys = newStoreKeys();
      const forged = await req('POST', '/v1/connector/register', { install_id: 'inst_c', public_key: keys.publicPem, timestamp: Date.now(), proof: Buffer.from('nope').toString('base64') });
      assert.equal(forged.status, 401);
      assert.equal((await register('inst_c', keys, Date.now() - 10 * 60_000)).status, 400);
    });

    test('heartbeat stores only allow-listed health fields', async () => {
      const { body } = await register('inst_d');
      const r = await req('POST', '/v1/connector/heartbeat', {
        device_id: 'dev_1', app_version: '2.0.0', platform: 'linux-x64',
        health: { backend: 'ok', database: 'connected', uptime_s: 12, customer_count: 4021, top_customer: 'Priya' },
      }, body.connector_token);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.commands, []);
      const store = await ctx.m.Store.findOne({ store_id: body.store_id }).lean() as any;
      assert.equal(store.health.uptime_s, 12);
      assert.equal(store.health.customer_count, undefined);
      assert.ok(!JSON.stringify(store).includes('Priya'));
      assert.equal(await ctx.m.StoreDevice.countDocuments({ store_id: body.store_id }), 1);
    });

    test('admins can disable a store and rotate its credentials; agents cannot', async () => {
      const keys = newStoreKeys();
      const { body } = await register('inst_e', keys);
      const agent = await agentToken('agent.e@invyox.test');
      const admin = await agentToken('admin.e@invyox.test', 'admin');
      assert.equal((await req('POST', `/v1/console/stores/${body.store_id}/disable`, { reason: 'x' }, agent)).status, 403);

      assert.equal((await req('POST', `/v1/console/stores/${body.store_id}/rotate-credentials`, {}, admin)).status, 200);
      const rotated = await req('POST', '/v1/connector/heartbeat', {}, body.connector_token);
      assert.equal(rotated.status, 401);
      assert.equal(rotated.body.code, 'invalid_credentials');
      const again = await register('inst_e', keys);
      assert.equal(again.body.store_id, body.store_id);

      assert.equal((await req('POST', `/v1/console/stores/${body.store_id}/disable`, { reason: 'Unpaid licence' }, admin)).status, 200);
      const hb = await req('POST', '/v1/connector/heartbeat', {}, again.body.connector_token);
      assert.equal(hb.status, 403);
      assert.equal(hb.body.code, 'store_disabled');
      assert.equal((await register('inst_e', keys)).status, 403);
      assert.equal(hb.body.reason, 'Unpaid licence', 'the store is told why');
    });

    test('every registration and check-in carries a fresh licence signed by InvyoX', async () => {
      const { body } = await register('inst_lic');
      const verify = (lic: any) => crypto.verify(null, Buffer.from(canonicalJson(lic.payload)), crypto.createPublicKey(ctx.signer.publicKeyPem), Buffer.from(lic.signature, 'base64'));
      assert.ok(verify(body.licence));
      assert.equal(body.licence.payload.kind, 'invento-licence');
      assert.equal(body.licence.payload.store_id, body.store_id);
      const hb = await req('POST', '/v1/connector/heartbeat', {}, body.connector_token);
      assert.ok(verify(hb.body.licence));
      const days = (new Date(hb.body.licence.payload.valid_until).getTime() - Date.now()) / 86_400_000;
      assert.ok(days > 29 && days <= 30);
    });
  });

  describe('software IDs', () => {
    test('every store gets a stable, unique Software ID like IX48213', async () => {
      const keys = newStoreKeys();
      const a = await register('inst_sid_a', keys);
      assert.match(a.body.software_id, /^IX\d{5}$/);
      assert.equal((await register('inst_sid_a', keys)).body.software_id, a.body.software_id, 'same ID on re-registration');
      const hb = await req('POST', '/v1/connector/heartbeat', {}, (await register('inst_sid_a', keys)).body.connector_token);
      assert.equal(hb.body.software_id, a.body.software_id);
      const ids = new Set<string>();
      for (let i = 0; i < 25; i++) ids.add((await register(`inst_sid_many_${i}`)).body.software_id);
      assert.equal(ids.size, 25, 'unique');
    });

    test('stores registered before Software IDs existed get one', async () => {
      const { body } = await register('inst_sid_old');
      await ctx.m.Store.updateOne({ store_id: body.store_id }, { $unset: { software_id: 1 } });
      const hb = await req('POST', '/v1/connector/heartbeat', {}, body.connector_token);
      assert.match(hb.body.software_id, /^IX\d{5}$/, 'assigned at the next check-in');
      await ctx.m.Store.updateOne({ store_id: body.store_id }, { $unset: { software_id: 1 } });
      const { backfillSoftwareIds } = await import('../src/softwareId');
      await backfillSoftwareIds(ctx.m, 'IX');
      assert.match((await ctx.m.Store.findOne({ store_id: body.store_id }))!.software_id!, /^IX\d{5}$/, 'or at cloud startup');
    });

    test('an older database (strict install_id index) is migrated so IDs can be issued before setup', async () => {
      const old = conn.useDb(`${conn.name}_migrate`);
      await old.collection('stores').createIndex({ install_id: 1 }, { unique: true, name: 'install_id_1' });
      await old.collection('stores').insertOne({ store_id: 'st_old', install_id: 'inst_old', status: 'active' });
      const app = await createCloudApp({ conn: old, jwtSecret: 'x' });
      const idx = (await old.collection('stores').indexes()).find((i: any) => i.name === 'install_id_1');
      assert.equal(idx?.sparse, true);
      await app.ctx.m.Store.create({ store_id: 'st_a', status: 'issued' });
      await app.ctx.m.Store.create({ store_id: 'st_b', status: 'issued' });   // two stores without install_id
      assert.match((await app.ctx.m.Store.findOne({ store_id: 'st_old' }))!.software_id!, /^IX\d{5}$/, 'old store got a Software ID');
    });

    test('the prefix is two configurable letters', async () => {
      const other = await createCloudApp({ conn: conn.useDb(`${conn.name}_prefix_ok`), jwtSecret: 'x', softwareIdPrefix: 'iv' });
      assert.equal(other.ctx.softwareIdPrefix, 'IV');
      await assert.rejects(createCloudApp({ conn: conn.useDb(`${conn.name}_prefix_bad`), jwtSecret: 'x', softwareIdPrefix: 'I1' }), /two letters/);
    });

    test('support finds a store by Software ID — any case or spacing, full or partial', async () => {
      const agent = await agentToken('agent.sid@invyox.test');
      const { body } = await register('inst_sid_find');
      const sid: string = body.software_id;
      const typed = `${sid.slice(0, 2).toLowerCase()} ${sid.slice(2)}`;
      const found = await req('GET', `/v1/console/stores?q=${encodeURIComponent(typed)}`, undefined, agent);
      assert.deepEqual(found.body.stores.map((x: any) => x.software_id), [sid]);
      assert.ok((await req('GET', `/v1/console/stores?q=${sid.slice(0, 5)}`, undefined, agent)).body.stores.some((x: any) => x.software_id === sid), 'partial');
      const direct = await req('GET', `/v1/console/stores/${sid.toLowerCase()}`, undefined, agent);
      assert.equal(direct.body.store.store_id, body.store_id, 'store page by Software ID');
      assert.equal((await req('GET', '/v1/console/stores/ZZ00000', undefined, agent)).status, 404);

      await req('POST', '/v1/connector/tickets/messages', { client_message_id: 'cm_sid', body: 'printer not working' }, body.connector_token);
      const tickets = await req('GET', `/v1/console/tickets?software_id=${sid}`, undefined, agent);
      assert.equal(tickets.body.tickets.length, 1);
      assert.equal(tickets.body.tickets[0].software_id, sid);
      assert.equal((await req('GET', '/v1/console/tickets?software_id=ZZ00000', undefined, agent)).body.tickets.length, 0);
    });
  });

  describe('enrollment gate', () => {
    test('a new install must claim a Software ID issued in the console; known installs never need it again', async () => {
      ctx.requireSoftwareId = true;
      try {
        const admin = await agentToken('admin.sw@invyox.test', 'admin');
        const agent = await agentToken('agent.sw@invyox.test');
        assert.equal((await req('POST', '/v1/console/software-ids', { business_name: 'x' }, agent)).status, 403, 'admins only');

        const keys = newStoreKeys();
        const none = await register('inst_sw1', keys);
        assert.equal(none.status, 403);
        assert.equal(none.body.code, 'software_id_required');

        const issued = await req('POST', '/v1/console/software-ids', { business_name: 'Aurum Jewellers', city: 'Jaipur', plan: 'pro', setup_within_days: 7 }, admin);
        assert.equal(issued.status, 201, JSON.stringify(issued.body));
        const sid: string = issued.body.store.software_id;
        const pin: string = issued.body.pin;
        assert.match(sid, /^IX\d{5}$/);
        assert.match(pin, /^\d{6}$/, 'a 6-digit PIN is issued with the ID');
        assert.ok(!JSON.stringify(await ctx.m.Store.findOne({ software_id: sid }).lean()).includes(`"${pin}"`), 'only the PIN hash is stored');
        assert.equal((await req('GET', `/v1/console/stores/${sid}`, undefined, agent)).body.store.pin, undefined, 'the PIN is never shown again');
        assert.equal(issued.body.store.waiting_for_setup, true);
        const listed = (await req('GET', `/v1/console/stores?q=${sid}`, undefined, agent)).body.stores[0];
        assert.equal(listed.waiting_for_setup, true);
        assert.equal(listed.online, false);

        assert.equal((await register('inst_sw1', keys, Date.now(), { software_id: 'IX00000', software_pin: pin })).body.code, 'invalid_software_id');
        assert.equal((await register('inst_sw1', keys, Date.now(), { software_id: sid })).body.code, 'invalid_software_id', 'the ID alone is not enough');
        const wrongPin = pin === '000000' ? '111111' : '000000';
        const wrong = await register('inst_sw1', keys, Date.now(), { software_id: sid, software_pin: wrongPin });
        assert.equal(wrong.body.code, 'invalid_software_id', 'wrong PIN gets the same generic error');
        // During setup the store has no profile yet, exactly like the real first step
        const ok = await register('inst_sw1', keys, Date.now(), { software_id: `${sid.slice(0, 2).toLowerCase()} ${sid.slice(2)}`, software_pin: pin, profile: {} });
        assert.equal(ok.status, 200, JSON.stringify(ok.body));
        assert.equal(ok.body.software_id, sid);
        assert.equal(ok.body.store_id, issued.body.store.store_id, 'claims the issued store record');
        assert.equal(ok.body.issued_for.business_name, 'Aurum Jewellers', 'setup can pre-fill what InvyoX entered');
        assert.equal(ok.body.licence.payload.plan, 'pro');
        const claimed = await ctx.m.Store.findOne({ software_id: sid });
        assert.equal(claimed!.status, 'active');
        assert.equal(claimed!.business_name, 'Aurum Jewellers', 'an empty setup profile never wipes the issued name');
        assert.equal(claimed!.pin_hash, undefined, 'the PIN is single-use');

        assert.equal((await register('inst_sw2', newStoreKeys(), Date.now(), { software_id: sid, software_pin: pin })).body.code, 'invalid_software_id', 'one installation only');
        assert.equal((await register('inst_sw1', keys)).status, 200, 're-registration (rotation) needs no Software ID');

        // Reinstall on a new computer: the old installation is cut off, the new one claims the same ID
        const reopened = await req('POST', `/v1/console/stores/${claimed!.store_id}/reopen-setup`, { setup_within_days: 7 }, admin);
        assert.equal(reopened.body.store.waiting_for_setup, true);
        assert.match(reopened.body.pin, /^\d{6}$/, 'reopening issues a fresh PIN');
        assert.equal((await req('POST', '/v1/connector/heartbeat', {}, ok.body.connector_token)).status, 401, 'old installation cut off');
        assert.equal((await register('inst_sw1', keys)).body.code, 'software_id_required', 'and cannot silently re-claim');
        assert.equal((await register('inst_sw3', newStoreKeys(), Date.now(), { software_id: sid, software_pin: pin })).body.code, 'invalid_software_id', 'the old PIN is dead');
        const moved = await register('inst_sw3', newStoreKeys(), Date.now(), { software_id: sid, software_pin: reopened.body.pin });
        assert.equal(moved.status, 200);
        assert.equal(moved.body.store_id, claimed!.store_id, 'same store, history kept');

        // Expired and cancelled IDs
        const late = await req('POST', '/v1/console/software-ids', { business_name: 'Late Store' }, admin);
        await ctx.m.Store.updateOne({ store_id: late.body.store.store_id }, { $set: { claim_expires_at: new Date(Date.now() - 1000) } });
        assert.equal((await register('inst_sw4', newStoreKeys(), Date.now(), { software_id: late.body.store.software_id, software_pin: late.body.pin })).body.code, 'invalid_software_id', 'expired');
        assert.equal((await req('GET', `/v1/console/stores/${late.body.store.software_id}`, undefined, agent)).body.store.setup_window_expired, true);
        assert.equal((await req('POST', `/v1/console/stores/${late.body.store.store_id}/cancel-issue`, {}, admin)).status, 200);
        assert.equal((await req('GET', `/v1/console/stores/${late.body.store.software_id}`, undefined, agent)).status, 404);
        assert.equal((await req('POST', `/v1/console/stores/${claimed!.store_id}/cancel-issue`, {}, admin)).status, 409, 'a store in use cannot be cancelled');
      } finally {
        ctx.requireSoftwareId = false;
      }
    });

    test('5 wrong PINs lock an ID until an admin issues a new PIN', async () => {
      ctx.requireSoftwareId = true;
      try {
        const admin = await agentToken('admin.pin@invyox.test', 'admin');
        const issued = await req('POST', '/v1/console/software-ids', { business_name: 'PIN Store' }, admin);
        const { software_id: sid } = issued.body.store;
        const pin: string = issued.body.pin;
        const wrongPin = pin === '000000' ? '111111' : '000000';
        // Spread over different IPs, so the per-IP limit does not stop it — the per-ID lock does
        for (let i = 0; i < 5; i++) {
          const keys = newStoreKeys();
          const ts = Date.now();
          await fetch(`${base}/v1/connector/register`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${50 + i}` },
            body: JSON.stringify({ install_id: `inst_pin_${i}`, public_key: keys.publicPem, timestamp: ts, proof: crypto.sign(null, Buffer.from(`register:inst_pin_${i}:${ts}`), keys.privateKey).toString('base64'), software_id: sid, software_pin: wrongPin }),
          });
        }
        const view = (await req('GET', `/v1/console/stores/${sid}`, undefined, admin)).body.store;
        assert.equal(view.pin_locked, true);
        assert.equal((await register('inst_pin_ok', newStoreKeys(), Date.now(), { software_id: sid, software_pin: pin })).body.code, 'invalid_software_id', 'even the right PIN is refused while locked');
        assert.ok(await ctx.m.CloudAudit.exists({ action: 'software_id.pin_locked' }));
        const audits = JSON.stringify(await ctx.m.CloudAudit.find({ store_id: view.store_id }).lean());
        assert.ok(!/"(software_)?pin"\s*:/.test(audits), 'PINs never reach the audit log');

        const reset = await req('POST', `/v1/console/stores/${view.store_id}/reset-pin`, {}, admin);
        assert.equal(reset.status, 200);
        assert.equal(reset.body.store.pin_locked, false);
        assert.equal((await register('inst_pin_ok', newStoreKeys(), Date.now(), { software_id: sid, software_pin: pin })).body.code, 'invalid_software_id', 'old PIN dead after reset');
        assert.equal((await register('inst_pin_new', newStoreKeys(), Date.now(), { software_id: sid, software_pin: reset.body.pin })).status, 200);
        assert.equal((await req('POST', `/v1/console/stores/${view.store_id}/reset-pin`, {}, admin)).status, 409, 'no PIN once set up');
      } finally {
        ctx.requireSoftwareId = false;
      }
    });

    test('wrong Software IDs are rate-limited per client IP', async () => {
      ctx.requireSoftwareId = true;
      try {
        const keys = newStoreKeys();
        const attempt = (ip: string, sid: string) => {
          const ts = Date.now();
          return fetch(`${base}/v1/connector/register`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
            body: JSON.stringify({ install_id: 'inst_guess', public_key: keys.publicPem, timestamp: ts, proof: crypto.sign(null, Buffer.from(`register:inst_guess:${ts}`), keys.privateKey).toString('base64'), software_id: sid }),
          });
        };
        for (let i = 0; i < 10; i++) assert.equal((await attempt('198.51.100.7', `IX${10000 + i}`)).status, 403);
        assert.equal((await attempt('198.51.100.7', 'IX20000')).status, 429);
        assert.equal((await attempt('198.51.100.8', 'IX20000')).status, 403, 'other clients unaffected');
      } finally {
        ctx.requireSoftwareId = false;
      }
    });

    test('a connected store can apply a new code later (plan change), once', async () => {
      const admin = await agentToken('admin.up@invyox.test', 'admin');
      const { body } = await register('inst_upgrade');
      assert.equal((await ctx.m.Store.findOne({ store_id: body.store_id }))!.plan, 'trial');
      const issued = await req('POST', '/v1/console/enrollments', { label: 'Upgrade to pro', plan: 'pro' }, admin);
      assert.equal((await req('POST', '/v1/connector/enrollment', { enrollment_code: 'AAAA-BBBB-CCCC' }, body.connector_token)).status, 403);
      const ok = await req('POST', '/v1/connector/enrollment', { enrollment_code: issued.body.code }, body.connector_token);
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(ok.body.plan, 'pro');
      assert.equal(ok.body.licence.payload.plan, 'pro', 'fresh licence carries the new plan');
      assert.equal((await ctx.m.Store.findOne({ store_id: body.store_id }))!.plan, 'pro');
      assert.equal((await req('POST', '/v1/connector/enrollment', { enrollment_code: issued.body.code }, body.connector_token)).status, 403, 'single use');
      assert.equal((await req('POST', '/v1/connector/enrollment', { enrollment_code: issued.body.code })).status, 401, 'needs the connector token');
    });

    test('/register is rate-limited per client IP', async () => {
      const saved = ctx.registerLimit;
      ctx.registerLimit = { max: 3, windowMs: 60_000 };
      try {
        const from = (ip: string) => fetch(`${base}/v1/connector/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: '{}' });
        for (let i = 0; i < 3; i++) assert.equal((await from('203.0.113.9')).status, 400);
        assert.equal((await from('203.0.113.9')).status, 429);
        assert.equal((await from('203.0.113.10')).status, 400, 'other clients are unaffected');
      } finally {
        ctx.registerLimit = saved;
      }
    });
  });

  describe('add-on registry', () => {
    const manifest = { id: 'karigar-report', name: 'Karigar report', version: '1.0.0', description: '', data: ['inventory'], roles: ['admin'], reports: [{ id: 'by-karigar', title: 'By karigar', data: ['inventory'] }], widgets: [] };
    const code = 'var plugin = { reports: { "by-karigar": function (d) { return { columns: [], rows: [] }; } } };';

    test('admins upload versions that the cloud validates and signs', async () => {
      const admin = await agentToken('admin.pl@invyox.test', 'admin');
      const agent = await agentToken('agent.pl@invyox.test');
      assert.equal((await req('POST', '/v1/console/plugins', { manifest, code }, agent)).status, 403);
      assert.equal((await req('POST', '/v1/console/plugins', { manifest: { ...manifest, data: ['bank'] }, code }, admin)).status, 400);
      assert.equal((await req('POST', '/v1/console/plugins', { manifest, code: 'var plugin = {' }, admin)).status, 400, 'code must parse');
      const up = await req('POST', '/v1/console/plugins', { manifest, code, notes: 'Ticket #12' }, admin);
      assert.equal(up.status, 201, JSON.stringify(up.body));
      assert.equal((await req('POST', '/v1/console/plugins', { manifest, code }, admin)).status, 409, 'versions are immutable');
      const stored = await ctx.m.PluginPackage.findOne({ plugin_id: 'karigar-report' });
      const sha = crypto.createHash('sha256').update(code).digest('hex');
      assert.ok(crypto.verify(null, Buffer.from(canonicalJson({ kind: 'invento-plugin', manifest: stored!.manifest, code_sha256: sha })), crypto.createPublicKey(ctx.signer.publicKeyPem), Buffer.from(stored!.signature, 'base64')));
      assert.equal((await req('GET', '/v1/console/plugins', undefined, agent)).body.plugins[0].code, undefined, 'list omits code');
    });

    test('installs ship the registered package only; withdrawn versions cannot be installed', async () => {
      const { body } = await register('inst_pl');
      const admin = await agentToken('admin.pl2@invyox.test', 'admin');
      const session_id = await openSession(body.connector_token, 'PPPP-5555', ['plugins']);
      await req('POST', '/v1/console/sessions/redeem', { code: 'PPPP5555' }, admin);
      const bogus = await req('POST', '/v1/console/commands', { session_id, type: 'plugin.install', payload: { package: { manifest, code: 'evil()', signature: 'x' } }, reason: 'x' }, admin);
      assert.equal(bogus.status, 400, 'agents cannot send their own code');
      const ok = await req('POST', '/v1/console/commands', { session_id, type: 'plugin.install', payload: { plugin_id: 'karigar-report', version: '1.0.0' }, reason: 'Owner asked' }, admin);
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
      assert.deepEqual(ok.body.command.envelope.payload, { plugin_id: 'karigar-report', version: '1.0.0', name: 'Karigar report' }, 'console shows which add-on, not the code');
      const hb = await req('POST', '/v1/connector/heartbeat', {}, body.connector_token);
      assert.equal(hb.body.commands[0].envelope.payload.package.code, code, 'the store receives the signed registry package');
      await req('POST', `/v1/connector/commands/${ok.body.command.command_id}/result`, { status: 'succeeded', result: { changed: [] } }, body.connector_token);
      const store = await req('GET', `/v1/console/stores/${body.store_id}`, undefined, admin);
      assert.equal(store.body.plugins[0].plugin_id, 'karigar-report');

      await req('POST', '/v1/console/plugins/karigar-report/1.0.0/withdraw', {}, admin);
      assert.equal((await req('POST', '/v1/console/commands', { session_id, type: 'plugin.install', payload: { plugin_id: 'karigar-report', version: '1.0.0' }, reason: 'x' }, admin)).status, 400);
    });
  });

  describe('tickets', () => {
    test('owner message is classified into a structured ticket, idempotently', async () => {
      const { body } = await register('inst_t');
      const msg = { client_message_id: 'cm_1', body: 'Invoice print margin is cut off on the thermal printer', author: { id: 'u1', name: 'Ramesh' }, context: { page: '/billing', customer_list: ['secret'] } };
      const r = await req('POST', '/v1/connector/tickets/messages', msg, body.connector_token);
      assert.equal(r.status, 201);
      assert.equal(r.body.ticket.category, 'hardware');
      assert.equal(r.body.ticket.module, 'billing');
      assert.equal(r.body.ticket.messages.length, 2, 'owner message + AI reply');
      const retry = await req('POST', '/v1/connector/tickets/messages', msg, body.connector_token);
      assert.equal(retry.body.ticket.ticket_id, r.body.ticket.ticket_id);
      assert.equal(await ctx.m.SupportTicket.countDocuments({ store_id: body.store_id }), 1);
      const stored = await ctx.m.SupportTicket.findOne({ store_id: body.store_id }).lean() as any;
      assert.equal(stored.context.customer_list, undefined, 'only safe context is kept');

      const agent = await agentToken('agent.t@invyox.test');
      const list = await req('GET', '/v1/console/tickets?category=hardware&business_type=jewellery', undefined, agent);
      assert.ok(list.body.tickets.some((t: any) => t.ticket_id === r.body.ticket.ticket_id && t.business_name === 'Shree Test Jewellers'));
      assert.equal((await req('GET', '/v1/console/tickets?category=bug', undefined, agent)).body.tickets.filter((t: any) => t.store_id === body.store_id).length, 0);
      await req('POST', `/v1/console/tickets/${r.body.ticket.ticket_id}/reply`, { body: 'Set margin to 2mm in Settings' }, agent);
      const owner = await req('GET', '/v1/connector/tickets', undefined, body.connector_token);
      assert.equal(owner.body.tickets[0].status, 'waiting_on_owner', 'an agent reply waits on the owner by default');
      assert.equal(owner.body.tickets[0].messages.at(-1).author.kind, 'agent');
    });

    test('retention: resolved tickets are scheduled for deletion and reopening cancels it', async () => {
      const { body } = await register('inst_ret');
      const agent = await agentToken('agent.ret@invyox.test');
      const t = (await req('POST', '/v1/connector/tickets/messages', { client_message_id: 'cm_ret1', body: 'how do I print tags?' }, body.connector_token)).body.ticket;
      const daysUntil = (d: Date | undefined) => (d ? (new Date(d).getTime() - Date.now()) / 86_400_000 : null);

      await req('PATCH', `/v1/console/tickets/${t.ticket_id}`, { status: 'resolved' }, agent);
      let doc = await ctx.m.SupportTicket.findOne({ ticket_id: t.ticket_id });
      assert.ok(daysUntil(doc!.purge_at)! > 364 && daysUntil(doc!.purge_at)! <= 365);

      await req('POST', '/v1/connector/tickets/messages', { client_message_id: 'cm_ret2', ticket_id: t.ticket_id, body: 'still not working' }, body.connector_token);
      doc = await ctx.m.SupportTicket.findOne({ ticket_id: t.ticket_id });
      assert.equal(doc!.status, 'open');
      assert.equal(doc!.purge_at, undefined, 'owner reopening cancels deletion');

      await req('PATCH', `/v1/console/tickets/${t.ticket_id}`, { status: 'closed' }, agent);
      await req('POST', `/v1/console/tickets/${t.ticket_id}/reply`, { body: 'Reopening to follow up' }, agent);
      assert.equal((await ctx.m.SupportTicket.findOne({ ticket_id: t.ticket_id }))!.purge_at, undefined, 'agent reply cancels deletion');

      const ev = await ctx.m.CloudAudit.findOne({ store_id: body.store_id }).sort({ createdAt: -1 });
      assert.ok(daysUntil(ev!.purge_at)! > 729, 'audit kept ~2 years');
      for (const model of [ctx.m.SupportTicket, ctx.m.CloudAudit, ctx.m.SupportSession, ctx.m.RemoteCommand]) {
        const ttl = (await model.collection.indexes()).find((i: any) => i.key.purge_at === 1);
        assert.equal(ttl?.expireAfterSeconds, 0, `${model.modelName} has a TTL index`);
      }
    });

    test('console APIs need a console sign-in', async () => {
      assert.equal((await req('GET', '/v1/console/stores')).status, 401);
      assert.equal((await req('GET', '/v1/console/stores', undefined, 'forged')).status, 401);
    });
  });

  describe('support sessions and commands', () => {
    test('codes are single-use; commands are scope-checked, signed and agent-bound', async () => {
      const { body } = await register('inst_s');
      const agent = await agentToken('agent.s@invyox.test');
      const other = await agentToken('other.s@invyox.test');
      const session_id = await openSession(body.connector_token, 'ABCD-EFGH', ['diagnostics', 'config.update']);

      const redeemed = await req('POST', '/v1/console/sessions/redeem', { code: 'abcd efgh' }, agent);
      assert.equal(redeemed.status, 200);
      assert.deepEqual(redeemed.body.session.scopes, ['diagnostics', 'config.update']);
      assert.equal((await req('POST', '/v1/console/sessions/redeem', { code: 'ABCD-EFGH' }, other)).status, 404, 'single use');

      const cmdBody = { session_id, type: 'support_preferences.update', payload: { contact_channel: 'whatsapp' }, reason: 'Owner asked for WhatsApp' };
      assert.equal((await req('POST', '/v1/console/commands', cmdBody, other)).status, 403, 'only the joining agent');
      assert.equal((await req('POST', '/v1/console/commands', { ...cmdBody, reason: '' }, agent)).status, 400, 'reason required');
      const issued = await req('POST', '/v1/console/commands', cmdBody, agent);
      assert.equal(issued.status, 201);

      const hb = await req('POST', '/v1/connector/heartbeat', {}, body.connector_token);
      assert.equal(hb.body.commands.length, 1);
      assert.equal(hb.body.next_heartbeat_s, ctx.activePollS, 'fast polling during a session');
      assert.equal(hb.body.sessions[0].status, 'active');
      const { envelope, signature } = hb.body.commands[0];
      assert.equal(envelope.store_id, body.store_id);
      const ok = crypto.verify(null, Buffer.from(canonicalJson(envelope)), crypto.createPublicKey(ctx.signer.publicKeyPem), Buffer.from(signature, 'base64'));
      assert.ok(ok, 'signature verifies with the cloud public key');
      assert.equal((await req('POST', '/v1/connector/heartbeat', {}, body.connector_token)).body.commands.length, 0, 'delivered once');

      await req('POST', `/v1/connector/commands/${envelope.command_id}/result`, { status: 'succeeded', result: { changed: ['contact_channel'] } }, body.connector_token);
      await req('POST', `/v1/connector/commands/${envelope.command_id}/result`, { status: 'awaiting_approval' }, body.connector_token);
      assert.equal((await ctx.m.RemoteCommand.findOne({ command_id: envelope.command_id }))!.status, 'succeeded', 'final states are final');
    });

    test('diagnostic results are stored as expiring bundles, separate from the command', async () => {
      const { body } = await register('inst_diag');
      const agent = await agentToken('agent.diag@invyox.test');
      const session_id = await openSession(body.connector_token, 'DDDD-4444', ['diagnostics']);
      await req('POST', '/v1/console/sessions/redeem', { code: 'DDDD4444' }, agent);
      const issued = await req('POST', '/v1/console/commands', { session_id, type: 'diagnostics.request', payload: {}, reason: 'Printer issue' }, agent);
      assert.equal(issued.status, 201);
      const id = issued.body.command.command_id;
      assert.equal((await req('POST', `/v1/connector/commands/${id}/result`, { status: 'succeeded', result: {} }, body.connector_token)).status, 400, 'bundle required');
      const bundle = { generated_at: new Date().toISOString(), app: { version: '2.0.0' }, database: { state: 'connected' } };
      assert.equal((await req('POST', `/v1/connector/commands/${id}/result`, { status: 'succeeded', result: { bundle } }, body.connector_token)).status, 200);

      const cmd = await ctx.m.RemoteCommand.findOne({ command_id: id }).lean() as any;
      assert.deepEqual(cmd.result.sections, ['app', 'database']);
      assert.equal(cmd.result.bundle, undefined, 'report data is not copied into the command');
      const list = await req('GET', `/v1/console/diagnostics?store_id=${body.store_id}`, undefined, agent);
      assert.equal(list.body.diagnostics.length, 1);
      assert.equal(list.body.diagnostics[0].data, undefined, 'listing omits report data');
      const one = await req('GET', `/v1/console/diagnostics/${cmd.result.bundle_id}`, undefined, agent);
      assert.deepEqual(one.body.diagnostic.data, bundle);
      const days = (new Date(one.body.diagnostic.expires_at).getTime() - Date.now()) / 86_400_000;
      assert.ok(days > 29 && days <= 30, `expires in ~30 days (${days})`);
      assert.ok(await ctx.m.CloudAudit.exists({ action: 'diagnostics.viewed', store_id: body.store_id }), 'viewing is audited');
      const ttl = (await ctx.m.DiagnosticBundle.collection.indexes()).find((i: any) => i.key.expires_at === 1);
      assert.equal(ttl?.expireAfterSeconds, 0);
    });

    test('cloud refuses commands outside the approved scope', async () => {
      const { body } = await register('inst_scope');
      const agent = await agentToken('agent.scope@invyox.test');
      const session_id = await openSession(body.connector_token, 'JKMN-PQRS', ['diagnostics']);
      await req('POST', '/v1/console/sessions/redeem', { code: 'JKMN-PQRS' }, agent);
      const r = await req('POST', '/v1/console/commands', { session_id, type: 'support_preferences.update', payload: { contact_channel: 'phone' }, reason: 'x' }, agent);
      assert.equal(r.status, 403);
      assert.equal(await ctx.m.RemoteCommand.countDocuments({ session_id }), 0);
    });

    test('expired codes cannot be redeemed and wrong guesses are rate-limited', async () => {
      const { body } = await register('inst_x');
      await openSession(body.connector_token, 'TUVW-XYZ2', ['diagnostics']);
      await ctx.m.SupportSession.updateOne({ code_hash: sha256('TUVWXYZ2') }, { $set: { expires_at: new Date(Date.now() - 1000) } });
      const agent = await agentToken('agent.x@invyox.test');
      assert.equal((await req('POST', '/v1/console/sessions/redeem', { code: 'TUVW-XYZ2' }, agent)).status, 404);
      for (let i = 0; i < 9; i++) await req('POST', '/v1/console/sessions/redeem', { code: `WRONG${i}AA` }, agent);
      assert.equal((await req('POST', '/v1/console/sessions/redeem', { code: 'WRONGAAA' }, agent)).status, 429);
    });

    test('owner revocation cancels queued commands and blocks new ones', async () => {
      const { body } = await register('inst_r');
      const agent = await agentToken('agent.r@invyox.test');
      const session_id = await openSession(body.connector_token, 'RRRR-2222', ['config.update']);
      await req('POST', '/v1/console/sessions/redeem', { code: 'RRRR2222' }, agent);
      const cmd = { session_id, type: 'support_preferences.update', payload: { language: 'hi' }, reason: 'x' };
      const issued = await req('POST', '/v1/console/commands', cmd, agent);
      await req('POST', `/v1/connector/sessions/${session_id}/revoke`, { revoked_by: { id: 'u1', name: 'Owner' } }, body.connector_token);
      const after = await ctx.m.RemoteCommand.findOne({ command_id: issued.body.command.command_id });
      assert.equal(after!.status, 'rejected');
      assert.equal((await req('POST', '/v1/console/commands', cmd, agent)).status, 409);
      assert.equal((await req('POST', '/v1/connector/heartbeat', {}, body.connector_token)).body.commands.length, 0);
    });

    test('a ticket from another store cannot be attached to a command', async () => {
      const a = (await register('inst_ta')).body;
      const b = (await register('inst_tb')).body;
      const t = await req('POST', '/v1/connector/tickets/messages', { client_message_id: 'cm_tb', body: 'how to add stock?' }, b.connector_token);
      const agent = await agentToken('agent.tt@invyox.test');
      const session_id = await openSession(a.connector_token, 'TTTT-3333', ['config.update']);
      await req('POST', '/v1/console/sessions/redeem', { code: 'TTTT3333' }, agent);
      const r = await req('POST', '/v1/console/commands', { session_id, type: 'support_preferences.update', payload: { language: 'gu' }, reason: 'x', ticket_id: t.body.ticket.ticket_id }, agent);
      assert.equal(r.status, 400);
    });
  });
});
