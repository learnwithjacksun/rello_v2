import { InlineKeyboard } from 'grammy';
import { ApiKey, Media, Post, SocialAccount, User, Usage, type UserDoc } from '../db/models/index.js';
import { deletePost } from '../providers/zernio.js';
import { zernioAuthFor } from '../services/zernioAuth.js';
import { env } from '../config/env.js';
import { accountName, clearState, clip, esc, requireUser, setState, userAccounts, type Ctx } from './context.js';
import { validTz } from './publish.js';

// ---------- /help: an orientation menu, not just a command list ----------
export const HELP_PAGES: Record<string, string> = {
  main:
    '<b>Rello help</b>\n\n' +
    'Rello finds videos, downloads them, saves the ones you like, and posts them to your social accounts, all from this chat.\n\n' +
    '<b>Quick start</b>\n' +
    '1. Settings, then Set Omkar key (powers search &amp; downloads)\n' +
    '2. Paste a video link, or /search something\n' +
    '3. Settings, then Connect Zernio (to post; you need your own Zernio account, Rello itself is free)\n\n' +
    'Everything is also available from the menu buttons at the bottom of the chat. Typed commands work too.\n\n' +
    'Pick a topic below ',
  start:
    '<b>Quick start</b>\n\n' +
    '<b>1. Link your account</b> – /start, then enter your email and the 6-digit code.\n' +
    '<b>2. Add your Omkar key</b> – /setkey. Free at omkar.cloud (1000 requests/month). It is yours, so you never use anyone else\'s quota.\n' +
    '<b>3. Find content</b> – paste a TikTok / YouTube / Instagram / X link, send a @username, or just type a keyword.\n' +
    '<b>4. Download or import</b> – sends the video to this chat, saves it to your library. You can also send me photos and videos to add them.\n' +
    '<b>5. Publish</b> – /connect your own Zernio account, then /publish or /schedule.',
  cmds:
    '<b>Commands</b>\n\n' +
    '<b>Find</b>\n/search – keywords\n/profile – creator stats\n/videos – creator\'s recent videos\n\n' +
    '<b>Get</b>\n/download – send a video to this chat\n/import – save a video to your library\n/library – your saved videos\n\n' +
    '<b>Post</b>\n/publish – post now\n/schedule – post later\n/queue – scheduled posts (cancel here)\n/recent – recent activity\n\n' +
    '<b>Set up</b>\n/accounts – your connected accounts\n/connect – connect your Zernio account\n/setkey – your Omkar key\n/timezone – for scheduling\n/dashboard – overview\n/disconnect – unlink Telegram\n/cancel – stop what you are doing\n\n' +
    'You rarely need commands: links, @usernames and keywords work on their own.',
  keys:
    '<b>Your connections</b>\n\n' +
    '<b>Omkar key</b> (/setkey)\nPowers search, profiles and downloads. Bring your own so your usage is yours alone.\n\n' +
    '<b>Zernio account</b> (/connect)\nRello is free, but to post it connects to <b>your own Zernio account</b>. You sign in at Zernio and tap Allow; you never paste a key. Zernio bills you directly for anything beyond its free plan.\n' +
    'After connecting, you <b>name each social account</b>, e.g. “Gift” and “Jackson”. They show up as <b>TikTok – Gift</b> and <b>TikTok – Jackson</b>, so you always know where a post goes.\n\n' +
    'Your Omkar key is encrypted, and I delete your message as soon as I read it. Zernio access is encrypted too, and you can disconnect it any time from /connect.',
  pub:
    '<b>Publishing</b>\n\n' +
    'You can post <b>text, images and videos</b> to any connected account.\n\n' +
    '<b>Steps</b>\n' +
    '1. /publish (now) or /schedule (later)\n' +
    '2. <b>Send the photos or videos</b> from your device (several are fine, in the order you send them). Or tap Choose from library, or Text only\n' +
    '3. Tick one or more accounts. Post to as many as you like at once\n' +
    '4. Write the caption or text\n' +
    '5. Set the options for each platform you picked (for example TikTok: who can view, comments, duets, music; YouTube: title and visibility; Instagram and Facebook: feed, Reel or Story)\n' +
    '6. Now, or pick a date step by step: year, month, day, 12-hour or 24-hour time\n' +
    '7. Confirm\n\n' +
    '<b>Good to know</b>\n' +
    '• Telegram lets me take files up to 20 MB. For a bigger video, import it by link\n' +
    '• Before sending I check each account: YouTube needs a video, Instagram and TikTok need media, X allows text. Accounts that cannot take the post are skipped and I tell you why\n' +
    '• TikTok asks you to confirm before posting. Music: photo posts can add music automatically; picking a track for a video only works for TikTok Business accounts\n' +
    '• Discord, Reddit and Pinterest ask once for a channel, subreddit or board\n' +
    '• Times use your timezone (/timezone)\n' +
    '• /queue shows scheduled posts and lets you cancel them',
  omkar:
    '<b>Get your free Omkar key</b> (about 2 minutes)\n\n' +
    '<b>What is it?</b> A key is like a private password that lets this bot look up videos for you. Omkar gives you one for free, and it belongs only to you.\n\n' +
    '<b>Steps</b>\n' +
    '1. On your phone or computer, open your browser and go to <b>omkar.cloud</b>\n' +
    '2. Tap <b>Start Free</b> (or Sign up) and create an account with your email and a password\n' +
    '3. If they email you a confirmation, open that email and confirm. Then log in\n' +
    '4. Inside your account, find the <b>API Key</b> page and open it\n' +
    '5. Copy the long key (tap and hold it, then tap Copy)\n' +
    '6. Come back to this chat, send /setkey, then paste the key and send it\n\n' +
    'Done! You will see “Omkar key saved”.\n\n' +
    '<b>Good to know</b>\n' +
    '• Free plan: 1000 requests a month for each platform (TikTok, Instagram, YouTube, X). A search, profile or download uses 1.\n' +
    '• Never share your key with anyone. I delete your message right after saving it.',
  zernio:
    '<b>Connect Zernio</b> (about 5 minutes)\n\n' +
    '<b>What is it?</b> Zernio is the service that actually posts to your TikTok, Instagram, YouTube and X. <b>Rello is free, but you need your own Zernio account.</b> You only need it to publish, not to search or download. Zernio bills you directly for anything beyond its free plan; Rello never charges you and never posts through anyone else\'s account.\n\n' +
    '<b>Steps</b>\n' +
    '1. Open your browser and go to <b>zernio.com</b>\n' +
    '2. Sign up with your email (the first 2 connected social accounts are free)\n' +
    '3. In Zernio, <b>connect your social accounts</b>: pick a platform, log in and tap <b>Allow</b>. Repeat for each account\n' +
    '4. Come back here, send /connect and tap <b>Authorize with Zernio</b>\n' +
    '5. Zernio asks you to sign in and choose a workspace. Tap <b>Allow</b>\n' +
    '6. Return to this chat. I list the accounts I found and ask you to <b>give each a nickname</b>, for example “Gift”. It then appears as <b>TikTok – Gift</b>\n\n' +
    '<b>Added accounts later?</b> Send /connect and tap Refresh accounts.\n\n' +
    '<b>More than 2 accounts, or two accounts on the same platform?</b> Make another free Zernio account with a different email, connect the other accounts there, then send /connect and tap Add another Zernio account.\n\n' +
    '<b>Stop sharing access?</b> /connect, then Disconnect. You can also remove Rello inside Zernio.',
  faq:
    '<b>Good to know</b>\n\n' +
    '• <b>A download failed?</b> Some sources, TikTok especially, refuse downloads. Tap “Open original” instead.\n' +
    '• <b>Large videos</b> (over ~50 MB) arrive as a link that works for 1 hour.\n' +
    '• <b>X (Twitter)</b> has no keyword search. Search there looks up an exact @username, or paste a post link.\n' +
    '• <b>“Blocked, retry later”</b> comes from the source site. Wait a minute and try again.\n' +
    '• <b>Private or login-only content</b> is not supported.\n' +
    '• <b>Stuck in a step?</b> Send /cancel.',
};

