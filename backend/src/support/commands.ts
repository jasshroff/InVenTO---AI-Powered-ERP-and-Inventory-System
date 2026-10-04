import Settings from '../models/Settings';
import { getSettings, invalidateSettings } from '../utils/settings';
import { consentsOf, sanitizeConsents, sanitizeSupportPreferences, supportPreferencesOf } from '../utils/storeConfig';
import { broadcastSystem } from '../utils/realtime';
import { COMMAND_CATALOG, CommandEnvelope, CommandFailure, DIAGNOSTIC_SECTIONS, SupportScope } from './protocol';
import { DiagnosticSection, collectDiagnostics } from './diagnostics';
import { verifyCommandSignature } from './crypto';
import { AuditEvent, IAuditEvent, IRemoteCommand, RemoteCommand, SupportSession } from './models';
import { enqueue } from './outbox';

/**
 * Remote command engine. A command runs only after every check below passes, in this order:
 * signature (pinned cloud key) → addressed to this store → not expired → a handler exists →
 * the owner's session is still active locally → the owner approved the command's scope →
 * the payload is valid → (sensitive commands) the owner approves this specific command.
 */

type Actor = { kind: 'owner' | 'support' | 'system'; id?: string; name?: string };

interface HandlerBase<T> {
  type: string;
  label: string;
  scope: SupportScope;
  sensitive: boolean;
  target: string;   // what it changes or reads, as shown in the audit log
  /** Per-item target (e.g. "plugin:karigar-report"), so rollback ordering is per item. */
  targetOf?(value: T): string;
  /** Owner actions in the app only — never accepted from InvyoX Cloud. */
  ownerOnly?: boolean;
  validate(payload: unknown): Promise<{ value?: T; errors: string[] }>;
}

/** Changes a setting. read/apply must be idempotent: rollback re-applies the old value. */
export interface ChangeHandler<T = any> extends HandlerBase<T> {
  kind?: 'change';
  /** Current state of what `value` would change (value identifies the item for per-item handlers). */
  read(value?: T): Promise<T>;
  apply(value: T): Promise<void>;
}

/** Read-only: returns a report for InvyoX. What was shared is kept in the owner's audit log. */
export interface ReportHandler<T = any> extends HandlerBase<T> {
  kind: 'report';
  collect(value: T): Promise<Record<string, unknown>>;
}

export type CommandHandler<T = any> = ChangeHandler<T> | ReportHandler<T>;
const isChange = (h: CommandHandler | undefined): h is ChangeHandler => Boolean(h) && h!.kind !== 'report';

const handlers = new Map<string, CommandHandler>();
export const registerHandler = (h: CommandHandler) => { handlers.set(h.type, h); };
export const handlerFor = (type: string) => handlers.get(type);

registerHandler({
  type: 'support_preferences.update',
  ...COMMAND_CATALOG['support_preferences.update'],
  target: 'settings.support_preferences',
  async validate(payload) {
    const errors: string[] = [];
    const value = sanitizeSupportPreferences(payload, (await getSettings()).support_preferences, errors);
    return { value, errors };
  },
  async read() { return supportPreferencesOf(await getSettings()); },
  async apply(value) {
    await Settings.updateOne({ key: 'store' }, { $set: { support_preferences: value } });
    invalidateSettings();
    broadcastSystem('settings_changed', { action: 'support_preferences' });
  },
});

registerHandler({
  type: 'diagnostics.request',
  kind: 'report',
  ...COMMAND_CATALOG['diagnostics.request'],
  target: 'diagnostics',
  async validate(payload: any) {
    const errors: string[] = [];
    const extra = Object.keys(payload || {}).filter(k => k !== 'sections');
    if (extra.length) errors.push(`Unknown diagnostics option "${extra[0]}".`);
    let sections: DiagnosticSection[] = [...DIAGNOSTIC_SECTIONS];
    if (payload?.sections !== undefined) {
      const list = Array.isArray(payload.sections) ? payload.sections : [];
      const unknown = list.find((x: unknown) => !(DIAGNOSTIC_SECTIONS as readonly unknown[]).includes(x));
      if (unknown !== undefined || !list.length) errors.push(`Sections must be some of: ${DIAGNOSTIC_SECTIONS.join(', ')}.`);
      else sections = DIAGNOSTIC_SECTIONS.filter(x => list.includes(x));
    }
    return { value: sections, errors };
  },
  collect: (sections: DiagnosticSection[]) => collectDiagnostics(sections),
});

