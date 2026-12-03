import { randomInt } from 'node:crypto';
import { GrammyError, InlineKeyboard } from 'grammy';
import type { Update } from 'grammy/types';
import { describeMessage, saveChatMessage } from './chat.js';
import type { Db } from './db.js';
import { escapeHtml, buildVars } from './format.js';
import {
  addLog,
  ensureMemberBot,
  markJoined,
  setBotMembership,
  setMemberBotReachability,
  upsertGroup,
  upsertMember,
} from './store.js';
import {
  describeError,
  ensurePrivateGroupTopic,
  sendText,
  type BotContext,
  type ChatThreadOptions,
  type TemplateRow,
} from './telegram.js';
import type { Worker } from './worker.js';

export const ALLOWED_UPDATES = [
  'message',
  'edited_message',
  'callback_query',
  'chat_join_request',
  'chat_member',
  'my_chat_member',
] as const;

export const DEFAULT_VERIFY_EMOJIS = ['🍎', '🍉', '🥭', '🍍', '🍌', '🥥', '🥝', '🥑', '🍇', '🍓', '🍊', '🍒'];
export const DEFAULT_VERIFY_PROMPT = 'Aap human hain ya bot? Kripya is emoji ko select karein: {emoji}';
export const DEFAULT_VERIFY_WRONG = '❌ Galat emoji! Dobara try karein.';

function pickChallenge(pool?: string[] | null): { target: string; options: string[] } {
  const unique = [...new Set((pool ?? []).map((e) => e.trim()).filter(Boolean))];
  const source = unique.length >= 4 ? [...unique] : [...DEFAULT_VERIFY_EMOJIS];
  // Fisher-Yates shuffle with crypto.randomInt
  for (let i = source.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [source[i], source[j]] = [source[j], source[i]];
  }
  const options = source.slice(0, 4);
  const target = options[randomInt(options.length)];
  return { target, options };
}

type Message = NonNullable<Update['message']>;

const isPresent = (m: { status: string; is_member?: boolean }) =>
  ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member === true);

