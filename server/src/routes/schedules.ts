import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { buildVars, render, TEXT_LIMIT } from '../format.js';
import { canAccessGroup, canAccessTemplate, hasGlobalScope, isSuperAdmin } from '../rbac.js';
import { VOICE_EFFECTS } from '../voiceChanger.js';
import { ApiError, idParam, type Deps } from './common.js';
import { canUseVoice } from './voices.js';

const createScheduleSchema = z
  .object({
    chatId: z.coerce.number().int().optional(),
    chatIds: z.array(z.coerce.number().int()).min(1, 'Select at least one group').max(200).optional(),
    templateId: z.number().int().nullable().default(null),
    customText: z.string().trim().max(8000).default(''),
    voiceId: z.number().int().nullable().default(null),
    voiceEffect: z.enum(VOICE_EFFECTS).default('original'),
    scheduledAt: z.string().datetime({ offset: true, message: 'Pick a valid date and time' }),
    repeatMode: z.enum(['once', 'daily']).default('once'),
  })
  .superRefine((v, ctx) => {
    if (v.chatId === undefined && (!v.chatIds || v.chatIds.length === 0)) {
      ctx.addIssue({ code: 'custom', message: 'Select at least one group' });
    }
    if (v.templateId === null && !v.customText.trim() && v.voiceId === null) {
      ctx.addIssue({ code: 'custom', message: 'Choose a template, write a message, or attach a voice note' });
    }
    if (v.templateId === null && v.customText.trim()) {
      const longest = buildVars({ first_name: 'x'.repeat(64), last_name: 'x'.repeat(64) }, 'x'.repeat(128));
      const out = render(v.customText, longest);
      if (out.error) ctx.addIssue({ code: 'custom', message: out.error });
      else if (out.length > TEXT_LIMIT) {
        ctx.addIssue({ code: 'custom', message: `Message can be too long: Telegram allows ${TEXT_LIMIT} characters.` });
      }
    }
  });

