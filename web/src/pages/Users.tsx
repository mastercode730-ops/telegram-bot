import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Eye, EyeOff, KeyRound, Shield, ShieldCheck, Trash2, UserPlus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useToast } from '../components/toast';
import { Avatar, Badge, Button, ConfirmButton, ErrorBox, Field, Modal, PageHeader, Skeleton } from '../components/ui';
import { api } from '../lib/api';
import { ROLE_LABELS, useAuth } from '../lib/auth';
import { dateTime } from '../lib/format';
import type { AdminAccount, Role } from '../lib/types';

const ADMIN_ALLOWED = [
  'Add new templates and edit existing templates',
  'Access Inbox and reply to reachable chats',
  'View incoming join requests and approve them',
  'View dashboard metrics, groups, members, and message logs',
];

const ADMIN_RESTRICTED = [
  'Cannot delete templates or member data',
  'Cannot decline join requests or change group settings',
  'Cannot access Settings or system configuration',
  'Cannot manage user accounts, roles, or permissions',
];

function CreateUserModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const client = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('admin');
  const [show, setShow] = useState(false);

  const create = useMutation({
    mutationFn: () => api<AdminAccount>('/users', { method: 'POST', body: { username: username.trim(), password, role } }),
    onSuccess: (created) => {
      toast.success(`Created ${ROLE_LABELS[created.role]} account “${created.username}”`);
      setUsername('');
      setPassword('');
      setRole('admin');
      setShow(false);
      client.invalidateQueries({ queryKey: ['users'] });
      onClose();
    },
    onError: toast.error,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Modal open={open} onClose={onClose} title="Add portal user">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Username" hint="2–50 characters: letters, numbers, dots, underscores, or hyphens.">
          <input
            className="field"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="e.g. operator1"
            aria-label="Username"
            minLength={2}
            maxLength={50}
            required
          />
        </Field>
        <Field label="Password" hint="At least 8 characters.">
          <div className="relative">
            <input
              className="field pr-11"
              type={show ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-label="Password"
              minLength={8}
              maxLength={200}
              required
            />
            <button
              type="button"
              onClick={() => setShow(!show)}
              aria-label={show ? 'Hide password' : 'Show password'}
              className="absolute inset-y-0 right-0 px-3.5 text-muted hover:text-ink"
            >
              {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </Field>
        <Field label="Role" hint={role === 'admin' ? 'Restricted to templates (add/edit), chat, viewing/approving requests, and viewing data.' : 'Full access to all settings, controls, and user management.'}>
          <select className="field" aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="admin">Admin (restricted)</option>
            <option value="super_admin">Super Admin (full access)</option>
          </select>
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" icon={UserPlus} loading={create.isPending}>
            Create user
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ResetPasswordModal({ target, onClose }: { target: AdminAccount | null; onClose: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);

  const reset = useMutation({
    mutationFn: () => api(`/users/${target!.id}`, { method: 'PATCH', body: { password } }),
    onSuccess: () => {
      toast.success(`Password updated for “${target!.username}”. Active sessions were signed out.`);
      setPassword('');
      setShow(false);
      onClose();
    },
    onError: toast.error,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    reset.mutate();
  };

  return (
    <Modal open={target !== null} onClose={onClose} title={target ? `Reset password · ${target.username}` : 'Reset password'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="New password" hint="At least 8 characters. Their current sessions will be signed out.">
          <div className="relative">
            <input
              className="field pr-11"
              type={show ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-label="New password"
              minLength={8}
              maxLength={200}
              required
            />
            <button
              type="button"
              onClick={() => setShow(!show)}
              aria-label={show ? 'Hide password' : 'Show password'}
              className="absolute inset-y-0 right-0 px-3.5 text-muted hover:text-ink"
            >
              {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" icon={KeyRound} loading={reset.isPending}>
            Update password
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default function Users() {
  const { user: currentUser } = useAuth();
  const toast = useToast();
  const client = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [resetTarget, setResetTarget] = useState<AdminAccount | null>(null);

  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => api<AdminAccount[]>('/users'),
  });

  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: number; role: Role }) => api<AdminAccount>(`/users/${id}`, { method: 'PATCH', body: { role } }),
    onSuccess: (updated) => {
      toast.success(`Updated “${updated.username}” to ${ROLE_LABELS[updated.role]}`);
      client.invalidateQueries({ queryKey: ['users'] });
    },
    onError: toast.error,
  });

  const superAdminCount = (users.data ?? []).filter((u) => u.role === 'super_admin').length;

  return (
    <>
      <PageHeader
        title="Users & Roles"
        subtitle="Manage Super Admin and restricted Admin accounts"
        actions={
          <Button icon={UserPlus} onClick={() => setCreating(true)}>
            Add user
          </Button>
        }
      />

      <div className="mb-6 grid gap-4 md:grid-cols-2">
        <section className="card p-5">
          <div className="mb-3 flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-lg bg-blue-500/12 text-blue-600 dark:text-blue-300">
              <ShieldCheck className="size-4.5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">Super Admin</h2>
              <p className="text-xs text-muted">Full system and administrative control</p>
            </div>
          </div>
          <p className="text-sm text-muted">
            Has unrestricted access to all templates, chats, request decisions (approve and decline), group settings, member data deletion, user/role management, and system settings.
          </p>
        </section>

        <section className="card p-5">
          <div className="mb-3 flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-lg bg-subtle text-muted">
              <Shield className="size-4.5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">Admin</h2>
              <p className="text-xs text-muted">Restricted day-to-day operations</p>
            </div>
          </div>
          <div className="grid gap-3 text-xs sm:grid-cols-2">
            <ul className="space-y-1.5">
              {ADMIN_ALLOWED.map((item) => (
                <li key={item} className="flex items-start gap-1.5 text-ink">
                  <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <ul className="space-y-1.5">
              {ADMIN_RESTRICTED.map((item) => (
                <li key={item} className="flex items-start gap-1.5 text-muted">
                  <X className="mt-0.5 size-3.5 shrink-0 text-rose-500" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>

      {users.error && !users.data && <ErrorBox error={users.error} onRetry={() => users.refetch()} />}
      {users.isPending && (
        <div className="space-y-2">
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      )}

      {users.data && (
        <section className="card overflow-hidden">
          <div className="border-b border-line px-4 py-3">
            <h2 className="text-sm font-semibold">Portal accounts ({users.data.length})</h2>
          </div>
          <ul className="divide-y divide-line">
            {users.data.map((account) => {
              const isSelf = account.id === currentUser.id;
              const isLastSuper = account.role === 'super_admin' && superAdminCount <= 1;
              const lockRole = isSelf || isLastSuper;
              return (
                <li key={account.id} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
                  <Avatar name={account.username} id={account.id} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-semibold">{account.username}</span>
                      <Badge tone={account.role === 'super_admin' ? 'blue' : 'gray'}>{ROLE_LABELS[account.role]}</Badge>
                      {isSelf && <Badge tone="green">You</Badge>}
                    </div>
                    <p className="mt-0.5 text-xs text-muted">Created {dateTime(account.created_at)}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      className="field w-auto py-1.5 text-xs"
                      aria-label={`Role for ${account.username}`}
                      value={account.role}
                      disabled={lockRole || changeRole.isPending}
                      title={isSelf ? 'You cannot change your own role' : isLastSuper ? 'At least one Super Admin must remain' : 'Change role'}
                      onChange={(e) => changeRole.mutate({ id: account.id, role: e.target.value as Role })}
                    >
                      <option value="admin">Admin</option>
                      <option value="super_admin">Super Admin</option>
                    </select>

                    <Button variant="secondary" size="sm" icon={KeyRound} onClick={() => setResetTarget(account)}>
                      Reset password
                    </Button>

                    {!isSelf && !isLastSuper && (
                      <ConfirmButton
                        size="sm"
                        icon={Trash2}
                        aria-label={`Delete ${account.username}`}
                        title={`Delete “${account.username}”?`}
                        message={`This permanently removes the account “${account.username}” and signs them out immediately.`}
                        confirmLabel="Delete user"
                        onConfirm={async () => {
                          try {
                            await api(`/users/${account.id}`, { method: 'DELETE' });
                            toast.success(`Deleted account “${account.username}”`);
                            client.invalidateQueries({ queryKey: ['users'] });
                          } catch (err) {
                            toast.error(err);
                            throw err;
                          }
                        }}
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <CreateUserModal open={creating} onClose={() => setCreating(false)} />
      <ResetPasswordModal target={resetTarget} onClose={() => setResetTarget(null)} />
    </>
  );
}
