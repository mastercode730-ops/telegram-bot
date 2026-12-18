import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ErrorBox } from './components/ui';
import { api, ApiError, setSignedOutHandler } from './lib/api';
import { AuthProvider, RequirePermission } from './lib/auth';
import type { AuthUser } from './lib/types';
import AuditLogs from './pages/AuditLogs';
import Bots from './pages/Bots';
import Broadcasts from './pages/Broadcasts';
import CallRoom from './pages/CallRoom';
import Dashboard from './pages/Dashboard';
import Groups from './pages/Groups';
import Inbox from './pages/Inbox';
import Login from './pages/Login';
import Logs from './pages/Logs';
import Members from './pages/Members';
import Schedules from './pages/Schedules';
import Settings from './pages/Settings';
import TelegramChats from './pages/TelegramChats';
import TemplateEditor from './pages/TemplateEditor';
import Templates from './pages/Templates';
import Users from './pages/Users';

type Me = AuthUser | null;

const LOGOUT_EVENT_KEY = 'auth:logout';

export default function App() {
  const location = useLocation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [notice, setNotice] = useState('');
  const isPublicCallRoute = location.pathname.startsWith('/call/');

  const me = useQuery({
    queryKey: ['me'],
    queryFn: () =>
      api<Me>('/auth/me').catch((err) => {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }),
    enabled: !isPublicCallRoute,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });

  // Removes cached private data and resets the URL whenever the session ends.
  const signedOut = useCallback(
    (reason: 'manual' | 'expired' = 'manual') => {
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
      client.setQueryData(['me'], null);
      setNotice(reason === 'expired' ? 'Your session expired. Please sign in again.' : '');
      navigate('/', { replace: true });
    },
    [client, navigate],
  );

  useEffect(() => {
    setSignedOutHandler(signedOut);
  }, [signedOut]);

  // Sync manual sign-out across all open browser tabs immediately.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOGOUT_EVENT_KEY) signedOut('manual');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [signedOut]);

  if (isPublicCallRoute) {
    return (
      <Routes>
        <Route path="/call/:roomId" element={<CallRoom />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    );
  }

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
  if (!me.data) {
    return (
      <Login
        notice={notice}
        onLogin={(user) => {
          // Clear any cached data from a previous account and always land cleanly on Dashboard.
          client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
          client.setQueryData(['me'], user);
          setNotice('');
          navigate('/', { replace: true });
        }}
      />
    );
  }

  const logout = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    try {
      localStorage.setItem(LOGOUT_EVENT_KEY, String(Date.now()));
    } catch {
      // Ignore storage errors.
    }
    signedOut('manual');
  };

  return (
    <AuthProvider user={me.data}>
      <Routes>
        <Route element={<Layout onLogout={logout} />}>
          <Route index element={<Dashboard />} />
          <Route path="inbox/:id?" element={<Inbox />} />
          <Route
            path="telegram"
            element={me.data.hasTelegramMenu ? <TelegramChats /> : <Navigate to="/" replace />}
          />
          <Route path="groups" element={<Groups />} />
          <Route path="templates" element={<Templates />} />
          <Route path="templates/:id" element={<TemplateEditor />} />
          <Route path="broadcasts" element={<Broadcasts />} />
          <Route path="schedules" element={<Schedules />} />
          <Route path="members" element={<Members />} />
          <Route path="logs" element={<Logs />} />
          <Route
            path="bots"
            element={
              <RequirePermission permission="bots:manage">
                <Bots />
              </RequirePermission>
            }
          />
          <Route
            path="users"
            element={
              <RequirePermission permission="users:manage">
                <Users />
              </RequirePermission>
            }
          />
          <Route
            path="audit-logs"
            element={
              <RequirePermission permission="audit:read">
                <AuditLogs />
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
