import { InlineKeyboard, InputFile } from 'grammy';
import type { Request, Response } from 'express';
import { Cache, Media, type UserDoc } from '../db/models/index.js';
import { uploadVideoFromUrl } from '../providers/cloudinary.js';
import { resolveMedia, type MediaResolved } from '../providers/omkar.js';
import { env } from '../config/env.js';
import { signToken, verifyToken } from '../util/crypto.js';
import { PLATFORM_LABEL, type Platform } from '../util/urls.js';
import { log } from '../util/logger.js';
import { cache, clip, esc, requireUser, type Ctx } from './context.js';
import { itemFromRef, withOmkar } from './discovery.js';

const TG_LIMIT = 49 * 1024 * 1024; // keep under Telegram's 50 MB bot upload cap

// ---------- /download (direct to user, never touches the library) ----------
export async function startDownload(ctx: Ctx, u: UserDoc, platform: Platform, url: string) {
  await ctx.replyWithChatAction('typing').catch(() => {});
  const m = await withOmkar(ctx, u, (k) => resolveMedia(platform, url, k));
  if (!m) return;
  const ref = await cache(u._id, 'dl', { platform, url, m }, 50);
  const caption =
    `<b>${PLATFORM_LABEL[platform]}</b> video ready\n${m.title ? esc(clip(m.title, 150)) + '\n' : ''}` +
    `${m.quality ? 'Quality: ' + esc(m.quality) : ''}${m.bytes ? ' · ' + (m.bytes / 1048576).toFixed(1) + ' MB' : ''}`;
  const kb = new InlineKeyboard().text('Send to this chat', `dd:${ref}`).text('Import to library', `di:${ref}`).row().url('Open original', url);
  if (m.thumb) await ctx.replyWithPhoto(m.thumb, { caption, parse_mode: 'HTML', reply_markup: kb }).catch(() => ctx.reply(caption, { parse_mode: 'HTML', reply_markup: kb }));
  else await ctx.reply(caption, { parse_mode: 'HTML', reply_markup: kb });
}

export async function downloadFromResult(ctx: Ctx, u: UserDoc, ref: string, i: number) {
  const it = await itemFromRef(ref, i);
  if (!it) return ctx.answerCallbackQuery({ text: 'Expired, search again.' });
  await startDownload(ctx, u, it.platform, it.url);
}

