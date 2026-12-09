import { env } from '../config/env.js';
import { parseInstagramPost, type Platform } from '../util/urls.js';
import { log } from '../util/logger.js';

const API: Record<Platform, string> = {
  tiktok: 'tiktok-scraper',
  youtube: 'youtube-scraper',
  instagram: 'instagram-scraper',
  twitter: 'twitter-scraper',
};

export class OmkarError extends Error {
  constructor(message: string, public status = 0) { super(message); }
}

async function get(platform: Platform, endpoint: string, params: Record<string, string | undefined>, apiKey: string) {
  const url = new URL(env.OMKAR_URL_TEMPLATE.replace('{api}', API[platform]).replace('{endpoint}', endpoint));
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  // Omkar returns 502 when the source site (e.g. TikTok) blocks a request; it is not charged, so retry.
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try { res = await fetch(url, { headers: { [env.OMKAR_AUTH_HEADER]: apiKey } }); }
    catch (e) { if (attempt < 3) { await sleep(1500 * attempt); continue; } throw new OmkarError('Could not reach Omkar. Try again shortly.'); }
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    if (!res.ok) log.warn({ platform, endpoint, status: res.status, upstream: String(json?.error ?? json?.message ?? '').slice(0, 160) }, 'omkar call failed');
    if (res.status === 401 || res.status === 403) throw new OmkarError('Your Omkar API key was rejected.', res.status);
    if (res.status === 429) throw new OmkarError('Omkar rate/monthly limit reached.', 429);
    const rateLimited = /rate limit/i.test(String(json?.error ?? json?.message ?? '')); // the source's own limit: retrying only wastes time
    if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < 3 && !rateLimited) { await sleep(1500 * attempt); continue; }
    if (res.status === 502 || res.status === 503) throw new OmkarError(`${platform} is blocking requests right now. Please retry in a minute.`, res.status);
    if (res.status === 404) throw new OmkarError(json?.error ?? 'Not found (is the account public?).', 404);
    if (!res.ok) throw new OmkarError(json?.message || json?.error || `Omkar error ${res.status}`, res.status);
    return json;
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- normalised shapes ----------
export interface VideoItem {
  platform: Platform;
  id: string;
  url: string;
  title: string;
  thumb?: string;
  views?: number;
  likes?: number;
  author?: string;
  /** Direct file link when the list response already carries one (saves a rate-limited details call). */
  mediaUrl?: string;
  /** false when the post is known to have no video (photo post, image-only tweet). undefined = unknown. */
  isVideo?: boolean;
}
export interface Page<T> { items: T[]; next?: string }
export interface ProfileInfo {
  platform: Platform; handle: string; name?: string; bio?: string; avatar?: string;
  followers?: number; following?: number; posts?: number; likes?: number; url?: string;
}

const num = (...v: any[]) => { for (const x of v) if (typeof x === 'number') return x; return undefined; };
const str = (...v: any[]) => { for (const x of v) if (typeof x === 'string' && x) return x; return undefined; };
/** Find first mp4-looking URL anywhere in a response (defensive for shape drift). */
export function findMp4(o: any): string | undefined {
  if (typeof o === 'string') return /^https?:\/\/.+(\.mp4|\/aweme\/|video)/i.test(o) ? o : undefined;
  if (Array.isArray(o)) { for (const x of o) { const r = findMp4(x); if (r) return r; } }
  else if (o && typeof o === 'object') {
    for (const k of ['play_link', 'link', 'url', 'video_url']) { const r = typeof o[k] === 'string' ? findMp4(o[k]) : undefined; if (r) return r; }
    for (const v of Object.values(o)) { const r = findMp4(v); if (r) return r; }
  }
  return undefined;
}

/** Best mp4 for an X tweet's media array. */
function xVideoUrl(media: any[] | undefined): string | undefined {
  const vid = (media ?? []).find((m) => m.video_link || m.video_variants?.length);
  const variants: any[] = vid?.video_variants ?? [];
  const best = [...variants].filter((x) => /mp4/.test(x.content_type ?? x.type ?? 'mp4')).sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
  return best?.url ?? best?.link ?? vid?.video_link ?? undefined;
}

