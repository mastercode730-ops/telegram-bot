import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import {
  createSession,
  deleteOtherSessions,
  deleteSession,
  hashPassword,
  verifyPassword,
} from '../auth.js';
import type { Db } from '../db.js';
import { canViewMemberDetails, hasGlobalScope, isSuperAdmin, permissionsForAdmin, type AuthAdmin } from '../rbac.js';
import { ApiError, type Deps } from './common.js';

export const SESSION_COOKIE = 'session';

async function computeHasTelegramMenu(db: Db, user: AuthAdmin): Promise<boolean> {
  if (isSuperAdmin(user)) return true;
  if (user.role === 'admin') return Boolean(user.telegram_id || user.telegram_username);
  if (user.role === 'manager') {
    return Boolean(
      await db.one(
        `SELECT 1
         FROM manager_telegram_admins m
         JOIN admins a ON a.id = m.admin_id
         WHERE m.manager_id = $1 AND a.deleted_at IS NULL AND a.role = 'admin'
         LIMIT 1`,
        [user.id],
      ),
    );
  }
  return false;
}

const authResponse = async (db: Db, user: AuthAdmin) => ({
  id: user.id,
  username: user.username,
  role: user.role,
  maxGroups: user.max_groups,
  canViewMemberDetails: canViewMemberDetails(user),
  canScheduleMessages: hasGlobalScope(user) || user.can_schedule_messages,
  canBroadcastGroups: hasGlobalScope(user) || user.can_broadcast_groups,
  canManageGroupTemplates: hasGlobalScope(user) || user.can_manage_group_templates,
  telegramId: user.telegram_id ?? null,
  telegramUsername: user.telegram_username ?? null,
  hasTelegramMenu: await computeHasTelegramMenu(db, user),
  permissions: permissionsForAdmin(user),
});

function resolveCookiePath(publicUrl: string) {
  if (!publicUrl) return '/';
  try {
    const pathname = new URL(publicUrl).pathname.replace(/\/+$/, '');
    return pathname || '/';
  } catch {
    return '/';
  }
}

export function authRoutes(app: FastifyInstance, { db, config }: Deps) {
  const cookieOpts = {
    path: resolveCookiePath(config.PUBLIC_URL),
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: config.cookieSecure,
  };

  app.post(
    '/auth/login',
    { config: { public: true, rateLimit: { max: 8, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { username, password } = z
        .object({ username: z.string().max(100), password: z.string().max(200) })
        .parse(req.body);
      const admin = await db.one<AuthAdmin & { password_hash: string }>(
        `SELECT id, username, password_hash, role, max_groups, can_view_member_details, can_schedule_messages, can_broadcast_groups, can_manage_group_templates, telegram_id, telegram_username
         FROM admins WHERE username = $1 AND deleted_at IS NULL`,
        [username],
      );
      // Hash even for unknown users so response time does not reveal which usernames exist.
      const ok = admin
        ? await verifyPassword(password, admin.password_hash)
        : (await hashPassword(password), false);
      if (!admin || !ok) {
        throw new ApiError(401, 'Wrong username or password');
      }

      // Revoke any previous session cookie present on this browser before issuing a fresh one.
      const prevToken = req.cookies[SESSION_COOKIE];
      if (prevToken) await deleteSession(db, prevToken);

      // Browser session cookie (omits maxAge so closing the browser ends the session),
      // backed by server-side absolute (SESSION_HOURS) and idle (SESSION_IDLE_MINUTES) expiry.
      reply.setCookie(SESSION_COOKIE, await createSession(db, admin.id, config.SESSION_HOURS), cookieOpts);
      await recordAudit(db, req, {
        action: 'auth.login',
        category: 'auth',
        summary: `Signed in to the portal`,
        targetType: 'admin',
        targetId: admin.id,
        targetLabel: admin.username,
        actor: { id: admin.id, username: admin.username, role: admin.role },
      });
      return authResponse(db, admin);
    },
  );

  app.post('/auth/logout', { config: { authenticated: true } }, async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await deleteSession(db, token);
    reply.clearCookie(SESSION_COOKIE, cookieOpts);
    await recordAudit(db, req, {
      action: 'auth.logout',
      category: 'auth',
      summary: `Signed out of the portal`,
      targetType: 'admin',
      targetId: req.admin!.id,
      targetLabel: req.admin!.username,
    });
    return { ok: true };
  });

  app.get('/auth/me', { config: { authenticated: true } }, async (req) => authResponse(db, req.admin!));

  app.post(
    '/auth/password',
    { config: { permission: 'settings:manage', rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (req) => {
      const { currentPassword, newPassword } = z
        .object({
          currentPassword: z.string().max(200),
          newPassword: z.string().min(8, 'The new password needs at least 8 characters').max(200),
        })
        .parse(req.body);
      const row = await db.one<{ password_hash: string }>(
        'SELECT password_hash FROM admins WHERE id = $1 AND deleted_at IS NULL',
        [req.admin!.id],
      );
      if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
        throw new ApiError(400, 'The current password is wrong');
      }
      await db.query('UPDATE admins SET password_hash = $2 WHERE id = $1', [req.admin!.id, await hashPassword(newPassword)]);
      await deleteOtherSessions(db, req.admin!.id, req.cookies[SESSION_COOKIE]!);
      await recordAudit(db, req, {
        action: 'auth.password_changed',
        category: 'auth',
        summary: `Changed own account password and revoked other sessions`,
        targetType: 'admin',
        targetId: req.admin!.id,
        targetLabel: req.admin!.username,
      });
      return { ok: true };
    },
  );
}
