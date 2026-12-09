/**
 * One-time: registers Rello as an OAuth client with Zernio (RFC 7591 dynamic registration, no dashboard).
 * Run: npm run zernio:register -- --yes
 * Writes ZERNIO_OAUTH_CLIENT_ID / ZERNIO_OAUTH_CLIENT_SECRET into bot/.env. The secret is shown by Zernio only
 * once, so it is written straight to the file and never printed. Copy both values into Render's environment too.
 */
import fs from 'node:fs';
import { env } from '../src/config/env.js';
import { SCOPES } from '../src/providers/zernioOAuth.js';

if (!process.argv.includes('--yes')) { console.error('This creates a client at Zernio. Re-run with --yes to confirm.'); process.exit(1); }
if (env.ZERNIO_OAUTH_CLIENT_ID && !process.argv.includes('--force')) { console.error('ZERNIO_OAUTH_CLIENT_ID is already set. Use --force to register a new client.'); process.exit(1); }
if (!env.PUBLIC_URL) { console.error('Set PUBLIC_URL in .env first (the callback must be https).'); process.exit(1); }

const redirect_uris = [`${env.PUBLIC_URL}/oauth/zernio/callback`, `http://localhost:${env.PORT}/oauth/zernio/callback`];
const res = await fetch('https://zernio.com/api/oauth/register', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'Rello', redirect_uris, token_endpoint_auth_method: 'client_secret_post', grant_types: ['authorization_code', 'refresh_token'], scope: SCOPES }),
});
const j: any = await res.json().catch(() => ({}));
if (!res.ok || !j.client_id || !j.client_secret) { console.error('Registration failed:', res.status, JSON.stringify({ error: j.error, description: j.error_description })); process.exit(1); }

let envTxt = fs.readFileSync('.env', 'utf8');
const set = (k: string, v: string) => { envTxt = new RegExp(`^${k}=.*$`, 'm').test(envTxt) ? envTxt.replace(new RegExp(`^${k}=.*$`, 'm'), `${k}=${v}`) : envTxt.trimEnd() + `\n${k}=${v}\n`; };
set('ZERNIO_OAUTH_CLIENT_ID', j.client_id);
set('ZERNIO_OAUTH_CLIENT_SECRET', j.client_secret);
fs.writeFileSync('.env', envTxt);
console.log('Registered. client_id:', j.client_id);
console.log('redirect URIs:', redirect_uris.join(', '));
console.log('Secret saved to .env (not printed). Add both ZERNIO_OAUTH_* values to Render.');
