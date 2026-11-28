import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteOtherSessions, deleteUserSessions, hashPassword } from '../auth.js';
import { ROLES, type Role } from '../rbac.js';
import { SESSION_COOKIE } from './auth.js';
import { ApiError, idParam, type Deps } from './common.js';

interface AdminUserRow {
  id: number;
  username: string;
  role: Role;
  created_at: Date;
}

const usernameSchema = z
  .string()
  .trim()
  .min(2, 'Username must be at least 2 characters')
  .max(50, 'Username must be 50 characters or fewer')
  .regex(/^[A-Za-z0-9._-]+$/, 'Username can only use letters, numbers, dots, underscores, and hyphens');

const passwordSchema = z
  .string()
  .min(8, 'Password needs at least 8 characters')
  .max(200, 'Password must be 200 characters or fewer');

const roleSchema = z.enum(ROLES);

export function userRoutes(app: FastifyInstance, { db }: Deps) {
  app.get('/users', { config: { permission: 'users:manage' } }, () =>
    db.query<AdminUserRow>(
      `SELECT id, username, role, created_at FROM admins
       ORDER BY CASE WHEN role = 'super_admin' THEN 0 ELSE 1 END, created_at ASC, id ASC`,
    ),
  );

  app.post('/users', { config: { permission: 'users:manage' } }, async (req) => {
    const body = z
      .object({
        username: usernameSchema,
        password: passwordSchema,
        role: roleSchema.default('admin'),
      })
      .parse(req.body);

    const existing = await db.one('SELECT 1 FROM admins WHERE lower(username) = lower($1)', [body.username]);
    if (existing) throw new ApiError(409, 'That username is already in use');

    const passwordHash = await hashPassword(body.password);
    try {
      const created = await db.one<AdminUserRow>(
        `INSERT INTO admins (username, password_hash, role) VALUES ($1, $2, $3)
         RETURNING id, username, role, created_at`,
        [body.username, passwordHash, body.role],
      );
      return created;
    } catch (err: any) {
      if (err?.code === '23505') throw new ApiError(409, 'That username is already in use');
      throw err;
    }
  });

  app.patch('/users/:id', { config: { permission: 'users:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        role: roleSchema.optional(),
        password: passwordSchema.optional(),
      })
      .refine((v) => v.role !== undefined || v.password !== undefined, {
        message: 'Provide a role or password to update',
      })
      .parse(req.body);

    const passwordHash = body.password ? await hashPassword(body.password) : null;

    const updated = await db.tx(async (q) => {
      const [target] = await q.query<AdminUserRow>('SELECT id, username, role, created_at FROM admins WHERE id = $1', [id]);
      if (!target) throw new ApiError(404, 'User not found');

      if (body.role !== undefined && body.role !== target.role) {
        if (target.id === req.admin!.id) {
          throw new ApiError(400, 'You cannot change your own role');
        }
        if (target.role === 'super_admin' && body.role !== 'super_admin') {
          const [count] = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM admins WHERE role = 'super_admin'`);
          if ((count?.n ?? 0) <= 1) {
            throw new ApiError(400, 'At least one Super Admin account must remain');
          }
        }
      }

      const [row] = await q.query<AdminUserRow>(
        `UPDATE admins SET
           role = COALESCE($2, role),
           password_hash = COALESCE($3, password_hash)
         WHERE id = $1
         RETURNING id, username, role, created_at`,
        [id, body.role ?? null, passwordHash],
      );
      return row;
    });

    if (passwordHash) {
      if (id === req.admin!.id) {
        await deleteOtherSessions(db, id, req.cookies[SESSION_COOKIE]!);
      } else {
        await deleteUserSessions(db, id);
      }
    }

    return updated;
  });

  app.delete('/users/:id', { config: { permission: 'users:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    if (id === req.admin!.id) {
      throw new ApiError(400, 'You cannot delete your own account');
    }

    await db.tx(async (q) => {
      const [target] = await q.query<AdminUserRow>('SELECT id, role FROM admins WHERE id = $1', [id]);
      if (!target) throw new ApiError(404, 'User not found');
      if (target.role === 'super_admin') {
        const [count] = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM admins WHERE role = 'super_admin'`);
        if ((count?.n ?? 0) <= 1) {
          throw new ApiError(400, 'Cannot delete the last Super Admin account');
        }
      }
      await q.query('DELETE FROM admins WHERE id = $1', [id]);
    });

    return { ok: true };
  });
}
