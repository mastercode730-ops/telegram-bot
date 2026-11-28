import type { FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import { ApiError } from './routes/common.js';

export const ROLES = ['super_admin', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'templates:read',
  'templates:write',
  'templates:delete',
  'chat:access',
  'requests:approve',
  'requests:decline',
  'data:read',
  'groups:manage',
  'groups:delete',
  'members:delete',
  'users:manage',
  'settings:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface AuthAdmin {
  id: number;
  username: string;
  role: Role;
  max_groups: number;
}

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  admin: [
    'templates:read',
    'templates:write',
    'chat:access',
    'requests:approve',
    'data:read',
    'groups:manage',
  ],
};

export function permissionsForRole(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return permissionsForRole(role).includes(permission);
}

export function isSuperAdmin(admin: Pick<AuthAdmin, 'role'>): boolean {
  return admin.role === 'super_admin';
}

export function requirePermission(req: FastifyRequest, permission: Permission): void {
  if (!req.admin || !hasPermission(req.admin.role, permission)) {
    throw new ApiError(403, 'You do not have permission to perform this action');
  }
}

/** Checks if an admin has access to an active (non-deleted) group. Super Admins can access all active groups. */
export async function canAccessGroup(db: Db, admin: AuthAdmin, chatId: number): Promise<boolean> {
  if (isSuperAdmin(admin)) {
    return Boolean(await db.one('SELECT 1 FROM groups WHERE chat_id = $1 AND deleted_at IS NULL', [chatId]));
  }
  return Boolean(
    await db.one(
      `SELECT 1 FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
       WHERE ag.admin_id = $1 AND ag.chat_id = $2 AND g.deleted_at IS NULL`,
      [admin.id, chatId],
    ),
  );
}

/** Checks if an admin can view/edit an active template (created by them, assigned to them, or used by one of their groups). */
export async function canAccessTemplate(db: Db, admin: AuthAdmin, templateId: number): Promise<boolean> {
  if (isSuperAdmin(admin)) {
    return Boolean(await db.one('SELECT 1 FROM templates WHERE id = $1 AND deleted_at IS NULL', [templateId]));
  }
  return Boolean(
    await db.one(
      `SELECT 1 FROM templates t
       WHERE t.id = $1 AND t.deleted_at IS NULL AND (
         t.created_by_admin_id = $2
         OR EXISTS (SELECT 1 FROM admin_templates at WHERE at.admin_id = $2 AND at.template_id = t.id)
         OR EXISTS (
           SELECT 1 FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
           WHERE ag.admin_id = $2 AND g.deleted_at IS NULL AND g.template_id = t.id
         )
       )`,
      [templateId, admin.id],
    ),
  );
}

/** Checks if an admin can access an active member (via at least one active membership in their assigned groups). */
export async function canAccessMember(db: Db, admin: AuthAdmin, telegramId: number): Promise<boolean> {
  if (isSuperAdmin(admin)) {
    return Boolean(await db.one('SELECT 1 FROM members WHERE telegram_id = $1 AND deleted_at IS NULL', [telegramId]));
  }
  return Boolean(
    await db.one(
      `SELECT 1 FROM members m
       WHERE m.telegram_id = $1 AND m.deleted_at IS NULL
         AND EXISTS (
           SELECT 1 FROM memberships x
           JOIN admin_groups ag ON ag.chat_id = x.chat_id
           JOIN groups g ON g.chat_id = x.chat_id
           WHERE x.telegram_id = m.telegram_id
             AND x.deleted_at IS NULL
             AND g.deleted_at IS NULL
             AND ag.admin_id = $2
         )`,
      [telegramId, admin.id],
    ),
  );
}
