import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { buildVars, render, TEXT_LIMIT } from '../format.js';
import { canAccessMember, hasGlobalScope, resolveMemberTelegramId, type AuthAdmin } from '../rbac.js';
import { addLog } from '../store.js';
import { describeError, sendTemplate, type TemplateRow } from '../telegram.js';
import { DEFAULT_VERIFY_EMOJIS, DEFAULT_VERIFY_PROMPT, DEFAULT_VERIFY_WRONG } from '../updates.js';
import { ApiError, connectedBot, idParam, type Deps } from './common.js';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const buttonUrl = z
  .string()
  .trim()
  .max(500)
  .regex(/^(https?:\/\/|tg:\/\/)\S+$/i, 'Button links must start with https://, http:// or tg://');

const templateInput = z
  .object({
    name: z.string().trim().min(1, 'Give the template a name').max(80),
    body: z.string().trim().min(1, 'Write a message').max(8000),
    imageId: z.number().int().nullable(),
    buttons: z
      .array(z.object({ text: z.string().trim().min(1, 'Every button needs a label').max(64), url: buttonUrl }))
      .max(6),
    startButtonEnabled: z.boolean(),
    startButtonText: z.string().trim().max(64),
    startReply: z.string().trim().max(8000),
    verifyEnabled: z.boolean().default(false),
    verifyPrompt: z.string().trim().max(1000).default(DEFAULT_VERIFY_PROMPT),
    verifyWrongText: z.string().trim().max(180).default(DEFAULT_VERIFY_WRONG),
    verifyEmojis: z.array(z.string().trim().min(1).max(16)).max(24).default(DEFAULT_VERIFY_EMOJIS),
    verifyApproveJoin: z.boolean().default(false),
    isActive: z.boolean(),
  })
  .superRefine((t, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    // Measure with long sample values so personalised messages still fit.
    const longest = buildVars({ first_name: 'x'.repeat(64), last_name: 'x'.repeat(64) }, 'x'.repeat(128));
    for (const [label, text] of [
      ['Message', t.body],
      ['Follow-up reply', t.startReply],
      ...(t.verifyEnabled ? ([['Verification prompt', t.verifyPrompt.replaceAll('{emoji}', '🍎')]] as const) : []),
    ]) {
      const out = render(text, longest);
      if (out.error) fail(`${label}: ${out.error}`);
      else if (out.length > TEXT_LIMIT) {
        fail(`${label} can be too long: Telegram allows ${TEXT_LIMIT} characters, including filled-in names.`);
      }
    }
    if (t.startButtonEnabled && !t.startButtonText) fail('Write a label for the Start button');
    if (t.verifyEnabled) {
      if (!t.verifyPrompt.trim()) fail('Write a verification prompt message');
      const uniqueEmojis = [...new Set(t.verifyEmojis.map((e) => e.trim()).filter(Boolean))];
      if (uniqueEmojis.length < 4) fail('Provide at least 4 distinct emojis for verification');
    }
  });

