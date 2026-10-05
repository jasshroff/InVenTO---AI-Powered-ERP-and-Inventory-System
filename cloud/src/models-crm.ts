import { Connection, Schema, SchemaDefinition } from 'mongoose';

/**
 * InvyoX CRM: InvyoX's relationships with the businesses that use InVenTO. None of this is a store's
 * own data — retail customers, invoices and stock stay in each store's local database.
 *
 * Every mutable entity carries an id, creator/updater, an integer `version` (optimistic concurrency:
 * PATCH must send the version it read), archive state and ownership fields. Installations are linked by
 * the immutable cloud `store_id`; the Software ID is only a lookup/display key. Commercial data has no TTL.
 */

const Actor = new Schema({ kind: { type: String, required: true }, id: String, name: String }, { _id: false });

const base = (idField: string): SchemaDefinition => ({
  [idField]: { type: String, required: true, unique: true },
  created_by: { type: Actor },
  updated_by: { type: Actor },
  version: { type: Number, default: 0 },
  archived: { type: Boolean, default: false, index: true },
  archived_at: { type: Date },
  archived_reason: { type: String, default: '' },
});

export const LIFECYCLES = ['prospect', 'trial', 'onboarding', 'active', 'at_risk', 'churned'] as const;

const HealthFactor = new Schema({ key: String, label: String, points: Number, detail: String }, { _id: false });

const CrmAccountSchema = new Schema({
  ...base('account_id'),
  name: { type: String, required: true },
  name_lc: { type: String, required: true, index: true },
  lifecycle: { type: String, enum: LIFECYCLES, default: 'prospect', index: true },
  lifecycle_history: { type: [{ from: String, to: String, reason: String, at: Date, by: Actor, _id: false }], default: [] },
  business_type: { type: String, default: '' },
  city: { type: String, default: '' },
  state: { type: String, default: '' },
  account_owner_id: { type: String, default: '', index: true },
  account_owner_name: { type: String, default: '' },
  team_id: { type: String, default: '', index: true },
  source: { type: String, default: '' },
  tags: { type: [String], default: [] },
  trial_ends_at: { type: Date },
  last_contact_at: { type: Date },
  health: {
    score: { type: Number },
    factors: { type: [HealthFactor], default: [] },
    computed_at: { type: Date },
    override: { score: Number, reason: String, by: Actor, until: Date },
  },
}, { timestamps: true, minimize: false });
CrmAccountSchema.index({ account_owner_id: 1, lifecycle: 1, updatedAt: -1 });
CrmAccountSchema.index({ team_id: 1, lifecycle: 1 });
CrmAccountSchema.index({ updatedAt: -1, _id: -1 });

/** Which installation belongs to which account. One account may own many stores; a store has one account. */
const CrmStoreLinkSchema = new Schema({
  store_id: { type: String, required: true, unique: true },
  account_id: { type: String, required: true, index: true },
  linked_by: { type: Actor, required: true },
  linked_at: { type: Date, required: true },
  history: { type: [{ account_id: String, linked_by: Actor, linked_at: Date, unlinked_at: Date, reason: String, _id: false }], default: [] },
}, { timestamps: true });

const CrmContactSchema = new Schema({
  ...base('contact_id'),
  account_id: { type: String, required: true, index: true },
  name: { type: String, required: true },
  title: { type: String, default: '' },
  email: { type: String, default: '' },
  email_lc: { type: String, default: '', index: true },
  phone: { type: String, default: '' },
  phone_norm: { type: String, default: '', index: true },
  preferred_channel: { type: String, enum: ['in_app', 'phone', 'whatsapp', 'email', 'sms', ''], default: '' },
  verified: { email: { type: Boolean, default: false }, phone: { type: Boolean, default: false } },
  is_primary: { type: Boolean, default: false },
  provenance: { source: String, recorded_by: Actor, recorded_at: Date },
}, { timestamps: true, minimize: false });