const helpKb = (topic: string) => {
  if (topic !== 'main') return new InlineKeyboard().text('◀ Back to help', 'hp:main');
  return new InlineKeyboard()
    .text('Quick start', 'hp:start').text('Commands', 'hp:cmds').row()
    .text('Your connections', 'hp:keys').text('Publishing', 'hp:pub').row()
    .text('Get Omkar key', 'hp:omkar').text('Connect Zernio', 'hp:zernio').row()
    .text('Good to know', 'hp:faq');
};

export const cmdHelp = (ctx: Ctx) => ctx.reply(HELP_PAGES.main, { parse_mode: 'HTML', reply_markup: helpKb('main') });

/** Sends a tutorial as a NEW message (used from the /setkey and /connect prompts so the prompt stays visible). */
export async function sendTutorial(ctx: Ctx, topic: 'omkar' | 'zernio') {
  await ctx.reply(HELP_PAGES[topic], { parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
}

export async function helpTopic(ctx: Ctx, topic: string) {
  const t = HELP_PAGES[topic] ? topic : 'main';
  await ctx.editMessageText(HELP_PAGES[t], { parse_mode: 'HTML', reply_markup: helpKb(t) }).catch(() => {});
}

export async function cmdDashboard(ctx: Ctx) {
  const u = await requireUser(ctx); if (!u) return;
  const month = new Date().toISOString().slice(0, 7);
  const [accts, media, sched, failed, usage, hasKey] = await Promise.all([
    SocialAccount.countDocuments({ userId: u._id, status: { $ne: 'removed' } }),
    Media.countDocuments({ userId: u._id }),
    Post.countDocuments({ userId: u._id, status: 'scheduled' }),
    Post.countDocuments({ userId: u._id, status: 'failed' }),
    Usage.findOne({ userId: u._id, month }),
    ApiKey.exists({ userId: u._id, kind: 'omkar' }),
  ]);
  await ctx.reply(
    `<b>Dashboard</b> · ${esc(u.email)}\n\nAccounts: ${accts}\nLibrary: ${media}\nScheduled: ${sched}\nFailed: ${failed}\n` +
    `Omkar key: ${hasKey ? 'yours' : env.ALLOW_SHARED_OMKAR ? `shared (${usage?.shared ?? 0}/${env.SHARED_OMKAR_MONTHLY_LIMIT})` : 'missing, add it in Settings'}\nTimezone: ${esc(u.timezone ?? 'UTC')}`,
    { parse_mode: 'HTML' },
  );
}

export async function cmdSettings(ctx: Ctx) {
  const u = await requireUser(ctx); if (!u) return;
  const [hasKey, accts] = await Promise.all([ApiKey.exists({ userId: u._id, kind: 'omkar' }), SocialAccount.countDocuments({ userId: u._id, status: { $ne: 'removed' } })]);
  const kb = new InlineKeyboard()
    .text(hasKey ? 'Change Omkar key' : 'Set Omkar key', 'go:setkey').row()
    .text('Zernio connection', 'go:connect').row()
    .text('Timezone', 'go:timezone').text('Dashboard', 'go:dashboard').row()
    .text('Recent activity', 'go:recent').text('Disconnect', 'go:disconnect');
  await ctx.reply(`<b>Settings</b>\n\nAccount: ${esc(u.email)}\nOmkar key: ${hasKey ? 'added' : 'not added yet'}\nPublishing accounts: ${accts}\nTimezone: ${esc(u.timezone ?? 'UTC')}`, { parse_mode: 'HTML', reply_markup: kb });
}

export async function cmdWorkspaces(ctx: Ctx) {
  if (!(await requireUser(ctx))) return;
  await ctx.reply('You are using a single default workspace. Every connected account is listed under /accounts with its own name (e.g. “TikTok – Gift”), so separate workspaces are not needed yet.');
}

// ---------- accounts ----------
export async function cmdAccounts(ctx: Ctx) {
  const u = await requireUser(ctx); if (!u) return;
  const list = await userAccounts(u._id);
  if (!list.length) return ctx.reply('No publishing accounts yet.', { reply_markup: new InlineKeyboard().text('Connect Zernio', 'go:connect') });
  const kb = new InlineKeyboard();
  const lines = list.map((a) => {
    kb.text(`Rename ${accountName(a)}`, `ar:${a._id}`).text('Remove', `ad:${a._id}`).row();
    return `• <b>${esc(accountName(a))}</b> <code>${esc(a.handle ?? '')}</code>`;
  });
  kb.text('Connect Zernio', 'ak');
  await ctx.reply(`<b>Connected accounts</b>\n\n${lines.join('\n')}`, { parse_mode: 'HTML', reply_markup: kb });
}
export async function renameAccount(ctx: Ctx, u: UserDoc, id: string) {
  await setState(u, 'rename_account', { id });
  await ctx.reply('New name for this account (e.g. Gift):');
}
export async function removeAccount(ctx: Ctx, u: UserDoc, id: string) {
  await SocialAccount.updateOne({ _id: id, userId: u._id }, { $set: { status: 'removed' } });
  await ctx.answerCallbackQuery({ text: 'Removed' });
  await ctx.deleteMessage().catch(() => {});
  await cmdAccounts(ctx);
}

export async function cmdTimezone(ctx: Ctx, arg: string) {
  const u = await requireUser(ctx); if (!u) return;
  if (!arg) { await setState(u, 'tz'); return ctx.reply(`Current: ${u.timezone ?? 'UTC'}\nSend an IANA timezone, e.g. Africa/Lagos, Europe/London, America/New_York`); }
  return setTz(ctx, u, arg);
}
export async function setTz(ctx: Ctx, u: UserDoc, tz: string) {
  tz = tz.trim();
  if (!validTz(tz)) return ctx.reply('Unknown timezone. Example: Africa/Lagos');
  await User.updateOne({ _id: u._id }, { $set: { timezone: tz } });
  await clearState(u);
  await ctx.reply(`Timezone set to ${tz}`);
}

// ---------- queue / recent ----------
const LABEL: Record<string, string> = { scheduled: 'Scheduled', publishing: 'Publishing', published: 'Published', failed: 'Failed', cancelled: 'Cancelled' };

async function lines(posts: any[], u: UserDoc) {
  const accts = await SocialAccount.find({ _id: { $in: posts.map((p) => p.accountId) } });
  const byId = new Map(accts.map((a) => [String(a._id), a]));
  return posts.map((p) => {
    const a = byId.get(String(p.accountId));
    const when = p.scheduledFor ? new Date(p.scheduledFor).toLocaleString('en-GB', { timeZone: u.timezone ?? 'UTC', dateStyle: 'medium', timeStyle: 'short' }) : '';
    return `<b>${LABEL[p.status] ?? p.status}</b>  ${a ? esc(accountName(a)) : 'Account'}  ${when}\n   ${esc(clip(p.caption || '(no caption)', 60))}${p.error ? `\n   ${esc(clip(p.error, 80))}` : ''}${p.postUrl ? `\n   ${esc(p.postUrl)}` : ''}`;
  });
}

export async function cmdQueue(ctx: Ctx) {
  const u = await requireUser(ctx); if (!u) return;
  const posts = await Post.find({ userId: u._id, status: { $in: ['scheduled', 'publishing'] } }).sort({ scheduledFor: 1 }).limit(10);
  if (!posts.length) return ctx.reply('Nothing scheduled.', { reply_markup: new InlineKeyboard().text('Schedule a post', 'go:schedule') });
  const kb = new InlineKeyboard();
  posts.forEach((p, i) => kb.text(`Cancel ${i + 1}`, `cq:${p._id}`).row());
  const l = await lines(posts, u);
  await ctx.reply(`<b>Queue</b>\n\n${l.map((x, i) => `${i + 1}. ${x}`).join('\n\n')}`, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } });
}
export async function cmdRecent(ctx: Ctx) {
  const u = await requireUser(ctx); if (!u) return;
  const posts = await Post.find({ userId: u._id }).sort({ updatedAt: -1 }).limit(8);
  if (!posts.length) return ctx.reply('No activity yet.');
  const l = await lines(posts, u);
  await ctx.reply(`<b>Recent</b>\n\n${l.join('\n\n')}`, { parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
}

export async function askCancel(ctx: Ctx, id: string) {
  await ctx.reply('Cancel this scheduled post?', { reply_markup: new InlineKeyboard().text('Yes, cancel it', `cy:${id}`).text('Keep', 'x') });
}
export async function doCancel(ctx: Ctx, u: UserDoc, id: string) {
  const p = await Post.findOne({ _id: id, userId: u._id });
  if (!p || !['scheduled', 'publishing'].includes(p.status)) return ctx.editMessageText('Already processed.');
  try {
    const acc = await SocialAccount.findOne({ _id: p.accountId, userId: u._id });
    if (acc && p.externalPostId) await deletePost(await zernioAuthFor(acc, u._id), p.externalPostId);
    p.status = 'cancelled'; p.notified = true; await p.save();
    await ctx.editMessageText('Cancelled.');
  } catch (e) {
    await ctx.editMessageText(`Could not cancel: ${esc(String((e as Error).message))}`);
  }
}
