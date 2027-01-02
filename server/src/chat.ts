/** Stores the private conversation between each person and each bot. */
import type { Queryable } from './db.js';

/** Who produced a message: the person, an automatic bot message, a scheduled broadcast, or an admin typing in the portal. */
export type ChatSource = 'user' | 'welcome' | 'start_reply' | 'auto' | 'test' | 'reply' | 'scheduled';

export interface Entity {
  type: string;
  offset: number;
  length: number;
  url?: string;
}

const FILE_KINDS = ['animation', 'audio', 'document', 'video', 'video_note', 'voice', 'sticker'] as const;
const OTHER_KINDS = ['contact', 'location', 'venue', 'poll', 'dice'] as const;

/** Picks the parts worth showing out of a Telegram message. */
export function describeMessage(msg: any) {
  let kind = 'text';
  let file: any;
  let mime: string | null = null;
  let meta: Record<string, unknown> = {};

  if (msg.photo?.length) {
    kind = 'photo';
    file = msg.photo.at(-1); // the largest size
    mime = 'image/jpeg';
  } else {
    // "animation" comes first because Telegram also fills "document" for GIFs.
    const found = FILE_KINDS.find((k) => msg[k]);
    if (found) {
      kind = found;
      file = msg[found];
      mime = file.mime_type ?? null;
      if (found === 'voice') mime ??= 'audio/ogg';
      if (found === 'video_note') mime = 'video/mp4';
      if (found === 'sticker') {
        mime = file.is_video ? 'video/webm' : file.is_animated ? 'application/x-tgsticker' : 'image/webp';
        meta = { emoji: file.emoji };
      }
      if (file.duration !== undefined) meta.duration = file.duration;
    } else if (typeof msg.text !== 'string') {
      const other = OTHER_KINDS.find((k) => msg[k]);
      kind = other ?? 'other';
      if (other) meta = { [other]: msg[other] };
    }
  }
  if (msg.forward_origin) meta.forwarded = true;

  return {
    kind,
    text: (msg.text ?? msg.caption ?? '') as string,
    entities: (msg.entities ?? msg.caption_entities ?? []) as Entity[],
    fileId: (file?.file_id ?? null) as string | null,
    fileName: (file?.file_name ?? null) as string | null,
    mime,
    fileSize: (file?.file_size ?? null) as number | null,
    meta,
  };
}

export type MessageContent = ReturnType<typeof describeMessage>;

export async function saveChatMessage(
  q: Queryable,
  m: MessageContent & {
    botId: number;
    telegramId: number;
    groupChatId?: number | null;
    tgThreadId?: number | null;
    direction: 'in' | 'out';
    source: ChatSource;
    tgMessageId: number | null;
    replyTo?: number | null;
    buttons?: { text: string; url?: string }[];
    sentAt?: Date;
    adminName?: string;
  },
) {
  await q.query(
    `INSERT INTO chat_messages (bot_id, telegram_id, group_chat_id, tg_thread_id, direction, source, tg_message_id, kind, text, entities, file_id, file_name,
       mime_type, file_size, meta, buttons, reply_to_tg_id, admin_name, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text::jsonb, $11, $12, $13, $14, $15::text::jsonb, $16::text::jsonb, $17, $18, $19)
     ON CONFLICT (bot_id, telegram_id, tg_message_id) DO NOTHING`,
    [
      m.botId,
      m.telegramId,
      m.groupChatId ?? null,
      m.tgThreadId ?? null,
      m.direction,
      m.source,
      m.tgMessageId,
      m.kind,
      m.text,
      JSON.stringify(m.entities),
      m.fileId,
      m.fileName,
      m.mime,
      m.fileSize,
      JSON.stringify(m.meta),
      JSON.stringify(m.buttons ?? []),
      m.replyTo ?? null,
      m.adminName ?? null,
      m.sentAt ?? new Date(),
    ],
  );
}

/**
 * Records a message the bot has already delivered. This never throws: a failure here must not
 * make the caller think the send failed, because a retry would send the message twice.
 */
export async function recordOutgoing(
  q: Queryable,
  botId: number,
  telegramId: number,
  source: ChatSource,
  sent: any,
  fallback: {
    text?: string;
    buttons?: { text: string; url?: string }[];
    adminName?: string;
    groupChatId?: number | null;
    tgThreadId?: number | null;
    replyToTgId?: number | null;
  } = {},
) {
  try {
    const content = describeMessage(sent);
    if (content.kind === 'other') content.kind = 'text';
    content.text ||= fallback.text ?? '';
    await saveChatMessage(q, {
      ...content,
      botId,
      telegramId,
      groupChatId: fallback.groupChatId ?? null,
      tgThreadId: fallback.tgThreadId ?? sent?.message_thread_id ?? null,
      replyTo: fallback.replyToTgId ?? sent?.reply_to_message?.message_id ?? null,
      direction: 'out',
      source,
      tgMessageId: sent?.message_id ?? null,
      buttons: fallback.buttons,
      adminName: fallback.adminName,
    });
  } catch (err) {
    console.error(`Could not save a sent message for ${telegramId}:`, err instanceof Error ? err.message : err);
  }
}
