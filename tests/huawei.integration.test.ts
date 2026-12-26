import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HuaweiConnector } from '../src/connectors/huawei.js';
import type { ConnectorRecord } from '../src/connectors/types.js';
import { createFakeInverter, type FakeInverter } from './simulator.js';

describe('huawei connector against the fake inverter', () => {
  let fake: FakeInverter;

  beforeAll(async () => {
    fake = await createFakeInverter();
  });
  afterAll(async () => {
    await fake.close();
  });

  function connector(meterSign: 1 | -1 = 1): HuaweiConnector {
    const record: ConnectorRecord = {
      id: 1,
      key: 'inverter',
      type: 'huawei-modbus',
      name: 'Huawei SUN2000',
      config: { host: '127.0.0.1', port: fake.port, unit: 0, settleMs: 10, meterSign },
      intervalS: 15,
      access: 'read',
      enabled: true,
    };
    return new HuaweiConnector(record);
  }

  it('polls identity, production, yields and meter values', async () => {
    const result = await connector().poll();
    const byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
    expect(result.info?.['model']).toBe('SUN2000-5KTL-L1');
    expect(result.info?.['serial']).toBe('SN2024000001');
    expect(result.info?.['device_status']).toBe('Grid connected');
    expect(byMetric['solar_active_power_w']).toBe(4200);
    expect(byMetric['solar_input_power_w']).toBe(4300);
    expect(byMetric['solar_total_yield_kwh']).toBe(13634.5);
    expect(byMetric['solar_daily_yield_kwh']).toBe(3.24);
    expect(byMetric['inverter_temp_c']).toBe(38.5);
    expect(byMetric['meter_online']).toBe(1);
    expect(byMetric['grid_voltage_v']).toBe(231.3);
    expect(byMetric['grid_frequency_hz']).toBe(49.99);
  });

  it('computes consumption and surplus from the signed grid power', async () => {
    // Fake exports 2500 W while producing 4200 W -> house uses 1700 W.
    const result = await connector().poll();
    const byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
    expect(byMetric['grid_power_w']).toBe(-2500);
    expect(byMetric['house_consumption_w']).toBe(1700);
    expect(byMetric['solar_surplus_w']).toBe(2500);
  });

  it('meterSign flips the grid power convention', async () => {
    const result = await connector(-1).poll();
    const byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
    expect(byMetric['grid_power_w']).toBe(2500);
    expect(byMetric['house_consumption_w']).toBe(6700);
    expect(byMetric['solar_surplus_w']).toBe(0);
  });

  it('meter offline: grid metrics are omitted, meter_online = 0', async () => {
    fake.setRegister(37100, 0);
    try {
      const result = await connector().poll();
      const byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
      expect(byMetric['meter_online']).toBe(0);
      expect(byMetric['grid_power_w']).toBeUndefined();
      expect(byMetric['house_consumption_w']).toBeUndefined();
    } finally {
      fake.setRegister(37100, 1);
    }
  });
});
