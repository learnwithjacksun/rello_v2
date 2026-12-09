import { env } from '../config/env.js';

/**
 * Thin Zernio adapter. Auth: `Authorization: Bearer <user's own key>`.
 * Verified from docs: POST /posts (content, platforms[{platform,accountId}], scheduledFor, timezone,
 * publishNow) and GET /accounts. Response field names and GET/DELETE /posts/:id are parsed
 * defensively; confirm against docs.zernio.com when you test with a real key.
 */
export interface ZernioAccount { id: string; platform: string; handle: string }

async function call<T = any>(apiKey: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${env.ZERNIO_API_BASE_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* non-json */ }
  if (!res.ok) throw new Error(json?.error || json?.message || `Zernio ${res.status}`);
  return json as T;
}

export async function listAccounts(apiKey: string): Promise<ZernioAccount[]> {
  const j = await call(apiKey, 'GET', '/accounts');
  const arr: any[] = Array.isArray(j) ? j : j.accounts ?? j.data ?? [];
  return arr.map((a) => ({
    id: String(a._id ?? a.id ?? a.accountId),
    platform: String(a.platform ?? '').toLowerCase(),
    handle: String(a.username ?? a.displayName ?? a.name ?? a.handle ?? ''),
  }));
}

export interface CreatePostInput {
  caption: string;
  videoUrl: string;
  accountId: string;
  platform: string;
  /** local wall-clock "YYYY-MM-DDTHH:mm:ss" + IANA tz; omit for publish now */
  scheduledFor?: string;
  timezone?: string;
}

export async function createPost(apiKey: string, i: CreatePostInput) {
  const body: any = {
    content: i.caption,
    mediaItems: [{ type: 'video', url: i.videoUrl }],
    platforms: [{ platform: i.platform, accountId: i.accountId }],
  };
  if (i.scheduledFor) { body.scheduledFor = i.scheduledFor; body.timezone = i.timezone ?? 'UTC'; }
  else body.publishNow = true;
  const j = await call(apiKey, 'POST', '/posts', body);
  const p = j.post ?? j;
  return { id: String(p._id ?? p.id), status: String(p.status ?? ''), url: p.platformPostUrl as string | undefined };
}

export async function getPost(apiKey: string, id: string) {
  const j = await call(apiKey, 'GET', `/posts/${id}`);
  const p = j.post ?? j;
  const plat = Array.isArray(p.platforms) ? p.platforms[0] : undefined;
  return {
    status: String(p.status ?? plat?.status ?? '').toLowerCase(),
    url: (plat?.platformPostUrl ?? p.platformPostUrl) as string | undefined,
    error: (plat?.error ?? p.error ?? p.errorMessage) as string | undefined,
  };
}

export async function deletePost(apiKey: string, id: string) {
  await call(apiKey, 'DELETE', `/posts/${id}`);
}
