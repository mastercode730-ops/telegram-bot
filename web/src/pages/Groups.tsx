import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Check, CircleCheck, Copy, FileText, Link2, LogOut, Pin, PinOff, Plus, RefreshCw, ShieldAlert, Trash2, TriangleAlert, UsersRound } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useBots, useStatus } from '../components/Layout';
import { MessageInput } from '../components/MessageInput';
import { MessagePreview } from '../components/MessagePreview';
import { useToast } from '../components/toast';
import { Avatar, Badge, Button, ConfirmButton, cx, EmptyState, ErrorBox, Field, Modal, PageHeader, Skeleton, Switch } from '../components/ui';
import { api, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { Group, Template } from '../lib/types';

function problem(g: Group) {
  if (['left', 'kicked'].includes(g.bot_status)) return 'The bot is no longer in this group. Add it again as an admin.';
  if (!['administrator', 'creator'].includes(g.bot_status)) return 'The bot is not an admin yet. Make it an admin, then press Refresh.';
  if (!g.can_invite_users) return 'The bot needs the “Invite users via link” admin permission to handle join requests.';
  return null;
}

function GroupBrandingModal({
  group,
  fallbackBotUsername,
  onClose,
}: {
  group: Group | null;
  fallbackBotUsername?: string | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [tab, setTab] = useState<'pin' | 'description'>('pin');
  const [description, setDescription] = useState('');
  const [pinnedText, setPinnedText] = useState('');
  const [buttonText, setButtonText] = useState('');
  const [buttonUrl, setButtonUrl] = useState('');
  const [pinOnTop, setPinOnTop] = useState(true);
  const [silent, setSilent] = useState(true);

  const botUsername = group?.bot_username || fallbackBotUsername || '';
  const botDeepLink = group && botUsername ? `https://t.me/${botUsername}?start=grp_${group.chat_id}` : '';

  useEffect(() => {
    if (!group) return;
    setTab('pin');
    setDescription(group.description ?? '');
    setPinnedText(
      group.pinned_text ||
        `📌 Welcome to <b>{group_name}</b>!\n\n👉 Need help or more info? Click <a href="{bot_link}"><b>{group_name}</b></a> to chat with us directly.`,
    );
    setButtonText(group.pinned_button_text || (group.pinned_text ? '' : `💬 Chat with ${group.title}`));
    setButtonUrl(group.pinned_button_url ?? '');
    setPinOnTop(true);
    setSilent(true);
  }, [group]);

  const saveDescription = useMutation({
    mutationFn: () =>
      api<Group>(`/groups/${group!.chat_id}/description`, {
        method: 'PUT',
        body: { description },
      }),
    onSuccess: () => {
      toast.success('Group description updated in Telegram');
      client.invalidateQueries({ queryKey: ['groups'] });
    },
    onError: toast.error,
  });

  const savePinned = useMutation({
    mutationFn: () =>
      api<Group & { pin_warning?: string | null }>(`/groups/${group!.chat_id}/pinned-message`, {
        method: 'PUT',
        body: {
          text: pinnedText,
          buttonText: buttonText.trim(),
          buttonUrl: buttonUrl.trim(),
          pin: pinOnTop,
          disableNotification: silent,
        },
      }),
    onSuccess: (res) => {
      if (res.pin_warning) {
        toast.error(res.pin_warning);
      } else {
        toast.success(group?.pinned_message_id ? 'Pinned message updated in Telegram' : 'Message posted & pinned in Telegram');
      }
      client.invalidateQueries({ queryKey: ['groups'] });
    },
    onError: toast.error,
  });

  const removePinned = useMutation({
    mutationFn: (deleteMessage: boolean) =>
      api<Group>(`/groups/${group!.chat_id}/pinned-message?deleteMessage=${deleteMessage ? 'true' : 'false'}`, {
        method: 'DELETE',
      }),
    onSuccess: (_res, deleteMessage) => {
      toast.success(deleteMessage ? 'Pinned message unpinned & deleted' : 'Message unpinned in Telegram');
      client.invalidateQueries({ queryKey: ['groups'] });
    },
    onError: toast.error,
  });

  if (!group) return null;

  const previewBody = pinnedText
    .replaceAll('{bot_link}', botDeepLink || 'https://t.me/bot')
    .replaceAll('{group_name}', group.title)
    .replaceAll('{group}', group.title);

  return (
    <Modal open={Boolean(group)} onClose={onClose} title={`Description & Pinned Message · ${group.title}`} wide>
      <div className="mb-4 flex gap-2 border-b border-line pb-3">
        <button
          type="button"
          onClick={() => setTab('pin')}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition',
            tab === 'pin' ? 'bg-accent text-white' : 'bg-subtle text-muted hover:text-ink',
          )}
        >
          <Pin className="size-4" />
          Pinned message (Masked link)
          {group.pinned_message_id && <span className="ml-1 size-1.5 rounded-full bg-emerald-400" />}
        </button>
        <button
          type="button"
          onClick={() => setTab('description')}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition',
            tab === 'description' ? 'bg-accent text-white' : 'bg-subtle text-muted hover:text-ink',
          )}
        >
          <FileText className="size-4" />
          Group description
        </button>
      </div>

      {tab === 'pin' ? (
        <div className="grid gap-5 lg:grid-cols-5">
          <form
            className="space-y-4 lg:col-span-3"
            onSubmit={(e) => {
              e.preventDefault();
              savePinned.mutate();
            }}
          >
            <div className="rounded-xl border border-blue-500/25 bg-blue-500/8 p-3 text-xs text-muted">
              <p className="font-medium text-ink">Masked link inside Telegram</p>
              <p className="mt-0.5">
                Use <code className="rounded bg-subtle px-1 py-0.5">{'<a href="{bot_link}">{group_name}</a>'}</code> so members only see{' '}
                <b className="text-ink">{group.title}</b> as clickable text — tapping it opens your bot privately without showing{' '}
                {botUsername ? `@${botUsername}` : 'the bot username'}.
              </p>
              {botDeepLink && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      setPinnedText((prev) =>
                        `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}<a href="{bot_link}"><b>${group.title}</b></a>`,
                      )
                    }
                  >
                    + Insert masked group link
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    icon={Copy}
                    onClick={async () => {
                      await navigator.clipboard.writeText(botDeepLink).catch(() => {});
                      toast.success('Bot deep link copied');
                    }}
                  >
                    Copy deep link
                  </Button>
                </div>
              )}
            </div>

            <MessageInput
              label="Pinned message text"
              value={pinnedText}
              onChange={setPinnedText}
              rows={5}
              placeholder={`Message <a href="{bot_link}">${group.title}</a> for support`}
              required
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Inline button text (optional)" hint="Adds a clickable button below the pinned message.">
                <input
                  className="field"
                  maxLength={64}
                  value={buttonText}
                  onChange={(e) => setButtonText(e.target.value)}
                  placeholder={`e.g. 💬 Chat with ${group.title}`}
                />
              </Field>
              <Field
                label="Button link (optional)"
                hint="Leave blank to open this group's bot automatically."
              >
                <input
                  className="field"
                  maxLength={500}
                  value={buttonUrl}
                  onChange={(e) => setButtonUrl(e.target.value)}
                  placeholder={botDeepLink || 'https://t.me/...'}
                />
              </Field>
            </div>

            <div className="space-y-2 rounded-xl border border-line bg-subtle/40 p-3">
              <Switch
                label="Pin message at top of group"
                hint="Bot needs “Pin Messages” permission in Telegram."
                checked={pinOnTop}
                onChange={setPinOnTop}
              />
              <Switch
                label="Pin silently"
                hint="Do not send a loud push notification to all members."
                checked={silent}
                onChange={setSilent}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="submit" icon={Pin} loading={savePinned.isPending} disabled={!pinnedText.trim()}>
                {group.pinned_message_id ? 'Update pinned message' : 'Post & pin message'}
              </Button>
              {group.pinned_message_id && (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={PinOff}
                    loading={removePinned.isPending}
                    onClick={() => removePinned.mutate(false)}
                  >
                    Unpin
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={Trash2}
                    loading={removePinned.isPending}
                    onClick={() => removePinned.mutate(true)}
                  >
                    Unpin & delete
                  </Button>
                </>
              )}
            </div>
          </form>

          <div className="lg:col-span-2">
            <p className="mb-2 text-xs font-medium text-muted">Telegram preview</p>
            <MessagePreview
              botName={group.title}
              body={previewBody}
              imageUrl={null}
              buttons={buttonText.trim() ? [buttonText.trim()] : []}
            />
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            saveDescription.mutate();
          }}
        >
          <p className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
            Telegram group/channel descriptions are <b>plain text only</b> (max 255 characters) and require the bot to have the{' '}
            <b>Change Group/Channel Info</b> admin permission. To hide the bot handle behind clickable group name text, use the{' '}
            <b>Pinned message</b> tab.
          </p>

          <Field
            label="Telegram group description"
            counter={
              <span className={cx('text-xs tabular-nums', description.length > 255 ? 'text-rose-500' : 'text-muted')}>
                {description.length} / 255
              </span>
            }
            hint="Leave blank and save to clear the group description in Telegram."
          >
            <textarea
              className="field min-h-28 resize-y"
              maxLength={255}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={`e.g. Official ${group.title} group. Check the pinned message to talk with support.`}
            />
          </Field>

          {botDeepLink && (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() =>
                  setDescription((prev) => {
                    const next = `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}${botDeepLink}`;
                    return next.slice(0, 255);
                  })
                }
              >
                + Insert bot deep link
              </Button>
              {botUsername && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setDescription((prev) => {
                      const next = `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}@${botUsername}`;
                      return next.slice(0, 255);
                    })
                  }
                >
                  + Insert @{botUsername}
                </Button>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" icon={FileText} loading={saveDescription.isPending} disabled={description.length > 255}>
              Save description to Telegram
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function GroupCard({
  group,
  templates,
  index,
  canManage,
  canAssignTemplate,
  canDelete,
  showBotBadge,
  onOpenBranding,
}: {
  group: Group;
  templates: Template[];
  index: number;
  canManage: boolean;
  canAssignTemplate: boolean;
  canDelete: boolean;
  showBotBadge: boolean;
  onOpenBranding: () => void;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ['groups'] });
  const base = `/groups/${group.chat_id}`;

  const update = useMutation({
    mutationFn: (body: object) => api(base, { method: 'PATCH', body }),
    onSuccess: () => toast.success('Saved'),
    onError: toast.error,
    onSettled: refresh,
  });
  const action = useMutation({
    mutationFn: (name: 'refresh' | 'invite-link' | 'approve') => api(`${base}/${name}`, { method: 'POST' }),
    onSuccess: (_d, name) =>
      toast.success(
        name === 'refresh'
          ? 'Group updated from Telegram'
          : name === 'approve'
            ? 'Group approved — bot is now active here'
            : 'Invite link created',
      ),
    onError: toast.error,
    onSettled: refresh,
  });

  // Show the new switch position while the change is being saved.
  const pending = update.isPending ? (update.variables as { autoSend?: boolean; autoApprove?: boolean }) : {};
  const issue = problem(group);

  async function copy() {
    try {
      await navigator.clipboard.writeText(group.invite_link!);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy. Select the link and copy it yourself.');
    }
  }

  return (
    <motion.article layout initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: index * 0.06 }} className="card flex flex-col gap-4 p-5">
      <div className="flex items-start gap-3">
        <Avatar name={group.title} id={group.chat_id} className="size-11" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">{group.title}</h2>
          <p className="truncate text-xs text-muted">
            {group.username ? `@${group.username} · ` : ''}
            {group.chat_id}
          </p>
        </div>
        {!group.is_approved ? (
          <Badge tone="amber">
            <ShieldAlert className="size-3.5" />
            Awaiting approval
          </Badge>
        ) : (
          <Badge tone={issue ? 'amber' : 'green'}>
            {issue ? <TriangleAlert className="size-3.5" /> : <CircleCheck className="size-3.5" />}
            {issue ? 'Needs attention' : 'Ready'}
          </Badge>
        )}
      </div>

      {showBotBadge && (group.bot_username || group.bot_name) && (
        <div className="flex items-center gap-1.5 text-xs">
          <Badge tone="gray">
            <Bot className="size-3" />
            {group.bot_username ? `@${group.bot_username}` : group.bot_name}
          </Badge>
        </div>
      )}

      {!group.is_approved && canManage && (
        <div className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
          <p>
            This group was added in Telegram without Super Admin approval. The bot will <b>not</b> send welcome messages or approve joins until you approve it.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" icon={Check} loading={action.isPending && action.variables === 'approve'} onClick={() => action.mutate('approve')}>
              Approve group
            </Button>
            <ConfirmButton
              size="sm"
              variant="secondary"
              icon={LogOut}
              title="Leave this Telegram group?"
              message={`The bot will immediately leave “${group.title}” in Telegram and hide it from the portal (records remain archived in the database).`}
              confirmLabel="Leave group"
              onConfirm={async () => {
                try {
                  await api(`${base}/leave`, { method: 'POST' });
                  toast.success('Bot left the group');
                  refresh();
                } catch (err) {
                  toast.error(err);
                  throw err;
                }
              }}
            >
              Leave Telegram group
            </ConfirmButton>
          </div>
        </div>
      )}

      {issue && <p className="rounded-xl bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">{issue}</p>}

      {group.assigned_admins && group.assigned_admins.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">Assigned admin{group.assigned_admins.length === 1 ? '' : 's'}:</span>
          {group.assigned_admins.map((a) => (
            <Badge key={a.id} tone="blue">
              {a.username}
            </Badge>
          ))}
        </div>
      )}

      <div className="flex gap-6 text-sm">
        <Link to={`/members?groupId=${group.chat_id}&status=joined`} className="hover:text-accent">
          <b>{group.joined_count}</b> <span className="text-muted">joined (tracked)</span>
        </Link>
        <Link to={`/members?groupId=${group.chat_id}&status=pending`} className="hover:text-accent">
          <b>{group.pending_count}</b> <span className="text-muted">pending</span>
        </Link>
      </div>

      {canAssignTemplate ? (
        <>
          <Field label="Welcome template">
            <select
              className="field"
              aria-label={`Welcome template for ${group.title}`}
              value={group.template_id ?? ''}
              disabled={update.isPending}
              onChange={(e) => update.mutate({ templateId: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">No template</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.is_active ? '' : ' (turned off)'}
                </option>
              ))}
            </select>
            {group.template_id !== null && group.template_active === false && (
              <p className="mt-1.5 text-xs text-amber-600 dark:text-amber-300">This template is turned off, so it will not be sent.</p>
            )}
          </Field>

          <Switch label="Send welcome message" hint="Sent privately when someone requests to join" checked={pending.autoSend ?? group.auto_send} onChange={(autoSend) => update.mutate({ autoSend })} />
          {canManage ? (
            <Switch label="Approve automatically" hint="Off: you approve each request in Members" checked={pending.autoApprove ?? group.auto_approve} onChange={(autoApprove) => update.mutate({ autoApprove })} />
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-line px-3.5 py-2.5 text-sm">
              <span className="text-muted">Approve automatically (Super Admin)</span>
              <Badge tone={group.auto_approve ? 'green' : 'gray'} dot>
                {group.auto_approve ? 'On' : 'Off'}
              </Badge>
            </div>
          )}
        </>
      ) : (
        <dl className="divide-y divide-line rounded-xl border border-line px-3.5 text-sm">
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-muted">Welcome template</dt>
            <dd className="min-w-0 truncate font-medium">
              {group.template_name ? `${group.template_name}${group.template_active === false ? ' (turned off)' : ''}` : 'No template'}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-muted">Send welcome message</dt>
            <dd>
              <Badge tone={group.auto_send ? 'green' : 'gray'} dot>
                {group.auto_send ? 'On' : 'Off'}
              </Badge>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-muted">Approve automatically</dt>
            <dd>
              <Badge tone={group.auto_approve ? 'green' : 'gray'} dot>
                {group.auto_approve ? 'On' : 'Off'}
              </Badge>
            </dd>
          </div>
        </dl>
      )}

      {group.invite_link && (
        <div className="flex items-center gap-2 rounded-xl bg-subtle py-1.5 pr-1.5 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs">{group.invite_link}</span>
          <Button variant="secondary" size="sm" icon={Copy} onClick={copy}>
            Copy
          </Button>
        </div>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button variant="secondary" size="sm" icon={Link2} disabled={Boolean(issue)} loading={action.isPending && action.variables === 'invite-link'} onClick={() => action.mutate('invite-link')}>
          {group.invite_link ? 'New join link' : 'Create join link'}
        </Button>
        {group.is_approved && (
          <Button variant="secondary" size="sm" icon={Pin} onClick={onOpenBranding}>
            Description &amp; Pin
          </Button>
        )}
        <Button variant="secondary" size="sm" icon={RefreshCw} loading={action.isPending && action.variables === 'refresh'} onClick={() => action.mutate('refresh')}>
          Refresh
        </Button>
        {canDelete && (
          <ConfirmButton
            size="sm"
            className="ml-auto"
            icon={Trash2}
            aria-label="Remove group"
            title="Remove this group from the portal?"
            message={`This removes “${group.title}” and its join history from the portal view. All records stay safely archived in the database, and nothing changes in Telegram.`}
            confirmLabel="Remove group"
            onConfirm={async () => {
              try {
                await api(base, { method: 'DELETE' });
                toast.success('Group removed from portal');
                refresh();
              } catch (err) {
                toast.error(err);
                throw err;
              }
            }}
          />
        )}
      </div>
    </motion.article>
  );
}

