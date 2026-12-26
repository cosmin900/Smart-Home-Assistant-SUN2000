import { Cron } from 'croner';
import {
  compare,
  ruleMetrics,
  type CompareOp,
  type Condition,
  type Match,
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
  kind: 'fired' | 'released' | 'action_ok' | 'action_error' | 'skipped';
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
  /** Fired and not yet released; only meaningful for rules with elseActions. */
  on: boolean;
  /** Since when an `on` rule has been false. */
  releaseSince: number | null;
  /** Since when some data the rule needs has been missing or stale. */
  dataLostSince: number | null;
  /** Failed "off" actions, retried until they succeed. */
  retry: RuleAction[];
  retryAt: number;
  /** Hysteresis state per condition, keyed by its position in the rule. */
  bands: Map<string, boolean>;
  dryRun: boolean;
}

const RETRY_MS = 60_000;
/** Grace before releaseOnStale acts, so a restart or a hiccup switches nothing. */
export const DATA_LOST_GRACE_MS = 120_000;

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
 * - A rule with elseActions also runs them once it stops being true for
 *   `offForS` ("released"); a failed connector command is retried every minute.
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
        on: false,
        releaseSince: null,
        dataLostSince: null,
        retry: [],
        retryAt: 0,
        bands: new Map(),
        dryRun: rule.dryRun,
      };
      this.states.set(rule.id, st);
    }
    // Leaving dry-run: what was only simulated must now really happen.
    if (st.dryRun !== rule.dryRun) {
      if (!rule.dryRun) {
        st.on = false;
        st.latched = false;
        st.holdingSince = null;
      }
      st.releaseSince = null;
      st.retry = [];
      st.dryRun = rule.dryRun;
    }
    return st;
  }

  /**
   * After a restart: remember that this rule had fired and not yet released,
   * so its elseActions still run when it turns false.
   */
  restoreOn(rule: RuleRow, firedAt: number): void {
    const st = this.stateFor(rule, Date.now());
    st.on = true;
    st.latched = true;
    st.lastFiredAt = firedAt;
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
      st.releaseSince = null;
      return events;
    };

    // --- data guard -------------------------------------------------------
    let problem: { reason: string; extra: Record<string, unknown> } | null = null;
    for (const id of ruleMetrics(def)) {
      const mv = snapshot.get(id);
      if (!mv) problem = { reason: 'no_data', extra: { metric: id } };
      else if (def.requireFreshS > 0 && now - mv.ts > def.requireFreshS * 1000) {
        problem = { reason: 'stale_data', extra: { metric: id, ageS: Math.round((now - mv.ts) / 1000) } };
      }
      if (problem) break;
    }
    if (problem) {
      skip(problem.reason, problem.extra);
      st.dataLostSince ??= now;
      if (def.releaseOnStale && now - st.dataLostSince >= DATA_LOST_GRACE_MS) {
        await this.release(rule, st, now, events, true);
      }
      return events;
    }
    st.dataLostSince = null;
    // Forget data problems only; cooldown / daily-cap skips stay reported once.
    if (st.lastSkipReason === 'no_data' || st.lastSkipReason === 'stale_data') {
      st.lastSkipReason = null;
    }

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
    } else if (t.kind === 'logic') {
      triggerActive = this.groupPasses(st, t.match, t.items, snapshot, now, 't');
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

    const hasElse = t.kind !== 'cron' && (def.elseActions?.length ?? 0) > 0;

    // Without elseActions the latch resets whenever the trigger leaves its band.
    if (t.kind !== 'cron' && !hasElse && !triggerActive) st.latched = false;

    // --- conditions -------------------------------------------------------
    // Evaluate every condition (no short-circuit) so hysteresis stays current.
    const results = def.conditions.map((c, i) => this.conditionPasses(st, c, snapshot, now, `c${i}`));
    const conditionsPass = results.every(Boolean);
    const holding = (t.kind === 'cron' ? cronFired : triggerActive) && conditionsPass;

    if (!holding) {
      st.holdingSince = null;
      st.lastSkipReason = null;
      if (hasElse) await this.release(rule, st, now, events);
      return events;
    }
    st.releaseSince = null;
    st.retry = [];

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
    st.lastSkipReason = null;
    if (t.kind !== 'cron') st.latched = true;
    if (hasElse) st.on = true;
    st.holdingSince = null;
    events.push({
      ruleId: rule.id,
      ruleName: rule.name,
      kind: 'fired',
      detail: { dryRun: rule.dryRun, trigger: def.trigger },
    });
    await this.runActions(rule, def.actions, events);
    return events;
  }

  private async release(
    rule: RuleRow,
    st: RuleState,
    now: number,
    events: EngineEvent[],
    dataLost = false,
  ): Promise<void> {
    if (st.retry.length > 0 && now >= st.retryAt) {
      const failed = await this.runActions(rule, st.retry, events);
      st.retry = failed;
      st.retryAt = now + RETRY_MS;
      return;
    }
    if (!st.on) {
      // Released already (or never fired): a new rising edge may fire again.
      st.latched = false;
      return;
    }
    if (!dataLost) {
      st.releaseSince ??= now;
      if (now - st.releaseSince < (rule.definition.offForS ?? 0) * 1000) return;
    }

    st.on = false;
    st.latched = false;
    st.releaseSince = null;
    events.push({
      ruleId: rule.id,
      ruleName: rule.name,
      kind: 'released',
      detail: { dryRun: rule.dryRun, ...(dataLost ? { reason: 'data_lost' } : {}) },
    });
    const failed = await this.runActions(rule, rule.definition.elseActions, events);
    st.retry = failed;
    st.retryAt = now + RETRY_MS;
  }

  /** Runs actions in order; returns the connector commands that failed. */
  private async runActions(rule: RuleRow, actions: RuleAction[], events: EngineEvent[]): Promise<RuleAction[]> {
    const failed: RuleAction[] = [];
    for (const action of actions) {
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
        if (action.type === 'connector.set') failed.push(action);
        events.push({
          ruleId: rule.id,
          ruleName: rule.name,
          kind: 'action_error',
          detail: { action, error: err instanceof Error ? err.message : String(err) },
        });
      }
    }
    return failed;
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

  private groupPasses(
    st: RuleState,
    match: Match,
    items: Condition[],
    snapshot: Snapshot,
    now: number,
    path: string,
  ): boolean {
    const results = items.map((c, i) => this.conditionPasses(st, c, snapshot, now, `${path}.${i}`));
    return match === 'any' ? results.some(Boolean) : results.every(Boolean);
  }

  private conditionPasses(
    st: RuleState,
    c: Condition,
    snapshot: Snapshot,
    now: number,
    path: string,
  ): boolean {
    if (c.kind === 'group') return this.groupPasses(st, c.match, c.items, snapshot, now, path);
    if (c.kind === 'metric') {
      const mv = snapshot.get(c.metric);
      if (!mv) return false;
      let target = c.value;
      if (c.valueMetric) {
        const other = snapshot.get(c.valueMetric);
        if (!other) return false;
        target += other.value;
      }
      const active = st.bands.get(path) ?? false;
      const slack = active ? (c.hysteresis ?? 0) : 0;
      let pass: boolean;
      if (slack > 0 && (c.op === '>' || c.op === '>=')) pass = mv.value >= target - slack;
      else if (slack > 0 && (c.op === '<' || c.op === '<=')) pass = mv.value <= target + slack;
      else pass = compare(c.op, mv.value, target);
      st.bands.set(path, pass);
      return pass;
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
