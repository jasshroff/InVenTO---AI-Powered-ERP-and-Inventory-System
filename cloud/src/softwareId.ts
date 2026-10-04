import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { CloudModels } from './models';
import { newPin } from './signing';

/**
 * Software IDs (e.g. IX48213): issued by the cloud so they are unique across every store.
 * The five digits are random (10000–99999), so an ID says nothing about how many stores exist.
 */

const FIRST = 10_000;
const LAST = 99_999;

/** Give `store` a Software ID if it has none yet (safe to call concurrently and repeatedly). */
export const assignSoftwareId = async (m: CloudModels, store: any, prefix: string): Promise<string> => {
  if (store.software_id) return store.software_id;
  for (let attempt = 0; attempt < 50; attempt++) {
    const id = `${prefix}${crypto.randomInt(FIRST, LAST + 1)}`;
    try {
      const r = await m.Store.updateOne({ _id: store._id, software_id: { $exists: false } }, { $set: { software_id: id } });
      if (r.modifiedCount === 1) { store.software_id = id; return id; }
      // Someone else assigned one first — use theirs
      const fresh = await m.Store.findById(store._id).select('software_id').lean() as any;
      if (fresh?.software_id) { store.software_id = fresh.software_id; return fresh.software_id; }
    } catch (err: any) {
      if (err?.code !== 11000) throw err;   // that number is taken: try another
    }
  }
  throw new Error('Could not find a free Software ID — the ID range is nearly full.');
};

/** Stores registered before Software IDs existed get one at startup. */
export const backfillSoftwareIds = async (m: CloudModels, prefix: string) => {
  const missing = await m.Store.find({ software_id: { $exists: false } });
  for (const st of missing) await assignSoftwareId(m, st, prefix);
  if (missing.length) console.log(`Issued Software IDs to ${missing.length} existing store(s)`);
};

/** Wrong PINs allowed for one Software ID before it is locked (until an admin resets the PIN). */
export const PIN_MAX_FAILURES = 5;

/** Give an issued store a fresh setup PIN; returns the PIN (shown once, only its hash is kept). */
export const issuePin = async (m: CloudModels, store: any): Promise<string> => {
  const pin = newPin();
  await m.Store.updateOne({ _id: store._id }, { $set: { pin_hash: await bcrypt.hash(pin, 10), pin_issued_at: new Date(), pin_failures: 0 } });
  return pin;
};
