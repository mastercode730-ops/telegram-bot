import type { Update } from 'grammy/types';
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

export const createBotContext = (botId: number, token: string): BotContext => ({
  botId,
  api: token ? createApi(token) : null,
  info: null,
  download: (filePath) =>
    fetch(`https://api.telegram.org/file/bot${token}/${filePath}`, { signal: AbortSignal.timeout(60_000) }),
  error: token ? 'Connecting to Telegram…' : 'Bot token is not configured',
});

export interface StartBotOptions {
  botId: number;
  mode: 'polling' | 'webhook';
  publicUrl: string;
  webhookSecret: string;
  onConnected?: (info: { id: number; username: string; name: string }) => Promise<void> | void;
}

/** Connects one bot to Telegram and receives updates (long polling or webhook). Keeps retrying on failure. */
export function startBot(
  opts: StartBotOptions,
  bot: BotContext,
  handle: (u: Update) => Promise<void>,
  onReady: () => void,
) {
  const abort = new AbortController();
  const { signal } = abort;

  async function run() {
    if (!bot.api) return;
    while (!signal.aborted) {
      try {
        const me = await bot.api.getMe(signal as any);
        bot.info = { id: me.id, username: me.username!, name: me.first_name };
        await opts.onConnected?.(bot.info);
        if (opts.mode === 'webhook') {
          await bot.api.setWebhook(`${opts.publicUrl.replace(/\/$/, '')}/telegram/webhook/${opts.botId}`, {
            secret_token: opts.webhookSecret,
            allowed_updates: [...ALLOWED_UPDATES],
          });
        } else {
          await bot.api.deleteWebhook();
        }
        bot.error = null;
        console.log(`[Bot #${opts.botId}] Connected to @${me.username} (${opts.mode} mode)`);
        onReady();
        if (opts.mode === 'polling') await poll();
        return;
      } catch (err) {
        if (signal.aborted) return;
        bot.error = describeError(err);
        console.error(`[Bot #${opts.botId}] Telegram connection failed:`, bot.error);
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
            console.error(`[Bot #${opts.botId}] Update ${update.update_id} failed (attempt ${count}):`, describeError(err));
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
        console.error(`[Bot #${opts.botId}] Polling failed:`, bot.error);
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
