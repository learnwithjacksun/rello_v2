import { Context, InlineKeyboard, Keyboard } from 'grammy';
import { Cache, SocialAccount, User, type UserDoc } from '../db/models/index.js';
import { PLATFORM_LABEL, type Platform } from '../util/urls.js';

export type Ctx = Context;

export async function me(ctx: Ctx): Promise<UserDoc | null> {
  const id = ctx.from?.id;
  if (!id) return null;
  return (await User.findOne({ telegramId: String(id) })) as UserDoc | null;
}

/** Returns the linked user or tells them to /start. */
export async function requireUser(ctx: Ctx): Promise<UserDoc | null> {
  const u = await me(ctx);
  if (!u) await ctx.reply('Please link your account first: /start');
  return u;
}

export async function setState(u: UserDoc, step: string, data: Record<string, unknown> = {}) {
  await User.updateOne({ _id: u._id }, { $set: { state: { step, data } } });
}
export const clearState = (u: UserDoc) => setState(u, '', {});

export async function cache(userId: unknown, kind: string, payload: unknown, ttlMin = 60) {
  const d = await Cache.create({ userId, kind, payload, expiresAt: new Date(Date.now() + ttlMin * 60_000) });
  return String(d._id);
}

export const fmt = (n?: number) =>
  n === undefined ? '–' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n);

export const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
export const clip = (s: string, n = 120) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** "TikTok – username": always the account's real username (older nicknames are only a fallback). */
export const accountName = (a: { platform: string; label?: string | null; handle?: string | null }) =>
  `${PLATFORM_LABEL[a.platform as Platform] ?? a.platform} – ${(a.handle || a.label || 'account').replace(/^@/, '')}`;

export async function userAccounts(userId: unknown) {
  return SocialAccount.find({ userId, status: { $ne: 'removed' } }).sort({ platform: 1, handle: 1 });
}

export function platformKeyboard(prefix: string, ref: string) {
  const kb = new InlineKeyboard();
  (['tiktok', 'youtube', 'instagram', 'twitter'] as Platform[]).forEach((p, i) => {
    // X has no keyword search: in the search picker it is an exact-username lookup.
    kb.text(prefix === 'sq' && p === 'twitter' ? 'X (username)' : PLATFORM_LABEL[p], `${prefix}:${p}:${ref}`);
    if (i % 2) kb.row();
  });
  return kb;
}

export const confirmKb = (yes: string, no = 'x') =>
  new InlineKeyboard().text('Confirm', yes).text('Cancel', no);

/** Persistent bottom menu. Labels are matched exactly when the user taps them. */
export const MENU_LABELS = ['Search', 'Download', 'Library', 'Publish', 'Schedule', 'Queue', 'Accounts', 'Settings', 'Help'] as const;
export const mainMenu = () =>
  new Keyboard()
    .text('Search').text('Download').text('Library').row()
    .text('Publish').text('Schedule').text('Queue').row()
    .text('Accounts').text('Settings').text('Help')
    .resized().persistent();

export const setupKb = () =>
  new InlineKeyboard().text('Set Omkar key', 'go:setkey').row().text('Connect Zernio', 'go:connect');
