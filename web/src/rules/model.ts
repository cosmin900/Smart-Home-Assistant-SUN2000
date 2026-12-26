/** Editable form of a rule, conversion to/from the stored definition, and plain-language summaries. */
import type { Condition, Connector, LeafCondition, Rule, RuleAction, RuleDefinition } from '../api.js';
import { describeId, fmtUnit, fullLabel, splitId } from '../format.js';

export type Latest = Record<string, { value: number; ts: number }>;

export interface MetricDraft {
  kind: 'metric';
  metric: string;
  op: string;
  value: string;
  /** Empty = compare with a fixed number. */
  valueMetric: string;
  hysteresis: string;
}
export interface TimeDraft {
  kind: 'time_window';
  from: string;
  to: string;
  days: number[];
}
export type LeafDraft = MetricDraft | TimeDraft;
export interface GroupDraft {
  kind: 'group';
  match: 'all' | 'any';
  items: LeafDraft[];
}
export type CondDraft = LeafDraft | GroupDraft;

export interface ActionDraft {
  type: 'connector.set' | 'log' | 'webhook';
  connector: string;
  output: string;
  value: string;
  message: string;
  url: string;
  method: 'GET' | 'POST';
}

export interface Draft {
  name: string;
  enabled: boolean;
  dryRun: boolean;
  when: 'conditions' | 'cron';
  match: 'all' | 'any';
  items: CondDraft[];
  cronExpr: string;
  forS: number;
  offForS: number;
  /** Run the "off" commands if the sensor data disappears. */
  failSafe: boolean;
  actions: ActionDraft[];
  elseActions: ActionDraft[];
  cooldownS: number;
  maxPerDay: number;
  requireFreshS: number;
  /** Extra AND conditions saved next to a logic trigger; kept unchanged. */
  extra: Condition[];
}

export const OPS: [string, string][] = [
  ['>', 'peste'],
  ['<', 'sub'],
  ['>=', 'cel puțin'],
  ['<=', 'cel mult'],
  ['==', 'egal cu'],
  ['!=', 'diferit de'],
];

export const newMetric = (metric = ''): MetricDraft => ({ kind: 'metric', metric, op: '>', value: '', valueMetric: '', hysteresis: '' });
export const newTime = (): TimeDraft => ({ kind: 'time_window', from: '08:00', to: '22:00', days: [] });
export const newAction = (connector = '', output = '', value = 'true'): ActionDraft => ({
  type: 'connector.set',
  connector,
  output,
  value,
  message: '',
  url: '',
  method: 'POST',
});

export function emptyDraft(): Draft {
  return {
    name: '',
    enabled: true,
    dryRun: true,
    when: 'conditions',
    match: 'all',
    items: [newMetric()],
    cronExpr: '0 8 * * *',
    forS: 60,
    offForS: 60,
    failSafe: true,
    actions: [newAction()],
    elseActions: [],
    cooldownS: 300,
    maxPerDay: 0,
    // Sensors report less often than the inverter; allow some silence.
    requireFreshS: 180,
    extra: [],
  };
}

/** The opposite command: on <-> off. Numbers have no opposite. */
export function inverse(actions: ActionDraft[]): ActionDraft[] {
  return actions
    .filter((a) => a.type === 'connector.set' && (a.value === 'true' || a.value === 'false'))
    .map((a) => ({ ...a, value: a.value === 'true' ? 'false' : 'true' }));
}

function leafDraft(c: LeafCondition): LeafDraft {
  if (c.kind === 'time_window') return { kind: 'time_window', from: c.from, to: c.to, days: c.days };
  return {
    kind: 'metric',
    metric: c.metric,
    op: c.op,
    value: String(c.value),
    valueMetric: c.valueMetric ?? '',
    hysteresis: c.hysteresis ? String(c.hysteresis) : '',
  };
}

function condDraft(c: Condition): CondDraft {
  return c.kind === 'group' ? { kind: 'group', match: c.match, items: c.items.map(leafDraft) } : leafDraft(c);
}

function actionDraft(a: RuleAction): ActionDraft {
  const base = newAction();
  if (a.type === 'log') return { ...base, type: 'log', message: a.message ?? '' };
  if (a.type === 'webhook') return { ...base, type: 'webhook', url: a.url, method: a.method };
  return { ...base, connector: a.connector, output: a.output, value: String(a.value) };
}

