/**
 * Create or reset a Support Console account (lives in InvyoX Cloud only — never in a customer app).
 *   npm run create-agent -- <email> "<name>" <role>
 * Roles: support_agent, support_lead, sales, customer_success, finance, developer, admin, owner_admin.
 * The first account should be an owner_admin (it can grant admin roles without a second approver).
 * Run it in a terminal and it asks for the password (hidden, typed twice) — no shell quoting to get wrong.
 * Scripts can pass CONSOLE_AGENT_PASSWORD instead. Re-running for an existing email resets its password.
 */
import path from 'path';
import readline from 'readline';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { cloudModels } from '../src/models';
import { connectCloudDb } from './db';
import { ROLES } from '../src/permissions';

// A password given on the command line wins; otherwise ask in the terminal (cloud/.env is only a fallback
// for non-interactive use, so one account's demo password is never silently reused for another)
const inlinePassword = process.env.CONSOLE_AGENT_PASSWORD;
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const [email, name, role = 'support_agent'] = process.argv.slice(2);

/** Read a line without echoing it. */
const askHidden = (question: string) => new Promise<string>(resolve => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  process.stdout.write(question);
  (rl as any)._writeToOutput = () => undefined;
  rl.question('', answer => { rl.close(); process.stdout.write('\n'); resolve(answer); });
});

const getPassword = async () => {
  if (inlinePassword) return inlinePassword;
  if (!process.stdin.isTTY) return process.env.CONSOLE_AGENT_PASSWORD || '';
  const first = await askHidden(`Password for ${email} (12+ characters): `);
  const second = await askHidden('Type it again: ');
  if (first !== second) { console.error('The two passwords do not match. Nothing was changed.'); process.exit(1); }
  return first;
};

(async () => {
  const usage = `Usage: npm run create-agent -- <email> "<name>" <${ROLES.filter(r => r !== 'integration_service').join('|')}>`;
  if (!email || !name || !(ROLES as readonly string[]).includes(role) || role === 'integration_service') { console.error(usage); process.exit(1); }
  const password = await getPassword();
  if (password.length < 12) { console.error('The password must be at least 12 characters. Nothing was changed.'); process.exit(1); }
  const conn = await connectCloudDb();
  const { ConsoleAgent } = cloudModels(conn);
  await ConsoleAgent.updateOne(
    { email: email.toLowerCase() },
    { $set: { name, role, is_active: true, password_hash: await bcrypt.hash(password, 12), password_changed_at: new Date() } },
    { upsert: true },
  );
  console.log(`Console ${role} ${email} is ready (password set, length ${password.length}).`);
  await conn.close();
})();
