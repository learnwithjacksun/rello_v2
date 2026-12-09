import { InlineKeyboard, InputFile } from 'grammy';
import type { Request, Response } from 'express';
import { Cache, Media, type UserDoc } from '../db/models/index.js';
import { deleteAsset, uploadVideoFromUrl } from '../providers/cloudinary.js';
import { resolveMedia, type MediaResolved, type ResolveHint } from '../providers/omkar.js';
import { env } from '../config/env.js';
import { signToken, verifyToken } from '../util/crypto.js';
import { PLATFORM_LABEL, type Platform } from '../util/urls.js';
import { log } from '../util/logger.js';
import { cache, clip, esc, requireUser, type Ctx } from './context.js';
import { itemFromRef, withOmkar } from './discovery.js';

const TG_LIMIT = 49 * 1024 * 1024; // keep under Telegram's 50 MB bot upload cap

// ---------- /download (direct to user, never touches the library) ----------
export async function startDownload(ctx: Ctx, u: UserDoc, platform: Platform, url: string, hint: ResolveHint = {}) {
  await ctx.replyWithChatAction('typing').catch(() => {});
  const m = await withOmkar(ctx, u, (k) => resolveMedia(platform, url, k, hint));
  if (!m) return;
  const ref = await cache(u._id, 'dl', { platform, url, m }, 50);
  const caption =
    `<b>${PLATFORM_LABEL[platform]}</b> video ready\n${m.title ? esc(clip(m.title, 150)) + '\n' : ''}` +
    `${m.quality ? 'Quality: ' + esc(m.quality) : ''}${m.bytes ? ' · ' + (m.bytes / 1048576).toFixed(1) + ' MB' : ''}`;
  const kb = new InlineKeyboard().text('Send to this chat', `dd:${ref}`).text('Import to library', `di:${ref}`).row().url('Open original', url);
  const thumb = m.thumb ?? hint.thumb;
  if (thumb) await ctx.replyWithPhoto(thumb, { caption, parse_mode: 'HTML', reply_markup: kb }).catch(() => ctx.reply(caption, { parse_mode: 'HTML', reply_markup: kb }));
  else await ctx.reply(caption, { parse_mode: 'HTML', reply_markup: kb });
}

export async function downloadFromResult(ctx: Ctx, u: UserDoc, ref: string, i: number) {
  const it = await itemFromRef(ref, i);
  if (!it) return ctx.answerCallbackQuery({ text: 'Expired, search again.' });
  if (it.isVideo === false) return ctx.answerCallbackQuery({ text: 'This post has no video.', show_alert: true });
  await startDownload(ctx, u, it.platform, it.url, { mediaUrl: it.mediaUrl, author: it.author, title: it.title, thumb: it.thumb });
}

/** Host only: signed CDN query strings must never reach the logs. */
const hostOf = (u: string) => { try { return new URL(u).host; } catch { return 'invalid-url'; } };

type Fetched =
  | { ok: true; buf: Buffer; url: string }
  | { ok: false; tooLarge?: string; reason: string };

/** One plain GET per candidate link (no custom headers). Stops at the first that returns a video. */
async function fetchVideo(m: MediaResolved, platform: Platform): Promise<Fetched> {
  let reason = 'no candidate links';
  for (const url of [m.url, ...(m.alts ?? [])]) {
    const host = hostOf(url);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
      if (!res.ok || !res.body) { reason = `source answered ${res.status}`; log.warn({ platform, host, status: res.status }, 'media fetch refused'); await res.body?.cancel().catch(() => {}); continue; }
      const type = res.headers.get('content-type') ?? '';
      if (type && !/^(video\/|application\/octet-stream|binary\/)/i.test(type)) { reason = `source sent ${type}`; log.warn({ platform, host, type }, 'media fetch not a video'); await res.body.cancel().catch(() => {}); continue; }
      const declared = Number(res.headers.get('content-length')) || 0;
      if (declared > TG_LIMIT) { await res.body.cancel().catch(() => {}); return { ok: false, tooLarge: url, reason: 'too large' }; }
      const chunks: Buffer[] = []; let total = 0;
      for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
        total += c.length;
        if (total > TG_LIMIT) return { ok: false, tooLarge: url, reason: 'too large' };
        chunks.push(Buffer.from(c));
      }
      log.info({ platform, host, bytes: total }, 'media fetched');
      return { ok: true, buf: Buffer.concat(chunks), url };
    } catch (e) { reason = 'network error'; log.warn({ platform, host, err: String(e).slice(0, 120) }, 'media fetch failed'); }
  }
  return { ok: false, reason };
}

