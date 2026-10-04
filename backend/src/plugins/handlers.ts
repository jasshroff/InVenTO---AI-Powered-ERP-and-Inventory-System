import crypto from 'crypto';
import { broadcastSystem } from '../utils/realtime';
import { COMMAND_CATALOG, PLUGIN_CODE_MAX_BYTES, PLUGIN_KIND, compareVersions, validatePluginManifest } from '../support/protocol';
import { verifySignedData } from '../support/crypto';
import { ConnectorState } from '../support/models';
import { registerHandler } from '../support/commands';
import { PluginInstallation } from './models';
import { inspectPlugin } from './sandbox';

/**
 * Add-on lifecycle as remote commands / owner actions, so it gets the same checks as everything else:
 * session scope `plugins`, owner approval for installs (sensitive), audit with old → new, rollback.
 *
 * The audited value is a snapshot of one add-on: { plugin_id, installed, version, manifest, code,
 * code_sha256, signature, enabled }. Rolling back re-applies the previous snapshot (re-verified).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const APP_VERSION: string = require('../../package.json').version;

export interface PluginSnapshot {
  plugin_id: string;
  installed: boolean;
  version?: string;
  manifest?: any;
  code?: string;
  code_sha256?: string;
  signature?: string;
  enabled?: boolean;
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

const pinnedKey = async () => (await ConnectorState.findOne({ key: 'connector' }).lean())?.cloud_public_key || '';

/** Signed by the pinned InvyoX key over exactly this manifest and code. */
export const packageSignatureValid = (cloudKey: string, manifest: unknown, code: string, signature: string) =>
  Boolean(cloudKey) && verifySignedData(cloudKey, { kind: PLUGIN_KIND, manifest, code_sha256: sha256(code) }, signature);

/** Everything a package must satisfy before it may be installed. */
export const checkPackage = async (pkg: any): Promise<string[]> => {
  if (!pkg || typeof pkg !== 'object' || typeof pkg.code !== 'string' || typeof pkg.signature !== 'string') return ['A package needs a manifest, code and signature.'];
  if (Buffer.byteLength(pkg.code) > PLUGIN_CODE_MAX_BYTES) return ['The add-on code is too large.'];
  if (!packageSignatureValid(await pinnedKey(), pkg.manifest, pkg.code, pkg.signature)) return ['The add-on is not signed by InvyoX.'];
  const errors = validatePluginManifest(pkg.manifest);
  if (errors.length) return errors;
  if (pkg.manifest.min_app_version && compareVersions(APP_VERSION, pkg.manifest.min_app_version) < 0) {
    return [`This add-on needs InVenTO ${pkg.manifest.min_app_version} or newer (this store runs ${APP_VERSION}).`];
  }
  try {
    const found = await inspectPlugin(pkg.code);
    const missing = [
      ...pkg.manifest.reports.filter((r: any) => !found.reports.includes(r.id)).map((r: any) => `report "${r.id}"`),
      ...pkg.manifest.widgets.filter((w: any) => !found.widgets.includes(w.id)).map((w: any) => `widget "${w.id}"`),
    ];
    if (missing.length) return [`The add-on code does not define ${missing.join(', ')}.`];
  } catch (err: any) {
    return [err?.message || 'The add-on code could not be loaded.'];
  }
  return [];
};

const snapshotOf = async (plugin_id: string): Promise<PluginSnapshot> => {
  const p = await PluginInstallation.findOne({ plugin_id }).lean();
  return p
    ? { plugin_id, installed: true, version: p.version, manifest: p.manifest, code: p.code, code_sha256: p.code_sha256, signature: p.signature, enabled: p.enabled }
    : { plugin_id, installed: false };
};

const applySnapshot = async (s: PluginSnapshot) => {
  if (!s.installed) {
    await PluginInstallation.deleteOne({ plugin_id: s.plugin_id });
  } else {
    // Re-verify on every write, including rollbacks: only InvyoX-signed code is ever stored
    if (!packageSignatureValid(await pinnedKey(), s.manifest, s.code!, s.signature!)) throw new Error('Add-on signature did not verify.');
    await PluginInstallation.updateOne(
      { plugin_id: s.plugin_id },
      { $set: { version: s.version, manifest: s.manifest, code: s.code, code_sha256: sha256(s.code!), signature: s.signature, enabled: s.enabled !== false } },
      { upsert: true },
    );
  }
  broadcastSystem('plugins_changed', { plugin_id: s.plugin_id });
};

const common = {
  target: 'plugins',
  targetOf: (v: PluginSnapshot) => `plugin:${v.plugin_id}`,
  read: (v?: PluginSnapshot) => snapshotOf(String(v?.plugin_id)),
  apply: applySnapshot,
};

registerHandler({
  type: 'plugin.install',
  ...COMMAND_CATALOG['plugin.install'],
  ...common,
  async validate(payload: any) {
    const pkg = payload?.package;
    const errors = await checkPackage(pkg);
    if (errors.length) return { errors };
    return {
      errors: [],
      value: { plugin_id: pkg.manifest.id, installed: true, version: pkg.manifest.version, manifest: pkg.manifest, code: pkg.code, code_sha256: sha256(pkg.code), signature: pkg.signature, enabled: true },
    };
  },
});

registerHandler({
  type: 'plugin.uninstall',
  ...COMMAND_CATALOG['plugin.uninstall'],
  ...common,
  async validate(payload: any) {
    const plugin_id = String(payload?.plugin_id ?? '');
    if (!(await PluginInstallation.exists({ plugin_id }))) return { errors: [`Add-on "${plugin_id}" is not installed.`] };
    return { errors: [], value: { plugin_id, installed: false } };
  },
});

/** The owner switches an add-on off or on in the app (InvyoX cannot send this). */
registerHandler({
  type: 'plugin.set_enabled',
  label: 'Switch an add-on on or off',
  scope: 'plugins',
  sensitive: false,
  ownerOnly: true,
  ...common,
  async validate(payload: any) {
    const current = await snapshotOf(String(payload?.plugin_id ?? ''));
    if (!current.installed) return { errors: ['That add-on is not installed.'] };
    return { errors: [], value: { ...current, enabled: payload?.enabled === true } };
  },
});
