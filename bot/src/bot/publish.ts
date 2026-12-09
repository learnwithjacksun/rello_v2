import { InlineKeyboard } from 'grammy';
import { Media, Post, SocialAccount, type UserDoc } from '../db/models/index.js';
import { createPost } from '../providers/zernio.js';
import { RULES, SETTING_PROMPT, checkPost, specificData, type SettingKey } from '../services/platformRules.js';
import { zernioAuthFor } from '../services/zernioAuth.js';
import { accountName, clearState, clip, esc, requireUser, setState, userAccounts, type Ctx } from './context.js';

type Mode = 'ask' | 'schedule';

/** Convert a wall-clock time in an IANA zone to a UTC Date. */
export function zonedToUtc(local: string, tz: string): Date {
  const asUtc = new Date(local + 'Z');
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(asUtc);
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const shown = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return new Date(asUtc.getTime() - (shown - asUtc.getTime()));
}
export const validTz = (tz: string) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };

export async function cmdPublish(ctx: Ctx, mode: Mode = 'ask') {
  const u = await requireUser(ctx); if (!u) return;
  const accts = await userAccounts(u._id);
  if (!accts.length) return ctx.reply('You have no publishing accounts yet.', { reply_markup: new InlineKeyboard().text('Connect Zernio', 'go:connect') });
  await setState(u, 'pub_media', { mode, mediaIds: [] as string[] });
  await renderMedia(ctx, u, { mode, mediaIds: [] }, false);
}

async function renderMedia(ctx: Ctx, u: UserDoc, d: any, edit: boolean) {
  const items = await Media.find({ userId: u._id }).sort({ createdAt: -1 }).limit(10);
  const kb = new InlineKeyboard();
  items.forEach((m) => {
    const n = (d.mediaIds as string[]).indexOf(String(m._id));
    kb.text(`${n >= 0 ? `[${n + 1}]` : '[ ]'} ${m.kind === 'image' ? 'Image' : 'Video'}: ${clip(m.title ?? 'Untitled', 28)}`, `tm:${m._id}`).row();
  });
  kb.text(d.mediaIds.length ? 'Next ▶' : 'Text only ▶', 'tn').text('Cancel', 'x');
  const text = `Choose what to ${d.mode === 'schedule' ? 'schedule' : 'publish'}.\nTap one or more files (the number shows the order), or tap <b>Text only</b> for a post with no media.` +
    (items.length ? '' : '\n\nYour library is empty. Send me a photo or video file to add it, or import a video by link.');
  const opts = { parse_mode: 'HTML' as const, reply_markup: kb };
  if (edit) await ctx.editMessageText(text, opts).catch(() => ctx.reply(text, opts));
  else await ctx.reply(text, opts);
}

export async function toggleMedia(ctx: Ctx, u: UserDoc, id: string) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_media') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  const ids: string[] = d.mediaIds ?? [];
  const i = ids.indexOf(id);
  if (i >= 0) ids.splice(i, 1); else if (ids.length < 20) ids.push(id);
  await setState(u, 'pub_media', { ...d, mediaIds: ids });
  await renderMedia(ctx, u, { ...d, mediaIds: ids }, true);
}

export async function mediaNext(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_media') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  await setState(u, 'pub_accts', { mode: d.mode, mediaIds: d.mediaIds ?? [], sel: [] });
  await renderAccounts(ctx, u, { sel: [] }, true);
}

/** Entry from a library item ("Publish this"). */
export async function pickMedia(ctx: Ctx, u: UserDoc, mode: Mode, mediaId: string) {
  await setState(u, 'pub_accts', { mediaIds: [mediaId], mode, sel: [] as string[] });
  await renderAccounts(ctx, u, { sel: [] }, true);
}

async function renderAccounts(ctx: Ctx, u: UserDoc, d: any, edit: boolean) {
  const accts = await userAccounts(u._id);
  const kb = new InlineKeyboard();
  accts.forEach((a) => kb.text(`${d.sel.includes(String(a._id)) ? '[x]' : '[ ]'} ${accountName(a)}`, `ta:${a._id}`).row());
  kb.text('Next ▶', 'pn').text('Cancel', 'x');
  const text = 'Choose destination account(s):';
  if (edit) await ctx.editMessageText(text, { reply_markup: kb }).catch(() => ctx.reply(text, { reply_markup: kb }));
  else await ctx.reply(text, { reply_markup: kb });
}

export async function toggleAccount(ctx: Ctx, u: UserDoc, accId: string) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_accts') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  const sel: string[] = d.sel ?? [];
  const i = sel.indexOf(accId);
  if (i >= 0) sel.splice(i, 1); else sel.push(accId);
  await setState(u, 'pub_accts', { ...d, sel });
  await renderAccounts(ctx, u, { ...d, sel }, true);
}

