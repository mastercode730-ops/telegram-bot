import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  Crown,
  Eye,
  EyeOff,
  KeyRound,
  Search,
  Send,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserCog,
  UserPlus,
  Users as UsersIcon,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useToast } from '../components/toast';
import { Avatar, Badge, Button, ConfirmButton, cx, ErrorBox, Field, Modal, PageHeader, Skeleton, Switch } from '../components/ui';
import { api } from '../lib/api';
import { ROLE_LABELS, useAuth } from '../lib/auth';
import { dateTime } from '../lib/format';
import type { AdminAccount, Group, Role, Template } from '../lib/types';

const ADMIN_ALLOWED = [
  'Auto-connect Telegram groups by adding their assigned bots from their Telegram @username (up to their total group limit)',
  'View & reply to Inbox chats and approve pending requests for their groups',
  'Create/edit templates, assign templates to groups, schedule DMs, and broadcast (as enabled by Super Admin)',
];

const ADMIN_RESTRICTED = [
  'Cannot exceed their total Max groups limit — extra groups wait for Super Admin approval',
  'Cannot claim groups added by other Telegram users or access other Admins’ bots, groups, chats, or logs',
  'Cannot view user personal details (ID, @username, bio, phone, CSV) unless enabled',
  'Cannot manage bots, decline requests, delete records, access settings, or manage users',
];

