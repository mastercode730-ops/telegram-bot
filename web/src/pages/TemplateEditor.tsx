import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ImagePlus,
  Link2,
  LoaderCircle,
  MessageSquareText,
  Plus,
  Save,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useBots, useStatus } from '../components/Layout';
import { MessageInput } from '../components/MessageInput';
import { MessagePreview, visibleLength } from '../components/MessagePreview';
import { useToast } from '../components/toast';
import { Badge, Button, ConfirmButton, cx, ErrorBox, Field, Modal, PageHeader, Skeleton, Switch } from '../components/ui';
import { api, apiUrl, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fullName } from '../lib/format';
import type { Button_, Member, Page, Template } from '../lib/types';

const DEFAULT_VERIFY_EMOJIS = ['🍎', '🍉', '🥭', '🍍', '🍌', '🥥', '🥝', '🥑', '🍇', '🍓', '🍊', '🍒'];
const DEFAULT_VERIFY_PROMPT = 'Aap human hain ya bot? Kripya is emoji ko select karein: {emoji}';
const DEFAULT_VERIFY_WRONG = '❌ Galat emoji! Dobara try karein.';

interface Form {
  name: string;
  body: string;
  imageId: number | null;
  buttons: Button_[];
  startButtonEnabled: boolean;
  startButtonText: string;
  startReply: string;
  verifyEnabled: boolean;
  verifyPrompt: string;
  verifyWrongText: string;
  verifyEmojis: string[];
  verifyApproveJoin: boolean;
  isActive: boolean;
}

const BLANK: Form = {
  name: '',
  body: '👋 Hi <b>{first_name}</b>, welcome to {group_name}!\n\nWe are happy to have you here.',
  imageId: null,
  buttons: [],
  startButtonEnabled: false,
  startButtonText: '✅ Verify & Continue',
  startReply: 'Thanks {first_name}! Here is your link: ',
  verifyEnabled: false,
  verifyPrompt: DEFAULT_VERIFY_PROMPT,
  verifyWrongText: DEFAULT_VERIFY_WRONG,
  verifyEmojis: DEFAULT_VERIFY_EMOJIS,
  verifyApproveJoin: false,
  isActive: true,
};

const QUICK_STARTERS: readonly { label: string; emoji: string; patch: Partial<Form> }[] = [
  {
    label: 'Simple Welcome',
    emoji: '👋',
    patch: {
      body: '👋 Hi <b>{first_name}</b>, welcome to <b>{group_name}</b>!\n\nWe are happy to have you here. Message us anytime if you need help.',
    },
  },
  {
    label: 'VIP / Offer Welcome',
    emoji: '🎁',
    patch: {
      body: '🎉 Welcome <b>{first_name}</b>!\n\n🔥 You have joined <b>{group_name}</b>.\n👇 Tap the button below to get started right away.',
    },
  },
  {
    label: 'Verify & Get Link',
    emoji: '✅',
    patch: {
      body: '👋 Hi <b>{first_name}</b>!\n\nTo continue in <b>{group_name}</b>, please tap the <b>Verify</b> button below 👇',
      startButtonEnabled: true,
      startButtonText: '✅ Verify & Continue',
      verifyEnabled: true,
      verifyApproveJoin: true,
      startReply: '✅ Verified! Welcome <b>{first_name}</b>, you are all set.',
    },
  },
];

const toForm = (t: Template): Form => ({
  name: t.name,
  body: t.body,
  imageId: t.image_id,
  buttons: t.buttons,
  startButtonEnabled: t.start_button_enabled,
  startButtonText: t.start_button_text || BLANK.startButtonText,
  startReply: t.start_reply,
  verifyEnabled: Boolean(t.verify_enabled),
  verifyPrompt: t.verify_prompt || DEFAULT_VERIFY_PROMPT,
  verifyWrongText: t.verify_wrong_text || DEFAULT_VERIFY_WRONG,
  verifyEmojis: t.verify_emojis?.length ? t.verify_emojis : DEFAULT_VERIFY_EMOJIS,
  verifyApproveJoin: Boolean(t.verify_approve_join),
  isActive: t.is_active,
});

