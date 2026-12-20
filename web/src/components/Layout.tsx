import { useQuery } from '@tanstack/react-query';
import {
  Bot,
  CalendarClock,
  History,
  Inbox,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  MessageSquareText,
  Moon,
  ScrollText,
  Send,
  Settings,
  ShieldCheck,
  Sun,
  Users,
  UsersRound,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useOutlet } from 'react-router-dom';
import { api } from '../lib/api';
import { ROLE_LABELS, useAuth } from '../lib/auth';
import type { BotAccount, Permission, Status } from '../lib/types';
import { Badge, cx } from './ui';

const NAV: { to: string; label: string; icon: typeof LayoutDashboard; permission?: Permission; requiresTelegramMenu?: boolean }[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, permission: 'data:read' },
  { to: '/inbox', label: 'Inbox', icon: Inbox, permission: 'chat:access' },
  { to: '/telegram', label: 'Telegram', icon: Send, requiresTelegramMenu: true },
  { to: '/groups', label: 'Groups', icon: UsersRound, permission: 'data:read' },
  { to: '/templates', label: 'Templates', icon: MessageSquareText, permission: 'templates:read' },
  { to: '/broadcasts', label: 'Broadcast', icon: Megaphone, permission: 'broadcasts:read' },
  { to: '/schedules', label: 'Schedules', icon: CalendarClock, permission: 'schedules:read' },
  { to: '/members', label: 'Members', icon: Users, permission: 'data:read' },
  { to: '/logs', label: 'Message logs', icon: ScrollText, permission: 'data:read' },
  { to: '/bots', label: 'Bots', icon: Bot, permission: 'bots:manage' },
  { to: '/users', label: 'Users & Roles', icon: ShieldCheck, permission: 'users:manage' },
  { to: '/audit-logs', label: 'Audit logs', icon: History, permission: 'audit:read' },
  { to: '/settings', label: 'Settings', icon: Settings, permission: 'settings:manage' },
];

export function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const toggle = () => {
    document.documentElement.classList.toggle('dark', !dark);
    try {
      localStorage.setItem('theme', dark ? 'light' : 'dark');
    } catch {
      // Storage can be unavailable; the theme then lasts for this visit only.
    }
    setDark(!dark);
  };
  return { dark, toggle };
}

export const useStatus = () => {
  const { isSuperAdmin } = useAuth();
  return useQuery({
    queryKey: ['status'],
    queryFn: () => api<Status>('/status'),
    refetchInterval: 10_000,
    enabled: isSuperAdmin,
  });
};

export const useBots = () => {
  const { isSuperAdmin } = useAuth();
  return useQuery({
    queryKey: ['bots'],
    queryFn: () => api<BotAccount[]>('/bots'),
    refetchInterval: 10_000,
    enabled: isSuperAdmin,
  });
};

export const useUnread = () =>
  useQuery({
    queryKey: ['unread'],
    queryFn: () => api<{ messages: number; chats: number }>('/chats/unread'),
    refetchInterval: 5000,
  });

export function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="grid size-8 place-items-center rounded-xl bg-linear-to-br from-blue-500 to-indigo-600 text-white shadow-md shadow-blue-600/30">
        <Send className="size-4" />
      </span>
      <span className="text-[15px] font-semibold tracking-tight">Welcome Bot</span>
    </div>
  );
}

function BotChip({ onNavigate }: { onNavigate?: () => void }) {
  const { data } = useStatus();
  const { can } = useAuth();
  const online = data?.connected;
  const summary = data?.botsSummary;
  const multi = (summary?.total ?? 0) > 1;
  const label = !data
    ? 'Checking bots…'
    : multi
      ? `${summary!.online} / ${summary!.total} bots online`
      : online
        ? `@${data.bot?.username}`
        : summary?.total === 0
          ? 'No bots added'
          : 'Bot offline';

  const inner = (
    <div
      className={cx(
        'flex items-center gap-2.5 rounded-xl bg-subtle/80 px-3 py-2 transition-colors',
        can('bots:manage') && 'hover:bg-subtle',
      )}
      title={online ? label : (data?.error ?? 'Bot offline')}
    >
      <span className="relative flex size-2 shrink-0">
        {online && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />}
        <span className={cx('relative inline-flex size-2 rounded-full', !data ? 'bg-slate-400' : online ? 'bg-emerald-500' : 'bg-rose-500')} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium leading-tight">{label}</p>
        {!online && data?.error && <p className="truncate text-[11px] text-muted">{data.error}</p>}
      </div>
    </div>
  );

  if (can('bots:manage')) {
    return (
      <Link to="/bots" onClick={onNavigate} className="block">
        {inner}
      </Link>
    );
  }
  return inner;
}

