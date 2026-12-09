import { InlineKeyboard } from 'grammy';
import { Media, Post, SocialAccount, type UserDoc } from '../db/models/index.js';
import { createPost, tiktokCreatorInfo, tiktokMusic, ZernioError } from '../providers/zernio.js';
import { buildSpecific, defaults, optionsFor, summarize, TIKTOK_CONSENT, type Cfg } from '../services/platformOptions.js';
import { RULES, SETTING_PROMPT, checkPost, type SettingKey } from '../services/platformRules.js';
import { zernioAuthFor } from '../services/zernioAuth.js';
import { accountName, clearState, clip, esc, requireUser, setState, userAccounts, type Ctx } from './context.js';
import { startSchedule } from './schedule.js';

export { zonedToUtc, validTz } from '../util/time.js';

type Mode = 'ask' | 'schedule';
const label = (p: string) => RULES[p]?.label ?? p;

// ---------- 1. media: upload here, or pick from the library, or text only ----------
export async function cmdPublish(ctx: Ctx, mode: Mode = 'ask') {
  const u = await requireUser(ctx); if (!u) return;
  const accts = await userAccounts(u._id);
  if (!accts.length) return ctx.reply('You have no publishing accounts yet.', { reply_markup: new InlineKeyboard().text('Connect Zernio', 'go:connect') });
  await setState(u, 'pub_media', { mode, mediaIds: [] as string[] });
  await ctx.reply(
    `New post${mode === 'schedule' ? ' (scheduled)' : ''}.\n\n<b>Send me the photos or videos</b> from your device (you can send several). ` +
    'Or use files already in your library, or post text only.',
    { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('Choose from library', 'pl').row().text('Text only ▶', 'tn').text('Cancel', 'x') },
  );
}

/** Called by the upload handler when a file arrives during step 1. */
export const mediaAddedKb = () => new InlineKeyboard().text('Next ▶', 'tn').text('Choose from library', 'pl').row().text('Cancel', 'x');

export async function showLibrary(ctx: Ctx, u: UserDoc, edit = false) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_media') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  const items = await Media.find({ userId: u._id }).sort({ createdAt: -1 }).limit(10);
  const kb = new InlineKeyboard();
  items.forEach((m) => {
    const n = (d.mediaIds as string[]).indexOf(String(m._id));
    kb.text(`${n >= 0 ? `✅ ${n + 1}.` : '⬜'} ${m.kind === 'image' ? 'Image' : 'Video'}: ${clip(m.title ?? 'Untitled', 28)}`, `tm:${m._id}`).row();
  });
  kb.text(d.mediaIds.length ? 'Next ▶' : 'Text only ▶', 'tn').text('Cancel', 'x');
  const text = items.length ? 'Your library. Tap files to add them to this post (the number is the order).' : 'Your library is empty. Send me a photo or video, or tap Text only.';
  if (edit) await ctx.editMessageText(text, { reply_markup: kb }).catch(() => ctx.reply(text, { reply_markup: kb }));
  else await ctx.reply(text, { reply_markup: kb });
}

export async function toggleMedia(ctx: Ctx, u: UserDoc, id: string) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_media') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  const ids: string[] = d.mediaIds ?? [];
  const i = ids.indexOf(id);
  if (i >= 0) ids.splice(i, 1); else if (ids.length < 20) ids.push(id);
  await setState(u, 'pub_media', { ...d, mediaIds: ids });
  await showLibrary(ctx, { ...u, state: { step: 'pub_media', data: { ...d, mediaIds: ids } } } as UserDoc, true);
}

export async function mediaNext(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_media') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  await setState(u, 'pub_accts', { mode: d.mode, mediaIds: d.mediaIds ?? [], sel: [] });
  await renderAccounts(ctx, u, { sel: [] }, false);
}

/** Entry from a library item ("Publish this"). */
export async function pickMedia(ctx: Ctx, u: UserDoc, mode: Mode, mediaId: string) {
  await setState(u, 'pub_accts', { mediaIds: [mediaId], mode, sel: [] as string[] });
  await renderAccounts(ctx, u, { sel: [] }, false);
}

