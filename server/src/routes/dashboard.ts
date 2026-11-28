import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hasPermission } from '../rbac.js';
import { filters, pageQuery, type Deps } from './common.js';

function validTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return /^[A-Za-z_+\-/0-9]+$/.test(tz) && !/^[+-]/.test(tz);
  } catch {
    return false;
  }
}

export function dashboardRoutes(app: FastifyInstance, { db, bot, config }: Deps) {
  app.get('/status', { config: { authenticated: true } }, (req) => {
    const base = {
      connected: Boolean(bot.info) && !bot.error,
      bot: bot.info,
      error: bot.error,
    };
    if (!hasPermission(req.admin!.role, 'settings:manage')) return base;
    return {
      ...base,
      mode: config.BOT_MODE,
      database: config.DATABASE_URL ? 'PostgreSQL' : 'Embedded (PGlite)',
      privacyText: config.PRIVACY_TEXT,
    };
  });

  app.get('/dashboard', { config: { permission: 'data:read' } }, async (req) => {
    const { tz, days } = z
      .object({ tz: z.string().max(60).default('UTC'), days: z.coerce.number().int().min(7).max(90).default(14) })
      .parse(req.query);
    const zone = validTimeZone(tz) ? tz : 'UTC';

    const totals = await db.one(`SELECT
      (SELECT count(*) FROM members) AS members,
      (SELECT count(*) FROM members WHERE reachability = 'reachable') AS reachable,
      (SELECT count(*) FROM join_jobs) AS requests,
      (SELECT count(*) FROM memberships WHERE status = 'pending') AS pending,
      (SELECT count(*) FROM memberships WHERE status = 'joined') AS joined,
      (SELECT count(*) FROM message_logs WHERE status = 'sent') AS sent,
      (SELECT count(*) FROM message_logs WHERE status = 'failed') AS failed,
      (SELECT count(*) FROM groups) AS groups,
      (SELECT count(*) FROM groups WHERE template_id IS NOT NULL) AS groups_with_template,
      (SELECT count(*) FROM templates) AS templates`);

    const series = await db.query(
      `WITH d AS (
         SELECT generate_series((now() AT TIME ZONE $1)::date - ($2::int - 1), (now() AT TIME ZONE $1)::date, interval '1 day')::date AS day
       )
       SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
         (SELECT count(*) FROM join_jobs j WHERE (j.requested_at AT TIME ZONE $1)::date = d.day) AS requests,
         (SELECT count(*) FROM message_logs l WHERE l.status = 'sent' AND (l.created_at AT TIME ZONE $1)::date = d.day) AS sent,
         (SELECT count(*) FROM message_logs l WHERE l.status = 'failed' AND (l.created_at AT TIME ZONE $1)::date = d.day) AS failed
       FROM d ORDER BY d.day`,
      [zone, days],
    );

    const recent = await db.query(
      `SELECT x.id, x.status, x.updated_at, x.telegram_id, m.first_name, m.last_name, m.username, g.title AS group_title
       FROM memberships x JOIN members m ON m.telegram_id = x.telegram_id JOIN groups g ON g.chat_id = x.chat_id
       ORDER BY x.updated_at DESC, x.id DESC LIMIT 8`,
    );

    return { totals, series, recent };
  });

  app.get('/logs', { config: { permission: 'data:read' } }, async (req) => {
    const q = z
      .object({
        ...pageQuery,
        status: z.enum(['sent', 'failed', 'skipped']).optional(),
        kind: z.enum(['welcome', 'start_reply', 'test']).optional(),
      })
      .parse(req.query);
    const f = filters();
    if (q.status) f.add('l.status = ?', q.status);
    if (q.kind) f.add('l.kind = ?', q.kind);
    const total = await db.one<{ n: number }>(`SELECT count(*) AS n FROM message_logs l ${f.where()}`, f.params);
    const items = await db.query(
      `SELECT l.*, m.first_name, m.last_name, m.username, g.title AS group_title
       FROM message_logs l JOIN members m ON m.telegram_id = l.telegram_id LEFT JOIN groups g ON g.chat_id = l.chat_id
       ${f.where()} ORDER BY l.id DESC LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
      f.params,
    );
    return { items, total: total!.n, page: q.page, pageSize: q.pageSize };
  });
}
