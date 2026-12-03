import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { canAccessMember, canViewMemberDetails, hasGlobalScope, type AuthAdmin } from '../rbac.js';
import { ApiError, filters, idParam, pageQuery, type Deps } from './common.js';

const memberQuery = z.object({
  ...pageQuery,
  search: z.string().trim().max(100).optional(),
  reachability: z.enum(['reachable', 'not_started', 'blocked']).optional(),
  status: z.enum(['pending', 'joined', 'declined', 'left', 'removed', 'closed']).optional(),
  groupId: z.coerce.number().int().optional(),
  botId: z.coerce.number().int().optional(),
});

function memberFilters(q: z.infer<typeof memberQuery>, admin: AuthAdmin) {
  const f = filters();
  const showDetails = canViewMemberDetails(admin);
  f.add('m.deleted_at IS NULL AND ?::boolean', true);

  if (!hasGlobalScope(admin)) {
    f.add(
      `EXISTS (
         SELECT 1 FROM memberships sx
         JOIN admin_groups sag ON sag.chat_id = sx.chat_id
         JOIN groups sg ON sg.chat_id = sx.chat_id
         WHERE sx.telegram_id = m.telegram_id
           AND sx.deleted_at IS NULL
           AND sg.deleted_at IS NULL
           AND sg.is_approved = true
           AND sag.admin_id = ?
       )`,
      admin.id,
    );
  }

  if (q.search) {
    const term = q.search.replace(/^@/, '').replace(/[\\%_]/g, '\\$&');
    if (showDetails) {
      f.add(
        `(m.first_name || ' ' || COALESCE(m.last_name, '') ILIKE ? OR m.username ILIKE ? OR m.telegram_id::text LIKE ?)`,
        `%${term}%`,
      );
    } else {
      // Never allow probing hidden usernames or Telegram IDs through search when details are hidden.
      f.add('m.first_name ILIKE ?', `%${term}%`);
    }
  }
  if (q.reachability) {
    if (q.botId !== undefined) {
      f.params.push(q.botId, q.reachability);
      const n = f.params.length;
      f.add(
        `EXISTS (SELECT 1 FROM member_bots mb WHERE mb.telegram_id = m.telegram_id AND mb.bot_id = $${n - 1} AND mb.reachability = $${n}) AND ?::boolean`,
        true,
      );
    } else {
      f.add('m.reachability = ?', q.reachability);
    }
  }
  if (q.botId !== undefined) {
    f.add(
      `(EXISTS (SELECT 1 FROM memberships x JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL WHERE x.telegram_id = m.telegram_id AND x.deleted_at IS NULL AND g.bot_id = ?)
        OR EXISTS (SELECT 1 FROM member_bots mb WHERE mb.telegram_id = m.telegram_id AND mb.bot_id = ?))`,
      q.botId,
    );
  }

  const scopeJoin = hasGlobalScope(admin)
    ? 'JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL'
    : `JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
       JOIN admin_groups ag ON ag.chat_id = x.chat_id AND ag.admin_id = ${Number(admin.id)}`;

  // Group and status must match the same active membership.
  if (q.groupId !== undefined && q.status) {
    f.params.push(q.groupId, q.status);
    const n = f.params.length;
    f.add(
      `EXISTS (SELECT 1 FROM memberships x ${scopeJoin} WHERE x.telegram_id = m.telegram_id AND x.deleted_at IS NULL AND x.chat_id = $${n - 1} AND x.status = $${n}) AND ?::boolean`,
      true,
    );
  } else if (q.groupId !== undefined) {
    f.add(
      `EXISTS (SELECT 1 FROM memberships x ${scopeJoin} WHERE x.telegram_id = m.telegram_id AND x.deleted_at IS NULL AND x.chat_id = ?)`,
      q.groupId,
    );
  } else if (q.status) {
    f.add(
      `EXISTS (SELECT 1 FROM memberships x ${scopeJoin} WHERE x.telegram_id = m.telegram_id AND x.deleted_at IS NULL AND x.status = ?)`,
      q.status,
    );
  }
  return f;
}

