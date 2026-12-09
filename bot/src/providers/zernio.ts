import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';

/** How a request is authorized. OAuth connections refresh; legacy pasted keys cannot. */
export interface ZernioAuth {
  token(): Promise<string>;
  /** New access token after a 401, or null if the authorization is gone. Absent for static keys. */
  refresh?(): Promise<string | null>;
  /** Called when Zernio still says 401 after a refresh. */
  onRevoked?(): Promise<void>;
}
export const staticAuth = (token: string): ZernioAuth => ({ token: async () => token });

export type ZernioErrorCode = 'reauth' | 'billing' | 'rate_limit' | 'forbidden' | 'api' | 'network';
export class ZernioError extends Error {
  constructor(public code: ZernioErrorCode, message: string, public status = 0, public retryAfter?: number) { super(message); }
}

/** Map a Zernio error response to a friendly, safe message (never echoes tokens). */
export function mapError(status: number, json: any, retryAfter?: string | null): ZernioError {
  const e = json?.error;
  const code = String(json?.code ?? (typeof e === 'object' ? e?.code : e) ?? '');
  const raw = String(json?.message ?? (typeof e === 'object' ? e?.message : '') ?? (typeof e === 'string' ? e : '') ?? '').slice(0, 200);
  if (status === 401) return new ZernioError('reauth', 'Your Zernio authorization has expired or was revoked. Reconnect Zernio to continue.', 401);
  if (status === 402 || /workspace_billing_required|free_tier_exceeded|PROFILE_OVER_LIMIT/i.test(code))
    return new ZernioError('billing', 'Your Zernio plan limit has been reached, or billing is not set up. Zernio bills you directly (Rello is free). Open your Zernio dashboard to upgrade or free a slot, then try again.', status);
  if (status === 429) {
    const s = Math.max(1, Math.min(3600, Number(retryAfter) || 30));
    return new ZernioError('rate_limit', `Zernio is rate-limiting requests. Try again in about ${s} seconds.`, 429, s);
  }
  if (status === 403) return new ZernioError('forbidden', 'Zernio did not allow this action for the permissions you granted Rello. Reconnect Zernio and approve all requested access.', 403);
  return new ZernioError('api', raw || `Zernio error ${status}`, status);
}

async function call<T = any>(auth: ZernioAuth, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
  let token = await auth.token();
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${env.ZERNIO_API_BASE_URL}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', ...extra },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch { throw new ZernioError('network', 'Could not reach Zernio. Try again shortly.'); }
    const text = await res.text();
    let json: any = {};
    try { json = text ? JSON.parse(text) : {}; } catch { /* non-json */ }
    if (res.ok) return json as T;
    if (res.status === 401 && attempt === 0 && auth.refresh) {
      const fresh = await auth.refresh();
      if (fresh) { token = fresh; continue; }
    }
    if (res.status === 401) await auth.onRevoked?.();
    throw mapError(res.status, json, res.headers.get('retry-after'));
  }
}

export interface ZernioAccount { id: string; platform: string; handle: string; needsReconnection: boolean }

export function parseAccounts(j: any): ZernioAccount[] {
  const arr: any[] = Array.isArray(j) ? j : j?.accounts ?? j?.data ?? [];
  return arr.map((a) => ({
    id: String(a._id ?? a.id ?? a.accountId),
    platform: String(a.platform ?? '').toLowerCase(),
    handle: String(a.username ?? a.displayName ?? a.name ?? a.handle ?? ''),
    needsReconnection: !!a.needsReconnection,
  }));
}
export const listAccounts = async (auth: ZernioAuth) => parseAccounts(await call(auth, 'GET', '/accounts'));

export interface CreatePostInput {
  caption: string;
  /** public https links; empty for a text-only post */
  media: { type: 'image' | 'video'; url: string }[];
  accountId: string;
  platform: string;
  platformSpecificData?: Record<string, unknown>;
  /** local wall-clock "YYYY-MM-DDTHH:mm:ss" + IANA tz; omit for publish now */
  scheduledFor?: string;
  timezone?: string;
}

export function buildPostBody(i: CreatePostInput) {
  const body: any = {
    content: i.caption,
    platforms: [{ platform: i.platform, accountId: i.accountId, ...(i.platformSpecificData ? { platformSpecificData: i.platformSpecificData } : {}) }],
  };
  if (i.media.length) body.mediaItems = i.media.map((m) => ({ type: m.type, url: m.url }));
  if (i.scheduledFor) { body.scheduledFor = i.scheduledFor; body.timezone = i.timezone ?? 'UTC'; }
  else body.publishNow = true;
  return body;
}

export async function createPost(auth: ZernioAuth, i: CreatePostInput) {
  // one key per call: a network retry of this exact call cannot double-post
  const j = await call(auth, 'POST', '/posts', buildPostBody(i), { 'Idempotency-Key': randomUUID() });
  const p = j.post ?? j;
  return { id: String(p._id ?? p.id), status: String(p.status ?? ''), url: p.platforms?.[0]?.platformPostUrl as string | undefined };
}

/** Documented statuses: scheduled | publishing | published | partial | failed | cancelled. */
export function parsePost(j: any) {
  const p = j?.post ?? j ?? {};
  const plat = Array.isArray(p.platforms) ? p.platforms[0] : undefined;
  return {
    status: String(p.status ?? plat?.status ?? '').toLowerCase(),
    url: (plat?.platformPostUrl ?? p.platformPostUrl) as string | undefined,
    error: (plat?.errorMessage ?? plat?.error ?? p.errorMessage ?? p.error) as string | undefined,
  };
}
export const getPost = async (auth: ZernioAuth, id: string) => parsePost(await call(auth, 'GET', `/posts/${id}`));
export const deletePost = async (auth: ZernioAuth, id: string) => { await call(auth, 'DELETE', `/posts/${id}`); };

// ---------- TikTok helpers (docs.zernio.com/platforms/tiktok) ----------
export interface TikTokCreatorInfo { privacy: { value: string; label: string }[]; nickname?: string; canPostMore?: boolean }

export function parseCreatorInfo(j: any): TikTokCreatorInfo {
  const levels: any[] = j?.privacyLevels ?? [];
  return {
    privacy: levels.map((l) => ({ value: String(l.value ?? l), label: String(l.label ?? l.value ?? l) })).filter((l) => l.value),
    nickname: j?.creator?.nickname,
    canPostMore: j?.creator?.canPostMore,
  };
}
/** The privacy levels this specific TikTok account allows. */
export async function tiktokCreatorInfo(auth: ZernioAuth, accountId: string, mediaType: 'video' | 'photo') {
  return parseCreatorInfo(await call(auth, 'GET', `/accounts/${accountId}/tiktok/creator-info?mediaType=${mediaType}`));
}

export interface MusicTrack { id: string; title: string }
export function parseMusic(j: any): MusicTrack[] {
  const arr: any[] = j?.tracks ?? j?.data ?? (Array.isArray(j) ? j : []);
  return arr.map((t) => ({ id: String(t.clip?.id ?? t.id ?? ''), title: String(t.title ?? t.name ?? t.clip?.title ?? t.clip?.name ?? 'Untitled track') })).filter((t) => t.id);
}
/** Commercial Music Library tracks; Zernio only offers this for TikTok Business-app connections. */
export async function tiktokMusic(auth: ZernioAuth, accountId: string, country = 'US') {
  return parseMusic(await call(auth, 'GET', `/accounts/${accountId}/tiktok/commercial-music?countryCode=${country}`));
}
