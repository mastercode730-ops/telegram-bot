import type { Update } from 'grammy/types';
import type { Config } from './config.js';
import { createApi, describeError, type BotContext } from './telegram.js';
import { ALLOWED_UPDATES } from './updates.js';

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });

export const createBotContext = (config: Config): BotContext => ({
  api: config.BOT_TOKEN ? createApi(config.BOT_TOKEN) : null,
  info: null,
  download: (filePath) =>
    fetch(`https://api.telegram.org/file/bot${config.BOT_TOKEN}/${filePath}`, { signal: AbortSignal.timeout(60_000) }),
  error: config.BOT_TOKEN ? 'Connecting to Telegram…' : 'BOT_TOKEN is not set in .env',
});

/** Connects to Telegram and receives updates (long polling or webhook). Keeps retrying on failure. */
export function startBot(config: Config, bot: BotContext, handle: (u: Update) => Promise<void>, onReady: () => void) {
  const abort = new AbortController();
  const { signal } = abort;

  async function run() {
    if (!bot.api) return;
    while (!signal.aborted) {
      try {
        const me = await bot.api.getMe(signal as any);
        bot.info = { id: me.id, username: me.username!, name: me.first_name };
        if (config.BOT_MODE === 'webhook') {
          await bot.api.setWebhook(`${config.PUBLIC_URL.replace(/\/$/, '')}/telegram/webhook`, {
            secret_token: config.WEBHOOK_SECRET,
            allowed_updates: [...ALLOWED_UPDATES],
          });
        } else {
          await bot.api.deleteWebhook();
        }
        bot.error = null;
        console.log(`Connected to @${me.username} (${config.BOT_MODE} mode)`);
        onReady();
        if (config.BOT_MODE === 'polling') await poll();
        return;
      } catch (err) {
        if (signal.aborted) return;
        bot.error = describeError(err);
        console.error('Telegram connection failed:', bot.error);
        await sleep(10_000, signal);
      }
    }
  }

  async function poll() {
    let offset = 0;
    const failures = new Map<number, number>();
    while (!signal.aborted) {
      try {
        const updates = await bot.api!.getUpdates(
          { offset, timeout: 30, allowed_updates: [...ALLOWED_UPDATES] },
          signal as any,
        );
        bot.error = null;
        for (const update of updates) {
          try {
            await handle(update);
          } catch (err) {
            const count = (failures.get(update.update_id) ?? 0) + 1;
            failures.set(update.update_id, count);
            console.error(`Update ${update.update_id} failed (attempt ${count}):`, describeError(err));
            if (count < 3) {
              await sleep(1000, signal);
              break;
            }
          }
          failures.delete(update.update_id);
          offset = update.update_id + 1;
        }
      } catch (err) {
        if (signal.aborted) return;
        bot.error = describeError(err);
        console.error('Polling failed:', bot.error);
        await sleep(5000, signal);
      }
    }
  }

  const done = run();
  return async () => {
    abort.abort();
    await done.catch(() => {});
  };
}
