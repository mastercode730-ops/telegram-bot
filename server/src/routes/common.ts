import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type { BotContext } from '../telegram.js';

export interface Deps {
  config: Config;
  db: Db;
  bot: BotContext;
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

export function connectedBot(bot: BotContext) {
  if (!bot.api || !bot.info) throw new ApiError(503, bot.error ?? 'The Telegram bot is not connected yet');
  return { api: bot.api, info: bot.info };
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
