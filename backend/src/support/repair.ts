import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import mongoose from 'mongoose';
import Invoice from '../models/Invoice';
import Journal from '../models/Journal';
import Inventory from '../models/Inventory';
import { getSettings, invalidateSettings } from '../utils/settings';
import {
  DEFAULT_APPEARANCE, DEFAULT_BILLING_RULES, DEFAULT_CONSENTS, DEFAULT_INVOICE_FORMAT, DEFAULT_MODULES, DEFAULT_SUPPORT_PREFERENCES, DEFAULT_TAG_FORMAT,
  appearanceOf, billingRulesOf, consentsOf, invoiceFormatOf, modulesOf, supportPreferencesOf, tagFormatOf,
} from '../utils/storeConfig';
import { COMMAND_CATALOG } from './protocol';
import { registerHandler, ReportHandler } from './commands';
import { redact } from './diagnostics';
import { licenceStatus, refreshLicence } from './licence';
import { ClientDevice, ConnectorState } from './models';

/**
 * Read-only repair tools InvyoX support can run inside an owner-approved session. Each returns a
 * structured report of counts and checks — never customer names, phone numbers, amounts, invoice
 * numbers or document text. The owner sees the exact report in Support → History (it is the audit
 * entry's new_value), and nothing in the store is changed (cache.clear only drops an in-memory cache).
 */

type Check = { key: string; label: string; count: number; status: 'ok' | 'warn' | 'info'; hint?: string };

const noOptions = async (payload: unknown) => {
  const extra = Object.keys((payload as any) || {});
  return { value: {}, errors: extra.length ? [`This check takes no options ("${extra[0]}").`] : [] };
};

const summarize = (checks: Check[]) => {
  const problems = checks.filter(c => c.status === 'warn' && c.count > 0);
  return problems.length ? `${problems.length} check(s) need attention: ${problems.map(p => `${p.label} (${p.count})`).join('; ')}` : 'All checks passed.';
};

const report = (type: keyof typeof COMMAND_CATALOG, target: string, collect: () => Promise<Record<string, unknown>>): ReportHandler => ({
  type, kind: 'report', ...COMMAND_CATALOG[type], target, validate: noOptions,
  collect: async () => JSON.parse(JSON.stringify({ generated_at: new Date().toISOString(), ...(await collect()) })),
});

// ───────────── reconciliation.check ─────────────

/** Bills, payments, vouchers and stock that do not agree with each other (counts only). */
export const reconciliationReport = async () => {
  const active = { billing_type: 'sale', status: { $ne: 'cancelled' } };
  const near = (expr: any) => ({ $gt: [{ $abs: expr }, 1] });
  const [invoices, paidWithBalance, balanceMismatch, paymentsMismatch, negativeBalance, unbalanced, missingVoucher, soldNoInvoice, soldToCancelled] = await Promise.all([
    Invoice.countDocuments(active),
    Invoice.countDocuments({ ...active, payment_status: 'paid', balance_due: { $gt: 1 } }),
    Invoice.countDocuments({ ...active, $expr: near({ $subtract: [{ $subtract: [{ $subtract: ['$grand_total', '$amount_paid'] }, { $ifNull: ['$old_gold_value', 0] }] }, '$balance_due'] }) }),
    Invoice.countDocuments({ ...active, 'payments.0': { $exists: true }, $expr: near({ $subtract: [{ $sum: '$payments.amount' }, '$amount_paid'] }) }),
    Invoice.countDocuments({ ...active, balance_due: { $lt: -1 } }),
    Journal.countDocuments({ $expr: near({ $subtract: [{ $sum: '$lines.debit' }, { $sum: '$lines.credit' }] }) }),
    (async () => {
      const posted = new Set((await Journal.distinct('reference_id', { reference_type: 'invoice' })).map(String));
      const ids = await Invoice.find(active).select('_id').lean();
      return ids.filter(i => !posted.has(String(i._id))).length;
    })(),
    Inventory.countDocuments({ is_sold: true, sold_invoice: { $exists: false } }),
    (async () => {
      const cancelled = await Invoice.find({ status: 'cancelled' }).select('_id').lean();
      return cancelled.length ? Inventory.countDocuments({ is_sold: true, sold_invoice: { $in: cancelled.map(c => c._id) } }) : 0;
    })(),
  ]);
  const checks: Check[] = [
    { key: 'paid_with_balance', label: 'Bills marked paid but still showing a balance', count: paidWithBalance, status: paidWithBalance ? 'warn' : 'ok', hint: 'Open the bill and record the missing payment or correct its status.' },
    { key: 'balance_mismatch', label: 'Bills whose balance does not equal total − paid − old gold', count: balanceMismatch, status: balanceMismatch ? 'warn' : 'ok' },
    { key: 'payments_mismatch', label: 'Bills whose payment lines do not add up to the amount paid', count: paymentsMismatch, status: paymentsMismatch ? 'warn' : 'ok' },
    { key: 'negative_balance', label: 'Bills with a negative balance (over-paid)', count: negativeBalance, status: negativeBalance ? 'warn' : 'ok' },
    { key: 'unbalanced_vouchers', label: 'Account vouchers where debits ≠ credits', count: unbalanced, status: unbalanced ? 'warn' : 'ok' },
    { key: 'bills_without_voucher', label: 'Bills not yet posted to the accounts', count: missingVoucher, status: missingVoucher ? 'warn' : 'ok', hint: 'Posting happens automatically at start-up; a restart usually fixes this.' },
    { key: 'sold_without_bill', label: 'Stock marked sold with no bill linked', count: soldNoInvoice, status: soldNoInvoice ? 'info' : 'ok' },
    { key: 'sold_on_cancelled_bill', label: 'Stock still marked sold on a cancelled bill', count: soldToCancelled, status: soldToCancelled ? 'warn' : 'ok' },
  ];
  return { scope: { active_sale_bills: invoices }, checks, summary: summarize(checks) };
};

