import type { Queryable } from './db.js';

export interface TgUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
}

/** Inserts or refreshes a member. Fields that Telegram only sometimes sends do not erase earlier values. */
export async function upsertMember(q: Queryable, u: TgUser, bio?: string) {
  await q.query(
    `INSERT INTO members (telegram_id, first_name, last_name, username, language_code, is_premium, bio)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (telegram_id) DO UPDATE SET
       first_name = EXCLUDED.first_name,
       last_name = EXCLUDED.last_name,
       username = EXCLUDED.username,
       language_code = COALESCE(EXCLUDED.language_code, members.language_code),
       is_premium = COALESCE(EXCLUDED.is_premium, members.is_premium),
       bio = COALESCE(EXCLUDED.bio, members.bio),
       deleted_at = NULL,
       deleted_by_admin_id = NULL,
       updated_at = now()`,
    [u.id, u.first_name, u.last_name ?? null, u.username ?? null, u.language_code ?? null, u.is_premium ?? null, bio ?? null],
  );
}

export async function upsertGroup(q: Queryable, chat: { id: number; title?: string; type: string; username?: string }) {
  await q.query(
    `INSERT INTO groups (chat_id, title, type, username) VALUES ($1, $2, $3, $4)
     ON CONFLICT (chat_id) DO UPDATE SET
       title = EXCLUDED.title,
       type = EXCLUDED.type,
       username = EXCLUDED.username,
       deleted_at = NULL,
       deleted_by_admin_id = NULL,
       updated_at = now()`,
    [chat.id, chat.title ?? String(chat.id), chat.type, chat.username ?? null],
  );
}

export async function setBotMembership(
  q: Queryable,
  chatId: number,
  member: { status: string; can_invite_users?: boolean },
) {
  const canInvite = member.status === 'creator' || (member.status === 'administrator' && member.can_invite_users === true);
  await q.query('UPDATE groups SET bot_status = $2, can_invite_users = $3, updated_at = now() WHERE chat_id = $1', [
    chatId,
    member.status,
    canInvite,
  ]);
}

export async function addLog(
  q: Queryable,
  log: {
    telegramId: number;
    chatId?: number | null;
    template?: { id: number; name: string } | null;
    kind: 'welcome' | 'start_reply' | 'test' | 'scheduled';
    status: 'sent' | 'failed' | 'skipped';
    detail?: string;
  },
) {
  await q.query(
    `INSERT INTO message_logs (telegram_id, chat_id, template_id, template_name, kind, status, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      log.telegramId,
      log.chatId ?? null,
      log.template?.id ?? null,
      log.template?.name ?? null,
      log.kind,
      log.status,
      log.detail ?? null,
    ],
  );
}

export async function markJoined(q: Queryable, chatId: number, telegramId: number) {
  await q.query(
    `UPDATE memberships SET status = 'joined', joined_at = COALESCE(joined_at, now()), left_at = NULL, deleted_at = NULL, updated_at = now()
     WHERE chat_id = $1 AND telegram_id = $2 AND (status <> 'joined' OR deleted_at IS NOT NULL)`,
    [chatId, telegramId],
  );
}
