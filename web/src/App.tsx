import { useCallback, useEffect, useState } from 'react';
import { api, type User } from './api.js';
import { Login } from './pages/Login.js';
import { Dashboard } from './pages/Dashboard.js';
import { Energy } from './pages/Energy.js';
import { Rules } from './pages/Rules.js';
import { Connectors } from './pages/Connectors.js';
import { DevicePage } from './pages/DevicePage.js';
import { Crons } from './pages/Crons.js';
import { Users } from './pages/Users.js';
import { Events } from './pages/Events.js';
import { btnGhostCls } from './ui.js';
import { InstallBanner, useInstallPrompt } from './InstallPrompt.js';

type Page = 'dashboard' | 'energy' | 'rules' | 'connectors' | 'device' | 'crons' | 'users' | 'events';

const NAV: { id: Page; label: string; adminOnly?: boolean }[] = [
  { id: 'dashboard', label: 'Panou live' },
  { id: 'energy', label: 'Energie' },
  { id: 'rules', label: 'Reguli' },
  { id: 'connectors', label: 'Conectori' },
  { id: 'events', label: 'Evenimente' },
  { id: 'crons', label: 'Cron / Tasks' },
  { id: 'users', label: 'Utilizatori', adminOnly: true },
];

export function App() {
  const [loading, setLoading] = useState(true);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [page, setPage] = useState<Page>('dashboard');
  const [deviceKey, setDeviceKey] = useState<string | null>(null);
  const install = useInstallPrompt();

  const refreshAuth = useCallback(async () => {
    try {
      const state = await api.authState();
      setSetupNeeded(state.setupNeeded);
      setUser(state.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  if (loading) {
    return <div className="mt-24 text-center text-slate-400">Se încarcă…</div>;
  }
  if (!user) {
    return <Login setupNeeded={setupNeeded} onDone={refreshAuth} />;
  }

  const isAdmin = user.role === 'admin';

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16">
      <header className="flex flex-wrap items-center gap-3 border-b border-edge py-4">
        <div className="text-xl font-bold">
          Home <span className="text-accent">Hub</span>
        </div>
        <nav className="flex flex-wrap gap-1">
          {NAV.filter((n) => !n.adminOnly || isAdmin).map((n) => (
            <button
              key={n.id}
              onClick={() => setPage(n.id)}
              className={`rounded-lg px-3 py-1.5 text-sm ${
                page === n.id || (page === 'device' && n.id === 'connectors')
                  ? 'bg-accent font-semibold text-black'
                  : 'text-slate-300 hover:bg-panel2'
              }`}
            >
              {n.label}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm text-slate-400">
          {!install.standalone && !install.visible && (
            <button className={btnGhostCls} onClick={install.open}>
              Instaleaza aplicatia
            </button>
          )}
          <span>
            {user.username} <span className="text-slate-600">({user.role})</span>
          </span>
          <button
            className={btnGhostCls}
            onClick={async () => {
              await api.logout();
              await refreshAuth();
            }}
          >
            Ieși
          </button>
        </div>
      </header>

      <main className="mt-6">
        <InstallBanner ctl={install} />
        {page === 'dashboard' && <Dashboard />}
        {page === 'energy' && <Energy />}
        {page === 'rules' && <Rules isAdmin={isAdmin} />}
        {page === 'connectors' && (
          <Connectors
            isAdmin={isAdmin}
            onOpen={(key) => {
              setDeviceKey(key);
              setPage('device');
            }}
          />
        )}
        {page === 'device' && deviceKey && (
          <DevicePage connectorKey={deviceKey} isAdmin={isAdmin} onBack={() => setPage('connectors')} />
        )}
        {page === 'events' && <Events />}
        {page === 'crons' && <Crons />}
        {page === 'users' && isAdmin && <Users currentUser={user} />}
      </main>
    </div>
  );
}
