import { InlineKeyboard } from 'grammy';
import { ApiKey, Cache, Media, OAuthState, Otp, Post, SocialAccount, Usage, User, ZernioConnection } from '../db/models/index.js';
import { adminIds } from '../config/env.js';
import { adminList } from './commands.js';
import { deleteAsset } from '../providers/cloudinary.js';
import { deletePost } from '../providers/zernio.js';
import { zernioAuthFor } from '../services/zernioAuth.js';
import { revokeRefreshToken } from '../providers/zernioOAuth.js';
import { decrypt } from '../util/crypto.js';
import { log } from '../util/logger.js';
import { detectUrl } from '../util/urls.js';
import { resolveMedia } from '../providers/omkar.js';
import { esc, requireUser, type Ctx } from './context.js';
import { withOmkar } from './discovery.js';

/** Admin = Telegram ID listed in ADMIN_TELEGRAM_IDS. Everyone else is ignored silently. */
export const isAdmin = (ctx: Ctx) => !!ctx.from && adminIds.includes(String(ctx.from.id));

/** Give this admin their extended command menu (called on /start, when their chat is guaranteed to exist). */
export async function syncAdminCommands(ctx: Ctx) {
  if (!isAdmin(ctx) || !ctx.chat) return;
  await ctx.api.setMyCommands(adminList(), { scope: { type: 'chat', chat_id: ctx.chat.id } })
    .catch((e) => log.warn({ err: String(e) }, 'syncAdminCommands failed'));
}

const day = 86_400_000;
const mb = (n: number) => (n / 1048576).toFixed(1) + ' MB';

export async function cmdAdmin(ctx: Ctx) {
  if (!isAdmin(ctx)) return;
  await ctx.reply(
    '<b>Admin</b>\n\n/admin_stats – how the tool is performing\n/admin_users – recent users\n/admin_delete &lt;email&gt; – delete a user and ALL their data\n/admin_probe &lt;link&gt; – test whether the server can download a post',
    { parse_mode: 'HTML' },
  );
}

export async function cmdAdminStats(ctx: Ctx) {
  if (!isAdmin(ctx)) return;
  const since = new Date(Date.now() - 7 * day);
  const month = new Date().toISOString().slice(0, 7);
  const [users, linked, newUsers, ownKeys, zKeys, accounts, media, mediaNew, mediaBytes, postsByStatus, postsNew, usage] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ telegramId: { $exists: true, $ne: null } }),
    User.countDocuments({ createdAt: { $gte: since } }),
    ApiKey.countDocuments({ kind: 'omkar' }),
    ZernioConnection.countDocuments({ status: 'active' }),
    SocialAccount.countDocuments({ status: { $ne: 'removed' } }),
    Media.countDocuments(),
    Media.countDocuments({ createdAt: { $gte: since } }),
    Media.aggregate([{ $group: { _id: null, b: { $sum: '$bytes' } } }]),
    Post.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Post.countDocuments({ createdAt: { $gte: since } }),
    Usage.aggregate([{ $match: { month } }, { $group: { _id: null, own: { $sum: '$own' }, shared: { $sum: '$shared' } } }]),
  ]);
  const by: Record<string, number> = Object.fromEntries(postsByStatus.map((p: any) => [p._id, p.n]));
  const totalPosts = Object.values(by).reduce((a, b) => a + b, 0);
  const u = usage[0] ?? { own: 0, shared: 0 };
  await ctx.reply(
    `<b>Rello stats</b>\n\n` +
    `<b>Users</b>: ${users} (${linked} linked to Telegram, +${newUsers} in 7 days)\n` +
    `Omkar keys added: ${ownKeys} · Zernio connections: ${zKeys}\n` +
    `Connected accounts: ${accounts}\n\n` +
    `<b>Library</b>: ${media} videos (+${mediaNew} in 7 days), ${mb(mediaBytes[0]?.b ?? 0)}\n\n` +
    `<b>Posts</b>: ${totalPosts} (+${postsNew} in 7 days)\n` +
    `   ${by.published ?? 0} published · ${by.scheduled ?? 0} scheduled · ${by.publishing ?? 0} publishing · ${by.failed ?? 0} failed · ${by.cancelled ?? 0} cancelled\n\n` +
    `<b>Omkar requests this month</b>: ${u.own} on users' own keys, ${u.shared} on the shared key`,
    { parse_mode: 'HTML' },
  );
}

export async function cmdAdminUsers(ctx: Ctx) {
  if (!isAdmin(ctx)) return;
  const users = await User.find().sort({ createdAt: -1 }).limit(20);
  if (!users.length) return ctx.reply('No users yet.');
  const rows = await Promise.all(users.map(async (u) => {
    const [m, a, p] = await Promise.all([
      Media.countDocuments({ userId: u._id }), SocialAccount.countDocuments({ userId: u._id, status: { $ne: 'removed' } }), Post.countDocuments({ userId: u._id }),
    ]);
    return `${u.telegramId ? 'linked' : 'not linked'} <code>${esc(u.email)}</code> · ${u.createdAt.toISOString().slice(0, 10)} · ${m} ${a} ${p}`;
  }));
  await ctx.reply(`<b>Latest ${users.length} users</b> \n\n${rows.join('\n')}`, { parse_mode: 'HTML' });
}