/** Outreach preferences per contact, channel and purpose — separate from a store's diagnostic/add-on consent. */
const CrmConsentSchema = new Schema({
  consent_id: { type: String, required: true, unique: true },
  contact_id: { type: String, required: true, index: true },
  account_id: { type: String, required: true },
  channel: { type: String, enum: ['email', 'phone', 'whatsapp', 'sms', 'in_app'], required: true },
  purpose: { type: String, enum: ['support', 'onboarding', 'renewal', 'marketing'], required: true },
  status: { type: String, enum: ['granted', 'denied', 'withdrawn'], required: true },
  source: { type: String, required: true },
  evidence_ref: { type: String, default: '' },
  recorded_by: { type: Actor, required: true },
  recorded_at: { type: Date, required: true },
}, { timestamps: true });
CrmConsentSchema.index({ contact_id: 1, channel: 1, purpose: 1, recorded_at: -1 });

const CrmLeadSchema = new Schema({
  ...base('lead_id'),
  company_name: { type: String, required: true },
  company_lc: { type: String, required: true, index: true },
  contact_name: { type: String, default: '' },
  email: { type: String, default: '' },
  phone: { type: String, default: '' },
  email_lc: { type: String, default: '', index: true },
  phone_norm: { type: String, default: '', index: true },
  account_id: { type: String, default: '' },
  contact_id: { type: String, default: '' },
  business_type: { type: String, default: '' },
  city: { type: String, default: '' },
  source: { type: String, default: '', index: true },
  owner_id: { type: String, default: '', index: true },
  owner_name: { type: String, default: '' },
  status: { type: String, enum: ['new', 'working', 'qualified', 'disqualified', 'converted'], default: 'new', index: true },
  qualification: { need: String, budget: String, timeline: String, decision_maker: String, notes: String, score: Number },
  next_action: { type: String, default: '' },
  next_action_at: { type: Date },
  possible_duplicates: { type: [String], default: [] },
  duplicate_review: { type: String, enum: ['none', 'pending', 'not_duplicate', 'merged'], default: 'none' },
  converted: { account_id: String, deal_id: String, contact_id: String, at: Date, by: Actor },
}, { timestamps: true, minimize: false });

const Stage = new Schema({ stage_id: String, name: String, order: Number, terminal: { type: String, enum: ['won', 'lost', null], default: null }, archived: { type: Boolean, default: false } }, { _id: false });
const CrmPipelineSchema = new Schema({
  ...base('pipeline_id'),
  name: { type: String, required: true },
  is_default: { type: Boolean, default: false },
  stages: { type: [Stage], default: [] },
  // forward_only: stages can only advance (or jump to a terminal); any: any open stage
  transition_policy: { type: String, enum: ['forward_only', 'any'], default: 'any' },
}, { timestamps: true });

const CrmDealSchema = new Schema({
  ...base('deal_id'),
  account_id: { type: String, required: true, index: true },
  title: { type: String, required: true },
  pipeline_id: { type: String, required: true },
  stage_id: { type: String, required: true },
  status: { type: String, enum: ['open', 'won', 'lost'], default: 'open', index: true },
  owner_id: { type: String, default: '', index: true },
  owner_name: { type: String, default: '' },
  amount_minor: { type: Number, default: 0 },
  currency: { type: String, default: 'INR' },
  expected_close_at: { type: Date },
  plan_intent: { type: String, default: '' },
  lost_reason: { type: String, default: '' },
  closed_at: { type: Date },
  lead_id: { type: String, default: '' },
  stage_history: { type: [{ from: String, to: String, at: Date, by: Actor, note: String, _id: false }], default: [] },
}, { timestamps: true, minimize: false });
CrmDealSchema.index({ pipeline_id: 1, stage_id: 1, owner_id: 1 });

/** Timeline. Append-only: a correction is a new activity pointing at the one it corrects. */
const CrmActivitySchema = new Schema({
  activity_id: { type: String, required: true, unique: true },
  event_id: { type: String, unique: true, sparse: true },     // system events: deterministic, deduplicated
  account_id: { type: String, required: true },
  contact_id: { type: String, default: '' },
  deal_id: { type: String, default: '' },
  ticket_id: { type: String, default: '' },
  store_id: { type: String, default: '' },
  task_id: { type: String, default: '' },
  kind: { type: String, enum: ['note', 'call', 'meeting', 'email', 'support', 'system'], required: true },
  occurred_at: { type: Date, required: true },
  actor: { type: Actor, required: true },
  visibility: { type: String, enum: ['internal', 'team'], default: 'internal' },
  summary: { type: String, required: true },
  outcome: { type: String, default: '' },
  direction: { type: String, enum: ['inbound', 'outbound', ''], default: '' },
  duration_min: { type: Number },
  sentiment: { type: String, enum: ['positive', 'neutral', 'negative', ''], default: '' },
  ref: { type: { type: String }, id: String },               // the source record (may since be deleted)
  corrects: { type: String, default: '' },
}, { timestamps: true });
CrmActivitySchema.index({ account_id: 1, occurred_at: -1, _id: -1 });