// ---------- 2. accounts ----------
async function renderAccounts(ctx: Ctx, u: UserDoc, d: any, edit: boolean) {
  const accts = await userAccounts(u._id);
  const kb = new InlineKeyboard();
  accts.forEach((a) => kb.text(`${d.sel.includes(String(a._id)) ? '✅' : '⬜'} ${accountName(a)}`, `ta:${a._id}`).row());
  kb.text('Next ▶', 'pn').text('Cancel', 'x');
  const text = 'Post to which account(s)? Tap to select as many as you like (✅ = selected); each platform gets its own settings next.';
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
  const media = await loadMedia(u, d.mediaIds ?? []);
  const shape = shapeOf(media);
  const need = await missingSettings(u, d.sel);
  const next = { ...d, shape };
  if (need.length) { await setState(u, 'pub_setting', { ...next, queue: need }); return askSetting(ctx, u, need[0], true); }
  await setState(u, 'pub_caption', next);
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

const shapeOf = (media: { kind?: string | null }[]) => ({ images: media.filter((m) => m.kind === 'image').length, videos: media.filter((m) => m.kind !== 'image').length });

/** Library items in the order the user picked them (only the user's own). */
async function loadMedia(u: UserDoc, ids: string[]) {
  const docs = await Media.find({ _id: { $in: ids }, userId: u._id });
  const byId = new Map(docs.map((m) => [String(m._id), m]));
  return ids.map((i) => byId.get(i)).filter((m): m is NonNullable<typeof m> => !!m);
}

// ---------- text steps ----------
export async function publishStateText(ctx: Ctx, u: UserDoc, text: string): Promise<boolean> {
  const step = u.state?.step; const d: any = u.state?.data ?? {};
  if (step === 'pub_media') { await ctx.reply('Send a photo or video, or use the buttons above.'); return true; }
  if (step === 'pub_setting') {
    const [accId, ...rest] = d.queue as string[];
    const a = await SocialAccount.findOne({ _id: accId, userId: u._id });
    const key = a && RULES[a.platform]?.needs;
    const val = text.trim().replace(/^r\//i, '');
    if (!a || !key) { await clearState(u); return true; }
    if (!val || val.length > 100) { await ctx.reply('That does not look right. Send it again.'); return true; }
    await SocialAccount.updateOne({ _id: a._id, userId: u._id }, { $set: { [`settings.${key}`]: val } });
    if (rest.length) { await setState(u, 'pub_setting', { ...d, queue: rest }); await askSetting(ctx, u, rest[0]); }
    else { await setState(u, 'pub_caption', { ...d, queue: undefined }); await ctx.reply(`Saved. ${captionPrompt(d)}`); }
    return true;
  }
  if (step === 'pub_caption') {
    const caption = text.trim() === '-' ? '' : text;
    if (!caption && !d.mediaIds?.length) { await ctx.reply('A text-only post needs some text. Send the text of your post:'); return true; }
    return startConfig(ctx, u, { ...d, caption }), true;
  }
  if (step === 'pub_title') {
    const cfg = { ...(d.cfg ?? {}), youtube: { ...(d.cfg?.youtube ?? {}), title: text.trim().slice(0, 100) } };
    const next = { ...d, cfg };
    await setState(u, 'pub_cfg', next);
    await renderCard(ctx, next, false);
    return true;
  }
  return false;
}

// ---------- 3. per-platform settings cards ----------
async function startConfig(ctx: Ctx, u: UserDoc, d: any) {
  const accts = await SocialAccount.find({ _id: { $in: d.sel }, userId: u._id });
  const plats = [...new Set(accts.map((a) => a.platform))];
  const shape = d.shape ?? { images: 0, videos: 0 };
  let dyn: { privacy?: { value: string; label: string }[] } = {};
  let tiktokAcc: string | undefined;
  if (plats.includes('tiktok')) {
    const t = accts.find((a) => a.platform === 'tiktok')!;
    tiktokAcc = String(t._id);
    try { dyn = { privacy: (await tiktokCreatorInfo(await zernioAuthFor(t, u._id), t.externalId, shape.videos ? 'video' : 'photo')).privacy }; }
    catch (e) { if (e instanceof ZernioError && e.code === 'reauth') return ctx.reply(e.message); /* otherwise fall back to the standard levels */ }
  }
  const cfg: Record<string, Cfg> = Object.fromEntries(plats.map((p) => [p, defaults(p, shape, dyn)]));
  const cardPlats = plats.filter((p) => optionsFor(p, shape, dyn).length);
  const next = { ...d, cfg, cardPlats, ci: 0, dyn, tiktokAcc, consent: false, music: null };
  if (!cardPlats.length) return askWhen(ctx, u, next);
  await setState(u, 'pub_cfg', next);
  await renderCard(ctx, next, false);
}

async function renderCard(ctx: Ctx, d: any, edit: boolean) {
  const p: string = d.cardPlats[d.ci];
  const opts = optionsFor(p, d.shape, d.dyn);
  const cfg: Cfg = d.cfg[p];
  const kb = new InlineKeyboard();
  const lines: string[] = [];
  for (const o of opts) {
    const v = cfg[o.key] ?? o.def;
    if (o.kind === 'toggle') { kb.text(`${v ? '✅' : '⬜'} ${o.label}`, `po:${o.key}`).row(); lines.push(`${o.label}: ${v ? 'yes' : 'no'}`); }
    else {
      lines.push(`${o.label}: ${o.choices!.find((c) => c.value === v)?.label ?? v}`);
      o.choices!.forEach((c, i) => kb.text(`${c.value === v ? '● ' : ''}${c.label}`, `po:${o.key}:${i}`));
      kb.row();
    }
  }
  if (p === 'youtube') { kb.text('Set title', 'pt').row(); lines.push(`Title: ${cfg.title || '(first line of the caption)'}`); }
  if (p === 'tiktok') {
    if (d.shape.videos && !(cfg.draft)) { kb.text(d.music ? `Music: ${clip(d.music.title, 24)}` : 'Add music', 'pm').row(); lines.push(`Music: ${d.music ? d.music.title : 'none'}`); }
    kb.text(`${d.consent ? '✅' : '⬜'} ${TIKTOK_CONSENT}`, 'pcon').row();
  }
  kb.text(d.ci + 1 < d.cardPlats.length ? 'Next platform ▶' : 'Continue ▶', 'pk').text('Cancel', 'x');
  const text = `<b>${esc(label(p))} settings</b>${d.cardPlats.length > 1 ? ` (${d.ci + 1} of ${d.cardPlats.length})` : ''}\n${lines.map(esc).join('\n')}` +
    (p === 'tiktok' ? '\n\nTikTok requires you to confirm before posting. Tick the last box to continue.' : '');
  if (edit) await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb }).catch(() => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }));
  else await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
}

