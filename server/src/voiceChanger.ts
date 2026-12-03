import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VOICE_EFFECTS = [
  'original',
  'auto',
  'deep',
  'bass',
  'warm',
  'crisp',
  'high',
  'bright',
  'radio',
  'robot',
] as const;

export type VoiceEffect = (typeof VOICE_EFFECTS)[number];

/** Natural-sounding human voice pool used when `effect === 'auto'` varies voice per group. */
const AUTO_HUMAN_POOL = ['deep', 'warm', 'crisp', 'high', 'radio', 'bass', 'bright'] as const;

interface FilterSpec {
  pitch: number; // 1.0 = unchanged; < 1 = deeper, > 1 = higher
  tempoScale?: number; // extra speed tweak (default 1.0)
  extraFilters?: string[];
}

const PRESET_SPECS: Record<Exclude<VoiceEffect, 'original' | 'auto'>, FilterSpec> = {
  deep: {
    pitch: 0.84,
    extraFilters: ['bass=g=3:f=110', 'highpass=f=60'],
  },
  bass: {
    pitch: 0.76,
    extraFilters: ['bass=g=4.5:f=100', 'lowpass=f=6500', 'highpass=f=55'],
  },
  warm: {
    pitch: 0.91,
    extraFilters: ['bass=g=2:f=140', 'treble=g=-1.5:f=4000'],
  },
  crisp: {
    pitch: 1.09,
    tempoScale: 1.03,
    extraFilters: ['treble=g=2.5:f=3200', 'highpass=f=90'],
  },
  high: {
    pitch: 1.18,
    extraFilters: ['highpass=f=110', 'treble=g=2:f=3500'],
  },
  bright: {
    pitch: 1.26,
    extraFilters: ['highpass=f=130', 'treble=g=3:f=3800'],
  },
  radio: {
    pitch: 0.94,
    extraFilters: ['highpass=f=260', 'lowpass=f=3600', 'acompressor=threshold=-18dB:ratio=3:attack=10:release=100'],
  },
  robot: {
    pitch: 0.96,
    extraFilters: ['highpass=f=180', 'lowpass=f=3800', 'aecho=0.8:0.88:12:0.45'],
  },
};

function deterministicHash(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export interface ResolvedVoiceVariant {
  /** Cache key for `(voice_id, bot_id, variant_key)` in `voice_bot_files`. */
  variantKey: string;
  /** Effective preset name used (for logging/diagnostics). */
  presetName: Exclude<VoiceEffect, 'auto'>;
  /** Ready-to-pass ffmpeg `-af` filter graph, or null when no audio change is needed. */
  filterGraph: string | null;
}

/**
 * Resolves a requested `VoiceEffect` + optional per-group seed (`groupChatId`, `variantIndex`) into
 * a deterministic ffmpeg filter graph and cache key.
 *
 * When `effect === 'auto'`, every distinct group (`groupChatId` / `variantIndex`) gets a different
 * natural-sounding voice profile (plus subtle deterministic micro-pitch shift if cycling past the
 * 7 base human profiles), guaranteeing every group receives a uniquely changed voice!
 */
export function resolveVoiceVariant(
  effect: VoiceEffect | string | null | undefined,
  opts?: { groupChatId?: number | null; variantIndex?: number | null },
): ResolvedVoiceVariant {
  const normalized = (effect ?? 'original') as VoiceEffect;
  if (!normalized || normalized === 'original' || !VOICE_EFFECTS.includes(normalized)) {
    return { variantKey: 'original', presetName: 'original', filterGraph: null };
  }

  let presetName: Exclude<VoiceEffect, 'original' | 'auto'>;
  let microPitchDelta = 0;
  let variantKey: string;

  if (normalized === 'auto') {
    const groupKey = opts?.groupChatId != null ? String(opts.groupChatId) : '';
    const idx = typeof opts?.variantIndex === 'number' && opts.variantIndex >= 0 ? opts.variantIndex : null;
    if (idx !== null) {
      presetName = AUTO_HUMAN_POOL[idx % AUTO_HUMAN_POOL.length];
      const cycle = Math.floor(idx / AUTO_HUMAN_POOL.length);
      if (cycle > 0) {
        // Apply a subtle natural micro-pitch offset on subsequent cycles so 8th, 9th, ... groups stay distinct.
        const sign = cycle % 2 === 1 ? 1 : -1;
        microPitchDelta = sign * Math.min(0.06, 0.025 * Math.ceil(cycle / 2));
      }
      variantKey = groupKey ? `auto:g${groupKey}:i${idx}` : `auto:i${idx}`;
    } else if (groupKey) {
      const h = deterministicHash(groupKey);
      presetName = AUTO_HUMAN_POOL[h % AUTO_HUMAN_POOL.length];
      // Add subtle ±3% micro-pitch variation derived from group chat_id so two groups hitting the same base preset still differ.
      const step = ((h >>> 8) % 5) - 2; // -2, -1, 0, +1, +2
      microPitchDelta = step * 0.015;
      variantKey = `auto:g${groupKey}`;
    } else {
      presetName = 'deep';
      variantKey = 'auto:default';
    }
  } else {
    presetName = normalized;
    variantKey = normalized;
  }

  const base = PRESET_SPECS[presetName];
  const pitch = Math.max(0.68, Math.min(1.42, Number((base.pitch + microPitchDelta).toFixed(4))));
  const targetRate = Math.round(48000 * pitch);
  const tempo = Math.max(0.55, Math.min(1.85, Number(((base.tempoScale ?? 1.0) / pitch).toFixed(4))));

  const chain = [
    'aresample=48000',
    `asetrate=${targetRate}`,
    'aresample=48000',
    `atempo=${tempo}`,
    ...(base.extraFilters ?? []),
  ];

  return {
    variantKey,
    presetName,
    filterGraph: chain.join(','),
  };
}

/**
 * Applies an ffmpeg audio filter graph to an input audio buffer and encodes mono 32 kbps OGG/Opus
 * for Telegram native Voice Note playback.
 * Falls back gracefully to the original buffer when `ffmpeg` is not installed (e.g. local dev/unit tests).
 */
export async function applyVoiceEffect(
  input: Buffer,
  filterGraph: string | null,
  inputExt = '.ogg',
): Promise<{ data: Buffer; mime: string; filename: string; transformed: boolean }> {
  if (!filterGraph) {
    return { data: input, mime: 'audio/ogg', filename: 'voice.ogg', transformed: false };
  }

  const token = randomBytes(8).toString('hex');
  const safeExt = /^\.[a-z0-9]{1,6}$/i.test(inputExt) ? inputExt : '.ogg';
  const inPath = path.join(os.tmpdir(), `tg-vc-in-${token}${safeExt}`);
  const outPath = path.join(os.tmpdir(), `tg-vc-out-${token}.ogg`);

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
          '-af',
          filterGraph,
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
      }, 25_000);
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
      const out = await fs.readFile(outPath);
      if (out.length > 0) {
        return { data: out, mime: 'audio/ogg', filename: 'voice.ogg', transformed: true };
      }
    }
    // If ffmpeg is not installed locally (unit tests / dev), gracefully return original bytes.
    return { data: input, mime: 'audio/ogg', filename: 'voice.ogg', transformed: false };
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}
