import { describe, it, expect, vi } from 'vitest';
process.env.TELEGRAM_BOT_TOKEN = '1234567890:abc'; process.env.MONGODB_URI = 'mongodb://x/y';
process.env.ENCRYPTION_KEY = 'k'.repeat(32); process.env.DOWNLOAD_LINK_SECRET = 's'.repeat(16);
process.env.ZERNIO_OAUTH_CLIENT_ID = 'cid'; process.env.ZERNIO_OAUTH_CLIENT_SECRET = 'csecret';
process.env.PUBLIC_URL = 'https://rello.example';

const { detectUrl, parseInstagramPost } = await import('../src/util/urls.js');
const oauth = await import('../src/providers/zernioOAuth.js');
const z = await import('../src/providers/zernio.js');
const { needsRefresh } = await import('../src/services/zernioAuth.js');
const models = await import('../src/db/models/index.js');
const { HELP_PAGES } = await import('../src/bot/misc.js');

describe('detectUrl shapes', () => {
  const post = (u: string, p: string) => expect(detectUrl(u)).toMatchObject({ kind: 'post', platform: p });
  const profile = (u: string, p: string, h: string) => expect(detectUrl(u)).toMatchObject({ kind: 'profile', platform: p, handle: h });
  it('instagram posts', () => {
    post('https://www.instagram.com/reel/ABC123/', 'instagram');
    post('https://www.instagram.com/reel/ABC123/?igsh=xyz', 'instagram');
    post('https://www.instagram.com/p/ABC123/', 'instagram');
    post('https://www.instagram.com/share/reel/BAhq0abc/', 'instagram');
    post('https://www.instagram.com/share/p/BAhq0abc/', 'instagram');
    post('https://www.instagram.com/natgeo/reel/ABC123/', 'instagram');
    post('https://instagr.am/p/ABC123/', 'instagram');
  });
  it('instagram profiles and reserved words', () => {
    profile('https://www.instagram.com/natgeo/', 'instagram', 'natgeo');
    expect(detectUrl('https://www.instagram.com/reels/')).toBeNull();
    expect(detectUrl('https://www.instagram.com/explore/')).toBeNull();
    expect(detectUrl('https://www.instagram.com/accounts/login/')).toBeNull();
  });
  it('tiktok', () => {
    post('https://www.tiktok.com/@a/video/7123456789', 'tiktok');
    post('https://vm.tiktok.com/ZMabc/', 'tiktok');
    post('https://www.tiktok.com/t/ZTabc/', 'tiktok');
    profile('https://www.tiktok.com/@gift', 'tiktok', 'gift');
    expect(detectUrl('https://www.tiktok.com/discover')).toBeNull();
    expect(detectUrl('https://www.tiktok.com/live')).toBeNull();
  });
  it('x', () => {
    post('https://x.com/NASA/status/123', 'twitter');
    profile('https://x.com/NASA', 'twitter', 'NASA');
    expect(detectUrl('https://x.com/home')).toBeNull();
    expect(detectUrl('https://x.com/explore')).toBeNull();
  });
  it('parses instagram shortcode and owner', () => {
    expect(parseInstagramPost('https://www.instagram.com/natgeo/reel/ABC123/')).toEqual({ code: 'ABC123', user: 'natgeo' });
    expect(parseInstagramPost('https://www.instagram.com/reel/ABC123/')).toEqual({ code: 'ABC123', user: undefined });
  });
});

