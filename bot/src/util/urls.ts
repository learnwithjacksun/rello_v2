export type Platform = 'tiktok' | 'youtube' | 'instagram' | 'twitter';
export const PLATFORMS: Platform[] = ['tiktok', 'youtube', 'instagram', 'twitter'];
export const PLATFORM_LABEL: Record<Platform, string> = {
  tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', twitter: 'X',
};

export type Detected =
  | { kind: 'post'; platform: Platform; url: string }
  | { kind: 'profile'; platform: Platform; handle: string; url: string };

const URL_RE = /https?:\/\/[^\s]+/i;

export function detectUrl(text: string): Detected | null {
  const m = text.match(URL_RE);
  if (!m) return null;
  let u: URL;
  try { u = new URL(m[0]); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|mobile|vm|vt)\./, '');
  const path = u.pathname;

  if (/(^|\.)tiktok\.com$/.test(host)) {
    if (/\/(video|photo)\//.test(path) || host === 'tiktok.com' && /^\/t\//.test(path) || /^(vm|vt)\./.test(u.hostname))
      return { kind: 'post', platform: 'tiktok', url: u.href };
    const h = path.match(/^\/@([\w.]+)\/?$/);
    if (h) return { kind: 'profile', platform: 'tiktok', handle: h[1], url: u.href };
    return { kind: 'post', platform: 'tiktok', url: u.href };
  }
  if (host === 'youtu.be' || /(^|\.)youtube\.com$/.test(host)) {
    const h = path.match(/^\/(@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+)\/?$/);
    if (h) return { kind: 'profile', platform: 'youtube', handle: h[1], url: u.href };
    return { kind: 'post', platform: 'youtube', url: u.href };
  }
  if (/(^|\.)instagram\.com$/.test(host)) {
    if (/^\/(p|reel|reels|tv)\//.test(path)) return { kind: 'post', platform: 'instagram', url: u.href };
    const h = path.match(/^\/([\w.]+)\/?$/);
    if (h) return { kind: 'profile', platform: 'instagram', handle: h[1], url: u.href };
    return null;
  }
  if (host === 'x.com' || host === 'twitter.com' || host.endsWith('.x.com') || host.endsWith('.twitter.com')) {
    if (/\/status\/\d+/.test(path)) return { kind: 'post', platform: 'twitter', url: u.href };
    const h = path.match(/^\/(\w+)\/?$/);
    if (h) return { kind: 'profile', platform: 'twitter', handle: h[1], url: u.href };
  }
  return null;
}

/** "@name" or a bare single word that looks like a handle. */
export function detectHandle(text: string): string | null {
  const m = text.trim().match(/^@([\w.]{2,40})$/);
  return m ? m[1] : null;
}