export function createUpdateHandler(db: Db, botId: number, bot: BotContext, worker: Worker, privacyText: string) {
  const inFlight = new Map<number, Promise<void>>();

  /** Handles each update once per bot, even if Telegram delivers it again. A failed update stays unprocessed. */
  return function handle(update: Update): Promise<void> {
    let task = inFlight.get(update.update_id);
    if (!task) {
      task = (async () => {
        if (
          await db.one('SELECT 1 FROM telegram_updates WHERE bot_id = $1 AND update_id = $2', [botId, update.update_id])
        ) {
          return;
        }
        await route(update);
        await db.query('INSERT INTO telegram_updates (bot_id, update_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
          botId,
          update.update_id,
        ]);
      })().finally(() => inFlight.delete(update.update_id));
      inFlight.set(update.update_id, task);
    }
    return task;
  };

  async function route(update: Update) {
    if (update.callback_query) return onCallbackQuery(update.callback_query);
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
      await upsertGroup(q, req.chat, botId);
      await upsertMember(q, req.from, req.bio);
      await ensureMemberBot(q, botId, req.from.id);
      await q.query(
        `INSERT INTO memberships (chat_id, telegram_id, status, source, requested_at, invite_link, invite_link_name)
         VALUES ($1, $2, 'pending', 'join_request', $3, $4, $5)
         ON CONFLICT (chat_id, telegram_id) DO UPDATE SET
           status = 'pending', source = 'join_request', requested_at = EXCLUDED.requested_at,
           joined_at = NULL, left_at = NULL, invite_link = EXCLUDED.invite_link,
           invite_link_name = EXCLUDED.invite_link_name, deleted_at = NULL, updated_at = now()`,
        [req.chat.id, req.from.id, requestedAt, req.invite_link?.invite_link ?? null, req.invite_link?.name ?? null],
      );
      // A newer request replaces any unfinished one from the same person for this bot.
      await q.query(
        `UPDATE join_jobs SET state = 'done', approval_status = 'superseded'
         WHERE bot_id = $1 AND chat_id = $2 AND telegram_id = $3 AND state = 'queued' AND update_id <> $4`,
        [botId, req.chat.id, req.from.id, updateId],
      );
      await q.query(
        `INSERT INTO join_jobs (bot_id, update_id, chat_id, telegram_id, user_chat_id, requested_at, next_run_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (bot_id, update_id) DO NOTHING`,
        [botId, updateId, req.chat.id, req.from.id, req.user_chat_id, requestedAt, new Date()],
      );
    });
    void worker.kick();
  }

  async function onChatMember(change: NonNullable<Update['chat_member']>) {
    const user = change.new_chat_member.user;
    if (user.is_bot) return;
    const was = isPresent(change.old_chat_member);
    const is = isPresent(change.new_chat_member);
    await upsertGroup(db, change.chat, botId);
    await upsertMember(db, user);
    await ensureMemberBot(db, botId, user.id);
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

  async function tryAutoClaimGroup(
    chatId: number,
    groupTitle: string,
    actor: { id: number; username?: string },
    wasFreshlyAdded: boolean,
  ) {
    const grp = await db.one<{ is_approved: boolean }>(
      'SELECT is_approved FROM groups WHERE chat_id = $1 AND deleted_at IS NULL',
      [chatId],
    );
    if (!grp) return;
    // Never steal a group that is already assigned to an Admin.
    if (await db.one('SELECT 1 FROM admin_groups WHERE chat_id = $1', [chatId])) return;
    // If the group was already approved and the bot wasn't freshly added/re-added, leave it untouched.
    if (grp.is_approved && !wasFreshlyAdded) return;

    const actorUsername = actor.username?.trim().replace(/^@/, '') || null;

    const botRow = await db.one<{ owner_admin_id: number | null; username: string | null }>(
      'SELECT owner_admin_id, username FROM bots WHERE id = $1 AND deleted_at IS NULL',
      [botId],
    );

    let target: { id: number; username: string; max_groups: number } | undefined;

    if (botRow?.owner_admin_id != null) {
      // Dedicated bot assigned to a specific Admin: ONLY that Admin's linked Telegram @username (or ID)
      // can auto-connect groups for this bot to their portal.
      const owner = await db.one<{
        id: number;
        username: string;
        max_groups: number;
        telegram_id: number | null;
        telegram_username: string | null;
      }>(
        `SELECT id, username, max_groups, telegram_id, telegram_username
         FROM admins
         WHERE id = $1 AND role = 'admin' AND deleted_at IS NULL`,
        [botRow.owner_admin_id],
      );
      if (!owner) return;

      const hasExpectedIdentity = Boolean(owner.telegram_username || owner.telegram_id != null);
      const matchesId = owner.telegram_id != null && owner.telegram_id === actor.id;
      const matchesUsername =
        owner.telegram_username != null &&
        actorUsername != null &&
        owner.telegram_username.toLowerCase() === actorUsername.toLowerCase();

      if (!hasExpectedIdentity || !(matchesId || matchesUsername)) {
        const actorLabel = actorUsername ? `@${actorUsername}` : `Telegram ID ${actor.id}`;
        const botLabel = botRow.username ? `@${botRow.username}` : `Bot #${botId}`;
        const reason = !hasExpectedIdentity
          ? `owner Admin "${owner.username}" has no Telegram @username set`
          : `added by ${actorLabel}, expected ${owner.telegram_username ? `@${owner.telegram_username}` : `ID ${owner.telegram_id}`}`;
        await db.query(
          `INSERT INTO audit_logs (actor_id, actor_username, actor_role, action, category, target_type, target_id, target_label, summary, meta)
           VALUES ($1, $2, 'admin', 'group.unauthorized_adder', 'groups', 'group', $3, $4, $5, $6::text::jsonb)`,
          [
            owner.id,
            owner.username,
            String(chatId),
            groupTitle,
            `Held Telegram group "${groupTitle}" on ${botLabel} for Super Admin (${reason})`,
            JSON.stringify({
              botId,
              botUsername: botRow.username,
              chatId,
              addedByTelegramId: actor.id,
              addedByUsername: actorUsername,
              expectedTelegramUsername: owner.telegram_username,
              expectedTelegramId: owner.telegram_id,
            }),
          ],
        );
        return;
      }

      target = { id: owner.id, username: owner.username, max_groups: owner.max_groups };
    } else {
      // Shared (unassigned) bot:
      // If a Super Admin or Manager linked to this Telegram account added the bot, leave it owned by management.
      const matchedSuper = await db.one(
        `SELECT id FROM admins
         WHERE role IN ('super_admin', 'manager') AND deleted_at IS NULL
           AND (telegram_id = $1 OR ($2::text IS NOT NULL AND lower(telegram_username) = lower($2)))
         LIMIT 1`,
        [actor.id, actorUsername],
      );
      if (matchedSuper) return;

      // Priority 1: Match Admin by linked Telegram ID or @username.
      target = await db.one<{ id: number; username: string; max_groups: number }>(
        `SELECT id, username, max_groups FROM admins
         WHERE role = 'admin' AND deleted_at IS NULL
           AND (telegram_id = $1 OR ($2::text IS NOT NULL AND lower(telegram_username) = lower($2)))
         ORDER BY id ASC LIMIT 1`,
        [actor.id, actorUsername],
      );

      // Priority 2 (legacy single-admin fallback): Only when there is a single active Admin AND they haven't set a Telegram @username/ID.
      if (!target) {
        const admins = await db.query<{
          id: number;
          username: string;
          max_groups: number;
          telegram_id: number | null;
          telegram_username: string | null;
        }>(
          `SELECT id, username, max_groups, telegram_id, telegram_username
           FROM admins WHERE role = 'admin' AND deleted_at IS NULL ORDER BY id ASC LIMIT 2`,
        );
        if (admins.length === 1 && !admins[0].telegram_username && admins[0].telegram_id == null) {
          target = admins[0];
        }
      }
    }

    if (!target) return;

    const countRow = await db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
       WHERE ag.admin_id = $1 AND g.deleted_at IS NULL`,
      [target.id],
    );
    const used = countRow?.n ?? 0;

    if (used < target.max_groups) {
      await db.tx(async (q) => {
        await q.query(
          `UPDATE groups SET is_approved = true, created_by_admin_id = COALESCE(created_by_admin_id, $2), updated_at = now()
           WHERE chat_id = $1`,
          [chatId, target!.id],
        );
        await q.query('INSERT INTO admin_groups (admin_id, chat_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
          target!.id,
          chatId,
        ]);
      });
      await db.query(
        `INSERT INTO audit_logs (actor_id, actor_username, actor_role, action, category, target_type, target_id, target_label, summary, meta)
         VALUES ($1, $2, 'admin', 'group.auto_added', 'groups', 'group', $3, $4, $5, $6::text::jsonb)`,
        [
          target.id,
          target.username,
          String(chatId),
          groupTitle,
          `Auto-connected Telegram group "${groupTitle}" (${used + 1} / ${target.max_groups} limit)`,
          JSON.stringify({ botId, chatId, addedByTelegramId: actor.id, addedByUsername: actorUsername, used: used + 1, maxGroups: target.max_groups }),
        ],
      );
      return;
    }

    // Limit reached: leave `is_approved = false` so Super Admin decides whether to approve/assign or leave.
    await db.query(
      `INSERT INTO audit_logs (actor_id, actor_username, actor_role, action, category, target_type, target_id, target_label, summary, meta)
       VALUES ($1, $2, 'admin', 'group.limit_reached', 'groups', 'group', $3, $4, $5, $6::text::jsonb)`,
      [
        target.id,
        target.username,
        String(chatId),
        groupTitle,
        `Telegram group "${groupTitle}" held for Super Admin approval (group limit reached: ${used} / ${target.max_groups})`,
        JSON.stringify({ botId, chatId, addedByTelegramId: actor.id, addedByUsername: actorUsername, used, maxGroups: target.max_groups }),
      ],
    );
  }

  async function onMyChatMember(change: NonNullable<Update['my_chat_member']>) {
    if (change.chat.type === 'private') {
      const blocked = change.new_chat_member.status === 'kicked';
      await upsertMember(db, change.from);
      await setMemberBotReachability(db, botId, change.from.id, blocked ? 'blocked' : 'unblocked');
      return;
    }
    await upsertGroup(db, change.chat, botId);
    await setBotMembership(db, change.chat.id, change.new_chat_member as { status: string; can_invite_users?: boolean });
    if (['administrator', 'creator', 'member'].includes(change.new_chat_member.status)) {
      const wasFreshlyAdded = ['left', 'kicked'].includes(change.old_chat_member.status);
      await tryAutoClaimGroup(change.chat.id, change.chat.title || String(change.chat.id), change.from, wasFreshlyAdded);
    }
  }

  async function onPrivateMessage(msg: Message) {
    const from = msg.from;
    if (!from || from.is_bot) return;
    await upsertMember(db, from);
    await setMemberBotReachability(db, botId, from.id, 'reachable');

    const incomingThreadId = typeof msg.message_thread_id === 'number' ? msg.message_thread_id : null;
    const command = msg.text?.match(/^\/(\w+)(?:@\w+)?(?:\s+(\S+))?/);
    const grpPayloadMatch = command?.[1] === 'start' ? command[2]?.match(/^grp_(-\d+)$/) : null;

    let resolvedGroupChatId: number | null = null;
    let resolvedThreadId: number | null = incomingThreadId;
    let deepLinkGroup: { chat_id: number; title: string; template_id: number | null } | null = null;
    let topicThreadId: number | null = null;

    if (grpPayloadMatch) {
      const targetChatId = Number(grpPayloadMatch[1]);
      deepLinkGroup =
        (await db.one<{ chat_id: number; title: string; template_id: number | null }>(
          `SELECT chat_id, title, template_id FROM groups
           WHERE chat_id = $1 AND bot_id = $2 AND deleted_at IS NULL AND is_approved = true`,
          [targetChatId, botId],
        )) ?? null;
      if (deepLinkGroup) {
        resolvedGroupChatId = deepLinkGroup.chat_id;
        await db.query(
          'UPDATE member_bots SET active_group_chat_id = $3, updated_at = now() WHERE bot_id = $1 AND telegram_id = $2',
          [botId, from.id, deepLinkGroup.chat_id],
        );
        if (bot.api) {
          const topic = await ensurePrivateGroupTopic(
            db,
            botId,
            bot.api,
            from.id,
            deepLinkGroup.chat_id,
            deepLinkGroup.title,
          );
          topicThreadId = topic.threadId;
          if (topicThreadId) resolvedThreadId = topicThreadId;
        }
      }
    } else if (incomingThreadId) {
      const mapped = await db.one<{ group_chat_id: number }>(
        'SELECT group_chat_id FROM chat_group_topics WHERE bot_id = $1 AND telegram_id = $2 AND tg_thread_id = $3 LIMIT 1',
        [botId, from.id, incomingThreadId],
      );
      if (mapped) {
        resolvedGroupChatId = Number(mapped.group_chat_id);
        await db.query(
          'UPDATE member_bots SET active_group_chat_id = $3, updated_at = now() WHERE bot_id = $1 AND telegram_id = $2',
          [botId, from.id, resolvedGroupChatId],
        );
      }
    } else {
      const active = await db.one<{ active_group_chat_id: number | null }>(
        'SELECT active_group_chat_id FROM member_bots WHERE bot_id = $1 AND telegram_id = $2',
        [botId, from.id],
      );
      if (active?.active_group_chat_id) {
        resolvedGroupChatId = Number(active.active_group_chat_id);
      }
    }

    // Saved before any automatic reply, so the conversation stays in order.
    await saveChatMessage(db, {
      ...describeMessage(msg),
      botId,
      telegramId: from.id,
      groupChatId: resolvedGroupChatId,
      tgThreadId: resolvedThreadId,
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

    if (!command || !bot.api) return;
    const [, name, payload] = command;
    const threadOpts: ChatThreadOptions = {
      groupChatId: resolvedGroupChatId,
      messageThreadId: topicThreadId ?? incomingThreadId,
    };
    // Reply failures are logged, not thrown: retrying the update would not help the user.
    try {
      if (name === 'privacy') {
        return await sendText(db, botId, bot.api, msg.chat.id, 'auto', privacyText, undefined, undefined, threadOpts);
      }
      if (name !== 'start') return;
      if (deepLinkGroup) {
        await sendGroupDeepLinkReply(from.id, msg.chat.id, deepLinkGroup, {
          groupChatId: deepLinkGroup.chat_id,
          messageThreadId: topicThreadId,
        });
        if (topicThreadId && incomingThreadId !== topicThreadId && bot.info?.username) {
          const kb = new InlineKeyboard().url(
            `💬 Open ${deepLinkGroup.title.slice(0, 48)}`,
            `https://t.me/${bot.info.username}/${topicThreadId}`,
          );
          await bot.api
            .sendMessage(
              msg.chat.id,
              `📂 Your dedicated chat for <b>${escapeHtml(deepLinkGroup.title)}</b> is ready — tap below to continue there:`,
              {
                parse_mode: 'HTML',
                reply_markup: kb,
                ...(incomingThreadId ? { message_thread_id: incomingThreadId } : {}),
              },
            )
            .catch(() => {});
        }
        return;
      }
      if (await sendStartReply(from.id, msg.chat.id, payload, threadOpts)) return;
      await sendText(
        db,
        botId,
        bot.api,
        msg.chat.id,
        'auto',
        "✅ You're all set! You may now receive updates from us.\n\nSend /privacy to see what we store.",
        undefined,
        undefined,
        threadOpts,
      );
    } catch (err) {
      console.error('Could not reply to a private message:', describeError(err));
    }
  }

  /** Keeps the first version too, so admins can see what changed. Telegram does not report deletions. */
  async function onPrivateEdit(msg: Message) {
    const { text, entities } = describeMessage(msg);
    await db.query(
      `UPDATE chat_messages SET original_text = COALESCE(original_text, text), text = $4, entities = $5::text::jsonb,
         edited_at = $6, read_at = NULL
       WHERE bot_id = $1 AND telegram_id = $2 AND tg_message_id = $3 AND direction = 'in' AND text <> $4`,
      [botId, msg.chat.id, msg.message_id, text, JSON.stringify(entities), new Date((msg.edit_date ?? msg.date) * 1000)],
    );
  }

  type StartTemplateRow = TemplateRow & { group_id: number | null; group_title: string | null };

  async function deliverStartReply(
    telegramId: number,
    chatId: number,
    row: StartTemplateRow,
    thread?: ChatThreadOptions,
  ) {
    const member = await db.one('SELECT first_name, last_name, username FROM members WHERE telegram_id = $1', [
      telegramId,
    ]);
    const replyBody = row.start_reply.trim() || "✅ Verified! You're all set.";
    const log = { botId, telegramId, chatId: row.group_id, template: row, kind: 'start_reply' as const };
    try {
      const vars = buildVars(member ?? {}, row.group_title ?? '');
      await sendText(db, botId, bot.api!, chatId, 'start_reply', replyBody, vars, undefined, thread);
      await addLog(db, { ...log, status: 'sent' });
    } catch (err) {
      await addLog(db, { ...log, status: 'failed', detail: describeError(err) });
    }
  }

  async function sendEmojiChallenge(
    telegramId: number,
    chatId: number,
    row: StartTemplateRow,
    thread?: ChatThreadOptions,
  ) {
    const { target, options } = pickChallenge(row.verify_emojis);
    await db.query(
      `UPDATE verification_challenges SET status = 'superseded', updated_at = now()
       WHERE bot_id = $1 AND telegram_id = $2 AND status = 'pending'`,
      [botId, telegramId],
    );
    const created = await db.one<{ id: number }>(
      `INSERT INTO verification_challenges (bot_id, telegram_id, template_id, group_id, group_title, target_emoji, options)
       VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb) RETURNING id`,
      [botId, telegramId, row.id, row.group_id, row.group_title ?? '', target, JSON.stringify(options)],
    );
    const kb = new InlineKeyboard();
    options.forEach((emoji, idx) => kb.text(emoji, `ev:${created!.id}:${idx}`));
    const member = await db.one('SELECT first_name, last_name, username FROM members WHERE telegram_id = $1', [
      telegramId,
    ]);
    const promptTpl = (row.verify_prompt || DEFAULT_VERIFY_PROMPT).trim();
    const promptText = promptTpl.includes('{emoji}') ? promptTpl.replaceAll('{emoji}', target) : `${promptTpl} ${target}`;
    const vars = buildVars(member ?? {}, row.group_title ?? '');
    const sent = await sendText(db, botId, bot.api!, chatId, 'auto', promptText, vars, kb, thread);
    await db.query('UPDATE verification_challenges SET message_id = $2 WHERE id = $1', [created!.id, sent.message_id]);
  }

  async function onCallbackQuery(cq: NonNullable<Update['callback_query']>) {
    if (!bot.api) return;
    const data = cq.data ?? '';
    const match = data.match(/^ev:(\d+):(\d)$/);
    if (!match) {
      await bot.api.answerCallbackQuery(cq.id).catch(() => {});
      return;
    }
    const challengeId = Number(match[1]);
    const chosenIdx = Number(match[2]);
    const telegramId = cq.from.id;
    const chatId = cq.message?.chat.id ?? telegramId;

    await upsertMember(db, cq.from);
    await setMemberBotReachability(db, botId, telegramId, 'reachable');

    const ch = await db.one<{
      id: number;
      template_id: number;
      group_id: number | null;
      group_title: string;
      target_emoji: string;
      options: string[];
      message_id: number | null;
      status: string;
    }>(
      `SELECT id, template_id, group_id, group_title, target_emoji, options, message_id, status
       FROM verification_challenges WHERE id = $1 AND bot_id = $2 AND telegram_id = $3`,
      [challengeId, botId, telegramId],
    );
    if (!ch || ch.status !== 'pending') {
      await bot.api.answerCallbackQuery(cq.id, { text: 'This verification has already been completed or expired.' }).catch(() => {});
      return;
    }

    const tpl = await db.one<TemplateRow>('SELECT * FROM templates WHERE id = $1 AND deleted_at IS NULL', [ch.template_id]);
    const chosen = ch.options[chosenIdx];
    const clearButtons = async () => {
      const msgId = cq.message?.message_id ?? ch.message_id;
      if (msgId) {
        await bot.api!.editMessageReplyMarkup(chatId, msgId, { reply_markup: { inline_keyboard: [] } }).catch(() => {});
      }
    };

    const cqThreadId =
      cq.message && 'message_thread_id' in cq.message && typeof cq.message.message_thread_id === 'number'
        ? cq.message.message_thread_id
        : null;
    const cqThread: ChatThreadOptions = {
      groupChatId: cqThreadId && ch.group_id ? ch.group_id : null,
      messageThreadId: cqThreadId,
    };

    if (chosen === ch.target_emoji) {
      await db.query(`UPDATE verification_challenges SET status = 'passed', updated_at = now() WHERE id = $1`, [ch.id]);
      await bot.api.answerCallbackQuery(cq.id, { text: '✅ Verified!' }).catch(() => {});
      await clearButtons();
      if (tpl) {
        await deliverStartReply(
          telegramId,
          chatId,
          {
            ...tpl,
            group_id: ch.group_id,
            group_title: ch.group_title || null,
          },
          cqThread,
        );
        // Optional: also approve their pending group join request once verified as human.
        if (tpl.verify_approve_join && ch.group_id) {
          const pending = await db.one<{ id: number }>(
            `SELECT id FROM memberships WHERE chat_id = $1 AND telegram_id = $2 AND status = 'pending' AND deleted_at IS NULL`,
            [ch.group_id, telegramId],
          );
          if (pending) {
            try {
              await bot.api.approveChatJoinRequest(ch.group_id, telegramId);
              await markJoined(db, ch.group_id, telegramId);
              await db.query(
                `UPDATE join_jobs SET approval_status = 'approved'
                 WHERE chat_id = $1 AND telegram_id = $2 AND approval_status IN ('waiting_manual', 'failed')`,
                [ch.group_id, telegramId],
              );
            } catch (err) {
              if (err instanceof GrammyError && /USER_ALREADY_PARTICIPANT/.test(err.description)) {
                await markJoined(db, ch.group_id, telegramId);
              }
            }
          }
        }
      }
      return;
    }

    // Wrong emoji tapped: notify user and send a fresh randomized emoji challenge.
    await db.query(`UPDATE verification_challenges SET status = 'failed', updated_at = now() WHERE id = $1`, [ch.id]);
    const wrongText = (tpl?.verify_wrong_text || DEFAULT_VERIFY_WRONG).slice(0, 190);
    await bot.api.answerCallbackQuery(cq.id, { text: wrongText }).catch(() => {});
    await clearButtons();
    if (tpl) {
      await sendEmojiChallenge(
        telegramId,
        chatId,
        {
          ...tpl,
          group_id: ch.group_id,
          group_title: ch.group_title || null,
        },
        cqThread,
      );
    }
  }

  async function sendGroupDeepLinkReply(
    telegramId: number,
    chatId: number,
    grp: { chat_id: number; title: string; template_id: number | null },
    thread: ChatThreadOptions,
  ) {
    if (grp.template_id) {
      const tpl = await db.one<TemplateRow>(
        'SELECT * FROM templates WHERE id = $1 AND deleted_at IS NULL AND is_active = true',
        [grp.template_id],
      );
      if (tpl && tpl.verify_enabled) {
        await sendEmojiChallenge(telegramId, chatId, { ...tpl, group_id: grp.chat_id, group_title: grp.title }, thread);
        return;
      }
      if (tpl && tpl.start_reply.trim()) {
        await deliverStartReply(telegramId, chatId, { ...tpl, group_id: grp.chat_id, group_title: grp.title }, thread);
        return;
      }
    }
    const member = await db.one('SELECT first_name, last_name, username FROM members WHERE telegram_id = $1', [
      telegramId,
    ]);
    const vars = buildVars(member ?? {}, grp.title);
    await sendText(
      db,
      botId,
      bot.api!,
      chatId,
      'auto',
      `👋 Welcome to <b>{group_name}</b>!\n\nSend your message here and our team will reply shortly.`,
      vars,
      undefined,
      thread,
    );
  }

  /** Sends the follow-up (or emoji human verification first) promised by a template's Start button. */
  async function sendStartReply(telegramId: number, chatId: number, payload?: string, thread?: ChatThreadOptions) {
    const explicitId = payload ? Number(payload.match(/^w_(\d{1,9})$/)?.[1]) : 0;
    if (payload && !explicitId) return false;

    const row = explicitId
      ? await db.one<StartTemplateRow>(
          `SELECT t.*, l.chat_id AS group_id, g.title AS group_title FROM message_logs l
           JOIN templates t ON t.id = l.template_id AND t.deleted_at IS NULL
           LEFT JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
           WHERE l.bot_id = $1 AND l.telegram_id = $2 AND l.template_id = $3 AND l.status = 'sent'
             AND l.kind IN ('welcome', 'test', 'scheduled') AND l.deleted_at IS NULL
           ORDER BY l.id DESC LIMIT 1`,
          [botId, telegramId, explicitId],
        )
      : await db.one<StartTemplateRow>(
          `SELECT t.*, l.chat_id AS group_id, g.title AS group_title FROM message_logs l
           JOIN templates t ON t.id = l.template_id AND t.deleted_at IS NULL AND t.verify_enabled = true
           LEFT JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
           WHERE l.bot_id = $1 AND l.telegram_id = $2 AND l.status = 'sent'
             AND l.kind IN ('welcome', 'test', 'scheduled') AND l.deleted_at IS NULL
           ORDER BY l.id DESC LIMIT 1`,
          [botId, telegramId],
        );

    if (!row) return false;
    if (row.verify_enabled) {
      await sendEmojiChallenge(telegramId, chatId, row, thread);
      return true;
    }
    if (!row.start_reply.trim()) return false;
    await deliverStartReply(telegramId, chatId, row, thread);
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
    await upsertGroup(db, msg.chat, botId);

    // Record people the bot sees, including members who joined before it was added.
    const joining = msg.new_chat_members ?? [];
    const sender = msg.from && !msg.sender_chat && !msg.left_chat_member ? [msg.from] : [];
    for (const user of joining.length ? joining : sender) {
      if (user.is_bot) continue;
      await upsertMember(db, user);
      await ensureMemberBot(db, botId, user.id);
      const inserted = await db.query(
        `INSERT INTO memberships (chat_id, telegram_id, status, source, joined_at) VALUES ($1, $2, 'joined', $3, $4)
         ON CONFLICT (chat_id, telegram_id) DO NOTHING RETURNING id`,
        [msg.chat.id, user.id, joining.length ? 'direct' : 'activity', joining.length ? new Date(msg.date * 1000) : null],
      );
      if (!inserted.length) await markJoined(db, msg.chat.id, user.id);
    }
  }
}
