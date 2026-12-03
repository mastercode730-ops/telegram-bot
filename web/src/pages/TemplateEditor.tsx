import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ImagePlus, LoaderCircle, Plus, Save, Send, Trash2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useBots, useStatus } from '../components/Layout';
import { MessageInput } from '../components/MessageInput';
import { MessagePreview, visibleLength } from '../components/MessagePreview';
import { useToast } from '../components/toast';
import { Button, ConfirmButton, cx, ErrorBox, Field, Modal, PageHeader, Skeleton, Switch } from '../components/ui';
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
          <img src={apiUrl(`/images/${imageId}`)} alt="Attached" className="max-h-52 w-full object-cover" />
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
          className={cx('flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 transition-all', over ? 'scale-[1.01] border-accent bg-accent-soft' : 'border-line hover:border-accent hover:bg-subtle/60')}
        >
          {busy ? <LoaderCircle className="size-7 animate-spin text-accent" /> : <ImagePlus className="size-7 text-accent" />}
          <span className="text-sm font-medium">{busy ? 'Uploading…' : 'Drop an image here, or click to choose'}</span>
          <span className="text-xs text-muted">JPG or PNG, up to 5 MB</span>
        </button>
      )}
    </>
  );
}

const Section = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => (
  <section className="card space-y-4 p-5">
    <div>
      <h2 className="font-semibold">{title}</h2>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
    </div>
    {children}
  </section>
);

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
          <Field label="Send via bot">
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
        Only people who pressed <b>Start</b> on the bot can receive a test.{' '}
        {botUsername && (
          <>
            Open{' '}
            <a href={`https://t.me/${botUsername}`} target="_blank" rel="noreferrer" className="text-accent underline">
              @{botUsername}
            </a>{' '}
            and press Start to appear here.
          </>
        )}
      </p>
      <input className="field mb-3" placeholder="Search by name or username" aria-label="Search recipients" value={search} onChange={(e) => setSearch(e.target.value)} />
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

  async function save() {
    setBusy(true);
    try {
      const result = await api<Template>(id ? `/templates/${id}` : '/templates', { method: id ? 'PUT' : 'POST', body: form });
      client.setQueryData(['template', result.id], result);
      client.invalidateQueries({ queryKey: ['templates'] });
      setSaved(form);
      toast.success('Template saved');
      if (!id) navigate(`/templates/${result.id}`, { replace: true });
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  const length = visibleLength(form.body);
  const previewButtons = [...(form.startButtonEnabled ? [form.startButtonText] : []), ...form.buttons.map((b) => b.text)];

  return (
    <>
      <button onClick={() => (dirty ? setLeaving(true) : navigate('/templates'))} className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> All templates
      </button>
      <PageHeader
        title={id ? 'Edit template' : 'New template'}
        subtitle={dirty ? 'You have unsaved changes' : id ? 'All changes saved' : 'The preview updates as you type'}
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
            <Button variant="secondary" icon={Send} disabled={!id || dirty} title={!id || dirty ? 'Save first' : undefined} onClick={() => setTesting(true)}>
              Send test
            </Button>
            <Button icon={Save} onClick={save} loading={busy} disabled={Boolean(id) && !dirty}>
              Save
            </Button>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-5">
          <Section title="Basics">
            <Field label="Template name" hint="Only you see this.">
              <input className="field" value={form.name} maxLength={80} placeholder="e.g. Main group welcome" aria-label="Template name" onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Switch label="Template is active" hint="Turned-off templates are not sent" checked={form.isActive} onChange={(isActive) => set({ isActive })} />
          </Section>

          <Section title="Image" hint="Optional">
            <ImageUpload imageId={form.imageId} onChange={(imageId) => set({ imageId })} />
          </Section>

          <Section title="Message">
            <Field
              label="Welcome message"
              counter={<span className={cx('text-xs tabular-nums', length > 4096 ? 'text-rose-500' : 'text-muted')}>{length} / 4096</span>}
              hint={
                form.imageId && length > 1024
                  ? 'More than 1024 characters: the image and the text will arrive as two messages.'
                  : 'Select text to apply bold, italic, underline, strikethrough, spoiler, quote, code, or links. Click again to remove.'
              }
            >
              <MessageInput label="Welcome message" value={form.body} onChange={(body) => set({ body })} />
            </Field>
          </Section>

          <Section title="Link buttons" hint="Up to 6 buttons under the message">
            <AnimatePresence initial={false}>
              {form.buttons.map((b, i) => (
                <motion.div key={i} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                  <div className="flex gap-2 p-0.5">
                    <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[2fr_3fr]">
                      <input className="field" placeholder="Button label" aria-label={`Button ${i + 1} label`} maxLength={64} value={b.text} onChange={(e) => setButton(i, { text: e.target.value })} />
                      <input className="field" placeholder="https://…" aria-label={`Button ${i + 1} link`} value={b.url} onChange={(e) => setButton(i, { url: e.target.value })} />
                    </div>
                    <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Remove button ${i + 1}`} onClick={() => set({ buttons: form.buttons.filter((_, n) => n !== i) })} />
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
            <Button variant="secondary" size="sm" icon={Plus} disabled={form.buttons.length >= 6} onClick={() => set({ buttons: [...form.buttons, { text: '', url: '' }] })}>
              Add button
            </Button>
          </Section>

          <Section title="Follow-up with Start" hint="The bot can message someone later only after they press Start or send it a message. Give them a reason to.">
            <Switch label="Add a “Start” button" hint="Opens the bot chat" checked={form.startButtonEnabled} onChange={(startButtonEnabled) => set({ startButtonEnabled })} />
            <AnimatePresence initial={false}>
              {form.startButtonEnabled && (
                <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                  <div className="space-y-4 p-0.5">
                    <Field label="Button label">
                      <input className="field" maxLength={64} aria-label="Start button label" value={form.startButtonText} onChange={(e) => set({ startButtonText: e.target.value })} />
                    </Field>

                    <div className="space-y-4 rounded-xl border border-line bg-subtle/40 p-4">
                      <Switch
                        label="Require Emoji Human Verification"
                        hint="When clicked, the bot asks the user to tap a matching emoji from 4 randomized buttons before sending the reply"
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
                            <div className="space-y-3.5 pt-1">
                              <Field
                                label="Verification question"
                                hint="Use {emoji} where the target emoji should appear (e.g. Aap human hain ya bot? Kripya is emoji ko select karein: {emoji})."
                              >
                                <input
                                  className="field"
                                  maxLength={1000}
                                  value={form.verifyPrompt}
                                  onChange={(e) => set({ verifyPrompt: e.target.value })}
                                />
                              </Field>

                              <Field
                                label="Emoji pool (space separated, at least 4)"
                                hint={`Currently ${form.verifyEmojis.length} emojis. Each check picks 4 random emojis from this list.`}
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

                              <Field label="Wrong emoji alert" hint="Shown if they tap the wrong emoji, before sending a new random set.">
                                <input
                                  className="field"
                                  maxLength={180}
                                  value={form.verifyWrongText}
                                  onChange={(e) => set({ verifyWrongText: e.target.value })}
                                />
                              </Field>

                              <Switch
                                label="Approve pending group join request after verification"
                                hint="If Auto-approve is off on the group, passing the emoji check automatically approves their join request"
                                checked={form.verifyApproveJoin}
                                onChange={(verifyApproveJoin) => set({ verifyApproveJoin })}
                              />
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>

                    <Field
                      label={form.verifyEnabled ? 'Reply sent after they pick the right emoji' : 'Reply sent after they press Start'}
                      hint="Leave empty to send a short confirmation."
                    >
                      <MessageInput label="Follow-up reply" rows={4} value={form.startReply} onChange={(startReply) => set({ startReply })} />
                    </Field>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </Section>
        </div>

        <div className="lg:sticky lg:top-6 lg:self-start">
          <p className="mb-3 text-center text-xs font-medium tracking-wide text-muted uppercase">Live preview</p>
          <MessagePreview
            botName={status.data?.bot?.name ?? 'Your Bot'}
            body={form.body}
            imageUrl={form.imageId ? apiUrl(`/images/${form.imageId}`) : null}
            buttons={previewButtons}
            verify={form.startButtonEnabled && form.verifyEnabled ? { prompt: form.verifyPrompt, emojis: form.verifyEmojis } : undefined}
            followUp={form.startButtonEnabled ? form.startReply : undefined}
          />
          <p className="mt-3 text-center text-xs text-muted">Sample names are used. Telegram may look slightly different.</p>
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