/** Scopes the owner can switch off for good in setup / Support → Licence & activation. */
export const CONSENT_FOR_SCOPE: Partial<Record<SupportScope, 'diagnostics' | 'addons'>> = { diagnostics: 'diagnostics', plugins: 'addons' };

/** Scopes the owner has switched off (they cannot be granted in a session or used by a command). */
export const refusedScopes = async (): Promise<SupportScope[]> => {
  const c = consentsOf(await getSettings());
  return (Object.keys(CONSENT_FOR_SCOPE) as SupportScope[]).filter(s => c[CONSENT_FOR_SCOPE[s]!] === false);
};

/** The owner changes what InvyoX may ever do (diagnostics, add-ons) — audited and undoable. */
registerHandler({
  type: 'consents.update',
  label: 'Change what InvyoX may do',
  scope: 'config.update',
  sensitive: false,
  ownerOnly: true,
  target: 'settings.consents',
  async validate(payload: any) {
    const current = consentsOf(await getSettings());
    const next = sanitizeConsents({ diagnostics: payload?.diagnostics ?? current.diagnostics, addons: payload?.addons ?? current.addons }, current);
    return { value: next, errors: [] };
  },
  async read() { return consentsOf(await getSettings()); },
  async apply(value) {
    await Settings.updateOne({ key: 'store' }, { $set: { consents: value } });
    invalidateSettings();
    broadcastSystem('settings_changed', { action: 'consents' });
  },
});

export interface CommandOutcome {
  status: 'succeeded' | 'failed' | 'rejected' | 'awaiting_approval';
  failure?: { code: CommandFailure; message: string };
  result?: Record<string, unknown>;
}

const fail = (code: CommandFailure, message: string, status: 'failed' | 'rejected' = 'rejected'): CommandOutcome => ({ status, failure: { code, message } });

const supportActor = (env: CommandEnvelope): Actor => ({ kind: 'support', id: env.issued_by?.id, name: env.issued_by?.name });

const reportResult = (command_id: string, outcome: CommandOutcome) =>
  enqueue('command.result', { command_id, status: outcome.status, failure: outcome.failure, result: outcome.result });

const outcomeOf = (doc: IRemoteCommand): CommandOutcome => ({ status: doc.status as CommandOutcome['status'], failure: doc.failure as CommandOutcome['failure'], result: doc.result });

const sessionUsable = async (session_id: string) => {
  const session = await SupportSession.findOne({ session_id });
  return session && ['pending', 'active'].includes(session.status) && session.expires_at.getTime() > Date.now() ? session : null;
};

const changedKeys = (a: any, b: any) => Object.keys({ ...a, ...b }).filter(k => JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k]));

/** Run a validated change and write its audit event. */
const execute = async (doc: IRemoteCommand, handler: CommandHandler, value: unknown, approval: IAuditEvent['approval_source']): Promise<CommandOutcome> => {
  const env = doc.envelope as CommandEnvelope;
  let outcome: CommandOutcome;
  try {
    if (handler.kind === 'report') {
      const bundle = await handler.collect(value);
      await AuditEvent.create({
        actor: supportActor(env), action: env.type, target: handler.target, session_id: env.session_id, command_id: env.command_id,
        ticket_id: env.ticket_id, reason: env.reason, new_value: bundle, approval_source: approval, rollback_available: false,
      });
      outcome = { status: 'succeeded', result: { bundle } };
      doc.set({ status: outcome.status, result: outcome.result, completed_at: new Date() });
      await doc.save();
      broadcastSystem('support_changed', { action: 'command', type: env.type, status: outcome.status });
      return outcome;
    }
    const old_value = await handler.read(value);
    await handler.apply(value);
    const new_value = await handler.read(value);
    await AuditEvent.create({
      actor: supportActor(env), action: env.type, target: handler.targetOf?.(value) ?? handler.target, session_id: env.session_id, command_id: env.command_id,
      ticket_id: env.ticket_id, reason: env.reason, old_value, new_value, approval_source: approval, rollback_available: true,
    });
    outcome = { status: 'succeeded', result: { changed: changedKeys(old_value, new_value) } };
  } catch (err: any) {
    await AuditEvent.create({
      actor: supportActor(env), action: `${env.type}.failed`, target: handler.target, session_id: env.session_id, command_id: env.command_id,
      ticket_id: env.ticket_id, reason: String(err?.message || err).slice(0, 300), approval_source: approval,
    });
    outcome = fail('execution_error', 'The store could not apply this change.', 'failed');
  }
  doc.set({ status: outcome.status, result: outcome.result, failure: outcome.failure, completed_at: new Date() });
  await doc.save();
  broadcastSystem('support_changed', { action: 'command', type: env.type, status: outcome.status });
  return outcome;
};

