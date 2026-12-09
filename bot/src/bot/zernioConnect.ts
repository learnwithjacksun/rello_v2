import { InlineKeyboard, type Api } from 'grammy';
import type { Request, Response } from 'express';
import type { Types } from 'mongoose';
import { OAuthState, SocialAccount, User, ZernioConnection, type UserDoc } from '../db/models/index.js';
import { listAccounts, staticAuth, ZernioError } from '../providers/zernio.js';
import { ISSUER, OAuthError, buildAuthorizeUrl, challengeFor, exchangeCode, newState, newVerifier, oauthConfigured, revokeRefreshToken, verifyAccessToken } from '../providers/zernioOAuth.js';
import { storeTokens, zernioAuthFor } from '../services/zernioAuth.js';
import { decrypt, encrypt } from '../util/crypto.js';
import { log } from '../util/logger.js';
import { PLATFORM_LABEL, type Platform } from '../util/urls.js';
import { esc, requireUser, setState, type Ctx } from './context.js';

const STATE_TTL_MS = 10 * 60_000;

/** New single-use authorization (PKCE verifier kept server-side, encrypted). Returns the URL to open. */
export async function startAuthorization(userId: Types.ObjectId, chatId: string): Promise<string> {
  const verifier = newVerifier();
  const state = newState();
  await OAuthState.create({ state, verifierEnc: encrypt(verifier), userId, chatId, expiresAt: new Date(Date.now() + STATE_TTL_MS) });
  return buildAuthorizeUrl({ state, challenge: challengeFor(verifier) });
}

const INTRO =
  'Rello is free. To post for you it connects to <b>your own Zernio account</b>, so you need one (Zernio has a free plan; its first 2 connected social accounts are free). ' +
  'Any Zernio charges are billed by Zernio directly to you, never through Rello.\n\n' +
  'Tap the button, sign in to Zernio, choose the workspace and tap <b>Allow</b>. Rello asks only to read and create posts and to read and connect accounts.';

// ---------- Connect / manage view ----------
export async function cmdConnect(ctx: Ctx) {
  const u = await requireUser(ctx); if (!u) return;
  if (!oauthConfigured()) return ctx.reply('Publishing is not set up on this bot yet (missing Zernio OAuth settings). Please tell the bot admin.');
  const conns = await ZernioConnection.find({ userId: u._id }).sort({ createdAt: 1 });
  const url = await startAuthorization(u._id, String(ctx.chat?.id ?? u.chatId ?? ''));
  const kb = new InlineKeyboard();
  if (!conns.length) {
    kb.url('Authorize with Zernio', url).row().text('I need a Zernio account', 'ht:zernio');
    return ctx.reply(INTRO, { parse_mode: 'HTML', reply_markup: kb });
  }
  const lines: string[] = [];
  for (const [i, c] of conns.entries()) {
    const n = await SocialAccount.countDocuments({ connectionId: c._id, status: { $ne: 'removed' } });
    lines.push(`<b>Zernio account ${i + 1}</b>: ${c.status === 'active' ? 'connected' : 'needs reconnecting'} · ${n} social account${n === 1 ? '' : 's'}`);
    kb.text(`Disconnect ${i + 1}`, `zd:${c._id}`);
  }
  kb.row().text('Refresh accounts', 'zr').row().url(conns.some((c) => c.status !== 'active') ? 'Reconnect Zernio' : 'Add another Zernio account', url);
  await ctx.reply(`${lines.join('\n')}\n\nConnected your accounts in Zernio but do not see them here? Tap Refresh accounts.`, { parse_mode: 'HTML', reply_markup: kb });
}

// ---------- account sync + nicknames ----------
interface Queued { connectionId: string; id: string; platform: string; handle: string }

