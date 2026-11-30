import { Api, GrammyError, HttpError, InlineKeyboard, InputFile } from 'grammy';
import { recordOutgoing, type ChatSource } from './chat.js';
import type { Db } from './db.js';
import { buildVars, CAPTION_LIMIT, render, TEXT_LIMIT, type Vars } from './format.js';

export interface BotInfo {
  id: number;
  username: string;
  name: string;
}

export interface BotContext {
  botId: number;
  api: Api | null;
  info: BotInfo | null;
  error: string | null;
  /** Fetches a file from Telegram's file server. The URL contains the token, so it stays on the server. */
  download?: (filePath: string) => Promise<Response>;
}

export interface TemplateRow {
  id: number;
  name: string;
  body: string;
  image_id: number | null;
  buttons: { text: string; url: string }[];
  start_button_enabled: boolean;
  start_button_text: string;
  start_reply: string;
  verify_enabled?: boolean;
  verify_prompt?: string;
  verify_wrong_text?: string;
  verify_emojis?: string[];
  verify_approve_join?: boolean;
  is_active: boolean;
}

export const createApi = (token: string) => new Api(token, { timeoutSeconds: 60 });

/** Keeps outgoing messages below Telegram's broadcast limit (~30/sec) independently per bot. */
const nextSlots = new Map<number, number>();
async function throttle(botId: number) {
  const now = Date.now();
  const at = Math.max(now, nextSlots.get(botId) ?? 0);
  nextSlots.set(botId, at + 40);
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

export function describeError(err: unknown): string {
  if (err instanceof GrammyError) return `${err.error_code}: ${err.description}`;
  if (err instanceof HttpError) return 'Network error while contacting Telegram';
  return err instanceof Error ? err.message : String(err);
}

/** Returns how many seconds to wait before retrying, or null when retrying cannot help. */
export function retryDelay(err: unknown): number | null {
  if (err instanceof HttpError) return 3;
  if (err instanceof GrammyError) {
    if (err.error_code === 429) return (err.parameters.retry_after ?? 3) + 1;
    if (err.error_code >= 500) return 3;
  }
  return null;
}

function keyboard(t: TemplateRow, botUsername: string) {
  const kb = new InlineKeyboard();
  let rows = 0;
  if (t.start_button_enabled) {
    kb.url(t.start_button_text, `https://t.me/${botUsername}?start=w_${t.id}`).row();
    rows++;
  }
  for (const b of t.buttons) {
    kb.url(b.text, b.url).row();
    rows++;
  }
  return rows ? kb : undefined;
}

export async function sendText(
  db: Db,
  botId: number,
  api: Api,
  chatId: number,
  source: ChatSource,
  body: string,
  vars: Vars = buildVars({}, ''),
  reply_markup?: InlineKeyboard,
) {
  const out = render(body, vars);
  if (out.length > TEXT_LIMIT) throw new Error(`Message is longer than ${TEXT_LIMIT} characters`);
  await throttle(botId);
  const sent = await api.sendMessage(chatId, out.html, {
    parse_mode: 'HTML',
    ...(reply_markup ? { reply_markup } : {}),
  });
  const buttons = reply_markup?.inline_keyboard.flat().map((b) => ({ text: b.text, url: 'url' in b ? b.url : undefined }));
  await recordOutgoing(db, botId, chatId, source, sent, { text: out.plain, buttons });
  return sent;
}

/** Sends exactly what an admin typed, with no formatting or placeholders. */
export async function sendReply(db: Db, botId: number, api: Api, chatId: number, text: string, adminName: string) {
  await throttle(botId);
  const sent = await api.sendMessage(chatId, text);
  await recordOutgoing(db, botId, chatId, 'reply', sent, { text, adminName });
}

/**
 * Sends a template. If an image has too much text for a caption, the image and text go as two messages.
 * `progress` stops a retry from sending the image a second time.
 */
export async function sendTemplate(
  db: Db,
  bot: { botId: number; api: Api; info: BotInfo },
  chatId: number,
  t: TemplateRow,
  vars: Vars,
  source: ChatSource,
  progress?: { photoSent: boolean; onPhotoSent: () => Promise<unknown> },
) {
  const out = render(t.body, vars);
  if (out.length > TEXT_LIMIT) throw new Error(`Message is longer than ${TEXT_LIMIT} characters`);
  const reply_markup = keyboard(t, bot.info.username);
  const asCaption = out.length <= CAPTION_LIMIT;
  const buttons = reply_markup?.inline_keyboard.flat().map((b) => ({ text: b.text, url: 'url' in b ? b.url : undefined }));

  if (t.image_id && !progress?.photoSent) {
    const image = await db.one<{
      filename: string;
      data: Uint8Array;
      telegram_file_id: string | null;
      file_id_bot: number | null;
      cached_file_id: string | null;
    }>(
      `SELECT i.filename, i.data, i.telegram_file_id, i.file_id_bot, f.telegram_file_id AS cached_file_id
       FROM images i
       LEFT JOIN image_bot_files f ON f.image_id = i.id AND f.bot_id = $2
       WHERE i.id = $1`,
      [t.image_id, bot.botId],
    );
    if (!image) throw new Error('The template image no longer exists');
    // Reuse Telegram's file_id per bot; Telegram file_ids are only valid for the bot that uploaded them.
    const cached = image.cached_file_id ?? (image.file_id_bot === bot.info.id ? image.telegram_file_id : null);
    await throttle(bot.botId);
    const sent = await bot.api.sendPhoto(
      chatId,
      cached ?? new InputFile(Buffer.from(image.data), image.filename),
      asCaption ? { caption: out.html, parse_mode: 'HTML', reply_markup } : {},
    );
    const fileId = sent.photo?.at(-1)?.file_id;
    if (!cached && fileId) {
      await db.query(
        `INSERT INTO image_bot_files (image_id, bot_id, telegram_file_id) VALUES ($1, $2, $3)
         ON CONFLICT (image_id, bot_id) DO UPDATE SET telegram_file_id = EXCLUDED.telegram_file_id`,
        [t.image_id, bot.botId, fileId],
      );
    }
    await recordOutgoing(db, bot.botId, chatId, source, sent, asCaption ? { text: out.plain, buttons } : {});
    if (asCaption) return;
    await progress?.onPhotoSent();
    if (progress) progress.photoSent = true;
  }
  await throttle(bot.botId);
  const sent = await bot.api.sendMessage(chatId, out.html, {
    parse_mode: 'HTML',
    reply_markup,
    link_preview_options: { is_disabled: true },
  });
  await recordOutgoing(db, bot.botId, chatId, source, sent, { text: out.plain, buttons });
}

export interface GroupPost {
  body: string;
  imageId: number | null;
  buttons: { text: string; url: string }[];
  disableNotification?: boolean;
  pinMessage?: boolean;
}

/**
 * Posts a rich broadcast message (optional image + HTML text + inline URL buttons) directly into a Telegram group/channel.
 * Does NOT insert into private 1-on-1 `chat_messages`. Reuses cached per-bot Telegram `file_id` for images.
 */
export async function sendGroupPost(
  db: Db,
  bot: { botId: number; api: Api; info: BotInfo },
  groupChatId: number,
  post: GroupPost,
  vars: Vars,
): Promise<{ messageId: number }> {
  const out = render(post.body, vars);
  if (out.error) throw new Error(out.error);
  if (out.length > TEXT_LIMIT) throw new Error(`Message is longer than ${TEXT_LIMIT} characters`);

  const kb = new InlineKeyboard();
  for (const b of post.buttons) {
    kb.url(b.text, b.url).row();
  }
  const reply_markup = post.buttons.length ? kb : undefined;
  const disable_notification = Boolean(post.disableNotification);
  const asCaption = out.length <= CAPTION_LIMIT;

  let mainMessageId: number | null = null;

  if (post.imageId) {
    const image = await db.one<{
      filename: string;
      data: Uint8Array;
      telegram_file_id: string | null;
      file_id_bot: number | null;
      cached_file_id: string | null;
    }>(
      `SELECT i.filename, i.data, i.telegram_file_id, i.file_id_bot, f.telegram_file_id AS cached_file_id
       FROM images i
       LEFT JOIN image_bot_files f ON f.image_id = i.id AND f.bot_id = $2
       WHERE i.id = $1`,
      [post.imageId, bot.botId],
    );
    if (!image) throw new Error('The attached image no longer exists');
    const cached = image.cached_file_id ?? (image.file_id_bot === bot.info.id ? image.telegram_file_id : null);
    await throttle(bot.botId);
    const sent = await bot.api.sendPhoto(
      groupChatId,
      cached ?? new InputFile(Buffer.from(image.data), image.filename),
      asCaption
        ? { caption: out.html, parse_mode: 'HTML', reply_markup, disable_notification }
        : { disable_notification },
    );
    const fileId = sent.photo?.at(-1)?.file_id;
    if (!cached && fileId) {
      await db.query(
        `INSERT INTO image_bot_files (image_id, bot_id, telegram_file_id) VALUES ($1, $2, $3)
         ON CONFLICT (image_id, bot_id) DO UPDATE SET telegram_file_id = EXCLUDED.telegram_file_id`,
        [post.imageId, bot.botId, fileId],
      );
    }
    mainMessageId = sent.message_id;
    if (asCaption) {
      if (post.pinMessage) {
        await bot.api.pinChatMessage(groupChatId, mainMessageId, { disable_notification }).catch(() => {});
      }
      return { messageId: mainMessageId };
    }
  }

  await throttle(bot.botId);
  const sent = await bot.api.sendMessage(groupChatId, out.html, {
    parse_mode: 'HTML',
    reply_markup,
    disable_notification,
    link_preview_options: { is_disabled: false },
  });
  mainMessageId = sent.message_id;
  if (post.pinMessage) {
    await bot.api.pinChatMessage(groupChatId, mainMessageId, { disable_notification }).catch(() => {});
  }
  return { messageId: mainMessageId };
}
