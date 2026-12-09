import type { Api } from 'grammy';
import { Post, SocialAccount, User } from '../db/models/index.js';
import { getPost } from '../providers/zernio.js';
import { zernioAuthFor } from '../services/zernioAuth.js';
import { ZernioError } from '../providers/zernio.js';
import { accountName } from '../bot/context.js';
import { log } from '../util/logger.js';

/** Every minute: sync due/in-flight posts with Zernio and notify the user once. */
export function startPostPoller(api: Api) {
  let running = false;
  const tick = async () => {
    if (running) return; running = true;
    try {
      const soon = new Date(Date.now() + 5 * 60_000);
      const posts = await Post.find({
        status: { $in: ['scheduled', 'publishing'] }, externalPostId: { $exists: true },
        $or: [{ scheduledFor: { $exists: false } }, { scheduledFor: null }, { scheduledFor: { $lte: soon } }],
      }).limit(50);
      for (const p of posts) {
        try {
          const acc = await SocialAccount.findOne({ _id: p.accountId, userId: p.userId }); if (!acc) continue;
          const r = await getPost(await zernioAuthFor(acc, p.userId), p.externalPostId!);
          const s = r.status;
          const next = s === 'published' || s === 'partial' ? 'published' : s === 'failed' ? 'failed' : s === 'cancelled' ? 'cancelled' : null;
          if (!next) continue;
          p.status = next; p.postUrl = r.url ?? p.postUrl; p.error = r.error;
          if (!p.notified) {
            const u = await User.findById(p.userId);
            if (u?.chatId && next !== 'cancelled') await api.sendMessage(u.chatId,
              next === 'published' ? `Published to ${accountName(acc)}${p.postUrl ? `\n${p.postUrl}` : ''}` : `Failed on ${accountName(acc)}${r.error ? `: ${r.error}` : ''}`).catch(() => {});
            p.notified = true;
          }
          await p.save();
        } catch (e) { if (!(e instanceof ZernioError && e.code === 'reauth')) log.warn({ err: String(e), post: String(p._id) }, 'poll failed'); }
      }
    } finally { running = false; }
  };
  setInterval(tick, 60_000);
}
