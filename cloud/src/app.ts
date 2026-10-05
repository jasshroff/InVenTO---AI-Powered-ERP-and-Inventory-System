import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import crypto from 'crypto';
import { Connection } from 'mongoose';
import { cloudModels } from './models';
import { loadSigner } from './signing';
import { TicketClassifier } from './classify';
import { classifierFromEnv } from './classify-claude';
import { CloudContext, Features } from './context';
import { backfillSoftwareIds } from './softwareId';
import connectorRoutes from './routes/connector';
import consoleRoutes from './routes/console';
import staffRoutes from './routes/staff';
import inboxRoutes from './routes/inbox';
import productRoutes from './routes/product';
import releaseRoutes from './routes/releases';
import crmRoutes, { ensureDefaultPipeline } from './routes/crm';
import opsRoutes from './routes/ops';
import { PROTOCOL_VERSION } from './protocol';
import { ApiError, Logger, asyncRouter, createLimiter, createLogger, createMetrics, errorHandler, requestContext } from './http';
import { consoleGate, createRegistry } from './console-kit';
import { createSecretBox, loadDevConsoleSecret } from './secrets';
import { createEventBus, runScheduledAutomation } from './crm/events';
import { PROVIDERS } from './crm/integrations';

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
  features?: Partial<Features>;
  dualControl?: string[];
  auth?: Partial<CloudContext['auth']>;
  logger?: Logger;
  /** Background workers (CRM outbox, scheduled automation). Off in tests, which drain explicitly. */
  workers?: boolean;
}

const flag = (v: string | undefined, def: boolean) => (v === undefined || v === '' ? def : v === 'true' || v === '1');

/** Strict headers for the console page: scripts and styles only from this origin (no inline code). */
const CONSOLE_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "connect-src 'self'",
  "font-src 'self'", "form-action 'self'", "frame-ancestors 'none'", "base-uri 'none'", 'upgrade-insecure-requests',
].join('; ');

const consoleHeaders = (req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Content-Security-Policy', req.secure ? CONSOLE_CSP : CONSOLE_CSP.replace('; upgrade-insecure-requests', ''));
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
};

