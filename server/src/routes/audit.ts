import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AUDIT_CATEGORIES } from '../audit.js';
import { isSuperAdmin } from '../rbac.js';
import { filters, pageQuery, type Deps } from './common.js';
import { csvCell } from './members.js';

const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional();

const auditQuery = z.object({
  ...pageQuery,
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
  search: z.string().trim().max(120).optional(),
  category: z.enum(AUDIT_CATEGORIES).optional(),
  role: z.enum(['super_admin', 'manager', 'admin']).optional(),
  actor: z.string().trim().max(100).optional(),
  from: dateString,
  to: dateString,
});

function buildAuditFilters(q: z.infer<typeof auditQuery>, isSuper: boolean) {
  const f = filters();
  f.add(`actor_role IN ('super_admin', 'manager', 'admin') AND actor_id IS NOT NULL AND action <> 'auth.login_failed' AND ?::boolean`, true);
  if (!isSuper) {
    f.add(`category <> ?`, 'telegram');
    f.add(`category <> ?`, 'bots');
  }
  if (q.category) f.add('category = ?', q.category);
  if (q.role) f.add('actor_role = ?', q.role);
  if (q.actor) f.add('actor_username = ?', q.actor);
  if (q.from) f.add('created_at >= ?::date', q.from);
  if (q.to) f.add(`created_at < (?::date + interval '1 day')`, q.to);
  if (q.search) {
    const term = q.search.replace(/[\\%_]/g, '\\$&');
    f.add(
      `(actor_username ILIKE ? OR action ILIKE ? OR summary ILIKE ? OR COALESCE(target_label, '') ILIKE ? OR COALESCE(target_id, '') ILIKE ? OR COALESCE(ip_address, '') ILIKE ?)`,
      `%${term}%`,
    );
  }
  return f;
}

export function auditRoutes(app: FastifyInstance, { db }: Deps) {
  app.get('/audit-logs', { config: { permission: 'audit:read' } }, async (req) => {
    const q = auditQuery.parse(req.query);
    const f = buildAuditFilters(q, isSuperAdmin(req.admin!));
    const total = await db.one<{ n: number }>(`SELECT count(*) AS n FROM audit_logs ${f.where()}`, f.params);
    const items = await db.query(
      `SELECT id, actor_id, actor_username, actor_role, action, category, target_type, target_id, target_label,
         summary, meta, ip_address, user_agent, created_at
       FROM audit_logs
       ${f.where()}
       ORDER BY id DESC
       LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
      f.params,
    );
    const actors = await db.query<{ username: string; role: string }>(
      `SELECT DISTINCT ON (actor_username) actor_username AS username, actor_role AS role
       FROM audit_logs
       WHERE actor_role IN ('super_admin', 'manager', 'admin') AND actor_id IS NOT NULL AND action <> 'auth.login_failed'
       ORDER BY actor_username ASC, id DESC`,
    );
    return { items, total: total!.n, page: q.page, pageSize: q.pageSize, actors };
  });

  app.get('/audit-logs/export.csv', { config: { permission: 'audit:read' } }, async (req, reply) => {
    const q = auditQuery.parse(req.query);
    const f = buildAuditFilters(q, isSuperAdmin(req.admin!));
    const rows = await db.query(
      `SELECT id, created_at, actor_username, actor_role, category, action, target_type, target_id, target_label,
         summary, ip_address, meta
       FROM audit_logs
       ${f.where()}
       ORDER BY id DESC
       LIMIT 10000`,
      f.params,
    );
    const columns = [
      'id',
      'created_at',
      'actor_username',
      'actor_role',
      'category',
      'action',
      'target_type',
      'target_id',
      'target_label',
      'summary',
      'ip_address',
      'meta',
    ];
    const csv = [
      columns.join(','),
      ...rows.map((r) =>
        columns
          .map((c) => csvCell(c === 'meta' ? JSON.stringify(r[c] ?? {}) : r[c]))
          .join(','),
      ),
    ].join('\r\n');
    reply.header('Content-Disposition', 'attachment; filename="audit-logs.csv"').type('text/csv; charset=utf-8');
    return '\uFEFF' + csv;
  });
}
