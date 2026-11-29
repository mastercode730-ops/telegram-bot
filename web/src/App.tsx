import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ErrorBox } from './components/ui';
import { api, ApiError, setSignedOutHandler } from './lib/api';
import { AuthProvider, RequirePermission } from './lib/auth';
import type { AuthUser } from './lib/types';
import Dashboard from './pages/Dashboard';
import Groups from './pages/Groups';
import Inbox from './pages/Inbox';
import Login from './pages/Login';
import Logs from './pages/Logs';
import Members from './pages/Members';
import Schedules from './pages/Schedules';
import Settings from './pages/Settings';
import TemplateEditor from './pages/TemplateEditor';
import Templates from './pages/Templates';
import Users from './pages/Users';

type Me = AuthUser | null;

export default function App() {
  const client = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () =>
      api<Me>('/auth/me').catch((err) => {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }),
    staleTime: 30_000,
  });

  // Removes cached private data whenever the session ends.
  const signedOut = () => {
    client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    client.setQueryData(['me'], null);
  };
  useEffect(() => {
    setSignedOutHandler(signedOut);
  });

  if (me.isPending) {
    return (
      <div className="grid min-h-screen place-items-center">
        <LoaderCircle className="size-8 animate-spin text-accent" aria-label="Loading" />
      </div>
    );
  }
  if (me.isError) {
    return (
      <div className="mx-auto max-w-md p-6 pt-24">
        <ErrorBox error={me.error} onRetry={() => me.refetch()} />
      </div>
    );
  }
  if (!me.data) return <Login onLogin={(user) => client.setQueryData(['me'], user)} />;

  const logout = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    signedOut();
  };

  return (
    <AuthProvider user={me.data}>
      <Routes>
        <Route element={<Layout onLogout={logout} />}>
          <Route index element={<Dashboard />} />
          <Route path="inbox/:id?" element={<Inbox />} />
          <Route path="groups" element={<Groups />} />
          <Route path="templates" element={<Templates />} />
          <Route path="templates/:id" element={<TemplateEditor />} />
          <Route path="schedules" element={<Schedules />} />
          <Route path="members" element={<Members />} />
          <Route path="logs" element={<Logs />} />
          <Route
            path="users"
            element={
              <RequirePermission permission="users:manage">
                <Users />
              </RequirePermission>
            }
          />
          <Route
            path="settings"
            element={
              <RequirePermission permission="settings:manage">
                <Settings username={me.data.username} />
              </RequirePermission>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </AuthProvider>
  );
}