function mapItem(platform: Platform, v: any): VideoItem {
  const s = v.stats ?? v.statistics ?? {};
  const base = str(v.description, v.title, v.caption, v.text) ?? '(no caption)';
  let mediaUrl: string | undefined;
  let isVideo: boolean | undefined;
  if (platform === 'instagram') {
    mediaUrl = str(v.video?.link);
    isVideo = mediaUrl ? true : v.type ? v.type === 'video' : undefined;
  } else if (platform === 'twitter' && Array.isArray(v.media)) {
    mediaUrl = xVideoUrl(v.media);
    isVideo = !!mediaUrl || v.media.some((m: any) => m.type === 'video' || m.type === 'animated_gif');
  } else if (platform === 'tiktok' && v.type === 'photo') isVideo = false;
  return {
    mediaUrl, isVideo,
    platform,
    id: String(v.id ?? v.code ?? ''),
    url: str(v.link, v.url) ?? '',
    title: v.type === 'photo' ? `(photo) ${base}` : base,
    thumb: str(v.cover, v.thumbnail, v.thumbnail_url, v.image, v.media?.[0]?.image),
    views: num(s.views, s.play_count, s.view_count, v.view_count, v.views, v.play_count),
    likes: num(s.likes, s.like_count, v.likes, v.like_count),
    author: str(v.author?.username, v.owner?.username, v.channel?.name, v.author?.name),
  };
}

// ---------- discovery ----------
/** Platforms where Omkar offers keyword search. X does not: search there is a username lookup. */
export const KEYWORD_SEARCH: Platform[] = ['tiktok', 'youtube', 'instagram'];

export async function searchVideos(p: Platform, query: string, key: string, cursor?: string): Promise<Page<VideoItem>> {
  const map = {
    tiktok: ['/search/videos', { query, cursor }],
    youtube: ['/search', { query, type: 'video', cursor }],
    instagram: ['/search/keywords', { query, cursor }],
  } as const;
  if (p === 'twitter') throw new OmkarError('X has no keyword search. Send an exact @username or a post link.');
  const m = map[p];
  const j = await get(p, m[0], m[1] as any, key);
  const raw: any[] = j.videos ?? j.results ?? j.reels ?? j.items ?? j.posts ?? [];
  return { items: raw.map((v) => mapItem(p, v)).filter((v) => v.url), next: j.next_cursor ?? j.cursor ?? undefined };
}

export async function getProfile(p: Platform, handle: string, key: string): Promise<ProfileInfo> {
  const h = handle.replace(/^@/, '');
  const j = await get(p, p === 'youtube' ? '/channels/details' : '/users/profile', p === 'youtube' ? { channel: handle } : { user: h }, key);
  const u = j.user ?? j.profile ?? j.channel ?? j;
  const s = u.stats ?? {};
  return {
    platform: p, handle: h,
    name: str(u.nickname, u.full_name, u.name, u.title),
    bio: str(u.biography, u.bio, u.description),
    avatar: str(u.profile_picture, u.profile_image, u.avatar),
    followers: num(s.follower_count, s.followers, u.followers, u.follower_count, u.followers_count, u.subscriber_count, u.subscribers),
    following: num(s.following_count, s.following, u.following, u.following_count),
    posts: num(s.video_count, s.videos, u.posts, u.video_count, u.tweets_count, u.videos, u.post_count),
    likes: num(s.like_count, s.likes, u.likes, u.like_count, u.likes_count),
    url: str(u.link, u.url),
  };
}

export async function getUserVideos(p: Platform, handle: string, key: string, cursor?: string): Promise<Page<VideoItem>> {
  const h = handle.replace(/^@/, '');
  const map = {
    tiktok: ['/users/videos', { user: h, cursor }],
    instagram: ['/users/reels', { user: h, cursor }],
    youtube: ['/channels/videos', { channel: handle, cursor }],
    twitter: ['/users/tweets', { user: h }],
  } as const;
  const [ep, params] = map[p];
  let j: any;
  try { j = await get(p, ep, params as any, key); }
  catch (e) {
    // X's /users/tweets answered 404 even for valid accounts in testing; top-tweets works.
    if (p === 'twitter' && e instanceof OmkarError && e.status === 404) j = await get(p, '/users/top-tweets', { user: h }, key);
    else throw e;
  }
  const raw: any[] = j.videos ?? j.reels ?? j.posts ?? j.tweets ?? j.items ?? [];
  return { items: raw.map((v) => mapItem(p, v)).filter((v) => v.url), next: j.next_cursor ?? j.cursor ?? undefined };
}

