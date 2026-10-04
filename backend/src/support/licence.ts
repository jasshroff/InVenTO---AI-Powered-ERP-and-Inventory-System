import { Request, Response, NextFunction } from 'express';
import { broadcastSystem } from '../utils/realtime';
import { LICENCE_KIND } from './protocol';
import { verifySignedData } from './crypto';
import { ConnectorState, IConnectorState } from './models';

/**
 * Licence enforcement (strict by default). Every installation runs only while it holds a valid
 * licence lease signed by InvyoX — obtained by claiming its Software ID in setup — and
 * InvyoX has not disabled it. Otherwise every API except sign-in and Support is refused, so the owner
 * can still reach InvyoX to sort it out.
 *
 * Limits, stated honestly: this is client-side enforcement on a machine the customer controls.
 * It stops normal use and casual bypasses (going offline, blocking InvyoX, setting the clock back,
 * editing the licence); someone with database or source access can still defeat it.
 */

export type SuspensionReason = 'disabled' | 'licence_expired' | 'licence_invalid' | 'clock' | 'not_activated';

export interface LicenceView {
  required: boolean;
  suspended: boolean;
  reason: SuspensionReason | null;
  message: string;
  valid_until: string | null;
}

const CLOCK_TOLERANCE_MS = 24 * 60 * 60 * 1000;
const CACHE_MS = 10_000;

// Development only: INVYOX_LICENCE_REQUIRED=false runs an install without InvyoX
const envRequired = () => process.env.INVYOX_LICENCE_REQUIRED !== 'false';
export const licenceRequiredByConfig = envRequired;

/** Signed by the pinned InvyoX key, for this store, the right kind. (Expiry is checked separately.) */
export const licenceValidFor = (st: Pick<IConnectorState, 'cloud_public_key' | 'store_id'>, licence: any): boolean => {
  const p = licence?.payload;
  return Boolean(
    p && st.cloud_public_key && st.store_id
    && p.kind === LICENCE_KIND && p.store_id === st.store_id && p.status === 'active'
    && verifySignedData(st.cloud_public_key, p, licence.signature),
  );
};

const MESSAGES: Record<SuspensionReason, (st: IConnectorState) => string> = {
  disabled: st => `InvyoX has suspended this store's InVenTO access${st.disabled_reason ? `: ${st.disabled_reason}` : ''}. Please contact InvyoX support to restore it.`,
  licence_expired: () => "This store hasn't been able to check in with InvyoX for too long, so InVenTO is locked. Connect this computer to the internet — it unlocks automatically after the next check-in.",
  licence_invalid: () => "InVenTO's licence could not be verified. Please contact InvyoX support.",
  clock: () => "This computer's date and time look wrong (earlier than InVenTO last saw). Correct the clock, then reopen InVenTO.",
  not_activated: () => 'InVenTO is not activated yet. The owner enters the Software ID from InvyoX in Support → Licence & activation.',
};

export const evaluate = (st: IConnectorState | null, now = Date.now()): LicenceView => {
  const required = Boolean(st?.licence_required) || envRequired();
  const ok = (valid_until: string | null): LicenceView => ({ required, suspended: false, reason: null, message: '', valid_until });
  const stop = (reason: SuspensionReason): LicenceView => ({
    required, suspended: true, reason, message: MESSAGES[reason](st as IConnectorState), valid_until: st?.licence?.payload?.valid_until || null,
  });
  // InvyoX disabling a registered store always applies, even before it ever held a licence
  if (st?.store_id && st.status === 'disabled') return stop('disabled');
  if (!required) return ok(st?.licence?.payload?.valid_until || null);
  if (!st || !st.store_id) return stop('not_activated');
  if (st.status === 'disabled') return stop('disabled');
  if (st.clock_high_water && now < st.clock_high_water.getTime() - CLOCK_TOLERANCE_MS) return stop('clock');
  if (!licenceValidFor(st, st.licence)) return stop('licence_invalid');
  const until = new Date(st.licence!.payload.valid_until).getTime();
  if (!(until > now)) return stop('licence_expired');
  return ok(st.licence!.payload.valid_until);
};

let cache: { at: number; view: LicenceView } | null = null;

/**
 * Re-evaluate from the database, record the time high-water mark and the result (the AI service
 * reads `suspended`), and tell open screens when the state changes.
 */
export const refreshLicence = async (): Promise<LicenceView> => {
  const st = await ConnectorState.findOne({ key: 'connector' });
  const now = Date.now();
  const view = evaluate(st, now);
  if (st) {
    const set: Record<string, unknown> = {};
    if (!st.clock_high_water || now > st.clock_high_water.getTime() + 10 * 60_000) set.clock_high_water = new Date(now);
    if (st.suspended !== view.suspended || st.suspended_reason !== (view.reason || '')) {
      set.suspended = view.suspended;
      set.suspended_reason = view.reason || '';
    }
    if (Object.keys(set).length) await ConnectorState.updateOne({ key: 'connector' }, { $set: set });
  }
  const changed = cache && cache.view.suspended !== view.suspended;
  cache = { at: now, view };
  if (changed) broadcastSystem('licence_changed', { suspended: view.suspended, reason: view.reason });
  return view;
};

export const licenceStatus = async (): Promise<LicenceView> =>
  (cache && Date.now() - cache.at < CACHE_MS ? cache.view : refreshLicence());

/** For tests: forget the cached evaluation. */
export const resetLicenceCache = () => { cache = null; };

// Still reachable while suspended: sign-in, branding for the login screen, the app shell's settings,
// and Support so the owner can contact InvyoX (and enter an activation code).
// …and first-run setup, which is where the Software ID is claimed.
const OPEN_PATHS = ['/health', '/auth/', '/settings/public', '/settings/setup', '/support'];

/** Refuse all other API calls while the store is suspended. Mount on /api before the routes. */
export const licenceGate = async (req: Request, res: Response, next: NextFunction) => {
  if (OPEN_PATHS.some(p => req.path === p || req.path.startsWith(p.endsWith('/') ? p : `${p}/`)) || (req.method === 'GET' && req.path === '/settings')) {
    next();
    return;
  }
  try {
    const view = await licenceStatus();
    if (!view.suspended) { next(); return; }
    res.status(423).json({ code: 'store_suspended', reason: view.reason, error: view.message });
  } catch (err) {
    next(err);
  }
};

let monitor: NodeJS.Timeout | null = null;

/** Lease expiry is a matter of time passing, so re-check every minute even with no traffic. */
export const stopLicenceMonitor = () => { if (monitor) clearInterval(monitor); monitor = null; };

export const startLicenceMonitor = () => {
  if (monitor) return;
  refreshLicence().catch(() => undefined);
  monitor = setInterval(() => { refreshLicence().catch(() => undefined); }, 60_000);
  monitor.unref?.();
};
