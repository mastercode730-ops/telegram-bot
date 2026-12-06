import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Download,
  EyeOff,
  FileText,
  Film,
  Image as ImageIcon,
  KeyRound,
  LoaderCircle,
  Lock,
  LogOut,
  Megaphone,
  Mic,
  Music,
  Paperclip,
  Pin,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  SendHorizontal,
  Settings,
  Smartphone,
  Sparkles,
  Square,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { VOICE_EFFECT_OPTIONS, formatDuration } from '../components/VoiceRecorder';
import { useToast } from '../components/toast';
import { Avatar, Badge, Button, ConfirmButton, cx, ErrorBox, Field, Skeleton } from '../components/ui';
import { api, apiUrl, query } from '../lib/api';
import { ROLE_LABELS, useAuth } from '../lib/auth';
import type { TelegramAccountStatus, TgDialogItem, TgMessageItem, VoiceEffect } from '../lib/types';

const CHAT_FILTERS = [
  ['all', 'All'],
  ['portal_only', 'Portal-only'],
  ['users', 'Private'],
  ['groups', 'Groups'],
  ['channels', 'Channels'],
  ['unread', 'Unread'],
] as const;

type ChatFilter = (typeof CHAT_FILTERS)[number][0];

type ReplyKind = 'auto' | 'photo' | 'video' | 'voice' | 'audio' | 'document';

interface PendingAttachment {
  file: Blob;
  filename: string;
  kind: ReplyKind;
  previewUrl: string | null;
  mime: string;
  size: number;
  durationSec?: number | null;
}

const MAX_MEDIA_BYTES = 15 * 1024 * 1024;

const formatBytes = (bytes: number) =>
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const shortTime = (value: string | null) => {
  if (!value) return '';
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

const dayName = (value: string) =>
  new Date(value).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function pickRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return undefined;
  return ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) =>
    MediaRecorder.isTypeSupported(m),
  );
}