// ---------- downloadable media ----------
export interface MediaResolved { url: string; /** other links for the same file, tried in order if `url` is refused */ alts?: string[]; quality?: string; bytes?: number; title?: string; thumb?: string }

export interface ResolveHint { mediaUrl?: string; author?: string; title?: string; thumb?: string }

export async function resolveMedia(p: Platform, postUrl: string, key: string, hint: ResolveHint = {}): Promise<MediaResolved> {
  // A list item already carries its own file link: no extra (and, for Instagram, rate-limited) Omkar call.
  if (hint.mediaUrl && (p === 'instagram' || p === 'twitter')) return { url: hint.mediaUrl, title: hint.title, thumb: hint.thumb };
  if (p === 'tiktok') {
    // /videos/details lists every quality with several CDN links; /videos/media only had the aweme link.
    const j = await get(p, '/videos/details', { video: postUrl }, key);
    const v = j.video ?? {};
    const q: any[] = [...(v.qualities ?? [])];
    // Telegram plays h264 reliably; h265 often fails. Prefer h264, then highest bitrate.
    q.sort((a, b) => Number(/h264/.test(b.codec)) - Number(/h264/.test(a.codec)) || (b.bitrate ?? 0) - (a.bitrate ?? 0));
    const best = q[0];
    const links = [v.download_link, ...(best?.play_links ?? []), best?.play_link, v.play_link].filter((x): x is string => typeof x === 'string' && !!x);
    // direct CDN hosts first, signed www.tiktok.com/aweme links last
    const uniq = [...new Set(links)].sort((a, b) => Number(/\/aweme\//.test(a)) - Number(/\/aweme\//.test(b)));
    if (!uniq.length) throw new OmkarError('No downloadable video found for this post (photo posts have no video).');
    return { url: uniq[0], alts: uniq.slice(1), quality: best?.quality ?? v.quality, bytes: best?.size_bytes ?? v.size_bytes, title: j.description, thumb: v.cover ?? j.cover };
  }
  if (p === 'instagram') {
    try {
      const j = await get(p, '/posts/media', { post: postUrl }, key);
      const v = j.videos?.[0]?.link;
      if (!v) throw new OmkarError('This post has no video to download.');
      return { url: v, thumb: j.images?.[0]?.link };
    } catch (e) {
      // Instagram's own rate limit makes /posts/media fail with 502. The owner's reel list is a different, working call.
      if (!(e instanceof OmkarError) || ![502, 503, 504].includes(e.status)) throw e;
      const found = await findInstagramReel(postUrl, hint.author, key);
      if (found) return found;
      throw new OmkarError('Instagram is rate-limiting this lookup right now. Try again in a few minutes, or open the creator\'s reels from the list and download from there.', 502);
    }
  }
  if (p === 'youtube') {
    const j = await get(p, '/videos/streams', { video: postUrl }, key);
    const muxed: any[] = (j.muxed ?? []).filter((m: any) => m.link);
    muxed.sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
    const best = muxed[0];
    if (!best) throw new OmkarError('No combined video+audio stream available for this video.');
    return { url: best.link, quality: best.quality, title: j.video?.title };
  }
  const j = await get(p, '/tweets/details', { tweet: postUrl }, key);
  const media: any[] = j.tweet?.media ?? [];
  const url = xVideoUrl(media) ?? findMp4(media);
  if (!url) throw new OmkarError('This post has no video to download.');
  return { url, title: j.tweet?.text };
}

/** Look through the owner's recent reels for the shortcode in `postUrl` (max 3 pages). */
async function findInstagramReel(postUrl: string, authorHint: string | undefined, key: string): Promise<MediaResolved | null> {
  const { code, user: urlUser } = parseInstagramPost(postUrl);
  const owner = urlUser ?? authorHint;
  if (!code || !owner) return null;
  let cursor: string | undefined;
  for (let i = 0; i < 3; i++) {
    let j: any;
    try { j = await get('instagram', '/users/reels', { user: owner, cursor }, key); } catch { return null; }
    const hit = (j.reels ?? []).find((r: any) => r.code === code);
    if (hit?.video?.link) return { url: hit.video.link, title: str(hit.caption), thumb: str(hit.image) };
    cursor = j.next_cursor ?? undefined;
    if (!cursor || !j.has_more) break;
  }
  return null;
}
