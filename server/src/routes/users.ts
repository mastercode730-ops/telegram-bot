import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { deleteOtherSessions, deleteUserSessions, hashPassword } from '../auth.js';
import { isSuperAdmin, ROLE_DISPLAY_NAMES, ROLES, type Role } from '../rbac.js';
import { SESSION_COOKIE } from './auth.js';
import { ApiError, idParam, type Deps } from './common.js';

interface AdminUserRow {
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
  created_at: Date;
  group_ids: number[];
  template_ids: number[];
  telegram_admin_ids: number[];
  bots: { id: number; name: string; username: string | null }[];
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
const maxGroupsSchema = z.coerce.number().int().min(0, 'Group limit cannot be negative').max(1000, 'Group limit is too large');
const idListSchema = z.array(z.coerce.number().int()).max(1000);

const selectUsersSql = (includeBots: boolean) => `
  SELECT a.id, a.username, a.role, a.max_groups, a.can_view_member_details, a.can_schedule_messages, a.can_broadcast_groups, a.can_manage_group_templates, a.telegram_id, a.telegram_username, a.created_at,
    COALESCE((
      SELECT json_agg(ag.chat_id ORDER BY ag.assigned_at ASC)
      FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
      WHERE ag.admin_id = a.id AND g.deleted_at IS NULL
    ), '[]') AS group_ids,
    COALESCE((
      SELECT json_agg(at.template_id ORDER BY at.assigned_at ASC)
      FROM admin_templates at JOIN templates t ON t.id = at.template_id
      WHERE at.admin_id = a.id AND t.deleted_at IS NULL
    ), '[]') AS template_ids,
    COALESCE((
      SELECT json_agg(mta.admin_id ORDER BY mta.assigned_at ASC)
      FROM manager_telegram_admins mta JOIN admins ta ON ta.id = mta.admin_id
      WHERE mta.manager_id = a.id AND ta.deleted_at IS NULL AND ta.role = 'admin'
    ), '[]') AS telegram_admin_ids,
    ${
      includeBots
        ? `COALESCE((
      SELECT json_agg(json_build_object('id', b.id, 'name', b.name, 'username', b.username) ORDER BY b.id ASC)
      FROM bots b
      WHERE b.owner_admin_id = a.id AND b.deleted_at IS NULL
    ), '[]')`
        : `'[]'::json`
    } AS bots
  FROM admins a
  WHERE a.deleted_at IS NULL
`;

const uniq = (ids: number[]) => [...new Set(ids)];

export function userRoutes(app: FastifyInstance, { db }: Deps) {
  const getUser = (id: number, includeBots: boolean) =>
    db.one<AdminUserRow>(`${selectUsersSql(includeBots)} AND a.id = $1`, [id]);

  app.get('/users', { config: { permission: 'users:manage' } }, (req) => {
    const superAdmin = isSuperAdmin(req.admin!);
    const scope = superAdmin ? '' : `AND a.role = 'admin'`;
    return db.query<AdminUserRow>(
      `${selectUsersSql(superAdmin)} ${scope} ORDER BY CASE WHEN a.role = 'super_admin' THEN 0 WHEN a.role = 'manager' THEN 1 ELSE 2 END, a.created_at ASC, a.id ASC`,
    );
  });

  app.post('/users', { config: { permission: 'users:manage' } }, async (req) => {
    const body = z
      .object({
        username: usernameSchema,
        password: passwordSchema,
        role: roleSchema.default('admin'),
        maxGroups: maxGroupsSchema.default(1),
        canViewMemberDetails: z.boolean().default(false),
        canScheduleMessages: z.boolean().default(true),
        canBroadcastGroups: z.boolean().default(false),
        canManageGroupTemplates: z.boolean().default(false),
        telegramId: z.coerce.number().int().positive().nullable().optional(),
        telegramUsername: z
          .string()
          .trim()
          .max(64)
          .transform((v) => v.replace(/^@/, '') || null)
          .nullable()
          .optional(),
        groupIds: idListSchema.default([]),
        templateIds: idListSchema.default([]),
        telegramAdminIds: idListSchema.default([]),
      })
      .parse(req.body);

    const groupIds = uniq(body.groupIds);
    const templateIds = uniq(body.templateIds);
    const telegramAdminIds = uniq(body.telegramAdminIds);

    if (!isSuperAdmin(req.admin!) && body.role !== 'admin') {
      throw new ApiError(403, 'Managers can only create Admin accounts');
    }
    if (!isSuperAdmin(req.admin!) && telegramAdminIds.length > 0) {
      throw new ApiError(403, 'Only Super Admin can assign Admin Telegram visibility to Managers');
    }

    if (body.role === 'admin' && groupIds.length > body.maxGroups) {
      throw new ApiError(400, `Cannot assign ${groupIds.length} groups when the max groups limit is ${body.maxGroups}`);
    }

    const existing = await db.one('SELECT 1 FROM admins WHERE lower(username) = lower($1) AND deleted_at IS NULL', [
      body.username,
    ]);
    if (existing) throw new ApiError(409, 'That username is already in use');

    const passwordHash = await hashPassword(body.password);

    try {
      const createdId = await db.tx(async (q) => {
        for (const chatId of groupIds) {
          const [g] = await q.query('SELECT is_approved FROM groups WHERE chat_id = $1 AND deleted_at IS NULL', [chatId]);
          if (!g) throw new ApiError(400, `Group ${chatId} was not found`);
        }
        for (const tplId of templateIds) {
          const [t] = await q.query('SELECT 1 FROM templates WHERE id = $1 AND deleted_at IS NULL', [tplId]);
          if (!t) throw new ApiError(400, `Template ${tplId} was not found`);
        }
        if (body.role === 'manager' && telegramAdminIds.length > 0) {
          for (const targetAdminId of telegramAdminIds) {
            const [ta] = await q.query(`SELECT 1 FROM admins WHERE id = $1 AND role = 'admin' AND deleted_at IS NULL`, [
              targetAdminId,
            ]);
            if (!ta) throw new ApiError(400, `Admin account ${targetAdminId} was not found`);
          }
        }

        const isElevated = body.role === 'super_admin' || body.role === 'manager';
        const [created] = await q.query<{ id: number }>(
          `INSERT INTO admins (username, password_hash, role, max_groups, can_view_member_details, can_schedule_messages, can_broadcast_groups, can_manage_group_templates, telegram_id, telegram_username)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [
            body.username,
            passwordHash,
            body.role,
            body.maxGroups,
            isElevated ? true : body.canViewMemberDetails,
            isElevated ? true : body.canScheduleMessages,
            isElevated ? true : body.canBroadcastGroups,
            isElevated ? true : body.canManageGroupTemplates,
            body.telegramId ?? null,
            body.telegramUsername ?? null,
          ],
        );

        for (const chatId of groupIds) {
          await q.query('INSERT INTO admin_groups (admin_id, chat_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
            created.id,
            chatId,
          ]);
        }
        for (const tplId of templateIds) {
          await q.query('INSERT INTO admin_templates (admin_id, template_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
            created.id,
            tplId,
          ]);
        }
        if (body.role === 'manager' && telegramAdminIds.length > 0) {
          for (const targetAdminId of telegramAdminIds) {
            await q.query(
              'INSERT INTO manager_telegram_admins (manager_id, admin_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
              [created.id, targetAdminId],
            );
          }
        }
        return created.id;
      });
      const createdUser = await getUser(createdId, isSuperAdmin(req.admin!));
      const isElevated = body.role === 'super_admin' || body.role === 'manager';
      await recordAudit(db, req, {
        action: 'user.created',
        category: 'users',
        summary: `Created ${ROLE_DISPLAY_NAMES[body.role]} account "${body.username}"`,
        targetType: 'admin',
        targetId: createdId,
        targetLabel: body.username,
        meta: {
          role: body.role,
          maxGroups: body.maxGroups,
          canViewMemberDetails: isElevated ? true : body.canViewMemberDetails,
          canScheduleMessages: isElevated ? true : body.canScheduleMessages,
          canBroadcastGroups: isElevated ? true : body.canBroadcastGroups,
          canManageGroupTemplates: isElevated ? true : body.canManageGroupTemplates,
          groupIds,
          templateIds,
          ...(body.role === 'manager' ? { telegramAdminIds } : {}),
        },
      });
      return createdUser;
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
        maxGroups: maxGroupsSchema.optional(),
        canViewMemberDetails: z.boolean().optional(),
        canScheduleMessages: z.boolean().optional(),
        canBroadcastGroups: z.boolean().optional(),
        canManageGroupTemplates: z.boolean().optional(),
        telegramId: z.coerce.number().int().positive().nullable().optional(),
        telegramUsername: z
          .string()
          .trim()
          .max(64)
          .transform((v) => v.replace(/^@/, '') || null)
          .nullable()
          .optional(),
        groupIds: idListSchema.optional(),
        templateIds: idListSchema.optional(),
        telegramAdminIds: idListSchema.optional(),
      })
      .refine(
        (v) =>
          v.role !== undefined ||
          v.password !== undefined ||
          v.maxGroups !== undefined ||
          v.canViewMemberDetails !== undefined ||
          v.canScheduleMessages !== undefined ||
          v.canBroadcastGroups !== undefined ||
          v.canManageGroupTemplates !== undefined ||
          v.telegramId !== undefined ||
          v.telegramUsername !== undefined ||
          v.groupIds !== undefined ||
          v.templateIds !== undefined ||
          v.telegramAdminIds !== undefined,
        { message: 'Provide at least one field to update' },
      )
      .parse(req.body);

    const passwordHash = body.password ? await hashPassword(body.password) : null;
    const groupIds = body.groupIds !== undefined ? uniq(body.groupIds) : undefined;
    const templateIds = body.templateIds !== undefined ? uniq(body.templateIds) : undefined;
    const telegramAdminIds = body.telegramAdminIds !== undefined ? uniq(body.telegramAdminIds) : undefined;

    if (!isSuperAdmin(req.admin!) && telegramAdminIds !== undefined) {
      throw new ApiError(403, 'Only Super Admin can assign Admin Telegram visibility to Managers');
    }

    await db.tx(async (q) => {
      const [target] = await q.query<{ id: number; role: Role; max_groups: number; telegram_username: string | null }>(
        'SELECT id, role, max_groups, telegram_username FROM admins WHERE id = $1 AND deleted_at IS NULL',
        [id],
      );
      if (!target) throw new ApiError(404, 'User not found');

      if (!isSuperAdmin(req.admin!)) {
        if (target.role !== 'admin') {
          throw new ApiError(403, 'Managers can only manage Admin accounts');
        }
        if (body.role !== undefined && body.role !== 'admin') {
          throw new ApiError(403, 'Managers cannot promote accounts to Manager or Super Admin');
        }
      }

      if (body.role !== undefined && body.role !== target.role) {
        if (target.id === req.admin!.id) {
          throw new ApiError(400, 'You cannot change your own role');
        }
        if (target.role === 'super_admin' && body.role !== 'super_admin') {
          const [count] = await q.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM admins WHERE role = 'super_admin' AND deleted_at IS NULL`,
          );
          if ((count?.n ?? 0) <= 1) {
            throw new ApiError(400, 'At least one Super Admin account must remain');
          }
        }
      }

      const nextRole = body.role ?? target.role;
      const nextMaxGroups = body.maxGroups ?? target.max_groups;

      if (nextRole === 'admin') {
        const effectiveCount =
          groupIds !== undefined
            ? groupIds.length
            : (
                await q.query<{ n: number }>(
                  `SELECT count(*)::int AS n FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
                   WHERE ag.admin_id = $1 AND g.deleted_at IS NULL`,
                  [id],
                )
              )[0]?.n ?? 0;

        if (effectiveCount > nextMaxGroups) {
          throw new ApiError(
            400,
            `This admin has ${effectiveCount} assigned group${effectiveCount === 1 ? '' : 's'}, which exceeds the max groups limit (${nextMaxGroups})`,
          );
        }
      }

      if (groupIds !== undefined) {
        for (const chatId of groupIds) {
          const [g] = await q.query('SELECT 1 FROM groups WHERE chat_id = $1 AND deleted_at IS NULL', [chatId]);
          if (!g) throw new ApiError(400, `Group ${chatId} was not found`);
        }
      }

      if (templateIds !== undefined) {
        for (const tplId of templateIds) {
          const [t] = await q.query('SELECT 1 FROM templates WHERE id = $1 AND deleted_at IS NULL', [tplId]);
          if (!t) throw new ApiError(400, `Template ${tplId} was not found`);
        }
      }

      if (telegramAdminIds !== undefined) {
        if (nextRole !== 'manager') {
          throw new ApiError(400, 'Admin Telegram visibility can only be assigned to Manager accounts');
        }
        for (const targetAdminId of telegramAdminIds) {
          const [ta] = await q.query(`SELECT 1 FROM admins WHERE id = $1 AND role = 'admin' AND deleted_at IS NULL`, [
            targetAdminId,
          ]);
          if (!ta) throw new ApiError(400, `Admin account ${targetAdminId} was not found`);
        }
      }

      const telegramUsernameChanged =
        body.telegramUsername !== undefined &&
        (body.telegramUsername ?? '').toLowerCase() !== (target.telegram_username ?? '').toLowerCase();
      const updateTelegramId = body.telegramId !== undefined || telegramUsernameChanged;
      await q.query(
        `UPDATE admins SET
           role = COALESCE($2, role),
           password_hash = COALESCE($3, password_hash),
           max_groups = COALESCE($4, max_groups),
           can_view_member_details = COALESCE($5, can_view_member_details),
           can_schedule_messages = COALESCE($6, can_schedule_messages),
           can_broadcast_groups = COALESCE($7, can_broadcast_groups),
           can_manage_group_templates = COALESCE($8, can_manage_group_templates),
           telegram_id = CASE WHEN $9::boolean THEN $10::bigint ELSE telegram_id END,
           telegram_username = CASE WHEN $11::boolean THEN $12::text ELSE telegram_username END
         WHERE id = $1`,
        [
          id,
          body.role ?? null,
          passwordHash,
          body.maxGroups ?? null,
          body.canViewMemberDetails ?? null,
          body.canScheduleMessages ?? null,
          body.canBroadcastGroups ?? null,
          body.canManageGroupTemplates ?? null,
          updateTelegramId,
          body.telegramId ?? null,
          body.telegramUsername !== undefined,
          body.telegramUsername ?? null,
        ],
      );

      if (groupIds !== undefined) {
        await q.query('DELETE FROM admin_groups WHERE admin_id = $1', [id]);
        for (const chatId of groupIds) {
          await q.query('INSERT INTO admin_groups (admin_id, chat_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, chatId]);
        }
      }

      if (templateIds !== undefined) {
        await q.query('DELETE FROM admin_templates WHERE admin_id = $1', [id]);
        for (const tplId of templateIds) {
          await q.query('INSERT INTO admin_templates (admin_id, template_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
            id,
            tplId,
          ]);
        }
      }

      if (nextRole !== 'manager') {
        await q.query('DELETE FROM manager_telegram_admins WHERE manager_id = $1', [id]);
      } else if (telegramAdminIds !== undefined) {
        await q.query('DELETE FROM manager_telegram_admins WHERE manager_id = $1', [id]);
        for (const targetAdminId of telegramAdminIds) {
          await q.query(
            'INSERT INTO manager_telegram_admins (manager_id, admin_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [id, targetAdminId],
          );
        }
      }
      if (nextRole !== 'admin') {
        await q.query('DELETE FROM manager_telegram_admins WHERE admin_id = $1', [id]);
      }
    });

    if (passwordHash) {
      if (id === req.admin!.id) {
        await deleteOtherSessions(db, id, req.cookies[SESSION_COOKIE]!);
      } else {
        await deleteUserSessions(db, id);
      }
    }

    const updatedUser = await getUser(id, isSuperAdmin(req.admin!));
    const changes: string[] = [];
    if (body.role !== undefined) changes.push(`role=${body.role}`);
    if (body.password !== undefined) changes.push('password reset');
    if (body.maxGroups !== undefined) changes.push(`maxGroups=${body.maxGroups}`);
    if (body.canViewMemberDetails !== undefined) changes.push(`details=${body.canViewMemberDetails ? 'on' : 'off'}`);
    if (body.canScheduleMessages !== undefined) changes.push(`scheduling=${body.canScheduleMessages ? 'on' : 'off'}`);
    if (body.canBroadcastGroups !== undefined) changes.push(`broadcasts=${body.canBroadcastGroups ? 'on' : 'off'}`);
    if (body.canManageGroupTemplates !== undefined) {
      changes.push(`groupTemplates=${body.canManageGroupTemplates ? 'on' : 'off'}`);
    }
    if (body.telegramUsername !== undefined) {
      changes.push(body.telegramUsername ? `telegram=@${body.telegramUsername}` : 'telegram cleared');
    }
    if (groupIds !== undefined) changes.push(`${groupIds.length} group(s)`);
    if (templateIds !== undefined) changes.push(`${templateIds.length} template(s)`);
    if (telegramAdminIds !== undefined) changes.push(`telegramAdmins=${telegramAdminIds.length}`);
    await recordAudit(db, req, {
      action: 'user.updated',
      category: 'users',
      summary: `Updated account "${updatedUser?.username ?? id}" (${changes.join(', ')})`,
      targetType: 'admin',
      targetId: id,
      targetLabel: updatedUser?.username ?? String(id),
      meta: {
        role: body.role,
        passwordReset: body.password !== undefined,
        maxGroups: body.maxGroups,
        canViewMemberDetails: body.canViewMemberDetails,
        canScheduleMessages: body.canScheduleMessages,
        canBroadcastGroups: body.canBroadcastGroups,
        canManageGroupTemplates: body.canManageGroupTemplates,
        groupIds,
        templateIds,
        telegramAdminIds,
      },
    });
    return updatedUser;
  });