export async function setOption(ctx: Ctx, u: UserDoc, key: string, idx?: string) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_cfg') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  const p: string = d.cardPlats[d.ci];
  const o = optionsFor(p, d.shape, d.dyn).find((x) => x.key === key);
  if (!o) return;
  const cur = d.cfg[p][key] ?? o.def;
  d.cfg[p][key] = o.kind === 'toggle' ? !cur : (o.choices![Number(idx)]?.value ?? cur);
  await setState(u, 'pub_cfg', d);
  await renderCard(ctx, d, true);
}

export async function toggleConsent(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_cfg') return;
  d.consent = !d.consent; await setState(u, 'pub_cfg', d); await renderCard(ctx, d, true);
}

export async function askTitle(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_cfg') return;
  await setState(u, 'pub_title', d);
  await ctx.reply('Send the YouTube title (max 100 characters):');
}

/** TikTok music: only the Commercial Music Library, and only for Business-app connections (Zernio docs). */
export async function showMusic(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_cfg' || !d.tiktokAcc) return;
  const acc = await SocialAccount.findOne({ _id: d.tiktokAcc, userId: u._id }); if (!acc) return;
  let tracks;
  try { tracks = (await tiktokMusic(await zernioAuthFor(acc, u._id), acc.externalId)).slice(0, 8); }
  catch (e) {
    return ctx.reply('TikTok music is not available for this account. TikTok only allows picking music through Zernio for TikTok Business accounts, and only from its commercial music library. You can add music in the TikTok app after posting as a draft (turn on the draft option), or post photos with automatic music.');
  }
  if (!tracks.length) return ctx.reply('TikTok returned no commercial music for this account.');
  d.tracks = tracks; await setState(u, 'pub_cfg', d);
  const kb = new InlineKeyboard();
  tracks.forEach((t, i) => kb.text(clip(t.title, 40), `pms:${i}`).row());
  kb.text('No music', 'pms:x');
  await ctx.reply('Pick a track (TikTok commercial library):', { reply_markup: kb });
}

