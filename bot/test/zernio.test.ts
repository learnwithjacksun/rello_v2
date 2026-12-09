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
    expect(specificData('youtube', { caption: 'My title\nmore', images: 0, videos: 1 })).toMatchObject({ title: 'My title', visibility: 'public' });
    expect(specificData('tiktok', { caption: '', images: 0, videos: 1 })).toMatchObject({ allowDuet: true, allowStitch: true });
    expect(specificData('tiktok', { caption: '', images: 2, videos: 0 })).toMatchObject({ mediaType: 'photo' });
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
