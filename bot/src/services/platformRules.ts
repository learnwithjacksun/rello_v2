/**
 * What each Zernio platform accepts, taken from docs.zernio.com (create-post). Used to check a post BEFORE
 * sending it, so users get a clear reason instead of a Zernio 400. Anything Zernio would still reject
 * comes back through ZernioError and is shown as-is.
 */
export type MediaKind = 'image' | 'video';

export interface Rules {
  label: string;
  text: boolean;            // text-only post allowed
  maxImages: number;
  maxVideos: number;
  maxMedia: number;         // images + videos together
  mixed: boolean;           // images and videos in the same post
  maxChars?: number;        // hard limit
  maxCharsMedia?: number;   // hard limit when media is attached
  softChars?: number;       // account-dependent limit: warn only
  needs?: SettingKey;       // a per-account setting Zernio requires
}
export type SettingKey = 'discordChannelId' | 'pinterestBoardId' | 'redditSubreddit';
export const SETTING_PROMPT: Record<SettingKey, string> = {
  discordChannelId: 'Send the Discord channel ID to post in (Discord: Settings > Advanced > Developer Mode, then right-click the channel and Copy Channel ID).',
  pinterestBoardId: 'Send the Pinterest board ID to pin to (you can copy it from Zernio, or from the board URL).',
  redditSubreddit: 'Send the subreddit to post in, without r/ (for example: videos).',
};

const R = (label: string, o: Partial<Rules>): Rules => ({ label, text: false, maxImages: 0, maxVideos: 0, maxMedia: 0, mixed: false, ...o });

export const RULES: Record<string, Rules> = {
  twitter: R('X', { text: true, maxImages: 4, maxVideos: 1, maxMedia: 4, softChars: 280 }),
  threads: R('Threads', { text: true, maxImages: 20, maxVideos: 1, maxMedia: 10, mixed: true, maxChars: 500 }),
  bluesky: R('Bluesky', { text: true, maxImages: 4, maxVideos: 1, maxMedia: 4 }),
  linkedin: R('LinkedIn', { text: true, maxImages: 20, maxVideos: 1, maxMedia: 20 }),
  facebook: R('Facebook', { text: true, maxImages: 20, maxVideos: 1, maxMedia: 20 }),
  instagram: R('Instagram', { maxImages: 20, maxVideos: 1, maxMedia: 20, mixed: true }),
  youtube: R('YouTube', { maxVideos: 1, maxMedia: 1 }),
  tiktok: R('TikTok', { maxImages: 35, maxVideos: 1, maxMedia: 35 }),
  pinterest: R('Pinterest', { maxImages: 1, maxVideos: 1, maxMedia: 1, needs: 'pinterestBoardId' }),
  reddit: R('Reddit', { text: true, maxImages: 1, maxVideos: 1, maxMedia: 1, needs: 'redditSubreddit' }),
  telegram: R('Telegram', { text: true, maxImages: 10, maxVideos: 10, maxMedia: 10, mixed: true, maxChars: 4096, maxCharsMedia: 1024 }),
  discord: R('Discord', { text: true, maxImages: 10, maxVideos: 10, maxMedia: 10, mixed: true, maxChars: 2000, needs: 'discordChannelId' }),
  slack: R('Slack', { text: true, maxImages: 10, maxVideos: 10, maxMedia: 10, mixed: true, maxChars: 40000 }),
  googlebusiness: R('Google Business', { text: true, maxImages: 1, maxMedia: 1 }),
  snapchat: R('Snapchat', { maxImages: 1, maxVideos: 1, maxMedia: 1 }),
};

export interface PostShape { images: number; videos: number; chars: number }
export interface Verdict { ok: boolean; problems: string[]; warnings: string[] }

export function checkPost(platform: string, s: PostShape): Verdict {
  const r = RULES[platform];
  const problems: string[] = [], warnings: string[] = [];
  if (!r) return { ok: true, problems, warnings: [`Rello does not know the rules for ${platform}; Zernio will validate the post.`] };
  const total = s.images + s.videos;
  if (total === 0 && !r.text) problems.push(`${r.label} needs an image or video; it does not accept text-only posts`);
  if (total === 0 && r.text && s.chars === 0) problems.push('a text-only post needs some text');
  if (s.images > r.maxImages) problems.push(r.maxImages ? `${r.label} takes at most ${r.maxImages} image${r.maxImages > 1 ? 's' : ''}` : `${r.label} does not take images`);
  if (s.videos > r.maxVideos) problems.push(r.maxVideos ? `${r.label} takes at most ${r.maxVideos} video${r.maxVideos > 1 ? 's' : ''}` : `${r.label} does not take videos`);
  if (total > r.maxMedia && r.maxMedia) problems.push(`${r.label} takes at most ${r.maxMedia} files per post`);
  if (s.images && s.videos && !r.mixed) problems.push(`${r.label} cannot mix images and videos in one post`);
  const hard = total && r.maxCharsMedia ? r.maxCharsMedia : r.maxChars;
  if (hard && s.chars > hard) problems.push(`the caption is ${s.chars} characters; ${r.label} allows ${hard}`);
  if (r.softChars && s.chars > r.softChars) warnings.push(`${r.label} limits normal accounts to ${r.softChars} characters (longer works only on Premium accounts)`);
  return { ok: problems.length === 0, problems, warnings };
}

export interface BuildInput { caption: string; images: number; videos: number; settings?: Record<string, string> }

/** platformSpecificData for fields Zernio requires or that need a sensible default. Undefined when none. */
export function specificData(platform: string, i: BuildInput): Record<string, unknown> | undefined {
  const first = (i.caption.split('\n')[0] ?? '').trim();
  switch (platform) {
    case 'youtube': return { title: (first || 'Untitled video').slice(0, 100), visibility: 'public', madeForKids: false };
    case 'tiktok': return i.videos ? { allowComment: true, allowDuet: true, allowStitch: true } : { mediaType: 'photo', allowComment: true };
    case 'discord': return { channelId: i.settings?.discordChannelId };
    case 'pinterest': return { boardId: i.settings?.pinterestBoardId, title: (first || 'Pin').slice(0, 100) };
    case 'reddit': return { subreddit: i.settings?.redditSubreddit, title: (first || 'Post').slice(0, 300) };
    default: return undefined;
  }
}