const CrmTaskSchema = new Schema({
  ...base('task_id'),
  account_id: { type: String, default: '', index: true },
  title: { type: String, required: true },
  notes: { type: String, default: '' },
  assignee_id: { type: String, default: '' },
  assignee_name: { type: String, default: '' },
  team_id: { type: String, default: '' },
  due_at: { type: Date },
  status: { type: String, enum: ['pending', 'in_progress', 'done', 'cancelled'], default: 'pending' },
  priority: { type: String, enum: ['low', 'normal', 'high', 'urgent'], default: 'normal' },
  related: { type: { type: String, default: '' }, id: { type: String, default: '' } },
  reminder: { policy: { type: String, enum: ['none', 'at_due', 'day_before'], default: 'at_due' }, reminded_at: Date },
  completed_at: { type: Date },
  automation_run_id: { type: String, default: '' },
}, { timestamps: true, minimize: false });
CrmTaskSchema.index({ assignee_id: 1, status: 1, due_at: 1 });

const OnboardingItem = new Schema({
  item_id: String, title: String, owner_id: { type: String, default: '' }, due_at: Date,
  status: { type: String, enum: ['todo', 'done', 'blocked', 'skipped'], default: 'todo' },
  blocker: { type: String, default: '' }, blocked_since: Date, evidence: { type: String, default: '' },
  completed_at: Date, completed_by: Actor,
}, { _id: false });

const CrmOnboardingSchema = new Schema({
  ...base('onboarding_id'),
  account_id: { type: String, required: true, index: true },
  store_id: { type: String, default: '', index: true },
  template_version: { type: String, required: true },
  status: { type: String, enum: ['draft', 'in_progress', 'blocked', 'completed'], default: 'draft', index: true },
  owner_id: { type: String, default: '' },
  items: { type: [OnboardingItem], default: [] },
  completed_at: { type: Date },
  automation_run_id: { type: String, default: '' },
}, { timestamps: true, minimize: false });

/** Renewal reminders. They never change a licence: plan changes go through the existing plan-code flow. */
const CrmRenewalSchema = new Schema({
  ...base('renewal_id'),
  account_id: { type: String, required: true, index: true },
  store_id: { type: String, default: '' },
  due_at: { type: Date, required: true },
  status: { type: String, enum: ['upcoming', 'contacted', 'committed', 'renewed', 'churned', 'cancelled'], default: 'upcoming' },
  commercial_reference: { type: String, default: '' },
  amount_minor: { type: Number, default: 0 },
  currency: { type: String, default: 'INR' },
  owner_id: { type: String, default: '' },
  owner_name: { type: String, default: '' },
  notes: { type: String, default: '' },
  reminder_task_id: { type: String, default: '' },
}, { timestamps: true, minimize: false });
CrmRenewalSchema.index({ due_at: 1, status: 1 });

const CrmIntegrationSchema = new Schema({
  ...base('integration_id'),
  provider: { type: String, required: true },
  name: { type: String, required: true },
  status: { type: String, enum: ['pending_auth', 'connected', 'disconnected', 'error'], default: 'pending_auth' },
  secret_enc: { type: String, default: '' },          // sealed OAuth tokens; never returned
  webhook_secret_enc: { type: String, default: '' },
  scopes: { type: [String], default: [] },
  mapping_version: { type: Number, default: 1 },
  last_success_at: { type: Date },
  last_error: { type: String, default: '' },
  disconnected_at: { type: Date },
}, { timestamps: true, minimize: false });

/** One-time OAuth `state`, bound to the staff session that started the connection. */
const CrmOAuthStateSchema = new Schema({
  state_hash: { type: String, required: true, unique: true },
  integration_id: { type: String, required: true },
  session_id: { type: String, required: true },
  agent_id: { type: String, required: true },
  expires_at: { type: Date, required: true },
}, { timestamps: true });
CrmOAuthStateSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