export function scheduleRoutes(app: FastifyInstance, { db, bots }: Deps) {
  const selectSql = (showBotInfo: boolean) => `
    SELECT s.*, g.title AS group_title,
      ${showBotInfo ? 'b.name' : 'NULL::text'} AS bot_name,
      ${showBotInfo ? 'b.username' : 'NULL::text'} AS bot_username,
      t.name AS template_name, a.username AS created_by_username,
      v.duration_sec AS voice_duration_sec
    FROM scheduled_messages s
    JOIN groups g ON g.chat_id = s.chat_id AND g.deleted_at IS NULL
    LEFT JOIN bots b ON b.id = s.bot_id
    LEFT JOIN templates t ON t.id = s.template_id AND t.deleted_at IS NULL
    LEFT JOIN voices v ON v.id = s.voice_id AND v.deleted_at IS NULL
    LEFT JOIN admins a ON a.id = s.created_by_admin_id
  `;

  app.get('/schedules', { config: { permission: 'schedules:read' } }, (req) => {
    const admin = req.admin!;
    const { botId } = z.object({ botId: z.coerce.number().int().optional() }).parse(req.query);
    const sql = selectSql(isSuperAdmin(admin));
    if (hasGlobalScope(admin)) {
      return db.query(
        `${sql} WHERE s.deleted_at IS NULL AND ($1::integer IS NULL OR s.bot_id = $1)
         ORDER BY s.scheduled_at DESC, s.id DESC LIMIT 200`,
        [botId ?? null],
      );
    }
    return db.query(
      `${sql}
       WHERE s.deleted_at IS NULL
         AND g.is_approved = true
         AND ($2::integer IS NULL OR s.bot_id = $2)
         AND EXISTS (SELECT 1 FROM admin_groups ag WHERE ag.admin_id = $1 AND ag.chat_id = s.chat_id)
       ORDER BY s.scheduled_at DESC, s.id DESC LIMIT 200`,
      [admin.id, botId ?? null],
    );
  });

  app.get('/schedules/audience', { config: { permission: 'schedules:read' } }, async (req) => {
    const parsed = z
      .object({
        chatId: z.coerce.number().int().optional(),
        chatIds: z.string().optional(),
      })
      .parse(req.query);

    const ids: number[] = [];
    if (parsed.chatIds) {
      for (const part of parsed.chatIds.split(',')) {
        const n = Number(part.trim());
        if (Number.isInteger(n) && n !== 0) ids.push(n);
      }
    } else if (parsed.chatId !== undefined) {
      ids.push(parsed.chatId);
    }
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) {
      return { total: 0, reachable: 0 };
    }
    for (const cid of uniqueIds) {
      if (!(await canAccessGroup(db, req.admin!, cid))) {
        throw new ApiError(403, 'You do not have access to this group');
      }
    }
    const fallbackBotId = bots.getPrimary()?.id ?? 0;
    const row = await db.one<{ total: number; reachable: number }>(
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE COALESCE(mb.reachability, m.reachability) = 'reachable')::int AS reachable
       FROM memberships x
       JOIN groups g ON g.chat_id = x.chat_id AND g.deleted_at IS NULL
       JOIN members m ON m.telegram_id = x.telegram_id AND m.deleted_at IS NULL
       LEFT JOIN member_bots mb ON mb.bot_id = COALESCE(g.bot_id, $2) AND mb.telegram_id = m.telegram_id
       WHERE x.chat_id = ANY($1::bigint[]) AND x.status = 'joined' AND x.deleted_at IS NULL`,
      [uniqueIds, fallbackBotId],
    );
    return row ?? { total: 0, reachable: 0 };
  });

  app.post('/schedules', { config: { permission: 'schedules:write' } }, async (req) => {
    const body = createScheduleSchema.parse(req.body);
    const admin = req.admin!;
    const isMulti = Array.isArray(body.chatIds);
    const targetChatIds = [...new Set(isMulti ? body.chatIds! : [body.chatId!])];

    if (!targetChatIds.length) {
      throw new ApiError(400, 'Select at least one group');
    }

    const targets: { chatId: number; botId: number }[] = [];
    for (const cid of targetChatIds) {
      if (!(await canAccessGroup(db, admin, cid))) {
        throw new ApiError(403, 'You do not have access to schedule messages for one or more selected groups');
      }
      const group = await db.one<{ is_approved: boolean; bot_id: number | null; title: string }>(
        'SELECT is_approved, bot_id, title FROM groups WHERE chat_id = $1 AND deleted_at IS NULL',
        [cid],
      );
      if (!group?.is_approved) {
        throw new ApiError(400, `Approve "${group?.title ?? cid}" first before scheduling messages for it`);
      }
      const botId = group.bot_id ?? bots.getPrimary()?.id;
      if (!botId) throw new ApiError(400, `Group "${group.title}" is not linked to an active bot`);
      targets.push({ chatId: cid, botId });
    }

    if (body.templateId !== null) {
      if (!(await canAccessTemplate(db, admin, body.templateId))) {
        throw new ApiError(400, 'That template is not available for your account');
      }
    }
    if (body.voiceId !== null && !(await canUseVoice(db, admin, body.voiceId))) {
      throw new ApiError(400, 'The attached voice note is no longer available. Please record or upload it again.');
    }

    const scheduledDate = new Date(body.scheduledAt);
    if (Number.isNaN(scheduledDate.getTime())) {
      throw new ApiError(400, 'Invalid schedule date and time');
    }

    const voiceEffect = body.voiceId !== null ? body.voiceEffect : 'original';

    const createdIds = await db.tx(async (q) => {
      const ids: number[] = [];
      for (const t of targets) {
        const [created] = await q.query<{ id: number }>(
          `INSERT INTO scheduled_messages (bot_id, chat_id, template_id, custom_text, voice_id, voice_effect, scheduled_at, repeat_mode, created_by_admin_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [
            t.botId,
            t.chatId,
            body.templateId,
            body.templateId !== null ? '' : body.customText,
            body.voiceId,
            voiceEffect,
            scheduledDate,
            body.repeatMode,
            admin.id,
          ],
        );
        ids.push(created.id);
      }
      return ids;
    });

    const rows = await db.query(`${selectSql(isSuperAdmin(admin))} WHERE s.id = ANY($1::integer[]) ORDER BY s.id ASC`, [
      createdIds,
    ]);

    for (const row of rows) {
      await recordAudit(db, req, {
        action: 'schedule.created',
        category: 'schedules',
        summary: `Scheduled ${body.repeatMode} ${
          row.template_name
            ? `template "${row.template_name}"${body.voiceId ? ' + voice note' : ''}`
            : body.voiceId && !body.customText.trim()
              ? 'voice note'
              : body.voiceId
                ? 'message + voice note'
                : 'custom message'
        } for "${row.group_title ?? row.chat_id}"`,
        targetType: 'schedule',
        targetId: row.id,
        targetLabel: row.group_title ?? String(row.chat_id),
        meta: {
          chatId: row.chat_id,
          botId: row.bot_id,
          templateId: body.templateId,
          templateName: row.template_name ?? null,
          hasVoice: Boolean(body.voiceId),
          voiceEffect: body.voiceId ? voiceEffect : null,
          scheduledAt: scheduledDate.toISOString(),
          repeatMode: body.repeatMode,
          batchSize: rows.length,
        },
      });
    }

    return isMulti ? { count: rows.length, items: rows } : rows[0];
  });

  app.post('/schedules/:id/cancel', { config: { permission: 'schedules:write' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const row = await db.one<{ chat_id: number; status: string }>(
      'SELECT chat_id, status FROM scheduled_messages WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    if (!row) throw new ApiError(404, 'Scheduled message not found');
    if (!(await canAccessGroup(db, req.admin!, row.chat_id))) {
      throw new ApiError(403, 'You do not have access to this scheduled message');
    }
    if (row.status !== 'pending') {
      throw new ApiError(409, 'Only pending scheduled messages can be cancelled');
    }
    await db.query(`UPDATE scheduled_messages SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
    const updated = await db.one(`${selectSql(isSuperAdmin(req.admin!))} WHERE s.id = $1`, [id]);
    await recordAudit(db, req, {
      action: 'schedule.cancelled',
      category: 'schedules',
      summary: `Cancelled scheduled message #${id} for "${updated?.group_title ?? row.chat_id}"`,
      targetType: 'schedule',
      targetId: id,
      targetLabel: updated?.group_title ?? String(row.chat_id),
    });
    return updated;
  });

  /** Soft-deletes a scheduled message from the portal while keeping all records & delivery history safe in DB. */
  app.delete('/schedules/:id', { config: { permission: 'schedules:delete' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await db.one<{ group_title: string | null }>(
      `SELECT g.title AS group_title FROM scheduled_messages s LEFT JOIN groups g ON g.chat_id = s.chat_id WHERE s.id = $1`,
      [id],
    );
    await db.query(
      `UPDATE scheduled_messages
       SET deleted_at = now(), deleted_by_admin_id = $2,
           status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END,
           updated_at = now()
       WHERE id = $1 AND deleted_at IS NULL`,
      [id, req.admin!.id],
    );
    await recordAudit(db, req, {
      action: 'schedule.deleted',
      category: 'schedules',
      summary: `Removed scheduled message #${id}${existing?.group_title ? ` (${existing.group_title})` : ''} from portal`,
      targetType: 'schedule',
      targetId: id,
      targetLabel: existing?.group_title ?? `Schedule #${id}`,
    });
    return { ok: true };
  });
}
