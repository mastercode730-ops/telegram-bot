import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, MessagesSquare, Search, Trash2, Users, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useBots } from '../components/Layout';
import { useToast } from '../components/toast';
import { Avatar, Badge, Button, ConfirmButton, cx, EmptyState, ErrorBox, Modal, PageHeader, Pagination, Skeleton, StatusBadge } from '../components/ui';
import { api, apiUrl, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, fullName, SOURCE_LABELS, timeAgo } from '../lib/format';
import type { Group, Member, MemberDetail, Membership, Page } from '../lib/types';

function Decision({ membership }: { membership: Membership }) {
  const toast = useToast();
  const client = useQueryClient();
  const { can } = useAuth();
  const canApprove = can('requests:approve');
  const canDecline = can('requests:decline');
  const act = useMutation({
    mutationFn: (action: 'approve' | 'decline') => api(`/memberships/${membership.id}/${action}`, { method: 'POST' }),
    onSuccess: (_d, action) => toast.success(action === 'approve' ? 'Request approved' : 'Request declined'),
    onError: toast.error,
    onSettled: () => client.invalidateQueries(),
  });
  if (!canApprove && !canDecline) return null;
  return (
    <div className="flex gap-2" onClick={(e) => e.stopPropagation()}>
      {canApprove && (
        <Button size="sm" icon={Check} loading={act.isPending && act.variables === 'approve'} disabled={act.isPending} onClick={() => act.mutate('approve')}>
          Approve
        </Button>
      )}
      {canDecline && (
        <Button size="sm" variant="secondary" icon={X} loading={act.isPending && act.variables === 'decline'} disabled={act.isPending} onClick={() => act.mutate('decline')}>
          Decline
        </Button>
      )}
    </div>
  );
}

const Info = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex justify-between gap-4 py-2 text-sm">
    <dt className="shrink-0 text-muted">{label}</dt>
    <dd className="min-w-0 text-right break-words">{children || '—'}</dd>
  </div>
);

