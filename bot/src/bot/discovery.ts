import { InlineKeyboard } from 'grammy';
import { Cache, type UserDoc } from '../db/models/index.js';
import { getProfile, getUserVideos, searchVideos, OmkarError, type VideoItem } from '../providers/omkar.js';
import { NeedKeyError, omkarKeyFor } from '../services/keys.js';
import { log } from '../util/logger.js';
import { PLATFORM_LABEL, type Platform } from '../util/urls.js';
import { cache, clip, esc, fmt, platformKeyboard, requireUser, setState, type Ctx } from './context.js';

const PAGE = 5;

/** Run an Omkar call with the user's key and friendly errors. */
export async function withOmkar<T>(ctx: Ctx, u: UserDoc, fn: (key: string) => Promise<T>): Promise<T | null> {
  try { return await fn(await omkarKeyFor(u._id)); }
  catch (e) {
    const msg = e instanceof Error ? e.message : 'Unexpected error';
    if (!(e instanceof NeedKeyError)) log.warn({ err: msg, status: (e as OmkarError).status }, 'omkar request failed');
    if (e instanceof NeedKeyError) await ctx.reply('You need an Omkar key to search and download. It is free and takes about 2 minutes.', { reply_markup: new InlineKeyboard().text('Set Omkar key', 'go:setkey').row().text('How do I get a key?', 'ht:omkar') });
    else await ctx.reply(msg);
    return null;
  }
}

// ---------- /search ----------
export async function cmdSearch(ctx: Ctx, argText = '') {
  const u = await requireUser(ctx); if (!u) return;
  if (!argText.trim()) { await setState(u, 'search_q'); return ctx.reply('What do you want to search for? (keywords)'); }
  return askSearchPlatform(ctx, u, argText.trim());
}
export async function askSearchPlatform(ctx: Ctx, u: UserDoc, q: string) {
  const ref = await cache(u._id, 'q', { q });
  await ctx.reply(`Search “${esc(clip(q, 60))}” on:`, { reply_markup: platformKeyboard('sq', ref) });
}
export async function runSearch(ctx: Ctx, u: UserDoc, platform: Platform, ref: string) {
  const c = await Cache.findById(ref); if (!c) return ctx.reply('Expired, please search again.');
  const q = (c.payload as any).q as string;
  // X has no keyword search: treat the text as an exact username.
  if (platform === 'twitter') {
    const handle = q.replace(/^@/, '').replace(/\s+/g, '');
    if (!/^\w{1,15}$/.test(handle)) return ctx.reply('X search needs an exact username, like @NASA. Keyword search is not available for X, but you can also paste a post link.');
    return runProfile(ctx, u, 'twitter', handle, false);
  }
  const page = await withOmkar(ctx, u, (k) => searchVideos(platform, q, k));
  if (!page) return;
  await showResults(ctx, u, { platform, items: page.items, next: page.next, src: { type: 'search', q } }, 0, false);
}

// ---------- /profile & /videos ----------
export async function cmdProfile(ctx: Ctx, arg = '', wantVideos = false) {
  const u = await requireUser(ctx); if (!u) return;
  if (!arg.trim()) { await setState(u, wantVideos ? 'videos_h' : 'profile_h'); return ctx.reply('Send a username (@name) or profile link.'); }
  return askProfilePlatform(ctx, u, arg.trim().replace(/^@/, ''), wantVideos);
}
export async function askProfilePlatform(ctx: Ctx, u: UserDoc, handle: string, wantVideos: boolean) {
  const ref = await cache(u._id, 'h', { handle, wantVideos });
  await ctx.reply(`@${esc(handle)} on which platform?`, { reply_markup: platformKeyboard('pf', ref) });
}
export async function runProfile(ctx: Ctx, u: UserDoc, platform: Platform, handle: string, wantVideos: boolean) {
  if (wantVideos) return runVideos(ctx, u, platform, handle);
  const p = await withOmkar(ctx, u, (k) => getProfile(platform, handle, k));
  if (!p) return;
  const ref = await cache(u._id, 'h', { handle, platform });
  const text =
    `<b>${esc(p.name ?? p.handle)}</b> · ${PLATFORM_LABEL[platform]} @${esc(p.handle)}\n` +
    (p.bio ? `${esc(clip(p.bio, 200))}\n` : '') +
    `\n${fmt(p.followers)} followers · ${fmt(p.following)} following\n${fmt(p.posts)} posts · ${fmt(p.likes)} likes`;
  const kb = new InlineKeyboard().text('Recent videos', `pv:${platform}:${ref}`);
  if (p.url) kb.url('Open', p.url);
  if (p.avatar) await ctx.replyWithPhoto(p.avatar, { caption: text, parse_mode: 'HTML', reply_markup: kb }).catch(() => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }));
  else await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}
