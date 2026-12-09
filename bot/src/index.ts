import express from 'express';
import mongoose from 'mongoose';
import { webhookCallback } from 'grammy';
import { env } from './config/env.js';
import { sha256 } from './util/crypto.js';
import { log } from './util/logger.js';
import { createBot, setCommands } from './bot/bot.js';
import { downloadRoute } from './bot/media.js';
import { oauthCallback, notifyReauth } from './bot/zernioConnect.js';
import { setReauthNotifier } from './services/zernioAuth.js';
import { SocialAccount } from './db/models/index.js';
import { startPostPoller } from './jobs/postPoller.js';

/** Retry with backoff instead of crashing, so a DNS/network blip at boot never takes the service down. */
async function connectMongo() {
  for (let attempt = 1; ; attempt++) {
    try {
      await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000 });
      log.info('mongo connected');
      return;
    } catch (e) {
      const wait = Math.min(30_000, 2_000 * attempt);
      log.error({ err: String(e), attempt, retryInMs: wait }, 'mongo connect failed');
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

// Telegram only allows [A-Za-z0-9_-] in the webhook secret. Hashing makes any configured secret valid.
const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET ? sha256(env.TELEGRAM_WEBHOOK_SECRET) : undefined;

async function main() {
  // Health endpoint first: Render sees the service alive while the DB connects.
  const app = express();
  app.get('/health', (_req, res) => res.json({ ok: true, db: mongoose.connection.readyState === 1, mode: env.BOT_MODE }));
  app.get('/', (_req, res) => res.send('Rello bot is running'));
  app.get('/dl/:token', downloadRoute);
  const server = app.listen(env.PORT, () => log.info(`listening on ${env.PORT}`));

  await connectMongo();
  // the old unique index (keyId, externalId) would collide for OAuth accounts that have no keyId
  await SocialAccount.syncIndexes().catch((e) => log.warn({ err: String(e) }, 'syncIndexes failed'));

  const bot = createBot();
  app.get('/oauth/zernio/callback', oauthCallback(bot.api));
  setReauthNotifier((userId) => notifyReauth(bot.api, userId));
  await bot.init();
  await setCommands(bot).catch((e) => log.warn({ err: String(e) }, 'setMyCommands failed'));

  if (env.BOT_MODE === 'webhook') {
    if (!env.PUBLIC_URL) throw new Error('PUBLIC_URL is required in webhook mode');
    app.use(express.json());
    app.post('/telegram/webhook', webhookCallback(bot, 'express', { secretToken: webhookSecret }));
    await bot.api.setWebhook(`${env.PUBLIC_URL}/telegram/webhook`, {
      secret_token: webhookSecret,
      allowed_updates: ['message', 'callback_query'],
    });
    log.info('webhook set');
  } else {
    await bot.api.deleteWebhook();
    bot.start({ onStart: () => log.info('polling started') });
  }

  startPostPoller(bot.api);
}

process.on('SIGTERM', () => process.exit(0));
main().catch((e) => { log.fatal({ err: String(e) }, 'startup failed'); process.exit(1); });
