import type { FastifyRequest } from 'fastify';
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
  'members:delete',
  'users:manage',
  'settings:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  admin: [
    'templates:read',
    'templates:write',
    'chat:access',
    'requests:approve',
    'data:read',
  ],
};

export function permissionsForRole(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return permissionsForRole(role).includes(permission);
}

export function requirePermission(req: FastifyRequest, permission: Permission): void {
  if (!req.admin || !hasPermission(req.admin.role, permission)) {
    throw new ApiError(403, 'You do not have permission to perform this action');
  }
}