  /** Soft-deletes a portal user so all records remain preserved in the database. */
  app.delete('/users/:id', { config: { permission: 'users:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    if (id === req.admin!.id) {
      throw new ApiError(400, 'You cannot delete your own account');
    }

    const deleted = await db.tx(async (q) => {
      const [target] = await q.query<{ id: number; username: string; role: Role }>(
        'SELECT id, username, role FROM admins WHERE id = $1 AND deleted_at IS NULL',
        [id],
      );
      if (!target) throw new ApiError(404, 'User not found');
      if (!isSuperAdmin(req.admin!) && target.role !== 'admin') {
        throw new ApiError(403, 'Managers can only remove Admin accounts');
      }
      if (target.role === 'super_admin') {
        const [count] = await q.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM admins WHERE role = 'super_admin' AND deleted_at IS NULL`,
        );
        if ((count?.n ?? 0) <= 1) {
          throw new ApiError(400, 'Cannot delete the last Super Admin account');
        }
      }
      await q.query('UPDATE admins SET deleted_at = now(), deleted_by_admin_id = $2 WHERE id = $1', [id, req.admin!.id]);
      await q.query('DELETE FROM manager_telegram_admins WHERE manager_id = $1 OR admin_id = $1', [id]);
      return target;
    });

    await deleteUserSessions(db, id);
    await recordAudit(db, req, {
      action: 'user.deleted',
      category: 'users',
      summary: `Removed ${ROLE_DISPLAY_NAMES[deleted.role]} account "${deleted.username}" from portal`,
      targetType: 'admin',
      targetId: id,
      targetLabel: deleted.username,
      meta: { role: deleted.role },
    });
    return { ok: true };
  });
}
