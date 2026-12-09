import { Bot } from 'grammy';
import { adminIds, env } from '../config/env.js';
import { adminList, publicList } from './commands.js';
import { log } from '../util/logger.js';
import { detectHandle, detectUrl, type Platform } from '../util/urls.js';
import { cmdConnect, refreshAccounts, askDisconnect, doDisconnect as doZernioDisconnect } from './zernioConnect.js';
import { authStateText, beginLink, cmdDisconnect, cmdSetKey, cmdStart, doDisconnect, unlinkedText } from './auth.js';
import { MENU_LABELS, clearState, me, requireUser, setState, type Ctx } from './context.js';
import {
  askProfilePlatform, askSearchPlatform, cmdProfile, cmdSearch, goPage, loadMore, runProfile, runSearch, runVideos,
} from './discovery.js';
import {
  cmdLibrary, deleteMedia, doImport, downloadFromResult, importFromDl, importFromResult, sendDownload, startDownload,
} from './media.js';
import {
  accountsNext, askTitle, cmdPublish, confirmPublish, confirmSummary, mediaNext, nextCard, pickMedia, pickMusic, publishStateText, setOption, showLibrary, showMusic, toggleAccount, toggleConsent, toggleMedia, when,
} from './publish.js';
import { schedStep } from './schedule.js';
import { handleUpload } from './upload.js';
import {
  askCancel, cmdAccounts, cmdDashboard, cmdHelp, helpTopic, sendTutorial, cmdQueue, cmdRecent, cmdTimezone, cmdWorkspaces, doCancel,
  cmdSettings, removeAccount, renameAccount, setTz,
} from './misc.js';
import { Cache } from '../db/models/index.js';
import { cmdAdmin, cmdAdminDelete, cmdAdminProbe, cmdAdminStats, cmdAdminUsers, confirmAdminDelete } from './admin.js';

const arg = (ctx: Ctx) => String((ctx.match as string) ?? '').trim();

