import { CloudModels } from './models';
import { CommandSigner } from './signing';
import { TicketClassifier } from './classify';

/** Everything a cloud route needs, passed in explicitly so tests can build an isolated cloud. */
export interface CloudContext {
  m: CloudModels;
  signer: CommandSigner;
  classifier: TicketClassifier;
  jwtSecret: string;
  heartbeatIntervalS: number;
  activePollS: number;
  /** New installations must claim a Software ID issued in the console (strict by default). */
  requireSoftwareId: boolean;
  /** Per-IP limit on /v1/connector/register. */
  registerLimit: { max: number; windowMs: number };
  /** How long data is kept, in days (enforced with MongoDB TTL indexes). */
  retention: { diagnosticsDays: number; ticketDays: number; auditDays: number };
  /** Days a licence stays valid without a check-in. */
  licenceLeaseDays: number;
  /** The two fixed letters at the start of every Software ID. */
  softwareIdPrefix: string;
}

const DAY_MS = 86_400_000;
/** When a record kept for `days` should be deleted (MongoDB TTL removes it after this time). */
export const purgeAfter = (days: number) => new Date(Date.now() + days * DAY_MS);
