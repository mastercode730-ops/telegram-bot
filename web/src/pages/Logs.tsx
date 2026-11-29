import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bot, ScrollText } from 'lucide-react';
import { motion } from 'motion/react';
import { Link, useSearchParams } from 'react-router-dom';
import { useBots } from '../components/Layout';
import { Avatar, Badge, cx, EmptyState, ErrorBox, PageHeader, Pagination, Skeleton, StatusBadge } from '../components/ui';
import { api, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, fullName } from '../lib/format';
import type { Log, Page } from '../lib/types';

const TABS = [
  ['', 'All'],
  ['sent', 'Sent'],
  ['failed', 'Failed'],
  ['skipped', 'Skipped'],
] as const;
const KINDS = { welcome: 'Welcome', start_reply: 'Follow-up', test: 'Test', scheduled: 'Scheduled' };

export default function Logs() {
  const { canViewMemberDetails } = useAuth();
  const bots = useBots();
  const botList = bots.data ?? [];
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const kind = params.get('kind') ?? '';
  const botId = params.get('botId') ?? '';
  const page = Number(params.get('page')) || 1;
  const set = (next: Record<string, string>) => {
    const all = { status, kind, botId, ...next };
    if (!('page' in next)) delete (all as Record<string, string>).page;
    setParams(Object.fromEntries(Object.entries(all).filter(([, v]) => v)), { replace: true });
  };
  const logs = useQuery({
    queryKey: ['logs', status, kind, botId, page],
    queryFn: () => api<Page<Log>>(`/logs${query({ status, kind, botId: botId || undefined, page })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 6000,
  });

  return (
    <>
      <PageHeader title="Message logs" subtitle="Every message your bots tried to send, and why any failed" />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-xl bg-subtle p-1">
          {TABS.map(([value, label]) => (
            <button key={label} onClick={() => set({ status: value })} aria-pressed={status === value} className={cx('relative rounded-lg px-3.5 py-1.5 text-sm font-medium', status === value ? 'text-ink' : 'text-muted hover:text-ink')}>
              {status === value && <motion.span layoutId="log-tab" className="absolute inset-0 rounded-lg bg-surface shadow-sm" />}
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {botList.length > 1 && (
            <select className="field w-auto" aria-label="Filter logs by bot" value={botId} onChange={(e) => set({ botId: e.target.value })}>
              <option value="">All bots</option>
              {botList.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {b.username ? ` (@${b.username})` : ''}
                </option>
              ))}
            </select>
          )}
          <select className="field w-auto" aria-label="Message type" value={kind} onChange={(e) => set({ kind: e.target.value })}>
            <option value="">All types</option>
            {Object.entries(KINDS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
      </div>

      {logs.error && !logs.data && <ErrorBox error={logs.error} onRetry={() => logs.refetch()} />}
      {logs.isPending && <Skeleton className="h-80" />}
      {logs.data?.total === 0 && <EmptyState icon={ScrollText} title="No messages here" text="Messages appear here after a bot sends, skips or fails to send them." />}
      {Boolean(logs.data?.total) && (
        <div className="card overflow-hidden">
          <ul className="divide-y divide-line">
            {logs.data!.items.map((l) => (
              <li key={l.id} className="flex items-start gap-3 px-4 py-3">
                <Avatar name={fullName(l)} id={l.telegram_id} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={
                        canViewMemberDetails
                          ? `/members?open=${l.telegram_id}`
                          : `/inbox/${l.telegram_id}${l.bot_id ? `?botId=${l.bot_id}` : ''}`
                      }
                      className="truncate text-sm font-medium hover:text-accent"
                    >
                      {fullName(l)}
                    </Link>
                    <Badge tone="blue">{KINDS[l.kind]}</Badge>
                    {botList.length > 1 && (l.bot_username || l.bot_name) && (
                      <Badge tone="gray">
                        <Bot className="size-3" />
                        {l.bot_username ? `@${l.bot_username}` : l.bot_name}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted">
                    {[l.template_name ?? 'No template', l.group_title].filter(Boolean).join(' · ')}
                  </p>
                  {l.detail && <p className={cx('mt-1 text-xs break-words', l.status === 'failed' ? 'text-rose-600 dark:text-rose-300' : 'text-muted')}>{l.detail}</p>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <StatusBadge value={l.status} />
                  <time className="text-right text-xs text-muted">{dateTime(l.created_at)}</time>
                </div>
              </li>
            ))}
          </ul>
          <Pagination page={page} pageSize={logs.data!.pageSize} total={logs.data!.total} onChange={(p) => set({ page: String(p) })} />
        </div>
      )}
    </>
  );
}
