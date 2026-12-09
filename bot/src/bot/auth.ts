import { InlineKeyboard } from 'grammy';
import { ApiKey, Otp, SocialAccount, User, type UserDoc } from '../db/models/index.js';
import { sendOtpEmail } from '../providers/brevo.js';
import { listAccounts } from '../providers/zernio.js';
import { saveOmkarKey } from '../services/keys.js';
import { encrypt, randomOtp, sha256 } from '../util/crypto.js';
import { PLATFORM_LABEL, type Platform } from '../util/urls.js';
import { log } from '../util/logger.js';
import { clearState, esc, me, requireUser, setState, type Ctx } from './context.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// ---------- /start, welcome + CTA, email OTP ----------
const WELCOME_NEW =
  '👋 <b>Welcome to Rello</b>\n\n' +
  'Your social media companion inside Telegram:\n' +
  '🔎 Search TikTok, YouTube, Instagram &amp; X\n' +
  '⬇️ Download videos straight to your phone\n' +
  '📥 Import clips to your library\n' +
  '📤 Publish &amp; schedule to all your accounts\n\n' +
  'It takes 30 seconds to get set up.';

export const homeKeyboard = () =>
  new InlineKeyboard()
    .text('🔎 Search', 'go:search').text('⬇️ Download', 'go:download').row()
    .text('📚 Library', 'go:library').text('📤 Publish', 'go:publish').row()
    .text('🔗 Accounts', 'go:accounts').text('❓ Help', 'go:help');

export async function cmdStart(ctx: Ctx) {
  const u = await me(ctx);
  if (u) {
    return ctx.reply(
      `Welcome back 👋 Linked as <b>${esc(u.email)}</b>.\n\nPaste a TikTok / YouTube / Instagram / X link to download it, or pick an option:`,
      { parse_mode: 'HTML', reply_markup: homeKeyboard() },
    );
  }
  await ctx.reply(WELCOME_NEW, {
    parse_mode: 'HTML',
    reply_markup: new InlineKeyboard().text('🚀 Get started', 'begin'),
  });
}

/** CTA tapped (or an email typed): open an email-verification session for this Telegram account. */
export async function beginLink(ctx: Ctx) {
  const tgId = String(ctx.from!.id);
  await Otp.deleteMany({ telegramId: tgId });
  await Otp.create({ email: '', telegramId: tgId, chatId: String(ctx.chat!.id), expiresAt: new Date(Date.now() + 30 * 60_000) });
  await ctx.reply('📧 Send me your <b>email address</b> to create or link your account. I will email you a 6-digit code.', { parse_mode: 'HTML' });
}

/** Handles free text for unlinked users. Returns true if consumed. */
export async function unlinkedText(ctx: Ctx, text: string): Promise<boolean> {
  const tgId = String(ctx.from!.id);
  let pending = await Otp.findOne({ telegramId: tgId });
  if (!pending) {
    // They typed an email without pressing the button: just start the session for them.
    if (EMAIL_RE.test(text.trim())) {
      pending = await Otp.create({ email: '', telegramId: tgId, chatId: String(ctx.chat!.id), expiresAt: new Date(Date.now() + 30 * 60_000) });
    } else { await cmdStart(ctx); return true; }
  }

  if (!pending.codeHash) {
    const email = text.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) { await ctx.reply('That does not look like an email. Try again:'); return true; }
    const code = randomOtp();
    try { await sendOtpEmail(email, code); }
    catch (e) { log.error({ err: String(e) }, 'otp email failed'); await ctx.reply('Could not send the email. Try again shortly.'); return true; }
    pending.email = email;
    pending.codeHash = sha256(code + email);
    pending.expiresAt = new Date(Date.now() + 10 * 60_000);
    await pending.save();
    await ctx.reply(`Code sent to <b>${esc(email)}</b>. Enter the 6 digits (valid 10 min):`, { parse_mode: 'HTML' });
    return true;
  }

  const code = text.trim();
  if (pending.attempts >= 5) { await Otp.deleteOne({ _id: pending._id }); await ctx.reply('Too many attempts. Send /start again.'); return true; }
  if (sha256(code + pending.email) !== pending.codeHash) {
    pending.attempts += 1; await pending.save();
    await ctx.reply('Wrong code. Try again:'); return true;
  }
  // Verified: create or find the user and bind this Telegram account.
  await User.updateMany({ telegramId: tgId }, { $unset: { telegramId: 1, chatId: 1 } });
  const user = await User.findOneAndUpdate(
    { email: pending.email },
    { $set: { telegramId: tgId, chatId: String(ctx.chat!.id) } },
    { upsert: true, new: true },
  );
  await Otp.deleteMany({ telegramId: tgId });
  await ctx.reply(
    `✅ Linked to <b>${esc(user.email)}</b>.\n\nNext steps:\n1. /setkey – add your Omkar Cloud API key (search & downloads)\n2. /connect – add your Zernio key to publish\n\nOr just paste a video link to download it.`,
    { parse_mode: 'HTML' },
  );
  return true;
}