const CrmExternalLinkSchema = new Schema({
  integration_id: { type: String, required: true },
  provider: { type: String, required: true },
  external_id: { type: String, required: true },
  entity_type: { type: String, enum: ['account', 'contact', 'deal'], required: true },
  entity_id: { type: String, required: true, index: true },
}, { timestamps: true });
CrmExternalLinkSchema.index({ integration_id: 1, provider: 1, entity_type: 1, external_id: 1 }, { unique: true });
CrmExternalLinkSchema.index({ integration_id: 1, entity_type: 1, entity_id: 1 }, { unique: true });

/**
 * Durable event outbox. Domain writes happen first; the event (with a deterministic id) is written
 * after, consumed idempotently, retried with backoff + jitter and dead-lettered after MAX_ATTEMPTS.
 * Processed events are kept for 30 days for replay/inspection.
 */
const CrmSyncEventSchema = new Schema({
  event_id: { type: String, required: true, unique: true },
  source: { type: String, required: true },
  event_type: { type: String, required: true, index: true },
  payload_version: { type: Number, default: 1 },
  payload: { type: Schema.Types.Mixed, default: () => ({}) },
  target_id: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'processing', 'done', 'dead'], default: 'pending' },
  attempts: { type: Number, default: 0 },
  next_attempt_at: { type: Date, required: true },
  locked_until: { type: Date },
  last_error: { type: String, default: '' },
  processed_at: { type: Date },
  purge_at: { type: Date },
}, { timestamps: true, minimize: false });
CrmSyncEventSchema.index({ status: 1, next_attempt_at: 1 });
CrmSyncEventSchema.index({ purge_at: 1 }, { expireAfterSeconds: 0 });

/** Automation outcomes: one run per (rule, trigger), so a replayed event never acts twice. */
const CrmAutomationRunSchema = new Schema({
  run_id: { type: String, required: true, unique: true },
  rule: { type: String, required: true },
  trigger: { type: String, required: true },
  status: { type: String, enum: ['done', 'skipped', 'failed'], required: true },
  outcome: { type: String, default: '' },
  created: { type: { type: String }, id: String },
}, { timestamps: true });
CrmAutomationRunSchema.index({ rule: 1, trigger: 1 }, { unique: true });

const CrmExportSchema = new Schema({
  export_id: { type: String, required: true, unique: true },
  resource: { type: String, required: true },
  filters: { type: Schema.Types.Mixed, default: () => ({}) },
  requested_by: { type: Actor, required: true },
  status: { type: String, enum: ['queued', 'ready', 'failed'], default: 'queued' },
  row_count: { type: Number, default: 0 },
  truncated: { type: Boolean, default: false },
  content: { type: String, default: '' },
  error: { type: String, default: '' },
  downloaded_at: { type: Date },
  expires_at: { type: Date, required: true },
}, { timestamps: true, minimize: false });
CrmExportSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export const crmModels = (conn: Connection) => ({
  CrmAccount: conn.model<any>('CrmAccount', CrmAccountSchema),
  CrmStoreLink: conn.model<any>('CrmStoreLink', CrmStoreLinkSchema),
  CrmContact: conn.model<any>('CrmContact', CrmContactSchema),
  CrmConsent: conn.model<any>('CrmConsent', CrmConsentSchema),
  CrmLead: conn.model<any>('CrmLead', CrmLeadSchema),
  CrmPipeline: conn.model<any>('CrmPipeline', CrmPipelineSchema),
  CrmDeal: conn.model<any>('CrmDeal', CrmDealSchema),
  CrmActivity: conn.model<any>('CrmActivity', CrmActivitySchema),
  CrmTask: conn.model<any>('CrmTask', CrmTaskSchema),
  CrmOnboarding: conn.model<any>('CrmOnboarding', CrmOnboardingSchema),
  CrmRenewal: conn.model<any>('CrmRenewal', CrmRenewalSchema),
  CrmIntegration: conn.model<any>('CrmIntegration', CrmIntegrationSchema),
  CrmOAuthState: conn.model<any>('CrmOAuthState', CrmOAuthStateSchema),
  CrmExternalLink: conn.model<any>('CrmExternalLink', CrmExternalLinkSchema),
  CrmSyncEvent: conn.model<any>('CrmSyncEvent', CrmSyncEventSchema),
  CrmAutomationRun: conn.model<any>('CrmAutomationRun', CrmAutomationRunSchema),
  CrmExport: conn.model<any>('CrmExport', CrmExportSchema),
});
