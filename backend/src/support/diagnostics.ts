import os from 'os';
import mongoose from 'mongoose';
import { getSettings } from '../utils/settings';
import { invoiceFormatOf, modulesOf, tagFormatOf } from '../utils/storeConfig';
import { DIAGNOSTIC_SECTIONS } from './protocol';
import { ConnectorState, Outbox, RemoteCommand } from './models';

/**
 * Diagnostic reports for InvyoX support. Everything here describes the *software* — versions,
 * health, settings shapes, error messages — never customers, stock, bills or money. Free text
 * (error messages) is passed through `redact` before it can leave the store.
 */

export type DiagnosticSection = (typeof DIAGNOSTIC_SECTIONS)[number];

/** Strip personal and secret values from free text such as error messages. */
export const redact = (text: string): string => String(text ?? '')
  .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]')
  .replace(/(mongodb(?:\+srv)?:\/\/)[^\s/@]+@/gi, '$1[credentials]@')
  .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
  .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi, '[gstin]')
  .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, '[pan]')
  .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g, '[ifsc]')
  .replace(/dup key: \{[^}]*\}/g, 'dup key: { [value] }')
  .replace(/\b(password|passwd|token|secret|authorization|api[_-]?key)\b(["']?\s*[:=]\s*)["']?[^\s"',}]+/gi, '$1$2[redacted]')
  .replace(/\b(?:\d[ -]?){8,}\d\b/g, '[number]')   // phone, account, Aadhaar, card numbers
  .slice(0, 300);

// ───────────── recent errors (in memory, redacted on capture) ─────────────

const MAX_ERRORS = 50;
const recentErrors: { at: string; message: string }[] = [];

export const recordError = (message: string) => {
  recentErrors.push({ at: new Date().toISOString(), message: redact(message) });
  if (recentErrors.length > MAX_ERRORS) recentErrors.splice(0, recentErrors.length - MAX_ERRORS);
};

let capturing = false;

/** Keep a redacted copy of what the server logs with console.error (output is unchanged). */
export const captureConsoleErrors = () => {
  if (capturing) return;
  capturing = true;
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    try {
      recordError(args.map(a => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    } catch { /* never let diagnostics break logging */ }
    original(...args);
  };
};

// ───────────── report ─────────────

const databaseHealth = async () => {
  const state = ['disconnected', 'connected', 'connecting', 'disconnecting'][mongoose.connection.readyState] || 'unknown';
  const db = mongoose.connection.db;
  if (!db || state !== 'connected') return { state };
  try {
    const started = Date.now();
    await db.admin().ping();
    const ping_ms = Date.now() - started;
    const info = await db.admin().buildInfo();
    const collections = (await db.listCollections({}, { nameOnly: true }).toArray()).length;
    return { state, ping_ms, server_version: info.version, collections };
  } catch (err: any) {
    return { state, error: redact(err?.message || String(err)) };
  }
};

const builders: Record<DiagnosticSection, () => Promise<unknown>> = {
  app: async () => ({
    version: require('../../package.json').version,
    node: process.version,
    platform: os.platform(),
    arch: os.arch(),
    uptime_s: Math.round(process.uptime()),
    memory_mb: Math.round(process.memoryUsage().rss / 1048576),
    time_zone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
    node_env: process.env.NODE_ENV || '',
  }),
  database: databaseHealth,
  modules: async () => {
    const s = await getSettings();
    return { business_type: s.business_type, setup_completed: s.setup_completed, enabled: modulesOf(s) };
  },
  // Layout choices only — no store text (headers, terms, bank details) is included
  print_profile: async () => {
    const s = await getSettings();
    const f = invoiceFormatOf(s);
    const t = tagFormatOf(s);
    return {
      invoice: { template: f.template, paper: f.paper, font: f.font, copies: f.copies, weight_decimals: f.weight_decimals, header_align: f.header_align },
      tags: { size: t.size, per_row: t.per_row, brand: t.brand },
    };
  },
  connector: async () => {
    const st = await ConnectorState.findOne({ key: 'connector' }).lean();
    const failed = await Outbox.find({ status: 'failed' }).sort({ createdAt: -1 }).limit(10).lean();
    return {
      software_id: st?.software_id || '', status: st?.status, missed_heartbeats: st?.missed_heartbeats ?? 0, last_error_code: st?.last_error_code || '',
      queued: await Outbox.countDocuments({ status: 'pending' }),
      failed_deliveries: failed.map(f => ({ kind: f.kind, attempts: f.attempts, error: redact(f.last_error), at: f.createdAt })),
    };
  },
  recent_errors: async () => recentErrors.slice(-20),
  failed_commands: async () => (await RemoteCommand.find({ status: { $in: ['failed', 'rejected'] } }).sort({ createdAt: -1 }).limit(10).lean())
    .map(c => ({ type: c.type, failure: c.failure?.code, at: c.completed_at })),
};

export const collectDiagnostics = async (sections: readonly DiagnosticSection[] = DIAGNOSTIC_SECTIONS) => {
  const report: Record<string, unknown> = { generated_at: new Date().toISOString() };
  for (const name of sections) {
    try { report[name] = await builders[name](); } catch (err: any) { report[name] = { error: redact(err?.message || String(err)) }; }
  }
  // Plain JSON (dates as ISO strings, no undefined), so the owner's copy is byte-for-byte what InvyoX receives
  return JSON.parse(JSON.stringify(report)) as Record<string, unknown>;
};
