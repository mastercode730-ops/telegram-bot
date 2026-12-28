import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().default(''),
  DATA_DIR: z.string().default('data/pgdata'),
  BOT_TOKEN: z.string().trim().default(''),
  BOT_MODE: z.enum(['polling', 'webhook']).default('polling'),
  PUBLIC_URL: z.string().default(''),
  TURN_URL: z.string().trim().default(''),
  TURN_SECRET: z.string().trim().default(''),
  WEBHOOK_SECRET: z.string().default(''),
  APP_SECRET: z.string().default(''),
  TG_API_ID: z.coerce.number().int().nonnegative().default(0),
  TG_API_HASH: z.string().trim().default(''),
  ADMIN_USERNAME: z.string().default('admin'),
  ADMIN_PASSWORD: z.string().default(''),
  COOKIE_SECURE: z.enum(['true', 'false', '']).default(''),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  SESSION_HOURS: z.coerce.number().int().min(1).max(24).default(8),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(720).default(120),
  PRIVACY_TEXT: z
    .string()
    .default(
      'We store your Telegram ID, name, username, language, bio (if shared with a join request), ' +
        'your group join history, and your private chat with this bot, including the messages and files you send it. ' +
        'Our admins can read this chat. To have your data deleted, contact a group admin.',
    ),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const c = schema.parse(env);
  if (c.BOT_TOKEN && c.BOT_MODE === 'webhook') {
    if (!c.PUBLIC_URL.startsWith('https://')) throw new Error('Webhook mode needs PUBLIC_URL starting with https://');
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(c.WEBHOOK_SECRET)) {
      throw new Error('Webhook mode needs WEBHOOK_SECRET (16-256 characters: A-Z a-z 0-9 _ -)');
    }
  }
  return {
    ...c,
    DATA_DIR: path.resolve(root, c.DATA_DIR),
    WEB_DIST: path.join(root, 'web/dist'),
    cookieSecure: c.COOKIE_SECURE ? c.COOKIE_SECURE === 'true' : c.NODE_ENV === 'production',
    encryptionSecret: c.APP_SECRET || c.WEBHOOK_SECRET || c.ADMIN_PASSWORD || 'local-dev-secret-change-me',
  };
}

export type Config = ReturnType<typeof loadConfig>;