function peerNumericHash(peerId: string): number {
  let h = 0;
  for (let i = 0; i < peerId.length; i++) h = (h * 31 + peerId.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function ConnectTelegramPanel({
  account,
  isSelf,
  onConnected,
}: {
  account: TelegramAccountStatus;
  isSelf: boolean;
  onConnected: () => void;
}) {
  const toast = useToast();
  const [method, setMethod] = useState<'qr' | 'phone'>('qr');
  const [loginId, setLoginId] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [code, setCode] = useState('');
  const [phoneStep, setPhoneStep] = useState<'phone' | 'code'>('phone');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [polling, setPolling] = useState(false);

  const startQr = useMutation({
    mutationFn: () =>
      api<{ loginId: string; qrDataUrl: string; expiresAt: string }>('/telegram-client/login/qr/start', {
        method: 'POST',
        body: { adminId: account.adminId },
      }),
    onSuccess: (res) => {
      setLoginId(res.loginId);
      setQrDataUrl(res.qrDataUrl);
      setNeedsPassword(false);
      setPolling(true);
    },
    onError: toast.error,
  });

  // Poll QR login status every 2.5s while active.
  useEffect(() => {
    if (!polling || !loginId || needsPassword) return;
    let active = true;
    const timer = window.setInterval(async () => {
      if (!active) return;
      try {
        const res = await api<{
          status: 'pending' | 'password_required' | 'connected';
          qrDataUrl?: string;
          account?: TelegramAccountStatus;
        }>('/telegram-client/login/qr/poll', {
          method: 'POST',
          body: { adminId: account.adminId, loginId },
        });
        if (!active) return;
        if (res.status === 'connected') {
          setPolling(false);
          setQrDataUrl(null);
          toast.success('Telegram account connected!');
          onConnected();
        } else if (res.status === 'password_required') {
          setPolling(false);
          setNeedsPassword(true);
        } else if (res.qrDataUrl) {
          setQrDataUrl(res.qrDataUrl);
        }
      } catch (err) {
        if (!active) return;
        setPolling(false);
        setQrDataUrl(null);
        setLoginId(null);
        toast.error(err);
      }
    }, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [polling, loginId, needsPassword, account.adminId, onConnected, toast]);

  const sendCode = useMutation({
    mutationFn: () =>
      api<{ loginId: string; phoneNumber: string }>('/telegram-client/login/phone/start', {
        method: 'POST',
        body: { adminId: account.adminId, phoneNumber: phoneNumber.trim() },
      }),
    onSuccess: (res) => {
      setLoginId(res.loginId);
      setPhoneStep('code');
      toast.success('Verification code sent to Telegram');
    },
    onError: toast.error,
  });

  const verifyCode = useMutation({
    mutationFn: () =>
      api<{ status: 'password_required' | 'connected' }>('/telegram-client/login/phone/verify', {
        method: 'POST',
        body: { adminId: account.adminId, loginId, code: code.trim() },
      }),
    onSuccess: (res) => {
      if (res.status === 'password_required') {
        setNeedsPassword(true);
      } else {
        toast.success('Telegram account connected!');
        onConnected();
      }
    },
    onError: toast.error,
  });

  const submitPwd = useMutation({
    mutationFn: () =>
      api<{ status: 'connected' }>('/telegram-client/login/password', {
        method: 'POST',
        body: { adminId: account.adminId, loginId, password },
      }),
    onSuccess: () => {
      setPassword('');
      setNeedsPassword(false);
      toast.success('Telegram account connected!');
      onConnected();
    },
    onError: toast.error,
  });

  return (
    <div className="grid h-full place-items-center overflow-y-auto p-6">
      <div className="card w-full max-w-md space-y-5 p-6">
        <div className="text-center">
          <span className="mx-auto mb-3 grid size-14 place-items-center rounded-2xl bg-linear-to-br from-blue-500 to-indigo-600 text-white shadow-lg shadow-blue-600/25">
            <Send className="size-7" />
          </span>
          <h2 className="text-lg font-semibold">
            {isSelf ? 'Connect your Telegram account' : `Connect Telegram for ${account.username}`}
          </h2>
          <p className="mt-1 text-xs text-muted">
            Link once to view and reply to all personal DMs, groups, and channels directly from this portal.
          </p>
          {(account.assignedTelegramId || account.assignedTelegramUsername) && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-line bg-subtle px-3 py-1 text-xs font-medium text-ink">
              Expected account:{' '}
              {account.assignedTelegramUsername ? `@${account.assignedTelegramUsername}` : ''}
              {account.assignedTelegramUsername && account.assignedTelegramId ? ' · ' : ''}
              {account.assignedTelegramId ? `ID ${account.assignedTelegramId}` : ''}
            </p>
          )}
          {account.lastError && (
            <p className="mt-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
              {account.lastError}
            </p>
          )}
        </div>

        {needsPassword ? (
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              submitPwd.mutate();
            }}
            className="space-y-4"
          >
            <Field label="Telegram 2FA Cloud Password" hint="Your account has Two-Step Verification enabled.">
              <input
                className="field"
                type="password"
                autoFocus
                placeholder="Enter your Telegram 2FA password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </Field>
            <div className="flex gap-2">
              <Button
                variant="secondary"
                className="flex-1"
                onClick={() => {
                  setNeedsPassword(false);
                  setLoginId(null);
                  setQrDataUrl(null);
                  setPhoneStep('phone');
                }}
              >
                Start over
              </Button>
              <Button type="submit" icon={KeyRound} loading={submitPwd.isPending} className="flex-1">
                Verify password
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex gap-1 rounded-xl bg-subtle p-1">
              <button
                type="button"
                onClick={() => {
                  setMethod('qr');
                  setPolling(false);
                }}
                className={cx(
                  'inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium',
                  method === 'qr' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
                )}
              >
                <QrCode className="size-3.5" /> Scan QR Code
              </button>
              <button
                type="button"
                onClick={() => {
                  setMethod('phone');
                  setPolling(false);
                }}
                className={cx(
                  'inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium',
                  method === 'phone' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
                )}
              >
                <Smartphone className="size-3.5" /> Phone &amp; OTP
              </button>
            </div>

            {method === 'qr' ? (
              <div className="space-y-4 text-center">
                {qrDataUrl ? (
                  <>
                    <div className="mx-auto inline-block overflow-hidden rounded-2xl border border-line bg-white p-3 shadow-sm">
                      <img src={qrDataUrl} alt="Telegram Login QR Code" className="size-56" />
                    </div>
                    <ol className="space-y-1 text-left text-xs text-muted">
                      <li>1. Open Telegram on your phone</li>
                      <li>
                        2. Go to <b className="text-ink">Settings → Devices → Link Desktop Device</b>
                      </li>
                      <li>3. Point your phone at this QR code to connect instantly</li>
                    </ol>
                    <div className="flex items-center justify-center gap-2 text-xs text-accent">
                      <LoaderCircle className="size-3.5 animate-spin" />
                      <span>Waiting for scan…</span>
                    </div>
                  </>
                ) : (
                  <Button icon={QrCode} loading={startQr.isPending} onClick={() => startQr.mutate()} className="w-full">
                    Generate Telegram QR Code
                  </Button>
                )}
              </div>
            ) : phoneStep === 'phone' ? (
              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  sendCode.mutate();
                }}
                className="space-y-4"
              >
                <Field label="Phone number" hint="Include country code, e.g. +919876543210">
                  <input
                    className="field"
                    type="tel"
                    placeholder="+919876543210"
                    value={phoneNumber}
                    onChange={(e) => setPhoneNumber(e.target.value)}
                    required
                  />
                </Field>
                <Button type="submit" icon={Smartphone} loading={sendCode.isPending} className="w-full">
                  Send OTP to Telegram
                </Button>
              </form>
            ) : (
              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  verifyCode.mutate();
                }}
                className="space-y-4"
              >
                <Field label="Verification code" hint={`Check your Telegram app for the login code sent to ${phoneNumber}`}>
                  <input
                    className="field text-center text-lg tracking-widest"
                    type="text"
                    inputMode="numeric"
                    autoFocus
                    placeholder="12345"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    required
                  />
                </Field>
                <div className="flex gap-2">
                  <Button variant="secondary" className="flex-1" onClick={() => setPhoneStep('phone')}>
                    Back
                  </Button>
                  <Button type="submit" loading={verifyCode.isPending} className="flex-1">
                    Verify &amp; connect
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function TgMedia({ adminId, peerId, m }: { adminId: number; peerId: string; m: TgMessageItem }) {
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  if (!m.hasMedia) return null;

  const src = apiUrl(`/telegram-client/chats/${encodeURIComponent(peerId)}/media/${m.id}${query({ adminId })}`);
  const downloadHref = apiUrl(
    `/telegram-client/chats/${encodeURIComponent(peerId)}/media/${m.id}${query({ adminId, download: 1 })}`,
  );

  if (!m.inlineType || broken) {
    return (
      <a href={downloadHref} download className="flex items-center gap-2.5 rounded-xl bg-black/8 p-2 hover:bg-black/12">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-black/10">
          <FileText className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium">{m.fileName ?? 'Attachment'}</span>
          {m.fileSize ? <span className="block text-[11px] opacity-75">{formatBytes(m.fileSize)}</span> : null}
        </span>
        <Download className="size-4 shrink-0" />
      </a>
    );
  }

  if (m.inlineType.startsWith('image/')) {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="block">
        <img
          src={src}
          alt={m.fileName ?? 'Photo'}
          loading="lazy"
          onError={() => setBroken(true)}
          className={cx('rounded-xl object-contain', m.kind === 'sticker' ? 'size-32' : 'max-h-72 min-h-20 w-full min-w-40 bg-black/5')}
        />
      </a>
    );
  }

  if (!open) {
    const label = m.kind === 'voice' ? '🎤 Voice message' : m.kind === 'audio' ? '🎵 Audio' : '🎬 Video';
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full min-w-48 items-center gap-2 rounded-xl bg-black/8 px-3 py-2 text-left text-xs font-medium hover:bg-black/15"
      >
        ▶ {label}
        {m.duration ? <span className="opacity-70">{formatDuration(m.duration)}</span> : null}
      </button>
    );
  }

  return m.inlineType.startsWith('audio/') ? (
    <audio src={src} controls autoPlay onError={() => setBroken(true)} className="w-64 max-w-full" />
  ) : (
    <video src={src} controls autoPlay playsInline onError={() => setBroken(true)} className="max-h-72 w-full rounded-xl" />
  );
}

function TgComposer({
  adminId,
  peerId,
  peerTitle,
  onSent,
}: {
  adminId: number;
  peerId: string;
  peerTitle: string;
  onSent: () => void;
}) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [voiceEffect, setVoiceEffect] = useState<VoiceEffect>('original');
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [bars, setBars] = useState<number[]>([22, 34, 24, 38, 28, 42, 30, 34, 24, 32]);

  const mediaInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const discardRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const stopResources = () => {
    if (timerRef.current !== null) (window.clearInterval(timerRef.current), (timerRef.current = null));
    if (rafRef.current !== null) (window.cancelAnimationFrame(rafRef.current), (rafRef.current = null));
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    recorderRef.current = null;
  };

  useEffect(() => {
    return () => {
      discardRef.current = true;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopResources();
    };
  }, []);

  useEffect(() => {
    const url = attachment?.previewUrl;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [attachment?.previewUrl]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) setMenuOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const stageFile = (file: File, forced: ReplyKind = 'auto') => {
    if (file.size > MAX_MEDIA_BYTES) return toast.error('Attachment must be 15 MB or smaller');
    const mime = file.type || '';
    let kind: ReplyKind = forced;
    if (kind === 'auto') {
      if (mime.startsWith('image/') && file.size <= 10 * 1024 * 1024) kind = 'photo';
      else if (mime.startsWith('video/')) kind = 'video';
      else if (mime.startsWith('audio/')) kind = 'audio';
      else kind = 'document';
    }
    const previewUrl =
      mime.startsWith('image/') || mime.startsWith('audio/') || kind === 'voice' ? URL.createObjectURL(file) : null;
    setAttachment({ file, filename: file.name || 'attachment', kind, previewUrl, mime, size: file.size });
    setMenuOpen(false);
  };

  async function startRecording() {
    if (recording || send.isPending) return;
    setMenuOpen(false);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error('Microphone recording is not supported in this browser. Attach an audio file instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      discardRef.current = false;
      const mimeType = pickRecorderMime();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const shouldDiscard = discardRef.current;
        const measured = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
        const type = recorder.mimeType || mimeType || 'audio/webm';
        const chunks = chunksRef.current;
        chunksRef.current = [];
        stopResources();
        setRecording(false);
        setElapsedSec(0);
        if (shouldDiscard) return;
        const ext = type.includes('ogg') ? '.ogg' : type.includes('mp4') ? '.m4a' : '.webm';
        const blob = new Blob(chunks, { type });
        if (!blob.size) return toast.error('Recording was empty. Try again.');
        setAttachment({
          file: blob,
          filename: `voice${ext}`,
          kind: 'voice',
          previewUrl: URL.createObjectURL(blob),
          mime: type,
          size: blob.size,
          durationSec: measured,
        });
      };

      try {
        const Ctx =
          window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          const ctx = new Ctx();
          audioCtxRef.current = ctx;
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          ctx.createMediaStreamSource(stream).connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            if (!audioCtxRef.current) return;
            analyser.getByteFrequencyData(data);
            const next: number[] = [];
            for (let i = 0; i < 10; i++) next.push(Math.max(18, Math.min(100, Math.round(((data[i + 1] ?? 0) / 255) * 100))));
            setBars(next);
            rafRef.current = window.requestAnimationFrame(tick);
          };
          rafRef.current = window.requestAnimationFrame(tick);
        }
      } catch {
        // Optional visualizer
      }

      startedAtRef.current = Date.now();
      setElapsedSec(0);
      setRecording(true);
      recorder.start(250);
      timerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setElapsedSec(secs);
        if (secs >= 300 && recorderRef.current?.state === 'recording') recorderRef.current.stop();
      }, 250);
    } catch {
      stopResources();
      setRecording(false);
      toast.error('Microphone access denied or unavailable.');
    }
  }

  const stopRecording = (discard = false) => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      discardRef.current = discard;
      recorderRef.current.stop();
    } else {
      stopResources();
      setRecording(false);
      setElapsedSec(0);
    }
  };

  const send = useMutation({
    mutationFn: async (payload: { message: string; pending: PendingAttachment | null }) => {
      if (payload.pending) {
        const form = new FormData();
        form.append('file', payload.pending.file, payload.pending.filename);
        if (payload.message.trim()) form.append('caption', payload.message.trim());
        const qs = query({
          adminId,
          kind: payload.pending.kind,
          duration: payload.pending.durationSec ?? undefined,
          voiceEffect: payload.pending.kind === 'voice' ? voiceEffect : undefined,
        });
        return api(`/telegram-client/chats/${encodeURIComponent(peerId)}/media${qs}`, { method: 'POST', body: form });
      }
      return api(`/telegram-client/chats/${encodeURIComponent(peerId)}/messages`, {
        method: 'POST',
        body: { adminId, text: payload.message },
      });
    },
    onSuccess: () => {
      setText('');
      setAttachment(null);
      setVoiceEffect('original');
      onSent();
    },
    onError: toast.error,
  });

  const maxLen = attachment ? 1024 : 4096;
  const canSend = !send.isPending && !recording && text.length <= maxLen && (Boolean(attachment) || Boolean(text.trim()));
  const submit = () => {
    if (canSend) send.mutate({ message: text, pending: attachment });
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(e.clipboardData?.items ?? []).find((i) => i.kind === 'file')?.getAsFile();
    if (pasted) {
      e.preventDefault();
      stageFile(pasted, 'auto');
    }
  };

  const handleDrop = (e: DragEvent<HTMLFormElement>) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer?.files?.[0];
    if (f) stageFile(f, 'auto');
  };

  return (
    <form
      onSubmit={(e) => (e.preventDefault(), submit())}
      onDragOver={(e) => (e.preventDefault(), setDragOver(true))}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      className={cx('border-t border-line bg-surface px-4 py-3 sm:px-6', dragOver && 'bg-accent-soft/50 ring-2 ring-accent/40 ring-inset')}
    >
      <input ref={mediaInputRef} type="file" accept="image/*,video/*" hidden onChange={(e) => (e.target.files?.[0] && stageFile(e.target.files[0], 'auto'), (e.target.value = ''))} />
      <input ref={docInputRef} type="file" hidden onChange={(e) => (e.target.files?.[0] && stageFile(e.target.files[0], 'document'), (e.target.value = ''))} />
      <input ref={audioInputRef} type="file" accept="audio/*,.ogg,.webm,.mp3,.m4a,.wav,.aac" hidden onChange={(e) => (e.target.files?.[0] && stageFile(e.target.files[0], 'voice'), (e.target.value = ''))} />

      <div className="mx-auto max-w-4xl space-y-2.5">
        {recording && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5">
            <div className="flex items-center gap-2.5">
              <span className="relative flex size-3 shrink-0">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-rose-500 opacity-75" />
                <span className="relative inline-flex size-3 rounded-full bg-rose-500" />
              </span>
              <span className="text-sm font-semibold text-rose-600 dark:text-rose-300">
                Recording voice note · <span className="tabular-nums">{formatDuration(elapsedSec)}</span>
              </span>
            </div>
            <div className="flex items-center gap-1" aria-hidden="true">
              {bars.map((h, i) => (
                <span key={i} className="w-1 rounded-full bg-rose-500" style={{ height: `${Math.max(5, Math.round((h / 100) * 20))}px` }} />
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => stopRecording(true)}>
                Cancel
              </Button>
              <Button variant="danger" size="sm" icon={Square} onClick={() => stopRecording(false)}>
                Stop
              </Button>
            </div>
          </div>
        )}

        {attachment && !recording && (
          <div className="rounded-xl border border-line bg-subtle/60 p-2.5">
            <div className="flex items-center gap-3">
              {attachment.kind === 'photo' && attachment.previewUrl ? (
                <img src={attachment.previewUrl} alt="Preview" className="size-14 shrink-0 rounded-lg border border-line object-cover" />
              ) : (
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
                  {attachment.kind === 'voice' ? (
                    <Mic className="size-5" />
                  ) : attachment.kind === 'video' ? (
                    <Film className="size-5" />
                  ) : attachment.kind === 'audio' ? (
                    <Music className="size-5" />
                  ) : (
                    <FileText className="size-5" />
                  )}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="truncate text-xs font-semibold text-ink">
                    {attachment.kind === 'voice'
                      ? `Voice note${attachment.durationSec ? ` (${formatDuration(attachment.durationSec)})` : ''}`
                      : attachment.filename}
                  </p>
                  <span className="text-[11px] text-muted">{formatBytes(attachment.size)}</span>
                  {attachment.kind === 'voice' && (
                    <>
                      <label className="inline-flex items-center gap-1 text-[11px] text-muted">
                        <Sparkles className="size-3 text-accent" />
                        <select
                          className="rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink"
                          aria-label="Voice changer"
                          value={voiceEffect}
                          onChange={(e) => setVoiceEffect(e.target.value as VoiceEffect)}
                        >
                          {VOICE_EFFECT_OPTIONS.filter((o) => o.value !== 'auto').map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.shortLabel}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        onClick={() => (setAttachment(null), void startRecording())}
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-muted hover:text-ink"
                      >
                        <RotateCcw className="size-3" /> Re-record
                      </button>
                    </>
                  )}
                </div>
                {(attachment.kind === 'voice' || attachment.kind === 'audio') && attachment.previewUrl && (
                  <audio controls preload="metadata" src={attachment.previewUrl} className="mt-1.5 h-8 w-full max-w-sm" />
                )}
              </div>
              <button type="button" onClick={() => setAttachment(null)} aria-label="Remove attachment" className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-ink">
                <X className="size-4" />
              </button>
            </div>
          </div>
        )}

        <div className="flex items-end gap-2">
          <div ref={menuRef} className="relative shrink-0">
            <button
              type="button"
              disabled={send.isPending || recording}
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="Attach photo, video, audio or file"
              className={cx(
                'grid size-11 place-items-center rounded-xl border border-line bg-subtle/60 text-muted hover:border-accent hover:text-ink disabled:opacity-50',
                menuOpen && 'border-accent bg-accent-soft text-accent',
              )}
            >
              <Paperclip className="size-5" />
            </button>
            {menuOpen && (
              <div className="absolute bottom-13 left-0 z-30 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1.5 shadow-xl">
                <button type="button" onClick={() => mediaInputRef.current?.click()} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink hover:bg-subtle">
                  <ImageIcon className="size-4 text-blue-500" /> Photo or Video
                </button>
                <button type="button" onClick={() => docInputRef.current?.click()} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink hover:bg-subtle">
                  <FileText className="size-4 text-emerald-500" /> Document / File
                </button>
                <button type="button" onClick={() => audioInputRef.current?.click()} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink hover:bg-subtle">
                  <Music className="size-4 text-violet-500" /> Upload Voice / Audio
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={send.isPending}
            onClick={() => (recording ? stopRecording(false) : void startRecording())}
            aria-label={recording ? 'Stop recording' : 'Record voice note'}
            className={cx(
              'grid size-11 shrink-0 place-items-center rounded-xl border transition-colors disabled:opacity-50',
              recording ? 'border-rose-500 bg-rose-500 text-white' : 'border-line bg-subtle/60 text-muted hover:border-accent hover:text-ink',
            )}
          >
            {recording ? <Square className="size-4" /> : <Mic className="size-5" />}
          </button>

          <textarea
            className="field max-h-44 min-h-11 flex-1 resize-none py-2.5"
            rows={Math.min(5, text.split('\n').length)}
            placeholder={attachment ? 'Add a caption (optional)…' : `Message ${peerTitle}…`}
            value={text}
            readOnly={send.isPending}
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) {
                e.preventDefault();
                submit();
              }
            }}
          />

          <Button type="submit" icon={SendHorizontal} loading={send.isPending} disabled={!canSend} className="h-11 px-4">
            <span className="hidden sm:inline">Send</span>
          </Button>
        </div>
      </div>
    </form>
  );
}

export default function TelegramChats() {
  const { user, isSuperAdmin } = useAuth();
  const toast = useToast();
  const client = useQueryClient();

  const [selectedAdminId, setSelectedAdminId] = useState<number | null>(null);
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ChatFilter>('all');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');

  useEffect(() => {
    const t = window.setTimeout(() => setTerm(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);

  const accountsQuery = useQuery({
    queryKey: ['tg-accounts'],
    queryFn: () => api<{ appConfigured: boolean; accounts: TelegramAccountStatus[] }>('/telegram-client/accounts'),
    refetchInterval: 15_000,
  });

  const accounts = accountsQuery.data?.accounts ?? [];
  const appConfigured = accountsQuery.data?.appConfigured ?? false;

  // Auto-select first connected account (or own account for Admins).
  useEffect(() => {
    if (!accounts.length) return;
    if (selectedAdminId && accounts.some((a) => a.adminId === selectedAdminId)) return;
    const preferred = accounts.find((a) => a.adminId === user.id && a.connected) ?? accounts.find((a) => a.connected) ?? accounts[0];
    setSelectedAdminId(preferred.adminId);
  }, [accounts, selectedAdminId, user.id]);

  const activeAccount = accounts.find((a) => a.adminId === selectedAdminId) ?? accounts[0] ?? null;

  // Reset selected peer when switching monitored Admin account.
  useEffect(() => {
    setSelectedPeerId(null);
  }, [activeAccount?.adminId]);

  const dialogsQuery = useQuery({
    queryKey: ['tg-dialogs', activeAccount?.adminId, filter, term],
    queryFn: () =>
      api<{ items: TgDialogItem[] }>(
        `/telegram-client/dialogs${query({
          adminId: activeAccount!.adminId,
          filter,
          search: term || undefined,
          limit: 100,
        })}`,
      ),
    enabled: Boolean(activeAccount?.connected),
    placeholderData: keepPreviousData,
    refetchInterval: 6000,
  });

  const messagesQuery = useQuery({
    queryKey: ['tg-messages', activeAccount?.adminId, selectedPeerId],
    queryFn: () =>
      api<{
        peer: { peerId: string; title: string; username: string | null; type: TgDialogItem['type']; portalOnly?: boolean };
        messages: TgMessageItem[];
      }>(`/telegram-client/chats/${encodeURIComponent(selectedPeerId!)}/messages${query({ adminId: activeAccount!.adminId, limit: 60 })}`),
    enabled: Boolean(activeAccount?.connected && selectedPeerId),
    placeholderData: keepPreviousData,
    refetchInterval: 4000,
  });

  const toggleAutoPortalOnly = useMutation({
    mutationFn: (enabled: boolean) =>
      api<TelegramAccountStatus>('/telegram-client/portal-only', {
        method: 'PUT',
        body: { adminId: activeAccount!.adminId, enabled },
      }),
    onSuccess: (res) => {
      toast.success(
        res.autoPortalOnly
          ? 'Auto Portal-Only ON — all new private chats will stay only on our portal'
          : 'Auto Portal-Only turned off',
      );
      client.invalidateQueries({ queryKey: ['tg-accounts'] });
    },
    onError: toast.error,
  });

  const toggleChatPortalOnly = useMutation({
    mutationFn: ({ peerId, enabled }: { peerId: string; enabled: boolean }) =>
      api<{ portalOnly: boolean; archivedCount: number; hiddenOnTelegram: number }>(
        `/telegram-client/chats/${encodeURIComponent(peerId)}/portal-only`,
        {
          method: 'PUT',
          body: { adminId: activeAccount!.adminId, enabled },
        },
      ),
    onSuccess: (res) => {
      if (res.portalOnly) {
        toast.success(
          `Portal-Only ON! Saved ${res.archivedCount} message${res.archivedCount === 1 ? '' : 's'} to portal and hid them from your Telegram app.`,
        );
      } else {
        toast.success('Portal-Only turned off for this chat');
      }
      client.invalidateQueries({ queryKey: ['tg-dialogs'] });
      client.invalidateQueries({ queryKey: ['tg-messages'] });
    },
    onError: toast.error,
  });

  const disconnect = useMutation({
    mutationFn: (adminId: number) =>
      api('/telegram-client/disconnect', { method: 'POST', body: { adminId } }),
    onSuccess: () => {
      toast.success('Telegram account disconnected');
      setSelectedPeerId(null);
      client.invalidateQueries({ queryKey: ['tg-accounts'] });
    },
    onError: toast.error,
  });

  const scrollerRef = useRef<HTMLDivElement>(null);
  const lastMsgId = messagesQuery.data?.messages.at(-1)?.id ?? 0;
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [selectedPeerId, lastMsgId]);

  if (accountsQuery.isPending) {
    return (
      <div className="p-6">
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (accountsQuery.error) {
    return (
      <div className="p-6">
        <ErrorBox error={accountsQuery.error} onRetry={() => accountsQuery.refetch()} />
      </div>
    );
  }

  if (!appConfigured) {
    return (
      <div className="grid h-full place-items-center p-6">
        <div className="card max-w-md space-y-4 p-6 text-center">
          <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
            <Settings className="size-7" />
          </span>
          <h2 className="text-lg font-semibold">Telegram Client API Not Configured</h2>
          <p className="text-sm text-muted">
            {isSuperAdmin
              ? 'Enter your free Telegram API ID & API Hash (from my.telegram.org) once in Settings to unlock personal Telegram chats for Admins.'
              : 'Ask your Super Admin to configure the Telegram API ID & API Hash in Settings once to activate this menu.'}
          </p>
          {isSuperAdmin && (
            <Link to="/settings">
              <Button icon={Settings}>Open Settings</Button>
            </Link>
          )}
        </div>
      </div>
    );
  }

  if (!activeAccount) {
    return (
      <div className="grid h-full place-items-center p-6">
        <div className="card max-w-md space-y-3 p-6 text-center">
          <Send className="mx-auto size-10 text-accent" />
          <h2 className="text-base font-semibold">No Telegram-enabled Admins yet</h2>
          <p className="text-sm text-muted">
            Set an Admin&apos;s Telegram User ID or @username in <b>Users &amp; Roles</b> to unlock their personal Telegram menu.
          </p>
        </div>
      </div>
    );
  }

  const dialogs = dialogsQuery.data?.items ?? [];
  const activeDialog = dialogs.find((d) => d.peerId === selectedPeerId) ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {/* Top account switcher / status bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
            <Send className="size-4 text-accent" /> Telegram
          </span>
          {accounts.length > 1 && (
            <select
              className="field w-auto py-1 text-xs"
              aria-label="Select portal account"
              value={activeAccount.adminId}
              onChange={(e) => setSelectedAdminId(Number(e.target.value))}
            >
              {accounts.map((a) => (
                <option key={a.adminId} value={a.adminId}>
                  {a.username} ({ROLE_LABELS[a.role]}) · {a.connected ? `Connected${a.tgUsername ? ` (@${a.tgUsername})` : ''}` : 'Not linked'}
                </option>
              ))}
            </select>
          )}
          <Badge tone={activeAccount.connected ? 'green' : 'gray'} dot>
            {activeAccount.connected
              ? activeAccount.tgUsername
                ? `@${activeAccount.tgUsername}`
                : [activeAccount.tgFirstName, activeAccount.tgLastName].filter(Boolean).join(' ') || `ID ${activeAccount.tgUserId}`
              : 'Not connected'}
          </Badge>
        </div>

        {activeAccount.connected && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={activeAccount.autoPortalOnly ? 'primary' : 'secondary'}
              size="sm"
              icon={activeAccount.autoPortalOnly ? Lock : EyeOff}
              loading={toggleAutoPortalOnly.isPending}
              title="Automatically keep all new private 1-on-1 Telegram chats on this portal only and hide them from your Telegram app"
              onClick={() => toggleAutoPortalOnly.mutate(!activeAccount.autoPortalOnly)}
            >
              {activeAccount.autoPortalOnly ? 'All Private: Portal-Only ON' : 'Auto Portal-Only: Off'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={RefreshCw}
              loading={dialogsQuery.isFetching}
              onClick={() => {
                void dialogsQuery.refetch();
                if (selectedPeerId) void messagesQuery.refetch();
              }}
            >
              Refresh
            </Button>
            <ConfirmButton
              size="sm"
              icon={LogOut}
              title="Disconnect this Telegram account?"
              message="This logs out the portal's Telegram session for this user. You can reconnect anytime via QR code or OTP."
              confirmLabel="Disconnect"
              onConfirm={async () => {
                await disconnect.mutateAsync(activeAccount.adminId);
              }}
            />
          </div>
        )}
      </div>

      {/* Main content: Connect screen OR full split-pane chats */}
      {!activeAccount.connected ? (
        <div className="min-h-0 flex-1">
          <ConnectTelegramPanel
            key={activeAccount.adminId}
            account={activeAccount}
            isSelf={activeAccount.adminId === user.id}
            onConnected={() => {
              client.invalidateQueries({ queryKey: ['tg-accounts'] });
            }}
          />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] overflow-hidden bg-surface md:grid-cols-[20rem_minmax(0,1fr)] xl:grid-cols-[22rem_minmax(0,1fr)]">
          {/* Left: Dialogs list */}
          <aside className={cx('flex min-h-0 flex-col border-line bg-surface md:border-r', selectedPeerId && 'hidden md:flex')}>
            <div className="space-y-2.5 border-b border-line p-3.5">
              <div className="relative">
                <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
                <input
                  className="field pr-8 pl-9"
                  placeholder="Search all Telegram chats…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                {search && (
                  <button type="button" onClick={() => setSearch('')} className="absolute top-1/2 right-2.5 -translate-y-1/2 p-1 text-muted hover:text-ink">
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
              <div className="flex gap-1 overflow-x-auto rounded-xl bg-subtle p-1">
                {CHAT_FILTERS.map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setFilter(val)}
                    className={cx(
                      'flex-1 rounded-lg px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors',
                      filter === val ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {dialogsQuery.isPending && (
                <div className="space-y-2 p-2">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <Skeleton key={i} className="h-16" />
                  ))}
                </div>
              )}
              {dialogsQuery.error && !dialogsQuery.data && (
                <div className="p-2">
                  <ErrorBox error={dialogsQuery.error} onRetry={() => dialogsQuery.refetch()} />
                </div>
              )}
              {!dialogsQuery.isPending && dialogs.length === 0 && (
                <p className="px-4 py-12 text-center text-sm text-muted">No matching Telegram chats found.</p>
              )}
              <ul className="space-y-1">
                {dialogs.map((d) => {
                  const active = d.peerId === selectedPeerId;
                  return (
                    <li key={d.peerId}>
                      <button
                        type="button"
                        onClick={() => setSelectedPeerId(d.peerId)}
                        className={cx(
                          'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
                          active ? 'bg-accent-soft ring-1 ring-accent/25' : 'hover:bg-subtle/75',
                        )}
                      >
                        <Avatar name={d.title} id={peerNumericHash(d.peerId)} className="size-10 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className={cx('flex min-w-0 items-center gap-1 text-sm', d.unreadCount || active ? 'font-semibold text-ink' : 'font-medium')}>
                              {d.type === 'group' ? (
                                <UsersRound className="size-3.5 shrink-0 text-blue-500" />
                              ) : d.type === 'channel' ? (
                                <Megaphone className="size-3.5 shrink-0 text-violet-500" />
                              ) : (
                                <UserRound className="size-3.5 shrink-0 text-emerald-500" />
                              )}
                              <span className="truncate">{d.title}</span>
                              {d.portalOnly && (
                                <span
                                  title="Portal-Only Mode active (hidden on Telegram app)"
                                  className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                                >
                                  <Lock className="size-2.5" /> Portal
                                </span>
                              )}
                              {d.isPinned && <Pin className="size-3 shrink-0 text-muted" />}
                            </span>
                            <span className="shrink-0 text-[11px] text-muted">{shortTime(d.lastMessageDate)}</span>
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <span className={cx('truncate text-xs', d.unreadCount ? 'font-medium text-ink' : 'text-muted')}>
                              {d.lastMessageOut && <span className="opacity-70">You: </span>}
                              {d.lastMessageText || 'No messages yet'}
                            </span>
                            {d.unreadCount > 0 && (
                              <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-accent px-1.5 text-[11px] font-semibold text-white">
                                {d.unreadCount > 99 ? '99+' : d.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </aside>

          {/* Right: Active chat messages */}
          <section className={cx('flex min-h-0 min-w-0 flex-col bg-bg', !selectedPeerId && 'hidden md:flex')}>
            {!selectedPeerId ? (
              <div className="grid h-full place-items-center p-8 text-center">
                <div className="max-w-xs">
                  <span className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent">
                    <Send className="size-7" />
                  </span>
                  <p className="text-base font-semibold">Select a Telegram chat</p>
                  <p className="mt-1.5 text-sm text-muted">
                    All private DMs, groups, and channels from this Telegram account appear on the left.
                  </p>
                </div>
              </div>
            ) : (
              <>
                <header className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-3 sm:px-6">
                  <button
                    type="button"
                    onClick={() => setSelectedPeerId(null)}
                    aria-label="Back to chats"
                    className="rounded-lg p-2 text-muted hover:bg-subtle md:hidden"
                  >
                    <ArrowLeft className="size-5" />
                  </button>
                  <Avatar name={messagesQuery.data?.peer.title ?? activeDialog?.title ?? 'Chat'} id={peerNumericHash(selectedPeerId)} className="size-10" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-semibold">
                        {messagesQuery.data?.peer.title ?? activeDialog?.title ?? 'Loading…'}
                      </p>
                      <Badge tone="gray">
                        {(messagesQuery.data?.peer.type ?? activeDialog?.type) === 'group'
                          ? 'Group'
                          : (messagesQuery.data?.peer.type ?? activeDialog?.type) === 'channel'
                            ? 'Channel'
                            : 'Private chat'}
                      </Badge>
                      {(messagesQuery.data?.peer.portalOnly || activeDialog?.portalOnly) && (
                        <Badge tone="green">
                          <Lock className="size-3" /> Portal-only
                        </Badge>
                      )}
                    </div>
                    {(messagesQuery.data?.peer.username ?? activeDialog?.username) && (
                      <p className="truncate text-xs text-muted">@{messagesQuery.data?.peer.username ?? activeDialog?.username}</p>
                    )}
                  </div>
                  {(messagesQuery.data?.peer.type ?? activeDialog?.type) === 'user' && selectedPeerId !== '777000' && (
                    <Button
                      variant={messagesQuery.data?.peer.portalOnly || activeDialog?.portalOnly ? 'secondary' : 'primary'}
                      size="sm"
                      icon={messagesQuery.data?.peer.portalOnly || activeDialog?.portalOnly ? Lock : EyeOff}
                      loading={toggleChatPortalOnly.isPending}
                      onClick={() =>
                        toggleChatPortalOnly.mutate({
                          peerId: selectedPeerId,
                          enabled: !(messagesQuery.data?.peer.portalOnly || activeDialog?.portalOnly),
                        })
                      }
                    >
                      {messagesQuery.data?.peer.portalOnly || activeDialog?.portalOnly
                        ? 'Portal-Only ON'
                        : 'Hide on Telegram'}
                    </Button>
                  )}
                </header>

                {(messagesQuery.data?.peer.portalOnly || activeDialog?.portalOnly) && (
                  <div className="flex items-center gap-2 border-b border-emerald-500/20 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-800 dark:text-emerald-200 sm:px-6">
                    <Lock className="size-3.5 shrink-0" />
                    <span>
                      <b>Portal-Only Mode active:</b> All messages here are saved on our portal and automatically hidden from your Telegram app (the other person still sees everything normally).
                    </span>
                  </div>
                )}

                <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
                  <div className="mx-auto max-w-4xl">
                    {messagesQuery.isPending && !messagesQuery.data && <Skeleton className="h-96" />}
                    {messagesQuery.error && !messagesQuery.data && (
                      <ErrorBox error={messagesQuery.error} onRetry={() => messagesQuery.refetch()} />
                    )}
                    {messagesQuery.data && messagesQuery.data.messages.length === 0 && (
                      <p className="py-14 text-center text-sm text-muted">No messages in this chat yet.</p>
                    )}
                    <ul className="space-y-3">
                      {(messagesQuery.data?.messages ?? []).map((m, i, arr) => (
                        <Fragment key={m.id}>
                          {(i === 0 || dayName(arr[i - 1].date) !== dayName(m.date)) && (
                            <li className="py-2 text-center">
                              <span className="rounded-full border border-line bg-surface px-3 py-1 text-[11px] font-medium text-muted shadow-xs">
                                {dayName(m.date)}
                              </span>
                            </li>
                          )}
                          <li className={cx('flex', m.out ? 'justify-end' : 'justify-start')}>
                            <div
                              className={cx(
                                'max-w-[85%] space-y-1.5 rounded-2xl px-4 py-2.5 shadow-sm sm:max-w-[72%]',
                                m.out
                                  ? 'rounded-br-md bg-linear-to-br from-blue-600 to-indigo-600 text-white'
                                  : 'rounded-bl-md border border-line bg-surface text-ink',
                              )}
                            >
                              {!m.out && m.senderName && (
                                <p className="text-[11px] font-semibold text-accent">{m.senderName}</p>
                              )}
                              <TgMedia adminId={activeAccount.adminId} peerId={selectedPeerId} m={m} />
                              {m.text && <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{m.text}</p>}
                              <time className="block text-right text-[10px] opacity-65" dateTime={m.date}>
                                {m.edited ? 'edited · ' : ''}
                                {new Date(m.date).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                              </time>
                            </div>
                          </li>
                        </Fragment>
                      ))}
                    </ul>
                  </div>
                </div>

                <TgComposer
                  key={`${activeAccount.adminId}-${selectedPeerId}`}
                  adminId={activeAccount.adminId}
                  peerId={selectedPeerId}
                  peerTitle={messagesQuery.data?.peer.title ?? activeDialog?.title ?? 'chat'}
                  onSent={() => {
                    void messagesQuery.refetch();
                    void dialogsQuery.refetch();
                  }}
                />
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
