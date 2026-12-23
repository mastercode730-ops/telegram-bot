import type { FastifyInstance } from 'fastify';
import { GrammyError, InlineKeyboard } from 'grammy';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { buildVars, render, TEXT_LIMIT } from '../format.js';
import {
  adminHasPermission,
  canAccessGroup,
  canAccessTemplate,
  hasGlobalScope,
  isSuperAdmin,
  requirePermission,
  type AuthAdmin,
} from '../rbac.js';
import { markJoined, setBotMembership, upsertGroup } from '../store.js';
import { describeError } from '../telegram.js';
import { ApiError, connectedBot, idParam, type Deps } from './common.js';

export function groupRoutes(app: FastifyInstance, { db, bots }: Deps) {
  const list = (admin: AuthAdmin, opts: { chatId?: number | null; botId?: number | null } = {}) => {
    const superAdmin = hasGlobalScope(admin);
    const showBotInfo = isSuperAdmin(admin);
    const chatId = opts.chatId ?? null;
    const botId = opts.botId ?? null;
    return db.query(
      `SELECT g.*, ${showBotInfo ? 'b.name' : 'NULL::text'} AS bot_name, ${showBotInfo ? 'b.username' : 'NULL::text'} AS bot_username,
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

  /** If a bot is owned by an active Admin account, automatically assign an approved group on that bot to its owner Admin. */
  async function assignToBotOwnerIfAny(chatId: number, botId: number | null) {
    if (!botId) return null;
    const owner = await db.one<{ id: number; username: string }>(
      `SELECT a.id, a.username
       FROM bots b
       JOIN admins a ON a.id = b.owner_admin_id
       WHERE b.id = $1 AND b.deleted_at IS NULL AND a.deleted_at IS NULL AND a.role = 'admin'`,
      [botId],
    );
    if (!owner) return null;
    await db.query(
      'INSERT INTO admin_groups (admin_id, chat_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [owner.id, chatId],
    );
    return owner;
  }

  /** Reads the group's current details and the bot's permissions from Telegram. */
  async function sync(admin: AuthAdmin, ref: number | string, botId?: number | null, approve = false) {
    const { botId: resolvedBotId, api, info } = connectedBot(bots, botId);
    const chat = await api.getChat(ref);
    if (chat.type === 'private') throw new ApiError(400, 'That is a private chat, not a group or channel');

    if (!hasGlobalScope(admin) && approve) {
      const existing = await db.one<{ is_approved: boolean; deleted_at: Date | null }>(
        'SELECT is_approved, deleted_at FROM groups WHERE chat_id = $1',
        [chat.id],
      );
      if (existing && existing.deleted_at === null) {
        const assignedToMe = await db.one(
          'SELECT 1 FROM admin_groups WHERE chat_id = $1 AND admin_id = $2',
          [chat.id, admin.id],
        );
        if (!assignedToMe) {
          const assignedOther = await db.one('SELECT 1 FROM admin_groups WHERE chat_id = $1', [chat.id]);
          if (assignedOther) {
            throw new ApiError(409, 'This group is already assigned to another account. Contact a Super Admin.');
          }
          if (existing.is_approved) {
            throw new ApiError(409, 'This group is already connected in the portal. Contact a Super Admin to assign it.');
          }
        }
      }
    }

    const me = await api.getChatMember(chat.id, info.id);
    await upsertGroup(db, chat, resolvedBotId);
    await setBotMembership(db, chat.id, me as { status: string; can_invite_users?: boolean });
    if ('description' in chat && typeof chat.description === 'string') {
      await db.query('UPDATE groups SET description = $2, updated_at = now() WHERE chat_id = $1', [
        chat.id,
        chat.description,
      ]);
    }
    if (approve) {
      await db.query(
        'UPDATE groups SET bot_id = $2, is_approved = true, created_by_admin_id = COALESCE(created_by_admin_id, $3), updated_at = now() WHERE chat_id = $1',
        [chat.id, resolvedBotId, admin.id],
      );
      if (!hasGlobalScope(admin)) {
        await db.query(
          'INSERT INTO admin_groups (admin_id, chat_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [admin.id, chat.id],
        );
      } else {
        await assignToBotOwnerIfAny(chat.id, resolvedBotId);
      }
    }
    return getGroup(admin, chat.id);
  }

  app.get('/groups', { config: { permission: 'data:read' } }, (req) => {
    const { botId } = z.object({ botId: z.coerce.number().int().optional() }).parse(req.query);
    return list(req.admin!, { botId: botId ?? null });
  });

  // Super Admin can add unlimited groups; Admins can self-connect & auto-approve groups up to their `max_groups` limit.
  app.post('/groups', { config: { permission: 'data:read' } }, async (req) => {
    const admin = req.admin!;
    const { chat, botId } = z
      .object({ chat: z.string().trim().min(2).max(100), botId: z.coerce.number().int().optional() })
      .parse(req.body);
    if (!/^(-\d+|@\w+)$/.test(chat)) {
      throw new ApiError(400, 'Enter a chat ID such as -1001234567890, or a public @username');
    }
    let targetBotId: number | null = botId ?? null;
    if (!hasGlobalScope(admin)) {
      if (admin.max_groups <= 0) {
        throw new ApiError(403, 'Adding groups is disabled for your account (max groups limit is 0). Contact a Super Admin.');
      }
      if (targetBotId != null) {
        const chosenBot = await db.one<{ id: number; owner_admin_id: number | null }>(
          'SELECT id, owner_admin_id FROM bots WHERE id = $1 AND deleted_at IS NULL',
          [targetBotId],
        );
        if (!chosenBot) throw new ApiError(404, 'Selected bot was not found');
        if (chosenBot.owner_admin_id != null && chosenBot.owner_admin_id !== admin.id) {
          throw new ApiError(403, 'This bot is assigned to another Admin account');
        }
      } else {
        const ownedBot = await db.one<{ id: number }>(
          'SELECT id FROM bots WHERE owner_admin_id = $1 AND is_active = true AND deleted_at IS NULL ORDER BY id ASC LIMIT 1',
          [admin.id],
        );
        if (ownedBot) {
          targetBotId = ownedBot.id;
        } else {
          const sharedBot = await db.one<{ id: number }>(
            'SELECT id FROM bots WHERE owner_admin_id IS NULL AND is_active = true AND deleted_at IS NULL ORDER BY id ASC LIMIT 1',
          );
          if (sharedBot) {
            targetBotId = sharedBot.id;
          } else {
            throw new ApiError(403, 'No active bot is assigned to your account. Contact a Super Admin.');
          }
        }
      }
      const countRow = await db.one<{ n: number }>(
        `SELECT count(*)::int AS n FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
         WHERE ag.admin_id = $1 AND g.deleted_at IS NULL`,
        [admin.id],
      );
      const used = countRow?.n ?? 0;
      if (used >= admin.max_groups) {
        throw new ApiError(
          403,
          `You have reached your group limit (${used} / ${admin.max_groups}). Contact a Super Admin to increase your limit.`,
        );
      }
    }
    const group = await sync(admin, chat.startsWith('@') ? chat : Number(chat), targetBotId, true);
    await recordAudit(db, req, {
      action: 'group.added',
      category: 'groups',
      summary: `Connected group "${group.title}"${group.bot_username ? ` on @${group.bot_username}` : ''}`,
      targetType: 'group',
      targetId: group.chat_id,
      targetLabel: group.title,
      meta: { chatId: group.chat_id, botId: group.bot_id, botUsername: group.bot_username },
    });
    return group;
  });

  // Super Admin can update all group settings; Admins with `groups:template` enabled by Super Admin
  // can update ONLY `templateId` (from their accessible templates) and `autoSend` on their assigned approved groups.
  app.patch('/groups/:id', { config: { authenticated: true } }, async (req) => {
    const admin = req.admin!;
    const canFullManage = adminHasPermission(admin, 'groups:manage');
    const canAssignTemplate = adminHasPermission(admin, 'groups:template');
    if (!canFullManage && !canAssignTemplate) {
      throw new ApiError(403, 'You do not have permission to change group settings');
    }
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        templateId: z.number().int().nullable().optional(),
        autoSend: z.boolean().optional(),
        autoApprove: z.boolean().optional(),
      })
      .parse(req.body);
    if (!canFullManage && body.autoApprove !== undefined) {
      throw new ApiError(403, 'Only a Super Admin can change auto-approval settings');
    }
    await getGroup(admin, id);
    if (body.templateId) {
      const ok = await canAccessTemplate(db, admin, body.templateId);
      if (!ok) throw new ApiError(400, 'That template is not available for your account');
    }
    await db.query(
      `UPDATE groups SET
         template_id = CASE WHEN $2::boolean THEN $3::integer ELSE template_id END,
         auto_send = COALESCE($4::boolean, auto_send),
         auto_approve = COALESCE($5::boolean, auto_approve),
         updated_at = now()
       WHERE chat_id = $1 AND deleted_at IS NULL`,
      [
        id,
        body.templateId !== undefined,
        body.templateId ?? null,
        body.autoSend ?? null,
        canFullManage ? (body.autoApprove ?? null) : null,
      ],
    );
    const updated = await getGroup(admin, id);
    const changes: string[] = [];
    if (body.templateId !== undefined) changes.push(updated.template_name ? `template="${updated.template_name}"` : 'template cleared');
    if (body.autoSend !== undefined) changes.push(`welcome=${body.autoSend ? 'on' : 'off'}`);
    if (canFullManage && body.autoApprove !== undefined) changes.push(`autoApprove=${body.autoApprove ? 'on' : 'off'}`);
    await recordAudit(db, req, {
      action: 'group.updated',
      category: 'groups',
      summary: `Updated group "${updated.title}"${changes.length ? ` (${changes.join(', ')})` : ''}`,
      targetType: 'group',
      targetId: id,
      targetLabel: updated.title,
      meta: body,
    });
    return updated;
  });

  // Super Admin ONLY: approve a group that was discovered in Telegram.
  app.post('/groups/:id/approve', { config: { permission: 'groups:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await getGroup(req.admin!, id);
    await db.query('UPDATE groups SET is_approved = true, updated_at = now() WHERE chat_id = $1 AND deleted_at IS NULL', [id]);
    const autoOwner = await assignToBotOwnerIfAny(id, existing.bot_id ?? null);
    const approved = await getGroup(req.admin!, id);
    await recordAudit(db, req, {
      action: 'group.approved',
      category: 'groups',
      summary: `Approved Telegram group "${approved.title}"${autoOwner ? ` and assigned to ${autoOwner.username}` : ''}`,
      targetType: 'group',
      targetId: id,
      targetLabel: approved.title,
      meta: { botId: approved.bot_id, autoAssignedAdmin: autoOwner?.username ?? null },
    });
    return approved;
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
    await recordAudit(db, req, {
      action: 'group.left',
      category: 'groups',
      summary: `Made bot leave Telegram group "${group.title}" and hid it from portal`,
      targetType: 'group',
      targetId: id,
      targetLabel: group.title,
      meta: { botId: group.bot_id },
    });
    return { ok: true };
  });

  // Refresh group permissions from Telegram (Super Admin or Admin for their assigned approved groups).
  app.post('/groups/:id/refresh', { config: { permission: 'data:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const group = await getGroup(req.admin!, id);
    const refreshed = await sync(req.admin!, id, group.bot_id, false);
    await recordAudit(db, req, {
      action: 'group.refreshed',
      category: 'groups',
      summary: `Refreshed group "${refreshed.title}" status from Telegram`,
      targetType: 'group',
      targetId: id,
      targetLabel: refreshed.title,
      meta: { botStatus: refreshed.bot_status, canInviteUsers: refreshed.can_invite_users },
    });
    return refreshed;
  });

  // Create join-request invite link (Super Admin or Admin for their assigned approved groups).
  app.post('/groups/:id/invite-link', { config: { permission: 'data:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const group = await getGroup(req.admin!, id);
    const { api } = connectedBot(bots, group.bot_id);
    const link = await api.createChatInviteLink(id, { name: 'Welcome Bot', creates_join_request: true });
    await db.query('UPDATE groups SET invite_link = $2, updated_at = now() WHERE chat_id = $1', [id, link.invite_link]);
    const updated = await getGroup(req.admin!, id);
    await recordAudit(db, req, {
      action: 'group.invite_link_created',
      category: 'groups',
      summary: `Created join-request invite link for "${group.title}"`,
      targetType: 'group',
      targetId: id,
      targetLabel: group.title,
      meta: { inviteLink: link.invite_link },
    });
    return updated;
  });

  /** Updates the Telegram group/channel description directly from the portal (requires bot admin "Change Info" permission). */
  app.put('/groups/:id/description', { config: { permission: 'data:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { description } = z
      .object({ description: z.string().max(255, 'Telegram group descriptions can be at most 255 characters') })
      .parse(req.body);
    const group = await getGroup(req.admin!, id);
    const { api } = connectedBot(bots, group.bot_id);
    const trimmed = description.trim();
    try {
      await api.setChatDescription(id, trimmed);
    } catch (err) {
      if (err instanceof GrammyError) {
        if (/chat description is not modified/i.test(err.description)) {
          // Already matches in Telegram; still sync local DB below.
        } else if (/not enough rights|can't change chat info|CHAT_ADMIN_REQUIRED/i.test(err.description)) {
          throw new ApiError(
            400,
            'The bot needs the “Change Group/Channel Info” admin permission in Telegram to update the description.',
          );
        } else {
          throw new ApiError(400, `Telegram rejected description update: ${err.description}`);
        }
      } else {
        throw err;
      }
    }
    await db.query('UPDATE groups SET description = $2, updated_at = now() WHERE chat_id = $1 AND deleted_at IS NULL', [
      id,
      trimmed,
    ]);
    const updated = await getGroup(req.admin!, id);
    await recordAudit(db, req, {
      action: 'group.description_updated',
      category: 'groups',
      summary: trimmed
        ? `Updated Telegram description for "${group.title}"`
        : `Cleared Telegram description for "${group.title}"`,
      targetType: 'group',
      targetId: id,
      targetLabel: group.title,
      meta: { length: trimmed.length },
    });
    return updated;
  });

  /** Posts (or updates in-place) a rich-text pinned message with masked link & optional inline URL button inside the group. */
  app.put('/groups/:id/pinned-message', { config: { permission: 'data:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        text: z.string().trim().min(1, 'Enter the message text to post and pin').max(4000),
        buttonText: z.string().trim().max(64).default(''),
        buttonUrl: z.string().trim().max(500).default(''),
        disableNotification: z.boolean().default(true),
        pin: z.boolean().default(true),
      })
      .parse(req.body);
    const group = await getGroup(req.admin!, id);
    const { api, info } = connectedBot(bots, group.bot_id);
    const defaultBotLink = `https://t.me/${info.username}?start=grp_${id}`;

    const resolvedButtonUrl = body.buttonText ? body.buttonUrl || defaultBotLink : '';
    if (resolvedButtonUrl && !/^(https?:\/\/|tg:\/\/)/i.test(resolvedButtonUrl)) {
      throw new ApiError(400, 'Button URL must start with https://, http://, or tg://');
    }

    const prepared = body.text.replaceAll('{bot_link}', defaultBotLink).replaceAll('{group}', '{group_name}');
    const out = render(prepared, buildVars({}, group.title));
    if (out.error) throw new ApiError(400, out.error);
    if (out.length > TEXT_LIMIT) throw new ApiError(400, `Message is longer than ${TEXT_LIMIT} characters`);

    const reply_markup = body.buttonText
      ? new InlineKeyboard().url(body.buttonText, resolvedButtonUrl)
      : undefined;

    let messageId: number | null = group.pinned_message_id ? Number(group.pinned_message_id) : null;
    let editedInPlace = false;

    if (messageId) {
      try {
        await api.editMessageText(id, messageId, out.html, {
          parse_mode: 'HTML',
          reply_markup,
          link_preview_options: { is_disabled: true },
        });
        editedInPlace = true;
      } catch (err) {
        if (err instanceof GrammyError && /message is not modified/i.test(err.description)) {
          editedInPlace = true;
        } else {
          // Previous message was deleted or cannot be edited — post a fresh one below.
          messageId = null;
        }
      }
    }

    if (!messageId) {
      try {
        const sent = await api.sendMessage(id, out.html, {
          parse_mode: 'HTML',
          reply_markup,
          disable_notification: body.disableNotification,
          link_preview_options: { is_disabled: true },
        });
        messageId = sent.message_id;
      } catch (err) {
        if (err instanceof GrammyError) {
          throw new ApiError(400, `Could not post message in Telegram: ${err.description}`);
        }
        throw err;
      }
    }

    let pinWarning: string | null = null;
    if (body.pin && messageId) {
      try {
        await api.pinChatMessage(id, messageId, { disable_notification: body.disableNotification });
      } catch (err) {
        const msg = describeError(err);
        pinWarning = /not enough rights|can't pin|CHAT_ADMIN_REQUIRED/i.test(msg)
          ? 'Message posted, but the bot needs the “Pin Messages” admin permission in Telegram to pin it.'
          : `Message posted, but could not pin it: ${msg}`;
      }
    }

    await db.query(
      `UPDATE groups
       SET pinned_message_id = $2,
           pinned_text = $3,
           pinned_button_text = $4,
           pinned_button_url = $5,
           pinned_updated_at = now(),
           updated_at = now()
       WHERE chat_id = $1 AND deleted_at IS NULL`,
      [id, messageId, body.text, body.buttonText, body.buttonUrl],
    );
    const updated = await getGroup(req.admin!, id);
    await recordAudit(db, req, {
      action: 'group.pinned_updated',
      category: 'groups',
      summary: `${editedInPlace ? 'Updated' : 'Posted'} pinned message in "${group.title}"`,
      targetType: 'group',
      targetId: id,
      targetLabel: group.title,
      meta: { messageId, editedInPlace, pinned: body.pin && !pinWarning, hasButton: Boolean(body.buttonText) },
    });
    return { ...updated, pin_warning: pinWarning };
  });

  /** Unpins (and optionally deletes) the bot's pinned message in Telegram. */
  app.delete('/groups/:id/pinned-message', { config: { permission: 'data:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { deleteMessage } = z
      .object({ deleteMessage: z.coerce.boolean().optional().default(false) })
      .parse(req.query);
    const group = await getGroup(req.admin!, id);
    const { api } = connectedBot(bots, group.bot_id);
    const msgId = group.pinned_message_id ? Number(group.pinned_message_id) : null;
    if (msgId) {
      await api.unpinChatMessage(id, msgId).catch(() => {});
      if (deleteMessage) {
        await api.deleteMessage(id, msgId).catch(() => {});
      }
    }
    await db.query(
      `UPDATE groups SET pinned_message_id = NULL, updated_at = now() WHERE chat_id = $1 AND deleted_at IS NULL`,
      [id],
    );
    const updated = await getGroup(req.admin!, id);
    await recordAudit(db, req, {
      action: 'group.pinned_removed',
      category: 'groups',
      summary: `${deleteMessage ? 'Unpinned & deleted' : 'Unpinned'} bot message in "${group.title}"`,
      targetType: 'group',
      targetId: id,
      targetLabel: group.title,
      meta: { messageId: msgId, deleteMessage },
    });
    return updated;
  });

  /** Soft-deletes a group from the portal while keeping all group and membership records safe in the database. */
  app.delete('/groups/:id', { config: { permission: 'groups:delete' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await db.one<{ title: string }>('SELECT title FROM groups WHERE chat_id = $1 AND deleted_at IS NULL', [id]);
    await db.tx(async (q) => {
      await q.query(
        'UPDATE groups SET deleted_at = now(), deleted_by_admin_id = $2, updated_at = now() WHERE chat_id = $1 AND deleted_at IS NULL',
        [id, req.admin!.id],
      );
      await q.query('UPDATE memberships SET deleted_at = now(), updated_at = now() WHERE chat_id = $1 AND deleted_at IS NULL', [
        id,
      ]);
    });
    await recordAudit(db, req, {
      action: 'group.deleted',
      category: 'groups',
      summary: `Removed group "${existing?.title ?? id}" from portal (records preserved in DB)`,
      targetType: 'group',
      targetId: id,
      targetLabel: existing?.title ?? String(id),
    });
    return { ok: true };
  });

  /** Manual approve or decline of a pending join request. */
  app.post('/memberships/:id/:action', { config: { authenticated: true } }, async (req) => {
    const { id, action } = idParam.extend({ action: z.enum(['approve', 'decline']) }).parse(req.params);
    requirePermission(req, action === 'approve' ? 'requests:approve' : 'requests:decline');
    const m = await db.one<{
      chat_id: number;
      group_title: string;
      bot_id: number | null;
      telegram_id: number;
      first_name: string;
      status: string;
      is_approved: boolean;
    }>(
      `SELECT x.chat_id, g.title AS group_title, g.bot_id, x.telegram_id, mb.first_name, x.status, g.is_approved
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
    await recordAudit(db, req, {
      action: action === 'approve' ? 'request.approved' : 'request.declined',
      category: 'members',
      summary: `${action === 'approve' ? 'Approved' : 'Declined'} join request for ${m.first_name} in "${m.group_title}"`,
      targetType: 'membership',
      targetId: id,
      targetLabel: `${m.first_name} → ${m.group_title}`,
      meta: { chatId: m.chat_id, groupTitle: m.group_title, telegramId: m.telegram_id, botId: m.bot_id },
    });
    return { ok: true };
  });
}
