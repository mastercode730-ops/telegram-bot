import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { CAPTION_LIMIT, TEXT_LIMIT } from '../format.js';
import { isSuperAdmin, type AuthAdmin } from '../rbac.js';
import {
  getTelegramAppCredentials,
  saveTelegramAppCredentials,
  type TelegramAccountStatus,
  type TelegramUserManager,
} from '../telegramUserClient.js';
import { createNativeCallManager } from '../tgCalls/nativeCallManager.js';
import { applyVoiceEffect, resolveVoiceVariant, VOICE_EFFECTS } from '../voiceChanger.js';
import { ApiError, type Deps } from './common.js';
import { convertToOggOpus, detectAudio } from './voices.js';

const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

function isRasterImage(buf: Buffer, mime: string): boolean {
  if (buf.length < 4) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return ['image/jpeg', 'image/png', 'image/webp'].includes(mime.toLowerCase());
}

function inferKind(
  requested: 'auto' | 'photo' | 'video' | 'voice' | 'audio' | 'document',
  buf: Buffer,
  mime: string,
  filename: string,
): 'photo' | 'video' | 'voice' | 'audio' | 'document' {
  if (requested === 'voice') return 'voice';
  if (requested === 'document') return 'document';
  if (requested === 'photo') return buf.length <= MAX_PHOTO_BYTES && isRasterImage(buf, mime) ? 'photo' : 'document';
  if (requested === 'video') return 'video';
  if (requested === 'audio') return 'audio';
  const clean = mime.split(';')[0].trim().toLowerCase();
  const ext = filename.toLowerCase().match(/\.[a-z0-9]{1,8}$/)?.[0] ?? '';
  if (buf.length <= MAX_PHOTO_BYTES && isRasterImage(buf, clean)) return 'photo';
  if (clean.startsWith('video/') || ['.mp4', '.mov', '.webm', '.m4v'].includes(ext)) return 'video';
  if (clean.startsWith('audio/') || ['.mp3', '.m4a', '.ogg', '.wav', '.aac', '.flac'].includes(ext)) return 'audio';
  return 'document';
}

