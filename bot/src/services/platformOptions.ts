import { specificData, type PostShape } from './platformRules.js';

/**
 * Per-platform post settings the user can change before sending. Field names follow docs.zernio.com
 * (platforms/tiktok/fields, instagram/fields, facebook/posts, youtube/posts).
 */
export type Shape = Pick<PostShape, 'images' | 'videos'>;
export type Cfg = Record<string, string | boolean | undefined>;

export interface Opt {
  key: string;
  label: string;
  kind: 'toggle' | 'choice';
  choices?: { value: string; label: string }[];
  def: string | boolean;
}

export const TIKTOK_PRIVACY = [
  { value: 'PUBLIC_TO_EVERYONE', label: 'Everyone' },
  { value: 'MUTUAL_FOLLOW_FRIENDS', label: 'Friends' },
  { value: 'FOLLOWER_OF_CREATOR', label: 'Followers' },
  { value: 'SELF_ONLY', label: 'Only me' },
];

const total = (s: Shape) => s.images + s.videos;

/** Options to show for a platform, given what is being posted. Empty = nothing to configure. */
export function optionsFor(platform: string, s: Shape, dynamic?: { privacy?: { value: string; label: string }[] }): Opt[] {
  switch (platform) {
    case 'tiktok': {
      const o: Opt[] = [
        { key: 'privacy', label: 'Who can view', kind: 'choice', choices: dynamic?.privacy?.length ? dynamic.privacy : TIKTOK_PRIVACY, def: (dynamic?.privacy?.[0] ?? TIKTOK_PRIVACY[0]).value },
        { key: 'comment', label: 'Allow comments', kind: 'toggle', def: true },
      ];
      if (s.videos) o.push({ key: 'duet', label: 'Allow duets', kind: 'toggle', def: true }, { key: 'stitch', label: 'Allow stitches', kind: 'toggle', def: true });
      if (!s.videos && s.images) o.push({ key: 'autoMusic', label: 'Add music automatically', kind: 'toggle', def: false });
      o.push({ key: 'draft', label: 'Send to my TikTok inbox as a draft', kind: 'toggle', def: false });
      return o;
    }
    case 'youtube':
      return [
        { key: 'visibility', label: 'Visibility', kind: 'choice', choices: [{ value: 'public', label: 'Public' }, { value: 'unlisted', label: 'Unlisted' }, { value: 'private', label: 'Private' }], def: 'public' },
        { key: 'kids', label: 'Made for kids', kind: 'toggle', def: false },
      ];
    case 'instagram': {
      const o: Opt[] = [];
      if (total(s) === 1) o.push({ key: 'kind', label: 'Post as', kind: 'choice', choices: [{ value: 'feed', label: s.videos ? 'Reel' : 'Feed post' }, { value: 'story', label: 'Story' }], def: 'feed' });
      if (s.videos === 1 && total(s) === 1) o.push({ key: 'shareToFeed', label: 'Also show Reel on my feed', kind: 'toggle', def: true });
      return o;
    }
    case 'facebook': {
      if (total(s) !== 1) return [];
      const choices = [{ value: 'feed', label: 'Feed post' }, ...(s.videos ? [{ value: 'reel', label: 'Reel' }] : []), { value: 'story', label: 'Story' }];
      return [{ key: 'kind', label: 'Post as', kind: 'choice', choices, def: 'feed' }];
    }
    default: return [];
  }
}

export function defaults(platform: string, s: Shape, dynamic?: Parameters<typeof optionsFor>[2]): Cfg {
  return Object.fromEntries(optionsFor(platform, s, dynamic).map((o) => [o.key, o.def]));
}

/** What the user is agreeing to on TikTok; must be an explicit tap, never assumed. */
export const TIKTOK_CONSENT = 'I have previewed this post and agree to TikTok\'s Music Usage Confirmation and Terms';

export interface BuildInput { caption: string; shape: Shape; settings?: Record<string, string>; music?: { id: string }; consent?: boolean }

/** platformSpecificData for one platform. Undefined when Zernio needs nothing extra. */
export function buildSpecific(platform: string, cfg: Cfg, i: BuildInput): Record<string, unknown> | undefined {
  const first = (i.caption.split('\n')[0] ?? '').trim();
  switch (platform) {
    case 'tiktok': {
      const t: Record<string, unknown> = {
        privacy_level: cfg.privacy ?? TIKTOK_PRIVACY[0].value,
        allow_comment: cfg.comment !== false,
        content_preview_confirmed: !!i.consent,
        express_consent_given: !!i.consent,
      };
      if (i.shape.videos) { t.allow_duet = cfg.duet !== false; t.allow_stitch = cfg.stitch !== false; t.media_type = 'video'; }
      else { t.media_type = 'photo'; t.description = i.caption.slice(0, 4000); if (cfg.autoMusic) t.auto_add_music = true; }
      if (cfg.draft) t.draft = true;
      if (i.music?.id && i.shape.videos && !cfg.draft) t.musicSoundInfo = { musicSoundId: i.music.id };
      return { tiktokSettings: t };
    }
    case 'youtube':
      return { title: String(cfg.title || first || 'Untitled video').slice(0, 100), visibility: cfg.visibility ?? 'public', madeForKids: !!cfg.kids };
    case 'instagram': {
      if (cfg.kind === 'story') return { contentType: 'story' };
      return cfg.shareToFeed === false && i.shape.videos ? { shareToFeed: false } : undefined;
    }
    case 'facebook':
      return cfg.kind === 'reel' || cfg.kind === 'story' ? { contentType: cfg.kind } : undefined;
    default:
      return specificData(platform, { caption: i.caption, images: i.shape.images, videos: i.shape.videos, settings: i.settings });
  }
}

/** One-line summary of the choices, for the confirm screen. */
export function summarize(platform: string, cfg: Cfg, s: Shape): string {
  return optionsFor(platform, s).map((o) => {
    const v = cfg[o.key] ?? o.def;
    if (o.kind === 'toggle') return `${o.label}: ${v ? 'yes' : 'no'}`;
    return `${o.label}: ${o.choices?.find((c) => c.value === v)?.label ?? v}`;
  }).join(', ');
}