const membershipsJsonFor = (admin: AuthAdmin) => {
  const showDetails = canViewMemberDetails(admin);
  return `COALESCE((
  SELECT json_agg(json_build_object(
    'id', x.id, 'chatId', x.chat_id, 'groupTitle', g.title, 'status', x.status, 'source', x.source,
    'requestedAt', x.requested_at, 'joinedAt', x.joined_at, 'leftAt', x.left_at,
    'inviteLink', ${showDetails ? 'x.invite_link' : 'NULL'},
    'inviteLinkName', ${showDetails ? 'x.invite_link_name' : 'NULL'}) ORDER BY x.updated_at DESC)
  FROM memberships x
  JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL ${hasGlobalScope(admin) ? '' : 'AND g.is_approved = true'}
  ${hasGlobalScope(admin) ? '' : `JOIN admin_groups ag ON ag.chat_id = x.chat_id AND ag.admin_id = ${Number(admin.id)}`}
  WHERE x.telegram_id = m.telegram_id AND x.deleted_at IS NULL
), '[]') AS memberships`;
};

const memberSelectFor = (admin: AuthAdmin) => {
  if (canViewMemberDetails(admin)) {
    return `m.telegram_id, m.first_name, m.last_name, m.username, m.language_code, m.is_premium, m.bio, m.phone, m.reachability, m.started_at, m.first_seen_at`;
  }
  // Privacy mode: replace real telegram_id with opaque ref_id and strip all personal attributes.
  return `m.ref_id AS telegram_id, m.first_name, NULL::text AS last_name, NULL::text AS username,
    NULL::text AS language_code, NULL::boolean AS is_premium, NULL::text AS bio, NULL::text AS phone,
    m.reachability, m.started_at, m.first_seen_at`;
};

/** Quotes a CSV cell and stops spreadsheet apps from running it as a formula. */
export function csvCell(value: unknown) {
  let s = value == null ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+$/.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}