export async function cmdAdminDelete(ctx: Ctx, email: string) {
  if (!isAdmin(ctx)) return;
  email = email.trim().toLowerCase();
  if (!email) return ctx.reply('Usage: /admin_delete user@example.com');
  const u = await User.findOne({ email });
  if (!u) return ctx.reply(`No user with email ${email}`);
  const [media, accounts, posts, keys] = await Promise.all([
    Media.countDocuments({ userId: u._id }), SocialAccount.countDocuments({ userId: u._id }),
    Post.countDocuments({ userId: u._id }), ApiKey.countDocuments({ userId: u._id }),
  ]);
  await ctx.reply(
    `<b>Permanently delete</b> <code>${esc(u.email)}</code>?\n\n` +
    `This removes: ${media} library videos (and their Cloudinary files), ${accounts} connected accounts, ${posts} posts, ${keys} stored keys, plus usage, caches and sign-in data. Scheduled posts are cancelled first.\n\n` +
    `<b>This cannot be undone.</b>`,
    { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('Yes, delete everything', `adel:${u._id}`).text('Cancel', 'x') },
  );
}

/** Wipes a user and everything they own. Best-effort on external services; the database is always cleaned. */
export async function deleteUserEverywhere(userId: string) {
  const u = await User.findById(userId);
  if (!u) return null;
  const report = { cancelled: 0, files: 0, filesFailed: 0 };

  const pending = await Post.find({ userId, status: { $in: ['scheduled', 'publishing'] }, externalPostId: { $exists: true } });
  for (const p of pending) {
    try {
      const acc = await SocialAccount.findOne({ _id: p.accountId, userId });
      if (acc && p.externalPostId) { await deletePost(await zernioAuthFor(acc, userId), p.externalPostId); report.cancelled++; }
    } catch (e) { log.warn({ err: String(e) }, 'admin delete: cancel scheduled post failed'); }
  }
  for (const c of await ZernioConnection.find({ userId })) await revokeRefreshToken(decrypt(c.refreshEnc)).catch(() => {});
  for (const m of await Media.find({ userId })) {
    if (!m.publicId) continue;
    try { await deleteAsset(m.publicId, m.kind === 'image' ? 'image' : 'video'); report.files++; } catch (e) { report.filesFailed++; log.warn({ err: String(e) }, 'admin delete: cloudinary failed'); }
  }
  const [posts, media, accounts, keys] = await Promise.all([
    Post.deleteMany({ userId }), Media.deleteMany({ userId }), SocialAccount.deleteMany({ userId }), ApiKey.deleteMany({ userId }), ZernioConnection.deleteMany({ userId }),
  ]);
  await Promise.all([
    Cache.deleteMany({ userId }), Usage.deleteMany({ userId }), OAuthState.deleteMany({ userId }),
    Otp.deleteMany({ $or: [{ email: u.email }, ...(u.telegramId ? [{ telegramId: u.telegramId }] : [])] }),
  ]);
  await User.deleteOne({ _id: userId });
  return { email: u.email, posts: posts.deletedCount, media: media.deletedCount, accounts: accounts.deletedCount, keys: keys.deletedCount, ...report };
}

export async function confirmAdminDelete(ctx: Ctx, userId: string) {
  if (!isAdmin(ctx)) return ctx.answerCallbackQuery();
  await ctx.answerCallbackQuery({ text: 'Deleting…' });
  const r = await deleteUserEverywhere(userId);
  if (!r) return ctx.editMessageText('That user no longer exists.');
  await ctx.editMessageText(
    `Deleted <code>${esc(r.email)}</code>\n\nRemoved: ${r.media} videos (${r.files} Cloudinary files${r.filesFailed ? `, ${r.filesFailed} failed – check Cloudinary` : ''}), ${r.accounts} accounts, ${r.posts} posts, ${r.keys} keys. ${r.cancelled} scheduled posts cancelled.`,
    { parse_mode: 'HTML' },
  );
}

/** Admin diagnostic: resolve a post link and try each candidate file link from THIS server's network. */
export async function cmdAdminProbe(ctx: Ctx, arg: string) {
  if (!isAdmin(ctx)) return;
  const d = detectUrl(arg);
  if (!d || d.kind !== 'post') return ctx.reply('Usage: /admin_probe <link to a TikTok, YouTube, Instagram or X post>');
  const u = await requireUser(ctx); if (!u) return;
  const m = await withOmkar(ctx, u, (k) => resolveMedia(d.platform, d.url, k));
  if (!m) return;
  const lines: string[] = [];
  for (const [i, link] of [m.url, ...(m.alts ?? [])].entries()) {
    let host = 'invalid';
    try { host = new URL(link).host; } catch { /* keep */ }
    try {
      const r = await fetch(link, { signal: AbortSignal.timeout(20_000) });
      await r.body?.cancel().catch(() => {});
      const len = Number(r.headers.get('content-length')) || 0;
      lines.push(`${i + 1}. ${esc(host)}: ${r.status} ${esc(r.headers.get('content-type') ?? '')}${len ? ' ' + mb(len) : ''}`);
    } catch (e) { lines.push(`${i + 1}. ${esc(host)}: ${esc(String(e).slice(0, 60))}`); }
  }
  await ctx.reply(`<b>Probe</b> ${d.platform}\n${lines.join('\n')}`, { parse_mode: 'HTML' });
}
