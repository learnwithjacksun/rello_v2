/**
 * Live smoke test: calls every provider function the bot relies on and checks the fields it reads.
 * Run:  npx tsx --env-file=.env scripts/smoke.ts [tiktok|youtube|instagram|twitter|infra]
 * Uses OMKAR_SHARED_API_KEY (about 4 Omkar requests per platform). Never prints secrets.
 */
import mongoose from 'mongoose';
import { env } from '../src/config/env.js';
import { firstReachable } from '../src/bot/media.js';
import { getProfile, getUserVideos, resolveMedia, searchVideos, type ResolveHint, type VideoItem } from '../src/providers/omkar.js';
import type { Platform } from '../src/util/urls.js';

const key = env.OMKAR_SHARED_API_KEY;
const only = process.argv[2];
const results: { name: string; status: 'PASS' | 'WARN' | 'FAIL'; note: string }[] = [];

async function check(name: string, fn: () => Promise<string | void>) {
  try {
    const note = (await fn()) ?? '';
    const warn = note.startsWith('WARN');
    results.push({ name, status: warn ? 'WARN' : 'PASS', note: note.replace(/^WARN:? ?/, '') });
  } catch (e) {
    results.push({ name, status: 'FAIL', note: String((e as Error).message).slice(0, 160) });
  }
}

function auditItems(items: VideoItem[]): string {
  if (!items.length) throw new Error('no items returned');
  const missing: string[] = [];
  for (const f of ['id', 'url', 'title', 'thumb', 'views', 'likes', 'author'] as const) {
    const n = items.filter((i) => i[f] === undefined || i[f] === '' || i[f] === '(no caption)').length;
    if (n === items.length) missing.push(f);
  }
  const hard = missing.filter((f) => ['id', 'url', 'title'].includes(f));
  if (hard.length) throw new Error(`required fields never populated: ${hard.join(', ')}`);
  return `${items.length} items` + (missing.length ? `. WARN never populated: ${missing.join(', ')}` : '');
}