describe('PKCE and authorize URL', () => {
  it('matches the RFC 7636 example vector', () => {
    expect(oauth.challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
  it('generates valid verifiers and unique states', () => {
    const v = oauth.newVerifier();
    expect(v).toMatch(/^[A-Za-z0-9\-._~]{43,128}$/);
    expect(oauth.newState()).not.toBe(oauth.newState());
  });
  it('builds the authorize URL', () => {
    const u = new URL(oauth.buildAuthorizeUrl({ state: 'st', challenge: 'ch' }));
    expect(u.origin + u.pathname).toBe('https://zernio.com/oauth/authorize');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('client_id')).toBe('cid');
    expect(u.searchParams.get('redirect_uri')).toBe('https://rello.example/oauth/zernio/callback');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toBe('ch');
    expect(u.searchParams.get('state')).toBe('st');
    expect(u.searchParams.get('scope')).toBe('posts:read posts:write accounts:read accounts:write');
    expect(u.href).not.toContain('csecret');
  });
  it('parses token responses', () => {
    const t = oauth.toTokenSet({ access_token: 'late_at_x', refresh_token: 'late_rt_y', expires_in: 3600, scope: 'a b' }, 0);
    expect(t.expiresAt.getTime()).toBe(3_600_000);
    expect(() => oauth.toTokenSet({ access_token: 'x' })).toThrow();
  });
});

describe('refresh decision', () => {
  it('refreshes inside the 60 s skew only', () => {
    const now = 1_000_000;
    expect(needsRefresh(new Date(now + 30_000), now)).toBe(true);
    expect(needsRefresh(new Date(now - 1), now)).toBe(true);
    expect(needsRefresh(new Date(now + 600_000), now)).toBe(false);
  });
});

describe('zernio error mapping', () => {
  it('maps the documented cases', () => {
    expect(z.mapError(401, {}).code).toBe('reauth');
    expect(z.mapError(402, { code: 'workspace_billing_required' }).code).toBe('billing');
    expect(z.mapError(403, { code: 'PROFILE_OVER_LIMIT' }).code).toBe('billing');
    expect(z.mapError(403, { code: 'insufficient_permissions' }).code).toBe('forbidden');
    const r = z.mapError(429, {}, '12');
    expect(r.code).toBe('rate_limit'); expect(r.retryAfter).toBe(12);
    expect(z.mapError(500, { message: 'boom' }).message).toBe('boom');
  });
  it('billing message says Zernio bills the user', () => {
    expect(z.mapError(402, {}).message).toMatch(/Zernio bills you directly/);
  });
});

describe('call(): refresh once on 401, then give up', () => {
  const mk = (statuses: number[]) => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: any) => {
      calls.push(init.headers.Authorization);
      const s = statuses.shift()!;
      return new Response(JSON.stringify(s === 200 ? { accounts: [] } : {}), { status: s });
    }));
    return calls;
  };
  it('retries with the refreshed token', async () => {
    const calls = mk([401, 200]);
    const auth = { token: async () => 'old', refresh: async () => 'new', onRevoked: vi.fn(async () => {}) };
    await z.listAccounts(auth);
    expect(calls).toEqual(['Bearer old', 'Bearer new']);
    expect(auth.onRevoked).not.toHaveBeenCalled();
  });
  it('marks revoked when the retry is still 401', async () => {
    mk([401, 401]);
    const auth = { token: async () => 'old', refresh: async () => 'new', onRevoked: vi.fn(async () => {}) };
    await expect(z.listAccounts(auth)).rejects.toMatchObject({ code: 'reauth' });
    expect(auth.onRevoked).toHaveBeenCalledOnce();
  });
  it('does not refresh on 403', async () => {
    const calls = mk([403]);
    const auth = { token: async () => 'old', refresh: vi.fn(async () => 'new') };
    await expect(z.listAccounts(auth)).rejects.toMatchObject({ code: 'forbidden' });
    expect(auth.refresh).not.toHaveBeenCalled(); expect(calls).toHaveLength(1);
  });
});

describe('response parsing', () => {
  it('parses a post with the documented fields', () => {
    expect(z.parsePost({ post: { status: 'failed', platforms: [{ status: 'failed', errorMessage: 'bad video', platformPostUrl: undefined }] } }))
      .toEqual({ status: 'failed', url: undefined, error: 'bad video' });
    expect(z.parsePost({ status: 'published', platforms: [{ platformPostUrl: 'https://t/1' }] }).url).toBe('https://t/1');
  });
  it('parses accounts', () => {
    expect(z.parseAccounts({ accounts: [{ _id: 'a1', platform: 'TikTok', username: 'gift', needsReconnection: true }] }))
      .toEqual([{ id: 'a1', platform: 'tiktok', handle: 'gift', needsReconnection: true }]);
  });
});

describe('models', () => {
  it('validate without keyId and enforce required token fields', async () => {
    const id = new (await import('mongoose')).Types.ObjectId();
    expect(new models.SocialAccount({ userId: id, connectionId: id, externalId: 'x', platform: 'tiktok', label: 'Gift' }).validateSync()).toBeUndefined();
    expect(new models.ZernioConnection({ userId: id }).validateSync()?.errors).toHaveProperty('accessEnc');
    expect(new models.OAuthState({ state: 's', verifierEnc: 'v', userId: id, expiresAt: new Date() }).validateSync()).toBeUndefined();
    expect(new models.OAuthState({ userId: id }).validateSync()?.errors).toHaveProperty('state');
  });
});

describe('help copy', () => {
  it('says Rello is free and a Zernio account is needed, and mentions no API-key pasting', () => {
    expect(HELP_PAGES.zernio).toMatch(/Rello is free/);
    expect(HELP_PAGES.zernio).toMatch(/your own Zernio account/);
    expect(HELP_PAGES.zernio).not.toMatch(/API Keys|paste the key/i);
  });
});