/**
 * Verify and run one command delivered by InvyoX Cloud. Never throws for a bad command — every
 * refusal is a structured outcome that is audited locally and reported back to the cloud.
 */
export const receiveCommand = async (
  delivered: { envelope: CommandEnvelope; signature: string },
  trust: { cloudPublicKey: string; storeId: string },
): Promise<CommandOutcome> => {
  const env = delivered?.envelope;
  if (!env || typeof env !== 'object' || !trust.cloudPublicKey || !verifyCommandSignature(trust.cloudPublicKey, env, delivered.signature)) {
    // Not provably from InvyoX: record it, but never let its (forgeable) id occupy a real command's slot
    await AuditEvent.create({
      actor: { kind: 'system' }, action: 'command.refused', target: String(env?.type || 'unknown').slice(0, 60),
      reason: 'bad_signature: the command was not signed by the pinned InvyoX key', approval_source: 'none',
    });
    return fail('bad_signature', 'Signature did not verify against the pinned InvyoX key.');
  }

  // Already seen: return the earlier outcome (the cloud redelivers when a result was lost)
  const existing = await RemoteCommand.findOne({ command_id: env.command_id });
  if (existing) {
    const prior = outcomeOf(existing);
    if (existing.status !== 'awaiting_approval') await reportResult(env.command_id, prior);
    return prior;
  }

  let doc: IRemoteCommand;
  try {
    doc = await RemoteCommand.create({ command_id: env.command_id, session_id: env.session_id, type: env.type, envelope: env, signature: delivered.signature, status: 'processing' });
  } catch (err: any) {
    if (err?.code === 11000) return outcomeOf((await RemoteCommand.findOne({ command_id: env.command_id }))!);
    throw err;
  }

  const refuse = async (outcome: CommandOutcome) => {
    doc.set({ status: outcome.status, failure: outcome.failure, completed_at: new Date() });
    await doc.save();
    await AuditEvent.create({
      actor: supportActor(env), action: 'command.refused', target: env.type, session_id: env.session_id, command_id: env.command_id,
      ticket_id: env.ticket_id, reason: `${outcome.failure?.code}: ${outcome.failure?.message}`, approval_source: 'none',
    });
    await reportResult(env.command_id, outcome);
    broadcastSystem('support_changed', { action: 'command', type: env.type, status: outcome.status });
    return outcome;
  };

  if (env.store_id !== trust.storeId) return refuse(fail('wrong_store', 'This command is addressed to another store.'));
  if (!(new Date(env.expires_at).getTime() > Date.now())) return refuse(fail('expired', 'This command has expired.'));
  const handler = handlerFor(env.type);
  if (!handler || handler.ownerOnly) return refuse(fail('unsupported_command', `This version of InVenTO does not support "${env.type}".`));
  const session = await sessionUsable(env.session_id);
  if (!session) return refuse(fail('session_inactive', 'The owner has not got an active support session for this.'));
  if (!session.scopes.includes(handler.scope)) return refuse(fail('out_of_scope', `The owner did not allow "${handler.scope}" in this session.`));
  if ((await refusedScopes()).includes(handler.scope)) return refuse(fail('out_of_scope', `The owner has switched off "${handler.scope}" for this store.`));
  const { value, errors } = await handler.validate(env.payload);
  if (errors.length) return refuse(fail('invalid_payload', errors[0]));

  if (handler.sensitive) {
    doc.set({ status: 'awaiting_approval' });
    await doc.save();
    await AuditEvent.create({
      actor: supportActor(env), action: 'command.awaiting_approval', target: handler.target, session_id: env.session_id,
      command_id: env.command_id, ticket_id: env.ticket_id, reason: env.reason, new_value: value, approval_source: 'none',
    });
    const outcome: CommandOutcome = { status: 'awaiting_approval' };
    await reportResult(env.command_id, outcome);
    broadcastSystem('support_changed', { action: 'approval_needed', type: env.type });
    return outcome;
  }

  const outcome = await execute(doc, handler, value, 'session_scope');
  await reportResult(env.command_id, outcome);
  return outcome;
};

