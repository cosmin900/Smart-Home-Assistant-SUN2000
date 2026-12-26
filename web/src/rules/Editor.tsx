import { useState } from 'react';
import type { Connector } from '../api.js';
import { describeId, fmtMetric, fullLabel, splitId } from '../format.js';
import { useLive } from '../live.js';
import { btnCls, btnDangerCls, btnGhostCls, Card, ErrorBox, Field, inputCls, Segmented, Toggle } from '../ui.js';
import {
  buildCron, DAYS, fitsSimple, inverse, isTrue, metricOptions, newAction, newMetric, newTime, onlySwitchesOff, OPS, parseCron, toDefinition, describeRule,
  type ActionDraft, type CondDraft, type Draft, type LeafDraft, type MetricDraft,
} from './model.js';

interface Ctx {
  connectors: Connector[];
  metrics: string[];
}

function Truth({ value }: { value: boolean | null }) {
  const [cls, text] =
    value === null ? ['text-slate-500', '… fără date'] : value ? ['text-good', '✓ adevărat acum'] : ['text-slate-400', '✗ fals acum'];
  return <span className={`text-xs ${cls}`}>{text}</span>;
}

function MetricSelect(props: { value: string; onChange: (v: string) => void; ctx: Ctx; label: string }) {
  const { latest } = useLive();
  return (
    <select className={inputCls} aria-label={props.label} value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      <option value="">— alege valoarea —</option>
      {props.ctx.metrics.map((id) => (
        <option key={id} value={id}>
          {fullLabel(id, props.ctx.connectors)} ({fmtMetric(splitId(id).metric, latest[id]?.value)})
        </option>
      ))}
    </select>
  );
}

/** Seconds edited as a number plus a unit. */
function Duration({ value, onChange, label }: { value: number; onChange: (s: number) => void; label: string }) {
  const [unit, setUnit] = useState(value >= 3600 && value % 3600 === 0 ? 3600 : value % 60 === 0 ? 60 : 1);
  return (
    <div className="flex gap-2">
      <input className={`${inputCls} !w-24`} type="number" min={0} aria-label={label} value={value / unit}
        onChange={(e) => onChange(Math.max(0, Math.round(Number(e.target.value) * unit)))} />
      <select className={`${inputCls} !w-28`} aria-label={`${label} (unitate)`} value={unit} onChange={(e) => setUnit(Number(e.target.value))}>
        <option value={1}>secunde</option>
        <option value={60}>minute</option>
        <option value={3600}>ore</option>
      </select>
    </div>
  );
}

function DayPicker({ days, onChange }: { days: number[]; onChange: (d: number[]) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {DAYS.map(([d, label]) => (
        <button type="button" key={d} aria-pressed={days.includes(d)}
          onClick={() => onChange(days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort())}
          className={`h-9 w-9 rounded-lg text-xs ${days.includes(d) ? 'bg-accent font-semibold text-black' : 'border border-edge bg-panel2 text-slate-300'}`}>
          {label}
        </button>
      ))}
      <span className="ml-1 text-xs text-slate-500">{days.length === 0 ? 'în fiecare zi' : ''}</span>
    </div>
  );
}

function TimeRow({ c, onChange }: { c: Extract<LeafDraft, { kind: 'time_window' }>; onChange: (c: LeafDraft) => void }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>între orele</span>
        <input className={`${inputCls} !w-32`} type="time" aria-label="De la" value={c.from} onChange={(e) => onChange({ ...c, from: e.target.value })} />
        <span>și</span>
        <input className={`${inputCls} !w-32`} type="time" aria-label="Până la" value={c.to} onChange={(e) => onChange({ ...c, to: e.target.value })} />
      </div>
      <DayPicker days={c.days} onChange={(days) => onChange({ ...c, days })} />
    </div>
  );
}