export function draftFromRule(rule: Rule): Draft {
  const d = emptyDraft();
  const def = rule.definition;
  d.name = rule.name;
  d.enabled = rule.enabled;
  d.dryRun = rule.dryRun;
  if (!def) return d;
  d.cooldownS = def.cooldownS;
  d.maxPerDay = def.maxPerDay;
  d.requireFreshS = def.requireFreshS;
  d.offForS = def.offForS;
  d.failSafe = def.releaseOnStale;
  d.actions = def.actions.map(actionDraft);
  d.elseActions = def.elseActions.map(actionDraft);
  const t = def.trigger;
  if (t.kind === 'cron') {
    d.when = 'cron';
    d.cronExpr = t.expr;
    d.forS = 0;
    d.items = def.conditions.map(condDraft);
    return d;
  }
  d.forS = t.forS;
  if (t.kind === 'logic') {
    d.match = t.match;
    d.items = t.items.map(condDraft);
    d.extra = def.conditions;
    return d;
  }
  const first: MetricDraft =
    t.kind === 'threshold'
      ? { ...newMetric(t.metric), op: t.op, value: String(t.value), hysteresis: t.hysteresis ? String(t.hysteresis) : '' }
      : { ...newMetric(t.metric), op: '==', value: String(t.equals) };
  d.items = [first, ...def.conditions.map(condDraft)];
  return d;
}

function num(text: string, what: string): number {
  const n = Number(text.replace(',', '.'));
  if (text.trim() === '' || !Number.isFinite(n)) throw new Error(`Completează un număr la ${what}.`);
  return n;
}

function leaf(c: LeafDraft): LeafCondition {
  if (c.kind === 'time_window') return c;
  if (!c.metric) throw new Error('Alege ce valoare verifică fiecare condiție.');
  return {
    kind: 'metric',
    metric: c.metric,
    op: c.op,
    // Against another value, an empty number means "no offset".
    value: c.valueMetric && c.value.trim() === '' ? 0 : num(c.value, 'condiție'),
    ...(c.valueMetric ? { valueMetric: c.valueMetric } : {}),
    ...(c.hysteresis.trim() ? { hysteresis: num(c.hysteresis, 'marjă') } : {}),
  };
}

function condition(c: CondDraft): Condition {
  if (c.kind !== 'group') return leaf(c);
  if (c.items.length === 0) throw new Error('Un grup trebuie să aibă cel puțin o condiție.');
  return { kind: 'group', match: c.match, items: c.items.map(leaf) };
}

function action(a: ActionDraft): RuleAction {
  if (a.type === 'log') return { type: 'log', message: a.message || undefined };
  if (a.type === 'webhook') return { type: 'webhook', url: a.url, method: a.method };
  if (!a.connector || !a.output) throw new Error('Alege dispozitivul și comanda pentru fiecare acțiune.');
  const value =
    a.value === 'true' ? true : a.value === 'false' ? false : Number.isNaN(Number(a.value)) ? a.value : Number(a.value);
  if (value === '') throw new Error('Completează valoarea comenzii.');
  return { type: 'connector.set', connector: a.connector, output: a.output, value };
}

/** The data-loss safety only ever switches things off, never on. */
export const onlySwitchesOff = (actions: ActionDraft[]) =>
  actions.length > 0 && actions.every((a) => a.type !== 'connector.set' || a.value === 'false');

export function toDefinition(d: Draft): RuleDefinition {
  if (d.actions.length === 0) throw new Error('Adaugă cel puțin o acțiune.');
  const cron = d.when === 'cron';
  if (!cron && d.items.length === 0) throw new Error('Adaugă cel puțin o condiție.');
  return {
    trigger: cron
      ? { kind: 'cron', expr: d.cronExpr }
      : { kind: 'logic', match: d.match, items: d.items.map(condition), forS: d.forS },
    conditions: cron ? d.items.map(condition) : d.extra,
    actions: d.actions.map(action),
    elseActions: cron ? [] : d.elseActions.map(action),
    offForS: d.offForS,
    releaseOnStale: !cron && d.failSafe && onlySwitchesOff(d.elseActions),
    cooldownS: d.cooldownS,
    maxPerDay: d.maxPerDay,
    requireFreshS: d.requireFreshS,
  };
}

