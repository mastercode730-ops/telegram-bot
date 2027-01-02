import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarClock, Check, CircleAlert, Clock, Inbox, Megaphone, MessageCircleCheck, MessageSquareText, Send, UserPlus, Users, UsersRound, type LucideIcon } from 'lucide-react';
import { animate, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ActivityChart } from '../components/ActivityChart';
import { useBots, useStatus, useUiMode } from '../components/Layout';
import { Avatar, cx, ErrorBox, PageHeader, Skeleton, StatusBadge } from '../components/ui';
import { api, query } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fullName, timeAgo } from '../lib/format';
import type { Dashboard as Data } from '../lib/types';

function CountUp({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const from = useRef(0);
  useEffect(() => {
    const controls = animate(from.current, value, {
      duration: 0.9,
      ease: 'easeOut',
      onUpdate: (v) => {
        from.current = v;
        if (ref.current) ref.current.textContent = Math.round(v).toLocaleString();
      },
    });
    return () => controls.stop();
  }, [value]);
  return <span ref={ref}>0</span>;
}

function Stat({ label, value, note, icon: Icon, tint, to, index }: {
  label: string;
  value: number;
  note: string;
  icon: LucideIcon;
  tint: string;
  to: string;
  index: number;
}) {
  return (
    <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: index * 0.06 }} whileHover={{ y: -4 }}>
      <Link to={to} className="card block h-full p-5 transition-shadow hover:shadow-lg">
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted">{label}</p>
          <span className={cx('grid size-9 place-items-center rounded-xl', tint)}>
            <Icon className="size-4.5" />
          </span>
        </div>
        <p className="mt-2 text-3xl font-semibold tracking-tight">
          <CountUp value={value} />
        </p>
        <p className="mt-1 text-xs text-muted">{note}</p>
      </Link>
    </motion.div>
  );
}