/** Accounts whose platform needs a setting we do not have yet (Discord channel, Pinterest board, subreddit). */
async function missingSettings(u: UserDoc, sel: string[]) {
  const accts = await SocialAccount.find({ _id: { $in: sel }, userId: u._id });
  return accts.filter((a) => { const k = RULES[a.platform]?.needs; return k && !(a.settings as any)?.[k]; }).map((a) => String(a._id));
}

export async function accountsNext(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (!d.sel?.length) return ctx.answerCallbackQuery({ text: 'Select at least one account' });
  const need = await missingSettings(u, d.sel);
  if (need.length) { await setState(u, 'pub_setting', { ...d, queue: need }); return askSetting(ctx, u, need[0], true); }
  await setState(u, 'pub_caption', d);
  await ctx.editMessageText(captionPrompt(d)).catch(() => {});
}

const captionPrompt = (d: any) => (d.mediaIds?.length ? 'Send the caption (or “-” for none):' : 'Send the text of your post:');

async function askSetting(ctx: Ctx, u: UserDoc, accId: string, edit = false) {
  const a = await SocialAccount.findOne({ _id: accId, userId: u._id });
  const key = a && RULES[a.platform]?.needs;
  if (!a || !key) return;
  const text = `${accountName(a)}: ${SETTING_PROMPT[key as SettingKey]}`;
  if (edit) await ctx.editMessageText(text).catch(() => ctx.reply(text)); else await ctx.reply(text);
}

export async function publishStateText(ctx: Ctx, u: UserDoc, text: string): Promise<boolean> {
  const step = u.state?.step; const d: any = u.state?.data ?? {};
  if (step === 'pub_setting') {
    const [accId, ...rest] = d.queue as string[];
    const a = await SocialAccount.findOne({ _id: accId, userId: u._id });
    const key = a && RULES[a.platform]?.needs;
    const val = text.trim().replace(/^r\//i, '');
    if (!a || !key) { await setState(u, 'pub_accts', { ...d, queue: undefined }); return true; }
    if (!val || val.length > 100) { await ctx.reply('That does not look right. Send it again.'); return true; }
    await SocialAccount.updateOne({ _id: a._id, userId: u._id }, { $set: { [`settings.${key}`]: val } });
    if (rest.length) { await setState(u, 'pub_setting', { ...d, queue: rest }); await askSetting(ctx, u, rest[0]); }
    else { await setState(u, 'pub_caption', { ...d, queue: undefined }); await ctx.reply(`Saved. ${captionPrompt(d)}`); }
    return true;
  }
  if (step === 'pub_caption') {
    const caption = text.trim() === '-' ? '' : text;
    if (!caption && !d.mediaIds?.length) { await ctx.reply('A text-only post needs some text. Send the text of your post:'); return true; }
    if (d.mode === 'schedule') { await setState(u, 'pub_time', { ...d, caption }); await askTime(ctx, u); }
    else {
      await setState(u, 'pub_when', { ...d, caption });
      await ctx.reply('When?', { reply_markup: new InlineKeyboard().text('Now', 'pw:now').text('Schedule', 'pw:sch') });
    }
    return true;
  }
  if (step === 'pub_time') {
    const m = text.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/);
    if (!m) { await ctx.reply('Format: YYYY-MM-DD HH:mm (e.g. 2026-12-25 18:30)'); return true; }
    const local = `${m[1]}-${m[2]}-${m[3]}T${m[4].padStart(2, '0')}:${m[5]}:00`;
    const when = zonedToUtc(local, u.timezone ?? 'UTC');
    if (isNaN(+when) || +when < Date.now() + 60_000) { await ctx.reply('That time is in the past. Send a future time.'); return true; }
    await setState(u, 'pub_confirm', { ...d, local, whenIso: when.toISOString() });
    await confirmSummary(ctx, u, { ...d, local, whenIso: when.toISOString() });
    return true;
  }
  return false;
}

function askTime(ctx: Ctx, u: UserDoc) {
  return ctx.reply(`Send date & time in your timezone (<b>${esc(u.timezone ?? 'UTC')}</b>, change with /timezone):\n<code>YYYY-MM-DD HH:mm</code>`, { parse_mode: 'HTML' });
}

export async function when(ctx: Ctx, u: UserDoc, kind: 'now' | 'sch') {
  const d: any = u.state?.data ?? {};
  if (kind === 'sch') { await setState(u, 'pub_time', d); await ctx.editMessageText('Scheduling…').catch(() => {}); return askTime(ctx, u); }
  await setState(u, 'pub_confirm', { ...d, local: null });
  await confirmSummary(ctx, u, { ...d, local: null });
}

