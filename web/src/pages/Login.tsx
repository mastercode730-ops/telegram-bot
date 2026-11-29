import { Eye, EyeOff, LogIn, Send } from 'lucide-react';
import { motion } from 'motion/react';
import { useState, type FormEvent } from 'react';
import { Button, Field } from '../components/ui';
import { api } from '../lib/api';
import type { AuthUser } from '../lib/types';

const blobs = [
  'top-[-10%] left-[-5%] bg-blue-500/30',
  'right-[-10%] bottom-[-15%] bg-indigo-500/30',
  'top-[40%] right-[25%] bg-cyan-400/20',
];

export default function Login({ onLogin, notice }: { onLogin: (u: AuthUser) => void; notice?: string }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onLogin(await api('/auth/login', { method: 'POST', body: { username, password } }));
    } catch (err) {
      setError((err as Error).message);
      setAttempt((n) => n + 1);
      setBusy(false);
    }
  }

  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden p-4">
      {blobs.map((classes, i) => (
        <motion.div
          key={classes}
          aria-hidden
          className={`absolute size-96 rounded-full blur-3xl ${classes}`}
          animate={{ x: [0, 40, 0], y: [0, -30, 0], scale: [1, 1.12, 1] }}
          transition={{ duration: 9 + i * 3, repeat: Infinity, ease: 'easeInOut' }}
        />
      ))}
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 200, damping: 22 }}
        className="relative w-full max-w-sm"
      >
        <motion.form
          key={attempt}
          animate={attempt ? { x: [0, -10, 10, -6, 6, 0] } : undefined}
          transition={{ duration: 0.4 }}
          onSubmit={submit}
          className="card space-y-4 p-7 shadow-xl"
        >
          <div className="mb-2 text-center">
            <motion.span
              initial={{ rotate: -40, scale: 0.5 }}
              animate={{ rotate: 0, scale: 1 }}
              transition={{ type: 'spring', delay: 0.15 }}
              className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-linear-to-br from-blue-500 to-indigo-600 text-white shadow-lg shadow-blue-600/30"
            >
              <Send className="size-7" />
            </motion.span>
            <h1 className="text-xl font-semibold">Welcome back</h1>
            <p className="mt-1 text-sm text-muted">Sign in to manage your Telegram welcome bot</p>
          </div>
          {notice && !error && (
            <p role="status" className="rounded-lg bg-amber-500/12 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
              {notice}
            </p>
          )}
          <Field label="Username">
            <input className="field" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Enter username" autoComplete="username" autoFocus required aria-label="Username" />
          </Field>
          <Field label="Password">
            <div className="relative">
              <input
                className="field pr-11"
                type={show ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                aria-label="Password"
                required
              />
              <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} className="absolute inset-y-0 right-0 px-3.5 text-muted hover:text-ink">
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </Field>
          {error && (
            <p role="alert" className="rounded-lg bg-rose-500/10 px-3 py-2 text-sm text-rose-600 dark:text-rose-300">
              {error}
            </p>
          )}
          <Button type="submit" loading={busy} icon={LogIn} className="w-full">
            Sign in
          </Button>
        </motion.form>
      </motion.div>
    </div>
  );
}
