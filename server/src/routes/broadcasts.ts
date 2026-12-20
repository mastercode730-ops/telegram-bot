import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import type { Broadcaster } from '../broadcaster.js';
import { buildVars, render, TEXT_LIMIT } from '../format.js';
import { canAccessGroup, canAccessTemplate, hasGlobalScope, isSuperAdmin, type AuthAdmin } from '../rbac.js';
import { VOICE_EFFECTS } from '../voiceChanger.js';
import { ApiError, idParam, type Deps } from './common.js';
import { canUseVoice } from './voices.js';

const buttonUrl = z
  .string()
  .trim()
  .max(500)
  .regex(/^(https?:\/\/|tg:\/\/)\S+$/i, 'Button links must start with https://, http:// or tg://');

const createBroadcastSchema = z
  .object({
    title: z.string().trim().max(100).default(''),
    groupIds: z.array(z.coerce.number().int()).min(1, 'Select at least one group').max(200),
    templateId: z.number().int().nullable().default(null),
    body: z.string().trim().max(8000).default(''),
    imageId: z.number().int().nullable().default(null),
    voiceId: z.number().int().nullable().default(null),
    voiceEffect: z.enum(VOICE_EFFECTS).default('original'),
    buttons: z
      .array(z.object({ text: z.string().trim().min(1, 'Every button needs a label').max(64), url: buttonUrl }))
      .max(6)
      .default([]),
    disableNotification: z.boolean().default(false),
    pinMessage: z.boolean().default(false),
    scheduledAt: z.string().datetime({ offset: true, message: 'Pick a valid date and time' }).nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.templateId === null && !v.body.trim() && v.voiceId === null) {
      ctx.addIssue({ code: 'custom', message: 'Choose a template, write a message, or attach a voice note' });
    }
    if (v.templateId === null && v.body.trim()) {
      const longest = buildVars({}, 'x'.repeat(128));
      const out = render(v.body, longest);
      if (out.error) ctx.addIssue({ code: 'custom', message: out.error });
      else if (out.length > TEXT_LIMIT) {
        ctx.addIssue({ code: 'custom', message: `Message can be too long: Telegram allows ${TEXT_LIMIT} characters.` });
      }
    }
  });

