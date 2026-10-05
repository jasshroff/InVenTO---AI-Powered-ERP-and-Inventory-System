/**
 * InvyoX support protocol — shared by InvyoX Cloud (cloud/src/protocol.ts) and the store connector
 * (backend/src/support/protocol.ts). The two copies must stay byte-identical; a test enforces it.
 *
 * Trust model in one paragraph: the store owner approves a support session with a set of scopes.
 * InvyoX Cloud signs every remote command with its Ed25519 key. The store connector accepts a
 * command only if the signature verifies against the pinned cloud public key AND the store's own
 * record of the session is still active AND the command's scope was approved by the owner. The
 * cloud cannot widen what the owner approved, because the store enforces scope locally.
 */

export const PROTOCOL_VERSION = 1;

/** What an owner can allow in a support session. */
export const SUPPORT_SCOPES = {
  diagnostics: 'Diagnostics only (app version, health, recent errors — no business data)',
  'config.view': 'View safe store configuration',
  'config.update': 'Change store configuration',
  'templates.update': 'Change invoice, tag and message templates',
  screenshot: 'Request a screenshot',
  screen_help: 'Remote screen help',
  repair: 'Run repair / reconciliation tools',
  backup_restore: 'Backup and restore assistance',
  plugins: 'Install or remove add-on features made for your store',
} as const;

export type SupportScope = keyof typeof SUPPORT_SCOPES;
export const SCOPE_IDS = Object.keys(SUPPORT_SCOPES) as SupportScope[];
export const isScope = (s: unknown): s is SupportScope => typeof s === 'string' && s in SUPPORT_SCOPES;

/**
 * Remote commands InvyoX can send. `scope` is what the owner must have approved; `sensitive`
 * commands additionally wait for the owner to approve that specific command in the app.
 * `report` commands are read-only: the store sends back a redacted report and changes nothing
 * (cache.clear only drops an in-memory cache). A store only runs commands it has a handler for;
 * anything else fails with `unsupported_command`.
 */
export const COMMAND_CATALOG = {
  'support_preferences.update': {
    label: 'Update support contact preference',
    scope: 'config.update' as SupportScope,
    sensitive: false,
    report: false,
  },
  // Read-only: the store builds a redacted report (no customer or business records) and sends it back
  'diagnostics.request': {
    label: 'Collect a diagnostic report',
    scope: 'diagnostics' as SupportScope,
    sensitive: false,
    report: true,
  },
  // Add-ons: signed InvyoX code for one store, run in a sandbox. Installing always needs the owner's approval.
  'plugin.install': {
    label: 'Install an add-on feature',
    scope: 'plugins' as SupportScope,
    sensitive: true,
    report: false,
  },
  'plugin.uninstall': {
    label: 'Remove an add-on feature',
    scope: 'plugins' as SupportScope,
    sensitive: false,
    report: false,
  },
  // Read-only repair tools: counts and checks only — never customer names, amounts or document text
  'reconciliation.check': {
    label: 'Check that bills, payments and accounts add up',
    scope: 'repair' as SupportScope,
    sensitive: false,
    report: true,
  },
  'printer.test': {
    label: 'Check the print setup (nothing is printed)',
    scope: 'diagnostics' as SupportScope,
    sensitive: false,
    report: true,
  },
  'settings.diff': {
    label: 'Compare settings with the defaults',
    scope: 'config.view' as SupportScope,
    sensitive: false,
    report: true,
  },
  'backup.verify': {
    label: 'Check that recent backups are readable',
    scope: 'backup_restore' as SupportScope,
    sensitive: false,
    report: true,
  },
  'migration.status': {
    label: 'Check the database structure is up to date',
    scope: 'diagnostics' as SupportScope,
    sensitive: false,
    report: true,
  },
  'licence.refresh': {
    label: 'Re-check the licence with InvyoX',
    scope: 'diagnostics' as SupportScope,
    sensitive: false,
    report: true,
  },
  'cache.clear': {
    label: 'Reload settings (clear the settings cache)',
    scope: 'repair' as SupportScope,
    sensitive: false,
    report: true,
  },
} as const;