export async function runVideos(ctx: Ctx, u: UserDoc, platform: Platform, handle: string) {
  const page = await withOmkar(ctx, u, (k) => getUserVideos(platform, handle, k));
  if (!page) return;
  await showResults(ctx, u, { platform, items: page.items, next: page.next, src: { type: 'user', q: handle } }, 0, false);
}

// ---------- results list with pagination ----------
interface Results { platform: Platform; items: VideoItem[]; next?: string; src: { type: 'search' | 'user'; q: string } }

export async function showResults(ctx: Ctx, u: UserDoc, r: Results, page: number, edit: boolean, ref?: string) {
  if (!r.items.length) return ctx.reply('No results.');
  ref = ref ?? (await cache(u._id, 'res', r, 120));
  const slice = r.items.slice(page * PAGE, page * PAGE + PAGE);
  const kb = new InlineKeyboard();
  const lines = slice.map((v, j) => {
    const i = page * PAGE + j;
    if (v.isVideo === false) kb.url(`Open ${i + 1}`, v.url).row();
    else kb.text(`Download ${i + 1}`, `dl:${ref}:${i}`).text(`Import ${i + 1}`, `im:${ref}:${i}`).url(`Open ${i + 1}`, v.url).row();
    return `<b>${i + 1}.</b> ${esc(clip(v.title, 90))}\n   Views ${fmt(v.views)} · Likes ${fmt(v.likes)}${v.author ? ` · @${esc(v.author)}` : ''}`;
  });
  const hasNext = (page + 1) * PAGE < r.items.length;
  if (page > 0) kb.text('◀ Prev', `pg:${ref}:${page - 1}`);
  if (hasNext) kb.text('Next ▶', `pg:${ref}:${page + 1}`);
  else if (r.next) kb.text('Load more ▶', `mr:${ref}`);
  const text = `${PLATFORM_LABEL[r.platform]} · ${r.src.type === 'search' ? '“' + esc(r.src.q) + '”' : '@' + esc(r.src.q)}\n(Download sends it to this chat. Import saves it to your library.)\n\n${lines.join('\n\n')}`;
  if (edit) await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } }).catch(() => {});
  else await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } });
}

export async function goPage(ctx: Ctx, u: UserDoc, ref: string, page: number) {
  const c = await Cache.findById(ref); if (!c) return ctx.answerCallbackQuery({ text: 'Expired, search again.' });
  await showResults(ctx, u, c.payload as Results, page, true, ref);
}

export async function loadMore(ctx: Ctx, u: UserDoc, ref: string) {
  const c = await Cache.findById(ref); if (!c) return ctx.answerCallbackQuery({ text: 'Expired, search again.' });
  const r = c.payload as Results;
  const page = await withOmkar(ctx, u, (k) =>
    r.src.type === 'search' ? searchVideos(r.platform, r.src.q, k, r.next) : getUserVideos(r.platform, r.src.q, k, r.next));
  if (!page) return;
  const oldLen = r.items.length;
  r.items.push(...page.items); r.next = page.next;
  await Cache.updateOne({ _id: c._id }, { $set: { payload: r } });
  await showResults(ctx, u, r, Math.floor(oldLen / PAGE), true, ref);
}

export async function itemFromRef(ref: string, i: number): Promise<VideoItem | null> {
  const c = await Cache.findById(ref);
  return (c?.payload as Results | undefined)?.items?.[i] ?? null;
}
