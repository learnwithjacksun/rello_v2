import type { Types } from 'mongoose';
import { ApiKey, Usage } from '../db/models/index.js';
import { env } from '../config/env.js';
import { decrypt, encrypt } from '../util/crypto.js';

const month = () => new Date().toISOString().slice(0, 7);

export class NeedKeyError extends Error {
  constructor() {
    super('You need an Omkar Cloud API key to use search and downloads.\nGet a free one (1000 requests/month) at omkar.cloud, then send /setkey');
  }
}

export async function saveOmkarKey(userId: Types.ObjectId, plain: string) {
  await ApiKey.deleteMany({ userId, kind: 'omkar' });
  await ApiKey.create({ userId, kind: 'omkar', label: 'Omkar', enc: encrypt(plain.trim()) });
}

/**
 * Resolution order: user's own key -> shared key (if enabled and under the per-user monthly cap).
 * Counts usage so the shared quota can't be drained by one person.
 */
export async function omkarKeyFor(userId: Types.ObjectId): Promise<string> {
  const own = await ApiKey.findOne({ userId, kind: 'omkar' });
  if (own) {
    await Usage.updateOne({ userId, month: month() }, { $inc: { own: 1 } }, { upsert: true });
    return decrypt(own.enc);
  }
  if (env.ALLOW_SHARED_OMKAR && env.OMKAR_SHARED_API_KEY) {
    await Usage.updateOne({ userId, month: month() }, { $setOnInsert: { shared: 0, own: 0 } }, { upsert: true });
    const u = await Usage.findOneAndUpdate(
      { userId, month: month(), shared: { $lt: env.SHARED_OMKAR_MONTHLY_LIMIT } },
      { $inc: { shared: 1 } },
      { new: true },
    );
    if (u) return env.OMKAR_SHARED_API_KEY;
    throw new Error(`Free shared quota used up (${env.SHARED_OMKAR_MONTHLY_LIMIT}/month). Add your own key with /setkey`);
  }
  throw new NeedKeyError();
}

export async function zernioKey(keyId: Types.ObjectId | string): Promise<string> {
  const k = await ApiKey.findById(keyId);
  if (!k) throw new Error('Connection not found. Re-add it with /connect');
  return decrypt(k.enc);
}