function parseEmojiList(input: string): string[] {
  return [...new Set(input.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))].slice(0, 24);
}

function ImageUpload({ imageId, onChange }: { imageId: number | null; onChange: (id: number | null) => void }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  async function upload(file?: File) {
    if (!file) return;
    if (!['image/jpeg', 'image/png'].includes(file.type)) return toast.error('Only JPG and PNG photos are supported');
    if (file.size > 5 * 1024 * 1024) return toast.error('The photo must be 5 MB or smaller');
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
          <img src={apiUrl(`/images/${imageId}`)} alt="Attached photo" className="max-h-56 w-full object-cover" />
          <div className="absolute top-2.5 right-2.5 flex gap-2">
            <Button variant="secondary" size="sm" loading={busy} onClick={() => input.current?.click()}>
              Change photo
            </Button>
            <Button variant="danger" size="sm" icon={X} aria-label="Remove photo" onClick={() => onChange(null)}>
              Remove
            </Button>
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
            'flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-7 transition-all',
            over ? 'scale-[1.01] border-accent bg-accent-soft' : 'border-line hover:border-accent hover:bg-subtle/60',
          )}
        >
          <span className="grid size-12 place-items-center rounded-2xl bg-accent-soft text-accent">
            {busy ? <LoaderCircle className="size-6 animate-spin" /> : <ImagePlus className="size-6" />}
          </span>
          <span className="text-sm font-semibold">{busy ? 'Uploading photo…' : 'Click here to choose a photo'}</span>
          <span className="text-xs text-muted">Optional · JPG or PNG (max 5 MB)</span>
        </button>
      )}
    </>
  );
}

