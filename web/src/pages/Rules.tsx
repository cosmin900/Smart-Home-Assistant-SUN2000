import { useCallback, useEffect, useState } from 'react';
import { api, type Connector, type Rule, type RuleDefinition } from '../api.js';
import { btnCls, btnDangerCls, btnGhostCls, Card, ErrorBox, Field, inputCls } from '../ui.js';

const OPS = ['>', '>=', '<', '<=', '==', '!='];

interface Draft {
  name: string;
  enabled: boolean;
  dryRun: boolean;
  triggerKind: 'threshold' | 'state' | 'cron';
  metric: string;
  op: string;
  value: number;
  hysteresis: number;
  forS: number;
  cronExpr: string;
  stateEquals: number;
  conditions: { kind: 'metric' | 'time_window'; metric: string; op: string; value: number; from: string; to: string }[];
  actions: { type: 'log' | 'webhook' | 'connector.set'; message: string; url: string; method: 'GET' | 'POST'; connector: string; output: string; value: string }[];
  cooldownS: number;
  maxPerDay: number;
  requireFreshS: number;
}

function emptyDraft(): Draft {
  return {
    name: '',
    enabled: true,
    dryRun: true,
    triggerKind: 'threshold',
    metric: 'inverter.solar_surplus_w',
    op: '>',
    value: 3000,
    hysteresis: 500,
    forS: 300,
    cronExpr: '0 8 * * *',
    stateEquals: 1,
    conditions: [],
    actions: [{ type: 'log', message: '', url: '', method: 'POST', connector: '', output: 'switch', value: 'true' }],
    cooldownS: 600,
    maxPerDay: 0,
    requireFreshS: 180,
  };
}

function draftFromRule(rule: Rule): Draft {
  const d = emptyDraft();
  if (!rule.definition) return d;
  const def = rule.definition;
  d.name = rule.name;
  d.enabled = rule.enabled;
  d.dryRun = rule.dryRun;
  d.cooldownS = def.cooldownS;
  d.maxPerDay = def.maxPerDay;
  d.requireFreshS = def.requireFreshS;
  if (def.trigger.kind === 'threshold') {
    d.triggerKind = 'threshold';
    d.metric = def.trigger.metric;
    d.op = def.trigger.op;
    d.value = def.trigger.value;
    d.hysteresis = def.trigger.hysteresis;
    d.forS = def.trigger.forS;
  } else if (def.trigger.kind === 'state') {
    d.triggerKind = 'state';
    d.metric = def.trigger.metric;
    d.stateEquals = def.trigger.equals;
    d.forS = def.trigger.forS;
  } else {
    d.triggerKind = 'cron';
    d.cronExpr = def.trigger.expr;
  }
  d.conditions = def.conditions.map((c) =>
    c.kind === 'metric'
      ? { kind: 'metric', metric: c.metric, op: c.op, value: c.value, from: '08:00', to: '19:00' }
      : { kind: 'time_window', metric: '', op: '>', value: 0, from: c.from, to: c.to },
  );
  d.actions = def.actions.map((a) => {
    const base = { message: '', url: '', method: 'POST' as const, connector: '', output: 'switch', value: 'true' };
    if (a.type === 'log') return { ...base, type: 'log' as const, message: a.message ?? '' };
    if (a.type === 'webhook') return { ...base, type: 'webhook' as const, url: a.url, method: a.method };
    return { ...base, type: 'connector.set' as const, connector: a.connector, output: a.output, value: String(a.value) };
  });
  return d;
}

function draftToDefinition(d: Draft): RuleDefinition {
  const trigger: RuleDefinition['trigger'] =
    d.triggerKind === 'threshold'
      ? { kind: 'threshold', metric: d.metric, op: d.op, value: d.value, hysteresis: d.hysteresis, forS: d.forS }
      : d.triggerKind === 'state'
        ? { kind: 'state', metric: d.metric, equals: d.stateEquals, forS: d.forS }
        : { kind: 'cron', expr: d.cronExpr };
  return {
    trigger,
    conditions: d.conditions.map((c) =>
      c.kind === 'metric'
        ? { kind: 'metric' as const, metric: c.metric, op: c.op, value: c.value }
        : { kind: 'time_window' as const, from: c.from, to: c.to, days: [] },
    ),
    actions: d.actions.map((a) => {
      if (a.type === 'log') return { type: 'log' as const, message: a.message || undefined };
      if (a.type === 'webhook') return { type: 'webhook' as const, url: a.url, method: a.method };
      const parsed = a.value === 'true' ? true : a.value === 'false' ? false : Number.isNaN(Number(a.value)) ? a.value : Number(a.value);
      return { type: 'connector.set' as const, connector: a.connector, output: a.output, value: parsed };
    }),
    cooldownS: d.cooldownS,
    maxPerDay: d.maxPerDay,
    requireFreshS: d.requireFreshS,
  };
}

