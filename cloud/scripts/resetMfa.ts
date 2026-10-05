/**
 * Break-glass: turn off two-step sign-in for a console account and end its sessions (lost phone, or a
 * changed server secret). Needs direct database access, so it is not subject to console dual control.
 *   npm run reset-mfa -- <email>
 * The person signs in with their password next; if MFA is required they enrol a new authenticator.
 */
import path from 'path';
import dotenv from 'dotenv';
import { cloudModels } from '../src/models';
import { connectCloudDb } from './db';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const [email] = process.argv.slice(2);

(async () => {
  if (!email) { console.error('Usage: npm run reset-mfa -- <email>'); process.exit(1); }
  const conn = await connectCloudDb();
  const m = cloudModels(conn);
  const agent = await m.ConsoleAgent.findOneAndUpdate(
    { email: email.toLowerCase() },
    { $set: { mfa_enabled: false, mfa_secret_enc: '', mfa_pending_enc: '', mfa_last_step: -1 } },
    { new: true },
  );
  if (!agent) { console.error(`No console account ${email}.`); await conn.close(); process.exit(1); }
  const ended = await m.ConsoleSession.updateMany({ agent_id: String(agent._id), revoked_at: { $exists: false } }, { $set: { revoked_at: new Date(), revoked_reason: 'MFA reset on the server' } });
  await m.CloudAudit.create({ actor: { kind: 'system', name: 'reset-mfa script' }, action: 'agent.mfa_reset', details: { agent_id: String(agent._id), email: agent.email, sessions_ended: ended.modifiedCount } });
  console.log(`Two-step sign-in reset for ${agent.email}${agent.mfa_required ? ' (MFA is required: they will set up a new authenticator at next sign-in)' : ''}. Sessions ended: ${ended.modifiedCount}.`);
  await conn.close();
})();
