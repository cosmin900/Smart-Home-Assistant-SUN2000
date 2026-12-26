import { describe, expect, it } from 'vitest';
import { TuyaConnector } from '../src/connectors/tuya.js';
import type { ConnectorRecord, PollResult } from '../src/connectors/types.js';
import { fakeTuyaPlug } from './tuya-device.js';

const KEY = 'a1b2c3d4e5f6g7h8';

function connector(port: number, config: Record<string, unknown> = {}): TuyaConnector {
  const record: ConnectorRecord = {
    id: 3,
    key: 'priza',
    type: 'tuya',
    name: 'Priza',
    config: { host: '127.0.0.1', port, deviceId: 'bf0123456789abcdef', localKey: KEY, ...config },
    intervalS: 30,
    access: 'control',
    enabled: true,
  };
  return new TuyaConnector(record);
}

const values = (r: PollResult) => Object.fromEntries(r.samples.map((s) => [s.metric, s.value]));

describe('tuya plug connector', () => {
  it.each(['3.3', '3.4', '3.5'] as const)('detects protocol %s, switches and reads power', { timeout: 60_000 }, async (version) => {
    const plug = await fakeTuyaPlug(version, KEY);
    const c = connector(plug.port);
    try {
      const first = await c.poll();
      expect(first.info?.['protocol']).toBe(version);
      expect(values(first)).toEqual({ relay_on: 0, relay_power_w: 0, relay_voltage_v: 231.2, relay_current_a: 0 });

      await c.act('switch', true);
      expect(plug.dps['1']).toBe(true);
      expect(values(await c.poll())).toMatchObject({ relay_on: 1, relay_power_w: 2000, relay_current_a: 8.7 });

      await c.act('switch', true); // already on: nothing to send
      expect(plug.commands).toBe(1);

      await c.act('switch', false);
      expect(values(await c.poll())['relay_on']).toBe(0);
    } finally {
      await c.stop();
      await plug.close();
    }
  });

  it('reads the older power data points', async () => {
    const plug = await fakeTuyaPlug('3.3', KEY);
    plug.dps = { '1': true, '4': 435, '5': 1000, '6': 2300 };
    try {
      expect(values(await connector(plug.port).poll())).toEqual({
        relay_on: 1,
        relay_power_w: 100,
        relay_voltage_v: 230,
        relay_current_a: 0.435,
      });
    } finally {
      await plug.close();
    }
  });

  it('explains a wrong Local Key', { timeout: 60_000 }, async () => {
    const plug = await fakeTuyaPlug('3.3', KEY);
    try {
      await expect(connector(plug.port, { localKey: '0000000000000000' }).poll()).rejects.toThrow(/Local Key/);
    } finally {
      await plug.close();
    }
  });

  it('reports an unreachable plug without trying protocol versions', async () => {
    const plug = await fakeTuyaPlug('3.3', KEY);
    await plug.close();
    await expect(connector(plug.port).poll()).rejects.toThrow(/nu răspunde la 127\.0\.0\.1/);
  });

  it('rejects a Local Key of the wrong length', () => {
    expect(() => connector(1, { localKey: 'short' })).toThrow(/16 characters/);
  });
});