export function memberRoutes(app: FastifyInstance, { db }: Deps) {
  app.get('/members', { config: { permission: 'data:read' } }, async (req) => {
    const q = memberQuery.parse(req.query);
    const admin = req.admin!;
    const f = memberFilters(q, admin);
    const total = await db.one<{ n: number }>(`SELECT count(*) AS n FROM members m ${f.where()}`, f.params);
    const items = await db.query(
      `SELECT ${memberSelectFor(admin)}, ${membershipsJsonFor(admin)} FROM members m ${f.where()}
       ORDER BY m.first_seen_at DESC, m.ref_id DESC LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
      f.params,
    );
    return { items, total: total!.n, page: q.page, pageSize: q.pageSize };
  });

  app.get('/members/export.csv', { config: { permission: 'data:read' } }, async (req, reply) => {
    const admin = req.admin!;
    if (!canViewMemberDetails(admin)) {
      throw new ApiError(403, 'Viewing or exporting personal member details is disabled for your account');
    }
    const parsedQuery = memberQuery.parse(req.query);
    const f = memberFilters(parsedQuery, admin);
    const rows = await db.query(
      `SELECT m.*, g.title AS group_title, x.chat_id, x.status, x.source, x.requested_at, x.joined_at, x.left_at, x.invite_link
       FROM members m
       ${
         hasGlobalScope(admin)
           ? `LEFT JOIN memberships x ON x.telegram_id = m.telegram_id AND x.deleted_at IS NULL
              LEFT JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL`
           : `JOIN memberships x ON x.telegram_id = m.telegram_id AND x.deleted_at IS NULL
              JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
              JOIN admin_groups ag ON ag.chat_id = x.chat_id AND ag.admin_id = ${Number(admin.id)}`
       }
       ${f.where()} ORDER BY m.first_seen_at DESC, m.telegram_id`,
      f.params,
    );
    await recordAudit(db, req, {
      action: 'member.exported_csv',
      category: 'members',
      summary: `Exported ${rows.length} member row${rows.length === 1 ? '' : 's'} to CSV`,
      targetType: 'export',
      targetLabel: 'members.csv',
      meta: {
        rowCount: rows.length,
        groupId: parsedQuery.groupId ?? null,
        botId: parsedQuery.botId ?? null,
        status: parsedQuery.status ?? null,
        reachability: parsedQuery.reachability ?? null,
        search: parsedQuery.search ?? null,
      },
    });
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
    const admin = req.admin!;
    if (!canViewMemberDetails(admin)) {
      throw new ApiError(403, 'Viewing personal member details is disabled for your account');
    }
    if (!(await canAccessMember(db, admin, id))) {
      const exists = await db.one('SELECT 1 FROM members WHERE telegram_id = $1 AND deleted_at IS NULL', [id]);
      if (exists) throw new ApiError(403, 'You do not have access to this member');
      throw new ApiError(404, 'Member not found');
    }
    const member = await db.one(
      `SELECT ${memberSelectFor(admin)}, ${membershipsJsonFor(admin)} FROM members m WHERE m.telegram_id = $1 AND m.deleted_at IS NULL`,
      [id],
    );
    if (!member) throw new ApiError(404, 'Member not found');
    const logs = hasGlobalScope(admin)
      ? await db.query(
          `SELECT l.*, g.title AS group_title FROM message_logs l
           LEFT JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL
           WHERE l.telegram_id = $1 AND l.deleted_at IS NULL ORDER BY l.id DESC LIMIT 30`,
          [id],
        )
      : await db.query(
          `SELECT l.*, g.title AS group_title FROM message_logs l
           LEFT JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
           WHERE l.telegram_id = $1 AND l.deleted_at IS NULL AND (
             EXISTS (SELECT 1 FROM admin_groups ag JOIN groups gx ON gx.chat_id = ag.chat_id
                     WHERE ag.admin_id = $2 AND ag.chat_id = l.chat_id AND gx.deleted_at IS NULL AND gx.is_approved = true)
             OR (l.chat_id IS NULL AND l.kind = 'test' AND l.template_id IN (
                   SELECT t.id FROM templates t WHERE t.deleted_at IS NULL AND (
                     t.created_by_admin_id = $2
                     OR EXISTS (SELECT 1 FROM admin_templates at WHERE at.admin_id = $2 AND at.template_id = t.id)
                   )
                 ))
           )
           ORDER BY l.id DESC LIMIT 30`,
          [id, admin.id],
        );
    return { ...member, logs };
  });

  /** Soft-deletes a member's data from the portal while keeping all records preserved in the database. */
  app.delete('/members/:id', { config: { permission: 'members:delete' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await db.one<{ first_name: string; username: string | null }>(
      'SELECT first_name, username FROM members WHERE telegram_id = $1 AND deleted_at IS NULL',
      [id],
    );
    await db.tx(async (q) => {
      await q.query(
        'UPDATE members SET deleted_at = now(), deleted_by_admin_id = $2, updated_at = now() WHERE telegram_id = $1 AND deleted_at IS NULL',
        [id, req.admin!.id],
      );
      await q.query(
        'UPDATE memberships SET deleted_at = now(), updated_at = now() WHERE telegram_id = $1 AND deleted_at IS NULL',
        [id],
      );
      await q.query('UPDATE chat_messages SET deleted_at = now() WHERE telegram_id = $1 AND deleted_at IS NULL', [id]);
      await q.query('UPDATE message_logs SET deleted_at = now() WHERE telegram_id = $1 AND deleted_at IS NULL', [id]);
    });
    await recordAudit(db, req, {
      action: 'member.deleted',
      category: 'members',
      summary: `Removed member "${existing?.first_name ?? id}" from portal (records preserved in DB)`,
      targetType: 'member',
      targetId: id,
      targetLabel: existing ? (existing.username ? `${existing.first_name} (@${existing.username})` : existing.first_name) : String(id),
    });
    return { ok: true };
  });
}
