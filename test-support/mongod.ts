/**
 * Starts a throwaway mongod for tests (temporary data dir, random localhost port) and removes it after.
 * Needs a `mongod` binary on PATH (or MONGOD_BIN). Used by backend/ and cloud/ tests.
 * In CI, set TEST_MONGO_URI (e.g. mongodb://127.0.0.1:27017) to use a MongoDB service container instead;
 * each run then uses uniquely named databases, dropped at the end.
 */
import { spawn, ChildProcess, execFileSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

const freePort = () => new Promise<number>((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => {
    const port = (srv.address() as net.AddressInfo).port;
    srv.close(() => resolve(port));
  });
  srv.on('error', reject);
});

const external = () => (process.env.TEST_MONGO_URI || '').replace(/\/+$/, '');

export const mongodAvailable = (): boolean => {
  if (external()) return true;
  try { execFileSync(process.env.MONGOD_BIN || 'mongod', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
};

export interface TestMongo { uri: (db: string) => string; stop: () => Promise<void> }

export const startMongo = async (): Promise<TestMongo> => {
  if (external()) {
    const run = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    return {
      uri: db => `${external()}/${run}_${db}`,
      stop: async () => {
        // Drop this run's databases on the shared server (best effort)
        // The driver comes from the package running the tests (backend/ or cloud/)
        const { MongoClient } = require(require.resolve('mongodb', { paths: [process.cwd()] }));
        const client = await MongoClient.connect(external()).catch(() => null);
        if (!client) return;
        const { databases } = await client.db().admin().listDatabases({ nameOnly: true });
        for (const { name } of databases) if (name.startsWith(`${run}_`)) await client.db(name).dropDatabase().catch(() => undefined);
        await client.close();
      },
    };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invento-test-mongo-'));
  const port = await freePort();
  const proc: ChildProcess = spawn(process.env.MONGOD_BIN || 'mongod', ['--dbpath', dir, '--port', String(port), '--bind_ip', '127.0.0.1', '--quiet'], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('mongod did not start in 20s')), 20_000);
    let buf = '';
    proc.stdout!.on('data', (d: Buffer) => {
      buf += d.toString();
      if (buf.includes('Waiting for connections')) { clearTimeout(timeout); resolve(); }
    });
    proc.on('exit', code => { clearTimeout(timeout); reject(new Error(`mongod exited (${code}): ${buf.slice(-500)}`)); });
  });
  return {
    uri: db => `mongodb://127.0.0.1:${port}/${db}`,
    stop: async () => {
      proc.removeAllListeners('exit');
      await new Promise<void>(resolve => { proc.once('exit', () => resolve()); proc.kill('SIGTERM'); });
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
};
