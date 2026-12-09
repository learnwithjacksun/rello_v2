import { describe, it, expect } from 'vitest';
process.env.TELEGRAM_BOT_TOKEN='1234567890:abc'; process.env.MONGODB_URI='mongodb://x/y';
process.env.ENCRYPTION_KEY='k'.repeat(32); process.env.DOWNLOAD_LINK_SECRET='s'.repeat(16);
const { detectUrl } = await import('../src/util/urls.js');
const { encrypt, decrypt, signToken, verifyToken } = await import('../src/util/crypto.js');
const { zonedToUtc } = await import('../src/bot/publish.js');

describe('urls', () => {
  it('detects posts and profiles', () => {
    expect(detectUrl('https://www.tiktok.com/@a/video/123')).toMatchObject({ kind: 'post', platform: 'tiktok' });
    expect(detectUrl('https://www.tiktok.com/@gift')).toMatchObject({ kind: 'profile', handle: 'gift' });
    expect(detectUrl('https://youtu.be/abc')).toMatchObject({ kind: 'post', platform: 'youtube' });
    expect(detectUrl('https://www.instagram.com/reel/XYZ/')).toMatchObject({ kind: 'post', platform: 'instagram' });
    expect(detectUrl('https://x.com/u/status/99')).toMatchObject({ kind: 'post', platform: 'twitter' });
    expect(detectUrl('hello')).toBeNull();
  });
});
describe('crypto', () => {
  it('round-trips and signs', () => {
    expect(decrypt(encrypt('secret'))).toBe('secret');
    expect(verifyToken<{url:string}>(signToken({ url: 'u' }, 60))?.url).toBe('u');
    expect(verifyToken(signToken({}, -1))).toBeNull();
  });
});
describe('tz', () => {
  it('converts Lagos (UTC+1) wall time', () => {
    expect(zonedToUtc('2026-12-25T18:30:00', 'Africa/Lagos').toISOString()).toBe('2026-12-25T17:30:00.000Z');
  });
});

describe('models validate the documents the bot creates', () => {
  it('pending OTP session with empty email is valid (the /start bug)', async () => {
    const { Otp } = await import('../src/db/models/index.js');
    expect(new Otp({ email: '', telegramId: '1', chatId: '1', expiresAt: new Date() }).validateSync()).toBeUndefined();
  });
});

describe('help pages are valid Telegram HTML', () => {
  it('fit the limit, balance tags, and escape & and <', async () => {
    const { HELP_PAGES } = await import('../src/bot/misc.js');
    for (const [name, text] of Object.entries(HELP_PAGES)) {
      expect(text.length, name).toBeLessThan(4096);
      expect(text.replace(/&amp;|&lt;|&gt;/g, '').includes('&'), `${name}: raw &`).toBe(false);
      expect(text.replace(/<\/?b>/g, '').includes('<'), `${name}: raw <`).toBe(false);
      expect((text.match(/<b>/g) ?? []).length, `${name}: tags`).toBe((text.match(/<\/b>/g) ?? []).length);
    }
  });
});

describe('PUBLIC_URL is normalised to an origin', () => {
  it('drops paths and trailing slashes', async () => {
    const { z } = await import('zod');
    // mirror of the transform in env.ts
    const t = (v: string) => { try { return new URL(v.trim()).origin; } catch { return v.trim(); } };
    expect(t('https://rello-v2.onrender.com/health')).toBe('https://rello-v2.onrender.com');
    expect(t('https://rello-v2.onrender.com/')).toBe('https://rello-v2.onrender.com');
    expect(z.string().parse('x')).toBe('x');
  });
});

describe('command menus', () => {
  it('admins get every public command plus the admin ones; public gets no admin commands', async () => {
    const { publicList, adminList } = await import('../src/bot/commands.js');
    const pub = publicList().map((c) => c.command), adm = adminList().map((c) => c.command);
    expect(pub.some((c) => c.startsWith('admin'))).toBe(false);
    for (const c of pub) expect(adm).toContain(c);
    expect(adm).toEqual(expect.arrayContaining(['admin', 'admin_stats', 'admin_users', 'admin_delete']));
    for (const c of adm) expect(c).toMatch(/^[a-z0-9_]{1,32}$/); // Telegram's rule
  });
});