/** Library items in the order the user picked them (only the user's own). */
async function loadMedia(u: UserDoc, ids: string[]) {
  const docs = await Media.find({ _id: { $in: ids }, userId: u._id });
  const byId = new Map(docs.map((m) => [String(m._id), m]));
  return ids.map((i) => byId.get(i)).filter((m): m is NonNullable<typeof m> => !!m);
}

async function confirmSummary(ctx: Ctx, u: UserDoc, d: any) {
  const media = await loadMedia(u, d.mediaIds ?? []);
  const shape = { images: media.filter((m) => m.kind === 'image').length, videos: media.filter((m) => m.kind !== 'image').length, chars: (d.caption ?? '').length };
  const accts = await SocialAccount.find({ _id: { $in: d.sel }, userId: u._id });
  const ok: string[] = []; const lines: string[] = [];
  for (const a of accts) {
    const v = checkPost(a.platform, shape);
    if (v.ok) ok.push(String(a._id));
    lines.push(`${v.ok ? 'OK' : 'Skipped'}  ${esc(accountName(a))}${v.problems.length ? `: ${esc(v.problems.join('; '))}` : ''}${v.warnings.length ? ` (${esc(v.warnings.join('; '))})` : ''}`);
  }
  await setState(u, 'pub_confirm', { ...d, okSel: ok });
  const what = media.length ? `${shape.images ? shape.images + ' image' + (shape.images > 1 ? 's' : '') : ''}${shape.images && shape.videos ? ' + ' : ''}${shape.videos ? shape.videos + ' video' + (shape.videos > 1 ? 's' : '') : ''}` : 'Text only';
  const text =
    `<b>Confirm</b>\n${esc(what)}\n${esc(clip(d.caption || '(no caption)', 120))}\n\n${lines.join('\n')}\n\n` +
    `${d.local ? esc(d.local.replace('T', ' ').slice(0, 16)) + ' ' + esc(u.timezone ?? 'UTC') : 'Publish now'}`;
  const kb = new InlineKeyboard();
  if (ok.length) kb.text(ok.length < accts.length ? `Confirm (${ok.length} of ${accts.length})` : 'Confirm', 'pc');
  kb.text('Cancel', 'x');
  await ctx.reply(ok.length ? text : text + '\n\nNone of the selected accounts can take this post. Change the media, caption or accounts.', { parse_mode: 'HTML', reply_markup: kb });
}

export async function confirmPublish(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_confirm') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  await clearState(u);
  const ids: string[] = d.mediaIds ?? [];
  const media = await loadMedia(u, ids);
  if (media.length !== ids.length) return ctx.editMessageText('One of those files is gone from your library.');
  const accts = await SocialAccount.find({ _id: { $in: d.okSel ?? [] }, userId: u._id });
  await ctx.editMessageText('Sending to your accounts…').catch(() => {});
  const shape = { images: media.filter((m) => m.kind === 'image').length, videos: media.filter((m) => m.kind !== 'image').length };
  const out: string[] = [];
  for (const a of accts) {
    try {
      const r = await createPost(await zernioAuthFor(a, u._id), {
        caption: d.caption ?? '', accountId: a.externalId, platform: a.platform,
        media: media.map((m) => ({ type: m.kind === 'image' ? 'image' : 'video', url: m.url })),
        platformSpecificData: specificData(a.platform, { caption: d.caption ?? '', ...shape, settings: a.settings as any }),
        scheduledFor: d.local ?? undefined, timezone: u.timezone ?? 'UTC',
      });
      await Post.create({
        userId: u._id, accountId: a._id, mediaId: media[0]?._id, mediaIds: media.map((m) => m._id), caption: d.caption, externalPostId: r.id,
        scheduledFor: d.whenIso ? new Date(d.whenIso) : undefined, timezone: u.timezone,
        status: d.local ? 'scheduled' : 'publishing', postUrl: r.url,
      });
      out.push(`${accountName(a)}${d.local ? ' scheduled' : ' sent'}`);
    } catch (e) {
      const msg = String((e as Error).message).slice(0, 200);
      await Post.create({ userId: u._id, accountId: a._id, mediaId: media[0]?._id, mediaIds: media.map((m) => m._id), caption: d.caption, status: 'failed', error: msg, notified: true });
      out.push(`${accountName(a)}: ${msg.slice(0, 120)}`);
    }
  }
  await ctx.reply(out.join('\n') + '\n\nTrack with /queue and /recent.');
}
