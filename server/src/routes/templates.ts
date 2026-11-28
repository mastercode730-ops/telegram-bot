import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db.js';
import { buildVars, render, TEXT_LIMIT } from '../format.js';
import { addLog } from '../store.js';
import { describeError, sendTemplate, type TemplateRow } from '../telegram.js';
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
    isActive: z.boolean(),
  })
  .superRefine((t, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    // Measure with long sample values so personalised messages still fit.
    const longest = buildVars({ first_name: 'x'.repeat(64), last_name: 'x'.repeat(64) }, 'x'.repeat(128));
    for (const [label, text] of [
      ['Message', t.body],
      ['Follow-up reply', t.startReply],
    ]) {
      const out = render(text, longest);
      if (out.error) fail(`${label}: ${out.error}`);
      else if (out.length > TEXT_LIMIT) {
        fail(`${label} can be too long: Telegram allows ${TEXT_LIMIT} characters, including filled-in names.`);
      }
    }
    if (t.startButtonEnabled && !t.startButtonText) fail('Write a label for the Start button');
  });

/** Removes images that no template uses and that are old enough not to belong to an unsaved draft. */
const pruneImages = (db: Db) =>
  db.query(
    `DELETE FROM images i WHERE i.created_at < now() - interval '1 day'
     AND NOT EXISTS (SELECT 1 FROM templates t WHERE t.image_id = i.id)`,
  );

/** Detects the real file type from its first bytes instead of trusting the upload's label. */
function imageType(data: Buffer) {
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

export function templateRoutes(app: FastifyInstance, { db, bot }: Deps) {
  const select = `SELECT t.*, (SELECT count(*) FROM groups g WHERE g.template_id = t.id) AS group_count,
    (SELECT count(*) FROM message_logs l WHERE l.template_id = t.id AND l.status = 'sent') AS sent_count
    FROM templates t`;

  const getTemplate = async (id: number) => {
    const row = await db.one<TemplateRow>(`${select} WHERE t.id = $1`, [id]);
    if (!row) throw new ApiError(404, 'Template not found');
    return row;
  };

  async function values(body: unknown) {
    const t = templateInput.parse(body);
    if (t.imageId && !(await db.one('SELECT 1 FROM images WHERE id = $1', [t.imageId]))) {
      throw new ApiError(400, 'The image is no longer available. Please upload it again.');
    }
    return [
      t.name,
      t.body,
      t.imageId,
      JSON.stringify(t.buttons),
      t.startButtonEnabled,
      t.startButtonText,
      t.startReply,
      t.isActive,
    ];
  }

  app.get('/templates', { config: { permission: 'templates:read' } }, () => db.query(`${select} ORDER BY t.updated_at DESC`));

  app.get('/templates/:id', { config: { permission: 'templates:read' } }, async (req) => getTemplate(idParam.parse(req.params).id));

  app.post('/templates', { config: { permission: 'templates:write' } }, async (req) => {
    const row = await db.one<{ id: number }>(
      `INSERT INTO templates (name, body, image_id, buttons, start_button_enabled, start_button_text, start_reply, is_active)
       VALUES ($1, $2, $3, $4::text::jsonb, $5, $6, $7, $8) RETURNING id`,
      await values(req.body),
    );
    return getTemplate(row!.id);
  });

  app.put('/templates/:id', { config: { permission: 'templates:write' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await getTemplate(id);
    await db.query(
      `UPDATE templates SET name = $1, body = $2, image_id = $3, buttons = $4::text::jsonb, start_button_enabled = $5,
         start_button_text = $6, start_reply = $7, is_active = $8, updated_at = now() WHERE id = $9`,
      [...(await values(req.body)), id],
    );
    await pruneImages(db);
    return getTemplate(id);
  });

  app.delete('/templates/:id', { config: { permission: 'templates:delete' } }, async (req) => {
    await db.query('DELETE FROM templates WHERE id = $1', [idParam.parse(req.params).id]);
    await pruneImages(db);
    return { ok: true };
  });

  app.post('/templates/:id/test', { config: { permission: 'templates:write' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { telegramId } = z.object({ telegramId: z.number().int() }).parse(req.body);
    const template = await getTemplate(id);
    const member = await db.one(
      `SELECT * FROM members WHERE telegram_id = $1 AND reachability = 'reachable'`,
      [telegramId],
    );
    if (!member) throw new ApiError(400, 'That person must press Start on the bot first');
    const log = { telegramId, template, kind: 'test' as const };
    try {
      await sendTemplate(db, connectedBot(bot), telegramId, template, buildVars(member, 'Your Group'), 'test');
    } catch (err) {
      await addLog(db, { ...log, status: 'failed', detail: describeError(err) });
      throw err;
    }
    await addLog(db, { ...log, status: 'sent' });
    return { ok: true };
  });

  app.post('/images', { config: { permission: 'templates:write' } }, async (req) => {
    const file = await req.file({ limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });
    if (!file) throw new ApiError(400, 'Choose an image to upload');
    const data = await file.toBuffer(); // throws a 413 error when the file is too large
    const mime = imageType(data);
    if (!mime) throw new ApiError(400, 'Only JPG and PNG images are supported');
    return db.one('INSERT INTO images (filename, mime, data) VALUES ($1, $2, $3) RETURNING id', [
      mime === 'image/png' ? 'image.png' : 'image.jpg',
      mime,
      data,
    ]);
  });

  app.get('/images/:id', { config: { permission: 'templates:read' } }, async (req, reply) => {
    const row = await db.one<{ mime: string; data: Uint8Array }>('SELECT mime, data FROM images WHERE id = $1', [
      idParam.parse(req.params).id,
    ]);
    if (!row) throw new ApiError(404, 'Image not found');
    reply.header('Cache-Control', 'private, max-age=86400').type(row.mime);
    return Buffer.from(row.data);
  });
}
