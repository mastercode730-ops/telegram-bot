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
  Sparkles,
  Sun,
  Users,
  UsersRound,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, useLocation, useOutlet } from 'react-router-dom';
import { api } from '../lib/api';
import { ROLE_LABELS, useAuth } from '../lib/auth';
import type { BotAccount, Permission, Status } from '../lib/types';
import { Avatar, Badge, cx } from './ui';

type NavGroup = 'Messaging' | 'Groups & Campaigns' | 'People & Activity' | 'Admin';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  group: NavGroup;
  permission?: Permission;
  requiresTelegramMenu?: boolean;
}

const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, group: 'Messaging', permission: 'data:read' },
  { to: '/inbox', label: 'Inbox', icon: Inbox, group: 'Messaging', permission: 'chat:access' },
  { to: '/telegram', label: 'Telegram', icon: Send, group: 'Messaging', requiresTelegramMenu: true },
  { to: '/groups', label: 'Groups', icon: UsersRound, group: 'Groups & Campaigns', permission: 'data:read' },
  { to: '/templates', label: 'Templates', icon: MessageSquareText, group: 'Groups & Campaigns', permission: 'templates:read' },
  { to: '/broadcasts', label: 'Broadcast', icon: Megaphone, group: 'Groups & Campaigns', permission: 'broadcasts:read' },
  { to: '/schedules', label: 'Schedules', icon: CalendarClock, group: 'Groups & Campaigns', permission: 'schedules:read' },
  { to: '/members', label: 'Members', icon: Users, group: 'People & Activity', permission: 'data:read' },
  { to: '/logs', label: 'Message logs', icon: ScrollText, group: 'People & Activity', permission: 'data:read' },
  { to: '/bots', label: 'Bots', icon: Bot, group: 'Admin', permission: 'bots:manage' },
  { to: '/users', label: 'Users & Roles', icon: ShieldCheck, group: 'Admin', permission: 'users:manage' },
  { to: '/audit-logs', label: 'Audit logs', icon: History, group: 'Admin', permission: 'audit:read' },
  { to: '/settings', label: 'Settings', icon: Settings, group: 'Admin', permission: 'settings:manage' },
];

const NAV_GROUPS: NavGroup[] = ['Messaging', 'Groups & Campaigns', 'People & Activity', 'Admin'];

export type UiMode = 'telegram' | 'classic';
const UI_MODE_EVENT = 'portal:ui-mode-change';