function StepCard({
  step,
  icon: Icon,
  title,
  hint,
  badge,
  children,
}: {
  step: number;
  icon: typeof Tag;
  title: string;
  hint?: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card space-y-4 p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-accent-soft text-sm font-bold text-accent">
            {step}
          </span>
          <div>
            <h2 className="flex items-center gap-1.5 text-[15px] font-semibold">
              <Icon className="size-4 text-accent" />
              <span>{title}</span>
            </h2>
            {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
          </div>
        </div>
        {badge}
      </div>
      {children}
    </section>
  );
}

function TestModal({ templateId, open, onClose }: { templateId: number; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const status = useStatus();
  const bots = useBots();
  const botList = bots.data ?? [];
  const [selectedBotId, setSelectedBotId] = useState<string>('');
  const [sending, setSending] = useState<number | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!open || selectedBotId || !botList.length) return;
    const preferred = botList.find((b) => b.is_active && b.connected) ?? botList[0];
    if (preferred) setSelectedBotId(String(preferred.id));
  }, [open, botList, selectedBotId]);

  const activeBot = botList.find((b) => String(b.id) === selectedBotId) ?? botList[0];
  const people = useQuery({
    queryKey: ['members', 'testers', search, selectedBotId],
    queryFn: () =>
      api<Page<Member>>(
        `/members${query({ reachability: 'reachable', search, botId: selectedBotId || undefined, pageSize: 20 })}`,
      ),
    enabled: open,
    refetchInterval: 4000,
  });
  const botUsername = activeBot?.username ?? status.data?.bot?.username;

  return (
    <Modal open={open} onClose={onClose} title="Send a test message">
      {botList.length > 1 && (
        <div className="mb-3">
          <Field label="Choose bot">
            <select
              className="field"
              aria-label="Bot for test message"
              value={selectedBotId}
              onChange={(e) => setSelectedBotId(e.target.value)}
            >
              {botList.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {b.username ? ` (@${b.username})` : ''}
                  {b.connected ? '' : ' — offline'}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
      <p className="mb-3 text-sm text-muted">
        Tap <b>Send</b> next to your name to test this message on Telegram.{' '}
        {botUsername && (
          <>
            Don&apos;t see your name? Open{' '}
            <a href={`https://t.me/${botUsername}`} target="_blank" rel="noreferrer" className="text-accent underline">
              @{botUsername}
            </a>{' '}
            and tap <b>Start</b>.
          </>
        )}
      </p>
      <input className="field mb-3" placeholder="Search by name or @username" aria-label="Search recipients" value={search} onChange={(e) => setSearch(e.target.value)} />
      <ul className="space-y-1">
        {people.data?.items.map((m) => (
          <li key={m.telegram_id} className="flex items-center justify-between gap-3 rounded-xl p-2 hover:bg-subtle">
            <span className="min-w-0 truncate text-sm">
              {fullName(m)} {m.username && <span className="text-muted">@{m.username}</span>}
            </span>
            <Button
              size="sm"
              icon={Send}
              loading={sending === m.telegram_id}
              disabled={sending !== null}
              onClick={async () => {
                setSending(m.telegram_id);
                try {
                  await api(`/templates/${templateId}/test`, {
                    method: 'POST',
                    body: {
                      telegramId: m.telegram_id,
                      ...(selectedBotId ? { botId: Number(selectedBotId) } : {}),
                    },
                  });
                  toast.success(`Test sent to ${fullName(m)}`);
                } catch (err) {
                  toast.error(err);
                } finally {
                  setSending(null);
                }
              }}
            >
              Send
            </Button>
          </li>
        ))}
      </ul>
      {people.data?.items.length === 0 && <p className="py-4 text-center text-sm text-muted">No reachable people yet.</p>}
    </Modal>
  );
}

function Editor({ id, initial }: { id: number | null; initial: Form }) {
  const navigate = useNavigate();
  const toast = useToast();
  const client = useQueryClient();
  const status = useStatus();
  const { can } = useAuth();
  const canDelete = can('templates:delete');
  const [form, setForm] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [emojiText, setEmojiText] = useState(() => initial.verifyEmojis.join(' '));
  const [showAdvancedVerify, setShowAdvancedVerify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const setButton = (i: number, patch: Partial<Button_>) => set({ buttons: form.buttons.map((b, n) => (n === i ? { ...b, ...patch } : b)) });

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const length = visibleLength(form.body);
  const hasName = form.name.trim().length > 0;
  const hasMessage = length > 0;
  const canSaveNow = hasName && hasMessage && length <= 4096 && (!id || dirty);

  async function save() {
    if (!hasName) {
      toast.error('Please enter a Template Name in Step 1');
      return;
    }
    if (!hasMessage) {
      toast.error('Please write a Welcome Message in Step 2');
      return;
    }
    setBusy(true);
    try {
      const result = await api<Template>(id ? `/templates/${id}` : '/templates', { method: id ? 'PUT' : 'POST', body: form });
      client.setQueryData(['template', result.id], result);
      client.invalidateQueries({ queryKey: ['templates'] });
      setSaved(form);
      toast.success('Template saved!');
      if (!id) navigate(`/templates/${result.id}`, { replace: true });
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  const previewButtons = [...(form.startButtonEnabled ? [form.startButtonText] : []), ...form.buttons.map((b) => b.text)];

  return (
    <>
      <button onClick={() => (dirty ? setLeaving(true) : navigate('/templates'))} className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Back to templates
      </button>
      <PageHeader
        title={id ? 'Edit template' : 'Create welcome message'}
        subtitle={
          dirty
            ? 'Remember to tap Save when you finish'
            : id
              ? 'All changes are saved'
              : 'Follow the simple steps below — see how it looks on the phone preview'
        }
        actions={
          <>
            {id && canDelete && (
              <ConfirmButton
                icon={Trash2}
                title="Remove this template from the portal?"
                message="Groups using it will have no welcome message until you choose another. The template, image, and message logs stay safely archived in the database."
                confirmLabel="Remove"
                onConfirm={async () => {
                  try {
                    await api(`/templates/${id}`, { method: 'DELETE' });
                    client.invalidateQueries({ queryKey: ['templates'] });
                    toast.success('Template removed from portal');
                    navigate('/templates');
                  } catch (err) {
                    toast.error(err);
                    throw err;
                  }
                }}
              >
                Delete
              </ConfirmButton>
            )}
            <Button variant="secondary" icon={Send} disabled={!id || dirty} title={!id || dirty ? 'Save first to test' : undefined} onClick={() => setTesting(true)}>
              Send test
            </Button>
            <Button icon={Save} onClick={save} loading={busy} disabled={Boolean(id) && !dirty}>
              Save
            </Button>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20.5rem]">
        <div className="space-y-5">
          {/* STEP 1: Name & Active Toggle */}
          <StepCard
            step={1}
            icon={Tag}
            title="Give this template a name"
            hint="Only you see this name (helps you find it later)"
            badge={
              hasName ? (
                <Badge tone="green">
                  <CheckCircle2 className="size-3" /> Ready
                </Badge>
              ) : (
                <Badge tone="amber">Required</Badge>
              )
            }
          >
            <Field label="Template name">
              <input
                className="field py-2.5 text-base"
                value={form.name}
                maxLength={80}
                placeholder="e.g. Main Group Welcome"
                aria-label="Template name"
                onChange={(e) => set({ name: e.target.value })}
              />
            </Field>
            <div className="rounded-xl border border-line bg-subtle/40 px-3.5 py-2.5">
              <Switch
                label="Turn ON this template"
                hint={form.isActive ? 'ON — ready to send to new members' : 'OFF — paused, will not be sent'}
                checked={form.isActive}
                onChange={(isActive) => set({ isActive })}
              />
            </div>
          </StepCard>

          {/* STEP 2: Welcome Message + Quick Starters */}
          <StepCard
            step={2}
            icon={MessageSquareText}
            title="Write your welcome message"
            hint="Type normally below — select any word to make it Bold, Italic, or a Link"
            badge={
              hasMessage ? (
                <Badge tone="green">
                  <CheckCircle2 className="size-3" /> Ready
                </Badge>
              ) : (
                <Badge tone="amber">Required</Badge>
              )
            }
          >
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-subtle/40 px-3 py-2">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-muted">
                <Sparkles className="size-3.5 text-accent" /> Quick fill:
              </span>
              {QUICK_STARTERS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => {
                    set(s.patch);
                    toast.success(`Loaded "${s.label}" sample — edit it as you like`);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent"
                >
                  <span aria-hidden>{s.emoji}</span>
                  <span>{s.label}</span>
                </button>
              ))}
            </div>

            <Field
              label="Message text"
              counter={<span className={cx('text-xs tabular-nums', length > 4096 ? 'text-rose-500' : 'text-muted')}>{length} / 4096</span>}
              hint={
                form.imageId && length > 1024
                  ? 'Long message with photo: photo and text will arrive as 2 separate messages.'
                  : 'Tip: Tap "Member Name" or "Group Name" below the box to auto-insert their real name.'
              }
            >
              <MessageInput label="Welcome message" rows={6} value={form.body} onChange={(body) => set({ body })} />
            </Field>
          </StepCard>

          {/* STEP 3: Optional Photo */}
          <StepCard
            step={3}
            icon={ImagePlus}
            title="Add a photo"
            hint="Show a banner or picture above your welcome message"
            badge={<Badge tone={form.imageId ? 'green' : 'gray'}>{form.imageId ? 'Photo added' : 'Optional'}</Badge>}
          >
            <ImageUpload imageId={form.imageId} onChange={(imageId) => set({ imageId })} />
          </StepCard>

          {/* STEP 4: Optional Clickable Link Buttons */}
          <StepCard
            step={4}
            icon={Link2}
            title="Add clickable link buttons"
            hint="Buttons appear below your message (e.g. Join Channel, Contact Support)"
            badge={
              <Badge tone={form.buttons.length > 0 ? 'blue' : 'gray'}>
                {form.buttons.length > 0 ? `${form.buttons.length} of 6` : 'Optional'}
              </Badge>
            }
          >
            <AnimatePresence initial={false}>
              {form.buttons.map((b, i) => (
                <motion.div key={i} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                  <div className="flex items-end gap-2 rounded-xl border border-line bg-subtle/30 p-3">
                    <div className="grid min-w-0 flex-1 gap-2.5 sm:grid-cols-2">
                      <Field label={`Button ${i + 1} text`}>
                        <input
                          className="field"
                          placeholder="e.g. Join Channel"
                          aria-label={`Button ${i + 1} label`}
                          maxLength={64}
                          value={b.text}
                          onChange={(e) => setButton(i, { text: e.target.value })}
                        />
                      </Field>
                      <Field label="Link (URL)">
                        <input
                          className="field"
                          placeholder="https://t.me/..."
                          aria-label={`Button ${i + 1} link`}
                          value={b.url}
                          onChange={(e) => setButton(i, { url: e.target.value })}
                        />
                      </Field>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Trash2}
                      aria-label={`Remove button ${i + 1}`}
                      onClick={() => set({ buttons: form.buttons.filter((_, n) => n !== i) })}
                    />
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
            <Button variant="secondary" size="sm" icon={Plus} disabled={form.buttons.length >= 6} onClick={() => set({ buttons: [...form.buttons, { text: '', url: '' }] })}>
              Add a link button
            </Button>
          </StepCard>

          {/* STEP 5: Optional Start Button + Human Check */}
          <StepCard
            step={5}
            icon={ShieldCheck}
            title="Start button & Human Check"
            hint="Optional — ask new members to tap a button (or pass a quick emoji check) to receive a second message"
            badge={<Badge tone={form.startButtonEnabled ? 'blue' : 'gray'}>{form.startButtonEnabled ? 'ON' : 'Optional'}</Badge>}
          >
            <div className="rounded-xl border border-line bg-subtle/40 px-3.5 py-2.5">
              <Switch
                label="Add a “Start / Verify” button"
                hint="When someone taps it, the bot sends them a reply message automatically"
                checked={form.startButtonEnabled}
                onChange={(startButtonEnabled) => set({ startButtonEnabled })}
              />
            </div>

            <AnimatePresence initial={false}>
              {form.startButtonEnabled && (
                <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                  <div className="space-y-4 pt-1">
                    <Field label="Button text">
                      <input
                        className="field"
                        maxLength={64}
                        aria-label="Start button label"
                        placeholder="e.g. ✅ Verify & Continue"
                        value={form.startButtonText}
                        onChange={(e) => set({ startButtonText: e.target.value })}
                      />
                    </Field>

                    <div className="space-y-3 rounded-xl border border-line bg-subtle/40 p-4">
                      <Switch
                        label="Check if user is real (Emoji test)"
                        hint="Bot asks them to tap 1 matching emoji to block fake bots (works automatically with ready-made emojis)"
                        checked={form.verifyEnabled}
                        onChange={(verifyEnabled) => set({ verifyEnabled })}
                      />
                      <AnimatePresence initial={false}>
                        {form.verifyEnabled && (
                          <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            className="overflow-hidden"
                          >
                            <div className="space-y-3 border-t border-line/70 pt-3">
                              <Switch
                                label="Auto-approve group join after emoji check"
                                hint="As soon as they tap the right emoji, approve them into the group"
                                checked={form.verifyApproveJoin}
                                onChange={(verifyApproveJoin) => set({ verifyApproveJoin })}
                              />

                              <button
                                type="button"
                                onClick={() => setShowAdvancedVerify((v) => !v)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                              >
                                <span>{showAdvancedVerify ? 'Hide' : 'Customize'} emoji question &amp; list</span>
                                <ChevronDown className={cx('size-3.5 transition-transform', showAdvancedVerify && 'rotate-180')} />
                              </button>

                              {showAdvancedVerify && (
                                <div className="space-y-3 rounded-xl border border-line bg-surface p-3.5">
                                  <Field
                                    label="Verification question"
                                    hint="Keep {emoji} where the target emoji should appear."
                                  >
                                    <input
                                      className="field"
                                      maxLength={1000}
                                      value={form.verifyPrompt}
                                      onChange={(e) => set({ verifyPrompt: e.target.value })}
                                    />
                                  </Field>

                                  <Field
                                    label="Emojis to use (at least 4)"
                                    hint={`${form.verifyEmojis.length} emojis ready.`}
                                  >
                                    <div className="flex gap-2">
                                      <input
                                        className="field flex-1"
                                        value={emojiText}
                                        onChange={(e) => {
                                          setEmojiText(e.target.value);
                                          set({ verifyEmojis: parseEmojiList(e.target.value) });
                                        }}
                                        placeholder="🍎 🍉 🥭 🍍 🍌 🥥 🥝 🥑"
                                      />
                                      <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => {
                                          setEmojiText(DEFAULT_VERIFY_EMOJIS.join(' '));
                                          set({ verifyEmojis: DEFAULT_VERIFY_EMOJIS });
                                        }}
                                      >
                                        Reset
                                      </Button>
                                    </div>
                                  </Field>

                                  <Field label="Wrong emoji message">
                                    <input
                                      className="field"
                                      maxLength={180}
                                      value={form.verifyWrongText}
                                      onChange={(e) => set({ verifyWrongText: e.target.value })}
                                    />
                                  </Field>
                                </div>
                              )}
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>

                    <Field
                      label={form.verifyEnabled ? 'Message sent after right emoji' : 'Message sent after they tap Start'}
                      hint="This second message is sent privately right after they tap the button."
                    >
                      <MessageInput label="Follow-up reply" rows={4} value={form.startReply} onChange={(startReply) => set({ startReply })} />
                    </Field>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </StepCard>

          {/* BIG BOTTOM SAVE BAR (so users never have to scroll back to top to save!) */}
          <div className="card flex flex-wrap items-center justify-between gap-3 border-accent/30 bg-accent-soft/35 p-4">
            <div className="text-sm">
              {!hasName ? (
                <span className="font-medium text-amber-600 dark:text-amber-300">Step 1: Enter a template name to save</span>
              ) : !hasMessage ? (
                <span className="font-medium text-amber-600 dark:text-amber-300">Step 2: Write your welcome message to save</span>
              ) : dirty || !id ? (
                <span className="font-medium text-ink">Everything looks good — tap Save Template!</span>
              ) : (
                <span className="font-medium text-emerald-600 dark:text-emerald-300">Saved! You can test this message on Telegram now.</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {id && (
                <Button variant="secondary" icon={Send} disabled={dirty} onClick={() => setTesting(true)}>
                  Send test
                </Button>
              )}
              <Button icon={Save} onClick={save} loading={busy} disabled={!canSaveNow}>
                Save template
              </Button>
            </div>
          </div>
        </div>

        {/* STICKY LIVE PHONE PREVIEW */}
        <div className="lg:sticky lg:top-6 lg:self-start">
          <p className="mb-3 flex items-center justify-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase">
            <Smartphone className="size-3.5 text-accent" />
            <span>How it looks on Telegram</span>
          </p>
          <MessagePreview
            botName={status.data?.bot?.name ?? 'Your Bot'}
            body={form.body}
            imageUrl={form.imageId ? apiUrl(`/images/${form.imageId}`) : null}
            buttons={previewButtons}
            verify={form.startButtonEnabled && form.verifyEnabled ? { prompt: form.verifyPrompt, emojis: form.verifyEmojis } : undefined}
            followUp={form.startButtonEnabled ? form.startReply : undefined}
          />
          <p className="mt-3 text-center text-xs text-muted">Updates live as you type</p>
        </div>
      </div>

      {id && <TestModal templateId={id} open={testing} onClose={() => setTesting(false)} />}
      <Modal open={leaving} onClose={() => setLeaving(false)} title="Leave without saving?">
        <p className="text-sm text-muted">Your changes to this template will be lost.</p>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setLeaving(false)}>
            Keep editing
          </Button>
          <Button variant="danger" onClick={() => navigate('/templates')}>
            Discard changes
          </Button>
        </div>
      </Modal>
    </>
  );
}

export default function TemplateEditor() {
  const param = useParams().id!;
  const id = param === 'new' ? null : Number(param);
  const { data, error } = useQuery({
    queryKey: ['template', id],
    queryFn: () => api<Template>(`/templates/${id}`),
    enabled: id !== null,
  });
  if (id === null) return <Editor key="new" id={null} initial={BLANK} />;
  if (data) return <Editor key={id} id={id} initial={toForm(data)} />;
  return error ? <ErrorBox error={error} /> : <Skeleton className="h-[32rem]" />;
}
