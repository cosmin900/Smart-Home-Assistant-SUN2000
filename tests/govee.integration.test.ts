import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GoveeConnector } from '../src/connectors/govee.js';
import type { ConnectorRecord } from '../src/connectors/types.js';

const DEVICE_ID = '11:22:33:44:55:66:77:88';

describe('govee-cloud connector against a mock platform API', () => {
  let server: Server;
  let port = 0;
  let unit: 'Celsius' | 'Fahrenheit' = 'Celsius';
  let controlBodies: unknown[] = [];

  function readBody(req: NodeJS.ReadableStream): Promise<string> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
  }

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.headers['govee-api-key'] !== 'test-key') {
        res.statusCode = 401;
        res.end(JSON.stringify({ code: 401, message: 'invalid key' }));
        return;
      }
      if (req.url === '/router/api/v1/user/devices') {
        res.end(
          JSON.stringify({
            code: 200,
            data: [
              { sku: 'H613D', device: 'AA:BB', deviceName: 'Strip', type: 'devices.types.light', capabilities: [] },
              {
                sku: 'H713C',
                device: DEVICE_ID,
                deviceName: 'Aeroterma',
                type: 'devices.types.heater',
                capabilities: [
                  {
                    type: 'devices.capabilities.on_off',
                    instance: 'powerSwitch',
                    parameters: {
                      dataType: 'ENUM',
                      options: [
                        { name: 'on', value: 1 },
                        { name: 'off', value: 0 },
                      ],
                    },
                  },
                  {
                    type: 'devices.capabilities.temperature_setting',
                    instance: 'targetTemperature',
                    parameters: {
                      dataType: 'STRUCT',
                      fields: [
                        { fieldName: 'unit', defaultValue: unit },
                        {
                          fieldName: 'temperature',
                          range: unit === 'Fahrenheit' ? { min: 41, max: 95 } : { min: 5, max: 35 },
                        },
                      ],
                    },
                  },
                  { type: 'devices.capabilities.property', instance: 'sensorTemperature', parameters: null },
                  { type: 'devices.capabilities.work_mode', instance: 'workMode', parameters: {} },
                ],
              },
            ],
          }),
        );
        return;
      }
      if (req.url === '/router/api/v1/device/state') {
        const body = JSON.parse(await readBody(req)) as { payload?: { sku?: string; device?: string } };
        if (body.payload?.sku !== 'H713C' || body.payload?.device !== DEVICE_ID) {
          res.statusCode = 400;
          res.end(JSON.stringify({ code: 400, message: 'bad payload' }));
          return;
        }
        const fahrenheit = unit === 'Fahrenheit';
        res.end(
          JSON.stringify({
            code: 200,
            payload: {
              sku: 'H713C',
              device: DEVICE_ID,
              capabilities: [
                { type: 'devices.capabilities.online', instance: 'online', state: { value: true } },
                { type: 'devices.capabilities.on_off', instance: 'powerSwitch', state: { value: 1 } },
                {
                  type: 'devices.capabilities.temperature_setting',
                  instance: 'targetTemperature',
                  state: { value: { unit, targetTemperature: fahrenheit ? 68 : 22 } },
                },
                {
                  type: 'devices.capabilities.property',
                  instance: 'sensorTemperature',
                  state: { value: fahrenheit ? 67 : 21.4 },
                },
                {
                  type: 'devices.capabilities.work_mode',
                  instance: 'workMode',
                  state: { value: { workMode: 3, modeValue: 0 } },
                },
              ],
            },
          }),
        );
        return;
      }
      if (req.url === '/router/api/v1/device/control') {
        controlBodies.push(JSON.parse(await readBody(req)));
        res.end(JSON.stringify({ code: 200, msg: 'success' }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  function makeConnector(): GoveeConnector {
    const record: ConnectorRecord = {
      id: 9,
      key: 'aeroterma',
      type: 'govee-cloud',
      name: 'Aeroterma',
      config: { apiKey: 'test-key', sku: 'H713C', baseUrl: `http://127.0.0.1:${port}` },
      intervalS: 60,
      access: 'control',
      enabled: true,
    };
    return new GoveeConnector(record);
  }

  it('discovers the heater by SKU, parses state, persists the device id', async () => {
    unit = 'Celsius';
    const conn = makeConnector();
    const { samples, info } = await conn.poll();
    const byMetric = Object.fromEntries(samples.map((s) => [s.metric, s.value]));
    expect(byMetric['heater_online']).toBe(1);
    expect(byMetric['heater_on']).toBe(1);
    expect(byMetric['heater_target_temp_c']).toBe(22);
    expect(byMetric['heater_current_temp_c']).toBe(21.4);
    expect(byMetric['heater_mode']).toBe(3);
    expect(info?.['model']).toBe('H713C');
    expect(info?.['name']).toBe('Aeroterma');
    expect(conn.takeConfigUpdates()).toEqual({ deviceId: DEVICE_ID });
    expect(conn.takeConfigUpdates()).toBeNull();
  });

  it('sends power and target-temperature control in platform shape', async () => {
    const conn = makeConnector();
    controlBodies = [];
    await conn.act('power', false);
    await conn.act('setTargetTemp', 24);
    expect(controlBodies).toHaveLength(2);
    const power = controlBodies[0] as {
      payload: { sku: string; device: string; capability: { type: string; instance: string; value: unknown } };
    };
    expect(power.payload.sku).toBe('H713C');
    expect(power.payload.device).toBe(DEVICE_ID);
    expect(power.payload.capability).toEqual({
      type: 'devices.capabilities.on_off',
      instance: 'powerSwitch',
      value: 0,
    });
    const temp = controlBodies[1] as {
      payload: { capability: { type: string; instance: string; value: unknown } };
    };
    expect(temp.payload.capability).toEqual({
      type: 'devices.capabilities.temperature_setting',
      instance: 'targetTemperature',
      value: { unit: 'Celsius', targetTemperature: 24 },
    });
  });

  it('normalizes Fahrenheit devices to Celsius and back', async () => {
    unit = 'Fahrenheit';
    const conn = makeConnector();
    const { samples } = await conn.poll();
    const byMetric = Object.fromEntries(samples.map((s) => [s.metric, s.value]));
    expect(byMetric['heater_target_temp_c']).toBe(20); // 68F
    expect(byMetric['heater_current_temp_c']).toBe(19.4); // 67F
    controlBodies = [];
    await conn.act('setTargetTemp', 20);
    const temp = controlBodies[0] as { payload: { capability: { value: unknown } } };
    expect(temp.payload.capability.value).toEqual({ unit: 'Fahrenheit', targetTemperature: 68 });
    unit = 'Celsius';
  });

  it('rejects a bad API key', async () => {
    const record: ConnectorRecord = {
      id: 10,
      key: 'bad',
      type: 'govee-cloud',
      name: 'Bad',
      config: { apiKey: 'wrong', sku: 'H713C', baseUrl: `http://127.0.0.1:${port}` },
      intervalS: 60,
      access: 'control',
      enabled: true,
    };
    await expect(new GoveeConnector(record).poll()).rejects.toThrow(/401/);
  });
});
