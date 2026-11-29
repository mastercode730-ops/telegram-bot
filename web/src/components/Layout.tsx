import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Inbox, LayoutDashboard, LogOut, Menu, MessageSquareText, Moon, ScrollText, Send, Settings, ShieldCheck, Sun, Users, UsersRound } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { NavLink, useLocation, useOutlet } from 'react-router-dom';
import { api } from '../lib/api';
import { ROLE_LABELS, useAuth } from '../lib/auth';
import type { Permission, Status } from '../lib/types';
import { Badge, cx } from './ui';

const NAV: { to: string; label: string; icon: typeof LayoutDashboard; permission?: Permission }[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, permission: 'data:read' },
  { to: '/inbox', label: 'Inbox', icon: Inbox, permission: 'chat:access' },
  { to: '/groups', label: 'Groups', icon: UsersRound, permission: 'data:read' },
  { to: '/templates', label: 'Templates', icon: MessageSquareText, permission: 'templates:read' },
  { to: '/schedules', label: 'Schedules', icon: CalendarClock, permission: 'schedules:read' },
  { to: '/members', label: 'Members', icon: Users, permission: 'data:read' },
  { to: '/logs', label: 'Message logs', icon: ScrollText, permission: 'data:read' },
  { to: '/users', label: 'Users & Roles', icon: ShieldCheck, permission: 'users:manage' },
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

export const useStatus = () => useQuery({ queryKey: ['status'], queryFn: () => api<Status>('/status'), refetchInterval: 10_000 });

export const useUnread = () =>
  useQuery({
    queryKey: ['unread'],
    queryFn: () => api<{ messages: number; chats: number }>('/chats/unread'),
    refetchInterval: 5000,
  });

export function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="grid size-9 place-items-center rounded-xl bg-linear-to-br from-blue-500 to-indigo-600 text-white shadow-md shadow-blue-600/30">
        <Send className="size-4.5" />
      </span>
      <span className="font-semibold tracking-tight">Welcome Bot</span>
    </div>
  );
}

function BotChip() {
  const { data } = useStatus();
  const online = data?.connected;
  return (
    <div className="rounded-xl bg-subtle p-3">
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className="relative flex size-2.5">
          {online && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />}
          <span className={cx('relative inline-flex size-2.5 rounded-full', !data ? 'bg-slate-400' : online ? 'bg-emerald-500' : 'bg-rose-500')} />
        </span>
        {!data ? 'Checking bot…' : online ? 'Bot online' : 'Bot offline'}
      </div>
      <p className="mt-1 truncate text-xs text-muted">
        {online ? `@${data.bot?.username}` : (data?.error ?? '')}
      </p>
    </div>
  );
}

function Sidebar({ onNavigate, onLogout, id }: { onNavigate?: () => void; onLogout: () => void; id: string }) {
  const { dark, toggle } = useTheme();
  const { user, isSuperAdmin, can } = useAuth();
  const unread = Number(useUnread().data?.messages ?? 0);
  const items = NAV.filter((item) => !item.permission || can(item.permission));
  const row = 'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors';
  return (
    <div className="flex h-full flex-col gap-6 p-4">
      <div className="px-2 pt-1">
        <Logo />
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto">
        {items.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === '/'} onClick={onNavigate} className="relative block rounded-xl">
            {({ isActive }) => (
              <>
                {isActive && (
                  <motion.span layoutId={`nav-${id}`} className="absolute inset-0 rounded-xl bg-accent-soft" transition={{ type: 'spring', stiffness: 450, damping: 38 }} />
                )}
                <span className={cx(row, 'relative', isActive ? 'text-accent' : 'text-muted hover:text-ink')}>
                  <Icon className="size-4.5" />
                  {label}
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
      <div className="space-y-1.5">
        <BotChip />
        <div className="flex items-center justify-between gap-2 rounded-xl border border-line px-3 py-2">
          <span className="min-w-0 truncate text-xs font-medium">{user.username}</span>
          <Badge tone={isSuperAdmin ? 'blue' : 'gray'}>{ROLE_LABELS[user.role]}</Badge>
        </div>
        <button onClick={toggle} className={cx(row, 'text-muted hover:bg-subtle hover:text-ink')}>
          {dark ? <Sun className="size-4.5" /> : <Moon className="size-4.5" />}
          {dark ? 'Light mode' : 'Dark mode'}
        </button>
        <button onClick={onLogout} className={cx(row, 'text-muted hover:bg-subtle hover:text-ink')}>
          <LogOut className="size-4.5" />
          Sign out
        </button>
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
  useEffect(() => {
    // Braces matter: newer browsers return a Promise here, which React would treat as a cleanup function.
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <div className="min-h-screen">
      <aside className="fixed inset-y-0 left-0 hidden w-64 border-r border-line bg-surface lg:block">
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
              className="relative h-full w-72 max-w-[85vw] bg-surface shadow-2xl"
            >
              <Sidebar id="mobile" onLogout={onLogout} onNavigate={() => setOpen(false)} />
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      <main className="lg:pl-64">
        <motion.div
          key={section}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: 'easeOut' }}
          className="mx-auto max-w-6xl p-4 sm:p-6 lg:p-8"
        >
          {outlet}
        </motion.div>
      </main>
    </div>
  );
}
