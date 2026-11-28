import type { FastifyInstance } from 'fastify';
import { GrammyError } from 'grammy';
import { z } from 'zod';
import { requirePermission } from '../rbac.js';
import { markJoined, setBotMembership, upsertGroup } from '../store.js';
import { ApiError, connectedBot, idParam, type Deps } from './common.js';

export function groupRoutes(app: FastifyInstance, { db, bot }: Deps) {
  const list = (chatId: number | null = null) =>
    db.query(
      `SELECT g.*, t.name AS template_name, t.is_active AS template_active,
         (SELECT count(*) FROM memberships m WHERE m.chat_id = g.chat_id AND m.status = 'joined') AS joined_count,
         (SELECT count(*) FROM memberships m WHERE m.chat_id = g.chat_id AND m.status = 'pending') AS pending_count
       FROM groups g LEFT JOIN templates t ON t.id = g.template_id
       WHERE $1::bigint IS NULL OR g.chat_id = $1::bigint
       ORDER BY g.created_at DESC`,
      [chatId],
    );

  const getGroup = async (id: number) => {
    const [group] = await list(id);
    if (!group) throw new ApiError(404, 'Group not found');
    return group;
  };

  /** Reads the group's current details and the bot's permissions from Telegram. */
  async function sync(ref: number | string) {
    const { api, info } = connectedBot(bot);
    const chat = await api.getChat(ref);
    if (chat.type === 'private') throw new ApiError(400, 'That is a private chat, not a group or channel');
    const me = await api.getChatMember(chat.id, info.id);
    await upsertGroup(db, chat);
    await setBotMembership(db, chat.id, me as { status: string; can_invite_users?: boolean });
    return getGroup(chat.id);
  }

  app.get('/groups', { config: { permission: 'data:read' } }, () => list());

  app.post('/groups', { config: { permission: 'groups:manage' } }, async (req) => {
    const { chat } = z.object({ chat: z.string().trim().min(2).max(100) }).parse(req.body);
    if (!/^(-\d+|@\w+)$/.test(chat)) {
      throw new ApiError(400, 'Enter a chat ID such as -1001234567890, or a public @username');
    }
    return sync(chat.startsWith('@') ? chat : Number(chat));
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
    await getGroup(id);
    if (body.templateId && !(await db.one('SELECT 1 FROM templates WHERE id = $1', [body.templateId]))) {
      throw new ApiError(400, 'That template no longer exists');
    }
    await db.query(
      `UPDATE groups SET
         template_id = CASE WHEN $2::boolean THEN $3::integer ELSE template_id END,
         auto_send = COALESCE($4::boolean, auto_send),
         auto_approve = COALESCE($5::boolean, auto_approve),
         updated_at = now()
       WHERE chat_id = $1`,
      [id, body.templateId !== undefined, body.templateId ?? null, body.autoSend ?? null, body.autoApprove ?? null],
    );
    return getGroup(id);
  });

  app.post('/groups/:id/refresh', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await getGroup(id);
    return sync(id);
  });

  app.post('/groups/:id/invite-link', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await getGroup(id);
    const { api } = connectedBot(bot);
    const link = await api.createChatInviteLink(id, { name: 'Welcome Bot', creates_join_request: true });
    await db.query('UPDATE groups SET invite_link = $2, updated_at = now() WHERE chat_id = $1', [id, link.invite_link]);
    return getGroup(id);
  });

  app.delete('/groups/:id', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await db.query('DELETE FROM groups WHERE chat_id = $1', [id]);
    return { ok: true };
  });

  /** Manual approve or decline of a pending join request. */
  app.post('/memberships/:id/:action', { config: { authenticated: true } }, async (req) => {
    const { id, action } = idParam.extend({ action: z.enum(['approve', 'decline']) }).parse(req.params);
    requirePermission(req, action === 'approve' ? 'requests:approve' : 'requests:decline');
    const m = await db.one<{ chat_id: number; telegram_id: number; status: string }>(
      'SELECT chat_id, telegram_id, status FROM memberships WHERE id = $1',
      [id],
    );
    if (!m || m.status !== 'pending') throw new ApiError(409, 'This request is no longer pending');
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
