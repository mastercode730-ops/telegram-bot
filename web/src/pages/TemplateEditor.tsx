import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bold, Code, ImagePlus, Italic, Link2, LoaderCircle, Plus, Save, Send, Strikethrough, Trash2, Underline, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useStatus } from '../components/Layout';
import { MessagePreview, visibleLength } from '../components/MessagePreview';
import { useToast } from '../components/toast';
import { Button, ConfirmButton, cx, ErrorBox, Field, Modal, PageHeader, Skeleton, Switch } from '../components/ui';
import { api, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fullName } from '../lib/format';
import type { Button_, Member, Page, Template } from '../lib/types';

interface Form {
  name: string;
  body: string;
  imageId: number | null;
  buttons: Button_[];
  startButtonEnabled: boolean;
  startButtonText: string;
  startReply: string;
  isActive: boolean;
}

const BLANK: Form = {
  name: '',
  body: '👋 Hi <b>{first_name}</b>, welcome to {group_name}!\n\nWe are happy to have you here.',
  imageId: null,
  buttons: [],
  startButtonEnabled: false,
  startButtonText: '🎁 Get my free guide',
  startReply: 'Thanks {first_name}! Here is your guide: ',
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
  isActive: t.is_active,
});

const PLACEHOLDERS = ['first_name', 'last_name', 'full_name', 'username', 'group_name'];
const FORMATS = [
  { icon: Bold, label: 'Bold', open: '<b>', close: '</b>' },
  { icon: Italic, label: 'Italic', open: '<i>', close: '</i>' },
  { icon: Underline, label: 'Underline', open: '<u>', close: '</u>' },
  { icon: Strikethrough, label: 'Strikethrough', open: '<s>', close: '</s>' },
  { icon: Code, label: 'Code', open: '<code>', close: '</code>' },
  { icon: Link2, label: 'Link', open: '<a href="https://example.com">', close: '</a>' },
];

function MessageInput({ value, onChange, label, rows = 8 }: { value: string; onChange: (v: string) => void; label: string; rows?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  function insert(open: string, close = '') {
    const el = ref.current!;
    const { selectionStart: a, selectionEnd: b } = el;
    onChange(value.slice(0, a) + open + value.slice(a, b) + close + value.slice(b));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(a + open.length, b + open.length);
    });
  }
  return (
    <div className="overflow-hidden rounded-xl border border-line focus-within:border-accent">
      <div className="flex flex-wrap gap-0.5 border-b border-line bg-subtle/60 p-1">
        {FORMATS.map(({ icon: Icon, label: name, open, close }) => (
          <button key={name} type="button" title={name} aria-label={name} onClick={() => insert(open, close)} className="rounded-lg p-2 text-muted hover:bg-surface hover:text-ink">
            <Icon className="size-4" />
          </button>
        ))}
      </div>
      <textarea ref={ref} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className="block w-full resize-y bg-surface px-3.5 py-3 text-sm leading-relaxed outline-none" />
      <div className="flex flex-wrap items-center gap-1.5 border-t border-line bg-subtle/60 px-2.5 py-2">
        <span className="text-xs text-muted">Insert:</span>
        {PLACEHOLDERS.map((p) => (
          <button key={p} type="button" onClick={() => insert(`{${p}}`)} className="rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-[11px] hover:border-accent hover:text-accent">
            {`{${p}}`}
          </button>
        ))}
      </div>
    </div>
  );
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
          <img src={`/api/images/${imageId}`} alt="Attached" className="max-h-52 w-full object-cover" />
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
  const [sending, setSending] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const people = useQuery({
    queryKey: ['members', 'testers', search],
    queryFn: () => api<Page<Member>>(`/members${query({ reachability: 'reachable', search, pageSize: 20 })}`),
    enabled: open,
    refetchInterval: 4000,
  });
  const bot = status.data?.bot?.username;
  return (
    <Modal open={open} onClose={onClose} title="Send a test message">
      <p className="mb-3 text-sm text-muted">
        Only people who pressed <b>Start</b> on the bot can receive a test.{' '}
        {bot && (
          <>
            Open{' '}
            <a href={`https://t.me/${bot}`} target="_blank" rel="noreferrer" className="text-accent underline">
              @{bot}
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
                  await api(`/templates/${templateId}/test`, { method: 'POST', body: { telegramId: m.telegram_id } });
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
              hint={form.imageId && length > 1024 ? 'More than 1024 characters: the image and the text will arrive as two messages.' : 'Select text and press a formatting button. Names are filled in for each person.'}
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
                    <Field label="Reply sent after they press Start" hint="Leave empty to send only a short confirmation.">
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
            imageUrl={form.imageId ? `/api/images/${form.imageId}` : null}
            buttons={previewButtons}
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