/** Is a condition true right now? null = not enough data. Time uses this device's clock. */
export function isTrue(c: CondDraft, latest: Latest, match: 'all' | 'any' = 'all'): boolean | null {
  if (c.kind === 'group') {
    const results = c.items.map((i) => isTrue(i, latest, match));
    if (results.length === 0 || results.includes(null)) return null;
    return c.match === 'any' ? results.some(Boolean) : results.every(Boolean);
  }
  if (c.kind === 'time_window') {
    const now = new Date();
    if (c.days.length > 0 && !c.days.includes(now.getDay())) return false;
    const hhmm = now.toTimeString().slice(0, 5);
    return c.from <= c.to ? hhmm >= c.from && hhmm < c.to : hhmm >= c.from || hhmm < c.to;
  }
  const left = latest[c.metric]?.value;
  const other = c.valueMetric ? latest[c.valueMetric]?.value : 0;
  const offset = c.valueMetric && c.value.trim() === '' ? 0 : Number(c.value.replace(',', '.'));
  if (left === undefined || other === undefined || (!c.valueMetric && c.value.trim() === '') || Number.isNaN(offset)) {
    return null;
  }
  const right = other + offset;
  switch (c.op) {
    case '>':
      return left > right;
    case '>=':
      return left >= right;
    case '<':
      return left < right;
    case '<=':
      return left <= right;
    case '==':
      return left === right;
    default:
      return left !== right;
  }
}

const DAY_NAMES = ['Du', 'Lu', 'Ma', 'Mi', 'Jo', 'Vi', 'Sâ'];
export const DAYS: [number, string][] = [1, 2, 3, 4, 5, 6, 0].map((d) => [d, DAY_NAMES[d]]);

function describeCondition(c: Condition, connectors: Connector[]): string {
  if (c.kind === 'group') {
    return `(${c.items.map((i) => describeCondition(i, connectors)).join(c.match === 'any' ? ' sau ' : ' și ')})`;
  }
  if (c.kind === 'time_window') {
    const days = c.days.length ? ` (${c.days.map((d) => DAY_NAMES[d]).join(', ')})` : '';
    return `între ${c.from} și ${c.to}${days}`;
  }
  const info = describeId(c.metric);
  const op = OPS.find(([o]) => o === c.op)?.[1] ?? c.op;
  let right: string;
  if (c.valueMetric) {
    const offset = c.value ? ` ${c.value > 0 ? '+' : '−'} ${fmtUnit(Math.abs(c.value), info.unit, info.digits)}` : '';
    right = `${fullLabel(c.valueMetric, connectors)}${offset}`;
  } else if (info.boolean) {
    right = c.value >= 1 ? 'Da' : 'Nu';
  } else {
    right = fmtUnit(c.value, info.unit, Number.isInteger(c.value) ? 0 : 1);
  }
  return `${fullLabel(c.metric, connectors)} ${op} ${right}`;
}

export function describeAction(a: RuleAction, connectors: Connector[]): string {
  if (a.type === 'log') return 'notează în jurnal';
  if (a.type === 'webhook') return 'apelează un webhook';
  const c = connectors.find((x) => x.key === a.connector);
  const out = c?.outputs.find((o) => o.id === a.output);
  const name = c?.name ?? a.connector;
  if (a.value === true || a.value === false) {
    const extra = out && out.id !== 'switch' && out.id !== 'power' ? ` (${out.label})` : '';
    return `${a.value ? 'pornește' : 'oprește'} ${name}${extra}`;
  }
  return `${name}: ${out?.label ?? a.output} = ${a.value}${out?.unit ? ` ${out.unit}` : ''}`;
}

export function describeRule(def: RuleDefinition, connectors: Connector[]): { when: string; then: string; otherwise: string } {
  const t = def.trigger;
  const extra = def.conditions.map((c) => describeCondition(c, connectors));
  let when: string;
  if (t.kind === 'cron') {
    when = [`La programul ${cronText(t.expr)}`, ...extra].join(' și ');
  } else {
    let main: string;
    if (t.kind === 'logic') {
      const parts = t.items.map((c) => describeCondition(c, connectors));
      main = parts.join(t.match === 'any' ? ' sau ' : ' și ');
      if (t.match === 'any' && extra.length) main = `(${main})`;
    } else {
      main = describeCondition(
        t.kind === 'threshold'
          ? { kind: 'metric', metric: t.metric, op: t.op, value: t.value }
          : { kind: 'metric', metric: t.metric, op: '==', value: t.equals },
        connectors,
      );
    }
    when = `Când ${[main, ...extra].join(' și ')}${t.forS ? ` timp de ${duration(t.forS)}` : ''}`;
  }
  return {
    when,
    then: def.actions.map((a) => describeAction(a, connectors)).join(', '),
    otherwise: def.elseActions.map((a) => describeAction(a, connectors)).join(', '),
  };
}

