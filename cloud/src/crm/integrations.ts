import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import { CloudContext } from '../context';
import { registerEventHandler } from './events';

/**
 * Optional external CRM integrations. InvyoX's own CRM is the system of record for InVenTO licence state
 * and store identity; an external CRM only ever mirrors accounts/contacts/deals.
 *
 * Only providers in PROVIDERS can be connected. Until the team picks its real tool, the only provider is
 * `mock`, which talks to nothing outside this process — no real accounts are connected while developing.
 */

export interface ProviderSyncResult { pushed: number; external_ids: { entity_type: 'account' | 'contact' | 'deal'; entity_id: string; external_id: string }[] }

export interface CrmProvider {
  id: string;
  label: string;
  scopes: string[];
  /** Where the staff member is sent to authorise; `state` is single-use and bound to their session. */
  authorizeUrl(opts: { state: string; redirectUri: string }): string;
  /** Exchange the code from the OAuth callback for tokens (sealed before storage). */
  exchangeCode(code: string, redirectUri: string): Promise<{ access_token: string; refresh_token: string; expires_in: number }>;
  /** Verify a webhook against the provider's raw-body signature scheme; returns the event id or throws. */
  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>, secret: string, now?: number): { event_id: string; type: string; payload: any };
  /** Push changed InvyoX records; returns their external ids. */
  sync(ctx: CloudContext, integration: any, tokens: any): Promise<ProviderSyncResult>;
  /** Revoke tokens at the provider (best effort). */
  revoke(tokens: any): Promise<void>;
}

export const WEBHOOK_TOLERANCE_S = 300;

/** Development provider: deterministic, local, no network. Mirrors the shape of a real OAuth + webhook provider. */
const mockProvider: CrmProvider = {
  id: 'mock',
  label: 'Mock CRM (development — connects to nothing)',
  scopes: ['crm.objects.companies.write', 'crm.objects.contacts.write', 'crm.objects.deals.write'],
  authorizeUrl: ({ state, redirectUri }) => `/v1/console/crm/integrations/oauth/mock-authorize?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}`,
  async exchangeCode(code) {
    if (!/^mock_code_[A-Za-z0-9]{8,}$/.test(code)) throw new Error('invalid_grant');
    return { access_token: `mock_at_${crypto.randomBytes(12).toString('hex')}`, refresh_token: `mock_rt_${crypto.randomBytes(12).toString('hex')}`, expires_in: 3600 };
  },
  verifyWebhook(raw, headers, secret, now = Date.now()) {
    const header = String(headers['x-mock-signature'] || '');
    const parts = Object.fromEntries(header.split(',').map(p => p.split('=') as [string, string]));
    const t = Number(parts.t);
    if (!parts.v1 || !Number.isFinite(t)) throw new Error('missing_signature');
    if (Math.abs(now / 1000 - t) > WEBHOOK_TOLERANCE_S) throw new Error('stale_timestamp');
    const want = crypto.createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex');
    if (want.length !== parts.v1.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(parts.v1))) throw new Error('bad_signature');
    let body: any;
    try { body = JSON.parse(raw.toString('utf8')); } catch { throw new Error('bad_payload'); }
    if (!body || typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{4,80}$/.test(body.id)) throw new Error('missing_event_id');
    return { event_id: body.id, type: String(body.type || 'unknown').slice(0, 60), payload: body.data && typeof body.data === 'object' ? body.data : {} };
  },
  async sync(ctx, integration) {
    const accounts = await ctx.m.CrmAccount.find({ archived: false }).select('account_id').sort({ updatedAt: -1 }).limit(500).lean();
    return {
      pushed: accounts.length,
      external_ids: accounts.map((a: any) => ({ entity_type: 'account' as const, entity_id: a.account_id, external_id: `mock-${crypto.createHash('sha256').update(`${integration.integration_id}:${a.account_id}`).digest('hex').slice(0, 12)}` })),
    };
  },
  async revoke() { /* nothing to call */ },
};

export const PROVIDERS: Record<string, CrmProvider> = { mock: mockProvider };

// ───────────── outbound destination safety (SSRF) ─────────────

const privateV4 = (ip: string) => {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
};
const privateV6 = (ip: string) => {
  const x = ip.toLowerCase();
  if (x === '::1' || x === '::') return true;
  if (x.startsWith('::ffff:')) return privateV4(x.slice(7));
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x);
};
export const isPrivateAddress = (ip: string) => (net.isIPv4(ip) ? privateV4(ip) : net.isIPv6(ip) ? privateV6(ip) : true);

const METADATA_HOSTS = ['metadata.google.internal', 'metadata', 'instance-data', 'localhost'];

/**
 * Check an outbound URL before any request: HTTPS, no credentials, an approved provider host, and every
 * resolved address public (re-check at connect time and on each redirect; redirects are not followed blindly).
 */
export const assertSafeDestination = async (rawUrl: string, allowedHosts: string[], resolve: (h: string) => Promise<string[]> = async h => (await dns.lookup(h, { all: true })).map(r => r.address)) => {
  let u: URL;
  try { u = new URL(rawUrl); } catch { throw new Error('invalid_url'); }
  if (u.protocol !== 'https:') throw new Error('https_required');
  if (u.username || u.password) throw new Error('credentials_in_url');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (METADATA_HOSTS.includes(host) || host.endsWith('.localhost') || host.endsWith('.internal')) throw new Error('blocked_host');
  if (net.isIP(host)) { if (isPrivateAddress(host)) throw new Error('private_address'); }
  if (!allowedHosts.some(a => host === a || host.endsWith(`.${a}`))) throw new Error('host_not_allowed');
  const addresses = net.isIP(host) ? [host] : await resolve(host);
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new Error('private_address');
  return u;
};

// ───────────── background work ─────────────

registerEventHandler('integration.sync', async (ctx, ev) => {
  const integ: any = await ctx.m.CrmIntegration.findOne({ integration_id: ev.payload.integration_id }).lean();
  if (!integ || integ.status !== 'connected') return 'integration not connected — skipped';
  const provider = PROVIDERS[integ.provider];
  if (!provider) return 'unknown provider';
  const tokens = integ.secret_enc ? JSON.parse(ctx.box.open(integ.secret_enc)) : {};
  try {
    const r = await provider.sync(ctx, integ, tokens);
    for (const x of r.external_ids) {
      await ctx.m.CrmExternalLink.updateOne(
        { integration_id: integ.integration_id, entity_type: x.entity_type, entity_id: x.entity_id },
        { $set: { provider: integ.provider, external_id: x.external_id } },
        { upsert: true },
      );
    }
    await ctx.m.CrmIntegration.updateOne({ integration_id: integ.integration_id }, { $set: { last_success_at: new Date(), last_error: '', status: 'connected' } });
    return `pushed ${r.pushed}`;
  } catch (err: any) {
    await ctx.m.CrmIntegration.updateOne({ integration_id: integ.integration_id }, { $set: { last_error: String(err?.message || err).slice(0, 200) } });
    throw err;
  }
});

registerEventHandler('webhook.', async (ctx, ev) => {
  // Inbound changes are recorded; two-way field ownership is not enabled until a matrix is agreed
  const integ: any = await ctx.m.CrmIntegration.findOne({ integration_id: ev.target_id }).lean();
  if (!integ || integ.status !== 'connected') return 'integration disconnected — ignored';
  return `received ${ev.payload?.type || 'event'} (inbound sync not enabled)`;
});
