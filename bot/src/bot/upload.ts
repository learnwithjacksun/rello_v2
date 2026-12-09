import { InlineKeyboard } from 'grammy';
import { Media, User } from '../db/models/index.js';
import { mediaAddedKb } from './publish.js';
import { uploadBuffer } from '../providers/cloudinary.js';
import { env } from '../config/env.js';
import { log } from '../util/logger.js';
import { me, type Ctx } from './context.js';

const TG_DOWNLOAD_LIMIT = 20 * 1024 * 1024; // Telegram lets bots download files up to 20 MB

/** A photo, video or image/video document sent to the bot becomes a library item. */
export async function handleUpload(ctx: Ctx) {
  const u = await me(ctx);
  if (!u) return ctx.reply('Send /start first to link your account.');
  const m = ctx.message!;
  let fileId: string | undefined, kind: 'image' | 'video' | undefined, size = 0, title = m.caption ?? undefined;
  if (m.photo?.length) { const p = m.photo[m.photo.length - 1]; fileId = p.file_id; size = p.file_size ?? 0; kind = 'image'; }
  else if (m.video) { fileId = m.video.file_id; size = m.video.file_size ?? 0; kind = 'video'; title = title ?? m.video.file_name; }
  else if (m.animation) { fileId = m.animation.file_id; size = m.animation.file_size ?? 0; kind = 'video'; }
  else if (m.document) {
    const mt = m.document.mime_type ?? '';
    kind = mt.startsWith('image/') ? 'image' : mt.startsWith('video/') ? 'video' : undefined;
    fileId = m.document.file_id; size = m.document.file_size ?? 0; title = title ?? m.document.file_name;
  }
  if (!fileId || !kind) return ctx.reply('I can only add photos and videos to your library (as a photo, video or file).');
  if (size > TG_DOWNLOAD_LIMIT) return ctx.reply('Telegram only lets bots download files up to 20 MB. For a bigger video, import it by link instead, or compress it first.');

  const wait = await ctx.reply(`Adding your ${kind} to the library…`);
  try {
    const f = await ctx.api.getFile(fileId);
    if (!f.file_path) throw new Error('Telegram gave no file path');
    // the bot token is in this URL, so it stays on our side: we download here and upload the bytes ourselves
    const res = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${f.file_path}`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Telegram file download ${res.status}`);
    const up = await uploadBuffer(Buffer.from(await res.arrayBuffer()), String(u._id), kind);
    const doc = await Media.create({ userId: u._id, kind, url: up.url, publicId: up.publicId, thumb: up.thumb, title, bytes: up.bytes, duration: up.duration });
    // mid-publish: attach to the post being built (atomic, so an album of photos arriving at once all land)
    const inFlow = await User.findOneAndUpdate({ _id: u._id, 'state.step': 'pub_media' }, { $push: { 'state.data.mediaIds': String(doc._id) } }, { new: true });
    if (inFlow) {
      const n = ((inFlow.state?.data as any)?.mediaIds ?? []).length;
      await ctx.api.editMessageText(wait.chat.id, wait.message_id, `Added (${n} file${n > 1 ? 's' : ''} in this post). Send more or continue.`, { reply_markup: mediaAddedKb() });
    } else {
      await ctx.api.editMessageText(wait.chat.id, wait.message_id, `Added to your library (${kind}).`, {
        reply_markup: new InlineKeyboard().text('Publish this', `pb:${doc._id}`).text('Library', 'go:library'),
      });
    }
  } catch (e) {
    log.error({ err: String(e).replace(env.TELEGRAM_BOT_TOKEN, '***').slice(0, 200) }, 'upload failed');
    await ctx.api.editMessageText(wait.chat.id, wait.message_id, 'Could not add that file. Try again, or send it as a file instead of a photo.').catch(() => {});
  }
}
