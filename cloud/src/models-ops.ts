import { Connection, Schema } from 'mongoose';

/**
 * Console operations data: staff sessions and approvals, the support inbox (teams, SLA policies,
 * internal notes, macros, saved views, attachments), product intelligence, engineering issues,
 * releases and the knowledge base.
 *
 * Internal notes and AI feedback are separate collections, never fields of the ticket document that is
 * projected to the store owner — so a projection bug cannot leak them.
 */

const Actor = new Schema({ kind: { type: String, required: true }, id: String, name: String }, { _id: false });
const Ref = new Schema({ id: { type: String, default: null }, name: { type: String, default: '' } }, { _id: false });

/** A signed-in console session (web cookie, API bearer, or service token). Only the token hash is kept. */
const ConsoleSessionSchema = new Schema({
  session_id: { type: String, required: true, unique: true },
  token_hash: { type: String, required: true, unique: true },
  agent_id: { type: String, required: true, index: true },
  kind: { type: String, enum: ['web', 'api', 'service'], required: true },
  // mfa_pending: password ok, waiting for the code · mfa_setup: must enrol MFA before anything else
  state: { type: String, enum: ['active', 'mfa_pending', 'mfa_setup'], default: 'active' },
  csrf_token: { type: String, default: '' },
  ip: { type: String, default: '' },
  user_agent: { type: String, default: '' },
  last_used_at: { type: Date, required: true },
  idle_expires_at: { type: Date },
  expires_at: { type: Date, required: true },
  mfa_attempts: { type: Number, default: 0 },
  revoked_at: { type: Date },
  revoked_by: { type: Actor },
  revoked_reason: { type: String, default: '' },
  label: { type: String, default: '' },
  purge_at: { type: Date, required: true },
}, { timestamps: true });
ConsoleSessionSchema.index({ purge_at: 1 }, { expireAfterSeconds: 0 });

/** Very sensitive console actions wait for a second admin (dual control). */
const AdminApprovalSchema = new Schema({
  approval_id: { type: String, required: true, unique: true },
  action: { type: String, required: true },
  summary: { type: String, required: true },
  params: { type: Schema.Types.Mixed, default: () => ({}) },
  requested_by: { type: Actor, required: true },
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'expired'], default: 'pending', index: true },
  decided_by: { type: Actor },
  decided_at: { type: Date },
  result: { type: Schema.Types.Mixed },
  expires_at: { type: Date, required: true },
}, { timestamps: true, minimize: false });

const SupportTeamSchema = new Schema({
  team_id: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  description: { type: String, default: '' },
  members: { type: [String], default: [], index: true },
  version: { type: Number, default: 0 },
}, { timestamps: true });

/** SLA targets in minutes (calendar time). `plan` '*' is the default; a plan-specific policy wins. */
const SlaTarget = new Schema({ first_response_min: Number, resolution_min: Number }, { _id: false });
const SlaPolicySchema = new Schema({
  policy_id: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  plan: { type: String, default: '*', index: true },
  targets: { urgent: SlaTarget, high: SlaTarget, normal: SlaTarget, low: SlaTarget },
  active: { type: Boolean, default: true },
  version: { type: Number, default: 0 },
}, { timestamps: true });

const TicketInternalNoteSchema = new Schema({
  note_id: { type: String, required: true, unique: true },
  ticket_id: { type: String, required: true, index: true },
  store_id: { type: String, required: true },
  author: { type: Actor, required: true },
  kind: { type: String, enum: ['note', 'handoff', 'escalation', 'call'], default: 'note' },
  body: { type: String, required: true },
  mentions: { type: [String], default: [], index: true },
  purge_at: { type: Date },
}, { timestamps: true });
TicketInternalNoteSchema.index({ purge_at: 1 }, { expireAfterSeconds: 0 });

const TicketAttachmentSchema = new Schema({
  attachment_id: { type: String, required: true, unique: true },
  ticket_id: { type: String, required: true, index: true },
  store_id: { type: String, required: true },
  source: { type: String, enum: ['owner', 'agent'], required: true },
  uploaded_by: { type: Actor, required: true },
  visibility: { type: String, enum: ['owner_visible', 'internal'], default: 'owner_visible' },
  filename: { type: String, required: true },
  content_type: { type: String, required: true },
  size_bytes: { type: Number, required: true },
  sha256: { type: String, required: true },
  data: { type: Buffer, required: true },
  consent: { given_by: Actor, given_at: Date, text: String },
  purge_at: { type: Date, required: true },
}, { timestamps: true });
TicketAttachmentSchema.index({ purge_at: 1 }, { expireAfterSeconds: 0 });

