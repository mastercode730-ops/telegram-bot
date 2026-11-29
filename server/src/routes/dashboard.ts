import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { canViewMemberDetails, hasPermission, isSuperAdmin } from '../rbac.js';
import { filters, pageQuery, type Deps } from './common.js';

function validTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return /^[A-Za-z_+\-/0-9]+$/.test(tz) && !/^[+-]/.test(tz);
  } catch {
    return false;
  }
}

export function dashboardRoutes(app: FastifyInstance, { db, bots, config }: Deps) {
  app.get('/status', { config: { authenticated: true } }, async (req) => {
    const admin = req.admin!;
    const rows = isSuperAdmin(admin)
      ? await db.query<{ id: number; name: string; username: string | null; is_active: boolean }>(
          'SELECT id, name, username, is_active FROM bots WHERE deleted_at IS NULL ORDER BY id ASC',
        )
      : await db.query<{ id: number; name: string; username: string | null; is_active: boolean }>(
          `SELECT DISTINCT b.id, b.name, b.username, b.is_active
           FROM bots b
           JOIN groups g ON g.bot_id = b.id AND g.deleted_at IS NULL AND g.is_approved = true
           JOIN admin_groups ag ON ag.chat_id = g.chat_id AND ag.admin_id = $1
           WHERE b.deleted_at IS NULL ORDER BY b.id ASC`,
          [admin.id],
        );

    const states = rows.map((r) => {
      const s = bots.runtimeState(r.id);
      return { id: r.id, name: r.name, username: s.bot?.username ?? r.username, isActive: r.is_active, ...s };
    });
    const onlineBots = states.filter((s) => s.isActive && s.connected);
    const primary = onlineBots[0] ?? states[0];

    const base = {
      connected: onlineBots.length > 0,
      bot: primary?.bot ?? (primary?.username ? { id: primary.id, username: primary.username, name: primary.name } : null),
      error: onlineBots.length > 0 ? null : (primary?.error ?? (rows.length ? 'No bots online' : 'No Telegram bots added yet')),
      botsSummary: {
        total: rows.length,
        active: rows.filter((r) => r.is_active).length,
        online: onlineBots.length,
      },
    };
    if (!hasPermission(admin.role, 'settings:manage')) return base;
    return {
      ...base,
      mode: config.BOT_MODE,
      database: config.DATABASE_URL ? 'PostgreSQL' : 'Embedded (PGlite)',
      privacyText: config.PRIVACY_TEXT,
    };
  });

  app.get('/dashboard', { config: { permission: 'data:read' } }, async (req) => {
    const { tz, days, botId } = z
      .object({
        tz: z.string().max(60).default('UTC'),
        days: z.coerce.number().int().min(7).max(90).default(14),
        botId: z.coerce.number().int().optional(),
      })
      .parse(req.query);
    const zone = validTimeZone(tz) ? tz : 'UTC';
    const admin = req.admin!;
    const showDetails = canViewMemberDetails(admin);
    const botFilter = botId ?? null;

    if (isSuperAdmin(admin)) {
      const totals = await db.one(
        `SELECT
          (SELECT count(*) FROM members m WHERE m.deleted_at IS NULL AND (
            $1::integer IS NULL
            OR EXISTS (SELECT 1 FROM memberships x JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL WHERE x.telegram_id = m.telegram_id AND x.deleted_at IS NULL AND g.bot_id = $1)
            OR EXISTS (SELECT 1 FROM member_bots mb WHERE mb.telegram_id = m.telegram_id AND mb.bot_id = $1)
          )) AS members,
          (SELECT count(*) FROM members m WHERE m.deleted_at IS NULL AND (
            ($1::integer IS NULL AND m.reachability = 'reachable')
            OR ($1::integer IS NOT NULL AND EXISTS (SELECT 1 FROM member_bots mb WHERE mb.telegram_id = m.telegram_id AND mb.bot_id = $1 AND mb.reachability = 'reachable'))
          )) AS reachable,
          (SELECT count(*) FROM join_jobs j JOIN groups g ON g.chat_id = j.chat_id AND g.deleted_at IS NULL
           WHERE $1::integer IS NULL OR j.bot_id = $1) AS requests,
          (SELECT count(*) FROM memberships x JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL
           JOIN members m ON m.telegram_id = x.telegram_id AND m.deleted_at IS NULL
           WHERE x.status = 'pending' AND x.deleted_at IS NULL AND ($1::integer IS NULL OR g.bot_id = $1)) AS pending,
          (SELECT count(*) FROM memberships x JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL
           JOIN members m ON m.telegram_id = x.telegram_id AND m.deleted_at IS NULL
           WHERE x.status = 'joined' AND x.deleted_at IS NULL AND ($1::integer IS NULL OR g.bot_id = $1)) AS joined,
          (SELECT count(*) FROM message_logs l JOIN members m ON m.telegram_id = l.telegram_id AND m.deleted_at IS NULL
           WHERE l.status = 'sent' AND l.deleted_at IS NULL AND ($1::integer IS NULL OR l.bot_id = $1)) AS sent,
          (SELECT count(*) FROM message_logs l JOIN members m ON m.telegram_id = l.telegram_id AND m.deleted_at IS NULL
           WHERE l.status = 'failed' AND l.deleted_at IS NULL AND ($1::integer IS NULL OR l.bot_id = $1)) AS failed,
          (SELECT count(*) FROM groups WHERE deleted_at IS NULL AND ($1::integer IS NULL OR bot_id = $1)) AS groups,
          (SELECT count(*) FROM groups g JOIN templates t ON t.id = g.template_id AND t.deleted_at IS NULL
           WHERE g.deleted_at IS NULL AND ($1::integer IS NULL OR g.bot_id = $1)) AS groups_with_template,
          (SELECT count(*) FROM templates WHERE deleted_at IS NULL) AS templates`,
        [botFilter],
      );

      const series = await db.query(
        `WITH d AS (
           SELECT generate_series((now() AT TIME ZONE $1)::date - ($2::int - 1), (now() AT TIME ZONE $1)::date, interval '1 day')::date AS day
         )
         SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
           (SELECT count(*) FROM join_jobs j JOIN groups g ON g.chat_id = j.chat_id AND g.deleted_at IS NULL
            WHERE ($3::integer IS NULL OR j.bot_id = $3) AND (j.requested_at AT TIME ZONE $1)::date = d.day) AS requests,
           (SELECT count(*) FROM message_logs l JOIN members m ON m.telegram_id = l.telegram_id AND m.deleted_at IS NULL
            WHERE l.status = 'sent' AND l.deleted_at IS NULL AND ($3::integer IS NULL OR l.bot_id = $3) AND (l.created_at AT TIME ZONE $1)::date = d.day) AS sent,
           (SELECT count(*) FROM message_logs l JOIN members m ON m.telegram_id = l.telegram_id AND m.deleted_at IS NULL
            WHERE l.status = 'failed' AND l.deleted_at IS NULL AND ($3::integer IS NULL OR l.bot_id = $3) AND (l.created_at AT TIME ZONE $1)::date = d.day) AS failed
         FROM d ORDER BY d.day`,
        [zone, days, botFilter],
      );

      const recent = await db.query(
        `SELECT x.id, x.status, x.updated_at, x.telegram_id, m.first_name, m.last_name, m.username, g.title AS group_title
         FROM memberships x
         JOIN members m ON m.telegram_id = x.telegram_id AND m.deleted_at IS NULL
         JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL
         WHERE x.deleted_at IS NULL AND ($1::integer IS NULL OR g.bot_id = $1)
         ORDER BY x.updated_at DESC, x.id DESC LIMIT 8`,
        [botFilter],
      );

      return { totals, series, recent };
    }

    // Scoped dashboard strictly for this Admin's approved assigned groups & visible templates.
    const aid = admin.id;
    const totals = await db.one(
      `SELECT
        (SELECT count(*) FROM members m WHERE m.deleted_at IS NULL AND EXISTS (
          SELECT 1 FROM memberships x JOIN admin_groups ag ON ag.chat_id = x.chat_id JOIN groups g ON g.chat_id = x.chat_id
          WHERE x.telegram_id = m.telegram_id AND x.deleted_at IS NULL AND g.deleted_at IS NULL AND g.is_approved = true
            AND ag.admin_id = $1 AND ($2::integer IS NULL OR g.bot_id = $2)
        )) AS members,
        (SELECT count(*) FROM members m WHERE m.deleted_at IS NULL AND m.reachability = 'reachable' AND EXISTS (
          SELECT 1 FROM memberships x JOIN admin_groups ag ON ag.chat_id = x.chat_id JOIN groups g ON g.chat_id = x.chat_id
          WHERE x.telegram_id = m.telegram_id AND x.deleted_at IS NULL AND g.deleted_at IS NULL AND g.is_approved = true
            AND ag.admin_id = $1 AND ($2::integer IS NULL OR g.bot_id = $2)
        )) AS reachable,
        (SELECT count(*) FROM join_jobs j JOIN admin_groups ag ON ag.chat_id = j.chat_id JOIN groups g ON g.chat_id = j.chat_id
         WHERE ag.admin_id = $1 AND g.deleted_at IS NULL AND g.is_approved = true AND ($2::integer IS NULL OR g.bot_id = $2)) AS requests,
        (SELECT count(*) FROM memberships x JOIN admin_groups ag ON ag.chat_id = x.chat_id
         JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
         JOIN members m ON m.telegram_id = x.telegram_id AND m.deleted_at IS NULL
         WHERE ag.admin_id = $1 AND x.status = 'pending' AND x.deleted_at IS NULL AND ($2::integer IS NULL OR g.bot_id = $2)) AS pending,
        (SELECT count(*) FROM memberships x JOIN admin_groups ag ON ag.chat_id = x.chat_id
         JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
         JOIN members m ON m.telegram_id = x.telegram_id AND m.deleted_at IS NULL
         WHERE ag.admin_id = $1 AND x.status = 'joined' AND x.deleted_at IS NULL AND ($2::integer IS NULL OR g.bot_id = $2)) AS joined,
        (SELECT count(*) FROM message_logs l JOIN admin_groups ag ON ag.chat_id = l.chat_id
         JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
         JOIN members m ON m.telegram_id = l.telegram_id AND m.deleted_at IS NULL
         WHERE ag.admin_id = $1 AND l.status = 'sent' AND l.deleted_at IS NULL AND ($2::integer IS NULL OR g.bot_id = $2)) AS sent,
        (SELECT count(*) FROM message_logs l JOIN admin_groups ag ON ag.chat_id = l.chat_id
         JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
         JOIN members m ON m.telegram_id = l.telegram_id AND m.deleted_at IS NULL
         WHERE ag.admin_id = $1 AND l.status = 'failed' AND l.deleted_at IS NULL AND ($2::integer IS NULL OR g.bot_id = $2)) AS failed,
        (SELECT count(*) FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
         WHERE ag.admin_id = $1 AND g.deleted_at IS NULL AND g.is_approved = true AND ($2::integer IS NULL OR g.bot_id = $2)) AS groups,
        (SELECT count(*) FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
         JOIN templates t ON t.id = g.template_id AND t.deleted_at IS NULL
         WHERE ag.admin_id = $1 AND g.deleted_at IS NULL AND g.is_approved = true AND ($2::integer IS NULL OR g.bot_id = $2)) AS groups_with_template,
        (SELECT count(*) FROM templates t WHERE t.deleted_at IS NULL AND (
          t.created_by_admin_id = $1
          OR EXISTS (SELECT 1 FROM admin_templates at WHERE at.admin_id = $1 AND at.template_id = t.id)
          OR EXISTS (SELECT 1 FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
                     WHERE ag.admin_id = $1 AND g.deleted_at IS NULL AND g.is_approved = true AND g.template_id = t.id)
        )) AS templates`,
      [aid, botFilter],
    );

    const series = await db.query(
      `WITH d AS (
         SELECT generate_series((now() AT TIME ZONE $1)::date - ($2::int - 1), (now() AT TIME ZONE $1)::date, interval '1 day')::date AS day
       )
       SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
         (SELECT count(*) FROM join_jobs j JOIN admin_groups ag ON ag.chat_id = j.chat_id JOIN groups g ON g.chat_id = j.chat_id
          WHERE ag.admin_id = $3 AND g.deleted_at IS NULL AND g.is_approved = true AND ($4::integer IS NULL OR g.bot_id = $4) AND (j.requested_at AT TIME ZONE $1)::date = d.day) AS requests,
         (SELECT count(*) FROM message_logs l JOIN admin_groups ag ON ag.chat_id = l.chat_id
          JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
          JOIN members m ON m.telegram_id = l.telegram_id AND m.deleted_at IS NULL
          WHERE ag.admin_id = $3 AND l.status = 'sent' AND l.deleted_at IS NULL AND ($4::integer IS NULL OR g.bot_id = $4) AND (l.created_at AT TIME ZONE $1)::date = d.day) AS sent,
         (SELECT count(*) FROM message_logs l JOIN admin_groups ag ON ag.chat_id = l.chat_id
          JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
          JOIN members m ON m.telegram_id = l.telegram_id AND m.deleted_at IS NULL
          WHERE ag.admin_id = $3 AND l.status = 'failed' AND l.deleted_at IS NULL AND ($4::integer IS NULL OR g.bot_id = $4) AND (l.created_at AT TIME ZONE $1)::date = d.day) AS failed
       FROM d ORDER BY d.day`,
      [zone, days, aid, botFilter],
    );

    const recent = await db.query(
      `SELECT x.id, x.status, x.updated_at,
         ${showDetails ? 'x.telegram_id, m.first_name, m.last_name, m.username' : 'm.ref_id AS telegram_id, m.first_name, NULL::text AS last_name, NULL::text AS username'},
         g.title AS group_title
       FROM memberships x
       JOIN admin_groups ag ON ag.chat_id = x.chat_id AND ag.admin_id = $1
       JOIN members m ON m.telegram_id = x.telegram_id AND m.deleted_at IS NULL
       JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL AND g.is_approved = true
       WHERE x.deleted_at IS NULL AND ($2::integer IS NULL OR g.bot_id = $2)
       ORDER BY x.updated_at DESC, x.id DESC LIMIT 8`,
      [aid, botFilter],
    );

    return { totals, series, recent };
  });

  app.get('/logs', { config: { permission: 'data:read' } }, async (req) => {
    const admin = req.admin!;
    const showDetails = canViewMemberDetails(admin);
    const q = z
      .object({
        ...pageQuery,
        status: z.enum(['sent', 'failed', 'skipped']).optional(),
        kind: z.enum(['welcome', 'start_reply', 'test', 'scheduled']).optional(),
        botId: z.coerce.number().int().optional(),
      })
      .parse(req.query);
    const f = filters();
    f.add('l.deleted_at IS NULL AND m.deleted_at IS NULL AND ?::boolean', true);
    if (q.botId) f.add('l.bot_id = ?', q.botId);
    if (!isSuperAdmin(admin)) {
      f.add(
        `(EXISTS (
            SELECT 1 FROM admin_groups ag JOIN groups gx ON gx.chat_id = ag.chat_id
            WHERE ag.admin_id = ? AND ag.chat_id = l.chat_id AND gx.deleted_at IS NULL AND gx.is_approved = true
          ) OR (
            l.chat_id IS NULL AND l.kind = 'test'
            AND EXISTS (
              SELECT 1 FROM memberships mx JOIN admin_groups ag ON ag.chat_id = mx.chat_id JOIN groups gx ON gx.chat_id = mx.chat_id
              WHERE mx.telegram_id = l.telegram_id AND mx.deleted_at IS NULL AND gx.deleted_at IS NULL AND gx.is_approved = true AND ag.admin_id = ?
            )
            AND EXISTS (
              SELECT 1 FROM templates t WHERE t.id = l.template_id AND t.deleted_at IS NULL AND (
                t.created_by_admin_id = ?
                OR EXISTS (SELECT 1 FROM admin_templates at WHERE at.admin_id = ? AND at.template_id = t.id)
              )
            )
          ))`,
        admin.id,
      );
    }
    if (q.status) f.add('l.status = ?', q.status);
    if (q.kind) f.add('l.kind = ?', q.kind);
    const total = await db.one<{ n: number }>(
      `SELECT count(*) AS n FROM message_logs l JOIN members m ON m.telegram_id = l.telegram_id ${f.where()}`,
      f.params,
    );
    const items = await db.query(
      `SELECT l.id, l.bot_id, b.username AS bot_username, b.name AS bot_name,
         ${showDetails ? 'l.telegram_id, m.first_name, m.last_name, m.username' : 'm.ref_id AS telegram_id, m.first_name, NULL::text AS last_name, NULL::text AS username'},
         l.chat_id, l.template_id, l.template_name, l.kind, l.status, l.detail, l.created_at, g.title AS group_title
       FROM message_logs l
       JOIN members m ON m.telegram_id = l.telegram_id
       LEFT JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL
       LEFT JOIN bots b ON b.id = l.bot_id
       ${f.where()} ORDER BY l.id DESC LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
      f.params,
    );
    return { items, total: total!.n, page: q.page, pageSize: q.pageSize };
  });
}