export function useUiMode() {
  const [mode, setModeState] = useState<UiMode>(() =>
    document.documentElement.classList.contains('tg-ui') ? 'telegram' : 'classic',
  );

  useEffect(() => {
    const sync = () => {
      setModeState(document.documentElement.classList.contains('tg-ui') ? 'telegram' : 'classic');
    };
    window.addEventListener(UI_MODE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(UI_MODE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const setMode = (next: UiMode) => {
    document.documentElement.classList.toggle('tg-ui', next === 'telegram');
    try {
      localStorage.setItem('ui-mode', next);
    } catch {
      // Ignore storage failures.
    }
    setModeState(next);
    window.dispatchEvent(new Event(UI_MODE_EVENT));
  };

  return {
    mode,
    isTelegramUi: mode === 'telegram',
    setMode,
    toggleMode: () => setMode(mode === 'telegram' ? 'classic' : 'telegram'),
  };
}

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

export function Logo({ telegramStyle = false }: { telegramStyle?: boolean }) {
  if (telegramStyle) {
    return (
      <div className="flex items-center gap-3">
        <span className="grid size-9 place-items-center rounded-full bg-linear-to-br from-[#37AEE2] to-[#1E96C8] text-white shadow-md shadow-[#3390ec]/30">
          <Send className="size-4.5 -ml-0.5" />
        </span>
        <div className="min-w-0">
          <span className="block text-[15.5px] font-bold tracking-tight leading-tight">Welcome Bot</span>
          <span className="block text-[11px] font-medium text-muted leading-tight">Telegram Workspace</span>
        </div>
      </div>
    );
  }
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

function UiModeSwitcher({ compact = false }: { compact?: boolean }) {
  const { isTelegramUi, setMode } = useUiMode();
  return (
    <div
      className={cx(
        'flex items-center rounded-xl border border-line bg-subtle/70 p-0.5 text-[11.5px] font-semibold',
        compact && 'w-full',
      )}
      role="group"
      aria-label="Portal UI layout mode"
    >
      <button
        type="button"
        onClick={() => setMode('telegram')}
        className={cx(
          'flex flex-1 items-center justify-center gap-1 rounded-[10px] px-2 py-1.5 transition-all',
          isTelegramUi
            ? 'bg-accent text-white shadow-xs'
            : 'text-muted hover:text-ink',
        )}
      >
        <Sparkles className="size-3" />
        <span>Telegram UI</span>
      </button>
      <button
        type="button"
        onClick={() => setMode('classic')}
        className={cx(
          'flex flex-1 items-center justify-center gap-1 rounded-[10px] px-2 py-1.5 transition-all',
          !isTelegramUi
            ? 'bg-surface text-ink shadow-xs'
            : 'text-muted hover:text-ink',
        )}
      >
        <span>Classic UI</span>
      </button>
    </div>
  );
}

function Sidebar({ onNavigate, onLogout, id, mobile = false }: { onNavigate?: () => void; onLogout: () => void; id: string; mobile?: boolean }) {
  const { dark, toggle } = useTheme();
  const { isTelegramUi } = useUiMode();
  const { user, isSuperAdmin, can } = useAuth();
  const unread = Number(useUnread().data?.messages ?? 0);
  const items = NAV.filter((item) => {
    if (item.requiresTelegramMenu) return Boolean(user.hasTelegramMenu);
    return !item.permission || can(item.permission);
  });

  if (isTelegramUi) {
    return (
      <div
        className={cx(
          'flex h-full flex-col gap-2.5 p-3.5',
          mobile && 'pt-[calc(0.75rem+env(safe-area-inset-top))] pb-[calc(0.85rem+env(safe-area-inset-bottom))]',
        )}
      >
        <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5 pb-1">
          <Logo telegramStyle />
          {mobile && onNavigate && (
            <button
              type="button"
              onClick={onNavigate}
              aria-label="Close menu"
              className="grid size-8 shrink-0 place-items-center rounded-xl text-muted hover:bg-subtle hover:text-ink"
            >
              <X className="size-5" />
            </button>
          )}
        </div>

        <nav className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain pr-0.5">
          {NAV_GROUPS.map((group) => {
            const groupItems = items.filter((item) => item.group === group);
            if (!groupItems.length) return null;
            return (
              <div key={group} className="space-y-0.5">
                <p className="px-3 pb-0.5 text-[10.5px] font-bold tracking-wider text-muted/80 uppercase">{group}</p>
                {groupItems.map(({ to, label, icon: Icon }) => (
                  <NavLink key={to} to={to} end={to === '/'} onClick={onNavigate} className="relative block rounded-2xl">
                    {({ isActive }) => (
                      <span
                        className={cx(
                          'flex w-full items-center gap-3 rounded-2xl px-3.5 py-2 text-[13.5px] font-medium transition-all',
                          isActive
                            ? 'bg-accent text-white shadow-sm shadow-accent/30'
                            : 'text-ink/80 hover:bg-subtle hover:text-ink',
                        )}
                      >
                        <Icon className={cx('size-[18px] shrink-0', isActive ? 'text-white' : 'text-muted')} />
                        <span className="truncate">{label}</span>
                        {to === '/inbox' && unread > 0 && (
                          <span
                            aria-label={`${unread} unread`}
                            className={cx(
                              'ml-auto grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-bold',
                              isActive ? 'bg-white text-accent' : 'bg-[#0acb5b] text-white',
                            )}
                          >
                            {unread > 99 ? '99+' : unread}
                          </span>
                        )}
                      </span>
                    )}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>

        <div className="shrink-0 space-y-2 border-t border-line pt-2.5">
          {isSuperAdmin && <BotChip onNavigate={onNavigate} />}
          <UiModeSwitcher compact />
          <div className="flex items-center gap-2.5 rounded-2xl border border-line bg-subtle/40 px-2.5 py-2">
            <Avatar name={user.username} id={user.id} className="size-8 shrink-0 text-xs" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold leading-tight">{user.username}</p>
              <div className="mt-0.5">
                <Badge tone={isSuperAdmin ? 'blue' : user.role === 'manager' ? 'green' : 'gray'}>{ROLE_LABELS[user.role]}</Badge>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={toggle}
                title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
                aria-label={dark ? 'Light mode' : 'Dark mode'}
                className="rounded-xl p-1.5 text-muted transition-colors hover:bg-surface hover:text-ink"
              >
                {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </button>
              <button
                type="button"
                onClick={onLogout}
                title="Sign out"
                aria-label="Sign out"
                className="rounded-xl p-1.5 text-muted transition-colors hover:bg-rose-500/10 hover:text-rose-500"
              >
                <LogOut className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Classic UI sidebar (100% original layout + instant switch back to Telegram UI)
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
        <UiModeSwitcher compact />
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

function MobileTelegramBottomNav({ onOpenMore, unread }: { onOpenMore: () => void; unread: number }) {
  const { can } = useAuth();
  const tabs: { to: string; label: string; icon: typeof LayoutDashboard; show: boolean; badge?: number }[] = [
    { to: '/', label: 'Home', icon: LayoutDashboard, show: can('data:read') },
    { to: '/inbox', label: 'Inbox', icon: Inbox, show: can('chat:access'), badge: unread },
    { to: '/groups', label: 'Groups', icon: UsersRound, show: can('data:read') },
    { to: '/broadcasts', label: 'Broadcast', icon: Megaphone, show: can('broadcasts:read') },
  ];
  return (
    <nav
      aria-label="Mobile quick navigation"
      className="fixed inset-x-0 bottom-0 z-30 flex items-center border-t border-line bg-surface/95 px-1 pt-1.5 pb-[calc(0.4rem+env(safe-area-inset-bottom))] backdrop-blur lg:hidden"
    >
      {tabs
        .filter((t) => t.show)
        .map(({ to, label, icon: Icon, badge }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            className={({ isActive }) =>
              cx(
                'relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold transition-colors',
                isActive ? 'text-accent' : 'text-muted',
              )
            }
          >
            <span className="relative">
              <Icon className="size-5" />
              {badge != null && badge > 0 && (
                <span className="absolute -top-1.5 left-3.5 grid h-4 min-w-4 place-items-center rounded-full bg-[#0acb5b] px-1 text-[9.5px] leading-none font-bold text-white shadow-xs">
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </span>
            <span>{label}</span>
          </NavLink>
        ))}
      <button
        type="button"
        onClick={onOpenMore}
        className="flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold text-muted transition-colors hover:text-ink"
      >
        <Menu className="size-5" />
        <span>More</span>
      </button>
    </nav>
  );
}

export function Layout({ onLogout }: { onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const { isTelegramUi } = useUiMode();
  const unread = Number(useUnread().data?.messages ?? 0);
  const hasUnread = unread > 0;
  const location = useLocation();
  const outlet = useOutlet();
  const section = location.pathname.split('/')[1];
  const fullBleed = section === 'inbox' || section === 'telegram';
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  const mobileDrawer = createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 h-dvh w-screen lg:hidden">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-[1px]"
            onClick={() => setOpen(false)}
          />
          <motion.aside
            initial={{ x: '-100%' }}
            animate={{ x: 0 }}
            exit={{ x: '-100%' }}
            transition={{ type: 'spring', stiffness: 420, damping: 42 }}
            className="fixed inset-y-0 left-0 h-dvh w-[280px] max-w-[84vw] bg-surface shadow-2xl"
          >
            <Sidebar id="mobile" mobile onLogout={onLogout} onNavigate={() => setOpen(false)} />
          </motion.aside>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );

  return (
    <div className={cx(fullBleed ? 'flex h-dvh flex-col overflow-hidden' : 'min-h-dvh')}>
      <aside
        className={cx(
          'fixed inset-y-0 left-0 hidden border-r border-line bg-surface lg:block',
          isTelegramUi ? 'w-64' : 'w-60',
        )}
      >
        <Sidebar id="desktop" onLogout={onLogout} />
      </aside>

      <header className="sticky top-0 z-30 flex shrink-0 items-center justify-between border-b border-line bg-surface/95 px-3.5 pt-[calc(0.6rem+env(safe-area-inset-top))] pb-2.5 backdrop-blur lg:hidden">
        <Logo telegramStyle={isTelegramUi} />
        <button onClick={() => setOpen(true)} aria-label="Open menu" className="relative rounded-xl p-2 hover:bg-subtle">
          <Menu className="size-5" />
          {hasUnread && <span className="absolute top-1 right-1 size-2.5 rounded-full bg-accent" />}
        </button>
      </header>
      {mobileDrawer}

      <main className={cx('min-w-0', isTelegramUi ? 'lg:pl-64' : 'lg:pl-60', fullBleed && 'min-h-0 flex-1')}>
        {fullBleed ? (
          <motion.div
            key={section}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="h-full"
          >
            {outlet}
          </motion.div>
        ) : (
          <motion.div
            key={section}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: 'easeOut' }}
            className={cx(
              'mx-auto max-w-6xl p-3.5 sm:p-6 lg:p-8',
              isTelegramUi && 'pb-[calc(5.25rem+env(safe-area-inset-bottom))] lg:pb-8',
            )}
          >
            {outlet}
          </motion.div>
        )}
      </main>

      {isTelegramUi && !fullBleed && !open && (
        <MobileTelegramBottomNav onOpenMore={() => setOpen(true)} unread={unread} />
      )}
    </div>
  );
}