function MemberPanel({ id, onClose }: { id: number | null; onClose: () => void }) {
  const toast = useToast();
  const client = useQueryClient();
  const { can } = useAuth();
  const canDelete = can('members:delete');
  const { data: m, error } = useQuery({
    queryKey: ['member', id],
    queryFn: () => api<MemberDetail>(`/members/${id}`),
    enabled: id !== null,
    refetchInterval: 6000,
  });
  return (
    <Modal side open={id !== null} onClose={onClose} title="Member details">
      {error && !m && <ErrorBox error={error} />}
      {!m && !error && <Skeleton className="h-80" />}
      {m && (
        <div className="space-y-6">
          <div className="flex items-center gap-4">
            <Avatar name={fullName(m)} id={m.telegram_id} className="size-14 text-lg" />
            <div className="min-w-0">
              <p className="truncate text-lg font-semibold">{fullName(m)}</p>
              {m.username && (
                <a href={`https://t.me/${m.username}`} target="_blank" rel="noreferrer" className="text-sm text-accent hover:underline">
                  @{m.username}
                </a>
              )}
              <div className="mt-1">
                <StatusBadge value={m.reachability} />
              </div>
            </div>
          </div>
          <Link to={`/inbox/${m.telegram_id}`} className="flex items-center justify-center gap-2 rounded-xl border border-line px-4 py-2.5 text-sm font-medium hover:bg-subtle">
            <MessagesSquare className="size-4 text-accent" /> Open chat
          </Link>

          <dl className="divide-y divide-line">
            <Info label="Telegram ID">
              <span className="font-mono select-all">{m.telegram_id}</span>
            </Info>
            <Info label="Language">{m.language_code}</Info>
            <Info label="Telegram Premium">{m.is_premium ? 'Yes' : m.is_premium === false ? 'No' : 'Not shared'}</Info>
            <Info label="Bio">{m.bio}</Info>
            <Info label="Phone">{m.phone ?? 'Not shared'}</Info>
            <Info label="First seen">{dateTime(m.first_seen_at)}</Info>
            <Info label="Pressed Start">{dateTime(m.started_at)}</Info>
          </dl>

          <div>
            <h3 className="mb-2 text-sm font-semibold">Groups</h3>
            {!m.memberships.length && <p className="text-sm text-muted">Not linked to a group.</p>}
            <div className="space-y-2">
              {m.memberships.map((x) => (
                <div key={x.id} className="rounded-xl border border-line p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-sm font-medium">{x.groupTitle}</p>
                    <StatusBadge value={x.status} />
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    {SOURCE_LABELS[x.source] ?? x.source}
                    {x.requestedAt && ` · requested ${dateTime(x.requestedAt)}`}
                    {x.joinedAt && ` · joined ${dateTime(x.joinedAt)}`}
                    {x.leftAt && ` · left ${dateTime(x.leftAt)}`}
                  </p>
                  {(x.inviteLinkName || x.inviteLink) && <p className="mt-1 truncate text-xs text-muted">Link: {x.inviteLinkName || x.inviteLink}</p>}
                  {x.status === 'pending' && (
                    <div className="mt-3">
                      <Decision membership={x} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold">Messages</h3>
            {!m.logs.length && <p className="text-sm text-muted">No messages yet.</p>}
            <ul className="space-y-3 border-l-2 border-line pl-4">
              {m.logs.map((l) => (
                <li key={l.id}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-sm">{l.template_name ?? 'No template'}</span>
                    <StatusBadge value={l.status} />
                  </div>
                  <p className="text-xs text-muted">
                    {dateTime(l.created_at)}
                    {l.detail && ` · ${l.detail}`}
                  </p>
                </li>
              ))}
            </ul>
          </div>

          {canDelete && (
            <ConfirmButton
              size="sm"
              icon={Trash2}
              className="text-rose-600"
              title="Remove this person from the portal?"
              message="This hides their profile, group history, chat messages, and message logs from the portal view. All records stay safely archived in the database, and nothing changes in Telegram."
              confirmLabel="Remove from portal"
              onConfirm={async () => {
                try {
                  await api(`/members/${m.telegram_id}`, { method: 'DELETE' });
                  toast.success('Member removed from portal');
                  onClose();
                  client.invalidateQueries({ queryKey: ['members'] });
                } catch (err) {
                  toast.error(err);
                  throw err;
                }
              }}
            >
              Delete member data
            </ConfirmButton>
          )}
        </div>
      )}
    </Modal>
  );
}

export default function Members() {
  const { canViewMemberDetails } = useAuth();
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const set = (changes: Record<string, string>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (!('page' in changes) && !('open' in changes)) next.delete('page');
        for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
        return next;
      },
      { replace: true },
    );

  const [search, setSearch] = useState(get('search'));
  useEffect(() => {
    if (search === get('search')) return;
    const timer = setTimeout(() => set({ search }), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const filters = { search: get('search'), botId: get('botId'), groupId: get('groupId'), status: get('status'), reachability: get('reachability') };
  const page = Number(get('page')) || 1;
  const members = useQuery({
    queryKey: ['members', filters, page],
    queryFn: () => api<Page<Member>>(`/members${query({ ...filters, page })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 8000,
  });
  const bots = useBots();
  const botList = bots.data ?? [];
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/groups') });
  const openId = canViewMemberDetails && get('open') ? Number(get('open')) : null;
  const filtered = Object.values(filters).some(Boolean);

  const select = (key: string, label: string, options: [string, string][]) => (
    <select className="field sm:w-auto" aria-label={label} value={get(key)} onChange={(e) => set({ [key]: e.target.value })}>
      <option value="">{label}</option>
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );

  return (
    <>
      <PageHeader
        title="Members"
        subtitle={canViewMemberDetails ? 'Everyone your bot has seen' : 'Incoming requests and members in your assigned groups'}
        actions={
          canViewMemberDetails && (
            <a href={apiUrl(`/members/export.csv${query(filters)}`)} download tabIndex={-1}>
              <Button variant="secondary" icon={Download}>
                Export CSV
              </Button>
            </a>
          )
        }
      />
      {!canViewMemberDetails && (
        <p className="card mb-4 px-4 py-3 text-xs text-muted">
          Personal details (Telegram ID, @username, bio, phone, and CSV export) are hidden by Super Admin. Open any conversation in <b>Inbox</b> to chat.
        </p>
      )}
      {(groups.data?.length ?? 0) > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-medium text-muted">Group:</span>
          <button
            type="button"
            onClick={() => set({ groupId: '' })}
            className={cx(
              'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
              !get('groupId') ? 'border-accent bg-accent-soft text-accent' : 'border-line bg-surface text-muted hover:text-ink',
            )}
          >
            All groups
          </button>
          {groups.data!.map((g) => {
            const active = get('groupId') === String(g.chat_id);
            const count = Number(g.joined_count ?? 0) + Number(g.pending_count ?? 0);
            return (
              <button
                key={g.chat_id}
                type="button"
                onClick={() => set({ groupId: active ? '' : String(g.chat_id) })}
                className={cx(
                  'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
                  active ? 'border-accent bg-accent-soft text-accent' : 'border-line bg-surface text-muted hover:text-ink',
                )}
              >
                <span className="max-w-44 truncate">{g.title}</span>
                <Badge tone={active ? 'blue' : 'gray'}>{count}</Badge>
              </button>
            );
          })}
        </div>
      )}
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <div className="relative w-full sm:min-w-52 sm:flex-1">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <input
            className="field pl-9"
            placeholder={canViewMemberDetails ? 'Search name, username or Telegram ID' : 'Search by first name'}
            aria-label="Search members"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {botList.length > 1 &&
          select(
            'botId',
            'All bots',
            botList.map((b) => [String(b.id), b.username ? `${b.name} (@${b.username})` : b.name]),
          )}
        {select('groupId', 'All groups', (groups.data ?? []).map((g) => [String(g.chat_id), g.title]))}
        {select('status', 'Any status', [['pending', 'Pending'], ['joined', 'Joined'], ['declined', 'Declined'], ['left', 'Left'], ['removed', 'Removed'], ['closed', 'Closed']])}
        {select('reachability', 'Any reachability', [['reachable', 'Reachable'], ['not_started', 'Not started'], ['blocked', 'Blocked']])}
      </div>

      {members.error && !members.data && <ErrorBox error={members.error} onRetry={() => members.refetch()} />}
      {members.isPending && (
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
      )}
      {members.data?.total === 0 && (
        <EmptyState
          icon={Users}
          title={filtered ? 'No matching members' : 'No members yet'}
          text={filtered ? 'Try a different search or filter.' : 'People appear here when they ask to join your group or message your bot.'}
          action={filtered && <Button variant="secondary" onClick={() => (setSearch(''), setParams({}, { replace: true }))}>Clear filters</Button>}
        />
      )}
      {Boolean(members.data?.total) && (
        <div className="card overflow-hidden">
          <ul className="divide-y divide-line">
            {members.data!.items.map((m, i) => {
              const latest = m.memberships[0];
              const waiting = m.memberships.find((x) => x.status === 'pending');
              return (
                <motion.li
                  key={m.telegram_id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(i, 12) * 0.025 }}
                  className={`flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 transition-colors ${canViewMemberDetails ? 'cursor-pointer hover:bg-subtle/70' : ''}`}
                  onClick={() => canViewMemberDetails && set({ open: String(m.telegram_id) })}
                >
                  <Avatar name={fullName(m)} id={m.telegram_id} />
                  <div className="min-w-0 flex-1 text-left">
                    <span className="block truncate text-sm font-medium">{fullName(m)}</span>
                    {canViewMemberDetails ? (
                      <span className="block truncate text-xs text-muted">
                        {m.username ? `@${m.username} · ` : ''}ID {m.telegram_id}
                      </span>
                    ) : (
                      <Link
                        to={`/inbox/${m.telegram_id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
                      >
                        <MessagesSquare className="size-3" /> Open chat
                      </Link>
                    )}
                  </div>
                  <div className="hidden w-48 min-w-0 md:block">
                    <p className="truncate text-sm">{latest?.groupTitle ?? 'No group'}</p>
                    <p className="text-xs text-muted">
                      {m.memberships.length > 1 ? `+${m.memberships.length - 1} more · ` : ''}seen {timeAgo(m.first_seen_at)}
                    </p>
                  </div>
                  <span className="flex justify-end sm:w-24 sm:justify-start">
                    {latest && <StatusBadge value={(waiting ?? latest).status} />}
                  </span>
                  <span className="hidden w-28 sm:flex">
                    <StatusBadge value={m.reachability} />
                  </span>
                  {/* On wide screens the column is always reserved so rows stay aligned. */}
                  <div className={waiting ? 'w-full pl-14 xl:w-52 xl:pl-0' : 'hidden xl:block xl:w-52'}>
                    {waiting && <Decision membership={waiting} />}
                  </div>
                </motion.li>
              );
            })}
          </ul>
          <Pagination page={page} pageSize={members.data!.pageSize} total={members.data!.total} onChange={(p) => set({ page: String(p) })} />
        </div>
      )}
      <MemberPanel id={openId} onClose={() => set({ open: '' })} />
    </>
  );
}