function AssignmentPickers({
  maxGroups,
  onMaxGroupsChange,
  canViewMemberDetails,
  onCanViewMemberDetailsChange,
  canScheduleMessages,
  onCanScheduleMessagesChange,
  canBroadcastGroups,
  onCanBroadcastGroupsChange,
  canManageGroupTemplates,
  onCanManageGroupTemplatesChange,
  telegramId,
  onTelegramIdChange,
  telegramUsername,
  onTelegramUsernameChange,
  groups,
  templates,
  selectedGroups,
  onToggleGroup,
  selectedTemplates,
  onToggleTemplate,
}: {
  maxGroups: number;
  onMaxGroupsChange: (n: number) => void;
  canViewMemberDetails: boolean;
  onCanViewMemberDetailsChange: (v: boolean) => void;
  canScheduleMessages: boolean;
  onCanScheduleMessagesChange: (v: boolean) => void;
  canBroadcastGroups: boolean;
  onCanBroadcastGroupsChange: (v: boolean) => void;
  canManageGroupTemplates: boolean;
  onCanManageGroupTemplatesChange: (v: boolean) => void;
  telegramId: string;
  onTelegramIdChange: (v: string) => void;
  telegramUsername: string;
  onTelegramUsernameChange: (v: string) => void;
  groups: Group[];
  templates: Template[];
  selectedGroups: number[];
  onToggleGroup: (id: number) => void;
  selectedTemplates: number[];
  onToggleTemplate: (id: number) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-xl border border-line bg-subtle/40 p-3.5">
        <Switch
          label="Show user personal details"
          hint="Off (default): Admin only sees Inbox conversations. Telegram User ID, @username, bio, phone, profile panel, and CSV export stay hidden."
          checked={canViewMemberDetails}
          onChange={onCanViewMemberDetailsChange}
        />
        <Switch
          label="Allow assigning templates to groups"
          hint="Off (default): Let this Admin select their templates and toggle welcome messages on their assigned groups."
          checked={canManageGroupTemplates}
          onChange={onCanManageGroupTemplatesChange}
        />
        <Switch
          label="Allow message scheduling"
          hint="Let this Admin schedule DM messages to reachable members of their assigned groups."
          checked={canScheduleMessages}
          onChange={onCanScheduleMessagesChange}
        />
        <Switch
          label="Allow group broadcasts"
          hint="Off (default): Let this Admin post broadcast messages directly into their assigned groups."
          checked={canBroadcastGroups}
          onChange={onCanBroadcastGroupsChange}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Admin's Telegram User ID"
          hint="Setting Telegram User ID (or @username) unlocks the personal Telegram menu in this Admin's login."
        >
          <input
            className="field"
            type="text"
            inputMode="numeric"
            maxLength={20}
            placeholder="e.g. 5123456789"
            value={telegramId}
            onChange={(e) => onTelegramIdChange(e.target.value.replace(/[^\d]/g, ''))}
          />
        </Field>
        <Field
          label="Admin's Telegram @username"
          hint="Used for bot group auto-connect & verifying their personal Telegram menu."
        >
          <input
            className="field"
            maxLength={64}
            placeholder="e.g. @client_handle"
            value={telegramUsername}
            onChange={(e) => onTelegramUsernameChange(e.target.value)}
          />
        </Field>
      </div>

      <Field
        label="Max groups limit"
        hint="Maximum number of groups that can be assigned to this Admin (default: 1)."
      >
        <input
          className="field"
          type="number"
          min={0}
          max={1000}
          aria-label="Max groups limit"
          value={maxGroups}
          onChange={(e) => onMaxGroupsChange(Math.max(0, Math.min(1000, Number(e.target.value) || 0)))}
          required
        />
      </Field>

      <Field
        label="Assigned groups"
        counter={
          <span className={cx('text-xs tabular-nums', selectedGroups.length > maxGroups ? 'text-rose-500' : 'text-muted')}>
            {selectedGroups.length} / {maxGroups} selected
          </span>
        }
        hint="Super Admins and Managers can connect/approve groups and assign them here."
      >
        {groups.length === 0 ? (
          <p className="rounded-xl border border-line bg-subtle/50 px-3 py-2.5 text-xs text-muted">
            No groups connected yet. Connect and approve a group in Groups first, then assign it here.
          </p>
        ) : (
          <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-line p-2">
            {groups.map((g) => {
              const checked = selectedGroups.includes(g.chat_id);
              const blocked = !checked && selectedGroups.length >= maxGroups;
              return (
                <label
                  key={g.chat_id}
                  className={cx(
                    'flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm',
                    blocked ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-subtle',
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={blocked}
                    onChange={() => onToggleGroup(g.chat_id)}
                    className="size-4 accent-blue-600"
                  />
                  <span className="min-w-0 flex-1 truncate">{g.title}</span>
                  {!g.is_approved && <Badge tone="amber">Unapproved</Badge>}
                </label>
              );
            })}
          </div>
        )}
      </Field>

      <Field
        label="Assigned templates"
        counter={<span className="text-xs text-muted">{selectedTemplates.length} selected</span>}
        hint="Templates you share with this Admin. They can also create and edit their own templates."
      >
        {templates.length === 0 ? (
          <p className="rounded-xl border border-line bg-subtle/50 px-3 py-2.5 text-xs text-muted">No templates created yet.</p>
        ) : (
          <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-line p-2">
            {templates.map((t) => {
              const checked = selectedTemplates.includes(t.id);
              return (
                <label key={t.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-subtle">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggleTemplate(t.id)}
                    className="size-4 accent-blue-600"
                  />
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  <Badge tone={t.is_active ? 'green' : 'gray'}>{t.is_active ? 'Active' : 'Off'}</Badge>
                </label>
              );
            })}
          </div>
        )}
      </Field>
    </div>
  );
}

function ManagerTelegramPicker({
  admins,
  selectedAdminIds,
  onToggle,
  onSetAll,
}: {
  admins: AdminAccount[];
  selectedAdminIds: number[];
  onToggle: (id: number) => void;
  onSetAll: (ids: number[]) => void;
}) {
  return (
    <Field
      label="Connected Telegram visibility (Admins)"
      counter={
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted">{selectedAdminIds.length} selected</span>
          {admins.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => onSetAll(admins.map((a) => a.id))}
                className="font-medium text-accent hover:underline"
              >
                All
              </button>
              <button
                type="button"
                onClick={() => onSetAll([])}
                className="font-medium text-muted hover:text-ink hover:underline"
              >
                None
              </button>
            </>
          )}
        </div>
      }
      hint="Choose which Admins’ connected personal Telegram accounts this Manager can view. Leave empty to keep the Telegram menu hidden for this Manager."
    >
      {admins.length === 0 ? (
        <p className="rounded-xl border border-line bg-subtle/50 px-3 py-2.5 text-xs text-muted">
          No Admin accounts created yet. Create an Admin account first, then grant this Manager access here.
        </p>
      ) : (
        <div className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-line p-2">
          {admins.map((a) => {
            const checked = selectedAdminIds.includes(a.id);
            const tgHint = a.telegram_username
              ? `@${a.telegram_username}`
              : a.telegram_id
                ? `ID ${a.telegram_id}`
                : 'No Telegram set';
            return (
              <label key={a.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-subtle">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggle(a.id)}
                  className="size-4 accent-blue-600"
                />
                <span className="min-w-0 flex-1 truncate font-medium">{a.username}</span>
                <Badge tone={a.telegram_id || a.telegram_username ? 'blue' : 'gray'}>{tgHint}</Badge>
              </label>
            );
          })}
        </div>
      )}
    </Field>
  );
}

function ManagerTelegramModal({
  target,
  onClose,
  admins,
}: {
  target: AdminAccount | null;
  onClose: () => void;
  admins: AdminAccount[];
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  useEffect(() => {
    if (!target) return;
    setSelectedIds(target.telegram_admin_ids ?? []);
  }, [target]);

  const toggle = (id: number) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const save = useMutation({
    mutationFn: () =>
      api<AdminAccount>(`/users/${target!.id}`, {
        method: 'PATCH',
        body: { telegramAdminIds: selectedIds },
      }),
    onSuccess: (updated) => {
      toast.success(
        selectedIds.length > 0
          ? `Updated Telegram visibility for Manager “${updated.username}” (${selectedIds.length} Admin${selectedIds.length === 1 ? '' : 's'})`
          : `Removed Telegram access for Manager “${updated.username}”`,
      );
      client.invalidateQueries({ queryKey: ['users'] });
      onClose();
    },
    onError: toast.error,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      title={target ? `Telegram access · ${target.username}` : 'Telegram access'}
    >
      <form onSubmit={submit} className="space-y-4">
        <ManagerTelegramPicker
          admins={admins}
          selectedAdminIds={selectedIds}
          onToggle={toggle}
          onSetAll={setSelectedIds}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" icon={Send} loading={save.isPending}>
            Save Telegram access
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CreateUserModal({
  open,
  onClose,
  groups,
  templates,
  admins,
  canAssignElevatedRoles,
  defaultRole = 'admin',
}: {
  open: boolean;
  onClose: () => void;
  groups: Group[];
  templates: Template[];
  admins: AdminAccount[];
  canAssignElevatedRoles: boolean;
  defaultRole?: Role;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>(defaultRole);

  useEffect(() => {
    if (open) setRole(defaultRole);
  }, [open, defaultRole]);
  const [maxGroups, setMaxGroups] = useState(1);
  const [canViewMemberDetails, setCanViewMemberDetails] = useState(false);
  const [canScheduleMessages, setCanScheduleMessages] = useState(true);
  const [canBroadcastGroups, setCanBroadcastGroups] = useState(false);
  const [canManageGroupTemplates, setCanManageGroupTemplates] = useState(false);
  const [telegramId, setTelegramId] = useState('');
  const [telegramUsername, setTelegramUsername] = useState('');
  const [groupIds, setGroupIds] = useState<number[]>([]);
  const [templateIds, setTemplateIds] = useState<number[]>([]);
  const [telegramAdminIds, setTelegramAdminIds] = useState<number[]>([]);
  const [show, setShow] = useState(false);

  const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const effectiveRole: Role = canAssignElevatedRoles ? role : 'admin';

  const create = useMutation({
    mutationFn: () =>
      api<AdminAccount>('/users', {
        method: 'POST',
        body: {
          username: username.trim(),
          password,
          role: effectiveRole,
          maxGroups: effectiveRole === 'admin' ? maxGroups : 1,
          canViewMemberDetails: effectiveRole === 'admin' ? canViewMemberDetails : true,
          canScheduleMessages: effectiveRole === 'admin' ? canScheduleMessages : true,
          canBroadcastGroups: effectiveRole === 'admin' ? canBroadcastGroups : true,
          canManageGroupTemplates: effectiveRole === 'admin' ? canManageGroupTemplates : true,
          telegramId: effectiveRole === 'admin' && telegramId.trim() ? Number(telegramId.trim()) : null,
          telegramUsername: effectiveRole === 'admin' ? telegramUsername.trim() || null : null,
          groupIds: effectiveRole === 'admin' ? groupIds : [],
          templateIds: effectiveRole === 'admin' ? templateIds : [],
          telegramAdminIds: effectiveRole === 'manager' ? telegramAdminIds : [],
        },
      }),
    onSuccess: (created) => {
      toast.success(`Created ${ROLE_LABELS[created.role]} account “${created.username}”`);
      setUsername('');
      setPassword('');
      setRole('admin');
      setMaxGroups(1);
      setCanViewMemberDetails(false);
      setCanScheduleMessages(true);
      setCanBroadcastGroups(false);
      setCanManageGroupTemplates(false);
      setTelegramId('');
      setTelegramUsername('');
      setGroupIds([]);
      setTemplateIds([]);
      setTelegramAdminIds([]);
      setShow(false);
      client.invalidateQueries({ queryKey: ['users'] });
      client.invalidateQueries({ queryKey: ['groups'] });
      onClose();
    },
    onError: toast.error,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Modal open={open} onClose={onClose} title={canAssignElevatedRoles ? 'Add portal user' : 'Add Admin account'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Username" hint="2–50 characters: letters, numbers, dots, underscores, or hyphens.">
          <input
            className="field"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="e.g. client1"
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
        {canAssignElevatedRoles ? (
          <Field
            label="Role"
            hint={
              effectiveRole === 'admin'
                ? 'Client role under Manager: scoped strictly to assigned groups, permissions, and privacy settings.'
                : effectiveRole === 'manager'
                  ? 'Operational role below Super Admin: manages groups, chats, templates, logs, and Admin accounts (no Bots menu or system settings).'
                  : 'Top-level owner access to all bots, groups, templates, data, settings, and user management.'
            }
          >
            <select
              className="field"
              aria-label="Role"
              value={effectiveRole}
              onChange={(e) => setRole(e.target.value as Role)}
            >
              <option value="admin">Admin (client — under Manager)</option>
              <option value="manager">Manager (below Super Admin — no Bots)</option>
              <option value="super_admin">Super Admin (full access)</option>
            </select>
          </Field>
        ) : (
          <div className="flex items-center justify-between rounded-xl border border-line bg-subtle/40 px-3.5 py-2.5 text-sm">
            <span className="text-muted">Role</span>
            <Badge tone="gray">Admin (under Manager)</Badge>
          </div>
        )}

        {effectiveRole === 'manager' && canAssignElevatedRoles && (
          <ManagerTelegramPicker
            admins={admins}
            selectedAdminIds={telegramAdminIds}
            onToggle={(id) => setTelegramAdminIds((prev) => toggle(prev, id))}
            onSetAll={setTelegramAdminIds}
          />
        )}

        {effectiveRole === 'admin' && (
          <AssignmentPickers
            maxGroups={maxGroups}
            onMaxGroupsChange={setMaxGroups}
            canViewMemberDetails={canViewMemberDetails}
            onCanViewMemberDetailsChange={setCanViewMemberDetails}
            canScheduleMessages={canScheduleMessages}
            onCanScheduleMessagesChange={setCanScheduleMessages}
            canBroadcastGroups={canBroadcastGroups}
            onCanBroadcastGroupsChange={setCanBroadcastGroups}
            canManageGroupTemplates={canManageGroupTemplates}
            onCanManageGroupTemplatesChange={setCanManageGroupTemplates}
            telegramId={telegramId}
            onTelegramIdChange={setTelegramId}
            telegramUsername={telegramUsername}
            onTelegramUsernameChange={setTelegramUsername}
            groups={groups}
            templates={templates}
            selectedGroups={groupIds}
            onToggleGroup={(id) => setGroupIds((prev) => toggle(prev, id))}
            selectedTemplates={templateIds}
            onToggleTemplate={(id) => setTemplateIds((prev) => toggle(prev, id))}
          />
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" icon={UserPlus} loading={create.isPending} disabled={effectiveRole === 'admin' && groupIds.length > maxGroups}>
            {canAssignElevatedRoles ? 'Create user' : 'Create Admin'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function AccessModal({
  target,
  onClose,
  groups,
  templates,
}: {
  target: AdminAccount | null;
  onClose: () => void;
  groups: Group[];
  templates: Template[];
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [maxGroups, setMaxGroups] = useState(1);
  const [canViewMemberDetails, setCanViewMemberDetails] = useState(false);
  const [canScheduleMessages, setCanScheduleMessages] = useState(true);
  const [canBroadcastGroups, setCanBroadcastGroups] = useState(false);
  const [canManageGroupTemplates, setCanManageGroupTemplates] = useState(false);
  const [telegramId, setTelegramId] = useState('');
  const [telegramUsername, setTelegramUsername] = useState('');
  const [groupIds, setGroupIds] = useState<number[]>([]);
  const [templateIds, setTemplateIds] = useState<number[]>([]);

  useEffect(() => {
    if (!target) return;
    setMaxGroups(target.max_groups);
    setCanViewMemberDetails(target.can_view_member_details);
    setCanScheduleMessages(target.can_schedule_messages);
    setCanBroadcastGroups(Boolean(target.can_broadcast_groups));
    setCanManageGroupTemplates(Boolean(target.can_manage_group_templates));
    setTelegramId(target.telegram_id ? String(target.telegram_id) : '');
    setTelegramUsername(target.telegram_username ? `@${target.telegram_username}` : '');
    setGroupIds(target.group_ids ?? []);
    setTemplateIds(target.template_ids ?? []);
  }, [target]);

  const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const save = useMutation({
    mutationFn: () =>
      api<AdminAccount>(`/users/${target!.id}`, {
        method: 'PATCH',
        body: {
          maxGroups,
          canViewMemberDetails,
          canScheduleMessages,
          canBroadcastGroups,
          canManageGroupTemplates,
          telegramId: telegramId.trim() ? Number(telegramId.trim()) : null,
          telegramUsername: telegramUsername.trim() || null,
          groupIds,
          templateIds,
        },
      }),
    onSuccess: (updated) => {
      toast.success(`Updated permissions & access for “${updated.username}”`);
      client.invalidateQueries({ queryKey: ['users'] });
      client.invalidateQueries({ queryKey: ['groups'] });
      onClose();
    },
    onError: toast.error,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <Modal open={target !== null} onClose={onClose} title={target ? `Permissions & access · ${target.username}` : 'Permissions & access'}>
      <form onSubmit={submit} className="space-y-4">
        <AssignmentPickers
          maxGroups={maxGroups}
          onMaxGroupsChange={setMaxGroups}
          canViewMemberDetails={canViewMemberDetails}
          onCanViewMemberDetailsChange={setCanViewMemberDetails}
          canScheduleMessages={canScheduleMessages}
          onCanScheduleMessagesChange={setCanScheduleMessages}
          canBroadcastGroups={canBroadcastGroups}
          onCanBroadcastGroupsChange={setCanBroadcastGroups}
          canManageGroupTemplates={canManageGroupTemplates}
          onCanManageGroupTemplatesChange={setCanManageGroupTemplates}
          telegramId={telegramId}
          onTelegramIdChange={setTelegramId}
          telegramUsername={telegramUsername}
          onTelegramUsernameChange={setTelegramUsername}
          groups={groups}
          templates={templates}
          selectedGroups={groupIds}
          onToggleGroup={(id) => setGroupIds((prev) => toggle(prev, id))}
          selectedTemplates={templateIds}
          onToggleTemplate={(id) => setTemplateIds((prev) => toggle(prev, id))}
        />
        {groupIds.length > maxGroups && (
          <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
            Uncheck {groupIds.length - maxGroups} group{groupIds.length - maxGroups === 1 ? '' : 's'} or increase the max groups limit to at least {groupIds.length}.
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending} disabled={groupIds.length > maxGroups}>
            Save permissions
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
  const { user: currentUser, isSuperAdmin } = useAuth();
  const toast = useToast();
  const client = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [createDefaultRole, setCreateDefaultRole] = useState<Role>('admin');
  const [roleTab, setRoleTab] = useState<'all' | Role>('all');
  const [search, setSearch] = useState('');
  const [showRoleGuide, setShowRoleGuide] = useState(false);
  const [groupFilter, setGroupFilter] = useState('');
  const [accessTarget, setAccessTarget] = useState<AdminAccount | null>(null);
  const [managerTgTarget, setManagerTgTarget] = useState<AdminAccount | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminAccount | null>(null);

  const openCreate = (role: Role = 'admin') => {
    setCreateDefaultRole(role);
    setCreating(true);
  };

  const users = useQuery({ queryKey: ['users'], queryFn: () => api<AdminAccount[]>('/users') });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/groups') });
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api<Template[]>('/templates') });

  const groupMap = new Map((groups.data ?? []).map((g) => [g.chat_id, g.title]));
  const adminAccounts = (users.data ?? []).filter((u) => u.role === 'admin');
  const adminNameMap = new Map(adminAccounts.map((a) => [a.id, a.username]));

  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: number; role: Role }) => api<AdminAccount>(`/users/${id}`, { method: 'PATCH', body: { role } }),
    onSuccess: (updated) => {
      toast.success(`Updated “${updated.username}” to ${ROLE_LABELS[updated.role]}`);
      client.invalidateQueries({ queryKey: ['users'] });
    },
    onError: toast.error,
  });

  const allUsers = users.data ?? [];
  const superAdminCount = allUsers.filter((u) => u.role === 'super_admin').length;
  const managerCount = allUsers.filter((u) => u.role === 'manager').length;
  const adminCount = allUsers.filter((u) => u.role === 'admin').length;

  const q = search.trim().toLowerCase().replace(/^@/, '');
  const visibleUsers = allUsers.filter((u) => {
    if (groupFilter && !(u.group_ids ?? []).includes(Number(groupFilter))) return false;
    if (q) {
      const assignedGroupsText = (u.group_ids ?? [])
        .map((gid) => groupMap.get(gid) ?? '')
        .join(' ')
        .toLowerCase();
      const hit =
        u.username.toLowerCase().includes(q) ||
        Boolean(u.telegram_username && u.telegram_username.toLowerCase().includes(q)) ||
        Boolean(u.telegram_id && String(u.telegram_id).includes(q)) ||
        assignedGroupsText.includes(q);
      if (!hit) return false;
    }
    return true;
  });

  const superAdminsList = visibleUsers.filter((u) => u.role === 'super_admin');
  const managersList = visibleUsers.filter((u) => u.role === 'manager');
  const adminsList = visibleUsers.filter((u) => u.role === 'admin');

  const renderAccountRow = (account: AdminAccount) => {
    const isSelf = account.id === currentUser.id;
    const isLastSuper = account.role === 'super_admin' && superAdminCount <= 1;
    const lockRole = isSelf || isLastSuper;
    const assignedGroupNames = (account.group_ids ?? [])
      .map((gid) => groupMap.get(gid) ?? String(gid))
      .join(', ');
    const assignedBotNames = (account.bots ?? [])
      .map((b) => (b.username ? `@${b.username}` : b.name))
      .join(', ');
    const tgAdminNames = (account.telegram_admin_ids ?? []).map((aid) => adminNameMap.get(aid) ?? `#${aid}`);
    const tgPreview =
      tgAdminNames.length > 5
        ? `${tgAdminNames.slice(0, 5).join(', ')} +${tgAdminNames.length - 5} more`
        : tgAdminNames.join(', ');

    return (
      <li key={account.id} className="flex flex-wrap items-center gap-3 px-4 py-3.5 transition-colors hover:bg-subtle/35">
        <Avatar name={account.username} id={account.id} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-semibold">{account.username}</span>
            {isSelf && <Badge tone="green">You</Badge>}
            {account.role === 'manager' && isSuperAdmin && (
              <Badge tone={tgAdminNames.length > 0 ? 'blue' : 'gray'}>
                Telegram access: {tgAdminNames.length > 0 ? `${tgAdminNames.length} admin${tgAdminNames.length === 1 ? '' : 's'}` : 'None'}
              </Badge>
            )}
            {account.role === 'admin' && (
              <>
                {isSuperAdmin && (
                  <>
                    <Badge tone={(account.bots?.length ?? 0) > 0 ? 'blue' : 'gray'}>
                      Bots: {account.bots?.length ?? 0}
                    </Badge>
                    {(account.bots?.length ?? 0) > 0 && !account.telegram_username && (
                      <Badge tone="amber">Set Telegram @username</Badge>
                    )}
                  </>
                )}
                <Badge tone={(account.group_ids?.length ?? 0) >= account.max_groups ? 'amber' : 'gray'}>
                  Groups: {account.group_ids?.length ?? 0} / {account.max_groups}
                </Badge>
                <Badge tone={account.can_view_member_details ? 'green' : 'gray'}>
                  {account.can_view_member_details ? 'Details visible' : 'Details hidden'}
                </Badge>
                <Badge tone={account.can_schedule_messages ? 'blue' : 'gray'}>
                  {account.can_schedule_messages ? 'Scheduling on' : 'Scheduling off'}
                </Badge>
                <Badge tone={account.can_broadcast_groups ? 'blue' : 'gray'}>
                  {account.can_broadcast_groups ? 'Broadcast on' : 'Broadcast off'}
                </Badge>
                <Badge tone={account.can_manage_group_templates ? 'green' : 'gray'}>
                  {account.can_manage_group_templates ? 'Group templates on' : 'Group templates off'}
                </Badge>
                {(account.telegram_id || account.telegram_username) && (
                  <Badge tone="blue">Telegram menu on</Badge>
                )}
              </>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted" title={tgAdminNames.length > 5 ? `Telegram access: ${tgAdminNames.join(', ')}` : undefined}>
            Created {dateTime(account.created_at)}
            {account.role === 'manager' && isSuperAdmin && tgAdminNames.length > 0 && (
              <>
                {' · '}Telegram access: <span className="text-ink/85">{tgPreview}</span>
              </>
            )}
            {account.role === 'admin' && (
              <>
                {' · '}
                {account.telegram_id && `TG ID ${account.telegram_id} · `}
                {account.telegram_username && `Telegram @${account.telegram_username} · `}
                {isSuperAdmin && assignedBotNames && `Bots: ${assignedBotNames} · `}
                {assignedGroupNames ? `Assigned: ${assignedGroupNames}` : 'No groups assigned yet'}
                {(account.template_ids?.length ?? 0) > 0 &&
                  ` · ${account.template_ids.length} shared template${account.template_ids.length === 1 ? '' : 's'}`}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {account.role === 'admin' && (
            <Button variant="secondary" size="sm" icon={SlidersHorizontal} onClick={() => setAccessTarget(account)}>
              Permissions &amp; access
            </Button>
          )}

          {account.role === 'manager' && isSuperAdmin && (
            <Button variant="secondary" size="sm" icon={Send} onClick={() => setManagerTgTarget(account)}>
              Telegram access
            </Button>
          )}

          {isSuperAdmin && (
            <select
              className="field w-auto py-1.5 text-xs"
              aria-label={`Role for ${account.username}`}
              value={account.role}
              disabled={lockRole || changeRole.isPending}
              title={isSelf ? 'You cannot change your own role' : isLastSuper ? 'At least one Super Admin must remain' : 'Change role'}
              onChange={(e) => changeRole.mutate({ id: account.id, role: e.target.value as Role })}
            >
              <option value="admin">Admin</option>
              <option value="manager">Manager</option>
              <option value="super_admin">Super Admin</option>
            </select>
          )}

          <Button variant="secondary" size="sm" icon={KeyRound} onClick={() => setResetTarget(account)}>
            Reset password
          </Button>

          {!isSelf && !isLastSuper && (
            <ConfirmButton
              size="sm"
              icon={Trash2}
              aria-label={`Remove ${account.username}`}
              title={`Remove “${account.username}” from portal?`}
              message={`This removes “${account.username}” from the portal and signs them out immediately. Their account record remains archived safely in the database.`}
              confirmLabel="Remove user"
              onConfirm={async () => {
                try {
                  await api(`/users/${account.id}`, { method: 'DELETE' });
                  toast.success(`Removed account “${account.username}” from portal`);
                  client.invalidateQueries({ queryKey: ['users'] });
                  client.invalidateQueries({ queryKey: ['groups'] });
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
  };

  const roleSections: {
    role: Role;
    title: string;
    subtitle: string;
    icon: typeof Crown;
    headerClass: string;
    iconClass: string;
    badgeTone: 'blue' | 'green' | 'gray';
    items: AdminAccount[];
    addLabel?: string;
  }[] = isSuperAdmin
    ? [
        {
          role: 'super_admin',
          title: 'Super Admins',
          subtitle: 'Top-level owners · full system, bots & role control',
          icon: Crown,
          headerClass: 'border-b border-blue-500/20 bg-blue-500/6',
          iconClass: 'bg-blue-500/15 text-blue-600 dark:text-blue-300',
          badgeTone: 'blue',
          items: superAdminsList,
        },
        {
          role: 'manager',
          title: 'Managers',
          subtitle: 'Operational team · groups, chats, templates & assigned Telegram access',
          icon: UserCog,
          headerClass: 'border-b border-emerald-500/20 bg-emerald-500/6',
          iconClass: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
          badgeTone: 'green',
          items: managersList,
          addLabel: 'Add Manager',
        },
        {
          role: 'admin',
          title: 'Admins',
          subtitle: 'Client accounts · scoped groups, bots, privacy & personal Telegram',
          icon: UsersIcon,
          headerClass: 'border-b border-line bg-subtle/60',
          iconClass: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300',
          badgeTone: 'gray',
          items: adminsList,
          addLabel: 'Add Admin',
        },
      ]
    : [
        {
          role: 'admin',
          title: 'Admin Accounts',
          subtitle: 'Client accounts managed under your Manager role',
          icon: UsersIcon,
          headerClass: 'border-b border-line bg-subtle/60',
          iconClass: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300',
          badgeTone: 'gray',
          items: adminsList,
          addLabel: 'Add Admin',
        },
      ];

  const activeSections = roleSections.filter((s) => (roleTab === 'all' ? true : s.role === roleTab));

  return (
    <>
      <PageHeader
        title="Users & Roles"
        subtitle={
          isSuperAdmin
            ? 'Segregated by role: Super Admin → Manager → Admin · Click any role card or tab to filter'
            : 'Manage Admin accounts under your Manager role, group limits, and permissions'
        }
        actions={
          <div className="flex items-center gap-2">
            {isSuperAdmin && (
              <Button variant="secondary" size="sm" onClick={() => setShowRoleGuide((v) => !v)}>
                <span>Role guide</span>
                <ChevronDown className={cx('size-3.5 transition-transform', showRoleGuide && 'rotate-180')} />
              </Button>
            )}
            <Button icon={UserPlus} onClick={() => openCreate(roleTab === 'manager' ? 'manager' : 'admin')}>
              {isSuperAdmin ? 'Add user' : 'Add Admin'}
            </Button>
          </div>
        }
      />

      {/* Interactive Role Summary Cards for Super Admin */}
      {isSuperAdmin && (
        <div className="mb-5 grid gap-3 sm:grid-cols-3">
          {(
            [
              {
                role: 'super_admin' as Role,
                label: 'Super Admins',
                desc: 'Full system, Bots & settings',
                count: superAdminCount,
                icon: Crown,
                ring: 'border-blue-500/50 bg-blue-500/8',
                iconCls: 'bg-blue-500/15 text-blue-600 dark:text-blue-300',
              },
              {
                role: 'manager' as Role,
                label: 'Managers',
                desc: 'Groups, chats & assigned Telegrams',
                count: managerCount,
                icon: UserCog,
                ring: 'border-emerald-500/50 bg-emerald-500/8',
                iconCls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
              },
              {
                role: 'admin' as Role,
                label: 'Admins',
                desc: 'Scoped clients under Manager',
                count: adminCount,
                icon: UsersIcon,
                ring: 'border-indigo-500/50 bg-indigo-500/8',
                iconCls: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300',
              },
            ] as const
          ).map(({ role: r, label, desc, count, icon: Icon, ring, iconCls }) => {
            const active = roleTab === r;
            return (
              <button
                key={r}
                type="button"
                onClick={() => setRoleTab((prev) => (prev === r ? 'all' : r))}
                className={cx(
                  'card flex items-center gap-3.5 p-4 text-left transition-all hover:shadow-md',
                  active && ring,
                )}
              >
                <span className={cx('grid size-11 shrink-0 place-items-center rounded-xl', iconCls)}>
                  <Icon className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold">{label}</span>
                    <span className="text-xl font-bold tabular-nums">{count}</span>
                  </div>
                  <p className="truncate text-xs text-muted">{desc}</p>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Optional Collapsible Role Guide */}
      {showRoleGuide && isSuperAdmin && (
        <div className="mb-5 grid gap-4 md:grid-cols-3">
          <section className="card p-4">
            <div className="mb-2 flex items-center gap-2">
              <ShieldCheck className="size-4 text-blue-500" />
              <h3 className="text-sm font-semibold">1. Super Admin (Top)</h3>
            </div>
            <p className="text-xs text-muted">
              Manages Telegram bots &amp; tokens, creates Managers and Admins, controls Manager Telegram visibility, full Settings, and accesses all groups, chats, and logs.
            </p>
          </section>
          <section className="card p-4">
            <div className="mb-2 flex items-center gap-2">
              <UserCog className="size-4 text-emerald-500" />
              <h3 className="text-sm font-semibold">2. Manager</h3>
            </div>
            <p className="text-xs text-muted">
              Manages groups, templates, broadcasts, chats, logs, and Admin accounts below them. Views only the Admin Telegram accounts explicitly assigned by Super Admin.
            </p>
          </section>
          <section className="card p-4">
            <div className="mb-2 flex items-center gap-2">
              <Shield className="size-4 text-muted" />
              <h3 className="text-sm font-semibold">3. Admin (Under Manager)</h3>
            </div>
            <div className="space-y-1.5 text-xs">
              <ul className="space-y-1">
                {ADMIN_ALLOWED.slice(0, 2).map((item) => (
                  <li key={item} className="flex items-start gap-1.5 text-ink">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              <ul className="space-y-1">
                {ADMIN_RESTRICTED.slice(0, 2).map((item) => (
                  <li key={item} className="flex items-start gap-1.5 text-muted">
                    <X className="mt-0.5 size-3.5 shrink-0 text-rose-500" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      )}

      {/* Search + Role Tabs + Group Filter Toolbar */}
      {users.data && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          {isSuperAdmin && (
            <div className="flex flex-wrap items-center gap-1 rounded-xl border border-line bg-surface p-1">
              {(
                [
                  ['all', `All (${allUsers.length})`],
                  ['super_admin', `Super Admins (${superAdminCount})`],
                  ['manager', `Managers (${managerCount})`],
                  ['admin', `Admins (${adminCount})`],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setRoleTab(val)}
                  className={cx(
                    'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                    roleTab === val ? 'bg-accent text-white shadow-xs' : 'text-muted hover:text-ink',
                  )}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <div className="relative w-full sm:min-w-52 sm:flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
              <input
                className="field py-1.5 pr-8 pl-9 text-xs"
                placeholder="Search username, @telegram, or group…"
                aria-label="Search accounts"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted hover:text-ink"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>

            {(groups.data?.length ?? 0) > 0 && (
              <select
                className="field w-auto py-1.5 text-xs"
                aria-label="Filter accounts by assigned group"
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
              >
                <option value="">All groups</option>
                {groups.data!.map((g) => (
                  <option key={g.chat_id} value={g.chat_id}>
                    {g.title}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      )}

      {users.error && !users.data && <ErrorBox error={users.error} onRetry={() => users.refetch()} />}
      {users.isPending && (
        <div className="space-y-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      )}

      {/* Segregated Role Section Cards */}
      {users.data && (
        <div className="space-y-5">
          {activeSections.map((sec) => {
            const Icon = sec.icon;
            return (
              <section key={sec.role} className="card overflow-hidden">
                <div className={cx('flex flex-wrap items-center justify-between gap-3 px-4 py-3', sec.headerClass)}>
                  <div className="flex items-center gap-2.5">
                    <span className={cx('grid size-8 shrink-0 place-items-center rounded-lg', sec.iconClass)}>
                      <Icon className="size-4" />
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="text-sm font-semibold">{sec.title}</h2>
                        <Badge tone={sec.badgeTone}>{sec.items.length}</Badge>
                      </div>
                      <p className="text-xs text-muted">{sec.subtitle}</p>
                    </div>
                  </div>
                  {sec.addLabel && (
                    <Button variant="secondary" size="sm" icon={UserPlus} onClick={() => openCreate(sec.role)}>
                      {sec.addLabel}
                    </Button>
                  )}
                </div>

                {sec.items.length === 0 ? (
                  <p className="px-4 py-6 text-center text-xs text-muted">
                    {search || groupFilter ? `No ${sec.title.toLowerCase()} match your current filter.` : `No ${sec.title.toLowerCase()} yet.`}
                  </p>
                ) : (
                  <ul className="divide-y divide-line">{sec.items.map(renderAccountRow)}</ul>
                )}
              </section>
            );
          })}
        </div>
      )}

      <CreateUserModal
        open={creating}
        onClose={() => setCreating(false)}
        groups={groups.data ?? []}
        templates={templates.data ?? []}
        admins={adminAccounts}
        canAssignElevatedRoles={isSuperAdmin}
        defaultRole={createDefaultRole}
      />
      <AccessModal
        target={accessTarget}
        onClose={() => setAccessTarget(null)}
        groups={groups.data ?? []}
        templates={templates.data ?? []}
      />
      {isSuperAdmin && (
        <ManagerTelegramModal
          target={managerTgTarget}
          onClose={() => setManagerTgTarget(null)}
          admins={adminAccounts}
        />
      )}
      <ResetPasswordModal target={resetTarget} onClose={() => setResetTarget(null)} />
    </>
  );
}
