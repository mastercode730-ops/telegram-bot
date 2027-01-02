import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  BadgeCheck,
  CheckCheck,
  Download,
  EyeOff,
  FileText,
  Film,
  Forward,
  Image as ImageIcon,
  KeyRound,
  LoaderCircle,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  Mic,
  MoreVertical,
  Music,
  Paperclip,
  Pencil,
  Phone,
  Pin,
  QrCode,
  RefreshCw,
  Reply,
  RotateCcw,
  Search,
  Send,
  SendHorizontal,
  Settings,
  Smartphone,
  Smile,
  Sparkles,
  Square,
  Trash2,
  UsersRound,
  Video,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type TouchEvent } from 'react';
import { Link } from 'react-router-dom';
import { NativeTelegramCallModal, type NativeTelegramCallSession } from '../components/NativeTelegramCallModal';
import { VOICE_EFFECT_OPTIONS, formatDuration } from '../components/VoiceRecorder';
import { useToast } from '../components/toast';
import { Badge, Button, cx, ErrorBox, Field, Modal, Skeleton, Switch } from '../components/ui';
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

const QUICK_EMOJIS = [
  '😀', '😂', '🥰', '😍', '😎', '🤩', '🤔', '😅',
  '🙏', '👍', '👎', '🔥', '❤️', '💯', '✅', '❌',
  '🎉', '🚀', '⚡', '💰', '📞', '👋', '🤝', '👌',
  '🏏', '🎯', '📌', '⭐', '💬', '🙌', '😉', '😢',
];

// Official Telegram circular avatar gradients
const TG_AVATAR_GRADIENTS = [
  'from-[#FF845E] to-[#D45246]',
  'from-[#FEBB5B] to-[#F68136]',
  'from-[#B694F9] to-[#6C61DF]',
  'from-[#9AD164] to-[#46BA43]',
  'from-[#53EDD6] to-[#28C9B7]',
  'from-[#5CAEFA] to-[#408ACF]',
  'from-[#FF8AAC] to-[#D95574]',
];

// Subtle Telegram-style doodle line-art SVG pattern for the chat wallpaper
const TG_WALLPAPER_SVG_DARK = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240" fill="none" stroke="#ffffff" stroke-opacity="0.065" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M26 30l24-9-8 23-5-9-11-5z"/>` +
    `<circle cx="96" cy="28" r="10"/><path d="M92 28h8M96 24v8"/>` +
    `<path d="M154 22l4 9 10 1-7 7 2 10-9-5-9 5 2-10-7-7 10-1z"/>` +
    `<rect x="196" y="18" width="26" height="20" rx="5"/><circle cx="209" cy="28" r="4"/>` +
    `<path d="M32 92c0-7 6-12 14-12s14 5 14 12-6 12-14 12c-2 0-4 0-6-1l-7 3 2-6c-2-2-3-5-3-8z"/>` +
    `<path d="M108 82c3-5 11-5 14 0 3-5 11-5 14 0 4 6-2 15-14 22-12-7-18-16-14-22z"/>` +
    `<path d="M180 76v22a6 6 0 1 1-4-5.6V82l16-4v16a6 6 0 1 1-4-5.6"/>` +
    `<path d="M22 154a12 12 0 0 1 24 0v6h-4v-6a8 8 0 0 0-16 0v6h-4v-6z"/><rect x="19" y="156" width="6" height="10" rx="2"/><rect x="43" y="156" width="6" height="10" rx="2"/>` +
    `<path d="M98 142l-8 14h10l-4 14 14-18h-10l6-10z"/>` +
    `<rect x="148" y="142" width="24" height="28" rx="4"/><path d="M154 150h12M154 156h12M154 162h8"/>` +
    `<circle cx="208" cy="156" r="13"/><path d="M203 153h.01M213 153h.01M203 160c2 3 8 3 10 0"/>` +
    `<path d="M52 206c0-6 5-10 12-10s12 4 12 10-5 10-12 10h-9l3-4c-4-1-6-3-6-6z"/>` +
    `<path d="M120 196l22-8-7 21-4-8-11-5z"/>` +
    `<path d="M184 200h20v12a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8v-12zM204 203h4a4 4 0 0 1 0 8h-4"/>` +
    `</svg>`,
);

const TG_WALLPAPER_SVG_LIGHT = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240" fill="none" stroke="#3c6e47" stroke-opacity="0.11" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M26 30l24-9-8 23-5-9-11-5z"/>` +
    `<circle cx="96" cy="28" r="10"/><path d="M92 28h8M96 24v8"/>` +
    `<path d="M154 22l4 9 10 1-7 7 2 10-9-5-9 5 2-10-7-7 10-1z"/>` +
    `<rect x="196" y="18" width="26" height="20" rx="5"/><circle cx="209" cy="28" r="4"/>` +
    `<path d="M32 92c0-7 6-12 14-12s14 5 14 12-6 12-14 12c-2 0-4 0-6-1l-7 3 2-6c-2-2-3-5-3-8z"/>` +
    `<path d="M108 82c3-5 11-5 14 0 3-5 11-5 14 0 4 6-2 15-14 22-12-7-18-16-14-22z"/>` +
    `<path d="M180 76v22a6 6 0 1 1-4-5.6V82l16-4v16a6 6 0 1 1-4-5.6"/>` +
    `<path d="M22 154a12 12 0 0 1 24 0v6h-4v-6a8 8 0 0 0-16 0v6h-4v-6z"/><rect x="19" y="156" width="6" height="10" rx="2"/><rect x="43" y="156" width="6" height="10" rx="2"/>` +
    `<path d="M98 142l-8 14h10l-4 14 14-18h-10l6-10z"/>` +
    `<rect x="148" y="142" width="24" height="28" rx="4"/><path d="M154 150h12M154 156h12M154 162h8"/>` +
    `<circle cx="208" cy="156" r="13"/><path d="M203 153h.01M213 153h.01M203 160c2 3 8 3 10 0"/>` +
    `<path d="M52 206c0-6 5-10 12-10s12 4 12 10-5 10-12 10h-9l3-4c-4-1-6-3-6-6z"/>` +
    `<path d="M120 196l22-8-7 21-4-8-11-5z"/>` +
    `<path d="M184 200h20v12a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8v-12zM204 203h4a4 4 0 0 1 0 8h-4"/>` +
    `</svg>`,
);

