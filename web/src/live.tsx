/** One shared live view of the hub: connectors, latest values and health. */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, subscribeLive, type Connector, type ConnectorHealth, type StatusResponse } from './api.js';

interface Live {
  latest: StatusResponse['latest'];
  connectors: Connector[];
  types: string[];
  loaded: boolean;
  error: string | null;
  /** Increments on every rule event, so lists can reload. */
  ruleTick: number;
  refresh: () => Promise<void>;
}

const LiveContext = createContext<Live | null>(null);

export function LiveProvider({ children }: { children: ReactNode }) {
  const [latest, setLatest] = useState<StatusResponse['latest']>({});
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ruleTick, setRuleTick] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const [c, s] = await Promise.all([api.connectors(), api.status()]);
      setConnectors(c.connectors);
      setTypes(c.types);
      setLatest(s.latest);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    const unsub = subscribeLive((msg) => {
      if (msg.type === 'samples') {
        const values = msg.values as Record<string, number>;
        const ts = msg.ts as number;
        setLatest((prev) => {
          const next = { ...prev };
          for (const [k, v] of Object.entries(values)) next[k] = { value: v, ts };
          return next;
        });
      } else if (msg.type === 'connector_state') {
        const health = msg.connectors as Record<string, ConnectorHealth>;
        setConnectors((prev) => prev.map((c) => ({ ...c, health: health[c.key] ?? c.health })));
      } else if (msg.type === 'rule_event') {
        setRuleTick((n) => n + 1);
      }
    });
    return () => {
      clearInterval(timer);
      unsub();
    };
  }, [refresh]);

  return (
    <LiveContext.Provider value={{ latest, connectors, types, loaded, error, ruleTick, refresh }}>
      {children}
    </LiveContext.Provider>
  );
}

export function useLive(): Live {
  const live = useContext(LiveContext);
  if (!live) throw new Error('useLive outside LiveProvider');
  return live;
}