/** Resolve a download link, then confirm the file is actually reachable. */
async function auditDownload(p: Platform, url: string, hint: ResolveHint = {}) {
  const m = await resolveMedia(p, url, key, hint);
  if (!/^https?:\/\//.test(m.url)) throw new Error('resolved url is not http(s)');
  // Same path as the bot: plain GET on each candidate link, no spoofed headers.
  const good = await firstReachable(m);
  if (!good) throw new Error(`no candidate link reachable (${1 + (m.alts?.length ?? 0)} tried, source refused)`);
  const r = await fetch(good); await r.body?.cancel();
  const type = r.headers.get('content-type') ?? '';
  if (!/video|octet|mp4/.test(type)) throw new Error(`file URL content-type is "${type}", not a video`);
  return `reachable (${r.status}, ${type})${m.quality ? ' ' + m.quality : ''}`;
}

const SUITES: Record<string, () => Promise<void>> = {
  async tiktok() {
    let first: VideoItem | undefined;
    await check('tiktok profile', async () => {
      const p = await getProfile('tiktok', 'tiktok', key);
      if (p.followers === undefined) throw new Error('followers missing');
      return `${p.followers} followers`;
    });
    await check('tiktok user videos', async () => {
      const r = await getUserVideos('tiktok', 'tiktok', key);
      first = r.items.find((i) => /\/video\//.test(i.url)) ?? r.items[0];
      return auditItems(r.items);
    });
    await check('tiktok search', async () => auditItems((await searchVideos('tiktok', 'nasa', key)).items));
    await check('tiktok download', async () => {
      if (!first) throw new Error('no video to resolve');
      if (!/\/video\//.test(first.url)) return 'WARN: only photo posts available to test';
      return auditDownload('tiktok', first.url);
    });
  },
  async instagram() {
    let first: VideoItem | undefined;
    await check('instagram profile', async () => {
      const p = await getProfile('instagram', 'instagram', key);
      if (p.followers === undefined) throw new Error('followers missing');
      return `${p.followers} followers`;
    });
    await check('instagram reels', async () => { const r = await getUserVideos('instagram', 'instagram', key); first = r.items[0]; return auditItems(r.items); });
    await check('instagram search', async () => auditItems((await searchVideos('instagram', 'cats', key)).items));
    let reels: VideoItem[] = [];
    await check('instagram reels (video links)', async () => { reels = (await getUserVideos('instagram', 'natgeo', key)).items; const n = reels.filter((r) => r.mediaUrl).length; if (!n) throw new Error('no reel carried a video link'); return `${n}/${reels.length} carry a direct link`; });
    await check('instagram download from list item (no details call)', async () => { const it = reels.find((r) => r.mediaUrl); if (!it) throw new Error('no reel'); return auditDownload('instagram', it.url, { mediaUrl: it.mediaUrl, author: it.author }); });
    await check('instagram download by pasted link (rate-limit fallback)', async () => { const it = reels.find((r) => r.mediaUrl); if (!it) throw new Error('no reel'); return auditDownload('instagram', it.url, { author: it.author }); });
  },
  async youtube() {
    let first: VideoItem | undefined;
    await check('youtube channel', async () => {
      const p = await getProfile('youtube', '@NASA', key);
      if (p.followers === undefined) throw new Error('subscribers missing');
      return `${p.followers} subscribers`;
    });
    await check('youtube channel videos', async () => auditItems((await getUserVideos('youtube', '@NASA', key)).items));
    await check('youtube search', async () => { const r = await searchVideos('youtube', 'nasa', key); first = r.items[0]; return auditItems(r.items); });
    await check('youtube download', async () => { if (!first) throw new Error('no video to resolve'); return auditDownload('youtube', first.url); });
  },
  async twitter() {
    let first: VideoItem | undefined;
    await check('twitter profile', async () => {
      const p = await getProfile('twitter', 'elonmusk', key);
      if (p.followers === undefined) throw new Error('followers missing');
      return `${p.followers} followers`;
    });
    await check('twitter user tweets', async () => { const r = await getUserVideos('twitter', 'NASA', key); first = r.items[0]; return auditItems(r.items); });
    await check('x search = username lookup', async () => {
      const p = await getProfile('twitter', 'NASA', key);
      const v = await getUserVideos('twitter', 'NASA', key);
      return `${p.followers} followers, ${v.items.length} tweets, ${v.items.filter((i) => i.isVideo).length} with video, ${v.items.filter((i) => i.isVideo === false).length} without`;
    });
    await check('twitter download', async () => {
      const vids = (await getUserVideos('twitter', 'NASA', key)).items.filter((i) => i.isVideo);
      first = vids[0] ?? first;
      if (!first) throw new Error('no tweet to resolve');
      try { return await auditDownload('twitter', first.url, { mediaUrl: first.mediaUrl }); }
      catch (e) { if (/no video/i.test(String((e as Error).message))) return 'WARN: top tweet had no video; message is friendly, video path untested'; throw e; }
    });
  },
  async infra() {
    await check('mongo connect', async () => { await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 }); await mongoose.disconnect(); });
    await check('telegram token (getMe)', async () => {
      const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`); const j: any = await r.json();
      if (!j.ok) throw new Error(j.description); return `@${j.result.username}`;
    });
    await check('cloudinary ping', async () => {
      const { v2 } = await import('cloudinary');
      v2.config({ cloud_name: env.CLOUDINARY_CLOUD_NAME, api_key: env.CLOUDINARY_API_KEY, api_secret: env.CLOUDINARY_API_SECRET });
      await v2.api.ping();
    });
    await check('brevo account', async () => {
      const r = await fetch('https://api.brevo.com/v3/account', { headers: { 'api-key': env.BREVO_API_KEY } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const senders: any = await (await fetch('https://api.brevo.com/v3/senders', { headers: { 'api-key': env.BREVO_API_KEY } })).json();
      const ok = (senders.senders ?? []).some((s: any) => s.email?.toLowerCase() === env.BREVO_SENDER_EMAIL.toLowerCase() && s.active);
      return ok ? 'key valid, sender verified' : 'WARN: key valid but BREVO_SENDER_EMAIL is not an active verified sender (OTP emails will be rejected)';
    });
  },
};

if (!key && only !== 'infra') { console.error('OMKAR_SHARED_API_KEY is empty'); process.exit(1); }
for (const [name, run] of Object.entries(SUITES)) if (!only || only === name) await run();

for (const r of results) console.log(`${r.status.padEnd(4)}  ${r.name.padEnd(38)} ${r.note}`);
const bad = results.filter((r) => r.status === 'FAIL').length;
console.log(`\n${results.length - bad}/${results.length} ok, ${results.filter((r) => r.status === 'WARN').length} warnings`);
process.exit(bad ? 1 : 0);
