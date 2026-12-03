import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { decryptToken, encryptToken, maskToken } from '../crypto.js';
import { isManager, isSuperAdmin } from '../rbac.js';
import { createApi, describeError, type BotInfo } from '../telegram.js';
import { ApiError, idParam, type Deps } from './common.js';

const botTokenSchema = z
  .string()
  .trim()
  .min(10, 'Enter a valid Telegram bot token from @BotFather')
  .max(200)
  .regex(/^\d+:[A-Za-z0-9_-]+$/, 'Bot token format looks invalid (expected 123456:ABC...)');

interface BotDbRow {
  id: number;
  name: string;
  token_enc: string;
  tg_bot_id: number | null;
  username: string | null;
  first_name: string | null;
  mode: 'polling' | 'webhook';
  is_active: boolean;
  owner_admin_id: number | null;
  owner_username?: string | null;
  owner_telegram_username?: string | null;
  group_count: number;
  chat_count: number;
  created_at: Date;
  updated_at: Date;
}

export function botRoutes(app: FastifyInstance, { db, config, bots, verifyBotToken }: Deps) {
  async function verifyToken(token: string): Promise<BotInfo> {
    if (verifyBotToken) return verifyBotToken(token);
    try {
      const me = await createApi(token).getMe();
      return { id: me.id, username: me.username!, name: me.first_name };
    } catch (err) {
      throw new ApiError(400, `Could not verify bot token with Telegram: ${describeError(err)}`);
    }
  }

  function formatSuperRow(row: BotDbRow) {
    const state = bots.runtimeState(row.id);
    let tokenHint = '••••••';
    try {
      tokenHint = maskToken(decryptToken(row.token_enc, config.encryptionSecret));
    } catch {
      // Fallback if key changed.
    }
    return {
      id: row.id,
      name: row.name,
      tg_bot_id: row.tg_bot_id,
      username: state.bot?.username ?? row.username,
      first_name: state.bot?.name ?? row.first_name,
      mode: row.mode,
      is_active: row.is_active,
      owner_admin_id: row.owner_admin_id ?? null,
      owner_username: row.owner_username ?? null,
      owner_telegram_username: row.owner_telegram_username ?? null,
      token_hint: tokenHint,
      connected: row.is_active && state.connected,
      error: row.is_active ? state.error : null,
      group_count: Number(row.group_count ?? 0),
      chat_count: Number(row.chat_count ?? 0),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  app.get('/bots', { config: { authenticated: true } }, async (req) => {
    const admin = req.admin!;
    if (isSuperAdmin(admin)) {
      const rows = await db.query<BotDbRow>(
        `SELECT b.*, a.username AS owner_username, a.telegram_username AS owner_telegram_username,
           (SELECT count(*) FROM groups g WHERE g.bot_id = b.id AND g.deleted_at IS NULL) AS group_count,
           (SELECT count(DISTINCT cm.telegram_id) FROM chat_messages cm
            JOIN members m ON m.telegram_id = cm.telegram_id AND m.deleted_at IS NULL
            WHERE cm.bot_id = b.id AND cm.deleted_at IS NULL) AS chat_count
         FROM bots b
         LEFT JOIN admins a ON a.id = b.owner_admin_id AND a.deleted_at IS NULL
         WHERE b.deleted_at IS NULL
         ORDER BY b.id ASC`,
      );
      return rows.map(formatSuperRow);
    }

    // Managers get a minimal non-sensitive bot list (for group/inbox filters & connecting groups) with NO tokens or management access.
    if (isManager(admin)) {
      const rows = await db.query<{
        id: number;
        name: string;
        username: string | null;
        first_name: string | null;
        is_active: boolean;
      }>('SELECT id, name, username, first_name, is_active FROM bots WHERE deleted_at IS NULL ORDER BY id ASC');
      return rows.map((r) => {
        const state = bots.runtimeState(r.id);
        return {
          id: r.id,
          name: r.name,
          username: state.bot?.username ?? r.username,
          first_name: state.bot?.name ?? r.first_name,
          is_active: r.is_active,
          connected: r.is_active && state.connected,
        };
      });
    }

    // Admins only see bots assigned to them, bots linked to their approved groups,
    // or shared (unassigned) active bots when they have no dedicated bots of their own.
    const rows = await db.query<{
      id: number;
      name: string;
      username: string | null;
      first_name: string | null;
      is_active: boolean;
      owner_admin_id: number | null;
    }>(
      admin.max_groups > 0
        ? `SELECT DISTINCT b.id, b.name, b.username, b.first_name, b.is_active, b.owner_admin_id
           FROM bots b
           WHERE b.deleted_at IS NULL AND (
             b.owner_admin_id = $1
             OR EXISTS (
               SELECT 1 FROM groups g JOIN admin_groups ag ON ag.chat_id = g.chat_id AND ag.admin_id = $1
               WHERE g.bot_id = b.id AND g.deleted_at IS NULL AND g.is_approved = true
             )
             OR (
               b.owner_admin_id IS NULL
               AND b.is_active = true
               AND NOT EXISTS (SELECT 1 FROM bots ob WHERE ob.owner_admin_id = $1 AND ob.deleted_at IS NULL)
             )
           )
           ORDER BY b.id ASC`
        : `SELECT DISTINCT b.id, b.name, b.username, b.first_name, b.is_active, b.owner_admin_id
           FROM bots b
           WHERE b.deleted_at IS NULL AND (
             b.owner_admin_id = $1
             OR EXISTS (
               SELECT 1 FROM groups g JOIN admin_groups ag ON ag.chat_id = g.chat_id AND ag.admin_id = $1
               WHERE g.bot_id = b.id AND g.deleted_at IS NULL AND g.is_approved = true
             )
           )
           ORDER BY b.id ASC`,
      [admin.id],
    );
    return rows.map((r) => {
      const state = bots.runtimeState(r.id);
      return {
        id: r.id,
        name: r.name,
        username: state.bot?.username ?? r.username,
        first_name: state.bot?.name ?? r.first_name,
        is_active: r.is_active,
        owner_admin_id: r.owner_admin_id ?? null,
        connected: r.is_active && state.connected,
      };
    });
  });

  app.post('/bots', { config: { permission: 'bots:manage' } }, async (req) => {
    const body = z
      .object({
        name: z.string().trim().min(1, 'Give this bot a display name').max(80),
        token: botTokenSchema,
        mode: z.enum(['polling', 'webhook']).default('polling'),
        isActive: z.boolean().default(true),
        ownerAdminId: z.number().int().positive().nullable().optional(),
      })
      .parse(req.body);

    if (body.mode === 'webhook' && !config.PUBLIC_URL.startsWith('https://')) {
      throw new ApiError(400, 'Webhook mode requires PUBLIC_URL (https://...) to be set on the server');
    }

    if (body.ownerAdminId != null) {
      const owner = await db.one(
        `SELECT id FROM admins WHERE id = $1 AND role = 'admin' AND deleted_at IS NULL`,
        [body.ownerAdminId],
      );
      if (!owner) throw new ApiError(400, 'Selected owner must be an active Admin account');
    }

    const info = await verifyToken(body.token);
    const duplicate = await db.one('SELECT 1 FROM bots WHERE tg_bot_id = $1 AND deleted_at IS NULL', [info.id]);
    if (duplicate) {
      throw new ApiError(409, `Bot @${info.username} is already connected in the portal`);
    }

    const secret = randomBytes(32).toString('hex');
    const created = await db.one<{ id: number }>(
      `INSERT INTO bots (name, token_enc, tg_bot_id, username, first_name, mode, webhook_secret, is_active, owner_admin_id, created_by_admin_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        body.name,
        encryptToken(body.token, config.encryptionSecret),
        info.id,
        info.username,
        info.name,
        body.mode,
        secret,
        body.isActive,
        body.ownerAdminId ?? null,
        req.admin!.id,
      ],
    );

    if (body.isActive && !verifyBotToken) {
      await bots.reloadBot(created!.id);
    }

    const row = await db.one<BotDbRow>(
      `SELECT b.*, a.username AS owner_username, a.telegram_username AS owner_telegram_username,
         0::int AS group_count, 0::int AS chat_count
       FROM bots b
       LEFT JOIN admins a ON a.id = b.owner_admin_id AND a.deleted_at IS NULL
       WHERE b.id = $1`,
      [created!.id],
    );
    await recordAudit(db, req, {
      action: 'bot.created',
      category: 'bots',
      summary: `Connected bot "${body.name}" (@${info.username}) in ${body.mode} mode${row?.owner_username ? ` · assigned to ${row.owner_username}` : ''}`,
      targetType: 'bot',
      targetId: created!.id,
      targetLabel: `@${info.username}`,
      meta: {
        name: body.name,
        username: info.username,
        tgBotId: info.id,
        mode: body.mode,
        isActive: body.isActive,
        ownerAdminId: body.ownerAdminId ?? null,
        ownerUsername: row?.owner_username ?? null,
      },
    });
    return formatSuperRow(row!);
  });

  app.patch('/bots/:id', { config: { permission: 'bots:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        name: z.string().trim().min(1, 'Name cannot be empty').max(80).optional(),
        token: botTokenSchema.optional(),
        mode: z.enum(['polling', 'webhook']).optional(),
        isActive: z.boolean().optional(),
        ownerAdminId: z.number().int().positive().nullable().optional(),
        syncTelegramName: z.boolean().optional(),
      })
      .refine(
        (v) =>
          v.name !== undefined ||
          v.token !== undefined ||
          v.mode !== undefined ||
          v.isActive !== undefined ||
          v.ownerAdminId !== undefined,
        { message: 'Provide at least one field to update' },
      )
      .parse(req.body);

    const existing = await db.one<BotDbRow>('SELECT * FROM bots WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!existing) throw new ApiError(404, 'Bot not found');

    if (body.mode === 'webhook' && !config.PUBLIC_URL.startsWith('https://')) {
      throw new ApiError(400, 'Webhook mode requires PUBLIC_URL (https://...) to be set on the server');
    }

    if (body.ownerAdminId != null) {
      const owner = await db.one(
        `SELECT id FROM admins WHERE id = $1 AND role = 'admin' AND deleted_at IS NULL`,
        [body.ownerAdminId],
      );
      if (!owner) throw new ApiError(400, 'Selected owner must be an active Admin account');
    }

    let tokenEnc: string | null = null;
    let info: BotInfo | null = null;
    if (body.token) {
      info = await verifyToken(body.token);
      const duplicate = await db.one('SELECT 1 FROM bots WHERE tg_bot_id = $1 AND id <> $2 AND deleted_at IS NULL', [
        info.id,
        id,
      ]);
      if (duplicate) throw new ApiError(409, `Bot @${info.username} is already connected as another bot`);
      tokenEnc = encryptToken(body.token, config.encryptionSecret);
    }

    let syncedTelegramName: string | null = null;
    if (body.syncTelegramName && body.name) {
      const nextTgName = body.name.trim().slice(0, 64);
      const tokenToUse = body.token ?? decryptToken(existing.token_enc, config.encryptionSecret);
      if (!verifyBotToken) {
        try {
          await createApi(tokenToUse).setMyName(nextTgName);
        } catch (err) {
          throw new ApiError(400, `Could not update bot name on Telegram: ${describeError(err)}`);
        }
      }
      syncedTelegramName = nextTgName;
    }

    await db.query(
      `UPDATE bots SET
         name = COALESCE($2, name),
         token_enc = COALESCE($3, token_enc),
         tg_bot_id = COALESCE($4, tg_bot_id),
         username = COALESCE($5, username),
         first_name = COALESCE($6, first_name),
         mode = COALESCE($7, mode),
         is_active = COALESCE($8, is_active),
         owner_admin_id = CASE WHEN $9::boolean THEN $10::integer ELSE owner_admin_id END,
         updated_at = now()
       WHERE id = $1`,
      [
        id,
        body.name ?? null,
        tokenEnc,
        info?.id ?? null,
        info?.username ?? null,
        syncedTelegramName ?? info?.name ?? null,
        body.mode ?? null,
        body.isActive ?? null,
        body.ownerAdminId !== undefined,
        body.ownerAdminId ?? null,
      ],
    );

    if (body.token !== undefined || body.mode !== undefined || body.isActive !== undefined) {
      if (body.isActive === false) {
        await bots.stopBot(id);
      } else if (!verifyBotToken) {
        await bots.reloadBot(id);
      }
    }

    const row = await db.one<BotDbRow>(
      `SELECT b.*, a.username AS owner_username, a.telegram_username AS owner_telegram_username,
         (SELECT count(*) FROM groups g WHERE g.bot_id = b.id AND g.deleted_at IS NULL) AS group_count,
         (SELECT count(DISTINCT cm.telegram_id) FROM chat_messages cm
          JOIN members m ON m.telegram_id = cm.telegram_id AND m.deleted_at IS NULL
          WHERE cm.bot_id = b.id AND cm.deleted_at IS NULL) AS chat_count
       FROM bots b
       LEFT JOIN admins a ON a.id = b.owner_admin_id AND a.deleted_at IS NULL
       WHERE b.id = $1`,
      [id],
    );
    const changes: string[] = [];
    if (body.name !== undefined && body.name !== existing.name) changes.push(`renamed to "${body.name}"`);
    if (body.token !== undefined) changes.push('rotated bot token');
    if (body.mode !== undefined && body.mode !== existing.mode) changes.push(`switched mode to ${body.mode}`);
    if (body.isActive !== undefined && body.isActive !== existing.is_active) {
      changes.push(body.isActive ? 'resumed bot' : 'paused bot');
    }
    if (body.ownerAdminId !== undefined && body.ownerAdminId !== existing.owner_admin_id) {
      changes.push(row?.owner_username ? `assigned to ${row.owner_username}` : 'unassigned owner');
    }
    await recordAudit(db, req, {
      action: 'bot.updated',
      category: 'bots',
      summary: `Updated bot "${row!.name}"${changes.length ? ` (${changes.join(', ')})` : ''}`,
      targetType: 'bot',
      targetId: id,
      targetLabel: row!.username ? `@${row!.username}` : row!.name,
      meta: {
        name: body.name,
        mode: body.mode,
        isActive: body.isActive,
        ownerAdminId: body.ownerAdminId,
        ownerUsername: row?.owner_username ?? null,
        tokenRotated: body.token !== undefined,
      },
    });
    return formatSuperRow(row!);
  });

  app.post('/bots/:id/restart', { config: { permission: 'bots:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await db.one<BotDbRow>('SELECT * FROM bots WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!existing) throw new ApiError(404, 'Bot not found');
    if (!existing.is_active) throw new ApiError(400, 'Resume this bot before restarting it');
    if (!verifyBotToken) await bots.reloadBot(id);
    await recordAudit(db, req, {
      action: 'bot.restarted',
      category: 'bots',
      summary: `Restarted bot "${existing.name}"`,
      targetType: 'bot',
      targetId: id,
      targetLabel: existing.username ? `@${existing.username}` : existing.name,
    });
    return { ok: true };
  });

  /** Updates a bot's Telegram profile picture using Bot API setMyProfilePhoto (Super Admin only). */
  app.post('/bots/:id/photo', { config: { permission: 'bots:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await db.one<{ name: string; username: string | null; token_enc: string }>(
      'SELECT name, username, token_enc FROM bots WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    if (!existing) throw new ApiError(404, 'Bot not found');
    const file = await req.file({ limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
    if (!file) throw new ApiError(400, 'Choose a JPG or PNG logo to upload');
    const data = await file.toBuffer();
    const isJpg = data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    const isPng = data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!isJpg && !isPng) throw new ApiError(400, 'Only JPG and PNG images are supported');
    const mime = isPng ? 'image/png' : 'image/jpeg';
    const token = decryptToken(existing.token_enc, config.encryptionSecret);

    if (!verifyBotToken) {
      const form = new FormData();
      form.append('photo', JSON.stringify({ type: 'static', photo: 'attach://avatar' }));
      form.append('avatar', new Blob([new Uint8Array(data)], { type: mime }), isPng ? 'avatar.png' : 'avatar.jpg');
      const res = await fetch(`https://api.telegram.org/bot${token}/setMyProfilePhoto`, { method: 'POST', body: form });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
      if (!res.ok || !body?.ok) {
        throw new ApiError(502, `Telegram: ${body?.description ?? `HTTP ${res.status}`}`);
      }
    }

    await recordAudit(db, req, {
      action: 'bot.photo_updated',
      category: 'bots',
      summary: `Updated Telegram profile photo for bot "${existing.name}"`,
      targetType: 'bot',
      targetId: id,
      targetLabel: existing.username ? `@${existing.username}` : existing.name,
      meta: { mime, bytes: data.length },
    });
    return { ok: true };
  });

  /** Soft-deletes a bot from the portal and stops its runtime while keeping all DB records safe. */
  app.delete('/bots/:id', { config: { permission: 'bots:manage' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await db.one<{ name: string; username: string | null }>(
      'SELECT name, username FROM bots WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    if (!existing) throw new ApiError(404, 'Bot not found');
    await bots.stopBot(id);
    await db.query(
      `UPDATE bots SET is_active = false, deleted_at = now(), deleted_by_admin_id = $2, updated_at = now()
       WHERE id = $1 AND deleted_at IS NULL`,
      [id, req.admin!.id],
    );
    await recordAudit(db, req, {
      action: 'bot.deleted',
      category: 'bots',
      summary: `Removed bot "${existing.name}" from portal (records preserved in DB)`,
      targetType: 'bot',
      targetId: id,
      targetLabel: existing.username ? `@${existing.username}` : existing.name,
    });
    return { ok: true };
  });
}
