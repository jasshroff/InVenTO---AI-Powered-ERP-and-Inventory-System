/**
 * Create or reset a Support Console account (lives in InvyoX Cloud only — never in a customer app).
 *   npm run create-agent -- <email> "<name>" <agent|admin>
 * The password is read from CONSOLE_AGENT_PASSWORD so it never lands in shell history.
 */
import path from 'path';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { cloudModels } from '../src/models';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const [email, name, role = 'agent'] = process.argv.slice(2);
const password = process.env.CONSOLE_AGENT_PASSWORD || '';

(async () => {
  if (!email || !name || !['agent', 'admin'].includes(role) || password.length < 12) {
    console.error('Usage: CONSOLE_AGENT_PASSWORD=<12+ chars> npm run create-agent -- <email> "<name>" <agent|admin>');
    process.exit(1);
  }
  const conn = await mongoose.createConnection(process.env.CLOUD_MONGO_URI || 'mongodb://127.0.0.1:27017/invyox_cloud').asPromise();
  const { ConsoleAgent } = cloudModels(conn);
  await ConsoleAgent.updateOne(
    { email: email.toLowerCase() },
    { $set: { name, role, is_active: true, password_hash: await bcrypt.hash(password, 12) } },
    { upsert: true },
  );
  console.log(`Console ${role} ${email} is ready.`);
  await conn.close();
})();
