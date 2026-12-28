import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  Bot,
  FileText,
  Film,
  Forward,
  Image as ImageIcon,
  MessagesSquare,
  Mic,
  Music,
  Paperclip,
  Pencil,
  Phone,
  RotateCcw,
  Search,
  SendHorizontal,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  UsersRound,
  Video,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChatBubble, KIND_LABELS } from '../components/ChatMessage';
import { useBots, useUnread } from '../components/Layout';
import { CallChooserModal, createSelfHostedCall, LiveCallModal, type ActiveCallSession } from '../components/LiveCallModal';
import { VOICE_EFFECT_OPTIONS, formatDuration } from '../components/VoiceRecorder';
import { useToast } from '../components/toast';
import { Avatar, Badge, Button, cx, ErrorBox, Field, Modal, Skeleton, StatusBadge, Switch } from '../components/ui';
import { api, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fullName } from '../lib/format';
import type { ChatList, ChatMessage, ChatThread, Group, Member, Page, VoiceEffect } from '../lib/types';

const FILTERS = [
  ['all', 'All'],
  ['unread', 'Unread'],
  ['wrote', 'They wrote'],
] as const;

const shortTime = (value: string) => {
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

const dayName = (value: string) =>
  new Date(value).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function ChatListPane({
  activeId,
  activeBotId,
  activeGroupId,
  initialBotFilter,
}: {
  activeId: number | null;
  activeBotId: number | null;
  activeGroupId: number | null;
  initialBotFilter: string;
}) {
  const bots = useBots();
  const botList = bots.data ?? [];
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/groups') });
  const groupList = (groups.data ?? []).filter((g) => g.is_approved);
  const [botFilter, setBotFilter] = useState(initialBotFilter);
  const [groupFilter, setGroupFilter] = useState('');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all');
  const [limit, setLimit] = useState(30);
  const unreadTotal = Number(useUnread().data?.messages ?? 0);

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const chats = useQuery({
    queryKey: ['chats', term, filter, limit, botFilter, groupFilter],
    queryFn: () =>
      api<ChatList>(
        `/chats${query({ search: term, filter, limit, botId: botFilter || undefined, groupId: groupFilter || undefined })}`,
      ),
    placeholderData: keepPreviousData,
    refetchInterval: 4000,
  });

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="space-y-3 border-b border-line px-4 pt-4 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold tracking-tight">Inbox</h1>
            {chats.data && <span className="text-xs text-muted">({chats.data.total})</span>}
          </div>
          {unreadTotal > 0 && (
            <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent">
              {unreadTotal} unread
            </span>
          )}
        </div>
        {(botList.length > 1 || groupList.length > 0) && (
          <div className="flex gap-2">
            {botList.length > 1 && (
              <select
                className="field min-w-0 flex-1 py-1.5 text-xs"
                aria-label="Filter chats by bot"
                value={botFilter}
                onChange={(e) => setBotFilter(e.target.value)}
              >
                <option value="">All bots</option>
                {botList.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {b.username ? ` (@${b.username})` : ''}
                  </option>
                ))}
              </select>
            )}
            {groupList.length > 0 && (
              <select
                className="field min-w-0 flex-1 py-1.5 text-xs"
                aria-label="Filter chats by group"
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
              >
                <option value="">All groups</option>
                {groupList.map((g) => (
                  <option key={g.chat_id} value={g.chat_id}>
                    {g.title}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
        <div className="relative">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <input
            className="field pr-8 pl-9"
            placeholder="Search names or messages"
            aria-label="Search chats"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-muted hover:text-ink"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <div className="flex gap-1 rounded-xl bg-subtle p-1">
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              onClick={() => setFilter(value)}
              aria-pressed={filter === value}
              className={cx('relative flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors', filter === value ? 'text-ink' : 'text-muted hover:text-ink')}
            >
              {filter === value && <motion.span layoutId="chat-filter" className="absolute inset-0 rounded-lg bg-surface shadow-sm" />}
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {chats.isPending && (
          <div className="space-y-2 p-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        )}
        {chats.error && !chats.data && (
          <div className="p-2">
            <ErrorBox error={chats.error} onRetry={() => chats.refetch()} />
          </div>
        )}
        {chats.data?.total === 0 && (
          <p className="px-6 py-12 text-center text-sm text-muted">
            {term || filter !== 'all' || botFilter ? 'No matching chats.' : 'Chats appear when a bot sends someone a message, or someone writes to it.'}
          </p>
        )}
        <ul className="space-y-1">
          {chats.data?.items.map((c) => {
            const unread = Number(c.unread);
            const itemGroupKey = c.group_chat_id ? Number(c.group_chat_id) : 0;
            const active =
              c.telegram_id === activeId &&
              (!activeBotId || c.bot_id === activeBotId) &&
              (activeGroupId === null || activeGroupId === itemGroupKey);
            return (
              <li key={`${c.bot_id}:${c.telegram_id}:${itemGroupKey}`}>
                <Link
                  to={`/inbox/${c.telegram_id}?botId=${c.bot_id}&groupId=${itemGroupKey}`}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'flex items-center gap-3 rounded-xl px-3 py-3 transition-colors',
                    active ? 'bg-accent-soft ring-1 ring-accent/25' : 'hover:bg-subtle/75',
                  )}
                >
                  <Avatar name={fullName(c)} id={c.telegram_id} className="size-10" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={cx('truncate text-sm', unread || active ? 'font-semibold text-ink' : 'font-medium')}>
                        {fullName(c)}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted">{shortTime(c.last_at)}</span>
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      {c.group_title && (
                        <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-blue-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-blue-700 dark:text-blue-300">
                          <UsersRound className="size-2.5 shrink-0" />
                          <span className="truncate">{c.group_title}</span>
                        </span>
                      )}
                      {botList.length > 1 && (c.bot_username || c.bot_name) && (
                        <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-accent">
                          <Bot className="size-3" />
                          {c.bot_username ? `@${c.bot_username}` : c.bot_name}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 flex items-center justify-between gap-2">
                      <span className={cx('truncate text-xs', unread ? 'font-medium text-ink' : 'text-muted')}>
                        {c.last_direction === 'out' && <span className="opacity-70">Bot: </span>}
                        {c.last_text || KIND_LABELS[c.last_kind] || 'Message'}
                      </span>
                      {unread > 0 && (
                        <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-accent px-1.5 text-[11px] font-semibold text-white">
                          {unread > 99 ? '99+' : unread}
                        </motion.span>
                      )}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        {chats.data && chats.data.items.length < chats.data.total && limit < 1000 && (
          <div className="p-3 text-center">
            <Button variant="secondary" size="sm" onClick={() => setLimit((n) => n + 30)}>
              Show more chats
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

type ReplyAttachmentKind = 'auto' | 'photo' | 'video' | 'voice' | 'audio' | 'document';

interface PendingAttachment {
  file: Blob;
  filename: string;
  kind: ReplyAttachmentKind;
  previewUrl: string | null;
  mime: string;
  size: number;
  durationSec?: number | null;
}

const MAX_INBOX_MEDIA_BYTES = 15 * 1024 * 1024;

function formatBytes(bytes: number) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function pickInboxRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return undefined;
  return ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) =>
    MediaRecorder.isTypeSupported(m),
  );
}

function Composer({
  id,
  botId,
  groupId,
  groupTitle,
  botUsername,
  reachability,
}: {
  id: number;
  botId: number | null;
  groupId: number | null;
  groupTitle?: string | null;
  botUsername?: string | null;
  reachability: string;
}) {
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [voiceEffect, setVoiceEffect] = useState<VoiceEffect>('original');
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // Voice recording state
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [bars, setBars] = useState<number[]>([22, 34, 24, 38, 28, 42, 30, 34, 24, 32]);

  const toast = useToast();
  const client = useQueryClient();

  const mediaInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const discardOnStopRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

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
      for (const t of streamRef.current.getTracks()) t.stop();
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

  useEffect(() => {
    const url = attachment?.previewUrl;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [attachment?.previewUrl]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) setMenuOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const stageFile = (file: File, forcedKind: ReplyAttachmentKind = 'auto') => {
    if (file.size > MAX_INBOX_MEDIA_BYTES) {
      toast.error('The attachment must be 15 MB or smaller');
      return;
    }
    const mime = file.type || '';
    let kind: ReplyAttachmentKind = forcedKind;
    if (kind === 'auto') {
      if (mime.startsWith('image/') && file.size <= 10 * 1024 * 1024) kind = 'photo';
      else if (mime.startsWith('video/')) kind = 'video';
      else if (mime.startsWith('audio/')) kind = 'audio';
      else kind = 'document';
    }
    const needsPreview = mime.startsWith('image/') || mime.startsWith('audio/') || kind === 'voice';
    const previewUrl = needsPreview ? URL.createObjectURL(file) : null;
    setAttachment({
      file,
      filename: file.name || 'attachment',
      kind,
      previewUrl,
      mime,
      size: file.size,
      durationSec: null,
    });
    setMenuOpen(false);
  };

  async function startVoiceRecording() {
    if (recording || send.isPending) return;
    setMenuOpen(false);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error('Microphone recording is not supported in this browser. You can attach an audio file instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      discardOnStopRef.current = false;

      const mimeType = pickInboxRecorderMime();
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
        if (!blob.size) {
          toast.error('The recording was empty. Please try again.');
          return;
        }
        if (blob.size > MAX_INBOX_MEDIA_BYTES) {
          toast.error('The voice note must be 15 MB or smaller');
          return;
        }
        const previewUrl = URL.createObjectURL(blob);
        setAttachment({
          file: blob,
          filename: `voice${ext}`,
          kind: 'voice',
          previewUrl,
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
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          src.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            if (!audioCtxRef.current) return;
            analyser.getByteFrequencyData(data);
            const next: number[] = [];
            for (let i = 0; i < 10; i++) {
              next.push(Math.max(18, Math.min(100, Math.round(((data[i + 1] ?? 0) / 255) * 100))));
            }
            setBars(next);
            rafRef.current = window.requestAnimationFrame(tick);
          };
          rafRef.current = window.requestAnimationFrame(tick);
        }
      } catch {
        // Optional live visualizer
      }

      startedAtRef.current = Date.now();
      setElapsedSec(0);
      setRecording(true);
      recorder.start(250);
      timerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setElapsedSec(secs);
        if (secs >= 300 && recorderRef.current?.state === 'recording') {
          recorderRef.current.stop();
        }
      }, 250);
    } catch (err) {
      stopMediaResources();
      setRecording(false);
      const msg = err instanceof Error ? err.message : '';
      if (/denied|notallowed|permission/i.test(msg)) {
        toast.error('Microphone access was blocked. Allow microphone permission in your browser, or attach an audio file.');
      } else {
        toast.error('Could not access your microphone. Please check your device or attach an audio file.');
      }
    }
  }

  const stopVoiceRecording = (discard = false) => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      discardOnStopRef.current = discard;
      recorderRef.current.stop();
    } else {
      stopMediaResources();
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
          kind: payload.pending.kind,
          botId: botId ?? undefined,
          groupId: groupId !== null && groupId !== 0 ? groupId : undefined,
          duration: payload.pending.durationSec ?? undefined,
          voiceEffect: payload.pending.kind === 'voice' ? voiceEffect : undefined,
        });
        return api(`/chats/${id}/media${qs}`, { method: 'POST', body: form });
      }
      return api(`/chats/${id}/messages`, {
        method: 'POST',
        body: {
          text: payload.message,
          ...(botId ? { botId } : {}),
          ...(groupId !== null && groupId !== 0 ? { groupId } : {}),
        },
      });
    },
    onSuccess: async () => {
      setText('');
      setAttachment(null);
      setVoiceEffect('original');
      await client.invalidateQueries({ queryKey: ['chat', id] });
      client.invalidateQueries({ queryKey: ['chats'] });
    },
    onError: (err) => {
      toast.error(err);
      client.invalidateQueries({ queryKey: ['chat', id] });
    },
  });

  const maxLen = attachment ? 1024 : 4096;
  const canSend = !send.isPending && !recording && text.length <= maxLen && (Boolean(attachment) || Boolean(text.trim()));

  const submit = () => {
    if (canSend) send.mutate({ message: text, pending: attachment });
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const fileItem = items.find((item) => item.kind === 'file');
    const pasted = fileItem?.getAsFile();
    if (pasted) {
      e.preventDefault();
      stageFile(pasted, 'auto');
    }
  };

  const handleDrop = (e: DragEvent<HTMLFormElement>) => {
    e.preventDefault();
    setDragOver(false);
    const dropped = e.dataTransfer?.files?.[0];
    if (dropped) stageFile(dropped, 'auto');
  };

  if (reachability !== 'reachable') {
    return (
      <div className="border-t border-line bg-surface px-6 py-4 text-center text-sm text-muted">
        {reachability === 'blocked'
          ? 'This person has blocked the bot, so you cannot reply.'
          : 'You can reply after this person presses Start or sends the bot a message.'}
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => (e.preventDefault(), submit())}
      onDragOver={(e) => (e.preventDefault(), setDragOver(true))}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      className={cx(
        'border-t border-line bg-surface px-4 py-3 transition-colors sm:px-6',
        dragOver && 'bg-accent-soft/50 ring-2 ring-accent/40 ring-inset',
      )}
    >
      {/* Hidden file pickers */}
      <input
        ref={mediaInputRef}
        type="file"
        accept="image/*,video/*"
        hidden
        onChange={(e) => {
          if (e.target.files?.[0]) stageFile(e.target.files[0], 'auto');
          e.target.value = '';
        }}
      />
      <input
        ref={docInputRef}
        type="file"
        hidden
        onChange={(e) => {
          if (e.target.files?.[0]) stageFile(e.target.files[0], 'document');
          e.target.value = '';
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*,.ogg,.webm,.mp3,.m4a,.wav,.aac"
        hidden
        onChange={(e) => {
          if (e.target.files?.[0]) stageFile(e.target.files[0], 'voice');
          e.target.value = '';
        }}
      />

      <div className="mx-auto max-w-4xl space-y-2.5">
        {/* Live voice recording bar */}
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
                <span
                  key={i}
                  className="w-1 rounded-full bg-rose-500 transition-all duration-75"
                  style={{ height: `${Math.max(5, Math.round((h / 100) * 20))}px` }}
                />
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => stopVoiceRecording(true)}>
                Cancel
              </Button>
              <Button variant="danger" size="sm" icon={Square} onClick={() => stopVoiceRecording(false)}>
                Stop
              </Button>
            </div>
          </div>
        )}

        {/* Staged media / voice / file preview */}
        {attachment && !recording && (
          <div className="rounded-xl border border-line bg-subtle/60 p-2.5">
            <div className="flex items-center gap-3">
              {attachment.kind === 'photo' && attachment.previewUrl ? (
                <img
                  src={attachment.previewUrl}
                  alt="Attachment preview"
                  className="size-14 shrink-0 rounded-lg border border-line object-cover"
                />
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
                  {attachment.mime.startsWith('image/') && attachment.size <= 10 * 1024 * 1024 && (
                    <button
                      type="button"
                      onClick={() =>
                        setAttachment((prev) =>
                          prev ? { ...prev, kind: prev.kind === 'photo' ? 'document' : 'photo' } : null,
                        )
                      }
                      className="rounded-md border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-muted hover:border-accent hover:text-ink"
                    >
                      {attachment.kind === 'photo' ? 'Send as file instead' : 'Send as photo'}
                    </button>
                  )}
                  {attachment.kind === 'voice' && (
                    <>
                      <label className="inline-flex items-center gap-1 text-[11px] text-muted">
                        <Sparkles className="size-3 text-accent" />
                        <select
                          className="rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink"
                          aria-label="Inbox voice changer"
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
                        onClick={() => {
                          setAttachment(null);
                          void startVoiceRecording();
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-muted hover:border-accent hover:text-ink"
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

              <button
                type="button"
                onClick={() => setAttachment(null)}
                aria-label="Remove attachment"
                className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-ink"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>
        )}

        {/* Main reply bar */}
        <div className="flex items-end gap-2">
          {/* Attachment menu button */}
          <div ref={menuRef} className="relative shrink-0">
            <button
              type="button"
              disabled={send.isPending || recording}
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="Attach photo, video, audio or file"
              title="Attach photo, video, audio or file"
              className={cx(
                'grid size-11 place-items-center rounded-xl border border-line bg-subtle/60 text-muted transition-colors hover:border-accent hover:text-ink disabled:opacity-50',
                menuOpen && 'border-accent bg-accent-soft text-accent',
              )}
            >
              <Paperclip className="size-5" />
            </button>

            {menuOpen && (
              <div className="absolute bottom-13 left-0 z-30 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1.5 shadow-xl">
                <button
                  type="button"
                  onClick={() => mediaInputRef.current?.click()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink hover:bg-subtle"
                >
                  <ImageIcon className="size-4 text-blue-500" />
                  <span>Photo or Video</span>
                </button>
                <button
                  type="button"
                  onClick={() => docInputRef.current?.click()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink hover:bg-subtle"
                >
                  <FileText className="size-4 text-emerald-500" />
                  <span>Document / File</span>
                </button>
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink hover:bg-subtle"
                >
                  <Music className="size-4 text-violet-500" />
                  <span>Upload Voice / Audio</span>
                </button>
              </div>
            )}
          </div>

          {/* Live mic recorder button */}
          <button
            type="button"
            disabled={send.isPending}
            onClick={() => (recording ? stopVoiceRecording(false) : void startVoiceRecording())}
            aria-label={recording ? 'Stop recording voice note' : 'Record voice note'}
            title={recording ? 'Stop recording' : 'Record voice note'}
            className={cx(
              'grid size-11 shrink-0 place-items-center rounded-xl border transition-colors disabled:opacity-50',
              recording
                ? 'border-rose-500 bg-rose-500 text-white'
                : 'border-line bg-subtle/60 text-muted hover:border-accent hover:text-ink',
            )}
          >
            {recording ? <Square className="size-4" /> : <Mic className="size-5" />}
          </button>

          <textarea
            className="field max-h-44 min-h-11 flex-1 resize-none py-2.5"
            rows={Math.min(5, text.split('\n').length)}
            placeholder={attachment ? 'Add a caption (optional)…' : 'Write a reply, paste an image, or drop a file…'}
            aria-label="Reply"
            value={text}
            readOnly={send.isPending}
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              // Enter sends on computers; phones keep it for new lines. Ignore Enter while an IME is composing.
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) {
                e.preventDefault();
                submit();
              }
            }}
          />

          <Button
            type="submit"
            icon={SendHorizontal}
            loading={send.isPending}
            disabled={!canSend}
            aria-label="Send reply"
            className="h-11 px-4"
          >
            <span className="hidden sm:inline">Send</span>
          </Button>
        </div>

        <p className="flex justify-between text-[11px] text-muted">
          <span>
            {groupTitle ? `Replying in ${groupTitle} via ` : 'Sent as '}
            {botUsername ? `@${botUsername}` : 'the bot'} · Text, voice, photos, videos &amp; files up to 15 MB
          </span>
          {text.length > (attachment ? 800 : 3500) && (
            <span className={cx(text.length > maxLen && 'text-rose-500')}>
              {text.length} / {maxLen}
            </span>
          )}
        </p>
      </div>
    </form>
  );
}

function Thread({ id, botId, groupId }: { id: number; botId: number | null; groupId: number | null }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const { canViewMemberDetails } = useAuth();
  const bots = useBots();
  const [limit, setLimit] = useState(60);
  const chat = useQuery({
    queryKey: ['chat', id, botId, groupId, limit],
    queryFn: () =>
      api<ChatThread>(
        `/chats/${id}${query({ limit, botId: botId ?? undefined, groupId: groupId !== null ? groupId : undefined })}`,
      ),
    placeholderData: keepPreviousData,
    refetchInterval: 3000,
  });

  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const toast = useToast();
  const [showJump, setShowJump] = useState(false);
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  const [editTarget, setEditTarget] = useState<ChatMessage | null>(null);
  const [editText, setEditText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ChatMessage | null>(null);
  const [forwardTarget, setForwardTarget] = useState<ChatMessage | null>(null);
  const [forwardGroups, setForwardGroups] = useState<number[]>([]);
  const [forwardMembers, setForwardMembers] = useState<number[]>([]);
  const [forwardSearch, setForwardSearch] = useState('');
  const [forwardDropAuthor, setForwardDropAuthor] = useState(false);
  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);
  const [callPickerMode, setCallPickerMode] = useState<'audio' | 'video' | null>(null);
  // Messages present on first load appear instantly; only later arrivals animate.
  const initialLast = useRef<number | null>(null);
  const previousHeight = useRef<number | null>(null);

  const messages = chat.data?.messages ?? [];
  const lastId = messages.at(-1)?.id ?? 0;
  const firstId = messages[0]?.id ?? 0;
  if (initialLast.current === null && chat.data) initialLast.current = lastId;

  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  useLayoutEffect(() => {
    if (atBottom.current) toBottom();
    else if (lastId > (initialLast.current ?? 0)) setShowJump(true);
  }, [lastId]);

  // Keeps the reader's place when earlier messages are added above.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && previousHeight.current !== null) {
      el.scrollTop += el.scrollHeight - previousHeight.current;
      previousHeight.current = null;
    }
  }, [firstId]);

  // A resized box (rotation, or a phone keyboard opening) must not hide the newest message.
  const loaded = Boolean(chat.data);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => atBottom.current && toBottom());
    observer.observe(el);
    return () => observer.disconnect();
  }, [loaded]);

  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  const resolvedBotId = chat.data?.bot?.id ?? botId;

  const forwardGroupsQuery = useQuery({
    queryKey: ['groups'],
    queryFn: () => api<Group[]>('/groups'),
    enabled: Boolean(forwardTarget),
  });

  const forwardMembersQuery = useQuery({
    queryKey: ['members', 'forward', resolvedBotId, forwardSearch],
    queryFn: () =>
      api<Page<Member>>(
        `/members${query({
          reachability: 'reachable',
          botId: resolvedBotId ?? undefined,
          search: forwardSearch.trim() || undefined,
          pageSize: 30,
        })}`,
      ),
    enabled: Boolean(forwardTarget),
  });

  const editMsg = useMutation({
    mutationFn: ({ msgId, text }: { msgId: number; text: string }) =>
      api(`/chats/${id}/messages/${msgId}`, {
        method: 'PATCH',
        body: {
          text,
          ...(resolvedBotId ? { botId: resolvedBotId } : {}),
          ...(groupId !== null ? { groupId } : {}),
        },
      }),
    onSuccess: () => {
      toast.success('Message edited');
      setEditTarget(null);
      setEditText('');
      client.invalidateQueries({ queryKey: ['chat', id] });
      client.invalidateQueries({ queryKey: ['chats'] });
    },
    onError: toast.error,
  });

  const deleteMsg = useMutation({
    mutationFn: (msgId: number) =>
      api(
        `/chats/${id}/messages/${msgId}${query({
          botId: resolvedBotId ?? undefined,
          groupId: groupId !== null ? groupId : undefined,
        })}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      toast.success('Message unsent');
      setDeleteTarget(null);
      client.invalidateQueries({ queryKey: ['chat', id] });
      client.invalidateQueries({ queryKey: ['chats'] });
    },
    onError: toast.error,
  });

  const forwardMsg = useMutation({
    mutationFn: (msgId: number) =>
      api<{ ok: boolean; forwardedCount: number; failedCount: number }>(`/chats/${id}/messages/${msgId}/forward`, {
        method: 'POST',
        body: {
          ...(resolvedBotId ? { botId: resolvedBotId } : {}),
          ...(groupId !== null ? { groupId } : {}),
          targetGroupIds: forwardGroups,
          targetMemberIds: forwardMembers,
          dropAuthor: forwardDropAuthor,
        },
      }),
    onSuccess: (res) => {
      toast.success(
        res.failedCount > 0
          ? `Forwarded to ${res.forwardedCount} destination(s) (${res.failedCount} failed)`
          : `Forwarded to ${res.forwardedCount} destination${res.forwardedCount === 1 ? '' : 's'}`,
      );
      setForwardTarget(null);
      setForwardGroups([]);
      setForwardMembers([]);
      setForwardSearch('');
      setForwardDropAuthor(false);
      client.invalidateQueries({ queryKey: ['chats'] });
    },
    onError: toast.error,
  });

  const startCall = useMutation({
    mutationFn: async (mode: 'audio' | 'video') => {
      const targetName = chat.data ? fullName(chat.data.member) : 'User';
      const targetUsername = chat.data?.member.username ?? null;
      const { session, buttonInviteText } = await createSelfHostedCall(mode, targetName, targetUsername);
      await api(`/chats/${id}/messages`, {
        method: 'POST',
        body: {
          text: buttonInviteText,
          callInvite: { mode, url: session.shareUrl },
          ...(resolvedBotId ? { botId: resolvedBotId } : {}),
          ...(groupId !== null ? { groupId } : {}),
        },
      });
      return session;
    },
    onSuccess: (session) => {
      setCallPickerMode(null);
      setActiveCall(session);
      client.invalidateQueries({ queryKey: ['chat', id] });
      client.invalidateQueries({ queryKey: ['chats'] });
    },
    onError: toast.error,
  });

  // Marks messages as read only while the chat is actually on screen.
  const newestUnread = messages.filter((m) => m.direction === 'in' && !m.read_at).at(-1)?.id;
  useEffect(() => {
    if (!newestUnread || !visible) return;
    api(`/chats/${id}/read`, {
      method: 'POST',
      body: {
        upTo: newestUnread,
        ...(resolvedBotId ? { botId: resolvedBotId } : {}),
        ...(groupId !== null ? { groupId } : {}),
      },
    })
      .then(() => {
        client.invalidateQueries({ queryKey: ['chats'] });
        client.invalidateQueries({ queryKey: ['unread'] });
      })
      .catch(() => {});
  }, [newestUnread, visible, id, resolvedBotId, groupId, client]);

  const back = (
    <button onClick={() => navigate('/inbox')} aria-label="Back to chats" className="rounded-lg p-2 text-muted hover:bg-subtle md:hidden">
      <ArrowLeft className="size-5" />
    </button>
  );

  if (!chat.data) {
    return (
      <div className="p-6">
        {back}
        {chat.error ? <ErrorBox error={chat.error} onRetry={() => chat.refetch()} /> : <Skeleton className="h-96" />}
      </div>
    );
  }
  const { member, total, bot, group } = chat.data;
  const byTelegramId = new Map(messages.filter((m) => m.tg_message_id !== null).map((m) => [Number(m.tg_message_id), m]));

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <header className="flex items-center gap-3 border-b border-line bg-surface px-4 py-3 sm:px-6">
        {back}
        <Avatar name={fullName(member)} id={member.telegram_id} className="size-10" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-semibold">{fullName(member)}</p>
            {group && (
              <Badge tone="blue">
                <UsersRound className="size-3" />
                {group.title}
              </Badge>
            )}
            {(bots.data?.length ?? 0) > 1 && bot && (
              <Badge tone="gray">
                <Bot className="size-3" />
                {bot.username ? `@${bot.username}` : bot.name}
              </Badge>
            )}
          </div>
          {canViewMemberDetails ? (
            <p className="truncate text-xs text-muted">
              {member.username ? `@${member.username} · ` : ''}ID {member.telegram_id}
            </p>
          ) : (
            <p className="truncate text-xs text-muted">Private bot conversation</p>
          )}
        </div>
        <StatusBadge value={member.reachability} />
        {member.reachability === 'reachable' && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={startCall.isPending}
              onClick={() => setCallPickerMode('audio')}
              aria-label="Voice call"
              title="Voice call options (Bot Live Call or Telegram App)"
              className="rounded-lg p-2 text-accent transition-colors hover:bg-accent-soft disabled:opacity-50"
            >
              <Phone className="size-4.5" />
            </button>
            <button
              type="button"
              disabled={startCall.isPending}
              onClick={() => setCallPickerMode('video')}
              aria-label="Live video call"
              title="Video call options (Bot Live Call or Telegram App)"
              className="rounded-lg p-2 text-emerald-600 transition-colors hover:bg-emerald-500/12 disabled:opacity-50 dark:text-emerald-400"
            >
              <Video className="size-4.5" />
            </button>
          </div>
        )}
        {canViewMemberDetails && (
          <Link to={`/members?open=${member.telegram_id}`} aria-label="View profile" title="View profile" className="rounded-lg p-2 text-muted hover:bg-subtle hover:text-ink">
            <UserRound className="size-5" />
          </Link>
        )}
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            if (atBottom.current) setShowJump(false);
          }}
          // Photos change the height after they load, so stay pinned to the newest message.
          onLoadCapture={() => atBottom.current && toBottom()}
          className="h-full overflow-y-auto px-4 py-5 sm:px-6"
        >
          <div className="mx-auto max-w-4xl">
            {messages.length < total && limit < 5000 && (
              <div className="mb-4 text-center">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={chat.isFetching && chat.isPlaceholderData}
                  onClick={() => {
                    previousHeight.current = scroller.current?.scrollHeight ?? null;
                    atBottom.current = false;
                    setLimit((n) => n + 60);
                  }}
                >
                  Load earlier messages
                </Button>
              </div>
            )}
            {!messages.length && <p className="py-14 text-center text-sm text-muted">No saved messages with this person yet.</p>}
            <ul className="space-y-3" aria-live="polite">
              {messages.map((m, i) => (
                <Fragment key={m.id}>
                  {(i === 0 || dayName(messages[i - 1].created_at) !== dayName(m.created_at)) && (
                    <li className="py-2 text-center">
                      <span className="rounded-full border border-line bg-surface px-3 py-1 text-[11px] font-medium text-muted shadow-xs">
                        {dayName(m.created_at)}
                      </span>
                    </li>
                  )}
                  <ChatBubble
                    m={m}
                    animate={m.id > (initialLast.current ?? 0)}
                    quoted={m.reply_to_tg_id ? byTelegramId.get(Number(m.reply_to_tg_id)) : undefined}
                    onEdit={(msg) => {
                      setEditTarget(msg);
                      setEditText(msg.text);
                    }}
                    onDelete={(msg) => setDeleteTarget(msg)}
                    onForward={(msg) => {
                      setForwardTarget(msg);
                      setForwardGroups([]);
                      setForwardMembers([]);
                      setForwardSearch('');
                      setForwardDropAuthor(false);
                    }}
                  />
                </Fragment>
              ))}
            </ul>
          </div>
        </div>
        {showJump && (
          <Button size="sm" icon={ArrowDown} className="absolute bottom-4 left-1/2 -translate-x-1/2 shadow-lg" onClick={() => (toBottom(), setShowJump(false))}>
            New messages
          </Button>
        )}
      </div>

      <Composer
        id={id}
        botId={resolvedBotId}
        groupId={group?.chat_id ?? groupId}
        groupTitle={group?.title}
        botUsername={bot?.username}
        reachability={member.reachability}
      />

      {/* Edit Message Modal */}
      <Modal open={Boolean(editTarget)} onClose={() => !editMsg.isPending && setEditTarget(null)} title="Edit message">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (editTarget && editText.trim()) editMsg.mutate({ msgId: editTarget.id, text: editText.trim() });
          }}
          className="space-y-4"
        >
          <Field label={editTarget?.kind === 'text' ? 'Message text' : 'Caption'}>
            <textarea
              className="field min-h-28 resize-y"
              autoFocus
              maxLength={editTarget?.kind === 'text' ? 4096 : 1024}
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

      {/* Delete / Unsend Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => !deleteMsg.isPending && setDeleteTarget(null)}
        title="Unsend / Delete message?"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">
            This will remove the message from the user&apos;s Telegram chat as well as the Portal Inbox.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={deleteMsg.isPending} onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              icon={Trash2}
              loading={deleteMsg.isPending}
              onClick={() => deleteTarget && deleteMsg.mutate(deleteTarget.id)}
            >
              Unsend message
            </Button>
          </div>
        </div>
      </Modal>

      {/* Forward Message Modal (Groups & Reachable Users) */}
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
              placeholder="Search groups or users…"
              value={forwardSearch}
              onChange={(e) => setForwardSearch(e.target.value)}
            />
          </div>

          <div className="max-h-64 space-y-3 overflow-y-auto rounded-xl border border-line p-2.5">
            <div>
              <p className="mb-1 px-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Groups / Channels</p>
              {(forwardGroupsQuery.data ?? [])
                .filter(
                  (g) =>
                    g.is_approved &&
                    (!resolvedBotId || !g.bot_id || g.bot_id === resolvedBotId) &&
                    (!forwardSearch.trim() || g.title.toLowerCase().includes(forwardSearch.trim().toLowerCase())),
                )
                .map((g) => {
                  const checked = forwardGroups.includes(g.chat_id);
                  return (
                    <label key={g.chat_id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-subtle">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setForwardGroups((prev) =>
                            prev.includes(g.chat_id) ? prev.filter((x) => x !== g.chat_id) : [...prev, g.chat_id],
                          )
                        }
                        className="size-4 accent-blue-600"
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">{g.title}</span>
                      <Badge tone="green">Group</Badge>
                    </label>
                  );
                })}
            </div>

            <div className="border-t border-line pt-2">
              <p className="mb-1 px-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Reachable Users</p>
              {(forwardMembersQuery.data?.items ?? []).map((u) => {
                const checked = forwardMembers.includes(u.telegram_id);
                return (
                  <label key={u.telegram_id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-subtle">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setForwardMembers((prev) =>
                          prev.includes(u.telegram_id) ? prev.filter((x) => x !== u.telegram_id) : [...prev, u.telegram_id],
                        )
                      }
                      className="size-4 accent-blue-600"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {fullName(u)} {u.username && <span className="text-xs text-muted">@{u.username}</span>}
                    </span>
                    <Badge tone="gray">User</Badge>
                  </label>
                );
              })}
            </div>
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
            <span className="text-xs text-muted">{forwardGroups.length + forwardMembers.length} selected</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={forwardMsg.isPending} onClick={() => setForwardTarget(null)}>
                Cancel
              </Button>
              <Button
                icon={Forward}
                loading={forwardMsg.isPending}
                disabled={forwardGroups.length + forwardMembers.length === 0}
                onClick={() => forwardTarget && forwardMsg.mutate(forwardTarget.id)}
              >
                Forward{forwardGroups.length + forwardMembers.length > 0 ? ` (${forwardGroups.length + forwardMembers.length})` : ''}
              </Button>
            </div>
          </div>
        </div>
      </Modal>

      <CallChooserModal
        mode={callPickerMode}
        peerTitle={fullName(member)}
        peerUsername={canViewMemberDetails ? member.username : null}
        source="bot"
        starting={startCall.isPending}
        onClose={() => setCallPickerMode(null)}
        onStartPortalCall={(m) => startCall.mutate(m)}
      />

      <LiveCallModal call={activeCall} onEnd={() => setActiveCall(null)} />
    </div>
  );
}

export default function Inbox() {
  const param = useParams().id;
  const [searchParams] = useSearchParams();
  const id = param && /^\d+$/.test(param) ? Number(param) : null;
  const botIdParam = searchParams.get('botId');
  const activeBotId = botIdParam && /^\d+$/.test(botIdParam) ? Number(botIdParam) : null;
  const groupIdParam = searchParams.get('groupId');
  const activeGroupId = groupIdParam && /^-?\d+$/.test(groupIdParam) ? Number(groupIdParam) : null;
  return (
    <div className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)] overflow-hidden bg-surface md:grid-cols-[19rem_minmax(0,1fr)] xl:grid-cols-[21.5rem_minmax(0,1fr)]">
      <aside className={cx('min-h-0 border-line md:block md:border-r', id !== null && 'hidden')}>
        <ChatListPane
          activeId={id}
          activeBotId={activeBotId}
          activeGroupId={activeGroupId}
          initialBotFilter={id === null && botIdParam ? botIdParam : ''}
        />
      </aside>
      <section className={cx('min-h-0 min-w-0 bg-bg', id === null && 'hidden md:block')}>
        {id === null ? (
          <div className="grid h-full place-items-center p-8 text-center">
            <div className="max-w-xs">
              <span className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent">
                <MessagesSquare className="size-7" />
              </span>
              <p className="text-base font-semibold">Select a conversation</p>
              <p className="mt-1.5 text-sm text-muted">Choose a chat on the left to read messages and reply directly as the bot.</p>
            </div>
          </div>
        ) : (
          // The key resets scroll position and the draft when switching chats, bots, or group threads.
          <Thread
            key={`${id}-${activeBotId ?? 'auto'}-${activeGroupId ?? 'all'}`}
            id={id}
            botId={activeBotId}
            groupId={activeGroupId}
          />
        )}
      </section>
    </div>
  );
}
