import { z } from 'zod';

export const compareOpSchema = z.enum(['>', '>=', '<', '<=', '==', '!=']);
export type CompareOp = z.infer<typeof compareOpSchema>;

const metricConditionSchema = z.object({
  kind: z.literal('metric'),
  metric: z.string().min(1),
  op: compareOpSchema,
  /** Right-hand side. With `valueMetric` set, this is an offset added to that metric. */
  value: z.number(),
  /** Compare against another metric (possibly from another connector). */
  valueMetric: z.string().min(1).optional(),
  /** Dead-band for > >= < <=: once true, must cross back by this much to turn false. */
  hysteresis: z.number().min(0).optional(),
});
export type MetricCondition = z.infer<typeof metricConditionSchema>;

const timeWindowSchema = z.object({
  kind: z.literal('time_window'),
  /** "HH:MM" local time, hub timezone. Window may cross midnight (from > to). */
  from: z.string().regex(/^\d{2}:\d{2}$/),
  to: z.string().regex(/^\d{2}:\d{2}$/),
  /** 0 = Sunday .. 6 = Saturday. Empty = every day. */
  days: z.array(z.number().int().min(0).max(6)).default([]),
});

export const matchSchema = z.enum(['all', 'any']);
export type Match = z.infer<typeof matchSchema>;

const leafConditionSchema = z.discriminatedUnion('kind', [metricConditionSchema, timeWindowSchema]);
export type LeafCondition = z.infer<typeof leafConditionSchema>;

/** One level of nesting is enough for "A and (B or C)". */
const groupConditionSchema = z.object({
  kind: z.literal('group'),
  match: matchSchema,
  items: z.array(leafConditionSchema).min(1),
});

export const conditionSchema = z.discriminatedUnion('kind', [
  metricConditionSchema,
  timeWindowSchema,
  groupConditionSchema,
]);
export type Condition = z.infer<typeof conditionSchema>;

export const triggerSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('threshold'),
    /** Canonical metric id, e.g. "inverter.solar_surplus_w". */
    metric: z.string().min(1),
    op: compareOpSchema,
    value: z.number(),
    /** Dead-band: once active, the value must cross back by this much to deactivate. */
    hysteresis: z.number().min(0).default(0),
    /** Condition must hold continuously this long before firing (seconds). */
    forS: z.number().min(0).default(0),
  }),
  z.object({
    kind: z.literal('state'),
    metric: z.string().min(1),
    equals: z.number(),
    forS: z.number().min(0).default(0),
  }),
  /** Free combination of conditions: ALL (and) / ANY (or) of the items. */
  z.object({
    kind: z.literal('logic'),
    match: matchSchema.default('all'),
    items: z.array(conditionSchema).min(1),
    forS: z.number().min(0).default(0),
  }),
  z.object({
    kind: z.literal('cron'),
    /** Standard 5-field cron expression (or @daily etc. via croner). */
    expr: z.string().min(1),
  }),
]);
export type Trigger = z.infer<typeof triggerSchema>;

export const actionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('log'),
    message: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('webhook'),
    url: z.string().url(),
    method: z.enum(['GET', 'POST']).default('POST'),
  }),
  z.object({
    type: z.literal('connector.set'),
    connector: z.string().min(1),
    output: z.string().min(1),
    value: z.union([z.boolean(), z.number(), z.string()]),
  }),
]);
export type RuleAction = z.infer<typeof actionSchema>;

export const ruleDefinitionSchema = z.object({
  trigger: triggerSchema,
  conditions: z.array(conditionSchema).default([]),
  actions: z.array(actionSchema).min(1),
  /**
   * Run once when a fired rule stops being true ("turn it back off").
   * Not limited by cooldown / maxPerDay: switching off must always happen.
   */
  elseActions: z.array(actionSchema).default([]),
  /** The rule must be false this long before elseActions run (seconds). */
  offForS: z.number().min(0).default(0),
  /**
   * Also run elseActions when the rule is on and its data disappears or goes
   * stale (dead sensor battery, gateway offline): a heater must not stay on.
   */
  releaseOnStale: z.boolean().default(false),
  /** Minimum seconds between two firings of this rule. */
  cooldownS: z.number().min(0).default(0),
  /** Hard cap on firings per local day (0 = unlimited). */
  maxPerDay: z.number().int().min(0).default(0),
  /** If any metric used by trigger/conditions is older than this, the rule is skipped. */
  requireFreshS: z.number().min(0).default(180),
});
export type RuleDefinition = z.infer<typeof ruleDefinitionSchema>;

/** Every metric id a definition reads. */
export function ruleMetrics(def: RuleDefinition): Set<string> {
  const out = new Set<string>();
  const visit = (c: Condition): void => {
    if (c.kind === 'metric') {
      out.add(c.metric);
      if (c.valueMetric) out.add(c.valueMetric);
    } else if (c.kind === 'group') {
      c.items.forEach(visit);
    }
  };
  const t = def.trigger;
  if (t.kind === 'threshold' || t.kind === 'state') out.add(t.metric);
  if (t.kind === 'logic') t.items.forEach(visit);
  def.conditions.forEach(visit);
  return out;
}

export function compare(op: CompareOp, left: number, right: number): boolean {
  switch (op) {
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
    case '!=':
      return left !== right;
  }
}
