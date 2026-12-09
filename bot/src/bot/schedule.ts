import { InlineKeyboard } from 'grammy';
import type { UserDoc } from '../db/models/index.js';
import {
  MONTHS, daysAvailable, formatLocal, hoursAvailable, localString, minutesAvailable, monthsAvailable, nowIn, to24, validTz, yearsAvailable, zonedToUtc,
} from '../util/time.js';
import { esc, setState, type Ctx } from './context.js';

/** Step-by-step scheduler: year, month, day, 12/24-hour clock, (AM/PM), hour, minute. Past times are never offered. */
interface Sched { y?: number; m?: number; d?: number; f?: '12' | '24'; pm?: boolean; h?: number }
type Done = (ctx: Ctx, u: UserDoc, d: any) => Promise<unknown>;

const tzOf = (u: UserDoc) => (validTz(u.timezone ?? 'UTC') ? (u.timezone ?? 'UTC') : 'UTC');

function grid(kb: InlineKeyboard, items: { label: string; data: string }[], perRow: number) {
  items.forEach((it, i) => { kb.text(it.label, it.data); if ((i + 1) % perRow === 0) kb.row(); });
  if (items.length % perRow) kb.row();
}

async function show(ctx: Ctx, text: string, kb: InlineKeyboard, edit: boolean) {
  kb.text('Cancel', 'x');
  const opts = { parse_mode: 'HTML' as const, reply_markup: kb };
  if (edit) await ctx.editMessageText(text, opts).catch(() => ctx.reply(text, opts));
  else await ctx.reply(text, opts);
}

export async function startSchedule(ctx: Ctx, u: UserDoc, d: any, edit = false) {
  await setState(u, 'pub_sched', { ...d, sched: {} });
  const now = nowIn(tzOf(u));
  const kb = new InlineKeyboard();
  grid(kb, yearsAvailable(now).map((y) => ({ label: String(y), data: `sy:${y}` })), 2);
  await show(ctx, `Schedule: pick the <b>year</b>\nYour timezone: ${esc(tzOf(u))} (change with /timezone)`, kb, edit);
}

export async function schedStep(ctx: Ctx, u: UserDoc, kind: string, val: string, done: Done) {
  if (u.state?.step !== 'pub_sched') return ctx.answerCallbackQuery({ text: 'Session expired. Use /schedule' });
  const d: any = u.state?.data ?? {};
  const s: Sched = { ...(d.sched ?? {}) };
  const tz = tzOf(u);
  const now = nowIn(tz);
  const n = Number(val);
  const save = async () => { d.sched = s; await setState(u, 'pub_sched', d); };
  const kb = new InlineKeyboard();

  if (kind === 'sy') {
    if (!yearsAvailable(now).includes(n)) return;
    s.y = n; await save();
    grid(kb, monthsAvailable(n, now).map((m) => ({ label: MONTHS[m - 1], data: `sm:${m}` })), 3);
    return show(ctx, `Schedule: ${s.y}\nPick the <b>month</b>`, kb, true);
  }
  if (kind === 'sm' && s.y) {
    if (!monthsAvailable(s.y, now).includes(n)) return;
    s.m = n; await save();
    grid(kb, daysAvailable(s.y, n, now).map((x) => ({ label: String(x), data: `sd:${x}` })), 7);
    return show(ctx, `Schedule: ${MONTHS[n - 1]} ${s.y}\nPick the <b>day</b>`, kb, true);
  }
  if (kind === 'sd' && s.y && s.m) {
    if (!daysAvailable(s.y, s.m, now).includes(n)) return;
    s.d = n; await save();
    kb.text('12-hour (AM/PM)', 'sf:12').text('24-hour', 'sf:24').row();
    return show(ctx, `Schedule: ${n} ${MONTHS[s.m - 1]} ${s.y}\nWhich <b>clock</b> do you want?`, kb, true);
  }
  if (kind === 'sf' && s.y && s.m && s.d) {
    s.f = val === '24' ? '24' : '12'; await save();
    if (s.f === '12') {
      kb.text('AM', 'sp:am').text('PM', 'sp:pm').row();
      return show(ctx, `Schedule: ${s.d} ${MONTHS[s.m - 1]} ${s.y}\n<b>AM or PM?</b>`, kb, true);
    }
    return showHours(ctx, s, now, kb);
  }
  if (kind === 'sp' && s.y && s.m && s.d && s.f === '12') {
    s.pm = val === 'pm'; await save();
    return showHours(ctx, s, now, kb);
  }
  if (kind === 'sh' && s.y && s.m && s.d && s.f) {
    s.h = n; await save();
    const h24 = s.f === '24' ? n : to24(n, !!s.pm);
    const mins = minutesAvailable(s.y, s.m, s.d, h24, now);
    if (!mins.length) return ctx.answerCallbackQuery({ text: 'No minutes left in that hour, pick another.' });
    grid(kb, mins.map((m) => ({ label: String(m).padStart(2, '0'), data: `si:${m}` })), 4);
    return show(ctx, `Schedule: ${s.d} ${MONTHS[s.m - 1]} ${s.y}, hour ${s.f === '24' ? String(n).padStart(2, '0') : n + (s.pm ? ' PM' : ' AM')}\nPick the <b>minute</b>`, kb, true);
  }
  if (kind === 'si' && s.y && s.m && s.d && s.f && s.h !== undefined) {
    const h24 = s.f === '24' ? s.h : to24(s.h, !!s.pm);
    const local = localString(s.y, s.m, s.d, h24, n);
    const when = zonedToUtc(local, tz);
    if (isNaN(+when) || +when < Date.now() + 60_000) {
      await ctx.answerCallbackQuery({ text: 'That time has passed. Pick again.' });
      return startSchedule(ctx, u, { ...d, sched: undefined }, true);
    }
    const next = { ...d, sched: undefined, local, whenIso: when.toISOString(), whenLabel: `${formatLocal(s.y, s.m, s.d, h24, n, s.f)} (${tz})` };
    await setState(u, 'pub_confirm', next);
    await ctx.editMessageText(`Scheduled for ${next.whenLabel}`).catch(() => {});
    return done(ctx, u, next);
  }
}

function showHours(ctx: Ctx, s: Sched, now: ReturnType<typeof nowIn>, kb: InlineKeyboard) {
  const avail = hoursAvailable(s.y!, s.m!, s.d!, now);
  let items: { label: string; data: string }[];
  if (s.f === '24') items = avail.map((h) => ({ label: String(h).padStart(2, '0'), data: `sh:${h}` }));
  else items = Array.from({ length: 12 }, (_, i) => i + 1).filter((h) => avail.includes(to24(h, !!s.pm))).map((h) => ({ label: String(h), data: `sh:${h}` }));
  if (!items.length) { kb.text('Pick another day', 'sy:' + s.y); return show(ctx, 'Nothing is left to schedule on that day. Pick another day.', kb, true); }
  grid(kb, items, 6);
  return show(ctx, `Schedule: ${s.d} ${MONTHS[s.m! - 1]} ${s.y}${s.f === '12' ? (s.pm ? ' PM' : ' AM') : ''}\nPick the <b>hour</b>`, kb, true);
}