function SetupGuide({ data, connected }: { data: Data; connected: boolean }) {
  const t = data.totals;
  const steps = [
    { done: connected, title: 'Connect your bot', text: 'Add a Telegram bot token from @BotFather in Bots.', to: '/bots' },
    { done: t.groups > 0, title: 'Add a group', text: 'Make the bot an admin of your group.', to: '/groups' },
    { done: t.templates > 0, title: 'Create a welcome template', text: 'Write your message and add an image.', to: '/templates/new' },
    { done: t.groups_with_template > 0, title: 'Assign the template', text: 'Pick the template for your group.', to: '/groups' },
    { done: t.requests > 0, title: 'Get your first join request', text: 'Turn on join approval, then try it with a second account.', to: '/groups' },
  ];
  const done = steps.filter((s) => s.done).length;
  if (done === steps.length) return null;
  const next = steps.findIndex((s) => !s.done);
  return (
    <section className="card mb-6 overflow-hidden">
      <div className="p-5 pb-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Get started</h2>
          <span className="text-xs text-muted">
            {done} of {steps.length} done
          </span>
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-subtle">
          <motion.div className="h-full rounded-full bg-linear-to-r from-blue-500 to-indigo-500" initial={{ width: 0 }} animate={{ width: `${(done / steps.length) * 100}%` }} transition={{ duration: 0.8 }} />
        </div>
      </div>
      <ol>
        {steps.map((s, i) => (
          <li key={s.title} className="border-t border-line">
            <Link to={s.to} className={cx('group flex items-center gap-3 px-5 py-3 hover:bg-subtle', i === next && 'bg-accent-soft/50')}>
              <span className={cx('grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold', s.done ? 'bg-emerald-500 text-white' : 'border border-line text-muted')}>
                {s.done ? <Check className="size-3.5" /> : i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cx('block text-sm font-medium', s.done && 'text-muted line-through')}>{s.title}</span>
                {i === next && <span className="block text-xs text-muted">{s.text}</span>}
              </span>
              <ArrowRight className="size-4 text-muted transition-transform group-hover:translate-x-1" />
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function Dashboard() {
  const status = useStatus();
  const bots = useBots();
  const botList = bots.data ?? [];
  const [botFilter, setBotFilter] = useState('');
  const { user, isSuperAdmin, canViewMemberDetails, can } = useAuth();
  const { isTelegramUi } = useUiMode();
  const { data, error, refetch } = useQuery({
    queryKey: ['dashboard', botFilter],
    queryFn: () =>
      api<Data>(
        `/dashboard${query({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone, botId: botFilter || undefined })}`,
      ),
    refetchInterval: 8000,
  });

  const botSuffix = botFilter ? `&botId=${botFilter}` : '';
  const botQuery = botFilter ? `?botId=${botFilter}` : '';

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle="See who is joining and whether your welcome messages arrive"
        actions={
          botList.length > 1 && (
            <select
              className="field w-auto"
              aria-label="Filter dashboard by bot"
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
          )
        }
      />
      {error && !data && <ErrorBox error={error} onRetry={() => refetch()} />}
      {!data ? (
        !error && (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-32" />
            ))}
            <Skeleton className="h-80 sm:col-span-2 xl:col-span-4" />
          </div>
        )
      ) : (
        <>
          {isTelegramUi && (
            <section className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  to: '/inbox',
                  title: 'Open Inbox',
                  desc: 'Chat directly with members',
                  icon: Inbox,
                  bg: 'from-[#37AEE2] to-[#1E96C8]',
                  show: can('chat:access'),
                },
                {
                  to: '/groups',
                  title: 'My Groups',
                  desc: `${data.totals.groups} connected group${data.totals.groups === 1 ? '' : 's'}`,
                  icon: UsersRound,
                  bg: 'from-emerald-500 to-teal-600',
                  show: can('data:read'),
                },
                {
                  to: '/broadcasts',
                  title: 'Send Broadcast',
                  desc: 'Post to multiple groups at once',
                  icon: Megaphone,
                  bg: 'from-violet-500 to-indigo-600',
                  show: can('broadcasts:read'),
                },
                {
                  to: user.hasTelegramMenu ? '/telegram' : can('schedules:read') ? '/schedules' : '/templates',
                  title: user.hasTelegramMenu ? 'Personal Telegram' : can('schedules:read') ? 'Schedules' : 'Templates',
                  desc: user.hasTelegramMenu
                    ? 'Direct Telegram chats & calls'
                    : can('schedules:read')
                      ? 'Auto-send messages on time'
                      : 'Ready-made welcome messages',
                  icon: user.hasTelegramMenu ? Send : can('schedules:read') ? CalendarClock : MessageSquareText,
                  bg: 'from-amber-500 to-orange-500',
                  show: user.hasTelegramMenu || can('schedules:read') || can('templates:read'),
                },
              ]
                .filter((a) => a.show)
                .map((a) => {
                  const Icon = a.icon;
                  return (
                    <Link
                      key={a.to}
                      to={a.to}
                      className="card group flex items-center gap-3.5 p-4 transition-all hover:-translate-y-0.5 hover:border-accent/40 hover:shadow-md"
                    >
                      <span className={cx('grid size-11 shrink-0 place-items-center rounded-2xl bg-linear-to-br text-white shadow-sm', a.bg)}>
                        <Icon className="size-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-ink group-hover:text-accent">{a.title}</span>
                        <span className="block truncate text-xs text-muted">{a.desc}</span>
                      </span>
                      <ArrowRight className="size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-accent" />
                    </Link>
                  );
                })}
            </section>
          )}
          {isSuperAdmin && <SetupGuide data={data} connected={Boolean(status.data?.connected)} />}
          <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat index={0} to={`/members${botQuery}`} label="Members" value={data.totals.members} note={`${data.totals.reachable} reachable for follow-ups`} icon={Users} tint="bg-blue-500/12 text-blue-600 dark:text-blue-300" />
            <Stat index={1} to={`/members?status=pending${botSuffix}`} label="Join requests" value={data.totals.requests} note={`${data.totals.pending} pending now`} icon={UserPlus} tint="bg-violet-500/12 text-violet-600 dark:text-violet-300" />
            <Stat index={2} to={`/logs?status=sent${botSuffix}`} label="Messages sent" value={data.totals.sent} note="Welcome, follow-up and test messages" icon={MessageCircleCheck} tint="bg-emerald-500/12 text-emerald-600 dark:text-emerald-300" />
            <Stat index={3} to={`/logs?status=failed${botSuffix}`} label="Failed messages" value={data.totals.failed} note={data.totals.failed ? 'Open the logs to see why' : 'Nothing has failed'} icon={CircleAlert} tint="bg-rose-500/12 text-rose-600 dark:text-rose-300" />
          </div>
          <div className="grid gap-6 xl:grid-cols-3">
            <div className="min-w-0 xl:col-span-2">
              <ActivityChart data={data.series} />
            </div>
            <section className="card min-w-0 overflow-hidden p-4 sm:p-5">
              <h2 className="mb-3 font-semibold">Recent activity</h2>
              {!data.recent.length && (
                <p className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted">
                  <Clock className="size-6" />
                  New members will appear here.
                </p>
              )}
              <ul className="space-y-1">
                {data.recent.map((r, i) => (
                  <motion.li key={r.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}>
                    <Link
                      to={canViewMemberDetails ? `/members?open=${r.telegram_id}` : `/inbox/${r.telegram_id}`}
                      className="flex min-w-0 items-center gap-2.5 rounded-xl px-2 py-2 hover:bg-subtle sm:gap-3"
                    >
                      <Avatar name={fullName(r)} id={r.telegram_id} className="size-9 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{fullName(r)}</span>
                        <span className="block truncate text-xs text-muted">
                          {r.group_title} · {timeAgo(r.updated_at)}
                        </span>
                      </span>
                      <span className="shrink-0">
                        <StatusBadge value={r.status} />
                      </span>
                    </Link>
                  </motion.li>
                ))}
              </ul>
            </section>
          </div>
        </>
      )}
    </>
  );
}