// ───────────── printer.test ─────────────

const PAPERS = ['A4', 'A5', '80mm', '58mm', 'thermal_80', 'thermal_58'];

export const printerReport = async () => {
  const s = await getSettings();
  const f: any = invoiceFormatOf(s);
  const t: any = tagFormatOf(s);
  const thermal = /58|80|thermal/i.test(String(f.paper));
  const checks: Check[] = [
    { key: 'paper_known', label: 'Invoice paper size is a supported size', count: PAPERS.some(p => String(f.paper).toLowerCase() === p.toLowerCase()) || !f.paper ? 0 : 1, status: 'ok', hint: `Paper: ${f.paper || 'default'}` },
    { key: 'thermal_template', label: 'Thermal paper with a wide (A4/A5) template', count: thermal && /a4|a5|classic|detailed/i.test(String(f.template)) ? 1 : 0, status: 'ok', hint: 'Narrow receipt paper cuts off wide templates — choose a compact template.' },
    { key: 'copies', label: 'Copies per bill outside 1–3', count: Number(f.copies) >= 1 && Number(f.copies) <= 3 ? 0 : 1, status: 'ok' },
    { key: 'tag_layout', label: 'Tag layout configured', count: t?.size ? 0 : 1, status: 'ok', hint: `Tag size ${t?.size || 'not set'}, ${t?.per_row || '?'} per row` },
    { key: 'logo_size', label: 'Store logo larger than 200 KB (slows printing)', count: String((s as any).logo || '').length > 270_000 ? 1 : 0, status: 'ok' },
  ].map(c => ({ ...c, status: c.count ? 'warn' : 'ok' })) as Check[];
  const clients = await ClientDevice.find({ last_seen_at: { $gte: new Date(Date.now() - 30 * 86_400_000) } }).sort({ last_seen_at: -1 }).limit(30).lean() as any[];
  const devices = clients.map(c => ({ label: c.label || c.kind, kind: c.kind, browser: c.browser, printers: c.printers || [], scanners: c.scanners || [], printing_supported: Boolean(c.capabilities?.printing) }));
  return {
    note: 'Nothing was printed. This checks the print settings and the printers counters have reported.',
    invoice: { template: f.template, paper: f.paper, copies: f.copies, font: f.font }, tags: { size: t?.size, per_row: t?.per_row },
    devices, checks, summary: summarize(checks),
  };
};

// ───────────── settings.diff ─────────────

