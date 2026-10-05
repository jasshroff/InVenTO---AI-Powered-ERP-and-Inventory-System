import crypto from 'crypto';
import type { CloudModels } from './models';

/**
 * Secrets at rest (MFA seeds, integration tokens, webhook secrets) are sealed with AES-256-GCM.
 * Production supplies CONSOLE_SECRET_KEY (32+ random bytes, e.g. from a secret manager); otherwise the
 * key is derived from the console secret. Values are never logged or returned by any API.
 */

export interface SecretBox {
  seal: (plain: string) => string;
  open: (sealed: string) => string;
}

export const createSecretBox = (keyMaterial: string): SecretBox => {
  const key = crypto.createHash('sha256').update(`invyox-secret-box:${keyMaterial}`).digest();
  return {
    seal(plain) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${data.toString('base64url')}`;
    },
    open(sealed) {
      const [v, iv, tag, data] = String(sealed).split('.');
      if (v !== 'v1' || !iv || !tag || data === undefined) throw new Error('Not a sealed secret');
      const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      d.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
    },
  };
};

// ───────────── TOTP (RFC 6238, SHA-1, 30 s, 6 digits — what authenticator apps expect) ─────────────

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const base32Encode = (buf: Buffer) => {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
};

export const base32Decode = (s: string) => {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0; let value = 0; const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
};

export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));

export const totpAt = (secret: string, step: number) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
};

export const currentStep = (now = Date.now()) => Math.floor(now / 30_000);

/**
 * Check a 6-digit code within ±1 step of clock drift. Returns the matched step so the caller can
 * refuse a code that was already used (replay), or null.
 */
export const verifyTotp = (secret: string, code: unknown, lastUsedStep = -1, now = Date.now()): number | null => {
  const c = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const step = currentStep(now);
  for (const s of [step - 1, step, step + 1]) {
    if (s <= lastUsedStep) continue;
    const want = totpAt(secret, s);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return s;
  }
  return null;
};

export const otpauthUrl = (secret: string, account: string, issuer = 'InvyoX Console') =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

/**
 * Development fallback for the console secret when CONSOLE_JWT_SECRET is unset: generated once and kept
 * in the cloud database (like the dev command-signing key), so restarting or rebuilding the cloud does
 * not make sealed MFA seeds and integration secrets unreadable. Production must set CONSOLE_JWT_SECRET
 * (and ideally CONSOLE_SECRET_KEY) from a secret manager.
 */
export const loadDevConsoleSecret = async (m: CloudModels): Promise<string> => {
  const existing: any = await m.SigningKey.findById('console-secret').lean();
  if (existing?.private_key) return existing.private_key;
  await m.SigningKey.updateOne({ _id: 'console-secret' }, { $setOnInsert: { private_key: crypto.randomBytes(32).toString('hex') } }, { upsert: true });
  console.warn('⚠️  Generated a development console secret (stored in the cloud DB). Set CONSOLE_JWT_SECRET in production.');
  return ((await m.SigningKey.findById('console-secret').lean()) as any).private_key;
};

/** Open a sealed value, or null if it cannot be decrypted (the key changed since it was sealed). */
export const tryOpen = (box: SecretBox, sealed: string): string | null => {
  try { return box.open(sealed); } catch { return null; }
};
