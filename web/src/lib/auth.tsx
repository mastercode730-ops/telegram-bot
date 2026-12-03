import { ShieldAlert } from 'lucide-react';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../components/ui';
import type { AuthUser, Permission, Role } from './types';

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: 'Super Admin',
  manager: 'Manager',
  admin: 'Admin',
};

interface AuthContextValue {
  user: AuthUser;
  isSuperAdmin: boolean;
  isManager: boolean;
  hasGlobalScope: boolean;
  canViewMemberDetails: boolean;
  canScheduleMessages: boolean;
  can: (permission: Permission) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ user, children }: { user: AuthUser; children: ReactNode }) {
  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isSuperAdmin: user.role === 'super_admin',
      isManager: user.role === 'manager',
      hasGlobalScope: user.role === 'super_admin' || user.role === 'manager',
      canViewMemberDetails: user.role !== 'admin' || user.canViewMemberDetails,
      canScheduleMessages: user.role !== 'admin' || user.canScheduleMessages,
      can: (permission) => user.permissions.includes(permission),
    }),
    [user],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export function RequirePermission({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can } = useAuth();
  if (can(permission)) return <>{children}</>;
  return (
    <div className="card mx-auto mt-12 flex max-w-md flex-col items-center p-8 text-center">
      <span className="mb-4 grid size-14 place-items-center rounded-2xl bg-rose-500/12 text-rose-600 dark:text-rose-300">
        <ShieldAlert className="size-7" />
      </span>
      <h1 className="text-lg font-semibold">Access restricted</h1>
      <p className="mt-1.5 text-sm text-muted">
        Your account does not have permission to access this section. Contact a Super Admin if you need changes here.
      </p>
      <Link to="/" tabIndex={-1} className="mt-5">
        <Button variant="secondary">Back to Dashboard</Button>
      </Link>
    </div>
  );
}
