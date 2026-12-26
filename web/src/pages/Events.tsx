import { useCallback, useEffect, useState } from 'react';
import { api, fmtDateTime, type Rule, type RuleAction, type RuleEvent } from '../api.js';
import { useLive } from '../live.js';
import { describeAction } from '../rules/model.js';
import { Card, ErrorBox, PageTitle, Segmented } from '../ui.js';

const KINDS: Record<string, [string, string]> = {
  fired: ['Declanșată', 'bg-accent'],
  released: ['Revenită', 'bg-info'],
  action_ok: ['Executat', 'bg-good'],
  action_error: ['Eroare', 'bg-bad'],
  skipped: ['Sărită', 'bg-slate-500'],
};

const REASONS: Record<string, string> = {
  no_data: 'lipsesc date',
  stale_data: 'datele sunt prea vechi',
  cooldown: 'pauză între porniri',
  max_per_day: 'limita zilnică atinsă',
};

export function Events() {
  const { connectors, ruleTick } = useLive();
  const [events, setEvents] = useState<RuleEvent[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [filter, setFilter] = useState<'all' | 'actions' | 'problems'>('all');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [e, r] = await Promise.all([api.ruleEvents(200), api.rules()]);
      setEvents(e.events);
      setRules(r.rules);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, ruleTick]);

  const shown = events.filter((e) =>
    filter === 'all' ? true : filter === 'actions' ? e.kind === 'action_ok' : e.kind === 'action_error' || e.kind === 'skipped',
  );

  const text = (e: RuleEvent): string => {
    const d = e.detail;
    if (e.kind === 'skipped') return REASONS[String(d.reason)] ?? String(d.reason);
    if (d.action) {
      const what = describeAction(d.action as RuleAction, connectors);
      if (e.kind === 'action_error') return `${what}: ${String(d.error)}`;
      return d.dryRun ? `${what} (simulat, mod test)` : what;
    }
    if (d.error) return String(d.error);
    if (d.reason === 'data_lost') return `oprire de siguranță: au dispărut datele${d.dryRun ? ' (mod test)' : ''}`;
    return d.dryRun ? 'mod test' : '';
  };

  return (
    <div className="space-y-5">
      <PageTitle title="Jurnal" sub="Tot ce au decis și au făcut regulile." />
      <Segmented value={filter} onChange={setFilter} options={[['all', 'Toate'], ['actions', 'Comenzi'], ['problems', 'Probleme']]} />
      <ErrorBox error={error} />
      <Card>
        {shown.length === 0 && <div className="text-sm text-slate-500">Nimic de afișat.</div>}
        <ul className="divide-y divide-edge">
          {shown.map((e) => {
            const [label, color] = KINDS[e.kind] ?? [e.kind, 'bg-slate-500'];
            return (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
                <span className="text-xs tabular-nums text-slate-500">{fmtDateTime(e.ts)}</span>
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-full ${color}`} />
                  {label}
                </span>
                <span className="font-medium">{rules.find((r) => r.id === e.ruleId)?.name ?? `Regula ${e.ruleId ?? '—'}`}</span>
                <span className="text-slate-400">{text(e)}</span>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
