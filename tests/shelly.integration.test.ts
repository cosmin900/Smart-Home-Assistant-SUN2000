import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ShellyConnector } from '../src/connectors/shelly.js';
import type { ConnectorRecord } from '../src/connectors/types.js';

describe('shelly connector against a mock Gen2 device', () => {
  let server: Server;
  let port = 0;
  let relayOn = false;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/rpc/Switch.GetStatus') {
          res.end(JSON.stringify({ output: relayOn, apower: relayOn ? 2000 : 0, voltage: 231.2, current: relayOn ? 8.7 : 0 }));
        } else if (req.url === '/rpc/Switch.Set') {
          const params = JSON.parse(body) as { on: boolean };
          relayOn = params.on;
          res.end(JSON.stringify({ was_on: !relayOn }));
        } else {
          res.statusCode = 404;
          res.end('{}');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  function connector(): ShellyConnector {
    const record: ConnectorRecord = {
      id: 2,
      key: 'boiler',
      type: 'shelly',
      name: 'Boiler relay',
      config: { host: '127.0.0.1', port, channel: 0 },
      intervalS: 15,
      access: 'control',
      enabled: true,
    };
    return new ShellyConnector(record);
  }

  it('polls relay state and power', async () => {
    const c = connector();
    let result = await c.poll();
    let byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
    expect(byMetric['relay_on']).toBe(0);
    expect(byMetric['relay_power_w']).toBe(0);

    await c.act('switch', true);
    result = await c.poll();
    byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
    expect(byMetric['relay_on']).toBe(1);
    expect(byMetric['relay_power_w']).toBe(2000);

    await c.act('switch', false);
    result = await c.poll();
    byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
    expect(byMetric['relay_on']).toBe(0);
  });

  it('rejects unknown outputs', async () => {
    await expect(connector().act('dimmer', 50)).rejects.toThrow(/unknown output/);
  });
});
