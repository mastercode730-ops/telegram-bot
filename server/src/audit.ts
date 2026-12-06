import type { FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import type { Role } from './rbac.js';

export const AUDIT_CATEGORIES = [
  'auth',
  'bots',
  'groups',
  'templates',
  'members',
  'chats',
  'schedules',
  'broadcasts',
  'users',
  'telegram',
] as const;

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export interface AuditEntry {
  action: string;
  category: AuditCategory;
  summary: string;
  targetType?: string | null;
  targetId?: string | number | null;
  targetLabel?: string | null;
  meta?: Record<string, unknown>;
  /** Optional explicit actor override (used for login / failed login before req.admin is populated). */
  actor?: { id: number | null; username: string; role: Role | 'anonymous' };
}

/**
 * Persists an append-only audit trail entry for Super Admin review.
 * Never throws into the calling route so primary user actions are never disrupted by logging errors.
 */
export async function recordAudit(db: Db, req: FastifyRequest, entry: AuditEntry): Promise<void> {
  const actorId = entry.actor ? entry.actor.id : (req.admin?.id ?? null);
  const actorUsername = entry.actor ? entry.actor.username : (req.admin?.username ?? 'unknown');
  const actorRole = entry.actor ? entry.actor.role : (req.admin?.role ?? 'anonymous');
  // Do not track anonymous / unauthenticated / unknown users in audit logs.
  if (actorId == null || actorRole === 'anonymous') return;
  const rawUa = req.headers['user-agent'];
  const userAgent = typeof rawUa === 'string' ? rawUa.slice(0, 250) : null;
  const ip = req.ip ? String(req.ip).slice(0, 64) : null;

  try {
    await db.query(
      `INSERT INTO audit_logs
         (actor_id, actor_username, actor_role, action, category, target_type, target_id, target_label, summary, meta, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text::jsonb, $11, $12)`,
      [
        actorId,
        actorUsername,
        actorRole,
        entry.action,
        entry.category,
        entry.targetType ?? null,
        entry.targetId !== undefined && entry.targetId !== null ? String(entry.targetId) : null,
        entry.targetLabel ?? null,
        entry.summary.slice(0, 500),
        JSON.stringify(entry.meta ?? {}),
        ip,
        userAgent,
      ],
    );
  } catch (err) {
    console.warn('Failed to write audit log:', err);
  }
}
