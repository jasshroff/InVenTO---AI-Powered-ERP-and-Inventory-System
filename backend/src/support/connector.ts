import os from 'os';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { getSettings } from '../utils/settings';
import { modulesOf } from '../utils/storeConfig';
import { broadcastSystem } from '../utils/realtime';
import { SCOPE_IDS, SOFTWARE_ID_RE, isScope, normalizeSoftwareId } from './protocol';
import { hashCode, keyFingerprint, newDeviceKeys, newSupportCode, seal, signWithDeviceKey, unseal } from './crypto';
import { AuditEvent, ClientDevice, ConnectorState, FAILED_OUTBOX_RETENTION_DAYS, IConnectorState, Outbox, SupportSession, TicketCache } from './models';
import { enqueue, pendingCount } from './outbox';
import { receiveCommand, refusedScopes } from './commands';
import '../plugins/handlers';   // add-on install/uninstall commands
import './repair';              // read-only repair reports (reconciliation, printer, settings, backups, …)
import { licenceStatus, licenceValidFor, refreshLicence } from './licence';

/**
 * Store connector: this installation's outbound link to InvyoX Cloud.
 *
 * - Outbound only (HTTPS). Nothing listens for the cloud; daily ERP work never depends on it.
 * - Registers once setup is complete; re-registers with its device key when the cloud rotates credentials.
 * - Heartbeats carry app/health facts only — never customer or business records.
 * - Anything for the cloud (ticket messages, command results, revocations) goes through the outbox,
 *   so it survives the shop being offline.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const APP_VERSION: string = require('../../package.json').version;

export interface ConnectorOptions {
  cloudUrl: string;
  pinnedPublicKey: string;
  appVersion: string;
  timeoutMs: number;
}

let opts: ConnectorOptions = {
  cloudUrl: '',
  pinnedPublicKey: '',
  appVersion: APP_VERSION,
  timeoutMs: 8000,
};

/**
 * INVYOX_CLOUD_URL must be the cloud *origin* — the connector appends /v1/connector/... itself.
 * HTTPS is required unless development explicitly allows http (NODE_ENV development/test, or
 * INVYOX_ALLOW_INSECURE_CLOUD_URL=true for a local docker cloud). Returns the normalised origin or an
 * actionable error; credentials, paths, query strings and fragments are rejected.
 */
export const validateCloudUrl = (raw: string, env: NodeJS.ProcessEnv = process.env): { url: string; error: string } => {
  const value = String(raw || '').trim();
  if (!value) return { url: '', error: '' };
  let u: URL;
  try { u = new URL(value); } catch { return { url: '', error: `INVYOX_CLOUD_URL "${value.slice(0, 80)}" is not a URL. Use the InvyoX Cloud address, e.g. https://cloud.invyox.in` }; }
  const allowHttp = ['development', 'test'].includes(String(env.NODE_ENV)) || env.INVYOX_ALLOW_INSECURE_CLOUD_URL === 'true';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && allowHttp)) {
    return { url: '', error: u.protocol === 'http:' ? 'INVYOX_CLOUD_URL must use https:// (http is only allowed in development, or with INVYOX_ALLOW_INSECURE_CLOUD_URL=true for a local InvyoX Cloud).' : `INVYOX_CLOUD_URL must start with https:// (got ${u.protocol}).` };
  }
  if (u.username || u.password) return { url: '', error: 'INVYOX_CLOUD_URL must not contain a username or password.' };
  if (u.search || u.hash || value.includes('?') || value.includes('#')) return { url: '', error: 'INVYOX_CLOUD_URL must not contain a query string (?) or fragment (#).' };
  const p = u.pathname.replace(/\/+$/, '');
  if (p) {
    const hint = /\/(console|v1)(\/|$)/.test(p) ? ` Remove "${p}" — use just ${u.origin} (the connector adds /v1/connector itself; /console is the staff website).` : ` Use just ${u.origin}.`;
    return { url: '', error: `INVYOX_CLOUD_URL must be the cloud address without a path.${hint}` };
  }
  return { url: u.origin, error: '' };
};

let configError = '';

