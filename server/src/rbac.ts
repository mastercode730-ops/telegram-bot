import type { FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import { ApiError } from './routes/common.js';

export const ROLES = ['super_admin', 'manager', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_DISPLAY_NAMES: Record<Role, string> = {
  super_admin: 'Super Admin',
  manager: 'Manager',
  admin: 'Admin',
};

export const PERMISSIONS = [
  'templates:read',
  'templates:write',
  'templates:delete',
  'chat:access',
  'requests:approve',
  'requests:decline',
  'data:read',
  'groups:manage',
  'groups:template',
  'groups:delete',
  'members:delete',
  'schedules:read',
  'schedules:write',
  'schedules:delete',
  'broadcasts:read',
  'broadcasts:write',
  'broadcasts:delete',
  'bots:manage',
  'users:manage',
  'audit:read',
  'settings:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface AuthAdmin {
  id: number;
  username: string;
  role: Role;
  max_groups: number;
  can_view_member_details: boolean;
  can_schedule_messages: boolean;
  can_broadcast_groups: boolean;
  can_manage_group_templates: boolean;
  telegram_id: number | null;
  telegram_username: string | null;
}

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  manager: PERMISSIONS.filter((p) => p !== 'bots:manage'),
  admin: [
    'templates:read',
    'templates:write',
    'chat:access',
    'requests:approve',
    'data:read',
    'groups:template',
    'schedules:read',
    'schedules:write',
    'broadcasts:read',
    'broadcasts:write',
  ],
};

export function permissionsForRole(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

/** Computes effective permissions for an account, factoring in Super Admin per-account toggles. */
export function permissionsForAdmin(
  admin: Pick<AuthAdmin, 'role' | 'can_schedule_messages' | 'can_broadcast_groups' | 'can_manage_group_templates'>,
): Permission[] {
  let base = [...permissionsForRole(admin.role)];
  if (admin.role === 'admin' && !admin.can_schedule_messages) {
    base = base.filter((p) => p !== 'schedules:write');
  }
  if (admin.role === 'admin' && !admin.can_broadcast_groups) {
    base = base.filter((p) => p !== 'broadcasts:write');
  }
  if (admin.role === 'admin' && !admin.can_manage_group_templates) {
    base = base.filter((p) => p !== 'groups:template');
  }
  return base;
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return permissionsForRole(role).includes(permission);
}

export function adminHasPermission(
  admin: Pick<AuthAdmin, 'role' | 'can_schedule_messages' | 'can_broadcast_groups' | 'can_manage_group_templates'>,
  permission: Permission,
): boolean {
  if (admin.role === 'admin' && permission === 'schedules:write' && !admin.can_schedule_messages) {
    return false;
  }
  if (admin.role === 'admin' && permission === 'broadcasts:write' && !admin.can_broadcast_groups) {
    return false;
  }
  if (admin.role === 'admin' && permission === 'groups:template' && !admin.can_manage_group_templates) {
    return false;
  }
  return hasPermission(admin.role, permission);
}

export function isSuperAdmin(admin: Pick<AuthAdmin, 'role'>): boolean {
  return admin.role === 'super_admin';
}

export function isManager(admin: Pick<AuthAdmin, 'role'>): boolean {
  return admin.role === 'manager';
}

/** True for Super Admin and Manager — both have platform-wide operational visibility (groups, chats, members, templates, logs). */
export function hasGlobalScope(admin: Pick<AuthAdmin, 'role'>): boolean {
  return admin.role === 'super_admin' || admin.role === 'manager';
}

export function canViewMemberDetails(admin: Pick<AuthAdmin, 'role' | 'can_view_member_details'>): boolean {
  return hasGlobalScope(admin) || admin.can_view_member_details;
}

export function requirePermission(req: FastifyRequest, permission: Permission): void {
  if (!req.admin || !adminHasPermission(req.admin, permission)) {
    throw new ApiError(403, 'You do not have permission to perform this action');
  }
}

/** Checks if an admin has access to an active, approved group. Super Admins and Managers can access all active groups. */
export async function canAccessGroup(db: Db, admin: AuthAdmin, chatId: number): Promise<boolean> {
  if (hasGlobalScope(admin)) {
    return Boolean(await db.one('SELECT 1 FROM groups WHERE chat_id = $1 AND deleted_at IS NULL', [chatId]));
  }
  return Boolean(
    await db.one(
      `SELECT 1 FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
       WHERE ag.admin_id = $1 AND ag.chat_id = $2 AND g.deleted_at IS NULL AND g.is_approved = true`,
      [admin.id, chatId],
    ),
  );
}

/** Checks if an admin can view/edit an active template (created by them, assigned to them, or used by one of their approved groups). */
export async function canAccessTemplate(db: Db, admin: AuthAdmin, templateId: number): Promise<boolean> {
  if (hasGlobalScope(admin)) {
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
           WHERE ag.admin_id = $2 AND g.deleted_at IS NULL AND g.is_approved = true AND g.template_id = t.id
         )
       )`,
      [templateId, admin.id],
    ),
  );
}

/** Checks if an admin can access an active member (via at least one active membership in their approved assigned groups). */
export async function canAccessMember(db: Db, admin: AuthAdmin, telegramId: number): Promise<boolean> {
  if (hasGlobalScope(admin)) {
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
             AND g.is_approved = true
             AND ag.admin_id = $2
         )`,
      [telegramId, admin.id],
    ),
  );
}

/**
 * Resolves a member identifier from API params/body into the real `telegram_id`.
 * When `can_view_member_details` is disabled for an Admin, routes accept the opaque `members.ref_id`
 * so the real Telegram user ID never needs to be exposed in URLs or JSON responses.
 */
export async function resolveMemberTelegramId(db: Db, admin: AuthAdmin, idOrRef: number): Promise<number | null> {
  if (canViewMemberDetails(admin)) {
    const row = await db.one<{ telegram_id: number }>(
      'SELECT telegram_id FROM members WHERE telegram_id = $1 AND deleted_at IS NULL',
      [idOrRef],
    );
    return row?.telegram_id ?? null;
  }
  const row = await db.one<{ telegram_id: number }>(
    'SELECT telegram_id FROM members WHERE ref_id = $1 AND deleted_at IS NULL',
    [idOrRef],
  );
  return row?.telegram_id ?? null;
}
