import type { Update } from 'grammy/types';
import { describeMessage, saveChatMessage } from './chat.js';
import type { Db } from './db.js';
import { buildVars } from './format.js';
import { addLog, markJoined, setBotMembership, upsertGroup, upsertMember } from './store.js';
import { describeError, sendText, type BotContext, type TemplateRow } from './telegram.js';
import type { Worker } from './worker.js';

export const ALLOWED_UPDATES = [
  'message',
  'edited_message',
  'chat_join_request',
  'chat_member',
  'my_chat_member',
] as const;

type Message = NonNullable<Update['message']>;

const isPresent = (m: { status: string; is_member?: boolean }) =>
  ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member === true);

export function createUpdateHandler(db: Db, bot: BotContext, worker: Worker, privacyText: string) {
  const inFlight = new Map<number, Promise<void>>();

  /** Handles each update once, even if Telegram delivers it again. A failed update stays unprocessed. */
  return function handle(update: Update): Promise<void> {
    let task = inFlight.get(update.update_id);
    if (!task) {
      task = (async () => {
        if (await db.one('SELECT 1 FROM telegram_updates WHERE update_id = $1', [update.update_id])) return;
        await route(update);
        await db.query('INSERT INTO telegram_updates (update_id) VALUES ($1) ON CONFLICT DO NOTHING', [
          update.update_id,
        ]);
      })().finally(() => inFlight.delete(update.update_id));
      inFlight.set(update.update_id, task);
    }
    return task;
  };

  async function route(update: Update) {
    if (update.chat_join_request) return onJoinRequest(update.update_id, update.chat_join_request);
    if (update.chat_member) return onChatMember(update.chat_member);
    if (update.my_chat_member) return onMyChatMember(update.my_chat_member);
    if (update.edited_message?.chat.type === 'private') return onPrivateEdit(update.edited_message);
    if (update.message) {
      return update.message.chat.type === 'private'
        ? onPrivateMessage(update.message)
        : onGroupMessage(update.message);
    }
  }

  async function onJoinRequest(updateId: number, req: NonNullable<Update['chat_join_request']>) {
    const requestedAt = new Date(req.date * 1000);
    await db.tx(async (q) => {
      await upsertGroup(q, req.chat);
      await upsertMember(q, req.from, req.bio);
      await q.query(
        `INSERT INTO memberships (chat_id, telegram_id, status, source, requested_at, invite_link, invite_link_name)
         VALUES ($1, $2, 'pending', 'join_request', $3, $4, $5)
         ON CONFLICT (chat_id, telegram_id) DO UPDATE SET
           status = 'pending', source = 'join_request', requested_at = EXCLUDED.requested_at,
           joined_at = NULL, left_at = NULL, invite_link = EXCLUDED.invite_link,
           invite_link_name = EXCLUDED.invite_link_name, deleted_at = NULL, updated_at = now()`,
        [req.chat.id, req.from.id, requestedAt, req.invite_link?.invite_link ?? null, req.invite_link?.name ?? null],
      );
      // A newer request replaces any unfinished one from the same person.
      await q.query(
        `UPDATE join_jobs SET state = 'done', approval_status = 'superseded'
         WHERE chat_id = $1 AND telegram_id = $2 AND state = 'queued' AND update_id <> $3`,
        [req.chat.id, req.from.id, updateId],
      );
      await q.query(
        `INSERT INTO join_jobs (update_id, chat_id, telegram_id, user_chat_id, requested_at, next_run_at)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (update_id) DO NOTHING`,
        [updateId, req.chat.id, req.from.id, req.user_chat_id, requestedAt, new Date()],
      );
    });
    void worker.kick();
  }

  async function onChatMember(change: NonNullable<Update['chat_member']>) {
    const user = change.new_chat_member.user;
    if (user.is_bot) return;
    const was = isPresent(change.old_chat_member);
    const is = isPresent(change.new_chat_member);
    await upsertGroup(db, change.chat);
    await upsertMember(db, user);
    const when = new Date(change.date * 1000);

    if (is) {
      const source =
        change.via_join_request || change.invite_link?.creates_join_request
          ? 'join_request'
          : change.invite_link
            ? 'invite_link'
            : 'direct';
      await db.query(
        `INSERT INTO memberships (chat_id, telegram_id, status, source, joined_at, invite_link, invite_link_name)
         VALUES ($1, $2, 'joined', $3, $4, $5, $6)
         ON CONFLICT (chat_id, telegram_id) DO UPDATE SET
           status = 'joined', left_at = NULL, deleted_at = NULL, updated_at = now(),
           joined_at = CASE WHEN $7::boolean THEN COALESCE(memberships.joined_at, EXCLUDED.joined_at)
                            ELSE EXCLUDED.joined_at END,
           invite_link = COALESCE(memberships.invite_link, EXCLUDED.invite_link),
           invite_link_name = COALESCE(memberships.invite_link_name, EXCLUDED.invite_link_name)`,
        [change.chat.id, user.id, source, when, change.invite_link?.invite_link ?? null, change.invite_link?.name ?? null, was],
      );
    } else {
      // "removed" also covers a declined request that Telegram reports as a ban.
      const status = change.new_chat_member.status === 'kicked' ? 'removed' : 'left';
      if (!was && status === 'left') return;
      await db.query(
        `INSERT INTO memberships (chat_id, telegram_id, status, source, left_at) VALUES ($1, $2, $3, 'direct', $4)
         ON CONFLICT (chat_id, telegram_id) DO UPDATE SET status = $3, left_at = $4, deleted_at = NULL, updated_at = now()`,
        [change.chat.id, user.id, status, when],
      );
    }
  }

  async function onMyChatMember(change: NonNullable<Update['my_chat_member']>) {
    if (change.chat.type === 'private') {
      const blocked = change.new_chat_member.status === 'kicked';
      await upsertMember(db, change.from);
      await db.query(
        `UPDATE members SET updated_at = now(), reachability =
           CASE WHEN $2::boolean THEN 'blocked' WHEN started_at IS NULL THEN 'not_started' ELSE 'reachable' END
         WHERE telegram_id = $1`,
        [change.from.id, blocked],
      );
      return;
    }
    await upsertGroup(db, change.chat);
    await setBotMembership(db, change.chat.id, change.new_chat_member as { status: string; can_invite_users?: boolean });
  }

  async function onPrivateMessage(msg: Message) {
    const from = msg.from;
    if (!from || from.is_bot) return;
    await upsertMember(db, from);
    await db.query(
      `UPDATE members SET reachability = 'reachable', started_at = COALESCE(started_at, now()) WHERE telegram_id = $1`,
      [from.id],
    );
    // Saved before any automatic reply, so the conversation stays in order.
    await saveChatMessage(db, {
      ...describeMessage(msg),
      telegramId: from.id,
      direction: 'in',
      source: 'user',
      tgMessageId: msg.message_id,
      replyTo: msg.reply_to_message?.message_id,
      sentAt: new Date(msg.date * 1000),
    });
    // Only accept a phone number that belongs to the sender.
    if (msg.contact && msg.contact.user_id === from.id) {
      await db.query('UPDATE members SET phone = $2 WHERE telegram_id = $1', [from.id, msg.contact.phone_number]);
    }

    const command = msg.text?.match(/^\/(\w+)(?:@\w+)?(?:\s+(\S+))?/);
    if (!command || !bot.api) return;
    const [, name, payload] = command;
    // Reply failures are logged, not thrown: retrying the update would not help the user.
    try {
      if (name === 'privacy') return await sendText(db, bot.api, msg.chat.id, 'auto', privacyText);
      if (name !== 'start') return;
      if (payload && (await sendStartReply(from.id, msg.chat.id, payload))) return;
      await sendText(
        db,
        bot.api,
        msg.chat.id,
        'auto',
        "✅ You're all set! You may now receive updates from us.\n\nSend /privacy to see what we store.",
      );
    } catch (err) {
      console.error('Could not reply to a private message:', describeError(err));
    }
  }

  /** Keeps the first version too, so admins can see what changed. Telegram does not report deletions. */
  async function onPrivateEdit(msg: Message) {
    const { text, entities } = describeMessage(msg);
    await db.query(
      `UPDATE chat_messages SET original_text = COALESCE(original_text, text), text = $3, entities = $4::text::jsonb,
         edited_at = $5, read_at = NULL
       WHERE telegram_id = $1 AND tg_message_id = $2 AND direction = 'in' AND text <> $3`,
      [msg.chat.id, msg.message_id, text, JSON.stringify(entities), new Date((msg.edit_date ?? msg.date) * 1000)],
    );
  }

  /** Sends the follow-up promised by a template's Start button, only to people who received that welcome. */
  async function sendStartReply(telegramId: number, chatId: number, payload: string) {
    const id = Number(payload.match(/^w_(\d{1,9})$/)?.[1]);
    if (!id) return false;
    const row = await db.one<TemplateRow & { group_id: number | null; group_title: string | null }>(
      `SELECT t.*, l.chat_id AS group_id, g.title AS group_title FROM message_logs l
       JOIN templates t ON t.id = l.template_id AND t.deleted_at IS NULL
       LEFT JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
       WHERE l.telegram_id = $1 AND l.template_id = $2 AND l.status = 'sent' AND l.kind IN ('welcome', 'test', 'scheduled')
         AND l.deleted_at IS NULL
       ORDER BY l.id DESC LIMIT 1`,
      [telegramId, id],
    );
    if (!row?.start_reply.trim()) return false;
    const member = await db.one('SELECT first_name, last_name, username FROM members WHERE telegram_id = $1', [
      telegramId,
    ]);
    const log = { telegramId, chatId: row.group_id, template: row, kind: 'start_reply' as const };
    try {
      const vars = buildVars(member ?? {}, row.group_title ?? '');
      await sendText(db, bot.api!, chatId, 'start_reply', row.start_reply, vars);
      await addLog(db, { ...log, status: 'sent' });
    } catch (err) {
      await addLog(db, { ...log, status: 'failed', detail: describeError(err) });
    }
    return true;
  }

  async function onGroupMessage(msg: Message) {
    // A group that is upgraded to a supergroup gets a new chat ID.
    if (msg.migrate_to_chat_id) {
      const taken = await db.one('SELECT 1 FROM groups WHERE chat_id = $1', [msg.migrate_to_chat_id]);
      if (taken) {
        await db.query(`UPDATE groups SET bot_status = 'left', can_invite_users = false WHERE chat_id = $1`, [
          msg.chat.id,
        ]);
      } else {
        await db.query(`UPDATE groups SET chat_id = $2, type = 'supergroup', updated_at = now() WHERE chat_id = $1`, [
          msg.chat.id,
          msg.migrate_to_chat_id,
        ]);
      }
      return;
    }
    if (msg.migrate_from_chat_id) return;
    await upsertGroup(db, msg.chat);

    // Record people the bot sees, including members who joined before it was added.
    const joining = msg.new_chat_members ?? [];
    const sender = msg.from && !msg.sender_chat && !msg.left_chat_member ? [msg.from] : [];
    for (const user of joining.length ? joining : sender) {
      if (user.is_bot) continue;
      await upsertMember(db, user);
      const inserted = await db.query(
        `INSERT INTO memberships (chat_id, telegram_id, status, source, joined_at) VALUES ($1, $2, 'joined', $3, $4)
         ON CONFLICT (chat_id, telegram_id) DO NOTHING RETURNING id`,
        [msg.chat.id, user.id, joining.length ? 'direct' : 'activity', joining.length ? new Date(msg.date * 1000) : null],
      );
      if (!inserted.length) await markJoined(db, msg.chat.id, user.id);
    }
  }
}
