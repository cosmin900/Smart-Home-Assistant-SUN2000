import { Cron } from 'croner';
import {
  compare,
  type CompareOp,
  type RuleAction,
  type RuleDefinition,
} from './schema.js';

export interface MetricValue {
  value: number;
  ts: number;
}
export type Snapshot = Map<string, MetricValue>;

export interface RuleRow {
  id: number;
  name: string;
  enabled: boolean;
  dryRun: boolean;
  definition: RuleDefinition;
}

export interface EngineEvent {
  ruleId: number;
  ruleName: string;
  kind: 'fired' | 'action_ok' | 'action_error' | 'skipped';
  detail: Record<string, unknown>;
}

export type ActionExecutor = (
  rule: RuleRow,
  action: RuleAction,
) => Promise<string>;

interface RuleState {
  /** Threshold/state trigger currently inside its (hysteresis) band. */
  bandActive: boolean;
  /** Set on fire; cleared when the trigger deactivates (rising-edge latch). */
  latched: boolean;
  /** Since when the (trigger && conditions) have held continuously. */
  holdingSince: number | null;
  lastFiredAt: number | null;
  firesToday: number;
  dayKey: string;
  lastSkipReason: string | null;
  cron: Cron | null;
  cronLastCheck: number;
}

/**
 * Rules engine. Evaluated on every new sample batch and on a 1 s tick
 * (for cron triggers and durations). Semantics:
 * - A rule fires on the rising edge of (trigger active && conditions pass),
 *   after the trigger's `forS` duration has elapsed.
 * - It cannot fire again until the trigger deactivates (hysteresis band)
 *   and re-activates, and the cooldown has passed.
 * - Stale metrics (older than requireFreshS) skip the rule entirely:
 *   automations never act on old data.
 * - dry-run rules produce `fired` events but their actions are only logged.
 */
export class RulesEngine {
  private readonly states = new Map<number, RuleState>();

  constructor(
    private readonly tz: string,
    private readonly execute: ActionExecutor,
  ) {}

