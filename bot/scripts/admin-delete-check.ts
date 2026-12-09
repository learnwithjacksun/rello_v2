/** Creates a throwaway user with data in every collection, deletes it via the admin routine, and verifies nothing remains. */
import mongoose from 'mongoose';
import { env } from '../src/config/env.js';
import { ApiKey, Cache, Media, Otp, Post, SocialAccount, Usage, User } from '../src/db/models/index.js';
import { deleteUserEverywhere } from '../src/bot/admin.js';

await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000 });
const email = `deletecheck-${Date.now()}@example.invalid`;
const u = await User.create({ email, telegramId: `999${Date.now()}` });
const key = await ApiKey.create({ userId: u._id, kind: 'zernio', enc: 'x' });
const acc = await SocialAccount.create({ userId: u._id, keyId: key._id, externalId: 'a1', platform: 'tiktok', label: 'Test' });
const med = await Media.create({ userId: u._id, url: 'https://example.invalid/v.mp4' });
await Post.create({ userId: u._id, accountId: acc._id, mediaId: med._id, status: 'failed' });
await Cache.create({ userId: u._id, kind: 'x', expiresAt: new Date(Date.now() + 60_000) });
await Usage.create({ userId: u._id, month: '2026-12' });
await Otp.create({ email, telegramId: u.telegramId, expiresAt: new Date(Date.now() + 60_000) });

const report = await deleteUserEverywhere(String(u._id));
const left = {
  user: await User.countDocuments({ _id: u._id }), keys: await ApiKey.countDocuments({ userId: u._id }),
  accounts: await SocialAccount.countDocuments({ userId: u._id }), media: await Media.countDocuments({ userId: u._id }),
  posts: await Post.countDocuments({ userId: u._id }), cache: await Cache.countDocuments({ userId: u._id }),
  usage: await Usage.countDocuments({ userId: u._id }), otp: await Otp.countDocuments({ email }),
};
console.log('report:', report);
console.log('left behind:', left);
const ok = Object.values(left).every((n) => n === 0);
console.log(ok ? 'PASS: nothing left behind' : 'FAIL: data remains');
await mongoose.disconnect();
process.exit(ok ? 0 : 1);