const fromEnv = (): ConnectorOptions => {
  const { url, error } = validateCloudUrl(process.env.INVYOX_CLOUD_URL || '');
  configError = error;
  if (error) console.error(`❌ InvyoX connector configuration: ${error}`);
  return {
    cloudUrl: url,
    pinnedPublicKey: (process.env.INVYOX_CLOUD_PUBLIC_KEY || '').replace(/\\n/g, '\n').trim(),
    appVersion: APP_VERSION,
    timeoutMs: 8000,
  };
};

export const configureConnector = (o: Partial<ConnectorOptions> = {}) => {
  opts = { ...fromEnv(), ...o };
  if (o.cloudUrl !== undefined) configError = '';
};
export const connectorEnabled = () => Boolean(opts.cloudUrl);
export const connectorConfigError = () => configError;

export class CloudError extends Error {
  constructor(public status: number, public code: string, message: string, public data: Record<string, any> = {}) { super(message); }
}

const platform = () => `${os.platform()}-${os.arch()}`;

/** This installation's identity, created on first use. */
export const getState = async (): Promise<IConnectorState> => {
  const existing = await ConnectorState.findOne({ key: 'connector' });
  if (existing) return existing;
  const keys = newDeviceKeys();
  try {
    return await ConnectorState.create({
      key: 'connector',
      install_id: `inst_${crypto.randomUUID()}`,
      device_id: `dev_${crypto.randomUUID()}`,
      device_private_key: seal(keys.privateKeyPem),
      device_public_key: keys.publicKeyPem,
    });
  } catch (err: any) {
    if (err?.code === 11000) return (await ConnectorState.findOne({ key: 'connector' }))!;
    throw err;
  }
};

const setState = (set: Partial<IConnectorState>) => ConnectorState.updateOne({ key: 'connector' }, { $set: set });

