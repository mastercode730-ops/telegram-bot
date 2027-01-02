import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  Bot,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Download,
  History,
  KeyRound,
  Megaphone,
  MessagesSquare,
  MessageSquareText,
  Search,
  Send,
  ShieldCheck,
  Users,
  UsersRound,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, cx, EmptyState, ErrorBox, PageHeader, Pagination, Skeleton } from '../components/ui';
import { api, apiUrl, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, timeAgo } from '../lib/format';
import type { AuditCategory, AuditLog, AuditLogPage } from '../lib/types';

const CATEGORIES: { value: AuditCategory; label: string; icon: typeof History; tint: string }[] = [
  { value: 'auth', label: 'Auth', icon: KeyRound, tint: 'bg-sky-500/12 text-sky-600 dark:text-sky-300' },
  { value: 'bots', label: 'Bots', icon: Bot, tint: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300' },
  { value: 'groups', label: 'Groups', icon: UsersRound, tint: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300' },
  { value: 'templates', label: 'Templates', icon: MessageSquareText, tint: 'bg-violet-500/12 text-violet-600 dark:text-violet-300' },
  { value: 'members', label: 'Members', icon: Users, tint: 'bg-amber-500/12 text-amber-600 dark:text-amber-300' },
  { value: 'chats', label: 'Inbox', icon: MessagesSquare, tint: 'bg-blue-500/12 text-blue-600 dark:text-blue-300' },
  { value: 'schedules', label: 'Schedules', icon: CalendarClock, tint: 'bg-teal-500/12 text-teal-600 dark:text-teal-300' },
  { value: 'broadcasts', label: 'Broadcasts', icon: Megaphone, tint: 'bg-orange-500/12 text-orange-600 dark:text-orange-300' },
  { value: 'users', label: 'Users & Roles', icon: ShieldCheck, tint: 'bg-rose-500/12 text-rose-600 dark:text-rose-300' },
  { value: 'telegram', label: 'Telegram', icon: Send, tint: 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-300' },
];

const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.value, c])) as Record<AuditCategory, (typeof CATEGORIES)[number]>;

function actionTone(action: string): 'red' | 'amber' | 'green' | 'blue' | 'gray' {
  if (action.includes('failed') || action.includes('deleted') || action.includes('declined') || action.includes('left')) return 'red';
  if (action.includes('cancelled') || action.includes('password')) return 'amber';
  if (action.includes('created') || action.includes('added') || action.includes('approved') || action === 'auth.login') return 'green';
  if (action.includes('updated') || action.includes('replied') || action.includes('sent') || action.includes('exported')) return 'blue';
  return 'gray';
}

function AuditRow({ item }: { item: AuditLog }) {
  const [expanded, setExpanded] = useState(false);
  const cat = CATEGORY_MAP[item.category] ?? { label: item.category, icon: History, tint: 'bg-subtle text-muted' };
  const Icon = cat.icon;
  const hasMeta = Object.keys(item.meta ?? {}).length > 0 || Boolean(item.user_agent) || Boolean(item.target_id);

  return (
    <li className="px-4 py-3.5 transition-colors hover:bg-subtle/40">
      <div className="flex items-start gap-3">
        <span className={cx('mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl', cat.tint)}>
          <Icon className="size-4.5" />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-ink">{item.actor_username}</span>
            <Badge tone={item.actor_role === 'super_admin' ? 'blue' : item.actor_role === 'manager' ? 'green' : 'gray'}>
              {item.actor_role === 'super_admin' ? 'Super Admin' : item.actor_role === 'manager' ? 'Manager' : 'Admin'}
            </Badge>
            <Badge tone={actionTone(item.action)}>{item.action}</Badge>
            <span className="rounded-md bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-muted">{cat.label}</span>
          </div>

          <p className="mt-1 text-sm text-ink break-words">{item.summary}</p>

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span title={dateTime(item.created_at)}>
              {dateTime(item.created_at)} ({timeAgo(item.created_at)})
            </span>
            {item.target_label && (
              <span className="truncate">
                Target: <b className="font-medium text-ink">{item.target_label}</b>
              </span>
            )}
            {item.ip_address && <span className="font-mono text-[11px]">IP {item.ip_address}</span>}
          </div>

          {expanded && hasMeta && (
            <div className="mt-2.5 space-y-2 rounded-xl border border-line bg-subtle/60 p-3 text-xs">
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
                <span>
                  Log ID: <code className="text-ink">#{item.id}</code>
                </span>
                {item.target_type && (
                  <span>
                    Target type: <code className="text-ink">{item.target_type}</code>
                  </span>
                )}
                {item.target_id && (
                  <span>
                    Target ID: <code className="text-ink">{item.target_id}</code>
                  </span>
                )}
              </div>
              {Object.keys(item.meta ?? {}).length > 0 && (
                <pre className="overflow-x-auto rounded-lg bg-surface p-2.5 font-mono text-[11px] leading-relaxed text-ink">
                  {JSON.stringify(item.meta, null, 2)}
                </pre>
              )}
              {item.user_agent && (
                <p className="break-all text-[11px] text-muted">
                  <span className="font-medium text-ink">Browser / Agent:</span> {item.user_agent}
                </p>
              )}
            </div>
          )}
        </div>

        {hasMeta && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? 'Hide details' : 'Show details'}
            className="shrink-0 rounded-lg p-1.5 text-muted hover:bg-subtle hover:text-ink"
          >
            {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
        )}
      </div>
    </li>
  );
}

