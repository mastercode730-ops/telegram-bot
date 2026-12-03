import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import type { Db } from '../db.js';
import { adminHasPermission, hasGlobalScope, type AuthAdmin } from '../rbac.js';
import { applyVoiceEffect, resolveVoiceVariant, VOICE_EFFECTS } from '../voiceChanger.js';
import { ApiError, idParam, type Deps } from './common.js';

const MAX_VOICE_BYTES = 5 * 1024 * 1024;

export interface DetectedAudio {
  mime: string;
  ext: string;
  isOggOpus: boolean;
}

export function detectAudio(buf: Buffer, headerMime?: string): DetectedAudio | null {
  if (buf.length < 4) return null;
  // OGG container ("OggS")
  if (buf[0] === 0x4f && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53) {
    const head = buf.subarray(0, Math.min(buf.length, 256));
    const isOggOpus = head.includes(Buffer.from('OpusHead'));
    return { mime: 'audio/ogg', ext: '.ogg', isOggOpus };
  }
  // WebM / Matroska EBML header (0x1A 0x45 0xDF 0xA3)
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { mime: 'audio/webm', ext: '.webm', isOggOpus: false };
  }
  // WAV ("RIFF....WAVE")
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return { mime: 'audio/wav', ext: '.wav', isOggOpus: false };
  }
  // MP4 / M4A ("....ftyp")
  if (buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { mime: 'audio/mp4', ext: '.m4a', isOggOpus: false };
  }
  // FLAC ("fLaC")
  if (buf.subarray(0, 4).toString('ascii') === 'fLaC') {
    return { mime: 'audio/flac', ext: '.flac', isOggOpus: false };
  }
  // MP3 ("ID3" or MPEG frame sync 0xFF 0xE0..0xFF)
  if (
    buf.subarray(0, 3).toString('ascii') === 'ID3' ||
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
  ) {
    return { mime: 'audio/mpeg', ext: '.mp3', isOggOpus: false };
  }
  // Fallback for valid audio/* MIME if header explicitly declares an accepted audio type
  const cleanMime = (headerMime ?? '').split(';')[0].trim().toLowerCase();
  if (['audio/ogg', 'audio/webm', 'audio/mp4', 'audio/x-m4a', 'audio/mpeg', 'audio/wav', 'audio/aac'].includes(cleanMime)) {
    const extMap: Record<string, string> = {
      'audio/ogg': '.ogg',
      'audio/webm': '.webm',
      'audio/mp4': '.m4a',
      'audio/x-m4a': '.m4a',
      'audio/mpeg': '.mp3',
      'audio/wav': '.wav',
      'audio/aac': '.aac',
    };
    return { mime: cleanMime === 'audio/x-m4a' ? 'audio/mp4' : cleanMime, ext: extMap[cleanMime] ?? '.audio', isOggOpus: false };
  }
  return null;
}

/**
 * Converts recorded browser audio (WebM/MP4/WAV/MP3/etc.) to Telegram-native OGG/Opus so Telegram
 * renders an authentic Voice Note bubble with a waveform.
 * Falls back gracefully to the original audio buffer when ffmpeg is not installed (e.g. local dev/tests).
 */
export async function convertToOggOpus(
  input: Buffer,
  detected: DetectedAudio,
): Promise<{ data: Buffer; mime: string; filename: string }> {
  if (detected.isOggOpus) {
    return { data: input, mime: 'audio/ogg', filename: 'voice.ogg' };
  }
  const token = randomBytes(8).toString('hex');
  const inPath = path.join(os.tmpdir(), `tg-voice-in-${token}${detected.ext}`);
  const outPath = path.join(os.tmpdir(), `tg-voice-out-${token}.ogg`);
  try {
    await fs.writeFile(inPath, input);
    const result = await new Promise<'ok' | 'enoent' | 'failed'>((resolve) => {
      const child = spawn(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inPath,
          '-vn',
          '-c:a',
          'libopus',
          '-b:a',
          '32k',
          '-vbr',
          'on',
          '-compression_level',
          '10',
          '-application',
          'voip',
          '-ac',
          '1',
          '-f',
          'ogg',
          outPath,
        ],
        { stdio: 'ignore' },
      );
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve('failed');
      }, 20_000);
      child.on('error', (err: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        resolve(err.code === 'ENOENT' ? 'enoent' : 'failed');
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 0 ? 'ok' : 'failed');
      });
    });

    if (result === 'ok') {
      const converted = await fs.readFile(outPath);
      if (converted.length > 0) {
        return { data: converted, mime: 'audio/ogg', filename: 'voice.ogg' };
      }
    }
    if (result === 'enoent') {
      return { data: input, mime: detected.mime, filename: `voice${detected.ext}` };
    }
    throw new ApiError(400, 'Could not process this audio recording. Please try recording or uploading again.');
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

