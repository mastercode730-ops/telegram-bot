import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, CalendarClock, Check, Clock, Mic, Plus, Repeat, Search, Sparkles, Trash2, Users, X, XCircle } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useBots } from '../components/Layout';
import { MessageInput } from '../components/MessageInput';
import { formatMessage } from '../components/MessagePreview';
import { VoiceRecorder, formatDuration, voiceEffectLabel } from '../components/VoiceRecorder';
import { useToast } from '../components/toast';
import { Avatar, Badge, Button, ConfirmButton, cx, EmptyState, ErrorBox, Field, Modal, PageHeader, Skeleton, StatusBadge } from '../components/ui';
import { api, apiUrl, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime } from '../lib/format';
import type { Group, ScheduledMessage, Template, VoiceEffect } from '../lib/types';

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

function CreateScheduleModal({
  open,
  onClose,
  groups,
  templates,
  showBotName,
}: {
  open: boolean;
  onClose: () => void;
  groups: Group[];
  templates: Template[];
  showBotName: boolean;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const approvedGroups = groups.filter((g) => g.is_approved);

  const [selectedChatIds, setSelectedChatIds] = useState<number[]>([]);
  const [groupSearch, setGroupSearch] = useState('');
  const [mode, setMode] = useState<'template' | 'custom' | 'voice'>('template');
  const [templateId, setTemplateId] = useState<string>('');
  const [customText, setCustomText] = useState('');
  const [voiceId, setVoiceId] = useState<number | null>(null);
  const [voiceEffect, setVoiceEffect] = useState<VoiceEffect>('auto');
  const [voiceDuration, setVoiceDuration] = useState<number | null>(null);
  const [scheduledLocal, setScheduledLocal] = useState(defaultScheduleDate);
  const [repeatMode, setRepeatMode] = useState<'once' | 'daily'>('once');

  useEffect(() => {
    if (!open) return;
    if (selectedChatIds.length === 0 && approvedGroups.length) {
      setSelectedChatIds([approvedGroups[0].chat_id]);
    }
    if (!templateId && templates.length) setTemplateId(String(templates[0].id));
    setGroupSearch('');
    setScheduledLocal(defaultScheduleDate());
  }, [open, approvedGroups.length, templates.length]);

  const toggleGroup = (id: number) => {
    setSelectedChatIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const filteredGroups = groupSearch.trim()
    ? approvedGroups.filter((g) => g.title.toLowerCase().includes(groupSearch.trim().toLowerCase()))
    : approvedGroups;

  const allFilteredSelected =
    filteredGroups.length > 0 && filteredGroups.every((g) => selectedChatIds.includes(g.chat_id));

  const toggleAllFiltered = () => {
    const filteredIds = filteredGroups.map((g) => g.chat_id);
    if (allFilteredSelected) {
      setSelectedChatIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
    } else {
      setSelectedChatIds((prev) => [...new Set([...prev, ...filteredIds])]);
    }
  };

  const chatIdsKey = [...selectedChatIds].sort((a, b) => a - b).join(',');

  const audience = useQuery({
    queryKey: ['schedule-audience', chatIdsKey],
    queryFn: () => api<{ total: number; reachable: number }>(`/schedules/audience${query({ chatIds: chatIdsKey })}`),
    enabled: open && selectedChatIds.length > 0,
  });

  const create = useMutation({
    mutationFn: () => {
      const when = new Date(scheduledLocal);
      if (Number.isNaN(when.getTime())) throw new Error('Choose a valid date and time');
      return api<{ count: number; items: ScheduledMessage[] }>('/schedules', {
        method: 'POST',
        body: {
          chatIds: selectedChatIds,
          templateId: mode === 'template' ? Number(templateId) : null,
          customText: mode === 'template' ? '' : customText.trim(),
          voiceId,
          voiceEffect: voiceId ? voiceEffect : 'original',
          scheduledAt: when.toISOString(),
          repeatMode,
        },
      });
    },
    onSuccess: (res) => {
      const n = res?.count ?? selectedChatIds.length;
      toast.success(n > 1 ? `Scheduled message for ${n} groups` : 'Message scheduled');
      setCustomText('');
      setVoiceId(null);
      setVoiceEffect('auto');
      setVoiceDuration(null);
      setRepeatMode('once');
      setSelectedChatIds([]);
      client.invalidateQueries({ queryKey: ['schedules'] });
      onClose();
    },
    onError: toast.error,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Modal open={open} onClose={onClose} title="Schedule group message" wide>
      <form onSubmit={submit} className="space-y-4">
        <Field
          label={`Target groups (${selectedChatIds.length} selected)`}
          hint="Pick one or multiple groups. All reachable members who joined the selected groups will receive the message."
        >
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {approvedGroups.length > 4 && (
                <div className="relative min-w-44 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted" />
                  <input
                    className="field py-1.5 pr-8 pl-8 text-xs"
                    placeholder="Search groups…"
                    aria-label="Search target groups"
                    value={groupSearch}
                    onChange={(e) => setGroupSearch(e.target.value)}
                  />
                  {groupSearch && (
                    <button
                      type="button"
                      onClick={() => setGroupSearch('')}
                      aria-label="Clear group search"
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted hover:text-ink"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
              )}
              <div className="ml-auto flex items-center gap-1.5">
                <Button type="button" variant="secondary" size="sm" onClick={toggleAllFiltered}>
                  {allFilteredSelected ? 'Unselect shown' : `Select all (${filteredGroups.length})`}
                </Button>
                {selectedChatIds.length > 0 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedChatIds([])}>
                    Clear
                  </Button>
                )}
              </div>
            </div>

            <div className="grid max-h-52 gap-2 overflow-y-auto rounded-xl border border-line bg-subtle/25 p-2 sm:grid-cols-2">
              {filteredGroups.map((g) => {
                const checked = selectedChatIds.includes(g.chat_id);
                return (
                  <button
                    key={g.chat_id}
                    type="button"
                    onClick={() => toggleGroup(g.chat_id)}
                    className={cx(
                      'flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-all',
                      checked
                        ? 'border-accent bg-accent-soft/70 ring-1 ring-accent/25'
                        : 'border-line bg-surface hover:bg-subtle/60',
                    )}
                  >
                    <span
                      className={cx(
                        'grid size-4.5 shrink-0 place-items-center rounded border transition-colors',
                        checked ? 'border-accent bg-accent text-white' : 'border-line bg-surface',
                      )}
                    >
                      {checked && <Check className="size-3" />}
                    </span>
                    <Avatar name={g.title} id={g.chat_id} className="size-7 text-[11px]" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-ink">{g.title}</p>
                      {showBotName && (g.bot_username || g.bot_name) && (
                        <p className="truncate text-[11px] text-muted">
                          {g.bot_username ? `@${g.bot_username}` : g.bot_name}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
              {filteredGroups.length === 0 && (
                <p className="col-span-full py-4 text-center text-xs text-muted">No matching groups found.</p>
              )}
            </div>
          </div>
        </Field>

        {selectedChatIds.length > 0 && audience.data && (
          <div className="flex items-center gap-2.5 rounded-xl bg-subtle px-3.5 py-2.5 text-xs">
            <Users className="size-4 shrink-0 text-accent" />
            <span>
              <b>{audience.data.reachable}</b> reachable member{audience.data.reachable === 1 ? '' : 's'} out of{' '}
              <b>{audience.data.total}</b> joined across <b>{selectedChatIds.length}</b> selected group
              {selectedChatIds.length === 1 ? '' : 's'} will receive this message.
            </span>
          </div>
        )}

        <Field label="Message type">
          <div className="flex gap-1 rounded-xl bg-subtle p-1">
            <button
              type="button"
              onClick={() => setMode('template')}
              className={`flex-1 rounded-lg py-1.5 text-xs font-medium ${mode === 'template' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
            >
              Template
            </button>
            <button
              type="button"
              onClick={() => setMode('custom')}
              className={`flex-1 rounded-lg py-1.5 text-xs font-medium ${mode === 'custom' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
            >
              Custom message
            </button>
            <button
              type="button"
              onClick={() => setMode('voice')}
              className={`flex-1 rounded-lg py-1.5 text-xs font-medium inline-flex items-center justify-center gap-1 ${mode === 'voice' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
            >
              <Mic className="size-3.5" />
              Voice note
            </button>
          </div>
        </Field>

        {mode === 'template' ? (
          <>
            <Field label="Template">
              <select
                className="field"
                aria-label="Template"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                required
              >
                <option value="">Choose a template…</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.is_active ? '' : ' (turned off)'}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Voice note (optional)" hint="Optionally attach a voice note sent right after the template.">
              <VoiceRecorder
                voiceId={voiceId}
                durationSec={voiceDuration}
                effect={voiceEffect}
                onEffectChange={setVoiceEffect}
                autoLabel="Auto-unique voice for this group"
                onChange={(id, dur) => {
                  setVoiceId(id);
                  setVoiceDuration(dur);
                }}
              />
            </Field>
          </>
        ) : mode === 'voice' ? (
          <>
            <Field label="Voice note" hint="Record your voice right here or upload an audio file. Use Voice Changer so each group gets a different voice.">
              <VoiceRecorder
                voiceId={voiceId}
                durationSec={voiceDuration}
                effect={voiceEffect}
                onEffectChange={setVoiceEffect}
                autoLabel="Auto-unique voice for this group"
                onChange={(id, dur) => {
                  setVoiceId(id);
                  setVoiceDuration(dur);
                }}
              />
            </Field>
            <Field label="Caption (optional)" hint="Optional formatted text sent along with the voice note. Placeholders like {first_name} work too.">
              <MessageInput
                label="Voice note caption"
                rows={3}
                value={customText}
                onChange={setCustomText}
                placeholder="Optional caption under your voice note…"
              />
            </Field>
          </>
        ) : (
          <>
            <Field label="Message text" hint="Use the formatting toolbar for bold, italic, links, quotes, spoilers, and placeholders.">
              <MessageInput
                label="Scheduled message text"
                rows={5}
                value={customText}
                onChange={setCustomText}
                placeholder="Write the message to send to all reachable members of this group…"
                required={!voiceId}
              />
            </Field>
            <Field label="Voice note (optional)" hint="Optionally record or attach a voice note with this message.">
              <VoiceRecorder
                voiceId={voiceId}
                durationSec={voiceDuration}
                effect={voiceEffect}
                onEffectChange={setVoiceEffect}
                autoLabel="Auto-unique voice for this group"
                onChange={(id, dur) => {
                  setVoiceId(id);
                  setVoiceDuration(dur);
                }}
              />
            </Field>
          </>
        )}

        <Field label="Date & time (your local time)">
          <input
            className="field"
            type="datetime-local"
            aria-label="Schedule date and time"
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

        <Field label="Repeat">
          <select
            className="field"
            aria-label="Repeat mode"
            value={repeatMode}
            onChange={(e) => setRepeatMode(e.target.value as 'once' | 'daily')}
          >
            <option value="once">Send once</option>
            <option value="daily">Repeat daily at this time</option>
          </select>
        </Field>

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            icon={CalendarClock}
            loading={create.isPending}
            disabled={
              selectedChatIds.length === 0 ||
              (mode === 'template'
                ? !templateId
                : mode === 'voice'
                  ? !voiceId
                  : !customText.trim() && !voiceId)
            }
          >
            {selectedChatIds.length > 1 ? `Schedule for ${selectedChatIds.length} groups` : 'Schedule message'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default function Schedules() {
  const { can } = useAuth();
  const canWrite = can('schedules:write');
  const canDelete = can('schedules:delete');
  const toast = useToast();
  const client = useQueryClient();
  const bots = useBots();
  const botList = bots.data ?? [];
  const [botFilter, setBotFilter] = useState('');
  const [creating, setCreating] = useState(false);

  const schedules = useQuery({
    queryKey: ['schedules', botFilter],
    queryFn: () => api<ScheduledMessage[]>(`/schedules${query({ botId: botFilter || undefined })}`),
    refetchInterval: 6000,
  });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/groups') });
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api<Template[]>('/templates') });

  const cancel = useMutation({
    mutationFn: (id: number) => api(`/schedules/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Schedule cancelled');
      client.invalidateQueries({ queryKey: ['schedules'] });
    },
    onError: toast.error,
  });

  const approvedGroups = (groups.data ?? []).filter((g) => g.is_approved);

  return (
    <>
      <PageHeader
        title="Scheduled messages"
        subtitle="Send a template, text message, or voice note to all reachable members of a group at a scheduled time"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {botList.length > 1 && (
              <select
                className="field w-auto"
                aria-label="Filter schedules by bot"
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
            {canWrite && (
              <Button
                icon={Plus}
                disabled={approvedGroups.length === 0}
                title={approvedGroups.length === 0 ? 'No approved groups available yet' : undefined}
                onClick={() => setCreating(true)}
              >
                New schedule
              </Button>
            )}
          </div>
        }
      />

      {!canWrite && (
        <p className="card mb-5 px-4 py-3 text-sm text-muted">
          Creating or cancelling scheduled messages is currently disabled for your account by a Super Admin.
        </p>
      )}

      {schedules.error && !schedules.data && <ErrorBox error={schedules.error} onRetry={() => schedules.refetch()} />}
      {schedules.isPending && (
        <div className="space-y-2">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      )}

      {schedules.data?.length === 0 && (
        <EmptyState
          icon={CalendarClock}
          title="No scheduled messages yet"
          text="Pick a group, choose a template or write a message, and set a time (e.g. 1:00 PM). The bot will deliver it automatically to all reachable members of that group."
          action={
            canWrite && approvedGroups.length > 0 && (
              <Button icon={Plus} onClick={() => setCreating(true)}>
                Schedule your first message
              </Button>
            )
          }
        />
      )}

      {Boolean(schedules.data?.length) && (
        <div className="card overflow-hidden">
          <ul className="divide-y divide-line">
            {schedules.data!.map((s) => (
              <li key={s.id} className="flex flex-wrap items-start gap-3 px-4 py-3.5">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
                  {s.voice_id ? <Mic className="size-5" /> : <Clock className="size-5" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-semibold">{s.group_title}</span>
                    {botList.length > 1 && (s.bot_username || s.bot_name) && (
                      <Badge tone="gray">
                        <Bot className="size-3" />
                        {s.bot_username ? `@${s.bot_username}` : s.bot_name}
                      </Badge>
                    )}
                    <StatusBadge value={s.status} />
                    {s.voice_id && (
                      <Badge tone="blue">
                        <Mic className="size-3" /> Voice{s.voice_duration_sec ? ` ${formatDuration(s.voice_duration_sec)}` : ''}
                      </Badge>
                    )}
                    {s.voice_id && s.voice_effect && s.voice_effect !== 'original' && (
                      <Badge tone="amber">
                        <Sparkles className="size-3" /> {voiceEffectLabel(s.voice_effect)}
                      </Badge>
                    )}
                    {s.repeat_mode === 'daily' && (
                      <Badge tone="blue">
                        <Repeat className="size-3" />
                        Daily
                      </Badge>
                    )}
                  </div>
                  {(s.template_name || s.custom_text) && (
                    <p className="mt-0.5 truncate text-sm text-muted">
                      {s.template_name ? `Template: ${s.template_name}` : formatMessage(s.custom_text, false)}
                    </p>
                  )}
                  {s.voice_id && (
                    <audio
                      controls
                      preload="none"
                      src={apiUrl(`/voices/${s.voice_id}`)}
                      className="mt-2 h-8 max-w-xs"
                    />
                  )}
                  <p className="mt-1 text-xs text-muted">
                    Scheduled for <b className="text-ink">{dateTime(s.scheduled_at)}</b>
                    {s.created_by_username && ` · by ${s.created_by_username}`}
                    {(s.status === 'running' || s.status === 'completed') &&
                      ` · ${s.sent_count} / ${s.total_recipients} sent${s.failed_count ? `, ${s.failed_count} failed` : ''}`}
                  </p>
                  {s.error && <p className="mt-1 text-xs text-rose-600 dark:text-rose-300">{s.error}</p>}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {canWrite && s.status === 'pending' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={XCircle}
                      loading={cancel.isPending && cancel.variables === s.id}
                      onClick={() => cancel.mutate(s.id)}
                    >
                      Cancel
                    </Button>
                  )}
                  {canDelete && (
                    <ConfirmButton
                      size="sm"
                      icon={Trash2}
                      aria-label="Remove schedule"
                      title="Remove this schedule from the portal?"
                      message="This hides the schedule from the portal view and cancels it if still pending. All records and delivery logs stay safely archived in the database."
                      confirmLabel="Remove"
                      onConfirm={async () => {
                        try {
                          await api(`/schedules/${s.id}`, { method: 'DELETE' });
                          toast.success('Schedule removed from portal');
                          client.invalidateQueries({ queryKey: ['schedules'] });
                        } catch (err) {
                          toast.error(err);
                          throw err;
                        }
                      }}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {canWrite && (
        <CreateScheduleModal
          open={creating}
          onClose={() => setCreating(false)}
          groups={groups.data ?? []}
          templates={templates.data ?? []}
          showBotName={botList.length > 1}
        />
      )}
    </>
  );
}
