# Rello Telegram Bot

Node 20 + TypeScript + grammY + MongoDB.

## Run locally
1. `cp .env.example .env` and fill the values.
2. `npm install`
3. `npm run dev` (BOT_MODE=polling)

## Deploy on Render
- New Blueprint from the repo (root `render.yaml`, which sets rootDir=bot), or a Web Service with Root Directory `bot`. Build: `npm install --include=dev && npm run build`. Start: `npm start`.
- Set env vars, `BOT_MODE=webhook`, `PUBLIC_URL=https://<service>.onrender.com`.
- Keep-alive: paste `docs/keepalive.gs` into script.google.com, set the URL, add a 5-minute time trigger.

## Keys (BYOK)
- **Omkar**: each user sends `/setkey`. Optional shared key via `ALLOW_SHARED_OMKAR=true` (capped per user per month).
- **Zernio**: each user sends `/connect` with their own Zernio key, then names each account ("Gift"), shown as "TikTok – Gift". Add several keys to use several accounts.

## To verify with real keys
- Omkar paths (hosts follow https://<slug>.omkar.cloud; endpoint paths come from the Omkar MCP).
- Zernio response field names and `GET/DELETE /posts/:id` (see `src/providers/zernio.ts`).

## Smoke test (run before every deploy)
`npm run smoke` (all) or `npm run smoke -- tiktok|instagram|youtube|twitter|infra`.
Calls the real providers with your keys (about 4 Omkar requests per platform), checks every field the bot reads, and confirms download links are reachable. A WARN means a field is never populated; a FAIL means something will break in production.
Upstream "blocked, retry later" errors (TikTok search, Instagram rate limits) are not charged by Omkar; re-run after a few minutes.
