import { describe, expect, it, vi } from 'vitest';
import { RulesEngine, type RuleRow, type Snapshot } from '../src/rules/engine.js';
import type { RuleAction } from '../src/rules/schema.js';

const T0 = new Date('2026-06-15T12:00:00+03:00').getTime(); // a sunny Monday, local noon

function snapshot(entries: Record<string, number>, ts: number): Snapshot {
  return new Map(Object.entries(entries).map(([k, v]) => [k, { value: v, ts }]));
}

function surplusRule(partial: Partial<RuleRow> = {}): RuleRow {
  return {
    id: 1,
    name: 'Surplus -> boiler',
    enabled: true,
    dryRun: false,
    definition: {
      trigger: {
        kind: 'threshold',
        metric: 'inverter.solar_surplus_w',
        op: '>',
        value: 3000,
        hysteresis: 500,
        forS: 0,
      },
      conditions: [],
      actions: [{ type: 'connector.set', connector: 'boiler', output: 'switch', value: true }],
      cooldownS: 0,
      maxPerDay: 0,
      requireFreshS: 180,
    },
    ...partial,
  };
}

function makeEngine() {
  const calls: { rule: string; action: RuleAction }[] = [];
  const engine = new RulesEngine('Europe/Bucharest', async (rule, action) => {
    calls.push({ rule: rule.name, action });
    return 'ok';
  });
  return { engine, calls };
}

describe('rules engine', () => {
  it('fires once on the rising edge, latches, and refires only after leaving the band', async () => {
    const { engine, calls } = makeEngine();
    const rule = surplusRule();
    let ev = await engine.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 2500 }, T0), T0);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(0);

    ev = await engine.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 4200 }, T0 + 1000), T0 + 1000);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(1);
    expect(calls).toHaveLength(1);

    // Still above: no refire.
    ev = await engine.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 4300 }, T0 + 2000), T0 + 2000);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(0);

    // Inside the hysteresis band (3000-500=2500 < v < 3000): still latched.
    ev = await engine.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 2700 }, T0 + 3000), T0 + 3000);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(0);

    // Below the band: latch resets (no fire), then a new crossing fires again.
    await engine.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 2000 }, T0 + 4000), T0 + 4000);
    ev = await engine.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 5000 }, T0 + 5000), T0 + 5000);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it('honours forS: the condition must hold continuously', async () => {
    const { engine, calls } = makeEngine();
    const rule = surplusRule();
    rule.definition.trigger = { ...rule.definition.trigger, kind: 'threshold', forS: 300 } as never;
    const snap = (v: number, ts: number) => snapshot({ 'inverter.solar_surplus_w': v }, ts);
    let ev = await engine.evaluate([rule], snap(4200, T0), T0);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(0);
    ev = await engine.evaluate([rule], snap(4200, T0 + 299_000), T0 + 299_000);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(0);
    ev = await engine.evaluate([rule], snap(4200, T0 + 300_000), T0 + 300_000);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('a dip below the band resets the duration timer', async () => {
    const { engine } = makeEngine();
    const rule = surplusRule();
    rule.definition.trigger = { ...rule.definition.trigger, kind: 'threshold', forS: 60 } as never;
    const snap = (v: number, ts: number) => snapshot({ 'inverter.solar_surplus_w': v }, ts);
    await engine.evaluate([rule], snap(4200, T0), T0);
    await engine.evaluate([rule], snap(100, T0 + 30_000), T0 + 30_000); // dip
    await engine.evaluate([rule], snap(4200, T0 + 40_000), T0 + 40_000); // back up, timer restarts
    const ev = await engine.evaluate([rule], snap(4200, T0 + 99_000), T0 + 99_000);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(0);
    const ev2 = await engine.evaluate([rule], snap(4200, T0 + 100_000), T0 + 100_000);
    expect(ev2.filter((e) => e.kind === 'fired')).toHaveLength(1);
  });

  it('never acts on stale data', async () => {
    const { engine, calls } = makeEngine();
    const rule = surplusRule();
    const staleTs = T0 - 10 * 60 * 1000;
    const ev = await engine.evaluate(
      [rule],
      snapshot({ 'inverter.solar_surplus_w': 9000 }, staleTs),
      T0,
    );
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(0);
    expect(ev.some((e) => e.kind === 'skipped' && e.detail['reason'] === 'stale_data')).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('dry-run simulates connector actions but still logs', async () => {
    const { engine, calls } = makeEngine();
    const rule = surplusRule({ dryRun: true });
    rule.definition.actions = [
      { type: 'connector.set', connector: 'boiler', output: 'switch', value: true },
      { type: 'log', message: 'would start boiler' },
    ];
    const ev = await engine.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 4200 }, T0), T0);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(1);
    // Only the log action reached the executor.
    expect(calls).toHaveLength(1);
    expect(calls[0].action.type).toBe('log');
    expect(
      ev.some((e) => e.kind === 'action_ok' && (e.detail as { dryRun?: boolean }).dryRun === true),
    ).toBe(true);
  });

  it('cooldown blocks an immediate refire and reports the skip once', async () => {
    const { engine } = makeEngine();
    const rule = surplusRule();
    rule.definition.cooldownS = 600;
    const snap = (v: number, ts: number) => snapshot({ 'inverter.solar_surplus_w': v }, ts);
    await engine.evaluate([rule], snap(4200, T0), T0); // fires
    await engine.evaluate([rule], snap(100, T0 + 1000), T0 + 1000); // leaves band
    const ev = await engine.evaluate([rule], snap(4200, T0 + 2000), T0 + 2000);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(0);
    expect(ev.some((e) => e.kind === 'skipped' && e.detail['reason'] === 'cooldown')).toBe(true);
    const ev2 = await engine.evaluate([rule], snap(4200, T0 + 601_000), T0 + 601_000);
    expect(ev2.filter((e) => e.kind === 'fired')).toHaveLength(1);
  });

  it('time_window condition gates firing to the allowed hours', async () => {
    const { engine, calls } = makeEngine();
    const rule = surplusRule();
    rule.definition.conditions = [{ kind: 'time_window', from: '08:00', to: '19:00', days: [] }];
    // T0 is 12:00 local -> inside the window.
    let ev = await engine.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 4200 }, T0), T0);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(1);
    expect(calls).toHaveLength(1);

    const night = new Date('2026-06-15T23:30:00+03:00').getTime();
    const { engine: engine2, calls: calls2 } = makeEngine();
    ev = await engine2.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 4200 }, night), night);
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(0);
    expect(calls2).toHaveLength(0);
  });

  it('cron trigger fires when its minute arrives', async () => {
    const { engine, calls } = makeEngine();
    const rule: RuleRow = {
      id: 7,
      name: 'Every minute ping',
      enabled: true,
      dryRun: false,
      definition: {
        trigger: { kind: 'cron', expr: '* * * * *' },
        conditions: [],
        actions: [{ type: 'log', message: 'tick' }],
        cooldownS: 0,
        maxPerDay: 0,
        requireFreshS: 0,
      },
    };
    const empty = new Map();
    await engine.evaluate([rule], empty, T0 + 30_000); // 12:00:30, arms the cron
    const ev = await engine.evaluate([rule], empty, T0 + 61_000); // 12:01:01 -> the 12:01 run is due
    expect(ev.filter((e) => e.kind === 'fired')).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('disabled rules never evaluate', async () => {
    const { engine, calls } = makeEngine();
    const rule = surplusRule({ enabled: false });
    const ev = await engine.evaluate([rule], snapshot({ 'inverter.solar_surplus_w': 4200 }, T0), T0);
    expect(ev).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});
