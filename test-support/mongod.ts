/**
 * Starts a throwaway mongod for tests (temporary data dir, random localhost port) and removes it after.
 * Needs a `mongod` binary on PATH (or MONGOD_BIN). Used by backend/ and cloud/ tests.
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

export const mongodAvailable = (): boolean => {
  try { execFileSync(process.env.MONGOD_BIN || 'mongod', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
};

export interface TestMongo { uri: (db: string) => string; stop: () => Promise<void> }

export const startMongo = async (): Promise<TestMongo> => {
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
