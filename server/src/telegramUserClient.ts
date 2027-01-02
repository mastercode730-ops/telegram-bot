import { randomBytes } from 'node:crypto';
import bigInt from 'big-integer';
import QRCode from 'qrcode';
import { Api as TgApi, TelegramClient } from 'telegram';
import { CustomFile } from 'telegram/client/uploads.js';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import { Logger, LogLevel } from 'telegram/extensions/Logger.js';
import { computeCheck } from 'telegram/Password.js';
import { StringSession } from 'telegram/sessions/index.js';
import type { Config } from './config.js';
import { decryptToken, encryptToken } from './crypto.js';
import type { Db } from './db.js';
import { ApiError } from './routes/common.js';

const IDLE_DISCONNECT_MS = 20 * 60_000;
const LOGIN_TTL_MS = 5 * 60_000;
const MAX_MEDIA_DOWNLOAD_BYTES = 15 * 1024 * 1024;
/** Official Telegram service notifications ID — never auto-hide so login codes/alerts remain visible. */
const TELEGRAM_SERVICE_USER_ID = '777000';

export interface TelegramAppCredentials {
  apiId: number;
  apiHash: string;
  source: 'database' | 'env';
}

export interface TelegramAccountStatus {
  adminId: number;
  username: string;
  role: string;
  assignedTelegramId: number | null;
  assignedTelegramUsername: string | null;
  connected: boolean;
  autoPortalOnly: boolean;
  status: 'connected' | 'disconnected' | 'not_linked';
  tgUserId: number | null;
  tgUsername: string | null;
  tgFirstName: string | null;
  tgLastName: string | null;
  tgPhone: string | null;
  lastError: string | null;
  connectedAt: string | null;
}

export interface TgDialogItem {
  peerId: string;
  type: 'user' | 'group' | 'channel';
  title: string;
  username: string | null;
  unreadCount: number;
  isPinned: boolean;
  portalOnly: boolean;
  lastMessageText: string;
  lastMessageOut: boolean;
  lastMessageDate: string | null;
}

export interface TgMessageItem {
  id: number;
  out: boolean;
  date: string;
  senderName: string | null;
  text: string;
  kind: 'text' | 'photo' | 'video' | 'voice' | 'audio' | 'document' | 'sticker' | 'other';
  hasMedia: boolean;
  inlineType: string | null;
  fileName: string | null;
  mimeType: string | null;
  fileSize: number | null;
  duration: number | null;
  replyToId: number | null;
  edited: boolean;
}

interface PendingLogin {
  adminId: number;
  mode: 'qr' | 'phone';
  client: TelegramClient;
  apiId: number;
  apiHash: string;
  phoneNumber?: string;
  phoneCodeHash?: string;
  needsPassword: boolean;
  expiresAt: number;
}

interface ActiveClient {
  client: TelegramClient;
  lastUsedAt: number;
  dialogsPrimed: boolean;
  listenerAttached: boolean;
  tgSelfId: string | null;
}

function makeSilentLogger() {
  return new Logger(LogLevel.ERROR);
}

function formatPeerId(dialog: any): string {
  if (dialog.id != null) return String(dialog.id);
  const ent = dialog.entity;
  if (!ent) return '0';
  if (ent.className === 'Channel') return `-100${ent.id}`;
  if (ent.className === 'Chat') return `-${ent.id}`;
  return String(ent.id);
}

function isPrivateUserPeerId(peerId: string): boolean {
  return /^\d+$/.test(peerId.trim()) && peerId.trim() !== TELEGRAM_SERVICE_USER_ID;
}

function isHideablePeerId(peerId: string): boolean {
  const clean = peerId.trim();
  return /^-?\d+$/.test(clean) && clean !== '0' && clean !== TELEGRAM_SERVICE_USER_ID;
}

function describeGramJsMedia(msg: any): {
  kind: TgMessageItem['kind'];
  hasMedia: boolean;
  inlineType: string | null;
  fileName: string | null;
  mimeType: string | null;
  fileSize: number | null;
  duration: number | null;
  label: string;
} {
  const media = msg?.media;
  if (!media || media.className === 'MessageMediaEmpty' || media.className === 'MessageMediaWebPage') {
    return {
      kind: 'text',
      hasMedia: false,
      inlineType: null,
      fileName: null,
      mimeType: null,
      fileSize: null,
      duration: null,
      label: '',
    };
  }
  if (media.className === 'MessageMediaPhoto') {
    return {
      kind: 'photo',
      hasMedia: true,
      inlineType: 'image/jpeg',
      fileName: `photo-${msg.id}.jpg`,
      mimeType: 'image/jpeg',
      fileSize: null,
      duration: null,
      label: '📷 Photo',
    };
  }
  if (media.className === 'MessageMediaDocument' && media.document) {
    const doc = media.document;
    const mime: string | null = doc.mimeType ?? null;
    const size: number | null = doc.size != null ? Number(doc.size) : null;
    const attrs: any[] = Array.isArray(doc.attributes) ? doc.attributes : [];
    const fileAttr = attrs.find((a) => a.className === 'DocumentAttributeFilename');
    const audioAttr = attrs.find((a) => a.className === 'DocumentAttributeAudio');
    const videoAttr = attrs.find((a) => a.className === 'DocumentAttributeVideo');
    const stickerAttr = attrs.find((a) => a.className === 'DocumentAttributeSticker');

    const fileName: string | null = fileAttr?.fileName ?? null;
    const duration: number | null =
      audioAttr?.duration != null
        ? Number(audioAttr.duration)
        : videoAttr?.duration != null
          ? Number(videoAttr.duration)
          : null;

    if (stickerAttr) {
      const inline = mime && ['image/webp', 'video/webm'].includes(mime) ? mime : null;
      return { kind: 'sticker', hasMedia: true, inlineType: inline, fileName, mimeType: mime, fileSize: size, duration: null, label: '💟 Sticker' };
    }
    if (audioAttr?.voice) {
      return {
        kind: 'voice',
        hasMedia: true,
        inlineType: 'audio/ogg',
        fileName: fileName ?? `voice-${msg.id}.ogg`,
        mimeType: mime ?? 'audio/ogg',
        fileSize: size,
        duration,
        label: '🎤 Voice message',
      };
    }
    if (audioAttr) {
      const inline = mime && ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/x-m4a'].includes(mime) ? mime : null;
      return { kind: 'audio', hasMedia: true, inlineType: inline, fileName, mimeType: mime, fileSize: size, duration, label: '🎵 Audio' };
    }
    if (videoAttr) {
      const inline = mime && ['video/mp4', 'video/webm'].includes(mime) ? mime : null;
      return { kind: 'video', hasMedia: true, inlineType: inline, fileName, mimeType: mime, fileSize: size, duration, label: '🎬 Video' };
    }
    const inlineImg = mime && ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime) ? mime : null;
    return {
      kind: 'document',
      hasMedia: true,
      inlineType: inlineImg,
      fileName: fileName ?? `file-${msg.id}`,
      mimeType: mime,
      fileSize: size,
      duration: null,
      label: fileName ? `📎 ${fileName}` : '📎 File',
    };
  }
  return {
    kind: 'other',
    hasMedia: false,
    inlineType: null,
    fileName: null,
    mimeType: null,
    fileSize: null,
    duration: null,
    label: '📎 Media',
  };
}

function friendlyMtprotoError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/PHONE_NUMBER_INVALID/i.test(raw)) return 'Invalid phone number. Include country code, e.g. +919876543210.';
  if (/PHONE_CODE_INVALID/i.test(raw)) return 'Wrong verification code. Please check Telegram and try again.';
  if (/PHONE_CODE_EXPIRED/i.test(raw)) return 'Verification code expired. Please request a new code.';
  if (/PASSWORD_HASH_INVALID/i.test(raw)) return 'Wrong Telegram 2FA password. Please try again.';
  if (/FLOOD_WAIT_(\d+)/i.test(raw)) {
    const secs = raw.match(/FLOOD_WAIT_(\d+)/i)?.[1] ?? '60';
    return `Telegram rate limit reached. Please wait ${secs} seconds and try again.`;
  }
  if (/API_ID_INVALID/i.test(raw)) return 'Invalid Telegram API ID or API Hash. Ask Super Admin to check Settings.';
  if (/AUTH_KEY_UNREGISTERED|SESSION_REVOKED|USER_DEACTIVATED/i.test(raw)) {
    return 'Telegram session expired or was logged out. Please reconnect.';
  }
  return raw;
}

export async function getTelegramAppCredentials(db: Db, config: Config): Promise<TelegramAppCredentials | null> {
  const rows = await db.query<{ key: string; value: string }>(
    `SELECT key, value FROM app_settings WHERE key IN ('tg_api_id', 'tg_api_hash')`,
  );
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const dbApiId = Number(map.get('tg_api_id') ?? 0);
  const dbApiHashEnc = map.get('tg_api_hash');
  if (Number.isInteger(dbApiId) && dbApiId > 0 && dbApiHashEnc) {
    try {
      const apiHash = decryptToken(dbApiHashEnc, config.encryptionSecret);
      if (apiHash) return { apiId: dbApiId, apiHash, source: 'database' };
    } catch {
      // Fall through to env if decryption fails.
    }
  }
  if (config.TG_API_ID > 0 && config.TG_API_HASH) {
    return { apiId: config.TG_API_ID, apiHash: config.TG_API_HASH, source: 'env' };
  }
  return null;
}