const formatBytes = (bytes: number) =>
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const formatUnread = (n: number) => {
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '')}K`;
  return String(n);
};

const shortTime = (value: string | null) => {
  if (!value) return '';
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  const diffDays = (now.getTime() - date.getTime()) / 86_400_000;
  if (diffDays < 6) {
    return date.toLocaleDateString(undefined, { weekday: 'short' });
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const dayPill = (value: string) => {
  const d = new Date(value);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
};

const msgTime = (value: string) =>
  new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

function pickRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return undefined;
  return ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) =>
    MediaRecorder.isTypeSupported(m),
  );
}

function peerHash(peerId: string): number {
  let h = 0;
  for (let i = 0; i < peerId.length; i++) h = (h * 31 + peerId.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function initialsOf(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase();
  return (title.trim().slice(0, 2) || '?').toUpperCase();
}

/** Displays the real Telegram profile picture, falling back cleanly to Telegram's iconic gradient avatar. */
function TgAvatar({
  adminId,
  peerId,
  title,
  size = 'md',
}: {
  adminId: number;
  peerId: string;
  title: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [noPhoto, setNoPhoto] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const sz = size === 'sm' ? 'size-9 text-xs' : size === 'lg' ? 'size-12 text-sm' : 'size-10 text-xs';

  useEffect(() => {
    setNoPhoto(false);
    setLoaded(false);
  }, [adminId, peerId]);

  if (peerId === '777000') {
    return (
      <span className={cx('grid shrink-0 place-items-center rounded-full bg-linear-to-b from-[#37AEE2] to-[#1E96C8] text-white shadow-xs', sz)}>
        <Send className="size-1/2 -translate-x-px translate-y-px fill-current" />
      </span>
    );
  }

  const grad = TG_AVATAR_GRADIENTS[peerHash(peerId) % TG_AVATAR_GRADIENTS.length];
  const src = apiUrl(`/telegram-client/chats/${encodeURIComponent(peerId)}/photo${query({ adminId })}`);

  return (
    <span className={cx('relative grid shrink-0 place-items-center overflow-hidden rounded-full bg-linear-to-b font-semibold text-white select-none', grad, sz)}>
      {(!loaded || noPhoto) && <span>{initialsOf(title)}</span>}
      {!noPhoto && (
        <img
          src={src}
          alt={title}
          loading="lazy"
          onLoad={(e) => {
            if (e.currentTarget.naturalWidth > 0) setLoaded(true);
            else setNoPhoto(true);
          }}
          onError={() => setNoPhoto(true)}
          className={cx('absolute inset-0 size-full object-cover', loaded ? 'opacity-100' : 'opacity-0')}
        />
      )}
    </span>
  );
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
      if (res.status === 'password_required') setNeedsPassword(true);
      else {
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
    <div className="grid h-full place-items-center overflow-y-auto bg-[#F4F4F5] p-6 dark:bg-[#0F0F0F]">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-black/8 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#212121]">
        <div className="text-center">
          <span className="mx-auto mb-3 grid size-16 place-items-center rounded-full bg-linear-to-b from-[#37AEE2] to-[#1E96C8] text-white shadow-lg">
            <Send className="size-8 -translate-x-0.5 translate-y-0.5 fill-current" />
          </span>
          <h2 className="text-lg font-semibold">
            {isSelf ? 'Log in to Telegram' : `Connect Telegram for ${account.username}`}
          </h2>
          <p className="mt-1 text-xs text-muted">
            Link once to view and reply to all personal chats, groups, and channels directly here.
          </p>
          {(account.assignedTelegramId || account.assignedTelegramUsername) && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-black/5 px-3 py-1 text-xs font-medium dark:bg-white/10">
              Expected:{' '}
              {account.assignedTelegramUsername ? `@${account.assignedTelegramUsername}` : ''}
              {account.assignedTelegramUsername && account.assignedTelegramId ? ' · ' : ''}
              {account.assignedTelegramId ? `ID ${account.assignedTelegramId}` : ''}
            </p>
          )}
          {account.lastError && (
            <p className="mt-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-500">{account.lastError}</p>
          )}
        </div>

        {needsPassword ? (
          <form onSubmit={(e: FormEvent) => (e.preventDefault(), submitPwd.mutate())} className="space-y-4">
            <Field label="Telegram 2FA Cloud Password" hint="Your account has Two-Step Verification enabled.">
              <input className="field" type="password" autoFocus placeholder="Enter your 2FA password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </Field>
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => (setNeedsPassword(false), setLoginId(null), setQrDataUrl(null), setPhoneStep('phone'))}>
                Start over
              </Button>
              <Button type="submit" icon={KeyRound} loading={submitPwd.isPending} className="flex-1">
                Verify password
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex gap-1 rounded-xl bg-black/5 p-1 dark:bg-white/8">
              <button
                type="button"
                onClick={() => (setMethod('qr'), setPolling(false))}
                className={cx(
                  'inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium',
                  method === 'qr' ? 'bg-white text-slate-900 shadow-sm dark:bg-[#8774E1] dark:text-white' : 'text-muted hover:text-ink',
                )}
              >
                <QrCode className="size-3.5" /> Scan QR Code
              </button>
              <button
                type="button"
                onClick={() => (setMethod('phone'), setPolling(false))}
                className={cx(
                  'inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium',
                  method === 'phone' ? 'bg-white text-slate-900 shadow-sm dark:bg-[#8774E1] dark:text-white' : 'text-muted hover:text-ink',
                )}
              >
                <Smartphone className="size-3.5" /> Phone &amp; OTP
              </button>
            </div>

            {method === 'qr' ? (
              <div className="space-y-4 text-center">
                {qrDataUrl ? (
                  <>
                    <div className="mx-auto inline-block overflow-hidden rounded-2xl bg-white p-3 shadow-md">
                      <img src={qrDataUrl} alt="Telegram Login QR Code" className="size-56" />
                    </div>
                    <ol className="space-y-1 text-left text-xs text-muted">
                      <li>1. Open Telegram on your phone</li>
                      <li>
                        2. Go to <b className="text-ink">Settings → Devices → Link Desktop Device</b>
                      </li>
                      <li>3. Point your phone at this QR code to confirm login</li>
                    </ol>
                    <div className="flex items-center justify-center gap-2 text-xs text-[#3390EC] dark:text-[#8774E1]">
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
              <form onSubmit={(e: FormEvent) => (e.preventDefault(), sendCode.mutate())} className="space-y-4">
                <Field label="Phone number" hint="Include country code, e.g. +919876543210">
                  <input className="field" type="tel" placeholder="+919876543210" value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} required />
                </Field>
                <Button type="submit" icon={Smartphone} loading={sendCode.isPending} className="w-full">
                  Next
                </Button>
              </form>
            ) : (
              <form onSubmit={(e: FormEvent) => (e.preventDefault(), verifyCode.mutate())} className="space-y-4">
                <Field label="Verification code" hint={`We sent a code to your Telegram app (${phoneNumber})`}>
                  <input className="field text-center text-lg tracking-widest" type="text" inputMode="numeric" autoFocus placeholder="12345" value={code} onChange={(e) => setCode(e.target.value)} required />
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
      <a
        href={downloadHref}
        download
        className={cx(
          'flex items-center gap-2.5 rounded-xl p-2 transition-colors',
          m.out ? 'bg-black/15 hover:bg-black/22' : 'bg-black/6 hover:bg-black/12 dark:bg-white/6 dark:hover:bg-white/10',
        )}
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#3390EC] text-white dark:bg-[#8774E1]">
          <FileText className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{m.fileName ?? 'Attachment'}</span>
          {m.fileSize ? <span className="block text-[11px] opacity-70">{formatBytes(m.fileSize)}</span> : null}
        </span>
        <Download className="size-4 shrink-0 opacity-75" />
      </a>
    );
  }

  if (m.inlineType.startsWith('image/')) {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl">
        <img
          src={src}
          alt={m.fileName ?? 'Photo'}
          loading="lazy"
          onError={() => setBroken(true)}
          className={cx('object-contain', m.kind === 'sticker' ? 'size-36' : 'max-h-80 min-h-24 w-full min-w-44 bg-black/10')}
        />
      </a>
    );
  }

  if (!open) {
    const label = m.kind === 'voice' ? 'Voice message' : m.kind === 'audio' ? (m.fileName ?? 'Audio') : 'Video';
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cx(
          'flex w-full min-w-52 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors',
          m.out ? 'bg-black/15 hover:bg-black/22' : 'bg-black/6 hover:bg-black/10 dark:bg-white/8 dark:hover:bg-white/12',
        )}
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#3390EC] text-white dark:bg-[#8774E1]">
          {m.kind === 'video' ? <Film className="size-4" /> : <Mic className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">{label}</p>
          <p className="text-[11px] opacity-70">
            {m.duration ? formatDuration(m.duration) : 'Tap to play'}
          </p>
        </div>
      </button>
    );
  }

  return m.inlineType.startsWith('audio/') ? (
    <audio src={src} controls autoPlay onError={() => setBroken(true)} className="h-9 w-64 max-w-full" />
  ) : (
    <video src={src} controls autoPlay playsInline onError={() => setBroken(true)} className="max-h-72 w-full rounded-xl" />
  );
}

function TgComposer({
  adminId,
  peerId,
  peerTitle,
  replyTarget,
  onClearReply,
  onSent,
}: {
  adminId: number;
  peerId: string;
  peerTitle: string;
  replyTarget: TgMessageItem | null;
  onClearReply: () => void;
  onSent: () => void;
}) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [voiceEffect, setVoiceEffect] = useState<VoiceEffect>('original');
  const [menuOpen, setMenuOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [bars, setBars] = useState<number[]>([22, 34, 24, 38, 28, 42, 30, 34, 24, 32]);

  const mediaInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const emojiRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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
    if (!menuOpen && !emojiOpen) return;
    const onDoc = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) setMenuOpen(false);
      if (emojiRef.current && !emojiRef.current.contains(ev.target as Node)) setEmojiOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setMenuOpen(false);
        setEmojiOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen, emojiOpen]);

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
    setEmojiOpen(false);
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

  useEffect(() => {
    if (replyTarget) textareaRef.current?.focus();
  }, [replyTarget]);

  const send = useMutation({
    mutationFn: async (payload: { message: string; pending: PendingAttachment | null; replyToId?: number }) => {
      if (payload.pending) {
        const form = new FormData();
        form.append('file', payload.pending.file, payload.pending.filename);
        if (payload.message.trim()) form.append('caption', payload.message.trim());
        const qs = query({
          adminId,
          kind: payload.pending.kind,
          duration: payload.pending.durationSec ?? undefined,
          voiceEffect: payload.pending.kind === 'voice' ? voiceEffect : undefined,
          replyToId: payload.replyToId,
        });
        return api(`/telegram-client/chats/${encodeURIComponent(peerId)}/media${qs}`, { method: 'POST', body: form });
      }
      return api(`/telegram-client/chats/${encodeURIComponent(peerId)}/messages`, {
        method: 'POST',
        body: { adminId, text: payload.message, ...(payload.replyToId ? { replyToId: payload.replyToId } : {}) },
      });
    },
    onSuccess: () => {
      setText('');
      setAttachment(null);
      setVoiceEffect('original');
      onClearReply();
      onSent();
    },
    onError: toast.error,
  });

  const maxLen = attachment ? 1024 : 4096;
  const hasContent = Boolean(attachment) || Boolean(text.trim());
  const canSend = !send.isPending && !recording && text.length <= maxLen && hasContent;
  const submit = () => {
    if (canSend) send.mutate({ message: text, pending: attachment, replyToId: replyTarget?.id });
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
      className={cx('px-3 pt-1.5 pb-3 sm:px-5', dragOver && 'bg-[#8774E1]/15')}
    >
      <input ref={mediaInputRef} type="file" accept="image/*,video/*" hidden onChange={(e) => (e.target.files?.[0] && stageFile(e.target.files[0], 'auto'), (e.target.value = ''))} />
      <input ref={docInputRef} type="file" hidden onChange={(e) => (e.target.files?.[0] && stageFile(e.target.files[0], 'document'), (e.target.value = ''))} />
      <input ref={audioInputRef} type="file" accept="audio/*,.ogg,.webm,.mp3,.m4a,.wav,.aac" hidden onChange={(e) => (e.target.files?.[0] && stageFile(e.target.files[0], 'voice'), (e.target.value = ''))} />

      <div className="mx-auto max-w-3xl space-y-2">
        {/* Live voice recording pill */}
        {recording && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/40 bg-white/95 px-4 py-2.5 shadow-lg backdrop-blur dark:bg-[#212121]/95">
            <div className="flex items-center gap-2.5">
              <span className="relative flex size-3 shrink-0">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-rose-500 opacity-75" />
                <span className="relative inline-flex size-3 rounded-full bg-rose-500" />
              </span>
              <span className="text-sm font-medium text-rose-500 tabular-nums">
                Recording · {formatDuration(elapsedSec)}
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

        {/* Staged attachment / voice preview pill */}
        {attachment && !recording && (
          <div className="rounded-2xl border border-black/8 bg-white/95 p-2.5 shadow-lg backdrop-blur dark:border-white/10 dark:bg-[#212121]/95">
            <div className="flex items-center gap-3">
              {attachment.kind === 'photo' && attachment.previewUrl ? (
                <img src={attachment.previewUrl} alt="Preview" className="size-13 shrink-0 rounded-xl object-cover" />
              ) : (
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#3390EC]/15 text-[#3390EC] dark:bg-[#8774E1]/20 dark:text-[#8774E1]">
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
                  <p className="truncate text-xs font-semibold">
                    {attachment.kind === 'voice'
                      ? `Voice note${attachment.durationSec ? ` (${formatDuration(attachment.durationSec)})` : ''}`
                      : attachment.filename}
                  </p>
                  <span className="text-[11px] text-muted">{formatBytes(attachment.size)}</span>
                  {attachment.kind === 'voice' && (
                    <>
                      <label className="inline-flex items-center gap-1 text-[11px] text-muted">
                        <Sparkles className="size-3 text-[#8774E1]" />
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
                        className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-[11px] text-muted hover:text-ink"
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
              <button type="button" onClick={() => setAttachment(null)} aria-label="Remove attachment" className="rounded-full p-1.5 text-muted hover:bg-black/5 hover:text-ink dark:hover:bg-white/10">
                <X className="size-4" />
              </button>
            </div>
          </div>
        )}

        {/* Quoted Reply Preview Bar */}
        {replyTarget && (
          <div className="flex items-center gap-2.5 rounded-2xl border border-black/8 bg-white/95 px-3 py-2 shadow-md backdrop-blur dark:border-white/10 dark:bg-[#212121]/95">
            <Reply className="size-4 shrink-0 text-[#3390EC] dark:text-[#8774E1]" />
            <div className="min-w-0 flex-1 border-l-2 border-[#3390EC] pl-2.5 dark:border-[#8774E1]">
              <p className="truncate text-[12px] font-semibold text-[#3390EC] dark:text-[#A99BF2]">
                Replying to {replyTarget.out ? 'You' : replyTarget.senderName || peerTitle}
              </p>
              <p className="truncate text-[12.5px] text-slate-600 dark:text-slate-300">
                {replyTarget.text ||
                  (replyTarget.hasMedia
                    ? `[${replyTarget.kind.charAt(0).toUpperCase() + replyTarget.kind.slice(1)}]`
                    : 'Message')}
              </p>
            </div>
            <button
              type="button"
              onClick={onClearReply}
              aria-label="Cancel reply"
              className="rounded-full p-1 text-muted hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
            >
              <X className="size-4" />
            </button>
          </div>
        )}

        {/* Official Telegram Floating Pill Composer + Circular Mic/Send Button */}
        <div className="flex items-end gap-2.5">
          <div className="relative flex min-h-12 flex-1 items-end gap-1 rounded-2xl bg-white px-2 py-1.5 shadow-lg ring-1 ring-black/6 dark:bg-[#212121] dark:ring-white/8">
            {/* Paperclip menu */}
            <div ref={menuRef} className="relative shrink-0">
              <button
                type="button"
                disabled={send.isPending || recording}
                onClick={() => (setMenuOpen((v) => !v), setEmojiOpen(false))}
                aria-label="Attach"
                className="grid size-9 place-items-center rounded-full text-[#707579] transition-colors hover:bg-black/5 hover:text-slate-900 disabled:opacity-40 dark:text-[#AAAAAA] dark:hover:bg-white/8 dark:hover:text-white"
              >
                <Paperclip className="size-5 -rotate-45" />
              </button>
              {menuOpen && (
                <div className="absolute bottom-12 left-0 z-30 w-52 overflow-hidden rounded-2xl border border-black/8 bg-white/95 p-1.5 shadow-2xl backdrop-blur-md dark:border-white/10 dark:bg-[#212121]/95">
                  <button type="button" onClick={() => mediaInputRef.current?.click()} className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] font-medium hover:bg-black/5 dark:hover:bg-white/8">
                    <ImageIcon className="size-4 text-[#3390EC]" /> Photo or Video
                  </button>
                  <button type="button" onClick={() => docInputRef.current?.click()} className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] font-medium hover:bg-black/5 dark:hover:bg-white/8">
                    <FileText className="size-4 text-emerald-500" /> Document
                  </button>
                  <button type="button" onClick={() => audioInputRef.current?.click()} className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] font-medium hover:bg-black/5 dark:hover:bg-white/8">
                    <Music className="size-4 text-[#8774E1]" /> Voice / Audio file
                  </button>
                </div>
              )}
            </div>

            {/* Borderless Message input */}
            <textarea
              ref={textareaRef}
              className="max-h-36 min-h-9 flex-1 resize-none bg-transparent py-2 text-[14.5px] leading-snug text-slate-900 placeholder-[#8E9399] focus:outline-none dark:text-white dark:placeholder-[#7A7F85]"
              rows={Math.min(5, text.split('\n').length)}
              placeholder={attachment ? 'Add a caption…' : 'Message'}
              value={text}
              readOnly={send.isPending}
              onChange={(e) => setText(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && replyTarget) {
                  e.preventDefault();
                  onClearReply();
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) {
                  e.preventDefault();
                  submit();
                }
              }}
            />

            {/* Emoji picker */}
            <div ref={emojiRef} className="relative shrink-0">
              <button
                type="button"
                disabled={send.isPending || recording}
                onClick={() => (setEmojiOpen((v) => !v), setMenuOpen(false))}
                aria-label="Emoji"
                className="grid size-9 place-items-center rounded-full text-[#707579] transition-colors hover:bg-black/5 hover:text-slate-900 disabled:opacity-40 dark:text-[#AAAAAA] dark:hover:bg-white/8 dark:hover:text-white"
              >
                <Smile className="size-5" />
              </button>
              {emojiOpen && (
                <div className="absolute right-0 bottom-12 z-30 w-64 rounded-2xl border border-black/8 bg-white/95 p-2.5 shadow-2xl backdrop-blur-md dark:border-white/10 dark:bg-[#212121]/95">
                  <div className="grid grid-cols-8 gap-1">
                    {QUICK_EMOJIS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() => {
                          setText((prev) => prev + em);
                          textareaRef.current?.focus();
                        }}
                        className="grid size-7 place-items-center rounded-lg text-lg hover:bg-black/8 dark:hover:bg-white/10"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Official Telegram Circular Floating Action Button: Mic when empty -> Send when typing/attached */}
          {hasContent ? (
            <button
              type="submit"
              disabled={!canSend}
              aria-label="Send message"
              className="grid size-12 shrink-0 place-items-center rounded-full bg-[#3390EC] text-white shadow-lg transition-transform hover:scale-105 active:scale-95 disabled:opacity-50 dark:bg-[#8774E1]"
            >
              {send.isPending ? <LoaderCircle className="size-5 animate-spin" /> : <SendHorizontal className="size-5 translate-x-0.5" />}
            </button>
          ) : (
            <button
              type="button"
              disabled={send.isPending}
              onClick={() => (recording ? stopRecording(false) : void startRecording())}
              aria-label={recording ? 'Stop recording' : 'Record voice message'}
              title={recording ? 'Stop recording' : 'Record voice message'}
              className={cx(
                'grid size-12 shrink-0 place-items-center rounded-full text-white shadow-lg transition-transform hover:scale-105 active:scale-95 disabled:opacity-50',
                recording ? 'bg-rose-500' : 'bg-[#3390EC] dark:bg-[#8774E1]',
              )}
            >
              {recording ? <Square className="size-4 fill-current" /> : <Mic className="size-5" />}
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

export default function TelegramChats() {
  const { user, isSuperAdmin } = useAuth();
  const isManager = user.role === 'manager';
  const toast = useToast();
  const client = useQueryClient();

  const [selectedAdminId, setSelectedAdminId] = useState<number | null>(null);
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ChatFilter>('all');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchTerm, setChatSearchTerm] = useState('');
  const [logoutTarget, setLogoutTarget] = useState<TelegramAccountStatus | null>(null);
  const [editTarget, setEditTarget] = useState<TgMessageItem | null>(null);
  const [editText, setEditText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<TgMessageItem | null>(null);
  const [deleteForEveryone, setDeleteForEveryone] = useState(true);
  const [forwardTarget, setForwardTarget] = useState<TgMessageItem | null>(null);
  const [forwardPeers, setForwardPeers] = useState<string[]>([]);
  const [forwardSearch, setForwardSearch] = useState('');
  const [forwardTypeFilter, setForwardTypeFilter] = useState<'all' | 'user' | 'group' | 'channel'>('all');
  const [forwardDropAuthor, setForwardDropAuthor] = useState(false);
  const [activeCall, setActiveCall] = useState<NativeTelegramCallSession | null>(null);
  const [hoveredMsgId, setHoveredMsgId] = useState<number | null>(null);
  const [menuMsgId, setMenuMsgId] = useState<number | null>(null);
  const [replyTarget, setReplyTarget] = useState<TgMessageItem | null>(null);
  const [swipeMsgId, setSwipeMsgId] = useState<number | null>(null);
  const [swipeX, setSwipeX] = useState(0);
  const touchStartRef = useRef<{ msgId: number; x: number; y: number; swiping: boolean } | null>(null);
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setReplyTarget(null);
  }, [selectedPeerId, selectedAdminId]);

  useEffect(() => {
    if (menuMsgId === null) return;
    const close = () => setMenuMsgId(null);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMenuMsgId(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuMsgId]);

  useEffect(() => {
    const t = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onDoc = (ev: MouseEvent) => {
      if (drawerRef.current && !drawerRef.current.contains(ev.target as Node)) setDrawerOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [drawerOpen]);

  const accountsQuery = useQuery({
    queryKey: ['tg-accounts'],
    queryFn: () => api<{ appConfigured: boolean; accounts: TelegramAccountStatus[] }>('/telegram-client/accounts'),
    refetchInterval: 15_000,
  });

  const accounts = accountsQuery.data?.accounts ?? [];
  const appConfigured = accountsQuery.data?.appConfigured ?? false;

  useEffect(() => {
    if (!accounts.length) return;
    if (selectedAdminId && accounts.some((a) => a.adminId === selectedAdminId)) return;
    const preferred = accounts.find((a) => a.adminId === user.id && a.connected) ?? accounts.find((a) => a.connected) ?? accounts[0];
    setSelectedAdminId(preferred.adminId);
  }, [accounts, selectedAdminId, user.id]);

  const activeAccount = accounts.find((a) => a.adminId === selectedAdminId) ?? accounts[0] ?? null;

  useEffect(() => {
    setSelectedPeerId(null);
    setChatSearchOpen(false);
    setChatSearchTerm('');
  }, [activeAccount?.adminId]);

  // Fetch all dialogs once (filter & search client-side for instant tab counts + zero lag!).
  const dialogsQuery = useQuery({
    queryKey: ['tg-dialogs', activeAccount?.adminId],
    queryFn: () =>
      api<{ items: TgDialogItem[] }>(
        `/telegram-client/dialogs${query({
          adminId: activeAccount!.adminId,
          filter: 'all',
          limit: 120,
        })}`,
      ),
    enabled: Boolean(activeAccount?.connected),
    placeholderData: keepPreviousData,
    refetchInterval: 6000,
  });

  const allDialogs = dialogsQuery.data?.items ?? [];

  const tabCounts = useMemo(() => {
    const counts: Record<ChatFilter, number> = {
      all: allDialogs.length,
      portal_only: 0,
      users: 0,
      groups: 0,
      channels: 0,
      unread: 0,
    };
    for (const d of allDialogs) {
      if (d.portalOnly) counts.portal_only++;
      if (d.type === 'user') counts.users++;
      if (d.type === 'group') counts.groups++;
      if (d.type === 'channel') counts.channels++;
      if (d.unreadCount > 0) counts.unread++;
    }
    return counts;
  }, [allDialogs]);

  const dialogs = useMemo(() => {
    let list = allDialogs;
    if (filter === 'portal_only') list = list.filter((d) => d.portalOnly);
    else if (filter === 'users') list = list.filter((d) => d.type === 'user');
    else if (filter === 'groups') list = list.filter((d) => d.type === 'group');
    else if (filter === 'channels') list = list.filter((d) => d.type === 'channel');
    else if (filter === 'unread') list = list.filter((d) => d.unreadCount > 0);

    if (term) {
      const q = term.toLowerCase().replace(/^@/, '');
      list = list.filter(
        (d) =>
          d.title.toLowerCase().includes(q) ||
          (d.username && d.username.toLowerCase().includes(q)) ||
          d.lastMessageText.toLowerCase().includes(q),
      );
    }
    return list;
  }, [allDialogs, filter, term]);

  const messagesQuery = useQuery({
    queryKey: ['tg-messages', activeAccount?.adminId, selectedPeerId],
    queryFn: () =>
      api<{
        peer: { peerId: string; title: string; username: string | null; type: TgDialogItem['type']; portalOnly?: boolean };
        messages: TgMessageItem[];
      }>(`/telegram-client/chats/${encodeURIComponent(selectedPeerId!)}/messages${query({ adminId: activeAccount!.adminId, limit: 80 })}`),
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
          ? 'Auto Portal-Only ON — all new Telegram chats, groups & channels stay hidden on Telegram and managed here'
          : 'Auto Portal-Only turned off',
      );
      client.invalidateQueries({ queryKey: ['tg-accounts'] });
    },
    onError: toast.error,
  });

  const toggleChatPortalOnly = useMutation({
    mutationFn: ({ peerId, enabled }: { peerId: string; enabled: boolean }) =>
      api<{ portalOnly: boolean; peerType?: TgDialogItem['type']; archivedCount: number; hiddenOnTelegram: number }>(
        `/telegram-client/chats/${encodeURIComponent(peerId)}/portal-only`,
        {
          method: 'PUT',
          body: { adminId: activeAccount!.adminId, enabled },
        },
      ),
    onSuccess: (res) => {
      if (res.portalOnly) {
        const msgCount = `${res.archivedCount} message${res.archivedCount === 1 ? '' : 's'}`;
        toast.success(
          res.peerType && res.peerType !== 'user'
            ? `Portal-Only ON! Archived ${msgCount}, muted & moved to Telegram Archive (hidden from main chats).`
            : `Portal-Only ON! Archived ${msgCount} & hid on your Telegram app.`,
        );
      } else {
        toast.success('Portal-Only turned off — restored to your main Telegram chats');
      }
      client.invalidateQueries({ queryKey: ['tg-dialogs'] });
      client.invalidateQueries({ queryKey: ['tg-messages'] });
    },
    onError: toast.error,
  });

  const disconnect = useMutation({
    mutationFn: (adminId: number) =>
      api<{ ok: boolean; adminId: number; revokedOnTelegram: boolean }>('/telegram-client/disconnect', {
        method: 'POST',
        body: { adminId },
      }),
    onSuccess: (_res, adminId) => {
      const who = accounts.find((a) => a.adminId === adminId);
      toast.success(
        who && who.adminId !== user.id
          ? `Logged out Telegram for ${who.username}`
          : 'Telegram account logged out',
      );
      setLogoutTarget(null);
      setDrawerOpen(false);
      if (activeAccount?.adminId === adminId) {
        setSelectedPeerId(null);
      }
      client.removeQueries({ queryKey: ['tg-dialogs', adminId] });
      client.removeQueries({ queryKey: ['tg-messages', adminId] });
      client.invalidateQueries({ queryKey: ['tg-accounts'] });
    },
    onError: toast.error,
  });

  const editMsg = useMutation({
    mutationFn: ({ msgId, text }: { msgId: number; text: string }) =>
      api(`/telegram-client/chats/${encodeURIComponent(selectedPeerId!)}/messages/${msgId}`, {
        method: 'PATCH',
        body: { adminId: activeAccount!.adminId, text },
      }),
    onSuccess: () => {
      toast.success('Message edited');
      setEditTarget(null);
      setEditText('');
      void messagesQuery.refetch();
      void dialogsQuery.refetch();
    },
    onError: toast.error,
  });

  const deleteMsg = useMutation({
    mutationFn: ({ msgId, forEveryone }: { msgId: number; forEveryone: boolean }) =>
      api(
        `/telegram-client/chats/${encodeURIComponent(selectedPeerId!)}/messages/${msgId}${query({
          adminId: activeAccount!.adminId,
          forEveryone: forEveryone ? 'true' : 'false',
        })}`,
        { method: 'DELETE' },
      ),
    onSuccess: (_res, vars) => {
      toast.success(vars.forEveryone ? 'Message unsent for everyone' : 'Message deleted');
      setDeleteTarget(null);
      void messagesQuery.refetch();
      void dialogsQuery.refetch();
    },
    onError: toast.error,
  });

  const forwardMsg = useMutation({
    mutationFn: ({ msgId, targetPeerIds, dropAuthor }: { msgId: number; targetPeerIds: string[]; dropAuthor: boolean }) =>
      api<{ ok: boolean; forwardedCount: number; failedCount: number }>(
        `/telegram-client/chats/${encodeURIComponent(selectedPeerId!)}/messages/${msgId}/forward`,
        {
          method: 'POST',
          body: { adminId: activeAccount!.adminId, targetPeerIds, dropAuthor },
        },
      ),
    onSuccess: (res) => {
      toast.success(
        res.failedCount > 0
          ? `Forwarded to ${res.forwardedCount} chat(s) (${res.failedCount} failed)`
          : `Forwarded to ${res.forwardedCount} chat${res.forwardedCount === 1 ? '' : 's'}`,
      );
      setForwardTarget(null);
      setForwardPeers([]);
      setForwardSearch('');
      setForwardDropAuthor(false);
      void dialogsQuery.refetch();
    },
    onError: toast.error,
  });

  const startCall = useMutation({
    mutationFn: async (mode: 'audio' | 'video') => {
      if (!activeAccount || !selectedPeerId) throw new Error('Select a contact first');
      const res = await api<{ callId: string; isVideo: boolean }>('/telegram-client/calls/start', {
        method: 'POST',
        body: {
          adminId: activeAccount.adminId,
          peerId: selectedPeerId,
          video: mode === 'video',
        },
      });
      return {
        callId: res.callId,
        adminId: activeAccount.adminId,
        peerTitle: activePeerTitle,
        isVideo: res.isVideo,
      } satisfies NativeTelegramCallSession;
    },
    onSuccess: (session) => {
      setActiveCall(session);
    },
    onError: toast.error,
  });

  const forwardCandidates = useMemo(() => {
    const q = forwardSearch.trim().toLowerCase().replace(/^@/, '');
    return allDialogs.filter((d) => {
      if (d.peerId === '777000') return false;
      if (forwardTypeFilter !== 'all' && d.type !== forwardTypeFilter) return false;
      if (!q) return true;
      return d.title.toLowerCase().includes(q) || Boolean(d.username && d.username.toLowerCase().includes(q));
    });
  }, [allDialogs, forwardSearch, forwardTypeFilter]);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const rawMessages = messagesQuery.data?.messages ?? [];
  const msgById = useMemo(() => new Map(rawMessages.map((m) => [m.id, m])), [rawMessages]);
  const visibleMessages = useMemo(() => {
    const q = chatSearchTerm.trim().toLowerCase();
    if (!q) return rawMessages;
    return rawMessages.filter((m) => m.text.toLowerCase().includes(q) || (m.fileName && m.fileName.toLowerCase().includes(q)));
  }, [rawMessages, chatSearchTerm]);

  const lastMsgId = rawMessages.at(-1)?.id ?? 0;
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el && !chatSearchTerm) el.scrollTop = el.scrollHeight;
  }, [selectedPeerId, lastMsgId, chatSearchTerm]);

  // Track dark mode reactively so toggling theme swaps the Telegram doodle wallpaper instantly.
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark'),
  );
  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setIsDark(el.classList.contains('dark'));
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(el, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);
  const wallpaperStyle = {
    backgroundImage: `url("data:image/svg+xml,${isDark ? TG_WALLPAPER_SVG_DARK : TG_WALLPAPER_SVG_LIGHT}")`,
    backgroundRepeat: 'repeat',
    backgroundSize: '240px 240px',
  };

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
              ? 'Enter your free Telegram API ID & API Hash (from my.telegram.org) once in Settings to unlock personal Telegram chats.'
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

  const logoutModal = (
    <Modal
      open={Boolean(logoutTarget)}
      onClose={() => !disconnect.isPending && setLogoutTarget(null)}
      title={
        logoutTarget && logoutTarget.adminId !== user.id
          ? `Log out Telegram for ${logoutTarget.username}?`
          : 'Log out Telegram account?'
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {logoutTarget && logoutTarget.adminId !== user.id ? (
            <>
              This revokes <b className="text-ink">{logoutTarget.username}</b>&apos;s connected Telegram session (
              <b className="text-ink">
                {logoutTarget.tgUsername ? `@${logoutTarget.tgUsername}` : logoutTarget.tgFirstName ?? logoutTarget.tgUserId}
              </b>
              ) on Telegram and disconnects it from the portal. They will need to scan the QR code or enter OTP again to reconnect.
            </>
          ) : (
            <>
              This revokes the portal&apos;s Telegram session for{' '}
              <b className="text-ink">
                {logoutTarget?.tgUsername ? `@${logoutTarget.tgUsername}` : logoutTarget?.tgFirstName ?? 'your account'}
              </b>{' '}
              on Telegram and signs you out of this menu. You can reconnect anytime via QR code or OTP.
            </>
          )}
        </p>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" disabled={disconnect.isPending} onClick={() => setLogoutTarget(null)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            icon={LogOut}
            loading={disconnect.isPending}
            onClick={() => logoutTarget && disconnect.mutate(logoutTarget.adminId)}
          >
            Log out Telegram
          </Button>
        </div>
      </div>
    </Modal>
  );

  if (!activeAccount.connected) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {accounts.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2.5">
            <span className="text-xs font-medium text-muted">Admin Telegram account:</span>
            <select
              className="field w-auto py-1 text-xs"
              value={activeAccount.adminId}
              onChange={(e) => setSelectedAdminId(Number(e.target.value))}
            >
              {accounts.map((a) => (
                <option key={a.adminId} value={a.adminId}>
                  {a.username} ({ROLE_LABELS[a.role]}) · {a.connected ? `@${a.tgUsername ?? a.tgUserId} (Connected)` : 'Not linked'}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="min-h-0 flex-1">
          {isManager ? (
            <div className="grid h-full place-items-center bg-[#F4F4F5] p-6 dark:bg-[#0F0F0F]">
              <div className="w-full max-w-md space-y-3 rounded-2xl border border-black/8 bg-white p-6 text-center shadow-xl dark:border-white/10 dark:bg-[#212121]">
                <span className="mx-auto grid size-14 place-items-center rounded-full bg-linear-to-b from-[#37AEE2] to-[#1E96C8] text-white shadow-lg">
                  <Send className="size-7 -translate-x-0.5 translate-y-0.5 fill-current" />
                </span>
                <h2 className="text-base font-semibold">Waiting for {activeAccount.username} to connect</h2>
                <p className="text-xs text-muted">
                  <b>{activeAccount.username}</b> has not linked their personal Telegram account yet. Once they connect via QR code or OTP from their portal, their chats will appear here automatically.
                </p>
              </div>
            </div>
          ) : (
            <ConnectTelegramPanel
              key={activeAccount.adminId}
              account={activeAccount}
              isSelf={activeAccount.adminId === user.id}
              onConnected={() => client.invalidateQueries({ queryKey: ['tg-accounts'] })}
            />
          )}
        </div>
        {logoutModal}
      </div>
    );
  }

  const activeDialog = allDialogs.find((d) => d.peerId === selectedPeerId) ?? null;
  const activePeerType = messagesQuery.data?.peer.type ?? activeDialog?.type ?? 'user';
  const activePeerTitle = messagesQuery.data?.peer.title ?? activeDialog?.title ?? 'Chat';
  const activePeerUsername = messagesQuery.data?.peer.username ?? activeDialog?.username ?? null;
  const isPortalOnlyActive = Boolean(messagesQuery.data?.peer.portalOnly || activeDialog?.portalOnly);

  return (
    <div
      style={wallpaperStyle}
      className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)] overflow-hidden bg-[#D5E6CE] dark:bg-[#0F0F0F] md:grid-cols-[21rem_minmax(0,1fr)] xl:grid-cols-[23.5rem_minmax(0,1fr)]"
    >
      {/* LEFT PANEL: Authentic Telegram Web Floating Sidebar */}
      <aside
        className={cx(
          'flex min-h-0 flex-col bg-white dark:bg-[#212121] md:m-2 md:mr-0 md:rounded-2xl md:border md:border-black/8 md:shadow-xl dark:md:border-white/8',
          selectedPeerId && 'hidden md:flex',
        )}
      >
        {/* Super Admin / Manager Account Switcher (+ Direct Logout Bar for Super Admin only) */}
        {(isSuperAdmin || isManager) && accounts.length > 0 && (
          <div className="flex items-center gap-1.5 border-b border-black/6 px-3 py-2 dark:border-white/8">
            <select
              aria-label="Select Admin Telegram account"
              className="h-8 min-w-0 flex-1 rounded-xl bg-[#F1F1F1] px-2.5 text-xs font-medium text-slate-900 focus:ring-2 focus:ring-[#3390EC]/40 focus:outline-none dark:bg-[#2C2C2C] dark:text-white dark:focus:ring-[#8774E1]/50"
              value={activeAccount.adminId}
              onChange={(e) => setSelectedAdminId(Number(e.target.value))}
            >
              {accounts.map((a) => (
                <option key={a.adminId} value={a.adminId}>
                  {a.username} ({ROLE_LABELS[a.role]}) · {a.connected ? `@${a.tgUsername ?? a.tgUserId}` : 'Not linked'}
                </option>
              ))}
            </select>
            {isSuperAdmin && (
              <button
                type="button"
                onClick={() => setLogoutTarget(activeAccount)}
                title={`Log out Telegram for ${activeAccount.username}`}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl bg-rose-500/12 px-2.5 text-[11.5px] font-semibold text-rose-600 transition-colors hover:bg-rose-500/20 dark:text-rose-400"
              >
                <LogOut className="size-3.5" />
                <span>Log out</span>
              </button>
            )}
          </div>
        )}

        {/* Top Row: Hamburger Menu + Rounded Pill Search Bar */}
        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <div ref={drawerRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              aria-label="Telegram menu"
              className="grid size-10 place-items-center rounded-full text-[#707579] transition-colors hover:bg-black/6 dark:text-[#AAAAAA] dark:hover:bg-white/8"
            >
              <Menu className="size-5" />
            </button>

            {drawerOpen && (
              <div className="absolute top-12 left-0 z-40 w-72 space-y-2 rounded-2xl border border-black/10 bg-white/98 p-3 shadow-2xl backdrop-blur-md dark:border-white/10 dark:bg-[#212121]/98">
                <div className="flex items-center gap-2.5 border-b border-black/8 pb-2.5 dark:border-white/8">
                  <span className="grid size-9 place-items-center rounded-full bg-linear-to-b from-[#37AEE2] to-[#1E96C8] text-white">
                    <Send className="size-4 -translate-x-px fill-current" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold">
                      {activeAccount.tgUsername ? `@${activeAccount.tgUsername}` : activeAccount.tgFirstName ?? activeAccount.username}
                    </p>
                    <p className="text-[11px] text-emerald-500">● Connected</p>
                  </div>
                </div>

                {accounts.length > 1 && (
                  <div className="space-y-1">
                    <p className="text-[11px] font-medium text-muted">Switch Admin account</p>
                    <select
                      className="field py-1.5 text-xs"
                      value={activeAccount.adminId}
                      onChange={(e) => {
                        setSelectedAdminId(Number(e.target.value));
                        setDrawerOpen(false);
                      }}
                    >
                      {accounts.map((a) => (
                        <option key={a.adminId} value={a.adminId}>
                          {a.username} ({ROLE_LABELS[a.role]}) · {a.connected ? `@${a.tgUsername ?? a.tgUserId}` : 'Not linked'}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {!isManager && (
                  <button
                    type="button"
                    disabled={toggleAutoPortalOnly.isPending}
                    onClick={() => toggleAutoPortalOnly.mutate(!activeAccount.autoPortalOnly)}
                    className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs font-medium hover:bg-black/5 dark:hover:bg-white/8"
                  >
                    <span className="flex items-center gap-2">
                      {activeAccount.autoPortalOnly ? <Lock className="size-4 text-emerald-500" /> : <EyeOff className="size-4 text-muted" />}
                      Auto Portal-Only (All Chats)
                    </span>
                    <Badge tone={activeAccount.autoPortalOnly ? 'green' : 'gray'}>
                      {activeAccount.autoPortalOnly ? 'ON' : 'OFF'}
                    </Badge>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    void dialogsQuery.refetch();
                    if (selectedPeerId) void messagesQuery.refetch();
                    setDrawerOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium hover:bg-black/5 dark:hover:bg-white/8"
                >
                  <RefreshCw className="size-4 text-muted" /> Refresh chats
                </button>

                {!isManager && (
                  <div className="border-t border-black/8 pt-2 dark:border-white/8">
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerOpen(false);
                        setLogoutTarget(activeAccount);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-500/12 dark:text-rose-400"
                    >
                      <LogOut className="size-4" />
                      {activeAccount.adminId !== user.id
                        ? `Log out ${activeAccount.username}'s Telegram`
                        : 'Log out Telegram'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Official Telegram Rounded Pill Search */}
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-[#707579] dark:text-[#8E9399]" />
            <input
              className="h-10 w-full rounded-full bg-[#F1F1F1] pr-9 pl-10 text-sm text-slate-900 placeholder-[#8E9399] focus:ring-2 focus:ring-[#3390EC]/40 focus:outline-none dark:bg-[#2C2C2C] dark:text-white dark:placeholder-[#7A7F85] dark:focus:ring-[#8774E1]/50"
              placeholder="Search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button type="button" onClick={() => setSearch('')} className="absolute top-1/2 right-3 -translate-y-1/2 text-muted hover:text-ink">
                <X className="size-4" />
              </button>
            )}
          </div>

          {!isSuperAdmin && !isManager && (
            <button
              type="button"
              onClick={() => setLogoutTarget(activeAccount)}
              aria-label="Log out Telegram"
              title="Log out Telegram"
              className="grid size-10 shrink-0 place-items-center rounded-full text-rose-500 transition-colors hover:bg-rose-500/12 dark:text-rose-400"
            >
              <LogOut className="size-4.5" />
            </button>
          )}
        </div>

        {/* Folder Tabs (Official Telegram Pill Tabs with Count Badges, NO scrollbar) */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-black/6 px-3 pb-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden dark:border-white/8">
          {CHAT_FILTERS.map(([val, label]) => {
            const active = filter === val;
            const count = tabCounts[val];
            return (
              <button
                key={val}
                type="button"
                onClick={() => setFilter(val)}
                className={cx(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors',
                  active
                    ? 'bg-[#3390EC]/15 text-[#3390EC] dark:bg-[#8774E1]/22 dark:text-[#A99BF2]'
                    : 'text-[#707579] hover:bg-black/5 dark:text-[#AAAAAA] dark:hover:bg-white/6',
                )}
              >
                <span>{label}</span>
                {count > 0 && (
                  <span
                    className={cx(
                      'rounded-full px-1.5 py-px text-[10.5px] font-semibold tabular-nums',
                      active
                        ? 'bg-[#3390EC] text-white dark:bg-[#8774E1] dark:text-white'
                        : 'bg-black/10 text-[#707579] dark:bg-white/12 dark:text-[#AAAAAA]',
                    )}
                  >
                    {formatUnread(count)}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Chat List */}
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
          {dialogsQuery.isPending && !dialogsQuery.data && (
            <div className="space-y-2 p-2">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-16 rounded-xl" />
              ))}
            </div>
          )}
          {dialogsQuery.error && !dialogsQuery.data && (
            <div className="p-2">
              <ErrorBox error={dialogsQuery.error} onRetry={() => dialogsQuery.refetch()} />
            </div>
          )}
          {!dialogsQuery.isPending && dialogs.length === 0 && (
            <p className="px-4 py-12 text-center text-sm text-muted">No chats in this folder.</p>
          )}
          <ul className="space-y-0.5">
            {dialogs.map((d) => {
              const active = d.peerId === selectedPeerId;
              return (
                <li key={d.peerId}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPeerId(d.peerId);
                      setChatSearchOpen(false);
                      setChatSearchTerm('');
                    }}
                    className={cx(
                      'flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors',
                      active
                        ? 'bg-[#3390EC] text-white dark:bg-[#8774E1] dark:text-white'
                        : 'hover:bg-black/5 dark:hover:bg-white/6',
                    )}
                  >
                    <TgAvatar adminId={activeAccount.adminId} peerId={d.peerId} title={d.title} size="lg" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1 text-[14px] font-semibold">
                          {d.type === 'channel' && (
                            <Megaphone className={cx('size-3.5 shrink-0', active ? 'text-white/85' : 'text-[#8E9399]')} />
                          )}
                          {d.type === 'group' && (
                            <UsersRound className={cx('size-3.5 shrink-0', active ? 'text-white/85' : 'text-[#8E9399]')} />
                          )}
                          <span className="truncate">{d.title}</span>
                          {d.peerId === '777000' && (
                            <BadgeCheck className={cx('size-4 shrink-0', active ? 'text-white' : 'text-[#3390EC] dark:text-[#8774E1]')} />
                          )}
                          {d.portalOnly && (
                            <span
                              title="Portal-Only Mode (hidden on Telegram app)"
                              className={cx(
                                'inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-px text-[9.5px] font-semibold',
                                active ? 'bg-white/25 text-white' : 'bg-emerald-500/18 text-emerald-600 dark:text-emerald-300',
                              )}
                            >
                              <Lock className="size-2.5" /> Portal
                            </span>
                          )}
                        </span>
                        <span className={cx('shrink-0 text-[11px] tabular-nums', active ? 'text-white/85' : 'text-[#8E9399]')}>
                          {shortTime(d.lastMessageDate)}
                        </span>
                      </div>

                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <span className={cx('truncate text-[13px]', active ? 'text-white/90' : 'text-[#707579] dark:text-[#AAAAAA]')}>
                          {d.lastMessageOut && (
                            <span className={cx('font-medium', active ? 'text-white' : 'text-[#3390EC] dark:text-[#8774E1]')}>
                              You:{' '}
                            </span>
                          )}
                          {d.lastMessageText || 'No messages yet'}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {d.unreadCount > 0 ? (
                            <span
                              className={cx(
                                'grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums',
                                active
                                  ? 'bg-white text-[#3390EC] dark:text-[#8774E1]'
                                  : 'bg-[#3390EC] text-white dark:bg-[#8774E1] dark:text-white',
                              )}
                            >
                              {formatUnread(d.unreadCount)}
                            </span>
                          ) : d.isPinned ? (
                            <Pin className={cx('size-3.5 rotate-45', active ? 'text-white/80' : 'text-[#8E9399]')} />
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </aside>

      {/* RIGHT PANEL: Official Telegram Doodle Wallpaper + Floating Header & Pill Composer */}
      <section className={cx('relative flex min-h-0 min-w-0 flex-col', !selectedPeerId && 'hidden md:flex')}>
        {!selectedPeerId ? (
          <div className="grid h-full place-items-center p-8 text-center">
            <div className="rounded-full bg-black/25 px-5 py-2 text-sm font-medium text-white backdrop-blur-md dark:bg-[#212121]/85">
              Select a chat to start messaging
            </div>
          </div>
        ) : (
          <>
            {/* Floating Rounded Chat Header (exact Telegram Web style) */}
            <header className="z-20 mx-2.5 mt-2 flex flex-wrap items-center gap-3 rounded-2xl bg-white/95 px-3.5 py-2 shadow-md ring-1 ring-black/6 backdrop-blur-md dark:bg-[#212121]/95 dark:ring-white/8 sm:mx-4">
              <button
                type="button"
                onClick={() => setSelectedPeerId(null)}
                aria-label="Back to chats"
                className="rounded-full p-1.5 text-[#707579] hover:bg-black/6 dark:text-[#AAAAAA] dark:hover:bg-white/8 md:hidden"
              >
                <ArrowLeft className="size-5" />
              </button>

              <TgAvatar adminId={activeAccount.adminId} peerId={selectedPeerId} title={activePeerTitle} size="md" />

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-[15px] font-semibold text-slate-900 dark:text-white">{activePeerTitle}</p>
                  {selectedPeerId === '777000' && <BadgeCheck className="size-4 shrink-0 text-[#3390EC] dark:text-[#8774E1]" />}
                  {isPortalOnlyActive && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/18 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-300">
                      <Lock className="size-2.5" /> Portal-Only
                    </span>
                  )}
                </div>
                <p className="truncate text-xs text-[#707579] dark:text-[#AAAAAA]">
                  {selectedPeerId === '777000'
                    ? 'service notifications'
                    : activePeerUsername
                      ? `@${activePeerUsername}`
                      : activePeerType === 'group'
                        ? 'group'
                        : activePeerType === 'channel'
                          ? 'channel'
                          : 'private chat'}
                </p>
              </div>

              <div className="flex items-center gap-1">
                {selectedPeerId !== '777000' && (
                  <>
                    <button
                      type="button"
                      disabled={startCall.isPending}
                      onClick={() => startCall.mutate('audio')}
                      aria-label="Voice call"
                      title="Call on Telegram (rings their phone directly)"
                      className="grid size-9 place-items-center rounded-full text-[#3390EC] transition-colors hover:bg-[#3390EC]/12 disabled:opacity-50 dark:text-[#A99BF2] dark:hover:bg-[#8774E1]/18"
                    >
                      <Phone className="size-4" />
                    </button>
                    <button
                      type="button"
                      disabled={startCall.isPending}
                      onClick={() => startCall.mutate('video')}
                      aria-label="Live video call"
                      title="Video call on Telegram (rings their phone directly)"
                      className="grid size-9 place-items-center rounded-full text-emerald-600 transition-colors hover:bg-emerald-500/12 disabled:opacity-50 dark:text-emerald-400 dark:hover:bg-emerald-500/18"
                    >
                      <Video className="size-4.5" />
                    </button>
                  </>
                )}

                {!isManager && selectedPeerId !== '777000' && (
                  <button
                    type="button"
                    disabled={toggleChatPortalOnly.isPending}
                    onClick={() => toggleChatPortalOnly.mutate({ peerId: selectedPeerId, enabled: !isPortalOnlyActive })}
                    title={
                      isPortalOnlyActive
                        ? 'Turn off Portal-Only Mode and restore to main Telegram chats'
                        : activePeerType === 'user'
                          ? 'Move chat to Portal-Only Mode (hide messages on your Telegram app; other person sees normally)'
                          : 'Move group/channel to Portal-Only Mode (mute forever, archive out of Telegram main list, and manage live here)'
                    }
                    className={cx(
                      'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50',
                      isPortalOnlyActive
                        ? 'bg-emerald-500/18 text-emerald-600 hover:bg-emerald-500/25 dark:text-emerald-300'
                        : 'bg-[#3390EC] text-white hover:opacity-90 dark:bg-[#8774E1]',
                    )}
                  >
                    {toggleChatPortalOnly.isPending ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : isPortalOnlyActive ? (
                      <Lock className="size-3.5" />
                    ) : (
                      <EyeOff className="size-3.5" />
                    )}
                    <span className="hidden sm:inline">{isPortalOnlyActive ? 'Portal-Only ON' : 'Hide on Telegram'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => (setChatSearchOpen((v) => !v), setChatSearchTerm(''))}
                  aria-label="Search in chat"
                  title="Search in chat"
                  className={cx(
                    'grid size-9 place-items-center rounded-full text-[#707579] transition-colors hover:bg-black/6 dark:text-[#AAAAAA] dark:hover:bg-white/8',
                    chatSearchOpen && 'bg-black/8 text-slate-900 dark:bg-white/12 dark:text-white',
                  )}
                >
                  <Search className="size-4" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    void messagesQuery.refetch();
                    void dialogsQuery.refetch();
                  }}
                  aria-label="Refresh chat"
                  title="Refresh"
                  className="grid size-9 place-items-center rounded-full text-[#707579] transition-colors hover:bg-black/6 dark:text-[#AAAAAA] dark:hover:bg-white/8"
                >
                  <RefreshCw className={cx('size-4', messagesQuery.isFetching && 'animate-spin')} />
                </button>
              </div>

              {chatSearchOpen && (
                <div className="flex w-full items-center gap-2 border-t border-black/8 pt-2 dark:border-white/8">
                  <Search className="size-4 text-muted" />
                  <input
                    autoFocus
                    className="flex-1 bg-transparent text-xs text-slate-900 placeholder-[#8E9399] focus:outline-none dark:text-white"
                    placeholder="Filter loaded messages in this chat…"
                    value={chatSearchTerm}
                    onChange={(e) => setChatSearchTerm(e.target.value)}
                  />
                  {chatSearchTerm && (
                    <span className="text-[11px] text-muted">{visibleMessages.length} found</span>
                  )}
                  <button type="button" onClick={() => (setChatSearchOpen(false), setChatSearchTerm(''))} className="text-muted hover:text-ink">
                    <X className="size-4" />
                  </button>
                </div>
              )}
            </header>

            {/* Scrollable Messages Area */}
            <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6">
              <div className="mx-auto max-w-3xl">
                {isPortalOnlyActive && (
                  <div className="mb-3 flex justify-center">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-950/75 px-3.5 py-1 text-[11px] font-medium text-emerald-200 shadow-sm ring-1 ring-emerald-400/25 backdrop-blur-md">
                      <Lock className="size-3 shrink-0" />
                      {activePeerType === 'user'
                        ? 'Portal-Only active — hidden on your Telegram app, saved permanently here'
                        : 'Portal-Only active — muted & archived on Telegram, live messages managed here'}
                    </span>
                  </div>
                )}

                {messagesQuery.isPending && !messagesQuery.data && (
                  <div className="space-y-3 py-6">
                    <Skeleton className="h-14 w-64 rounded-2xl" />
                    <Skeleton className="ml-auto h-14 w-56 rounded-2xl" />
                  </div>
                )}
                {messagesQuery.error && !messagesQuery.data && (
                  <ErrorBox error={messagesQuery.error} onRetry={() => messagesQuery.refetch()} />
                )}
                {messagesQuery.data && visibleMessages.length === 0 && (
                  <div className="py-14 text-center">
                    <span className="rounded-full bg-black/25 px-4 py-1.5 text-xs text-white backdrop-blur-md dark:bg-[#212121]/85">
                      {chatSearchTerm ? 'No matching messages' : 'No messages yet'}
                    </span>
                  </div>
                )}

                <ul className="space-y-1.5">
                  {visibleMessages.map((m, i, arr) => {
                    const prev = i > 0 ? arr[i - 1] : null;
                    const showDate = !prev || dayPill(prev.date) !== dayPill(m.date);
                    const sameSenderAsPrev =
                      !showDate && prev && prev.out === m.out && prev.senderName === m.senderName;
                    const showGroupSender = !m.out && activePeerType !== 'user' && Boolean(m.senderName) && !sameSenderAsPrev;

                    return (
                      <Fragment key={m.id}>
                        {showDate && (
                          <li className="py-2 text-center">
                            <span className="inline-block rounded-full bg-black/25 px-3 py-0.5 text-[12px] font-medium text-white backdrop-blur-md dark:bg-[#212121]/85 dark:text-white/90">
                              {dayPill(m.date)}
                            </span>
                          </li>
                        )}
                        <li
                          id={`tg-msg-${m.id}`}
                          onMouseEnter={() => setHoveredMsgId(m.id)}
                          onMouseLeave={() => setHoveredMsgId((cur) => (cur === m.id ? null : cur))}
                          onTouchStart={(e: TouchEvent<HTMLLIElement>) => {
                            const t = e.touches[0];
                            if (!t) return;
                            touchStartRef.current = { msgId: m.id, x: t.clientX, y: t.clientY, swiping: false };
                          }}
                          onTouchMove={(e: TouchEvent<HTMLLIElement>) => {
                            const s = touchStartRef.current;
                            const t = e.touches[0];
                            if (!s || s.msgId !== m.id || !t) return;
                            const dx = t.clientX - s.x;
                            const dy = Math.abs(t.clientY - s.y);
                            if (!s.swiping) {
                              if (dy > 14) {
                                touchStartRef.current = null;
                                return;
                              }
                              if (dx > 12) s.swiping = true;
                            }
                            if (s.swiping) {
                              setSwipeMsgId(m.id);
                              setSwipeX(Math.max(0, Math.min(68, dx)));
                            }
                          }}
                          onTouchEnd={() => {
                            const s = touchStartRef.current;
                            const triggered = s?.msgId === m.id && s.swiping && swipeX >= 42;
                            touchStartRef.current = null;
                            setSwipeMsgId(null);
                            setSwipeX(0);
                            if (triggered) setReplyTarget(m);
                          }}
                          className={cx('relative flex items-end gap-1.5', m.out ? 'justify-end' : 'justify-start', !sameSenderAsPrev && i > 0 && 'pt-1')}
                        >
                          {swipeMsgId === m.id && swipeX > 6 && (
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute top-1/2 left-1 -translate-y-1/2 grid size-8 place-items-center rounded-full bg-[#3390EC]/15 text-[#3390EC] transition-transform dark:bg-[#8774E1]/25 dark:text-[#A99BF2]"
                              style={{
                                opacity: Math.min(1, swipeX / 42),
                                transform: `translateY(-50%) scale(${swipeX >= 42 ? 1.08 : 0.85})`,
                              }}
                            >
                              <Reply className="size-4" />
                            </span>
                          )}
                          <div
                            style={
                              swipeMsgId === m.id && swipeX > 0
                                ? { transform: `translateX(${swipeX}px)` }
                                : { transition: 'transform 160ms ease-out' }
                            }
                            onDoubleClick={() => setReplyTarget(m)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setMenuMsgId(m.id);
                            }}
                            className={cx(
                              'relative max-w-[82%] rounded-[18px] px-3.5 py-2 shadow-sm sm:max-w-[68%]',
                              m.out
                                ? 'rounded-br-[5px] bg-[#EEFFDE] text-slate-900 dark:bg-[#766AC8] dark:text-white'
                                : 'rounded-bl-[5px] bg-white text-slate-900 dark:bg-[#212121] dark:text-[#F5F5F5]',
                            )}
                          >
                            {/* Quick floating action bar shown cleanly on hover or when menu is open (zero-gap hover bridge) */}
                            {(hoveredMsgId === m.id || menuMsgId === m.id) && (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                className={cx('absolute bottom-full z-30 pb-1.5', m.out ? 'right-0' : 'left-0')}
                              >
                                <div className="flex items-center gap-0.5 rounded-full border border-black/10 bg-white/98 px-1.5 py-1 shadow-lg backdrop-blur dark:border-white/15 dark:bg-[#282828]/98">
                                  <button
                                    type="button"
                                    title="Reply to message (or double-click / swipe right)"
                                    onClick={() => {
                                      setMenuMsgId(null);
                                      setReplyTarget(m);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-slate-700 hover:bg-black/8 hover:text-[#3390EC] dark:text-slate-100 dark:hover:bg-white/10 dark:hover:text-[#A99BF2]"
                                  >
                                    <Reply className="size-3" />
                                    <span>Reply</span>
                                  </button>
                                  {m.out && (
                                    <button
                                      type="button"
                                      title="Edit message"
                                      onClick={() => {
                                        setMenuMsgId(null);
                                        setEditTarget(m);
                                        setEditText(m.text);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-slate-700 hover:bg-black/8 hover:text-[#3390EC] dark:text-slate-100 dark:hover:bg-white/10 dark:hover:text-[#A99BF2]"
                                    >
                                      <Pencil className="size-3" />
                                      <span>Edit</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    title="Forward message"
                                    onClick={() => {
                                      setMenuMsgId(null);
                                      setForwardTarget(m);
                                      setForwardPeers([]);
                                      setForwardSearch('');
                                      setForwardTypeFilter('all');
                                    }}
                                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-slate-700 hover:bg-black/8 hover:text-[#3390EC] dark:text-slate-100 dark:hover:bg-white/10 dark:hover:text-[#A99BF2]"
                                  >
                                    <Forward className="size-3" />
                                    <span>Forward</span>
                                  </button>
                                  {(m.out || activePeerType === 'user') && (
                                    <button
                                      type="button"
                                      title="Delete / Unsend message"
                                      onClick={() => {
                                        setMenuMsgId(null);
                                        setDeleteTarget(m);
                                        setDeleteForEveryone(true);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-rose-600 hover:bg-rose-500/12 dark:text-rose-400"
                                    >
                                      <Trash2 className="size-3" />
                                      <span>Delete</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}

                            {/* Subtle always-accessible 3-dot trigger for mobile/tap users */}
                            <button
                              type="button"
                              aria-label="Message options"
                              title="Message options (or right-click)"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMenuMsgId((cur) => (cur === m.id ? null : m.id));
                              }}
                              className={cx(
                                'absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full opacity-45 transition-opacity hover:opacity-100',
                                m.out
                                  ? 'text-slate-700 hover:bg-black/10 dark:text-white dark:hover:bg-white/15'
                                  : 'text-slate-600 hover:bg-black/8 dark:text-slate-300 dark:hover:bg-white/10',
                              )}
                            >
                              <MoreVertical className="size-3.5" />
                            </button>

                            {showGroupSender && (
                              <p className="mb-0.5 pr-5 text-[12.5px] font-semibold text-[#3390EC] dark:text-[#A99BF2]">
                                {m.senderName}
                              </p>
                            )}

                            {m.replyToId != null && (() => {
                              const quoted = msgById.get(m.replyToId);
                              return (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const targetEl = document.getElementById(`tg-msg-${m.replyToId}`);
                                    targetEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                  }}
                                  className={cx(
                                    'mb-1.5 block w-full max-w-full rounded-lg border-l-[3px] px-2.5 py-1 text-left text-[12px] leading-snug transition-colors',
                                    m.out
                                      ? 'border-[#4FAE4E] bg-black/5 hover:bg-black/10 dark:border-white/80 dark:bg-white/15 dark:hover:bg-white/20'
                                      : 'border-[#3390EC] bg-[#3390EC]/8 hover:bg-[#3390EC]/15 dark:border-[#8774E1] dark:bg-[#8774E1]/15 dark:hover:bg-[#8774E1]/25',
                                  )}
                                >
                                  <span className={cx('block truncate font-semibold', m.out ? 'text-[#399238] dark:text-white' : 'text-[#3390EC] dark:text-[#A99BF2]')}>
                                    {quoted ? (quoted.out ? 'You' : quoted.senderName || activePeerTitle) : 'Replied message'}
                                  </span>
                                  <span className="block truncate opacity-80">
                                    {quoted
                                      ? quoted.text ||
                                        (quoted.hasMedia
                                          ? `[${quoted.kind.charAt(0).toUpperCase() + quoted.kind.slice(1)}]`
                                          : 'Message')
                                      : 'Original message'}
                                  </span>
                                </button>
                              );
                            })()}

                            {m.hasMedia && (
                              <div className={cx('pr-4', m.text && 'mb-1.5')}>
                                <TgMedia adminId={activeAccount.adminId} peerId={selectedPeerId} m={m} />
                              </div>
                            )}

                            {m.text ? (
                              <p className="pr-4 text-[14.5px] leading-[1.38] break-words whitespace-pre-wrap">
                                {m.text}
                                <span
                                  className={cx(
                                    'float-right mt-1.5 ml-2.5 inline-flex items-center gap-1 text-[11px] leading-none tabular-nums select-none',
                                    m.out
                                      ? 'text-[#4FAE4E] dark:text-white/75'
                                      : 'text-[#8E9399] dark:text-[#8A8F95]',
                                  )}
                                >
                                  {m.edited && <span>edited</span>}
                                  <time dateTime={m.date}>{msgTime(m.date)}</time>
                                  {m.out && <CheckCheck className="size-3.5" />}
                                </span>
                              </p>
                            ) : (
                              <div
                                className={cx(
                                  'mt-1 flex items-center justify-end gap-1 text-[11px] leading-none tabular-nums select-none',
                                  m.out ? 'text-[#4FAE4E] dark:text-white/75' : 'text-[#8E9399] dark:text-[#8A8F95]',
                                )}
                              >
                                {m.edited && <span>edited</span>}
                                <time dateTime={m.date}>{msgTime(m.date)}</time>
                                {m.out && <CheckCheck className="size-3.5" />}
                              </div>
                            )}
                          </div>
                        </li>
                      </Fragment>
                    );
                  })}
                </ul>
              </div>
            </div>

            {/* Official Telegram Floating Pill Composer */}
            <TgComposer
              key={`${activeAccount.adminId}-${selectedPeerId}`}
              adminId={activeAccount.adminId}
              peerId={selectedPeerId}
              peerTitle={activePeerTitle}
              replyTarget={replyTarget}
              onClearReply={() => setReplyTarget(null)}
              onSent={() => {
                void messagesQuery.refetch();
                void dialogsQuery.refetch();
              }}
            />
          </>
        )}
      </section>
      {logoutModal}

      {/* Edit Message Modal */}
      <Modal
        open={Boolean(editTarget)}
        onClose={() => !editMsg.isPending && setEditTarget(null)}
        title="Edit message"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (editTarget && editText.trim()) editMsg.mutate({ msgId: editTarget.id, text: editText.trim() });
          }}
          className="space-y-4"
        >
          <Field label={editTarget?.hasMedia ? 'Caption' : 'Message text'}>
            <textarea
              className="field min-h-28 resize-y"
              autoFocus
              maxLength={4096}
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              required
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={editMsg.isPending} onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" icon={Pencil} loading={editMsg.isPending} disabled={!editText.trim()}>
              Save edit
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete / Unsend Message Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => !deleteMsg.isPending && setDeleteTarget(null)}
        title="Delete / Unsend message?"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">
            {deleteTarget?.text
              ? `“${deleteTarget.text.slice(0, 120)}${deleteTarget.text.length > 120 ? '…' : ''}”`
              : 'This media message will be removed.'}
          </p>
          <div className="rounded-xl border border-line bg-subtle/40 px-3.5 py-2.5">
            <Switch
              label="Unsend for everyone"
              hint="Also deletes this message from the other person's Telegram chat"
              checked={deleteForEveryone}
              onChange={setDeleteForEveryone}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={deleteMsg.isPending} onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              icon={Trash2}
              loading={deleteMsg.isPending}
              onClick={() => deleteTarget && deleteMsg.mutate({ msgId: deleteTarget.id, forEveryone: deleteForEveryone })}
            >
              {deleteForEveryone ? 'Unsend for everyone' : 'Delete for me'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Forward Message Modal (to any User, Group, or Channel) */}
      <Modal
        open={Boolean(forwardTarget)}
        onClose={() => !forwardMsg.isPending && setForwardTarget(null)}
        title="Forward message"
      >
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <input
              className="field pl-9 text-sm"
              placeholder="Search user, group, or channel…"
              value={forwardSearch}
              onChange={(e) => setForwardSearch(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', 'All'],
                ['user', 'Users'],
                ['group', 'Groups'],
                ['channel', 'Channels'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => setForwardTypeFilter(val)}
                className={cx(
                  'rounded-full px-3 py-1 text-xs font-medium transition-colors',
                  forwardTypeFilter === val ? 'bg-accent text-white' : 'bg-subtle text-muted hover:text-ink',
                )}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="max-h-64 space-y-1 overflow-y-auto rounded-xl border border-line p-2">
            {forwardCandidates.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted">No matching chats found.</p>
            ) : (
              forwardCandidates.map((d) => {
                const checked = forwardPeers.includes(d.peerId);
                return (
                  <label
                    key={d.peerId}
                    className={cx(
                      'flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm transition-colors',
                      checked ? 'bg-accent-soft/60' : 'hover:bg-subtle',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setForwardPeers((prev) =>
                          prev.includes(d.peerId)
                            ? prev.filter((id) => id !== d.peerId)
                            : prev.length < 15
                              ? [...prev, d.peerId]
                              : prev,
                        )
                      }
                      className="size-4 accent-blue-600"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{d.title}</span>
                    <Badge tone={d.type === 'channel' ? 'blue' : d.type === 'group' ? 'green' : 'gray'}>
                      {d.type === 'user' ? 'User' : d.type === 'group' ? 'Group' : 'Channel'}
                    </Badge>
                  </label>
                );
              })
            )}
          </div>

          <div className="rounded-xl border border-line bg-subtle/40 px-3 py-2">
            <Switch
              label="Hide sender name"
              hint="Send as a clean copy without the 'Forwarded from' label"
              checked={forwardDropAuthor}
              onChange={setForwardDropAuthor}
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-xs text-muted">{forwardPeers.length} selected (max 15)</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={forwardMsg.isPending} onClick={() => setForwardTarget(null)}>
                Cancel
              </Button>
              <Button
                icon={Forward}
                loading={forwardMsg.isPending}
                disabled={forwardPeers.length === 0}
                onClick={() =>
                  forwardTarget &&
                  forwardMsg.mutate({
                    msgId: forwardTarget.id,
                    targetPeerIds: forwardPeers,
                    dropAuthor: forwardDropAuthor,
                  })
                }
              >
                Forward{forwardPeers.length > 0 ? ` (${forwardPeers.length})` : ''}
              </Button>
            </div>
          </div>
        </div>
      </Modal>

      <NativeTelegramCallModal call={activeCall} onEnd={() => setActiveCall(null)} />
    </div>
  );
}