export async function pickMusic(ctx: Ctx, u: UserDoc, idx: string) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_cfg') return;
  d.music = idx === 'x' ? null : (d.tracks?.[Number(idx)] ?? null);
  await setState(u, 'pub_cfg', d);
  await ctx.deleteMessage().catch(() => {});
  await renderCard(ctx, d, false);
}

export async function nextCard(ctx: Ctx, u: UserDoc) {
  const d: any = u.state?.data ?? {};
  if (u.state?.step !== 'pub_cfg') return ctx.answerCallbackQuery({ text: 'Session expired. Use /publish' });
  const p: string = d.cardPlats[d.ci];
  if (p === 'tiktok' && !d.consent) return ctx.reply('Tick the TikTok confirmation box first, then tap Continue.');
  d.ci += 1;
  if (d.ci < d.cardPlats.length) { await setState(u, 'pub_cfg', d); return renderCard(ctx, d, true); }
  await ctx.deleteMessage().catch(() => {});
  return askWhen(ctx, u, d);
}

// ---------- 4. when ----------
async function askWhen(ctx: Ctx, u: UserDoc, d: any) {
  if (d.mode === 'schedule') return startSchedule(ctx, u, d);
  await setState(u, 'pub_when', d);
  await ctx.reply('When?', { reply_markup: new InlineKeyboard().text('Now', 'pw:now').text('Schedule', 'pw:sch') });
}

export async function when(ctx: Ctx, u: UserDoc, kind: 'now' | 'sch') {
  const d: any = u.state?.data ?? {};
  if (kind === 'sch') return startSchedule(ctx, u, d, true);
  await setState(u, 'pub_confirm', { ...d, local: null });
  await confirmSummary(ctx, u, { ...d, local: null });
}

// ---------- 5. confirm + send ----------
export async function confirmSummary(ctx: Ctx, u: UserDoc, d: any) {
  const media = await loadMedia(u, d.mediaIds ?? []);
  const shape = shapeOf(media);
  const accts = await SocialAccount.find({ _id: { $in: d.sel }, userId: u._id });
  const ok: string[] = []; const lines: string[] = [];
  for (const a of accts) {
    const v = checkPost(a.platform, { ...shape, chars: (d.caption ?? '').length });
    if (v.ok) ok.push(String(a._id));
    const set = v.ok && d.cfg?.[a.platform] ? summarize(a.platform, d.cfg[a.platform], shape) : '';
    lines.push(`${v.ok ? 'OK' : 'Skipped'}  ${esc(accountName(a))}${v.problems.length ? `: ${esc(v.problems.join('; '))}` : ''}${v.warnings.length ? ` (${esc(v.warnings.join('; '))})` : ''}${set ? `\n      ${esc(set)}` : ''}`);
  }
  await setState(u, 'pub_confirm', { ...d, okSel: ok });
  const what = media.length ? `${shape.images ? shape.images + ' image' + (shape.images > 1 ? 's' : '') : ''}${shape.images && shape.videos ? ' + ' : ''}${shape.videos ? shape.videos + ' video' + (shape.videos > 1 ? 's' : '') : ''}` : 'Text only';
  const text =
    `<b>Confirm</b>\n${esc(what)}\n${esc(clip(d.caption || '(no caption)', 120))}\n\n${lines.join('\n')}\n\n` +
    `${d.local ? esc(d.whenLabel ?? d.local) : 'Publish now'}${d.music ? `\nTikTok music: ${esc(d.music.title)}` : ''}`;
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
  const shape = shapeOf(media);
  const out: string[] = [];
  for (const a of accts) {
    try {
      const cfg: Cfg = d.cfg?.[a.platform] ?? defaults(a.platform, shape);
      const r = await createPost(await zernioAuthFor(a, u._id), {
        caption: d.caption ?? '', accountId: a.externalId, platform: a.platform,
        media: media.map((m) => ({ type: m.kind === 'image' ? 'image' : 'video', url: m.url })),
        platformSpecificData: buildSpecific(a.platform, cfg, { caption: d.caption ?? '', shape, settings: a.settings as any, music: d.music ?? undefined, consent: !!d.consent }),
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