/** Owner decision on a sensitive command. Approval re-checks the session and payload at that moment. */
export const decideCommand = async (command_id: string, approve: boolean, owner: Actor): Promise<CommandOutcome> => {
  const doc = await RemoteCommand.findOne({ command_id, status: 'awaiting_approval' });
  if (!doc) throw Object.assign(new Error('No command waiting for your approval with that id.'), { status: 404 });
  const env = doc.envelope as CommandEnvelope;
  doc.decided_by = owner;
  const handler = handlerFor(env.type);
  let outcome: CommandOutcome;
  if (!approve) {
    outcome = fail('rejected_by_owner', 'The owner declined this change.');
    doc.set({ status: outcome.status, failure: outcome.failure, completed_at: new Date() });
    await doc.save();
    await AuditEvent.create({
      actor: owner, action: 'command.rejected', target: handler?.target || env.type, session_id: env.session_id, command_id,
      ticket_id: env.ticket_id, reason: env.reason, approval_source: 'owner',
    });
  } else if (!handler || !(await sessionUsable(env.session_id))) {
    outcome = fail('session_inactive', 'The support session ended before the change was approved.');
    doc.set({ status: outcome.status, failure: outcome.failure, completed_at: new Date() });
    await doc.save();
  } else {
    const { value, errors } = await handler.validate(env.payload);
    if (errors.length) {
      outcome = fail('invalid_payload', errors[0]);
      doc.set({ status: outcome.status, failure: outcome.failure, completed_at: new Date() });
      await doc.save();
    } else {
      outcome = await execute(doc, handler, value, 'owner_command_approval');
    }
  }
  await reportResult(command_id, outcome);
  broadcastSystem('support_changed', { action: 'command', type: env.type, status: outcome.status });
  return outcome;
};

/** The owner changes a support-managed setting directly in the app (audited the same way). */
export const applyAsOwner = async (type: string, payload: unknown, owner: Actor) => {
  const handler = handlerFor(type);
  if (!isChange(handler)) throw Object.assign(new Error('Unknown setting.'), { status: 400 });
  const { value, errors } = await handler.validate(payload);
  if (errors.length) throw Object.assign(new Error(errors[0]), { status: 400 });
  const old_value = await handler.read(value);
  await handler.apply(value);
  const new_value = await handler.read(value);
  await AuditEvent.create({ actor: owner, action: type, target: handler.targetOf?.(value) ?? handler.target, old_value, new_value, approval_source: 'owner', rollback_available: true });
  return new_value;
};

/**
 * Undo a change by restoring its old value. Only the latest change to a target can be rolled back,
 * so an older rollback never silently overwrites something changed after it.
 */
export const rollback = async (auditId: string, owner: Actor) => {
  const ev = await AuditEvent.findById(auditId);
  if (ev?.rolled_back_at) throw Object.assign(new Error('This change was already rolled back.'), { status: 409 });
  if (!ev || !ev.rollback_available) throw Object.assign(new Error('This change cannot be rolled back.'), { status: 400 });
  const latest = await AuditEvent.findOne({ target: ev.target, rollback_available: true }).sort({ createdAt: -1, _id: -1 });
  if (!latest || String(latest._id) !== String(ev._id)) {
    throw Object.assign(new Error('A later change was made to the same setting. Roll that back first.'), { status: 409 });
  }
  const handler = handlerFor(ev.action);
  if (!isChange(handler)) throw Object.assign(new Error('This change cannot be rolled back.'), { status: 400 });
  const current = await handler.read(ev.old_value);
  await handler.apply(ev.old_value);
  ev.set({ rolled_back_at: new Date(), rolled_back_by: owner, rollback_available: false });
  await ev.save();
  return AuditEvent.create({
    actor: owner, action: `${ev.action}.rollback`, target: ev.target, session_id: ev.session_id, command_id: ev.command_id,
    ticket_id: ev.ticket_id, reason: 'Rolled back by the owner', old_value: current, new_value: ev.old_value,
    approval_source: 'owner', rollback_available: false, rollback_of: ev._id,
  });
};
