import { randomBytes } from 'node:crypto';
import type { Update } from 'grammy/types';
import type { Config } from './config.js';
import { decryptToken, encryptToken } from './crypto.js';
import type { Db } from './db.js';
import { createBotContext, startBot } from './runtime.js';
import { createScheduler, type Scheduler } from './scheduler.js';
import type { BotContext } from './telegram.js';
import { createUpdateHandler } from './updates.js';
import { createWorker, type Worker } from './worker.js';

export interface BotRow {
  id: number;
  name: string;
  token_enc: string;
  tg_bot_id: number | null;
  username: string | null;
  first_name: string | null;
  mode: 'polling' | 'webhook';
  webhook_secret: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface ManagedBot {
  id: number;
  mode: 'polling' | 'webhook';
  webhookSecret: string;
  context: BotContext;
  worker: Worker;
  scheduler: Scheduler;
  handle: (u: Update) => Promise<void>;
  stop: () => Promise<void>;
}

/**
 * Manages any number of Telegram bot runtimes simultaneously.
 * Super Admins can add, pause, resume, rotate tokens, or soft-remove bots live without restarting the server.
 */
export function createBotManager(db: Db, config: Config) {
  const instances = new Map<number, ManagedBot>();

  /** Migrates an existing single-bot `.env` setup into the `bots` table and backfills legacy NULL `bot_id` rows. */
  async function ensureDefaultBot(): Promise<number | null> {
    let primary = await db.one<{ id: number }>('SELECT id FROM bots WHERE deleted_at IS NULL ORDER BY id ASC LIMIT 1');
    if (!primary && config.BOT_TOKEN) {
      const secret = config.WEBHOOK_SECRET || randomBytes(32).toString('hex');
      primary = await db.one<{ id: number }>(
        `INSERT INTO bots (name, token_enc, mode, webhook_secret, is_active)
         VALUES ($1, $2, $3, $4, true) RETURNING id`,
        ['Primary Bot', encryptToken(config.BOT_TOKEN, config.encryptionSecret), config.BOT_MODE, secret],
      );
    }
    if (!primary) return null;

    const pid = primary.id;
    // Backfill any pre-multi-bot data cleanly to the primary bot.
    await db.query('UPDATE groups SET bot_id = $1 WHERE bot_id IS NULL', [pid]);
    await db.query('UPDATE join_jobs SET bot_id = $1 WHERE bot_id IS NULL', [pid]);
    await db.query('UPDATE message_logs SET bot_id = $1 WHERE bot_id IS NULL', [pid]);
    await db.query('UPDATE chat_messages SET bot_id = $1 WHERE bot_id IS NULL', [pid]);
    await db.query('UPDATE scheduled_messages SET bot_id = $1 WHERE bot_id IS NULL', [pid]);
    await db.query('UPDATE telegram_updates SET bot_id = $1 WHERE bot_id = 0', [pid]);
    await db.query(
      `INSERT INTO member_bots (bot_id, telegram_id, reachability, started_at, updated_at)
       SELECT $1, m.telegram_id, m.reachability, m.started_at, m.updated_at FROM members m
       ON CONFLICT (bot_id, telegram_id) DO NOTHING`,
      [pid],
    );
    return pid;
  }

  async function startRow(row: BotRow): Promise<ManagedBot> {
    await stopBot(row.id);
    const token = decryptToken(row.token_enc, config.encryptionSecret);
    const context = createBotContext(row.id, token);
    if (row.tg_bot_id && row.username) {
      context.info = { id: Number(row.tg_bot_id), username: row.username, name: row.first_name ?? row.name };
    }
    const worker = createWorker(db, row.id, context);
    const scheduler = createScheduler(db, row.id, context);
    const handle = createUpdateHandler(db, row.id, context, worker, config.PRIVACY_TEXT);

    const stopRuntime = startBot(
      {
        botId: row.id,
        mode: row.mode,
        publicUrl: config.PUBLIC_URL,
        webhookSecret: row.webhook_secret,
        onConnected: async (info) => {
          await db.query(
            `UPDATE bots SET tg_bot_id = $2, username = $3, first_name = $4, updated_at = now() WHERE id = $1`,
            [row.id, info.id, info.username, info.name],
          );
        },
      },
      context,
      handle,
      () => {
        void worker.kick();
        void scheduler.kick();
      },
    );
    worker.start();
    void scheduler.start();

    const entry: ManagedBot = {
      id: row.id,
      mode: row.mode,
      webhookSecret: row.webhook_secret,
      context,
      worker,
      scheduler,
      handle,
      stop: async () => {
        await stopRuntime();
        await scheduler.stop();
        await worker.stop();
      },
    };
    instances.set(row.id, entry);
    return entry;
  }

  async function stopBot(botId: number) {
    const existing = instances.get(botId);
    if (!existing) return;
    instances.delete(botId);
    await existing.stop();
  }

  async function reloadBot(botId: number) {
    const row = await db.one<BotRow>('SELECT * FROM bots WHERE id = $1 AND deleted_at IS NULL', [botId]);
    if (!row || !row.is_active) {
      await stopBot(botId);
      return null;
    }
    return startRow(row);
  }

  async function startAll() {
    const rows = await db.query<BotRow>(
      'SELECT * FROM bots WHERE deleted_at IS NULL AND is_active = true ORDER BY id ASC',
    );
    for (const row of rows) {
      await startRow(row);
    }
  }

  async function stopAll() {
    const all = [...instances.values()];
    instances.clear();
    await Promise.all(all.map((b) => b.stop()));
  }

  /** Registers a fake in-memory bot context (used by automated tests). */
  function registerFake(
    botId: number,
    context: BotContext,
    opts: { mode?: 'polling' | 'webhook'; webhookSecret?: string } = {},
  ): ManagedBot {
    const worker = createWorker(db, botId, context);
    const scheduler = createScheduler(db, botId, context);
    const handle = createUpdateHandler(db, botId, context, worker, config.PRIVACY_TEXT);
    const entry: ManagedBot = {
      id: botId,
      mode: opts.mode ?? 'webhook',
      webhookSecret: opts.webhookSecret ?? config.WEBHOOK_SECRET,
      context,
      worker,
      scheduler,
      handle,
      stop: async () => {
        await scheduler.stop();
        await worker.stop();
      },
    };
    instances.set(botId, entry);
    return entry;
  }

  function get(botId: number): ManagedBot | undefined {
    return instances.get(botId);
  }

  function getPrimary(): ManagedBot | undefined {
    const first = [...instances.keys()].sort((a, b) => a - b)[0];
    return first !== undefined ? instances.get(first) : undefined;
  }

  function runtimeState(botId: number) {
    const inst = instances.get(botId);
    if (!inst) return { connected: false, bot: null, error: 'Bot is paused' as string | null };
    return {
      connected: Boolean(inst.context.info) && !inst.context.error,
      bot: inst.context.info,
      error: inst.context.error,
    };
  }

  function all() {
    return [...instances.values()];
  }

  return {
    ensureDefaultBot,
    startAll,
    stopAll,
    startRow,
    stopBot,
    reloadBot,
    registerFake,
    get,
    getPrimary,
    runtimeState,
    all,
  };
}

export type BotManager = ReturnType<typeof createBotManager>;