export function telegramClientRoutes(app: FastifyInstance, { db, config }: Deps, tgUsers: TelegramUserManager) {
  const nativeCalls = createNativeCallManager(tgUsers);
  async function managerHasAnyAssignedAdmin(managerId: number): Promise<boolean> {
    return Boolean(
      await db.one(
        `SELECT 1
         FROM manager_telegram_admins m
         JOIN admins a ON a.id = m.admin_id
         WHERE m.manager_id = $1 AND a.deleted_at IS NULL AND a.role = 'admin'
         LIMIT 1`,
        [managerId],
      ),
    );
  }

  async function managerCanViewAdmin(managerId: number, adminId: number): Promise<boolean> {
    return Boolean(
      await db.one(
        `SELECT 1
         FROM manager_telegram_admins m
         JOIN admins a ON a.id = m.admin_id
         WHERE m.manager_id = $1 AND m.admin_id = $2 AND a.deleted_at IS NULL AND a.role = 'admin'`,
        [managerId, adminId],
      ),
    );
  }

  /**
   * Resolves & authorizes which portal account's personal Telegram session the caller can access:
   * - Super Admin: any active non-manager account (full view, chat, connect, logout, Portal-Only control).
   * - Admin: ONLY their own account, and ONLY if their Telegram ID or @username is configured.
   * - Manager: ONLY specific Admin accounts explicitly assigned to them by Super Admin (view/chat only; no login/logout/settings).
   */
  async function resolveTargetAdmin(
    caller: AuthAdmin,
    requestedAdminId?: number | null,
    opts: { allowManager?: boolean } = {},
  ): Promise<number> {
    const allowManager = opts.allowManager ?? true;

    if (caller.role === 'manager') {
      if (!allowManager) {
        throw new ApiError(403, 'Only Super Admin or the Admin themselves can manage Telegram login, logout, or stealth settings');
      }
      if (requestedAdminId == null) {
        throw new ApiError(400, 'Select an assigned Admin Telegram account');
      }
      if (!(await managerCanViewAdmin(caller.id, requestedAdminId))) {
        throw new ApiError(403, 'You do not have access to this Admin’s Telegram account');
      }
      return requestedAdminId;
    }

    if (!isSuperAdmin(caller)) {
      if (!caller.telegram_id && !caller.telegram_username) {
        throw new ApiError(403, 'Telegram menu is not enabled for your account yet. Ask a Manager or Super Admin to set your Telegram User ID or @username.');
      }
      if (requestedAdminId != null && requestedAdminId !== caller.id) {
        throw new ApiError(403, 'You can only access your own Telegram account');
      }
      return caller.id;
    }

    const targetId = requestedAdminId ?? caller.id;
    const row = await db.one<{ id: number; role: string }>(
      'SELECT id, role FROM admins WHERE id = $1 AND deleted_at IS NULL',
      [targetId],
    );
    if (!row) throw new ApiError(404, 'Account not found');
    if (row.role === 'manager') {
      throw new ApiError(403, 'Personal Telegram accounts are not available for Manager accounts');
    }
    return row.id;
  }

  /** Returns whether Super Admin has configured Telegram MTProto API_ID & API_HASH (never exposes apiHash). */
  app.get('/telegram-client/app-config', { config: { authenticated: true } }, async (req) => {
    const caller = req.admin!;
    if (caller.role === 'manager' && !(await managerHasAnyAssignedAdmin(caller.id))) {
      throw new ApiError(403, 'No Admin Telegram accounts are assigned to your Manager account');
    }
    const creds = await getTelegramAppCredentials(db, config);
    return {
      configured: Boolean(creds),
      apiId: creds?.apiId ?? null,
      source: creds?.source ?? null,
    };
  });

  /** Super Admin only: saves Telegram MTProto API_ID & encrypted API_HASH (from https://my.telegram.org). */
  app.put('/telegram-client/app-config', { config: { authenticated: true } }, async (req) => {
    if (!isSuperAdmin(req.admin!)) {
      throw new ApiError(403, 'Only Super Admin can configure Telegram Client API credentials');
    }
    const { apiId, apiHash } = z
      .object({
        apiId: z.coerce.number().int().positive('API ID must be a positive number from my.telegram.org'),
        apiHash: z
          .string()
          .trim()
          .min(16, 'API Hash must be at least 16 characters')
          .max(64, 'API Hash is too long')
          .regex(/^[a-fA-F0-9]+$/, 'API Hash should be a hexadecimal string from my.telegram.org'),
      })
      .parse(req.body);

    await saveTelegramAppCredentials(db, config, req.admin!.id, apiId, apiHash);
    await recordAudit(db, req, {
      action: 'telegram.config_updated',
      category: 'telegram',
      summary: `Configured Telegram Client API credentials (API ID ${apiId})`,
      targetType: 'settings',
      targetId: 'tg_api',
      targetLabel: `API ID ${apiId}`,
    });
    return { configured: true, apiId, source: 'database' as const };
  });

  /** Lists Telegram-enabled accounts visible to the signed-in user (Super Admin: all; Manager: only assigned Admins; Admin: self only). */
  app.get('/telegram-client/accounts', { config: { authenticated: true } }, async (req) => {
    const caller = req.admin!;
    const creds = await getTelegramAppCredentials(db, config);

    if (caller.role === 'manager') {
      const rows = await db.query<{ id: number }>(
        `SELECT a.id
         FROM manager_telegram_admins m
         JOIN admins a ON a.id = m.admin_id
         LEFT JOIN admin_telegram_sessions s ON s.admin_id = a.id
         WHERE m.manager_id = $1
           AND a.deleted_at IS NULL
           AND a.role = 'admin'
         ORDER BY
           CASE WHEN s.status = 'connected' THEN 0 ELSE 1 END,
           a.username ASC`,
        [caller.id],
      );
      if (rows.length === 0) {
        throw new ApiError(403, 'No Admin Telegram accounts are assigned to your Manager account');
      }
      const accounts: TelegramAccountStatus[] = [];
      for (const r of rows) {
        const st = await tgUsers.getAccountStatus(r.id);
        if (st) accounts.push(st);
      }
      return { appConfigured: Boolean(creds), accounts };
    }

    if (!isSuperAdmin(caller)) {
      if (!caller.telegram_id && !caller.telegram_username) {
        throw new ApiError(403, 'Telegram menu is not enabled for your account yet');
      }
      const own = await tgUsers.getAccountStatus(caller.id);
      return { appConfigured: Boolean(creds), accounts: own ? [own] : [] };
    }

    const rows = await db.query<{ id: number }>(
      `SELECT a.id
       FROM admins a
       LEFT JOIN admin_telegram_sessions s ON s.admin_id = a.id
       WHERE a.deleted_at IS NULL
         AND a.role <> 'manager'
         AND (a.telegram_id IS NOT NULL OR a.telegram_username IS NOT NULL OR s.admin_id IS NOT NULL OR a.id = $1)
       ORDER BY
         CASE WHEN s.status = 'connected' THEN 0 ELSE 1 END,
         CASE WHEN a.role = 'admin' THEN 0 ELSE 1 END,
         a.username ASC`,
      [caller.id],
    );

    const accounts: TelegramAccountStatus[] = [];
    for (const r of rows) {
      const st = await tgUsers.getAccountStatus(r.id);
      if (st) accounts.push(st);
    }
    return { appConfigured: Boolean(creds), accounts };
  });

  app.post('/telegram-client/login/qr/start', { config: { authenticated: true } }, async (req) => {
    const { adminId } = z.object({ adminId: z.coerce.number().int().optional() }).parse(req.body ?? {});
    const targetId = await resolveTargetAdmin(req.admin!, adminId, { allowManager: false });
    return tgUsers.startQrLogin(targetId);
  });

  app.post('/telegram-client/login/qr/poll', { config: { authenticated: true } }, async (req) => {
    const { adminId, loginId } = z
      .object({ adminId: z.coerce.number().int().optional(), loginId: z.string().min(8).max(128) })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId, { allowManager: false });
    const res = await tgUsers.pollQrLogin(targetId, loginId);
    if (res.status === 'connected') {
      await recordAudit(db, req, {
        action: 'telegram.connected',
        category: 'telegram',
        summary: `Connected personal Telegram account (${res.account.tgUsername ? `@${res.account.tgUsername}` : res.account.tgUserId}) via QR code`,
        targetType: 'admin',
        targetId,
        targetLabel: res.account.username,
        meta: { method: 'qr', tgUserId: res.account.tgUserId, tgUsername: res.account.tgUsername },
      });
    }
    return res;
  });

  app.post('/telegram-client/login/phone/start', { config: { authenticated: true } }, async (req) => {
    const { adminId, phoneNumber } = z
      .object({ adminId: z.coerce.number().int().optional(), phoneNumber: z.string().trim().min(7).max(32) })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId, { allowManager: false });
    return tgUsers.startPhoneLogin(targetId, phoneNumber);
  });

  app.post('/telegram-client/login/phone/verify', { config: { authenticated: true } }, async (req) => {
    const { adminId, loginId, code } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        loginId: z.string().min(8).max(128),
        code: z.string().trim().min(3).max(16),
      })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId, { allowManager: false });
    const res = await tgUsers.verifyPhoneCode(targetId, loginId, code);
    if (res.status === 'connected') {
      await recordAudit(db, req, {
        action: 'telegram.connected',
        category: 'telegram',
        summary: `Connected personal Telegram account (${res.account.tgUsername ? `@${res.account.tgUsername}` : res.account.tgUserId}) via phone code`,
        targetType: 'admin',
        targetId,
        targetLabel: res.account.username,
        meta: { method: 'phone', tgUserId: res.account.tgUserId, tgUsername: res.account.tgUsername },
      });
    }
    return res;
  });

  app.post('/telegram-client/login/password', { config: { authenticated: true } }, async (req) => {
    const { adminId, loginId, password } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        loginId: z.string().min(8).max(128),
        password: z.string().min(1).max(200),
      })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId, { allowManager: false });
    const res = await tgUsers.submitPassword(targetId, loginId, password);
    await recordAudit(db, req, {
      action: 'telegram.connected',
      category: 'telegram',
      summary: `Connected personal Telegram account (${res.account.tgUsername ? `@${res.account.tgUsername}` : res.account.tgUserId}) with 2FA`,
      targetType: 'admin',
      targetId,
      targetLabel: res.account.username,
      meta: { method: '2fa', tgUserId: res.account.tgUserId, tgUsername: res.account.tgUsername },
    });
    return res;
  });

  app.post('/telegram-client/disconnect', { config: { authenticated: true } }, async (req) => {
    const { adminId } = z.object({ adminId: z.coerce.number().int().optional() }).parse(req.body ?? {});
    const targetId = await resolveTargetAdmin(req.admin!, adminId, { allowManager: false });
    const before = await tgUsers.getAccountStatus(targetId);
    const result = await tgUsers.disconnect(targetId);
    const tgLabel = before?.tgUsername ? ` (@${before.tgUsername})` : before?.tgUserId ? ` (${before.tgUserId})` : '';
    await recordAudit(db, req, {
      action: 'telegram.disconnected',
      category: 'telegram',
      summary: `Logged out personal Telegram account${tgLabel} for "${before?.username ?? targetId}"`,
      targetType: 'admin',
      targetId,
      targetLabel: before?.username ?? String(targetId),
      meta: { revokedOnTelegram: result.revokedOnTelegram, tgUserId: before?.tgUserId ?? null, tgUsername: before?.tgUsername ?? null },
    });
    return { ok: true, revokedOnTelegram: result.revokedOnTelegram };
  });

  app.put('/telegram-client/portal-only', { config: { authenticated: true } }, async (req) => {
    const { adminId, enabled } = z
      .object({ adminId: z.coerce.number().int().optional(), enabled: z.boolean() })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId, { allowManager: false });
    const updated = await tgUsers.setAutoPortalOnly(targetId, enabled);
    await recordAudit(db, req, {
      action: 'telegram.auto_portal_only',
      category: 'telegram',
      summary: `${enabled ? 'Enabled' : 'Disabled'} Portal-Only Mode for all new Telegram chats, groups & channels (${updated.username})`,
      targetType: 'admin',
      targetId,
      targetLabel: updated.username,
      meta: { enabled },
    });
    return updated;
  });

  app.put('/telegram-client/chats/:peerId/portal-only', { config: { authenticated: true } }, async (req) => {
    const { peerId } = z.object({ peerId: z.string().min(1).max(64) }).parse(req.params);
    const { adminId, enabled } = z
      .object({ adminId: z.coerce.number().int().optional(), enabled: z.boolean() })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId, { allowManager: false });
    const result = await tgUsers.setChatPortalOnly(targetId, peerId, enabled);
    await recordAudit(db, req, {
      action: 'telegram.chat_portal_only',
      category: 'telegram',
      summary: `${enabled ? 'Enabled' : 'Disabled'} Portal-Only Mode on Telegram chat ${peerId}${enabled ? ` (archived ${result.archivedCount} messages & hid on Telegram)` : ''}`,
      targetType: 'telegram_chat',
      targetId: peerId,
      targetLabel: peerId,
      meta: { accountAdminId: targetId, ...result },
    });
    return result;
  });

  app.get('/telegram-client/dialogs', { config: { authenticated: true } }, async (req) => {
    const q = z
      .object({
        adminId: z.coerce.number().int().optional(),
        filter: z.enum(['all', 'users', 'groups', 'channels', 'unread', 'portal_only']).default('all'),
        search: z.string().trim().max(100).optional(),
        limit: z.coerce.number().int().min(1).max(120).default(80),
      })
      .parse(req.query);
    const targetId = await resolveTargetAdmin(req.admin!, q.adminId);
    const items = await tgUsers.listDialogs(targetId, { filter: q.filter, search: q.search, limit: q.limit });
    return { items };
  });

  app.get('/telegram-client/chats/:peerId/messages', { config: { authenticated: true } }, async (req) => {
    const { peerId } = z.object({ peerId: z.string().min(1).max(64) }).parse(req.params);
    const q = z
      .object({
        adminId: z.coerce.number().int().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offsetId: z.coerce.number().int().positive().optional(),
      })
      .parse(req.query);
    const targetId = await resolveTargetAdmin(req.admin!, q.adminId);
    return tgUsers.getMessages(targetId, peerId, {
      limit: q.limit,
      offsetId: q.offsetId,
      // Only mark as read automatically when the account owner themselves is viewing.
      markRead: targetId === req.admin!.id && !q.offsetId,
    });
  });

  app.get('/telegram-client/chats/:peerId/photo', { config: { authenticated: true } }, async (req, reply) => {
    const { peerId } = z.object({ peerId: z.string().min(1).max(64) }).parse(req.params);
    const { adminId } = z.object({ adminId: z.coerce.number().int().optional() }).parse(req.query);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    const data = await tgUsers.downloadProfilePhoto(targetId, peerId);
    if (!data) {
      return reply.status(204).header('Cache-Control', 'private, max-age=1800').send();
    }
    return reply
      .type('image/jpeg')
      .header('Cache-Control', 'private, max-age=86400')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .send(data);
  });

  app.get('/telegram-client/chats/:peerId/media/:msgId', { config: { authenticated: true } }, async (req, reply) => {
    const { peerId, msgId } = z
      .object({ peerId: z.string().min(1).max(64), msgId: z.coerce.number().int().positive() })
      .parse(req.params);
    const { adminId, download } = z
      .object({ adminId: z.coerce.number().int().optional(), download: z.string().optional() })
      .parse(req.query);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    const file = await tgUsers.downloadMessageMedia(targetId, peerId, msgId);

    const asDownload = !file.inline || download === '1';
    reply
      .type(file.mime)
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Cache-Control', 'private, max-age=3600')
      .header(
        'Content-Disposition',
        `${asDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      )
      .header('Accept-Ranges', 'bytes');

    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : file.data.length - 1, file.data.length - 1);
      if (start > end || start >= file.data.length) {
        return reply.status(416).header('Content-Range', `bytes */${file.data.length}`).send();
      }
      return reply
        .status(206)
        .header('Content-Range', `bytes ${start}-${end}/${file.data.length}`)
        .send(file.data.subarray(start, end + 1));
    }
    return reply.send(file.data);
  });

  app.post('/telegram-client/chats/:peerId/messages', { config: { authenticated: true } }, async (req) => {
    const { peerId } = z.object({ peerId: z.string().min(1).max(64) }).parse(req.params);
    const { adminId, text, replyToId } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        text: z.string().trim().min(1, 'Write a message').max(TEXT_LIMIT, `Telegram allows up to ${TEXT_LIMIT} characters`),
        replyToId: z.coerce.number().int().positive().optional(),
      })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    const sent = await tgUsers.sendMessage(targetId, peerId, text, replyToId);
    const preview = text.length > 100 ? `${text.slice(0, 100)}…` : text;
    await recordAudit(db, req, {
      action: 'telegram.message_sent',
      category: 'telegram',
      summary: `Sent Telegram message to chat ${peerId}: "${preview}"`,
      targetType: 'telegram_chat',
      targetId: peerId,
      targetLabel: peerId,
      meta: { accountAdminId: targetId, messageId: sent.id, length: text.length },
    });
    return { ok: true, id: sent.id };
  });

  app.post('/telegram-client/chats/:peerId/media', { config: { authenticated: true } }, async (req) => {
    const { peerId } = z.object({ peerId: z.string().min(1).max(64) }).parse(req.params);
    const q = z
      .object({
        adminId: z.coerce.number().int().optional(),
        kind: z.enum(['auto', 'photo', 'video', 'voice', 'audio', 'document']).default('auto'),
        duration: z.coerce.number().finite().min(0).max(3600).optional(),
        replyToId: z.coerce.number().int().positive().optional(),
        voiceEffect: z.enum(VOICE_EFFECTS).default('original'),
      })
      .parse(req.query);

    const file = await req.file({ limits: { fileSize: MAX_MEDIA_BYTES, files: 1 } });
    if (!file) throw new ApiError(400, 'Choose a file, photo, video, or voice note to send');
    const raw = await file.toBuffer();
    if (!raw.length) throw new ApiError(400, 'The uploaded file is empty');

    const fieldStr = (name: string): string | undefined => {
      const f = file.fields?.[name];
      if (!f || Array.isArray(f) || !('value' in f)) return undefined;
      return typeof f.value === 'string' ? f.value : undefined;
    };

    const caption = (fieldStr('caption') ?? '').trim();
    if (caption.length > CAPTION_LIMIT) {
      throw new ApiError(400, `Caption can be at most ${CAPTION_LIMIT} characters`);
    }

    const reqAdminId = q.adminId ?? (fieldStr('adminId') ? Number(fieldStr('adminId')) : undefined);
    const targetId = await resolveTargetAdmin(
      req.admin!,
      reqAdminId && Number.isInteger(reqAdminId) ? reqAdminId : undefined,
    );

    const requestedKind = z
      .enum(['auto', 'photo', 'video', 'voice', 'audio', 'document'])
      .parse(fieldStr('kind') ?? q.kind);
    const voiceEffect = z.enum(VOICE_EFFECTS).parse(fieldStr('voiceEffect') ?? q.voiceEffect);

    let durationSec: number | null = q.duration !== undefined ? Math.max(1, Math.round(q.duration)) : null;
    if (durationSec === null && fieldStr('duration')) {
      const parsed = Number(fieldStr('duration'));
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 3600) {
        durationSec = Math.max(1, Math.round(parsed));
      }
    }

    const originalName = (file.filename || 'attachment').replace(/[\r\n\\/]+/g, '_').slice(0, 120) || 'attachment';
    const mediaKind = inferKind(requestedKind, raw, file.mimetype || '', originalName);
    let sendBuffer = raw;
    let sendFilename = originalName;

    if (mediaKind === 'voice') {
      const detected = detectAudio(raw, file.mimetype);
      if (!detected) {
        throw new ApiError(400, 'Only audio recordings (OGG, WebM, MP3, M4A, WAV) can be sent as a voice note');
      }
      if (voiceEffect !== 'original') {
        const variant = resolveVoiceVariant(voiceEffect, { groupChatId: Number(peerId) || targetId });
        const changed = await applyVoiceEffect(raw, variant.filterGraph, detected.ext);
        sendBuffer = changed.data;
        sendFilename = changed.filename;
      } else {
        const converted = await convertToOggOpus(raw, detected);
        sendBuffer = converted.data;
        sendFilename = converted.filename;
      }
    }

    const sent = await tgUsers.sendMedia(targetId, peerId, {
      kind: mediaKind,
      data: sendBuffer,
      filename: sendFilename,
      mime: mediaKind === 'voice' ? 'audio/ogg' : file.mimetype || undefined,
      caption,
      duration: durationSec,
      replyToId: q.replyToId,
    });

    await recordAudit(db, req, {
      action: 'telegram.media_sent',
      category: 'telegram',
      summary: `Sent Telegram ${mediaKind} to chat ${peerId}`,
      targetType: 'telegram_chat',
      targetId: peerId,
      targetLabel: peerId,
      meta: { accountAdminId: targetId, messageId: sent.id, mediaKind, filename: sendFilename, bytes: sendBuffer.length },
    });

    return { ok: true, id: sent.id, kind: mediaKind };
  });

  app.patch('/telegram-client/chats/:peerId/messages/:msgId', { config: { authenticated: true } }, async (req) => {
    const { peerId, msgId } = z
      .object({ peerId: z.string().min(1).max(64), msgId: z.coerce.number().int().positive() })
      .parse(req.params);
    const { adminId, text } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        text: z.string().trim().min(1, 'Write a message').max(TEXT_LIMIT, `Telegram allows up to ${TEXT_LIMIT} characters`),
      })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    const res = await tgUsers.editMessage(targetId, peerId, msgId, text);
    const preview = text.length > 100 ? `${text.slice(0, 100)}…` : text;
    await recordAudit(db, req, {
      action: 'telegram.message_edited',
      category: 'telegram',
      summary: `Edited Telegram message #${msgId} in chat ${peerId}: "${preview}"`,
      targetType: 'telegram_chat',
      targetId: peerId,
      targetLabel: peerId,
      meta: { accountAdminId: targetId, messageId: msgId },
    });
    return res;
  });

  app.delete('/telegram-client/chats/:peerId/messages/:msgId', { config: { authenticated: true } }, async (req) => {
    const { peerId, msgId } = z
      .object({ peerId: z.string().min(1).max(64), msgId: z.coerce.number().int().positive() })
      .parse(req.params);
    const { adminId, forEveryone } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        forEveryone: z
          .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
          .optional()
          .transform((v) => v !== false && v !== 'false' && v !== '0'),
      })
      .parse(req.query);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    const res = await tgUsers.deleteMessage(targetId, peerId, msgId, forEveryone);
    await recordAudit(db, req, {
      action: 'telegram.message_deleted',
      category: 'telegram',
      summary: `${forEveryone ? 'Unsent (deleted for everyone)' : 'Deleted'} Telegram message #${msgId} in chat ${peerId}`,
      targetType: 'telegram_chat',
      targetId: peerId,
      targetLabel: peerId,
      meta: { accountAdminId: targetId, messageId: msgId, forEveryone },
    });
    return res;
  });

  app.post('/telegram-client/chats/:peerId/messages/:msgId/forward', { config: { authenticated: true } }, async (req) => {
    const { peerId, msgId } = z
      .object({ peerId: z.string().min(1).max(64), msgId: z.coerce.number().int().positive() })
      .parse(req.params);
    const { adminId, targetPeerIds, dropAuthor } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        targetPeerIds: z.array(z.string().trim().min(1).max(64)).min(1, 'Select at least one chat').max(15),
        dropAuthor: z.boolean().optional(),
      })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    const res = await tgUsers.forwardMessage(targetId, peerId, msgId, targetPeerIds, { dropAuthor });
    await recordAudit(db, req, {
      action: 'telegram.message_forwarded',
      category: 'telegram',
      summary: `Forwarded Telegram message #${msgId} from ${peerId} to ${res.forwardedCount} chat(s)`,
      targetType: 'telegram_chat',
      targetId: peerId,
      targetLabel: peerId,
      meta: { accountAdminId: targetId, messageId: msgId, targetPeerIds, dropAuthor: Boolean(dropAuthor), ...res },
    });
    return res;
  });

  // ── Native Telegram-to-Telegram MTProto 1-to-1 Voice & Video Calls ──
  app.post('/telegram-client/calls/start', { config: { authenticated: true } }, async (req) => {
    const { adminId, peerId, video } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        peerId: z.string().trim().min(1).max(64),
        video: z.boolean().default(false),
      })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    const res = await nativeCalls.startCall(targetId, peerId, video);
    await recordAudit(db, req, {
      action: 'telegram.call_started',
      category: 'telegram',
      summary: `Started native Telegram ${video ? 'video' : 'voice'} call to ${peerId}`,
      targetType: 'telegram_chat',
      targetId: peerId,
      targetLabel: peerId,
      meta: { accountAdminId: targetId, callId: res.callId, video },
    });
    return res;
  });

  app.get('/telegram-client/calls/:callId/poll', { config: { authenticated: true } }, async (req) => {
    const { callId } = z.object({ callId: z.string().regex(/^-?\d{1,30}$/) }).parse(req.params);
    const { adminId, since } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        since: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    return nativeCalls.pollCall(targetId, callId, since);
  });

  app.post('/telegram-client/calls/:callId/signal', { config: { authenticated: true } }, async (req) => {
    const { callId } = z.object({ callId: z.string().regex(/^-?\d{1,30}$/) }).parse(req.params);
    const { adminId, message } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        message: z.unknown(),
      })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    return nativeCalls.sendSignal(targetId, callId, message);
  });

  app.post('/telegram-client/calls/:callId/discard', { config: { authenticated: true } }, async (req) => {
    const { callId } = z.object({ callId: z.string().regex(/^-?\d{1,30}$/) }).parse(req.params);
    const { adminId, duration } = z
      .object({
        adminId: z.coerce.number().int().optional(),
        duration: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.body);
    const targetId = await resolveTargetAdmin(req.admin!, adminId);
    return nativeCalls.discardCall(targetId, callId, duration);
  });
}