/** Sections a diagnostic report can contain. None of them include customer or business records. */
export const DIAGNOSTIC_SECTIONS = ['app', 'database', 'modules', 'print_profile', 'connector', 'recent_errors', 'failed_commands'] as const;

export type CommandType = keyof typeof COMMAND_CATALOG;
export const isCommandType = (t: unknown): t is CommandType => typeof t === 'string' && t in COMMAND_CATALOG;

/** Support contact preference — the first (deliberately harmless) remotely changeable setting. */
export const CONTACT_CHANNELS = ['in_app', 'whatsapp', 'phone', 'email'] as const;
export const CONTACT_HOURS = ['any', 'business_hours', 'morning', 'evening'] as const;
export const SUPPORT_LANGUAGES = ['en', 'hi', 'gu', 'mr', 'ta', 'te', 'kn', 'bn'] as const;

/** Structured reasons a store gives when it refuses or fails a command. */
export const COMMAND_FAILURES = [
  'bad_signature', 'wrong_store', 'expired', 'unsupported_command', 'session_inactive',
  'out_of_scope', 'invalid_payload', 'rejected_by_owner', 'execution_error',
] as const;
export type CommandFailure = (typeof COMMAND_FAILURES)[number];

/** What the cloud signs. Every field is covered by the signature. */
export interface CommandEnvelope {
  v: number;
  command_id: string;
  store_id: string;
  session_id: string;
  type: CommandType;
  payload: Record<string, unknown>;
  issued_at: string;   // ISO time
  expires_at: string;  // ISO time; the store refuses the command after this
  issued_by: { id: string; name: string };
  ticket_id: string | null;
  reason: string;
}

/**
 * Software ID: the short ID every store is issued by InvyoX Cloud, which owners read out to support
 * and support types into the console search — two fixed letters + five digits, e.g. IX48213.
 */
export const SOFTWARE_ID_RE = /^[A-Z]{2}\d{5}$/;
/** "ix 48213", "IX-48213" → "IX48213". */
export const normalizeSoftwareId = (id: unknown) => String(id ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Licence lease. InvyoX Cloud signs one on every successful check-in; a store that has ever been
 * connected needs a valid, unexpired licence to run (Support and sign-in stay available).
 * `kind` keeps licences, plugin packages and commands from ever being mistaken for each other.
 */
export const LICENCE_KIND = 'invento-licence';
/** Signed full-app release offers (sent in heartbeat replies; installing is the store's decision). */
export const RELEASE_KIND = 'invento-release';
export interface LicencePayload {
  kind: typeof LICENCE_KIND;
  v: number;
  store_id: string;
  plan: string;
  status: 'active';
  issued_at: string;    // ISO time
  valid_until: string;  // ISO time; the store locks after this unless it checks in again
}

/**
 * Add-ons (plugins): features InvyoX builds for one store without changing the shared codebase.
 * An add-on is a manifest + plain JavaScript that runs in a sandbox with no file, network or database
 * access. The host passes it read-only datasets (only those the owner approved) and it returns a
 * report table or a dashboard figure. InvyoX signs { kind, manifest, code_sha256 }.
 */
export const PLUGIN_KIND = 'invento-plugin';

/** Read-only data an add-on can ask for. `personal` datasets are flagged to the owner on approval. */
export const PLUGIN_DATASETS = {
  invoices: { label: 'Bills — dates, amounts, items, payment (no customer contact details)', personal: false },
  inventory: { label: 'Stock items — weights, purity, location (no purchase cost)', personal: false },
  customers: { label: 'Customers — name, city and purchase totals', personal: true },
} as const;
export type PluginDataset = keyof typeof PLUGIN_DATASETS;

export interface PluginParam { key: string; label: string; type: 'date' | 'text' | 'number' }
export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  min_app_version?: string;
  data: PluginDataset[];
  roles: ('admin' | 'manager' | 'salesperson')[];
  reports: { id: string; title: string; description?: string; data: PluginDataset[]; params?: PluginParam[] }[];
  widgets: { id: string; title: string; data: PluginDataset[] }[];
}
export interface PluginPackage { manifest: PluginManifest; code: string; signature: string }

