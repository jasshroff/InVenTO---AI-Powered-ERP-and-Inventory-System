import crypto from 'crypto';
import { CloudModels } from './models';
import { CommandEnvelope, LICENCE_KIND, LicencePayload, canonicalJson } from './protocol';

export interface CommandSigner {
  publicKeyPem: string;
  sign: (envelope: CommandEnvelope) => string;
  /** Sign any canonical-JSON document (licences, plugin packages — each carries its own `kind`). */
  signData: (data: object) => string;
}

const signerFrom = (privateKeyPem: string): CommandSigner => {
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('INVYOX_SIGNING_PRIVATE_KEY must be an Ed25519 key');
  const publicKeyPem = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
  return {
    publicKeyPem,
    sign: envelope => crypto.sign(null, Buffer.from(canonicalJson(envelope)), privateKey).toString('base64'),
    signData: data => crypto.sign(null, Buffer.from(canonicalJson(data)), privateKey).toString('base64'),
  };
};

/**
 * The key that signs remote commands. Production must set INVYOX_SIGNING_PRIVATE_KEY (PEM, Ed25519)
 * from a secret store, and ship its public key to stores as INVYOX_CLOUD_PUBLIC_KEY.
 * Without it (development only) a key is generated once and kept in the cloud database.
 */
export const loadSigner = async (m: CloudModels, envKey = process.env.INVYOX_SIGNING_PRIVATE_KEY): Promise<CommandSigner> => {
  if (envKey) return signerFrom(envKey.replace(/\\n/g, '\n'));
  if (process.env.NODE_ENV === 'production') throw new Error('INVYOX_SIGNING_PRIVATE_KEY is required in production');
  const existing = await m.SigningKey.findById('command-signing');
  if (existing?.private_key) return signerFrom(existing.private_key);
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const signer = signerFrom(pem);
  await m.SigningKey.updateOne({ _id: 'command-signing' }, { $setOnInsert: { private_key: pem, public_key: signer.publicKeyPem } }, { upsert: true });
  const saved = await m.SigningKey.findById('command-signing');   // another instance may have won the race
  console.warn('⚠️  Generated a development command-signing key. Set INVYOX_SIGNING_PRIVATE_KEY in production.');
  return signerFrom(saved!.private_key!);
};

/** A licence lease for an active store, valid for `days`. */
export const issueLicence = (signer: CommandSigner, store: { store_id: string; plan?: string }, days: number) => {
  const now = Date.now();
  const payload: LicencePayload = {
    kind: LICENCE_KIND, v: 1, store_id: store.store_id, plan: store.plan || 'trial', status: 'active',
    issued_at: new Date(now).toISOString(), valid_until: new Date(now + days * 86_400_000).toISOString(),
  };
  return { payload, signature: signer.signData(payload) };
};

/** Codes are shown grouped with dashes; accept them with or without separators, any case. */
export const normalizeCode = (code: unknown) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// No 0/O, 1/I/L — codes are read aloud and typed by shop owners
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Enrollment (activation) code, shown as XXXX-XXXX-XXXX (≈59 bits). */
export const newEnrollmentCode = (): string => {
  const c = Array.from({ length: 12 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
};

/** 6-digit setup PIN, issued with a Software ID and shown once. */
export const newPin = (): string => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

export const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
export const newToken = (): string => crypto.randomBytes(32).toString('base64url');
export const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;

/** Constant-time comparison of two hex digests. */
export const sameHash = (a: string, b: string): boolean => {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** Verify a store's proof of identity: an Ed25519 signature over `message` with its registered key. */
export const verifyStoreProof = (publicKeyPem: string, message: string, signatureB64: string): boolean => {
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return crypto.verify(null, Buffer.from(message), key, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
};