  private dayKey(now: number): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: this.tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(now));
  }

  private stateFor(rule: RuleRow, now: number): RuleState {
    let st = this.states.get(rule.id);
    if (!st) {
      st = {
        bandActive: false,
        latched: false,
        holdingSince: null,
        lastFiredAt: null,
        firesToday: 0,
        dayKey: '',
        lastSkipReason: null,
        cron: null,
        cronLastCheck: now,
      };
      this.states.set(rule.id, st);
    }
    return st;
  }

  /** Forget runtime state for rules that no longer exist / were edited. */
  retain(ruleIds: Set<number>): void {
    for (const id of [...this.states.keys()]) {
      if (!ruleIds.has(id)) this.states.delete(id);
    }
  }

  async evaluate(rules: RuleRow[], snapshot: Snapshot, now: number): Promise<EngineEvent[]> {
    const events: EngineEvent[] = [];
    this.retain(new Set(rules.map((r) => r.id)));
    for (const rule of rules) {
      if (!rule.enabled) continue;
      try {
        events.push(...(await this.evaluateRule(rule, snapshot, now)));
      } catch (err) {
        events.push({
          ruleId: rule.id,
          ruleName: rule.name,
          kind: 'action_error',
          detail: { error: err instanceof Error ? err.message : String(err), phase: 'evaluate' },
        });
      }
    }
    return events;
  }

  private async evaluateRule(
    rule: RuleRow,
    snapshot: Snapshot,
    now: number,
  ): Promise<EngineEvent[]> {
    const events: EngineEvent[] = [];
    const def = rule.definition;
    const st = this.stateFor(rule, now);

    const day = this.dayKey(now);
    if (st.dayKey !== day) {
      st.dayKey = day;
      st.firesToday = 0;
    }

    const skip = (reason: string, extra: Record<string, unknown> = {}) => {
      if (st.lastSkipReason !== reason) {
        st.lastSkipReason = reason;
        events.push({ ruleId: rule.id, ruleName: rule.name, kind: 'skipped', detail: { reason, ...extra } });
      }
      st.holdingSince = null;
      return events;
    };

    // --- freshness guard -------------------------------------------------
    const usedMetrics = new Set<string>();
    if (def.trigger.kind !== 'cron') usedMetrics.add(def.trigger.metric);
    for (const c of def.conditions) if (c.kind === 'metric') usedMetrics.add(c.metric);
    if (def.requireFreshS > 0) {
      for (const id of usedMetrics) {
        const mv = snapshot.get(id);
        if (!mv) return skip('no_data', { metric: id });
        if (now - mv.ts > def.requireFreshS * 1000) {
          return skip('stale_data', { metric: id, ageS: Math.round((now - mv.ts) / 1000) });
        }
      }
    }
    st.lastSkipReason = null;

    // --- trigger ----------------------------------------------------------
    let triggerActive = false;
    let cronFired = false;
    const t = def.trigger;
    if (t.kind === 'threshold') {
      const mv = snapshot.get(t.metric);
      if (!mv) return skip('no_data', { metric: t.metric });
      triggerActive = this.thresholdActive(st, t.op, t.value, t.hysteresis, mv.value);
    } else if (t.kind === 'state') {
      const mv = snapshot.get(t.metric);
      if (!mv) return skip('no_data', { metric: t.metric });
      triggerActive = mv.value === t.equals;
      st.bandActive = triggerActive;
    } else {
      // cron
      if (!st.cron || st.cron.getPattern() !== t.expr) {
        st.cron = new Cron(t.expr, { timezone: this.tz });
        st.cronLastCheck = now;
      }
      const next = st.cron.nextRun(new Date(st.cronLastCheck));
      if (next && next.getTime() <= now) cronFired = true;
      st.cronLastCheck = now;
      triggerActive = cronFired;
    }

    // The latch resets whenever the trigger leaves its band.
    if (t.kind !== 'cron' && !triggerActive) st.latched = false;

    // --- conditions -------------------------------------------------------
    const conditionsPass = def.conditions.every((c) => this.conditionPasses(c, snapshot, now));
    const holding = (t.kind === 'cron' ? cronFired : triggerActive) && conditionsPass;

    if (!holding) {
      st.holdingSince = null;
      return events;
    }

    // --- duration ---------------------------------------------------------
    const forS = t.kind === 'cron' ? 0 : t.forS;
    if (st.holdingSince === null) st.holdingSince = now;
    if (forS > 0 && now - st.holdingSince < forS * 1000) return events;

    // Rising edge only: after a fire, the trigger must deactivate first.
    if (t.kind !== 'cron' && st.latched) return events;

    // --- safeguards ---------------------------------------------------------
    if (def.cooldownS > 0 && st.lastFiredAt !== null && now - st.lastFiredAt < def.cooldownS * 1000) {
      return skip('cooldown', { until: st.lastFiredAt + def.cooldownS * 1000 });
    }
    if (def.maxPerDay > 0 && st.firesToday >= def.maxPerDay) {
      return skip('max_per_day', { maxPerDay: def.maxPerDay });
    }

    // --- fire ----------------------------------------------------------------
    st.lastFiredAt = now;
    st.firesToday += 1;
    if (t.kind !== 'cron') st.latched = true;
    st.holdingSince = null;
    events.push({
      ruleId: rule.id,
      ruleName: rule.name,
      kind: 'fired',
      detail: { dryRun: rule.dryRun, trigger: def.trigger },
    });
    for (const action of def.actions) {
      if (rule.dryRun && action.type !== 'log') {
        events.push({
          ruleId: rule.id,
          ruleName: rule.name,
          kind: 'action_ok',
          detail: { action, dryRun: true, result: 'simulated (dry-run)' },
        });
        continue;
      }
      try {
        const result = await this.execute(rule, action);
        events.push({
          ruleId: rule.id,
          ruleName: rule.name,
          kind: 'action_ok',
          detail: { action, result },
        });
      } catch (err) {
        events.push({
          ruleId: rule.id,
          ruleName: rule.name,
          kind: 'action_error',
          detail: { action, error: err instanceof Error ? err.message : String(err) },
        });
      }
    }
    return events;
  }

  private thresholdActive(
    st: RuleState,
    op: CompareOp,
    value: number,
    hysteresis: number,
    current: number,
  ): boolean {
    if (!st.bandActive) {
      st.bandActive = compare(op, current, value);
      return st.bandActive;
    }
    // Already active: stays active until the value crosses back past the band.
    switch (op) {
      case '>':
      case '>=':
        if (current < value - hysteresis) st.bandActive = false;
        break;
      case '<':
      case '<=':
        if (current > value + hysteresis) st.bandActive = false;
        break;
      default:
        st.bandActive = compare(op, current, value);
    }
    return st.bandActive;
  }

  private conditionPasses(
    c: RuleDefinition['conditions'][number],
    snapshot: Snapshot,
    now: number,
  ): boolean {
    if (c.kind === 'metric') {
      const mv = snapshot.get(c.metric);
      if (!mv) return false;
      return compare(c.op, mv.value, c.value);
    }
    // time_window in hub timezone
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: this.tz,
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hour12: false,
    }).formatToParts(new Date(now));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const hhmm = `${get('hour')}:${get('minute')}`;
    const dayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const day = dayMap[get('weekday')] ?? -1;
    if (c.days.length > 0 && !c.days.includes(day)) return false;
    if (c.from <= c.to) return hhmm >= c.from && hhmm < c.to;
    return hhmm >= c.from || hhmm < c.to; // crosses midnight
  }
}