export const PLUGIN_CODE_MAX_BYTES = 200_000;
const SLUG = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;
const SEMVER = /^\d+\.\d+\.\d+$/;

/** Compare a.b.c versions: negative if x < y. */
export const compareVersions = (x: string, y: string) => {
  const a = x.split('.').map(Number); const b = y.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  return 0;
};

/** Problems with a manifest (empty = valid). Used by the cloud on upload and the store on install. */
export const validatePluginManifest = (m: any): string[] => {
  const errors: string[] = [];
  const isDataList = (d: unknown, within: readonly string[]) => Array.isArray(d) && d.every(x => within.includes(x as string));
  if (!m || typeof m !== 'object') return ['Manifest must be an object.'];
  if (!SLUG.test(String(m.id))) errors.push('id must be 3–50 lowercase letters, digits or dashes.');
  if (!m.name || String(m.name).length > 60) errors.push('name is required (max 60 characters).');
  if (!SEMVER.test(String(m.version))) errors.push('version must look like 1.0.0.');
  if (m.min_app_version !== undefined && !SEMVER.test(String(m.min_app_version))) errors.push('min_app_version must look like 2.0.0.');
  if (String(m.description ?? '').length > 300) errors.push('description is at most 300 characters.');
  const datasets = Object.keys(PLUGIN_DATASETS);
  if (!isDataList(m.data, datasets)) errors.push(`data must be a list of: ${datasets.join(', ')}.`);
  if (!Array.isArray(m.roles) || !m.roles.length || !m.roles.every((r: string) => ['admin', 'manager', 'salesperson'].includes(r))) errors.push('roles must list admin, manager and/or salesperson.');
  const reports = Array.isArray(m.reports) ? m.reports : null;
  const widgets = Array.isArray(m.widgets) ? m.widgets : null;
  if (!reports || !widgets) errors.push('reports and widgets must be lists (either may be empty).');
  if (reports && widgets && !reports.length && !widgets.length) errors.push('An add-on needs at least one report or widget.');
  const ids = new Set<string>();
  for (const [kind, list, max] of [['report', reports, 20], ['widget', widgets, 10]] as const) {
    if (!list) continue;
    if (list.length > max) errors.push(`At most ${max} ${kind}s.`);
    for (const x of list) {
      if (!SLUG.test(String(x?.id)) || ids.has(x.id)) errors.push(`Each ${kind} needs a unique id (lowercase, digits, dashes).`);
      ids.add(x?.id);
      if (!x?.title || String(x.title).length > 60) errors.push(`${kind} "${x?.id}" needs a title (max 60).`);
      if (!isDataList(x?.data, Array.isArray(m.data) ? m.data : [])) errors.push(`${kind} "${x?.id}" can only use data the add-on declares.`);
      if (kind === 'report' && x?.params !== undefined) {
        const ok = Array.isArray(x.params) && x.params.length <= 5 && x.params.every((p: any) => /^[a-z_]{1,20}$/.test(String(p?.key)) && p?.label && ['date', 'text', 'number'].includes(p?.type));
        if (!ok) errors.push(`report "${x?.id}" params: up to 5 of { key, label, type: date|text|number }.`);
      }
    }
  }
  return errors;
};

/** Deterministic JSON (object keys sorted at every level) so both sides sign/verify the same bytes. */
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).filter(k => obj[k] !== undefined).sort()
    .map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
};
