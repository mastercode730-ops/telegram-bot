import path from 'node:path';
import { Api, GrammyError, HttpError, InlineKeyboard, InputFile } from 'grammy';
import { recordOutgoing, type ChatSource } from './chat.js';
import type { Db } from './db.js';
import { buildVars, CAPTION_LIMIT, render, TEXT_LIMIT, type Vars } from './format.js';
import { applyVoiceEffect, resolveVoiceVariant, type VoiceEffect } from './voiceChanger.js';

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

export interface ChatThreadOptions {
  groupChatId?: number | null;
  messageThreadId?: number | null;
}

/**
 * Ensures a dedicated Telegram Private Chat Topic (Threaded Mode) exists for `(botId, telegramId, groupChatId)`.
 * When Threaded Mode is enabled for the bot in @BotFather, Telegram creates a separate chat tab named after the group.
 * If Threaded Mode is not enabled yet, gracefully returns `threadId: null` so Portal Inbox still separates chats per group.
 */
export async function ensurePrivateGroupTopic(
  db: Db,
  botId: number,
  api: Api,
  telegramId: number,
  groupChatId: number,
  groupTitle: string,
  forceRecreate = false,
): Promise<{ threadId: number | null; created: boolean }> {
  if (!forceRecreate) {
    const existing = await db.one<{ tg_thread_id: number | null }>(
      'SELECT tg_thread_id FROM chat_group_topics WHERE bot_id = $1 AND telegram_id = $2 AND group_chat_id = $3',
      [botId, telegramId, groupChatId],
    );
    if (existing?.tg_thread_id) {
      await db.query(
        'UPDATE chat_group_topics SET updated_at = now() WHERE bot_id = $1 AND telegram_id = $2 AND group_chat_id = $3',
        [botId, telegramId, groupChatId],
      );
      return { threadId: Number(existing.tg_thread_id), created: false };
    }
  }

  let threadId: number | null = null;
  let created = false;
  const topicName = (groupTitle || 'Support').trim().slice(0, 128) || 'Support';
  try {
    const topic = await api.createForumTopic(telegramId, topicName);
    if (topic && typeof topic.message_thread_id === 'number' && topic.message_thread_id > 0) {
      threadId = topic.message_thread_id;
      created = true;
    }
  } catch {
    // Threaded Mode may not be enabled on this bot in @BotFather yet — fall back cleanly.
    threadId = null;
  }

  await db.query(
    `INSERT INTO chat_group_topics (bot_id, telegram_id, group_chat_id, tg_thread_id, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (bot_id, telegram_id, group_chat_id) DO UPDATE SET
       tg_thread_id = COALESCE(EXCLUDED.tg_thread_id, chat_group_topics.tg_thread_id),
       updated_at = now()`,
    [botId, telegramId, groupChatId, threadId],
  );
  return { threadId, created };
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
  thread?: ChatThreadOptions,
) {
  const out = render(body, vars);
  if (out.length > TEXT_LIMIT) throw new Error(`Message is longer than ${TEXT_LIMIT} characters`);
  await throttle(botId);
  const msgOpts = {
    parse_mode: 'HTML' as const,
    ...(reply_markup ? { reply_markup } : {}),
    ...(thread?.messageThreadId ? { message_thread_id: thread.messageThreadId } : {}),
  };
  let sent;
  try {
    sent = await api.sendMessage(chatId, out.html, msgOpts);
  } catch (err) {
    if (
      thread?.messageThreadId &&
      err instanceof GrammyError &&
      /message thread not found|TOPIC_DELETED|TOPIC_CLOSED/i.test(err.description)
    ) {
      // Topic was deleted by the user — retry in main chat cleanly.
      sent = await api.sendMessage(chatId, out.html, {
        parse_mode: 'HTML',
        ...(reply_markup ? { reply_markup } : {}),
      });
    } else {
      throw err;
    }
  }
  const buttons = reply_markup?.inline_keyboard.flat().map((b) => ({ text: b.text, url: 'url' in b ? b.url : undefined }));
  await recordOutgoing(db, botId, chatId, source, sent, {
    text: out.plain,
    buttons,
    groupChatId: thread?.groupChatId ?? null,
    tgThreadId: thread?.messageThreadId ?? sent?.message_thread_id ?? null,
  });
  return sent;
}

