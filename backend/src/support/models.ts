import mongoose, { Schema, Document } from 'mongoose';
import { SCOPE_IDS } from './protocol';

/**
 * Local records for InvyoX support. The store is the authority on what the owner approved:
 * sessions, commands and the audit trail live here and are enforced here, whatever the cloud says.
 */

const Actor = new Schema({ kind: { type: String, required: true }, id: String, name: String }, { _id: false });

/** This installation's identity and its link to InvyoX Cloud (single document). */
export interface IConnectorState extends Document {
  key: string;
  install_id: string;          // stable local store identity, generated on first boot
  device_id: string;           // this backend host
  device_private_key: string;  // sealed; proves identity when (re-)registering
  device_public_key: string;
  store_id: string;            // assigned by InvyoX Cloud
  software_id: string;         // e.g. IX48213 — the ID the owner quotes to InvyoX support
  connector_token: string;     // sealed; bearer credential for the connector API
  cloud_url: string;
  cloud_public_key: string;    // pinned key that must sign every remote command
  status: 'unregistered' | 'active' | 'disabled' | 'offline';
  registered_at?: Date;
  last_heartbeat_at?: Date;
  last_attempt_at?: Date;
  missed_heartbeats: number;
  last_error: string;
  last_error_code: string;
  licence?: { payload: any; signature: string };  // latest licence lease signed by InvyoX
  licence_required: boolean;  // latched once this install has held a licence; never cleared by the app
  clock_high_water?: Date;    // latest time seen, to detect the clock being set back to stretch a lease
  disabled_reason: string;
  suspended: boolean;         // evaluated state, also read by the AI service
  suspended_reason: string;
}

const ConnectorStateSchema = new Schema<IConnectorState>({
  key: { type: String, required: true, unique: true, default: 'connector' },
  install_id: { type: String, required: true },
  device_id: { type: String, required: true },
  device_private_key: { type: String, required: true },
  device_public_key: { type: String, required: true },
  store_id: { type: String, default: '' },
  software_id: { type: String, default: '' },
  connector_token: { type: String, default: '' },
  cloud_url: { type: String, default: '' },
  cloud_public_key: { type: String, default: '' },
  status: { type: String, enum: ['unregistered', 'active', 'disabled', 'offline'], default: 'unregistered' },
  registered_at: Date,
  last_heartbeat_at: Date,
  last_attempt_at: Date,
  missed_heartbeats: { type: Number, default: 0 },
  last_error: { type: String, default: '' },
  last_error_code: { type: String, default: '' },
  licence: { type: Schema.Types.Mixed },
  licence_required: { type: Boolean, default: false },
  clock_high_water: Date,
  disabled_reason: { type: String, default: '' },
  suspended: { type: Boolean, default: false },
  suspended_reason: { type: String, default: '' },
}, { timestamps: true, collection: 'support_connector' });

export interface ISupportSession extends Document {
  session_id: string;
  code_hash: string;
  scopes: string[];
  reason: string;
  started_by: { kind: string; id?: string; name?: string };
  status: 'pending' | 'active' | 'revoked' | 'ended';
  expires_at: Date;
  agent_name: string;
  joined_at?: Date;
  revoked_at?: Date;
  revoked_by?: { kind: string; id?: string; name?: string };
}

const SupportSessionSchema = new Schema<ISupportSession>({
  session_id: { type: String, required: true, unique: true },
  code_hash: { type: String, required: true },
  scopes: { type: [String], enum: SCOPE_IDS, required: true },
  reason: { type: String, default: '' },
  started_by: { type: Actor, required: true },
  status: { type: String, enum: ['pending', 'active', 'revoked', 'ended'], default: 'pending' },
  expires_at: { type: Date, required: true },
  agent_name: { type: String, default: '' },
  joined_at: Date,
  revoked_at: Date,
  revoked_by: Actor,
}, { timestamps: true, collection: 'support_sessions' });

export interface IRemoteCommand extends Document {
  command_id: string;
  session_id: string;
  type: string;
  envelope: any;
  signature: string;
  status: 'processing' | 'awaiting_approval' | 'succeeded' | 'failed' | 'rejected';
  failure?: { code: string; message: string };
  result?: any;
  decided_by?: { kind: string; id?: string; name?: string };
  completed_at?: Date;
}

const RemoteCommandSchema = new Schema<IRemoteCommand>({
  command_id: { type: String, required: true, unique: true },
  session_id: { type: String, default: '' },
  type: { type: String, default: '' },
  envelope: { type: Schema.Types.Mixed, required: true },
  signature: { type: String, default: '' },
  status: { type: String, enum: ['processing', 'awaiting_approval', 'succeeded', 'failed', 'rejected'], required: true },
  failure: { code: String, message: String },
  result: Schema.Types.Mixed,
  decided_by: Actor,
  completed_at: Date,
}, { timestamps: true, collection: 'support_commands', minimize: false });

