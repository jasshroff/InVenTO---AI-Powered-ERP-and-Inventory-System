import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import crypto from 'crypto';
import { Connection } from 'mongoose';
import { cloudModels } from './models';
import { loadSigner } from './signing';
import { keywordClassifier, TicketClassifier } from './classify';
import { CloudContext } from './context';
import { backfillSoftwareIds } from './softwareId';
import connectorRoutes from './routes/connector';
import consoleRoutes from './routes/console';
import { PROTOCOL_VERSION } from './protocol';

/**
 * Bring an older database's indexes up to date before the models build theirs. Software IDs are now
 * issued before any installation exists, so `install_id` became optional (sparse unique).
 */
const migrateIndexes = async (conn: Connection) => {
  const stores = conn.db?.collection('stores');
  if (!stores) return;
  const indexes = await stores.indexes().catch(() => [] as any[]);
  if (indexes.some((i: any) => i.name === 'install_id_1' && !i.sparse)) {
    await stores.dropIndex('install_id_1');
    console.log('Migrated stores.install_id index to sparse (Software IDs issued before setup)');
  }
};

export interface CloudOptions {
  conn: Connection;
  signingKey?: string;          // PEM; defaults to INVYOX_SIGNING_PRIVATE_KEY / dev key in the DB
  classifier?: TicketClassifier;
  jwtSecret?: string;
  heartbeatIntervalS?: number;
  activePollS?: number;
  requireSoftwareId?: boolean;
  registerLimit?: { max: number; windowMs: number };
  retention?: Partial<CloudContext['retention']>;
  licenceLeaseDays?: number;
  softwareIdPrefix?: string;
}

/** Build the InvyoX Cloud app (connector API, console API and console UI) on a given database. */
export const createCloudApp = async (opts: CloudOptions) => {
  await migrateIndexes(opts.conn);
  const m = cloudModels(opts.conn);
  await Promise.all(Object.values(m).map(model => model.init()));
  const jwtSecret = opts.jwtSecret || process.env.CONSOLE_JWT_SECRET || '';
  if (!jwtSecret && process.env.NODE_ENV === 'production') throw new Error('CONSOLE_JWT_SECRET is required in production');
  const ctx: CloudContext = {
    m,
    signer: await loadSigner(m, opts.signingKey),
    classifier: opts.classifier || keywordClassifier,
    // Dev fallback: a per-process secret (console sign-ins end when the cloud restarts)
    jwtSecret: jwtSecret || crypto.randomBytes(32).toString('hex'),
    heartbeatIntervalS: opts.heartbeatIntervalS ?? Number(process.env.HEARTBEAT_INTERVAL_S || 60),
    activePollS: opts.activePollS ?? Number(process.env.ACTIVE_POLL_S || 5),
    // Strict: a new installation must claim a Software ID issued in the console. Only for development
    // can it be switched off (INVYOX_REQUIRE_SOFTWARE_ID=false).
    requireSoftwareId: opts.requireSoftwareId ?? process.env.INVYOX_REQUIRE_SOFTWARE_ID !== 'false',
    registerLimit: opts.registerLimit ?? { max: Number(process.env.REGISTER_RATE_LIMIT || 30), windowMs: 15 * 60 * 1000 },
    retention: {
      diagnosticsDays: Number(process.env.DIAGNOSTIC_RETENTION_DAYS || 30),
      ticketDays: Number(process.env.TICKET_RETENTION_DAYS || 365),
      auditDays: Number(process.env.AUDIT_RETENTION_DAYS || 730),
      ...opts.retention,
    },
    licenceLeaseDays: opts.licenceLeaseDays ?? Number(process.env.LICENCE_LEASE_DAYS || 30),
    softwareIdPrefix: (opts.softwareIdPrefix ?? process.env.SOFTWARE_ID_PREFIX ?? 'IX').toUpperCase(),
  };
  if (!/^[A-Z]{2}$/.test(ctx.softwareIdPrefix)) throw new Error('SOFTWARE_ID_PREFIX must be exactly two letters, e.g. IX');
  await backfillSoftwareIds(m, ctx.softwareIdPrefix);
  if (!ctx.requireSoftwareId) console.warn('⚠️  Software IDs are not required — any installation can register (INVYOX_REQUIRE_SOFTWARE_ID=false). Development only.');

  const app = express();
  // Client IP (for the /register rate limit) comes from X-Forwarded-For only through trusted proxies.
  // Default: one hop (InvyoX's load balancer). Set TRUST_PROXY=0 if the cloud is exposed directly.
  const trust = process.env.TRUST_PROXY ?? '1';
  app.set('trust proxy', /^\d+$/.test(trust) ? Number(trust) : trust);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));   // add-on uploads carry up to 200 KB of code

  app.get('/v1/meta', (_req, res) => {
    res.json({ service: 'invyox-cloud', protocol_version: PROTOCOL_VERSION, cloud_public_key: ctx.signer.publicKeyPem });
  });
  app.use('/v1/connector', connectorRoutes(ctx));
  app.use('/v1/console', consoleRoutes(ctx));
  app.use('/console', express.static(path.resolve(__dirname, '../public')));
  app.get('/', (_req, res) => res.redirect('/console/'));

  app.use((_req, res) => { res.status(404).json({ error: 'Not found.' }); });
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === 'entity.parse.failed') { res.status(400).json({ error: 'Request body is not valid JSON.' }); return; }
    if (err?.type === 'entity.too.large') { res.status(413).json({ error: 'Request is too large.' }); return; }
    console.error('Cloud error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return { app, ctx };
};