export async function saveTelegramAppCredentials(
  db: Db,
  config: Config,
  adminId: number,
  apiId: number,
  apiHash: string,
) {
  const encHash = encryptToken(apiHash.trim(), config.encryptionSecret);
  await db.tx(async (q) => {
    await q.query(
      `INSERT INTO app_settings (key, value, updated_by_admin_id, updated_at)
       VALUES ('tg_api_id', $1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by_admin_id = EXCLUDED.updated_by_admin_id, updated_at = now()`,
      [String(apiId), adminId],
    );
    await q.query(
      `INSERT INTO app_settings (key, value, updated_by_admin_id, updated_at)
       VALUES ('tg_api_hash', $1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by_admin_id = EXCLUDED.updated_by_admin_id, updated_at = now()`,
      [encHash, adminId],
    );
  });
}

export function createTelegramUserManager(db: Db, config: Config) {
  const active = new Map<number, ActiveClient>();
  const pendingLogins = new Map<string, PendingLogin>();
  /** Tracks messages recently sent from our Portal so the real-time listener doesn't double-archive/delete them. */
  const recentlySentKeys = new Set<string>();
  /** Short-lived in-memory cache of Telegram profile thumbnails (null = no photo). */
  const avatarCache = new Map<string, { data: Buffer | null; expiresAt: number }>();
  let sweepTimer: NodeJS.Timeout | undefined;

  function markRecentlySent(adminId: number, peerId: string, msgId: number) {
    const k = `${adminId}:${peerId}:${msgId}`;
    recentlySentKeys.add(k);
    setTimeout(() => recentlySentKeys.delete(k), 30_000);
  }

  async function cleanupPending(loginId: string, disconnectClient = true) {
    const p = pendingLogins.get(loginId);
    if (!p) return;
    pendingLogins.delete(loginId);
    if (disconnectClient) {
      await p.client.disconnect().catch(() => {});
    }
  }

  async function hasActivePortalOnly(adminId: number): Promise<boolean> {
    const row = await db.one<{ keep: boolean }>(
      `SELECT (
         COALESCE((SELECT auto_portal_only FROM admin_telegram_sessions WHERE admin_id = $1 AND status = 'connected'), false)
         OR EXISTS (SELECT 1 FROM admin_telegram_portal_chats WHERE admin_id = $1 AND portal_only = true)
       ) AS keep`,
      [adminId],
    );
    return Boolean(row?.keep);
  }

  async function isPeerPortalOnly(adminId: number, peerId: string): Promise<boolean> {
    if (!isHideablePeerId(peerId)) return false;
    const chatRow = await db.one<{ portal_only: boolean }>(
      'SELECT portal_only FROM admin_telegram_portal_chats WHERE admin_id = $1 AND peer_id = $2',
      [adminId, peerId],
    );
    if (chatRow) return Boolean(chatRow.portal_only);
    const sess = await db.one<{ auto_portal_only: boolean }>(
      'SELECT auto_portal_only FROM admin_telegram_sessions WHERE admin_id = $1',
      [adminId],
    );
    return Boolean(sess?.auto_portal_only);
  }

  /**
   * Hides a chat/messages on the Admin's own Telegram app:
   * - Always mutes forever & moves to Telegram's Archived folder (folderId: 1) so it stays out of main Chats & silent.
   * - For Private 1-on-1 chats (`deleteForMe: true`): deletes messages ONLY for our side (`revoke: false`) so the other person still sees everything normally.
   * - For Groups/Channels (`deleteForMe: false`): marks read on Telegram & keeps archived/muted without deleting messages for other members.
   */
  async function hideOnTelegramForMe(
    client: TelegramClient,
    inputPeer: any,
    messageIds: number[],
    opts: { muteAndArchive?: boolean; deleteForMe?: boolean; markRead?: boolean } = {},
  ) {
    if (opts.muteAndArchive) {
      await client
        .invoke(
          new TgApi.account.UpdateNotifySettings({
            peer: new TgApi.InputNotifyPeer({ peer: inputPeer }),
            settings: new TgApi.InputPeerNotifySettings({ muteUntil: 2147483647, silent: true }),
          }),
        )
        .catch(() => {});
      await client
        .invoke(
          new TgApi.folders.EditPeerFolders({
            folderPeers: [new TgApi.InputFolderPeer({ peer: inputPeer, folderId: 1 })],
          }),
        )
        .catch(() => {});
    }
    if (opts.markRead) {
      await client.markAsRead(inputPeer).catch(() => {});
    }
    if (opts.deleteForMe) {
      const cleanIds = [...new Set(messageIds.filter((id) => Number.isInteger(id) && id > 0))];
      for (let i = 0; i < cleanIds.length; i += 100) {
        const batch = cleanIds.slice(i, i + 100);
        await client.deleteMessages(inputPeer, batch, { revoke: false }).catch(() => {});
      }
    }
  }

  async function restoreOnTelegram(client: TelegramClient, inputPeer: any) {
    await client
      .invoke(
        new TgApi.account.UpdateNotifySettings({
          peer: new TgApi.InputNotifyPeer({ peer: inputPeer }),
          settings: new TgApi.InputPeerNotifySettings({ muteUntil: 0, silent: false }),
        }),
      )
      .catch(() => {});
    await client
      .invoke(
        new TgApi.folders.EditPeerFolders({
          folderPeers: [new TgApi.InputFolderPeer({ peer: inputPeer, folderId: 0 })],
        }),
      )
      .catch(() => {});
  }

  async function archiveMessageRow(
    adminId: number,
    peerInfo: {
      peerId: string;
      peerType?: TgDialogItem['type'];
      accessHash?: string | null;
      title: string;
      username?: string | null;
      portalOnly: boolean;
    },
    msgData: {
      tgMessageId: number;
      isOut: boolean;
      senderName: string | null;
      text: string;
      kind: TgMessageItem['kind'];
      hasMedia: boolean;
      inlineType: string | null;
      fileName: string | null;
      mimeType: string | null;
      fileSize: number | null;
      duration: number | null;
      replyToId: number | null;
      edited: boolean;
      mediaData: Buffer | null;
      sentAt: Date;
      snippet: string;
      incrementUnread?: boolean;
    },
  ) {
    const resolvedType: TgDialogItem['type'] =
      peerInfo.peerType ?? (isPrivateUserPeerId(peerInfo.peerId) ? 'user' : 'group');
    await db.tx(async (q) => {
      await q.query(
        `INSERT INTO admin_telegram_portal_chats
           (admin_id, peer_id, access_hash, peer_type, title, username, portal_only, last_message_text, last_message_out, last_message_at, unread_count, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
         ON CONFLICT (admin_id, peer_id) DO UPDATE SET
           access_hash = COALESCE(EXCLUDED.access_hash, admin_telegram_portal_chats.access_hash),
           peer_type = COALESCE(NULLIF(EXCLUDED.peer_type, ''), admin_telegram_portal_chats.peer_type),
           title = COALESCE(NULLIF(EXCLUDED.title, ''), admin_telegram_portal_chats.title),
           username = COALESCE(EXCLUDED.username, admin_telegram_portal_chats.username),
           portal_only = EXCLUDED.portal_only,
           last_message_text = CASE
             WHEN admin_telegram_portal_chats.last_message_at IS NULL OR EXCLUDED.last_message_at >= admin_telegram_portal_chats.last_message_at
             THEN EXCLUDED.last_message_text
             ELSE admin_telegram_portal_chats.last_message_text
           END,
           last_message_out = CASE
             WHEN admin_telegram_portal_chats.last_message_at IS NULL OR EXCLUDED.last_message_at >= admin_telegram_portal_chats.last_message_at
             THEN EXCLUDED.last_message_out
             ELSE admin_telegram_portal_chats.last_message_out
           END,
           last_message_at = GREATEST(COALESCE(admin_telegram_portal_chats.last_message_at, EXCLUDED.last_message_at), EXCLUDED.last_message_at),
           unread_count = CASE
             WHEN $12::boolean THEN admin_telegram_portal_chats.unread_count + 1
             ELSE admin_telegram_portal_chats.unread_count
           END,
           updated_at = now()`,
        [
          adminId,
          peerInfo.peerId,
          peerInfo.accessHash ?? null,
          resolvedType,
          peerInfo.title,
          peerInfo.username ?? null,
          peerInfo.portalOnly,
          msgData.snippet.slice(0, 160),
          msgData.isOut,
          msgData.sentAt,
          msgData.incrementUnread ? 1 : 0,
          Boolean(msgData.incrementUnread),
        ],
      );

      await q.query(
        `INSERT INTO admin_telegram_messages
           (admin_id, peer_id, tg_message_id, is_out, sender_name, text, kind, has_media, inline_type, file_name, mime_type, file_size, duration, reply_to_id, edited, media_data, sent_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         ON CONFLICT (admin_id, peer_id, tg_message_id) DO NOTHING`,
        [
          adminId,
          peerInfo.peerId,
          msgData.tgMessageId,
          msgData.isOut,
          msgData.senderName,
          msgData.text,
          msgData.kind,
          msgData.hasMedia,
          msgData.inlineType,
          msgData.fileName,
          msgData.mimeType,
          msgData.fileSize,
          msgData.duration,
          msgData.replyToId,
          msgData.edited,
          msgData.mediaData,
          msgData.sentAt,
        ],
      );
    });
  }

  function attachRealtimeListener(adminId: number, entry: ActiveClient) {
    if (entry.listenerAttached) return;
    entry.listenerAttached = true;

    entry.client.addEventHandler(async (event: NewMessageEvent) => {
      try {
        const msg: any = event.message;
        if (!msg || !msg.id) return;

        const chatIdRaw = event.chatId ?? msg.peerId?.userId ?? msg.peerId?.chatId ?? msg.peerId?.channelId;
        if (chatIdRaw == null) return;
        const peerId = String(chatIdRaw);
        if (!isHideablePeerId(peerId)) return;
        if (entry.tgSelfId && peerId === entry.tgSelfId) return; // Never hide Saved Messages
        if (recentlySentKeys.has(`${adminId}:${peerId}:${msg.id}`)) return;

        if (!(await isPeerPortalOnly(adminId, peerId))) return;

        const isPrivate = Boolean(event.isPrivate) && isPrivateUserPeerId(peerId);
        const chatEntity: any = await msg.getChat().catch(() => null);
        const senderEntity: any = !isPrivate && !msg.out ? await msg.getSender().catch(() => null) : null;
        const peerType: TgDialogItem['type'] = isPrivate
          ? 'user'
          : chatEntity?.className === 'Channel' && chatEntity?.broadcast
            ? 'channel'
            : 'group';
        const title =
          chatEntity?.title ??
          ([chatEntity?.firstName, chatEntity?.lastName].filter(Boolean).join(' ') || chatEntity?.username || 'Chat');
        const senderName = !msg.out
          ? isPrivate
            ? String(title)
            : senderEntity
              ? String(senderEntity.title ?? ([senderEntity.firstName, senderEntity.lastName].filter(Boolean).join(' ') || senderEntity.username || ''))
              : null
          : null;
        const username = chatEntity?.username ? String(chatEntity.username) : null;
        const accessHash = chatEntity?.accessHash != null ? String(chatEntity.accessHash) : null;

        const mediaInfo = describeGramJsMedia(msg);
        let mediaData: Buffer | null = null;
        if (mediaInfo.hasMedia && (!mediaInfo.fileSize || mediaInfo.fileSize <= MAX_MEDIA_DOWNLOAD_BYTES)) {
          const downloaded = await entry.client.downloadMedia(msg, {}).catch(() => null);
          if (downloaded && Buffer.isBuffer(downloaded)) mediaData = downloaded;
        }

        const text = typeof msg.message === 'string' ? msg.message : '';
        const snippet = text.trim() || mediaInfo.label || 'Message';
        const sentAt = msg.date ? new Date(Number(msg.date) * 1000) : new Date();

        await archiveMessageRow(
          adminId,
          { peerId, peerType, accessHash, title: String(title), username, portalOnly: true },
          {
            tgMessageId: Number(msg.id),
            isOut: Boolean(msg.out),
            senderName,
            text,
            kind: mediaInfo.kind,
            hasMedia: mediaInfo.hasMedia,
            inlineType: mediaInfo.inlineType,
            fileName: mediaInfo.fileName,
            mimeType: mediaInfo.mimeType,
            fileSize: mediaInfo.fileSize ?? (mediaData ? mediaData.length : null),
            duration: mediaInfo.duration,
            replyToId: msg.replyTo?.replyToMsgId ? Number(msg.replyTo.replyToMsgId) : null,
            edited: Boolean(msg.editDate),
            mediaData,
            sentAt,
            snippet,
            incrementUnread: !msg.out,
          },
        );

        const inputPeer =
          (await entry.client.getInputEntity(msg.peerId).catch(() => null)) ??
          (await resolveEntity(adminId, entry, peerId).catch(() => null));
        if (inputPeer) {
          await hideOnTelegramForMe(entry.client, inputPeer, isPrivate ? [Number(msg.id)] : [], {
            muteAndArchive: true,
            deleteForMe: isPrivate,
            markRead: !isPrivate,
          });
        }
      } catch (err) {
        console.error(`[TelegramClient #${adminId}] Portal-Only handler error:`, friendlyMtprotoError(err));
      }
    }, new NewMessage({}));
  }

  async function sweepIdle() {
    const now = Date.now();
    for (const [loginId, p] of pendingLogins.entries()) {
      if (now >= p.expiresAt) {
        await cleanupPending(loginId, true);
      }
    }
    for (const [adminId, entry] of active.entries()) {
      if (now - entry.lastUsedAt >= IDLE_DISCONNECT_MS) {
        // Keep background MTProto connection alive 24/7 for accounts using Portal-Only stealth mode!
        if (await hasActivePortalOnly(adminId).catch(() => false)) {
          entry.lastUsedAt = now;
          continue;
        }
        active.delete(adminId);
        await entry.client.disconnect().catch(() => {});
      }
    }
  }

  async function requireCredentials(): Promise<TelegramAppCredentials> {
    const creds = await getTelegramAppCredentials(db, config);
    if (!creds) {
      throw new ApiError(
        503,
        'Telegram Client API (API ID & API Hash) is not configured yet. Ask a Super Admin to set it in Settings.',
      );
    }
    return creds;
  }

  async function finalizeLogin(adminId: number, client: TelegramClient): Promise<TelegramAccountStatus> {
    const me = (await client.getMe()) as TgApi.User;
    if (!me || !me.id) {
      await client.disconnect().catch(() => {});
      throw new ApiError(502, 'Could not read Telegram profile after login');
    }

    const adminRow = await db.one<{
      id: number;
      username: string;
      role: string;
      telegram_id: number | null;
      telegram_username: string | null;
    }>(
      'SELECT id, username, role, telegram_id, telegram_username FROM admins WHERE id = $1 AND deleted_at IS NULL',
      [adminId],
    );
    if (!adminRow) {
      await client.disconnect().catch(() => {});
      throw new ApiError(404, 'Portal account not found');
    }

    const tgUserId = Number(me.id);
    const tgUsername = me.username ?? null;

    // Enforce identity match when Manager / Super Admin assigned a specific Telegram ID or @username.
    if (adminRow.telegram_id != null && Number(adminRow.telegram_id) !== tgUserId) {
      await client.invoke(new TgApi.auth.LogOut()).catch(() => {});
      await client.disconnect().catch(() => {});
      throw new ApiError(
        403,
        `Connected Telegram account (ID ${tgUserId}) does not match the Telegram User ID (${adminRow.telegram_id}) assigned to your account.`,
      );
    }
    if (
      adminRow.telegram_username &&
      (!tgUsername || tgUsername.toLowerCase() !== adminRow.telegram_username.toLowerCase())
    ) {
      await client.invoke(new TgApi.auth.LogOut()).catch(() => {});
      await client.disconnect().catch(() => {});
      throw new ApiError(
        403,
        `Connected Telegram account (${tgUsername ? `@${tgUsername}` : `ID ${tgUserId}`}) does not match the @${adminRow.telegram_username} assigned to your account.`,
      );
    }

    const sessionStr = String(client.session.save() ?? '');
    if (!sessionStr) {
      await client.disconnect().catch(() => {});
      throw new ApiError(502, 'Telegram did not return a reusable session');
    }

    const enc = encryptToken(sessionStr, config.encryptionSecret);
    await db.tx(async (q) => {
      await q.query(
        `INSERT INTO admin_telegram_sessions
           (admin_id, session_enc, tg_user_id, tg_username, tg_first_name, tg_last_name, tg_phone, status, last_error, connected_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'connected', NULL, now(), now())
         ON CONFLICT (admin_id) DO UPDATE SET
           session_enc = EXCLUDED.session_enc,
           tg_user_id = EXCLUDED.tg_user_id,
           tg_username = EXCLUDED.tg_username,
           tg_first_name = EXCLUDED.tg_first_name,
           tg_last_name = EXCLUDED.tg_last_name,
           tg_phone = EXCLUDED.tg_phone,
           status = 'connected',
           last_error = NULL,
           connected_at = now(),
           updated_at = now()`,
        [adminId, enc, tgUserId, tgUsername, me.firstName ?? null, me.lastName ?? null, me.phone ?? null],
      );
      if (adminRow.telegram_id == null) {
        await q.query('UPDATE admins SET telegram_id = $2 WHERE id = $1', [adminId, tgUserId]);
      }
    });

    const prev = active.get(adminId);
    if (prev && prev.client !== client) {
      await prev.client.disconnect().catch(() => {});
    }
    const entry: ActiveClient = {
      client,
      lastUsedAt: Date.now(),
      dialogsPrimed: false,
      listenerAttached: false,
      tgSelfId: String(tgUserId),
    };
    attachRealtimeListener(adminId, entry);
    active.set(adminId, entry);

    return (await getAccountStatus(adminId))!;
  }

  async function getAccountStatus(adminId: number): Promise<TelegramAccountStatus | null> {
    const row = await db.one<{
      id: number;
      username: string;
      role: string;
      telegram_id: number | null;
      telegram_username: string | null;
      session_status: string | null;
      auto_portal_only: boolean | null;
      tg_user_id: number | null;
      tg_username: string | null;
      tg_first_name: string | null;
      tg_last_name: string | null;
      tg_phone: string | null;
      last_error: string | null;
      connected_at: Date | null;
    }>(
      `SELECT a.id, a.username, a.role, a.telegram_id, a.telegram_username,
              s.status AS session_status, s.auto_portal_only, s.tg_user_id, s.tg_username, s.tg_first_name, s.tg_last_name,
              s.tg_phone, s.last_error, s.connected_at
       FROM admins a
       LEFT JOIN admin_telegram_sessions s ON s.admin_id = a.id
       WHERE a.id = $1 AND a.deleted_at IS NULL`,
      [adminId],
    );
    if (!row) return null;
    const status = (row.session_status as 'connected' | 'disconnected' | null) ?? 'not_linked';
    return {
      adminId: row.id,
      username: row.username,
      role: row.role,
      assignedTelegramId: row.telegram_id != null ? Number(row.telegram_id) : null,
      assignedTelegramUsername: row.telegram_username,
      connected: status === 'connected',
      autoPortalOnly: Boolean(row.auto_portal_only),
      status,
      tgUserId: row.tg_user_id != null ? Number(row.tg_user_id) : null,
      tgUsername: row.tg_username,
      tgFirstName: row.tg_first_name,
      tgLastName: row.tg_last_name,
      tgPhone: row.tg_phone,
      lastError: row.last_error,
      connectedAt: row.connected_at ? row.connected_at.toISOString() : null,
    };
  }

  async function getActiveClient(adminId: number): Promise<ActiveClient> {
    const existing = active.get(adminId);
    if (existing) {
      if (!existing.client.connected) {
        await existing.client.connect();
      }
      existing.lastUsedAt = Date.now();
      attachRealtimeListener(adminId, existing);
      return existing;
    }

    const creds = await requireCredentials();
    const row = await db.one<{ session_enc: string; status: string; tg_user_id: number | null }>(
      'SELECT session_enc, status, tg_user_id FROM admin_telegram_sessions WHERE admin_id = $1',
      [adminId],
    );
    if (!row || row.status !== 'connected') {
      throw new ApiError(409, 'Telegram account is not connected yet');
    }

    const sessionStr = decryptToken(row.session_enc, config.encryptionSecret);
    const client = new TelegramClient(new StringSession(sessionStr), creds.apiId, creds.apiHash, {
      connectionRetries: 3,
      baseLogger: makeSilentLogger(),
    });

    try {
      await client.connect();
      const authorized = await client.checkAuthorization();
      if (!authorized) {
        await client.disconnect().catch(() => {});
        await db.query(
          `UPDATE admin_telegram_sessions SET status = 'disconnected', last_error = 'Session expired or logged out from Telegram', updated_at = now() WHERE admin_id = $1`,
          [adminId],
        );
        throw new ApiError(409, 'Telegram session expired or was logged out. Please reconnect.');
      }
    } catch (err) {
      await client.disconnect().catch(() => {});
      if (err instanceof ApiError) throw err;
      const msg = friendlyMtprotoError(err);
      if (/expired|logged out/i.test(msg)) {
        await db.query(
          `UPDATE admin_telegram_sessions SET status = 'disconnected', last_error = $2, updated_at = now() WHERE admin_id = $1`,
          [adminId, msg],
        );
        throw new ApiError(409, msg);
      }
      throw new ApiError(502, `Could not connect to Telegram: ${msg}`);
    }

    const entry: ActiveClient = {
      client,
      lastUsedAt: Date.now(),
      dialogsPrimed: false,
      listenerAttached: false,
      tgSelfId: row.tg_user_id != null ? String(row.tg_user_id) : null,
    };
    attachRealtimeListener(adminId, entry);
    active.set(adminId, entry);
    return entry;
  }

  async function resolveEntity(adminId: number, entry: ActiveClient, peerId: string) {
    const clean = peerId.trim();
    // 1. Check saved access_hash in admin_telegram_portal_chats first (works even after chat is archived/cleared on Telegram!).
    if (/^-?\d+$/.test(clean)) {
      const saved = await db.one<{ access_hash: string | null; username: string | null; peer_type: string }>(
        'SELECT access_hash, username, peer_type FROM admin_telegram_portal_chats WHERE admin_id = $1 AND peer_id = $2',
        [adminId, clean],
      );
      if (saved) {
        if (/^\d+$/.test(clean) && saved.access_hash && /^-?\d+$/.test(saved.access_hash)) {
          return new TgApi.InputPeerUser({ userId: bigInt(clean), accessHash: bigInt(saved.access_hash) });
        }
        if (clean.startsWith('-100') && saved.access_hash && /^-?\d+$/.test(saved.access_hash)) {
          return new TgApi.InputPeerChannel({ channelId: bigInt(clean.slice(4)), accessHash: bigInt(saved.access_hash) });
        }
        if (clean.startsWith('-') && !clean.startsWith('-100')) {
          return new TgApi.InputPeerChat({ chatId: bigInt(clean.slice(1)) });
        }
        if (saved.username) {
          const byUser = await entry.client.getInputEntity(saved.username).catch(() => null);
          if (byUser) return byUser;
        }
      }
    }

    const tryResolve = async () => {
      try {
        return await entry.client.getInputEntity(clean);
      } catch {
        if (/^-?\d+$/.test(clean)) {
          return await entry.client.getInputEntity(bigInt(clean) as any);
        }
        throw new Error('Could not find that Telegram chat');
      }
    };
    try {
      return await tryResolve();
    } catch {
      if (!entry.dialogsPrimed) {
        await entry.client.getDialogs({ limit: 100 });
        entry.dialogsPrimed = true;
        return await tryResolve();
      }
      throw new ApiError(404, 'Telegram chat not found. Refresh the chat list and try again.');
    }
  }

  async function handleClientError(adminId: number, err: unknown): Promise<never> {
    if (err instanceof ApiError) throw err;
    const msg = friendlyMtprotoError(err);
    if (/expired|logged out/i.test(msg)) {
      const entry = active.get(adminId);
      active.delete(adminId);
      await entry?.client.disconnect().catch(() => {});
      await db.query(
        `UPDATE admin_telegram_sessions SET status = 'disconnected', last_error = $2, updated_at = now() WHERE admin_id = $1`,
        [adminId, msg],
      );
      throw new ApiError(409, msg);
    }
    throw new ApiError(502, msg);
  }

  async function bootPortalOnlyClients() {
    try {
      const creds = await getTelegramAppCredentials(db, config);
      if (!creds) return;
      const rows = await db.query<{ admin_id: number }>(
        `SELECT s.admin_id FROM admin_telegram_sessions s
         WHERE s.status = 'connected'
           AND (s.auto_portal_only = true OR EXISTS (
             SELECT 1 FROM admin_telegram_portal_chats pc WHERE pc.admin_id = s.admin_id AND pc.portal_only = true
           ))`,
      );
      for (const r of rows) {
        await getActiveClient(r.admin_id).catch((err) => {
          console.error(`[TelegramClient #${r.admin_id}] Auto-start skipped:`, friendlyMtprotoError(err));
        });
      }
    } catch {
      // Non-fatal on boot
    }
  }

  return {
    start() {
      sweepTimer = setInterval(() => void sweepIdle(), 60_000);
      void bootPortalOnlyClients();
    },
    async stop() {
      clearInterval(sweepTimer);
      for (const loginId of [...pendingLogins.keys()]) {
        await cleanupPending(loginId, true);
      }
      for (const [adminId, entry] of active.entries()) {
        active.delete(adminId);
        await entry.client.disconnect().catch(() => {});
      }
    },

    getAccountStatus,

    async setAutoPortalOnly(adminId: number, enabled: boolean) {
      const row = await db.one<{ status: string }>(
        'SELECT status FROM admin_telegram_sessions WHERE admin_id = $1',
        [adminId],
      );
      if (!row || row.status !== 'connected') {
        throw new ApiError(409, 'Connect the Telegram account first');
      }
      await db.query(
        'UPDATE admin_telegram_sessions SET auto_portal_only = $2, updated_at = now() WHERE admin_id = $1',
        [adminId, enabled],
      );
      if (enabled) {
        // Ensure real-time MTProto listener is running immediately.
        await getActiveClient(adminId).catch(() => {});
      }
      return (await getAccountStatus(adminId))!;
    },

    async setChatPortalOnly(adminId: number, peerId: string, enabled: boolean) {
      const cleanPeer = peerId.trim();
      if (!isHideablePeerId(cleanPeer)) {
        throw new ApiError(
          400,
          cleanPeer === TELEGRAM_SERVICE_USER_ID
            ? 'Official Telegram service notifications cannot be hidden.'
            : 'Invalid Telegram chat ID.',
        );
      }

      const entry = await getActiveClient(adminId);
      try {
        const inputPeer = await resolveEntity(adminId, entry, cleanPeer);
        const fullEntity: any = await entry.client.getEntity(inputPeer).catch(() => null);
        const isPrivate = isPrivateUserPeerId(cleanPeer) || fullEntity?.className === 'User';
        const peerType: TgDialogItem['type'] = isPrivate
          ? 'user'
          : fullEntity?.className === 'Channel' && fullEntity?.broadcast
            ? 'channel'
            : 'group';
        const title =
          fullEntity?.title ??
          ([fullEntity?.firstName, fullEntity?.lastName].filter(Boolean).join(' ') || fullEntity?.username || 'Chat');
        const username = fullEntity?.username ? String(fullEntity.username) : null;
        const accessHash =
          fullEntity?.accessHash != null
            ? String(fullEntity.accessHash)
            : (inputPeer as any)?.accessHash != null
              ? String((inputPeer as any).accessHash)
              : null;

        if (!enabled) {
          await db.query(
            `UPDATE admin_telegram_portal_chats SET portal_only = false, updated_at = now() WHERE admin_id = $1 AND peer_id = $2`,
            [adminId, cleanPeer],
          );
          await restoreOnTelegram(entry.client, inputPeer);
          return { portalOnly: false, peerType, archivedCount: 0, hiddenOnTelegram: 0 };
        }

        // Archive existing recent messages (including media up to 15 MB) BEFORE muting/archiving/hiding on Telegram!
        const existingMsgs = await entry.client.getMessages(inputPeer, { limit: isPrivate ? 100 : 60 });
        const ordered = [...existingMsgs].reverse();
        const idsToHide: number[] = [];

        if (ordered.length === 0) {
          await db.query(
            `INSERT INTO admin_telegram_portal_chats (admin_id, peer_id, access_hash, peer_type, title, username, portal_only, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, true, now())
             ON CONFLICT (admin_id, peer_id) DO UPDATE SET
               access_hash = COALESCE(EXCLUDED.access_hash, admin_telegram_portal_chats.access_hash),
               peer_type = EXCLUDED.peer_type,
               title = COALESCE(NULLIF(EXCLUDED.title, ''), admin_telegram_portal_chats.title),
               username = COALESCE(EXCLUDED.username, admin_telegram_portal_chats.username),
               portal_only = true,
               updated_at = now()`,
            [adminId, cleanPeer, accessHash, peerType, String(title), username],
          );
        }

        for (const m of ordered as any[]) {
          if (!m || !m.id) continue;
          const mediaInfo = describeGramJsMedia(m);
          let mediaData: Buffer | null = null;
          if (mediaInfo.hasMedia && (!mediaInfo.fileSize || mediaInfo.fileSize <= MAX_MEDIA_DOWNLOAD_BYTES)) {
            const existingRow = await db.one<{ has_bytes: boolean }>(
              'SELECT media_data IS NOT NULL AS has_bytes FROM admin_telegram_messages WHERE admin_id = $1 AND peer_id = $2 AND tg_message_id = $3',
              [adminId, cleanPeer, Number(m.id)],
            );
            if (!existingRow?.has_bytes) {
              const dl = await entry.client.downloadMedia(m, {}).catch(() => null);
              if (dl && Buffer.isBuffer(dl)) mediaData = dl;
            }
          }
          const sender = m.sender;
          const senderName = !m.out
            ? isPrivate
              ? String(title)
              : sender
                ? String(sender.title ?? ([sender.firstName, sender.lastName].filter(Boolean).join(' ') || sender.username || ''))
                : null
            : null;
          const text = typeof m.message === 'string' ? m.message : '';
          const snippet = text.trim() || mediaInfo.label || 'Message';
          const sentAt = m.date ? new Date(Number(m.date) * 1000) : new Date();

          await archiveMessageRow(
            adminId,
            { peerId: cleanPeer, peerType, accessHash, title: String(title), username, portalOnly: true },
            {
              tgMessageId: Number(m.id),
              isOut: Boolean(m.out),
              senderName,
              text,
              kind: mediaInfo.kind,
              hasMedia: mediaInfo.hasMedia,
              inlineType: mediaInfo.inlineType,
              fileName: mediaInfo.fileName,
              mimeType: mediaInfo.mimeType,
              fileSize: mediaInfo.fileSize ?? (mediaData ? mediaData.length : null),
              duration: mediaInfo.duration,
              replyToId: m.replyTo?.replyToMsgId ? Number(m.replyTo.replyToMsgId) : null,
              edited: Boolean(m.editDate),
              mediaData,
              sentAt,
              snippet,
              incrementUnread: false,
            },
          );
          if (isPrivate) idsToHide.push(Number(m.id));
        }

        // Mute & archive on Telegram for ALL chat types; delete messages for-me-only (`revoke: false`) on Private chats,
        // and mark read on Telegram for Groups/Channels so they stay silent & tucked in Telegram's Archived folder!
        await hideOnTelegramForMe(entry.client, inputPeer, idsToHide, {
          muteAndArchive: true,
          deleteForMe: isPrivate,
          markRead: !isPrivate,
        });
        return { portalOnly: true, peerType, archivedCount: ordered.length, hiddenOnTelegram: idsToHide.length };
      } catch (err) {
        return handleClientError(adminId, err);
      }
    },

    async startQrLogin(adminId: number) {
      const creds = await requireCredentials();
      for (const [lid, p] of pendingLogins.entries()) {
        if (p.adminId === adminId) await cleanupPending(lid, true);
      }
      const client = new TelegramClient(new StringSession(''), creds.apiId, creds.apiHash, {
        connectionRetries: 3,
        baseLogger: makeSilentLogger(),
      });
      try {
        await client.connect();
        const res = await client.invoke(
          new TgApi.auth.ExportLoginToken({
            apiId: creds.apiId,
            apiHash: creds.apiHash,
            exceptIds: [],
          }),
        );
        if (res.className !== 'auth.LoginToken') {
          await client.disconnect().catch(() => {});
          throw new ApiError(502, 'Telegram did not issue a QR login token. Please try again.');
        }
        const tokenB64 = Buffer.from(res.token).toString('base64url');
        const qrDataUrl = await QRCode.toDataURL(`tg://login?token=${tokenB64}`, {
          width: 280,
          margin: 2,
          color: { dark: '#0f172a', light: '#ffffff' },
        });
        const loginId = randomBytes(16).toString('hex');
        pendingLogins.set(loginId, {
          adminId,
          mode: 'qr',
          client,
          apiId: creds.apiId,
          apiHash: creds.apiHash,
          needsPassword: false,
          expiresAt: Date.now() + LOGIN_TTL_MS,
        });
        return {
          loginId,
          qrDataUrl,
          expiresAt: new Date(res.expires * 1000).toISOString(),
        };
      } catch (err) {
        await client.disconnect().catch(() => {});
        if (err instanceof ApiError) throw err;
        throw new ApiError(502, friendlyMtprotoError(err));
      }
    },

    async pollQrLogin(adminId: number, loginId: string) {
      const pending = pendingLogins.get(loginId);
      if (!pending || pending.adminId !== adminId || pending.mode !== 'qr') {
        throw new ApiError(410, 'QR login session expired. Click Generate QR code to start again.');
      }
      if (pending.needsPassword) {
        return { status: 'password_required' as const };
      }
      try {
        let res: TgApi.auth.TypeLoginToken = await pending.client.invoke(
          new TgApi.auth.ExportLoginToken({
            apiId: pending.apiId,
            apiHash: pending.apiHash,
            exceptIds: [],
          }),
        );
        if (res.className === 'auth.LoginTokenMigrateTo') {
          await (pending.client as any)._switchDC(res.dcId);
          res = await pending.client.invoke(new TgApi.auth.ImportLoginToken({ token: res.token }));
        }
        if (res.className === 'auth.LoginTokenSuccess') {
          pendingLogins.delete(loginId);
          const account = await finalizeLogin(adminId, pending.client);
          return { status: 'connected' as const, account };
        }
        if (res.className === 'auth.LoginToken') {
          const tokenB64 = Buffer.from(res.token).toString('base64url');
          const qrDataUrl = await QRCode.toDataURL(`tg://login?token=${tokenB64}`, {
            width: 280,
            margin: 2,
            color: { dark: '#0f172a', light: '#ffffff' },
          });
          return {
            status: 'pending' as const,
            qrDataUrl,
            expiresAt: new Date(res.expires * 1000).toISOString(),
          };
        }
        return { status: 'pending' as const };
      } catch (err: any) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/SESSION_PASSWORD_NEEDED/i.test(msg)) {
          pending.needsPassword = true;
          return { status: 'password_required' as const };
        }
        if (err instanceof ApiError) throw err;
        await cleanupPending(loginId, true);
        throw new ApiError(502, friendlyMtprotoError(err));
      }
    },

    async startPhoneLogin(adminId: number, phoneNumber: string) {
      const creds = await requireCredentials();
      const cleaned = phoneNumber.replace(/[\s()-]+/g, '');
      if (!/^\+?\d{7,18}$/.test(cleaned)) {
        throw new ApiError(400, 'Enter a valid phone number with country code, e.g. +919876543210');
      }
      for (const [lid, p] of pendingLogins.entries()) {
        if (p.adminId === adminId) await cleanupPending(lid, true);
      }
      const client = new TelegramClient(new StringSession(''), creds.apiId, creds.apiHash, {
        connectionRetries: 3,
        baseLogger: makeSilentLogger(),
      });
      try {
        await client.connect();
        const sent = await client.invoke(
          new TgApi.auth.SendCode({
            phoneNumber: cleaned,
            apiId: creds.apiId,
            apiHash: creds.apiHash,
            settings: new TgApi.CodeSettings({}),
          }),
        );
        const phoneCodeHash = (sent as any).phoneCodeHash;
        if (!phoneCodeHash) {
          await client.disconnect().catch(() => {});
          throw new ApiError(502, 'Telegram did not send a login code. Please try again.');
        }
        const loginId = randomBytes(16).toString('hex');
        pendingLogins.set(loginId, {
          adminId,
          mode: 'phone',
          client,
          apiId: creds.apiId,
          apiHash: creds.apiHash,
          phoneNumber: cleaned,
          phoneCodeHash,
          needsPassword: false,
          expiresAt: Date.now() + LOGIN_TTL_MS,
        });
        return { loginId, phoneNumber: cleaned };
      } catch (err) {
        await client.disconnect().catch(() => {});
        if (err instanceof ApiError) throw err;
        throw new ApiError(400, friendlyMtprotoError(err));
      }
    },

    async verifyPhoneCode(adminId: number, loginId: string, code: string) {
      const pending = pendingLogins.get(loginId);
      if (!pending || pending.adminId !== adminId || pending.mode !== 'phone' || !pending.phoneNumber || !pending.phoneCodeHash) {
        throw new ApiError(410, 'Login code session expired. Please request a new code.');
      }
      try {
        await pending.client.invoke(
          new TgApi.auth.SignIn({
            phoneNumber: pending.phoneNumber,
            phoneCodeHash: pending.phoneCodeHash,
            phoneCode: code.trim(),
          }),
        );
        pendingLogins.delete(loginId);
        const account = await finalizeLogin(adminId, pending.client);
        return { status: 'connected' as const, account };
      } catch (err: any) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/SESSION_PASSWORD_NEEDED/i.test(msg)) {
          pending.needsPassword = true;
          return { status: 'password_required' as const };
        }
        if (err instanceof ApiError) throw err;
        throw new ApiError(400, friendlyMtprotoError(err));
      }
    },

    async submitPassword(adminId: number, loginId: string, password: string) {
      const pending = pendingLogins.get(loginId);
      if (!pending || pending.adminId !== adminId || !pending.needsPassword) {
        throw new ApiError(410, '2FA login session expired. Please start login again.');
      }
      try {
        const pwdInfo = await pending.client.invoke(new TgApi.account.GetPassword());
        const srp = await computeCheck(pwdInfo, password);
        await pending.client.invoke(new TgApi.auth.CheckPassword({ password: srp }));
        pendingLogins.delete(loginId);
        const account = await finalizeLogin(adminId, pending.client);
        return { status: 'connected' as const, account };
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError(400, friendlyMtprotoError(err));
      }
    },

    async disconnect(adminId: number): Promise<{ revokedOnTelegram: boolean }> {
      for (const [lid, p] of pendingLogins.entries()) {
        if (p.adminId === adminId) await cleanupPending(lid, true);
      }

      // Clear cached profile thumbnails for this admin so a future login starts fresh.
      const avatarPrefix = `${adminId}:`;
      for (const k of avatarCache.keys()) {
        if (k.startsWith(avatarPrefix)) avatarCache.delete(k);
      }

      const withTimeout = <T>(p: Promise<T>, ms = 6000): Promise<T | null> =>
        Promise.race([p, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

      let revokedOnTelegram = false;
      const entry = active.get(adminId);
      active.delete(adminId);

      if (entry) {
        try {
          if (!entry.client.connected) {
            await withTimeout(entry.client.connect(), 5000);
          }
          const res = await withTimeout(entry.client.invoke(new TgApi.auth.LogOut()), 6000);
          if (res !== null) revokedOnTelegram = true;
        } catch {
          // Session may already be terminated remotely; continue cleaning up locally.
        }
        await withTimeout(entry.client.destroy(), 3000).catch(() => {});
        await withTimeout(entry.client.disconnect(), 3000).catch(() => {});
      } else {
        // Even if the client was idle-disconnected or the server restarted, reconnect briefly to revoke the session on Telegram's servers!
        const saved = await db.one<{ session_enc: string; status: string }>(
          'SELECT session_enc, status FROM admin_telegram_sessions WHERE admin_id = $1',
          [adminId],
        );
        if (saved && saved.status === 'connected' && saved.session_enc) {
          const creds = await getTelegramAppCredentials(db, config).catch(() => null);
          if (creds) {
            let sessionStr = '';
            try {
              sessionStr = decryptToken(saved.session_enc, config.encryptionSecret);
            } catch {
              sessionStr = '';
            }
            if (sessionStr) {
              const tempClient = new TelegramClient(new StringSession(sessionStr), creds.apiId, creds.apiHash, {
                connectionRetries: 1,
                baseLogger: makeSilentLogger(),
              });
              try {
                await withTimeout(tempClient.connect(), 6000);
                if (tempClient.connected) {
                  const res = await withTimeout(tempClient.invoke(new TgApi.auth.LogOut()), 6000);
                  if (res !== null) revokedOnTelegram = true;
                }
              } catch {
                // Non-fatal — still remove local DB session below.
              } finally {
                await withTimeout(tempClient.destroy(), 3000).catch(() => {});
                await withTimeout(tempClient.disconnect(), 3000).catch(() => {});
              }
            }
          }
        }
      }

      await db.query('DELETE FROM admin_telegram_sessions WHERE admin_id = $1', [adminId]);
      return { revokedOnTelegram };
    },

    async listDialogs(
      adminId: number,
      opts: { filter?: 'all' | 'users' | 'groups' | 'channels' | 'unread' | 'portal_only'; search?: string; limit?: number } = {},
    ): Promise<TgDialogItem[]> {
      const entry = await getActiveClient(adminId);
      try {
        const [dialogs, portalChats] = await Promise.all([
          entry.client.getDialogs({ limit: Math.min(opts.limit ?? 80, 120) }),
          db.query<{
            peer_id: string;
            peer_type: string;
            title: string;
            username: string | null;
            portal_only: boolean;
            last_message_text: string;
            last_message_out: boolean;
            last_message_at: Date | null;
            unread_count: number;
          }>(
            `SELECT peer_id, peer_type, title, username, portal_only, last_message_text, last_message_out, last_message_at, unread_count
             FROM admin_telegram_portal_chats
             WHERE admin_id = $1
             ORDER BY last_message_at DESC NULLS LAST`,
            [adminId],
          ),
        ]);
        entry.dialogsPrimed = true;
        entry.lastUsedAt = Date.now();

        const portalMap = new Map(portalChats.map((p) => [p.peer_id, p]));
        const byPeer = new Map<string, TgDialogItem>();

        for (const d of dialogs as any[]) {
          const peerId = formatPeerId(d);
          const type: TgDialogItem['type'] = d.isUser ? 'user' : d.isGroup ? 'group' : 'channel';
          const msg = d.message;
          const mediaInfo = describeGramJsMedia(msg);
          const rawText = typeof msg?.message === 'string' ? msg.message.trim() : '';
          const lastText = rawText || mediaInfo.label || '';
          const liveDate = msg?.date ? new Date(Number(msg.date) * 1000) : null;
          const ent = d.entity;
          const saved = portalMap.get(peerId);

          const savedNewer =
            saved?.last_message_at && (!liveDate || saved.last_message_at.getTime() >= liveDate.getTime());

          byPeer.set(peerId, {
            peerId,
            type,
            title: String(d.title || d.name || saved?.title || 'Chat'),
            username: ent?.username ? String(ent.username) : (saved?.username ?? null),
            unreadCount: Number(d.unreadCount ?? 0) + (saved?.portal_only ? Number(saved.unread_count ?? 0) : 0),
            isPinned: Boolean(d.pinned),
            portalOnly: Boolean(saved?.portal_only),
            lastMessageText: (savedNewer ? saved.last_message_text : lastText).slice(0, 160),
            lastMessageOut: savedNewer ? Boolean(saved.last_message_out) : Boolean(msg?.out),
            lastMessageDate: savedNewer
              ? saved.last_message_at!.toISOString()
              : liveDate
                ? liveDate.toISOString()
                : null,
          });
        }

        // Include Portal-Only chats that were completely cleared from Telegram's dialog list!
        for (const p of portalChats) {
          if (byPeer.has(p.peer_id)) continue;
          byPeer.set(p.peer_id, {
            peerId: p.peer_id,
            type: p.peer_type === 'group' ? 'group' : p.peer_type === 'channel' ? 'channel' : 'user',
            title: p.title || 'Chat',
            username: p.username,
            unreadCount: Number(p.unread_count ?? 0),
            isPinned: false,
            portalOnly: Boolean(p.portal_only),
            lastMessageText: p.last_message_text.slice(0, 160),
            lastMessageOut: Boolean(p.last_message_out),
            lastMessageDate: p.last_message_at ? p.last_message_at.toISOString() : null,
          });
        }

        let items = [...byPeer.values()].sort((a, b) => {
          if (a.portalOnly !== b.portalOnly && !a.lastMessageDate && !b.lastMessageDate) return a.portalOnly ? -1 : 1;
          const ta = a.lastMessageDate ? new Date(a.lastMessageDate).getTime() : 0;
          const tb = b.lastMessageDate ? new Date(b.lastMessageDate).getTime() : 0;
          return tb - ta;
        });

        if (opts.filter === 'users') items = items.filter((i) => i.type === 'user');
        else if (opts.filter === 'groups') items = items.filter((i) => i.type === 'group');
        else if (opts.filter === 'channels') items = items.filter((i) => i.type === 'channel');
        else if (opts.filter === 'unread') items = items.filter((i) => i.unreadCount > 0);
        else if (opts.filter === 'portal_only') items = items.filter((i) => i.portalOnly);

        if (opts.search?.trim()) {
          const term = opts.search.trim().toLowerCase().replace(/^@/, '');
          items = items.filter(
            (i) =>
              i.title.toLowerCase().includes(term) ||
              (i.username && i.username.toLowerCase().includes(term)) ||
              i.lastMessageText.toLowerCase().includes(term),
          );
        }

        return items;
      } catch (err) {
        return handleClientError(adminId, err);
      }
    },

    async getMessages(
      adminId: number,
      peerId: string,
      opts: { limit?: number; offsetId?: number; markRead?: boolean } = {},
    ): Promise<{
      peer: { peerId: string; title: string; username: string | null; type: TgDialogItem['type']; portalOnly: boolean };
      messages: TgMessageItem[];
    }> {
      const entry = await getActiveClient(adminId);
      const cleanPeer = peerId.trim();
      try {
        const savedChat = await db.one<{ title: string; username: string | null; peer_type: string; portal_only: boolean }>(
          'SELECT title, username, peer_type, portal_only FROM admin_telegram_portal_chats WHERE admin_id = $1 AND peer_id = $2',
          [adminId, cleanPeer],
        );

        let fullEntity: any = null;
        let liveMsgs: any[] = [];
        try {
          const inputEntity = await resolveEntity(adminId, entry, cleanPeer);
          fullEntity = await entry.client.getEntity(inputEntity).catch(() => null);
          liveMsgs = await entry.client.getMessages(inputEntity, {
            limit: Math.min(opts.limit ?? 50, 100),
            ...(opts.offsetId ? { offsetId: opts.offsetId } : {}),
          });
          if (opts.markRead) {
            await entry.client.markAsRead(inputEntity).catch(() => {});
          }
        } catch (err) {
          if (!savedChat) throw err;
        }
        entry.lastUsedAt = Date.now();

        if (opts.markRead && savedChat) {
          await db.query(
            'UPDATE admin_telegram_portal_chats SET unread_count = 0 WHERE admin_id = $1 AND peer_id = $2 AND unread_count > 0',
            [adminId, cleanPeer],
          );
        }

        // Load archived DB messages for this peer.
        const dbRows = await db.query<{
          tg_message_id: number;
          is_out: boolean;
          sender_name: string | null;
          text: string;
          kind: TgMessageItem['kind'];
          has_media: boolean;
          inline_type: string | null;
          file_name: string | null;
          mime_type: string | null;
          file_size: number | null;
          duration: number | null;
          reply_to_id: number | null;
          edited: boolean;
          sent_at: Date;
        }>(
          `SELECT tg_message_id, is_out, sender_name, text, kind, has_media, inline_type, file_name, mime_type, file_size, duration, reply_to_id, edited, sent_at
           FROM admin_telegram_messages
           WHERE admin_id = $1 AND peer_id = $2
           ORDER BY tg_message_id DESC
           LIMIT $3`,
          [adminId, cleanPeer, Math.min(opts.limit ?? 80, 150)],
        );

        const merged = new Map<number, TgMessageItem>();
        for (const r of dbRows) {
          merged.set(Number(r.tg_message_id), {
            id: Number(r.tg_message_id),
            out: Boolean(r.is_out),
            date: r.sent_at.toISOString(),
            senderName: r.sender_name,
            text: r.text,
            kind: r.kind,
            hasMedia: Boolean(r.has_media),
            inlineType: r.inline_type,
            fileName: r.file_name,
            mimeType: r.mime_type,
            fileSize: r.file_size != null ? Number(r.file_size) : null,
            duration: r.duration != null ? Number(r.duration) : null,
            replyToId: r.reply_to_id != null ? Number(r.reply_to_id) : null,
            edited: Boolean(r.edited),
          });
        }

        for (const m of liveMsgs as any[]) {
          if (!m || !m.id || merged.has(Number(m.id))) continue;
          const mediaInfo = describeGramJsMedia(m);
          const sender = m.sender;
          const senderName =
            !m.out && sender
              ? sender.title ?? ([sender.firstName, sender.lastName].filter(Boolean).join(' ') || sender.username || null)
              : null;
          merged.set(Number(m.id), {
            id: Number(m.id),
            out: Boolean(m.out),
            date: m.date ? new Date(Number(m.date) * 1000).toISOString() : new Date().toISOString(),
            senderName,
            text: typeof m.message === 'string' ? m.message : '',
            kind: mediaInfo.kind,
            hasMedia: mediaInfo.hasMedia,
            inlineType: mediaInfo.inlineType,
            fileName: mediaInfo.fileName,
            mimeType: mediaInfo.mimeType,
            fileSize: mediaInfo.fileSize,
            duration: mediaInfo.duration,
            replyToId: m.replyTo?.replyToMsgId ? Number(m.replyTo.replyToMsgId) : null,
            edited: Boolean(m.editDate),
          });
        }

        const messages = [...merged.values()].sort((a, b) => a.id - b.id);

        const peerType: TgDialogItem['type'] =
          fullEntity?.className === 'User'
            ? 'user'
            : fullEntity?.className === 'Channel' && fullEntity?.broadcast
              ? 'channel'
              : savedChat?.peer_type === 'user'
                ? 'user'
                : savedChat?.peer_type === 'channel'
                  ? 'channel'
                  : 'group';
        const peerTitle =
          fullEntity?.title ??
          ([fullEntity?.firstName, fullEntity?.lastName].filter(Boolean).join(' ') || savedChat?.title || 'Chat');

        return {
          peer: {
            peerId: cleanPeer,
            title: String(peerTitle),
            username: fullEntity?.username ? String(fullEntity.username) : (savedChat?.username ?? null),
            type: peerType,
            portalOnly: Boolean(savedChat?.portal_only),
          },
          messages,
        };
      } catch (err) {
        return handleClientError(adminId, err);
      }
    },

    async downloadProfilePhoto(adminId: number, peerId: string): Promise<Buffer | null> {
      const cleanPeer = peerId.trim();
      const cacheKey = `${adminId}:${cleanPeer}`;
      const cached = avatarCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.data;
      }

      const entry = await getActiveClient(adminId);
      try {
        const inputEntity = await resolveEntity(adminId, entry, cleanPeer);
        const downloaded = await entry.client.downloadProfilePhoto(inputEntity, { isBig: false }).catch(() => null);
        entry.lastUsedAt = Date.now();
        const buf = downloaded && Buffer.isBuffer(downloaded) && downloaded.length > 0 ? downloaded : null;
        // Cap cache at 300 entries to keep VPS memory minimal.
        if (avatarCache.size >= 300) {
          const oldest = avatarCache.keys().next().value;
          if (oldest) avatarCache.delete(oldest);
        }
        avatarCache.set(cacheKey, { data: buf, expiresAt: Date.now() + 6 * 60 * 60_000 });
        return buf;
      } catch {
        avatarCache.set(cacheKey, { data: null, expiresAt: Date.now() + 15 * 60_000 });
        return null;
      }
    },

    async downloadMessageMedia(adminId: number, peerId: string, msgId: number) {
      const cleanPeer = peerId.trim();
      // 1. Serve from Portal DB archive first (instant & works forever even after deleted from Telegram app!).
      const archived = await db.one<{
        media_data: Uint8Array | null;
        inline_type: string | null;
        mime_type: string | null;
        file_name: string | null;
        kind: string;
      }>(
        'SELECT media_data, inline_type, mime_type, file_name, kind FROM admin_telegram_messages WHERE admin_id = $1 AND peer_id = $2 AND tg_message_id = $3',
        [adminId, cleanPeer, msgId],
      );
      if (archived?.media_data) {
        return {
          data: Buffer.from(archived.media_data),
          mime: archived.inline_type ?? archived.mime_type ?? 'application/octet-stream',
          inline: Boolean(archived.inline_type),
          filename: archived.file_name ?? `${archived.kind}-${msgId}`,
        };
      }

      // 2. Fallback to live Telegram download for non-archived chats.
      const entry = await getActiveClient(adminId);
      try {
        const inputEntity = await resolveEntity(adminId, entry, cleanPeer);
        const [msg] = await entry.client.getMessages(inputEntity, { ids: [msgId] });
        if (!msg) throw new ApiError(404, 'Message not found');
        const info = describeGramJsMedia(msg);
        if (!info.hasMedia) throw new ApiError(404, 'No downloadable media on this message');
        if (info.fileSize && info.fileSize > MAX_MEDIA_DOWNLOAD_BYTES) {
          throw new ApiError(413, 'Media is larger than 15 MB and cannot be previewed in the portal');
        }
        const downloaded = await entry.client.downloadMedia(msg, {});
        entry.lastUsedAt = Date.now();
        if (!downloaded || !Buffer.isBuffer(downloaded)) {
          throw new ApiError(502, 'Could not download media from Telegram');
        }
        return {
          data: downloaded,
          mime: info.inlineType ?? info.mimeType ?? 'application/octet-stream',
          inline: Boolean(info.inlineType),
          filename: info.fileName ?? `${info.kind}-${msgId}`,
        };
      } catch (err) {
        return handleClientError(adminId, err);
      }
    },

    async sendMessage(adminId: number, peerId: string, text: string, replyToId?: number) {
      const entry = await getActiveClient(adminId);
      const cleanPeer = peerId.trim();
      try {
        const inputEntity = await resolveEntity(adminId, entry, cleanPeer);
        const sent = await entry.client.sendMessage(inputEntity, {
          message: text,
          ...(replyToId ? { replyTo: replyToId } : {}),
        });
        entry.lastUsedAt = Date.now();
        const sentId = Number(sent.id);

        if (await isPeerPortalOnly(adminId, cleanPeer)) {
          markRecentlySent(adminId, cleanPeer, sentId);
          const isPrivate = isPrivateUserPeerId(cleanPeer);
          const fullEntity: any = await entry.client.getEntity(inputEntity).catch(() => null);
          const peerType: TgDialogItem['type'] = isPrivate
            ? 'user'
            : fullEntity?.className === 'Channel' && fullEntity?.broadcast
              ? 'channel'
              : 'group';
          const title =
            fullEntity?.title ??
            ([fullEntity?.firstName, fullEntity?.lastName].filter(Boolean).join(' ') || fullEntity?.username || 'Chat');
          const username = fullEntity?.username ? String(fullEntity.username) : null;
          const accessHash =
            fullEntity?.accessHash != null
              ? String(fullEntity.accessHash)
              : (inputEntity as any)?.accessHash != null
                ? String((inputEntity as any).accessHash)
                : null;

          await archiveMessageRow(
            adminId,
            { peerId: cleanPeer, peerType, accessHash, title: String(title), username, portalOnly: true },
            {
              tgMessageId: sentId,
              isOut: true,
              senderName: null,
              text,
              kind: 'text',
              hasMedia: false,
              inlineType: null,
              fileName: null,
              mimeType: null,
              fileSize: null,
              duration: null,
              replyToId: replyToId ?? null,
              edited: false,
              mediaData: null,
              sentAt: new Date(),
              snippet: text,
              incrementUnread: false,
            },
          );
          await hideOnTelegramForMe(entry.client, inputEntity, isPrivate ? [sentId] : [], {
            muteAndArchive: true,
            deleteForMe: isPrivate,
            markRead: !isPrivate,
          });
        }

        return { id: sentId };
      } catch (err) {
        return handleClientError(adminId, err);
      }
    },

    async sendMedia(
      adminId: number,
      peerId: string,
      media: {
        kind: 'photo' | 'video' | 'voice' | 'audio' | 'document';
        data: Buffer;
        filename: string;
        mime?: string;
        caption?: string;
        duration?: number | null;
        replyToId?: number;
      },
    ) {
      const entry = await getActiveClient(adminId);
      const cleanPeer = peerId.trim();
      try {
        const inputEntity = await resolveEntity(adminId, entry, cleanPeer);
        const file = new CustomFile(media.filename, media.data.length, '', media.data);
        const attrs: any[] = [];
        if (media.kind === 'voice') {
          attrs.push(new TgApi.DocumentAttributeAudio({ voice: true, duration: media.duration ?? 1 }));
        } else if (media.kind === 'audio') {
          attrs.push(new TgApi.DocumentAttributeAudio({ voice: false, duration: media.duration ?? 1, title: media.filename }));
        }
        const sent: any = await entry.client.sendFile(inputEntity, {
          file,
          caption: media.caption || undefined,
          voiceNote: media.kind === 'voice',
          forceDocument: media.kind === 'document',
          attributes: attrs.length ? attrs : undefined,
          ...(media.replyToId ? { replyTo: media.replyToId } : {}),
        });
        entry.lastUsedAt = Date.now();
        const sentId = Number(sent?.id ?? 0);

        if (sentId > 0 && (await isPeerPortalOnly(adminId, cleanPeer))) {
          markRecentlySent(adminId, cleanPeer, sentId);
          const isPrivate = isPrivateUserPeerId(cleanPeer);
          const fullEntity: any = await entry.client.getEntity(inputEntity).catch(() => null);
          const peerType: TgDialogItem['type'] = isPrivate
            ? 'user'
            : fullEntity?.className === 'Channel' && fullEntity?.broadcast
              ? 'channel'
              : 'group';
          const title =
            fullEntity?.title ??
            ([fullEntity?.firstName, fullEntity?.lastName].filter(Boolean).join(' ') || fullEntity?.username || 'Chat');
          const username = fullEntity?.username ? String(fullEntity.username) : null;
          const accessHash =
            fullEntity?.accessHash != null
              ? String(fullEntity.accessHash)
              : (inputEntity as any)?.accessHash != null
                ? String((inputEntity as any).accessHash)
                : null;

          const inlineType =
            media.kind === 'photo'
              ? 'image/jpeg'
              : media.kind === 'voice'
                ? 'audio/ogg'
                : media.kind === 'video'
                  ? 'video/mp4'
                  : media.kind === 'audio'
                    ? (media.mime ?? 'audio/mpeg')
                    : null;
          const labelMap: Record<typeof media.kind, string> = {
            photo: '📷 Photo',
            video: '🎬 Video',
            voice: '🎤 Voice message',
            audio: '🎵 Audio',
            document: `📎 ${media.filename}`,
          };

          await archiveMessageRow(
            adminId,
            { peerId: cleanPeer, peerType, accessHash, title: String(title), username, portalOnly: true },
            {
              tgMessageId: sentId,
              isOut: true,
              senderName: null,
              text: media.caption ?? '',
              kind: media.kind,
              hasMedia: true,
              inlineType,
              fileName: media.filename,
              mimeType: media.mime ?? inlineType ?? 'application/octet-stream',
              fileSize: media.data.length,
              duration: media.duration ?? null,
              replyToId: null,
              edited: false,
              mediaData: media.data,
              sentAt: new Date(),
              snippet: (media.caption ?? '').trim() || labelMap[media.kind],
              incrementUnread: false,
            },
          );
          await hideOnTelegramForMe(entry.client, inputEntity, isPrivate ? [sentId] : [], {
            muteAndArchive: true,
            deleteForMe: isPrivate,
            markRead: !isPrivate,
          });
        }

        return { id: sentId };
      } catch (err) {
        return handleClientError(adminId, err);
      }
    },

    async editMessage(adminId: number, peerId: string, msgId: number, text: string) {
      const entry = await getActiveClient(adminId);
      const cleanPeer = peerId.trim();
      const cleanText = text.trim();
      try {
        const inputEntity = await resolveEntity(adminId, entry, cleanPeer);
        await entry.client.editMessage(inputEntity, { message: msgId, text: cleanText });
        entry.lastUsedAt = Date.now();
        await db.query(
          `UPDATE admin_telegram_messages
           SET text = $4, edited = true
           WHERE admin_id = $1 AND peer_id = $2 AND tg_message_id = $3`,
          [adminId, cleanPeer, msgId, cleanText],
        );
        await db.query(
          `UPDATE admin_telegram_portal_chats pc
           SET last_message_text = $4, updated_at = now()
           WHERE pc.admin_id = $1 AND pc.peer_id = $2
             AND (SELECT max(tg_message_id) FROM admin_telegram_messages m WHERE m.admin_id = $1 AND m.peer_id = $2) = $3`,
          [adminId, cleanPeer, msgId, cleanText.slice(0, 160)],
        );
        return { ok: true, id: msgId, text: cleanText };
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        if (/MESSAGE_NOT_MODIFIED/i.test(raw)) {
          return { ok: true, id: msgId, text: cleanText };
        }
        if (/MESSAGE_EDIT_TIME_EXPIRED/i.test(raw)) {
          throw new ApiError(400, 'Telegram only allows editing messages within 48 hours of sending');
        }
        if (/MESSAGE_ID_INVALID|MESSAGE_AUTHOR_REQUIRED/i.test(raw)) {
          throw new ApiError(400, 'This message cannot be edited on Telegram');
        }
        return handleClientError(adminId, err);
      }
    },

    async deleteMessage(adminId: number, peerId: string, msgId: number, forEveryone = true) {
      const entry = await getActiveClient(adminId);
      const cleanPeer = peerId.trim();
      try {
        const inputEntity = await resolveEntity(adminId, entry, cleanPeer);
        await entry.client.deleteMessages(inputEntity, [msgId], { revoke: forEveryone });
        entry.lastUsedAt = Date.now();
        await db.query(
          'DELETE FROM admin_telegram_messages WHERE admin_id = $1 AND peer_id = $2 AND tg_message_id = $3',
          [adminId, cleanPeer, msgId],
        );
        const latest = await db.one<{ text: string; is_out: boolean; sent_at: Date; kind: string; file_name: string | null }>(
          `SELECT text, is_out, sent_at, kind, file_name
           FROM admin_telegram_messages
           WHERE admin_id = $1 AND peer_id = $2
           ORDER BY tg_message_id DESC LIMIT 1`,
          [adminId, cleanPeer],
        );
        if (latest) {
          const snippet = latest.text.trim() || (latest.file_name ? `📎 ${latest.file_name}` : latest.kind);
          await db.query(
            `UPDATE admin_telegram_portal_chats
             SET last_message_text = $3, last_message_out = $4, last_message_at = $5, updated_at = now()
             WHERE admin_id = $1 AND peer_id = $2`,
            [adminId, cleanPeer, snippet.slice(0, 160), latest.is_out, latest.sent_at],
          );
        }
        return { ok: true, id: msgId, forEveryone };
      } catch (err) {
        return handleClientError(adminId, err);
      }
    },

    async forwardMessage(
      adminId: number,
      fromPeerId: string,
      msgId: number,
      targetPeerIds: string[],
      opts: { dropAuthor?: boolean } = {},
    ) {
      const entry = await getActiveClient(adminId);
      const cleanFrom = fromPeerId.trim();
      const uniqueTargets = [...new Set(targetPeerIds.map((p) => p.trim()).filter(Boolean))].slice(0, 15);
      if (!uniqueTargets.length) throw new ApiError(400, 'Select at least one chat, group, or channel to forward to');

      let fromEntity: any = null;
      try {
        fromEntity = await resolveEntity(adminId, entry, cleanFrom);
      } catch {
        fromEntity = null;
      }

      const archivedFallback = await db.one<{
        text: string;
        kind: string;
        has_media: boolean;
        file_name: string | null;
        mime_type: string | null;
        duration: number | null;
        media_data: Uint8Array | null;
      }>(
        `SELECT text, kind, has_media, file_name, mime_type, duration, media_data
         FROM admin_telegram_messages
         WHERE admin_id = $1 AND peer_id = $2 AND tg_message_id = $3`,
        [adminId, cleanFrom, msgId],
      );

      let forwardedCount = 0;
      const errors: { peerId: string; error: string }[] = [];

      for (const targetPeerId of uniqueTargets) {
        try {
          const targetEntity = await resolveEntity(adminId, entry, targetPeerId);
          let sentId = 0;
          let usedNativeForward = false;

          if (fromEntity) {
            try {
              const res: any = await entry.client.forwardMessages(targetEntity, {
                messages: [msgId],
                fromPeer: fromEntity,
                dropAuthor: Boolean(opts.dropAuthor),
              });
              const first = Array.isArray(res) ? res[0] : res;
              sentId = Number(first?.id ?? 0);
              usedNativeForward = true;
            } catch (fwdErr) {
              if (!archivedFallback) throw fwdErr;
            }
          }

          if (!usedNativeForward && archivedFallback) {
            if (archivedFallback.has_media && archivedFallback.media_data) {
              const buf = Buffer.from(archivedFallback.media_data);
              const file = new CustomFile(archivedFallback.file_name ?? `file-${msgId}`, buf.length, '', buf);
              const sent: any = await entry.client.sendFile(targetEntity, {
                file,
                caption: archivedFallback.text || undefined,
                voiceNote: archivedFallback.kind === 'voice',
                forceDocument: archivedFallback.kind === 'document',
              });
              sentId = Number(sent?.id ?? 0);
            } else if (archivedFallback.text.trim()) {
              const sent: any = await entry.client.sendMessage(targetEntity, { message: archivedFallback.text });
              sentId = Number(sent?.id ?? 0);
            } else {
              throw new Error('Original message is no longer available on Telegram to forward');
            }
          }

          if (sentId > 0 && (await isPeerPortalOnly(adminId, targetPeerId))) {
            markRecentlySent(adminId, targetPeerId, sentId);
            const isPrivate = isPrivateUserPeerId(targetPeerId);
            await hideOnTelegramForMe(entry.client, targetEntity, isPrivate ? [sentId] : [], {
              muteAndArchive: true,
              deleteForMe: isPrivate,
              markRead: !isPrivate,
            });
          }
          forwardedCount++;
        } catch (err) {
          errors.push({ peerId: targetPeerId, error: friendlyMtprotoError(err) });
        }
      }

      entry.lastUsedAt = Date.now();
      if (forwardedCount === 0 && errors.length > 0) {
        throw new ApiError(400, `Could not forward message: ${errors[0].error}`);
      }
      return { ok: true, forwardedCount, failedCount: errors.length, errors };
    },

    async getClientForCall(adminId: number, peerId?: string) {
      const entry = await getActiveClient(adminId);
      entry.lastUsedAt = Date.now();
      const entity = peerId ? await resolveEntity(adminId, entry, peerId.trim()) : null;
      return { client: entry.client, entity };
    },
  };
}

export type TelegramUserManager = ReturnType<typeof createTelegramUserManager>;