function MetricRow({ c, onChange, ctx, advanced }: { c: MetricDraft; onChange: (c: MetricDraft) => void; ctx: Ctx; advanced: boolean }) {
  const info = c.metric ? describeId(c.metric) : null;
  const set = (patch: Partial<MetricDraft>) => onChange({ ...c, ...patch });
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_10rem_minmax(0,1fr)]">
        <MetricSelect label="Valoare verificată" value={c.metric} onChange={(metric) => set({ metric })} ctx={ctx} />
        <select className={inputCls} aria-label="Comparație" value={c.op} onChange={(e) => set({ op: e.target.value })}>
          {OPS.map(([op, label]) => (
            <option key={op} value={op}>
              este {label}
            </option>
          ))}
        </select>
        {info?.boolean ? (
          <select className={inputCls} aria-label="Stare" value={c.value} onChange={(e) => set({ value: e.target.value })}>
            <option value="">—</option>
            <option value="1">Da</option>
            <option value="0">Nu</option>
          </select>
        ) : (
          <div className="flex items-center gap-2">
            <input className={inputCls} type="number" step="any" inputMode="decimal"
              aria-label={c.valueMetric ? 'Diferență adăugată' : 'Prag'} placeholder={c.valueMetric ? '+ diferență (0)' : 'prag'}
              value={c.value} onChange={(e) => set({ value: e.target.value })} />
            <span className="text-sm text-slate-500">{info?.unit}</span>
          </div>
        )}
      </div>
      {advanced && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Compară cu altă valoare (ex. alt dispozitiv)">
            <select className={inputCls} value={c.valueMetric} onChange={(e) => set({ valueMetric: e.target.value })}>
              <option value="">— număr fix —</option>
              {ctx.metrics.filter((id) => id !== c.metric).map((id) => (
                <option key={id} value={id}>
                  {fullLabel(id, ctx.connectors)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Marjă (histerezis)" hint="Evită pornit/oprit repetat lângă prag">
            <input className={inputCls} type="number" min={0} step="any" value={c.hysteresis} placeholder="0" onChange={(e) => set({ hysteresis: e.target.value })} />
          </Field>
        </div>
      )}
    </div>
  );
}

function Leaf({ c, onChange, ctx }: { c: LeafDraft; onChange: (c: LeafDraft) => void; ctx: Ctx }) {
  return c.kind === 'metric' ? <MetricRow c={c} onChange={onChange} ctx={ctx} advanced /> : <TimeRow c={c} onChange={onChange} />;
}

function MatchSwitch({ value, onChange }: { value: 'all' | 'any'; onChange: (v: 'all' | 'any') => void }) {
  return (
    <Segmented value={value} onChange={onChange}
      options={[['all', 'TOATE (și)'], ['any', 'ORICARE (sau)']]} />
  );
}

function ConditionList({ d, set, ctx }: { d: Draft; set: (p: Partial<Draft>) => void; ctx: Ctx }) {
  const { latest } = useLive();
  const replace = (i: number, c: CondDraft) => set({ items: d.items.map((x, j) => (j === i ? c : x)) });
  return (
    <div className="space-y-3">
      {d.when === 'conditions' && d.items.length > 1 && <MatchSwitch value={d.match} onChange={(match) => set({ match })} />}
      {d.items.map((c, i) => (
        <div key={i} className="rounded-xl border border-edge bg-panel2/40 p-3">
          <div className="mb-2 flex items-center gap-2">
            <Truth value={isTrue(c, latest)} />
            <button type="button" className={`${btnDangerCls} ml-auto !min-h-0 !py-1 text-xs`} onClick={() => set({ items: d.items.filter((_, j) => j !== i) })}>
              Șterge
            </button>
          </div>
          {c.kind === 'group' ? (
            <div className="space-y-3 border-l-2 border-accent/50 pl-3">
              <MatchSwitch value={c.match} onChange={(match) => replace(i, { ...c, match })} />
              {c.items.map((item, k) => (
                <div key={k} className="space-y-1">
                  <Leaf c={item} ctx={ctx} onChange={(next) => replace(i, { ...c, items: c.items.map((x, j) => (j === k ? next : x)) })} />
                  <button type="button" className="text-xs text-red-300" onClick={() => replace(i, { ...c, items: c.items.filter((_, j) => j !== k) })}>
                    scoate din grup
                  </button>
                </div>
              ))}
              <div className="flex gap-2">
                <button type="button" className={btnGhostCls} onClick={() => replace(i, { ...c, items: [...c.items, newMetric()] })}>+ Valoare</button>
                <button type="button" className={btnGhostCls} onClick={() => replace(i, { ...c, items: [...c.items, newTime()] })}>+ Interval orar</button>
              </div>
            </div>
          ) : (
            <Leaf c={c} ctx={ctx} onChange={(next) => replace(i, next)} />
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnGhostCls} onClick={() => set({ items: [...d.items, newMetric()] })}>+ Valoare</button>
        <button type="button" className={btnGhostCls} onClick={() => set({ items: [...d.items, newTime()] })}>+ Interval orar</button>
        <button type="button" className={btnGhostCls} onClick={() => set({ items: [...d.items, { kind: 'group', match: 'any', items: [newMetric(), newMetric()] }] })}>
          + Grup (și / sau)
        </button>
      </div>
    </div>
  );
}

/** Device + command + value. */
function Command({ a, onChange, ctx }: { a: ActionDraft; onChange: (a: ActionDraft) => void; ctx: Ctx }) {
  const controllable = ctx.connectors.filter((c) => c.access === 'control');
  const target = ctx.connectors.find((c) => c.key === a.connector);
  const output = target?.outputs.find((o) => o.id === a.output);
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <select className={inputCls} aria-label="Dispozitiv" value={a.connector}
        onChange={(e) => {
          const next = ctx.connectors.find((c) => c.key === e.target.value);
          const first = next?.outputs[0];
          onChange({ ...a, connector: e.target.value, output: first?.id ?? '', value: first?.kind === 'number' ? '' : 'true' });
        }}>
        <option value="">— alege dispozitivul —</option>
        {controllable.map((c) => (
          <option key={c.key} value={c.key}>{c.name}</option>
        ))}
      </select>
      {target && target.outputs.length === 0 ? (
        <input className={inputCls} aria-label="Ieșire" placeholder="ieșire" value={a.output} onChange={(e) => onChange({ ...a, output: e.target.value })} />
      ) : (
        <select className={inputCls} aria-label="Comandă" value={a.output}
          onChange={(e) => onChange({ ...a, output: e.target.value, value: target?.outputs.find((o) => o.id === e.target.value)?.kind === 'number' ? '' : 'true' })}>
          <option value="">— comanda —</option>
          {target?.outputs.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
      )}
      {output?.kind === 'number' ? (
        <div className="flex items-center gap-2">
          <input className={inputCls} type="number" aria-label="Valoare" min={output.min} max={output.max} value={a.value} onChange={(e) => onChange({ ...a, value: e.target.value })} />
          <span className="text-sm text-slate-500">{output.unit}</span>
        </div>
      ) : (
        <select className={inputCls} aria-label="Stare dorită" value={a.value} onChange={(e) => onChange({ ...a, value: e.target.value })}>
          <option value="true">Pornește</option>
          <option value="false">Oprește</option>
          {a.value !== 'true' && a.value !== 'false' && <option value={a.value}>{a.value}</option>}
        </select>
      )}
    </div>
  );
}

function ActionList(props: { actions: ActionDraft[]; onChange: (a: ActionDraft[]) => void; ctx: Ctx }) {
  const { actions, onChange, ctx } = props;
  const replace = (i: number, a: ActionDraft) => onChange(actions.map((x, j) => (j === i ? a : x)));
  return (
    <div className="space-y-2">
      {actions.map((a, i) => (
        <div key={i} className="space-y-2 rounded-xl border border-edge bg-panel2/40 p-3">
          <div className="flex gap-2">
            <select className={`${inputCls} !w-52`} aria-label="Tip acțiune" value={a.type} onChange={(e) => replace(i, { ...a, type: e.target.value as ActionDraft['type'] })}>
              <option value="connector.set">Comandă dispozitiv</option>
              <option value="log">Notează în jurnal</option>
              <option value="webhook">Webhook</option>
            </select>
            <button type="button" className={`${btnDangerCls} ml-auto`} aria-label="Șterge acțiunea" onClick={() => onChange(actions.filter((_, j) => j !== i))}>✕</button>
          </div>
          {a.type === 'connector.set' && <Command a={a} ctx={ctx} onChange={(next) => replace(i, next)} />}
          {a.type === 'log' && (
            <input className={inputCls} placeholder="Mesaj (opțional)" value={a.message} onChange={(e) => replace(i, { ...a, message: e.target.value })} />
          )}
          {a.type === 'webhook' && (
            <div className="flex gap-2">
              <select className={`${inputCls} !w-28`} aria-label="Metodă" value={a.method} onChange={(e) => replace(i, { ...a, method: e.target.value as 'GET' | 'POST' })}>
                <option>POST</option>
                <option>GET</option>
              </select>
              <input className={inputCls} placeholder="https://…" aria-label="Adresă webhook" value={a.url} onChange={(e) => replace(i, { ...a, url: e.target.value })} />
            </div>
          )}
        </div>
      ))}
      <button type="button" className={btnGhostCls} onClick={() => onChange([...actions, newAction()])}>+ Acțiune</button>
    </div>
  );
}

function Step({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <span className="rounded-md bg-accent px-2 py-0.5 text-xs text-black">{n}</span>
        {title}
      </div>
      {children}
    </div>
  );
}

function SimpleForm({ d, set, ctx }: { d: Draft; set: (p: Partial<Draft>) => void; ctx: Ctx }) {
  const { latest } = useLive();
  const metricIndex = d.items.findIndex((c) => c.kind === 'metric');
  const timeIndex = d.items.findIndex((c) => c.kind === 'time_window');
  const metric = d.items[metricIndex] as MetricDraft | undefined;
  const time = d.items[timeIndex] as Extract<LeafDraft, { kind: 'time_window' }> | undefined;
  const replace = (i: number, c: CondDraft) => set({ items: d.items.map((x, j) => (j === i ? c : x)) });
  const action = d.actions[0];
  const output = ctx.connectors.find((c) => c.key === action.connector)?.outputs.find((o) => o.id === action.output);
  const canRevert = output?.kind !== 'number';

  return (
    <div className="space-y-6">
      <Step n="CÂND" title={metric ? 'această condiție este adevărată' : 'este în intervalul'}>
        <div className="space-y-3">
          {metric && (
            <>
              <MetricRow c={metric} ctx={ctx} advanced={false} onChange={(c) => replace(metricIndex, c)} />
              <Truth value={isTrue(metric, latest)} />
              {!['==', '!='].includes(metric.op) && !describeId(metric.metric || 'x.x').boolean && (
                <Field label="Marjă înainte de oprire" hint="Ex: pragul 20 și marja 1 → pornește sub 20, se oprește peste 21">
                  <input className={`${inputCls} !w-32`} type="number" min={0} step="any" placeholder="0" value={metric.hysteresis}
                    onChange={(e) => replace(metricIndex, { ...metric, hysteresis: e.target.value })} />
                </Field>
              )}
            </>
          )}
          {time ? (
            <div className="space-y-2">
              <TimeRow c={time} onChange={(c) => replace(timeIndex, c)} />
              {metric && (
                <button type="button" className="text-xs text-red-300" onClick={() => set({ items: d.items.filter((_, j) => j !== timeIndex) })}>
                  scoate intervalul orar
                </button>
              )}
            </div>
          ) : (
            <button type="button" className={btnGhostCls} onClick={() => set({ items: [...d.items, newTime()] })}>+ Doar între anumite ore</button>
          )}
          <Field label="Trebuie să țină cel puțin">
            <Duration label="Durată" value={d.forS} onChange={(forS) => set({ forS })} />
          </Field>
        </div>
      </Step>

      <Step n="ATUNCI" title="fă asta">
        <Command a={action} ctx={ctx} onChange={(next) => set({ actions: [next], elseActions: d.elseActions.length ? inverse([next]) : [] })} />
      </Step>

      {canRevert && (
        <Step n="ALTFEL" title="când nu mai e adevărată">
          <label className="flex items-center gap-3 text-sm">
            <Toggle label="Fă invers când nu mai e adevărată" checked={d.elseActions.length > 0}
              onChange={(on) => set({ elseActions: on ? inverse(d.actions) : [] })} />
            {action.value === 'false' ? 'Pornește la loc' : 'Oprește la loc'}
          </label>
          {d.elseActions.length > 0 && (
            <div className="mt-3">
              <Field label="După cât timp">
                <Duration label="Întârziere oprire" value={d.offForS} onChange={(offForS) => set({ offForS })} />
              </Field>
            </div>
          )}
        </Step>
      )}
    </div>
  );
}

function AdvancedForm({ d, set, ctx }: { d: Draft; set: (p: Partial<Draft>) => void; ctx: Ctx }) {
  const cron = parseCron(d.cronExpr);
  return (
    <div className="space-y-6">
      <Step n="CÂND" title="pornește regula">
        <div className="space-y-3">
          <Segmented value={d.when} onChange={(when) => set({ when, elseActions: when === 'cron' ? [] : d.elseActions })}
            options={[['conditions', 'Condiții'], ['cron', 'La o oră fixă']]} />
          {d.when === 'cron' && (
            <div className="space-y-2">
              {cron && (
                <>
                  <input className={`${inputCls} !w-32`} type="time" aria-label="Ora" value={cron.time} onChange={(e) => set({ cronExpr: buildCron(e.target.value, cron.days) })} />
                  <DayPicker days={cron.days} onChange={(days) => set({ cronExpr: buildCron(cron.time, days) })} />
                </>
              )}
              <Field label="Expresie cron (min oră zi lună zi-săpt)">
                <input className={`${inputCls} font-mono`} value={d.cronExpr} onChange={(e) => set({ cronExpr: e.target.value })} />
              </Field>
              <div className="text-sm text-slate-400">Se execută doar dacă și condițiile de mai jos sunt adevărate:</div>
            </div>
          )}
          <ConditionList d={d} set={set} ctx={ctx} />
          {d.when === 'conditions' && (
            <Field label="Condițiile trebuie să țină cel puțin">
              <Duration label="Durată" value={d.forS} onChange={(forS) => set({ forS })} />
            </Field>
          )}
        </div>
      </Step>

      <Step n="ATUNCI" title="execută">
        <ActionList actions={d.actions} ctx={ctx} onChange={(actions) => set({ actions })} />
      </Step>

      {d.when === 'conditions' && (
        <Step n="ALTFEL" title="când condițiile nu mai sunt adevărate">
          <div className="space-y-3">
            {d.elseActions.length === 0 && inverse(d.actions).length > 0 && (
              <button type="button" className={btnGhostCls} onClick={() => set({ elseActions: inverse(d.actions) })}>Fă invers comenzile de mai sus</button>
            )}
            <ActionList actions={d.elseActions} ctx={ctx} onChange={(elseActions) => set({ elseActions })} />
            {d.elseActions.length > 0 && (
              <Field label="Așteaptă înainte">
                <Duration label="Întârziere oprire" value={d.offForS} onChange={(offForS) => set({ offForS })} />
              </Field>
            )}
          </div>
        </Step>
      )}

      <details className="rounded-xl border border-edge p-3">
        <summary className="cursor-pointer text-sm text-slate-400">Siguranțe</summary>
        <div className="mt-3 grid gap-4 md:grid-cols-3">
          <Field label="Pauză minimă între porniri">
            <Duration label="Pauză" value={d.cooldownS} onChange={(cooldownS) => set({ cooldownS })} />
          </Field>
          <Field label="Maxim porniri pe zi" hint="0 = nelimitat">
            <input className={inputCls} type="number" min={0} value={d.maxPerDay} onChange={(e) => set({ maxPerDay: Number(e.target.value) })} />
          </Field>
          <Field label="Ignoră date mai vechi de" hint="0 = fără limită">
            <Duration label="Vechime maximă" value={d.requireFreshS} onChange={(requireFreshS) => set({ requireFreshS })} />
          </Field>
        </div>
      </details>
    </div>
  );
}

export function RuleEditor(props: { initial: Draft; isNew: boolean; onSave: (d: Draft) => Promise<void>; onCancel: () => void }) {
  const { connectors, latest } = useLive();
  const [d, setDraft] = useState(props.initial);
  const [advanced, setAdvanced] = useState(() => !fitsSimple(props.initial));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Draft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const ctx: Ctx = { connectors, metrics: metricOptions(latest, d) };
  const simpleOk = fitsSimple(d);

  let preview: ReturnType<typeof describeRule> | null = null;
  try {
    preview = describeRule(toDefinition(d), connectors);
  } catch {
    // incomplete rule: no preview yet
  }

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await props.onSave(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={props.isNew ? 'Regulă nouă' : 'Editează regula'}
      actions={
        <Segmented value={advanced || !simpleOk ? 'advanced' : 'simple'}
          options={[['simple', 'Simplu'], ['advanced', 'Avansat']]}
          onChange={(v) => {
            if (v === 'simple' && !simpleOk) setError('Regula are elemente care există doar în modul Avansat.');
            else {
              setError(null);
              setAdvanced(v === 'advanced');
            }
          }} />
      }>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Numele regulii">
          <input className={inputCls} required placeholder="ex. Încălzire living" value={d.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>

        {!connectors.some((c) => c.access === 'control') && (
          <div className="rounded-xl border border-amber-900 bg-amber-950/40 px-3 py-2 text-sm text-amber-200">
            Niciun dispozitiv nu acceptă comenzi încă. Senzorii pot fi folosiți în condiții; ca să pornești ceva, adaugă o priză
            sau un aparat și activează „Permite comenzi”.
          </div>
        )}

        {advanced || !simpleOk ? <AdvancedForm d={d} set={set} ctx={ctx} /> : <SimpleForm d={d} set={set} ctx={ctx} />}

        {d.when === 'conditions' && onlySwitchesOff(d.elseActions) && d.items.some((c) => c.kind !== 'time_window') && (
          <label className="flex items-center gap-3 text-sm">
            <Toggle label="Oprește dacă dispar datele" checked={d.failSafe} onChange={(failSafe) => set({ failSafe })} />
            <span>
              Oprește dacă dispar datele{' '}
              <span className="text-slate-500">— senzor fără baterie sau gateway oprit (recomandat la încălzire)</span>
            </span>
          </label>
        )}

        {preview && (
          <div className="rounded-xl bg-panel2 px-3 py-3 text-sm">
            <div>{preview.when} → <b>{preview.then}</b></div>
            {preview.otherwise && <div className="text-slate-400">altfel → {preview.otherwise}</div>}
          </div>
        )}

        <label className="flex items-center gap-3 text-sm">
          <Toggle label="Mod test" checked={d.dryRun} onChange={(dryRun) => set({ dryRun })} />
          <span>
            Mod test <span className="text-slate-500">— doar notează în jurnal ce ar face, fără să comande nimic</span>
          </span>
        </label>

        <ErrorBox error={error} />
        <div className="flex gap-2">
          <button className={btnCls} disabled={busy}>{busy ? 'Se salvează…' : 'Salvează regula'}</button>
          <button type="button" className={btnGhostCls} onClick={props.onCancel}>Anulează</button>
        </div>
      </form>
    </Card>
  );
}