export function duration(s: number): string {
  if (s >= 3600 && s % 3600 === 0) return `${s / 3600} h`;
  if (s >= 60 && s % 60 === 0) return `${s / 60} min`;
  return `${s} s`;
}

/** "min hour * * days" with plain numbers, or null for anything fancier. */
export function parseCron(expr: string): { time: string; days: number[] } | null {
  const m = expr.trim().match(/^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6](?:,[0-6])*)$/);
  if (!m) return null;
  return {
    time: `${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')}`,
    days: m[3] === '*' ? [] : m[3].split(',').map(Number),
  };
}

export function buildCron(time: string, days: number[]): string {
  const [h, m] = time.split(':').map(Number);
  return `${m || 0} ${h || 0} * * ${days.length ? days.join(',') : '*'}`;
}

function cronText(expr: string): string {
  const c = parseCron(expr);
  if (!c) return expr;
  return `orar ${c.time}${c.days.length ? ` (${c.days.map((d) => DAY_NAMES[d]).join(', ')})` : ' zilnic'}`;
}

export interface Template {
  id: string;
  title: string;
  about: string;
  advanced?: boolean;
  build: (ctx: { temp: string; surplus: string; device: [string, string] }) => Draft;
}

export const TEMPLATES: Template[] = [
  {
    id: 'thermostat',
    title: 'Termostat',
    about: 'Pornește când e frig, oprește când s-a încălzit.',
    build: ({ temp, device }) => ({
      ...emptyDraft(),
      name: 'Termostat',
      items: [{ ...newMetric(temp), op: '<', value: '20', hysteresis: '1' }],
      actions: [newAction(...device)],
      elseActions: [newAction(device[0], device[1], 'false')],
    }),
  },
  {
    id: 'surplus',
    title: 'Folosește surplusul solar',
    about: 'Pornește un consumator când ai energie în plus.',
    build: ({ surplus, device }) => ({
      ...emptyDraft(),
      name: 'Surplus solar',
      items: [{ ...newMetric(surplus), value: '2000', hysteresis: '500' }],
      forS: 300,
      offForS: 300,
      cooldownS: 600,
      actions: [newAction(...device)],
      elseActions: [newAction(device[0], device[1], 'false')],
    }),
  },
  {
    id: 'schedule',
    title: 'Program orar',
    about: 'Pornit între două ore, oprit în rest.',
    build: ({ device }) => ({
      ...emptyDraft(),
      name: 'Program orar',
      items: [newTime()],
      forS: 0,
      offForS: 0,
      cooldownS: 0,
      actions: [newAction(...device)],
      elseActions: [newAction(device[0], device[1], 'false')],
    }),
  },
  {
    id: 'custom',
    title: 'Regulă goală',
    about: 'Când o valoare trece un prag, fă ceva.',
    build: ({ temp, device }) => ({ ...emptyDraft(), items: [newMetric(temp)], actions: [newAction(...device)] }),
  },
];

/** Simple mode shows one value, an optional time window, and on/off commands. */
export function fitsSimple(d: Draft): boolean {
  const metrics = d.items.filter((c) => c.kind === 'metric');
  const times = d.items.filter((c) => c.kind === 'time_window');
  return (
    d.when === 'conditions' &&
    d.extra.length === 0 &&
    d.items.length >= 1 &&
    metrics.length <= 1 &&
    times.length <= 1 &&
    metrics.length + times.length === d.items.length &&
    metrics.every((c) => c.kind === 'metric' && !c.valueMetric) &&
    (d.match === 'all' || d.items.length === 1) &&
    d.actions.length === 1 &&
    d.actions[0].type === 'connector.set' &&
    (d.elseActions.length === 0 ||
      JSON.stringify(d.elseActions) === JSON.stringify(inverse(d.actions)))
  );
}

export function metricOptions(latest: Latest, d: Draft): string[] {
  const used = d.items.flatMap((c) => (c.kind === 'metric' ? [c.metric, c.valueMetric] : c.kind === 'group' ? c.items.flatMap((i) => (i.kind === 'metric' ? [i.metric, i.valueMetric] : [])) : []));
  return [...new Set([...Object.keys(latest), ...used])].filter((id) => id && splitId(id).metric).sort();
}