/** Sends exactly what an admin typed, with no formatting or placeholders. */
export async function sendReply(
  db: Db,
  botId: number,
  api: Api,
  chatId: number,
  text: string,
  adminName: string,
  thread?: ChatThreadOptions & {
    groupTitle?: string | null;
    replyMarkup?: InlineKeyboard;
    buttons?: { text: string; url?: string }[];
    replyToTgId?: number | null;
  },
) {
  await throttle(botId);
  let targetThreadId = thread?.messageThreadId ?? null;
  const makeOpts = (tid: number | null) => {
    const o: Record<string, unknown> = {};
    if (tid) o.message_thread_id = tid;
    if (thread?.replyMarkup) o.reply_markup = thread.replyMarkup;
    if (thread?.replyToTgId) {
      o.reply_parameters = { message_id: thread.replyToTgId, allow_sending_without_reply: true };
    }
    return Object.keys(o).length ? o : undefined;
  };
  let sent;
  try {
    sent = await api.sendMessage(chatId, text, makeOpts(targetThreadId));
  } catch (err) {
    if (
      targetThreadId &&
      err instanceof GrammyError &&
      /message thread not found|TOPIC_DELETED|TOPIC_CLOSED/i.test(err.description)
    ) {
      // Recreate topic if possible, else send in main chat.
      targetThreadId = null;
      if (thread?.groupChatId && thread.groupTitle) {
        await db.query(
          'UPDATE chat_group_topics SET tg_thread_id = NULL, updated_at = now() WHERE bot_id = $1 AND telegram_id = $2 AND group_chat_id = $3',
          [botId, chatId, thread.groupChatId],
        );
        const recreated = await ensurePrivateGroupTopic(db, botId, api, chatId, thread.groupChatId, thread.groupTitle, true);
        targetThreadId = recreated.threadId;
      }
      sent = await api.sendMessage(chatId, text, makeOpts(targetThreadId));
    } else {
      throw err;
    }
  }
  await recordOutgoing(db, botId, chatId, 'reply', sent, {
    text,
    adminName,
    buttons: thread?.buttons,
    groupChatId: thread?.groupChatId ?? null,
    tgThreadId: targetThreadId ?? sent?.message_thread_id ?? null,
    replyToTgId: thread?.replyToTgId ?? null,
  });
}

export type ReplyMediaKind = 'photo' | 'video' | 'voice' | 'audio' | 'document';

/**
 * Sends a photo, video, voice note, audio file, or document attachment directly from the Portal Inbox
 * into the member's private chat (or per-group Telegram topic), and records it in `chat_messages`.
 */
export async function sendReplyMedia(
  db: Db,
  botId: number,
  api: Api,
  chatId: number,
  media: {
    kind: ReplyMediaKind;
    data: Buffer;
    filename: string;
    caption?: string;
    duration?: number | null;
  },
  adminName: string,
  thread?: ChatThreadOptions & { groupTitle?: string | null; replyToTgId?: number | null },
) {
  const caption = (media.caption ?? '').trim();
  if (caption.length > CAPTION_LIMIT) {
    throw new Error(`Caption is longer than ${CAPTION_LIMIT} characters`);
  }

  const dispatch = async (threadId: number | null) => {
    const file = new InputFile(media.data, media.filename);
    const common = {
      ...(caption ? { caption } : {}),
      ...(threadId ? { message_thread_id: threadId } : {}),
      ...(thread?.replyToTgId
        ? { reply_parameters: { message_id: thread.replyToTgId, allow_sending_without_reply: true } }
        : {}),
    };
    await throttle(botId);
    switch (media.kind) {
      case 'photo':
        return api.sendPhoto(chatId, file, common);
      case 'video':
        return api.sendVideo(chatId, file, common);
      case 'voice':
        return api.sendVoice(chatId, file, {
          ...common,
          ...(media.duration ? { duration: media.duration } : {}),
        });
      case 'audio':
        return api.sendAudio(chatId, file, {
          ...common,
          ...(media.duration ? { duration: media.duration } : {}),
        });
      case 'document':
        return api.sendDocument(chatId, file, common);
    }
  };

  let targetThreadId = thread?.messageThreadId ?? null;
  let sent;
  try {
    sent = await dispatch(targetThreadId);
  } catch (err) {
    if (
      targetThreadId &&
      err instanceof GrammyError &&
      /message thread not found|TOPIC_DELETED|TOPIC_CLOSED/i.test(err.description)
    ) {
      targetThreadId = null;
      if (thread?.groupChatId && thread.groupTitle) {
        await db.query(
          'UPDATE chat_group_topics SET tg_thread_id = NULL, updated_at = now() WHERE bot_id = $1 AND telegram_id = $2 AND group_chat_id = $3',
          [botId, chatId, thread.groupChatId],
        );
        const recreated = await ensurePrivateGroupTopic(db, botId, api, chatId, thread.groupChatId, thread.groupTitle, true);
        targetThreadId = recreated.threadId;
      }
      sent = await dispatch(targetThreadId);
    } else {
      throw err;
    }
  }

  await recordOutgoing(db, botId, chatId, 'reply', sent, {
    text: caption,
    adminName,
    groupChatId: thread?.groupChatId ?? null,
    tgThreadId: targetThreadId ?? sent?.message_thread_id ?? null,
    replyToTgId: thread?.replyToTgId ?? null,
  });
  return sent;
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
  voiceId?: number | null;
  voiceEffect?: VoiceEffect | string | null;
  variantIndex?: number | null;
  buttons: { text: string; url: string }[];
  disableNotification?: boolean;
  pinMessage?: boolean;
}