describe('platform rules', async () => {
  const { checkPost, specificData } = await import('../src/services/platformRules.js');
  const t = (p: string, images: number, videos: number, chars = 10) => checkPost(p, { images, videos, chars });
  it('text-only posts', () => {
    expect(t('twitter', 0, 0).ok).toBe(true);
    expect(t('threads', 0, 0).ok).toBe(true);
    expect(t('youtube', 0, 0).ok).toBe(false);
    expect(t('instagram', 0, 0).ok).toBe(false);
    expect(t('tiktok', 0, 0).ok).toBe(false);
    expect(t('twitter', 0, 0, 0).ok).toBe(false); // no text and no media
  });
  it('images and videos', () => {
    expect(t('youtube', 1, 0).ok).toBe(false);
    expect(t('youtube', 0, 1).ok).toBe(true);
    expect(t('tiktok', 5, 0).ok).toBe(true);
    expect(t('tiktok', 1, 1).problems.join()).toMatch(/cannot mix/);
    expect(t('instagram', 3, 0).ok).toBe(true);
    expect(t('instagram', 0, 2).ok).toBe(false);
    expect(t('googlebusiness', 0, 1).ok).toBe(false);
    expect(t('bluesky', 5, 0).ok).toBe(false);
  });
  it('character limits', () => {
    expect(t('threads', 0, 0, 501).ok).toBe(false);
    expect(t('telegram', 1, 0, 2000).ok).toBe(false);
    expect(t('telegram', 0, 0, 2000).ok).toBe(true);
    const x = t('twitter', 0, 0, 400);
    expect(x.ok).toBe(true); expect(x.warnings.length).toBe(1);
  });
  it('unknown platforms are left to Zernio', () => { expect(t('mastodon', 0, 1).ok).toBe(true); });
  it('builds required platform data', () => {
    expect(specificData('discord', { caption: 'x', images: 0, videos: 0, settings: { discordChannelId: '123' } })).toEqual({ channelId: '123' });
    expect(specificData('twitter', { caption: 'x', images: 0, videos: 0 })).toBeUndefined();
  });
  it('post body: text-only has no mediaItems; media keeps order and types', () => {
    const base = { caption: 'hi', accountId: 'a', platform: 'twitter' };
    const text = z.buildPostBody({ ...base, media: [] });
    expect(text.mediaItems).toBeUndefined(); expect(text.publishNow).toBe(true);
    const m = z.buildPostBody({ ...base, media: [{ type: 'image', url: 'https://a/1.jpg' }, { type: 'image', url: 'https://a/2.jpg' }], scheduledFor: '2027-01-01T10:00:00', timezone: 'Africa/Lagos' });
    expect(m.mediaItems.map((x: any) => x.type)).toEqual(['image', 'image']);
    expect(m.publishNow).toBeUndefined(); expect(m.timezone).toBe('Africa/Lagos');
  });
});

