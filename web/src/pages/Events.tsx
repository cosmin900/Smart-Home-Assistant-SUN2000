import { useCallback, useEffect, useState } from 'react';
import { api, fmtDateTime, type RuleEvent } from '../api.js';
import { btnGhostCls, Card } from '../ui.js';

const KIND_STYLE: Record<string, string> = {
  fired: 'text-accent',
  action_ok: 'text-good',
  action_error: 'text-bad',
  skipped: 'text-slate-500',
};

export function Events() {
  const [events, setEvents] = useState<RuleEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.ruleEvents(150);
      setEvents(res.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <Card title="Evenimente reguli (declanșări, acțiuni, săriri)">
      {error && <div className="mb-3 text-bad">{error}</div>}
      <div className="mb-3">
        <button className={btnGhostCls} onClick={() => void load()}>Reîncarcă</button>
      </div>
      <div className="space-y-1.5 text-sm">
        {events.map((ev) => (
          <div key={ev.id} className="flex flex-wrap gap-3 rounded-lg border border-edge bg-panel2 px-3 py-2">
            <span className="text-slate-500">{fmtDateTime(ev.ts)}</span>
            <span className={`font-semibold ${KIND_STYLE[ev.kind] ?? ''}`}>{ev.kind}</span>
            <span className="text-slate-400">regula #{ev.ruleId ?? '—'}</span>
            <span className="min-w-0 flex-1 truncate text-slate-400" title={JSON.stringify(ev.detail)}>
              {JSON.stringify(ev.detail)}
            </span>
          </div>
        ))}
        {events.length === 0 && <div className="text-slate-500">Niciun eveniment încă. Regulile își lasă aici fiecare decizie.</div>}
      </div>
    </Card>
  );
}
