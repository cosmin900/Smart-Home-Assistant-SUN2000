import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { LgWebosConnector } from '../src/connectors/lg-webos.js';
import type { ConnectorRecord } from '../src/connectors/types.js';

describe('lg webos connector against a mock TV', () => {
  let wss: WebSocketServer;
  let port = 0;
  let lastTurnOff = false;

  beforeAll(async () => {
    wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((r) => wss.on('listening', r));
    const addr = wss.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
    wss.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string; id: string; uri?: string };
        if (msg.type === 'register') {
          socket.send(
            JSON.stringify({ type: 'registered', id: msg.id, payload: { 'client-key': 'key-abc-123' } }),
          );
          return;
        }
        if (msg.type === 'request') {
          let payload: Record<string, unknown> = { returnValue: true };
          if (msg.uri?.includes('getPowerState')) payload = { returnValue: true, state: 'Active' };
          else if (msg.uri?.includes('getVolume')) payload = { returnValue: true, volume: 12, mute: false };
          else if (msg.uri?.includes('getForegroundAppInfo')) payload = { returnValue: true, appId: 'com.netflix' };
          else if (msg.uri?.includes('turnOff')) lastTurnOff = true;
          socket.send(JSON.stringify({ type: 'response', id: msg.id, payload }));
        }
      });
    });
  });
  afterAll(async () => {
    await new Promise<void>((r) => wss.close(() => r()));
  });

  function connector(): LgWebosConnector {
    const record: ConnectorRecord = {
      id: 3,
      key: 'tv',
      type: 'lg-webos',
      name: 'TV LG',
      config: { host: '127.0.0.1', port, timeoutMs: 3000 },
      intervalS: 30,
      access: 'control',
      enabled: true,
    };
    return new LgWebosConnector(record);
  }

  it('pairs, persists the client key and polls power/volume/app', async () => {
    const c = connector();
    const result = await c.poll();
    const byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
    expect(byMetric['tv_power_on']).toBe(1);
    expect(byMetric['tv_screen_on']).toBe(1);
    expect(byMetric['tv_volume']).toBe(12);
    expect(byMetric['tv_muted']).toBe(0);
    expect(result.info?.['app']).toBe('com.netflix');
    expect(c.takeConfigUpdates()).toEqual({ clientKey: 'key-abc-123' });
    await c.act('power', false);
    expect(lastTurnOff).toBe(true);
    await c.stop();
  });
});