export async function cmdDisconnect(ctx: Ctx) {
  if (!(await requireUser(ctx))) return;
  await ctx.reply('Disconnect Telegram from Rello? Your media and accounts stay saved; you can reconnect with /start.',
    { reply_markup: new InlineKeyboard().text('Disconnect', 'disc:yes').text('Cancel', 'x') });
}
export async function doDisconnect(ctx: Ctx) {
  const u = await me(ctx); if (!u) return;
  await User.updateOne({ _id: u._id }, { $unset: { telegramId: 1, chatId: 1 }, $set: { state: { step: '', data: {} } } });
  await ctx.editMessageText('Disconnected. Send /start to link again.');
}

// ---------- BYOK: Omkar ----------
export async function cmdSetKey(ctx: Ctx) {
  const u = await requireUser(ctx); if (!u) return;
  await setState(u, 'omkar_key');
  await ctx.reply('Send your <b>Omkar Cloud API key</b>. I will delete your message right after saving it.\n(Free plan: 1000 requests/month at omkar.cloud)', {
    parse_mode: 'HTML',
    reply_markup: new InlineKeyboard().text('📘 How do I get a key?', 'ht:omkar'),
  });
}

// ---------- BYOK: Zernio (multiple keys, each account gets a nickname) ----------
export async function cmdConnect(ctx: Ctx) {
  const u = await requireUser(ctx); if (!u) return;
  await setState(u, 'zernio_key');
  await ctx.reply('Send a <b>Zernio API key</b>. Each Zernio account has its own key, so add one per account set (e.g. one for “Gift”, one for “Jackson”). I will delete your message after reading it.', {
    parse_mode: 'HTML',
    reply_markup: new InlineKeyboard().text('📘 How do I get a key?', 'ht:zernio'),
  });
}

/** Handles state-machine text steps owned by this module. Returns true if consumed. */
export async function authStateText(ctx: Ctx, u: UserDoc, text: string): Promise<boolean> {
  const step = u.state?.step;
  const data: any = u.state?.data ?? {};

  if (step === 'omkar_key') {
    await ctx.deleteMessage().catch(() => {});
    await saveOmkarKey(u._id, text);
    await clearState(u);
    await ctx.reply('✅ Omkar key saved. Try pasting a video link or /search.');
    return true;
  }

  if (step === 'zernio_key') {
    await ctx.deleteMessage().catch(() => {});
    let accounts;
    try { accounts = await listAccounts(text.trim()); }
    catch (e) { await ctx.reply(`❌ That key did not work: ${esc(String((e as Error).message))}\nSend another or /cancel.`); return true; }
    if (!accounts.length) { await clearState(u); await ctx.reply('That key has no connected social accounts yet. Connect some in Zernio, then run /connect again.'); return true; }
    const key = await ApiKey.create({ userId: u._id, kind: 'zernio', label: `Zernio ${accounts.length}`, enc: encrypt(text.trim()) });
    const queue = accounts.map((a) => ({ keyId: String(key._id), id: a.id, platform: a.platform, handle: a.handle }));
    await setState(u, 'zernio_label', { queue, done: 0 });
    await askLabel(ctx, queue[0]);
    return true;
  }

  if (step === 'zernio_label') {
    const queue = data.queue as any[];
    const cur = queue[0];
    const label = text.trim().slice(0, 30);
    if (!label) { await ctx.reply('Send a short name, e.g. Gift'); return true; }
    await SocialAccount.updateOne(
      { keyId: cur.keyId, externalId: cur.id },
      { $set: { userId: u._id, platform: cur.platform, handle: cur.handle, label, status: 'active' } },
      { upsert: true },
    );
    queue.shift();
    if (queue.length) { await setState(u, 'zernio_label', { queue }); await askLabel(ctx, queue[0]); }
    else { await clearState(u); await ctx.reply('✅ All accounts saved. See them with /accounts, then /publish.'); }
    return true;
  }

  if (step === 'rename_account') {
    await SocialAccount.updateOne({ _id: data.id, userId: u._id }, { $set: { label: text.trim().slice(0, 30) } });
    await clearState(u);
    await ctx.reply('✅ Renamed. /accounts');
    return true;
  }
  return false;
}

function askLabel(ctx: Ctx, a: { platform: string; handle: string }) {
  const p = PLATFORM_LABEL[a.platform as Platform] ?? a.platform;
  return ctx.reply(`Found <b>${esc(p)}</b> account <code>${esc(a.handle || 'unknown')}</code>.\nName it so you can tell it apart (e.g. <i>Gift</i>) – it will show as “${esc(p)} – Gift”:`, { parse_mode: 'HTML' });
}