export function broadcastRoutes(app: FastifyInstance, { db }: Deps, broadcaster: Broadcaster) {
  const canUseImage = async (admin: AuthAdmin, imageId: number) => {
    if (hasGlobalScope(admin)) {
      return Boolean(await db.one('SELECT 1 FROM images WHERE id = $1 AND deleted_at IS NULL', [imageId]));
    }
    return Boolean(
      await db.one(
        `SELECT 1 FROM images i WHERE i.id = $1 AND i.deleted_at IS NULL AND (
           i.created_by_admin_id = $2
           OR EXISTS (
             SELECT 1 FROM templates t WHERE t.image_id = i.id AND t.deleted_at IS NULL AND (
               t.created_by_admin_id = $2
               OR EXISTS (SELECT 1 FROM admin_templates at WHERE at.admin_id = $2 AND at.template_id = t.id)
               OR EXISTS (
                 SELECT 1 FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
                 WHERE ag.admin_id = $2 AND g.deleted_at IS NULL AND g.is_approved = true AND g.template_id = t.id
               )
             )
           )
         )`,
        [imageId, admin.id],
      ),
    );
  };

  const selectBroadcast = (admin: AuthAdmin, botFilter: number | null, singleId?: number) => {
    const superAdmin = hasGlobalScope(admin);
    const showBotInfo = isSuperAdmin(admin);
    const deliveriesSub = `COALESCE((
      SELECT json_agg(json_build_object(
        'id', d.id,
        'chat_id', d.chat_id,
        'group_title', g.title,
        'bot_id', d.bot_id,
        'bot_username', ${showBotInfo ? 'b.username' : 'NULL::text'},
        'bot_name', ${showBotInfo ? 'b.name' : 'NULL::text'},
        'status', d.status,
        'tg_message_id', d.tg_message_id,
        'detail', d.detail,
        'sent_at', d.sent_at
      ) ORDER BY d.id ASC)
      FROM broadcast_deliveries d
      JOIN groups g ON g.chat_id = d.chat_id
      LEFT JOIN bots b ON b.id = d.bot_id
      WHERE d.broadcast_id = bc.id
        ${superAdmin ? '' : `AND EXISTS (SELECT 1 FROM admin_groups ag WHERE ag.admin_id = ${Number(admin.id)} AND ag.chat_id = d.chat_id)`}
    ), '[]') AS deliveries`;

    const whereParts = ['bc.deleted_at IS NULL'];
    const params: unknown[] = [];

    if (singleId !== undefined) {
      params.push(singleId);
      whereParts.push(`bc.id = $${params.length}`);
    }
    if (botFilter !== null) {
      params.push(botFilter);
      whereParts.push(`EXISTS (SELECT 1 FROM broadcast_deliveries bd WHERE bd.broadcast_id = bc.id AND bd.bot_id = $${params.length})`);
    }
    if (!superAdmin) {
      params.push(admin.id);
      const p = `$${params.length}`;
      whereParts.push(`(
        bc.created_by_admin_id = ${p}
        OR EXISTS (
          SELECT 1 FROM broadcast_deliveries bd
          JOIN admin_groups ag ON ag.chat_id = bd.chat_id AND ag.admin_id = ${p}
          JOIN groups gx ON gx.chat_id = bd.chat_id AND gx.deleted_at IS NULL AND gx.is_approved = true
          WHERE bd.broadcast_id = bc.id
        )
      )`);
    }

    return {
      sql: `SELECT bc.*, t.name AS template_name, a.username AS created_by_username,
              v.duration_sec AS voice_duration_sec, ${deliveriesSub}
            FROM broadcasts bc
            LEFT JOIN templates t ON t.id = bc.template_id AND t.deleted_at IS NULL
            LEFT JOIN voices v ON v.id = bc.voice_id AND v.deleted_at IS NULL
            LEFT JOIN admins a ON a.id = bc.created_by_admin_id
            WHERE ${whereParts.join(' AND ')}
            ORDER BY bc.id DESC
            LIMIT ${singleId !== undefined ? 1 : 100}`,
      params,
    };
  };

  app.get('/broadcasts', { config: { permission: 'broadcasts:read' } }, (req) => {
    const { botId } = z.object({ botId: z.coerce.number().int().optional() }).parse(req.query);
    const q = selectBroadcast(req.admin!, botId ?? null);
    return db.query(q.sql, q.params);
  });

  app.post('/broadcasts', { config: { permission: 'broadcasts:write' } }, async (req) => {
    const input = createBroadcastSchema.parse(req.body);
    const admin = req.admin!;
    const uniqueGroupIds = [...new Set(input.groupIds)];

    // Verify access + approval for every target group.
    const targetGroups: { chat_id: number; title: string; bot_id: number | null; is_approved: boolean }[] = [];
    for (const chatId of uniqueGroupIds) {
      if (!(await canAccessGroup(db, admin, chatId))) {
        throw new ApiError(403, `You do not have access to group ${chatId}`);
      }
      const g = await db.one<{ chat_id: number; title: string; bot_id: number | null; is_approved: boolean }>(
        'SELECT chat_id, title, bot_id, is_approved FROM groups WHERE chat_id = $1 AND deleted_at IS NULL',
        [chatId],
      );
      if (!g) throw new ApiError(400, `Group ${chatId} was not found`);
      if (!g.is_approved) throw new ApiError(400, `Group "${g.title}" must be approved by Super Admin before broadcasting`);
      targetGroups.push(g);
    }

    let body = input.body;
    let imageId = input.imageId;
    const voiceId = input.voiceId;
    const voiceEffect = voiceId !== null ? input.voiceEffect : 'original';
    let buttons = input.buttons;
    let title = input.title;

    if (voiceId !== null && !(await canUseVoice(db, admin, voiceId))) {
      throw new ApiError(400, 'The attached voice note is no longer available. Please record or upload it again.');
    }

    if (input.templateId !== null) {
      if (!(await canAccessTemplate(db, admin, input.templateId))) {
        throw new ApiError(400, 'That template is not available for your account');
      }
      const tpl = await db.one<{
        name: string;
        body: string;
        image_id: number | null;
        buttons: { text: string; url: string }[];
      }>('SELECT name, body, image_id, buttons FROM templates WHERE id = $1 AND deleted_at IS NULL', [input.templateId]);
      if (!tpl) throw new ApiError(400, 'Template not found');
      body = tpl.body;
      imageId = tpl.image_id;
      buttons = Array.isArray(tpl.buttons) ? tpl.buttons : [];
      if (!title) title = tpl.name;
    } else {
      if (imageId !== null && !(await canUseImage(admin, imageId))) {
        throw new ApiError(400, 'The attached image is no longer available. Please upload it again.');
      }
      if (!title) {
        const plain = body.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        title = plain.slice(0, 60) || (voiceId ? 'Voice broadcast' : 'Group broadcast');
      }
    }

    const scheduledDate = input.scheduledAt ? new Date(input.scheduledAt) : null;
    if (scheduledDate && Number.isNaN(scheduledDate.getTime())) {
      throw new ApiError(400, 'Invalid schedule date and time');
    }
    const isFuture = scheduledDate !== null && scheduledDate.getTime() > Date.now() + 5000;

    const createdId = await db.tx(async (q) => {
      const [bc] = await q.query<{ id: number }>(
        `INSERT INTO broadcasts
           (title, template_id, body, image_id, voice_id, voice_effect, buttons, disable_notification, pin_message, scheduled_at, total_groups, created_by_admin_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8, $9, $10, $11, $12) RETURNING id`,
        [
          title,
          input.templateId,
          body,
          imageId,
          voiceId,
          voiceEffect,
          JSON.stringify(buttons),
          input.disableNotification,
          input.pinMessage,
          scheduledDate,
          targetGroups.length,
          admin.id,
        ],
      );
      for (const g of targetGroups) {
        await q.query(
          `INSERT INTO broadcast_deliveries (broadcast_id, chat_id, bot_id) VALUES ($1, $2, $3)`,
          [bc.id, g.chat_id, g.bot_id],
        );
      }
      return bc.id;
    });

    await recordAudit(db, req, {
      action: 'broadcast.created',
      category: 'broadcasts',
      summary: `${isFuture ? 'Scheduled' : 'Sent'} group broadcast "${title}" to ${targetGroups.length} group${targetGroups.length === 1 ? '' : 's'}`,
      targetType: 'broadcast',
      targetId: createdId,
      targetLabel: title,
      meta: {
        templateId: input.templateId,
        hasImage: Boolean(imageId),
        hasVoice: Boolean(voiceId),
        voiceEffect: voiceId ? voiceEffect : null,
        buttonCount: buttons.length,
        groupIds: targetGroups.map((g) => g.chat_id),
        groupTitles: targetGroups.map((g) => g.title),
        scheduledAt: scheduledDate?.toISOString() ?? null,
        disableNotification: input.disableNotification,
        pinMessage: input.pinMessage,
      },
    });

    if (!isFuture) {
      await broadcaster.runOne(createdId);
    } else {
      void broadcaster.kick();
    }

    const q = selectBroadcast(admin, null, createdId);
    const [row] = await db.query(q.sql, q.params);
    return row;
  });

  app.post('/broadcasts/:id/cancel', { config: { permission: 'broadcasts:write' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const bc = await db.one<{ id: number; title: string; status: string; created_by_admin_id: number | null }>(
      'SELECT id, title, status, created_by_admin_id FROM broadcasts WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    if (!bc) throw new ApiError(404, 'Broadcast not found');
    if (!hasGlobalScope(req.admin!) && bc.created_by_admin_id !== req.admin!.id) {
      throw new ApiError(403, 'You do not have access to cancel this broadcast');
    }
    if (bc.status !== 'pending') {
      throw new ApiError(409, 'Only pending scheduled broadcasts can be cancelled');
    }
    await db.tx(async (q) => {
      await q.query(`UPDATE broadcasts SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
      await q.query(
        `UPDATE broadcast_deliveries SET status = 'cancelled' WHERE broadcast_id = $1 AND status = 'pending'`,
        [id],
      );
    });
    await recordAudit(db, req, {
      action: 'broadcast.cancelled',
      category: 'broadcasts',
      summary: `Cancelled scheduled group broadcast "${bc.title}"`,
      targetType: 'broadcast',
      targetId: id,
      targetLabel: bc.title,
    });
    const q = selectBroadcast(req.admin!, null, id);
    const [row] = await db.query(q.sql, q.params);
    return row;
  });

  /** Soft-deletes a broadcast from the portal while preserving all broadcast & delivery history in DB. */
  app.delete('/broadcasts/:id', { config: { permission: 'broadcasts:delete' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await db.one<{ title: string }>('SELECT title FROM broadcasts WHERE id = $1 AND deleted_at IS NULL', [id]);
    await db.tx(async (q) => {
      await q.query(
        `UPDATE broadcasts
         SET deleted_at = now(), deleted_by_admin_id = $2,
             status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END,
             updated_at = now()
         WHERE id = $1 AND deleted_at IS NULL`,
        [id, req.admin!.id],
      );
      await q.query(
        `UPDATE broadcast_deliveries SET status = 'cancelled' WHERE broadcast_id = $1 AND status = 'pending'`,
        [id],
      );
    });
    await recordAudit(db, req, {
      action: 'broadcast.deleted',
      category: 'broadcasts',
      summary: `Removed group broadcast "${existing?.title ?? id}" from portal (records preserved in DB)`,
      targetType: 'broadcast',
      targetId: id,
      targetLabel: existing?.title ?? `Broadcast #${id}`,
    });
    return { ok: true };
  });
}
