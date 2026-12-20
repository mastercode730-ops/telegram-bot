import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BellOff,
  Bot,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  ImagePlus,
  LoaderCircle,
  Megaphone,
  Mic,
  Pin,
  Plus,
  Send,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useRef, useState, type FormEvent } from 'react';
import { useBots, useStatus } from '../components/Layout';
import { MessageInput } from '../components/MessageInput';
import { MessagePreview, visibleLength } from '../components/MessagePreview';
import { VoiceRecorder, formatDuration, voiceEffectLabel } from '../components/VoiceRecorder';
import { useToast } from '../components/toast';
import {
  Avatar,
  Badge,
  Button,
  ConfirmButton,
  cx,
  EmptyState,
  ErrorBox,
  Field,
  PageHeader,
  Skeleton,
  StatusBadge,
  Switch,
} from '../components/ui';
import { api, apiUrl, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime } from '../lib/format';
import type { Broadcast, Button_, Group, Template, VoiceEffect } from '../lib/types';

function toLocalDateTimeInput(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultScheduleDate() {
  const d = new Date(Date.now() + 15 * 60_000);
  d.setSeconds(0, 0);
  return toLocalDateTimeInput(d);
}

function nextOccurrenceAt(hour: number, minute = 0) {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  if (d.getTime() <= Date.now() + 60_000) d.setDate(d.getDate() + 1);
  return toLocalDateTimeInput(d);
}

function ImageUpload({ imageId, onChange }: { imageId: number | null; onChange: (id: number | null) => void }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  async function upload(file?: File) {
    if (!file) return;
    if (!['image/jpeg', 'image/png'].includes(file.type)) return toast.error('Only JPG and PNG images are supported');
    if (file.size > 5 * 1024 * 1024) return toast.error('The image must be 5 MB or smaller');
    setBusy(true);
    try {
      const body = new FormData();
      body.append('file', file);
      onChange((await api<{ id: number }>('/images', { method: 'POST', body })).id);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <input ref={input} type="file" accept="image/jpeg,image/png" hidden onChange={(e) => (upload(e.target.files?.[0]), (e.target.value = ''))} />
      {imageId ? (
        <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} className="relative overflow-hidden rounded-xl border border-line">
          <img src={apiUrl(`/images/${imageId}`)} alt="Broadcast attachment" className="max-h-52 w-full object-cover" />
          <div className="absolute top-2 right-2 flex gap-2">
            <Button variant="secondary" size="sm" loading={busy} onClick={() => input.current?.click()}>
              Replace
            </Button>
            <Button variant="secondary" size="sm" icon={X} aria-label="Remove image" onClick={() => onChange(null)} />
          </div>
        </motion.div>
      ) : (
        <button
          type="button"
          onClick={() => input.current?.click()}
          onDragOver={(e) => (e.preventDefault(), setOver(true))}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => (e.preventDefault(), setOver(false), upload(e.dataTransfer.files[0]))}
          className={cx(
            'flex w-full flex-col items-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-6 transition-all',
            over ? 'scale-[1.01] border-accent bg-accent-soft' : 'border-line hover:border-accent hover:bg-subtle/60',
          )}
        >
          {busy ? <LoaderCircle className="size-6 animate-spin text-accent" /> : <ImagePlus className="size-6 text-accent" />}
          <span className="text-sm font-medium">{busy ? 'Uploading…' : 'Drop an image here, or click to choose'}</span>
          <span className="text-xs text-muted">Optional · JPG or PNG, up to 5 MB</span>
        </button>
      )}
    </>
  );
}

