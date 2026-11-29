import type { FastifyInstance } from 'fastify';
import { GrammyError } from 'grammy';
import { z } from 'zod';
import { canAccessGroup, canAccessTemplate, isSuperAdmin, requirePermission, type AuthAdmin } from '../rbac.js';
import { markJoined, setBotMembership, upsertGroup } from '../store.js';
import { ApiError, connectedBot, idParam, type Deps } from './common.js';

export function groupRoutes(app: FastifyInstance, { db, bots }: Deps) {
  const list = (admin: AuthAdmin, opts: { chatId?: number | null; botId?: number | null } = {}) => {
    const superAdmin = isSuperAdmin(admin);
    const chatId = opts.chatId ?? null;
    const botId = opts.botId ?? null;
    return db.query(
      `SELECT g.*, b.name AS bot_name, b.username AS bot_username,
         t.name AS template_name, t.is_active AS template_active,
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
       LEFT JOIN bots b ON b.id = g.bot_id
       LEFT JOIN templates t ON t.id = g.template_id AND t.deleted_at IS NULL
       WHERE g.deleted_at IS NULL
         AND ($1::bigint IS NULL OR g.chat_id = $1::bigint)
         AND ($2::integer IS NULL OR g.bot_id = $2::integer)
         ${
           superAdmin
             ? ''
             : 'AND g.is_approved = true AND EXISTS (SELECT 1 FROM admin_groups ag WHERE ag.admin_id = $3 AND ag.chat_id = g.chat_id)'
         }
       ORDER BY g.is_approved ASC, g.created_at DESC`,
      superAdmin ? [chatId, botId] : [chatId, botId, admin.id],
    );
  };

  const getGroup = async (admin: AuthAdmin, id: number) => {
    const [group] = await list(admin, { chatId: id });
    if (!group) {
      const exists = await db.one('SELECT 1 FROM groups WHERE chat_id = $1 AND deleted_at IS NULL', [id]);
      if (exists) throw new ApiError(403, 'You do not have access to this group');
      throw new ApiError(404, 'Group not found');
    }
    return group;
  };

  /** Reads the group's current details and the bot's permissions from Telegram. Super Admin only. */
  async function sync(admin: AuthAdmin, ref: number | string, botId?: number | null, approve = false) {
    const { botId: resolvedBotId, api, info } = connectedBot(bots, botId);
    const chat = await api.getChat(ref);
    if (chat.type === 'private') throw new ApiError(400, 'That is a private chat, not a group or channel');
    const me = await api.getChatMember(chat.id, info.id);
    await upsertGroup(db, chat, resolvedBotId);
    await setBotMembership(db, chat.id, me as { status: string; can_invite_users?: boolean });
    if (approve) {
      await db.query(
        'UPDATE groups SET bot_id = $2, is_approved = true, created_by_admin_id = COALESCE(created_by_admin_id, $3), updated_at = now() WHERE chat_id = $1',
        [chat.id, resolvedBotId, admin.id],
      );
    }
    return getGroup(admin, chat.id);
  }

  app.get('/groups', { config: { permission: 'data:read' } }, (req) => {
    const { botId } = z.object({ botId: z.coerce.number().int().optional() }).parse(req.query);
    return list(req.admin!, { botId: botId ?? null });
  });

  // Super Admin ONLY: connect/add a group with a chosen bot (automatically marked approved).
  app.post('/groups', { config: { permission: 'groups:manage' } }, async (req) => {
    const { chat, botId } = z
      .object({ chat: z.string().trim().min(2).max(100), botId: z.coerce.number().int().optional() })
      .parse(req.body);
    if (!/^(-\d+|@\w+)$/.test(chat)) {
      throw new ApiError(400, 'Enter a chat ID such as -1001234567890, or a public @username');
    }
    return sync(req.admin!, chat.startsWith('@') ? chat : Number(chat), botId ?? null, true);
  });

  // Super Admin ONLY: update group settings (template, auto-send, auto-approve).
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
      if (!ok) throw new ApiError(400, 'That template no longer exists');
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

  // Super Admin ONLY: approve a group that was discovered in Telegram.
  app.post('/groups/:id/approve', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await getGroup(req.admin!, id);
    await db.query('UPDATE groups SET is_approved = true, updated_at = now() WHERE chat_id = $1 AND deleted_at IS NULL', [id]);
    return getGroup(req.admin!, id);
  });

  // Super Admin ONLY: make the bot leave an unauthorized Telegram group and soft-delete it from the portal.
  app.post('/groups/:id/leave', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const group = await getGroup(req.admin!, id);
    const { api } = connectedBot(bots, group.bot_id);
    try {
      await api.leaveChat(id);
    } catch (err) {
      if (!(err instanceof GrammyError && /not a member|kicked|chat not found/i.test(err.description))) {
        throw err;
      }
    }
    await db.tx(async (q) => {
      await q.query(
        `UPDATE groups SET bot_status = 'left', can_invite_users = false, is_approved = false,
           deleted_at = now(), deleted_by_admin_id = $2, updated_at = now()
         WHERE chat_id = $1 AND deleted_at IS NULL`,
        [id, req.admin!.id],
      );
      await q.query('UPDATE memberships SET deleted_at = now(), updated_at = now() WHERE chat_id = $1 AND deleted_at IS NULL', [
        id,
      ]);
    });
    return { ok: true };
  });

  // Super Admin ONLY: refresh group from Telegram.
  app.post('/groups/:id/refresh', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const group = await getGroup(req.admin!, id);
    return sync(req.admin!, id, group.bot_id, false);
  });

  // Super Admin ONLY: create invite link.
  app.post('/groups/:id/invite-link', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const group = await getGroup(req.admin!, id);
    const { api } = connectedBot(bots, group.bot_id);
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
    const m = await db.one<{ chat_id: number; bot_id: number | null; telegram_id: number; status: string; is_approved: boolean }>(
      `SELECT x.chat_id, g.bot_id, x.telegram_id, x.status, g.is_approved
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
    if (!m.is_approved) {
      throw new ApiError(403, 'This group must be approved by a Super Admin first');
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
    const { api } = connectedBot(bots, m.bot_id);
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