export async function sendDownload(ctx: Ctx, ref: string) {
  const c = await Cache.findById(ref);
  if (!c) return ctx.answerCallbackQuery({ text: 'Expired, request it again.' });
  const { m, platform } = c.payload as { m: MediaResolved; platform: Platform };
  await ctx.answerCallbackQuery({ text: 'Fetching…' });
  const r = await fetchVideo(m, platform);
  if (!r.ok) {
    if (r.tooLarge) return sendLink(ctx, r.tooLarge);
    return ctx.reply(`The source would not let me download this video (${r.reason}), so I cannot send it. Use “Open original” instead.`);
  }
  try {
    await ctx.replyWithVideo(new InputFile(r.buf, `${platform}-${Date.now()}.mp4`), { caption: m.title ? clip(m.title, 200) : undefined, supports_streaming: true });
  } catch (e) {
    log.warn({ platform, err: String(e).slice(0, 160) }, 'telegram rejected the video');
    await ctx.reply('Telegram would not accept this file as a video. Try “Import to library” or “Open original”.');
  }
}

/** First candidate link that answers 200/206 to a plain GET (used before handing the link to Cloudinary). */
export async function firstReachable(m: MediaResolved, platform?: Platform): Promise<string | null> {
  for (const u of [m.url, ...(m.alts ?? [])]) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(30_000) });
      await r.body?.cancel().catch(() => {});
      if (r.status === 200 || r.status === 206) return u;
      log.warn({ platform, host: hostOf(u), status: r.status }, 'media probe refused');
    } catch (e) { log.warn({ platform, host: hostOf(u), err: String(e).slice(0, 120) }, 'media probe failed'); }
  }
  return null;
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
  if (it.isVideo === false) return ctx.answerCallbackQuery({ text: 'This post has no video.', show_alert: true });
  await doImport(ctx, u, it.platform, it.url, it.title, undefined, { mediaUrl: it.mediaUrl, author: it.author, title: it.title, thumb: it.thumb });
}

export async function importFromDl(ctx: Ctx, u: UserDoc, ref: string) {
  const c = await Cache.findById(ref); if (!c) return ctx.answerCallbackQuery({ text: 'Expired.' });
  const { platform, url, m } = c.payload as { platform: Platform; url: string; m: MediaResolved };
  await doImport(ctx, u, platform, url, m.title, m);
}

export async function doImport(ctx: Ctx, u: UserDoc, platform: Platform, url: string, title?: string, known?: MediaResolved, hint: ResolveHint = {}) {
  await ctx.answerCallbackQuery?.({ text: 'Importing…' }).catch(() => {});
  const wait = await ctx.reply('Importing to your library…');
  try {
    const m = known ?? (await withOmkar(ctx, u, (k) => resolveMedia(platform, url, k, hint)));
    if (!m) return;
    const good = await firstReachable(m, platform);
    if (!good) throw new Error('the source refused the download for this video');
    const up = await uploadVideoFromUrl(good, String(u._id));
    await Media.create({ userId: u._id, kind: 'video', url: up.url, publicId: up.publicId, thumb: up.thumb, title: title ?? m.title, sourceUrl: url, sourcePlatform: platform, bytes: up.bytes, duration: up.duration });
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
  if (!total) return ctx.reply('Your library is empty. Send me a photo or video file, or import a video by link.', { reply_markup: new InlineKeyboard().text('Import by link', 'go:import') });
  const items = await Media.find({ userId: u._id }).sort({ createdAt: -1 }).skip(page * per).limit(per);
  const kb = new InlineKeyboard();
  const lines = items.map((m, j) => {
    kb.text(`Publish ${page * per + j + 1}`, `pb:${m._id}`).text(`Delete ${page * per + j + 1}`, `md:${m._id}`).row();
    return `<b>${page * per + j + 1}.</b> [${m.kind === 'image' ? 'image' : 'video'}] ${esc(clip(m.title ?? 'Untitled', 70))} · ${m.bytes ? (m.bytes / 1048576).toFixed(1) + ' MB' : ''}`;
  });
  if (page > 0) kb.text('◀ Prev', `lb:${page - 1}`);
  if ((page + 1) * per < total) kb.text('Next ▶', `lb:${page + 1}`);
  kb.row().text('Import by link', 'go:import');
  const text = `<b>Library</b> (${total})\n\n${lines.join('\n')}\n\nSend me a photo or video file to add it.`;
  if (edit) await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb }).catch(() => {});
  else await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}

export async function deleteMedia(ctx: Ctx, u: UserDoc, id: string) {
  const m = await Media.findOneAndDelete({ _id: id, userId: u._id });
  if (m?.publicId) await deleteAsset(m.publicId, m.kind === 'image' ? 'image' : 'video').catch((e) => log.warn({ err: String(e) }, 'cloudinary delete failed'));
  await ctx.answerCallbackQuery({ text: 'Removed from library' });
  await cmdLibrary(ctx, 0, true);
}