const MacroSchema = new Schema({
  macro_id: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  body: { type: String, required: true },
  add_tags: { type: [String], default: [] },
  set_status: { type: String, default: '' },
  visibility: { type: String, enum: ['shared', 'personal'], default: 'shared' },
  owner_id: { type: String, default: '' },
  usage_count: { type: Number, default: 0 },
  version: { type: Number, default: 0 },
}, { timestamps: true });

const SavedViewSchema = new Schema({
  view_id: { type: String, required: true, unique: true },
  owner_id: { type: String, required: true, index: true },
  name: { type: String, required: true },
  filters: { type: Schema.Types.Mixed, default: () => ({}) },
  shared: { type: Boolean, default: false },
}, { timestamps: true, minimize: false });

/** A single settings document for the support desk. */
const SupportSettingsSchema = new Schema({
  _id: { type: String, default: 'support' },
  stale_after_hours: { type: Number, default: 24 },
  breaching_soon_minutes: { type: Number, default: 60 },
  availability_text: { type: String, default: 'InvyoX support replies 9am–8pm IST, Monday to Saturday.' },
  business_hours: { type: Schema.Types.Mixed, default: () => ({ tz: 'Asia/Kolkata', days: [1, 2, 3, 4, 5, 6], start: '09:00', end: '20:00' }) },
}, { timestamps: true, minimize: false });

const ProductInsightSchema = new Schema({
  insight_id: { type: String, required: true, unique: true },
  type: { type: String, enum: ['bug', 'feature', 'vertical', 'training', 'compliance', 'hardware', 'upgrade'], required: true, index: true },
  title: { type: String, required: true },
  summary: { type: String, default: '' },
  module: { type: String, default: 'general', index: true },
  business_type: { type: String, default: '' },
  severity: { type: String, enum: ['low', 'normal', 'high', 'urgent'], default: 'normal' },
  status: { type: String, enum: ['new', 'accepted', 'planned', 'shipped', 'rejected'], default: 'new', index: true },
  source_ticket_ids: { type: [String], default: [], index: true },
  affected_store_ids: { type: [String], default: [] },
  count: { type: Number, default: 0 },
  first_seen_at: { type: Date },
  last_seen_at: { type: Date },
  suggested_action: { type: String, default: '' },
  owner_visible_status: { type: String, default: '' },
  plan_impact: { type: Schema.Types.Mixed, default: () => ({}) },
  engineering_issue_ids: { type: [String], default: [] },
  created_by: { type: Actor },
  version: { type: Number, default: 0 },
}, { timestamps: true, minimize: false });

const ChecklistItem = new Schema({ item: String, done: { type: Boolean, default: false }, done_by: Ref, done_at: Date }, { _id: false });
const ExternalLink = new Schema({ label: String, url: String }, { _id: false });

/** A structured engineering case made from support evidence (separate from the owner's ticket). */
const EngineeringIssueSchema = new Schema({
  issue_id: { type: String, required: true, unique: true },
  number: { type: Number, required: true },
  title: { type: String, required: true },
  summary: { type: String, default: '' },
  module: { type: String, default: 'general', index: true },
  internal_severity: { type: String, enum: ['s1', 's2', 's3', 's4'], default: 's3' },
  customer_urgency: { type: String, enum: ['low', 'normal', 'high', 'urgent'], default: 'normal' },
  status: { type: String, enum: ['new', 'triaged', 'in_progress', 'fixed', 'verified', 'wont_fix', 'duplicate'], default: 'new', index: true },
  reproducible: { type: String, enum: ['yes', 'no', 'unknown'], default: 'unknown' },
  repro_steps: { type: String, default: '' },
  expected: { type: String, default: '' },
  actual: { type: String, default: '' },
  impacted_versions: { type: [String], default: [] },
  fixed_in_version: { type: String, default: '' },
  ticket_ids: { type: [String], default: [], index: true },
  store_ids: { type: [String], default: [] },
  diagnostic_bundle_ids: { type: [String], default: [] },
  command_ids: { type: [String], default: [] },
  insight_ids: { type: [String], default: [] },
  release_ids: { type: [String], default: [] },
  external_links: { type: [ExternalLink], default: [] },
  owner_visible_summary: { type: String, default: '' },
  verification: { type: [ChecklistItem], default: [] },
  assignee: { type: Ref, default: () => ({}) },
  created_by: { type: Actor },
  version: { type: Number, default: 0 },
}, { timestamps: true, minimize: false });