function BroadcastRow({
  item,
  canWrite,
  canDelete,
  showBotBadge,
}: {
  item: Broadcast;
  canWrite: boolean;
  canDelete: boolean;
  showBotBadge: boolean;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(item.failed_count > 0);

  const cancel = useMutation({
    mutationFn: () => api(`/broadcasts/${item.id}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Broadcast cancelled');
      client.invalidateQueries({ queryKey: ['broadcasts'] });
    },
    onError: toast.error,
  });

  const plainSnippet = item.body.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

  return (
    <li className="px-4 py-3.5">
      <div className="flex flex-wrap items-start gap-3">
        {item.image_id ? (
          <img src={apiUrl(`/images/${item.image_id}`)} alt="" className="size-11 shrink-0 rounded-xl border border-line object-cover" />
        ) : item.voice_id ? (
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
            <Mic className="size-5" />
          </span>
        ) : (
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
            <Megaphone className="size-5" />
          </span>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-semibold">{item.title || 'Group broadcast'}</span>
            <StatusBadge value={item.status} />
            {item.template_name && <Badge tone="blue">Template: {item.template_name}</Badge>}
            {item.voice_id && (
              <Badge tone="blue">
                <Mic className="size-3" /> Voice{item.voice_duration_sec ? ` ${formatDuration(item.voice_duration_sec)}` : ''}
              </Badge>
            )}
            {item.voice_id && item.voice_effect && item.voice_effect !== 'original' && (
              <Badge tone="amber">
                <Sparkles className="size-3" /> {voiceEffectLabel(item.voice_effect)}
              </Badge>
            )}
            {item.pin_message && (
              <Badge tone="gray">
                <Pin className="size-3" /> Pinned
              </Badge>
            )}
            {item.disable_notification && (
              <Badge tone="gray">
                <BellOff className="size-3" /> Silent
              </Badge>
            )}
          </div>
          {plainSnippet && <p className="mt-0.5 line-clamp-2 text-xs text-muted">{plainSnippet}</p>}
          {item.voice_id && (
            <audio
              controls
              preload="none"
              src={apiUrl(`/voices/${item.voice_id}`)}
              className="mt-2 h-8 max-w-xs"
            />
          )}
          <p className="mt-1 text-xs text-muted">
            {item.scheduled_at && item.status === 'pending' ? (
              <>
                Scheduled for <b className="text-ink">{dateTime(item.scheduled_at)}</b>
              </>
            ) : (
              <>
                <b className="text-ink">
                  {item.sent_count} / {item.total_groups}
                </b>{' '}
                group{item.total_groups === 1 ? '' : 's'} sent
                {item.failed_count > 0 && <span className="text-rose-500"> · {item.failed_count} failed</span>}
              </>
            )}
            {item.created_by_username && ` · by ${item.created_by_username}`}
            {` · ${dateTime(item.created_at)}`}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {canWrite && item.status === 'pending' && (
            <Button variant="secondary" size="sm" icon={XCircle} loading={cancel.isPending} onClick={() => cancel.mutate()}>
              Cancel
            </Button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? 'Hide group delivery details' : 'Show group delivery details'}
            className="rounded-lg p-1.5 text-muted hover:bg-subtle hover:text-ink"
          >
            {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
          {canDelete && (
            <ConfirmButton
              size="sm"
              icon={Trash2}
              aria-label="Remove broadcast"
              title="Remove this broadcast from the portal?"
              message="This hides the broadcast from the portal view (and cancels it if still pending). All broadcast records stay safely archived in the database."
              confirmLabel="Remove"
              onConfirm={async () => {
                try {
                  await api(`/broadcasts/${item.id}`, { method: 'DELETE' });
                  toast.success('Broadcast removed from portal');
                  client.invalidateQueries({ queryKey: ['broadcasts'] });
                } catch (err) {
                  toast.error(err);
                  throw err;
                }
              }}
            />
          )}
        </div>
      </div>

      {expanded && item.deliveries?.length > 0 && (
        <div className="mt-3 rounded-xl border border-line bg-subtle/50 p-2.5">
          <p className="mb-1.5 px-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
            Target groups ({item.deliveries.length})
          </p>
          <ul className="divide-y divide-line/70">
            {item.deliveries.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-1 py-1.5 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium text-ink">{d.group_title}</span>
                  {showBotBadge && (d.bot_username || d.bot_name) && (
                    <Badge tone="gray">
                      <Bot className="size-3" />
                      {d.bot_username ? `@${d.bot_username}` : d.bot_name}
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {d.detail && <span className="max-w-xs truncate text-rose-600 dark:text-rose-300" title={d.detail}>{d.detail}</span>}
                  <StatusBadge value={d.status} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

export default function Broadcasts() {
  const toast = useToast();
  const client = useQueryClient();
  const status = useStatus();
  const bots = useBots();
  const botList = bots.data ?? [];
  const { can, isSuperAdmin } = useAuth();
  const canWrite = can('broadcasts:write');
  const canDelete = can('broadcasts:delete');

  const [tab, setTab] = useState<'compose' | 'history'>(canWrite ? 'compose' : 'history');
  const [historyBotFilter, setHistoryBotFilter] = useState('');

  // Composer state
  const [groupBotFilter, setGroupBotFilter] = useState('');
  const [selectedGroups, setSelectedGroups] = useState<number[]>([]);
  const [contentMode, setContentMode] = useState<'custom' | 'template'>('custom');
  const [templateId, setTemplateId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [imageId, setImageId] = useState<number | null>(null);
  const [voiceId, setVoiceId] = useState<number | null>(null);
  const [voiceEffect, setVoiceEffect] = useState<VoiceEffect>('auto');
  const [voiceDuration, setVoiceDuration] = useState<number | null>(null);
  const [buttons, setButtons] = useState<Button_[]>([]);
  const [timing, setTiming] = useState<'now' | 'later'>('now');
  const [scheduledLocal, setScheduledLocal] = useState(defaultScheduleDate);
  const [disableNotification, setDisableNotification] = useState(false);
  const [pinMessage, setPinMessage] = useState(false);

  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/groups') });
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api<Template[]>('/templates') });
  const broadcasts = useQuery({
    queryKey: ['broadcasts', historyBotFilter],
    queryFn: () => api<Broadcast[]>(`/broadcasts${query({ botId: historyBotFilter || undefined })}`),
    refetchInterval: 6000,
  });

  const approvedGroups = (groups.data ?? []).filter((g) => g.is_approved);
  const visibleGroups = groupBotFilter
    ? approvedGroups.filter((g) => String(g.bot_id) === groupBotFilter)
    : approvedGroups;

  const selectedTemplate = (templates.data ?? []).find((t) => String(t.id) === templateId) ?? null;

  const previewBody = contentMode === 'template' ? (selectedTemplate?.body ?? '') : body;
  const previewImageId = contentMode === 'template' ? (selectedTemplate?.image_id ?? null) : imageId;
  const previewButtons =
    contentMode === 'template' ? (selectedTemplate?.buttons ?? []).map((b) => b.text) : buttons.map((b) => b.text);
  const bodyLength = visibleLength(previewBody);

  const toggleGroup = (chatId: number) =>
    setSelectedGroups((prev) => (prev.includes(chatId) ? prev.filter((id) => id !== chatId) : [...prev, chatId]));

  const selectAllVisible = () =>
    setSelectedGroups((prev) => [...new Set([...prev, ...visibleGroups.map((g) => g.chat_id)])]);

  const clearSelected = () => setSelectedGroups([]);

  const setButton = (i: number, patch: Partial<Button_>) =>
    setButtons((prev) => prev.map((b, n) => (n === i ? { ...b, ...patch } : b)));

  const send = useMutation({
    mutationFn: () => {
      let scheduledAt: string | null = null;
      if (timing === 'later') {
        const d = new Date(scheduledLocal);
        if (Number.isNaN(d.getTime())) throw new Error('Choose a valid date and time');
        scheduledAt = d.toISOString();
      }
      return api<Broadcast>('/broadcasts', {
        method: 'POST',
        body: {
          title: title.trim(),
          groupIds: selectedGroups,
          templateId: contentMode === 'template' ? Number(templateId) : null,
          body: contentMode === 'custom' ? body : '',
          imageId: contentMode === 'custom' ? imageId : null,
          voiceId,
          voiceEffect: voiceId ? voiceEffect : 'original',
          buttons: contentMode === 'custom' ? buttons : [],
          disableNotification,
          pinMessage,
          scheduledAt,
        },
      });
    },
    onSuccess: (res) => {
      if (res.status === 'pending') {
        toast.success(`Broadcast scheduled for ${res.total_groups} group${res.total_groups === 1 ? '' : 's'}`);
      } else if (res.failed_count > 0) {
        toast.success(`Posted to ${res.sent_count} of ${res.total_groups} groups (${res.failed_count} failed)`);
      } else {
        toast.success(`Broadcast posted to ${res.sent_count} group${res.sent_count === 1 ? '' : 's'}`);
      }
      setTitle('');
      setBody('');
      setImageId(null);
      setVoiceId(null);
      setVoiceEffect('auto');
      setVoiceDuration(null);
      setButtons([]);
      setSelectedGroups([]);
      setTiming('now');
      setPinMessage(false);
      setDisableNotification(false);
      client.invalidateQueries({ queryKey: ['broadcasts'] });
      setTab('history');
    },
    onError: toast.error,
  });

  const canSubmit =
    selectedGroups.length > 0 &&
    (contentMode === 'template' ? Boolean(templateId) : Boolean(body.trim() || voiceId)) &&
    bodyLength <= 4096;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit) send.mutate();
  };

  return (
    <>
      <PageHeader
        title="Group broadcasts"
        subtitle="Post rich messages, voice notes, images, emojis, and link buttons directly into your selected Telegram groups"
        actions={
          canWrite && (
            <div className="flex gap-1 rounded-xl bg-subtle p-1">
              <button
                type="button"
                onClick={() => setTab('compose')}
                className={cx(
                  'rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors',
                  tab === 'compose' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
                )}
              >
                New broadcast
              </button>
              <button
                type="button"
                onClick={() => setTab('history')}
                className={cx(
                  'rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors',
                  tab === 'history' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
                )}
              >
                History ({broadcasts.data?.length ?? 0})
              </button>
            </div>
          )
        }
      />

      {!canWrite && (
        <p className="card mb-5 px-4 py-3 text-sm text-muted">
          Sending group broadcasts is currently disabled for your account by a Super Admin.
        </p>
      )}

      {tab === 'compose' && canWrite && (
        <form onSubmit={submit} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="space-y-5">
            {/* 1. Target groups */}
            <section className="card space-y-3.5 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-semibold">1. Select target groups</h2>
                  <p className="mt-0.5 text-xs text-muted">
                    Posts directly into the chosen Telegram groups/channels via each group&apos;s assigned bot.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={selectedGroups.length ? 'blue' : 'gray'}>
                    {selectedGroups.length} selected
                  </Badge>
                  {visibleGroups.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={selectAllVisible}
                        className="text-xs font-medium text-accent hover:underline"
                      >
                        Select all
                      </button>
                      {selectedGroups.length > 0 && (
                        <button
                          type="button"
                          onClick={clearSelected}
                          className="text-xs font-medium text-muted hover:text-ink"
                        >
                          Clear
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {botList.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setGroupBotFilter('')}
                    className={cx(
                      'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
                      !groupBotFilter ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted hover:text-ink',
                    )}
                  >
                    All bots
                  </button>
                  {botList.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setGroupBotFilter(String(b.id))}
                      className={cx(
                        'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
                        groupBotFilter === String(b.id)
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-line text-muted hover:text-ink',
                      )}
                    >
                      <Bot className="size-3" />
                      {b.username ? `@${b.username}` : b.name}
                    </button>
                  ))}
                </div>
              )}

              {approvedGroups.length === 0 ? (
                <p className="rounded-xl border border-line bg-subtle/50 px-4 py-3 text-sm text-muted">
                  No approved groups available yet. Approve or connect a group in <b>Groups</b> first.
                </p>
              ) : (
                <div className="grid max-h-56 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                  {visibleGroups.map((g) => {
                    const checked = selectedGroups.includes(g.chat_id);
                    return (
                      <button
                        key={g.chat_id}
                        type="button"
                        onClick={() => toggleGroup(g.chat_id)}
                        className={cx(
                          'flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all',
                          checked
                            ? 'border-accent bg-accent-soft/70 ring-1 ring-accent/25'
                            : 'border-line bg-surface hover:bg-subtle/60',
                        )}
                      >
                        <span
                          className={cx(
                            'grid size-5 shrink-0 place-items-center rounded-md border transition-colors',
                            checked ? 'border-accent bg-accent text-white' : 'border-line bg-surface',
                          )}
                        >
                          {checked && <Check className="size-3.5" />}
                        </span>
                        <Avatar name={g.title} id={g.chat_id} className="size-8 text-xs" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-ink">{g.title}</p>
                          <p className="truncate text-[11px] text-muted">
                            {isSuperAdmin && g.bot_username ? `@${g.bot_username}` : g.type}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 2. Message content */}
            <section className="card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-semibold">2. Compose broadcast message</h2>
                  <p className="mt-0.5 text-xs text-muted">
                    Create a custom post with rich text, voice notes, images &amp; link buttons, or reuse an existing template.
                  </p>
                </div>
                <div className="flex gap-1 rounded-xl bg-subtle p-1">
                  <button
                    type="button"
                    onClick={() => setContentMode('custom')}
                    className={cx(
                      'rounded-lg px-3 py-1 text-xs font-medium',
                      contentMode === 'custom' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
                    )}
                  >
                    Custom post
                  </button>
                  <button
                    type="button"
                    onClick={() => setContentMode('template')}
                    className={cx(
                      'rounded-lg px-3 py-1 text-xs font-medium',
                      contentMode === 'template' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
                    )}
                  >
                    Use template
                  </button>
                </div>
              </div>

              <Field label="Broadcast title (optional)" hint="Internal label for history and audit logs.">
                <input
                  className="field"
                  maxLength={100}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Match Day Offer or Evening Announcement"
                />
              </Field>

              {contentMode === 'template' ? (
                <>
                  <Field label="Choose template">
                    <select
                      className="field"
                      aria-label="Template for broadcast"
                      value={templateId}
                      onChange={(e) => setTemplateId(e.target.value)}
                      required
                    >
                      <option value="">Choose a template…</option>
                      {(templates.data ?? []).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                          {t.image_id ? ' (with image)' : ''}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field
                    label="Voice note (optional)"
                    hint="Optionally record or upload a voice note to post right along with this template."
                  >
                    <VoiceRecorder
                      voiceId={voiceId}
                      durationSec={voiceDuration}
                      effect={voiceEffect}
                      onEffectChange={setVoiceEffect}
                      onChange={(id, dur) => {
                        setVoiceId(id);
                        setVoiceDuration(dur);
                      }}
                    />
                  </Field>
                </>
              ) : (
                <>
                  <Field
                    label="Voice note (optional)"
                    hint="Record your voice live or upload an audio file. Use Voice Changer to automatically send a different voice to every group."
                  >
                    <VoiceRecorder
                      voiceId={voiceId}
                      durationSec={voiceDuration}
                      effect={voiceEffect}
                      onEffectChange={setVoiceEffect}
                      onChange={(id, dur) => {
                        setVoiceId(id);
                        setVoiceDuration(dur);
                      }}
                    />
                  </Field>

                  <Field label="Image (optional)">
                    <ImageUpload imageId={imageId} onChange={setImageId} />
                  </Field>

                  <Field
                    label={voiceId ? 'Caption / Message (optional)' : 'Message'}
                    counter={
                      <span className={cx('text-xs tabular-nums', bodyLength > 4096 ? 'text-rose-500' : 'text-muted')}>
                        {bodyLength} / 4096
                      </span>
                    }
                    hint={
                      (imageId || voiceId) && bodyLength > 1024
                        ? 'More than 1024 characters: the media and text will post as two consecutive messages.'
                        : 'Format with bold, italic, underline, strikethrough, spoiler, quote, code, links, emojis, or {group_name}.'
                    }
                  >
                    <MessageInput
                      label="Broadcast message"
                      rows={7}
                      value={body}
                      onChange={setBody}
                      placeholder={voiceId ? 'Optional caption under your voice note…' : 'Write your group announcement…'}
                    />
                  </Field>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">Link buttons (optional)</span>
                      <span className="text-xs text-muted">Up to 6 URL buttons under the post</span>
                    </div>
                    <AnimatePresence initial={false}>
                      {buttons.map((b, i) => (
                        <motion.div
                          key={i}
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          className="overflow-hidden"
                        >
                          <div className="flex gap-2 p-0.5">
                            <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[2fr_3fr]">
                              <input
                                className="field"
                                placeholder="Button label"
                                maxLength={64}
                                value={b.text}
                                onChange={(e) => setButton(i, { text: e.target.value })}
                              />
                              <input
                                className="field"
                                placeholder="https://…"
                                value={b.url}
                                onChange={(e) => setButton(i, { url: e.target.value })}
                              />
                            </div>
                            <Button
                              variant="ghost"
                              size="sm"
                              icon={Trash2}
                              aria-label={`Remove button ${i + 1}`}
                              onClick={() => setButtons((prev) => prev.filter((_, n) => n !== i))}
                            />
                          </div>
                        </motion.div>
                      ))}
                    </AnimatePresence>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={Plus}
                      disabled={buttons.length >= 6}
                      onClick={() => setButtons((prev) => [...prev, { text: '', url: '' }])}
                    >
                      Add link button
                    </Button>
                  </div>
                </>
              )}
            </section>

            {/* 3. Delivery options */}
            <section className="card space-y-4 p-5">
              <h2 className="font-semibold">3. Delivery options</h2>
              <div className="flex gap-1 rounded-xl bg-subtle p-1">
                <button
                  type="button"
                  onClick={() => setTiming('now')}
                  className={cx(
                    'flex-1 rounded-lg py-1.5 text-xs font-medium',
                    timing === 'now' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
                  )}
                >
                  Send immediately
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTiming('later');
                    setScheduledLocal(defaultScheduleDate());
                  }}
                  className={cx(
                    'flex-1 rounded-lg py-1.5 text-xs font-medium',
                    timing === 'later' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
                  )}
                >
                  Schedule for later
                </button>
              </div>

              {timing === 'later' && (
                <Field label="Schedule date & time (your local time)">
                  <input
                    className="field"
                    type="datetime-local"
                    value={scheduledLocal}
                    onChange={(e) => setScheduledLocal(e.target.value)}
                    required
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setScheduledLocal(defaultScheduleDate())}
                      className="rounded-lg border border-line bg-subtle/60 px-2.5 py-1 text-[11px] font-medium hover:border-accent"
                    >
                      In 15 min
                    </button>
                    <button
                      type="button"
                      onClick={() => setScheduledLocal(nextOccurrenceAt(13, 0))}
                      className="rounded-lg border border-line bg-subtle/60 px-2.5 py-1 text-[11px] font-medium hover:border-accent"
                    >
                      Next 1:00 PM
                    </button>
                    <button
                      type="button"
                      onClick={() => setScheduledLocal(nextOccurrenceAt(19, 0))}
                      className="rounded-lg border border-line bg-subtle/60 px-2.5 py-1 text-[11px] font-medium hover:border-accent"
                    >
                      Next 7:00 PM
                    </button>
                  </div>
                </Field>
              )}

              <Switch
                label="Silent post (disable notification)"
                hint="Members receive the post in the group without a notification sound"
                checked={disableNotification}
                onChange={setDisableNotification}
              />
              <Switch
                label="Pin message in group"
                hint="Automatically pins the post if the bot has “Pin messages” permission in that group"
                checked={pinMessage}
                onChange={setPinMessage}
              />

              <div className="flex justify-end border-t border-line pt-4">
                <Button
                  type="submit"
                  icon={timing === 'now' ? Send : CalendarClock}
                  loading={send.isPending}
                  disabled={!canSubmit}
                >
                  {timing === 'now'
                    ? `Send to ${selectedGroups.length} group${selectedGroups.length === 1 ? '' : 's'}`
                    : `Schedule for ${selectedGroups.length} group${selectedGroups.length === 1 ? '' : 's'}`}
                </Button>
              </div>
            </section>
          </div>

          <div className="lg:sticky lg:top-6 lg:self-start">
            <p className="mb-3 text-center text-xs font-medium tracking-wide text-muted uppercase">Live group post preview</p>
            <MessagePreview
              botName={status.data?.bot?.name ?? 'Your Bot'}
              body={previewBody}
              imageUrl={previewImageId ? apiUrl(`/images/${previewImageId}`) : null}
              voiceUrl={voiceId ? apiUrl(`/voices/${voiceId}`) : null}
              voiceDuration={voiceDuration}
              buttons={previewButtons}
            />
            <p className="mt-3 text-center text-xs text-muted">
              Each group receives this post directly in the group chat via its assigned bot.
            </p>
          </div>
        </form>
      )}

      {(tab === 'history' || !canWrite) && (
        <>
          {botList.length > 1 && (
            <div className="mb-4 flex justify-end">
              <select
                className="field w-auto"
                aria-label="Filter broadcast history by bot"
                value={historyBotFilter}
                onChange={(e) => setHistoryBotFilter(e.target.value)}
              >
                <option value="">All bots</option>
                {botList.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {b.username ? ` (@${b.username})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {broadcasts.error && !broadcasts.data && (
            <ErrorBox error={broadcasts.error} onRetry={() => broadcasts.refetch()} />
          )}
          {broadcasts.isPending && (
            <div className="space-y-2">
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          )}
          {broadcasts.data?.length === 0 && (
            <EmptyState
              icon={Megaphone}
              title="No group broadcasts yet"
              text="Compose a message with rich text, images, emojis, and link buttons, pick your groups, and post to all of them at once."
              action={
                canWrite && (
                  <Button icon={Plus} onClick={() => setTab('compose')}>
                    Create your first broadcast
                  </Button>
                )
              }
            />
          )}
          {Boolean(broadcasts.data?.length) && (
            <div className="card overflow-hidden">
              <ul className="divide-y divide-line">
                {broadcasts.data!.map((item) => (
                  <BroadcastRow
                    key={item.id}
                    item={item}
                    canWrite={canWrite}
                    canDelete={canDelete}
                    showBotBadge={botList.length > 1}
                  />
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </>
  );
}
