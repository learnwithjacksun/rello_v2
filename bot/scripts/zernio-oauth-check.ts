/**
 * Live check of what an OAuth token can do. Needs a registered client and YOUR Zernio account.
 * Stop the bot first (this listens on the callback port). Run: npm run zernio:check
 * It creates a DRAFT post and deletes it again; nothing is published. Tokens are never printed.
 */
import http from 'node:http';
import { env } from '../src/config/env.js';
import { buildAuthorizeUrl, challengeFor, exchangeCode, newState, newVerifier, revokeRefreshToken, verifyAccessToken } from '../src/providers/zernioOAuth.js';
import { createPost, deletePost, listAccounts, staticAuth, ZernioError } from '../src/providers/zernio.js';

if (!env.ZERNIO_OAUTH_CLIENT_ID || !env.ZERNIO_OAUTH_CLIENT_SECRET) { console.error('Run npm run zernio:register first.'); process.exit(1); }
const verifier = newVerifier(), state = newState();
// the check uses the loopback redirect registered alongside the production one
const redirect = `http://localhost:${env.PORT}/oauth/zernio/callback`;
const url = buildAuthorizeUrl({ state, challenge: challengeFor(verifier), redirect });
console.log('\nOpen this URL, sign in to Zernio and tap Allow:\n\n' + url + '\n');

const code: string = await new Promise((resolve, reject) => {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://localhost');
    if (u.pathname !== '/oauth/zernio/callback') { res.writeHead(404).end(); return; }
    res.end('Done. Return to the terminal.');
    srv.close();
    if (u.searchParams.get('state') !== state) return reject(new Error('state mismatch'));
    if (u.searchParams.get('iss') !== 'https://zernio.com') return reject(new Error('bad issuer'));
    const c = u.searchParams.get('code');
    c ? resolve(c) : reject(new Error('no code: ' + u.searchParams.get('error')));
  }).listen(env.PORT);
  setTimeout(() => reject(new Error('timed out waiting for authorization')), 5 * 60_000);
});

const results: [string, string][] = [];
const probe = async (name: string, fn: () => Promise<unknown>) => {
  try { const r = await fn(); results.push([name, 'OK' + (r ? ' ' + String(r) : '')]); return r; }
  catch (e) { results.push([name, `FAILED (${e instanceof ZernioError ? e.code + ' ' + e.status : String(e).slice(0, 80)})`]); }
};

const tokens = await exchangeCode(code, verifier, redirect);
results.push(['token exchange', `OK scope="${tokens.scope}"`]);
const auth = staticAuth(tokens.accessToken);
const base = env.ZERNIO_API_BASE_URL, H = { Authorization: `Bearer ${tokens.accessToken}`, 'content-type': 'application/json' };

await probe('auth/verify', async () => `workspace ${(await verifyAccessToken(tokens.accessToken)).workspaceId ?? '?'}`);
const accounts = (await probe('GET /accounts', async () => { const a = await listAccounts(auth); (globalThis as any).__a = a; return `${a.length} account(s)`; })) && (globalThis as any).__a;
const acc = accounts?.[0];
if (acc) {
  const when = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 19);
  const { buildSpecific, defaults } = await import('../src/services/platformOptions.js');
  const scenarios: [string, { type: 'image' | 'video'; url: string }[], number, number][] = [
    ['video', [{ type: 'video', url: 'https://res.cloudinary.com/demo/video/upload/dog.mp4' }], 0, 1],
    ['image', [{ type: 'image', url: 'https://res.cloudinary.com/demo/image/upload/sample.jpg' }], 1, 0],
    ['text only', [], 0, 0],
  ];
  for (const [name, media, images, videos] of scenarios) {
    // scheduled 30 days out (never published), then deleted
    await probe(`${acc.platform}: ${name} post + DELETE`, async () => {
      const r = await createPost(auth, { caption: 'Rello check (scheduled, deleted right away)', media, accountId: acc.id, platform: acc.platform, platformSpecificData: buildSpecific(acc.platform, defaults(acc.platform, { images, videos }), { caption: 'Rello check', shape: { images, videos }, consent: true }), scheduledFor: when, timezone: 'UTC' });
      await deletePost(auth, r.id);
      return 'created then deleted';
    });
  }
} else results.push(['POST /posts', 'SKIPPED (no connected social account in that workspace)']);
let profileId = '';
await probe('GET /profiles', async () => {
  const r = await fetch(`${base}/profiles`, { headers: H });
  if (!r.ok) throw new Error(String(r.status));
  const j: any = await r.json(); const p = (j.profiles ?? j.data ?? j)[0]; profileId = p?._id ?? p?.id ?? ''; return profileId ? 'has a profile' : 'no profile';
});
await probe('GET /connect/tiktok (start account connection)', async () => {
  const r = await fetch(`${base}/connect/tiktok?profileId=${profileId}`, { headers: H });
  if (!r.ok) throw new Error(String(r.status));
  return 'allowed (URL generated, nothing connected)';
});

console.log('\nResults');
for (const [k, v] of results) console.log(' ', k.padEnd(48), v);
await revokeRefreshToken(tokens.refreshToken);
console.log('\nAuthorization revoked again. Done.');
process.exit(0);
