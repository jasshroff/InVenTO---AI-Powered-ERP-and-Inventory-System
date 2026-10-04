import crypto from 'crypto';
import { CommandEnvelope, canonicalJson } from './protocol';

/**
 * Connector secrets (device private key, connector token) are sealed with AES-256-GCM before they
 * are written to the local database, so a database dump or backup archive does not leak them.
 * The key comes from CONNECTOR_SECRET_KEY (falls back to JWT_SECRET, which the install already keeps secret).
 */
const sealKey = () => crypto.createHash('sha256')
  .update(`invento-connector:${process.env.CONNECTOR_SECRET_KEY || process.env.JWT_SECRET || 'invento_jwt_secret'}`)
  .digest();

export const seal = (plain: string): string => {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sealKey(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
};

export const unseal = (sealed: string): string => {
  if (!sealed) return '';
  const [v, iv, tag, data] = sealed.split(':');
  if (v !== 'v1') throw new Error('Unknown sealed format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', sealKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
};

export const newDeviceKeys = () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
};

export const signWithDeviceKey = (privateKeyPem: string, message: string): string =>
  crypto.sign(null, Buffer.from(message), crypto.createPrivateKey(privateKeyPem)).toString('base64');

/** Does `signature` prove the pinned InvyoX key signed exactly this document (licence, plugin package)? */
export const verifySignedData = (publicKeyPem: string, data: unknown, signature: string): boolean => {
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return crypto.verify(null, Buffer.from(canonicalJson(data)), key, Buffer.from(String(signature), 'base64'));
  } catch {
    return false;
  }
};

/** Does `signature` prove InvyoX Cloud (holder of the pinned key) issued exactly this envelope? */
export const verifyCommandSignature = (publicKeyPem: string, envelope: CommandEnvelope, signature: string): boolean => {
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return crypto.verify(null, Buffer.from(canonicalJson(envelope)), key, Buffer.from(String(signature), 'base64'));
  } catch {
    return false;
  }
};

/** Short fingerprint the owner and support can compare to confirm which cloud key is pinned. */
export const keyFingerprint = (publicKeyPem: string): string =>
  publicKeyPem ? crypto.createHash('sha256').update(publicKeyPem.trim()).digest('hex').slice(0, 16).replace(/(.{4})(?!$)/g, '$1:') : '';

// No 0/O, 1/I/L — codes are read aloud over the phone
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** One-time support code, shown as XXXX-XXXX (≈40 bits; expires in minutes and the cloud rate-limits guesses). */
export const newSupportCode = (): string => {
  const chars = Array.from({ length: 8 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
};

export const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const hashCode = (code: string) => crypto.createHash('sha256').update(normalizeCode(code)).digest('hex');