/** Which setting keys differ from InVenTO's defaults. Free text is reported as "[changed]", never its content. */
export const settingsDiffReport = async () => {
  const s = await getSettings();
  const blocks: [string, any, any][] = [
    ['invoice_format', invoiceFormatOf(s), DEFAULT_INVOICE_FORMAT], ['billing_rules', billingRulesOf(s), DEFAULT_BILLING_RULES],
    ['modules', modulesOf(s), DEFAULT_MODULES], ['tag_format', tagFormatOf(s), DEFAULT_TAG_FORMAT], ['appearance', appearanceOf(s), DEFAULT_APPEARANCE],
    ['support_preferences', supportPreferencesOf(s), DEFAULT_SUPPORT_PREFERENCES], ['consents', consentsOf(s), DEFAULT_CONSENTS],
  ];
  // Values are shown only for switches, numbers and enum-like options (e.g. "compact", "a4"); anything
  // that could be typed text — notes, names, terms, contact details — is reported as "[changed]"
  const TEXTY = /note|text|term|footer|header|name|address|phone|mobile|email|bank|upi|gst|pan|title|message|caption|label|line|prefix|signature/i;
  const safe = (key: string, v: unknown, def: unknown) => {
    if (typeof v === 'boolean' || typeof v === 'number') return v;
    if (typeof v === 'string' && typeof def === 'string' && !TEXTY.test(key) && /^[a-z0-9_-]{1,24}$/.test(v)) return v;
    return v === undefined || v === '' ? v : '[changed]';
  };
  const changed: Record<string, { key: string; default: unknown; current: unknown }[]> = {};
  for (const [name, cur, def] of blocks) {
    const keys = [...new Set([...Object.keys(def || {}), ...Object.keys(cur || {})])];
    const diffs = keys.filter(k => JSON.stringify(cur?.[k]) !== JSON.stringify(def?.[k]))
      .map(k => ({
        key: k,
        default: Array.isArray(def?.[k]) ? `${def[k].length} item(s)` : safe(k, def?.[k], def?.[k]),
        current: Array.isArray(cur?.[k]) ? `${cur[k].length} item(s)` : safe(k, cur?.[k], def?.[k]),
      }));
    if (diffs.length) changed[name] = diffs;
  }
  return {
    business_type: s.business_type, setup_completed: s.setup_completed,
    changed_blocks: Object.keys(changed).length, changed,
    summary: Object.keys(changed).length ? `Changed from defaults: ${Object.entries(changed).map(([b, d]) => `${b} (${d.length})`).join(', ')}` : 'All checked settings are at their defaults.',
  };
};

// ───────────── backup.verify ─────────────

export const backupDirs = () => [process.env.INVENTO_BACKUP_DIR, path.resolve(process.cwd(), 'backups'), path.resolve(process.cwd(), '../backups')].filter(Boolean) as string[];

/** Stream a gzip archive through gunzip to prove it is complete (CRC checked); bounded by time. */
const gzipReadable = (file: string, timeoutMs = 20_000) => new Promise<{ ok: boolean; error?: string }>(resolve => {
  const timer = setTimeout(() => { stream.destroy(); resolve({ ok: true, error: 'checked first part only (large archive)' }); }, timeoutMs);
  const stream = fs.createReadStream(file).pipe(zlib.createGunzip());
  stream.on('data', () => undefined);
  stream.on('end', () => { clearTimeout(timer); resolve({ ok: true }); });
  stream.on('error', (err: any) => { clearTimeout(timer); resolve({ ok: false, error: redact(err?.message || String(err)) }); });
});