export async function canUseVoice(db: Db, admin: AuthAdmin, voiceId: number): Promise<boolean> {
  if (hasGlobalScope(admin)) {
    return Boolean(await db.one('SELECT 1 FROM voices WHERE id = $1 AND deleted_at IS NULL', [voiceId]));
  }
  return Boolean(
    await db.one(
      `SELECT 1 FROM voices v WHERE v.id = $1 AND v.deleted_at IS NULL AND (
         v.created_by_admin_id = $2
         OR EXISTS (
           SELECT 1 FROM broadcasts bc
           WHERE bc.voice_id = v.id AND bc.deleted_at IS NULL AND (
             bc.created_by_admin_id = $2
             OR EXISTS (
               SELECT 1 FROM broadcast_deliveries bd
               JOIN admin_groups ag ON ag.chat_id = bd.chat_id AND ag.admin_id = $2
               JOIN groups gx ON gx.chat_id = bd.chat_id AND gx.deleted_at IS NULL AND gx.is_approved = true
               WHERE bd.broadcast_id = bc.id
             )
           )
         )
         OR EXISTS (
           SELECT 1 FROM scheduled_messages sm
           JOIN admin_groups ag ON ag.chat_id = sm.chat_id AND ag.admin_id = $2
           JOIN groups gx ON gx.chat_id = sm.chat_id AND gx.deleted_at IS NULL AND gx.is_approved = true
           WHERE sm.voice_id = v.id AND sm.deleted_at IS NULL
         )
       )`,
      [voiceId, admin.id],
    ),
  );
}

export function voiceRoutes(app: FastifyInstance, { db }: Deps) {
  app.post('/voices', { config: { authenticated: true } }, async (req) => {
    const admin = req.admin!;
    if (
      !adminHasPermission(admin, 'broadcasts:write') &&
      !adminHasPermission(admin, 'schedules:write') &&
      !adminHasPermission(admin, 'templates:write')
    ) {
      throw new ApiError(403, 'You do not have permission to upload voice notes');
    }

    const q = z
      .object({ duration: z.coerce.number().finite().min(0).max(3600).optional() })
      .parse(req.query);

    const file = await req.file({ limits: { fileSize: MAX_VOICE_BYTES, files: 1 } });
    if (!file) throw new ApiError(400, 'Record or choose a voice note to upload');
    const raw = await file.toBuffer();
    if (!raw.length) throw new ApiError(400, 'The voice recording is empty');

    const detected = detectAudio(raw, file.mimetype);
    if (!detected) {
      throw new ApiError(400, 'Only audio recordings (OGG, WebM, MP3, M4A, WAV) are supported');
    }

    let durationSec: number | null = q.duration !== undefined ? Math.max(1, Math.round(q.duration)) : null;
    const durField = file.fields?.duration;
    if (durationSec === null && durField && !Array.isArray(durField) && 'value' in durField) {
      const parsed = Number(durField.value);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 3600) {
        durationSec = Math.max(1, Math.round(parsed));
      }
    }

    const finalAudio = await convertToOggOpus(raw, detected);
    const saved = await db.one<{ id: number; mime: string; duration_sec: number | null }>(
      `INSERT INTO voices (filename, mime, duration_sec, data, created_by_admin_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, mime, duration_sec`,
      [finalAudio.filename, finalAudio.mime, durationSec, finalAudio.data, admin.id],
    );

    await recordAudit(db, req, {
      action: 'voice.uploaded',
      category: 'broadcasts',
      summary: `Uploaded voice note #${saved!.id} (${finalAudio.mime}, ${Math.max(1, Math.round(finalAudio.data.length / 1024))} KB${durationSec ? `, ${durationSec}s` : ''})`,
      targetType: 'voice',
      targetId: saved!.id,
      targetLabel: `Voice #${saved!.id}`,
      meta: { mime: finalAudio.mime, bytes: finalAudio.data.length, durationSec },
    });

    return {
      id: saved!.id,
      mime: saved!.mime,
      duration_sec: saved!.duration_sec,
      size: finalAudio.data.length,
    };
  });

  app.get('/voices/:id', { config: { authenticated: true } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    if (!(await canUseVoice(db, req.admin!, id))) {
      const exists = await db.one('SELECT 1 FROM voices WHERE id = $1 AND deleted_at IS NULL', [id]);
      if (exists) throw new ApiError(403, 'You do not have access to this voice note');
      throw new ApiError(404, 'Voice note not found');
    }

    const q = z
      .object({
        effect: z.enum(VOICE_EFFECTS).optional(),
        sample: z.coerce.number().int().min(0).max(50).optional(),
      })
      .parse(req.query);

    const row = await db.one<{ filename: string; mime: string; data: Uint8Array }>(
      'SELECT filename, mime, data FROM voices WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    if (!row) throw new ApiError(404, 'Voice note not found');

    let buf: Buffer = Buffer.from(row.data);
    let outMime = row.mime;
    if (q.effect && q.effect !== 'original') {
      const variant = resolveVoiceVariant(q.effect, { variantIndex: q.sample ?? 0 });
      const ext = path.extname(row.filename) || '.ogg';
      const processed = await applyVoiceEffect(buf, variant.filterGraph, ext);
      buf = processed.data;
      outMime = processed.mime;
    }

    const total = buf.length;
    reply.header('Cache-Control', 'private, max-age=86400');
    reply.header('Accept-Ranges', 'bytes');

    const range = req.headers.range;
    if (range && range.startsWith('bytes=')) {
      const [startStr, endStr] = range.slice(6).split('-');
      const start = startStr ? Number.parseInt(startStr, 10) : 0;
      const end = endStr ? Number.parseInt(endStr, 10) : total - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= total || end < start) {
        reply.header('Content-Range', `bytes */${total}`).status(416);
        return '';
      }
      const clampedEnd = Math.min(end, total - 1);
      const chunk = buf.subarray(start, clampedEnd + 1);
      reply
        .status(206)
        .header('Content-Range', `bytes ${start}-${clampedEnd}/${total}`)
        .header('Content-Length', chunk.length)
        .type(outMime);
      return chunk;
    }

    reply.header('Content-Length', total).type(outMime);
    return buf;
  });
}