/** A full-app release. `rev` is the optimistic-concurrency counter (`version` is the app version). */
const AppReleaseSchema = new Schema({
  release_id: { type: String, required: true, unique: true },
  version: { type: String, required: true, unique: true },
  channel: { type: String, enum: ['internal', 'beta', 'stable'], required: true, index: true },
  status: { type: String, enum: ['draft', 'rolling_out', 'paused', 'completed', 'withdrawn'], default: 'draft', index: true },
  notes: { type: String, default: '' },
  min_from_version: { type: String, default: '' },
  platforms: { type: [String], default: [] },
  download_url: { type: String, default: '' },
  sha256: { type: String, default: '' },
  rollout: {
    percent: { type: Number, default: 0 },
    plans: { type: [String], default: [] },
    business_types: { type: [String], default: [] },
    store_ids: { type: [String], default: [] },
  },
  known_issue_ids: { type: [String], default: [] },
  signature: { type: String, default: '' },
  started_at: { type: Date },
  paused_at: { type: Date },
  created_by: { type: Actor },
  rev: { type: Number, default: 0 },
}, { timestamps: true, minimize: false });

const StoreReleaseStateSchema = new Schema({
  store_id: { type: String, required: true },
  version: { type: String, required: true },
  state: { type: String, enum: ['offered', 'downloading', 'installing', 'installed', 'failed'], required: true, index: true },
  error: { type: String, default: '' },
  offered_at: { type: Date },
  reported_at: { type: Date },
}, { timestamps: true });
StoreReleaseStateSchema.index({ store_id: 1, version: 1 }, { unique: true });

const KnownIssueSchema = new Schema({
  known_issue_id: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  workaround: { type: String, default: '' },
  versions: { type: [String], default: [], index: true },
  ticket_ids: { type: [String], default: [] },
  engineering_issue_id: { type: String, default: '' },
  status: { type: String, enum: ['open', 'resolved'], default: 'open' },
  version: { type: Number, default: 0 },
}, { timestamps: true });

const KbArticleSchema = new Schema({
  article_id: { type: String, required: true, unique: true },
  slug: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  body: { type: String, required: true },
  audience: { type: String, enum: ['internal', 'owner', 'runbook'], default: 'internal', index: true },
  status: { type: String, enum: ['draft', 'published'], default: 'draft', index: true },
  module: { type: String, default: 'general' },
  categories: { type: [String], default: [] },
  tags: { type: [String], default: [] },
  helpful: { type: Number, default: 0 },
  unhelpful: { type: Number, default: 0 },
  created_by: { type: Actor },
  updated_by: { type: Actor },
  version: { type: Number, default: 0 },
}, { timestamps: true });
KbArticleSchema.index({ title: 'text', body: 'text', tags: 'text' });

const AiFeedbackSchema = new Schema({
  ticket_id: { type: String, required: true, index: true },
  rating: { type: String, enum: ['helpful', 'unhelpful', 'wrong_category', 'wrong_severity'], required: true },
  ai_category: { type: String, default: '' },
  correct_category: { type: String, default: '' },
  ai_severity: { type: String, default: '' },
  correct_severity: { type: String, default: '' },
  note: { type: String, default: '' },
  by: { type: Actor, required: true },
}, { timestamps: true });

/** Replay protection for create/convert/transition/sync: one response per (actor, operation, key). */
const IdempotencyRecordSchema = new Schema({
  actor_id: { type: String, required: true },
  operation: { type: String, required: true },
  key: { type: String, required: true },
  payload_hash: { type: String, required: true },
  state: { type: String, enum: ['in_progress', 'done'], default: 'in_progress' },
  status_code: { type: Number },
  body: { type: Schema.Types.Mixed },
  expires_at: { type: Date, required: true },
}, { timestamps: true, minimize: false });
IdempotencyRecordSchema.index({ actor_id: 1, operation: 1, key: 1 }, { unique: true });
IdempotencyRecordSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export const opsModels = (conn: Connection) => ({
  ConsoleSession: conn.model('ConsoleSession', ConsoleSessionSchema),
  AdminApproval: conn.model('AdminApproval', AdminApprovalSchema),
  SupportTeam: conn.model('SupportTeam', SupportTeamSchema),
  SlaPolicy: conn.model('SlaPolicy', SlaPolicySchema),
  TicketInternalNote: conn.model('TicketInternalNote', TicketInternalNoteSchema),
  TicketAttachment: conn.model('TicketAttachment', TicketAttachmentSchema),
  Macro: conn.model('Macro', MacroSchema),
  SavedView: conn.model('SavedView', SavedViewSchema),
  SupportSettings: conn.model('SupportSettings', SupportSettingsSchema),
  ProductInsight: conn.model('ProductInsight', ProductInsightSchema),
  EngineeringIssue: conn.model('EngineeringIssue', EngineeringIssueSchema),
  AppRelease: conn.model('AppRelease', AppReleaseSchema),
  StoreReleaseState: conn.model('StoreReleaseState', StoreReleaseStateSchema),
  KnownIssue: conn.model('KnownIssue', KnownIssueSchema),
  KbArticle: conn.model('KbArticle', KbArticleSchema),
  AiFeedback: conn.model('AiFeedback', AiFeedbackSchema),
  IdempotencyRecord: conn.model('IdempotencyRecord', IdempotencyRecordSchema),
});