async function loadVoiceForBot(db: Db, botId: number, voiceId: number, variantKey = 'original') {
  const voice = await db.one<{
    filename: string;
    duration_sec: number | null;
    data: Uint8Array;
    cached_file_id: string | null;
  }>(
    `SELECT v.filename, v.duration_sec, v.data, f.telegram_file_id AS cached_file_id
     FROM voices v
     LEFT JOIN voice_bot_files f ON f.voice_id = v.id AND f.bot_id = $2 AND f.variant_key = $3
     WHERE v.id = $1 AND v.deleted_at IS NULL`,
    [voiceId, botId, variantKey],
  );
  if (!voice) throw new Error('The attached voice note no longer exists');
  return voice;
}

async function cacheVoiceFileId(db: Db, voiceId: number, botId: number, variantKey: string, fileId?: string) {
  if (!fileId) return;
  await db.query(
    `INSERT INTO voice_bot_files (voice_id, bot_id, variant_key, telegram_file_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (voice_id, bot_id, variant_key) DO UPDATE SET telegram_file_id = EXCLUDED.telegram_file_id`,
    [voiceId, botId, variantKey, fileId],
  );
}

async function prepareVoicePayload(
  db: Db,
  botId: number,
  voiceId: number,
  voiceEffect?: VoiceEffect | string | null,
  seed?: { groupChatId?: number | null; variantIndex?: number | null },
) {
  const variant = resolveVoiceVariant(voiceEffect, seed);
  const voice = await loadVoiceForBot(db, botId, voiceId, variant.variantKey);
  if (voice.cached_file_id) {
    return {
      variant,
      durationSec: voice.duration_sec,
      cachedFileId: voice.cached_file_id,
      input: voice.cached_file_id as string | InputFile,
    };
  }
  let data: Buffer = Buffer.from(voice.data);
  let filename = voice.filename;
  if (variant.filterGraph) {
    const ext = path.extname(voice.filename) || '.ogg';
    const transformed = await applyVoiceEffect(data, variant.filterGraph, ext);
    data = transformed.data;
    filename = transformed.filename;
  }
  return {
    variant,
    durationSec: voice.duration_sec,
    cachedFileId: null as string | null,
    input: new InputFile(data, filename) as string | InputFile,
  };
}

/**
 * Sends a voice note (optionally with HTML caption text and voice changer effect) to a private user chat
 * and records it in `chat_messages`. Reuses cached per-bot per-variant Telegram `file_id` so multi-recipient
 * scheduled sends encode & upload audio bytes only once per bot + voice variant.
 */