describe('platform options', async () => {
  const o = await import('../src/services/platformOptions.js');
  const video = { images: 0, videos: 1 }, photos = { images: 3, videos: 0 };
  it('offers the right toggles per media type', () => {
    const keys = (p: string, s: any) => o.optionsFor(p, s).map((x) => x.key);
    expect(keys('tiktok', video)).toEqual(['privacy', 'comment', 'duet', 'stitch', 'draft']);
    expect(keys('tiktok', photos)).toEqual(['privacy', 'comment', 'autoMusic', 'draft']);
    expect(keys('youtube', video)).toEqual(['visibility', 'kids']);
    expect(keys('instagram', video)).toEqual(['kind', 'shareToFeed']);
    expect(keys('instagram', photos)).toEqual([]);
    expect(keys('facebook', video)).toEqual(['kind']);
    expect(keys('twitter', video)).toEqual([]);
  });
  it('tiktok payload carries required privacy and consent only when consent was given', () => {
    const cfg = o.defaults('tiktok', video);
    const yes: any = o.buildSpecific('tiktok', cfg, { caption: 'c', shape: video, consent: true });
    expect(yes.tiktokSettings).toMatchObject({ privacy_level: 'PUBLIC_TO_EVERYONE', allow_comment: true, allow_duet: true, allow_stitch: true, content_preview_confirmed: true, express_consent_given: true, media_type: 'video' });
    const no: any = o.buildSpecific('tiktok', cfg, { caption: 'c', shape: video });
    expect(no.tiktokSettings.content_preview_confirmed).toBe(false);
  });
  it('tiktok photos get a description and optional auto music; video music needs a track and no draft', () => {
    const p: any = o.buildSpecific('tiktok', { ...o.defaults('tiktok', photos), autoMusic: true }, { caption: 'cap', shape: photos, consent: true });
    expect(p.tiktokSettings).toMatchObject({ media_type: 'photo', description: 'cap', auto_add_music: true });
    expect(p.tiktokSettings.allow_duet).toBeUndefined();
    const v: any = o.buildSpecific('tiktok', o.defaults('tiktok', video), { caption: '', shape: video, consent: true, music: { id: 'm1' } });
    expect(v.tiktokSettings.musicSoundInfo).toEqual({ musicSoundId: 'm1' });
    const d: any = o.buildSpecific('tiktok', { ...o.defaults('tiktok', video), draft: true }, { caption: '', shape: video, consent: true, music: { id: 'm1' } });
    expect(d.tiktokSettings.musicSoundInfo).toBeUndefined(); expect(d.tiktokSettings.draft).toBe(true);
  });
  it('uses the creator\'s own privacy levels when given', () => {
    const dyn = { privacy: [{ value: 'SELF_ONLY', label: 'Only me' }] };
    expect(o.defaults('tiktok', video, dyn).privacy).toBe('SELF_ONLY');
  });
  it('youtube title, instagram story and facebook reel', () => {
    expect(o.buildSpecific('youtube', { visibility: 'unlisted' }, { caption: 'Line one\nrest', shape: video })).toMatchObject({ title: 'Line one', visibility: 'unlisted', madeForKids: false });
    expect(o.buildSpecific('youtube', { title: 'Mine' }, { caption: 'x', shape: video })).toMatchObject({ title: 'Mine' });
    expect(o.buildSpecific('instagram', { kind: 'story' }, { caption: '', shape: video })).toEqual({ contentType: 'story' });
    expect(o.buildSpecific('facebook', { kind: 'reel' }, { caption: '', shape: video })).toEqual({ contentType: 'reel' });
    expect(o.buildSpecific('facebook', { kind: 'feed' }, { caption: '', shape: video })).toBeUndefined();
  });
  it('parses tiktok creator info and music', async () => {
    const zz = await import('../src/providers/zernio.js');
    expect(zz.parseCreatorInfo({ privacyLevels: [{ value: 'SELF_ONLY', label: 'Only me' }], creator: { nickname: 'n' } }).privacy).toEqual([{ value: 'SELF_ONLY', label: 'Only me' }]);
    expect(zz.parseMusic({ tracks: [{ id: 'a', clip: { id: 'c1' }, title: 'Song' }, { title: 'no id' }] })).toEqual([{ id: 'c1', title: 'Song' }]);
  });
});

describe('scheduler calendar', async () => {
  const t = await import('../src/util/time.js');
  const now = { y: 2026, m: 12, d: 9, h: 14, min: 32 };
  it('offers only future years, months, days', () => {
    expect(t.yearsAvailable(now)).toEqual([2026, 2027]);
    expect(t.monthsAvailable(2026, now)).toEqual([12]);
    expect(t.monthsAvailable(2027, now)).toHaveLength(12);
    expect(t.daysAvailable(2026, 12, now)[0]).toBe(9);
    expect(t.daysAvailable(2027, 2, now)).toHaveLength(28);
    expect(t.daysAvailable(2028, 2, { ...now, y: 2027 })).toHaveLength(29);
  });
  it('limits hours and minutes on today only', () => {
    expect(t.hoursAvailable(2026, 12, 9, now)[0]).toBe(14);
    expect(t.hoursAvailable(2026, 12, 10, now)).toHaveLength(24);
    expect(t.minutesAvailable(2026, 12, 9, 14, now)[0]).toBe(35);
    expect(t.minutesAvailable(2026, 12, 9, 15, now)[0]).toBe(0);
  });
  it('converts 12h to 24h and formats both clocks', () => {
    expect(t.to24(12, false)).toBe(0); expect(t.to24(12, true)).toBe(12); expect(t.to24(3, true)).toBe(15); expect(t.to24(9, false)).toBe(9);
    expect(t.localString(2026, 12, 9, 7, 5)).toBe('2026-12-09T07:05:00');
    expect(t.formatLocal(2026, 12, 25, 18, 30, '12')).toBe('25 December 2026, 6:30 PM');
    expect(t.formatLocal(2026, 12, 25, 0, 0, '24')).toBe('25 December 2026, 00:00');
  });
  it('reads the wall clock in a timezone', () => {
    const n = t.nowIn('Africa/Lagos', new Date('2026-12-09T23:30:00Z'));
    expect(n).toMatchObject({ y: 2026, m: 12, d: 10, h: 0, min: 30 });
  });
});

describe('account names', async () => {
  const { accountName } = await import('../src/bot/context.js');
  it('uses the username, not a nickname', () => {
    expect(accountName({ platform: 'tiktok', handle: 'user1', label: 'Gift' })).toBe('TikTok – user1');
    expect(accountName({ platform: 'instagram', handle: '@userx', label: 'x' })).toBe('Instagram – userx');
    expect(accountName({ platform: 'twitter', label: 'old nickname' })).toBe('X – old nickname');
  });
});
