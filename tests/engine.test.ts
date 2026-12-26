import { describe, expect, it, vi } from 'vitest';
import { RulesEngine, type RuleRow, type Snapshot } from '../src/rules/engine.js';
import { ruleDefinitionSchema, type RuleAction } from '../src/rules/schema.js';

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
      elseActions: [],
      offForS: 0,
      releaseOnStale: false,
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
        elseActions: [],
        offForS: 0,
        releaseOnStale: false,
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

describe('rules engine: on/off rules and combined conditions', () => {
  const ON = { type: 'connector.set', connector: 'boiler', output: 'switch', value: true } as const;
  const OFF = { type: 'connector.set', connector: 'boiler', output: 'switch', value: false } as const;

  function rule(definition: unknown, partial: Partial<RuleRow> = {}): RuleRow {
    return {
      id: 1,
      name: 'r',
      enabled: true,
      dryRun: false,
      definition: ruleDefinitionSchema.parse(definition),
      ...partial,
    };
  }
  const values = (calls: { action: RuleAction }[]) =>
    calls.map((c) => (c.action.type === 'connector.set' ? c.action.value : c.action.type));

  it('turns on, then off again after offForS, then can turn on again', async () => {
    const { engine, calls } = makeEngine();
    const r = rule({
      trigger: { kind: 'logic', items: [{ kind: 'metric', metric: 'a.w', op: '>', value: 100 }] },
      actions: [ON],
      elseActions: [OFF],
      offForS: 60,
    });
    const at = (v: number, s: number) => engine.evaluate([r], snapshot({ 'a.w': v }, T0 + s * 1000), T0 + s * 1000);
    await at(50, 0); // never fired: nothing to turn off
    expect(calls).toHaveLength(0);
    await at(200, 1);
    await at(50, 2); // dip shorter than offForS
    await at(200, 30);
    await at(50, 40);
    expect(values(calls)).toEqual([true]);
    const ev = await at(50, 101);
    expect(ev.some((e) => e.kind === 'released')).toBe(true);
    await at(50, 200);
    await at(200, 201);
    expect(values(calls)).toEqual([true, false, true]);
  });

  it('ANY / nested groups and comparisons between two connectors', async () => {
    const { engine, calls } = makeEngine();
    const r = rule({
      trigger: {
        kind: 'logic',
        match: 'any',
        items: [
          { kind: 'metric', metric: 'inv.surplus', op: '>', valueMetric: 'plug.power', value: 500 },
          {
            kind: 'group',
            match: 'all',
            items: [
              { kind: 'metric', metric: 'room.temp', op: '<', value: 18 },
              { kind: 'time_window', from: '08:00', to: '20:00' },
            ],
          },
        ],
      },
      actions: [ON],
      elseActions: [OFF],
    });
    const at = (surplus: number, temp: number, s: number) =>
      engine.evaluate(
        [r],
        snapshot({ 'inv.surplus': surplus, 'plug.power': 1000, 'room.temp': temp }, T0 + s * 1000),
        T0 + s * 1000,
      );
    await at(1400, 22, 0);
    expect(calls).toHaveLength(0); // 1400 is not > 1000 + 500
    await at(1600, 22, 1);
    await at(0, 17, 2); // still true through the second branch
    await at(0, 22, 3);
    expect(values(calls)).toEqual([true, false]);
  });

  it('condition hysteresis keeps the rule on inside the dead band', async () => {
    const { engine, calls } = makeEngine();
    const r = rule({
      trigger: { kind: 'logic', items: [{ kind: 'metric', metric: 'a.t', op: '<', value: 20, hysteresis: 1 }] },
      actions: [ON],
      elseActions: [OFF],
    });
    const at = (v: number, s: number) => engine.evaluate([r], snapshot({ 'a.t': v }, T0 + s * 1000), T0 + s * 1000);
    await at(19, 0);
    await at(20.5, 1);
    expect(values(calls)).toEqual([true]);
    await at(21.5, 2);
    expect(values(calls)).toEqual([true, false]);
  });

  it('retries a failed "off" command until it succeeds', async () => {
    let fail = true;
    const seen: unknown[] = [];
    const engine = new RulesEngine('Europe/Bucharest', async (_r, action) => {
      if (action.type !== 'connector.set') return 'ok';
      seen.push(action.value);
      if (action.value === false && fail) throw new Error('offline');
      return 'ok';
    });
    const r = rule({
      trigger: { kind: 'logic', items: [{ kind: 'metric', metric: 'a.w', op: '>', value: 1 }] },
      actions: [ON],
      elseActions: [OFF],
    });
    const at = (v: number, s: number) => engine.evaluate([r], snapshot({ 'a.w': v }, T0 + s * 1000), T0 + s * 1000);
    await at(5, 0);
    await at(0, 1); // off fails
    await at(0, 30); // too early to retry
    expect(seen).toEqual([true, false]);
    fail = false;
    await at(0, 62);
    await at(0, 130);
    expect(seen).toEqual([true, false, false]);
  });

  it('a restored "on" rule still runs its elseActions after a restart', async () => {
    const { engine, calls } = makeEngine();
    const r = rule({
      trigger: { kind: 'logic', items: [{ kind: 'time_window', from: '08:00', to: '11:00' }] },
      actions: [ON],
      elseActions: [OFF],
    });
    engine.restoreOn(r, T0 - 3600_000);
    await engine.evaluate([r], new Map(), T0); // noon: outside the window
    expect(values(calls)).toEqual([false]);
  });

  it('releaseOnStale switches off when the sensor goes silent, after a grace period', async () => {
    const { engine, calls } = makeEngine();
    const r = rule({
      trigger: { kind: 'logic', items: [{ kind: 'metric', metric: 'room.temp', op: '<', value: 20 }] },
      actions: [ON],
      elseActions: [OFF],
      releaseOnStale: true,
    });
    const reading = snapshot({ 'room.temp': 18 }, T0); // never updated again
    const at = (s: number) => engine.evaluate([r], reading, T0 + s * 1000);
    await at(0);
    await at(200); // stale from 180 s on; grace starts
    await at(300);
    expect(values(calls)).toEqual([true]);
    await at(321);
    await at(400);
    expect(values(calls)).toEqual([true, false]);
  });

  it('reports a cooldown skip once, not on every tick', async () => {
    const { engine } = makeEngine();
    const r = surplusRule();
    r.definition.cooldownS = 600;
    const at = (v: number, s: number) =>
      engine.evaluate([r], snapshot({ 'inverter.solar_surplus_w': v }, T0 + s * 1000), T0 + s * 1000);
    await at(4200, 0);
    await at(100, 1);
    const skips = [...(await at(4200, 2)), ...(await at(4200, 3)), ...(await at(4200, 4))].filter(
      (e) => e.kind === 'skipped',
    );
    expect(skips).toHaveLength(1);
  });
});