export function createBot() {
  const bot = new Bot(env.TELEGRAM_BOT_TOKEN);

  bot.catch((e) => log.error({ err: String(e.error) }, 'bot error'));

  // ---- commands ----
  bot.command('start', cmdStart);
  bot.command('help', cmdHelp);
  bot.command('dashboard', cmdDashboard);
  bot.command('workspaces', cmdWorkspaces);
  bot.command('accounts', cmdAccounts);
  bot.command('search', (c) => cmdSearch(c, arg(c)));
  bot.command('profile', (c) => cmdProfile(c, arg(c), false));
  bot.command('videos', (c) => cmdProfile(c, arg(c), true));
  bot.command('download', async (c) => {
    const u = await requireUser(c); if (!u) return;
    const d = detectUrl(arg(c));
    if (d?.kind === 'post') return startDownload(c, u, d.platform, d.url);
    await setState(u, 'download_url'); await c.reply('Paste a TikTok, YouTube, Instagram or X post link.');
  });
  bot.command('import', async (c) => {
    const u = await requireUser(c); if (!u) return;
    const d = detectUrl(arg(c));
    if (d?.kind === 'post') return doImport(c, u, d.platform, d.url);
    await setState(u, 'import_url'); await c.reply('Paste the post link to import into your library.');
  });
  bot.command('library', (c) => cmdLibrary(c));
  bot.command('publish', (c) => cmdPublish(c, 'ask'));
  bot.command('schedule', (c) => cmdPublish(c, 'schedule'));
  bot.command('queue', cmdQueue);
  bot.command('recent', cmdRecent);
  bot.command('connect', cmdConnect);
  bot.command('setkey', cmdSetKey);
  bot.command('timezone', (c) => cmdTimezone(c, arg(c)));
  bot.command('settings', cmdSettings);
  bot.command('disconnect', cmdDisconnect);
  // Admin commands: not in the public menu; silently ignored for non-admins
  bot.command('admin', cmdAdmin);
  bot.command('admin_stats', cmdAdminStats);
  bot.command('admin_users', cmdAdminUsers);
  bot.command('admin_delete', (c) => cmdAdminDelete(c, arg(c)));
  bot.command('admin_probe', (c) => cmdAdminProbe(c, arg(c)));
  bot.command('cancel', async (c) => { const u = await me(c); if (u) await clearState(u); await c.reply('Cancelled.'); });

  // ---- inline button callbacks ----
  bot.on('callback_query:data', async (ctx) => {
    const data = ctx.callbackQuery.data;
    const [a, b, c2] = data.split(':');
    try {
      if (data === 'x') { await ctx.answerCallbackQuery({ text: 'Cancelled' }); await ctx.deleteMessage().catch(() => {}); const u = await me(ctx); if (u) await clearState(u); return; }
      if (data === 'begin') { await ctx.answerCallbackQuery(); const u0 = await me(ctx); return u0 ? cmdStart(ctx) : beginLink(ctx); }
      if (a === 'ht') { await ctx.answerCallbackQuery(); return sendTutorial(ctx, b === 'zernio' ? 'zernio' : 'omkar'); }
      if (a === 'hp') { await ctx.answerCallbackQuery(); return helpTopic(ctx, b); }
      if (a === 'adel') return confirmAdminDelete(ctx, b);
      if (data === 'disc:yes') { await ctx.answerCallbackQuery(); return doDisconnect(ctx); }
      const u = await me(ctx);
      if (!u) { await ctx.answerCallbackQuery({ text: 'Send /start first' }); return; }
      if (a !== 'dl' && a !== 'im' && a !== 'dd' && a !== 'di') await ctx.answerCallbackQuery().catch(() => {});

      switch (a) {
        case 'go':
          if (b === 'search') return cmdSearch(ctx, '');
          if (b === 'download') { await setState(u, 'download_url'); return ctx.reply('Paste a TikTok, YouTube, Instagram or X post link.'); }
          if (b === 'library') return cmdLibrary(ctx);
          if (b === 'publish') return cmdPublish(ctx, 'ask');
          if (b === 'accounts') return cmdAccounts(ctx);
          if (b === 'setkey') return cmdSetKey(ctx);
          if (b === 'connect') return cmdConnect(ctx);
          if (b === 'import') { await setState(u, 'import_url'); return ctx.reply('Paste the post link to import into your library.'); }
          if (b === 'schedule') return cmdPublish(ctx, 'schedule');
          if (b === 'queue') return cmdQueue(ctx);
          if (b === 'settings') return cmdSettings(ctx);
          if (b === 'timezone') return cmdTimezone(ctx, '');
          if (b === 'dashboard') return cmdDashboard(ctx);
          if (b === 'recent') return cmdRecent(ctx);
          if (b === 'disconnect') return cmdDisconnect(ctx);
          return cmdHelp(ctx);
        case 'zr': return refreshAccounts(ctx, u);
        case 'zd': return askDisconnect(ctx, u, b);
        case 'zy': return doZernioDisconnect(ctx, u, b);
        case 'sq': return runSearch(ctx, u, b as Platform, c2);
        case 'pf': { const c = await Cache.findById(c2); if (!c) return; const p = c.payload as any; return runProfile(ctx, u, b as Platform, p.handle, !!p.wantVideos); }
        case 'pv': { const c = await Cache.findById(c2); if (!c) return; return runVideos(ctx, u, b as Platform, (c.payload as any).handle); }
        case 'pg': return goPage(ctx, u, b, Number(c2));
        case 'mr': return loadMore(ctx, u, b);
        case 'dl': await ctx.answerCallbackQuery({ text: 'Preparing…' }); return downloadFromResult(ctx, u, b, Number(c2));
        case 'im': return importFromResult(ctx, u, b, Number(c2));
        case 'dd': return sendDownload(ctx, b);
        case 'di': return importFromDl(ctx, u, b);
        case 'lb': return cmdLibrary(ctx, Number(b), true);
        case 'md': return deleteMedia(ctx, u, b);
        case 'pb': return pickMedia(ctx, u, 'ask', b);
        case 'pp': return pickMedia(ctx, u, b as 'ask' | 'schedule', c2);
        case 'pl': return showLibrary(ctx, u);
        case 'po': return setOption(ctx, u, b, c2);
        case 'pk': return nextCard(ctx, u);
        case 'pcon': return toggleConsent(ctx, u);
        case 'pt': return askTitle(ctx, u);
        case 'pm': return showMusic(ctx, u);
        case 'pms': return pickMusic(ctx, u, b);
        case 'sy': case 'sm': case 'sd': case 'sf': case 'sp': case 'sh': case 'si': return schedStep(ctx, u, a, b, confirmSummary);
        case 'tm': return toggleMedia(ctx, u, b);
        case 'tn': return mediaNext(ctx, u);
        case 'ta': return toggleAccount(ctx, u, b);
        case 'pn': return accountsNext(ctx, u);
        case 'pw': return when(ctx, u, b as 'now' | 'sch');
        case 'pc': return confirmPublish(ctx, u);
        case 'ar': return renameAccount(ctx, u, b);
        case 'ad': return removeAccount(ctx, u, b);
        case 'ak': return cmdConnect(ctx);
        case 'cq': return askCancel(ctx, b);
        case 'cy': return doCancel(ctx, u, b);
      }
    } catch (e) {
      log.error({ err: String(e), data }, 'callback failed');
      await ctx.answerCallbackQuery({ text: 'Something went wrong' }).catch(() => {});
    }
  });

  // ---- free text: state machine, then smart routing ----
  // photos, videos and image/video files become library items
  bot.on(['message:photo', 'message:video', 'message:animation', 'message:document'], handleUpload);

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text;
    if (text.startsWith('/')) return;
    const u = await me(ctx);
    if (!u) { await unlinkedText(ctx, text); return; }

    // Bottom-menu buttons arrive as plain text; they always win over any half-finished step.
    if ((MENU_LABELS as readonly string[]).includes(text)) {
      await clearState(u);
      switch (text) {
        case 'Search': return cmdSearch(ctx, '');
        case 'Download': await setState(u, 'download_url'); return ctx.reply('Paste a TikTok, YouTube, Instagram or X post link.');
        case 'Library': return cmdLibrary(ctx);
        case 'Publish': return cmdPublish(ctx, 'ask');
        case 'Schedule': return cmdPublish(ctx, 'schedule');
        case 'Queue': return cmdQueue(ctx);
        case 'Accounts': return cmdAccounts(ctx);
        case 'Settings': return cmdSettings(ctx);
        default: return cmdHelp(ctx);
      }
    }

    const step = u.state?.step ?? '';
    if (step) {
      if (await authStateText(ctx, u, text)) return;
      if (await publishStateText(ctx, u, text)) return;
      if (step === 'tz') return setTz(ctx, u, text);
      if (step === 'search_q') { await clearState(u); return askSearchPlatform(ctx, u, text); }
      if (step === 'profile_h' || step === 'videos_h') {
        await clearState(u);
        const d = detectUrl(text);
        const handle = d?.kind === 'profile' ? d.handle : text.replace(/^@/, '').trim();
        if (d?.kind === 'profile') return runProfile(ctx, u, d.platform, d.handle, step === 'videos_h');
        return askProfilePlatform(ctx, u, handle, step === 'videos_h');
      }
      if (step === 'download_url' || step === 'import_url') {
        await clearState(u);
        const d = detectUrl(text);
        if (d?.kind !== 'post') return ctx.reply('That is not a supported post link.');
        return step === 'download_url' ? startDownload(ctx, u, d.platform, d.url) : doImport(ctx, u, d.platform, d.url);
      }
    }

    // Smart routing: links, @usernames, else treat as a search
    const d = detectUrl(text);
    if (d?.kind === 'post') return startDownload(ctx, u, d.platform, d.url);
    if (d?.kind === 'profile') return runProfile(ctx, u, d.platform, d.handle, false);
    const h = detectHandle(text);
    if (h) return askProfilePlatform(ctx, u, h, false);
    return askSearchPlatform(ctx, u, text);
  });

  return bot;
}

/** Everyone gets the public menu; each admin chat gets public + admin commands. */
export async function setCommands(bot: Bot) {
  await bot.api.setMyCommands(publicList());
  for (const id of adminIds) {
    // Fails with "chat not found" until that admin has messaged the bot once; /start retries (see syncAdminCommands).
    await bot.api.setMyCommands(adminList(), { scope: { type: 'chat', chat_id: Number(id) } })
      .catch((e) => log.warn({ admin: id, err: String(e) }, 'admin command menu not set yet'));
  }
}
