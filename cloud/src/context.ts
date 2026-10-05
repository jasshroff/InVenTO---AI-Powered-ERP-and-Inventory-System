import { CloudModels } from './models';
import { CommandSigner } from './signing';
import { TicketClassifier } from './classify';
import { Logger, Metrics } from './http';
import { SecretBox } from './secrets';

/** Modules that can be switched off without losing data (rollback = flag off + workers stop). */
export interface Features {
  crm: boolean;
  crm_automation: boolean;
  crm_integrations: boolean;
  releases: boolean;
}

/** The CRM event outbox, as routes see it (implemented in crm/events.ts). */
export interface EventBus {
  /** Record an event after its domain write. Never throws: CRM trouble must not break support flows. */
  emit: (type: string, payload: Record<string, unknown>, opts?: { event_id?: string; source?: string; target_id?: string }) => Promise<void>;
  /** Process due events now (tests and the background worker). */
  drain: (max?: number) => Promise<number>;
}

/** Everything a cloud route needs, passed in explicitly so tests can build an isolated cloud. */
export interface CloudContext {
  m: CloudModels;
  signer: CommandSigner;
  classifier: TicketClassifier;
  /** Console secret: signs cursors and derives the secret-box key when CONSOLE_SECRET_KEY is unset. */
  jwtSecret: string;
  box: SecretBox;
  heartbeatIntervalS: number;
  activePollS: number;
  /** New installations must claim a Software ID issued in the console (strict by default). */
  requireSoftwareId: boolean;
  /** Per-IP limit on /v1/connector/register. */
  registerLimit: { max: number; windowMs: number };
  /** How long data is kept, in days (enforced with MongoDB TTL indexes). */
  retention: { diagnosticsDays: number; ticketDays: number; auditDays: number; attachmentDays: number };
  /** Days a licence stays valid without a check-in. */
  licenceLeaseDays: number;
  /** The two fixed letters at the start of every Software ID. */
  softwareIdPrefix: string;
  /** Console sign-in: idle and absolute lifetimes, Secure cookie flag, extra trusted origins. */
  auth: { idleMinutes: number; absoluteHours: number; cookieSecure: 'auto' | boolean; allowedOrigins: string[] };
  /** Actions that need a second admin's approval. */
  dualControl: Set<string>;
  features: Features;
  logger: Logger;
  metrics: Metrics;
  events: EventBus;
}

const DAY_MS = 86_400_000;
/** When a record kept for `days` should be deleted (MongoDB TTL removes it after this time). */
export const purgeAfter = (days: number) => new Date(Date.now() + days * DAY_MS);
