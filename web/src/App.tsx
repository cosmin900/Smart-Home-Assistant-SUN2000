import { useCallback, useEffect, useState } from 'react';
import { api, type User } from './api.js';
import { Icon, type IconName } from './icons.js';
import { InstallBanner, useInstallPrompt } from './InstallPrompt.js';
import { LiveProvider } from './live.js';
import { Connectors } from './pages/Connectors.js';
import { Dashboard } from './pages/Dashboard.js';
import { DevicePage } from './pages/DevicePage.js';
import { Events } from './pages/Events.js';
import { Graphs } from './pages/Graphs.js';
import { Login } from './pages/Login.js';
import { Rules } from './pages/Rules.js';
import { Settings } from './pages/Settings.js';
import { go, useRoute, type Page } from './route.js';

const NAV: { id: Page; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Acasă', icon: 'home' },
  { id: 'graphs', label: 'Grafice', icon: 'chart' },
  { id: 'rules', label: 'Reguli', icon: 'rules' },
  { id: 'devices', label: 'Dispozitive', icon: 'devices' },
  { id: 'events', label: 'Jurnal', icon: 'log' },
  { id: 'settings', label: 'Setări', icon: 'settings' },
];

export function App() {
  const [loading, setLoading] = useState(true);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const route = useRoute();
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

  if (loading) return <div className="mt-24 text-center text-slate-400">Se încarcă…</div>;
  if (!user) return <Login setupNeeded={setupNeeded} onDone={refreshAuth} />;

  const isAdmin = user.role === 'admin';
  const active = route.page === 'device' ? 'devices' : route.page;

  return (
    <LiveProvider>
      <div className="min-h-screen md:flex">
        <nav
          aria-label="Meniu principal"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-panel pb-[env(safe-area-inset-bottom)] md:sticky md:top-0 md:h-screen md:w-52 md:shrink-0 md:border-r md:border-t-0 md:p-3"
        >
          <div className="hidden px-3 py-3 text-xl font-bold md:block">
            Home <span className="text-accent">Hub</span>
          </div>
          <div className="flex md:flex-col md:gap-1">
            {NAV.map((n) => (
              <button
                key={n.id}
                onClick={() => go(n.id)}
                aria-current={active === n.id ? 'page' : undefined}
                className={`flex min-w-0 flex-1 flex-col items-center gap-1 py-2 text-[11px] md:flex-none md:flex-row md:gap-3 md:rounded-xl md:px-3 md:py-2.5 md:text-sm ${
                  active === n.id ? 'text-accent md:bg-panel2 md:font-semibold' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <Icon name={n.icon} />
                <span className="max-w-full truncate">{n.label}</span>
              </button>
            ))}
          </div>
        </nav>

        <main className="mx-auto w-full min-w-0 max-w-6xl px-4 pb-28 pt-5 md:px-6 md:pb-10">
          <InstallBanner ctl={install} />
          {route.page === 'home' && <Dashboard isAdmin={isAdmin} />}
          {route.page === 'graphs' && <Graphs focus={route.arg} />}
          {route.page === 'rules' && <Rules isAdmin={isAdmin} />}
          {route.page === 'devices' && <Connectors isAdmin={isAdmin} />}
          {route.page === 'device' && route.arg && <DevicePage key={route.arg} connectorKey={route.arg} isAdmin={isAdmin} />}
          {route.page === 'events' && <Events />}
          {route.page === 'settings' && (
            <Settings
              user={user}
              install={install}
              onLogout={async () => {
                await api.logout();
                await refreshAuth();
              }}
            />
          )}
        </main>
      </div>
    </LiveProvider>
  );
}
