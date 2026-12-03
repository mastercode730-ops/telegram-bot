import type { FastifyInstance } from 'fastify';
import { GrammyError } from 'grammy';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { TEXT_LIMIT } from '../format.js';
import {
  canAccessGroup,
  canAccessMember,
  canViewMemberDetails,
  hasGlobalScope,
  resolveMemberTelegramId,
  type AuthAdmin,
} from '../rbac.js';
import { setMemberBotReachability } from '../store.js';
import { ensurePrivateGroupTopic, sendReply } from '../telegram.js';
import { ApiError, connectedBot, filters, idParam, type Deps } from './common.js';

/** Telegram only lets bots download files up to 20 MB. */
const MAX_DOWNLOAD = 20 * 1024 * 1024;

export function servedType(kind: string, mime: string | null) {
  if (kind === 'photo') return 'image/jpeg';
  if (kind === 'voice') return 'audio/ogg';
  if (kind === 'video_note') return 'video/mp4';
  if (kind === 'sticker' && (mime === 'image/webp' || mime === 'video/webm')) return mime;
  if (kind === 'audio' && mime && ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/x-m4a'].includes(mime)) return mime;
  if ((kind === 'video' || kind === 'animation') && mime && ['video/mp4', 'video/webm'].includes(mime)) return mime;
  return null;
}

/** Checks that the admin has an assigned approved group owned by the same bot as the chat message. */
const adminChatBotScopeSql = (adminId: number, memberAlias = 'm', botCol = 'c.bot_id') => `EXISTS (
  SELECT 1 FROM memberships sx
  JOIN admin_groups sag ON sag.chat_id = sx.chat_id
  JOIN groups sg ON sg.chat_id = sx.chat_id
  WHERE sx.telegram_id = ${memberAlias}.telegram_id
    AND sx.deleted_at IS NULL
    AND sg.deleted_at IS NULL
    AND sg.is_approved = true
    AND sg.bot_id = ${botCol}
    AND sag.admin_id = ${Number(adminId)}
)`;

export function chatRoutes(app: FastifyInstance, { db, bots }: Deps) {
  async function resolveChatContext(
    admin: AuthAdmin,
    idOrRef: number,
    requestedBotId?: number | null,
    requestedGroupId?: number | null,
  ) {
    const telegramId = await resolveMemberTelegramId(db, admin, idOrRef);
    if (!telegramId) {
      if (!canViewMemberDetails(admin)) {
        const existsByTg = await db.one('SELECT 1 FROM members WHERE telegram_id = $1 AND deleted_at IS NULL', [idOrRef]);
        if (existsByTg) throw new ApiError(403, 'You do not have access to this chat');
      }
      throw new ApiError(404, 'This person is not in your database');
    }

    const scopedGroupId = requestedGroupId && requestedGroupId !== 0 ? requestedGroupId : null;
    let botId = requestedBotId ?? null;

    if (scopedGroupId) {
      const grpRow = await db.one<{ bot_id: number | null }>('SELECT bot_id FROM groups WHERE chat_id = $1 AND deleted_at IS NULL', [
        scopedGroupId,
      ]);
      if (!botId && grpRow?.bot_id) botId = grpRow.bot_id;
    }

    if (!botId) {
      // Pick the latest bot that exchanged messages with this person (scoped for Admins), or fall back to primary.
      const latest = hasGlobalScope(admin)
        ? await db.one<{ bot_id: number }>(
            'SELECT bot_id FROM chat_messages WHERE telegram_id = $1 AND deleted_at IS NULL AND bot_id IS NOT NULL ORDER BY id DESC LIMIT 1',
            [telegramId],
          )
        : await db.one<{ bot_id: number }>(
            `SELECT cm.bot_id FROM chat_messages cm
             WHERE cm.telegram_id = $1 AND cm.deleted_at IS NULL AND cm.bot_id IS NOT NULL
               AND (
                 (cm.group_chat_id IS NOT NULL AND EXISTS (
                   SELECT 1 FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
                   WHERE ag.admin_id = $2 AND ag.chat_id = cm.group_chat_id AND g.deleted_at IS NULL AND g.is_approved = true
                 ))
                 OR EXISTS (
                   SELECT 1 FROM memberships sx JOIN admin_groups ag ON ag.chat_id = sx.chat_id
                   JOIN groups g ON g.chat_id = sx.chat_id
                   WHERE sx.telegram_id = $1 AND sx.deleted_at IS NULL AND g.deleted_at IS NULL
                     AND g.is_approved = true AND g.bot_id = cm.bot_id AND ag.admin_id = $2
                 )
               )
             ORDER BY cm.id DESC LIMIT 1`,
            [telegramId, admin.id],
          );
      botId = latest?.bot_id ?? null;
      if (!botId) {
        const grp = hasGlobalScope(admin)
          ? await db.one<{ bot_id: number }>(
              `SELECT g.bot_id FROM memberships x JOIN groups g ON g.chat_id = x.chat_id
               WHERE x.telegram_id = $1 AND x.deleted_at IS NULL AND g.deleted_at IS NULL AND g.bot_id IS NOT NULL
               ORDER BY x.updated_at DESC LIMIT 1`,
              [telegramId],
            )
          : await db.one<{ bot_id: number }>(
              `SELECT g.bot_id FROM memberships x JOIN groups g ON g.chat_id = x.chat_id
               JOIN admin_groups ag ON ag.chat_id = g.chat_id AND ag.admin_id = $2
               WHERE x.telegram_id = $1 AND x.deleted_at IS NULL AND g.deleted_at IS NULL AND g.is_approved = true AND g.bot_id IS NOT NULL
               ORDER BY x.updated_at DESC LIMIT 1`,
              [telegramId, admin.id],
            );
        botId = grp?.bot_id ?? bots.getPrimary()?.id ?? null;
      }
    }

    if (!hasGlobalScope(admin)) {
      if (scopedGroupId) {
        const okGroup = await canAccessGroup(db, admin, scopedGroupId);
        if (!okGroup) throw new ApiError(403, 'You do not have access to this group chat');
      } else {
        const ok = botId
          ? Boolean(
              await db.one(
                `SELECT 1 FROM memberships x JOIN admin_groups ag ON ag.chat_id = x.chat_id
                 JOIN groups g ON g.chat_id = x.chat_id
                 WHERE x.telegram_id = $1 AND x.deleted_at IS NULL AND g.deleted_at IS NULL
                   AND g.is_approved = true AND g.bot_id = $2 AND ag.admin_id = $3
                 UNION ALL
                 SELECT 1 FROM chat_messages cm JOIN admin_groups ag ON ag.chat_id = cm.group_chat_id
                 JOIN groups g ON g.chat_id = cm.group_chat_id
                 WHERE cm.telegram_id = $1 AND cm.bot_id = $2 AND cm.deleted_at IS NULL
                   AND g.deleted_at IS NULL AND g.is_approved = true AND ag.admin_id = $3
                 LIMIT 1`,
                [telegramId, botId, admin.id],
              ),
            )
          : await canAccessMember(db, admin, telegramId);
        if (!ok) throw new ApiError(403, 'You do not have access to this chat');
      }
    }

    if (!botId) throw new ApiError(503, 'No Telegram bot is configured yet');
    return { telegramId, botId };
  }

  app.get('/chats/unread', { config: { permission: 'chat:access' } }, async (req) => {
    const admin = req.admin!;
    const { botId } = z.object({ botId: z.coerce.number().int().optional() }).parse(req.query);
    const f = filters();
    f.add(`cm.direction = 'in' AND cm.read_at IS NULL AND cm.deleted_at IS NULL AND m.deleted_at IS NULL AND ?::boolean`, true);
    if (botId) f.add('cm.bot_id = ?', botId);
    if (!hasGlobalScope(admin)) {
      f.add(
        `(
          (cm.group_chat_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
            WHERE ag.admin_id = ${Number(admin.id)} AND ag.chat_id = cm.group_chat_id
              AND g.deleted_at IS NULL AND g.is_approved = true
          ))
          OR (cm.group_chat_id IS NULL AND ${adminChatBotScopeSql(admin.id, 'm', 'cm.bot_id')})
        ) AND ?::boolean`,
        true,
      );
    }
    return db.one<{ messages: number; chats: number }>(
      `SELECT count(*) AS messages, count(DISTINCT (cm.bot_id, cm.telegram_id, COALESCE(cm.group_chat_id, 0))) AS chats
       FROM chat_messages cm
       JOIN members m ON m.telegram_id = cm.telegram_id
       ${f.where()}`,
      f.params,
    );
  });

  app.get('/chats', { config: { permission: 'chat:access' } }, async (req) => {
    const admin = req.admin!;
    const showDetails = canViewMemberDetails(admin);
    const q = z
      .object({
        search: z.string().trim().max(100).optional(),
        filter: z.enum(['all', 'unread', 'wrote']).default('all'),
        botId: z.coerce.number().int().optional(),
        groupId: z.coerce.number().int().optional(),
        limit: z.coerce.number().int().min(1).max(1000).default(30),
      })
      .parse(req.query);
    const f = filters();
    f.add('m.deleted_at IS NULL AND ?::boolean', true);
    if (q.botId) f.add('c.bot_id = ?', q.botId);
    if (q.groupId !== undefined) {
      f.add(
        `(c.group_key = ? OR (c.group_key = 0 AND EXISTS (
           SELECT 1 FROM memberships mg
           JOIN groups gg ON gg.chat_id = mg.chat_id AND gg.deleted_at IS NULL
           ${hasGlobalScope(admin) ? '' : `JOIN admin_groups mag ON mag.chat_id = mg.chat_id AND mag.admin_id = ${Number(admin.id)} AND gg.is_approved = true`}
           WHERE mg.telegram_id = m.telegram_id AND mg.deleted_at IS NULL AND mg.chat_id = ?
         )))`,
        q.groupId,
      );
    }
    if (!hasGlobalScope(admin)) {
      f.add(
        `(
          (c.group_key <> 0 AND EXISTS (
            SELECT 1 FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
            WHERE ag.admin_id = ${Number(admin.id)} AND ag.chat_id = c.group_key
              AND g.deleted_at IS NULL AND g.is_approved = true
          ))
          OR (c.group_key = 0 AND ${adminChatBotScopeSql(admin.id, 'm', 'c.bot_id')})
        ) AND ?::boolean`,
        true,
      );
    }
    if (q.search) {
      const term = q.search.replace(/^@/, '').replace(/[\\%_]/g, '\\$&');
      if (showDetails) {
        f.add(
          `(m.first_name || ' ' || COALESCE(m.last_name, '') ILIKE ? OR m.username ILIKE ? OR m.telegram_id::text LIKE ? OR COALESCE(cg.title, '') ILIKE ?
            OR EXISTS (SELECT 1 FROM chat_messages s WHERE s.bot_id = c.bot_id AND s.telegram_id = m.telegram_id AND COALESCE(s.group_chat_id, 0) = c.group_key AND s.deleted_at IS NULL AND s.text ILIKE ?))`,
          `%${term}%`,
        );
      } else {
        f.add(
          `(m.first_name ILIKE ? OR COALESCE(cg.title, '') ILIKE ?
            OR EXISTS (SELECT 1 FROM chat_messages s WHERE s.bot_id = c.bot_id AND s.telegram_id = m.telegram_id AND COALESCE(s.group_chat_id, 0) = c.group_key AND s.deleted_at IS NULL AND s.text ILIKE ?))`,
          `%${term}%`,
        );
      }
    }
    if (q.filter !== 'all') {
      f.add(
        `EXISTS (SELECT 1 FROM chat_messages u WHERE u.bot_id = c.bot_id AND u.telegram_id = m.telegram_id AND COALESCE(u.group_chat_id, 0) = c.group_key AND u.deleted_at IS NULL AND u.direction = 'in'
           AND (NOT ?::boolean OR u.read_at IS NULL))`,
        q.filter === 'unread',
      );
    }
    const from = `FROM (SELECT bot_id, telegram_id, COALESCE(group_chat_id, 0) AS group_key, max(id) AS last_id,
        count(*) FILTER (WHERE direction = 'in' AND read_at IS NULL) AS unread
        FROM chat_messages WHERE deleted_at IS NULL AND bot_id IS NOT NULL GROUP BY bot_id, telegram_id, COALESCE(group_chat_id, 0)) c
      JOIN members m ON m.telegram_id = c.telegram_id
      JOIN chat_messages l ON l.id = c.last_id
      LEFT JOIN bots b ON b.id = c.bot_id
      LEFT JOIN groups cg ON cg.chat_id = c.group_key AND cg.deleted_at IS NULL
      LEFT JOIN member_bots mb ON mb.bot_id = c.bot_id AND mb.telegram_id = m.telegram_id ${f.where()}`;
    const total = await db.one<{ n: number }>(`SELECT count(*) AS n ${from}`, f.params);
    const items = await db.query(
      `SELECT c.bot_id, b.name AS bot_name, b.username AS bot_username,
         NULLIF(c.group_key, 0) AS group_chat_id, cg.title AS group_title,
         ${
           showDetails
             ? 'm.telegram_id, m.first_name, m.last_name, m.username'
             : 'm.ref_id AS telegram_id, m.first_name, NULL::text AS last_name, NULL::text AS username'
         }, COALESCE(mb.reachability, m.reachability) AS reachability, c.unread,
         l.direction AS last_direction, l.kind AS last_kind, left(l.text, 160) AS last_text, l.created_at AS last_at
       ${from} ORDER BY c.last_id DESC LIMIT ${q.limit}`,
      f.params,
    );
    return { items, total: total!.n };
  });

  app.get('/chats/:id', { config: { permission: 'chat:access' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { limit, botId: qBotId, groupId: qGroupId } = z
      .object({
        limit: z.coerce.number().int().min(1).max(5000).default(60),
        botId: z.coerce.number().int().optional(),
        groupId: z.coerce.number().int().optional(),
      })
      .parse(req.query);
    const admin = req.admin!;
    const showDetails = canViewMemberDetails(admin);
    const { telegramId, botId } = await resolveChatContext(admin, id, qBotId, qGroupId);

    const member = await db.one(
      `SELECT ${
         showDetails
           ? 'm.telegram_id, m.first_name, m.last_name, m.username'
           : 'm.ref_id AS telegram_id, m.first_name, NULL::text AS last_name, NULL::text AS username'
       }, COALESCE(mb.reachability, m.reachability) AS reachability
       FROM members m
       LEFT JOIN member_bots mb ON mb.bot_id = $2 AND mb.telegram_id = m.telegram_id
       WHERE m.telegram_id = $1 AND m.deleted_at IS NULL`,
      [telegramId, botId],
    );
    if (!member) throw new ApiError(404, 'This person is not in your database');
    const botRow = await db.one<{ id: number; name: string; username: string | null }>(
      'SELECT id, name, username FROM bots WHERE id = $1',
      [botId],
    );
    const groupRow =
      qGroupId && qGroupId !== 0
        ? await db.one<{ chat_id: number; title: string }>('SELECT chat_id, title FROM groups WHERE chat_id = $1', [
            qGroupId,
          ])
        : null;

    const groupClause =
      qGroupId === undefined
        ? ''
        : qGroupId === 0
          ? ' AND group_chat_id IS NULL'
          : ' AND group_chat_id = $4';
    const msgParams = qGroupId !== undefined && qGroupId !== 0 ? [botId, telegramId, limit, qGroupId] : [botId, telegramId, limit];
    const rows = await db.query(
      `SELECT * FROM (
         SELECT id, direction, source, tg_message_id, kind, text, entities, file_name, mime_type, file_size, meta, buttons,
           reply_to_tg_id, admin_name, original_text, edited_at, read_at, created_at, file_id IS NOT NULL AS has_file
         FROM chat_messages WHERE bot_id = $1 AND telegram_id = $2 AND deleted_at IS NULL${groupClause} ORDER BY id DESC LIMIT $3
       ) latest ORDER BY id`,
      msgParams,
    );
    const totalParams = qGroupId !== undefined && qGroupId !== 0 ? [botId, telegramId, qGroupId] : [botId, telegramId];
    const totalGroupClause =
      qGroupId === undefined
        ? ''
        : qGroupId === 0
          ? ' AND group_chat_id IS NULL'
          : ' AND group_chat_id = $3';
    const total = await db.one<{ n: number }>(
      `SELECT count(*) AS n FROM chat_messages WHERE bot_id = $1 AND telegram_id = $2 AND deleted_at IS NULL${totalGroupClause}`,
      totalParams,
    );
    const messages = rows.map((r) => ({
      ...r,
      inline_type: r.has_file ? servedType(r.kind, r.mime_type) : null,
      too_large: Number(r.file_size ?? 0) > MAX_DOWNLOAD,
    }));
    return {
      bot: botRow ? { id: botRow.id, name: botRow.name, username: botRow.username } : null,
      group: groupRow ? { chat_id: Number(groupRow.chat_id), title: groupRow.title } : null,
      member,
      messages,
      total: total!.n,
    };
  });

  app.post('/chats/:id/read', { config: { permission: 'chat:access' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { upTo, botId: bodyBotId, groupId: bodyGroupId } = z
      .object({
        upTo: z.number().int(),
        botId: z.coerce.number().int().optional(),
        groupId: z.coerce.number().int().optional(),
      })
      .parse(req.body);
    const { telegramId, botId } = await resolveChatContext(req.admin!, id, bodyBotId, bodyGroupId);
    if (bodyGroupId !== undefined && bodyGroupId !== 0) {
      await db.query(
        `UPDATE chat_messages SET read_at = now()
         WHERE bot_id = $1 AND telegram_id = $2 AND id <= $3 AND group_chat_id = $4 AND direction = 'in' AND read_at IS NULL AND deleted_at IS NULL`,
        [botId, telegramId, upTo, bodyGroupId],
      );
    } else if (bodyGroupId === 0) {
      await db.query(
        `UPDATE chat_messages SET read_at = now()
         WHERE bot_id = $1 AND telegram_id = $2 AND id <= $3 AND group_chat_id IS NULL AND direction = 'in' AND read_at IS NULL AND deleted_at IS NULL`,
        [botId, telegramId, upTo],
      );
    } else {
      await db.query(
        `UPDATE chat_messages SET read_at = now()
         WHERE bot_id = $1 AND telegram_id = $2 AND id <= $3 AND direction = 'in' AND read_at IS NULL AND deleted_at IS NULL`,
        [botId, telegramId, upTo],
      );
    }
    return { ok: true };
  });

  app.post('/chats/:id/messages', { config: { permission: 'chat:access' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { text, botId: bodyBotId, groupId: bodyGroupId } = z
      .object({
        text: z
          .string()
          .trim()
          .min(1, 'Write a message')
          .max(TEXT_LIMIT, `Telegram allows up to ${TEXT_LIMIT} characters`),
        botId: z.coerce.number().int().optional(),
        groupId: z.coerce.number().int().optional(),
      })
      .parse(req.body);
    const scopedGroupId = bodyGroupId && bodyGroupId !== 0 ? bodyGroupId : null;
    const { telegramId, botId } = await resolveChatContext(req.admin!, id, bodyBotId, scopedGroupId);
    const member = await db.one<{ first_name: string; reachability: string }>(
      `SELECT m.first_name, COALESCE(mb.reachability, m.reachability) AS reachability
       FROM members m
       LEFT JOIN member_bots mb ON mb.bot_id = $2 AND mb.telegram_id = m.telegram_id
       WHERE m.telegram_id = $1 AND m.deleted_at IS NULL`,
      [telegramId, botId],
    );
    if (!member) throw new ApiError(404, 'This person is not in your database');
    if (member.reachability === 'blocked') throw new ApiError(409, 'This person has blocked the bot');
    if (member.reachability !== 'reachable') {
      throw new ApiError(409, 'You can reply after this person presses Start or sends the bot a message');
    }
    const { api, info } = connectedBot(bots, botId);

    let messageThreadId: number | null = null;
    let groupTitle: string | null = null;
    if (scopedGroupId) {
      const grp = await db.one<{ title: string }>('SELECT title FROM groups WHERE chat_id = $1', [scopedGroupId]);
      groupTitle = grp?.title ?? null;
      const topicRow = await db.one<{ tg_thread_id: number | null }>(
        'SELECT tg_thread_id FROM chat_group_topics WHERE bot_id = $1 AND telegram_id = $2 AND group_chat_id = $3',
        [botId, telegramId, scopedGroupId],
      );
      if (topicRow?.tg_thread_id) {
        messageThreadId = Number(topicRow.tg_thread_id);
      } else if (groupTitle) {
        const ensured = await ensurePrivateGroupTopic(db, botId, api, telegramId, scopedGroupId, groupTitle);
        messageThreadId = ensured.threadId;
      }
    }

    try {
      await sendReply(db, botId, api, telegramId, text, req.admin!.username, {
        groupChatId: scopedGroupId,
        messageThreadId,
        groupTitle,
      });
    } catch (err) {
      if (err instanceof GrammyError && err.error_code === 403 && /blocked/i.test(err.description)) {
        await setMemberBotReachability(db, botId, telegramId, 'blocked');
        throw new ApiError(409, 'This person has blocked the bot');
      }
      throw err;
    }
    const preview = text.length > 100 ? `${text.slice(0, 100)}…` : text;
    await recordAudit(db, req, {
      action: 'chat.replied',
      category: 'chats',
      summary: `Replied to ${member.first_name}${groupTitle ? ` (${groupTitle})` : ''} via @${info.username}: "${preview}"`,
      targetType: 'member',
      targetId: telegramId,
      targetLabel: member.first_name,
      meta: { botId, botUsername: info.username, groupChatId: scopedGroupId, messageLength: text.length, preview },
    });
    return { ok: true };
  });

  app.get('/chats/files/:id', { config: { permission: 'chat:access' } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const row = await db.one<{
      bot_id: number | null;
      group_chat_id: number | null;
      telegram_id: number;
      kind: string;
      file_id: string | null;
      file_name: string | null;
      mime_type: string | null;
      file_size: number | null;
    }>(
      'SELECT bot_id, group_chat_id, telegram_id, kind, file_id, file_name, mime_type, file_size FROM chat_messages WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    if (!row?.file_id) throw new ApiError(404, 'File not found');
    if (!hasGlobalScope(req.admin!)) {
      const ok = row.group_chat_id
        ? await canAccessGroup(db, req.admin!, Number(row.group_chat_id))
        : row.bot_id
          ? Boolean(
              await db.one(
                `SELECT 1 FROM memberships x JOIN admin_groups ag ON ag.chat_id = x.chat_id
                 JOIN groups g ON g.chat_id = x.chat_id
                 WHERE x.telegram_id = $1 AND x.deleted_at IS NULL AND g.deleted_at IS NULL
                   AND g.is_approved = true AND g.bot_id = $2 AND ag.admin_id = $3`,
                [row.telegram_id, row.bot_id, req.admin!.id],
              ),
            )
          : await canAccessMember(db, req.admin!, row.telegram_id);
      if (!ok) throw new ApiError(403, 'You do not have access to this file');
    }
    const tooLarge = () => new ApiError(413, 'Telegram only lets bots download files up to 20 MB');
    if (Number(row.file_size ?? 0) > MAX_DOWNLOAD) throw tooLarge();

    const { api, download } = connectedBot(bots, row.bot_id);
    const file = await api.getFile(row.file_id);
    if (!file.file_path || !download) throw new ApiError(502, 'Telegram did not provide the file');
    // The download URL contains the bot token, so errors must not repeat it.
    const res = await download(file.file_path).catch(() => null);
    if (!res?.ok) throw new ApiError(502, 'Could not download the file from Telegram');
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > MAX_DOWNLOAD) throw tooLarge();

    const type = servedType(row.kind, row.mime_type);
    const extension = file.file_path.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] ?? '';
    const name = row.file_name ?? `${row.kind}-${id}${extension}`;
    const asDownload = !type || (req.query as { download?: string }).download === '1';
    reply
      .type(type ?? 'application/octet-stream')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Cache-Control', 'private, max-age=3600')
      .header(
        'Content-Disposition',
        `${asDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(Buffer.from(name).toString()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      )
      .header('Accept-Ranges', 'bytes');

    // Browsers ask for byte ranges to seek in audio and video.
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : data.length - 1, data.length - 1);
      if (start > end) return reply.status(416).header('Content-Range', `bytes */${data.length}`).send();
      return reply
        .status(206)
        .header('Content-Range', `bytes ${start}-${end}/${data.length}`)
        .send(data.subarray(start, end + 1));
    }
    return reply.send(data);
  });
}
