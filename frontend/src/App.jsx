import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { supabase } from './lib/supabase.js';
import { apiFetch } from './lib/api.js';
import { Layout } from './components/Layout.jsx';
import { Login } from './pages/Login.jsx';
import { Dashboard } from './pages/Dashboard.jsx';
import { Cases } from './pages/Cases.jsx';
import { ShipmentDetail } from './pages/ShipmentDetail.jsx';
import { VoiceCalls } from './pages/VoiceCalls.jsx';
import { AuditLogs } from './pages/AuditLogs.jsx';

const queryClient = new QueryClient();

function AuthenticatedApp() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  async function loadProfile() {
    if (!supabase) {
      setUser(null);
      setLoading(false);
      return;
    }
    const { data } = await supabase.auth.getSession();
    if (!data.session) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const me = await apiFetch('/auth/me');
      setUser(me.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadProfile();
  }, []);

  async function handleSignOut() {
    if (supabase) await supabase.auth.signOut();
    queryClient.clear();
    setUser(null);
  }

  if (loading) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        Verifying session...
      </main>
    );
  }

  if (!user) {
    return <Login onAuthenticated={loadProfile} />;
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout user={user} onSignOut={handleSignOut} />}>
          <Route index element={<Dashboard />} />
          <Route path="/cases" element={<Cases />} />
          <Route path="/shipments/:awb" element={<ShipmentDetail user={user} />} />
          <Route path="/voice-calls" element={<VoiceCalls />} />
          <Route
            path="/audit-logs"
            element={user.role === 'admin' ? <AuditLogs /> : <Navigate to="/" replace />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthenticatedApp />
    </QueryClientProvider>
  );
}
