export type Platform = 'tiktok' | 'youtube' | 'instagram' | 'twitter';
export const PLATFORMS: Platform[] = ['tiktok', 'youtube', 'instagram', 'twitter'];
export const PLATFORM_LABEL: Record<Platform, string> = {
  tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', twitter: 'X',
};

export type Detected =
  | { kind: 'post'; platform: Platform; url: string }
  | { kind: 'profile'; platform: Platform; handle: string; url: string };

const URL_RE = /https?:\/\/[^\s]+/i;

/** First-path-segment words that are site sections, not usernames. */
const IG_RESERVED = new Set(['p', 'reel', 'reels', 'tv', 'explore', 'accounts', 'stories', 'direct', 'about', 'legal', 'developer', 'directory', 'web', 'share', 'challenge', 'privacy', 'press', 'api', 'login', 'emails', 'nametag', 'tags', 'locations', 'fragments']);
const X_RESERVED = new Set(['home', 'explore', 'search', 'i', 'settings', 'notifications', 'messages', 'login', 'signup', 'tos', 'privacy', 'compose', 'hashtag', 'intent', 'share', 'about', 'jobs', 'download']);

export function detectUrl(text: string): Detected | null {
  const m = text.match(URL_RE);
  if (!m) return null;
  let u: URL;
  try { u = new URL(m[0]); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile|vm|vt)\./, '');
  const path = u.pathname;

  if (/(^|\.)tiktok\.com$/.test(host)) {
    if (/\/(video|photo)\/\d+/.test(path) || /^\/t\/[\w-]+/.test(path) || /^(vm|vt)\./.test(u.hostname.toLowerCase()))
      return { kind: 'post', platform: 'tiktok', url: u.href };
    const h = path.match(/^\/@([\w.]+)\/?$/);
    if (h) return { kind: 'profile', platform: 'tiktok', handle: h[1], url: u.href };
    return null;
  }
  if (host === 'youtu.be' || /(^|\.)youtube\.com$/.test(host)) {
    const h = path.match(/^\/(@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+)\/?$/);
    if (h) return { kind: 'profile', platform: 'youtube', handle: h[1], url: u.href };
    return { kind: 'post', platform: 'youtube', url: u.href };
  }
  if (host === 'instagr.am' || /(^|\.)instagram\.com$/.test(host)) {
    // /p/ID, /reel/ID, /reels/ID, /tv/ID, /share/reel/ID, /share/p/ID, /{user}/reel/ID, /{user}/p/ID
    if (/^\/(?:[\w.]+\/)?(?:share\/)?(?:p|reel|reels|tv)\/[\w-]+/.test(path) || /^\/share\/[\w-]+/.test(path))
      return { kind: 'post', platform: 'instagram', url: u.href };
    const h = path.match(/^\/([\w.]+)\/?$/);
    if (h && !IG_RESERVED.has(h[1].toLowerCase())) return { kind: 'profile', platform: 'instagram', handle: h[1], url: u.href };
    return null;
  }
  if (host === 'x.com' || host === 'twitter.com' || host.endsWith('.x.com') || host.endsWith('.twitter.com')) {
    if (/\/status\/\d+/.test(path)) return { kind: 'post', platform: 'twitter', url: u.href };
    const h = path.match(/^\/(\w+)\/?$/);
    if (h && !X_RESERVED.has(h[1].toLowerCase())) return { kind: 'profile', platform: 'twitter', handle: h[1], url: u.href };
  }
  return null;
}

/** "@name" or a bare single word that looks like a handle. */
export function detectHandle(text: string): string | null {
  const m = text.trim().match(/^@([\w.]{2,40})$/);
  return m ? m[1] : null;
}

/** Instagram shortcode from a post URL, and the owner when the URL carries it (/{user}/reel/ID). */
export function parseInstagramPost(url: string): { code?: string; user?: string } {
  try {
    const p = new URL(url).pathname;
    const m = p.match(/^\/(?:([\w.]+)\/)?(?:share\/)?(?:p|reel|reels|tv)\/([\w-]+)/);
    if (!m) return {};
    const user = m[1] && !IG_RESERVED.has(m[1].toLowerCase()) ? m[1] : undefined;
    return { code: m[2], user };
  } catch { return {}; }
}