export default function Groups() {
  const toast = useToast();
  const client = useQueryClient();
  const status = useStatus();
  const bots = useBots();
  const botList = bots.data ?? [];
  const { user, hasGlobalScope, can } = useAuth();
  const canManage = can('groups:manage');
  const canAddGroup = canManage || user.maxGroups > 0;
  const canAssignTemplate = canManage || can('groups:template');
  const canDelete = can('groups:delete');
  const [params, setParams] = useSearchParams();
  const botFilter = params.get('botId') ?? '';

  const groups = useQuery({
    queryKey: ['groups', botFilter],
    queryFn: () => api<Group[]>(`/groups${query({ botId: botFilter || undefined })}`),
    refetchInterval: 8000,
  });
  const allGroups = useQuery({
    queryKey: ['groups', ''],
    queryFn: () => api<Group[]>('/groups'),
    enabled: !hasGlobalScope && Boolean(botFilter),
  });
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api<Template[]>('/templates'), enabled: canAssignTemplate });
  const [adding, setAdding] = useState(false);
  const [brandingGroupId, setBrandingGroupId] = useState<number | null>(null);
  const [chat, setChat] = useState('');
  const [addBotId, setAddBotId] = useState('');

  useEffect(() => {
    if (!adding || addBotId || !botList.length) return;
    const preferred = botList.find((b) => b.is_active && b.connected) ?? botList[0];
    if (preferred) setAddBotId(String(preferred.id));
  }, [adding, addBotId, botList]);

  const usedGroups = (botFilter && !hasGlobalScope ? allGroups.data?.length : groups.data?.length) ?? 0;
  const atLimit = !hasGlobalScope && usedGroups >= user.maxGroups;
  const add = useMutation({
    mutationFn: () =>
      api<Group>('/groups', {
        method: 'POST',
        body: { chat: chat.trim(), ...(addBotId ? { botId: Number(addBotId) } : {}) },
      }),
    onSuccess: (g) => {
      toast.success(`Connected “${g.title}”`);
      setAdding(false);
      setChat('');
      client.invalidateQueries({ queryKey: ['groups'] });
      client.invalidateQueries({ queryKey: ['bots'] });
    },
    onError: toast.error,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };
  const bot = status.data?.bot?.username;

  return (
    <>
      <PageHeader
        title="Groups"
        subtitle={
          hasGlobalScope
            ? 'Approve groups, assign templates, and control what happens when someone joins'
            : `Connect and manage up to ${user.maxGroups} group${user.maxGroups === 1 ? '' : 's'} assigned to your account`
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {botList.length > 1 && (
              <select
                className="field w-auto"
                aria-label="Filter groups by bot"
                value={botFilter}
                onChange={(e) => setParams(e.target.value ? { botId: e.target.value } : {}, { replace: true })}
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
            {!hasGlobalScope && (
              <Badge tone={atLimit ? 'amber' : 'blue'}>
                Groups: {usedGroups} / {user.maxGroups}
              </Badge>
            )}
            {canAddGroup && (
              <Button
                icon={Plus}
                disabled={atLimit}
                title={atLimit ? `Group limit reached (${usedGroups} / ${user.maxGroups}). Contact a Super Admin to increase your limit.` : undefined}
                onClick={() => setAdding(true)}
              >
                Add group
              </Button>
            )}
          </div>
        }
      />

      {canAddGroup && (
        <details className="card mb-6 p-4 text-sm">
          <summary className="cursor-pointer font-medium">How to connect a group</summary>
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-muted">
            <li>
              In Telegram, add{' '}
              {botList.length > 0 ? (
                <b className="text-ink">
                  {botList
                    .map((b) => (b.username ? `@${b.username}` : b.name))
                    .join(' or ')}
                </b>
              ) : bot ? (
                <b className="text-ink">@{bot}</b>
              ) : (
                'your assigned bot'
              )}{' '}
              to the group and make it an admin.
            </li>
            <li>Give it the <b className="text-ink">Invite users via link</b> permission.</li>
            <li>
              {hasGlobalScope ? (
                <>
                  Click <b className="text-ink">Add group</b> and enter the group&apos;s chat ID or @username, or approve auto-detected groups below.
                </>
              ) : (
                <>
                  Groups added from your linked Telegram <b className="text-ink">@username</b> appear here automatically up to your total limit ({user.maxGroups}). Once the limit is reached, extra groups wait for Super Admin approval.
                </>
              )}
            </li>
            <li>Turn on <b className="text-ink">Approve new members</b> in the group settings, or share a join link created here.</li>
            <li>Pick a welcome template and turn on the options you want.</li>
          </ol>
          <p className="mt-3 text-muted">People who are added directly, or who join without a request, do not get the private welcome message. Let only this bot handle join requests.</p>
        </details>
      )}

      {groups.error && !groups.data && <ErrorBox error={groups.error} onRetry={() => groups.refetch()} />}
      {groups.isPending && (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-96" />
          <Skeleton className="h-96" />
        </div>
      )}
      {groups.data?.length === 0 && (
        <EmptyState
          icon={UsersRound}
          title="No groups yet"
          text={
            canAddGroup && !atLimit
              ? 'Make the bot an admin of your Telegram group, then click Add group with its chat ID or @username.'
              : 'No groups have been assigned to your account yet. Contact a Super Admin to assign a group or increase your limit.'
          }
          action={
            canAddGroup && !atLimit && (
              <Button icon={Plus} onClick={() => setAdding(true)}>
                Add group
              </Button>
            )
          }
        />
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {groups.data?.map((g, i) => (
          <GroupCard
            key={g.chat_id}
            group={g}
            templates={templates.data ?? []}
            index={i}
            canManage={canManage}
            canAssignTemplate={canAssignTemplate}
            canDelete={canDelete}
            showBotBadge={botList.length > 1}
            onOpenBranding={() => setBrandingGroupId(g.chat_id)}
          />
        ))}
      </div>

      <GroupBrandingModal
        group={groups.data?.find((g) => g.chat_id === brandingGroupId) ?? null}
        fallbackBotUsername={bot}
        onClose={() => setBrandingGroupId(null)}
      />

      {canAddGroup && (
        <Modal open={adding} onClose={() => setAdding(false)} title="Add a group">
          <form onSubmit={submit} className="space-y-4">
            {botList.length > 0 && (
              <Field label="Telegram bot" hint="Choose the bot that was added as admin to this group.">
                <select
                  className="field"
                  aria-label="Bot for group"
                  value={addBotId}
                  onChange={(e) => setAddBotId(e.target.value)}
                  required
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
            )}
            <Field label="Chat ID or @username" hint="The selected bot must already be in the group.">
              <input className="field" value={chat} onChange={(e) => setChat(e.target.value)} placeholder="@mygroup or -1001234567890" aria-label="Chat ID or username" required />
            </Field>
            <Button type="submit" className="w-full" loading={add.isPending}>
              Connect group
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}
