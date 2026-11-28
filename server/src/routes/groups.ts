import type { FastifyInstance } from 'fastify';
import { GrammyError } from 'grammy';
import { z } from 'zod';
import { canAccessGroup, canAccessTemplate, isSuperAdmin, requirePermission, type AuthAdmin } from '../rbac.js';
import { markJoined, setBotMembership, upsertGroup } from '../store.js';
import { ApiError, connectedBot, idParam, type Deps } from './common.js';

export function groupRoutes(app: FastifyInstance, { db, bot }: Deps) {
  const list = (admin: AuthAdmin, chatId: number | null = null) => {
    const superAdmin = isSuperAdmin(admin);
    return db.query(
      `SELECT g.*, t.name AS template_name, t.is_active AS template_active,
         (SELECT count(*) FROM memberships m JOIN members mb ON mb.telegram_id = m.telegram_id
          WHERE m.chat_id = g.chat_id AND m.status = 'joined' AND m.deleted_at IS NULL AND mb.deleted_at IS NULL) AS joined_count,
         (SELECT count(*) FROM memberships m JOIN members mb ON mb.telegram_id = m.telegram_id
          WHERE m.chat_id = g.chat_id AND m.status = 'pending' AND m.deleted_at IS NULL AND mb.deleted_at IS NULL) AS pending_count,
         ${
           superAdmin
             ? `COALESCE((
                  SELECT json_agg(json_build_object('id', a.id, 'username', a.username) ORDER BY a.username)
                  FROM admin_groups ag JOIN admins a ON a.id = ag.admin_id
                  WHERE ag.chat_id = g.chat_id AND a.deleted_at IS NULL
                ), '[]') AS assigned_admins`
             : `'[]'::json AS assigned_admins`
         }
       FROM groups g
       LEFT JOIN templates t ON t.id = g.template_id AND t.deleted_at IS NULL
       WHERE g.deleted_at IS NULL
         AND ($1::bigint IS NULL OR g.chat_id = $1::bigint)
         ${superAdmin ? '' : 'AND EXISTS (SELECT 1 FROM admin_groups ag WHERE ag.admin_id = $2 AND ag.chat_id = g.chat_id)'}
       ORDER BY g.created_at DESC`,
      superAdmin ? [chatId] : [chatId, admin.id],
    );
  };

  const getGroup = async (admin: AuthAdmin, id: number) => {
    const [group] = await list(admin, id);
    if (!group) {
      const exists = await db.one('SELECT 1 FROM groups WHERE chat_id = $1 AND deleted_at IS NULL', [id]);
      if (exists) throw new ApiError(403, 'You do not have access to this group');
      throw new ApiError(404, 'Group not found');
    }
    return group;
  };

  /** Reads the group's current details and the bot's permissions from Telegram. */
  async function sync(admin: AuthAdmin, ref: number | string, claiming = false) {
    const { api, info } = connectedBot(bot);
    const chat = await api.getChat(ref);
    if (chat.type === 'private') throw new ApiError(400, 'That is a private chat, not a group or channel');

    if (claiming && !isSuperAdmin(admin)) {
      const existing = await db.one<{
        chat_id: number;
        deleted_at: Date | null;
        created_by_admin_id: number | null;
        template_id: number | null;
      }>('SELECT chat_id, deleted_at, created_by_admin_id, template_id FROM groups WHERE chat_id = $1', [chat.id]);

      const alreadyMine = Boolean(
        await db.one('SELECT 1 FROM admin_groups WHERE admin_id = $1 AND chat_id = $2', [admin.id, chat.id]),
      );

      if (!alreadyMine || existing?.deleted_at) {
        const used = await db.one<{ n: number }>(
          `SELECT count(*)::int AS n FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
           WHERE ag.admin_id = $1 AND g.deleted_at IS NULL`,
          [admin.id],
        );
        if ((used?.n ?? 0) >= admin.max_groups) {
          throw new ApiError(
            403,
            `You have reached your group limit (${admin.max_groups}). Ask a Super Admin to increase your limit.`,
          );
        }

        if (existing && !existing.deleted_at) {
          const otherAdmin = await db.one(
            `SELECT 1 FROM admin_groups ag JOIN admins a ON a.id = ag.admin_id
             WHERE ag.chat_id = $1 AND ag.admin_id <> $2 AND a.deleted_at IS NULL`,
            [chat.id, admin.id],
          );
          if (otherAdmin) {
            throw new ApiError(403, 'This group is already assigned to another admin');
          }
          if (existing.created_by_admin_id !== null || existing.template_id !== null) {
            throw new ApiError(403, 'This group is already managed in the portal. Ask a Super Admin to assign it to you.');
          }
        }
      }
    }

    const me = await api.getChatMember(chat.id, info.id);
    await upsertGroup(db, chat);
    await setBotMembership(db, chat.id, me as { status: string; can_invite_users?: boolean });

    if (claiming) {
      await db.query(
        'UPDATE groups SET created_by_admin_id = COALESCE(created_by_admin_id, $2) WHERE chat_id = $1',
        [chat.id, admin.id],
      );
      if (!isSuperAdmin(admin)) {
        await db.query('INSERT INTO admin_groups (admin_id, chat_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
          admin.id,
          chat.id,
        ]);
      }
    }

    return getGroup(admin, chat.id);
  }

  app.get('/groups', { config: { permission: 'data:read' } }, (req) => list(req.admin!));

  app.post('/groups', { config: { permission: 'groups:manage' } }, async (req) => {
    const { chat } = z.object({ chat: z.string().trim().min(2).max(100) }).parse(req.body);
    if (!/^(-\d+|@\w+)$/.test(chat)) {
      throw new ApiError(400, 'Enter a chat ID such as -1001234567890, or a public @username');
    }
    return sync(req.admin!, chat.startsWith('@') ? chat : Number(chat), true);
  });

  app.patch('/groups/:id', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        templateId: z.number().int().nullable().optional(),
        autoSend: z.boolean().optional(),
        autoApprove: z.boolean().optional(),
      })
      .parse(req.body);
    await getGroup(req.admin!, id);
    if (body.templateId) {
      const ok = await canAccessTemplate(db, req.admin!, body.templateId);
      if (!ok) throw new ApiError(400, 'That template is not available for your account');
    }
    await db.query(
      `UPDATE groups SET
         template_id = CASE WHEN $2::boolean THEN $3::integer ELSE template_id END,
         auto_send = COALESCE($4::boolean, auto_send),
         auto_approve = COALESCE($5::boolean, auto_approve),
         updated_at = now()
       WHERE chat_id = $1 AND deleted_at IS NULL`,
      [id, body.templateId !== undefined, body.templateId ?? null, body.autoSend ?? null, body.autoApprove ?? null],
    );
    return getGroup(req.admin!, id);
  });

  app.post('/groups/:id/refresh', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await getGroup(req.admin!, id);
    return sync(req.admin!, id);
  });

  app.post('/groups/:id/invite-link', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await getGroup(req.admin!, id);
    const { api } = connectedBot(bot);
    const link = await api.createChatInviteLink(id, { name: 'Welcome Bot', creates_join_request: true });
    await db.query('UPDATE groups SET invite_link = $2, updated_at = now() WHERE chat_id = $1', [id, link.invite_link]);
    return getGroup(req.admin!, id);
  });

  /** Soft-deletes a group from the portal while keeping all group and membership records safe in the database. */
  app.delete('/groups/:id', { config: { permission: 'groups:delete' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await db.tx(async (q) => {
      await q.query(
        'UPDATE groups SET deleted_at = now(), deleted_by_admin_id = $2, updated_at = now() WHERE chat_id = $1 AND deleted_at IS NULL',
        [id, req.admin!.id],
      );
      await q.query('UPDATE memberships SET deleted_at = now(), updated_at = now() WHERE chat_id = $1 AND deleted_at IS NULL', [
        id,
      ]);
    });
    return { ok: true };
  });

  /** Manual approve or decline of a pending join request. */
  app.post('/memberships/:id/:action', { config: { authenticated: true } }, async (req) => {
    const { id, action } = idParam.extend({ action: z.enum(['approve', 'decline']) }).parse(req.params);
    requirePermission(req, action === 'approve' ? 'requests:approve' : 'requests:decline');
    const m = await db.one<{ chat_id: number; telegram_id: number; status: string }>(
      `SELECT x.chat_id, x.telegram_id, x.status
       FROM memberships x
       JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL
       JOIN members mb ON mb.telegram_id = x.telegram_id AND mb.deleted_at IS NULL
       WHERE x.id = $1 AND x.deleted_at IS NULL`,
      [id],
    );
    if (!m) throw new ApiError(409, 'This request is no longer pending');
    if (!(await canAccessGroup(db, req.admin!, m.chat_id))) {
      throw new ApiError(403, 'You do not have access to this group');
    }
    if (m.status !== 'pending') throw new ApiError(409, 'This request is no longer pending');
    if (
      await db.one(`SELECT 1 FROM join_jobs WHERE chat_id = $1 AND telegram_id = $2 AND state = 'queued'`, [
        m.chat_id,
        m.telegram_id,
      ])
    ) {
      throw new ApiError(409, 'The welcome message is still being processed. Try again in a few seconds.');
    }
    const { api } = connectedBot(bot);
    const closeJobs = (status: string) =>
      db.query(
        `UPDATE join_jobs SET approval_status = $3
         WHERE chat_id = $1 AND telegram_id = $2 AND approval_status IN ('waiting_manual', 'failed')`,
        [m.chat_id, m.telegram_id, status],
      );
    try {
      if (action === 'approve') await api.approveChatJoinRequest(m.chat_id, m.telegram_id);
      else await api.declineChatJoinRequest(m.chat_id, m.telegram_id);
    } catch (err) {
      if (err instanceof GrammyError && /USER_ALREADY_PARTICIPANT/.test(err.description)) {
        await markJoined(db, m.chat_id, m.telegram_id);
        await closeJobs('external');
        return { ok: true };
      }
      if (err instanceof GrammyError && /HIDE_REQUESTER_MISSING/.test(err.description)) {
        await db.query(`UPDATE memberships SET status = 'closed', updated_at = now() WHERE id = $1`, [id]);
        await closeJobs('external');
        throw new ApiError(409, 'Telegram no longer has this request. It was handled elsewhere or withdrawn.');
      }
      throw err;
    }
    if (action === 'approve') await markJoined(db, m.chat_id, m.telegram_id);
    else await db.query(`UPDATE memberships SET status = 'declined', updated_at = now() WHERE id = $1`, [id]);
    await closeJobs(action === 'approve' ? 'approved' : 'declined');
    return { ok: true };
  });
}