/** Reads the user's accounts from Zernio. Known ones are updated; new ones need a nickname. */
export async function syncAccounts(userId: Types.ObjectId, connectionId: Types.ObjectId, auth = undefined as undefined | ReturnType<typeof staticAuth>) {
  const a = auth ?? (await zernioAuthFor({ userId, connectionId }, userId));
  const found = await listAccounts(a);
  const queue: Queued[] = [];
  for (const acc of found) {
    // adopt an account that was connected earlier with a pasted API key, keeping its nickname
    const adopted = await SocialAccount.updateOne({ userId, externalId: acc.id, connectionId: { $exists: false } }, { $set: { connectionId, handle: acc.handle, status: 'active' }, $unset: { keyId: '' } });
    if (adopted.modifiedCount) continue;
    const has = await SocialAccount.updateOne({ userId, connectionId, externalId: acc.id }, { $set: { handle: acc.handle, status: acc.needsReconnection ? 'needs_reconnect' : 'active' } });
    if (has.matchedCount) continue;
    queue.push({ connectionId: String(connectionId), id: acc.id, platform: acc.platform, handle: acc.handle });
  }
  const ids = found.map((f) => f.id);
  await SocialAccount.updateMany({ userId, connectionId, externalId: { $nin: ids } }, { $set: { status: 'removed' } });
  return { queue, total: found.length };
}

export async function promptLabels(api: Api, chatId: string, userId: Types.ObjectId, queue: Queued[]) {
  await User.updateOne({ _id: userId }, { $set: { state: { step: 'zernio_label', data: { queue } } } });
  await api.sendMessage(chatId, askLabelText(queue[0]), { parse_mode: 'HTML' });
}
export function askLabelText(a: { platform: string; handle: string }) {
  const p = PLATFORM_LABEL[a.platform as Platform] ?? a.platform;
  return `Found <b>${esc(p)}</b> account <code>${esc(a.handle || 'unknown')}</code>.\nName it so you can tell it apart (e.g. <i>Gift</i>). It will show as “${esc(p)} – Gift”:`;
}

export async function refreshAccounts(ctx: Ctx, u: UserDoc) {
  const conns = await ZernioConnection.find({ userId: u._id, status: 'active' });
  if (!conns.length) return ctx.reply('No active Zernio connection. Use /connect first.');
  const all: Queued[] = []; let total = 0;
  try {
    for (const c of conns) { const r = await syncAccounts(u._id, c._id); all.push(...r.queue); total += r.total; }
  } catch (e) { return ctx.reply(e instanceof ZernioError ? e.message : 'Could not read your Zernio accounts. Try again shortly.'); }
  if (all.length) return promptLabels(ctx.api, String(ctx.chat?.id), u._id, all);
  await ctx.reply(total ? 'Your accounts are up to date.' : 'Zernio has no connected social accounts yet. Connect TikTok, Instagram, YouTube or X inside Zernio, then tap Refresh accounts.');
}

// ---------- disconnect ----------
export async function askDisconnect(ctx: Ctx, u: UserDoc, id: string) {
  const c = await ZernioConnection.findOne({ _id: id, userId: u._id });
  if (!c) return ctx.reply('That connection no longer exists.');
  const accts = await SocialAccount.find({ connectionId: c._id, status: { $ne: 'removed' } });
  await ctx.reply(
    `Disconnect this Zernio account from Rello? Rello will lose access and stop showing: ${accts.length ? accts.map((a) => esc(`${PLATFORM_LABEL[a.platform as Platform] ?? a.platform} – ${a.label}`)).join(', ') : 'no accounts'}.\n` +
    'Posts already scheduled in Zernio stay there; cancel them in Zernio if needed.',
    { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('Disconnect', `zy:${id}`).text('Keep', 'x') });
}