/** Build the InvyoX Cloud app (connector API, console API and console UI) on a given database. */
export const createCloudApp = async (opts: CloudOptions) => {
  await migrateIndexes(opts.conn);
  const m = cloudModels(opts.conn);
  await Promise.all(Object.values(m).map(model => model.init()));
  const jwtSecret = opts.jwtSecret || process.env.CONSOLE_JWT_SECRET || '';
  if (!jwtSecret && process.env.NODE_ENV === 'production') throw new Error('CONSOLE_JWT_SECRET is required in production');
  const secret = jwtSecret || await loadDevConsoleSecret(m);
  const logger = opts.logger || createLogger();
  const metrics = createMetrics();
  const ctx = {
    m,
    signer: await loadSigner(m, opts.signingKey),
    classifier: opts.classifier || classifierFromEnv(logger),
    // Dev fallback: a secret generated once and kept in the cloud DB (survives restarts and rebuilds)
    jwtSecret: secret,
    box: createSecretBox(process.env.CONSOLE_SECRET_KEY || secret),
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
      attachmentDays: Number(process.env.ATTACHMENT_RETENTION_DAYS || 180),
      ...opts.retention,
    },
    licenceLeaseDays: opts.licenceLeaseDays ?? Number(process.env.LICENCE_LEASE_DAYS || 30),
    softwareIdPrefix: (opts.softwareIdPrefix ?? process.env.SOFTWARE_ID_PREFIX ?? 'IX').toUpperCase(),
    auth: {
      idleMinutes: Number(process.env.CONSOLE_IDLE_MINUTES || 60),
      absoluteHours: Number(process.env.CONSOLE_SESSION_HOURS || 12),
      cookieSecure: process.env.CONSOLE_COOKIE_SECURE === undefined ? 'auto' as const : process.env.CONSOLE_COOKIE_SECURE === 'true',
      allowedOrigins: String(process.env.CONSOLE_ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean),
      ...opts.auth,
    },
    dualControl: new Set(opts.dualControl ?? String(process.env.CONSOLE_DUAL_CONTROL ?? 'agent.create_privileged,agent.grant_privileged,agent.reset_mfa').split(',').map(x => x.trim()).filter(Boolean)),
    features: {
      crm: flag(process.env.CRM_ENABLED, true),
      crm_automation: flag(process.env.CRM_AUTOMATION_ENABLED, true),
      // External providers stay off until a provider is chosen and configured (mock only meanwhile)
      crm_integrations: flag(process.env.CRM_INTEGRATIONS_ENABLED, false),
      releases: flag(process.env.RELEASES_ENABLED, true),
      ...opts.features,
    },
    logger,
    metrics,
  } as Omit<CloudContext, 'events'> as CloudContext;
  ctx.events = createEventBus(ctx);
  if (!/^[A-Z]{2}$/.test(ctx.softwareIdPrefix)) throw new Error('SOFTWARE_ID_PREFIX must be exactly two letters, e.g. IX');
  await backfillSoftwareIds(m, ctx.softwareIdPrefix);
  await ensureDefaultPipeline(ctx);
  if (!ctx.requireSoftwareId) console.warn('⚠️  Software IDs are not required — any installation can register (INVYOX_REQUIRE_SOFTWARE_ID=false). Development only.');

  const app = express();
  // Client IP (for the /register rate limit) comes from X-Forwarded-For only through trusted proxies.
  // Default: one hop (InvyoX's load balancer). Set TRUST_PROXY=0 if the cloud is exposed directly.
  const trust = process.env.TRUST_PROXY ?? '1';
  app.set('trust proxy', /^\d+$/.test(trust) ? Number(trust) : trust);
  app.disable('x-powered-by');
  app.use(requestContext(metrics, logger));

  // Provider webhooks: raw body (the signature covers exact bytes), small, rate-limited, outside console auth.
  // The connection id in the URL is not authentication — the provider signature is.
  const webhookLimit = createLimiter(120, 60_000);
  const webhooks = asyncRouter();
  webhooks.post('/:provider/webhooks/:connectionId', express.raw({ type: '*/*', limit: '256kb' }), async (req: Request, res: Response) => {
    const provider = PROVIDERS[String(req.params.provider)];
    const id = String(req.params.connectionId);
    if (!webhookLimit.hit(id)) throw new ApiError(429, 'rate_limited', 'Too many webhook deliveries.');
    if (!ctx.features.crm || !ctx.features.crm_integrations) throw new ApiError(503, 'feature_disabled', 'Integrations are switched off.');
    const integ: any = provider ? await m.CrmIntegration.findOne({ integration_id: id, provider: provider.id, status: 'connected' }).lean() : null;
    if (!integ?.webhook_secret_enc || !Buffer.isBuffer(req.body)) throw new ApiError(401, 'invalid_signature', 'Webhook not accepted.');
    let verified;
    try { verified = provider!.verifyWebhook(req.body, req.headers, ctx.box.open(integ.webhook_secret_enc)); } catch (err: any) {
      logger.log('warn', 'webhook rejected', { integration_id: id, reason: String(err?.message || err) });
      throw new ApiError(401, 'invalid_signature', 'Webhook not accepted.');
    }
    // Durable before acknowledging; the provider's event id makes replays a no-op
    await ctx.events.emit(`webhook.${provider!.id}`, { type: verified.type, data: verified.payload }, { event_id: `webhook.${provider!.id}:${id}:${verified.event_id}`, source: `webhook:${provider!.id}`, target_id: id });
    res.json({ received: true });
  });
  app.use('/v1/integrations', webhooks);

  // Attachments carry base64 files; everything else stays at 1 MB
  app.use(['/v1/connector/tickets/:id/attachments', '/v1/console/tickets/:id/attachments'], express.json({ limit: '4mb' }));
  app.use(express.json({ limit: '1mb' }));   // add-on uploads carry up to 200 KB of code

  app.get('/v1/meta', (_req, res) => {
    res.json({ service: 'invyox-cloud', protocol_version: PROTOCOL_VERSION, cloud_public_key: ctx.signer.publicKeyPem });
  });
  app.use('/v1/connector', connectorRoutes(ctx));

  const registry = createRegistry();
  const consoleApi = express.Router();
  consoleApi.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); next(); });
  consoleApi.use(consoleGate(ctx, registry));
  consoleApi.use(staffRoutes(ctx, registry));
  consoleApi.use(consoleRoutes(ctx, registry));
  consoleApi.use(inboxRoutes(ctx, registry));
  consoleApi.use(productRoutes(ctx, registry));
  consoleApi.use(releaseRoutes(ctx, registry));
  consoleApi.use(opsRoutes(ctx, registry));
  consoleApi.use('/crm', crmRoutes(ctx, registry));
  app.use('/v1/console', consoleApi);

  app.use('/console', consoleHeaders, express.static(path.resolve(__dirname, '../public'), { index: 'index.html', fallthrough: true }));
  app.get('/', (_req, res) => res.redirect('/console/'));

  app.use((_req, res) => { res.status(404).json({ code: 'not_found', error: 'Not found.' }); });
  app.use(errorHandler(logger));

  // Background work: CRM outbox consumer and time-based automation
  const timers: NodeJS.Timeout[] = [];
  if (opts.workers ?? process.env.NODE_ENV !== 'test') {
    let draining = false;
    timers.push(setInterval(() => {
      if (draining) return;
      draining = true;
      ctx.events.drain(200).catch(err => logger.log('error', 'crm drain failed', { message: String(err?.message || err) })).finally(() => { draining = false; });
    }, 3000));
    timers.push(setInterval(() => { runScheduledAutomation(ctx).catch(err => logger.log('error', 'automation failed', { message: String(err?.message || err) })); }, 15 * 60_000));
    for (const t of timers) t.unref();
  }

  return { app, ctx, registry, stop: () => timers.forEach(clearInterval) };
};
