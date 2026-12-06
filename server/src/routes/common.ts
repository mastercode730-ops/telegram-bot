import { z } from 'zod';
import type { BotManager } from '../botManager.js';
import type { Broadcaster } from '../broadcaster.js';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type { BotInfo } from '../telegram.js';
import type { TelegramUserManager } from '../telegramUserClient.js';

export interface Deps {
  config: Config;
  db: Db;
  bots: BotManager;
  broadcaster?: Broadcaster;
  tgUsers?: TelegramUserManager;
  /** Optional token verifier override for tests (defaults to live Telegram getMe). */
  verifyBotToken?: (token: string) => Promise<BotInfo>;
}

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export const idParam = z.object({ id: z.coerce.number().int() });

export function connectedBot(bots: BotManager, botId?: number | null) {
  const managed = botId ? bots.get(botId) : bots.getPrimary();
  if (!managed) {
    throw new ApiError(503, botId ? 'This Telegram bot is paused or not configured' : 'No active Telegram bot is connected yet');
  }
  const { context } = managed;
  if (!context.api || !context.info) {
    throw new ApiError(503, context.error ?? 'The Telegram bot is not connected yet');
  }
  return { botId: managed.id, api: context.api, info: context.info, download: context.download };
}

/** Builds a WHERE clause; each condition uses "?" for its single value (it may appear more than once). */
export function filters() {
  const clauses: string[] = [];
  const params: unknown[] = [];
  return {
    params,
    add(sql: string, value: unknown) {
      params.push(value);
      clauses.push(sql.replaceAll('?', `$${params.length}`));
    },
    where: () => (clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''),
  };
}

export const pageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};
