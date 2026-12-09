import type { Types } from 'mongoose';
import { ApiKey, ZernioConnection } from '../db/models/index.js';
import { OAuthError, refreshTokens, type TokenSet } from '../providers/zernioOAuth.js';
import { ZernioError, staticAuth, type ZernioAuth } from '../providers/zernio.js';
import { decrypt, encrypt } from '../util/crypto.js';
import { log } from '../util/logger.js';

/** Refresh this long before the access token actually expires. */
export const REFRESH_SKEW_MS = 60_000;
export const needsRefresh = (expiresAt: Date, now = Date.now()) => expiresAt.getTime() - now < REFRESH_SKEW_MS;

type Notifier = (userId: Types.ObjectId) => Promise<void>;
let notifyReauth: Notifier = async () => {};
/** Wired in index.ts so this module needs no Telegram dependency. */
export const setReauthNotifier = (fn: Notifier) => { notifyReauth = fn; };

export async function storeTokens(connId: Types.ObjectId | string, t: TokenSet) {
  await ZernioConnection.updateOne({ _id: connId }, { $set: {
    accessEnc: encrypt(t.accessToken), refreshEnc: encrypt(t.refreshToken), accessExpiresAt: t.expiresAt, scope: t.scope, status: 'active', notifiedReauth: false,
  } });
}

/** Mark the authorization unusable and tell the user once. */
export async function markNeedsReauth(connId: Types.ObjectId | string) {
  const c = await ZernioConnection.findOneAndUpdate({ _id: connId, status: 'active' }, { $set: { status: 'needs_reauth' } });
  if (!c) return; // already flagged
  if (!c.notifiedReauth) {
    await ZernioConnection.updateOne({ _id: connId }, { $set: { notifiedReauth: true } });
    await notifyReauth(c.userId).catch((e) => log.warn({ err: String(e) }, 'reauth notice failed'));
  }
}

// Refresh tokens rotate on every use, so two refreshes at once would burn the token. One per connection.
const inflight = new Map<string, Promise<string | null>>();

export function refreshConnection(connId: Types.ObjectId | string): Promise<string | null> {
  const k = String(connId);
  const running = inflight.get(k);
  if (running) return running;
  const p = (async () => {
    const c = await ZernioConnection.findById(connId);
    if (!c || c.status !== 'active') return null;
    try {
      const t = await refreshTokens(decrypt(c.refreshEnc));
      await storeTokens(c._id, t); // persist the rotated refresh token before anything else
      return t.accessToken;
    } catch (e) {
      if (e instanceof OAuthError && e.code !== 'network' && e.status !== 0 && e.status < 500) { // invalid_grant / invalid_client: authorization is gone
        log.warn({ conn: k, code: e.code }, 'zernio refresh rejected');
        await markNeedsReauth(c._id);
        return null;
      }
      throw new ZernioError('network', 'Could not refresh your Zernio access right now. Try again shortly.');
    }
  })().finally(() => inflight.delete(k));
  inflight.set(k, p);
  return p;
}

const reauthError = () => new ZernioError('reauth', 'Your Zernio authorization has expired or was revoked. Reconnect Zernio to continue.', 401);

/**
 * The only way to get Zernio credentials for an account. Both the account and its connection must belong
 * to `userId`; there is no shared or fallback Zernio credential anywhere.
 */
export async function zernioAuthFor(acc: { userId: Types.ObjectId; connectionId?: Types.ObjectId | null; keyId?: Types.ObjectId | null }, userId: Types.ObjectId | string): Promise<ZernioAuth> {
  if (String(acc.userId) !== String(userId)) throw new ZernioError('forbidden', 'That account does not belong to you.', 403);

  if (acc.connectionId) {
    const connId = acc.connectionId;
    const c = await ZernioConnection.findOne({ _id: connId, userId });
    if (!c || c.status !== 'active') throw reauthError();
    return {
      async token() {
        const cur = await ZernioConnection.findOne({ _id: connId, userId });
        if (!cur || cur.status !== 'active') throw reauthError();
        if (needsRefresh(cur.accessExpiresAt)) {
          const t = await refreshConnection(connId);
          if (!t) throw reauthError();
          return t;
        }
        return decrypt(cur.accessEnc);
      },
      refresh: () => refreshConnection(connId),
      onRevoked: () => markNeedsReauth(connId),
    };
  }
  if (acc.keyId) { // accounts connected with a pasted key before OAuth: still the user's own key
    const k = await ApiKey.findOne({ _id: acc.keyId, userId, kind: 'zernio' });
    if (!k) throw reauthError();
    return staticAuth(decrypt(k.enc));
  }
  throw reauthError();
}
