import { createHash, randomBytes } from 'node:crypto';
import { env } from '../config/env.js';

/** Zernio OAuth 2.0 (authorization code + mandatory PKCE S256). Docs: https://docs.zernio.com/oauth */
export const ISSUER = 'https://zernio.com';
/** Least privilege for what Rello does: read/create/delete posts and read/connect accounts. */
export const SCOPES = 'posts:read posts:write accounts:read accounts:write';

export class OAuthError extends Error {
  constructor(public code: string, message: string, public status = 0) { super(message); }
}

export function redirectUri(): string {
  return env.PUBLIC_URL ? `${env.PUBLIC_URL}/oauth/zernio/callback` : `http://localhost:${env.PORT}/oauth/zernio/callback`;
}
export const oauthConfigured = () => !!(env.ZERNIO_OAUTH_CLIENT_ID && env.ZERNIO_OAUTH_CLIENT_SECRET);

const b64url = (b: Buffer) => b.toString('base64url');
export const newVerifier = () => b64url(randomBytes(48)); // 64 chars, within RFC 7636's 43-128
export const challengeFor = (verifier: string) => b64url(createHash('sha256').update(verifier).digest());
export const newState = () => b64url(randomBytes(24));

export function buildAuthorizeUrl(o: { state: string; challenge: string; clientId?: string; redirect?: string }): string {
  const u = new URL(`${ISSUER}/oauth/authorize`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', o.clientId ?? env.ZERNIO_OAUTH_CLIENT_ID);
  u.searchParams.set('redirect_uri', o.redirect ?? redirectUri());
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('state', o.state);
  u.searchParams.set('code_challenge', o.challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.href;
}

export interface TokenSet { accessToken: string; refreshToken: string; expiresAt: Date; scope: string }

async function form(path: string, body: Record<string, string>): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${ISSUER}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch { throw new OAuthError('network', 'Could not reach Zernio. Try again shortly.'); }
  const text = await res.text();
  let json: any = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* empty or non-json */ }
  if (!res.ok) throw new OAuthError(String(json.error ?? 'error'), String(json.error_description ?? `Zernio answered ${res.status}`), res.status);
  return json;
}

export function toTokenSet(j: any, now = Date.now()): TokenSet {
  if (!j?.access_token || !j?.refresh_token) throw new OAuthError('bad_response', 'Zernio sent an incomplete token response.');
  return { accessToken: j.access_token, refreshToken: j.refresh_token, expiresAt: new Date(now + (Number(j.expires_in) || 3600) * 1000), scope: String(j.scope ?? '') };
}

const client = () => ({ client_id: env.ZERNIO_OAUTH_CLIENT_ID, client_secret: env.ZERNIO_OAUTH_CLIENT_SECRET });

export const exchangeCode = async (code: string, verifier: string, redirect = redirectUri()) =>
  toTokenSet(await form('/api/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier, ...client() }));

export const refreshTokens = async (refreshToken: string) =>
  toTokenSet(await form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: refreshToken, ...client() }));

/** Revoking the refresh token ends every token of that authorization. Best effort. */
export async function revokeRefreshToken(refreshToken: string): Promise<boolean> {
  try { await form('/api/oauth/revoke', { token: refreshToken, ...client() }); return true; } catch { return false; }
}

/** Confirms the token works and returns the workspace it is bound to. */
export async function verifyAccessToken(accessToken: string): Promise<{ workspaceId?: string }> {
  const res = await fetch(`${env.ZERNIO_API_BASE_URL}/auth/verify`, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new OAuthError('verify_failed', `Zernio did not accept the new authorization (${res.status}).`, res.status);
  const j: any = await res.json().catch(() => ({}));
  return { workspaceId: j.workspaceId ?? j.workspace?.id };
}
