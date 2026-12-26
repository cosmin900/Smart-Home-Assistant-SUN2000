import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildHub, type Hub } from '../src/app.js';

describe('api', () => {
  let hub: Hub;
  let cookie = '';

  beforeAll(async () => {
    hub = await buildHub({ dbPath: ':memory:', seed: false, serveWeb: false });
    await hub.app.ready();
  });
  afterAll(async () => {
    await hub.stop();
  });

  function headers() {
    return { cookie };
  }

  it('starts in setup mode and rejects protected routes', async () => {
    const state = await hub.app.inject({ method: 'GET', url: '/api/auth/state' });
    expect(state.statusCode).toBe(200);
    expect(state.json().setupNeeded).toBe(true);

    const status = await hub.app.inject({ method: 'GET', url: '/api/status' });
    expect(status.statusCode).toBe(401);
  });

  it('setup creates the admin and logs in via cookie', async () => {
    const res = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { username: 'testuser', password: 'parola-sigura-1' },
    });
    expect(res.statusCode).toBe(200);
    const setCookie = res.headers['set-cookie'];
    expect(setCookie).toBeTruthy();
    cookie = String(Array.isArray(setCookie) ? setCookie[0] : setCookie).split(';')[0];

    const status = await hub.app.inject({ method: 'GET', url: '/api/status', headers: headers() });
    expect(status.statusCode).toBe(200);
    expect(status.json().connectors).toBeDefined();

    // Second setup is refused.
    const again = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { username: 'altul', password: 'parola-sigura-2' },
    });
    expect(again.statusCode).toBe(409);
  });

  it('login rejects a wrong password and accepts the right one', async () => {
    const bad = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'testuser', password: 'gresita-total' },
    });
    expect(bad.statusCode).toBe(401);
    const good = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'testuser', password: 'parola-sigura-1' },
    });
    expect(good.statusCode).toBe(200);
  });

  it('connector CRUD validates config by type', async () => {
    const bad = await hub.app.inject({
      method: 'POST',
      url: '/api/connectors',
      headers: headers(),
      payload: { key: 'x1', type: 'huawei-modbus', name: 'X', config: { port: 6607 } },
    });
    expect(bad.statusCode).toBe(400); // host missing

    const ok = await hub.app.inject({
      method: 'POST',
      url: '/api/connectors',
      headers: headers(),
      payload: {
        key: 'boiler',
        type: 'shelly',
        name: 'Boiler',
        config: { host: '192.0.2.10' },
        access: 'control',
        intervalS: 30,
      },
    });
    expect(ok.statusCode).toBe(200);

    const list = await hub.app.inject({ method: 'GET', url: '/api/connectors', headers: headers() });
    const keys = list.json().connectors.map((c: { key: string }) => c.key);
    expect(keys).toContain('boiler');
  });

  it('rules cannot target read-only connectors, but can target control ones', async () => {
    await hub.app.inject({
      method: 'POST',
      url: '/api/connectors',
      headers: headers(),
      payload: {
        key: 'inverter',
        type: 'huawei-modbus',
        name: 'Inverter',
        config: { host: '192.0.2.20' },
        access: 'read',
      },
    });
    const definition = {
      trigger: { kind: 'threshold', metric: 'inverter.solar_surplus_w', op: '>', value: 3000, hysteresis: 500, forS: 300 },
      conditions: [{ kind: 'time_window', from: '08:00', to: '19:00', days: [] }],
      actions: [{ type: 'connector.set', connector: 'inverter', output: 'switch', value: true }],
      cooldownS: 600,
      maxPerDay: 0,
      requireFreshS: 180,
    };
    const bad = await hub.app.inject({
      method: 'POST',
      url: '/api/rules',
      headers: headers(),
      payload: { name: 'Bad rule', enabled: true, dryRun: true, definition },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('read-only');

    const goodDef = {
      ...definition,
      actions: [{ type: 'connector.set', connector: 'boiler', output: 'switch', value: true }],
    };
    const good = await hub.app.inject({
      method: 'POST',
      url: '/api/rules',
      headers: headers(),
      payload: { name: 'Surplus -> boiler', enabled: true, dryRun: true, definition: goodDef },
    });
    expect(good.statusCode).toBe(200);

    const rules = await hub.app.inject({ method: 'GET', url: '/api/rules', headers: headers() });
    expect(rules.json().rules).toHaveLength(1);
    expect(rules.json().rules[0].definition.trigger.metric).toBe('inverter.solar_surplus_w');
  });

  it('crons listing includes the engine tick and the system jobs', async () => {
    const res = await hub.app.inject({ method: 'GET', url: '/api/crons', headers: headers() });
    const names = res.json().jobs.map((j: { name: string }) => j.name);
    expect(names).toContain('rules-tick');
    expect(names).toContain('downsample-hourly');
    expect(names).toContain('retention-daily');
  });

  it('viewer accounts cannot mutate', async () => {
    const created = await hub.app.inject({
      method: 'POST',
      url: '/api/users',
      headers: headers(),
      payload: { username: 'vizitator', password: 'parola-vizitator', role: 'viewer' },
    });
    expect(created.statusCode).toBe(200);
    const login = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'vizitator', password: 'parola-vizitator' },
    });
    const sc = login.headers['set-cookie'];
    const viewerCookie = String(Array.isArray(sc) ? sc[0] : sc).split(';')[0];
    const attempt = await hub.app.inject({
      method: 'POST',
      url: '/api/rules',
      headers: { cookie: viewerCookie },
      payload: {
        name: 'Nope',
        definition: { trigger: { kind: 'cron', expr: '0 0 * * *' }, actions: [{ type: 'log' }] },
      },
    });
    expect(attempt.statusCode).toBe(403);
  });
});