export async function sendVoiceMessage(
  db: Db,
  bot: { botId: number; api: Api; info: BotInfo },
  chatId: number,
  voiceId: number,
  opts: {
    source: ChatSource;
    captionBody?: string;
    vars?: Vars;
    replyMarkup?: InlineKeyboard;
    thread?: ChatThreadOptions;
    voiceEffect?: VoiceEffect | string | null;
    groupChatId?: number | null;
    variantIndex?: number | null;
  },
) {
  const prepared = await prepareVoicePayload(db, bot.botId, voiceId, opts.voiceEffect, {
    groupChatId: opts.groupChatId ?? opts.thread?.groupChatId ?? null,
    variantIndex: opts.variantIndex ?? null,
  });
  const trimmed = (opts.captionBody ?? '').trim();
  const out = trimmed ? render(trimmed, opts.vars ?? buildVars({}, '')) : null;
  if (out?.error) throw new Error(out.error);
  if (out && out.length > TEXT_LIMIT) throw new Error(`Message is longer than ${TEXT_LIMIT} characters`);

  const asCaption = Boolean(out && out.length <= CAPTION_LIMIT);
  const buttons = opts.replyMarkup?.inline_keyboard
    .flat()
    .map((b) => ({ text: b.text, url: 'url' in b ? b.url : undefined }));

  await throttle(bot.botId);
  const sent = await bot.api.sendVoice(chatId, prepared.input, {
    ...(prepared.durationSec ? { duration: prepared.durationSec } : {}),
    ...(asCaption && out ? { caption: out.html, parse_mode: 'HTML' as const } : {}),
    ...(asCaption && opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
    ...(!out && opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
    ...(opts.thread?.messageThreadId ? { message_thread_id: opts.thread.messageThreadId } : {}),
  });
  if (!prepared.cachedFileId && sent.voice?.file_id) {
    await cacheVoiceFileId(db, voiceId, bot.botId, prepared.variant.variantKey, sent.voice.file_id);
  }
  await recordOutgoing(db, bot.botId, chatId, opts.source, sent, {
    text: asCaption && out ? out.plain : '',
    buttons: asCaption || !out ? buttons : undefined,
    groupChatId: opts.thread?.groupChatId ?? null,
    tgThreadId: opts.thread?.messageThreadId ?? sent?.message_thread_id ?? null,
  });

  if (out && !asCaption) {
    await throttle(bot.botId);
    const textSent = await bot.api.sendMessage(chatId, out.html, {
      parse_mode: 'HTML',
      ...(opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
      ...(opts.thread?.messageThreadId ? { message_thread_id: opts.thread.messageThreadId } : {}),
      link_preview_options: { is_disabled: true },
    });
    await recordOutgoing(db, bot.botId, chatId, opts.source, textSent, {
      text: out.plain,
      buttons,
      groupChatId: opts.thread?.groupChatId ?? null,
      tgThreadId: opts.thread?.messageThreadId ?? textSent?.message_thread_id ?? null,
    });
  }
  return sent;
}

/**
 * Posts a rich broadcast message (optional image, optional voice note, HTML text & inline URL buttons)
 * directly into a Telegram group/channel. Does NOT insert into private 1-on-1 `chat_messages`.
 * Reuses cached per-bot Telegram `file_id` for both images and voice notes.
 */
export async function sendGroupPost(
  db: Db,
  bot: { botId: number; api: Api; info: BotInfo },
  groupChatId: number,
  post: GroupPost,
  vars: Vars,
): Promise<{ messageId: number }> {
  const hasBody = post.body.trim().length > 0;
  const out = hasBody ? render(post.body, vars) : { html: '', plain: '', length: 0, error: undefined };
  if (out.error) throw new Error(out.error);
  if (out.length > TEXT_LIMIT) throw new Error(`Message is longer than ${TEXT_LIMIT} characters`);
  if (!hasBody && !post.imageId && !post.voiceId) {
    throw new Error('Broadcast has no text, image, or voice note');
  }

  const kb = new InlineKeyboard();
  for (const b of post.buttons) {
    kb.url(b.text, b.url).row();
  }
  const reply_markup = post.buttons.length ? kb : undefined;
  const disable_notification = Boolean(post.disableNotification);
  const asCaption = out.length <= CAPTION_LIMIT;

  let mainMessageId: number | null = null;
  let bodySent = !hasBody;
  let buttonsSent = !reply_markup;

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
    const attachCaption = hasBody && asCaption;
    const attachButtons = attachCaption || (!hasBody && !post.voiceId);
    await throttle(bot.botId);
    const sent = await bot.api.sendPhoto(
      groupChatId,
      cached ?? new InputFile(Buffer.from(image.data), image.filename),
      {
        ...(attachCaption ? { caption: out.html, parse_mode: 'HTML' as const } : {}),
        ...(attachButtons && reply_markup ? { reply_markup } : {}),
        disable_notification,
      },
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
    if (attachCaption) bodySent = true;
    if (attachButtons) buttonsSent = true;
  }

  if (post.voiceId) {
    const prepared = await prepareVoicePayload(db, bot.botId, post.voiceId, post.voiceEffect, {
      groupChatId,
      variantIndex: post.variantIndex ?? null,
    });
    const attachCaption = !bodySent && asCaption;
    const attachButtons = !buttonsSent && (attachCaption || bodySent);
    await throttle(bot.botId);
    const sentVoice = await bot.api.sendVoice(groupChatId, prepared.input, {
      ...(prepared.durationSec ? { duration: prepared.durationSec } : {}),
      ...(attachCaption ? { caption: out.html, parse_mode: 'HTML' as const } : {}),
      ...(attachButtons && reply_markup ? { reply_markup } : {}),
      disable_notification,
    });
    if (!prepared.cachedFileId && sentVoice.voice?.file_id) {
      await cacheVoiceFileId(db, post.voiceId, bot.botId, prepared.variant.variantKey, sentVoice.voice.file_id);
    }
    if (mainMessageId === null) mainMessageId = sentVoice.message_id;
    if (attachCaption) bodySent = true;
    if (attachButtons) buttonsSent = true;
  }

  if (!bodySent) {
    await throttle(bot.botId);
    const sent = await bot.api.sendMessage(groupChatId, out.html, {
      parse_mode: 'HTML',
      ...(!buttonsSent && reply_markup ? { reply_markup } : {}),
      disable_notification,
      link_preview_options: { is_disabled: false },
    });
    mainMessageId = sent.message_id;
  }

  if (post.pinMessage && mainMessageId !== null) {
    await bot.api.pinChatMessage(groupChatId, mainMessageId, { disable_notification }).catch(() => {});
  }
  return { messageId: mainMessageId! };
}
