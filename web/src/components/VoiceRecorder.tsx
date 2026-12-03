import { LoaderCircle, Mic, RotateCcw, Shuffle, Sparkles, Square, Trash2, Upload, Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, apiUrl } from '../lib/api';
import type { VoiceEffect } from '../lib/types';
import { useToast } from './toast';
import { Button, cx } from './ui';

export const VOICE_EFFECT_OPTIONS: { value: VoiceEffect; label: string; shortLabel: string; hint: string }[] = [
  {
    value: 'auto',
    label: 'Auto-change per group (Unique voice in every group)',
    shortLabel: 'Auto-varied per group',
    hint: 'Each group automatically receives this voice note in a different voice.',
  },
  { value: 'original', label: 'Original voice (No change)', shortLabel: 'Original', hint: 'Sends your exact recording as-is.' },
  { value: 'deep', label: 'Deep Male', shortLabel: 'Deep Male', hint: 'Lower, deeper voice tone.' },
  { value: 'bass', label: 'Heavy / Boss', shortLabel: 'Heavy / Boss', hint: 'Very deep authoritative voice.' },
  { value: 'warm', label: 'Warm Narrator', shortLabel: 'Warm Narrator', hint: 'Smooth, slightly deeper studio tone.' },
  { value: 'crisp', label: 'Crisp Energetic', shortLabel: 'Crisp Energetic', hint: 'Slightly higher, bright energetic voice.' },
  { value: 'high', label: 'Higher / Young', shortLabel: 'Higher / Young', hint: 'Noticeably lighter and higher pitch.' },
  { value: 'bright', label: 'Female / Light', shortLabel: 'Female / Light', hint: 'High, bright voice tone.' },
  { value: 'radio', label: 'Radio / Studio', shortLabel: 'Radio / Studio', hint: 'Broadcast microphone EQ & compression.' },
  { value: 'robot', label: 'Robotic / Sci-Fi', shortLabel: 'Robotic', hint: 'Stylized metallic voice effect.' },
];

const AUTO_PREVIEW_LABELS = ['Deep Male', 'Warm Narrator', 'Crisp Energetic', 'Higher / Young', 'Radio / Studio', 'Heavy / Boss', 'Female / Light'];

export function voiceEffectLabel(effect: VoiceEffect | string | null | undefined): string {
  const found = VOICE_EFFECT_OPTIONS.find((o) => o.value === effect);
  return found ? found.shortLabel : 'Original';
}

const MAX_VOICE_BYTES = 5 * 1024 * 1024;
const ACCEPTED_EXT = '.ogg,.webm,.mp3,.m4a,.mp4,.wav,.aac,audio/*';

export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function pickRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  const preferred = [
    'audio/ogg;codecs=opus',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
  ];
  return preferred.find((m) => MediaRecorder.isTypeSupported(m));
}

function probeAudioDuration(file: Blob): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (val: number | null) => {
      URL.revokeObjectURL(url);
      resolve(val);
    };
    const timer = window.setTimeout(() => done(null), 3000);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      window.clearTimeout(timer);
      done(Number.isFinite(audio.duration) && audio.duration > 0 ? Math.max(1, Math.round(audio.duration)) : null);
    };
    audio.onerror = () => {
      window.clearTimeout(timer);
      done(null);
    };
    audio.src = url;
  });
}

