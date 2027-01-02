import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Bot, KeyRound, Moon, Send, ShieldCheck, Sparkles, Sun } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useStatus, useTheme, useUiMode } from '../components/Layout';
import { useToast } from '../components/toast';
import { Badge, Button, Field, PageHeader, Switch } from '../components/ui';
import { api } from '../lib/api';
import { ROLE_LABELS, useAuth } from '../lib/auth';

function TelegramClientApiCard() {
  const toast = useToast();
  const client = useQueryClient();
  const cfg = useQuery({
    queryKey: ['tg-app-config'],
    queryFn: () => api<{ configured: boolean; apiId: number | null; source: string | null }>('/telegram-client/app-config'),
  });
  const [apiId, setApiId] = useState('');
  const [apiHash, setApiHash] = useState('');

  useEffect(() => {
    if (cfg.data?.apiId && !apiId) setApiId(String(cfg.data.apiId));
  }, [cfg.data?.apiId]);

  const save = useMutation({
    mutationFn: () =>
      api('/telegram-client/app-config', {
        method: 'PUT',
        body: { apiId: Number(apiId.trim()), apiHash: apiHash.trim() },
      }),
    onSuccess: () => {
      toast.success('Telegram Client API credentials saved');
      setApiHash('');
      client.invalidateQueries({ queryKey: ['tg-app-config'] });
      client.invalidateQueries({ queryKey: ['tg-accounts'] });
    },
    onError: toast.error,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="card space-y-4 p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Send className="size-4 text-accent" />
          <h2 className="font-semibold">Personal Telegram API (MTProto)</h2>
        </div>
        {cfg.data && (
          <Badge tone={cfg.data.configured ? 'green' : 'amber'} dot>
            {cfg.data.configured ? `Configured (${cfg.data.apiId})` : 'Not set'}
          </Badge>
        )}
      </div>
      <p className="text-xs text-muted">
        Required once so Admins can connect their personal Telegram accounts (via QR code or OTP) in the{' '}
        <b className="text-ink">Telegram</b> menu. Get free keys at{' '}
        <a
          href="https://my.telegram.org"
          target="_blank"
          rel="noreferrer noopener"
          className="font-medium text-accent underline"
        >
          my.telegram.org
        </a>{' '}
        → API development tools. Stored AES-256 encrypted.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="API ID">
          <input
            className="field"
            type="number"
            min={1}
            placeholder="e.g. 24681012"
            value={apiId}
            onChange={(e) => setApiId(e.target.value)}
            required
          />
        </Field>
        <Field label="API Hash" hint={cfg.data?.configured ? 'Enter a new hash only if replacing' : '32-char hex string'}>
          <input
            className="field"
            type="password"
            placeholder="e.g. 0123456789abcdef…"
            minLength={16}
            maxLength={64}
            value={apiHash}
            onChange={(e) => setApiHash(e.target.value)}
            required
          />
        </Field>
      </div>
      <Button type="submit" icon={Send} loading={save.isPending} disabled={!apiId.trim() || !apiHash.trim()}>
        Save Telegram API keys
      </Button>
    </form>
  );
}

export default function Settings({ username }: { username: string }) {
  const { user, isSuperAdmin } = useAuth();
  const { data } = useStatus();
  const { dark, toggle } = useTheme();
  const { isTelegramUi, setMode } = useUiMode();
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    if (next !== again) return toast.error('The new passwords do not match');
    setBusy(true);
    try {
      await api('/auth/password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      setAgain('');
      toast.success('Password changed. Other sessions were signed out.');
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  const summary = data?.botsSummary;
  const rows: [string, string | undefined][] = [
    ['Connected bots', summary ? `${summary.online} online / ${summary.total} total` : undefined],
    ['Primary bot', data?.bot ? `${data.bot.name} (@${data.bot.username})` : undefined],
    ['Default mode', data?.mode],
    ['Database', data?.database],
  ];

  return (
    <>
      <PageHeader title="Settings" subtitle={`Signed in as ${username} · ${ROLE_LABELS[user.role]}`} />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        {isSuperAdmin && (
          <section className="card p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold">Telegram bots</h2>
              {data && (
                <Badge tone={data.connected ? 'green' : 'red'} dot>
                  {data.connected ? 'Online' : 'Offline'}
                </Badge>
              )}
            </div>
            <dl className="divide-y divide-line">
              {rows.map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3 py-2.5 text-sm">
                  <dt className="text-muted">{label}</dt>
                  <dd className="truncate">{value ?? '—'}</dd>
                </div>
              ))}
            </dl>
            {data?.error && <p className="mt-3 rounded-xl bg-rose-500/10 p-3 text-sm text-rose-700 dark:text-rose-300">{data.error}</p>}
            <div className="mt-4">
              <Link to="/bots" tabIndex={-1}>
                <Button variant="secondary" icon={Bot}>
                  Manage bots
                </Button>
              </Link>
            </div>
          </section>
        )}

        <form onSubmit={changePassword} className="card space-y-4 p-5">
          <h2 className="font-semibold">Change password</h2>
          <Field label="Current password">
            <input className="field" type="password" autoComplete="current-password" aria-label="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </Field>
          <Field label="New password" hint="At least 8 characters">
            <input className="field" type="password" autoComplete="new-password" aria-label="New password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required />
          </Field>
          <Field label="Repeat new password">
            <input className="field" type="password" autoComplete="new-password" aria-label="Repeat new password" value={again} onChange={(e) => setAgain(e.target.value)} required />
          </Field>
          <Button type="submit" icon={KeyRound} loading={busy}>
            Update password
          </Button>
        </form>

        <section className="card p-5">
          <h2 className="mb-4 font-semibold">Appearance</h2>
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              {dark ? <Moon className="size-5 text-accent" /> : <Sun className="size-5 text-accent" />}
              <div className="flex-1">
                <Switch label="Dark mode" hint="Switch between light and night colors" checked={dark} onChange={toggle} />
              </div>
            </div>
            <div className="border-t border-line pt-4 flex items-center gap-3">
              <Sparkles className="size-5 text-accent" />
              <div className="flex-1">
                <Switch
                  label="Telegram-style UI"
                  hint="Spacious Telegram-inspired layout & colors. Turn off anytime to return to Classic UI."
                  checked={isTelegramUi}
                  onChange={(on) => setMode(on ? 'telegram' : 'classic')}
                />
              </div>
            </div>
          </div>
        </section>

        {isSuperAdmin && <TelegramClientApiCard />}

        {isSuperAdmin && (
          <section className="card p-5">
            <h2 className="mb-2 font-semibold">Privacy message</h2>
            <p className="mb-3 text-xs text-muted">The bot replies with this when someone sends /privacy. Change it with PRIVACY_TEXT in .env, and make sure it matches the law that applies to you.</p>
            <p className="rounded-xl bg-subtle p-3 text-sm">{data?.privacyText}</p>
          </section>
        )}

        <section className="card p-5 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
                <ShieldCheck className="size-5" />
              </span>
              <div>
                <h2 className="font-semibold">Users & Roles</h2>
                <p className="mt-0.5 text-sm text-muted">
                  {isSuperAdmin
                    ? 'Create Manager and Admin accounts, manage roles, or reset account passwords.'
                    : 'Create and manage Admin accounts, permissions, group limits, or reset their passwords.'}
                </p>
              </div>
            </div>
            <Link to="/users" tabIndex={-1}>
              <Button variant="secondary" icon={ArrowRight}>
                Manage users
              </Button>
            </Link>
          </div>
        </section>
      </div>
    </>
  );
}
