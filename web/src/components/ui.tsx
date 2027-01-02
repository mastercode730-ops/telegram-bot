import { ChevronLeft, ChevronRight, LoaderCircle, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

const BUTTON_STYLES = {
  primary:
    'bg-linear-to-r from-blue-600 to-indigo-600 text-white shadow-sm shadow-blue-600/25 hover:shadow-md hover:shadow-blue-600/30 hover:brightness-110',
  secondary: 'border border-line bg-surface text-ink hover:bg-subtle',
  ghost: 'text-muted hover:bg-subtle hover:text-ink',
  danger: 'bg-rose-600 text-white hover:bg-rose-700',
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof BUTTON_STYLES;
  size?: 'sm' | 'md';
  loading?: boolean;
  icon?: LucideIcon;
};

export function Button({ variant = 'primary', size = 'md', loading, icon: Icon, children, className, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || loading}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-xl font-medium whitespace-nowrap transition-all active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50',
        size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-4 py-2.5 text-sm',
        BUTTON_STYLES[variant],
        className,
      )}
    >
      {loading ? <LoaderCircle className="size-4 animate-spin" /> : Icon && <Icon className="size-4" />}
      {children}
    </button>
  );
}

const TONES = {
  green: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  amber: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  red: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
  blue: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
  gray: 'bg-subtle text-muted',
};
export type Tone = keyof typeof TONES;

export function Badge({ tone = 'gray', children, dot }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap', TONES[tone])}>
      {dot && <span className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

const STATUS: Record<string, [Tone, string]> = {
  reachable: ['green', 'Reachable'],
  not_started: ['amber', 'Not started'],
  blocked: ['red', 'Blocked'],
  pending: ['amber', 'Pending'],
  joined: ['green', 'Joined'],
  declined: ['red', 'Declined'],
  left: ['gray', 'Left'],
  removed: ['red', 'Removed'],
  closed: ['gray', 'Closed'],
  sent: ['green', 'Sent'],
  failed: ['red', 'Failed'],
  skipped: ['gray', 'Skipped'],
  running: ['blue', 'Sending'],
  completed: ['green', 'Completed'],
  cancelled: ['gray', 'Cancelled'],
};

export function StatusBadge({ value }: { value: string }) {
  const [tone, label] = STATUS[value] ?? ['gray', value];
  return (
    <Badge tone={tone} dot>
      {label}
    </Badge>
  );
}

export function Switch({ checked, onChange, label, hint, disabled }: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label className={cx('flex items-center justify-between gap-4', disabled ? 'opacity-50' : 'cursor-pointer')}>
      <span>
        <span className="block text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx('flex h-6 w-11 shrink-0 rounded-full p-0.5 transition-colors', checked ? 'justify-end bg-accent' : 'justify-start bg-line')}
      >
        <motion.span layout transition={{ type: 'spring', stiffness: 600, damping: 35 }} className="size-5 rounded-full bg-white shadow" />
      </button>
    </label>
  );
}

export function Field({ label, hint, counter, children }: { label: string; hint?: string; counter?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        {counter}
      </div>
      {children}
      {hint && <p className="mt-1.5 text-xs text-muted">{hint}</p>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3 sm:mb-6 sm:gap-4">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
        {subtitle && <p className="mt-0.5 text-xs text-muted sm:mt-1 sm:text-sm">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, text, action }: { icon: LucideIcon; title: string; text: string; action?: ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="card flex flex-col items-center px-6 py-14 text-center">
      <motion.div
        animate={{ y: [0, -6, 0] }}
        transition={{ repeat: Infinity, duration: 3, ease: 'easeInOut' }}
        className="mb-4 grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent"
      >
        <Icon className="size-7" />
      </motion.div>
      <h3 className="font-semibold">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-muted">{text}</p>
      {action && <div className="mt-5">{action}</div>}
    </motion.div>
  );
}

export const Skeleton = ({ className }: { className?: string }) => <div className={cx('shimmer rounded-xl', className)} />;

export function ErrorBox({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <div className="card flex flex-wrap items-center gap-3 p-4" role="alert">
      <TriangleAlert className="size-5 text-rose-500" />
      <p className="flex-1 text-sm">{error.message}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

const gradients = ['from-blue-500 to-cyan-400', 'from-violet-500 to-fuchsia-400', 'from-emerald-500 to-teal-400', 'from-orange-500 to-amber-400', 'from-rose-500 to-pink-400'];

export function Avatar({ name, id, className }: { name: string; id: number; className?: string }) {
  const words = name
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const initials = (words.length ? words : [name.trim() || '?'])
    .slice(0, 2)
    .map((w) => Array.from(w)[0] ?? '')
    .join('')
    .toUpperCase();
  return (
    <span className={cx('grid size-10 shrink-0 place-items-center rounded-full bg-linear-to-br text-sm font-semibold text-white', gradients[Math.abs(id) % gradients.length], className)}>
      {initials}
    </span>
  );
}

/** A dialog, or a panel that slides in from the right when `side` is set. */
export function Modal({ open, onClose, title, children, side, wide }: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  side?: boolean;
  wide?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      previous?.focus();
    };
  }, [open]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className={cx('fixed inset-0 z-50 flex', side ? 'justify-end' : 'items-center justify-center p-2.5 sm:p-4')}>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm"
            onClick={onClose}
          />
          <motion.div
            ref={panel}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={side ? { x: '100%' } : { opacity: 0, scale: 0.94, y: 16 }}
            animate={side ? { x: 0 } : { opacity: 1, scale: 1, y: 0 }}
            exit={side ? { x: '100%' } : { opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 380, damping: 36 }}
            className={cx(
              'relative flex flex-col border-line bg-surface shadow-2xl outline-none',
              side
                ? 'h-full w-full max-w-md border-l'
                : wide
                  ? 'max-h-[92dvh] w-full max-w-4xl rounded-2xl border'
                  : 'max-h-[92dvh] w-full max-w-md rounded-2xl border',
            )}
          >
            <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3.5 sm:px-5 sm:py-4">
              <h2 className="min-w-0 truncate font-semibold">{title}</h2>
              <button onClick={onClose} aria-label="Close" className="shrink-0 rounded-lg p-1.5 text-muted hover:bg-subtle hover:text-ink">
                <X className="size-5" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export function ConfirmButton({ title, message, confirmLabel, onConfirm, children, ...props }: ButtonProps & {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button variant="ghost" {...props} onClick={() => setOpen(true)}>
        {children}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title={title}>
        <p className="text-sm text-muted">{message}</p>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                setOpen(false);
              } catch {
                // The caller reports the error.
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </Modal>
    </>
  );
}

export function Pagination({ page, pageSize, total, onChange }: { page: number; pageSize: number; total: number; onChange: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize && page === 1) return null;
  return (
    <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 text-sm text-muted">
      <span>
        Page {page} of {pages} · {total.toLocaleString()} total
      </span>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" icon={ChevronLeft} disabled={page <= 1} onClick={() => onChange(page - 1)} aria-label="Previous page" />
        <Button variant="secondary" size="sm" icon={ChevronRight} disabled={page >= pages} onClick={() => onChange(page + 1)} aria-label="Next page" />
      </div>
    </div>
  );
}
