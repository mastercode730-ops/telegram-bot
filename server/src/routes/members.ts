import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, filters, idParam, pageQuery, type Deps } from './common.js';

const memberQuery = z.object({
  ...pageQuery,
  search: z.string().trim().max(100).optional(),
  reachability: z.enum(['reachable', 'not_started', 'blocked']).optional(),
  status: z.enum(['pending', 'joined', 'declined', 'left', 'removed', 'closed']).optional(),
  groupId: z.coerce.number().int().optional(),
});

function memberFilters(q: z.infer<typeof memberQuery>) {
  const f = filters();
  if (q.search) {
    const term = q.search.replace(/^@/, '').replace(/[\\%_]/g, '\\$&');
    f.add(
      `(m.first_name || ' ' || COALESCE(m.last_name, '') ILIKE ? OR m.username ILIKE ? OR m.telegram_id::text LIKE ?)`,
      `%${term}%`,
    );
  }
  if (q.reachability) f.add('m.reachability = ?', q.reachability);
  // Group and status must match the same membership.
  if (q.groupId !== undefined && q.status) {
    f.params.push(q.groupId, q.status);
    const n = f.params.length;
    f.add(
      `EXISTS (SELECT 1 FROM memberships x WHERE x.telegram_id = m.telegram_id AND x.chat_id = $${n - 1} AND x.status = $${n}) AND ?::boolean`,
      true,
    );
  } else if (q.groupId !== undefined) {
    f.add('EXISTS (SELECT 1 FROM memberships x WHERE x.telegram_id = m.telegram_id AND x.chat_id = ?)', q.groupId);
  } else if (q.status) {
    f.add('EXISTS (SELECT 1 FROM memberships x WHERE x.telegram_id = m.telegram_id AND x.status = ?)', q.status);
  }
  return f;
}

const membershipsJson = `COALESCE((
  SELECT json_agg(json_build_object(
    'id', x.id, 'chatId', x.chat_id, 'groupTitle', g.title, 'status', x.status, 'source', x.source,
    'requestedAt', x.requested_at, 'joinedAt', x.joined_at, 'leftAt', x.left_at,
    'inviteLink', x.invite_link, 'inviteLinkName', x.invite_link_name) ORDER BY x.updated_at DESC)
  FROM memberships x JOIN groups g ON g.chat_id = x.chat_id WHERE x.telegram_id = m.telegram_id
), '[]') AS memberships`;

/** Quotes a CSV cell and stops spreadsheet apps from running it as a formula. */
export function csvCell(value: unknown) {
  let s = value == null ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+$/.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}

export function memberRoutes(app: FastifyInstance, { db }: Deps) {
  app.get('/members', { config: { permission: 'data:read' } }, async (req) => {
    const q = memberQuery.parse(req.query);
    const f = memberFilters(q);
    const total = await db.one<{ n: number }>(`SELECT count(*) AS n FROM members m ${f.where()}`, f.params);
    const items = await db.query(
      `SELECT m.*, ${membershipsJson} FROM members m ${f.where()}
       ORDER BY m.first_seen_at DESC, m.telegram_id DESC LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
      f.params,
    );
    return { items, total: total!.n, page: q.page, pageSize: q.pageSize };
  });

  app.get('/members/export.csv', { config: { permission: 'data:read' } }, async (req, reply) => {
    const f = memberFilters(memberQuery.parse(req.query));
    const rows = await db.query(
      `SELECT m.*, g.title AS group_title, x.chat_id, x.status, x.source, x.requested_at, x.joined_at, x.left_at, x.invite_link
       FROM members m
       LEFT JOIN memberships x ON x.telegram_id = m.telegram_id
       LEFT JOIN groups g ON g.chat_id = x.chat_id
       ${f.where()} ORDER BY m.first_seen_at DESC, m.telegram_id`,
      f.params,
    );
    const columns = [
      'telegram_id', 'first_name', 'last_name', 'username', 'language_code', 'is_premium', 'bio', 'phone',
      'reachability', 'first_seen_at', 'group_title', 'chat_id', 'status', 'source', 'requested_at', 'joined_at',
      'left_at', 'invite_link',
    ];
    const csv = [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\r\n');
    reply.header('Content-Disposition', 'attachment; filename="members.csv"').type('text/csv; charset=utf-8');
    return '﻿' + csv;
  });

  app.get('/members/:id', { config: { permission: 'data:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const member = await db.one(`SELECT m.*, ${membershipsJson} FROM members m WHERE m.telegram_id = $1`, [id]);
    if (!member) throw new ApiError(404, 'Member not found');
    const logs = await db.query(
      `SELECT l.*, g.title AS group_title FROM message_logs l LEFT JOIN groups g ON g.chat_id = l.chat_id
       WHERE l.telegram_id = $1 ORDER BY l.id DESC LIMIT 30`,
      [id],
    );
    return { ...member, logs };
  });

  /** Deletes a person's stored data (for privacy requests). It does not remove them from Telegram. */
  app.delete('/members/:id', { config: { permission: 'members:delete' } }, async (req) => {
    await db.query('DELETE FROM members WHERE telegram_id = $1', [idParam.parse(req.params).id]);
    return { ok: true };
  });
}
