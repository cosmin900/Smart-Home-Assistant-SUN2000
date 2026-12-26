import { z } from 'zod';

export const compareOpSchema = z.enum(['>', '>=', '<', '<=', '==', '!=']);
export type CompareOp = z.infer<typeof compareOpSchema>;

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
  z.object({
    kind: z.literal('cron'),
    /** Standard 5-field cron expression (or @daily etc. via croner). */
    expr: z.string().min(1),
  }),
]);
export type Trigger = z.infer<typeof triggerSchema>;

export const conditionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('metric'),
    metric: z.string().min(1),
    op: compareOpSchema,
    value: z.number(),
  }),
  z.object({
    kind: z.literal('time_window'),
    /** "HH:MM" local time, hub timezone. Window may cross midnight (from > to). */
    from: z.string().regex(/^\d{2}:\d{2}$/),
    to: z.string().regex(/^\d{2}:\d{2}$/),
    /** 0 = Sunday .. 6 = Saturday. Empty = every day. */
    days: z.array(z.number().int().min(0).max(6)).default([]),
  }),
]);
export type Condition = z.infer<typeof conditionSchema>;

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
  /** Minimum seconds between two firings of this rule. */
  cooldownS: z.number().min(0).default(0),
  /** Hard cap on firings per local day (0 = unlimited). */
  maxPerDay: z.number().int().min(0).default(0),
  /** If any metric used by trigger/conditions is older than this, the rule is skipped. */
  requireFreshS: z.number().min(0).default(180),
});
export type RuleDefinition = z.infer<typeof ruleDefinitionSchema>;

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