/**
 * Who changed what, when, why and under which approval — for every remote action and every
 * owner action on support settings. old_value enables rollback.
 */
export interface IAuditEvent extends Document {
  actor: { kind: 'owner' | 'support' | 'system'; id?: string; name?: string };
  action: string;
  target: string;
  session_id?: string;
  command_id?: string;
  ticket_id?: string | null;
  reason: string;
  old_value?: any;
  new_value?: any;
  approval_source: 'owner' | 'session_scope' | 'owner_command_approval' | 'none';
  rollback_available: boolean;
  rolled_back_at?: Date;
  rolled_back_by?: { kind: string; id?: string; name?: string };
  rollback_of?: mongoose.Types.ObjectId;
  createdAt?: Date;
}

const AuditEventSchema = new Schema<IAuditEvent>({
  actor: { type: Actor, required: true },
  action: { type: String, required: true },
  target: { type: String, default: '' },
  session_id: String,
  command_id: String,
  ticket_id: { type: String, default: null },
  reason: { type: String, default: '' },
  old_value: Schema.Types.Mixed,
  new_value: Schema.Types.Mixed,
  approval_source: { type: String, enum: ['owner', 'session_scope', 'owner_command_approval', 'none'], default: 'none' },
  rollback_available: { type: Boolean, default: false },
  rolled_back_at: Date,
  rolled_back_by: Actor,
  rollback_of: { type: Schema.Types.ObjectId },
}, { timestamps: true, collection: 'support_audit_events', minimize: false });
AuditEventSchema.index({ createdAt: -1 });

/** Messages for InvyoX Cloud, kept until delivered so nothing is lost while the shop is offline. */
export interface IOutboxItem extends Document {
  kind: 'ticket.message' | 'session.revoke' | 'command.result';
  payload: any;
  status: 'pending' | 'failed';
  attempts: number;
  next_attempt_at: Date;
  last_error: string;
  purge_at?: Date;
  createdAt?: Date;
}

const OutboxSchema = new Schema<IOutboxItem>({
  kind: { type: String, required: true },
  payload: { type: Schema.Types.Mixed, required: true },
  status: { type: String, enum: ['pending', 'failed'], default: 'pending' },
  attempts: { type: Number, default: 0 },
  next_attempt_at: { type: Date, default: () => new Date() },
  last_error: { type: String, default: '' },
  purge_at: { type: Date },   // set when delivery failed permanently; kept a while for diagnostics, then deleted
}, { timestamps: true, collection: 'support_outbox', minimize: false });
OutboxSchema.index({ status: 1, next_attempt_at: 1 });
OutboxSchema.index({ purge_at: 1 }, { expireAfterSeconds: 0 });

/** Undeliverable outbox items are kept this long (visible in diagnostic reports), then removed. */
export const FAILED_OUTBOX_RETENTION_DAYS = 30;

/** Last copy of the store's tickets fetched from InvyoX, shown when the cloud can't be reached. */
const TicketCacheSchema = new Schema({
  ticket_id: { type: String, required: true, unique: true },
  data: { type: Schema.Types.Mixed, required: true },
  last_activity_at: Date,
}, { timestamps: true, collection: 'support_ticket_cache', minimize: false });

/**
 * Counters, phones and tablets that use this installation (each browser that signs in reports itself).
 * Device facts only — reported to InvyoX in the heartbeat so support can see "only counter 2 fails".
 */
const ClientDeviceSchema = new Schema({
  device_id: { type: String, required: true, unique: true },
  kind: { type: String, enum: ['counter', 'phone', 'tablet'], default: 'counter' },
  label: { type: String, default: '' },
  platform: { type: String, default: '' },
  browser: { type: String, default: '' },
  app_version: { type: String, default: '' },
  last_user: { name: String, role: String },
  capabilities: { type: Schema.Types.Mixed, default: () => ({}) },
  permissions: { type: Schema.Types.Mixed, default: () => ({}) },
  printers: { type: [{ name: String, kind: String, connection: String, _id: false }], default: [] },
  scanners: { type: [{ name: String, connection: String, _id: false }], default: [] },
  last_seen_at: { type: Date, required: true },
}, { timestamps: true, collection: 'support_client_devices', minimize: false });

export const ConnectorState = mongoose.model<IConnectorState>('SupportConnector', ConnectorStateSchema);
export const ClientDevice = mongoose.model('SupportClientDevice', ClientDeviceSchema);
export const SupportSession = mongoose.model<ISupportSession>('SupportSession', SupportSessionSchema);
export const RemoteCommand = mongoose.model<IRemoteCommand>('RemoteCommand', RemoteCommandSchema);
export const AuditEvent = mongoose.model<IAuditEvent>('SupportAuditEvent', AuditEventSchema);
export const Outbox = mongoose.model<IOutboxItem>('SupportOutbox', OutboxSchema);
export const TicketCache = mongoose.model('SupportTicketCache', TicketCacheSchema);