export default function AuditLogs() {
  const { isSuperAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const set = (changes: Record<string, string>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (!('page' in changes)) next.delete('page');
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

  const filters = {
    search: get('search'),
    category: get('category'),
    actor: get('actor'),
    role: get('role'),
    from: get('from'),
    to: get('to'),
  };
  const page = Number(get('page')) || 1;
  const filtered = Object.values(filters).some(Boolean);

  const logs = useQuery({
    queryKey: ['audit-logs', filters, page],
    queryFn: () => api<AuditLogPage>(`/audit-logs${query({ ...filters, page })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 8000,
  });

  const actors = logs.data?.actors ?? [];

  return (
    <>
      <PageHeader
        title="Audit logs"
        subtitle="Complete activity trail of every action performed by Admins and Super Admins"
        actions={
          <div className="flex items-center gap-2">
            {logs.data && <Badge tone="blue">{logs.data.total.toLocaleString()} events</Badge>}
            <a href={apiUrl(`/audit-logs/export.csv${query(filters)}`)} download tabIndex={-1}>
              <Button variant="secondary" icon={Download}>
                Export CSV
              </Button>
            </a>
          </div>
        }
      />

      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative w-full sm:min-w-52 sm:flex-1">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <input
            className="field pr-8 pl-9"
            placeholder="Search user, action, target, summary, or IP"
            aria-label="Search audit logs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                set({ search: '' });
              }}
              aria-label="Clear search"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-muted hover:text-ink"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <select className="field sm:w-auto" aria-label="Category" value={get('category')} onChange={(e) => set({ category: e.target.value })}>
          <option value="">All categories</option>
          {CATEGORIES.filter((c) => isSuperAdmin || (c.value !== 'telegram' && c.value !== 'bots')).map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>

        <select className="field sm:w-auto" aria-label="User" value={get('actor')} onChange={(e) => set({ actor: e.target.value })}>
          <option value="">All users</option>
          {actors.map((a) => (
            <option key={a.username} value={a.username}>
              {a.username} ({a.role === 'super_admin' ? 'Super Admin' : a.role === 'manager' ? 'Manager' : 'Admin'})
            </option>
          ))}
        </select>

        <select className="field sm:w-auto" aria-label="Role" value={get('role')} onChange={(e) => set({ role: e.target.value })}>
          <option value="">All roles</option>
          <option value="super_admin">Super Admin</option>
          <option value="manager">Manager</option>
          <option value="admin">Admin</option>
        </select>

        <input
          type="date"
          className="field sm:w-auto"
          aria-label="From date"
          title="From date"
          value={get('from')}
          onChange={(e) => set({ from: e.target.value })}
        />
        <input
          type="date"
          className="field sm:w-auto"
          aria-label="To date"
          title="To date"
          value={get('to')}
          onChange={(e) => set({ to: e.target.value })}
        />

        {filtered && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch('');
              setParams({}, { replace: true });
            }}
          >
            Clear
          </Button>
        )}
      </div>

      {logs.error && !logs.data && <ErrorBox error={logs.error} onRetry={() => logs.refetch()} />}
      {logs.isPending && (
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      )}
      {logs.data?.total === 0 && (
        <EmptyState
          icon={History}
          title={filtered ? 'No matching audit events' : 'No audit events recorded yet'}
          text={
            filtered
              ? 'Try clearing or widening your filters.'
              : 'Every login, reply, approval, template edit, schedule, bot change, and user update will appear here automatically.'
          }
          action={
            filtered && (
              <Button
                variant="secondary"
                onClick={() => {
                  setSearch('');
                  setParams({}, { replace: true });
                }}
              >
                Clear filters
              </Button>
            )
          }
        />
      )}

      {Boolean(logs.data?.total) && (
        <div className="card overflow-hidden">
          <ul className="divide-y divide-line">
            {logs.data!.items.map((item) => (
              <AuditRow key={item.id} item={item} />
            ))}
          </ul>
          <Pagination
            page={page}
            pageSize={logs.data!.pageSize}
            total={logs.data!.total}
            onChange={(p) => set({ page: String(p) })}
          />
        </div>
      )}
    </>
  );
}