export async function sendDownload(ctx: Ctx, ref: string) {
  const c = await Cache.findById(ref);
  if (!c) return ctx.answerCallbackQuery({ text: 'Expired, request it again.' });
  const { m, platform } = c.payload as { m: MediaResolved; platform: Platform };
  await ctx.answerCallbackQuery({ text: 'Fetching…' });
  const good = await firstReachable(m);
  if (!good) return ctx.reply('The source refused the download for this video, so I cannot send it. Use “Open original” instead.');
  m.url = good;
  const size = m.bytes ?? (await headSize(m.url));
  if (size && size > TG_LIMIT) return sendLink(ctx, m.url);
  try {
    const res = await fetch(m.url);
    if (!res.ok || !res.body) throw new Error(`source ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > TG_LIMIT) return sendLink(ctx, m.url);
    await ctx.replyWithVideo(new InputFile(buf, `${platform}-${Date.now()}.mp4`), { caption: m.title ? clip(m.title, 200) : undefined, supports_streaming: true });
  } catch (e) {
    log.warn({ err: String(e) }, 'direct send failed, falling back to link');
    await sendLink(ctx, m.url);
  }
}

/** First candidate link that answers 200/206 to a plain GET (no custom headers). */
export async function firstReachable(m: MediaResolved): Promise<string | null> {
  for (const u of [m.url, ...(m.alts ?? [])]) {
    try {
      const r = await fetch(u);
      await r.body?.cancel();
      if (r.status === 200 || r.status === 206) return u;
    } catch { /* try next */ }
  }
  return null;
}

async function headSize(url: string): Promise<number | undefined> {
  try { const r = await fetch(url, { method: 'HEAD' }); const n = Number(r.headers.get('content-length')); return n || undefined; } catch { return undefined; }
}

async function sendLink(ctx: Ctx, url: string) {
  if (!env.PUBLIC_URL) return ctx.reply('File is too large for Telegram and PUBLIC_URL is not configured for download links.');
  const link = `${env.PUBLIC_URL}/dl/${signToken({ url }, 3600)}`;
  await ctx.reply(`This file is over Telegram's upload limit. Download it here (link valid 1 hour):\n${link}`);
}

/** Express handler: GET /dl/:token streams the source file through us. */
export async function downloadRoute(req: Request, res: Response) {
  const t = verifyToken<{ url: string }>(String(req.params.token));
  if (!t) return res.status(410).send('Link expired or invalid');
  try {
    const upstream = await fetch(t.url);
    if (!upstream.ok || !upstream.body) return res.status(502).send('Source unavailable');
    res.setHeader('content-type', upstream.headers.get('content-type') ?? 'video/mp4');
    const len = upstream.headers.get('content-length'); if (len) res.setHeader('content-length', len);
    res.setHeader('content-disposition', 'attachment; filename="video.mp4"');
    const reader = upstream.body.getReader();
    req.on('close', () => reader.cancel().catch(() => {}));
    for (;;) { const { done, value } = await reader.read(); if (done) break; if (!res.write(value)) await new Promise((r) => res.once('drain', r)); }
    res.end();
  } catch { if (!res.headersSent) res.status(502).send('Failed'); else res.end(); }
}

// ---------- /import (saves to Cloudinary + library) ----------
export async function importFromResult(ctx: Ctx, u: UserDoc, ref: string, i: number) {
  const it = await itemFromRef(ref, i);
  if (!it) return ctx.answerCallbackQuery({ text: 'Expired, search again.' });
  await doImport(ctx, u, it.platform, it.url, it.title);
}

export async function importFromDl(ctx: Ctx, u: UserDoc, ref: string) {
  const c = await Cache.findById(ref); if (!c) return ctx.answerCallbackQuery({ text: 'Expired.' });
  const { platform, url, m } = c.payload as { platform: Platform; url: string; m: MediaResolved };
  await doImport(ctx, u, platform, url, m.title, m);
}

export async function doImport(ctx: Ctx, u: UserDoc, platform: Platform, url: string, title?: string, known?: MediaResolved) {
  await ctx.answerCallbackQuery?.({ text: 'Importing…' }).catch(() => {});
  const wait = await ctx.reply('Importing to your library…');
  try {
    const m = known ?? (await withOmkar(ctx, u, (k) => resolveMedia(platform, url, k)));
    if (!m) return;
    const good = await firstReachable(m);
    if (!good) throw new Error('the source refused the download for this video');
    const up = await uploadVideoFromUrl(good, String(u._id));
    await Media.create({ userId: u._id, url: up.url, publicId: up.publicId, thumb: up.thumb, title: title ?? m.title, sourceUrl: url, sourcePlatform: platform, bytes: up.bytes, duration: up.duration });
    await ctx.api.editMessageText(wait.chat.id, wait.message_id, 'Imported. See /library or /publish.');
  } catch (e) {
    log.error({ err: String(e) }, 'import failed');
    await ctx.api.editMessageText(wait.chat.id, wait.message_id, `Import failed: ${String((e as Error).message).slice(0, 150)}`).catch(() => {});
  }
}

// ---------- /library ----------
export async function cmdLibrary(ctx: Ctx, page = 0, edit = false) {
  const u = await requireUser(ctx); if (!u) return;
  const per = 5;
  const total = await Media.countDocuments({ userId: u._id });
  if (!total) return ctx.reply('Your library is empty. Import a video to start.', { reply_markup: new InlineKeyboard().text('Import by link', 'go:import') });
  const items = await Media.find({ userId: u._id }).sort({ createdAt: -1 }).skip(page * per).limit(per);
  const kb = new InlineKeyboard();
  const lines = items.map((m, j) => {
    kb.text(`Publish ${page * per + j + 1}`, `pb:${m._id}`).text(`Delete ${page * per + j + 1}`, `md:${m._id}`).row();
    return `<b>${page * per + j + 1}.</b> ${esc(clip(m.title ?? 'Untitled', 70))} · ${m.bytes ? (m.bytes / 1048576).toFixed(1) + ' MB' : ''}`;
  });
  if (page > 0) kb.text('◀ Prev', `lb:${page - 1}`);
  if ((page + 1) * per < total) kb.text('Next ▶', `lb:${page + 1}`);
  kb.row().text('Import by link', 'go:import');
  const text = `<b>Library</b> (${total})\n\n${lines.join('\n')}`;
  if (edit) await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb }).catch(() => {});
  else await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}

export async function deleteMedia(ctx: Ctx, u: UserDoc, id: string) {
  await Media.deleteOne({ _id: id, userId: u._id });
  await ctx.answerCallbackQuery({ text: 'Removed from library' });
  await cmdLibrary(ctx, 0, true);
}
