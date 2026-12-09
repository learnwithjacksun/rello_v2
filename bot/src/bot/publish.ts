import { InlineKeyboard } from 'grammy';
import { Media, Post, SocialAccount, type UserDoc } from '../db/models/index.js';
import { createPost } from '../providers/zernio.js';
import { zernioKey } from '../services/keys.js';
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
  if (!accts.length) return ctx.reply('You have no publishing accounts yet.', { reply_markup: new InlineKeyboard().text('Add publishing account', 'go:connect') });
  const items = await Media.find({ userId: u._id }).sort({ createdAt: -1 }).limit(8);
  if (!items.length) return ctx.reply('Your library is empty. Import a video first.', { reply_markup: new InlineKeyboard().text('Import by link', 'go:import') });
  const kb = new InlineKeyboard();
  items.forEach((m, i) => kb.text(`${i + 1}. ${clip(m.title ?? 'Untitled', 30)}`, `pp:${mode}:${m._id}`).row());
  await ctx.reply(`Pick a video to ${mode === 'schedule' ? 'schedule' : 'publish'}:`, { reply_markup: kb });
}

export async function pickMedia(ctx: Ctx, u: UserDoc, mode: Mode, mediaId: string) {
  await setState(u, 'pub_accts', { mediaId, mode, sel: [] as string[] });
  await renderAccounts(ctx, u, { mediaId, mode, sel: [] }, true);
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

export async function accountsNext(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (!d.sel?.length) return ctx.answerCallbackQuery({ text: 'Select at least one account' });
  await setState(u, 'pub_caption', d);
  await ctx.editMessageText('Send the caption (or “-” for none):').catch(() => {});
}

export async function publishStateText(ctx: Ctx, u: UserDoc, text: string): Promise<boolean> {
  const step = u.state?.step; const d: any = u.state?.data ?? {};
  if (step === 'pub_caption') {
    const caption = text.trim() === '-' ? '' : text;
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
    await confirmSummary(ctx, u, { ...d, local });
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
  await confirmSummary(ctx, u, d);
}

async function confirmSummary(ctx: Ctx, u: UserDoc, d: any) {
  const accts = await SocialAccount.find({ _id: { $in: d.sel } });
  const media = await Media.findById(d.mediaId);
  const text =
    `<b>Confirm</b>\n${esc(clip(media?.title ?? 'Video', 60))}\n${esc(clip(d.caption || '(no caption)', 120))}\n` +
    `${accts.map((a) => esc(accountName(a))).join(', ')}\n${d.local ? esc(d.local.replace('T', ' ').slice(0, 16)) + ' ' + esc(u.timezone ?? 'UTC') : 'Publish now'}`;
  await ctx.reply(text, { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('Confirm', 'pc').text('Cancel', 'x') });
}

export async function confirmPublish(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_confirm') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  await clearState(u);
  const media = await Media.findById(d.mediaId);
  if (!media) return ctx.editMessageText('That video is gone from your library.');
  const accts = await SocialAccount.find({ _id: { $in: d.sel }, userId: u._id });
  await ctx.editMessageText('Sending to your accounts…').catch(() => {});
  const out: string[] = [];
  for (const a of accts) {
    try {
      const key = await zernioKey(a.keyId);
      const r = await createPost(key, {
        caption: d.caption ?? '', videoUrl: media.url, accountId: a.externalId, platform: a.platform,
        scheduledFor: d.local ?? undefined, timezone: u.timezone ?? 'UTC',
      });
      await Post.create({
        userId: u._id, accountId: a._id, mediaId: media._id, caption: d.caption, externalPostId: r.id,
        scheduledFor: d.whenIso ? new Date(d.whenIso) : undefined, timezone: u.timezone,
        status: d.local ? 'scheduled' : 'publishing', postUrl: r.url,
      });
      out.push(`${accountName(a)}${d.local ? ' scheduled' : ' sent'}`);
    } catch (e) {
      await Post.create({ userId: u._id, accountId: a._id, mediaId: media._id, caption: d.caption, status: 'failed', error: String((e as Error).message).slice(0, 200), notified: true });
      out.push(`${accountName(a)}: ${String((e as Error).message).slice(0, 100)}`);
    }
  }
  await ctx.reply(out.join('\n') + '\n\nTrack with /queue and /recent.');
}
