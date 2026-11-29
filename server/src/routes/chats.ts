import type { FastifyInstance } from 'fastify';
import { GrammyError } from 'grammy';
import { z } from 'zod';
import { TEXT_LIMIT } from '../format.js';
import {
  canAccessMember,
  canViewMemberDetails,
  isSuperAdmin,
  resolveMemberTelegramId,
  type AuthAdmin,
} from '../rbac.js';
import { sendReply } from '../telegram.js';
import { ApiError, connectedBot, filters, idParam, type Deps } from './common.js';

/** Telegram only lets bots download files up to 20 MB. */
const MAX_DOWNLOAD = 20 * 1024 * 1024;

/**
 * Files come from strangers, so only known media types are shown in the browser. The type is chosen
 * here from what Telegram says the message is; everything else is downloaded as an opaque file.
 */
export function servedType(kind: string, mime: string | null) {
  if (kind === 'photo') return 'image/jpeg';
  if (kind === 'voice') return 'audio/ogg';
  if (kind === 'video_note') return 'video/mp4';
  if (kind === 'sticker' && (mime === 'image/webp' || mime === 'video/webm')) return mime;
  if (kind === 'audio' && mime && ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/x-m4a'].includes(mime)) return mime;
  if ((kind === 'video' || kind === 'animation') && mime && ['video/mp4', 'video/webm'].includes(mime)) return mime;
  return null;
}

const adminMemberScopeSql = (adminId: number, memberAlias = 'm') => `EXISTS (
  SELECT 1 FROM memberships sx
  JOIN admin_groups sag ON sag.chat_id = sx.chat_id
  JOIN groups sg ON sg.chat_id = sx.chat_id
  WHERE sx.telegram_id = ${memberAlias}.telegram_id
    AND sx.deleted_at IS NULL
    AND sg.deleted_at IS NULL
    AND sg.is_approved = true
    AND sag.admin_id = ${Number(adminId)}
)`;

export function chatRoutes(app: FastifyInstance, { db, bot }: Deps) {
  async function resolveAndAssertChatAccess(admin: AuthAdmin, idOrRef: number): Promise<number> {
    const telegramId = await resolveMemberTelegramId(db, admin, idOrRef);
    if (!telegramId) {
      // Also guard against guessing real telegram_id when privacy mode is active.
      if (!canViewMemberDetails(admin)) {
        const existsByTg = await db.one('SELECT 1 FROM members WHERE telegram_id = $1 AND deleted_at IS NULL', [idOrRef]);
        if (existsByTg) throw new ApiError(403, 'You do not have access to this chat');
      }
      throw new ApiError(404, 'This person is not in your database');
    }
    if (await canAccessMember(db, admin, telegramId)) return telegramId;
    throw new ApiError(403, 'You do not have access to this chat');
  }

  app.get('/chats/unread', { config: { permission: 'chat:access' } }, async (req) => {
    const admin = req.admin!;
    const row = await db.one<{ messages: number; chats: number }>(
      `SELECT count(*) AS messages, count(DISTINCT cm.telegram_id) AS chats
       FROM chat_messages cm
       JOIN members m ON m.telegram_id = cm.telegram_id AND m.deleted_at IS NULL
       WHERE cm.direction = 'in' AND cm.read_at IS NULL AND cm.deleted_at IS NULL
         ${isSuperAdmin(admin) ? '' : `AND ${adminMemberScopeSql(admin.id, 'm')}`}`,
    );
    return row;
  });

  app.get('/chats', { config: { permission: 'chat:access' } }, async (req) => {
    const admin = req.admin!;
    const showDetails = canViewMemberDetails(admin);
    const q = z
      .object({
        search: z.string().trim().max(100).optional(),
        filter: z.enum(['all', 'unread', 'wrote']).default('all'),
        limit: z.coerce.number().int().min(1).max(1000).default(30),
      })
      .parse(req.query);
    const f = filters();
    f.add('m.deleted_at IS NULL AND ?::boolean', true);
    if (!isSuperAdmin(admin)) {
      f.add(`${adminMemberScopeSql(admin.id, 'm')} AND ?::boolean`, true);
    }
    if (q.search) {
      const term = q.search.replace(/^@/, '').replace(/[\\%_]/g, '\\$&');
      if (showDetails) {
        f.add(
          `(m.first_name || ' ' || COALESCE(m.last_name, '') ILIKE ? OR m.username ILIKE ? OR m.telegram_id::text LIKE ?
            OR EXISTS (SELECT 1 FROM chat_messages s WHERE s.telegram_id = m.telegram_id AND s.deleted_at IS NULL AND s.text ILIKE ?))`,
          `%${term}%`,
        );
      } else {
        f.add(
          `(m.first_name ILIKE ?
            OR EXISTS (SELECT 1 FROM chat_messages s WHERE s.telegram_id = m.telegram_id AND s.deleted_at IS NULL AND s.text ILIKE ?))`,
          `%${term}%`,
        );
      }
    }
    if (q.filter !== 'all') {
      f.add(
        `EXISTS (SELECT 1 FROM chat_messages u WHERE u.telegram_id = m.telegram_id AND u.deleted_at IS NULL AND u.direction = 'in'
           AND (NOT ?::boolean OR u.read_at IS NULL))`,
        q.filter === 'unread',
      );
    }
    const from = `FROM (SELECT telegram_id, max(id) AS last_id,
        count(*) FILTER (WHERE direction = 'in' AND read_at IS NULL) AS unread
        FROM chat_messages WHERE deleted_at IS NULL GROUP BY telegram_id) c
      JOIN members m ON m.telegram_id = c.telegram_id JOIN chat_messages l ON l.id = c.last_id ${f.where()}`;
    const total = await db.one<{ n: number }>(`SELECT count(*) AS n ${from}`, f.params);
    const items = await db.query(
      `SELECT ${
         showDetails
           ? 'm.telegram_id, m.first_name, m.last_name, m.username'
           : 'm.ref_id AS telegram_id, m.first_name, NULL::text AS last_name, NULL::text AS username'
       }, m.reachability, c.unread,
         l.direction AS last_direction, l.kind AS last_kind, left(l.text, 160) AS last_text, l.created_at AS last_at
       ${from} ORDER BY c.last_id DESC LIMIT ${q.limit}`,
      f.params,
    );
    return { items, total: total!.n };
  });

  app.get('/chats/:id', { config: { permission: 'chat:access' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(5000).default(60) }).parse(req.query);
    const admin = req.admin!;
    const showDetails = canViewMemberDetails(admin);
    const telegramId = await resolveAndAssertChatAccess(admin, id);
    const member = await db.one(
      `SELECT ${
         showDetails
           ? 'telegram_id, first_name, last_name, username'
           : 'ref_id AS telegram_id, first_name, NULL::text AS last_name, NULL::text AS username'
       }, reachability FROM members WHERE telegram_id = $1 AND deleted_at IS NULL`,
      [telegramId],
    );
    if (!member) throw new ApiError(404, 'This person is not in your database');
    // File IDs stay on the server; the browser asks for a file by message number.
    const rows = await db.query(
      `SELECT * FROM (
         SELECT id, direction, source, tg_message_id, kind, text, entities, file_name, mime_type, file_size, meta, buttons,
           reply_to_tg_id, admin_name, original_text, edited_at, read_at, created_at, file_id IS NOT NULL AS has_file
         FROM chat_messages WHERE telegram_id = $1 AND deleted_at IS NULL ORDER BY id DESC LIMIT $2
       ) latest ORDER BY id`,
      [telegramId, limit],
    );
    const total = await db.one<{ n: number }>(
      'SELECT count(*) AS n FROM chat_messages WHERE telegram_id = $1 AND deleted_at IS NULL',
      [telegramId],
    );
    const messages = rows.map((r) => ({
      ...r,
      inline_type: r.has_file ? servedType(r.kind, r.mime_type) : null,
      too_large: Number(r.file_size ?? 0) > MAX_DOWNLOAD,
    }));
    return { member, messages, total: total!.n };
  });

  app.post('/chats/:id/read', { config: { permission: 'chat:access' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { upTo } = z.object({ upTo: z.number().int() }).parse(req.body);
    const telegramId = await resolveAndAssertChatAccess(req.admin!, id);
    await db.query(
      `UPDATE chat_messages SET read_at = now()
       WHERE telegram_id = $1 AND id <= $2 AND direction = 'in' AND read_at IS NULL AND deleted_at IS NULL`,
      [telegramId, upTo],
    );
    return { ok: true };
  });

  app.post('/chats/:id/messages', { config: { permission: 'chat:access' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { text } = z
      .object({
        text: z
          .string()
          .trim()
          .min(1, 'Write a message')
          .max(TEXT_LIMIT, `Telegram allows up to ${TEXT_LIMIT} characters`),
      })
      .parse(req.body);
    const telegramId = await resolveAndAssertChatAccess(req.admin!, id);
    const member = await db.one<{ reachability: string }>(
      'SELECT reachability FROM members WHERE telegram_id = $1 AND deleted_at IS NULL',
      [telegramId],
    );
    if (!member) throw new ApiError(404, 'This person is not in your database');
    if (member.reachability === 'blocked') throw new ApiError(409, 'This person has blocked the bot');
    if (member.reachability !== 'reachable') {
      throw new ApiError(409, 'You can reply after this person presses Start or sends the bot a message');
    }
    const { api } = connectedBot(bot);
    try {
      await sendReply(db, api, telegramId, text, req.admin!.username);
    } catch (err) {
      if (err instanceof GrammyError && err.error_code === 403 && /blocked/i.test(err.description)) {
        await db.query(`UPDATE members SET reachability = 'blocked', updated_at = now() WHERE telegram_id = $1`, [
          telegramId,
        ]);
        throw new ApiError(409, 'This person has blocked the bot');
      }
      throw err;
    }
    return { ok: true };
  });

  app.get('/chats/files/:id', { config: { permission: 'chat:access' } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const row = await db.one<{
      telegram_id: number;
      kind: string;
      file_id: string | null;
      file_name: string | null;
      mime_type: string | null;
      file_size: number | null;
    }>(
      'SELECT telegram_id, kind, file_id, file_name, mime_type, file_size FROM chat_messages WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    if (!row?.file_id) throw new ApiError(404, 'File not found');
    if (!(await canAccessMember(db, req.admin!, row.telegram_id))) {
      throw new ApiError(403, 'You do not have access to this file');
    }
    const tooLarge = () => new ApiError(413, 'Telegram only lets bots download files up to 20 MB');
    if (Number(row.file_size ?? 0) > MAX_DOWNLOAD) throw tooLarge();

    const { api } = connectedBot(bot);
    const file = await api.getFile(row.file_id);
    if (!file.file_path || !bot.download) throw new ApiError(502, 'Telegram did not provide the file');
    // The download URL contains the bot token, so errors must not repeat it.
    const res = await bot.download(file.file_path).catch(() => null);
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