export async function doDisconnect(ctx: Ctx, u: UserDoc, id: string) {
  const c = await ZernioConnection.findOne({ _id: id, userId: u._id });
  if (!c) return ctx.editMessageText('Already disconnected.').catch(() => {});
  const revoked = await revokeRefreshToken(decrypt(c.refreshEnc));
  await SocialAccount.updateMany({ connectionId: c._id, userId: u._id }, { $set: { status: 'removed' } });
  await ZernioConnection.deleteOne({ _id: c._id, userId: u._id });
  await ctx.editMessageText(revoked ? 'Disconnected. Rello can no longer access that Zernio account.' : 'Disconnected from Rello and the stored access was deleted. Zernio could not be reached to revoke it, so also remove Rello under your Zernio connected apps.').catch(() => {});
}

// ---------- revoked / expired ----------
export async function notifyReauth(api: Api, userId: Types.ObjectId) {
  const u = await User.findById(userId);
  if (!u?.chatId || !oauthConfigured()) return;
  const url = await startAuthorization(u._id, u.chatId);
  await api.sendMessage(u.chatId, 'Your Zernio authorization expired or was revoked, so Rello cannot post for you right now. Reconnect to continue (your nicknames and library are kept).', { reply_markup: new InlineKeyboard().url('Reconnect Zernio', url) });
}

// ---------- OAuth callback (GET /oauth/zernio/callback) ----------
const page = (res: Response, ok: boolean, msg: string) =>
  res.status(ok ? 200 : 400).type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rello</title><body style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;text-align:center"><h2>${ok ? 'Zernio connected' : 'Could not connect'}</h2><p>${msg}</p><p>You can close this tab and return to Telegram.</p></body>`);

export function oauthCallback(api: Api) {
  return async (req: Request, res: Response) => {
    const q = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string) : '');
    const state = q('state');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    // atomic single-use: the state is consumed whether or not the rest succeeds
    const st = state ? await OAuthState.findOneAndDelete({ state }) : null;
    if (!st || st.expiresAt.getTime() < Date.now()) return page(res, false, 'This link expired or was already used. Go back to Telegram and tap Connect again.');
    const tell = (text: string) => api.sendMessage(st.chatId, text).catch(() => {});

    if (q('error')) {
      await tell(q('error') === 'access_denied' ? 'Zernio access was not granted, so nothing was connected. Tap Connect whenever you are ready.' : 'Zernio could not complete the connection. Please try again.');
      return page(res, false, q('error') === 'access_denied' ? 'Access was not granted.' : 'Zernio reported an error.');
    }
    if (q('iss') !== ISSUER || !q('code')) { await tell('The Zernio response could not be verified, so it was ignored. Please try again.'); return page(res, false, 'The response could not be verified.'); }

    try {
      const tokens = await exchangeCode(q('code'), decrypt(st.verifierEnc));
      const { workspaceId } = await verifyAccessToken(tokens.accessToken);
      let conn = workspaceId ? await ZernioConnection.findOne({ userId: st.userId, workspaceId }) : null;
      if (!conn) conn = await ZernioConnection.create({ userId: st.userId, workspaceId, accessEnc: encrypt(tokens.accessToken), refreshEnc: encrypt(tokens.refreshToken), accessExpiresAt: tokens.expiresAt, scope: tokens.scope });
      else await storeTokens(conn._id, tokens);

      const r = await syncAccounts(st.userId, conn._id, staticAuth(tokens.accessToken));
      if (r.queue.length) await promptLabels(api, st.chatId, st.userId, r.queue);
      else await tell(r.total ? 'Zernio reconnected. Your accounts are up to date.' : 'Zernio is connected, but it has no social accounts yet. Connect TikTok, Instagram, YouTube or X inside Zernio, then tap Refresh accounts in /connect.');
      return page(res, true, 'Rello is now connected to your Zernio account.');
    } catch (e) {
      log.warn({ err: e instanceof OAuthError ? `${e.code}` : String(e).slice(0, 120) }, 'zernio oauth callback failed');
      await tell('Connecting to Zernio failed. Please tap Connect and try again.');
      return page(res, false, 'The connection could not be completed.');
    }
  };
}