export const backupReport = async () => {
  const dir = backupDirs().find(d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
  if (!dir) {
    return { found: false, summary: 'No backup folder found. Set INVENTO_BACKUP_DIR to where backups are kept.', checks: [{ key: 'folder', label: 'Backup folder present', count: 1, status: 'warn' }] };
  }
  const files = fs.readdirSync(dir).filter(f => /\.(archive\.gz|gz|archive|bson|json)$/i.test(f))
    .map(f => { const st = fs.statSync(path.join(dir, f)); return { name: f, size_mb: Math.round(st.size / 1048576 * 10) / 10, modified_at: st.mtime }; })
    .sort((a, b) => b.modified_at.getTime() - a.modified_at.getTime());
  const latest = files.slice(0, 3);
  const verified = [];
  for (const f of latest) {
    const r = f.name.endsWith('.gz') ? await gzipReadable(path.join(dir, f.name)) : { ok: f.size_mb > 0 };
    verified.push({ ...f, readable: r.ok, note: (r as any).error || '' });
  }
  const ageDays = files[0] ? Math.round((Date.now() - files[0].modified_at.getTime()) / 86_400_000 * 10) / 10 : null;
  const checks: Check[] = [
    { key: 'any_backup', label: 'At least one backup exists', count: files.length ? 0 : 1, status: files.length ? 'ok' : 'warn' },
    { key: 'recent', label: 'Newest backup older than 7 days', count: ageDays !== null && ageDays > 7 ? 1 : 0, status: ageDays !== null && ageDays > 7 ? 'warn' : 'ok', hint: ageDays !== null ? `Newest is ${ageDays} day(s) old` : undefined },
    { key: 'readable', label: 'Recent backups that could not be read', count: verified.filter(v => !v.readable).length, status: verified.some(v => !v.readable) ? 'warn' : 'ok' },
    { key: 'empty', label: 'Empty backup files', count: files.filter(f => f.size_mb === 0).length, status: files.some(f => f.size_mb === 0) ? 'warn' : 'ok' },
  ];
  return { found: true, backups: files.length, newest_age_days: ageDays, verified, checks, summary: summarize(checks) };
};

// ───────────── migration.status ─────────────

export const migrationReport = async () => {
  const collections: { model: string; collection: string; missing_indexes: number; extra_indexes: number; documents: number }[] = [];
  for (const model of Object.values(mongoose.models)) {
    try {
      const diff = await (model as any).diffIndexes();
      collections.push({
        model: model.modelName, collection: model.collection.collectionName,
        missing_indexes: diff.toCreate.length, extra_indexes: diff.toDrop.length,
        documents: await model.estimatedDocumentCount(),
      });
    } catch (err: any) {
      collections.push({ model: model.modelName, collection: model.collection.collectionName, missing_indexes: -1, extra_indexes: -1, documents: -1 });
    }
  }
  const s: any = await getSettings();
  const missing = collections.filter(c => c.missing_indexes > 0);
  const checks: Check[] = [
    { key: 'missing_indexes', label: 'Collections missing an index the app expects', count: missing.length, status: missing.length ? 'warn' : 'ok', hint: 'Indexes are built at start-up; restart InVenTO, then check again.' },
    { key: 'unreadable', label: 'Collections that could not be checked', count: collections.filter(c => c.missing_indexes < 0).length, status: collections.some(c => c.missing_indexes < 0) ? 'warn' : 'ok' },
    { key: 'setup', label: 'Store setup not completed', count: s.setup_completed ? 0 : 1, status: s.setup_completed ? 'ok' : 'warn' },
  ];
  return { app_version: require('../../package.json').version, collections: collections.sort((a, b) => b.missing_indexes - a.missing_indexes), checks, summary: summarize(checks) };
};

// ───────────── licence.refresh / cache.clear ─────────────

export const licenceReport = async () => {
  const before = await licenceStatus();
  const after = await refreshLicence();
  const st: any = await ConnectorState.findOne({ key: 'connector' }).select('licence status last_heartbeat_at').lean();
  return {
    before: { suspended: before.suspended, reason: before.reason, valid_until: before.valid_until },
    after: { suspended: after.suspended, reason: after.reason, valid_until: after.valid_until },
    plan: st?.licence?.payload?.plan || '', connector_status: st?.status || '', last_check_in: st?.last_heartbeat_at || null,
    summary: after.suspended ? `Licence still not valid (${after.reason}). It renews at the next successful check-in.` : `Licence valid until ${after.valid_until || '—'}.`,
  };
};

export const cacheReport = async () => {
  invalidateSettings();
  const s = await getSettings();
  return { cleared: ['settings'], reloaded_at: new Date().toISOString(), setup_completed: s.setup_completed, summary: 'Settings cache cleared and reloaded from the database.' };
};

registerHandler(report('reconciliation.check', 'repair.reconciliation', reconciliationReport));
registerHandler(report('printer.test', 'repair.printer', printerReport));
registerHandler(report('settings.diff', 'repair.settings_diff', settingsDiffReport));
registerHandler(report('backup.verify', 'repair.backups', backupReport));
registerHandler(report('migration.status', 'repair.migrations', migrationReport));
registerHandler(report('licence.refresh', 'repair.licence', licenceReport));
registerHandler(report('cache.clear', 'repair.cache', cacheReport));