export function VoiceRecorder({
  voiceId,
  durationSec,
  onChange,
  effect = 'original',
  onEffectChange,
  autoLabel,
}: {
  voiceId: number | null;
  durationSec?: number | null;
  onChange: (id: number | null, durationSec: number | null) => void;
  effect?: VoiceEffect;
  onEffectChange?: (effect: VoiceEffect) => void;
  autoLabel?: string;
}) {
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const discardOnStopRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sampleIdx, setSampleIdx] = useState(0);
  const [bars, setBars] = useState<number[]>([20, 30, 22, 35, 25, 40, 28, 32, 22, 30, 24, 28]);

  const stopMediaResources = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    recorderRef.current = null;
  };

  useEffect(() => {
    return () => {
      discardOnStopRef.current = true;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopMediaResources();
    };
  }, []);

  async function uploadBlob(blob: Blob, filename: string, measuredSec: number | null) {
    if (!blob.size) {
      toast.error('The recording was empty. Please try again.');
      return;
    }
    if (blob.size > MAX_VOICE_BYTES) {
      toast.error('The voice note must be 5 MB or smaller');
      return;
    }
    setBusy(true);
    try {
      const dur = measuredSec ?? (await probeAudioDuration(blob));
      const form = new FormData();
      form.append('file', blob, filename);
      const qs = dur ? `?duration=${encodeURIComponent(String(dur))}` : '';
      const res = await api<{ id: number; duration_sec: number | null }>(`/voices${qs}`, {
        method: 'POST',
        body: form,
      });
      onChange(res.id, res.duration_sec ?? dur ?? null);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  async function startRecording() {
    if (busy || recording) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error('Microphone recording is not supported in this browser. You can upload an audio file instead.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      discardOnStopRef.current = false;

      const mimeType = pickRecorderMime();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const shouldDiscard = discardOnStopRef.current;
        const measured = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
        const type = recorder.mimeType || mimeType || 'audio/webm';
        const chunks = chunksRef.current;
        chunksRef.current = [];
        stopMediaResources();
        setRecording(false);
        setElapsedSec(0);
        if (shouldDiscard) return;
        const ext = type.includes('ogg') ? '.ogg' : type.includes('mp4') ? '.m4a' : '.webm';
        const blob = new Blob(chunks, { type });
        void uploadBlob(blob, `voice${ext}`, measured);
      };

      // Live audio level meter (best-effort; falls back silently if blocked)
      try {
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          const ctx = new Ctx();
          audioCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const sample = () => {
            if (!audioCtxRef.current) return;
            analyser.getByteFrequencyData(data);
            const next: number[] = [];
            for (let i = 0; i < 12; i++) {
              const v = data[i + 1] ?? 0;
              next.push(Math.max(16, Math.min(100, Math.round((v / 255) * 100))));
            }
            setBars(next);
            rafRef.current = window.requestAnimationFrame(sample);
          };
          rafRef.current = window.requestAnimationFrame(sample);
        }
      } catch {
        // Live visualizer optional
      }

      startedAtRef.current = Date.now();
      setElapsedSec(0);
      setRecording(true);
      recorder.start(250);
      timerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setElapsedSec(secs);
        // Auto-stop at 5 minutes so uploads stay well under 5 MB.
        if (secs >= 300 && recorderRef.current?.state === 'recording') {
          recorderRef.current.stop();
        }
      }, 250);
    } catch (err) {
      stopMediaResources();
      setRecording(false);
      const msg = err instanceof Error ? err.message : '';
      if (/denied|notallowed|permission/i.test(msg)) {
        toast.error('Microphone access was blocked. Allow microphone permission in your browser, or upload an audio file.');
      } else {
        toast.error('Could not access your microphone. Please check your device or upload an audio file.');
      }
    }
  }

  function stopAndSave() {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      discardOnStopRef.current = false;
      recorderRef.current.stop();
    }
  }

  function cancelRecording() {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      discardOnStopRef.current = true;
      recorderRef.current.stop();
    } else {
      stopMediaResources();
      setRecording(false);
      setElapsedSec(0);
    }
  }

  function handleFilePick(file?: File) {
    if (!file) return;
    void uploadBlob(file, file.name || 'voice.ogg', null);
  }

  return (
    <div>
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_EXT}
        hidden
        onChange={(e) => {
          handleFilePick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {recording ? (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/8 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="relative flex size-3 shrink-0">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-rose-500 opacity-75" />
                <span className="relative inline-flex size-3 rounded-full bg-rose-500" />
              </span>
              <div>
                <p className="text-sm font-semibold text-rose-600 dark:text-rose-300">
                  Recording voice note · <span className="tabular-nums">{formatDuration(elapsedSec)}</span>
                </p>
                <p className="text-[11px] text-muted">Speak clearly, then click Stop &amp; save</p>
              </div>
            </div>

            <div className="flex items-center gap-1" aria-hidden="true">
              {bars.map((h, i) => (
                <span
                  key={i}
                  className="w-1 rounded-full bg-rose-500 transition-all duration-75"
                  style={{ height: `${Math.max(5, Math.round((h / 100) * 24))}px` }}
                />
              ))}
            </div>

            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={cancelRecording}>
                Cancel
              </Button>
              <Button variant="danger" size="sm" icon={Square} onClick={stopAndSave}>
                Stop &amp; save
              </Button>
            </div>
          </div>
        </div>
      ) : busy ? (
        <div className="flex items-center justify-center gap-2.5 rounded-xl border border-line bg-subtle/60 px-4 py-5 text-sm text-muted">
          <LoaderCircle className="size-4 animate-spin text-accent" />
          <span>Processing &amp; saving voice note…</span>
        </div>
      ) : voiceId ? (
        <div className="space-y-3 rounded-xl border border-line bg-subtle/40 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-ink">
              <span className="grid size-7 place-items-center rounded-lg bg-accent-soft text-accent">
                <Volume2 className="size-4" />
              </span>
              <span>
                Voice note ready
                {durationSec ? <span className="ml-1.5 text-muted tabular-nums">({formatDuration(durationSec)})</span> : null}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button variant="secondary" size="sm" icon={RotateCcw} onClick={startRecording}>
                Re-record
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={Trash2}
                aria-label="Remove voice note"
                onClick={() => onChange(null, null)}
              />
            </div>
          </div>

          {onEffectChange && (
            <div className="rounded-lg border border-line bg-surface/80 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <Sparkles className="size-3.5 text-accent" />
                  Voice changer
                </label>
                {effect === 'auto' && (
                  <button
                    type="button"
                    onClick={() => setSampleIdx((n) => (n + 1) % AUTO_PREVIEW_LABELS.length)}
                    className="inline-flex items-center gap-1 rounded-md border border-line bg-subtle/70 px-2 py-0.5 text-[11px] font-medium text-ink hover:border-accent"
                  >
                    <Shuffle className="size-3 text-accent" />
                    Preview Group #{sampleIdx + 1} ({AUTO_PREVIEW_LABELS[sampleIdx]})
                  </button>
                )}
              </div>
              <select
                className="field mt-1.5 py-1.5 text-xs"
                aria-label="Voice changer effect"
                value={effect}
                onChange={(e) => onEffectChange(e.target.value as VoiceEffect)}
              >
                {VOICE_EFFECT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.value === 'auto' && autoLabel ? autoLabel : opt.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-muted">
                {effect === 'auto'
                  ? 'Every group automatically receives a uniquely modified voice (no two groups sound the same). Hit Play below to audition sample voices.'
                  : VOICE_EFFECT_OPTIONS.find((o) => o.value === effect)?.hint}
              </p>
            </div>
          )}

          <audio
            key={`${voiceId}-${effect}-${effect === 'auto' ? sampleIdx : 0}`}
            controls
            preload="metadata"
            src={apiUrl(
              `/voices/${voiceId}${
                effect && effect !== 'original'
                  ? `?effect=${encodeURIComponent(effect)}${effect === 'auto' ? `&sample=${sampleIdx}` : ''}`
                  : ''
              }`,
            )}
            className="h-9 w-full"
          />
        </div>
      ) : (
        <div
          className={cx(
            'flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-dashed border-line px-4 py-4 transition-colors hover:border-accent/60 hover:bg-subtle/40',
          )}
        >
          <div className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
              <Mic className="size-5" />
            </span>
            <div>
              <p className="text-sm font-medium text-ink">Record or upload a voice note</p>
              <p className="text-xs text-muted">Sent as a native Telegram voice bubble · up to 5 MB</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" icon={Mic} onClick={startRecording}>
              Record voice
            </Button>
            <Button variant="secondary" size="sm" icon={Upload} onClick={() => fileInputRef.current?.click()}>
              Upload audio
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