const call = async (method: string, path: string, body?: unknown, token?: string) => {
  if (!opts.cloudUrl) throw new CloudError(0, 'not_configured', 'InvyoX Cloud is not configured for this store.');
  let res: Response;
  try {
    res = await fetch(`${opts.cloudUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
  } catch (err: any) {
    throw new CloudError(0, 'offline', `Can't reach InvyoX Cloud (${err?.cause?.code || err?.name || 'network error'}).`);
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new CloudError(res.status, data.code || 'error', data.error || `InvyoX Cloud replied ${res.status}.`, data);
  return data;
};

const markDisabled = async (err: CloudError) => {
  await setState({ status: 'disabled', last_error: err.message, last_error_code: 'store_disabled', disabled_reason: String(err.data?.reason || '').slice(0, 300) });
  await refreshLicence();
};

/** Keep a licence the cloud sent, if it verifies against the pinned key and is for this store. */
const acceptLicence = async (licence: any) => {
  const st = await getState();
  if (!licence || !licenceValidFor(st, licence)) return;
  await setState({ licence, licence_required: true, disabled_reason: '' });
};

const SOFTWARE_ID_ERRORS = ['software_id_required', 'invalid_software_id'];

/**
 * Register (or re-register) with InvyoX Cloud, proving identity with the device key. Idempotent.
 * A new installation must claim the Software ID InvyoX issued (`softwareId`, entered during setup);
 * the stored ID is never re-sent, so an installation InvyoX cut off cannot silently re-claim it.
 */
const registerWith = async (claim: { softwareId?: string; pin?: string; duringSetup?: boolean } = {}) => {
  const settings = await getSettings();
  if (!settings.setup_completed && !claim.duringSetup) throw new CloudError(0, 'setup_incomplete', 'Finish store setup before connecting to InvyoX.');
  const st = await getState();
  const timestamp = Date.now();
  let data: any;
  try {
    data = await call('POST', '/v1/connector/register', {
      install_id: st.install_id,
      public_key: st.device_public_key,
      timestamp,
      proof: signWithDeviceKey(unseal(st.device_private_key), `register:${st.install_id}:${timestamp}`),
      profile: { business_name: settings.business_name, business_type: settings.business_type, city: settings.city, state: settings.state },
      device: { device_id: st.device_id, platform: platform(), app_version: opts.appVersion },
      software_id: claim.softwareId || undefined,
      software_pin: claim.pin || undefined,   // the 6-digit PIN issued with the Software ID (single-use)
    });
  } catch (err: any) {
    if (err instanceof CloudError && err.code === 'store_disabled') await markDisabled(err);
    if (err instanceof CloudError && SOFTWARE_ID_ERRORS.includes(err.code)) {
      await setState({ status: 'unregistered', last_error: err.message, last_error_code: err.code });
    }
    throw err;
  }

  // The key that must sign remote commands: configured pin > key already pinned > first registration (TOFU)
  let cloudKey = opts.pinnedPublicKey || st.cloud_public_key;
  if (!cloudKey) cloudKey = String(data.cloud_public_key || '').trim();
  else if (String(data.cloud_public_key || '').trim() !== cloudKey.trim()) {
    console.warn('⚠️  InvyoX Cloud presented a different command key than the one pinned; keeping the pinned key.');
  }

  await setState({
    store_id: data.store_id,
    ...(SOFTWARE_ID_RE.test(String(data.software_id)) ? { software_id: data.software_id } : {}),
    connector_token: seal(data.connector_token),
    cloud_url: opts.cloudUrl,
    cloud_public_key: cloudKey,
    status: 'active',
    registered_at: st.registered_at || new Date(),
    last_error: '',
    last_error_code: '',
  });
  await acceptLicence(data.licence);
  await refreshLicence();
  return { state: (await ConnectorState.findOne({ key: 'connector' }))!, data };
};

export const register = async (): Promise<IConnectorState> => (await registerWith()).state;

const ensureRegistered = async () => {
  const st = await getState();
  if (st.store_id && st.connector_token && st.cloud_url === opts.cloudUrl) return st;
  return register();
};

/** Call the connector API as this store; re-registers once if the cloud rotated our credentials. */
const authed = async (method: string, path: string, body?: unknown) => {
  let st = await ensureRegistered();
  try {
    return await call(method, path, body, unseal(st.connector_token));
  } catch (err) {
    if (err instanceof CloudError && err.code === 'invalid_credentials') {
      st = await register();
      return call(method, path, body, unseal(st.connector_token));
    }
    if (err instanceof CloudError && err.code === 'store_disabled') await markDisabled(err);
    throw err;
  }
};

// ───────────── outbox ─────────────

const RETRYABLE_CODES = ['store_disabled', 'software_id_required', 'invalid_credentials', 'rate_limited'];

/** Messages an older version gave up on while the store was disabled are sent after all. */
const reviveRetryable = () => Outbox.updateMany(
  { status: 'failed', last_error: { $regex: /disabled by InvyoX|Software ID|credentials|Too many/ } },
  { $set: { status: 'pending', next_attempt_at: new Date() }, $unset: { purge_at: 1 } },
);

const deliver = async (kind: string, p: any) => {
  if (kind === 'command.result') return authed('POST', `/v1/connector/commands/${encodeURIComponent(p.command_id)}/result`, p);
  if (kind === 'session.revoke') return authed('POST', `/v1/connector/sessions/${encodeURIComponent(p.session_id)}/revoke`, p);
  if (kind === 'ticket.message') {
    const data = await authed('POST', '/v1/connector/tickets/messages', p);
    if (data?.ticket) await cacheTicket(data.ticket);
    return data;
  }
  throw new CloudError(400, 'unknown_kind', `Unknown outbox item ${kind}`);
};

/** Deliver queued items in order. Stops at the first network failure (still offline). */
export const flushOutbox = async () => {
  await reviveRetryable();
  const due = await Outbox.find({ status: 'pending', next_attempt_at: { $lte: new Date() } }).sort({ createdAt: 1, _id: 1 }).limit(50);
  for (const item of due) {
    try {
      await deliver(item.kind, item.payload);
      await Outbox.deleteOne({ _id: item._id });
    } catch (err: any) {
      const status = err instanceof CloudError ? err.status : 500;
      const attempts = item.attempts + 1;
      // Not permanent: the store is disabled, waiting for its Software ID, or rate-limited — retry later
      const waitAndRetry = err instanceof CloudError && (status === 401 || status === 403 || status === 429 || RETRYABLE_CODES.includes(err.code));
      if (status >= 400 && status < 500 && !waitAndRetry) {
        // The cloud understood and refused it; retrying will not help. Kept for inspection.
        await Outbox.updateOne({ _id: item._id }, { $set: {
          status: 'failed', attempts, last_error: String(err.message).slice(0, 300),
          purge_at: new Date(Date.now() + FAILED_OUTBOX_RETENTION_DAYS * 86_400_000),
        } });
        continue;
      }
      await Outbox.updateOne({ _id: item._id }, {
        $set: { attempts, last_error: String(err.message).slice(0, 300), next_attempt_at: new Date(Date.now() + Math.min(600_000, 5000 * 2 ** attempts)) },
      });
      if (status === 0) break;
    }
  }
};

// ───────────── heartbeat ─────────────

/** Counters/phones/tablets seen in the last 30 days (device facts only). */
const clientDevices = async () => (await ClientDevice.find({ last_seen_at: { $gte: new Date(Date.now() - 30 * 86_400_000) } }).sort({ last_seen_at: -1 }).limit(30).lean())
  .map((c: any) => ({
    device_id: c.device_id, kind: c.kind, label: c.label, platform: c.platform, browser: c.browser, app_version: c.app_version,
    last_user: c.last_user, capabilities: c.capabilities, permissions: c.permissions, printers: c.printers, scanners: c.scanners, last_seen_at: c.last_seen_at,
  }));

const health = async (st: IConnectorState) => ({
  backend: 'ok',
  database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  uptime_s: Math.round(process.uptime()),
  memory_mb: Math.round(process.memoryUsage().rss / 1048576),
  node_version: process.version,
  queued_events: await pendingCount(),
  missed_heartbeats: st.missed_heartbeats,
  last_error: st.last_error,
});

/** Apply session changes the cloud reports (support joined / ended). A local revocation always wins. */
const applySessionUpdates = async (updates: any[] = []) => {
  for (const u of updates) {
    const session = await SupportSession.findOne({ session_id: u.session_id });
    if (!session || session.status === 'revoked' || session.status === 'ended') continue;
    if (u.status === 'active' && session.status === 'pending') {
      session.set({ status: 'active', agent_name: String(u.redeemed_by?.name || 'InvyoX support').slice(0, 80), joined_at: u.redeemed_at ? new Date(u.redeemed_at) : new Date() });
      await session.save();
      await AuditEvent.create({ actor: { kind: 'support', name: session.agent_name }, action: 'session.joined', target: 'support_session', session_id: session.session_id, approval_source: 'owner' });
      broadcastSystem('support_changed', { action: 'session_joined', agent: session.agent_name });
    } else if (u.status === 'ended') {
      session.status = 'ended';
      await session.save();
      await AuditEvent.create({ actor: { kind: 'support', name: session.agent_name }, action: 'session.ended', target: 'support_session', session_id: session.session_id, approval_source: 'none' });
      broadcastSystem('support_changed', { action: 'session_ended' });
    }
  }
};

export interface HeartbeatResult { ok: boolean; next_s: number; error?: string }

/** One connector cycle: heartbeat, apply what the cloud sent back, then drain the outbox. */
export const heartbeat = async (): Promise<HeartbeatResult> => {
  if (!opts.cloudUrl) return { ok: false, next_s: 300, error: 'not_configured' };
  if (!(await getSettings()).setup_completed) return { ok: false, next_s: 60, error: 'setup_incomplete' };
  let st = await getState();
  await setState({ last_attempt_at: new Date() });
  await reviveRetryable();   // even before we can reach InvyoX, show them as waiting rather than failed
  try {
    const settings = await getSettings();
    const data = await authed('POST', '/v1/connector/heartbeat', {
      device_id: st.device_id,
      app_version: opts.appVersion,
      platform: platform(),
      health: await health(st),
      profile: { business_name: settings.business_name, business_type: settings.business_type, city: settings.city, state: settings.state },
      clients: await clientDevices(),
    });
    st = (await ConnectorState.findOne({ key: 'connector' }))!;   // may have re-registered
    await setState({
      status: 'active', last_heartbeat_at: new Date(), missed_heartbeats: 0, last_error: '', last_error_code: '',
      ...(SOFTWARE_ID_RE.test(String(data.software_id)) ? { software_id: data.software_id } : {}),
    });
    await acceptLicence(data.licence);
    await refreshLicence();
    await applySessionUpdates(data.sessions);
    for (const c of data.commands || []) {
      await receiveCommand(c, { cloudPublicKey: st.cloud_public_key, storeId: st.store_id });
    }
    await flushOutbox();
    return { ok: true, next_s: Math.max(2, Number(data.next_heartbeat_s) || 60) };
  } catch (err: any) {
    const code = err instanceof CloudError ? err.code : 'error';
    const disabled = code === 'store_disabled';
    const needsCode = SOFTWARE_ID_ERRORS.includes(code);
    const missed = st.missed_heartbeats + 1;
    // "Disabled" sticks until InvyoX itself answers otherwise — going offline must not unlock a store
    const stillDisabled = st.status === 'disabled' && !needsCode;
    await setState({
      status: disabled || stillDisabled ? 'disabled' : needsCode ? 'unregistered' : 'offline',
      missed_heartbeats: missed, last_error: String(err?.message || err).slice(0, 300), last_error_code: code,
    });
    await refreshLicence();
    // Disabled: keep checking so re-enabling unlocks within minutes. Waiting for an activation code: rarely.
    return { ok: false, next_s: disabled || stillDisabled ? 300 : needsCode ? 1800 : Math.min(300, 15 * 2 ** Math.min(missed, 4)), error: code };
  }
};

// ───────────── background loop ─────────────

let timer: NodeJS.Timeout | null = null;
let running = false;
let stopped = true;

const schedule = (seconds: number) => {
  if (stopped) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(tick, seconds * 1000);
  timer.unref?.();
};

const tick = async () => {
  if (running) return;           // the running cycle schedules the next one
  running = true;
  let next = 60;
  try {
    next = (await heartbeat()).next_s;
  } catch (err) {
    console.error('Support connector error:', err);
  } finally {
    running = false;
    schedule(next);
  }
};

export const startConnector = () => {
  configureConnector();
  if (!opts.cloudUrl) {
    if (!configError) console.log('InvyoX support connector is off (INVYOX_CLOUD_URL not set). The store works fully offline.');
    return;
  }
  stopped = false;
  schedule(3);
  console.log(`InvyoX support connector → ${opts.cloudUrl}`);
};

/** Check in right now and wait for the result (lock screen "Check again"). */
export const checkInNow = async () => {
  if (!connectorEnabled() || running) return;
  running = true;
  let next = 60;
  try { next = (await heartbeat()).next_s; } finally { running = false; schedule(next); }
};

/** Run a cycle now (after setup, or when the owner presses "Connect"). */
export const kickConnector = () => { if (!stopped) schedule(0); };

export const stopConnector = () => { stopped = true; if (timer) clearTimeout(timer); timer = null; };

// ───────────── owner-facing operations ─────────────

const effectiveStatus = (x: { status: string; expires_at: Date }) =>
  (['pending', 'active'].includes(x.status) && x.expires_at.getTime() <= Date.now() ? 'expired' : x.status);

export const sessionView = (x: any) => ({
  session_id: x.session_id, scopes: x.scopes, reason: x.reason, started_by: x.started_by, status: effectiveStatus(x),
  expires_at: x.expires_at, agent_name: x.agent_name, joined_at: x.joined_at, revoked_at: x.revoked_at, revoked_by: x.revoked_by, created_at: x.createdAt,
});

export const connectorStatus = async () => {
  const st = await getState();
  const online = Boolean(st.last_heartbeat_at && st.status === 'active' && Date.now() - st.last_heartbeat_at.getTime() < 5 * 60_000);
  return {
    enabled: connectorEnabled(),
    cloud_url: opts.cloudUrl,
    // A misconfigured INVYOX_CLOUD_URL keeps the connector off and says exactly what to fix
    config_error: configError,
    status: connectorEnabled() ? st.status : configError ? 'config_error' : 'not_configured',
    online,
    store_id: st.store_id,
    install_id: st.install_id,
    device_id: st.device_id,
    registered_at: st.registered_at,
    last_heartbeat_at: st.last_heartbeat_at,
    missed_heartbeats: st.missed_heartbeats,
    last_error: st.last_error,
    needs_software_id: connectorEnabled() && !st.store_id,
    activated: Boolean(st.store_id),
    software_id: st.software_id || '',
    plan: st.licence?.payload?.plan || '',
    licence: await licenceStatus(),
    cloud_key_fingerprint: keyFingerprint(st.cloud_public_key),
    cloud_key_pinned_by_config: Boolean(opts.pinnedPublicKey),
    queued_events: await pendingCount(),
    app_version: opts.appVersion,
  };
};

type Owner = { id: string; full_name: string; role: string };

/**
 * Claim the Software ID InvyoX issued for this store (first step of setup, or later from Support for
 * an older install). Fails unless InvyoX issued it, it is unclaimed and still within its setup window.
 */
export const claimSoftwareId = async (input: unknown, pinInput: unknown, actor?: { kind: 'owner'; id: string; name: string }) => {
  const software_id = normalizeSoftwareId(input);
  const pin = String(pinInput ?? '').replace(/\s/g, '');
  if (!SOFTWARE_ID_RE.test(software_id)) throw new CloudError(400, 'invalid_software_id', 'A Software ID is 2 letters and 5 digits, e.g. IX48213.');
  if (!/^\d{6}$/.test(pin)) throw new CloudError(400, 'invalid_pin', 'Enter the 6-digit PIN that came with your Software ID.');
  if (!connectorEnabled()) throw new CloudError(400, 'not_configured', "This copy of InVenTO isn't set up to connect to InvyoX (INVYOX_CLOUD_URL). Please contact InvyoX.");
  const st = await getState();
  if (st.store_id && st.software_id === software_id) {
    return { software_id, issued_for: null as any };   // already claimed by this installation
  }
  if (st.store_id) throw new CloudError(409, 'already_activated', `This installation is already activated as ${st.software_id || 'another store'}.`);
  const { data } = await registerWith({ softwareId: software_id, pin, duringSetup: true });
  await AuditEvent.create({
    actor: actor || { kind: 'owner', name: 'Store setup' }, action: 'connector.software_id_claimed', target: 'support_connector',
    new_value: { software_id }, approval_source: 'owner',
  });
  kickConnector();
  return { software_id, issued_for: data.issued_for || null };
};

/**
 * Owner enters a code in Support → Licence & activation. Not activated yet: it is the Software ID (+ PIN).
 * Already activated: it is an InvyoX plan code (e.g. an upgrade) and a fresh licence follows.
 */
export const enroll = async (owner: Owner, code: unknown, pin?: unknown) => {
  const clean = String(code ?? '').trim().slice(0, 40);
  if (!/[A-Za-z0-9]{4}/.test(clean)) throw new CloudError(400, 'invalid_enrollment', 'Enter the code from InvyoX.');
  if (!connectorEnabled()) throw new CloudError(400, 'not_configured', 'This installation is not set up to connect to InvyoX Cloud.');
  const st = await getState();
  const actor = { kind: 'owner' as const, id: owner.id, name: owner.full_name };
  if (!(st.store_id && st.connector_token && st.cloud_url === opts.cloudUrl)) {
    await claimSoftwareId(clean, pin, actor);
    return connectorStatus();
  }
  const before = st.licence?.payload?.plan || '';
  const data = await authed('POST', '/v1/connector/enrollment', { enrollment_code: clean });
  await acceptLicence(data.licence);
  await refreshLicence();
  await AuditEvent.create({ actor, action: 'connector.code_applied', target: 'support_connector', old_value: { plan: before }, new_value: { plan: data.plan }, approval_source: 'owner' });
  return connectorStatus();
};
const ownerActor = (u: Owner) => ({ kind: 'owner' as const, id: u.id, name: u.full_name });

/**
 * Owner starts a support session. The one-time code is returned once and never stored — only its
 * hash goes to InvyoX Cloud. Needs the cloud to be reachable (support has to be able to join).
 */
export const startSession = async (owner: Owner, input: { scopes: unknown; duration_minutes?: unknown; reason?: unknown }) => {
  const scopes = Array.isArray(input.scopes) ? [...new Set(input.scopes)].filter(isScope) : [];
  if (!scopes.length) throw new CloudError(400, 'invalid_scopes', `Choose what support may do: ${SCOPE_IDS.join(', ')}.`);
  const off = (await refusedScopes()).filter(s => scopes.includes(s));
  if (off.length) throw new CloudError(400, 'scope_switched_off', `You switched off "${off.join(', ')}" in Licence & activation. Turn it on there first.`);
  const minutes = Number(input.duration_minutes ?? 30);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) throw new CloudError(400, 'invalid_duration', 'A session can last 5 minutes to 4 hours.');
  const reason = String(input.reason ?? '').trim().slice(0, 300);
  const code = newSupportCode();
  const session_id = `ss_${crypto.randomUUID().replace(/-/g, '')}`;
  const expires_at = new Date(Date.now() + minutes * 60_000);
  const started_by = ownerActor(owner);

  await authed('POST', '/v1/connector/sessions', { session_id, code_hash: hashCode(code), scopes, expires_at, reason, started_by });
  const session = await SupportSession.create({ session_id, code_hash: hashCode(code), scopes, reason, started_by, expires_at });
  await AuditEvent.create({ actor: started_by, action: 'session.started', target: 'support_session', session_id, reason, new_value: { scopes, expires_at }, approval_source: 'owner' });
  kickConnector();   // switch to fast polling
  return { code, session: sessionView(session) };
};

/** Takes effect locally at once — the store stops accepting the session's commands even if offline. */
export const revokeSession = async (owner: Owner, session_id: string) => {
  const session = await SupportSession.findOne({ session_id });
  if (!session) throw new CloudError(404, 'not_found', 'Session not found.');
  if (session.status !== 'revoked') {
    session.set({ status: 'revoked', revoked_at: new Date(), revoked_by: ownerActor(owner) });
    await session.save();
    await AuditEvent.create({ actor: ownerActor(owner), action: 'session.revoked', target: 'support_session', session_id, approval_source: 'owner' });
    await enqueue('session.revoke', { session_id, revoked_by: ownerActor(owner) });
    flushOutbox().catch(() => undefined);
  }
  return sessionView(session);
};

const cacheTicket = (t: any) =>
  TicketCache.updateOne({ ticket_id: t.ticket_id }, { $set: { data: t, last_activity_at: t.last_activity_at } }, { upsert: true });

/** Tickets from InvyoX (fresh when online, the last copy when offline) plus messages still queued. */
export const listTickets = async () => {
  let offline = false;
  try {
    const data = await authed('GET', '/v1/connector/tickets');
    const tickets = data.tickets || [];
    await Promise.all(tickets.map(cacheTicket));
    // Mirror the cloud: tickets it no longer returns (deleted by retention) are dropped here too
    await TicketCache.deleteMany({ ticket_id: { $nin: tickets.map((t: any) => t.ticket_id) } });
  } catch {
    offline = true;
  }
  const [cached, queued] = await Promise.all([
    TicketCache.find().sort({ last_activity_at: -1 }).limit(50).lean(),
    Outbox.find({ kind: 'ticket.message' }).sort({ createdAt: 1 }).lean(),
  ]);
  return {
    offline,
    tickets: cached.map((c: any) => c.data),
    queued: queued.map((q: any) => ({ client_message_id: q.payload.client_message_id, ticket_id: q.payload.ticket_id || null, body: q.payload.body, status: q.status, at: q.createdAt })),
  };
};

/** Owner support message. Queued first, then sent right away if the cloud is reachable. */
export const sendSupportMessage = async (user: Owner, input: { body?: unknown; ticket_id?: unknown; page?: unknown; device_id?: unknown }) => {
  const body = String(input.body ?? '').trim().slice(0, 4000);
  if (!body) throw new CloudError(400, 'empty', 'Type a message first.');
  const settings = await getSettings();
  const modules = modulesOf(settings) as Record<string, boolean>;
  const client_message_id = `cm_${crypto.randomUUID().replace(/-/g, '')}`;
  await enqueue('ticket.message', {
    client_message_id,
    ticket_id: input.ticket_id ? String(input.ticket_id).slice(0, 80) : undefined,
    body,
    author: { id: user.id, name: user.full_name, role: user.role },
    // Safe context only: what app/screen, never customer or business records
    context: {
      app_version: opts.appVersion,
      platform: platform(),
      business_type: settings.business_type,
      page: String(input.page ?? '').slice(0, 80),
      device_id: /^[\w-]{6,80}$/.test(String(input.device_id ?? '')) ? String(input.device_id) : '',
      modules_enabled: Object.keys(modules).filter(k => modules[k]),
    },
  });
  if (connectorEnabled()) await flushOutbox().catch(() => undefined);
  const stillQueued = await Outbox.exists({ 'payload.client_message_id': client_message_id });
  const ticket = stillQueued ? null : (await TicketCache.findOne({ 'data.messages.message_id': client_message_id }).lean() as any)?.data;
  return { queued: Boolean(stillQueued), ticket: ticket || null };
};

const ATTACH_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain'];

/**
 * The owner attaches a photo, screenshot or PDF to their ticket. Sent directly (not queued: files are
 * large and the owner should know at once if it did not go through). Needs the owner's consent.
 */
export const sendAttachment = async (user: Owner, ticket_id: unknown, input: { filename?: unknown; content_type?: unknown; data_base64?: unknown; consent?: unknown }) => {
  if (input.consent !== true) throw new CloudError(400, 'consent_required', 'Tick the box to agree to share this file with InvyoX support.');
  const content_type = String(input.content_type || '');
  if (!ATTACH_TYPES.includes(content_type)) throw new CloudError(400, 'invalid_type', 'Attach a photo (PNG, JPEG, WebP), a PDF or a text file.');
  const data = String(input.data_base64 || '');
  if (!data || data.length > 3_400_000) throw new CloudError(413, 'too_large', 'Files can be at most 2.5 MB. Take a smaller photo or crop it.');
  const id = String(ticket_id || '').slice(0, 80);
  const out = await authed('POST', `/v1/connector/tickets/${encodeURIComponent(id)}/attachments`, {
    filename: String(input.filename || 'photo').slice(0, 120), content_type, data_base64: data,
    consent: { given: true, by: { id: user.id, name: user.full_name }, text: 'I agree to share this file with InvyoX support for this ticket.' },
  });
  await AuditEvent.create({ actor: { kind: 'owner', id: user.id, name: user.full_name }, action: 'ticket.attachment_shared', target: `ticket:${id}`, new_value: { filename: out.attachment?.filename, content_type, size_bytes: out.attachment?.size_bytes }, approval_source: 'owner' });
  return out;
};

/** Owner-facing help articles from InvyoX (empty when offline). */
export const searchHelp = async (q: unknown) => {
  try {
    return { offline: false, ...(await authed('GET', `/v1/connector/help?q=${encodeURIComponent(String(q || '').slice(0, 80))}`)) };
  } catch {
    return { offline: true, articles: [] };
  }
};

const PERMISSION_STATES = ['granted', 'denied', 'prompt', 'unsupported'];
const clean = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

/** A counter/phone/tablet browser reports itself after sign-in (device facts only). */
export const registerClientDevice = async (user: { full_name: string; role: string }, input: any) => {
  const device_id = clean(input?.device_id, 80);
  if (!/^[\w-]{6,80}$/.test(device_id)) throw new CloudError(400, 'invalid_device', 'device_id is required.');
  const caps = input?.capabilities && typeof input.capabilities === 'object' ? input.capabilities : {};
  const perms = input?.permissions && typeof input.permissions === 'object' ? input.permissions : {};
  const list = (v: unknown, n: number) => (Array.isArray(v) ? v.slice(0, n) : []).filter(x => x && typeof x === 'object');
  await ClientDevice.updateOne({ device_id }, {
    $set: {
      kind: ['counter', 'phone', 'tablet'].includes(input?.kind) ? input.kind : 'counter',
      label: clean(input?.label, 60), platform: clean(input?.platform, 40), browser: clean(input?.browser, 60), app_version: clean(input?.app_version, 40),
      last_user: { name: clean(user.full_name, 80), role: clean(user.role, 30) },
      capabilities: Object.fromEntries(['camera', 'microphone', 'bluetooth', 'usb', 'serial', 'printing', 'touch'].map(k => [k, Boolean(caps[k])])),
      permissions: Object.fromEntries(['camera', 'microphone'].map(k => [k, PERMISSION_STATES.includes(perms[k]) ? perms[k] : 'unsupported'])),
      printers: list(input?.printers, 5).map((p: any) => ({ name: clean(p.name, 60), kind: clean(p.kind, 30), connection: clean(p.connection, 20) })),
      scanners: list(input?.scanners, 5).map((p: any) => ({ name: clean(p.name, 60), connection: clean(p.connection, 20) })),
      last_seen_at: new Date(),
    },
  }, { upsert: true });
  return { device_id };
};