/** Detects the real file type from its first bytes instead of trusting the upload's label. */
function imageType(data: Buffer) {
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

export function templateRoutes(app: FastifyInstance, { db, bots }: Deps) {
  const selectFor = (admin: AuthAdmin) => {
    if (hasGlobalScope(admin)) {
      return `SELECT t.*, a.username AS created_by_username,
        (SELECT count(*) FROM groups g WHERE g.template_id = t.id AND g.deleted_at IS NULL) AS group_count,
        (SELECT count(*) FROM message_logs l JOIN members mb ON mb.telegram_id = l.telegram_id
         WHERE l.template_id = t.id AND l.status = 'sent' AND l.deleted_at IS NULL AND mb.deleted_at IS NULL) AS sent_count
        FROM templates t LEFT JOIN admins a ON a.id = t.created_by_admin_id`;
    }
    return `SELECT t.*, a.username AS created_by_username,
      (SELECT count(*) FROM groups g JOIN admin_groups ag ON ag.chat_id = g.chat_id
       WHERE g.template_id = t.id AND g.deleted_at IS NULL AND ag.admin_id = $1) AS group_count,
      (SELECT count(*) FROM message_logs l
       JOIN admin_groups ag ON ag.chat_id = l.chat_id
       JOIN groups g ON g.chat_id = l.chat_id AND g.deleted_at IS NULL
       JOIN members mb ON mb.telegram_id = l.telegram_id AND mb.deleted_at IS NULL
       WHERE l.template_id = t.id AND l.status = 'sent' AND l.deleted_at IS NULL AND ag.admin_id = $1) AS sent_count
      FROM templates t LEFT JOIN admins a ON a.id = t.created_by_admin_id`;
  };

  const visiblePredicate = (paramRef: string) => `(
    t.created_by_admin_id = ${paramRef}
    OR EXISTS (SELECT 1 FROM admin_templates at WHERE at.admin_id = ${paramRef} AND at.template_id = t.id)
    OR EXISTS (
      SELECT 1 FROM admin_groups ag JOIN groups g ON g.chat_id = ag.chat_id
      WHERE ag.admin_id = ${paramRef} AND g.deleted_at IS NULL AND g.is_approved = true AND g.template_id = t.id
    )
  )`;

  const getTemplate = async (admin: AuthAdmin, id: number) => {
    const row = hasGlobalScope(admin)
      ? await db.one<TemplateRow>(`${selectFor(admin)} WHERE t.id = $1 AND t.deleted_at IS NULL`, [id])
      : await db.one<TemplateRow>(
          `${selectFor(admin)} WHERE t.id = $2 AND t.deleted_at IS NULL AND ${visiblePredicate('$1')}`,
          [admin.id, id],
        );
    if (!row) {
      const exists = await db.one('SELECT 1 FROM templates WHERE id = $1 AND deleted_at IS NULL', [id]);
      if (exists) throw new ApiError(403, 'You do not have access to this template');
      throw new ApiError(404, 'Template not found');
    }
    return row;
  };

  async function canUseImage(admin: AuthAdmin, imageId: number) {
    if (hasGlobalScope(admin)) {
      return Boolean(await db.one('SELECT 1 FROM images WHERE id = $1 AND deleted_at IS NULL', [imageId]));
    }
    return Boolean(
      await db.one(
        `SELECT 1 FROM images i WHERE i.id = $1 AND i.deleted_at IS NULL AND (
           i.created_by_admin_id = $2
           OR EXISTS (
             SELECT 1 FROM templates t WHERE t.image_id = i.id AND t.deleted_at IS NULL AND ${visiblePredicate('$2')}
           )
           OR EXISTS (
             SELECT 1 FROM broadcasts bc
             JOIN broadcast_deliveries bd ON bd.broadcast_id = bc.id
             JOIN admin_groups ag ON ag.chat_id = bd.chat_id AND ag.admin_id = $2
             WHERE bc.image_id = i.id AND bc.deleted_at IS NULL
           )
         )`,
        [imageId, admin.id],
      ),
    );
  }

  async function values(admin: AuthAdmin, body: unknown) {
    const t = templateInput.parse(body);
    if (t.imageId && !(await canUseImage(admin, t.imageId))) {
      throw new ApiError(400, 'The image is no longer available. Please upload it again.');
    }
    const uniqueEmojis = [...new Set(t.verifyEmojis.map((e) => e.trim()).filter(Boolean))];
    return [
      t.name,
      t.body,
      t.imageId,
      JSON.stringify(t.buttons),
      t.startButtonEnabled,
      t.startButtonText,
      t.startReply,
      t.verifyEnabled,
      t.verifyPrompt || DEFAULT_VERIFY_PROMPT,
      t.verifyWrongText || DEFAULT_VERIFY_WRONG,
      JSON.stringify(uniqueEmojis.length >= 4 ? uniqueEmojis : DEFAULT_VERIFY_EMOJIS),
      t.verifyApproveJoin,
      t.isActive,
    ];
  }

  app.get('/templates', { config: { permission: 'templates:read' } }, (req) => {
    const admin = req.admin!;
    if (hasGlobalScope(admin)) {
      return db.query(`${selectFor(admin)} WHERE t.deleted_at IS NULL ORDER BY t.updated_at DESC`);
    }
    return db.query(
      `${selectFor(admin)} WHERE t.deleted_at IS NULL AND ${visiblePredicate('$1')} ORDER BY t.updated_at DESC`,
      [admin.id],
    );
  });

  app.get('/templates/:id', { config: { permission: 'templates:read' } }, async (req) =>
    getTemplate(req.admin!, idParam.parse(req.params).id),
  );

  app.post('/templates', { config: { permission: 'templates:write' } }, async (req) => {
    const vals = await values(req.admin!, req.body);
    const row = await db.one<{ id: number }>(
      `INSERT INTO templates (name, body, image_id, buttons, start_button_enabled, start_button_text, start_reply,
         verify_enabled, verify_prompt, verify_wrong_text, verify_emojis, verify_approve_join, is_active, created_by_admin_id)
       VALUES ($1, $2, $3, $4::text::jsonb, $5, $6, $7, $8, $9, $10, $11::text::jsonb, $12, $13, $14) RETURNING id`,
      [...vals, req.admin!.id],
    );
    const created = await getTemplate(req.admin!, row!.id);
    await recordAudit(db, req, {
      action: 'template.created',
      category: 'templates',
      summary: `Created template "${created.name}"`,
      targetType: 'template',
      targetId: created.id,
      targetLabel: created.name,
      meta: { hasImage: Boolean(created.image_id), isActive: created.is_active, verifyEnabled: Boolean(created.verify_enabled) },
    });
    return created;
  });

  app.put('/templates/:id', { config: { permission: 'templates:write' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await getTemplate(req.admin!, id);
    await db.query(
      `UPDATE templates SET name = $1, body = $2, image_id = $3, buttons = $4::text::jsonb, start_button_enabled = $5,
         start_button_text = $6, start_reply = $7, verify_enabled = $8, verify_prompt = $9, verify_wrong_text = $10,
         verify_emojis = $11::text::jsonb, verify_approve_join = $12, is_active = $13, updated_at = now()
       WHERE id = $14 AND deleted_at IS NULL`,
      [...(await values(req.admin!, req.body)), id],
    );
    const updated = await getTemplate(req.admin!, id);
    await recordAudit(db, req, {
      action: 'template.updated',
      category: 'templates',
      summary: `Updated template "${updated.name}"`,
      targetType: 'template',
      targetId: updated.id,
      targetLabel: updated.name,
      meta: { hasImage: Boolean(updated.image_id), isActive: updated.is_active, verifyEnabled: Boolean(updated.verify_enabled) },
    });
    return updated;
  });

  /** Soft-deletes a template from the portal while keeping the template and its image safe in the database. */
  app.delete('/templates/:id', { config: { permission: 'templates:delete' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await db.one<{ name: string }>('SELECT name FROM templates WHERE id = $1 AND deleted_at IS NULL', [id]);
    await db.tx(async (q) => {
      await q.query(
        'UPDATE templates SET deleted_at = now(), deleted_by_admin_id = $2, updated_at = now() WHERE id = $1 AND deleted_at IS NULL',
        [id, req.admin!.id],
      );
      await q.query('UPDATE groups SET template_id = NULL, updated_at = now() WHERE template_id = $1 AND deleted_at IS NULL', [
        id,
      ]);
    });
    await recordAudit(db, req, {
      action: 'template.deleted',
      category: 'templates',
      summary: `Removed template "${existing?.name ?? id}" from portal (records preserved in DB)`,
      targetType: 'template',
      targetId: id,
      targetLabel: existing?.name ?? String(id),
    });
    return { ok: true };
  });

  app.post('/templates/:id/test', { config: { permission: 'templates:write' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { telegramId: idOrRef, botId: requestedBotId } = z
      .object({ telegramId: z.number().int(), botId: z.coerce.number().int().optional() })
      .parse(req.body);
    const template = await getTemplate(req.admin!, id);
    const telegramId = await resolveMemberTelegramId(db, req.admin!, idOrRef);
    if (!telegramId || !(await canAccessMember(db, req.admin!, telegramId))) {
      throw new ApiError(403, 'You do not have access to this member');
    }
    const targetBot = connectedBot(bots, requestedBotId);
    const member = await db.one(
      `SELECT m.* FROM members m
       LEFT JOIN member_bots mb ON mb.bot_id = $2 AND mb.telegram_id = m.telegram_id
       WHERE m.telegram_id = $1 AND m.deleted_at IS NULL
         AND COALESCE(mb.reachability, m.reachability) = 'reachable'`,
      [telegramId, targetBot.botId],
    );
    if (!member) throw new ApiError(400, 'That person must press Start on this bot first');
    const log = { botId: targetBot.botId, telegramId, template, kind: 'test' as const };
    try {
      await sendTemplate(db, targetBot, telegramId, template, buildVars(member, 'Your Group'), 'test');
    } catch (err) {
      await addLog(db, { ...log, status: 'failed', detail: describeError(err) });
      throw err;
    }
    await addLog(db, { ...log, status: 'sent' });
    await recordAudit(db, req, {
      action: 'template.test_sent',
      category: 'templates',
      summary: `Sent test of template "${template.name}" to ${member.first_name} via @${targetBot.info.username}`,
      targetType: 'template',
      targetId: template.id,
      targetLabel: template.name,
      meta: { botId: targetBot.botId, botUsername: targetBot.info.username, telegramId, recipientName: member.first_name },
    });
    return { ok: true };
  });

  app.post('/images', { config: { permission: 'templates:write' } }, async (req) => {
    const file = await req.file({ limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });
    if (!file) throw new ApiError(400, 'Choose an image to upload');
    const data = await file.toBuffer(); // throws a 413 error when the file is too large
    const mime = imageType(data);
    if (!mime) throw new ApiError(400, 'Only JPG and PNG images are supported');
    const img = await db.one<{ id: number }>(
      'INSERT INTO images (filename, mime, data, created_by_admin_id) VALUES ($1, $2, $3, $4) RETURNING id',
      [mime === 'image/png' ? 'image.png' : 'image.jpg', mime, data, req.admin!.id],
    );
    await recordAudit(db, req, {
      action: 'image.uploaded',
      category: 'templates',
      summary: `Uploaded template image #${img!.id} (${mime}, ${Math.round(data.length / 1024)} KB)`,
      targetType: 'image',
      targetId: img!.id,
      targetLabel: `Image #${img!.id}`,
      meta: { mime, bytes: data.length },
    });
    return img;
  });

  app.get('/images/:id', { config: { permission: 'templates:read' } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    if (!(await canUseImage(req.admin!, id))) {
      const exists = await db.one('SELECT 1 FROM images WHERE id = $1 AND deleted_at IS NULL', [id]);
      if (exists) throw new ApiError(403, 'You do not have access to this image');
      throw new ApiError(404, 'Image not found');
    }
    const row = await db.one<{ mime: string; data: Uint8Array }>('SELECT mime, data FROM images WHERE id = $1', [id]);
    if (!row) throw new ApiError(404, 'Image not found');
    reply.header('Cache-Control', 'private, max-age=86400').type(row.mime);
    return Buffer.from(row.data);
  });
}
