/** Applies the public + per-admin command menus to Telegram right now (the bot does this itself on startup). */
import { Bot } from 'grammy';
import { env, adminIds } from '../src/config/env.js';
import { adminList, publicList } from '../src/bot/commands.js';

const bot = new Bot(env.TELEGRAM_BOT_TOKEN);
await bot.api.setMyCommands(publicList());
console.log('public menu set:', publicList().length, 'commands');
for (const id of adminIds) {
  const scope = { type: 'chat' as const, chat_id: Number(id) };
  try {
    await bot.api.setMyCommands(adminList(), { scope });
    const got = await bot.api.getMyCommands({ scope });
    console.log(`admin ${id}: menu has ${got.length} commands; admin ones:`, got.filter((c) => c.command.startsWith('admin')).map((c) => c.command).join(', '));
  } catch (e) { console.log(`admin ${id}: FAILED -`, String((e as Error).message)); }
}
