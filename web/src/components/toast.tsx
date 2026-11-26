import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

type Toast = { id: number; type: 'success' | 'error'; message: string };
type ToastApi = { success: (m: string) => void; error: (e: unknown) => void };

const Context = createContext<ToastApi>(null!);
export const useToast = () => useContext(Context);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const remove = (id: number) => setToasts((all) => all.filter((t) => t.id !== id));
  const push = useCallback((type: Toast['type'], message: string) => {
    const id = ++next.current;
    setToasts((all) => [...all.slice(-3), { id, type, message }]);
    setTimeout(() => remove(id), type === 'error' ? 7000 : 3500);
  }, []);
  const value = useMemo<ToastApi>(
    () => ({
      success: (m) => push('success', m),
      error: (e) => push('error', e instanceof Error ? e.message : String(e)),
    }),
    [push],
  );

  return (
    <Context.Provider value={value}>
      {children}
      <div className="fixed right-4 bottom-4 left-4 z-60 flex flex-col items-end gap-2 sm:left-auto" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: 24, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: 40 }}
              className="card flex w-full items-start gap-3 p-3.5 shadow-lg sm:w-96"
              role={t.type === 'error' ? 'alert' : 'status'}
            >
              {t.type === 'success' ? (
                <CircleCheck className="size-5 shrink-0 text-emerald-500" />
              ) : (
                <CircleAlert className="size-5 shrink-0 text-rose-500" />
              )}
              <p className="min-w-0 flex-1 text-sm break-words">{t.message}</p>
              <button onClick={() => remove(t.id)} aria-label="Dismiss" className="text-muted hover:text-ink">
                <X className="size-4" />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Context.Provider>
  );
}
