import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TruenasConnector } from '../src/connectors/truenas.js';
import type { ConnectorRecord } from '../src/connectors/types.js';

describe('truenas connector against a mock SCALE API', () => {
  let server: Server;
  let port = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization !== 'Bearer test-key-1') {
        res.statusCode = 401;
        res.end('{}');
        return;
      }
      switch (req.url) {
        case '/api/v2.0/system/info':
          res.end(
            JSON.stringify({
              version: 'TrueNAS-SCALE-24.10.1',
              hostname: 'truenas',
              model: 'Custom NAS',
              uptime_seconds: 86400,
              physmem: 16 * 2 ** 30,
            }),
          );
          break;
        case '/api/v2.0/pool':
          res.end(JSON.stringify([{ name: 'tank', status: 'ONLINE', size: 1000, allocated: 250 }]));
          break;
        case '/api/v2.0/alert/list':
          res.end(
            JSON.stringify([
              { level: 'CRITICAL', dismissed: false },
              { level: 'WARNING', dismissed: true },
            ]),
          );
          break;
        case '/api/v2.0/disk':
          res.end(JSON.stringify([{}, {}]));
          break;
        default:
          res.statusCode = 404;
          res.end('{}');
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('polls system, pool, alert and disk metrics', async () => {
    const record: ConnectorRecord = {
      id: 4,
      key: 'nas',
      type: 'truenas',
      name: 'TrueNAS',
      config: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'test-key-1' },
      intervalS: 60,
      access: 'read',
      enabled: true,
    };
    const result = await new TruenasConnector(record).poll();
    const byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
    expect(byMetric['nas_uptime_s']).toBe(86400);
    expect(byMetric['nas_memory_gb']).toBe(16);
    expect(byMetric['pool_tank_used_pct']).toBe(25);
    expect(byMetric['nas_pools_healthy']).toBe(1);
    expect(byMetric['nas_alerts_total']).toBe(1);
    expect(byMetric['nas_alerts_critical']).toBe(1);
    expect(byMetric['nas_disks']).toBe(2);
    expect(result.info?.['hostname']).toBe('truenas');
  });

  it('fails with a bad API key', async () => {
    const record: ConnectorRecord = {
      id: 5,
      key: 'nas',
      type: 'truenas',
      name: 'TrueNAS',
      config: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'wrong' },
      intervalS: 60,
      access: 'read',
      enabled: true,
    };
    await expect(new TruenasConnector(record).poll()).rejects.toThrow(/401/);
  });
});