export function Rules(props: { isAdmin: boolean }) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [metrics, setMetrics] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);

  const load = useCallback(async () => {
    try {
      const [r, c, s] = await Promise.all([api.rules(), api.connectors(), api.status()]);
      setRules(r.rules);
      setConnectors(c.connectors);
      setMetrics(Object.keys(s.latest).sort());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!draft) return;
    setError(null);
    try {
      const body = { name: draft.name, enabled: draft.enabled, dryRun: draft.dryRun, definition: draftToDefinition(draft) };
      if (editingId) await api.updateRule(editingId, body);
      else await api.createRule(body);
      setDraft(null);
      setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const toggle = async (rule: Rule, patch: Partial<Rule>) => {
    await api.updateRule(rule.id, patch);
    await load();
  };

  const controlConnectors = connectors.filter((c) => c.access === 'control');

  return (
    <div className="space-y-6">
      <ErrorBox error={error} />
      <Card title="Reguli active">
        <div className="space-y-3">
          {rules.map((rule) => (
            <div key={rule.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-edge bg-panel2 px-3 py-2">
              <span className={`inline-block h-2.5 w-2.5 rounded-full ${rule.enabled ? 'bg-good' : 'bg-slate-600'}`} />
              <div className="min-w-48">
                <div className="font-medium">{rule.name}</div>
                <div className="text-xs text-slate-500">
                  {rule.definition
                    ? rule.definition.trigger.kind === 'cron'
                      ? `cron ${rule.definition.trigger.expr}`
                      : `${rule.definition.trigger.metric} ${rule.definition.trigger.kind === 'threshold' ? `${rule.definition.trigger.op} ${rule.definition.trigger.value}` : `= ${rule.definition.trigger.equals}`}`
                    : 'definiție invalidă'}
                </div>
              </div>
              {rule.dryRun && (
                <span className="rounded bg-amber-900/50 px-2 py-0.5 text-xs text-amber-300">dry-run (doar simulează)</span>
              )}
              <div className="ml-auto flex gap-2">
                {props.isAdmin && (
                  <>
                    <button className={btnGhostCls} onClick={() => void toggle(rule, { enabled: !rule.enabled })}>
                      {rule.enabled ? 'Dezactivează' : 'Activează'}
                    </button>
                    <button className={btnGhostCls} onClick={() => void toggle(rule, { dryRun: !rule.dryRun })}>
                      {rule.dryRun ? 'Treci pe real' : 'Treci pe dry-run'}
                    </button>
                    <button
                      className={btnGhostCls}
                      onClick={() => {
                        setEditingId(rule.id);
                        setDraft(draftFromRule(rule));
                      }}
                    >
                      Editează
                    </button>
                    <button
                      className={btnDangerCls}
                      onClick={async () => {
                        await api.deleteRule(rule.id);
                        await load();
                      }}
                    >
                      Șterge
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
          {rules.length === 0 && <div className="text-sm text-slate-500">Nicio regulă încă.</div>}
        </div>
        {props.isAdmin && !draft && (
          <button
            className={`${btnCls} mt-4`}
            onClick={() => {
              setEditingId(null);
              setDraft(emptyDraft());
            }}
          >
            + Regulă nouă
          </button>
        )}
      </Card>

      {draft && (
        <Card title={editingId ? 'Editează regula' : 'Regulă nouă'}>
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Nume">
              <input className={inputCls} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="Tip declanșator">
              <select className={inputCls} value={draft.triggerKind} onChange={(e) => setDraft({ ...draft, triggerKind: e.target.value as Draft['triggerKind'] })}>
                <option value="threshold">Prag (metrică)</option>
                <option value="state">Stare (metrică = valoare)</option>
                <option value="cron">Timp (cron)</option>
              </select>
            </Field>
            <div className="flex items-end gap-4 pb-1">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} /> Activă
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={draft.dryRun} onChange={(e) => setDraft({ ...draft, dryRun: e.target.checked })} /> Dry-run
              </label>
            </div>
          </div>

          {draft.triggerKind !== 'cron' ? (
            <div className="mt-4 grid gap-4 md:grid-cols-4">
              <Field label="Metrică">
                <input className={inputCls} list="metric-list" value={draft.metric} onChange={(e) => setDraft({ ...draft, metric: e.target.value })} />
                <datalist id="metric-list">
                  {metrics.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </Field>
              {draft.triggerKind === 'threshold' ? (
                <>
                  <Field label="Operator">
                    <select className={inputCls} value={draft.op} onChange={(e) => setDraft({ ...draft, op: e.target.value })}>
                      {OPS.map((op) => (
                        <option key={op}>{op}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Valoare prag">
                    <input className={inputCls} type="number" value={draft.value} onChange={(e) => setDraft({ ...draft, value: Number(e.target.value) })} />
                  </Field>
                  <Field label="Histerezis">
                    <input className={inputCls} type="number" value={draft.hysteresis} onChange={(e) => setDraft({ ...draft, hysteresis: Number(e.target.value) })} />
                  </Field>
                </>
              ) : (
                <Field label="Valoare stare (egal cu)">
                  <input className={inputCls} type="number" value={draft.stateEquals} onChange={(e) => setDraft({ ...draft, stateEquals: Number(e.target.value) })} />
                </Field>
              )}
              <Field label="Susținut (secunde)">
                <input className={inputCls} type="number" value={draft.forS} onChange={(e) => setDraft({ ...draft, forS: Number(e.target.value) })} />
              </Field>
            </div>
          ) : (
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <Field label="Expresie cron (min oră zi lună zi-săpt)">
                <input className={inputCls} value={draft.cronExpr} onChange={(e) => setDraft({ ...draft, cronExpr: e.target.value })} />
              </Field>
            </div>
          )}

          <div className="mt-6">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Condiții suplimentare (toate trebuie îndeplinite)</div>
            <div className="space-y-2">
              {draft.conditions.map((c, i) => (
                <div key={i} className="flex flex-wrap items-end gap-2">
                  <select
                    className={`${inputCls} w-40`}
                    value={c.kind}
                    onChange={(e) => {
                      const conditions = [...draft.conditions];
                      conditions[i] = { ...c, kind: e.target.value as 'metric' | 'time_window' };
                      setDraft({ ...draft, conditions });
                    }}
                  >
                    <option value="metric">Metrică</option>
                    <option value="time_window">Fereastră orară</option>
                  </select>
                  {c.kind === 'metric' ? (
                    <>
                      <input className={`${inputCls} w-64`} list="metric-list" value={c.metric} onChange={(e) => { const conditions = [...draft.conditions]; conditions[i] = { ...c, metric: e.target.value }; setDraft({ ...draft, conditions }); }} />
                      <select className={`${inputCls} w-24`} value={c.op} onChange={(e) => { const conditions = [...draft.conditions]; conditions[i] = { ...c, op: e.target.value }; setDraft({ ...draft, conditions }); }}>
                        {OPS.map((op) => (<option key={op}>{op}</option>))}
                      </select>
                      <input className={`${inputCls} w-32`} type="number" value={c.value} onChange={(e) => { const conditions = [...draft.conditions]; conditions[i] = { ...c, value: Number(e.target.value) }; setDraft({ ...draft, conditions }); }} />
                    </>
                  ) : (
                    <>
                      <input className={`${inputCls} w-32`} type="time" value={c.from} onChange={(e) => { const conditions = [...draft.conditions]; conditions[i] = { ...c, from: e.target.value }; setDraft({ ...draft, conditions }); }} />
                      <span className="pb-2 text-slate-400">→</span>
                      <input className={`${inputCls} w-32`} type="time" value={c.to} onChange={(e) => { const conditions = [...draft.conditions]; conditions[i] = { ...c, to: e.target.value }; setDraft({ ...draft, conditions }); }} />
                    </>
                  )}
                  <button className={btnDangerCls} onClick={() => setDraft({ ...draft, conditions: draft.conditions.filter((_, j) => j !== i) })}>−</button>
                </div>
              ))}
            </div>
            <button className={`${btnGhostCls} mt-2`} onClick={() => setDraft({ ...draft, conditions: [...draft.conditions, { kind: 'metric', metric: '', op: '>', value: 0, from: '08:00', to: '19:00' }] })}>
              + Condiție
            </button>
          </div>

          <div className="mt-6">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Acțiuni</div>
            <div className="space-y-2">
              {draft.actions.map((a, i) => (
                <div key={i} className="flex flex-wrap items-end gap-2">
                  <select
                    className={`${inputCls} w-44`}
                    value={a.type}
                    onChange={(e) => { const actions = [...draft.actions]; actions[i] = { ...a, type: e.target.value as Draft['actions'][number]['type'] }; setDraft({ ...draft, actions }); }}
                  >
                    <option value="log">Log</option>
                    <option value="webhook">Webhook</option>
                    <option value="connector.set">Comandă conector</option>
                  </select>
                  {a.type === 'log' && (
                    <input className={`${inputCls} w-80`} placeholder="Mesaj (opțional)" value={a.message} onChange={(e) => { const actions = [...draft.actions]; actions[i] = { ...a, message: e.target.value }; setDraft({ ...draft, actions }); }} />
                  )}
                  {a.type === 'webhook' && (
                    <>
                      <select className={`${inputCls} w-28`} value={a.method} onChange={(e) => { const actions = [...draft.actions]; actions[i] = { ...a, method: e.target.value as 'GET' | 'POST' }; setDraft({ ...draft, actions }); }}>
                        <option>POST</option>
                        <option>GET</option>
                      </select>
                      <input className={`${inputCls} w-96`} placeholder="https://…" value={a.url} onChange={(e) => { const actions = [...draft.actions]; actions[i] = { ...a, url: e.target.value }; setDraft({ ...draft, actions }); }} />
                    </>
                  )}
                  {a.type === 'connector.set' && (
                    <>
                      <select className={`${inputCls} w-52`} value={a.connector} onChange={(e) => { const actions = [...draft.actions]; actions[i] = { ...a, connector: e.target.value }; setDraft({ ...draft, actions }); }}>
                        <option value="">— alege conector cu control —</option>
                        {controlConnectors.map((c) => (
                          <option key={c.key} value={c.key}>{c.name} ({c.key})</option>
                        ))}
                      </select>
                      <input className={`${inputCls} w-32`} placeholder="ieșire" value={a.output} onChange={(e) => { const actions = [...draft.actions]; actions[i] = { ...a, output: e.target.value }; setDraft({ ...draft, actions }); }} />
                      <input className={`${inputCls} w-32`} placeholder="true / false / număr" value={a.value} onChange={(e) => { const actions = [...draft.actions]; actions[i] = { ...a, value: e.target.value }; setDraft({ ...draft, actions }); }} />
                    </>
                  )}
                  <button className={btnDangerCls} onClick={() => setDraft({ ...draft, actions: draft.actions.filter((_, j) => j !== i) })}>−</button>
                </div>
              ))}
            </div>
            <button className={`${btnGhostCls} mt-2`} onClick={() => setDraft({ ...draft, actions: [...draft.actions, { type: 'log', message: '', url: '', method: 'POST', connector: '', output: 'switch', value: 'true' }] })}>
              + Acțiune
            </button>
          </div>

          <div className="mt-6 grid gap-4 md:grid-cols-3">
            <Field label="Cooldown (secunde)">
              <input className={inputCls} type="number" value={draft.cooldownS} onChange={(e) => setDraft({ ...draft, cooldownS: Number(e.target.value) })} />
            </Field>
            <Field label="Max declanșări / zi (0 = nelimitat)">
              <input className={inputCls} type="number" value={draft.maxPerDay} onChange={(e) => setDraft({ ...draft, maxPerDay: Number(e.target.value) })} />
            </Field>
            <Field label="Date proaspete max (secunde)">
              <input className={inputCls} type="number" value={draft.requireFreshS} onChange={(e) => setDraft({ ...draft, requireFreshS: Number(e.target.value) })} />
            </Field>
          </div>

          <div className="mt-6 flex gap-2">
            <button className={btnCls} onClick={() => void save()}>Salvează regula</button>
            <button className={btnGhostCls} onClick={() => { setDraft(null); setEditingId(null); }}>Anulează</button>
          </div>
        </Card>
      )}
    </div>
  );
}