function Sidebar({ onNavigate, onLogout, id }: { onNavigate?: () => void; onLogout: () => void; id: string }) {
  const { dark, toggle } = useTheme();
  const { user, isSuperAdmin, can } = useAuth();
  const unread = Number(useUnread().data?.messages ?? 0);
  const items = NAV.filter((item) => {
    if (item.requiresTelegramMenu) return Boolean(user.hasTelegramMenu);
    return !item.permission || can(item.permission);
  });
  const row = 'flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-[13px] font-medium transition-colors';
  return (
    <div className="flex h-full flex-col gap-2.5 p-3">
      <div className="px-2 pt-1 pb-0.5">
        <Logo />
      </div>
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
        {items.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === '/'} onClick={onNavigate} className="relative block rounded-xl">
            {({ isActive }) => (
              <>
                {isActive && (
                  <motion.span layoutId={`nav-${id}`} className="absolute inset-0 rounded-xl bg-accent-soft" transition={{ type: 'spring', stiffness: 450, damping: 38 }} />
                )}
                <span className={cx(row, 'relative', isActive ? 'text-accent' : 'text-muted hover:text-ink')}>
                  <Icon className="size-4 shrink-0" />
                  <span className="truncate">{label}</span>
                  {to === '/inbox' && unread > 0 && (
                    <span aria-label={`${unread} unread`} className="ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1.5 text-[11px] font-semibold text-white">
                      {unread > 99 ? '99+' : unread}
                    </span>
                  )}
                </span>
              </>
            )}
          </NavLink>
        ))}
      </nav>
      <div className="space-y-2 border-t border-line pt-2.5">
        {isSuperAdmin && <BotChip onNavigate={onNavigate} />}
        <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-2.5 py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold leading-tight">{user.username}</p>
            <div className="mt-1">
              <Badge tone={isSuperAdmin ? 'blue' : user.role === 'manager' ? 'green' : 'gray'}>{ROLE_LABELS[user.role]}</Badge>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={toggle}
              title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-label={dark ? 'Light mode' : 'Dark mode'}
              className="rounded-lg p-1.5 text-muted transition-colors hover:bg-subtle hover:text-ink"
            >
              {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </button>
            <button
              type="button"
              onClick={onLogout}
              title="Sign out"
              aria-label="Sign out"
              className="rounded-lg p-1.5 text-muted transition-colors hover:bg-rose-500/10 hover:text-rose-500"
            >
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Layout({ onLogout }: { onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const hasUnread = Number(useUnread().data?.messages ?? 0) > 0;
  const location = useLocation();
  const outlet = useOutlet();
  const section = location.pathname.split('/')[1];
  const fullBleed = section === 'inbox' || section === 'telegram';
  useEffect(() => {
    // Braces matter: newer browsers return a Promise here, which React would treat as a cleanup function.
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <div className="min-h-screen">
      <aside className="fixed inset-y-0 left-0 hidden w-60 border-r border-line bg-surface lg:block">
        <Sidebar id="desktop" onLogout={onLogout} />
      </aside>

      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-surface/90 px-4 py-3 backdrop-blur lg:hidden">
        <Logo />
        <button onClick={() => setOpen(true)} aria-label="Open menu" className="relative rounded-lg p-2 hover:bg-subtle">
          <Menu className="size-5" />
          {hasUnread && <span className="absolute top-1 right-1 size-2.5 rounded-full bg-accent" />}
        </button>
      </header>
      <AnimatePresence>
        {open && (
          <div className="fixed inset-0 z-40 lg:hidden">
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 bg-slate-950/50" onClick={() => setOpen(false)} />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', stiffness: 400, damping: 40 }}
              className="relative h-full w-68 max-w-[85vw] bg-surface shadow-2xl"
            >
              <Sidebar id="mobile" onLogout={onLogout} onNavigate={() => setOpen(false)} />
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      <main className="lg:pl-60">
        {fullBleed ? (
          <motion.div
            key={section}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="h-[calc(100dvh-3.55rem)] lg:h-dvh"
          >
            {outlet}
          </motion.div>
        ) : (
          <motion.div
            key={section}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: 'easeOut' }}
            className="mx-auto max-w-6xl p-4 sm:p-6 lg:p-8"
          >
            {outlet}
          </motion.div>
        )}
      </main>
    </div>
  );
}
