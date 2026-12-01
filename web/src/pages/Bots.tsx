import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  Camera,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  MessagesSquare,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  UsersRound,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useBots } from '../components/Layout';
import { useToast } from '../components/toast';
import {
  Badge,
  Button,
  ConfirmButton,
  EmptyState,
  ErrorBox,
  Field,
  Modal,
  PageHeader,
  Skeleton,
  Switch,
} from '../components/ui';
import { api } from '../lib/api';
import type { AdminAccount, BotAccount } from '../lib/types';

function AddBotModal({
  open,
  admins,
  onClose,
}: {
  open: boolean;
  admins: AdminAccount[];
  onClose: () => void;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [mode, setMode] = useState<'polling' | 'webhook'>('polling');
  const [isActive, setIsActive] = useState(true);
  const [ownerAdminId, setOwnerAdminId] = useState('');

  const clientAdmins = admins.filter((a) => a.role === 'admin');
  const selectedOwner = clientAdmins.find((a) => String(a.id) === ownerAdminId);

  const create = useMutation({
    mutationFn: () =>
      api<BotAccount>('/bots', {
        method: 'POST',
        body: {
          name: name.trim(),
          token: token.trim(),
          mode,
          isActive,
          ownerAdminId: ownerAdminId ? Number(ownerAdminId) : null,
        },
      }),
    onSuccess: (b) => {
      toast.success(`Connected @${b.username ?? b.name}`);
      setName('');
      setToken('');
      setShowToken(false);
      setMode('polling');
      setIsActive(true);
      setOwnerAdminId('');
      client.invalidateQueries({ queryKey: ['bots'] });
      client.invalidateQueries({ queryKey: ['users'] });
      client.invalidateQueries({ queryKey: ['status'] });
      onClose();
    },
    onError: toast.error,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Modal open={open} onClose={onClose} title="Add Telegram bot">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Display name" hint="Shown inside the portal so you can identify this bot easily.">
          <input
            className="field"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Support Bot or Client A Bot"
            maxLength={80}
            required
          />
        </Field>

        <Field label="Bot token" hint="Get this from @BotFather in Telegram. Tokens are encrypted before storage.">
          <div className="relative">
            <input
              className="field pr-10 font-mono text-xs"
              type={showToken ? 'text' : 'password'}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxx"
              autoComplete="off"
              required
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              aria-label={showToken ? 'Hide token' : 'Show token'}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-muted hover:text-ink"
            >
              {showToken ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </Field>

        <Field
          label="Assign to Admin"
          hint="Only this Admin's Telegram @username can add this bot to groups and have them auto-appear on their portal (within their total group limit)."
        >
          <select className="field" value={ownerAdminId} onChange={(e) => setOwnerAdminId(e.target.value)}>
            <option value="">Unassigned / Shared</option>
            {clientAdmins.map((a) => (
              <option key={a.id} value={a.id}>
                {a.username}
                {a.telegram_username ? ` (@${a.telegram_username})` : ' (no Telegram @username)'} · limit: {a.max_groups}
              </option>
            ))}
          </select>
        </Field>

        {selectedOwner && !selectedOwner.telegram_username && (
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            <b>{selectedOwner.username}</b> does not have a Telegram @username set yet. Add their @username in{' '}
            <Link to="/users" className="underline">
              Users &amp; Roles
            </Link>{' '}
            so groups they add in Telegram auto-connect to their portal.
          </p>
        )}

        <Field label="Update mode" hint="Polling works everywhere with zero extra setup. Webhook requires HTTPS PUBLIC_URL.">
          <select className="field" value={mode} onChange={(e) => setMode(e.target.value as 'polling' | 'webhook')}>
            <option value="polling">Polling (recommended)</option>
            <option value="webhook">Webhook</option>
          </select>
        </Field>

        <Switch label="Start immediately" hint="Connect and begin receiving updates right away" checked={isActive} onChange={setIsActive} />

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" icon={Plus} loading={create.isPending} disabled={!name.trim() || !token.trim()}>
            Verify & connect
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function EditBotModal({
  bot,
  admins,
  onClose,
}: {
  bot: BotAccount | null;
  admins: AdminAccount[];
  onClose: () => void;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [name, setName] = useState(bot?.name ?? '');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [mode, setMode] = useState<'polling' | 'webhook'>(bot?.mode ?? 'polling');
  const [ownerAdminId, setOwnerAdminId] = useState<string>(bot?.owner_admin_id ? String(bot.owner_admin_id) : '');
  const [syncTelegramName, setSyncTelegramName] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        name: name.trim(),
        mode,
        ownerAdminId: ownerAdminId ? Number(ownerAdminId) : null,
        syncTelegramName,
      };
      if (token.trim()) body.token = token.trim();
      return api<BotAccount>(`/bots/${bot!.id}`, { method: 'PATCH', body });
    },
    onSuccess: () => {
      toast.success('Bot settings updated');
      client.invalidateQueries({ queryKey: ['bots'] });
      client.invalidateQueries({ queryKey: ['users'] });
      client.invalidateQueries({ queryKey: ['status'] });
      onClose();
    },
    onError: toast.error,
  });

  if (!bot) return null;

  return (
    <Modal open={Boolean(bot)} onClose={onClose} title={`Edit ${bot.name}`}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="space-y-4"
      >
        <Field label="Display name">
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
        </Field>

        <Switch
          label="Also update Telegram display name"
          hint="Changes the name users see at the top of this bot's chat in Telegram (e.g. Support)."
          checked={syncTelegramName}
          onChange={setSyncTelegramName}
        />

        <Field label="Rotate bot token (optional)" hint={`Current token: ${bot.token_hint ?? '••••••'}. Leave blank to keep existing token.`}>
          <div className="relative">
            <input
              className="field pr-10 font-mono text-xs"
              type={showToken ? 'text' : 'password'}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste new token only if rotating"
              autoComplete="off"
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              aria-label={showToken ? 'Hide token' : 'Show token'}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-muted hover:text-ink"
            >
              {showToken ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </Field>

        <Field label="Update mode">
          <select className="field" value={mode} onChange={(e) => setMode(e.target.value as 'polling' | 'webhook')}>
            <option value="polling">Polling</option>
            <option value="webhook">Webhook</option>
          </select>
        </Field>

        <Field
          label="Assigned Admin"
          hint="Only this Admin's Telegram @username can add this bot to Telegram groups and have them auto-appear on their portal (up to their total group limit)."
        >
          <select className="field" value={ownerAdminId} onChange={(e) => setOwnerAdminId(e.target.value)}>
            <option value="">Unassigned / Shared</option>
            {admins
              .filter((a) => a.role === 'admin')
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.username}
                  {a.telegram_username ? ` (@${a.telegram_username})` : ' (no Telegram @username)'} · limit: {a.max_groups}
                </option>
              ))}
          </select>
        </Field>

        {(() => {
          const picked = admins.find((a) => a.role === 'admin' && String(a.id) === ownerAdminId);
          if (!picked || picked.telegram_username) return null;
          return (
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
              <b>{picked.username}</b> has no Telegram @username set yet. Set it in{' '}
              <Link to="/users" className="underline">
                Users &amp; Roles
              </Link>{' '}
              so groups they add on Telegram auto-connect to their portal.
            </p>
          );
        })()}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending} disabled={!name.trim()}>
            Save changes
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function BotCard({ bot, index, onEdit }: { bot: BotAccount; index: number; onEdit: () => void }) {
  const toast = useToast();
  const client = useQueryClient();
  const photoInput = useRef<HTMLInputElement>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const refreshAll = () => {
    client.invalidateQueries({ queryKey: ['bots'] });
    client.invalidateQueries({ queryKey: ['users'] });
    client.invalidateQueries({ queryKey: ['status'] });
  };

  async function uploadPhoto(file?: File) {
    if (!file) return;
    if (!['image/jpeg', 'image/png'].includes(file.type)) return toast.error('Only JPG and PNG images are supported');
    if (file.size > 5 * 1024 * 1024) return toast.error('Logo must be 5 MB or smaller');
    setUploadingPhoto(true);
    try {
      const body = new FormData();
      body.append('file', file);
      await api(`/bots/${bot.id}/photo`, { method: 'POST', body });
      toast.success(`Profile photo updated for ${bot.name}`);
    } catch (err) {
      toast.error(err);
    } finally {
      setUploadingPhoto(false);
    }
  }

  const toggle = useMutation({
    mutationFn: (isActive: boolean) => api(`/bots/${bot.id}`, { method: 'PATCH', body: { isActive } }),
    onSuccess: (_d, isActive) => {
      toast.success(isActive ? `Started ${bot.name}` : `Paused ${bot.name}`);
      refreshAll();
    },
    onError: toast.error,
  });

  const restart = useMutation({
    mutationFn: () => api(`/bots/${bot.id}/restart`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(`Restarted ${bot.name}`);
      refreshAll();
    },
    onError: toast.error,
  });

  const statusTone = !bot.is_active ? 'gray' : bot.connected ? 'green' : 'red';
  const statusLabel = !bot.is_active ? 'Paused' : bot.connected ? 'Online' : 'Offline';

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.05 }}
      className="card flex flex-col gap-4 p-5"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
          <Bot className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate font-semibold">{bot.name}</h2>
            <Badge tone={statusTone} dot>
              {statusLabel}
            </Badge>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted">
            {bot.username ? (
              <a
                href={`https://t.me/${bot.username}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-accent hover:underline"
              >
                @{bot.username}
                <ExternalLink className="size-3" />
              </a>
            ) : (
              'Not verified yet'
            )}
            {bot.tg_bot_id ? ` · ID ${bot.tg_bot_id}` : ''}
          </p>
        </div>
      </div>

      {bot.is_active && bot.error && (
        <p className="rounded-xl bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">{bot.error}</p>
      )}

      <dl className="grid grid-cols-2 gap-2 rounded-xl bg-subtle/60 p-3 text-xs">
        <div>
          <dt className="text-muted">Token</dt>
          <dd className="mt-0.5 flex items-center gap-1 font-mono font-medium">
            <KeyRound className="size-3 text-muted" />
            <span className="truncate">{bot.token_hint ?? '••••••'}</span>
          </dd>
        </div>
        <div>
          <dt className="text-muted">Update mode</dt>
          <dd className="mt-0.5 font-medium capitalize">{bot.mode ?? 'polling'}</dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-center gap-5 text-sm">
        <Link to={`/groups?botId=${bot.id}`} className="inline-flex items-center gap-1.5 hover:text-accent">
          <UsersRound className="size-4 text-muted" />
          <b>{bot.group_count ?? 0}</b>
          <span className="text-muted">group{(bot.group_count ?? 0) === 1 ? '' : 's'}</span>
        </Link>
        <Link to={`/inbox?botId=${bot.id}`} className="inline-flex items-center gap-1.5 hover:text-accent">
          <MessagesSquare className="size-4 text-muted" />
          <b>{bot.chat_count ?? 0}</b>
          <span className="text-muted">chat{(bot.chat_count ?? 0) === 1 ? '' : 's'}</span>
        </Link>
        {bot.owner_username && (
          <Badge tone={bot.owner_telegram_username ? 'blue' : 'amber'}>
            Owner: {bot.owner_username}
            {bot.owner_telegram_username ? ` (@${bot.owner_telegram_username})` : ' (set @username)'}
          </Badge>
        )}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button
          variant="secondary"
          size="sm"
          icon={bot.is_active ? Square : Play}
          loading={toggle.isPending}
          onClick={() => toggle.mutate(!bot.is_active)}
        >
          {bot.is_active ? 'Pause' : 'Resume'}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={RefreshCw}
          disabled={!bot.is_active}
          loading={restart.isPending}
          onClick={() => restart.mutate()}
        >
          Restart
        </Button>
        <Button variant="secondary" size="sm" icon={Pencil} onClick={onEdit}>
          Edit
        </Button>
        <input
          ref={photoInput}
          type="file"
          accept="image/jpeg,image/png"
          hidden
          onChange={(e) => {
            void uploadPhoto(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <Button
          variant="secondary"
          size="sm"
          icon={Camera}
          loading={uploadingPhoto}
          title="Change Telegram profile picture"
          onClick={() => photoInput.current?.click()}
        >
          Photo
        </Button>
        <ConfirmButton
          size="sm"
          className="ml-auto"
          icon={Trash2}
          aria-label="Remove bot"
          title={`Remove “${bot.name}” from the portal?`}
          message="The bot will stop receiving updates and be hidden from the portal. All groups, chat history, members, and logs stay safely archived in the database."
          confirmLabel="Remove bot"
          onConfirm={async () => {
            try {
              await api(`/bots/${bot.id}`, { method: 'DELETE' });
              toast.success('Bot removed from portal');
              refreshAll();
            } catch (err) {
              toast.error(err);
              throw err;
            }
          }}
        />
      </div>
    </motion.article>
  );
}

export default function Bots() {
  const bots = useBots();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<AdminAccount[]>('/users') });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<BotAccount | null>(null);

  const list = bots.data ?? [];
  const onlineCount = list.filter((b) => b.is_active && b.connected).length;

  return (
    <>
      <PageHeader
        title="Telegram bots"
        subtitle="Connect and control multiple Telegram bots from one Super Admin portal"
        actions={
          <div className="flex items-center gap-2">
            {list.length > 0 && (
              <Badge tone={onlineCount === list.length ? 'green' : onlineCount > 0 ? 'blue' : 'red'} dot>
                {onlineCount} / {list.length} online
              </Badge>
            )}
            <Button icon={Plus} onClick={() => setAdding(true)}>
              Add bot
            </Button>
          </div>
        }
      />

      <details className="card mb-6 p-4 text-sm">
        <summary className="cursor-pointer font-medium">How multi-bot control works</summary>
        <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-muted">
          <li>Open <b className="text-ink">@BotFather</b> in Telegram and run <code className="rounded bg-subtle px-1 py-0.5 text-xs">/newbot</code> to create a bot and copy its token.</li>
          <li>Click <b className="text-ink">Add bot</b> above, assign it to an <b className="text-ink">Admin</b>, and make sure that Admin&apos;s Telegram <b className="text-ink">@username</b> is saved in <b className="text-ink">Users &amp; Roles</b>.</li>
          <li>Each Admin can own multiple bots. Whenever that Admin&apos;s Telegram <b className="text-ink">@username</b> adds any of their assigned bots to a Telegram group, it auto-connects to their portal up to their total group limit — anyone else adding the bot is held for Super Admin review.</li>
          <li>Only <b className="text-ink">Super Admins</b> can add, assign, edit, rotate tokens, pause, restart, or remove bots.</li>
        </ol>
      </details>

      {bots.error && !bots.data && <ErrorBox error={bots.error} onRetry={() => bots.refetch()} />}
      {bots.isPending && (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-60" />
          <Skeleton className="h-60" />
        </div>
      )}

      {bots.data?.length === 0 && (
        <EmptyState
          icon={Bot}
          title="No bots connected yet"
          text="Add your first Telegram bot token from @BotFather to start handling join requests, welcome messages, and private inbox chats."
          action={
            <Button icon={Plus} onClick={() => setAdding(true)}>
              Add your first bot
            </Button>
          }
        />
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {list.map((b, i) => (
          <BotCard key={b.id} bot={b} index={i} onEdit={() => setEditing(b)} />
        ))}
      </div>

      <AddBotModal open={adding} admins={users.data ?? []} onClose={() => setAdding(false)} />
      <EditBotModal key={editing?.id ?? 'none'} bot={editing} admins={users.data ?? []} onClose={() => setEditing(null)} />
    </>
  );
}
