import { z } from 'zod';
import { ModbusTcpClient, sleep } from '../modbus/tcp-client.js';
import {
  IDENTITY_BLOCK,
  REG,
  deviceStatusLabel,
  i16At,
  i32At,
  stringAt,
  u16At,
  u32At,
} from '../modbus/registers.js';
import type { Connector, ConnectorRecord, PollResult, SamplePoint } from './types.js';

export const huaweiConfigSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(6607),
  unit: z.number().int().min(0).max(247).default(0),
  /** The SUN2000 answers slowly after connect; keep >= 500 ms. */
  settleMs: z.number().int().min(0).max(10000).default(1000),
  /** +1: register 37113 positive on grid import. -1: inverted CT/sign. Calibrate in daylight. */
  meterSign: z.union([z.literal(1), z.literal(-1)]).default(1),
  timeoutMs: z.number().int().min(1000).max(30000).default(9000),
});
export type HuaweiConfig = z.infer<typeof huaweiConfigSchema>;

/**
 * Huawei SUN2000 inverter over Modbus/TCP (built-in WLAN, Local O&M).
 *
 * Discipline (learned live, 2026-12-25): the inverter accepts ONE Modbus
 * session at a time and holding it open delays FusionSolar reporting, so
 * every poll is connect -> settle -> read blocks -> disconnect.
 */
export class HuaweiConnector implements Connector {
  readonly type = 'huawei-modbus';
  private readonly cfg: HuaweiConfig;
  private identity: Record<string, string> | null = null;

  constructor(private readonly record: ConnectorRecord) {
    this.cfg = huaweiConfigSchema.parse(record.config);
  }

  get key(): string {
    return this.record.key;
  }

  async start(): Promise<void> {
    // Identity is fetched lazily on the first successful poll.
  }

  async stop(): Promise<void> {}

  async poll(): Promise<PollResult> {
    const { host, port, unit, settleMs, timeoutMs, meterSign } = this.cfg;
    const client = new ModbusTcpClient(host, port, unit, timeoutMs);
    try {
      await client.connect();
      await sleep(settleMs);

      const info: Record<string, string> = {};
      if (!this.identity) {
        const idRegs = await client.readHoldingRegisters(IDENTITY_BLOCK.start, IDENTITY_BLOCK.quantity);
        this.identity = {
          model: stringAt(idRegs, IDENTITY_BLOCK.start, REG.model.address, REG.model.length),
          serial: stringAt(idRegs, IDENTITY_BLOCK.start, REG.serialNumber.address, REG.serialNumber.length),
        };
      }
      Object.assign(info, this.identity);

      const a = await client.readHoldingRegisters(REG.blockA.start, REG.blockA.quantity);
      const b = await client.readHoldingRegisters(REG.blockB.start, REG.blockB.quantity);
      const m = await client.readHoldingRegisters(REG.meterBlock.start, REG.meterBlock.quantity);

      const samples: SamplePoint[] = [];
      const push = (metric: string, value: number) => samples.push({ metric, value });

      const inputPower = i32At(a, REG.blockA.start, REG.inputPower.address);
      const activePower = i32At(a, REG.blockA.start, REG.activePower.address);
      const statusCode = u16At(a, REG.blockA.start, REG.deviceStatus.address);
      push('solar_input_power_w', inputPower);
      push('solar_active_power_w', activePower);
      push('solar_peak_power_today_w', i32At(a, REG.blockA.start, REG.peakPowerToday.address));
      push('inverter_temp_c', i16At(a, REG.blockA.start, REG.internalTemp.address) / REG.internalTemp.gain);
      push('inverter_status_code', statusCode);
      push('inverter_fault_code', u16At(a, REG.blockA.start, REG.faultCode.address));
      push('solar_total_yield_kwh', u32At(b, REG.blockB.start, REG.totalYield.address) / REG.totalYield.gain);
      push('solar_daily_yield_kwh', u32At(b, REG.blockB.start, REG.dailyYield.address) / REG.dailyYield.gain);
      info['device_status'] = deviceStatusLabel(statusCode);

      const meterOnline = u16At(m, REG.meterBlock.start, REG.meterStatus.address) === 1;
      push('meter_online', meterOnline ? 1 : 0);
      if (meterOnline) {
        // Normalize: grid_power_w > 0 = importing from grid, < 0 = exporting.
        const gridPower = (i32At(m, REG.meterBlock.start, REG.gridPower.address) / REG.gridPower.gain) * meterSign;
        push('grid_power_w', gridPower);
        push('grid_voltage_v', u16At(m, REG.meterBlock.start, REG.gridVoltageA.address) / REG.gridVoltageA.gain);
        push('grid_frequency_hz', u16At(m, REG.meterBlock.start, REG.gridFrequency.address) / REG.gridFrequency.gain);
        // House consumption = solar production + net grid flow (signed).
        push('house_consumption_w', Math.max(0, activePower + gridPower));
        push('solar_surplus_w', Math.max(0, -gridPower));
      }
      return { samples, info };
    } finally {
      await client.close();
    }
  }
}
