/** Sets the bot's About text and Description through the Bot API, then reads them back. */
import { readFileSync } from 'node:fs';
import { Bot } from 'grammy';
import { env } from '../src/config/env.js';

const txt = readFileSync(new URL('../assets/bot-description.txt', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const about = txt.match(/ABOUT[^\n]*\n([\s\S]*?)\n\nDESCRIPTION/)![1].trim();
const description = txt.match(/DESCRIPTION[^\n]*\n([\s\S]*)$/)![1].trim();

const bot = new Bot(env.TELEGRAM_BOT_TOKEN);
await bot.api.setMyShortDescription(about);
await bot.api.setMyDescription(description);
const [a, d] = await Promise.all([bot.api.getMyShortDescription(), bot.api.getMyDescription()]);
console.log('about      :', a.short_description.length, 'chars, matches:', a.short_description === about);
console.log('description:', d.description.length, 'chars, matches:', d.description === description);
